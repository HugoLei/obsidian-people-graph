import { App, getFrontMatterInfo, parseYaml, TFile } from "obsidian";
import {
	PersonNode,
	PeopleGraphSettings,
	PersonRelationship,
	RelationshipStrength,
} from "./types";
import {
	clampStrength,
	dedupeLabels,
	inferStrengthFromLabels,
	parseLabels,
	parsePowerLevel,
	parseRelationshipString,
	parseRemarks,
	parseStanceType,
	stripWikilink,
} from "./utils";

const DEFAULT_CLOSENESS = 5;

export interface IndexPeopleOptions {
	// Freshly parsed frontmatter for recently modified files, used so the graph
	// can update before Obsidian's debounced metadata cache catches up.
	// A null value means the file has no frontmatter anymore.
	frontmatterOverrides?: Map<string, Record<string, unknown> | null>;
}

export function parseFrontmatterFromContent(content: string): Record<string, unknown> | null {
	const info = getFrontMatterInfo(content);
	if (!info.exists) return null;

	const parsed = parseYaml(content.slice(info.from, info.to)) as unknown;
	if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
		return parsed as Record<string, unknown>;
	}
	return null;
}

function parseOptionalString(raw: unknown): string | undefined {
	if (raw === undefined || raw === null) return undefined;
	if (Array.isArray(raw)) {
		const first = raw.find((item) => item !== undefined && item !== null && String(item).trim() !== "");
		return first !== undefined ? stripWikilink(String(first)) : undefined;
	}
	const value = stripWikilink(String(raw));
	return value.length > 0 ? value : undefined;
}

function parseOptionalPositiveInt(raw: unknown): number | undefined {
	if (raw === undefined || raw === null || raw === "") return undefined;
	const n = Number(raw);
	if (isNaN(n) || n < 0) return undefined;
	return Math.round(n);
}

export async function indexPeople(
	app: App,
	settings: PeopleGraphSettings,
	options?: IndexPeopleOptions,
): Promise<PersonNode[]> {
	const people: PersonNode[] = [];
	const files = app.vault.getMarkdownFiles();

	const excludeList = settings.excludePaths
		.split(",")
		.map((s) => s.trim().toLowerCase())
		.filter((s) => s.length > 0);

	for (const file of files) {
		// Skip excluded paths
		const filePath = file.path.toLowerCase();
		if (excludeList.some((ex) => filePath.startsWith(ex + "/") || filePath === ex)) continue;

		let fm: Record<string, unknown> | null;
		if (options?.frontmatterOverrides?.has(file.path)) {
			fm = options.frontmatterOverrides.get(file.path) ?? null;
		} else {
			const cache = app.metadataCache.getFileCache(file);
			fm = cache?.frontmatter ? (cache.frontmatter as Record<string, unknown>) : null;
		}
		if (!fm) continue;

		if (!matchesPersonFilter(fm, settings.personField, settings.personValue)) continue;

		const name = fm.name ?? file.basename;

		const closenessValue = fm.closeness ?? fm["亲密程度"];
		const rawCloseness =
			closenessValue === undefined || closenessValue === null || closenessValue === ""
				? NaN
				: Number(closenessValue);
		const closeness = !isNaN(rawCloseness)
			? Math.max(1, Math.min(10, rawCloseness))
			: DEFAULT_CLOSENESS;

		const relationships = parseRelationships(fm);
		const knows = relationships.map((relationship) => relationship.target);
		const remarks = parseRemarks(fm.remarks ?? fm.remark ?? fm["备注"]);
		const relationTags = parseLabels(
			fm.relationTags ?? fm.relation_tags ?? fm.relationshipTags ?? fm["关系标签"],
		);
		const circles = parseLabels(
			fm.circles ?? fm.circle ?? fm.factions ?? fm.faction ?? fm["圈子"] ?? fm["阵营"],
		);

		const photoPath = fm[settings.photoField]
			? resolvePhotoPath(app, stripWikilink(String(fm[settings.photoField])), file.path)
			: undefined;

		const photoDataUri = photoPath
			? await readPhotoAsDataUri(app, photoPath)
			: undefined;

		const person: PersonNode = {
			id: file.path,
			name: String(name),
			photo: photoPath,
			photoDataUri,
			company: parseOptionalString(fm.company ?? fm["公司"]),
			department: parseOptionalString(fm.department ?? fm.dept ?? fm["部门"]),
			role: parseOptionalString(fm.role ?? fm.title ?? fm["职位"]),
			level: parseOptionalString(fm.level ?? fm.grade ?? fm["职级"]),
			manager: parseOptionalString(
				fm.manager ?? fm.reports_to ?? fm.reportsTo ?? fm["上级"] ?? fm["汇报对象"],
			),
			dottedManager: parseOptionalString(
				fm.dotted_manager ?? fm.dottedManager ?? fm["虚线上级"],
			),
			teamSize: parseOptionalPositiveInt(
				fm.team_size ?? fm.teamSize ?? fm["团队规模"],
			),
			power: parsePowerLevel(fm.power ?? fm.influence ?? fm["话语权"]),
			stance: parseStanceType(fm.stance ?? fm["立场"]),
			circles,
			closeness,
			tags: parseLabels(fm.tags),
			remarks,
			relationTags,
			relationships,
			knows,
			isSelf: fm.is_self === true || fm.is_self === "true",
		};

		people.push(person);
	}

	return people;
}

function matchesPersonFilter(fm: Record<string, unknown>, field: string, value: string): boolean {
	const fieldValue = fm[field];
	if (Array.isArray(fieldValue)) {
		return fieldValue.some((v) => String(v) === value);
	}
	return String(fieldValue) === value;
}

function resolvePhotoPath(app: App, photoName: string, sourcePath: string): string {
	const existing = app.vault.getAbstractFileByPath(photoName);
	if (existing) return photoName;

	const resolved = app.metadataCache.getFirstLinkpathDest(photoName, sourcePath);
	return resolved ? resolved.path : photoName;
}

async function readPhotoAsDataUri(app: App, photoPath: string): Promise<string | undefined> {
	const file = app.vault.getAbstractFileByPath(photoPath);
	if (!(file instanceof TFile)) return undefined;

	try {
		const binary = await app.vault.readBinary(file);
		const ext = file.extension.toLowerCase();
		const mime = ext === "png" ? "image/png"
			: ext === "jpg" || ext === "jpeg" ? "image/jpeg"
			: ext === "gif" ? "image/gif"
			: ext === "webp" ? "image/webp"
			: "image/png";
		const base64 = arrayBufferToBase64(binary);
		return `data:${mime};base64,${base64}`;
	} catch {
		return undefined;
	}
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
	const bytes = new Uint8Array(buffer);
	let binary = "";
	for (let i = 0; i < bytes.byteLength; i++) {
		binary += String.fromCharCode(bytes[i]);
	}
	return btoa(binary);
}

function mergeStrength(
	existing: PersonRelationship,
	incomingStrength: RelationshipStrength,
	incomingExplicit: boolean,
): { strength: RelationshipStrength; explicitStrength: boolean } {
	if (incomingExplicit) {
		return { strength: incomingStrength, explicitStrength: true };
	}
	if (existing.explicitStrength) {
		return { strength: existing.strength, explicitStrength: true };
	}
	const combinedLabels = dedupeLabels(existing.labels);
	const inferred = inferStrengthFromLabels(combinedLabels);
	const picked = Math.abs(incomingStrength) > Math.abs(existing.strength)
		? incomingStrength
		: existing.strength;
	return {
		strength: Math.abs(picked) >= Math.abs(inferred) ? picked : inferred,
		explicitStrength: false,
	};
}

function parseRelationships(fm: Record<string, unknown>): PersonRelationship[] {
	const result = new Map<string, PersonRelationship>();

	const addRelationship = (
		targetRaw: unknown,
		labelsRaw: unknown,
		strengthRaw?: unknown,
		explicitStrengthFlag?: boolean,
	) => {
		if (targetRaw === undefined || targetRaw === null) return;
		const target = stripWikilink(String(targetRaw));
		if (!target) return;

		const labels = parseLabels(labelsRaw);
		const explicitNumeric = clampStrength(strengthRaw);
		const explicitStrength =
			explicitStrengthFlag !== undefined ? explicitStrengthFlag : explicitNumeric !== undefined;
		const strength: RelationshipStrength =
			explicitNumeric !== undefined
				? explicitNumeric
				: inferStrengthFromLabels(labels);

		const key = target.toLowerCase();
		const existing = result.get(key);
		if (existing) {
			existing.labels = dedupeLabels([...existing.labels, ...labels]);
			const merged = mergeStrength(existing, strength, explicitStrength);
			existing.strength = merged.strength;
			existing.explicitStrength = merged.explicitStrength;
		} else {
			result.set(key, { target, labels, strength, explicitStrength });
		}
	};

	const addEntry = (entry: unknown) => {
		if (typeof entry === "string") {
			for (const parsed of parseRelationshipString(entry)) {
				addRelationship(
					parsed.target,
					parsed.labels,
					parsed.strength,
					parsed.explicitStrength,
				);
			}
			return;
		}
		if (entry !== null && typeof entry === "object" && !Array.isArray(entry)) {
			const obj = entry as Record<string, unknown>;
			const target = obj.person ?? obj.target ?? obj.name ?? obj.with ?? obj.who ?? obj["人"];
			const labels =
				obj.labels ?? obj.tags ?? obj.label ?? obj.types ?? obj.relation ?? obj["标签"];
			const strength = obj.strength ?? obj.weight ?? obj.polarity ?? obj["强度"];
			addRelationship(target, labels, strength);
			return;
		}
		addRelationship(entry, undefined);
	};

	const addList = (raw: unknown) => {
		if (Array.isArray(raw)) {
			for (const entry of raw) addEntry(entry);
		} else if (raw !== undefined && raw !== null) {
			addEntry(raw);
		}
	};

	addList(fm.knows);
	addList(fm.relationships ?? fm.relations ?? fm["关系"]);
	return [...result.values()];
}
