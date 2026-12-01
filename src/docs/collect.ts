// docs 跑命令的薄薄一层：扫仓库（或用给好的快照）、读各仓库集成分支上的结构文档、收集有版本的名字。
// 判断都在 check.ts 的纯函数里。

import { runGit, type GitRunner } from "../git.ts";
import { openRepo, type RepoView } from "../deps/gitview.ts";
import { parseSourceJson, sourceVersion } from "../deps/rules/copy.ts";
import { npmDeps } from "../deps/rules/dep.ts";
import { scanRepos } from "../deps/scan.ts";
import type { Snapshot } from "../deps/types.ts";
import { compareVersions, latestVersionTag, parseVersion, slugKey } from "../deps/util.ts";
import type { RepoDir } from "../workspace.ts";
import {
  judgeDocs,
  parseDocsConfig,
  parseVersionsConfig,
  pickDocs,
  readDeclaredVersion,
  type DocFacts,
  type DocFinding,
  type DocResolved,
  type DocsReport,
  type DocText,
  type RepoFacts,
  type VersionFact,
} from "./check.ts";

export interface DocsOptions {
  git?: GitRunner;
  /** 已经扫好的快照（scanDeps 出的）：有它就不重扫依赖，只打开仓库读文件。 */
  snapshot?: Snapshot;
}

const isPkg = (f: string) => f === "package.json" || f.endsWith("/package.json");

export async function collectDocs(dirs: RepoDir[], opts: DocsOptions = {}): Promise<DocsReport> {
  let snapshot: Snapshot;
  let repos: RepoView[];
  const git = opts.git ?? runGit;
  if (opts.snapshot) {
    snapshot = opts.snapshot;
    repos = await Promise.all(dirs.map((d) => openRepo(git, d.name, d.path)));
  } else {
    const scanned = await scanRepos(dirs, { git });
    snapshot = scanned.snapshot;
    repos = scanned.repos;
  }
  const live = repos.filter((r) => r.head);
  const notes: string[] = [];

  // 文档
  const docs: DocText[] = [];
  for (const r of live) {
    const list = parseDocsConfig(await r.read(".codeatlas.json"));
    const { docs: files, missing } = pickDocs(r.files.keys(), list);
    if (list) for (const m of missing) notes.push(`${r.name}/.codeatlas.json 的 docs 里列了 ${m}，集成分支上没有`);
    for (const f of files) {
      const text = await r.read(f);
      if (text !== undefined) docs.push({ repo: r.name, file: f, text });
    }
  }

  // 每个仓库：别的叫法、文件；顺带收依赖的包名和钉的标签。
  const facts: RepoFacts[] = [];
  const known: string[] = [];
  const pins: { slug: string; name: string; ref: string }[] = [];
  const rootPkg = new Map<string, { name?: string; version?: string }>();
  for (const r of live) {
    const aliases: string[] = [];
    if (r.remote) aliases.push(slugKey(r.remote).split("/")[1]!);
    for (const f of r.files.keys()) {
      if (!isPkg(f)) continue;
      const text = await r.read(f);
      if (!text) continue;
      const pkg = npmDeps(text);
      if (pkg.name) aliases.push(pkg.name);
      if (f === "package.json") rootPkg.set(r.name, pkg);
      for (const d of pkg.deps) {
        known.push(d.name);
        if (d.spec.type === "git" && d.spec.ref) pins.push({ slug: d.spec.slug.toLowerCase(), name: d.name, ref: d.spec.ref.replace(/^semver:/, "") });
      }
    }
    facts.push({ name: r.name, aliases: [...new Set(aliases.filter((a) => a.toLowerCase() !== r.name.toLowerCase()))], owner: r.remote ? slugKey(r.remote).split("/")[0] : undefined, remote: r.remote?.split("/")[2], files: [...r.files.keys()] });
  }

  // 有版本的名字：仓库的 package.json 版本、最新的版本标签；依赖钉的标签、副本 SOURCE.json 记的版本也算对。
  const versions: VersionFact[] = [];
  for (const r of live) {
    const pkg = rootPkg.get(r.name);
    const latest = latestVersionTag(await r.tags());
    const accepted = [pkg?.version, latest].filter((x): x is string => !!x);
    const slug = r.remote ? slugKey(r.remote) : undefined;
    for (const p of pins) if (p.slug === slug || p.slug.split("/")[1] === r.name.toLowerCase()) accepted.push(p.ref);
    for (const e of snapshot.edges) {
      if (e.kind !== "copy" || e.from !== r.name) continue;
      const user = live.find((x) => x.name === e.to);
      const ev = e.evidence[0];
      const info = user && ev ? parseSourceJson((await user.read(ev.file)) ?? "") : undefined;
      if (info?.version) accepted.push(info.version);
    }
    const current = pkg?.version ?? latest ?? accepted[0];
    if (!current) continue;
    const names = [...new Set([r.name, pkg?.name, slug?.split("/")[1]].filter((n): n is string => !!n))];
    versions.push({ names, current, accepted: [...new Set(accepted)] });
  }

  // 内置：别人复制了这个仓库的东西、SOURCE.json 带 api 时，这个仓库自己文档里的「API 1.40」也比一下（取来源和各副本里最新的）。
  for (const r of live) {
    const seen: string[] = [];
    for (const e of snapshot.edges) {
      if (e.kind !== "copy" || e.from !== r.name) continue;
      const user = live.find((x) => x.name === e.to);
      const ev = e.evidence[0];
      const info = user && ev ? parseSourceJson((await user.read(ev.file)) ?? "") : undefined;
      if (info?.versionKey !== "api" || !info.version) continue;
      seen.push(info.version);
      const theirs = await sourceVersion(r, e.files?.from ?? "", "api");
      if (theirs) seen.push(theirs);
    }
    const best = newest(seen);
    if (best) versions.push({ names: ["API"], current: best, accepted: [best], gap: 3, repos: [r.name], caseSensitive: true });
  }

  // 项目在 .codeatlas.json 里声明的：名字 → 从哪个文件读版本（读集成分支上的）。
  for (const r of live) {
    const { sources, problems } = parseVersionsConfig(await r.read(".codeatlas.json"));
    notes.push(...problems.map((p) => `${r.name}/.codeatlas.json：${p}`));
    for (const src of sources) {
      const v = readDeclaredVersion(src, await r.read(src.file));
      if (!v) {
        notes.push(`${r.name}/.codeatlas.json：versions 的「${src.name}」从 ${src.file} 读不到版本`);
        continue;
      }
      versions.push({ names: [src.name], current: v, accepted: [v], gap: 20 });
    }
  }

  const input: DocFacts = { repos: facts, known: [...new Set(known)], versions, edges: snapshot.edges };
  const judged = judgeDocs(docs, input);
  const { findings, ignored } = await dropIgnored(judged.findings, live, git);
  return { docs: docs.map(({ repo, file }) => ({ repo, file })), repos: live.length, findings, resolved: [...judged.resolved, ...ignored], notes };
}

function newest(vs: string[]): string | undefined {
  let best: { s: string; v: number[] } | undefined;
  for (const s of vs) {
    const v = parseVersion(s);
    if (v && (!best || compareVersions(v, best.v) > 0)) best = { s, v };
  }
  return best?.s;
}

/** 找不到的路径里，被 .gitignore 挡的（本机配置这类）不算过时：`git check-ignore --no-index` 只读。 */
async function dropIgnored(findings: DocFinding[], repos: RepoView[], git: GitRunner): Promise<{ findings: DocFinding[]; ignored: DocResolved[] }> {
  const byRepo = new Map<string, DocFinding[]>();
  for (const f of findings) if (f.kind === "path" && f.target) byRepo.set(f.target.repo, [...(byRepo.get(f.target.repo) ?? []), f]);
  const drop = new Set<DocFinding>();
  for (const [name, fs] of byRepo) {
    const r = repos.find((x) => x.name === name);
    if (!r) continue;
    const asked = [...new Set(fs.map((f) => (f.target!.dir ? `${f.target!.path}/` : f.target!.path)))];
    let out = "";
    try {
      out = await git(r.path, ["-c", "core.quotePath=false", "check-ignore", "--no-index", "--", ...asked]);
    } catch {
      continue; // 一个都没挡（退出码 1）或者 git 不认：都照常报
    }
    const hit = new Set(out.split(/\r?\n/).map((l) => l.trim().replace(/\/$/, "")).filter(Boolean));
    for (const f of fs) if (hit.has(f.target!.path)) drop.add(f);
  }
  return {
    findings: findings.filter((f) => !drop.has(f)),
    ignored: [...drop].map((f) => ({ repo: f.repo, file: f.file, line: f.line ?? 0, written: f.written, how: "ignored" as const, matches: [`${f.target!.repo}/${f.target!.path}`] })),
  };
}
