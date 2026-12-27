import { App, PluginSettingTab, Setting } from "obsidian";
import type PeopleGraphPlugin from "./main";
import type { GraphLayoutMode } from "./types";

export class PeopleGraphSettingTab extends PluginSettingTab {
	plugin: PeopleGraphPlugin;

	constructor(app: App, plugin: PeopleGraphPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	private async updateSettings(): Promise<void> {
		await this.plugin.saveSettings();
		this.plugin.refreshViews();
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		// --- Person Detection ---
		new Setting(containerEl).setName("Person detection").setHeading();

		new Setting(containerEl)
			.setName("Frontmatter field")
			.setDesc("Frontmatter field to identify person notes (e.g. \"type\" or \"tags\")")
			.addText((text) =>
				text
					.setPlaceholder("Type")
					.setValue(this.plugin.settings.personField)
					.onChange(async (value) => {
						this.plugin.settings.personField = value;
						await this.updateSettings();
					}),
			);

		new Setting(containerEl)
			.setName("Field value")
			.setDesc("Value to match (e.g. \"person\" or \"people\")")
			.addText((text) =>
				text
					.setPlaceholder("Person")
					.setValue(this.plugin.settings.personValue)
					.onChange(async (value) => {
						this.plugin.settings.personValue = value;
						await this.updateSettings();
					}),
			);

		new Setting(containerEl)
			.setName("Photo field")
			.setDesc("Frontmatter field that contains the photo path (e.g. \"photo\" or \"avatar\")")
			.addText((text) =>
				text
					.setPlaceholder("Photo")
					.setValue(this.plugin.settings.photoField)
					.onChange(async (value) => {
						this.plugin.settings.photoField = value;
						await this.updateSettings();
					}),
			);

		new Setting(containerEl)
			.setName("Exclude paths")
			.setDesc("Comma-separated folder or file paths to exclude (e.g. \"templates, archive\")")
			.addText((text) =>
				text
					.setPlaceholder("Templates")
					.setValue(this.plugin.settings.excludePaths)
					.onChange(async (value) => {
						this.plugin.settings.excludePaths = value;
						await this.updateSettings();
					}),
			);

		// --- View Mode & Analysis Overlays ---
		new Setting(containerEl).setName("View mode & analysis").setHeading();

		new Setting(containerEl)
			.setName("Default view mode")
			.setDesc("Which layout opens by default")
			.addDropdown((dropdown) =>
				dropdown
					.addOption("hierarchy", "组织层级树 (Hierarchy)")
					.addOption("peer-compare", "Peer 博弈对比 (Peer Compare)")
					.addOption("network", "关系网络图 (Force Network)")
					.setValue(this.plugin.settings.defaultLayout)
					.onChange(async (value) => {
						this.plugin.settings.defaultLayout = value as GraphLayoutMode;
						await this.updateSettings();
					}),
			);

		new Setting(containerEl)
			.setName("Show stance ring by default")
			.setDesc("Color node border by stance (sponsor / ally / neutral / rival / blocker)")
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.defaultShowStance)
					.onChange(async (value) => {
						this.plugin.settings.defaultShowStance = value;
						await this.updateSettings();
					}),
			);

		new Setting(containerEl)
			.setName("Show power badge by default")
			.setDesc("Display promotion power badges (decision / committee / influencer)")
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.defaultShowPower)
					.onChange(async (value) => {
						this.plugin.settings.defaultShowPower = value;
						await this.updateSettings();
					}),
			);

		// --- Graph Layout (Force Network) ---
		new Setting(containerEl).setName("Network layout").setHeading();

		new Setting(containerEl)
			.setName("Enable company clustering")
			.setDesc("Group nodes that share the same company in Force Network view")
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.enableClustering)
					.onChange(async (value) => {
						this.plugin.settings.enableClustering = value;
						await this.updateSettings();
					}),
			);

		new Setting(containerEl)
			.setName("Cluster strength")
			.setDesc("How strongly same-company nodes attract each other (0.0–1.0)")
			.addSlider((slider) =>
				slider
					.setLimits(0, 1, 0.1)
					.setValue(this.plugin.settings.clusterStrength)
					.setDynamicTooltip()
					.onChange(async (value) => {
						this.plugin.settings.clusterStrength = value;
						await this.updateSettings();
					}),
			);

		// --- Display ---
		new Setting(containerEl).setName("Display").setHeading();

		new Setting(containerEl)
			.setName("Show relationship edges")
			.setDesc("Draw lines between people who know each other")
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.showEdges)
					.onChange(async (value) => {
						this.plugin.settings.showEdges = value;
						await this.updateSettings();
					}),
			);

		new Setting(containerEl)
			.setName("Edge opacity")
			.setDesc("Opacity of relationship lines (0.0–1.0)")
			.addSlider((slider) =>
				slider
					.setLimits(0, 1, 0.1)
					.setValue(this.plugin.settings.edgeOpacity)
					.setDynamicTooltip()
					.onChange(async (value) => {
						this.plugin.settings.edgeOpacity = value;
						await this.updateSettings();
					}),
			);

		new Setting(containerEl)
			.setName("Show relationship labels")
			.setDesc("Show relationship labels on the lines between people (global toggle)")
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.showEdgeLabels)
					.onChange(async (value) => {
						this.plugin.settings.showEdgeLabels = value;
						await this.updateSettings();
					}),
			);

		new Setting(containerEl)
			.setName("Relationship label font size")
			.setDesc("Font size of labels drawn on relationship lines (6–24)")
			.addSlider((slider) =>
				slider
					.setLimits(6, 24, 1)
					.setValue(this.plugin.settings.edgeLabelFontSize)
					.setDynamicTooltip()
					.onChange(async (value) => {
						this.plugin.settings.edgeLabelFontSize = value;
						await this.updateSettings();
					}),
			);

		new Setting(containerEl)
			.setName("Show closeness ring color")
			.setDesc("Color the node ring based on closeness score in Force Network view")
			.addToggle((toggle) =>
				toggle
					.setValue(this.plugin.settings.showClosenessRing)
					.onChange(async (value) => {
						this.plugin.settings.showClosenessRing = value;
						await this.updateSettings();
					}),
			);
	}
}
