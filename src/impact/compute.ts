// impact 影响面（设计 §5）：改一个文件、一个仓库或一个标识符，会碰到哪些仓库、要跑什么测试。
// 这里全是纯函数：认输入、按快照的边算受影响的仓库、按 package.json 猜测试命令。跑 git 的在 collect.ts。

import type { Evidence, Level, Snapshot } from "../deps/types.ts";
import { parseJson, slash } from "../deps/util.ts";

export type Target =
  | { type: "file"; repo: string; path: string; dir?: boolean }
  | { type: "repo"; repo: string }
  | { type: "ident"; ident: string; matches: string[] };

/** 副本：有它的一份拷贝；成对：注释或 .codeatlas.json 说要一起改；用到：依赖、路径、端口、发布列表、usage。 */
export type Relation = "副本" | "成对" | "用到";
export const RELATIONS: Relation[] = ["副本", "成对", "用到"];

export interface Detail {
  relation: Relation;
  /** 对方那边是什么：副本的文件、成对的文件、用到的方式（kind what）。 */
  what: string;
  evidence: Evidence[];
}

export interface Hit {
  repo: string;
  relations: Relation[];
  /** 这个仓库里直接受影响的文件（仓库内路径），给 vitest related 用。 */
  files: string[];
  details: Detail[];
  /** 相关的边已经落后、对不上了（取最重的；灰不算）。 */
  level?: "red" | "yellow";
  /** 要跑的测试（collect 填）。 */
  test?: string;
}

export interface Impact {
  target: Target;
  /** 给人看的名字：「app-core/api/types.ts」「shared-kit」「windows」。 */
  label: string;
  /** 改的是一份副本：源头在哪（仓库/路径）。 */
  source?: string;
  hits: Hit[];
}

export interface RepoFiles {
  name: string;
  files: Iterable<string>;
}

const inside = (p: string, dir: string) => dir === "" || p === dir || p.startsWith(`${dir}/`);
const join = (dir: string, rel: string) => [dir, rel].filter(Boolean).join("/");
const under = (p: string, dir: string) => (p === dir ? "" : dir === "" ? p : p.slice(dir.length + 1));

/** usage 收集到的名字对不对得上：一样，或去掉 `kind:` 前缀后一样。 */
export function identMatches(entry: string, ident: string): boolean {
  return entry === ident || (!ident.includes(":") && entry.endsWith(`:${ident}`) && entry.slice(0, -ident.length - 1).indexOf(":") < 0);
}

/**
 * 认输入：`仓库/路径`（或只写仓库名）→ 文件或仓库；只给文件名（或路径的后半段）→ 在扫到的仓库里找；
 * 都不是 → 在 usage 收集到的名字里找。好几个同名文件时优先当它是来源那一边（别的是它的副本），认不出才列出来让人挑。
 */
export function resolveTarget(input: string, repos: RepoFiles[], snap: Pick<Snapshot, "edges" | "uses">): Target | string {
  const s = slash(input.trim()).replace(/^(?:\.{1,2}\/)+/, "").replace(/\/+$/, "");
  if (!s) return "要给一个文件路径、文件名或名字";
  const segs = s.split("/");
  const repo = repos.find((r) => r.name === segs[0]) ?? repos.find((r) => r.name.toLowerCase() === segs[0]!.toLowerCase());
  if (repo) {
    if (segs.length === 1) return { type: "repo", repo: repo.name };
    const path = segs.slice(1).join("/");
    const files = [...repo.files];
    if (files.includes(path)) return { type: "file", repo: repo.name, path };
    if (files.some((f) => f.startsWith(`${path}/`))) return { type: "file", repo: repo.name, path, dir: true };
    return `${repo.name} 的集成分支上没有 ${path}`;
  }
  const cands: { repo: string; path: string }[] = [];
  for (const r of repos) for (const f of r.files) if (f === s || f.endsWith(`/${s}`)) cands.push({ repo: r.name, path: f });
  if (cands.length === 1) return { type: "file", ...cands[0]! };
  if (cands.length > 1) {
    const copies = snap.edges.filter((e) => e.kind === "copy" && e.files?.from !== undefined && e.files.to !== undefined);
    const isCopy = (c: { repo: string; path: string }) => copies.some((e) => e.to === c.repo && inside(c.path, e.files!.to!));
    let sources = cands.filter((c) => !isCopy(c));
    // 还有好几个时，优先是其中某个副本的来源的那一个（同名文件在别的仓库里碰巧也有）。
    if (sources.length > 1) {
      const origins = sources.filter((c) =>
        copies.some((e) => e.from === c.repo && inside(c.path, e.files!.from!) && cands.some((x) => x.repo === e.to && x.path === join(e.files!.to!, under(c.path, e.files!.from!)))),
      );
      if (origins.length) sources = origins;
    }
    if (sources.length === 1) return { type: "file", ...sources[0]! };
    const list = cands.slice(0, 8).map((c) => `${c.repo}/${c.path}`).join("、");
    return `有 ${cands.length} 个叫 ${s} 的文件，写成「仓库/路径」挑一个：${list}${cands.length > 8 ? " 等" : ""}`;
  }
  const matches = [...new Set(Object.values(snap.uses).flat().filter((u) => identMatches(u, s)))].sort();
  if (matches.length) return { type: "ident", ident: s, matches };
  return `没找到 ${s}：不是扫到的仓库里的文件，也不是 .codeatlas.json 的 usage 收集到的名字`;
}

export function targetLabel(t: Target): string {
  return t.type === "file" ? `${t.repo}/${t.path}` : t.type === "repo" ? t.repo : t.ident;
}

export interface Site {
  repo: string;
  file: string;
  line: number;
}

/** 按快照的边（和 usage 的每一处）算受影响的仓库。link（链接、提到）不算。 */
export function computeImpact(snap: Snapshot, target: Target, sites: Site[] = []): Impact {
  const hits = new Map<string, Hit>();
  const hit = (repo: string, relation: Relation, what: string, evidence: Evidence[], file?: string, level?: Level) => {
    const h: Hit = hits.get(repo) ?? { repo, relations: [], files: [], details: [] };
    if (level === "red" || (level === "yellow" && h.level !== "red")) h.level = level;
    if (!h.relations.includes(relation)) h.relations.push(relation);
    if (file && !h.files.includes(file)) h.files.push(file);
    if (!h.details.some((d) => d.relation === relation && d.what === what)) h.details.push({ relation, what, evidence });
    hits.set(repo, h);
  };
  let source: string | undefined;
  const edges = snap.edges.filter((e) => e.kind !== "link" && e.from !== e.to);

  if (target.type === "file") {
    const { repo: R, path: p } = target;
    for (const e of edges) {
      const f = e.files ?? {};
      if (e.kind === "copy") {
        if (e.from === R && f.from !== undefined && f.to !== undefined && inside(p, f.from)) {
          const there = join(f.to, under(p, f.from));
          hit(e.to, "副本", there, e.evidence, target.dir ? undefined : there, e.drift?.level);
        } else if (e.to === R && f.from !== undefined && f.to !== undefined && inside(p, f.to)) {
          // 改的是副本：来源那边列出来，同一个来源的别的副本也列出来。
          const origin = join(f.from, under(p, f.to));
          source = `${e.from}/${origin}`;
          hit(e.from, "副本", `${origin}（来源）`, e.evidence, target.dir ? undefined : origin, e.drift?.level);
          for (const o of edges) {
            const g = o.files ?? {};
            if (o === e || o.kind !== "copy" || o.from !== e.from || o.to === R || g.from === undefined || g.to === undefined || !inside(origin, g.from)) continue;
            const there = join(g.to, under(origin, g.from));
            hit(o.to, "副本", there, o.evidence, target.dir ? undefined : there, o.drift?.level);
          }
        }
      } else if (e.kind === "pair") {
        if (e.from === R && f.from !== undefined && f.to !== undefined && (inside(p, f.from) || inside(f.from, p))) hit(e.to, "成对", f.to, e.evidence, f.to, e.drift?.level);
        else if (e.to === R && f.from !== undefined && f.to !== undefined && (inside(p, f.to) || inside(f.to, p))) hit(e.from, "成对", f.from, e.evidence, f.from, e.drift?.level);
      } else if (e.from === R) {
        const byPath = f.from !== undefined && (inside(p, f.from) || (!!target.dir && inside(f.from, p)));
        const wholeRepo = e.kind === "dep" && f.from === undefined;
        const named = e.evidence.some((ev) => ev.repo === R && (ev.file === p || (!!target.dir && inside(ev.file, p))));
        if (byPath || wholeRepo || named) hit(e.to, "用到", `${e.kind} ${e.what}`, e.evidence, undefined, e.drift?.level);
      }
    }
  } else if (target.type === "repo") {
    for (const e of edges) {
      if (e.kind === "pair") {
        if (e.from === target.repo) hit(e.to, "成对", e.files?.to ?? e.what, e.evidence, e.files?.to, e.drift?.level);
        else if (e.to === target.repo) hit(e.from, "成对", e.files?.from ?? e.what, e.evidence, e.files?.from, e.drift?.level);
      } else if (e.from === target.repo) {
        if (e.kind === "copy") hit(e.to, "副本", e.files?.to ?? e.what, e.evidence, undefined, e.drift?.level);
        else hit(e.to, "用到", `${e.kind} ${e.what}`, e.evidence, undefined, e.drift?.level);
      }
    }
  } else {
    const bySite = new Map<string, Site[]>();
    for (const s of sites) bySite.set(s.repo, [...(bySite.get(s.repo) ?? []), s]);
    for (const [group, ids] of Object.entries(snap.uses)) {
      if (!ids.some((u) => target.matches.includes(u))) continue;
      const repo = group.split("/")[0]!;
      const evs = (bySite.get(repo) ?? []).filter((s) => group === repo || inside(s.file, group.slice(repo.length + 1)));
      hit(repo, "用到", group === repo ? target.ident : `${group.slice(repo.length + 1)} 用 ${target.ident}`, evs.map((s) => ({ repo, file: s.file, line: s.line })));
      const h = hits.get(repo)!;
      for (const s of evs) if (!h.files.includes(s.file)) h.files.push(s.file);
    }
  }

  const self = target.type === "ident" ? undefined : target.repo;
  const list = [...hits.values()]
    .filter((h) => h.repo !== self)
    .map((h) => ({ ...h, relations: RELATIONS.filter((r) => h.relations.includes(r)), details: [...h.details].sort((a, b) => RELATIONS.indexOf(a.relation) - RELATIONS.indexOf(b.relation)) }))
    .sort((a, b) => RELATIONS.indexOf(a.relations[0]!) - RELATIONS.indexOf(b.relations[0]!) || a.repo.localeCompare(b.repo));
  return { target, label: targetLabel(target), ...(source ? { source } : {}), hits: list };
}

const NPM_DEFAULT_TEST = /no test specified/;
const quote = (f: string) => (/[\s"'&|;<>()$`]/.test(f) ? `"${f.replace(/"/g, '\\"')}"` : f);

/**
 * 只认通用约定：有 vitest、又知道受影响的文件 → `npx vitest related --run <文件>`；
 * package.json 有 test 脚本 → `npm test`；有 vitest → `npx vitest run`；都没有 → 「这个仓库的测试」。
 */
export function testCommand(pkgText: string | undefined, files: string[], vitestConfig = false): string {
  const pkg = (parseJson(pkgText ?? "") ?? {}) as { scripts?: Record<string, unknown>; dependencies?: Record<string, unknown>; devDependencies?: Record<string, unknown> };
  const test = typeof pkg.scripts?.test === "string" && !NPM_DEFAULT_TEST.test(pkg.scripts.test) ? pkg.scripts.test : undefined;
  const vitest = vitestConfig || !!pkg.devDependencies?.vitest || !!pkg.dependencies?.vitest || /\bvitest\b/.test(test ?? "");
  if (vitest && files.length) return `npx vitest related --run ${files.map(quote).join(" ")}`;
  if (test) return "npm test";
  if (vitest) return "npx vitest run";
  return "这个仓库的测试";
}
