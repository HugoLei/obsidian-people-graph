import { ItemView, Notice, TFile, WorkspaceLeaf } from "obsidian";
import type PeopleGraphPlugin from "../main";
import { indexPeople, parseFrontmatterFromContent } from "../indexer";
import type { GraphLayoutMode, GraphViewState, PersonNode, StanceType } from "../types";
import {
	buildAnonymizedNameMap,
	getDisplayName,
	stanceColor,
	stanceLabel,
} from "../utils";
import {
	collectCircles,
	findSelfPerson,
	findShortestReachPath,
	getAncestorIds,
	getCandidatePeers,
	getCollapsibleSubtreeIdsAtOrBelowSelf,
} from "./graphModel";
import { renderHierarchyGraph } from "./hierarchyRenderer";
import { renderPeerComparison } from "./peerCompareRenderer";
import { renderGraph, stopActiveSimulation } from "./renderer";
import { renderInspectorPanel } from "./inspectorPanel";
import { exportGraphAsPng } from "./export";
import { PersonDetailsModal } from "../editModal";

export const VIEW_TYPE_PEOPLE_GRAPH = "people-graph-view";

function buildPeopleSignature(people: PersonNode[]): string {
	return JSON.stringify(
		people.map((person) => [
			person.id,
			person.name,
			person.photo ?? "",
			person.photoDataUri?.length ?? 0,
			person.company ?? "",
			person.department ?? "",
			person.role ?? "",
			person.level ?? "",
			person.manager ?? "",
			person.dottedManager ?? "",
			person.teamSize ?? -1,
			person.power,
			person.stance,
			person.circles,
			person.closeness,
			person.tags,
			person.remarks,
			person.relationTags,
			person.relationships.map((r) => [r.target, r.labels, r.strength]),
			person.isSelf ?? false,
		]),
	);
}

const STANCE_LEGEND_ITEMS: StanceType[] = [
	"sponsor",
	"ally",
	"neutral",
	"rival_leaning",
	"peer_rival",
	"blocker",
];

export class PeopleGraphView extends ItemView {
	plugin: PeopleGraphPlugin;
	private lastSignature = "";
	private cachedPeople: PersonNode[] = [];
	private renderChain: Promise<void> = Promise.resolve();
	private freshTimer: number | null = null;
	private metadataTimer: number | null = null;
	private pendingModifiedPaths = new Set<string>();

	private viewState: GraphViewState;
	private toolbarEl: HTMLElement | null = null;
	private stageEl: HTMLElement | null = null;
	private inspectorEl: HTMLElement | null = null;

	private inspectedPersonId: string | null = null;
	private inspectorRevealCircles = false;

	private circleMenuOpen = false;
	private circleMenuAnchorEl: HTMLElement | null = null;

	private searchQuery = "";
	private searchResultsEl: HTMLElement | null = null;
	private searchAnchorEl: HTMLElement | null = null;

	constructor(leaf: WorkspaceLeaf, plugin: PeopleGraphPlugin) {
		super(leaf);
		this.plugin = plugin;
		this.viewState = {
			layout: plugin.settings.defaultLayout,
			showStance: plugin.settings.defaultShowStance,
			showPower: plugin.settings.defaultShowPower,
			activeCircles: [],
			collapsedIds: new Set<string>(),
			anonymize: false,
			comparePeerIds: [],
			focusedPersonId: null,
			reachTargetId: null,
		};
	}

	getViewType(): string {
		return VIEW_TYPE_PEOPLE_GRAPH;
	}

	getDisplayText(): string {
		return "People graph";
	}

	getIcon(): string {
		return "users";
	}

	async onOpen(): Promise<void> {
		const root = this.containerEl.children[1] as HTMLElement;
		root.empty();
		root.addClass("people-graph-view-shell");

		this.toolbarEl = root.createDiv({ cls: "people-graph-toolbar" });
		const workspace = root.createDiv({ cls: "people-graph-workspace" });
		this.stageEl = workspace.createDiv({ cls: "people-graph-stage" });
		this.inspectorEl = workspace.createDiv({ cls: "people-graph-inspector" });

		// Close popovers when clicking outside
		this.registerDomEvent(document, "click", (event: MouseEvent) => {
			const target = event.target as Node | null;
			if (this.circleMenuOpen) {
				if (!this.circleMenuAnchorEl || !target || !this.circleMenuAnchorEl.contains(target)) {
					this.circleMenuOpen = false;
					this.renderToolbar();
				}
			}
			if (this.searchResultsEl && this.searchResultsEl.hasClass("is-open")) {
				if (!this.searchAnchorEl || !target || !this.searchAnchorEl.contains(target)) {
					this.searchResultsEl.removeClass("is-open");
				}
			}
		});

		await this.render();

		// Export button in view header
		this.addAction("download", "Export as PNG", async () => {
			if (!this.stageEl) return;
			const blob = await exportGraphAsPng(this.stageEl);
			if (!blob) {
				new Notice("当前视图不包含可导出的 SVG 图表（请切换到层级树 / 1v1对比 / 关系网络）。");
				return;
			}
			const url = URL.createObjectURL(blob);
			const a = createEl("a", { href: url });
			a.download = `people-graph-${this.viewState.layout}.png`;
			a.click();
			URL.revokeObjectURL(url);
			new Notice("Graph exported as PNG.");
		});

		this.registerEvent(
			this.app.vault.on("modify", (file) => {
				if (file instanceof TFile && file.extension === "md") {
					this.scheduleFreshRender(file.path);
				}
			}),
		);

		this.registerEvent(
			this.app.metadataCache.on("changed", (file) => {
				if (file.extension === "md") this.scheduleMetadataRender();
			}),
		);
		this.registerEvent(
			this.app.vault.on("create", (file) => {
				if (file instanceof TFile && file.extension === "md") this.scheduleMetadataRender();
			}),
		);
		this.registerEvent(
			this.app.vault.on("delete", (file) => {
				if (file instanceof TFile && file.extension === "md") this.scheduleMetadataRender();
			}),
		);
		this.registerEvent(
			this.app.vault.on("rename", (file) => {
				if (file instanceof TFile && file.extension === "md") this.scheduleMetadataRender();
			}),
		);
	}

	async render(): Promise<void> {
		await this.enqueueRender();
	}

	private enqueueRender(
		overrides?: Map<string, Record<string, unknown> | null>,
	): Promise<void> {
		this.renderChain = this.renderChain
			.then(() => this.renderInternal(overrides))
			.catch((error) => {
				console.error("People Graph: failed to render graph", error);
			});
		return this.renderChain;
	}

	private async renderInternal(
		overrides?: Map<string, Record<string, unknown> | null>,
	): Promise<void> {
		const people = await indexPeople(
			this.app,
			this.plugin.settings,
			overrides && overrides.size > 0 ? { frontmatterOverrides: overrides } : undefined,
		);

		const signature = `${JSON.stringify(this.plugin.settings)}|${buildPeopleSignature(people)}`;
		if (signature === this.lastSignature && this.stageEl && this.stageEl.childElementCount > 0) {
			return;
		}
		this.lastSignature = signature;
		this.cachedPeople = people;

		const availableCircles = new Set<string>(collectCircles(people).map((c) => c.name));
		this.viewState.activeCircles = this.viewState.activeCircles.filter((c) =>
			availableCircles.has(c),
		);

		if (this.inspectedPersonId && !people.some((p) => p.id === this.inspectedPersonId)) {
			this.inspectedPersonId = null;
		}

		this.renderCurrentState();
	}

	private renderToolbar(): void {
		if (!this.toolbarEl) return;
		this.toolbarEl.empty();

		const mainRow = this.toolbarEl.createDiv({ cls: "people-graph-toolbar-row" });

		// Segmented layout switcher
		const modeGroup = mainRow.createDiv({ cls: "people-graph-mode-group" });
		const modes: Array<{ id: GraphLayoutMode; label: string }> = [
			{ id: "hierarchy", label: "组织层级树" },
			{ id: "peer-compare", label: "Peer 博弈对比" },
			{ id: "network", label: "关系网络" },
		];
		for (const mode of modes) {
			const btn = modeGroup.createEl("button", {
				cls: `people-graph-mode-btn${this.viewState.layout === mode.id ? " is-active" : ""}`,
				text: mode.label,
			});
			btn.addEventListener("click", () => {
				if (this.viewState.layout === mode.id) return;
				this.viewState.layout = mode.id;
				this.renderCurrentState();
			});
		}

		// Quick Search box
		const searchAnchor = mainRow.createDiv({ cls: "people-graph-search-anchor" });
		this.searchAnchorEl = searchAnchor;
		const searchInput = searchAnchor.createEl("input", {
			cls: "people-graph-search-input",
			attr: { type: "text", placeholder: "搜索姓名 / 部门 / 职级..." },
		});
		searchInput.value = this.searchQuery;
		const resultsDropdown = searchAnchor.createDiv({ cls: "people-graph-search-results" });
		this.searchResultsEl = resultsDropdown;

		const updateSearchResults = () => {
			resultsDropdown.empty();
			const q = this.searchQuery.trim().toLowerCase();
			if (!q) {
				resultsDropdown.removeClass("is-open");
				return;
			}
			const codeMap = buildAnonymizedNameMap(this.cachedPeople);
			const matches = this.cachedPeople
				.filter((p) => {
					const disp = getDisplayName(p, this.viewState.anonymize, codeMap).toLowerCase();
					const fields = [
						disp,
						this.viewState.anonymize ? "" : p.name.toLowerCase(),
						(p.department ?? "").toLowerCase(),
						(p.company ?? "").toLowerCase(),
						(p.role ?? "").toLowerCase(),
						(p.level ?? "").toLowerCase(),
					];
					return fields.some((f) => f.indexOf(q) !== -1);
				})
				.slice(0, 8);

			if (matches.length === 0) {
				resultsDropdown.createDiv({
					cls: "people-graph-search-empty",
					text: "未找到匹配人物",
				});
			} else {
				for (const person of matches) {
					const item = resultsDropdown.createDiv({ cls: "people-graph-search-item" });
					item.createSpan({
						cls: "people-graph-search-item-name",
						text: getDisplayName(person, this.viewState.anonymize, codeMap),
					});
					const sub = [person.role, person.level, person.department ?? person.company]
						.filter(Boolean)
						.join(" · ");
					if (sub) {
						item.createSpan({ cls: "people-graph-search-item-meta", text: sub });
					}
					item.addEventListener("click", (event: MouseEvent) => {
						event.stopPropagation();
						this.searchQuery = "";
						searchInput.value = "";
						resultsDropdown.removeClass("is-open");
						this.focusAndInspectPerson(person.id, true);
					});
				}
			}
			resultsDropdown.addClass("is-open");
		};

		searchInput.addEventListener("input", () => {
			this.searchQuery = searchInput.value;
			updateSearchResults();
		});
		searchInput.addEventListener("focus", () => {
			if (this.searchQuery.trim()) updateSearchResults();
		});
		searchInput.addEventListener("keydown", (event: KeyboardEvent) => {
			if (event.key === "Escape") {
				this.searchQuery = "";
				searchInput.value = "";
				resultsDropdown.removeClass("is-open");
			} else if (event.key === "Enter") {
				const firstItem = resultsDropdown.querySelector(".people-graph-search-item") as HTMLElement | null;
				if (firstItem) firstItem.click();
			}
		});

		// Overlay toggles (work across all layouts)
		const overlayGroup = mainRow.createDiv({ cls: "people-graph-overlay-group" });

		const addToggle = (
			label: string,
			active: boolean,
			onClick: () => void,
			extraCls?: string,
		) => {
			const btn = overlayGroup.createEl("button", {
				cls: `people-graph-toggle-btn${active ? " is-active" : ""}${extraCls ? ` ${extraCls}` : ""}`,
				text: label,
			});
			btn.addEventListener("click", onClick);
		};

		addToggle("立场着色", this.viewState.showStance, () => {
			this.viewState.showStance = !this.viewState.showStance;
			this.renderCurrentState();
		});

		// Circle highlight dropdown right next to Stance coloring
		const circles = collectCircles(this.cachedPeople);
		const circleAnchor = overlayGroup.createDiv({ cls: "people-graph-circle-dropdown" });
		this.circleMenuAnchorEl = circleAnchor;

		const activeCount = this.viewState.activeCircles.length;
		const arrow = this.circleMenuOpen ? "▴" : "▾";
		const circleBtnLabel =
			activeCount > 0 ? `圈子高亮 (${activeCount}) ${arrow}` : `圈子高亮 ${arrow}`;
		const circleBtn = circleAnchor.createEl("button", {
			cls: `people-graph-toggle-btn${activeCount > 0 || this.circleMenuOpen ? " is-active" : ""}`,
			text: circleBtnLabel,
		});
		circleBtn.addEventListener("click", (event: MouseEvent) => {
			event.stopPropagation();
			this.circleMenuOpen = !this.circleMenuOpen;
			this.renderToolbar();
		});

		if (this.circleMenuOpen) {
			const popover = circleAnchor.createDiv({ cls: "people-graph-circle-popover" });
			popover.addEventListener("click", (event: MouseEvent) => event.stopPropagation());

			const header = popover.createDiv({ cls: "people-graph-circle-popover-header" });
			header.createSpan({ text: "圈子高亮（支持多选）" });
			if (activeCount > 0) {
				const clearBtn = header.createEl("button", {
					cls: "people-graph-circle-popover-clear",
					text: "清除",
				});
				clearBtn.addEventListener("click", () => {
					this.viewState.activeCircles = [];
					this.renderCurrentState();
				});
			}

			if (circles.length === 0) {
				popover.createDiv({
					cls: "people-graph-circle-empty-hint",
					text: "暂无圈子。右键人物 → 编辑人物详情 → 添加 circles/圈子 字段。",
				});
			} else {
				const listEl = popover.createDiv({ cls: "people-graph-circle-popover-list" });
				for (const circle of circles) {
					const isActive = this.viewState.activeCircles.indexOf(circle.name) !== -1;
					const chip = listEl.createEl("button", {
						cls: `people-graph-circle-chip${isActive ? " is-active" : ""}`,
					});
					const dot = chip.createSpan({ cls: "people-graph-circle-dot" });
					dot.style.backgroundColor = circle.color;
					chip.createSpan({ text: `${circle.name} (${circle.count})` });
					if (isActive) {
						chip.style.borderColor = circle.color;
					}
					chip.addEventListener("click", () => {
						const idx = this.viewState.activeCircles.indexOf(circle.name);
						if (idx !== -1) {
							this.viewState.activeCircles.splice(idx, 1);
						} else {
							this.viewState.activeCircles.push(circle.name);
						}
						this.renderCurrentState();
					});
				}
			}
		}

		addToggle("话语权", this.viewState.showPower, () => {
			this.viewState.showPower = !this.viewState.showPower;
			this.renderCurrentState();
		});

		// Smart collapse/expand button in Hierarchy view
		if (this.viewState.layout === "hierarchy") {
			if (this.viewState.collapsedIds.size > 0) {
				addToggle("全部展开", false, () => {
					this.viewState.collapsedIds.clear();
					this.renderCurrentState();
				});
			} else {
				const selfPerson = findSelfPerson(this.cachedPeople, this.plugin.settings.centerLabel);
				const collapsibleIds = getCollapsibleSubtreeIdsAtOrBelowSelf(
					this.cachedPeople,
					selfPerson,
				);
				if (collapsibleIds.length > 0) {
					addToggle("收起下属", false, () => {
						for (const id of collapsibleIds) {
							this.viewState.collapsedIds.add(id);
						}
						this.renderCurrentState();
					});
				}
			}
		}

		addToggle(
			this.viewState.anonymize ? "已脱敏" : "脱敏模式",
			this.viewState.anonymize,
			() => {
				this.viewState.anonymize = !this.viewState.anonymize;
				if (this.viewState.anonymize) {
					this.inspectorRevealCircles = false;
				}
				this.renderCurrentState();
			},
			"people-graph-anonymize-btn",
		);

		// Row 2: Stance legend only
		if (this.viewState.showStance) {
			const subRow = this.toolbarEl.createDiv({ cls: "people-graph-toolbar-subrow" });
			const legendWrap = subRow.createDiv({ cls: "people-graph-stance-legend" });
			for (const stance of STANCE_LEGEND_ITEMS) {
				const item = legendWrap.createSpan({ cls: "people-graph-legend-item" });
				const dot = item.createSpan({ cls: "people-graph-legend-dot" });
				dot.style.backgroundColor = stanceColor(stance);
				item.createSpan({ text: stanceLabel(stance) });
			}
		}
	}

	private renderInspector(): void {
		if (!this.inspectorEl) return;
		if (!this.inspectedPersonId) {
			this.inspectorEl.removeClass("is-open");
			this.inspectorEl.empty();
			return;
		}
		const person = this.cachedPeople.find((p) => p.id === this.inspectedPersonId);
		if (!person) {
			this.inspectedPersonId = null;
			this.inspectorEl.removeClass("is-open");
			this.inspectorEl.empty();
			return;
		}

		this.inspectorEl.addClass("is-open");
		renderInspectorPanel(
			this.inspectorEl,
			person,
			this.cachedPeople,
			this.plugin.settings,
			this.viewState,
			this.inspectorRevealCircles,
			this.app,
			{
				onClose: () => {
					this.inspectedPersonId = null;
					this.viewState.focusedPersonId = null;
					this.inspectorRevealCircles = false;
					this.stageEl
						?.querySelectorAll(".people-graph-focus-ring")
						.forEach((el) => el.setAttribute("display", "none"));
					this.renderInspector();
				},
				onSelectPerson: (personId) => {
					this.focusAndInspectPerson(personId, this.viewState.layout === "hierarchy");
				},
				onEditPerson: (target) => this.openEditModal(target),
				onComparePeer: (personId) => {
					this.viewState.comparePeerIds = [personId];
					this.viewState.layout = "peer-compare";
					this.renderCurrentState();
				},
				onToggleReachPath: (personId) => {
					this.setReachTarget(
						this.viewState.reachTargetId === personId ? null : personId,
						true,
					);
				},
				onLocateInHierarchy: (personId) => {
					this.uncollapseAncestors(personId);
					this.viewState.focusedPersonId = personId;
					this.inspectedPersonId = personId;
					this.inspectorRevealCircles = false;
					this.viewState.layout = "hierarchy";
					this.renderCurrentState();
				},
				onToggleRevealCircles: () => {
					this.inspectorRevealCircles = !this.inspectorRevealCircles;
					this.renderInspector();
				},
			},
		);
	}

	private openInspectorOnly(personId: string): void {
		this.viewState.focusedPersonId = personId;
		if (this.inspectedPersonId !== personId) {
			this.inspectedPersonId = personId;
			this.inspectorRevealCircles = false;
		}
		this.renderInspector();
	}

	private uncollapseAncestors(personId: string): void {
		const ancestors = getAncestorIds(this.cachedPeople, personId);
		for (const id of ancestors) {
			this.viewState.collapsedIds.delete(id);
		}
	}

	private focusAndInspectPerson(personId: string, rerenderGraph: boolean): void {
		this.inspectedPersonId = personId;
		this.inspectorRevealCircles = false;
		this.viewState.focusedPersonId = personId;
		this.uncollapseAncestors(personId);
		if (rerenderGraph) {
			this.renderCurrentState();
		} else {
			this.renderInspector();
		}
	}

	private setReachTarget(personId: string | null, switchToHierarchy: boolean): void {
		this.viewState.reachTargetId = personId;
		if (personId) {
			// Auto-uncollapse all nodes along the shortest path so the route is never hidden
			const selfPerson = findSelfPerson(this.cachedPeople, this.plugin.settings.centerLabel);
			if (selfPerson.id !== "__self__") {
				this.uncollapseAncestors(selfPerson.id);
				this.uncollapseAncestors(personId);
				const steps = findShortestReachPath(this.cachedPeople, selfPerson.id, personId);
				if (steps) {
					for (const step of steps) {
						this.uncollapseAncestors(step.toId);
					}
				}
			}
			if (switchToHierarchy) {
				this.viewState.layout = "hierarchy";
				this.viewState.focusedPersonId = null; // fit full path in view
			}
		}
		this.renderCurrentState();
	}

	private openEditModal(person: PersonNode): void {
		new PersonDetailsModal(this.app, person, this.cachedPeople, () => {
			void this.render();
		}).open();
	}

	private renderCurrentState(): void {
		if (!this.stageEl) return;
		stopActiveSimulation(this.stageEl);
		this.stageEl.removeClass("people-graph-peer-root");

		this.renderToolbar();

		const people = this.cachedPeople;
		const settings = this.plugin.settings;

		if (this.viewState.layout === "hierarchy") {
			renderHierarchyGraph(this.stageEl, people, settings, this.viewState, this.app, {
				onEditPerson: (person) => this.openEditModal(person),
				onToggleCollapse: (personId) => {
					if (this.viewState.collapsedIds.has(personId)) {
						this.viewState.collapsedIds.delete(personId);
					} else {
						this.viewState.collapsedIds.add(personId);
					}
					this.renderCurrentState();
				},
				onComparePeer: (personId) => {
					this.viewState.comparePeerIds = [personId];
					this.viewState.layout = "peer-compare";
					this.renderCurrentState();
				},
				onSetReachTarget: (personId) => {
					this.setReachTarget(personId, false);
				},
				onFocusPerson: (personId) => {
					this.viewState.focusedPersonId = personId;
				},
				onSelectPerson: (personId) => {
					this.openInspectorOnly(personId);
				},
			});
			this.renderInspector();
			return;
		}

		if (this.viewState.layout === "peer-compare") {
			const selfPerson = findSelfPerson(people, settings.centerLabel);
			const candidates = getCandidatePeers(people, selfPerson);
			const validIds = new Set<string>(candidates.map((c) => c.id));
			this.viewState.comparePeerIds = this.viewState.comparePeerIds.filter((id) =>
				validIds.has(id),
			);
			if (this.viewState.comparePeerIds.length === 0 && candidates.length > 0) {
				this.viewState.comparePeerIds = [candidates[0].id];
			}

			renderPeerComparison(this.stageEl, people, settings, this.viewState, this.app, {
				onEditPerson: (person) => this.openEditModal(person),
				onTogglePeerSelection: (peerId) => {
					const idx = this.viewState.comparePeerIds.indexOf(peerId);
					if (idx !== -1) {
						if (this.viewState.comparePeerIds.length > 1) {
							this.viewState.comparePeerIds.splice(idx, 1);
						}
					} else {
						this.viewState.comparePeerIds.push(peerId);
					}
					this.renderCurrentState();
				},
				onSelectSinglePeer: (peerId) => {
					this.viewState.comparePeerIds = [peerId];
					this.renderCurrentState();
				},
				onLocateInHierarchy: (personId) => {
					this.uncollapseAncestors(personId);
					this.viewState.focusedPersonId = personId;
					this.inspectedPersonId = personId;
					this.inspectorRevealCircles = false;
					this.viewState.layout = "hierarchy";
					this.renderCurrentState();
				},
				onSelectPerson: (personId) => {
					this.openInspectorOnly(personId);
				},
			});
			this.renderInspector();
			return;
		}

		renderGraph(this.stageEl, people, settings, this.viewState, this.app, {
			onEditPerson: (person) => this.openEditModal(person),
			onComparePeer: (personId) => {
				this.viewState.comparePeerIds = [personId];
				this.viewState.layout = "peer-compare";
				this.renderCurrentState();
			},
			onLocateInHierarchy: (personId) => {
				this.uncollapseAncestors(personId);
				this.viewState.focusedPersonId = personId;
				this.inspectedPersonId = personId;
				this.inspectorRevealCircles = false;
				this.viewState.layout = "hierarchy";
				this.renderCurrentState();
			},
			onSelectPerson: (personId) => {
				this.openInspectorOnly(personId);
			},
		});
		this.renderInspector();
	}

	private scheduleFreshRender(path: string): void {
		this.pendingModifiedPaths.add(path);
		if (this.freshTimer !== null) window.clearTimeout(this.freshTimer);
		this.freshTimer = window.setTimeout(() => {
			this.freshTimer = null;
			void this.renderFreshFiles();
		}, 150);
	}

	private async renderFreshFiles(): Promise<void> {
		const paths = [...this.pendingModifiedPaths];
		this.pendingModifiedPaths.clear();
		if (paths.length === 0) return;

		const overrides = new Map<string, Record<string, unknown> | null>();
		await Promise.all(
			paths.map(async (path) => {
				const file = this.app.vault.getAbstractFileByPath(path);
				if (!(file instanceof TFile)) return;
				try {
					const content = await this.app.vault.read(file);
					overrides.set(path, parseFrontmatterFromContent(content));
				} catch (error) {
					console.error("People Graph: failed to read modified note", error);
				}
			}),
		);

		if (overrides.size > 0) {
			await this.enqueueRender(overrides);
		}
	}

	private scheduleMetadataRender(): void {
		if (this.metadataTimer !== null) window.clearTimeout(this.metadataTimer);
		this.metadataTimer = window.setTimeout(() => {
			this.metadataTimer = null;
			void this.render();
		}, 100);
	}

	// eslint-disable-next-line @typescript-eslint/require-await -- Obsidian API requires async signature
	async onClose(): Promise<void> {
		if (this.freshTimer !== null) window.clearTimeout(this.freshTimer);
		if (this.metadataTimer !== null) window.clearTimeout(this.metadataTimer);
		this.freshTimer = null;
		this.metadataTimer = null;
		this.pendingModifiedPaths.clear();

		if (this.stageEl) {
			stopActiveSimulation(this.stageEl);
		}
		const container = this.containerEl.children[1] as HTMLElement;
		container.empty();
	}
}
