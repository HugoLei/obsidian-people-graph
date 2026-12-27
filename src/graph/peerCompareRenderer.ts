import * as d3 from "d3";
import { Menu, TFile } from "obsidian";
import type { App } from "obsidian";
import type {
	GraphViewState,
	PeopleGraphSettings,
	PersonNode,
	RelationshipStrength,
} from "../types";
import {
	buildAnonymizedNameMap,
	formatStrengthToken,
	getDisplayName,
	powerBadgeColor,
	powerLabel,
	stanceColor,
	stanceLabel,
	strengthColor,
} from "../utils";
import {
	buildOneVsOneSplit,
	buildPeerComparisonRows,
	collectCircles,
	findSelfPerson,
	getCandidatePeers,
	PeerComparisonRow,
	StakeholderConnection,
} from "./graphModel";

export interface PeerCompareCallbacks {
	onEditPerson: (person: PersonNode) => void;
	onTogglePeerSelection: (peerId: string) => void;
	onSelectSinglePeer: (peerId: string) => void;
	onLocateInHierarchy: (personId: string) => void;
	onSelectPerson: (personId: string) => void;
}

function truncate(text: string, maxChars: number): string {
	if (text.length <= maxChars) return text;
	return text.slice(0, Math.max(1, maxChars - 1)) + "…";
}

function formatConnectionSummary(conn: StakeholderConnection): string {
	if (!conn.connected) return "未连接";
	const strengthStr = conn.strength !== 0 ? formatStrengthToken(conn.strength) : "";
	const labelStr = conn.labels.slice(0, 2).join("/");
	if (strengthStr && labelStr) return `${strengthStr} ${labelStr}`;
	if (labelStr) return labelStr;
	if (strengthStr) return strengthStr;
	return "已连接";
}

function cellBackground(conn: StakeholderConnection): string {
	if (!conn.connected) return "transparent";
	switch (conn.strength) {
		case 2:
			return "rgba(21, 128, 61, 0.22)";
		case 1:
			return "rgba(34, 197, 94, 0.14)";
		case 0:
			return "rgba(148, 163, 184, 0.14)";
		case -1:
			return "rgba(249, 115, 22, 0.16)";
		case -2:
			return "rgba(220, 38, 38, 0.2)";
	}
}

function openPersonMenu(
	event: MouseEvent,
	person: PersonNode,
	app: App,
	callbacks: PeerCompareCallbacks,
): void {
	event.preventDefault();
	if (person.id === "__self__") return;
	const menu = new Menu();
	const file = app.vault.getAbstractFileByPath(person.id);
	if (file instanceof TFile) {
		menu.addItem((item) =>
			item
				.setTitle("打开笔记")
				.setIcon("file-text")
				.onClick(() => {
					void app.workspace.getLeaf("tab").openFile(file);
				}),
		);
	}
	menu.addItem((item) =>
		item
			.setTitle("编辑人物详情")
			.setIcon("pencil")
			.onClick(() => callbacks.onEditPerson(person)),
	);
	menu.addItem((item) =>
		item
			.setTitle("在组织层级树中定位")
			.setIcon("git-branch")
			.onClick(() => callbacks.onLocateInHierarchy(person.id)),
	);
	menu.showAtMouseEvent(event);
}

export function renderPeerComparison(
	container: HTMLElement,
	people: PersonNode[],
	settings: PeopleGraphSettings,
	state: GraphViewState,
	app: App,
	callbacks: PeerCompareCallbacks,
): void {
	container.empty();
	container.addClass("people-graph-container");
	container.addClass("people-graph-peer-root");

	if (people.length === 0) {
		const msg = container.createDiv({ cls: "people-graph-empty" });
		msg.createEl("h4", { text: "未找到人物笔记" });
		return;
	}

	const codeMap = buildAnonymizedNameMap(people);
	const selfPerson = findSelfPerson(people, settings.centerLabel);
	const candidates = getCandidatePeers(people, selfPerson);

	if (candidates.length === 0) {
		const msg = container.createDiv({ cls: "people-graph-empty" });
		msg.createEl("h4", { text: "需要至少 2 个人物笔记才能进行 Peer 对比" });
		return;
	}

	// Ensure at least one peer is selected
	const candidateMap = new Map<string, PersonNode>();
	for (const c of candidates) candidateMap.set(c.id, c);

	let selectedPeers = state.comparePeerIds
		.map((id) => candidateMap.get(id))
		.filter((p): p is PersonNode => Boolean(p));

	if (selectedPeers.length === 0) {
		selectedPeers = [candidates[0]];
	}

	const selectedIdSet = new Set<string>(selectedPeers.map((p) => p.id));

	// Top Peer Selector Strip
	const selectorBar = container.createDiv({ cls: "people-graph-peer-selector" });
	selectorBar.createSpan({
		cls: "people-graph-peer-selector-label",
		text: "对比对手 (单选=1v1三栏图 · 多选=1vN矩阵)：",
	});

	const chipsWrap = selectorBar.createDiv({ cls: "people-graph-peer-chips" });
	for (const candidate of candidates.slice(0, 18)) {
		const isSelected = selectedIdSet.has(candidate.id);
		const isRival = candidate.stance === "peer_rival";
		const chip = chipsWrap.createEl("button", {
			cls: `people-graph-peer-chip${isSelected ? " is-active" : ""}${isRival ? " is-rival" : ""}`,
		});
		const nameText = getDisplayName(candidate, state.anonymize, codeMap);
		const levelSuffix = candidate.level ? ` (${candidate.level})` : "";
		chip.setText(`${isRival ? "⚔ " : ""}${nameText}${levelSuffix}`);
		chip.setAttr("title", "点击多选/取消；双击仅看与该对手的 1v1 对比");
		chip.addEventListener("click", () => callbacks.onTogglePeerSelection(candidate.id));
		chip.addEventListener("dblclick", (e) => {
			e.stopPropagation();
			callbacks.onSelectSinglePeer(candidate.id);
		});
	}

	// Render 1v1 Three-Column SVG or 1vN Matrix
	if (selectedPeers.length === 1) {
		renderOneVsOneView(
			container,
			people,
			selfPerson,
			selectedPeers[0],
			state,
			codeMap,
			app,
			callbacks,
		);
	} else {
		renderMultiPeerMatrix(
			container,
			people,
			selfPerson,
			selectedPeers,
			state,
			codeMap,
			app,
			callbacks,
		);
	}
}

function renderOneVsOneView(
	container: HTMLElement,
	people: PersonNode[],
	selfPerson: PersonNode,
	rival: PersonNode,
	state: GraphViewState,
	codeMap: Map<string, string>,
	app: App,
	callbacks: PeerCompareCallbacks,
): void {
	const split = buildOneVsOneSplit(people, selfPerson, rival);
	const allRows = [...split.myAdvantage, ...split.contested, ...split.rivalAdvantage];
	const blindSpotCount = allRows.filter((r) => r.isBlindSpot).length;
	const criticalCount = allRows.filter((r) => r.isCriticalAlert).length;

	// KPI Summary Bar
	const kpiBar = container.createDiv({ cls: "people-graph-peer-kpi" });
	kpiBar.createSpan({
		cls: "people-graph-kpi-item is-green",
		text: `我方优势: ${split.myAdvantage.length}`,
	});
	kpiBar.createSpan({
		cls: "people-graph-kpi-item is-amber",
		text: `摇摆/争夺: ${split.contested.length}`,
	});
	kpiBar.createSpan({
		cls: "people-graph-kpi-item is-red",
		text: `对手优势/盲区: ${split.rivalAdvantage.length}`,
	});
	if (blindSpotCount > 0) {
		kpiBar.createSpan({
			cls: "people-graph-kpi-item is-alert",
			text: `高权重未触达盲区: ${blindSpotCount}${criticalCount > 0 ? ` (其中 ${criticalCount} 人对手已打通)` : ""}`,
		});
	}

	const canvasWrap = container.createDiv({ cls: "people-graph-peer-svg-wrap" });

	const circleInfos = collectCircles(people);
	const circleColorMap = new Map<string, string>();
	for (const info of circleInfos) circleColorMap.set(info.name, info.color);
	const hasActiveCircles = state.activeCircles.length > 0;
	const activeCircleSet = new Set<string>(state.activeCircles);
	const isInActiveCircle = (person: PersonNode) =>
		person.circles.some((c) => activeCircleSet.has(c));

	const colWidth = 232;
	const colGap = 28;
	const cardW = 204;
	const cardH = 60;
	const cardGapY = 12;
	const headerH = 42;
	const padX = 28;
	const padTop = 18;

	const maxRows = Math.max(
		1,
		split.myAdvantage.length,
		split.contested.length,
		split.rivalAdvantage.length,
	);
	const columnsHeight = headerH + maxRows * (cardH + cardGapY) + 18;
	const totalWidth = padX * 2 + colWidth * 3 + colGap * 2;
	const bottomArenaY = padTop + columnsHeight + 84;
	const totalHeight = bottomArenaY + 96;

	const svgWidth = canvasWrap.clientWidth || totalWidth;
	const svgHeight = canvasWrap.clientHeight || 540;

	const svg = d3
		.select(canvasWrap)
		.append("svg")
		.attr("width", "100%")
		.attr("height", "100%")
		.attr("viewBox", [0, 0, svgWidth, svgHeight]);

	const g = svg.append("g");
	const zoom = d3
		.zoom<SVGSVGElement, unknown>()
		.scaleExtent([0.35, 2.5])
		.on("zoom", (event: d3.D3ZoomEvent<SVGSVGElement, unknown>) => {
			g.attr("transform", event.transform.toString());
		});
	svg.call(zoom);

	const columns: Array<{
		title: string;
		subtitle: string;
		accent: string;
		bg: string;
		rows: PeerComparisonRow[];
	}> = [
		{
			title: `我方优势区 (${split.myAdvantage.length})`,
			subtitle: "对我更认可 / 我的支持基本盘",
			accent: "#15803d",
			bg: "rgba(34, 197, 94, 0.06)",
			rows: split.myAdvantage,
		},
		{
			title: `摇摆与争夺区 (${split.contested.length})`,
			subtitle: "双方势均力敌或均未触达",
			accent: "#d97706",
			bg: "rgba(245, 158, 11, 0.06)",
			rows: split.contested,
		},
		{
			title: `对手护城河 / 盲区 (${split.rivalAdvantage.length})`,
			subtitle: "对手连接更强，重点警惕或补盲",
			accent: "#dc2626",
			bg: "rgba(239, 68, 68, 0.06)",
			rows: split.rivalAdvantage,
		},
	];

	// Self and Rival bottom cards coordinates
	const arenaCardW = 216;
	const arenaCardH = 72;
	const selfCenterX = padX + colWidth * 0.72;
	const rivalCenterX = padX + colWidth * 2.28 + colGap * 2;
	const arenaY = bottomArenaY;

	const edgesLayer = g.append("g").attr("class", "people-graph-peer-edges");
	const colsLayer = g.append("g").attr("class", "people-graph-peer-cols");
	const edgeHitLayer = g.append("g").attr("class", "people-graph-peer-edge-hits");
	const selectedEdgeLabelLayer = g.append("g").attr("class", "people-graph-peer-edge-label");

	const cardPositions = new Map<
		string,
		{
			x: number;
			y: number;
			row: PeerComparisonRow;
			cardG: d3.Selection<SVGGElement, unknown, null, undefined>;
			baseOpacity: number;
		}
	>();
	const peerFocusRingById = new Map<string, d3.Selection<SVGRectElement, unknown, null, undefined>>();
	let selectedPeerCardId: string | null = state.focusedPersonId;

	const updatePeerCardFocus = () => {
		for (const [id, ring] of peerFocusRingById) {
			ring.attr("display", selectedPeerCardId === id ? null : "none");
		}
	};

	columns.forEach((col, colIdx) => {
		const colX = padX + colIdx * (colWidth + colGap);
		const colG = colsLayer.append("g");

		colG
			.append("rect")
			.attr("x", colX)
			.attr("y", padTop)
			.attr("width", colWidth)
			.attr("height", columnsHeight)
			.attr("rx", 12)
			.attr("fill", col.bg)
			.attr("stroke", col.accent)
			.attr("stroke-opacity", 0.35)
			.attr("stroke-width", 1.2);

		colG
			.append("text")
			.attr("x", colX + 14)
			.attr("y", padTop + 20)
			.attr("font-size", "12.5px")
			.attr("font-weight", "700")
			.attr("fill", col.accent)
			.text(col.title);

		colG
			.append("text")
			.attr("x", colX + 14)
			.attr("y", padTop + 34)
			.attr("font-size", "9.5px")
			.attr("fill", "var(--text-muted, #64748b)")
			.text(col.subtitle);

		if (col.rows.length === 0) {
			colG
				.append("text")
				.attr("x", colX + colWidth / 2)
				.attr("y", padTop + headerH + 34)
				.attr("text-anchor", "middle")
				.attr("font-size", "11px")
				.attr("fill", "var(--text-faint, #94a3b8)")
				.text("暂无人员");
		}

		col.rows.forEach((row, rIdx) => {
			const cardX = colX + (colWidth - cardW) / 2;
			const cardY = padTop + headerH + 8 + rIdx * (cardH + cardGapY);
			const cx = cardX + cardW / 2;
			const cy = cardY + cardH / 2;

			const person = row.stakeholder;
			const rivalConn = row.peerConns.get(rival.id) ?? {
				connected: false,
				strength: 0 as RelationshipStrength,
				labels: [],
			};
			const dimmed = hasActiveCircles && !isInActiveCircle(person);
			const baseOpacity = dimmed ? 0.22 : 1;

			const cardG = colG
				.append("g")
				.attr("transform", `translate(${cardX},${cardY})`)
				.attr("cursor", "pointer")
				.attr("opacity", baseOpacity);

			cardPositions.set(row.stakeholder.id, { x: cx, y: cy, row, cardG, baseOpacity });

			const focusRing = cardG
				.append("rect")
				.attr("class", "people-graph-focus-ring")
				.attr("x", -3.5)
				.attr("y", -3.5)
				.attr("width", cardW + 7)
				.attr("height", cardH + 7)
				.attr("rx", 11)
				.attr("fill", "none")
				.attr("stroke", "#2563eb")
				.attr("stroke-width", 2.6)
				.attr("display", selectedPeerCardId === person.id ? null : "none");
			peerFocusRingById.set(person.id, focusRing);

			cardG
				.append("rect")
				.attr("width", cardW)
				.attr("height", cardH)
				.attr("rx", 8)
				.attr("fill", "var(--background-primary, #ffffff)")
				.attr(
					"stroke",
					row.isCriticalAlert
						? "#dc2626"
						: state.showStance
							? stanceColor(person.stance)
							: "var(--background-modifier-border, #cbd5e1)",
				)
				.attr("stroke-width", row.isCriticalAlert ? 2.2 : state.showStance ? 1.8 : 1.1);

			if (state.showStance && person.stance !== "neutral") {
				cardG
					.append("rect")
					.attr("width", 4.5)
					.attr("height", cardH)
					.attr("rx", 2.5)
					.attr("fill", stanceColor(person.stance));
			}

			const displayName = getDisplayName(person, state.anonymize, codeMap);
			cardG
				.append("text")
				.attr("x", 12)
				.attr("y", 18)
				.attr("font-size", "12px")
				.attr("font-weight", "600")
				.attr("fill", "var(--text-normal, #1e293b)")
				.text(truncate(displayName, 9));

			// Power badge & blind spot pill top right
			let rightOffset = cardW - 8;
			if (state.showPower && person.power !== "normal") {
				const pText = powerLabel(person.power);
				const pw = pText.length * 9.5 + 10;
				rightOffset -= pw;
				cardG
					.append("rect")
					.attr("x", rightOffset)
					.attr("y", 6)
					.attr("width", pw)
					.attr("height", 15)
					.attr("rx", 7.5)
					.attr("fill", powerBadgeColor(person.power));
				cardG
					.append("text")
					.attr("x", rightOffset + pw / 2)
					.attr("y", 16.5)
					.attr("text-anchor", "middle")
					.attr("font-size", "8.5px")
					.attr("font-weight", "600")
					.attr("fill", "#ffffff")
					.text(pText);
				rightOffset -= 4;
			}

			if (row.isBlindSpot) {
				const bText = row.isCriticalAlert ? "盲区预警" : "未触达";
				const bw = bText.length * 9 + 10;
				rightOffset -= bw;
				cardG
					.append("rect")
					.attr("x", rightOffset)
					.attr("y", 6)
					.attr("width", bw)
					.attr("height", 15)
					.attr("rx", 7.5)
					.attr("fill", row.isCriticalAlert ? "#dc2626" : "#f59e0b");
				cardG
					.append("text")
					.attr("x", rightOffset + bw / 2)
					.attr("y", 16.5)
					.attr("text-anchor", "middle")
					.attr("font-size", "8.5px")
					.attr("font-weight", "600")
					.attr("fill", "#ffffff")
					.text(bText);
			}

			const roleMeta = [person.role, person.level, person.department].filter(Boolean).join(" · ");
			if (roleMeta) {
				cardG
					.append("text")
					.attr("x", 12)
					.attr("y", 33)
					.attr("font-size", "9.5px")
					.attr("fill", "var(--text-muted, #64748b)")
					.text(truncate(roleMeta, 22));
			}

			// Bottom compact comparison strip inside each card: "我: ... | 对手: ..."
			const mySummary = formatConnectionSummary(row.myConn);
			const rivalSummary = formatConnectionSummary(rivalConn);

			cardG
				.append("text")
				.attr("x", 12)
				.attr("y", 50)
				.attr("font-size", "9.5px")
				.attr("font-weight", row.myConn.connected ? "600" : "400")
				.attr("fill", row.myConn.connected ? strengthColor(row.myConn.strength) : "#94a3b8")
				.text(`我: ${truncate(mySummary, 10)}`);

			cardG
				.append("text")
				.attr("x", cardW / 2 + 4)
				.attr("y", 50)
				.attr("font-size", "9.5px")
				.attr("font-weight", rivalConn.connected ? "600" : "400")
				.attr("fill", rivalConn.connected ? strengthColor(rivalConn.strength) : "#94a3b8")
				.text(`对手: ${truncate(rivalSummary, 10)}`);

			// Circle dots on card right-bottom (only shown when circle highlight is active)
			if (hasActiveCircles && person.circles.length > 0) {
				person.circles
					.filter((c) => activeCircleSet.has(c))
					.slice(0, 3)
					.forEach((c, idx) => {
						cardG
							.append("circle")
							.attr("cx", cardW - 8 - idx * 8)
							.attr("cy", 30)
							.attr("r", 3)
							.attr("fill", circleColorMap.get(c) ?? "#7c3aed");
					});
			}

			cardG.on("click", (event: MouseEvent) => {
				event.stopPropagation();
				selectedPeerCardId = person.id;
				updatePeerCardFocus();
				callbacks.onSelectPerson(person.id);
				if (selectedArenaEdgeId) {
					selectedArenaEdgeId = null;
					updateArenaEdgeSelection();
				}
			});
			cardG.on("dblclick", (event: MouseEvent) => {
				event.stopPropagation();
				const file = app.vault.getAbstractFileByPath(person.id);
				if (file instanceof TFile) {
					void app.workspace.getLeaf("tab").openFile(file);
				}
			});
			cardG.on("contextmenu", (event: MouseEvent) =>
				openPersonMenu(event, person, app, callbacks),
			);
		});
	});

	// Draw interactive curved edges from bottom Self & Rival cards to their connected columns
	interface ArenaEdgeVisual {
		id: string;
		stakeholderId: string;
		pathEl: d3.Selection<SVGPathElement, unknown, null, undefined>;
		baseStroke: string;
		baseWidth: number;
		baseOpacity: number;
		midX: number;
		midY: number;
		caption: string;
	}
	const arenaEdges: ArenaEdgeVisual[] = [];
	let selectedArenaEdgeId: string | null = null;

	const updateArenaEdgeSelection = () => {
		const selected = selectedArenaEdgeId
			? arenaEdges.find((e) => e.id === selectedArenaEdgeId) ?? null
			: null;

		selectedEdgeLabelLayer.selectAll("*").remove();

		for (const item of arenaEdges) {
			const isSelected = selected !== null && item.id === selected.id;
			item.pathEl
				.classed("people-graph-edge-selected", isSelected)
				.attr("stroke", isSelected ? "var(--text-accent, #7b6cd9)" : item.baseStroke)
				.attr("stroke-width", isSelected ? 3.8 : item.baseWidth)
				.attr("stroke-opacity", selected ? (isSelected ? 1 : 0.1) : item.baseOpacity);
			if (isSelected) {
				item.pathEl.raise();
				selectedEdgeLabelLayer
					.append("text")
					.attr("x", item.midX)
					.attr("y", item.midY)
					.attr("class", "people-graph-edge-label people-graph-edge-label-selected")
					.attr("text-anchor", "middle")
					.attr("dominant-baseline", "middle")
					.attr("font-size", "11px")
					.text(item.caption);
			}
		}

		for (const [id, pos] of cardPositions) {
			pos.cardG.attr(
				"opacity",
				selected ? (id === selected.stakeholderId ? 1 : 0.3) : pos.baseOpacity,
			);
		}
	};

	const toggleArenaEdge = (edgeId: string) => {
		selectedArenaEdgeId = selectedArenaEdgeId === edgeId ? null : edgeId;
		updateArenaEdgeSelection();
	};

	svg.on("click", () => {
		if (selectedArenaEdgeId) {
			selectedArenaEdgeId = null;
			updateArenaEdgeSelection();
		}
		if (selectedPeerCardId) {
			selectedPeerCardId = null;
			updatePeerCardFocus();
		}
	});

	const drawArenaEdge = (
		edgeId: string,
		stakeholderId: string,
		sideLabel: string,
		stakeholderName: string,
		fromX: number,
		fromY: number,
		toX: number,
		toY: number,
		conn: StakeholderConnection,
		dimmed: boolean,
	) => {
		if (!conn.connected) return;
		const midY = (fromY + toY) / 2;
		const pathD = `M${fromX},${fromY} C${fromX},${midY} ${toX},${midY} ${toX},${toY}`;
		const baseStroke = strengthColor(conn.strength);
		const baseWidth = Math.abs(conn.strength) >= 2 ? 2.4 : 1.4;
		const baseOpacity = dimmed ? 0.1 : Math.abs(conn.strength) >= 2 ? 0.6 : 0.35;

		const pathEl = edgesLayer
			.append("path")
			.attr("d", pathD)
			.attr("fill", "none")
			.attr("stroke", baseStroke)
			.attr("stroke-width", baseWidth)
			.attr("stroke-dasharray", conn.strength < 0 ? "5,4" : null)
			.attr("stroke-opacity", baseOpacity)
			.attr("stroke-linecap", "round");

		arenaEdges.push({
			id: edgeId,
			stakeholderId,
			pathEl,
			baseStroke,
			baseWidth,
			baseOpacity,
			midX: (fromX + toX) / 2,
			midY,
			caption: `${sideLabel} → ${stakeholderName}：${formatConnectionSummary(conn)}`,
		});

		edgeHitLayer
			.append("path")
			.attr("d", pathD)
			.attr("fill", "none")
			.attr("stroke", "transparent")
			.attr("stroke-width", 16)
			.attr("pointer-events", "stroke")
			.attr("cursor", "pointer")
			.on("click", (event: MouseEvent) => {
				event.stopPropagation();
				toggleArenaEdge(edgeId);
			});
	};

	for (const [id, pos] of cardPositions) {
		const dimmed = hasActiveCircles && !isInActiveCircle(pos.row.stakeholder);
		const rivalConn = pos.row.peerConns.get(rival.id);
		const stakeholderName = getDisplayName(pos.row.stakeholder, state.anonymize, codeMap);
		drawArenaEdge(
			`self::${id}`,
			id,
			"我方",
			stakeholderName,
			selfCenterX,
			arenaY - arenaCardH / 2,
			pos.x - 24,
			pos.y + cardH / 2,
			pos.row.myConn,
			dimmed,
		);
		if (rivalConn) {
			drawArenaEdge(
				`rival::${id}`,
				id,
				getDisplayName(rival, state.anonymize, codeMap),
				stakeholderName,
				rivalCenterX,
				arenaY - arenaCardH / 2,
				pos.x + 24,
				pos.y + cardH / 2,
				rivalConn,
				dimmed,
			);
		}
	}

	// Render Bottom Arena: Self vs Rival cards
	const arenaLayer = g.append("g").attr("class", "people-graph-peer-arena");
	const drawContender = (
		centerX: number,
		person: PersonNode,
		badge: string,
		accent: string,
		strongCount: number,
		totalCount: number,
	) => {
		const x = centerX - arenaCardW / 2;
		const y = arenaY - arenaCardH / 2;
		const card = arenaLayer
			.append("g")
			.attr("transform", `translate(${x},${y})`)
			.attr("cursor", person.id === "__self__" ? "default" : "pointer");

		card
			.append("rect")
			.attr("width", arenaCardW)
			.attr("height", arenaCardH)
			.attr("rx", 10)
			.attr("fill", "var(--background-primary, #ffffff)")
			.attr("stroke", accent)
			.attr("stroke-width", 2.4);

		card
			.append("rect")
			.attr("x", 10)
			.attr("y", 10)
			.attr("width", 42)
			.attr("height", 18)
			.attr("rx", 9)
			.attr("fill", accent);

		card
			.append("text")
			.attr("x", 31)
			.attr("y", 22.5)
			.attr("text-anchor", "middle")
			.attr("font-size", "10px")
			.attr("font-weight", "700")
			.attr("fill", "#ffffff")
			.text(badge);

		card
			.append("text")
			.attr("x", 60)
			.attr("y", 23)
			.attr("font-size", "13px")
			.attr("font-weight", "700")
			.attr("fill", "var(--text-normal, #1e293b)")
			.text(truncate(getDisplayName(person, state.anonymize, codeMap), 10));

		const meta = [
			person.level,
			person.role,
			person.teamSize !== undefined ? `团队${person.teamSize}人` : undefined,
		]
			.filter(Boolean)
			.join(" · ");
		card
			.append("text")
			.attr("x", 12)
			.attr("y", 43)
			.attr("font-size", "10px")
			.attr("fill", "var(--text-muted, #64748b)")
			.text(truncate(meta || "未填写职级/规模", 28));

		card
			.append("text")
			.attr("x", 12)
			.attr("y", 60)
			.attr("font-size", "10px")
			.attr("font-weight", "600")
			.attr("fill", accent)
			.text(`触达干系人 ${totalCount} 位 · 强支持(+1/+2) ${strongCount} 位`);

		if (person.id !== "__self__") {
			const arenaFocusRing = card
				.append("rect")
				.attr("class", "people-graph-focus-ring")
				.attr("x", -3.5)
				.attr("y", -3.5)
				.attr("width", arenaCardW + 7)
				.attr("height", arenaCardH + 7)
				.attr("rx", 13)
				.attr("fill", "none")
				.attr("stroke", "#2563eb")
				.attr("stroke-width", 2.6)
				.attr("display", selectedPeerCardId === person.id ? null : "none");
			peerFocusRingById.set(person.id, arenaFocusRing);

			card.on("click", (event: MouseEvent) => {
				event.stopPropagation();
				selectedPeerCardId = person.id;
				updatePeerCardFocus();
				callbacks.onSelectPerson(person.id);
			});
			card.on("dblclick", (event: MouseEvent) => {
				event.stopPropagation();
				const file = app.vault.getAbstractFileByPath(person.id);
				if (file instanceof TFile) {
					void app.workspace.getLeaf("tab").openFile(file);
				}
			});
			card.on("contextmenu", (event: MouseEvent) =>
				openPersonMenu(event, person, app, callbacks),
			);
		}
	};

	const myTotal = allRows.filter((r) => r.myConn.connected).length;
	const myStrong = allRows.filter((r) => r.myConn.connected && r.myConn.strength >= 1).length;
	const rivalTotal = allRows.filter((r) => r.peerConns.get(rival.id)?.connected).length;
	const rivalStrong = allRows.filter((r) => {
		const c = r.peerConns.get(rival.id);
		return Boolean(c?.connected && c.strength >= 1);
	}).length;

	drawContender(selfCenterX, selfPerson, "我方", "#2563eb", myStrong, myTotal);
	drawContender(rivalCenterX, rival, "Peer", "#ef4444", rivalStrong, rivalTotal);

	// VS Badge between Self and Rival
	const vsX = (selfCenterX + rivalCenterX) / 2;
	arenaLayer
		.append("circle")
		.attr("cx", vsX)
		.attr("cy", arenaY)
		.attr("r", 18)
		.attr("fill", "var(--background-secondary, #f1f5f9)")
		.attr("stroke", "var(--background-modifier-border, #cbd5e1)");
	arenaLayer
		.append("text")
		.attr("x", vsX)
		.attr("y", arenaY + 4.5)
		.attr("text-anchor", "middle")
		.attr("font-size", "12px")
		.attr("font-weight", "800")
		.attr("fill", "var(--text-muted, #475569)")
		.text("VS");

	// Fit nicely into viewport
	const fit = (animated: boolean) => {
		const scale = Math.min(
			1.05,
			Math.max(0.35, Math.min((svgWidth - 24) / totalWidth, (svgHeight - 24) / totalHeight)),
		);
		const tx = (svgWidth - totalWidth * scale) / 2;
		const ty = Math.max(8, (svgHeight - totalHeight * scale) / 2);
		const transform = d3.zoomIdentity.translate(tx, ty).scale(scale);
		if (animated) {
			void zoom.transform(svg.transition().duration(300), transform);
		} else {
			svg.call(zoom.transform, transform);
		}
	};
	fit(false);
	svg.on("dblclick.zoom", () => fit(true));
}

function renderMultiPeerMatrix(
	container: HTMLElement,
	people: PersonNode[],
	selfPerson: PersonNode,
	selectedPeers: PersonNode[],
	state: GraphViewState,
	codeMap: Map<string, string>,
	app: App,
	callbacks: PeerCompareCallbacks,
): void {
	const rows = buildPeerComparisonRows(people, selfPerson, selectedPeers);
	const blindSpotCount = rows.filter((r) => r.isBlindSpot).length;
	const criticalCount = rows.filter((r) => r.isCriticalAlert).length;

	const kpiBar = container.createDiv({ cls: "people-graph-peer-kpi" });
	kpiBar.createSpan({
		cls: "people-graph-kpi-item",
		text: `1v${selectedPeers.length} 矩阵对比 · 关键干系人 ${rows.length} 位`,
	});
	if (blindSpotCount > 0) {
		kpiBar.createSpan({
			cls: "people-graph-kpi-item is-alert",
			text: `高权重未触达盲区: ${blindSpotCount}${criticalCount > 0 ? ` (其中 ${criticalCount} 位已被对手打通)` : ""}`,
		});
	}

	const wrap = container.createDiv({ cls: "people-graph-matrix-wrap" });
	const table = wrap.createEl("table", { cls: "people-graph-matrix-table" });

	const thead = table.createEl("thead");
	const headerRow = thead.createEl("tr");
	headerRow.createEl("th", { text: "关键干系人 / 评委", cls: "people-graph-matrix-sticky" });
	headerRow.createEl("th", { text: "话语权 / 立场" });

	const selfTh = headerRow.createEl("th", { cls: "people-graph-matrix-self-col" });
	selfTh.createDiv({ text: `我 (${getDisplayName(selfPerson, state.anonymize, codeMap)})` });
	if (selfPerson.teamSize !== undefined) {
		selfTh.createDiv({ cls: "people-graph-matrix-sub", text: `团队 ${selfPerson.teamSize}人` });
	}

	for (const peer of selectedPeers) {
		const th = headerRow.createEl("th");
		th.createDiv({ text: getDisplayName(peer, state.anonymize, codeMap) });
		const sub = [peer.level, peer.teamSize !== undefined ? `${peer.teamSize}人` : undefined]
			.filter(Boolean)
			.join(" · ");
		if (sub) th.createDiv({ cls: "people-graph-matrix-sub", text: sub });
	}

	const hasActiveCircles = state.activeCircles.length > 0;
	const activeCircleSet = new Set<string>(state.activeCircles);

	const tbody = table.createEl("tbody");
	for (const row of rows) {
		const person = row.stakeholder;
		const dimmed =
			hasActiveCircles && !person.circles.some((c) => activeCircleSet.has(c));

		const tr = tbody.createEl("tr", {
			cls: `${row.isCriticalAlert ? "is-critical" : ""}${dimmed ? " is-dimmed" : ""}`,
		});

		// Name + meta cell
		const nameTd = tr.createEl("td", { cls: "people-graph-matrix-sticky people-graph-matrix-name" });
		const nameTop = nameTd.createDiv({ cls: "people-graph-matrix-name-top" });
		const nameLink = nameTop.createSpan({
			cls: "people-graph-matrix-person-link",
			text: getDisplayName(person, state.anonymize, codeMap),
			attr: { title: "单击查看右侧详情 · 双击打开笔记" },
		});
		nameLink.addEventListener("click", () => {
			callbacks.onSelectPerson(person.id);
		});
		nameLink.addEventListener("dblclick", () => {
			const file = app.vault.getAbstractFileByPath(person.id);
			if (file instanceof TFile) void app.workspace.getLeaf("tab").openFile(file);
		});
		nameTd.addEventListener("contextmenu", (event: MouseEvent) =>
			openPersonMenu(event, person, app, callbacks),
		);

		if (row.isCriticalAlert) {
			nameTop.createSpan({ cls: "people-graph-matrix-alert-pill", text: "盲区预警" });
		} else if (row.isBlindSpot) {
			nameTop.createSpan({ cls: "people-graph-matrix-warn-pill", text: "未触达" });
		}

		const metaText = [person.role, person.level, person.department].filter(Boolean).join(" · ");
		if (metaText) {
			nameTd.createDiv({ cls: "people-graph-matrix-sub", text: metaText });
		}
		if (!state.anonymize && state.activeCircles.length > 0 && person.circles.length > 0) {
			nameTd.createDiv({
				cls: "people-graph-matrix-circles",
				text: person.circles.join(" · "),
			});
		}

		// Power / Stance cell
		const statusTd = tr.createEl("td", { cls: "people-graph-matrix-status" });
		if (state.showPower && person.power !== "normal") {
			const pBadge = statusTd.createSpan({
				cls: "people-graph-matrix-pill",
				text: powerLabel(person.power),
			});
			pBadge.style.backgroundColor = powerBadgeColor(person.power);
			pBadge.style.color = "#ffffff";
		}
		if (state.showStance) {
			const sBadge = statusTd.createSpan({
				cls: "people-graph-matrix-pill",
				text: stanceLabel(person.stance),
			});
			sBadge.style.borderColor = stanceColor(person.stance);
			sBadge.style.color = stanceColor(person.stance);
		}

		// Helper to render connection cell
		const renderConnCell = (conn: StakeholderConnection, isSelfCol: boolean) => {
			const td = tr.createEl("td", {
				cls: `people-graph-matrix-cell${isSelfCol ? " people-graph-matrix-self-col" : ""}`,
			});
			td.style.backgroundColor = cellBackground(conn);
			if (!conn.connected) {
				td.createSpan({ cls: "people-graph-matrix-empty", text: "—" });
				return;
			}
			const scoreSpan = td.createDiv({
				cls: "people-graph-matrix-score",
				text: conn.strength !== 0 ? formatStrengthToken(conn.strength) : "已连",
			});
			scoreSpan.style.color = strengthColor(conn.strength);
			if (conn.labels.length > 0) {
				td.createDiv({
					cls: "people-graph-matrix-labels",
					text: conn.labels.slice(0, 2).join(" · "),
				});
			}
		};

		renderConnCell(row.myConn, true);
		for (const peer of selectedPeers) {
			const peerConn = row.peerConns.get(peer.id) ?? {
				connected: false,
				strength: 0 as RelationshipStrength,
				labels: [],
			};
			renderConnCell(peerConn, false);
		}
	}
}
