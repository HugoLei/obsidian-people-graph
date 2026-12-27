import { App, Modal, Notice, Setting, TFile } from "obsidian";
import type {
	PersonNode,
	PowerLevel,
	RelationshipStrength,
	StanceType,
} from "./types";
import {
	closenessDescription,
	dedupeLabels,
	formatStrengthToken,
	inferStrengthFromLabels,
	splitLabels,
	stripWikilink,
} from "./utils";

interface EditableRelationship {
	target: string;
	labelsText: string;
	strength: RelationshipStrength;
	explicitStrength: boolean;
}

const ALIAS_KEYS = [
	"remark",
	"备注",
	"relation_tags",
	"relationshipTags",
	"关系标签",
	"relations",
	"关系",
	"亲密程度",
	"dept",
	"部门",
	"grade",
	"职级",
	"reports_to",
	"reportsTo",
	"上级",
	"汇报对象",
	"dottedManager",
	"虚线上级",
	"teamSize",
	"团队规模",
	"influence",
	"话语权",
	"立场",
	"circle",
	"factions",
	"faction",
	"圈子",
	"阵营",
];

export class PersonDetailsModal extends Modal {
	private person: PersonNode;
	private people: PersonNode[];
	private onSaved?: () => void;

	private department: string;
	private role: string;
	private level: string;
	private manager: string;
	private dottedManager: string;
	private teamSizeText: string;
	private power: PowerLevel;
	private stance: StanceType;
	private circles: string[];

	private closeness: number;
	private remarks: string[];
	private relationTags: string[];
	private relationships: EditableRelationship[];
	private peopleDatalistId: string;

	constructor(
		app: App,
		person: PersonNode,
		people: PersonNode[],
		onSaved?: () => void,
	) {
		super(app);
		this.person = person;
		this.people = people;
		this.onSaved = onSaved;

		this.department = person.department ?? "";
		this.role = person.role ?? "";
		this.level = person.level ?? "";
		this.manager = person.manager ?? "";
		this.dottedManager = person.dottedManager ?? "";
		this.teamSizeText =
			person.teamSize !== undefined ? String(person.teamSize) : "";
		this.power = person.power;
		this.stance = person.stance;
		this.circles = [...person.circles];

		this.closeness = person.closeness;
		this.remarks = [...person.remarks];
		this.relationTags = [...person.relationTags];
		this.relationships = person.relationships.map((relationship) => ({
			target: relationship.target,
			labelsText: relationship.labels.join(", "),
			strength: relationship.strength,
			explicitStrength: !!relationship.explicitStrength,
		}));
		this.peopleDatalistId = `people-graph-people-${Date.now()}`;
	}

	onOpen(): void {
		this.modalEl.addClass("people-graph-edit-modal");
		this.titleEl.setText(`编辑人物：${this.person.name}`);
		this.contentEl.empty();

		const datalist = this.contentEl.createEl("datalist", {
			attr: { id: this.peopleDatalistId },
		});
		for (const person of this.people) {
			if (person.id === this.person.id) continue;
			const noteName =
				person.id.replace(/\.md$/, "").split("/").pop() ?? person.name;
			datalist.createEl("option", {
				attr: { value: noteName },
				text: person.name,
			});
		}

		this.renderOrgSection();
		this.renderPromotionSection();
		this.renderCirclesSection();
		this.renderRelationshipsSection();
		this.renderClosenessSection();
		this.renderRelationTagsSection();
		this.renderRemarksSection();
		this.renderFooter();
	}

	onClose(): void {
		this.contentEl.empty();
	}

	private createSection(title: string): HTMLElement {
		const section = this.contentEl.createDiv({ cls: "people-graph-modal-section" });
		section.createEl("h4", { text: title });
		return section;
	}

	private renderOrgSection(): void {
		const section = this.createSection("组织架构与汇报线");

		new Setting(section)
			.setName("部门 / 业务线")
			.addText((text) =>
				text
					.setPlaceholder("例如：基础架构部")
					.setValue(this.department)
					.onChange((value) => {
						this.department = value;
					}),
			);

		new Setting(section)
			.setName("职位 / 角色")
			.addText((text) =>
				text
					.setPlaceholder("例如：技术总监")
					.setValue(this.role)
					.onChange((value) => {
						this.role = value;
					}),
			);

		new Setting(section)
			.setName("职级")
			.setDesc("用于识别同级 Peer（如 P8 / M3 / 总监）")
			.addText((text) =>
				text
					.setPlaceholder("例如：P8")
					.setValue(this.level)
					.onChange((value) => {
						this.level = value;
					}),
			);

		new Setting(section)
			.setName("实线汇报上级 (manager)")
			.setDesc("用于构建组织层级树")
			.addText((text) => {
				text
					.setPlaceholder("输入上级人物名称")
					.setValue(this.manager)
					.onChange((value) => {
						this.manager = value;
					});
				text.inputEl.setAttribute("list", this.peopleDatalistId);
			});

		new Setting(section)
			.setName("虚线汇报上级 (dotted_manager)")
			.setDesc("可选，以虚线弧线叠加展示")
			.addText((text) => {
				text
					.setPlaceholder("可选：虚线汇报人")
					.setValue(this.dottedManager)
					.onChange((value) => {
						this.dottedManager = value;
					});
				text.inputEl.setAttribute("list", this.peopleDatalistId);
			});

		new Setting(section)
			.setName("管辖团队规模 (team_size)")
			.setDesc("不必把所有下属都建档，填人数即可在树中对比兵力规模")
			.addText((text) =>
				text
					.setPlaceholder("例如：28")
					.setValue(this.teamSizeText)
					.onChange((value) => {
						this.teamSizeText = value;
					}),
			);
	}

	private renderPromotionSection(): void {
		const section = this.createSection("晋升话语权与立场");

		new Setting(section)
			.setName("晋升话语权 (power)")
			.addDropdown((dropdown) =>
				dropdown
					.addOption("decision", "拍板人 (Decision Maker)")
					.addOption("committee", "晋升评委 (Committee)")
					.addOption("influencer", "强影响者 / 关键合作方 (Influencer)")
					.addOption("normal", "普通 (Normal)")
					.setValue(this.power)
					.onChange((value) => {
						this.power = value as PowerLevel;
					}),
			);

		new Setting(section)
			.setName("对我的立场 (stance)")
			.setDesc("决定「立场着色」外环颜色及 Peer 博弈基准")
			.addDropdown((dropdown) =>
				dropdown
					.addOption("sponsor", "强支持 / 靠山 (Sponsor)")
					.addOption("ally", "友善 / 支持 (Ally)")
					.addOption("neutral", "中立 / 观望 (Neutral)")
					.addOption("rival_leaning", "偏向对手 (Rival-leaning)")
					.addOption("peer_rival", "核心竞争 Peer (Peer Rival)")
					.addOption("blocker", "阻力 / 反对 (Blocker)")
					.setValue(this.stance)
					.onChange((value) => {
						this.stance = value as StanceType;
					}),
			);
	}

	private renderCirclesSection(): void {
		const section = this.createSection("所属圈子 / 派系 (circles)");
		section.createDiv({
			cls: "people-graph-section-desc",
			text: "支持一人多圈，例如：大老板嫡系、前司系、技术委员会、核心项目组。",
		});

		const existingCircles = new Set<string>();
		for (const p of this.people) {
			for (const c of p.circles) existingCircles.add(c);
		}
		const circleDatalistId = `people-graph-circles-${Date.now()}`;
		const circleDatalist = section.createEl("datalist", {
			attr: { id: circleDatalistId },
		});
		for (const c of existingCircles) {
			circleDatalist.createEl("option", { attr: { value: c } });
		}

		const chipsEl = section.createDiv({ cls: "people-graph-tag-editor" });
		const inputRow = section.createDiv({ cls: "people-graph-tag-input-row" });
		const circleInput = inputRow.createEl("input", {
			attr: {
				type: "text",
				placeholder: "输入圈子名按回车添加（逗号可分隔多个）",
				list: circleDatalistId,
			},
		});
		const addButton = inputRow.createEl("button", { text: "添加" });

		const renderChips = () => {
			chipsEl.empty();
			if (this.circles.length === 0) {
				chipsEl.createSpan({ cls: "people-graph-tag-empty", text: "暂无圈子标签" });
				return;
			}
			this.circles.forEach((circle, index) => {
				const chip = chipsEl.createSpan({ cls: "people-graph-chip" });
				chip.createSpan({ text: circle });
				const removeButton = chip.createEl("button", {
					cls: "people-graph-chip-remove",
					text: "×",
				});
				removeButton.setAttribute("aria-label", `Remove ${circle}`);
				removeButton.addEventListener("click", () => {
					this.circles.splice(index, 1);
					renderChips();
				});
			});
		};

		const addCircles = () => {
			const values = splitLabels(circleInput.value);
			if (values.length === 0) return;
			this.circles = dedupeLabels([...this.circles, ...values]);
			circleInput.value = "";
			renderChips();
		};

		addButton.addEventListener("click", addCircles);
		circleInput.addEventListener("keydown", (event) => {
			if (event.key === "Enter") {
				event.preventDefault();
				addCircles();
			}
		});
		renderChips();
	}

	private renderClosenessSection(): void {
		const section = this.createSection("与我的亲密程度 (closeness)");
		const closenessSetting = new Setting(section)
			.setName("亲密度")
			.setDesc(
				`当前 ${this.closeness}/10 (${closenessDescription(this.closeness)})，用于关系网络视图。`,
			);

		closenessSetting.addSlider((slider) =>
			slider
				.setLimits(1, 10, 1)
				.setValue(this.closeness)
				.setDynamicTooltip()
				.onChange((value) => {
					this.closeness = value;
					closenessSetting.setDesc(
						`当前 ${value}/10 (${closenessDescription(value)})，用于关系网络视图。`,
					);
				}),
		);
	}

	private renderRelationTagsSection(): void {
		const section = this.createSection("与我的直接关系标签 (relationTags)");
		section.createDiv({
			cls: "people-graph-section-desc",
			text: "例如：校友、老乡、前同事、导师。",
		});

		const chipsEl = section.createDiv({ cls: "people-graph-tag-editor" });
		const inputRow = section.createDiv({ cls: "people-graph-tag-input-row" });
		const tagInput = inputRow.createEl("input", {
			attr: { type: "text", placeholder: "输入标签按回车添加" },
		});
		const addButton = inputRow.createEl("button", { text: "添加" });

		const renderChips = () => {
			chipsEl.empty();
			if (this.relationTags.length === 0) {
				chipsEl.createSpan({ cls: "people-graph-tag-empty", text: "暂无标签" });
				return;
			}
			this.relationTags.forEach((tag, index) => {
				const chip = chipsEl.createSpan({ cls: "people-graph-chip" });
				chip.createSpan({ text: tag });
				const removeButton = chip.createEl("button", {
					cls: "people-graph-chip-remove",
					text: "×",
				});
				removeButton.setAttribute("aria-label", `Remove ${tag}`);
				removeButton.addEventListener("click", () => {
					this.relationTags.splice(index, 1);
					renderChips();
				});
			});
		};

		const addTags = () => {
			const values = splitLabels(tagInput.value);
			if (values.length === 0) return;
			this.relationTags = dedupeLabels([...this.relationTags, ...values]);
			tagInput.value = "";
			renderChips();
		};

		addButton.addEventListener("click", addTags);
		tagInput.addEventListener("keydown", (event) => {
			if (event.key === "Enter") {
				event.preventDefault();
				addTags();
			}
		});
		renderChips();
	}

	private renderRemarksSection(): void {
		const section = this.createSection("关键事实与备注 (remarks)");
		section.createDiv({
			cls: "people-graph-section-desc",
			text: "建议优先记录客观事实（如共事经历、提拔渊源、项目评价）。",
		});
		const remarksList = section.createDiv({ cls: "people-graph-remark-list" });

		const renderRemarks = () => {
			remarksList.empty();
			this.remarks.forEach((remark, index) => {
				const setting = new Setting(remarksList);
				setting.settingEl.addClass("people-graph-remark-row");
				setting.addTextArea((text) => {
					text.inputEl.rows = 2;
					text.inputEl.addClass("people-graph-remark-input");
					text
						.setPlaceholder("记录事实或观察...")
						.setValue(remark)
						.onChange((value) => {
							this.remarks[index] = value;
						});
				});
				setting.addExtraButton((button) => {
					button
						.setIcon("trash")
						.setTooltip("Remove remark")
						.onClick(() => {
							this.remarks.splice(index, 1);
							renderRemarks();
						});
				});
			});

			new Setting(remarksList).addButton((button) =>
				button
					.setButtonText("添加备注")
					.setIcon("plus")
					.onClick(() => {
						this.remarks.push("");
						renderRemarks();
					}),
			);
		};

		renderRemarks();
	}

	private renderRelationshipsSection(): void {
		const section = this.createSection("与他人关系与强弱 (relationships)");
		section.createDiv({
			cls: "people-graph-section-desc",
			text: "记录此人与老板、评委或 Peer 之间的暗线关系与极性强度（用于 Peer 博弈对比）。",
		});

		const relationshipsList = section.createDiv({
			cls: "people-graph-relationship-list",
		});

		const renderRelationships = () => {
			relationshipsList.empty();
			this.relationships.forEach((relationship, index) => {
				const setting = new Setting(relationshipsList);
				setting.settingEl.addClass("people-graph-relationship-row");
				setting.addText((text) => {
					text
						.setPlaceholder("人物名称或路径")
						.setValue(relationship.target)
						.onChange((value) => {
							relationship.target = value;
						});
					text.inputEl.addClass("people-graph-relationship-input");
					text.inputEl.setAttribute("list", this.peopleDatalistId);
				});
				setting.addText((text) => {
					text
						.setPlaceholder("标签，如 嫡系, 前司同事")
						.setValue(relationship.labelsText)
						.onChange((value) => {
							relationship.labelsText = value;
							if (!relationship.explicitStrength) {
								relationship.strength = inferStrengthFromLabels(
									splitLabels(value),
								);
							}
						});
					text.inputEl.addClass("people-graph-relationship-labels");
				});
				setting.addDropdown((dropdown) => {
					dropdown
						.addOption("2", "+2 嫡系/强支持")
						.addOption("1", "+1 友好/合作")
						.addOption("0", "0 普通")
						.addOption("-1", "-1 摩擦/偏冷")
						.addOption("-2", "-2 竞争/冲突")
						.setValue(String(relationship.strength))
						.onChange((value) => {
							relationship.strength = Number(value) as RelationshipStrength;
							relationship.explicitStrength = true;
						});
					dropdown.selectEl.addClass("people-graph-relationship-strength");
				});
				setting.addExtraButton((button) => {
					button
						.setIcon("trash")
						.setTooltip("Remove relationship")
						.onClick(() => {
							this.relationships.splice(index, 1);
							renderRelationships();
						});
				});
			});

			new Setting(relationshipsList).addButton((button) =>
				button
					.setButtonText("添加关系")
					.setIcon("plus")
					.onClick(() => {
						this.relationships.push({
							target: "",
							labelsText: "",
							strength: 0,
							explicitStrength: false,
						});
						renderRelationships();
					}),
			);
		};

		renderRelationships();
	}

	private renderFooter(): void {
		const footer = this.contentEl.createDiv({ cls: "people-graph-modal-footer" });
		const cancelButton = footer.createEl("button", { text: "取消" });
		cancelButton.addEventListener("click", () => this.close());
		const saveButton = footer.createEl("button", { text: "保存", cls: "mod-cta" });
		saveButton.addEventListener("click", () => {
			void this.save();
		});
	}

	private async save(): Promise<void> {
		const file = this.app.vault.getAbstractFileByPath(this.person.id);
		if (!(file instanceof TFile)) {
			new Notice("Could not find the person note.");
			return;
		}

		const remarks = this.remarks
			.map((remark) => remark.trim())
			.filter((remark) => remark.length > 0);
		const relationTags = dedupeLabels(this.relationTags);
		const circles = dedupeLabels(this.circles);

		const department = this.department.trim();
		const role = this.role.trim();
		const level = this.level.trim();
		const manager = stripWikilink(this.manager);
		const dottedManager = stripWikilink(this.dottedManager);
		const parsedTeamSize =
			this.teamSizeText.trim() !== "" && !isNaN(Number(this.teamSizeText.trim()))
				? Math.max(0, Math.round(Number(this.teamSizeText.trim())))
				: undefined;

		const relationshipMap = new Map<
			string,
			{
				target: string;
				labels: string[];
				strength: RelationshipStrength;
				explicitStrength: boolean;
			}
		>();
		for (const row of this.relationships) {
			const target = stripWikilink(row.target);
			if (!target) continue;
			const key = target.toLowerCase();
			const labels = splitLabels(row.labelsText);
			const existing = relationshipMap.get(key);
			if (existing) {
				existing.labels = dedupeLabels([...existing.labels, ...labels]);
				if (row.explicitStrength || Math.abs(row.strength) > Math.abs(existing.strength)) {
					existing.strength = row.strength;
					existing.explicitStrength = existing.explicitStrength || row.explicitStrength;
				}
			} else {
				relationshipMap.set(key, {
					target,
					labels,
					strength: row.strength,
					explicitStrength: row.explicitStrength,
				});
			}
		}
		const relationships = [...relationshipMap.values()];

		try {
			await this.app.fileManager.processFrontMatter(file, (fm) => {
				if (department) fm.department = department;
				else delete fm.department;

				if (role) fm.role = role;
				else delete fm.role;

				if (level) fm.level = level;
				else delete fm.level;

				if (manager) fm.manager = manager;
				else delete fm.manager;

				if (dottedManager) fm.dotted_manager = dottedManager;
				else delete fm.dotted_manager;

				if (parsedTeamSize !== undefined) fm.team_size = parsedTeamSize;
				else delete fm.team_size;

				if (this.power !== "normal") fm.power = this.power;
				else delete fm.power;

				if (this.stance !== "neutral") fm.stance = this.stance;
				else delete fm.stance;

				if (circles.length > 0) fm.circles = circles;
				else delete fm.circles;

				fm.closeness = this.closeness;

				if (remarks.length > 0) fm.remarks = remarks;
				else delete fm.remarks;

				if (relationTags.length > 0) fm.relationTags = relationTags;
				else delete fm.relationTags;

				if (relationships.length > 0) {
					fm.relationships = relationships.map((relationship) => {
						const needsStrength =
							relationship.explicitStrength || relationship.strength !== 0;
						if (relationship.labels.length > 0 && needsStrength) {
							return `${relationship.target} | ${relationship.labels.join(", ")} | ${formatStrengthToken(relationship.strength)}`;
						}
						if (relationship.labels.length > 0) {
							return `${relationship.target} | ${relationship.labels.join(", ")}`;
						}
						if (needsStrength) {
							return `${relationship.target} | ${formatStrengthToken(relationship.strength)}`;
						}
						return relationship.target;
					});
					fm.knows = relationships.map((relationship) => relationship.target);
				} else {
					delete fm.relationships;
					delete fm.knows;
				}

				for (const key of ALIAS_KEYS) {
					delete fm[key];
				}
			});
		} catch (error) {
			console.error("People Graph: failed to save person details", error);
			new Notice("Failed to save person details.");
			return;
		}

		new Notice(`Saved details for ${this.person.name}.`);
		this.onSaved?.();
		this.close();
	}
}
