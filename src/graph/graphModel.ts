import type {
	PersonNode,
	RelationshipStrength,
} from "../types";
import {
	dedupeLabels,
	getCircleColor,
	powerRank,
	stanceScore,
} from "../utils";

export interface ResolvedEdge {
	id: string;
	sourceId: string;
	targetId: string;
	labels: string[];
	strength: RelationshipStrength;
}

export interface CircleInfo {
	name: string;
	count: number;
	color: string;
	memberIds: Set<string>;
}

export interface OrgTreeNode {
	person: PersonNode;
	children: OrgTreeNode[];
	hiddenChildrenCount: number;
	totalDescendants: number;
	isCollapsed: boolean;
}

export interface OrgForest {
	roots: OrgTreeNode[];
	externals: PersonNode[];
	dottedEdges: Array<{ sourceId: string; targetId: string }>;
	hasAnyHierarchy: boolean;
	personById: Map<string, PersonNode>;
}

export interface StakeholderConnection {
	connected: boolean;
	strength: RelationshipStrength;
	labels: string[];
	viaStanceOnly?: boolean;
}

export interface PeerComparisonRow {
	stakeholder: PersonNode;
	myConn: StakeholderConnection;
	peerConns: Map<string, StakeholderConnection>; // peerId -> connection
	isBlindSpot: boolean; // high power and self has no connection
	isCriticalAlert: boolean; // high power, self unconnected, at least one peer strongly connected
}

export interface PeerOneVsOneSplit {
	selfPerson: PersonNode;
	rival: PersonNode;
	myAdvantage: PeerComparisonRow[];
	contested: PeerComparisonRow[];
	rivalAdvantage: PeerComparisonRow[];
}

export function buildPersonLookup(people: PersonNode[]): Map<string, PersonNode> {
	const lookup = new Map<string, PersonNode>();
	const register = (key: string | undefined, person: PersonNode) => {
		if (!key) return;
		const trimmed = key.trim();
		if (!trimmed) return;
		if (!lookup.has(trimmed)) lookup.set(trimmed, person);
		const lower = trimmed.toLowerCase();
		if (!lookup.has(lower)) lookup.set(lower, person);
	};

	for (const person of people) {
		register(person.id, person);
		const withoutExt = person.id.replace(/\.md$/i, "");
		register(withoutExt, person);
		const basename = withoutExt.split("/").pop();
		register(basename, person);
		register(person.name, person);
	}
	return lookup;
}

export function resolvePersonRef(
	lookup: Map<string, PersonNode>,
	ref: string | undefined,
): PersonNode | undefined {
	if (!ref) return undefined;
	const trimmed = ref.trim();
	if (!trimmed) return undefined;
	const stripped = trimmed.replace(/\.md$/i, "");
	return (
		lookup.get(trimmed) ??
		lookup.get(stripped) ??
		lookup.get(trimmed.toLowerCase()) ??
		lookup.get(stripped.toLowerCase())
	);
}

export function buildResolvedEdges(
	people: PersonNode[],
	lookup: Map<string, PersonNode>,
): ResolvedEdge[] {
	const edgeMap = new Map<string, ResolvedEdge>();

	const makeKey = (a: string, b: string) => (a < b ? `${a}::${b}` : `${b}::${a}`);

	for (const person of people) {
		for (const rel of person.relationships) {
			const target = resolvePersonRef(lookup, rel.target);
			if (!target || target.id === person.id) continue;

			const key = makeKey(person.id, target.id);
			const existing = edgeMap.get(key);
			if (existing) {
				existing.labels = dedupeLabels([...existing.labels, ...rel.labels]);
				if (Math.abs(rel.strength) > Math.abs(existing.strength)) {
					existing.strength = rel.strength;
				} else if (
					Math.abs(rel.strength) === Math.abs(existing.strength) &&
					rel.strength > existing.strength
				) {
					existing.strength = rel.strength;
				}
			} else {
				edgeMap.set(key, {
					id: key,
					sourceId: person.id,
					targetId: target.id,
					labels: [...rel.labels],
					strength: rel.strength,
				});
			}
		}
	}

	return [...edgeMap.values()];
}

export function collectCircles(people: PersonNode[]): CircleInfo[] {
	const map = new Map<string, Set<string>>();
	for (const person of people) {
		for (const circle of person.circles) {
			let members = map.get(circle);
			if (!members) {
				members = new Set<string>();
				map.set(circle, members);
			}
			members.add(person.id);
		}
	}

	const entries = [...map.entries()].sort((a, b) => {
		if (b[1].size !== a[1].size) return b[1].size - a[1].size;
		return a[0].localeCompare(b[0]);
	});

	return entries.map(([name, memberIds], idx) => ({
		name,
		count: memberIds.size,
		color: getCircleColor(name, idx),
		memberIds,
	}));
}

export function buildOrgForest(
	people: PersonNode[],
	collapsedIds: Set<string>,
): OrgForest {
	const lookup = buildPersonLookup(people);
	const personById = new Map<string, PersonNode>();
	for (const p of people) personById.set(p.id, p);

	const parentById = new Map<string, string>();
	const childrenById = new Map<string, PersonNode[]>();
	const dottedEdges: Array<{ sourceId: string; targetId: string }> = [];

	for (const p of people) {
		childrenById.set(p.id, []);
	}

	// Resolve manager links while preventing cycles
	const createsCycle = (childId: string, candidateParentId: string): boolean => {
		let cur: string | undefined = candidateParentId;
		const visited = new Set<string>([childId]);
		while (cur) {
			if (visited.has(cur)) return true;
			visited.add(cur);
			cur = parentById.get(cur);
		}
		return false;
	};

	for (const p of people) {
		const mgr = resolvePersonRef(lookup, p.manager);
		if (mgr && mgr.id !== p.id && !createsCycle(p.id, mgr.id)) {
			parentById.set(p.id, mgr.id);
			const list = childrenById.get(mgr.id);
			if (list) list.push(p);
		}

		const dotted = resolvePersonRef(lookup, p.dottedManager);
		if (dotted && dotted.id !== p.id && dotted.id !== mgr?.id) {
			dottedEdges.push({ sourceId: dotted.id, targetId: p.id });
		}
	}

	// Sort children stably: department -> power desc -> name
	for (const [, children] of childrenById) {
		children.sort((a, b) => {
			const deptA = a.department ?? a.company ?? "";
			const deptB = b.department ?? b.company ?? "";
			if (deptA !== deptB) return deptA.localeCompare(deptB);
			const powerDiff = powerRank(b.power) - powerRank(a.power);
			if (powerDiff !== 0) return powerDiff;
			return a.name.localeCompare(b.name);
		});
	}

	const hasAnyHierarchy = parentById.size > 0;

	const countAllDescendants = (id: string): number => {
		const kids = childrenById.get(id) ?? [];
		let total = kids.length;
		for (const kid of kids) {
			total += countAllDescendants(kid.id);
		}
		return total;
	};

	const buildNode = (person: PersonNode): OrgTreeNode => {
		const rawChildren = childrenById.get(person.id) ?? [];
		const totalDescendants = countAllDescendants(person.id);
		const isCollapsed = collapsedIds.has(person.id) && rawChildren.length > 0;
		const visibleChildren = isCollapsed ? [] : rawChildren.map((child) => buildNode(child));
		return {
			person,
			children: visibleChildren,
			hiddenChildrenCount: isCollapsed ? totalDescendants : 0,
			totalDescendants,
			isCollapsed,
		};
	};

	const roots: OrgTreeNode[] = [];
	const externals: PersonNode[] = [];

	const unparented = people.filter((p) => !parentById.has(p.id));
	unparented.sort((a, b) => {
		const descDiff = countAllDescendants(b.id) - countAllDescendants(a.id);
		if (descDiff !== 0) return descDiff;
		const powerDiff = powerRank(b.power) - powerRank(a.power);
		if (powerDiff !== 0) return powerDiff;
		return a.name.localeCompare(b.name);
	});

	for (const person of unparented) {
		const hasKids = (childrenById.get(person.id)?.length ?? 0) > 0;
		if (!hasAnyHierarchy || hasKids) {
			roots.push(buildNode(person));
		} else {
			externals.push(person);
		}
	}

	// If somehow roots is empty but externals isn't, promote externals
	if (roots.length === 0 && externals.length > 0) {
		for (const ext of externals) {
			roots.push(buildNode(ext));
		}
		externals.length = 0;
	}

	return {
		roots,
		externals,
		dottedEdges,
		hasAnyHierarchy,
		personById,
	};
}

export function findSelfPerson(
	people: PersonNode[],
	fallbackLabel: string,
): PersonNode {
	const existing = people.find((p) => p.isSelf);
	if (existing) return existing;
	return {
		id: "__self__",
		name: fallbackLabel || "我",
		power: "normal",
		stance: "neutral",
		circles: [],
		closeness: 10,
		tags: [],
		remarks: [],
		relationTags: [],
		relationships: [],
		knows: [],
		isSelf: true,
	};
}

export function getCandidatePeers(
	people: PersonNode[],
	selfPerson: PersonNode,
): PersonNode[] {
	const lookup = buildPersonLookup(people);
	const selfManager = resolvePersonRef(lookup, selfPerson.manager);

	const others = people.filter((p) => p.id !== selfPerson.id);
	return others.sort((a, b) => {
		const scorePeer = (p: PersonNode): number => {
			let score = 0;
			if (p.stance === "peer_rival") score += 100;
			if (selfPerson.level && p.level && p.level.toLowerCase() === selfPerson.level.toLowerCase()) {
				score += 40;
			}
			const pManager = resolvePersonRef(lookup, p.manager);
			if (selfManager && pManager && pManager.id === selfManager.id) {
				score += 30;
			}
			if (p.stance === "rival_leaning") score += 15;
			return score;
		};
		const diff = scorePeer(b) - scorePeer(a);
		if (diff !== 0) return diff;
		return a.name.localeCompare(b.name);
	});
}

function getPairRelation(
	aId: string,
	bId: string,
	edgeIndex: Map<string, ResolvedEdge>,
): StakeholderConnection {
	const key = aId < bId ? `${aId}::${bId}` : `${bId}::${aId}`;
	const edge = edgeIndex.get(key);
	if (!edge) {
		return { connected: false, strength: 0, labels: [] };
	}
	return {
		connected: true,
		strength: edge.strength,
		labels: edge.labels,
	};
}

function getMyConnectionToStakeholder(
	selfPerson: PersonNode,
	stakeholder: PersonNode,
	edgeIndex: Map<string, ResolvedEdge>,
	lookup: Map<string, PersonNode>,
): StakeholderConnection {
	const direct =
		selfPerson.id !== "__self__"
			? getPairRelation(selfPerson.id, stakeholder.id, edgeIndex)
			: { connected: false, strength: 0 as RelationshipStrength, labels: [] as string[] };

	// Also check direct reporting relationship between self and stakeholder
	const selfMgr = resolvePersonRef(lookup, selfPerson.manager);
	const selfDottedMgr = resolvePersonRef(lookup, selfPerson.dottedManager);
	const isMyBoss = selfMgr?.id === stakeholder.id || selfDottedMgr?.id === stakeholder.id;

	const sScore = stanceScore(stakeholder.stance);
	const mergedLabels = dedupeLabels([
		...direct.labels,
		...stakeholder.relationTags,
		...(isMyBoss ? ["直属上级"] : []),
	]);

	if (direct.connected) {
		const effectiveStrength =
			direct.strength !== 0
				? direct.strength
				: (Math.max(-2, Math.min(2, sScore)) as RelationshipStrength);
		return {
			connected: true,
			strength: effectiveStrength,
			labels: mergedLabels,
		};
	}

	if (stakeholder.stance !== "neutral" || stakeholder.relationTags.length > 0 || isMyBoss) {
		const effectiveStrength = Math.max(-2, Math.min(2, sScore)) as RelationshipStrength;
		return {
			connected: true,
			strength: effectiveStrength,
			labels: mergedLabels,
			viaStanceOnly: !isMyBoss && stakeholder.relationTags.length === 0,
		};
	}

	// Closeness fallback when closeness is clearly high (>= 8)
	if (stakeholder.closeness >= 8) {
		return {
			connected: true,
			strength: 1,
			labels: ["熟悉"],
			viaStanceOnly: true,
		};
	}

	return { connected: false, strength: 0, labels: [] };
}

function getPeerConnectionToStakeholder(
	peer: PersonNode,
	stakeholder: PersonNode,
	edgeIndex: Map<string, ResolvedEdge>,
	lookup: Map<string, PersonNode>,
): StakeholderConnection {
	const direct = getPairRelation(peer.id, stakeholder.id, edgeIndex);
	const peerMgr = resolvePersonRef(lookup, peer.manager);
	const peerDotted = resolvePersonRef(lookup, peer.dottedManager);
	const isPeerBoss = peerMgr?.id === stakeholder.id || peerDotted?.id === stakeholder.id;

	if (direct.connected) {
		return {
			connected: true,
			strength: direct.strength,
			labels: dedupeLabels([...direct.labels, ...(isPeerBoss ? ["直属上级"] : [])]),
		};
	}

	if (isPeerBoss) {
		return {
			connected: true,
			strength: 1,
			labels: ["直属上级"],
		};
	}

	// Shared circle indicates indirect affinity if stakeholder is rival_leaning
	if (stakeholder.stance === "rival_leaning") {
		const sharedCircles = peer.circles.filter((c) => stakeholder.circles.indexOf(c) !== -1);
		if (sharedCircles.length > 0) {
			return {
				connected: true,
				strength: 1,
				labels: [`同圈:${sharedCircles[0]}`],
			};
		}
	}

	return { connected: false, strength: 0, labels: [] };
}

export function buildPeerComparisonRows(
	people: PersonNode[],
	selfPerson: PersonNode,
	selectedPeers: PersonNode[],
): PeerComparisonRow[] {
	const lookup = buildPersonLookup(people);
	const edges = buildResolvedEdges(people, lookup);
	const edgeIndex = new Map<string, ResolvedEdge>();
	for (const e of edges) edgeIndex.set(e.id, e);

	const excludedIds = new Set<string>([selfPerson.id]);
	for (const peer of selectedPeers) excludedIds.add(peer.id);

	const rows: PeerComparisonRow[] = [];

	for (const person of people) {
		if (excludedIds.has(person.id)) continue;

		const myConn = getMyConnectionToStakeholder(selfPerson, person, edgeIndex, lookup);
		const peerConns = new Map<string, StakeholderConnection>();
		let anyPeerConnected = false;
		let anyPeerStrong = false;

		for (const peer of selectedPeers) {
			const conn = getPeerConnectionToStakeholder(peer, person, edgeIndex, lookup);
			peerConns.set(peer.id, conn);
			if (conn.connected) anyPeerConnected = true;
			if (conn.connected && conn.strength >= 1) anyPeerStrong = true;
		}

		const isHighPower = powerRank(person.power) >= 1;
		// Include union of: high-power people, people connected to self, people connected to any selected peer
		if (!isHighPower && !myConn.connected && !anyPeerConnected) continue;

		const isBlindSpot = isHighPower && !myConn.connected;
		const isCriticalAlert = isBlindSpot && anyPeerStrong;

		rows.push({
			stakeholder: person,
			myConn,
			peerConns,
			isBlindSpot,
			isCriticalAlert,
		});
	}

	rows.sort((a, b) => {
		if (a.isCriticalAlert !== b.isCriticalAlert) return a.isCriticalAlert ? -1 : 1;
		const pDiff = powerRank(b.stakeholder.power) - powerRank(a.stakeholder.power);
		if (pDiff !== 0) return pDiff;
		const aMax = Math.max(
			Math.abs(a.myConn.strength),
			...[...a.peerConns.values()].map((c) => Math.abs(c.strength)),
		);
		const bMax = Math.max(
			Math.abs(b.myConn.strength),
			...[...b.peerConns.values()].map((c) => Math.abs(c.strength)),
		);
		if (bMax !== aMax) return bMax - aMax;
		return a.stakeholder.name.localeCompare(b.stakeholder.name);
	});

	return rows;
}

export function buildOneVsOneSplit(
	people: PersonNode[],
	selfPerson: PersonNode,
	rival: PersonNode,
): PeerOneVsOneSplit {
	const rows = buildPeerComparisonRows(people, selfPerson, [rival]);
	const myAdvantage: PeerComparisonRow[] = [];
	const contested: PeerComparisonRow[] = [];
	const rivalAdvantage: PeerComparisonRow[] = [];

	for (const row of rows) {
		const rivalConn = row.peerConns.get(rival.id) ?? {
			connected: false,
			strength: 0 as RelationshipStrength,
			labels: [],
		};

		const myEffective = row.myConn.connected ? row.myConn.strength + 0.5 : 0;
		const rivalEffective = rivalConn.connected ? rivalConn.strength + 0.5 : 0;

		if (
			row.myConn.strength >= rivalConn.strength + 1 ||
			(row.myConn.connected && !rivalConn.connected && row.myConn.strength >= 0)
		) {
			myAdvantage.push(row);
		} else if (
			rivalConn.strength >= row.myConn.strength + 1 ||
			(rivalConn.connected && !row.myConn.connected && rivalConn.strength >= 0) ||
			(row.stakeholder.stance === "rival_leaning" && !row.myConn.connected)
		) {
			rivalAdvantage.push(row);
		} else if (myEffective > rivalEffective && row.myConn.strength > 0) {
			myAdvantage.push(row);
		} else if (rivalEffective > myEffective && rivalConn.strength > 0) {
			rivalAdvantage.push(row);
		} else {
			contested.push(row);
		}
	}

	return {
		selfPerson,
		rival,
		myAdvantage,
		contested,
		rivalAdvantage,
	};
}

export interface PathStep {
	fromId: string;
	toId: string;
	via: string;
}

export function findShortestReachPath(
	people: PersonNode[],
	startId: string,
	targetId: string,
): PathStep[] | null {
	if (startId === targetId) return [];
	const lookup = buildPersonLookup(people);
	const edges = buildResolvedEdges(people, lookup);

	const adj = new Map<string, Array<{ to: string; via: string }>>();
	const addEdge = (a: string, b: string, via: string) => {
		let listA = adj.get(a);
		if (!listA) {
			listA = [];
			adj.set(a, listA);
		}
		if (!listA.some((item) => item.to === b)) {
			listA.push({ to: b, via });
		}
	};

	for (const e of edges) {
		if (e.strength < 0) continue; // Don't route introductions through hostile links
		const via = e.labels.length > 0 ? e.labels.join("/") : "关系";
		addEdge(e.sourceId, e.targetId, via);
		addEdge(e.targetId, e.sourceId, via);
	}

	for (const p of people) {
		const mgr = resolvePersonRef(lookup, p.manager);
		if (mgr && mgr.id !== p.id) {
			addEdge(p.id, mgr.id, "汇报上级");
			addEdge(mgr.id, p.id, "直属下级");
		}
		const dotted = resolvePersonRef(lookup, p.dottedManager);
		if (dotted && dotted.id !== p.id) {
			addEdge(p.id, dotted.id, "虚线上级");
			addEdge(dotted.id, p.id, "虚线下级");
		}
	}

	// BFS shortest path
	const queue: string[] = [startId];
	const visited = new Set<string>([startId]);
	const prev = new Map<string, PathStep>();

	while (queue.length > 0) {
		const current = queue.shift()!;
		if (current === targetId) break;
		const neighbors = adj.get(current) ?? [];
		for (const next of neighbors) {
			if (visited.has(next.to)) continue;
			visited.add(next.to);
			prev.set(next.to, { fromId: current, toId: next.to, via: next.via });
			queue.push(next.to);
		}
	}

	if (!visited.has(targetId)) return null;

	const path: PathStep[] = [];
	let cur = targetId;
	while (cur !== startId) {
		const step = prev.get(cur);
		if (!step) break;
		path.unshift(step);
		cur = step.fromId;
	}
	return path;
}

export function getAncestorIds(people: PersonNode[], targetId: string): string[] {
	const lookup = buildPersonLookup(people);
	const byId = new Map<string, PersonNode>();
	for (const p of people) byId.set(p.id, p);

	const ancestors: string[] = [];
	const visited = new Set<string>([targetId]);
	let current = byId.get(targetId);

	while (current && current.manager) {
		const mgr = resolvePersonRef(lookup, current.manager);
		if (!mgr || visited.has(mgr.id)) break;
		visited.add(mgr.id);
		ancestors.push(mgr.id);
		current = mgr;
	}
	return ancestors;
}

export function getDirectReports(people: PersonNode[], managerId: string): PersonNode[] {
	const lookup = buildPersonLookup(people);
	return people
		.filter((p) => {
			if (p.id === managerId) return false;
			const mgr = resolvePersonRef(lookup, p.manager);
			return mgr?.id === managerId;
		})
		.sort((a, b) => {
			const pDiff = powerRank(b.power) - powerRank(a.power);
			if (pDiff !== 0) return pDiff;
			return a.name.localeCompare(b.name);
		});
}

export interface PersonConnectionDetail {
	other: PersonNode;
	labels: string[];
	strength: RelationshipStrength;
}

export function getAllPersonConnections(
	people: PersonNode[],
	personId: string,
): PersonConnectionDetail[] {
	const lookup = buildPersonLookup(people);
	const byId = new Map<string, PersonNode>();
	for (const p of people) byId.set(p.id, p);

	const edges = buildResolvedEdges(people, lookup);
	const list: PersonConnectionDetail[] = [];

	for (const edge of edges) {
		if (edge.sourceId === personId) {
			const other = byId.get(edge.targetId);
			if (other) list.push({ other, labels: edge.labels, strength: edge.strength });
		} else if (edge.targetId === personId) {
			const other = byId.get(edge.sourceId);
			if (other) list.push({ other, labels: edge.labels, strength: edge.strength });
		}
	}

	return list.sort((a, b) => {
		const absDiff = Math.abs(b.strength) - Math.abs(a.strength);
		if (absDiff !== 0) return absDiff;
		if (b.strength !== a.strength) return b.strength - a.strength;
		return a.other.name.localeCompare(b.other.name);
	});
}

export function getCollapsibleSubtreeIdsAtOrBelowSelf(
	people: PersonNode[],
	selfPerson: PersonNode,
): string[] {
	const lookup = buildPersonLookup(people);
	const parentById = new Map<string, string>();
	const childrenCount = new Map<string, number>();

	for (const p of people) {
		const mgr = resolvePersonRef(lookup, p.manager);
		if (mgr && mgr.id !== p.id) {
			parentById.set(p.id, mgr.id);
			childrenCount.set(mgr.id, (childrenCount.get(mgr.id) ?? 0) + 1);
		}
	}

	const depthOf = (id: string): number => {
		let d = 0;
		let cur: string | undefined = id;
		const seen = new Set<string>();
		while (cur && !seen.has(cur)) {
			seen.add(cur);
			const parent = parentById.get(cur);
			if (!parent) break;
			d++;
			cur = parent;
		}
		return d;
	};

	const selfDepth = selfPerson.id !== "__self__" ? depthOf(selfPerson.id) : 1;
	const result: string[] = [];

	for (const p of people) {
		if ((childrenCount.get(p.id) ?? 0) === 0) continue;
		if (depthOf(p.id) >= selfDepth) {
			result.push(p.id);
		}
	}
	return result;
}

