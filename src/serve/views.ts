// 网页要的 JSON：把现状、快照、影响面整理成「一行结论 + 有事的一件一行 + 正常的折起来 + 图」。纯函数。
// 计算都在 src/status、src/deps、src/impact 里；这里只挑字段、数红黄、配上图。

import type { Edge, Level, Snapshot } from "../deps/types.ts";
import type { Impact } from "../impact/compute.ts";
import { edgePhrase, isStrong, where } from "../render/deps-text.ts";
import { impactHeadline } from "../render/impact-text.ts";
import type { StatusReport } from "../status/types.ts";

export interface Svgs {
  light: string;
  dark: string;
}

/** 顶上一行：几件要处理、红黄各几处；都没有就是「都正常」。 */
export interface Summary {
  todo: number;
  red: number;
  yellow: number;
  line: string;
}

export function summarize(levels: Level[], unit = "件要处理"): Summary {
  const red = levels.filter((l) => l === "red").length;
  const yellow = levels.filter((l) => l === "yellow").length;
  const todo = red + yellow;
  return { todo, red, yellow, line: todo ? `${todo} ${unit}` : "都正常" };
}

export interface StatusItem {
  level: Level;
  repo: string;
  /** 分支名、工作树路径，或空（整个仓库）。 */
  where: string;
  short: string;
  text: string;
  fix?: string;
  /** 图上高亮哪个分支（where 是分支名时）。 */
  branch?: string;
}

export interface StatusView {
  summary: Summary;
  items: StatusItem[];
  ok: { name: string; line: string }[];
  notes: string[];
  svg: Svgs;
}

export function statusView(r: StatusReport, svg: Svgs): StatusView {
  const branchesOf = new Map(r.repos.map((x) => [x.name, new Set(x.branches.map((b) => b.name))]));
  const items: StatusItem[] = r.actions.map((a) => ({
    level: a.level,
    repo: a.repo,
    where: a.where,
    short: a.short,
    text: a.text,
    ...(a.fix ? { fix: a.fix } : {}),
    ...(a.where && branchesOf.get(a.repo)?.has(a.where) ? { branch: a.where } : {}),
  }));
  return {
    summary: summarize(items.map((i) => i.level)),
    items,
    ok: r.repos.filter((x) => x.ok).map((x) => ({ name: x.name, line: x.line })),
    notes: [...r.notes, ...(r.prNote ? [r.prNote] : [])],
    svg,
  };
}

export interface DepsItem {
  level: Level;
  /** 挂在边上的：「plugin-a 用 app-core（copy api/）」；不挂在边上的是空。 */
  head: string;
  /** 说明的第一句（默认显示）；text 是完整的（点开才看）。 */
  short: string;
  text: string;
  fix: string;
  evidence: string[];
  /** 图上高亮哪些仓库；edge 是挂在哪条边上。 */
  repos: string[];
  /** 不挂在边上的问题是哪种规则（点开才看）。 */
  kind?: string;
  edge?: { from: string; to: string; kind: string };
}

export interface DepsView {
  summary: Summary;
  /** 几个仓库、几条关系。 */
  counts: { repos: number; edges: number };
  items: DepsItem[];
  ok: string[];
  notes: string[];
  svg: Svgs;
}

const RANK: Record<Level, number> = { red: 0, yellow: 1, gray: 2 };
const firstClause = (s: string) => s.split("；")[0]!;

export function depsView(snap: Snapshot, svg: Svgs): DepsView {
  const names = new Set(snap.repos.map((r) => r.name));
  const items: DepsItem[] = [];
  const edgeItem = (e: Edge): DepsItem => ({
    level: e.drift!.level,
    head: edgePhrase(e),
    short: firstClause(e.drift!.text),
    text: e.drift!.text,
    fix: e.drift!.fix,
    evidence: e.evidence.map(where),
    repos: [...new Set([e.from, e.to])].filter((n) => names.has(n)),
    edge: { from: e.from, to: e.to, kind: e.kind },
  });
  for (const e of snap.edges) if (e.drift && e.drift.level !== "gray") items.push(edgeItem(e));
  for (const i of snap.issues) {
    if (i.level === "gray") continue;
    const repos = [...new Set([...i.evidence.map((ev) => ev.repo), ...(i.target ? [i.target] : [])])].filter((n) => names.has(n));
    items.push({ level: i.level, head: "", short: firstClause(i.text), text: i.text, fix: i.fix, evidence: i.evidence.map(where), repos, kind: i.kind });
  }
  items.sort((a, b) => RANK[a.level] - RANK[b.level]);
  const touched = new Set(items.flatMap((i) => i.repos));
  return {
    summary: summarize(items.map((i) => i.level), "处要管"),
    counts: { repos: snap.repos.length, edges: snap.edges.filter(isStrong).length },
    items,
    ok: snap.repos.map((r) => r.name).filter((n) => !touched.has(n)),
    notes: snap.notes,
    svg,
  };
}

export interface ImpactView {
  line: string;
  source?: string;
  items: { repo: string; relations: string[]; level?: "red" | "yellow"; test: string; details: { relation: string; what: string; evidence: string[] }[] }[];
  svg: Svgs;
}

export function impactView(i: Impact, svg: Svgs): ImpactView {
  return {
    line: impactHeadline(i),
    ...(i.source ? { source: i.source } : {}),
    items: i.hits.map((h) => ({
      repo: h.repo,
      relations: h.relations,
      ...(h.level ? { level: h.level } : {}),
      test: h.test ?? "这个仓库的测试",
      details: h.details.map((d) => ({ relation: d.relation, what: d.what, evidence: d.evidence.map(where) })),
    })),
    svg,
  };
}
