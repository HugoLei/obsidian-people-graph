import { Notice, Plugin, TFile, WorkspaceLeaf } from "obsidian";
import { PeopleGraphSettings, DEFAULT_SETTINGS } from "./types";
import { PeopleGraphView, VIEW_TYPE_PEOPLE_GRAPH } from "./graph/GraphView";
import { PeopleGraphSettingTab } from "./settings";
import { indexPeople } from "./indexer";
import { PersonDetailsModal } from "./editModal";

export default class PeopleGraphPlugin extends Plugin {
	settings: PeopleGraphSettings = DEFAULT_SETTINGS;

	async onload() {
		await this.loadSettings();

		this.registerView(
			VIEW_TYPE_PEOPLE_GRAPH,
			(leaf) => new PeopleGraphView(leaf, this)
		);

		this.addRibbonIcon("users", "Open people graph", () => {
			void this.activateView();
		});

		this.addSettingTab(new PeopleGraphSettingTab(this.app, this));

		this.addCommand({
			id: "open",
			name: "Open graph",
			callback: () => {
				void this.activateView();
			},
		});

		this.addCommand({
			id: "edit-active-person",
			name: "Edit details of active person",
			callback: () => {
				void this.editActivePerson();
			},
		});
	}

	onunload() {
		// no-op: don't detach leaves so user layout is preserved
	}

	async loadSettings() {
		const data = (await this.loadData()) as Partial<PeopleGraphSettings> | null;
		this.settings = Object.assign({}, DEFAULT_SETTINGS, data);
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}

	refreshViews() {
		for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE_PEOPLE_GRAPH)) {
			const view = leaf.view;
			if (view instanceof PeopleGraphView) {
				void view.render();
			}
		}
	}

	async activateView() {
		const { workspace } = this.app;

		let leaf: WorkspaceLeaf | null = null;
		const leaves = workspace.getLeavesOfType(VIEW_TYPE_PEOPLE_GRAPH);

		if (leaves.length > 0) {
			leaf = leaves[0];
		} else {
			leaf = workspace.getLeaf("tab");
			await leaf.setViewState({
				type: VIEW_TYPE_PEOPLE_GRAPH,
				active: true,
			});
		}

		if (leaf) {
			void workspace.revealLeaf(leaf);
		}
	}

	async editActivePerson() {
		const file = this.app.workspace.getActiveFile();
		if (!(file instanceof TFile)) {
			new Notice("No active note.");
			return;
		}

		const people = await indexPeople(this.app, this.settings);
		const person = people.find((p) => p.id === file.path);
		if (!person) {
			new Notice("The active note is not a person note.");
			return;
		}

		new PersonDetailsModal(this.app, person, people).open();
	}
}
