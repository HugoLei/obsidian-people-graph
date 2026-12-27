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
	closenessDescription,
	getDisplayName,
	powerBadgeColor,
	powerLabel,
	stanceColor,
	stanceLabel,
	strengthColor,
} from "../utils";
import { collectCircles } from "./graphModel";

interface SimNode extends d3.SimulationNodeDatum {
	person: PersonNode;
	isCenter?: boolean;
}

interface SimLink extends d3.SimulationLinkDatum<SimNode> {
	source: SimNode;
	target: SimNode;
	labels: string[];
	strength: RelationshipStrength;
}

export interface NetworkCallbacks {
	onEditPerson?: (person: PersonNode) => void;
	onComparePeer?: (personId: string) => void;
	onLocateInHierarchy?: (personId: string) => void;
	onSelectPerson?: (personId: string) => void;
}

const NODE_RADIUS = 24;
const MIN_CLOSENESS_RADIUS = 50;
const MAX_CLOSENESS_RADIUS = 400;
const EDGE_LABEL_PADDING = 24;
const EDGE_CURVE_OFFSETS = [42, 64, 88, 112, 140, 170, 200, 230];
const EDGE_CURVE_SAMPLES = [0.2, 0.35, 0.5, 0.65, 0.8];

const activeSimulations = new WeakMap<HTMLElement, { stop(): void }>();

export function stopActiveSimulation(container: HTMLElement): void {
	activeSimulations.get(container)?.stop();
	activeSimulations.delete(container);
}

function appendAvatarSilhouette(parent: SVGGElement) {
	const el = d3.select(parent);
	el.append("circle").attr("cy", -4).attr("r", 8).attr("fill", "#a0a0a0");
	el.append("ellipse").attr("cy", 16).attr("rx", 12).attr("ry", 9).attr("fill", "#a0a0a0");
}

function closenessColor(closeness: number): string {
	if (closeness >= 8) return "#4caf50";
	if (closeness >= 4) return "#ff9800";
	return "#9e9e9e";
}

function populateTooltip(
	tooltip: HTMLElement,
	person: PersonNode,
	isCenter: boolean,
	state: GraphViewState,
	codeMap: Map<string, string>,
) {
	tooltip.empty();
	tooltip.createDiv({
		cls: "people-graph-tooltip-name",
		text: getDisplayName(person, state.anonymize, codeMap),
	});

	if (person.department) {
		tooltip.createDiv({ text: `部门: ${person.department}` });
	} else if (person.company) {
		tooltip.createDiv({ text: `公司: ${person.company}` });
	}
	if (person.role || person.level) {
		tooltip.createDiv({
			text: `职位/职级: ${[person.role, person.level].filter(Boolean).join(" · ")}`,
		});
	}
	if (person.power !== "normal") {
		tooltip.createDiv({ text: `话语权: ${powerLabel(person.power)}` });
	}
	tooltip.createDiv({
		text: `立场: ${stanceLabel(person.stance)} · 亲密度: ${person.closeness}/10 (${closenessDescription(person.closeness)})`,
	});
	if (!state.anonymize && state.activeCircles.length > 0 && person.circles.length > 0) {
		tooltip.createDiv({ text: `圈子: ${person.circles.join(" · ")}` });
	}
	if (person.relationTags.length > 0) {
		tooltip.createDiv({ text: `与我关系: ${person.relationTags.join(" · ")}` });
	}

	if (!state.anonymize && person.remarks.length > 0) {
		const remarksEl = tooltip.createDiv({ cls: "people-graph-tooltip-section" });
		remarksEl.createDiv({ cls: "people-graph-tooltip-label", text: "备注" });
		for (const remark of person.remarks) {
			remarksEl.createDiv({ cls: "people-graph-tooltip-remark", text: `• ${remark}` });
		}
	}

	if (!isCenter && person.id !== "__center__") {
		tooltip.createDiv({
			cls: "people-graph-tooltip-hint",
			text: "单击查看右侧详情 · 双击打开笔记 · 点击连线高亮 · 右键编辑 / 对比",
		});
	}
}

export function renderGraph(
	container: HTMLElement,
	people: PersonNode[],
	settings: PeopleGraphSettings,
	state: GraphViewState,
	app: App,
	callbacks?: NetworkCallbacks,
) {
	stopActiveSimulation(container);
	container.empty();

	if (people.length === 0) {
		const msg = container.createDiv({ cls: "people-graph-empty" });
		msg.createEl("h4", { text: "No people found" });
		msg.createEl("p", {
			text: `Looking for notes where frontmatter field "${settings.personField}" = "${settings.personValue}".`,
		});
		return;
	}

	const codeMap = buildAnonymizedNameMap(people);
	const circleInfos = collectCircles(people);
	const circleColorMap = new Map<string, string>();
	for (const info of circleInfos) circleColorMap.set(info.name, info.color);
	const hasActiveCircles = state.activeCircles.length > 0;
	const activeCircleSet = new Set<string>(state.activeCircles);
	const isInActiveCircle = (person: PersonNode) =>
		person.circles.some((c) => activeCircleSet.has(c));

	const width = container.clientWidth || 800;
	const height = container.clientHeight || 600;
	const centerX = width / 2;
	const centerY = height / 2;

	const selfPerson = people.find((p) => p.isSelf);
	const otherPeople = selfPerson ? people.filter((p) => p !== selfPerson) : people;

	const centerNode: SimNode = {
		person: selfPerson
			? { ...selfPerson, name: `${selfPerson.name} (You)` }
			: {
				id: "__center__",
				name: settings.centerLabel,
				power: "normal",
				stance: "neutral",
				circles: [],
				closeness: 10,
				tags: [],
				remarks: [],
				relationTags: [],
				relationships: [],
				knows: [],
			},
		isCenter: true,
		x: centerX,
		y: centerY,
		fx: centerX,
		fy: centerY,
	};

	const nodeMap = new Map<string, SimNode>();
	const registerAliases = (node: SimNode, original: PersonNode) => {
		if (original.id && original.id !== "__center__") {
			nodeMap.set(original.id, node);
			const noteName = original.id.replace(/\.md$/, "").split("/").pop();
			if (noteName) nodeMap.set(noteName, node);
		}
		if (original.name && !nodeMap.has(original.name)) {
			nodeMap.set(original.name, node);
		}
	};

	const nodes: SimNode[] = [centerNode];
	if (selfPerson) {
		registerAliases(centerNode, selfPerson);
	}
	for (const p of otherPeople) {
		const node: SimNode = { person: p };
		registerAliases(node, p);
		nodes.push(node);
	}

	const links: SimLink[] = [];
	const linkByPair = new Map<string, SimLink>();
	const pairKey = (a: SimNode, b: SimNode) => {
		const aId = a.person.id;
		const bId = b.person.id;
		return aId < bId ? `${aId}::${bId}` : `${bId}::${aId}`;
	};

	for (const node of nodes) {
		for (const relationship of node.person.relationships) {
			const targetNode =
				nodeMap.get(relationship.target) ??
				nodeMap.get(relationship.target.replace(/\.md$/i, "")) ??
				nodeMap.get(relationship.target + ".md");
			if (!targetNode || targetNode === node) continue;

			const key = pairKey(node, targetNode);
			let link = linkByPair.get(key);
			if (!link) {
				link = {
					source: node,
					target: targetNode,
					labels: [],
					strength: relationship.strength,
				};
				links.push(link);
				linkByPair.set(key, link);
			}
			for (const label of relationship.labels) {
				if (!link.labels.some((existing) => existing.toLowerCase() === label.toLowerCase())) {
					link.labels.push(label);
				}
			}
			if (Math.abs(relationship.strength) > Math.abs(link.strength)) {
				link.strength = relationship.strength;
			}
		}
	}

	const companyGroups = new Map<string, SimNode[]>();
	for (const node of nodes) {
		const groupKey = node.person.department ?? node.person.company ?? "";
		if (groupKey) {
			const group = companyGroups.get(groupKey) ?? [];
			group.push(node);
			companyGroups.set(groupKey, group);
		}
	}

	container.addClass("people-graph-container");

	const svg = d3
		.select(container)
		.append("svg")
		.attr("width", "100%")
		.attr("height", "100%")
		.attr("viewBox", [0, 0, width, height]);

	const g = svg.append("g");

	const zoom = d3
		.zoom<SVGSVGElement, unknown>()
		.scaleExtent([0.2, 5])
		.on("zoom", (event: d3.D3ZoomEvent<SVGSVGElement, unknown>) => {
			g.attr("transform", event.transform.toString());
		});

	svg.call(zoom);
	svg.on("dblclick.zoom", () => {
		void zoom.transform(svg.transition().duration(500), d3.zoomIdentity);
	});

	const defs = svg.append("defs");
	nodes.forEach((_node, i) => {
		defs.append("clipPath").attr("id", `clip-${i}`).append("circle").attr("r", NODE_RADIUS);
	});

	let selectedLink: SimLink | null = null;

	const edgeLayer = g.append("g").attr("display", settings.showEdges ? null : "none");

	const linkSelection = edgeLayer
		.append("g")
		.selectAll<SVGPathElement, SimLink>("path")
		.data(links)
		.join("path")
		.attr("fill", "none")
		.attr("stroke", (d) => (d.strength !== 0 ? strengthColor(d.strength) : "#999999"))
		.attr("stroke-dasharray", (d) => (d.strength < 0 ? "5,4" : null))
		.attr("stroke-opacity", (d) => {
			if (!hasActiveCircles) return settings.edgeOpacity;
			const active = isInActiveCircle(d.source.person) && isInActiveCircle(d.target.person);
			return active ? 0.9 : 0.1;
		})
		.attr("stroke-width", (d) => (Math.abs(d.strength) >= 2 ? 2.6 : 1.8))
		.attr("stroke-linecap", "round");

	const linkHitSelection = edgeLayer
		.append("g")
		.selectAll<SVGPathElement, SimLink>("path")
		.data(links)
		.join("path")
		.attr("fill", "none")
		.attr("stroke", "transparent")
		.attr("stroke-width", 16)
		.attr("stroke-linecap", "round")
		.attr("pointer-events", "stroke")
		.attr("cursor", "pointer");

	const nodeSelection = g
		.append("g")
		.selectAll<SVGGElement, SimNode>("g")
		.data(nodes)
		.join("g")
		.attr("cursor", (d) => (d.isCenter ? "default" : "pointer"))
		.attr("opacity", (d) => {
			if (!hasActiveCircles || d.isCenter) return 1;
			return isInActiveCircle(d.person) ? 1 : 0.2;
		})
		.call(
			d3
				.drag<SVGGElement, SimNode>()
				.on("start", (event: d3.D3DragEvent<SVGGElement, SimNode, SimNode>, d) => {
					if (d.isCenter) return;
					if (!event.active) simulation.alphaTarget(0.3).restart();
					d.fx = d.x;
					d.fy = d.y;
				})
				.on("drag", (event: d3.D3DragEvent<SVGGElement, SimNode, SimNode>, d) => {
					if (d.isCenter) return;
					d.fx = event.x;
					d.fy = event.y;
				})
				.on("end", (event: d3.D3DragEvent<SVGGElement, SimNode, SimNode>, d) => {
					if (d.isCenter) return;
					if (!event.active) simulation.alphaTarget(0);
					d.fx = null;
					d.fy = null;
				}),
		);

	const edgeLabelFontSize = Math.max(6, Math.min(28, settings.edgeLabelFontSize));
	const showEdgeLabels = settings.showEdges && settings.showEdgeLabels;

	const linkLabelLayer = g.append("g").attr("display", showEdgeLabels ? null : "none");

	const linkLabelSelection = linkLabelLayer
		.selectAll<SVGTextElement, SimLink>("text")
		.data(links.filter((link) => link.labels.length > 0))
		.join("text")
		.attr("class", "people-graph-edge-label")
		.attr("text-anchor", "middle")
		.attr("dominant-baseline", "middle")
		.attr("font-size", `${edgeLabelFontSize}px`)
		.text((d) => d.labels.join(" · "));

	const getBaseLinkOpacity = (d: SimLink): number => {
		if (!hasActiveCircles) return settings.edgeOpacity;
		const active = isInActiveCircle(d.source.person) && isInActiveCircle(d.target.person);
		return active ? 0.9 : 0.1;
	};

	const getBaseNodeOpacity = (d: SimNode): number => {
		if (!hasActiveCircles || d.isCenter) return 1;
		return isInActiveCircle(d.person) ? 1 : 0.2;
	};

	const updateEdgeSelection = () => {
		linkSelection
			.classed("people-graph-edge-selected", (d) => d === selectedLink)
			.attr("stroke", (d) =>
				d === selectedLink
					? "var(--text-accent, #7b6cd9)"
					: d.strength !== 0
						? strengthColor(d.strength)
						: "#999999",
			)
			.attr("stroke-width", (d) =>
				d === selectedLink ? 3.8 : Math.abs(d.strength) >= 2 ? 2.6 : 1.8,
			)
			.attr("stroke-opacity", (d) =>
				selectedLink ? (d === selectedLink ? 1 : 0.14) : getBaseLinkOpacity(d),
			);

		if (selectedLink) {
			linkSelection.filter((d) => d === selectedLink).raise();
		}

		linkLabelSelection
			.classed("people-graph-edge-label-selected", (d) => d === selectedLink)
			.attr("opacity", (d) => (selectedLink && d !== selectedLink ? 0.25 : 1));

		nodeSelection.attr("opacity", (d) => {
			if (!selectedLink) return getBaseNodeOpacity(d);
			return d === selectedLink.source || d === selectedLink.target ? 1 : 0.28;
		});
	};

	const toggleLinkSelection = (link: SimLink) => {
		selectedLink = selectedLink === link ? null : link;
		updateEdgeSelection();
	};

	linkHitSelection.on("click", (event: MouseEvent, d) => {
		event.stopPropagation();
		toggleLinkSelection(d);
	});
	linkLabelSelection.on("click", (event: MouseEvent, d) => {
		event.stopPropagation();
		toggleLinkSelection(d);
	});
	let currentFocusedId: string | null = state.focusedPersonId;
	const focusRingById = new Map<string, d3.Selection<SVGCircleElement, unknown, null, undefined>>();

	const updateNodeFocusRing = () => {
		for (const [id, ring] of focusRingById) {
			ring.attr("display", currentFocusedId === id ? null : "none");
		}
	};

	svg.on("click", () => {
		if (selectedLink) {
			selectedLink = null;
			updateEdgeSelection();
		}
		if (currentFocusedId) {
			currentFocusedId = null;
			updateNodeFocusRing();
		}
	});

	const nodeElements = nodeSelection.nodes();

	nodeSelection.each((d, i) => {
		const el = d3.select(nodeElements[i]);

		if (d.isCenter) {
			const centerR = NODE_RADIUS + 4;
			if (d.person.photoDataUri && !state.anonymize) {
				defs.append("clipPath").attr("id", "clip-center").append("circle").attr("r", centerR);
				el.append("circle").attr("r", centerR).attr("fill", "#e0e0e0");
				el.append("image")
					.attr("href", d.person.photoDataUri)
					.attr("x", -centerR)
					.attr("y", -centerR)
					.attr("width", centerR * 2)
					.attr("height", centerR * 2)
					.attr("clip-path", "url(#clip-center)")
					.attr("preserveAspectRatio", "xMidYMid slice");
			} else {
				el.append("circle").attr("r", centerR).attr("fill", "#e0e0e0");
				if (nodeElements[i]) appendAvatarSilhouette(nodeElements[i]);
			}
			el.append("circle")
				.attr("r", centerR)
				.attr("fill", "none")
				.attr("stroke", "#7b6cd9")
				.attr("stroke-width", 3);
			el.append("text")
				.text(state.anonymize ? "我 (Self)" : d.person.name)
				.attr("text-anchor", "middle")
				.attr("dy", centerR + 14)
				.attr("font-size", "12px")
				.attr("font-weight", "bold")
				.attr("fill", "var(--text-normal, #333333)");
			return;
		}

		el.append("circle").attr("r", NODE_RADIUS).attr("fill", "#e0e0e0");

		if (d.person.photoDataUri && !state.anonymize) {
			const img = el
				.append("image")
				.attr("href", d.person.photoDataUri)
				.attr("x", -NODE_RADIUS)
				.attr("y", -NODE_RADIUS)
				.attr("width", NODE_RADIUS * 2)
				.attr("height", NODE_RADIUS * 2)
				.attr("clip-path", `url(#clip-${i})`)
				.attr("preserveAspectRatio", "xMidYMid slice");

			(img.node() as SVGImageElement).addEventListener("error", () => {
				img.remove();
				if (nodeElements[i]) appendAvatarSilhouette(nodeElements[i]);
			});
		} else if (nodeElements[i]) {
			appendAvatarSilhouette(nodeElements[i]);
		}

		const ringColor = state.showStance
			? stanceColor(d.person.stance)
			: settings.showClosenessRing
				? closenessColor(d.person.closeness)
				: "#999999";

		el.append("circle")
			.attr("r", NODE_RADIUS)
			.attr("fill", "none")
			.attr("stroke", ringColor)
			.attr("stroke-width", state.showStance && d.person.stance !== "neutral" ? 3 : 2.5);

		if (hasActiveCircles && isInActiveCircle(d.person)) {
			const cName = d.person.circles.find((c) => activeCircleSet.has(c)) ?? "";
			el.append("circle")
				.attr("r", NODE_RADIUS + 4)
				.attr("fill", "none")
				.attr("stroke", circleColorMap.get(cName) ?? "#7c3aed")
				.attr("stroke-width", 2);
		}

		const focusRing = el
			.append("circle")
			.attr("class", "people-graph-focus-ring")
			.attr("r", NODE_RADIUS + 5)
			.attr("fill", "none")
			.attr("stroke", "#2563eb")
			.attr("stroke-width", 2.8)
			.attr("display", currentFocusedId === d.person.id ? null : "none");
		focusRingById.set(d.person.id, focusRing);

		if (state.showPower && d.person.power !== "normal") {
			const label = powerLabel(d.person.power);
			const w = label.length * 9 + 8;
			el.append("rect")
				.attr("x", -w / 2)
				.attr("y", -NODE_RADIUS - 11)
				.attr("width", w)
				.attr("height", 14)
				.attr("rx", 7)
				.attr("fill", powerBadgeColor(d.person.power));
			el.append("text")
				.attr("x", 0)
				.attr("y", -NODE_RADIUS - 1)
				.attr("text-anchor", "middle")
				.attr("font-size", "8.5px")
				.attr("font-weight", "600")
				.attr("fill", "#ffffff")
				.text(label);
		}
	});

	const nonCenterNodes = nodeSelection.filter((d) => !d.isCenter);

	nonCenterNodes
		.append("text")
		.text((d) => getDisplayName(d.person, state.anonymize, codeMap))
		.attr("text-anchor", "middle")
		.attr("dy", NODE_RADIUS + 14)
		.attr("font-size", "11px")
		.attr("fill", "var(--text-normal, #333333)");

	nonCenterNodes
		.filter((d) => Boolean(d.person.department || d.person.company))
		.append("text")
		.text((d) => d.person.department ?? d.person.company ?? "")
		.attr("text-anchor", "middle")
		.attr("dy", NODE_RADIUS + 27)
		.attr("font-size", "9px")
		.attr("fill", "var(--text-muted, #888888)");

	const tooltip = container.createDiv({ cls: "people-graph-tooltip" });
	const positionTooltip = (event: MouseEvent) => {
		const rect = container.getBoundingClientRect();
		tooltip.style.left = `${event.clientX - rect.left + 12}px`;
		tooltip.style.top = `${event.clientY - rect.top - 10}px`;
	};

	nodeSelection
		.on("mouseenter", (event: MouseEvent, d) => {
			populateTooltip(tooltip, d.person, !!d.isCenter, state, codeMap);
			tooltip.style.display = "block";
			positionTooltip(event);
		})
		.on("mousemove", (event: MouseEvent) => positionTooltip(event))
		.on("mouseleave", () => {
			tooltip.style.display = "none";
		});

	nodeSelection
		.on("click", (event: MouseEvent, d) => {
			event.stopPropagation();
			if (d.person.id !== "__center__") {
				currentFocusedId = d.person.id;
				updateNodeFocusRing();
				callbacks?.onSelectPerson?.(d.person.id);
			}
			if (selectedLink) {
				selectedLink = null;
				updateEdgeSelection();
			}
		})
		.on("dblclick", (event: MouseEvent, d) => {
			event.stopPropagation();
			if (d.isCenter) return;
			const file = app.vault.getAbstractFileByPath(d.person.id);
			if (file instanceof TFile) {
				void app.workspace.getLeaf("tab").openFile(file);
			}
		});

	nodeSelection.on("contextmenu", (event: MouseEvent, d) => {
		event.preventDefault();
		if (d.person.id === "__center__") return;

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
		if (callbacks?.onEditPerson) {
			menu.addItem((item) =>
				item
					.setTitle("编辑人物详情")
					.setIcon("pencil")
					.onClick(() => {
						const target = d.isCenter && selfPerson ? selfPerson : d.person;
						callbacks.onEditPerson?.(target);
					}),
			);
		}
		if (!d.isCenter && callbacks?.onComparePeer) {
			menu.addItem((item) =>
				item
					.setTitle("与我进行 Peer 博弈对比")
					.setIcon("swords")
					.onClick(() => callbacks.onComparePeer?.(d.person.id)),
			);
		}
		if (callbacks?.onLocateInHierarchy) {
			menu.addItem((item) =>
				item
					.setTitle("在组织层级树中定位")
					.setIcon("git-branch")
					.onClick(() => callbacks.onLocateInHierarchy?.(d.person.id)),
			);
		}
		menu.showAtMouseEvent(event);
	});

	function closenessForce(alpha: number) {
		for (const node of nodes) {
			const targetRadius =
				MAX_CLOSENESS_RADIUS -
				((node.person.closeness - 1) / 9) * (MAX_CLOSENESS_RADIUS - MIN_CLOSENESS_RADIUS);
			const dx = (node.x ?? centerX) - centerX;
			const dy = (node.y ?? centerY) - centerY;
			const dist = Math.sqrt(dx * dx + dy * dy) || 1;
			const diff = dist - targetRadius;
			const strength = alpha * 0.1;
			node.vx! -= (dx / dist) * diff * strength;
			node.vy! -= (dy / dist) * diff * strength;
		}
	}

	function linkGeometry(link: SimLink) {
		const x1 = link.source.x ?? 0;
		const y1 = link.source.y ?? 0;
		const x2 = link.target.x ?? 0;
		const y2 = link.target.y ?? 0;
		const dx = x2 - x1;
		const dy = y2 - y1;
		const length = Math.sqrt(dx * dx + dy * dy) || 1;
		const nx = -dy / length;
		const ny = dx / length;
		const midX = (x1 + x2) / 2;
		const midY = (y1 + y2) / 2;
		const toCenterDot = nx * (centerX - midX) + ny * (centerY - midY);
		const preferredSide = toCenterDot > 0 ? -1 : 1;
		const maxOffset = Math.max(72, Math.min(240, length * 0.95));
		const offsets = EDGE_CURVE_OFFSETS.filter((value) => value <= maxOffset);
		if (offsets.length === 0) offsets.push(EDGE_CURVE_OFFSETS[0]);

		const otherNodes = nodes.filter(
			(node) =>
				node !== link.source &&
				node !== link.target &&
				typeof node.x === "number" &&
				typeof node.y === "number",
		);
		const labelExtraHeight = Math.max(0, link.labels.length - 1) * edgeLabelFontSize * 0.6;
		const requiredClearance = NODE_RADIUS + EDGE_LABEL_PADDING + labelExtraHeight;

		const clearanceFor = (side: number, offset: number) => {
			const testCx = midX + nx * offset * side;
			const testCy = midY + ny * offset * side;
			let minDistance = Infinity;
			for (const t of EDGE_CURVE_SAMPLES) {
				const u = 1 - t;
				const px = u * u * x1 + 2 * u * t * testCx + t * t * x2;
				const py = u * u * y1 + 2 * u * t * testCy + t * t * y2;
				for (const other of otherNodes) {
					const ox = (other.x ?? 0) - px;
					const oy = (other.y ?? 0) - py;
					const distance = Math.sqrt(ox * ox + oy * oy);
					if (distance < minDistance) minDistance = distance;
				}
			}
			return minDistance;
		};

		let chosenSide = preferredSide;
		let chosenOffset = offsets[0];
		let foundClearCurve = false;
		let bestClearance = -Infinity;
		let bestSide = preferredSide;
		let bestOffset = offsets[0];

		for (const side of [preferredSide, -preferredSide]) {
			for (const offset of offsets) {
				const clearance = clearanceFor(side, offset);
				if (clearance >= requiredClearance) {
					chosenSide = side;
					chosenOffset = offset;
					foundClearCurve = true;
					break;
				}
				if (clearance > bestClearance) {
					bestClearance = clearance;
					bestSide = side;
					bestOffset = offset;
				}
			}
			if (foundClearCurve) break;
		}

		if (!foundClearCurve) {
			chosenSide = bestSide;
			chosenOffset = bestOffset;
		}

		const cx = midX + nx * chosenOffset * chosenSide;
		const cy = midY + ny * chosenOffset * chosenSide;
		return {
			x1,
			y1,
			x2,
			y2,
			cx,
			cy,
			labelX: 0.25 * x1 + 0.5 * cx + 0.25 * x2,
			labelY: 0.25 * y1 + 0.5 * cy + 0.25 * y2,
		};
	}

	function clusterForce(alpha: number) {
		if (!settings.enableClustering) return;
		for (const [, group] of companyGroups) {
			if (group.length < 2) continue;
			let cx = 0;
			let cy = 0;
			for (const node of group) {
				cx += node.x ?? 0;
				cy += node.y ?? 0;
			}
			cx /= group.length;
			cy /= group.length;
			const strength = alpha * settings.clusterStrength;
			for (const node of group) {
				node.vx! += (cx - (node.x ?? 0)) * strength;
				node.vy! += (cy - (node.y ?? 0)) * strength;
			}
		}
	}

	const simulation = d3
		.forceSimulation(nodes)
		.force(
			"link",
			d3
				.forceLink<SimNode, SimLink>(links)
				.id((d) => d.person.id)
				.distance(120),
		)
		.force("charge", d3.forceManyBody().strength(-300))
		.force("center", d3.forceCenter(centerX, centerY))
		.force("collision", d3.forceCollide().radius(NODE_RADIUS + 30))
		.on("tick", () => {
			closenessForce(simulation.alpha());
			clusterForce(simulation.alpha());

			const geometries = new Map<SimLink, ReturnType<typeof linkGeometry>>();
			for (const link of links) {
				geometries.set(link, linkGeometry(link));
			}

			linkSelection.attr("d", (d) => {
				const geometry = geometries.get(d);
				if (!geometry) return "";
				return `M${geometry.x1},${geometry.y1} Q${geometry.cx},${geometry.cy} ${geometry.x2},${geometry.y2}`;
			});
			linkHitSelection.attr("d", (d) => {
				const geometry = geometries.get(d);
				if (!geometry) return "";
				return `M${geometry.x1},${geometry.y1} Q${geometry.cx},${geometry.cy} ${geometry.x2},${geometry.y2}`;
			});

			linkLabelSelection
				.attr("x", (d) => geometries.get(d)?.labelX ?? 0)
				.attr("y", (d) => geometries.get(d)?.labelY ?? 0);

			nodeSelection.attr("transform", (d) => `translate(${d.x},${d.y})`);
		});

	activeSimulations.set(container, simulation);
}
