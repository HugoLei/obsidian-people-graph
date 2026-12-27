import * as d3 from "d3";
import { Menu, TFile } from "obsidian";
import type { App } from "obsidian";
import type {
	GraphViewState,
	PeopleGraphSettings,
	PersonNode,
} from "../types";
import {
	buildAnonymizedNameMap,
	closenessDescription,
	getDisplayName,
	powerBadgeColor,
	powerLabel,
	stanceColor,
	stanceLabel,
	strengthColor,
} from "../utils";
import {
	buildOrgForest,
	buildPersonLookup,
	buildResolvedEdges,
	collectCircles,
	findSelfPerson,
	findShortestReachPath,
	OrgTreeNode,
} from "./graphModel";

export interface HierarchyCallbacks {
	onEditPerson: (person: PersonNode) => void;
	onToggleCollapse: (personId: string) => void;
	onComparePeer: (personId: string) => void;
	onSetReachTarget: (personId: string | null) => void;
	onFocusPerson: (personId: string | null) => void;
	onSelectPerson: (personId: string) => void;
}

interface PositionedCard {
	person: PersonNode;
	x: number;
	y: number;
	hiddenChildrenCount: number;
	totalDescendants: number;
	isCollapsed: boolean;
	isExternal: boolean;
}

const CARD_WIDTH = 152;
const CARD_HEIGHT = 68;
const AVATAR_R = 19;
const NODE_H_SPACING = 176;
const NODE_V_SPACING = 128;

function truncate(text: string, maxChars: number): string {
	if (text.length <= maxChars) return text;
	return text.slice(0, Math.max(1, maxChars - 1)) + "…";
}

function populateOrgTooltip(
	tooltip: HTMLElement,
	person: PersonNode,
	state: GraphViewState,
	codeMap: Map<string, string>,
) {
	tooltip.empty();
	const displayName = getDisplayName(person, state.anonymize, codeMap);
	tooltip.createDiv({
		cls: "people-graph-tooltip-name",
		text: person.isSelf ? `${displayName} (我)` : displayName,
	});

	const metaParts: string[] = [];
	if (person.department) metaParts.push(person.department);
	else if (person.company) metaParts.push(person.company);
	if (person.role) metaParts.push(person.role);
	if (person.level) metaParts.push(person.level);
	if (metaParts.length > 0) {
		tooltip.createDiv({ text: metaParts.join(" · ") });
	}

	if (person.teamSize !== undefined) {
		tooltip.createDiv({ text: `管辖规模: ${person.teamSize} 人` });
	}
	if (person.power !== "normal") {
		tooltip.createDiv({ text: `晋升话语权: ${powerLabel(person.power)}` });
	}
	tooltip.createDiv({
		text: `立场: ${stanceLabel(person.stance)} · 亲密度: ${person.closeness}/10 (${closenessDescription(person.closeness)})`,
	});

	if (!state.anonymize && state.activeCircles.length > 0 && person.circles.length > 0) {
		tooltip.createDiv({ text: `圈子: ${person.circles.join(" · ")}` });
	}

	if (!state.anonymize && person.remarks.length > 0) {
		const remarksEl = tooltip.createDiv({ cls: "people-graph-tooltip-section" });
		remarksEl.createDiv({ cls: "people-graph-tooltip-label", text: "事实与备注" });
		for (const remark of person.remarks.slice(0, 4)) {
			remarksEl.createDiv({ cls: "people-graph-tooltip-remark", text: `• ${remark}` });
		}
	}

	tooltip.createDiv({
		cls: "people-graph-tooltip-hint",
		text: "单击查看右侧详情 · 双击打开笔记 · 点击连线高亮 · 右键更多操作",
	});
}

export function renderHierarchyGraph(
	container: HTMLElement,
	people: PersonNode[],
	settings: PeopleGraphSettings,
	state: GraphViewState,
	app: App,
	callbacks: HierarchyCallbacks,
): void {
	container.empty();
	container.addClass("people-graph-container");

	if (people.length === 0) {
		const msg = container.createDiv({ cls: "people-graph-empty" });
		msg.createEl("h4", { text: "未找到人物笔记" });
		msg.createEl("p", {
			text: `当前正在检索 frontmatter 中 "${settings.personField}: ${settings.personValue}" 的笔记。`,
		});
		return;
	}

	const codeMap = buildAnonymizedNameMap(people);
	const forest = buildOrgForest(people, state.collapsedIds);
	const lookup = buildPersonLookup(people);
	const allEdges = buildResolvedEdges(people, lookup);
	const circleInfos = collectCircles(people);
	const circleColorMap = new Map<string, string>();
	for (const info of circleInfos) circleColorMap.set(info.name, info.color);

	// Optional hint banner if no manager links exist yet
	if (!forest.hasAnyHierarchy) {
		const banner = container.createDiv({ cls: "people-graph-hint-banner" });
		banner.setText(
			"提示：尚未设置 manager（实线汇报上级）字段，当前按平铺展示。右键任意人物 → 「编辑人物详情」填入上级即可自动生成组织层级树。",
		);
	}

	// Shortest reachability path from self to reachTargetId
	const selfPerson = findSelfPerson(people, settings.centerLabel);
	let reachNodeIds: Set<string> | null = null;
	let reachEdgeKeys: Set<string> | null = null;
	let reachPathBannerText: string | null = null;

	if (state.reachTargetId) {
		const targetPerson = forest.personById.get(state.reachTargetId);
		if (targetPerson && selfPerson.id !== "__self__") {
			const steps = findShortestReachPath(people, selfPerson.id, targetPerson.id);
			if (steps && steps.length > 0) {
				reachNodeIds = new Set<string>([selfPerson.id]);
				reachEdgeKeys = new Set<string>();
				const names = [getDisplayName(selfPerson, state.anonymize, codeMap)];
				for (const s of steps) {
					reachNodeIds.add(s.toId);
					const k = s.fromId < s.toId ? `${s.fromId}::${s.toId}` : `${s.toId}::${s.fromId}`;
					reachEdgeKeys.add(k);
					const nextP = forest.personById.get(s.toId);
					if (nextP) {
						names.push(`(${s.via}) → ${getDisplayName(nextP, state.anonymize, codeMap)}`);
					}
				}
				reachPathBannerText = `触达路径 (${steps.length} 跳)：${names.join(" ")}`;
			} else if (targetPerson) {
				reachPathBannerText = `未找到从你到「${getDisplayName(targetPerson, state.anonymize, codeMap)}」的连通路径（属于盲区，建议补充中间人或合作关系）`;
			}
		} else if (targetPerson) {
			reachPathBannerText = "请先在你的个人笔记中设置 is_self: true，才能计算触达路径。";
		}
	}

	if (reachPathBannerText) {
		const reachBar = container.createDiv({ cls: "people-graph-reach-banner" });
		reachBar.createSpan({ text: reachPathBannerText });
		const clearBtn = reachBar.createEl("button", {
			cls: "people-graph-reach-clear",
			text: "清除路径",
		});
		clearBtn.addEventListener("click", () => callbacks.onSetReachTarget(null));
	}

	const width = container.clientWidth || 960;
	const height = container.clientHeight || 640;

	const svg = d3
		.select(container)
		.append("svg")
		.attr("width", "100%")
		.attr("height", "100%")
		.attr("viewBox", [0, 0, width, height]);

	const defs = svg.append("defs");
	const g = svg.append("g");

	const zoom = d3
		.zoom<SVGSVGElement, unknown>()
		.scaleExtent([0.2, 3])
		.on("zoom", (event: d3.D3ZoomEvent<SVGSVGElement, unknown>) => {
			g.attr("transform", event.transform.toString());
		});
	svg.call(zoom);

	// Layout all root trees side by side
	const positionedCards: PositionedCard[] = [];
	const positionedById = new Map<string, PositionedCard>();
	const treeLinks: Array<{ source: PositionedCard; target: PositionedCard }> = [];

	const treeLayout = d3
		.tree<OrgTreeNode>()
		.nodeSize([NODE_H_SPACING, NODE_V_SPACING])
		.separation((a, b) => (a.parent === b.parent ? 1.05 : 1.25));

	let cursorX = 0;
	const treeGap = 96;

	for (const rootModel of forest.roots) {
		const rootHierarchy = d3.hierarchy<OrgTreeNode>(rootModel, (d) => d.children);
		const laidOut = treeLayout(rootHierarchy);
		const descendants = laidOut.descendants();

		let minX = Infinity;
		let maxX = -Infinity;
		for (const d of descendants) {
			if (d.x < minX) minX = d.x;
			if (d.x > maxX) maxX = d.x;
		}
		const offsetX = cursorX - minX + CARD_WIDTH / 2;

		for (const d of descendants) {
			const card: PositionedCard = {
				person: d.data.person,
				x: d.x + offsetX,
				y: d.y + 60,
				hiddenChildrenCount: d.data.hiddenChildrenCount,
				totalDescendants: d.data.totalDescendants,
				isCollapsed: d.data.isCollapsed,
				isExternal: false,
			};
			positionedCards.push(card);
			positionedById.set(card.person.id, card);
		}

		for (const link of laidOut.links()) {
			const src = positionedById.get(link.source.data.person.id);
			const tgt = positionedById.get(link.target.data.person.id);
			if (src && tgt) treeLinks.push({ source: src, target: tgt });
		}

		cursorX += maxX - minX + CARD_WIDTH + treeGap;
	}

	// Layout external / cross-department nodes neatly on the right side in a 2-column panel
	let extBoxBounds: { x: number; y: number; width: number; height: number } | null = null;
	if (forest.externals.length > 0) {
		const cols = forest.externals.length > 4 ? 2 : 1;
		const startX = cursorX + 40;
		const startY = 60;
		const colSpacing = CARD_WIDTH + 24;
		const rowSpacing = CARD_HEIGHT + 34;

		forest.externals.forEach((person, idx) => {
			const col = idx % cols;
			const row = Math.floor(idx / cols);
			const card: PositionedCard = {
				person,
				x: startX + col * colSpacing + CARD_WIDTH / 2,
				y: startY + row * rowSpacing,
				hiddenChildrenCount: 0,
				totalDescendants: 0,
				isCollapsed: false,
				isExternal: true,
			};
			positionedCards.push(card);
			positionedById.set(card.person.id, card);
		});

		const rows = Math.ceil(forest.externals.length / cols);
		extBoxBounds = {
			x: startX - 20,
			y: startY - CARD_HEIGHT / 2 - 36,
			width: cols * colSpacing + 16,
			height: rows * rowSpacing + 30,
		};
	}

	// Active circle membership set
	const hasActiveCircles = state.activeCircles.length > 0;
	const activeCircleSet = new Set<string>(state.activeCircles);
	const isInActiveCircle = (person: PersonNode): boolean => {
		if (!hasActiveCircles) return false;
		return person.circles.some((c) => activeCircleSet.has(c));
	};

	const primaryCircleColor = (person: PersonNode): string | null => {
		for (const c of person.circles) {
			if (activeCircleSet.has(c)) {
				return circleColorMap.get(c) ?? "#7c3aed";
			}
		}
		return null;
	};

	// Draw external zone container if present
	if (extBoxBounds) {
		const extLayer = g.append("g").attr("class", "people-graph-external-zone");
		extLayer
			.append("rect")
			.attr("x", extBoxBounds.x)
			.attr("y", extBoxBounds.y)
			.attr("width", extBoxBounds.width)
			.attr("height", extBoxBounds.height)
			.attr("rx", 12)
			.attr("fill", "var(--background-secondary, #f8fafc)")
			.attr("fill-opacity", 0.55)
			.attr("stroke", "var(--background-modifier-border, #cbd5e1)")
			.attr("stroke-dasharray", "6,4");

		extLayer
			.append("text")
			.attr("x", extBoxBounds.x + 14)
			.attr("y", extBoxBounds.y + 20)
			.attr("font-size", "11px")
			.attr("font-weight", "600")
			.attr("fill", "var(--text-muted, #64748b)")
			.text(`跨部门 / 未挂汇报线 (${forest.externals.length})`);
	}

	// Track all interactive edges across reporting / dotted / informal layers for click-to-highlight
	interface HierarchyEdgeVisual {
		id: string;
		sourceId: string;
		targetId: string;
		pathEl: d3.Selection<SVGPathElement, unknown, null, undefined>;
		labelEl?: d3.Selection<SVGTextElement, unknown, null, undefined>;
		baseStroke: string;
		baseWidth: number;
		baseOpacity: number;
	}
	const interactiveEdges: HierarchyEdgeVisual[] = [];
	let selectedEdgeId: string | null = null;

	const getBaseCardOpacity = (person: PersonNode): number => {
		if (reachNodeIds) return reachNodeIds.has(person.id) ? 1 : 0.18;
		if (hasActiveCircles) return isInActiveCircle(person) ? 1 : 0.18;
		return 1;
	};

	// Layer 1: Solid formal reporting edges
	const reportingLayer = g.append("g").attr("class", "people-graph-reporting-layer");
	const reportingHitLayer = g.append("g").attr("class", "people-graph-reporting-hit-layer");
	for (const d of treeLinks) {
		const sx = d.source.x;
		const sy = d.source.y + CARD_HEIGHT / 2;
		const tx = d.target.x;
		const ty = d.target.y - CARD_HEIGHT / 2;
		const midY = (sy + ty) / 2;
		const pathD = `M${sx},${sy} C${sx},${midY} ${tx},${midY} ${tx},${ty}`;
		const pairKey =
			d.source.person.id < d.target.person.id
				? `${d.source.person.id}::${d.target.person.id}`
				: `${d.target.person.id}::${d.source.person.id}`;
		const isReach = reachEdgeKeys?.has(pairKey) ?? false;
		const baseStroke = isReach ? "#4f46e5" : "var(--text-faint, #94a3b8)";
		const baseWidth = isReach ? 3.2 : 1.6;
		const baseOpacity = reachEdgeKeys
			? isReach
				? 1
				: 0.16
			: hasActiveCircles
				? 0.22
				: 0.65;
		const edgeId = `report::${d.source.person.id}::${d.target.person.id}`;

		const pathEl = reportingLayer
			.append("path")
			.attr("fill", "none")
			.attr("d", pathD)
			.attr("stroke", baseStroke)
			.attr("stroke-width", baseWidth)
			.attr("stroke-opacity", baseOpacity)
			.attr("stroke-linecap", "round");

		interactiveEdges.push({
			id: edgeId,
			sourceId: d.source.person.id,
			targetId: d.target.person.id,
			pathEl,
			baseStroke,
			baseWidth,
			baseOpacity,
		});

		reportingHitLayer
			.append("path")
			.attr("fill", "none")
			.attr("d", pathD)
			.attr("stroke", "transparent")
			.attr("stroke-width", 16)
			.attr("pointer-events", "stroke")
			.attr("cursor", "pointer")
			.on("click", (event: MouseEvent) => {
				event.stopPropagation();
				toggleEdgeSelection(edgeId);
			});
	}

	// Layer 2: Dotted-line manager arcs
	const dottedLayer = g.append("g").attr("class", "people-graph-dotted-layer");
	const dottedHitLayer = g.append("g").attr("class", "people-graph-dotted-hit-layer");
	const visibleDotted = forest.dottedEdges
		.map((edge) => ({
			source: positionedById.get(edge.sourceId),
			target: positionedById.get(edge.targetId),
		}))
		.filter((item): item is { source: PositionedCard; target: PositionedCard } =>
			Boolean(item.source && item.target),
		);

	for (const d of visibleDotted) {
		const sx = d.source.x;
		const sy = d.source.y + CARD_HEIGHT / 2;
		const tx = d.target.x;
		const ty = d.target.y - CARD_HEIGHT / 2;
		const cx = (sx + tx) / 2 + 40;
		const cy = (sy + ty) / 2;
		const pathD = `M${sx},${sy} Q${cx},${cy} ${tx},${ty}`;
		const baseStroke = "#64748b";
		const baseWidth = 1.5;
		const baseOpacity = hasActiveCircles || reachEdgeKeys ? 0.2 : 0.65;
		const edgeId = `dotted::${d.source.person.id}::${d.target.person.id}`;

		const pathEl = dottedLayer
			.append("path")
			.attr("fill", "none")
			.attr("d", pathD)
			.attr("stroke", baseStroke)
			.attr("stroke-width", baseWidth)
			.attr("stroke-dasharray", "5,4")
			.attr("stroke-opacity", baseOpacity);

		interactiveEdges.push({
			id: edgeId,
			sourceId: d.source.person.id,
			targetId: d.target.person.id,
			pathEl,
			baseStroke,
			baseWidth,
			baseOpacity,
		});

		dottedHitLayer
			.append("path")
			.attr("fill", "none")
			.attr("d", pathD)
			.attr("stroke", "transparent")
			.attr("stroke-width", 16)
			.attr("pointer-events", "stroke")
			.attr("cursor", "pointer")
			.on("click", (event: MouseEvent) => {
				event.stopPropagation();
				toggleEdgeSelection(edgeId);
			});
	}

	// Layer 3: Informal relationship edges (shown when circles active, reach path active, or global showEdges for non-trivial edges)
	const informalLayer = g.append("g").attr("class", "people-graph-informal-layer");
	const informalHitLayer = g.append("g").attr("class", "people-graph-informal-hit-layer");
	const visibleInformalEdges = allEdges.filter((edge) => {
		const src = positionedById.get(edge.sourceId);
		const tgt = positionedById.get(edge.targetId);
		if (!src || !tgt) return false;
		if (reachEdgeKeys) return reachEdgeKeys.has(edge.id);
		if (hasActiveCircles) {
			return isInActiveCircle(src.person) && isInActiveCircle(tgt.person);
		}
		return settings.showEdges && (edge.strength !== 0 || edge.labels.length > 0);
	});

	const informalLabelsToDraw: Array<{
		edgeId: string;
		x: number;
		y: number;
		text: string;
		visual: HierarchyEdgeVisual;
	}> = [];

	for (const edge of visibleInformalEdges) {
		const src = positionedById.get(edge.sourceId)!;
		const tgt = positionedById.get(edge.targetId)!;
		const dx = tgt.x - src.x;
		const dy = tgt.y - src.y;
		const dist = Math.sqrt(dx * dx + dy * dy) || 1;
		const curveOffset = Math.min(85, Math.max(28, dist * 0.22));
		const nx = -dy / dist;
		const ny = dx / dist;
		const cx = (src.x + tgt.x) / 2 + nx * curveOffset;
		const cy = (src.y + tgt.y) / 2 + ny * curveOffset;
		const isReach = reachEdgeKeys?.has(edge.id) ?? false;
		const pathD = `M${src.x},${src.y} Q${cx},${cy} ${tgt.x},${tgt.y}`;

		const baseStroke = isReach
			? "#4f46e5"
			: edge.strength !== 0
				? strengthColor(edge.strength)
				: primaryCircleColor(src.person) ?? "#7c3aed";
		const baseWidth = isReach ? 3.2 : Math.abs(edge.strength) >= 2 ? 2.6 : 1.8;
		const baseOpacity = isReach || hasActiveCircles ? 0.92 : Math.max(0.35, settings.edgeOpacity);
		const edgeId = `informal::${edge.id}`;

		const pathEl = informalLayer
			.append("path")
			.attr("d", pathD)
			.attr("fill", "none")
			.attr("stroke", baseStroke)
			.attr("stroke-width", baseWidth)
			.attr("stroke-dasharray", edge.strength < 0 ? "5,4" : null)
			.attr("stroke-opacity", baseOpacity)
			.attr("stroke-linecap", "round");

		const visual: HierarchyEdgeVisual = {
			id: edgeId,
			sourceId: edge.sourceId,
			targetId: edge.targetId,
			pathEl,
			baseStroke,
			baseWidth,
			baseOpacity,
		};
		interactiveEdges.push(visual);

		informalHitLayer
			.append("path")
			.attr("d", pathD)
			.attr("fill", "none")
			.attr("stroke", "transparent")
			.attr("stroke-width", 16)
			.attr("pointer-events", "stroke")
			.attr("cursor", "pointer")
			.on("click", (event: MouseEvent) => {
				event.stopPropagation();
				toggleEdgeSelection(edgeId);
			});

		if ((isReach || hasActiveCircles || settings.showEdgeLabels) && edge.labels.length > 0) {
			const lx = 0.25 * src.x + 0.5 * cx + 0.25 * tgt.x;
			const ly = 0.25 * src.y + 0.5 * cy + 0.25 * tgt.y;
			informalLabelsToDraw.push({
				edgeId,
				x: lx,
				y: ly,
				text: edge.labels.join(" · "),
				visual,
			});
		}
	}

	// Layer 4: Person Cards
	const cardsLayer = g.append("g").attr("class", "people-graph-cards-layer");
	const cardGroups = cardsLayer
		.selectAll<SVGGElement, PositionedCard>("g.people-graph-org-card")
		.data(positionedCards)
		.join("g")
		.attr("class", "people-graph-org-card")
		.attr("transform", (d) => `translate(${d.x},${d.y})`)
		.attr("cursor", "pointer")
		.attr("opacity", (d) => getBaseCardOpacity(d.person));

	// Layer 5: Edge Labels (sit above cards so they stay crisp & clickable)
	const edgeLabelLayer = g.append("g").attr("class", "people-graph-edge-label-layer");
	for (const item of informalLabelsToDraw) {
		const labelEl = edgeLabelLayer
			.append("text")
			.attr("x", item.x)
			.attr("y", item.y)
			.attr("class", "people-graph-edge-label")
			.attr("text-anchor", "middle")
			.attr("dominant-baseline", "middle")
			.attr("font-size", `${Math.max(9, Math.min(13, settings.edgeLabelFontSize))}px`)
			.text(item.text)
			.on("click", (event: MouseEvent) => {
				event.stopPropagation();
				toggleEdgeSelection(item.edgeId);
			});
		item.visual.labelEl = labelEl;
	}

	const updateEdgeSelection = () => {
		const selected = selectedEdgeId
			? interactiveEdges.find((item) => item.id === selectedEdgeId) ?? null
			: null;

		for (const item of interactiveEdges) {
			const isSelected = selected !== null && item.id === selected.id;
			item.pathEl
				.classed("people-graph-edge-selected", isSelected)
				.attr("stroke", isSelected ? "var(--text-accent, #7b6cd9)" : item.baseStroke)
				.attr("stroke-width", isSelected ? 3.8 : item.baseWidth)
				.attr("stroke-opacity", selected ? (isSelected ? 1 : 0.14) : item.baseOpacity);
			if (isSelected) {
				item.pathEl.raise();
			}
			if (item.labelEl) {
				item.labelEl
					.classed("people-graph-edge-label-selected", isSelected)
					.attr("opacity", selected ? (isSelected ? 1 : 0.25) : 1);
				if (isSelected) {
					item.labelEl.raise();
				}
			}
		}

		cardGroups.attr("opacity", (d) => {
			if (!selected) return getBaseCardOpacity(d.person);
			return d.person.id === selected.sourceId || d.person.id === selected.targetId ? 1 : 0.26;
		});
	};

	const toggleEdgeSelection = (edgeId: string) => {
		selectedEdgeId = selectedEdgeId === edgeId ? null : edgeId;
		updateEdgeSelection();
	};

	svg.on("click", () => {
		if (selectedEdgeId) {
			selectedEdgeId = null;
			updateEdgeSelection();
		}
		if (currentFocusedId) {
			currentFocusedId = null;
			updateFocusRing();
			callbacks.onFocusPerson(null);
		}
	});

	let currentFocusedId: string | null = state.focusedPersonId;

	const cardNodes = cardGroups.nodes();
	const focusRingById = new Map<string, d3.Selection<SVGRectElement, unknown, null, undefined>>();

	const updateFocusRing = () => {
		for (const [id, ring] of focusRingById) {
			const isFocused = currentFocusedId === id;
			ring.attr("display", isFocused ? null : "none");
		}
	};

	cardGroups.each((d, idx) => {
		const el = d3.select(cardNodes[idx]);
		const person = d.person;
		const left = -CARD_WIDTH / 2;
		const top = -CARD_HEIGHT / 2;
		const circleHighlightColor = primaryCircleColor(person);
		const isSelf = !!person.isSelf;
		const isOnReachPath = reachNodeIds?.has(person.id) ?? false;

		// Outer ring for active circle or reach path (separate from live click focus ring)
		if (circleHighlightColor || isOnReachPath) {
			el.append("rect")
				.attr("x", left - 3)
				.attr("y", top - 3)
				.attr("width", CARD_WIDTH + 6)
				.attr("height", CARD_HEIGHT + 6)
				.attr("rx", 12)
				.attr("fill", "none")
				.attr("stroke", isOnReachPath ? "#4f46e5" : circleHighlightColor!)
				.attr("stroke-width", isOnReachPath ? 2.8 : 2.2);
		}

		// Live toggleable focus ring (updated immediately on single-click without re-rendering SVG)
		const focusRing = el
			.append("rect")
			.attr("class", "people-graph-focus-ring")
			.attr("x", left - 4)
			.attr("y", top - 4)
			.attr("width", CARD_WIDTH + 8)
			.attr("height", CARD_HEIGHT + 8)
			.attr("rx", 12)
			.attr("fill", "none")
			.attr("stroke", "#2563eb")
			.attr("stroke-width", 2.8)
			.attr("display", currentFocusedId === person.id ? null : "none");
		focusRingById.set(person.id, focusRing);

		// Main card background
		el.append("rect")
			.attr("x", left)
			.attr("y", top)
			.attr("width", CARD_WIDTH)
			.attr("height", CARD_HEIGHT)
			.attr("rx", 9)
			.attr("fill", isSelf ? "rgba(123, 108, 217, 0.08)" : "var(--background-primary, #ffffff)")
			.attr(
				"stroke",
				state.showStance
					? stanceColor(person.stance)
					: isSelf
						? "#7b6cd9"
						: "var(--background-modifier-border, #cbd5e1)",
			)
			.attr("stroke-width", state.showStance && person.stance !== "neutral" ? 2 : isSelf ? 1.8 : 1.2);

		// Left stance accent bar
		if (state.showStance && person.stance !== "neutral") {
			el.append("rect")
				.attr("x", left)
				.attr("y", top)
				.attr("width", 5)
				.attr("height", CARD_HEIGHT)
				.attr("rx", 3)
				.attr("fill", stanceColor(person.stance));
		}

		// Avatar
		const avatarCx = left + 28;
		const avatarCy = 0;
		const clipId = `org-clip-${idx}`;
		defs
			.append("clipPath")
			.attr("id", clipId)
			.append("circle")
			.attr("cx", avatarCx)
			.attr("cy", avatarCy)
			.attr("r", AVATAR_R);

		el.append("circle")
			.attr("cx", avatarCx)
			.attr("cy", avatarCy)
			.attr("r", AVATAR_R)
			.attr("fill", "var(--background-secondary, #e2e8f0)");

		if (person.photoDataUri && !state.anonymize) {
			el.append("image")
				.attr("href", person.photoDataUri)
				.attr("x", avatarCx - AVATAR_R)
				.attr("y", avatarCy - AVATAR_R)
				.attr("width", AVATAR_R * 2)
				.attr("height", AVATAR_R * 2)
				.attr("clip-path", `url(#${clipId})`)
				.attr("preserveAspectRatio", "xMidYMid slice");
		} else {
			el.append("text")
				.attr("x", avatarCx)
				.attr("y", avatarCy + 4)
				.attr("text-anchor", "middle")
				.attr("font-size", "12px")
				.attr("font-weight", "600")
				.attr("fill", "var(--text-muted, #475569)")
				.text(getDisplayName(person, state.anonymize, codeMap).slice(0, 1));
		}

		// Text block on right of avatar
		const textX = left + 54;
		const displayName = getDisplayName(person, state.anonymize, codeMap);
		const nameWithSelf = isSelf && !state.anonymize ? `${displayName} (我)` : displayName;

		el.append("text")
			.attr("x", textX)
			.attr("y", top + 21)
			.attr("font-size", "12px")
			.attr("font-weight", "600")
			.attr("fill", "var(--text-normal, #1e293b)")
			.text(truncate(nameWithSelf, state.showPower && person.power !== "normal" ? 7 : 10));

		const roleLine = [person.role, person.level].filter(Boolean).join(" · ");
		if (roleLine) {
			el.append("text")
				.attr("x", textX)
				.attr("y", top + 38)
				.attr("font-size", "10px")
				.attr("fill", "var(--text-muted, #64748b)")
				.text(truncate(roleLine, 13));
		}

		const deptLine = person.department ?? person.company ?? "";
		if (deptLine) {
			el.append("text")
				.attr("x", textX)
				.attr("y", top + 53)
				.attr("font-size", "9.5px")
				.attr("fill", "var(--text-faint, #94a3b8)")
				.text(truncate(deptLine, 14));
		}

		// Power badge top-right
		if (state.showPower && person.power !== "normal") {
			const badgeText = powerLabel(person.power);
			const badgeW = badgeText.length * 10 + 10;
			const badgeX = CARD_WIDTH / 2 - badgeW - 6;
			const badgeY = top + 6;
			el.append("rect")
				.attr("x", badgeX)
				.attr("y", badgeY)
				.attr("width", badgeW)
				.attr("height", 16)
				.attr("rx", 8)
				.attr("fill", powerBadgeColor(person.power));

			el.append("text")
				.attr("x", badgeX + badgeW / 2)
				.attr("y", badgeY + 11.5)
				.attr("text-anchor", "middle")
				.attr("font-size", "9px")
				.attr("font-weight", "600")
				.attr("fill", "#ffffff")
				.text(badgeText);
		}

		// Circle dots bottom-right (only shown when circle highlight is active)
		if (hasActiveCircles && person.circles.length > 0) {
			const dots = person.circles.filter((c) => activeCircleSet.has(c)).slice(0, 4);
			dots.forEach((circle, cIdx) => {
				el.append("circle")
					.attr("cx", CARD_WIDTH / 2 - 10 - cIdx * 9)
					.attr("cy", CARD_HEIGHT / 2 - 10)
					.attr("r", 3.5)
					.attr("fill", circleColorMap.get(circle) ?? "#7c3aed");
			});
		}

		// Bottom pill: team_size and/or subtree collapse toggle
		const hasSubtree = d.totalDescendants > 0;
		const hasTeamSize = person.teamSize !== undefined && person.teamSize > 0;
		if (hasSubtree || hasTeamSize) {
			const parts: string[] = [];
			if (hasTeamSize) parts.push(`${person.teamSize}人`);
			if (hasSubtree) {
				parts.push(d.isCollapsed ? `▸ +${d.hiddenChildrenCount}` : `▾ ${d.totalDescendants}`);
			}
			const pillText = parts.join(" · ");
			const pillW = Math.max(46, pillText.length * 6.8 + 14);
			const pillG = el
				.append("g")
				.attr("class", "people-graph-collapse-pill")
				.attr("transform", `translate(${-pillW / 2}, ${CARD_HEIGHT / 2 - 9})`)
				.attr("cursor", hasSubtree ? "pointer" : "default");

			pillG
				.append("rect")
				.attr("width", pillW)
				.attr("height", 18)
				.attr("rx", 9)
				.attr("fill", d.isCollapsed ? "#4f46e5" : "var(--background-secondary, #f1f5f9)")
				.attr("stroke", d.isCollapsed ? "#4f46e5" : "var(--background-modifier-border, #cbd5e1)")
				.attr("stroke-width", 1);

			pillG
				.append("text")
				.attr("x", pillW / 2)
				.attr("y", 12.5)
				.attr("text-anchor", "middle")
				.attr("font-size", "9.5px")
				.attr("font-weight", "600")
				.attr("fill", d.isCollapsed ? "#ffffff" : "var(--text-muted, #475569)")
				.text(pillText);

			if (hasSubtree) {
				pillG.on("click", (event: MouseEvent) => {
					event.stopPropagation();
					callbacks.onToggleCollapse(person.id);
				});
			}
		}
	});

	// Tooltip
	const tooltip = container.createDiv({ cls: "people-graph-tooltip" });
	const positionTooltip = (event: MouseEvent) => {
		const rect = container.getBoundingClientRect();
		tooltip.style.left = `${event.clientX - rect.left + 14}px`;
		tooltip.style.top = `${event.clientY - rect.top - 10}px`;
	};

	cardGroups
		.on("mouseenter", (event: MouseEvent, d) => {
			populateOrgTooltip(tooltip, d.person, state, codeMap);
			tooltip.style.display = "block";
			positionTooltip(event);
		})
		.on("mousemove", (event: MouseEvent) => positionTooltip(event))
		.on("mouseleave", () => {
			tooltip.style.display = "none";
		})
		.on("click", (event: MouseEvent, d) => {
			event.stopPropagation();
			currentFocusedId = d.person.id;
			updateFocusRing();
			callbacks.onFocusPerson(d.person.id);
			callbacks.onSelectPerson(d.person.id);
			if (selectedEdgeId) {
				selectedEdgeId = null;
				updateEdgeSelection();
			}
		})
		.on("dblclick", (event: MouseEvent, d) => {
			event.stopPropagation();
			const file = app.vault.getAbstractFileByPath(d.person.id);
			if (file instanceof TFile) {
				void app.workspace.getLeaf("tab").openFile(file);
			}
		})
		.on("contextmenu", (event: MouseEvent, d) => {
			event.preventDefault();
			const menu = new Menu();
			const file = app.vault.getAbstractFileByPath(d.person.id);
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
					.onClick(() => callbacks.onEditPerson(d.person)),
			);
			if (!d.person.isSelf) {
				menu.addItem((item) =>
					item
						.setTitle("与我进行 Peer 博弈对比")
						.setIcon("swords")
						.onClick(() => callbacks.onComparePeer(d.person.id)),
				);
				menu.addItem((item) =>
					item
						.setTitle(
							state.reachTargetId === d.person.id
								? "清除触达路径高亮"
								: "查看触达路径 (从我出发)",
						)
						.setIcon("route")
						.onClick(() =>
							callbacks.onSetReachTarget(
								state.reachTargetId === d.person.id ? null : d.person.id,
							),
						),
				);
			}
			if (d.totalDescendants > 0) {
				menu.addItem((item) =>
					item
						.setTitle(d.isCollapsed ? "展开下属子树" : "折叠下属子树")
						.setIcon(d.isCollapsed ? "chevron-down" : "chevron-right")
						.onClick(() => callbacks.onToggleCollapse(d.person.id)),
				);
			}
			menu.showAtMouseEvent(event);
		});

	// Auto-fit entire hierarchy cleanly in viewport (or focus on focusedPersonId)
	const fitView = (animated: boolean) => {
		if (positionedCards.length === 0) return;

		if (state.focusedPersonId && positionedById.has(state.focusedPersonId)) {
			const focused = positionedById.get(state.focusedPersonId)!;
			const targetScale = 1;
			const tx = width / 2 - focused.x * targetScale;
			const ty = height / 2 - focused.y * targetScale;
			const transform = d3.zoomIdentity.translate(tx, ty).scale(targetScale);
			if (animated) {
				void zoom.transform(svg.transition().duration(350), transform);
			} else {
				svg.call(zoom.transform, transform);
			}
			return;
		}

		let minX = Infinity;
		let maxX = -Infinity;
		let minY = Infinity;
		let maxY = -Infinity;
		for (const c of positionedCards) {
			minX = Math.min(minX, c.x - CARD_WIDTH / 2 - 20);
			maxX = Math.max(maxX, c.x + CARD_WIDTH / 2 + 20);
			minY = Math.min(minY, c.y - CARD_HEIGHT / 2 - 40);
			maxY = Math.max(maxY, c.y + CARD_HEIGHT / 2 + 40);
		}
		if (extBoxBounds) {
			maxX = Math.max(maxX, extBoxBounds.x + extBoxBounds.width + 20);
			maxY = Math.max(maxY, extBoxBounds.y + extBoxBounds.height + 20);
		}

		const contentW = Math.max(1, maxX - minX);
		const contentH = Math.max(1, maxY - minY);
		const padding = 36;
		const scale = Math.min(
			1.05,
			Math.max(0.28, Math.min((width - padding * 2) / contentW, (height - padding * 2) / contentH)),
		);
		const tx = (width - contentW * scale) / 2 - minX * scale;
		const ty = (height - contentH * scale) / 2 - minY * scale;
		const transform = d3.zoomIdentity.translate(tx, ty).scale(scale);
		if (animated) {
			void zoom.transform(svg.transition().duration(350), transform);
		} else {
			svg.call(zoom.transform, transform);
		}
	};

	fitView(false);
	svg.on("dblclick.zoom", () => fitView(true));
}
