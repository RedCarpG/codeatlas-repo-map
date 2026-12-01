// 分支泳道图的排版（设计 §7 第 6 条）：纯函数，好测。画 SVG 在 lanes-svg.ts。
//
// 一个仓库一块：集成分支是一条横的主干（最近 TRUNK_WINDOW 个第一父提交，更早的折成左边一段）；
// 别的分支各占一条泳道，从分叉点分出去，合进去了就连回主干上的合并点。
// 所有画出来的提交按「父在前、时间早在前」排成一列一个，横坐标就是列号。
// 泳道按结束的列从右到左往下排：这样下面的连线都在上面泳道的末端左边，不会穿过末端的标注。

import type { BranchReport, GraphCommit, Issue, Level, RepoFacts, RepoGraph, RepoReport } from "../status/types.ts";

/** 主干画多少个提交。 */
export const TRUNK_WINDOW = 30;
/** 一条泳道最多画几个点（多的折成一个「+n」）。 */
export const LANE_MAX = 6;

/** 颜色只表示要不要管（§7 第 3 条）：ok 是普通的中性色。 */
export type LaneLevel = Level | "ok";

export interface LaneBranchIn {
  name: string;
  sha: string;
  level: LaneLevel;
  tags: string[];
}

export interface LaneRepoIn {
  name: string;
  integration: { name: string; sha: string | null; level: LaneLevel; tags: string[] } | null;
  branches: LaneBranchIn[];
  commits: GraphCommit[];
  shallow: boolean;
  trunkTotal: number | null;
}

/** 画出来的一个点：一个提交，或者折起来的几个（hidden > 0）。 */
export interface LaneNode {
  id: string;
  /** 0 是主干，1… 是泳道（按 lanes 的顺序加 1）。 */
  row: number;
  col: number;
  hidden: number;
}

/** 泳道从哪儿分出来：主干或别的泳道上的某个点；fold 表示在折起来的那段里（或者看不到）。 */
export type Anchor = { kind: "fold" } | { kind: "node"; id: string };

export interface Lane {
  name: string;
  level: LaneLevel;
  tags: string[];
  /** 泳道上的点（旧的在前）。 */
  nodes: LaneNode[];
  fork: Anchor;
  /** 合进主干的那个提交；没合是 null；合并点在折起来的那段里是 fold。 */
  merge: Anchor | null;
  /** 分支头就在主干上（没有自己的提交，或者快进合并的）。 */
  onTrunk: boolean;
  row: number;
  /** 泳道从哪一列开始、到哪一列结束（标注放在结束列右边）。 */
  startCol: number;
  endCol: number;
}

export interface LaneModel {
  name: string;
  integration: LaneRepoIn["integration"];
  /** 主干上的点（旧的在前）。 */
  trunk: LaneNode[];
  /** 左边折起来的一段：没有更早的就是 null。count 是折起来几个（不知道是 null）；shallow 是浅克隆缺历史。 */
  fold: { count: number | null; shallow: boolean } | null;
  lanes: Lane[];
  /** 一共几列（含折叠段那一列）。 */
  cols: number;
}

// ---------- 从 status 的结果到输入 ----------

const RANK: Record<LaneLevel, number> = { red: 0, yellow: 1, ok: 2, gray: 3 };

function arrows(b: BranchReport | undefined): string[] {
  if (!b || !b.upstream || b.gone || b.onlyLocal) return [];
  return [b.ahead ? `↑${b.ahead}` : "", b.behind ? `↓${b.behind}` : ""].filter(Boolean);
}

/** 一个分支的颜色和极短标注：远端的领先落后用箭头数字，能清理的灰色「可删」。 */
export function branchMarks(b: BranchReport | undefined, issues: Issue[]): { level: LaneLevel; tags: string[] } {
  const tags = arrows(b);
  const has = (s: string) => issues.some((i) => i.short === s);
  let level: LaneLevel = "ok";
  for (const i of issues) if (i.level !== "gray" && RANK[i.level] < RANK[level]) level = i.level;
  if (has("可删") || has("先别删")) {
    tags.push(has("可删") ? "可删" : "先别删");
    if (level !== "red") level = "gray";
  } else if (b && b.merged && !b.ownCommits && level === "ok") level = "gray";
  if (has("推上去")) tags.push("没推");
  if (has("先看再删")) tags.push("远端删了");
  const ci = issues.find((i) => i.short.startsWith("修检查"));
  if (ci) tags.push(`✗${ci.short.replace("修检查 ", "")}`);
  return { level, tags };
}

export function laneInput(facts: RepoFacts, report: RepoReport, graph: RepoGraph): LaneRepoIn {
  const I = facts.integration;
  const byName = new Map(report.branches.map((b) => [b.name, b]));
  const marks = (name: string) => branchMarks(byName.get(name), report.issues.filter((i) => i.where === name));
  return {
    name: facts.name,
    // 主干自己总是「已合进」的：不算灰。
    integration: I ? { name: I, sha: graph.integrationSha, ...marks(I), ...(marks(I).level === "gray" ? { level: "ok" as const } : {}) } : null,
    branches: facts.branches.filter((b) => b.name !== I).map((b) => ({ name: b.name, sha: b.sha, ...marks(b.name) })),
    commits: graph.commits,
    shallow: graph.shallow,
    trunkTotal: graph.trunkTotal,
  };
}

// ---------- 排版 ----------

const FOLD_ID = "fold";

export function buildLanes(input: LaneRepoIn): LaneModel {
  const byId = new Map(input.commits.map((c) => [c.sha, c]));
  const time = (sha: string) => byId.get(sha)?.time ?? 0;

  // 祖先（含自己），只在拿到的这段图里走。
  const ancestors = (start: string | null | undefined): Set<string> => {
    const seen = new Set<string>();
    if (!start || !byId.has(start)) return seen;
    const stack = [start];
    while (stack.length) {
      const s = stack.pop()!;
      if (seen.has(s)) continue;
      const c = byId.get(s);
      if (!c) continue;
      seen.add(s);
      for (const p of c.parents) if (!seen.has(p)) stack.push(p);
    }
    return seen;
  };

  // 主干：第一父链，新的在前，最多 TRUNK_WINDOW 个。
  const isha = input.integration?.sha ?? null;
  const chain: string[] = [];
  for (let s = isha; s && byId.has(s) && chain.length < TRUNK_WINDOW; s = byId.get(s)!.parents[0] ?? null) chain.push(s);
  chain.reverse();
  const oldest = chain.length ? byId.get(chain[0]!)! : null;
  const beyond = oldest ? oldest.parents[0] ?? null : null;
  let fold: LaneModel["fold"] = null;
  if (beyond) fold = { count: input.trunkTotal != null ? Math.max(0, input.trunkTotal - chain.length) : null, shallow: input.shallow && !byId.has(beyond) };
  else if (oldest && input.shallow) fold = { count: null, shallow: true };
  const trunkIdx = new Map(chain.map((s, i) => [s, i]));

  // 每个进了集成分支的提交，是从主干上哪个点开始被包含的（-1：折起来那段里）。
  const containIdx = new Map<string, number>();
  const claim = (start: string | null | undefined, idx: number) => {
    const stack = start ? [start] : [];
    while (stack.length) {
      const s = stack.pop()!;
      if (containIdx.has(s) || !byId.has(s)) continue;
      containIdx.set(s, idx);
      for (const p of byId.get(s)!.parents) stack.push(p);
    }
  };
  claim(beyond, -1);
  chain.forEach((s, i) => claim(s, i));

  interface Pending {
    b: LaneBranchIn;
    own: Set<string>;
    merge: Anchor | null;
    onTrunk: boolean;
    forkHint: Anchor | null;
  }
  const integrationAll = ancestors(isha);
  const pending: Pending[] = input.branches.map((b) => {
    const ci = containIdx.get(b.sha);
    if (!byId.has(b.sha)) return { b, own: new Set(), merge: null, onTrunk: false, forkHint: { kind: "fold" } };
    if (ci === undefined) {
      const own = ancestors(b.sha);
      for (const s of integrationAll) own.delete(s);
      return { b, own, merge: null, onTrunk: false, forkHint: null };
    }
    if (ci === -1) return { b, own: new Set(), merge: { kind: "fold" }, onTrunk: false, forkHint: { kind: "fold" } };
    if (trunkIdx.has(b.sha)) return { b, own: new Set(), merge: null, onTrunk: true, forkHint: { kind: "node", id: b.sha } };
    const m = byId.get(chain[ci]!)!;
    const own = ancestors(b.sha);
    for (const s of ancestors(m.parents[0])) own.delete(s);
    return { b, own, merge: { kind: "node", id: m.sha }, onTrunk: false, forkHint: null };
  });

  // 几条分支共用的提交只画一次：自己的提交少的先认领（从 a 开出来的 b 就从 a 的泳道上分出去）。
  const order = pending.map((p, i) => i).sort((x, y) => pending[x]!.own.size - pending[y]!.own.size || pending[x]!.b.name.localeCompare(pending[y]!.b.name));
  const owner = new Map<string, number>(); // sha → 泳道（pending 的下标）
  const laneShas: string[][] = pending.map(() => []);
  for (const i of order) {
    const mine = [...pending[i]!.own].filter((s) => !owner.has(s));
    for (const s of mine) owner.set(s, i);
    laneShas[i] = topo(mine, byId);
  }

  // 节点：主干、各泳道（太长的把旧的折成一个点）。
  const nodeOf = new Map<string, string>(); // sha → 节点 id
  const nodes: { id: string; time: number; after: string[]; row: number; hidden: number }[] = [];
  const trunkNodes: string[] = [];
  if (fold) nodes.push({ id: FOLD_ID, time: -Infinity, after: [], row: 0, hidden: 0 });
  chain.forEach((s, i) => {
    nodes.push({ id: s, time: time(s), after: i ? [chain[i - 1]!] : fold ? [FOLD_ID] : [], row: 0, hidden: 0 });
    nodeOf.set(s, s);
    trunkNodes.push(s);
  });
  const laneNodeIds: string[][] = pending.map(() => []);
  pending.forEach((_, i) => {
    const shas = laneShas[i]!;
    const cut = shas.length > LANE_MAX ? shas.length - (LANE_MAX - 1) : 0;
    if (cut) {
      const id = `+${pending[i]!.b.name}`;
      for (const s of shas.slice(0, cut)) nodeOf.set(s, id);
      laneNodeIds[i]!.push(id);
      nodes.push({ id, time: time(shas[0]!), after: [], row: -1 - i, hidden: cut });
    }
    for (const s of shas.slice(cut)) {
      nodeOf.set(s, s);
      laneNodeIds[i]!.push(s);
      nodes.push({ id: s, time: time(s), after: [], row: -1 - i, hidden: 0 });
    }
  });

  // 分叉点：泳道最旧那个提交的父提交在哪儿。
  const anchorOf = (sha: string | undefined): Anchor => {
    if (!sha || !byId.has(sha)) return { kind: "fold" };
    const id = nodeOf.get(sha);
    if (id) return { kind: "node", id };
    const ci = containIdx.get(sha);
    return ci === undefined || ci < 0 ? { kind: "fold" } : { kind: "node", id: chain[ci]! };
  };
  // 没有自己的点（头就在主干或别的泳道上）：从那个点伸出一小截，不连合并点。
  const forks: Anchor[] = pending.map((p, i) => p.forkHint ?? (laneShas[i]!.length ? anchorOf(byId.get(laneShas[i]![0]!)!.parents[0]) : anchorOf(p.b.sha)));
  pending.forEach((p, i) => {
    if (!laneShas[i]!.length && p.merge?.kind === "node") p.merge = null;
  });

  // 先后约束：泳道第一个点在分叉点后面，合并点在泳道最后一个点后面，泳道里一个接一个。
  const byNode = new Map(nodes.map((n) => [n.id, n]));
  pending.forEach((p, i) => {
    const ids = laneNodeIds[i]!;
    ids.forEach((id, k) => {
      const n = byNode.get(id)!;
      if (k) n.after.push(ids[k - 1]!);
      else {
        const f = forks[i]!;
        n.after.push(f.kind === "node" ? f.id : fold ? FOLD_ID : "");
      }
    });
    if (p.merge?.kind === "node" && ids.length) byNode.get(p.merge.id)!.after.push(ids.at(-1)!);
  });
  const colOf = columns(nodes);

  const lanes: Lane[] = pending.map((p, i) => {
    const ids = laneNodeIds[i]!;
    const fork = forks[i]!;
    const at = (a: Anchor | null) => (a && a.kind === "node" ? colOf.get(a.id)! : 0);
    const startCol = at(fork);
    const endCol = p.merge ? at(p.merge) : ids.length ? colOf.get(ids.at(-1)!)! : startCol;
    return {
      name: p.b.name,
      level: p.b.level,
      tags: p.b.tags,
      nodes: [],
      fork,
      merge: p.merge,
      onTrunk: p.onTrunk,
      row: 0,
      startCol,
      endCol,
    };
  });
  // 行：结束得晚的在上面；一样的按名字。
  const rowOrder = lanes.map((_, i) => i).sort((x, y) => lanes[y]!.endCol - lanes[x]!.endCol || lanes[x]!.name.localeCompare(lanes[y]!.name));
  rowOrder.forEach((li, r) => (lanes[li]!.row = r + 1));
  lanes.forEach((l, i) => {
    l.nodes = laneNodeIds[i]!.map((id) => ({ id, row: l.row, col: colOf.get(id)!, hidden: byNode.get(id)!.hidden }));
  });
  const sorted = rowOrder.map((i) => lanes[i]!);

  const trunk: LaneNode[] = trunkNodes.map((id) => ({ id, row: 0, col: colOf.get(id)!, hidden: 0 }));
  return { name: input.name, integration: input.integration, trunk, fold, lanes: sorted, cols: nodes.length };
}

/** 一组提交按「父在前、早的在前」排。 */
function topo(shas: string[], byId: Map<string, GraphCommit>): string[] {
  const set = new Set(shas);
  const indeg = new Map<string, number>(shas.map((s) => [s, 0]));
  const kids = new Map<string, string[]>();
  for (const s of shas)
    for (const p of byId.get(s)!.parents)
      if (set.has(p)) {
        indeg.set(s, indeg.get(s)! + 1);
        kids.set(p, [...(kids.get(p) ?? []), s]);
      }
  const t = (s: string) => byId.get(s)!.time;
  const ready = shas.filter((s) => indeg.get(s) === 0);
  const out: string[] = [];
  while (ready.length) {
    ready.sort((a, b) => t(a) - t(b) || a.localeCompare(b));
    const s = ready.shift()!;
    out.push(s);
    for (const k of kids.get(s) ?? []) {
      indeg.set(k, indeg.get(k)! - 1);
      if (indeg.get(k) === 0) ready.push(k);
    }
  }
  return out;
}

/** 每个点一列：先后约束（after）满足，其余按时间。 */
function columns(nodes: { id: string; time: number; after: string[] }[]): Map<string, number> {
  const ids = new Set(nodes.map((n) => n.id));
  const indeg = new Map<string, number>();
  const kids = new Map<string, string[]>();
  for (const n of nodes) {
    const deps = [...new Set(n.after.filter((a) => a && ids.has(a) && a !== n.id))];
    indeg.set(n.id, deps.length);
    for (const d of deps) kids.set(d, [...(kids.get(d) ?? []), n.id]);
  }
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const cmp = (a: string, b: string) => byId.get(a)!.time - byId.get(b)!.time || a.localeCompare(b);
  const ready = nodes.filter((n) => indeg.get(n.id) === 0).map((n) => n.id);
  const col = new Map<string, number>();
  while (ready.length) {
    ready.sort(cmp);
    const id = ready.shift()!;
    col.set(id, col.size);
    for (const k of kids.get(id) ?? []) {
      indeg.set(k, indeg.get(k)! - 1);
      if (indeg.get(k) === 0) ready.push(k);
    }
  }
  // 万一有环（不该有），剩下的接着排。
  for (const n of [...nodes].sort((a, b) => cmp(a.id, b.id))) if (!col.has(n.id)) col.set(n.id, col.size);
  return col;
}
