// 扫依赖：打开每个仓库的集成分支，跑通用规则（dep、copy、path、pair、port、link）和仓库自己声明的规则，合成快照（§4）。

import { existsSync } from "node:fs";
import { runGit, type GitRunner } from "../git.ts";
import { fallbackNote } from "../integration.ts";
import type { RepoDir } from "../workspace.ts";
import { makeWorld, type Found } from "./context.ts";
import { openRepo, type RepoView } from "./gitview.ts";
import { scanCopies } from "./rules/copy.ts";
import { applyRules, collectProvides, duplicateProvides, loadRules, type Provided, type Rule } from "./rules/declared.ts";
import { packageNames, scanDeps } from "./rules/dep.ts";
import { scanLinks } from "./rules/link.ts";
import { scanPairs, type PairRule } from "./rules/pair.ts";
import { scanPaths } from "./rules/path.ts";
import { findPorts, portEdges, type PortHit } from "./rules/port.ts";
import type { Drift, Edge, Issue, Level, Snapshot } from "./types.ts";

export interface ScanOptions {
  git?: GitRunner;
  exists?: (abs: string) => boolean;
  now?: Date;
}

const RANK: Record<Level, number> = { red: 0, yellow: 1, gray: 2 };

function worse(a: Drift | undefined, b: Drift | undefined): Drift | undefined {
  if (!a) return b;
  if (!b) return a;
  return RANK[b.level] < RANK[a.level] ? b : a;
}

/** 同一种、同一对仓库、同一个东西的边合成一条，出处合在一起，问题取最重的。 */
export function mergeEdges(edges: Edge[]): Edge[] {
  const by = new Map<string, Edge>();
  for (const e of edges) {
    const k = `${e.kind}\0${e.from}\0${e.to}\0${e.what}`;
    const had = by.get(k);
    if (!had) by.set(k, { ...e, evidence: [...e.evidence] });
    else {
      for (const ev of e.evidence) if (!had.evidence.some((x) => x.repo === ev.repo && x.file === ev.file && x.line === ev.line)) had.evidence.push(ev);
      had.drift = worse(had.drift, e.drift);
    }
  }
  return [...by.values()].sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to) || a.kind.localeCompare(b.kind) || a.what.localeCompare(b.what));
}

const sortIssues = (xs: Issue[]) => xs.sort((a, b) => RANK[a.level] - RANK[b.level] || a.kind.localeCompare(b.kind) || a.text.localeCompare(b.text));

export async function scan(dirs: RepoDir[], opts: ScanOptions = {}): Promise<Snapshot> {
  return (await scanRepos(dirs, opts)).snapshot;
}

export interface Scanned {
  snapshot: Snapshot;
  /** 打开的仓库（带本机路径，只在内存里用；impact 要读文件、找测试命令）。 */
  repos: RepoView[];
  /** 各仓库 `.codeatlas.json` 里认得的规则。 */
  rules: Map<string, Rule[]>;
}

export async function scanRepos(dirs: RepoDir[], opts: ScanOptions = {}): Promise<Scanned> {
  const git = opts.git ?? runGit;
  const repos: RepoView[] = await Promise.all(dirs.map((d) => openRepo(git, d.name, d.path)));
  const world = makeWorld(repos, opts.exists ?? existsSync);
  const all: Found = { edges: [], issues: [], notes: [], uses: {} };
  const merge = (f: Found) => {
    all.edges.push(...f.edges);
    all.issues.push(...f.issues);
    all.notes.push(...f.notes);
    for (const [k, v] of Object.entries(f.uses)) all.uses[k] = [...new Set([...(all.uses[k] ?? []), ...v])].sort();
  };

  for (const r of repos) {
    if (!r.head) all.notes.push(`${r.name}：读不到集成分支 ${r.ref}（空仓库？），跳过`);
    else if (r.fallback) all.notes.push(fallbackNote(r.name, r));
  }
  const live = repos.filter((r) => r.head);

  // 包名 → 仓库（名字对得上别的本地仓库的包名也算依赖）。
  const pkgOwners = new Map<string, string>();
  for (const r of live) for (const n of await packageNames(r)) if (!pkgOwners.has(n)) pkgOwners.set(n, r.name);

  // 仓库自己声明的规则：先收所有 provides，再跑其余的。
  const rulesOf = new Map<string, Rule[]>();
  const provided: Provided[] = [];
  for (const r of live) {
    const loaded = await loadRules(r);
    if (!loaded) continue;
    rulesOf.set(r.name, loaded.rules);
    all.notes.push(...loaded.notes);
    provided.push(...(await collectProvides(r, loaded.rules)));
  }
  all.issues.push(...duplicateProvides(provided));

  const tagCache = new Map<string, Promise<string[]>>();
  const portHits: PortHit[] = [];
  const results = await Promise.all(
    live.map(async (r) => {
      const pairRules = (rulesOf.get(r.name) ?? []).filter((x): x is PairRule => x.type === "pair");
      portHits.push(...(await findPorts(r)));
      const parts = await Promise.all([
        scanDeps(r, world, pkgOwners, tagCache),
        scanCopies(r, world),
        scanPaths(r, world),
        scanLinks(r, world),
        scanPairs(r, world, pairRules),
        rulesOf.has(r.name) ? applyRules(r, rulesOf.get(r.name)!, world, provided) : Promise.resolve(undefined),
      ]);
      return parts.filter((p): p is Found => !!p);
    }),
  );
  for (const list of results) for (const f of list) merge(f);
  all.edges.push(...portEdges(portHits));

  const snapshot: Snapshot = {
    scannedAt: (opts.now ?? new Date()).toISOString().replace(/\.\d{3}Z$/, "Z"),
    repos: repos.map((r) => ({ name: r.name, branch: r.ref, head: r.head, ...(r.remote ? { remote: r.remote } : {}), ...(rulesOf.has(r.name) ? { rules: true } : {}) })),
    edges: mergeEdges(all.edges),
    issues: sortIssues(all.issues),
    uses: Object.fromEntries(Object.entries(all.uses).sort(([a], [b]) => a.localeCompare(b))),
    notes: [...new Set(all.notes)],
  };
  return { snapshot, repos, rules: rulesOf };
}

/** 只看一个仓库：上游、下游各一层（--focus）。认不出名字返回 undefined。 */
export function focus(snap: Snapshot, name: string): Snapshot | undefined {
  const repo = snap.repos.find((r) => r.name === name) ?? snap.repos.find((r) => r.name.toLowerCase() === name.toLowerCase());
  if (!repo) return undefined;
  const edges = snap.edges.filter((e) => e.from === repo.name || e.to === repo.name);
  const keep = new Set([repo.name, ...edges.flatMap((e) => [e.from, e.to])]);
  return {
    ...snap,
    repos: snap.repos.filter((r) => keep.has(r.name)),
    edges,
    issues: snap.issues.filter((i) => i.evidence.some((e) => e.repo === repo.name)),
    uses: Object.fromEntries(Object.entries(snap.uses).filter(([k]) => k === repo.name || !snap.repos.some((r) => r.name === k))),
    notes: snap.notes.filter((n) => n.includes(repo.name)),
  };
}

/** 快照里所有出处的文件路径都是仓库内的相对路径；顺带检查一遍不带本机前缀（测试用）。 */
export function hasLocalPaths(snap: Snapshot, roots: string[]): boolean {
  const s = JSON.stringify(snap).replace(/\\\\/g, "/");
  return roots.some((r) => s.includes(r.replace(/\\/g, "/")));
}
