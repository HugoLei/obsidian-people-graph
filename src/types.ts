export type PowerLevel = "decision" | "committee" | "influencer" | "normal";

export type StanceType =
	| "sponsor"
	| "ally"
	| "neutral"
	| "rival_leaning"
	| "peer_rival"
	| "blocker";

export type RelationshipStrength = -2 | -1 | 0 | 1 | 2;

export type GraphLayoutMode = "hierarchy" | "peer-compare" | "network";

export interface PersonRelationship {
	target: string; // wikilink target (note name), without [[ ]]
	labels: string[]; // e.g. ["校友", "老乡"] or ["提拔", "嫡系"]
	strength: RelationshipStrength; // -2..+2
	explicitStrength?: boolean; // true when strength was explicitly specified
}

export interface PersonNode {
	id: string; // file path in vault
	name: string;
	photo?: string; // vault-relative path to photo
	photoDataUri?: string; // resolved base64 data URI
	company?: string;
	department?: string; // 部门 / 业务线
	role?: string;
	level?: string; // 职级，如 P8 / 总监
	manager?: string; // 实线汇报对象
	dottedManager?: string; // 虚线汇报对象
	teamSize?: number; // 管辖团队规模（用于折叠展示）
	power: PowerLevel; // 晋升话语权
	stance: StanceType; // 对我的立场
	circles: string[]; // 所属圈子（多值，支持一人多圈）
	closeness: number; // 1–10, defaults to 5 if not specified in frontmatter
	tags: string[];
	remarks: string[]; // multiple remarks about this person
	relationTags: string[]; // labels describing this person's relationship with you
	relationships: PersonRelationship[]; // labeled relationships with other people
	knows: string[]; // derived wikilink targets for backward compatibility
	isSelf?: boolean; // true if this note represents "you"
}

export interface GraphViewState {
	layout: GraphLayoutMode;
	showStance: boolean;
	showPower: boolean;
	activeCircles: string[];
	collapsedIds: Set<string>;
	anonymize: boolean;
	comparePeerIds: string[];
	focusedPersonId: string | null;
	reachTargetId: string | null;
}

export interface PeopleGraphSettings {
	personField: string;
	personValue: string;
	excludePaths: string;
	photoField: string;
	defaultLayout: GraphLayoutMode;
	defaultShowStance: boolean;
	defaultShowPower: boolean;
	enableClustering: boolean;
	clusterStrength: number;
	showEdges: boolean;
	edgeOpacity: number;
	showEdgeLabels: boolean;
	edgeLabelFontSize: number;
	showClosenessRing: boolean;
	centerLabel: string;
}

export const DEFAULT_SETTINGS: PeopleGraphSettings = {
	personField: "type",
	personValue: "person",
	excludePaths: "Templates",
	photoField: "photo",
	defaultLayout: "hierarchy",
	defaultShowStance: true,
	defaultShowPower: true,
	enableClustering: true,
	clusterStrength: 0.3,
	showEdges: true,
	edgeOpacity: 0.4,
	showEdgeLabels: true,
	edgeLabelFontSize: 10,
	showClosenessRing: true,
	centerLabel: "You",
};
