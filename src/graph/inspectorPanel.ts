import { TFile } from "obsidian";
import type { App } from "obsidian";
import type {
	GraphViewState,
	PeopleGraphSettings,
	PersonNode,
} from "../types";
import {
	buildAnonymizedNameMap,
	closenessDescription,
	formatStrengthToken,
	getDisplayName,
	powerBadgeColor,
	powerLabel,
	stanceColor,
	stanceLabel,
	strengthColor,
} from "../utils";
import {
	buildPersonLookup,
	findSelfPerson,
	findShortestReachPath,
	getAllPersonConnections,
	getDirectReports,
	resolvePersonRef,
} from "./graphModel";

export interface InspectorCallbacks {
	onClose: () => void;
	onSelectPerson: (personId: string) => void;
	onEditPerson: (person: PersonNode) => void;
	onComparePeer: (personId: string) => void;
	onToggleReachPath: (personId: string) => void;
	onLocateInHierarchy: (personId: string) => void;
	onToggleRevealCircles: () => void;
}

export function renderInspectorPanel(
	container: HTMLElement,
	person: PersonNode,
	people: PersonNode[],
	settings: PeopleGraphSettings,
	state: GraphViewState,
	revealCircles: boolean,
	app: App,
	callbacks: InspectorCallbacks,
): void {
	container.empty();
	const codeMap = buildAnonymizedNameMap(people);
	const lookup = buildPersonLookup(people);
	const selfPerson = findSelfPerson(people, settings.centerLabel);
	const displayName = getDisplayName(person, state.anonymize, codeMap);

	// 1. Header
	const header = container.createDiv({ cls: "people-graph-inspector-header" });
	const identity = header.createDiv({ cls: "people-graph-inspector-identity" });

	const avatarEl = identity.createDiv({ cls: "people-graph-inspector-avatar" });
	avatarEl.style.borderColor = state.showStance ? stanceColor(person.stance) : "var(--background-modifier-border, #cbd5e1)";
	if (person.photoDataUri && !state.anonymize) {
		avatarEl.createEl("img", {
			attr: { src: person.photoDataUri, alt: displayName },
		});
	} else {
		avatarEl.createSpan({ text: displayName.slice(0, 1) });
	}

	const titleWrap = identity.createDiv({ cls: "people-graph-inspector-title-wrap" });
	const nameRow = titleWrap.createDiv({ cls: "people-graph-inspector-name-row" });
	nameRow.createSpan({
		cls: "people-graph-inspector-name",
		text: person.isSelf && !state.anonymize ? `${displayName} (我)` : displayName,
	});

	const metaParts = [person.role, person.level, person.department ?? person.company].filter(Boolean);
	if (metaParts.length > 0) {
		titleWrap.createDiv({
			cls: "people-graph-inspector-meta",
			text: metaParts.join(" · "),
		});
	}

	const closeBtn = header.createEl("button", {
		cls: "people-graph-inspector-close",
		text: "×",
		attr: { "aria-label": "关闭详情面板", title: "关闭" },
	});
	closeBtn.addEventListener("click", () => callbacks.onClose());

	// 2. Action Bar
	const actions = container.createDiv({ cls: "people-graph-inspector-actions" });
	const addActionBtn = (label: string, onClick: () => void, primary = false, active = false) => {
		const btn = actions.createEl("button", {
			cls: `people-graph-inspector-btn${primary ? " mod-cta" : ""}${active ? " is-active" : ""}`,
			text: label,
		});
		btn.addEventListener("click", onClick);
	};

	const file = app.vault.getAbstractFileByPath(person.id);
	if (file instanceof TFile) {
		addActionBtn("打开笔记", () => {
			void app.workspace.getLeaf("tab").openFile(file);
		});
	}
	addActionBtn("编辑详情", () => callbacks.onEditPerson(person));

	if (!person.isSelf) {
		addActionBtn("Peer 对比", () => callbacks.onComparePeer(person.id));
		const isReachActive = state.reachTargetId === person.id;
		addActionBtn(
			isReachActive ? "清除触达" : "触达路径",
			() => callbacks.onToggleReachPath(person.id),
			false,
			isReachActive,
		);
	}
	if (state.layout !== "hierarchy") {
		addActionBtn("树中定位", () => callbacks.onLocateInHierarchy(person.id));
	}

	// Scrollable Body
	const body = container.createDiv({ cls: "people-graph-inspector-body" });

	// 3. Signals (Power, Stance, Closeness, Team Size)
	const signalSection = body.createDiv({ cls: "people-graph-inspector-section" });
	signalSection.createDiv({ cls: "people-graph-inspector-section-title", text: "晋升态势" });

	const badgesRow = signalSection.createDiv({ cls: "people-graph-inspector-badges" });

	const powerPill = badgesRow.createSpan({
		cls: "people-graph-inspector-pill",
		text: `话语权：${powerLabel(person.power)}`,
	});
	if (person.power !== "normal") {
		powerPill.style.backgroundColor = powerBadgeColor(person.power);
		powerPill.style.color = "#ffffff";
		powerPill.style.borderColor = powerBadgeColor(person.power);
	}

	const stancePill = badgesRow.createSpan({
		cls: "people-graph-inspector-pill",
		text: `立场：${stanceLabel(person.stance)}`,
	});
	stancePill.style.borderColor = stanceColor(person.stance);
	stancePill.style.color = stanceColor(person.stance);

	if (person.teamSize !== undefined) {
		badgesRow.createSpan({
			cls: "people-graph-inspector-pill",
			text: `管辖 ${person.teamSize} 人`,
		});
	}

	badgesRow.createSpan({
		cls: "people-graph-inspector-pill",
		text: `亲密度 ${person.closeness}/10 (${closenessDescription(person.closeness)})`,
	});

	// 4. Reachability Analysis from Self
	if (!person.isSelf) {
		const reachSection = body.createDiv({ cls: "people-graph-inspector-section" });
		reachSection.createDiv({ cls: "people-graph-inspector-section-title", text: "向上 / 横向触达分析" });

		if (selfPerson.id === "__self__") {
			reachSection.createDiv({
				cls: "people-graph-inspector-muted",
				text: "请在你的个人笔记中设置 is_self: true 以自动计算触达路径。",
			});
		} else {
			const steps = findShortestReachPath(people, selfPerson.id, person.id);
			if (!steps) {
				const alertBox = reachSection.createDiv({ cls: "people-graph-inspector-alert" });
				alertBox.setText("当前无连通路径（属于触达盲区，建议梳理中间引荐人或合作切入点）。");
			} else if (steps.length > 0) {
				const pathWrap = reachSection.createDiv({ cls: "people-graph-inspector-path" });
				pathWrap.createSpan({
					cls: "people-graph-inspector-path-node",
					text: getDisplayName(selfPerson, state.anonymize, codeMap),
				});
				for (const step of steps) {
					pathWrap.createSpan({
						cls: "people-graph-inspector-path-via",
						text: `—(${step.via})→`,
					});
					const nextPerson = people.find((p) => p.id === step.toId);
					if (nextPerson) {
						const nodeBtn = pathWrap.createEl("button", {
							cls: "people-graph-inspector-path-link",
							text: getDisplayName(nextPerson, state.anonymize, codeMap),
						});
						nodeBtn.addEventListener("click", () => callbacks.onSelectPerson(nextPerson.id));
					}
				}
			}
		}
	}

	// 5. Org Reporting Lines
	const mgr = resolvePersonRef(lookup, person.manager);
	const dottedMgr = resolvePersonRef(lookup, person.dottedManager);
	const directReports = getDirectReports(people, person.id);

	if (mgr || dottedMgr || directReports.length > 0) {
		const orgSection = body.createDiv({ cls: "people-graph-inspector-section" });
		orgSection.createDiv({ cls: "people-graph-inspector-section-title", text: "汇报关系" });

		const renderPersonChip = (parent: HTMLElement, target: PersonNode, prefix?: string) => {
			const chip = parent.createEl("button", { cls: "people-graph-inspector-person-chip" });
			const label = getDisplayName(target, state.anonymize, codeMap);
			chip.setText(prefix ? `${prefix}: ${label}` : label);
			chip.addEventListener("click", () => callbacks.onSelectPerson(target.id));
		};

		if (mgr || dottedMgr) {
			const upRow = orgSection.createDiv({ cls: "people-graph-inspector-chip-list" });
			if (mgr) renderPersonChip(upRow, mgr, "实线上级");
			if (dottedMgr) renderPersonChip(upRow, dottedMgr, "虚线上级");
		}

		if (directReports.length > 0) {
			const downLabel = orgSection.createDiv({
				cls: "people-graph-inspector-sub-label",
				text: `已建档直属下属 (${directReports.length})`,
			});
			void downLabel;
			const downRow = orgSection.createDiv({ cls: "people-graph-inspector-chip-list" });
			for (const rep of directReports) {
				renderPersonChip(downRow, rep);
			}
		}
	}

	// 6. Relationships (bidirectional merged)
	const connections = getAllPersonConnections(people, person.id);
	const relSection = body.createDiv({ cls: "people-graph-inspector-section" });
	relSection.createDiv({
		cls: "people-graph-inspector-section-title",
		text: `关联关系 (${connections.length})`,
	});

	if (connections.length === 0) {
		relSection.createDiv({
			cls: "people-graph-inspector-muted",
			text: "暂无关系记录，可点击上方「编辑详情」补充。",
		});
	} else {
		const relList = relSection.createDiv({ cls: "people-graph-inspector-rel-list" });
		for (const conn of connections) {
			const row = relList.createDiv({ cls: "people-graph-inspector-rel-row" });
			const targetBtn = row.createEl("button", {
				cls: "people-graph-inspector-rel-target",
				text: getDisplayName(conn.other, state.anonymize, codeMap),
			});
			targetBtn.addEventListener("click", () => callbacks.onSelectPerson(conn.other.id));

			const strengthBadge = row.createSpan({
				cls: "people-graph-inspector-rel-strength",
				text: conn.strength !== 0 ? formatStrengthToken(conn.strength) : "0",
			});
			strengthBadge.style.color = strengthColor(conn.strength);

			if (conn.labels.length > 0) {
				row.createSpan({
					cls: "people-graph-inspector-rel-labels",
					text: conn.labels.join(" · "),
				});
			}
		}
	}

	// 7. Circles (privacy-guarded: only revealed when activeCircles is on or explicitly clicked)
	if (person.circles.length > 0 && !state.anonymize) {
		const circleSection = body.createDiv({ cls: "people-graph-inspector-section" });
		const headerRow = circleSection.createDiv({ cls: "people-graph-inspector-section-row" });
		headerRow.createDiv({
			cls: "people-graph-inspector-section-title",
			text: `所属圈子 (${person.circles.length})`,
		});

		const shouldShowNames = state.activeCircles.length > 0 || revealCircles;
		if (state.activeCircles.length === 0) {
			const toggleBtn = headerRow.createEl("button", {
				cls: "people-graph-inspector-mini-btn",
				text: revealCircles ? "隐藏" : "点击显示",
			});
			toggleBtn.addEventListener("click", () => callbacks.onToggleRevealCircles());
		}

		if (shouldShowNames) {
			const list = circleSection.createDiv({ cls: "people-graph-inspector-chip-list" });
			for (const c of person.circles) {
				list.createSpan({ cls: "people-graph-inspector-pill", text: c });
			}
		} else {
			circleSection.createDiv({
				cls: "people-graph-inspector-muted",
				text: "默认隐藏圈子名称以防泄露，点击右侧「点击显示」查看。",
			});
		}
	}

	// 8. Facts & Remarks (hidden in anonymize mode)
	const remarksSection = body.createDiv({ cls: "people-graph-inspector-section" });
	remarksSection.createDiv({ cls: "people-graph-inspector-section-title", text: "事实与备注" });

	if (state.anonymize) {
		remarksSection.createDiv({
			cls: "people-graph-inspector-muted",
			text: "已开启脱敏模式，敏感备注已隐藏。",
		});
	} else if (person.remarks.length === 0 && person.relationTags.length === 0) {
		remarksSection.createDiv({
			cls: "people-graph-inspector-muted",
			text: "暂无备注，建议记录客观共事事实与关键互动。",
		});
	} else {
		if (person.relationTags.length > 0) {
			const tagLine = remarksSection.createDiv({ cls: "people-graph-inspector-chip-list" });
			for (const tag of person.relationTags) {
				tagLine.createSpan({ cls: "people-graph-inspector-pill", text: tag });
			}
		}
		if (person.remarks.length > 0) {
			const ul = remarksSection.createEl("ul", { cls: "people-graph-inspector-remarks" });
			for (const remark of person.remarks) {
				ul.createEl("li", { text: remark });
			}
		}
	}
}
