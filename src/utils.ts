import type { PersonNode, PowerLevel, RelationshipStrength, StanceType } from "./types";

export function closenessDescription(closeness: number): string {
	if (closeness >= 8) return "Close";
	if (closeness >= 4) return "Moderate";
	return "Distant";
}

export function splitLabels(raw: string): string[] {
	return dedupeLabels(raw.split(/[,，;；\n]/));
}

export function dedupeLabels(labels: string[]): string[] {
	const seen = new Set<string>();
	const result: string[] = [];

	for (const value of labels) {
		const label = value.trim();
		if (!label) continue;
		const key = label.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		result.push(label);
	}

	return result;
}

export function parseLabels(raw: unknown): string[] {
	if (Array.isArray(raw)) {
		return dedupeLabels(raw.map((value) => String(value)));
	}
	if (typeof raw === "string") {
		return splitLabels(raw);
	}
	if (raw === null || raw === undefined) {
		return [];
	}
	return dedupeLabels([String(raw)]);
}

export function parseRemarks(raw: unknown): string[] {
	if (Array.isArray(raw)) {
		return raw
			.map((value) => String(value).trim())
			.filter((value) => value.length > 0);
	}
	if (typeof raw === "string") {
		const remark = raw.trim();
		return remark.length > 0 ? [remark] : [];
	}
	if (raw === null || raw === undefined) {
		return [];
	}
	const remark = String(raw).trim();
	return remark.length > 0 ? [remark] : [];
}

export function stripWikilink(str: string): string {
	const trimmed = str.trim();
	const match = trimmed.match(/^\[\[(.+?)(?:\|.+?)?\]\]$/);
	return match ? match[1].trim() : trimmed;
}

export function parsePowerLevel(raw: unknown): PowerLevel {
	if (raw === undefined || raw === null) return "normal";
	const normalized = String(raw).trim().toLowerCase();
	if (!normalized) return "normal";

	if (
		normalized === "decision" ||
		normalized === "decision_maker" ||
		normalized === "decider" ||
		normalized.indexOf("拍板") !== -1 ||
		normalized.indexOf("决策") !== -1
	) {
		return "decision";
	}
	if (
		normalized === "committee" ||
		normalized === "calibrator" ||
		normalized.indexOf("评委") !== -1 ||
		normalized.indexOf("评审") !== -1
	) {
		return "committee";
	}
	if (
		normalized === "influencer" ||
		normalized === "high" ||
		normalized.indexOf("影响") !== -1 ||
		normalized.indexOf("关键") !== -1
	) {
		return "influencer";
	}
	return "normal";
}

export function parseStanceType(raw: unknown): StanceType {
	if (raw === undefined || raw === null) return "neutral";
	const normalized = String(raw).trim().toLowerCase();
	if (!normalized) return "neutral";

	if (
		normalized === "sponsor" ||
		normalized === "strong_support" ||
		normalized.indexOf("强支持") !== -1 ||
		normalized.indexOf("靠山") !== -1 ||
		normalized.indexOf("铁杆") !== -1 ||
		normalized.indexOf("力挺") !== -1
	) {
		return "sponsor";
	}
	if (
		normalized === "ally" ||
		normalized === "support" ||
		normalized === "friendly" ||
		normalized.indexOf("友善") !== -1 ||
		normalized.indexOf("盟友") !== -1 ||
		normalized.indexOf("支持") !== -1
	) {
		return "ally";
	}
	if (
		normalized === "rival_leaning" ||
		normalized === "rival-leaning" ||
		normalized.indexOf("偏对手") !== -1 ||
		normalized.indexOf("倾向对手") !== -1
	) {
		return "rival_leaning";
	}
	if (
		normalized === "peer_rival" ||
		normalized === "peer-rival" ||
		normalized === "rival" ||
		normalized === "competitor" ||
		normalized.indexOf("竞争") !== -1 ||
		normalized.indexOf("对手") !== -1
	) {
		return "peer_rival";
	}
	if (
		normalized === "blocker" ||
		normalized === "hostile" ||
		normalized.indexOf("阻力") !== -1 ||
		normalized.indexOf("反对") !== -1 ||
		normalized.indexOf("否决") !== -1
	) {
		return "blocker";
	}
	return "neutral";
}

export function powerLabel(power: PowerLevel): string {
	switch (power) {
		case "decision":
			return "拍板";
		case "committee":
			return "评委";
		case "influencer":
			return "强影响";
		default:
			return "普通";
	}
}

export function powerRank(power: PowerLevel): number {
	switch (power) {
		case "decision":
			return 3;
		case "committee":
			return 2;
		case "influencer":
			return 1;
		default:
			return 0;
	}
}

export function powerBadgeColor(power: PowerLevel): string {
	switch (power) {
		case "decision":
			return "#d97706"; // amber-600
		case "committee":
			return "#7c3aed"; // violet-600
		case "influencer":
			return "#2563eb"; // blue-600
		default:
			return "#9ca3af";
	}
}

export function stanceLabel(stance: StanceType): string {
	switch (stance) {
		case "sponsor":
			return "强支持";
		case "ally":
			return "友善";
		case "neutral":
			return "中立";
		case "rival_leaning":
			return "偏对手";
		case "peer_rival":
			return "竞争Peer";
		case "blocker":
			return "阻力";
	}
}

export function stanceColor(stance: StanceType): string {
	switch (stance) {
		case "sponsor":
			return "#15803d"; // deep green
		case "ally":
			return "#22c55e"; // green
		case "neutral":
			return "#9ca3af"; // gray
		case "rival_leaning":
			return "#f97316"; // orange
		case "peer_rival":
			return "#ef4444"; // red
		case "blocker":
			return "#991b1b"; // dark red
	}
}

export function stanceScore(stance: StanceType): number {
	switch (stance) {
		case "sponsor":
			return 2;
		case "ally":
			return 1;
		case "neutral":
			return 0;
		case "rival_leaning":
			return -1;
		case "peer_rival":
			return -1;
		case "blocker":
			return -2;
	}
}

export function strengthColor(strength: RelationshipStrength): string {
	switch (strength) {
		case 2:
			return "#15803d";
		case 1:
			return "#22c55e";
		case 0:
			return "#94a3b8";
		case -1:
			return "#f97316";
		case -2:
			return "#dc2626";
	}
}

export function strengthLabel(strength: RelationshipStrength): string {
	switch (strength) {
		case 2:
			return "+2 强支持/嫡系";
		case 1:
			return "+1 友好/合作";
		case 0:
			return "0 普通";
		case -1:
			return "-1 摩擦/偏冷";
		case -2:
			return "-2 强竞争/冲突";
	}
}

export function formatStrengthToken(strength: RelationshipStrength): string {
	if (strength > 0) return `+${strength}`;
	return String(strength);
}

const STRONG_POSITIVE_KEYWORDS = ["嫡系", "提拔", "铁杆", "靠山", "心腹", "强支持", "sponsor", "mentor", "亲信", "带出来"];
const POSITIVE_KEYWORDS = ["盟友", "信任", "友善", "支持", "战友", "合作", "前司", "老同事", "老乡", "校友", "师徒", "ally", "close"];
const STRONG_NEGATIVE_KEYWORDS = ["竞争", "冲突", "死对头", "对立", "排挤", "抢地盘", "rival", "blocker", "hostile"];
const NEGATIVE_KEYWORDS = ["摩擦", "不合", "矛盾", "冷淡", "分歧", "偏对手", "重叠", "tension"];

export function parseExplicitStrength(raw: string): RelationshipStrength | undefined {
	const trimmed = raw.trim();
	if (!trimmed) return undefined;
	if (/^[+-]?[012]$/.test(trimmed)) {
		const n = Number(trimmed);
		if (n >= -2 && n <= 2) return n as RelationshipStrength;
	}
	return undefined;
}

export function inferStrengthFromLabels(labels: string[]): RelationshipStrength {
	const joined = labels.join(" ").toLowerCase();
	if (!joined) return 0;

	if (STRONG_NEGATIVE_KEYWORDS.some((kw) => joined.indexOf(kw) !== -1)) return -2;
	if (STRONG_POSITIVE_KEYWORDS.some((kw) => joined.indexOf(kw) !== -1)) return 2;
	if (NEGATIVE_KEYWORDS.some((kw) => joined.indexOf(kw) !== -1)) return -1;
	if (POSITIVE_KEYWORDS.some((kw) => joined.indexOf(kw) !== -1)) return 1;
	return 0;
}

export function clampStrength(raw: unknown): RelationshipStrength | undefined {
	if (raw === undefined || raw === null || raw === "") return undefined;
	const n = Number(raw);
	if (isNaN(n)) return undefined;
	const clamped = Math.max(-2, Math.min(2, Math.round(n)));
	return clamped as RelationshipStrength;
}

export interface ParsedRelationship {
	target: string;
	labels: string[];
	strength: RelationshipStrength;
	explicitStrength: boolean;
}

function stripLeadingSeparator(str: string): string {
	return str
		.replace(/^[\s|:：—]+/, "")
		.replace(/^-(?![012](?:\s|$))[\s-]*/, "")
		.trim();
}

function parseTrailingSegments(rest: string): {
	labels: string[];
	strength: RelationshipStrength;
	explicitStrength: boolean;
} {
	const cleaned = stripLeadingSeparator(rest);
	if (!cleaned) {
		return { labels: [], strength: 0, explicitStrength: false };
	}

	const parts = cleaned.split("|").map((p) => p.trim());
	if (parts.length >= 2) {
		const maybeStrength = parseExplicitStrength(parts[parts.length - 1]);
		if (maybeStrength !== undefined) {
			const labels = parseLabels(parts.slice(0, parts.length - 1).join(","));
			return { labels, strength: maybeStrength, explicitStrength: true };
		}
	}

	const onlyStrength = parseExplicitStrength(cleaned);
	if (onlyStrength !== undefined) {
		return { labels: [], strength: onlyStrength, explicitStrength: true };
	}

	const labels = parseLabels(cleaned);
	return {
		labels,
		strength: inferStrengthFromLabels(labels),
		explicitStrength: false,
	};
}

export function parseRelationshipString(raw: string): ParsedRelationship[] {
	const trimmed = raw.trim();
	if (!trimmed) return [];

	// Compatibility: a single string containing several plain wikilinks, e.g. "[[A]], [[B]]"
	const wikilinks = trimmed.match(/\[\[.+?\]\]/g);
	if (wikilinks && wikilinks.length > 1) {
		const remainder = trimmed.replace(/\[\[.+?\]\]/g, "").replace(/[\s,，;；|]+/g, "");
		if (remainder.length === 0) {
			return wikilinks.map((wikilink) => ({
				target: stripWikilink(wikilink),
				labels: [],
				strength: 0,
				explicitStrength: false,
			}));
		}
	}

	// Legacy wikilink format: "[[Mike Lee]] | 校友, 老乡 | +2"
	const leadingWikilink = trimmed.match(/^\[\[(.+?)(?:\|.+?)?\]\]\s*(.*)$/);
	if (leadingWikilink) {
		const target = leadingWikilink[1].trim();
		if (!target) return [];
		const parsed = parseTrailingSegments(leadingWikilink[2]);
		return [{ target, ...parsed }];
	}

	// Primary format: "Mike Lee | 校友, 老乡 | +2" or "Mike Lee | 校友, 老乡"
	const delimiterMatch = trimmed.match(/[|:：]/);
	if (delimiterMatch && delimiterMatch.index !== undefined && delimiterMatch.index > 0) {
		const target = stripWikilink(trimmed.slice(0, delimiterMatch.index).trim());
		if (!target) return [];
		const parsed = parseTrailingSegments(trimmed.slice(delimiterMatch.index + 1));
		return [{ target, ...parsed }];
	}

	return [{ target: stripWikilink(trimmed), labels: [], strength: 0, explicitStrength: false }];
}

export function buildAnonymizedNameMap(people: PersonNode[]): Map<string, string> {
	const map = new Map<string, string>();
	let decisionIdx = 1;
	let committeeIdx = 1;
	let peerIdx = 1;
	let memberIdx = 1;

	const sorted = [...people].sort((a, b) => a.id.localeCompare(b.id));
	for (const person of sorted) {
		if (person.isSelf) {
			map.set(person.id, "我 (Self)");
			continue;
		}
		if (person.power === "decision") {
			map.set(person.id, `拍板-${decisionIdx++}`);
		} else if (person.power === "committee") {
			map.set(person.id, `评委-${committeeIdx++}`);
		} else if (person.stance === "peer_rival") {
			map.set(person.id, `Peer-${peerIdx++}`);
		} else {
			map.set(person.id, `成员-${memberIdx++}`);
		}
	}
	return map;
}

export function getDisplayName(
	person: PersonNode,
	anonymize: boolean,
	codeMap?: Map<string, string>,
): string {
	if (!anonymize) return person.name;
	if (person.isSelf || person.id === "__center__") return "我 (Self)";
	return codeMap?.get(person.id) ?? "成员";
}

export function getCircleColor(circle: string, index: number): string {
	const palette = [
		"#7c3aed",
		"#2563eb",
		"#0891b2",
		"#d97706",
		"#db2777",
		"#059669",
		"#4f46e5",
		"#ea580c",
	];
	if (index >= 0) return palette[index % palette.length];
	let hash = 0;
	for (let i = 0; i < circle.length; i++) {
		hash = (hash * 31 + circle.charCodeAt(i)) | 0;
	}
	return palette[Math.abs(hash) % palette.length];
}
