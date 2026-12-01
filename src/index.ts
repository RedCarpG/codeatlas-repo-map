// 对外的库接口（设计 §9）：别的应用 `import { … } from "codeatlas"` 只用这里导出的。
// 别的文件都算内部的，可以随时改；这里的名字由 test/index.test.ts 锁住，改了要有意识地改。

import { runGit, type GitRunner } from "./git.ts";
import { scan, focus } from "./deps/scan.ts";
import { collectDocs } from "./docs/collect.ts";
import type { DocsReport } from "./docs/check.ts";
import { collectImpact } from "./impact/collect.ts";
import { renderFocus, renderText as renderDepsTextImpl } from "./render/deps-text.ts";
import { renderSvg } from "./render/deps-svg.ts";
import { renderDocsText as renderDocsTextImpl } from "./render/docs-text.ts";
import { renderImpactSvg as renderImpactSvgImpl } from "./render/impact-svg.ts";
import { renderImpactText as renderImpactTextImpl } from "./render/impact-text.ts";
import { buildLanes, laneInput } from "./render/lanes-layout.ts";
import { renderLanesSvg as renderLanesSvgImpl } from "./render/lanes-svg.ts";
import { collectAll } from "./status/collect.ts";
import { runGh, type GhRunner } from "./status/gh.ts";
import { collectGraph } from "./status/graph.ts";
import { buildReport } from "./status/judge.ts";
import { renderText as renderStatusTextImpl } from "./status/render.ts";
import type { RepoFacts, StatusReport } from "./status/types.ts";
import { findRepos as findReposImpl, type RepoDir } from "./workspace.ts";
import type { Snapshot } from "./deps/types.ts";
import type { Impact } from "./impact/compute.ts";

export type { GitRunner } from "./git.ts";
export type { GhRunner } from "./status/gh.ts";
export type { RepoDir } from "./workspace.ts";
export type { Drift, Edge, EdgeKind, Evidence, Issue, Level, RepoInfo, Snapshot } from "./deps/types.ts";
export type { Detail, Hit, Impact, Relation, Target } from "./impact/compute.ts";
export type { DocFinding, DocProblem, DocRef, DocsReport } from "./docs/check.ts";
export type {
  Action,
  BranchReport,
  BranchFacts,
  CiState,
  Issue as StatusIssue,
  Operation,
  PrInfo,
  RepoFacts,
  RepoReport,
  StatusReport,
  WorkingState,
  WorktreeFacts,
  WorktreeReport,
} from "./status/types.ts";

/** 图的配色：浅色或深色背景。 */
export type Theme = "light" | "dark";

/** 扫依赖的选项。 */
export interface ScanDepsOptions {
  /** 换掉跑 git 的函数（测试用）；不给就用本机 git。 */
  git?: GitRunner;
  /** 只看一个仓库：上游、下游各一层。 */
  focus?: string;
}

/** 读现状的选项。 */
export interface ReadStatusOptions {
  /** 先 `git fetch --all --prune`（只拉不推）。 */
  fetch?: boolean;
  /** 用本机 gh 查 PR（默认查；没装或没登录就跳过）。 */
  pr?: boolean;
  git?: GitRunner;
  gh?: GhRunner;
  /** 「现在」的时间（毫秒），判断多久没动用；默认 Date.now()。 */
  now?: number;
}

/** 读现状的结果：报告给人看，facts 留给泳道图用。 */
export interface StatusResult {
  report: StatusReport;
  facts: RepoFacts[];
  /** 读的是哪些仓库（带本机路径，只在内存里用）。 */
  repos: RepoDir[];
}

/** 算影响面的选项。 */
export interface ComputeImpactOptions {
  git?: GitRunner;
  /** 已经扫好的快照（scanDeps 出的，不带 focus）：给了就不重扫依赖，只补读要的文件；结果和不给一样。 */
  snapshot?: Snapshot;
}

/** 核对结构文档的选项。 */
export interface CheckDocsOptions {
  git?: GitRunner;
  /** 已经扫好的快照（scanDeps 出的，不带 focus）：给了就不重扫依赖。 */
  snapshot?: Snapshot;
}

/** 算影响面的结果。 */
export interface ImpactResult {
  impact: Impact;
  /** 算的时候顺带扫出来的依赖快照（给了 snapshot 就是它）。 */
  snapshot: Snapshot;
}

/** 找仓库：文件夹本身是仓库就用它，不是就往下找 depth 层（默认 2）。 */
export function findRepos(folders: string[], depth = 2): RepoDir[] {
  return findReposImpl(folders, depth);
}

/** 扫仓库之间的依赖关系，出快照（设计 §3、§4）；给了 focus 但没这个仓库时返回 undefined。只读。 */
export async function scanDeps(repos: RepoDir[], opts: ScanDepsOptions = {}): Promise<Snapshot | undefined> {
  const snap = await scan(repos, opts.git ? { git: opts.git } : {});
  return opts.focus ? focus(snap, opts.focus) : snap;
}

/** 读每个仓库现在的状态：分支、工作树、和远端差多少、PR（设计 §6）。除了 fetch 不写 git。 */
export async function readStatus(repos: RepoDir[], opts: ReadStatusOptions = {}): Promise<StatusResult> {
  const { facts, notes, prNote } = await collectAll(repos, { git: opts.git ?? runGit, gh: opts.pr === false ? undefined : (opts.gh ?? runGh), fetch: opts.fetch });
  return { report: buildReport(facts, opts.now ?? Date.now(), notes, prNote), facts, repos };
}

/** 改一个文件或名字会碰到哪些仓库、要跑什么测试（设计 §5）；认不出输入时返回一句说明。 */
export async function computeImpact(repos: RepoDir[], target: string, opts: ComputeImpactOptions = {}): Promise<ImpactResult | string> {
  return collectImpact(repos, target, { ...(opts.git ? { git: opts.git } : {}), ...(opts.snapshot ? { snapshot: opts.snapshot } : {}) });
}

/**
 * 核对各仓库手写的结构图、代码地图有没有过时（设计 §8、§10 第 5 步）：路径不存在、仓库名对不上、版本号过时、图里少了关系。
 * 读集成分支上的 docs/system-map.md、docs/code-map.md、docs/architecture.md、ARCHITECTURE.md（`.codeatlas.json` 的 `docs` 能改）。只读，不改文件。
 */
export async function checkDocs(repos: RepoDir[], opts: CheckDocsOptions = {}): Promise<DocsReport> {
  return collectDocs(repos, opts);
}

/** 依赖快照 → 文字；给 focus 就只说那个仓库（快照最好是 scanDeps 带 focus 出的）。 */
export function renderDepsText(snap: Snapshot, opts: { detail?: boolean; focus?: string } = {}): string {
  if (opts.focus) {
    const name = snap.repos.find((r) => r.name.toLowerCase() === opts.focus!.toLowerCase())?.name;
    if (name) return renderFocus(snap, name, { detail: opts.detail });
  }
  return renderDepsTextImpl(snap, { detail: opts.detail });
}

/** 依赖快照 → 全景图 SVG；links 也画互相提到的。每个仓库节点带 `data-repo="<名字>"`（repoIds: false 不加），用的应用能按它高亮。 */
export function renderDepsSvg(snap: Snapshot, opts: { theme?: Theme; links?: boolean; repoIds?: boolean } = {}): string {
  return renderSvg(snap, { theme: opts.theme, links: opts.links, repoIds: opts.repoIds ?? true });
}

/** 现状报告 → 文字：第一行结论，有事的一件一行；detail 加明细，color 加终端颜色。 */
export function renderStatusText(report: StatusReport, opts: { detail?: boolean; color?: boolean } = {}): string {
  return renderStatusTextImpl(report, opts);
}

/** 现状 → 分支泳道图 SVG；给 repo 只画那一个仓库（没有这个仓库返回 undefined）。要读提交图，所以是异步的。 */
export async function renderLanesSvg(status: StatusResult, opts: { theme?: Theme; repo?: string; git?: GitRunner } = {}): Promise<string | undefined> {
  const picked = opts.repo ? status.facts.filter((f) => f.name.toLowerCase() === opts.repo!.toLowerCase()) : status.facts;
  if (opts.repo && !picked.length) return undefined;
  const git = opts.git ?? runGit;
  const models = await Promise.all(
    picked.map(async (f) => {
      const dir = status.repos.find((r) => r.name === f.name)!;
      const graph = await collectGraph(git, dir.path, f);
      return buildLanes(laneInput(f, status.report.repos.find((r) => r.name === f.name)!, graph));
    }),
  );
  return renderLanesSvgImpl(models, { theme: opts.theme });
}

/** 影响面 → 文字；detail 列每一处出处。 */
export function renderImpactText(impact: Impact, opts: { detail?: boolean } = {}): string {
  return renderImpactTextImpl(impact, opts);
}

/** 影响面 → 只画受影响部分的小图 SVG。受影响仓库的框带 `data-repo="<名字>"`（repoIds: false 不加）。 */
export function renderImpactSvg(impact: Impact, opts: { theme?: Theme; repoIds?: boolean } = {}): string {
  return renderImpactSvgImpl(impact, { theme: opts.theme, repoIds: opts.repoIds ?? true });
}

/** 核对结果 → 文字：一行结论，然后一处一行「文件:行  过时的那几个字  → 应该是」；detail 加说明和图里少了的关系。 */
export function renderDocsText(report: DocsReport, opts: { detail?: boolean } = {}): string {
  return renderDocsTextImpl(report, opts);
}
