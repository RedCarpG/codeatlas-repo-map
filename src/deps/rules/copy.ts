// copy 复制的文件（§3.1）：`**/SOURCE.json` 写着这个文件夹是从哪个仓库的哪个提交复制来的。
// 落后：来源在那之后又改过被复制的文件（黄；只数副本里有的那些文件，来源文件夹里没复制过来的不算）；版本落后一个小版本（黄）、两个以上（红）。
// 没写来源路径（path）时，拿副本文件夹里的文件名去来源仓库找同名文件，大多数落在同一个文件夹下就认它（按文件名猜的）。

import type { Found, World } from "../context.ts";
import { emptyFound } from "../context.ts";
import type { RepoView } from "../gitview.ts";
import type { Drift, Level } from "../types.ts";
import { dirOf, lineOf, lines, minorsBehind, normalizeRemote, parseJson, parseVersion, slugKey } from "../util.ts";

export interface SourceInfo {
  /** 来源仓库：名字、owner/repo 或地址。 */
  repo?: string;
  /** 来源仓库里的路径。 */
  path?: string;
  commit?: string;
  /** 版本字段的名字（api 或 version）和值。 */
  versionKey?: string;
  version?: string;
}

const pick = (o: Record<string, unknown>, keys: string[]) => {
  for (const k of keys) if (typeof o[k] === "string" && o[k]) return { key: k, value: o[k] as string };
  return undefined;
};

export function parseSourceJson(text: string): SourceInfo | undefined {
  const o = parseJson(text);
  if (!o || typeof o !== "object" || Array.isArray(o)) return undefined;
  const r = o as Record<string, unknown>;
  const v = pick(r, ["api", "version"]);
  return {
    repo: pick(r, ["repo", "repository", "source", "from", "upstream", "url"])?.value,
    path: pick(r, ["path", "dir", "src", "sourcePath", "source_path"])?.value,
    commit: pick(r, ["commit", "sha", "rev"])?.value,
    versionKey: v?.key,
    version: v?.value,
  };
}

/** 来源写法 → 仓库。 */
export function findSourceRepo(world: World, written: string): RepoView | undefined {
  const remote = normalizeRemote(written);
  if (remote) return world.bySlug(slugKey(remote));
  const w = written.replace(/^github\.com\//i, "").replace(/\.git$/, "");
  if (/^[^/\s]+\/[^/\s]+$/.test(w)) return world.bySlug(w) ?? world.byName(w.split("/")[1]!);
  return world.byName(w);
}

/** 来源那边的版本：先看来源文件夹里的 package.json、VERSION，再看文件夹里带同名字段的 JSON。 */
export async function sourceVersion(src: RepoView, dir: string, key: string | undefined): Promise<string | undefined> {
  const pre = dir ? `${dir}/` : "";
  const pkg = parseJson((await src.read(`${pre}package.json`)) ?? "") as Record<string, unknown> | undefined;
  if (key === "version" && typeof pkg?.version === "string") return pkg.version;
  const vf = (await src.read(`${pre}VERSION`))?.trim();
  if (vf && key === "version") return vf;
  if (!key) return undefined;
  for (const f of src.files.keys()) {
    if (dirOf(f) !== dir || !f.endsWith(".json")) continue;
    const o = parseJson((await src.read(f)) ?? "") as Record<string, unknown> | undefined;
    if (o && typeof o === "object" && typeof o[key] === "string") return o[key] as string;
  }
  return undefined;
}

/** 目标仓库里有没有现成的同步脚本（名字带 sync/copy/vendor，内容提到这个文件夹或来源仓库）。 */
export function findSyncScript(pkgText: string | undefined, dir: string, srcName: string): string | undefined {
  const pkg = parseJson(pkgText ?? "") as { scripts?: Record<string, unknown> } | undefined;
  const last = dir.split("/").pop() ?? dir;
  for (const [name, cmd] of Object.entries(pkg?.scripts ?? {})) {
    if (typeof cmd !== "string" || !/sync|copy|vendor|pull/i.test(name)) continue;
    if ((last && (cmd.includes(last) || name.includes(last))) || cmd.includes(srcName)) return name;
  }
  return undefined;
}

/** 没写来源仓库时：在扫到的别的仓库里找谁有这个提交；有好几个时优先集成分支上有同名文件夹的。 */
export async function findRepoByCommit(world: World, self: RepoView, commit: string, path: string): Promise<RepoView | undefined> {
  const has: RepoView[] = [];
  for (const r of world.repos) if (r !== self && r.head && (await r.hasCommit(commit))) has.push(r);
  if (has.length <= 1) return has[0];
  const p = path.replace(/\\/g, "/").replace(/^\.\/|\/$/g, "");
  return has.find((r) => [...r.files.keys()].some((f) => f.startsWith(`${p}/`))) ?? has[0];
}

/** 按文件名猜来源路径：副本里至少这么多成的文件在来源的同一个文件夹下找得到，才认。 */
export const COPY_GUESS_MIN_SHARE = 0.6;

const base = (f: string) => f.slice(f.lastIndexOf("/") + 1);

/**
 * 没写 path 时猜来源文件夹。copied 是副本文件夹里的文件（相对副本文件夹），sourceFiles 是来源仓库集成分支上的文件
 * （`git ls-tree -r` 的结果）。每个副本文件按文件名在来源里找；带子文件夹的按整段相对路径对齐。
 * 投票最多的文件夹占 COPY_GUESS_MIN_SHARE 以上才返回；同票时优先和副本文件夹同名的（prefer）、再取路径短的。
 */
export function guessSourcePath(copied: string[], sourceFiles: Iterable<string>, prefer?: string): { path: string; matched: number; total: number } | undefined {
  if (!copied.length) return undefined;
  const byBase = new Map<string, string[]>();
  for (const f of sourceFiles) {
    const b = base(f);
    const list = byBase.get(b);
    if (list) list.push(f);
    else byBase.set(b, [f]);
  }
  const votes = new Map<string, number>();
  for (const rel of copied) {
    const roots = new Set<string>();
    for (const f of byBase.get(base(rel)) ?? []) {
      if (f === rel) roots.add("");
      else if (f.endsWith(`/${rel}`)) roots.add(f.slice(0, -rel.length - 1));
    }
    for (const r of roots) votes.set(r, (votes.get(r) ?? 0) + 1);
  }
  let best: [string, number] | undefined;
  for (const [r, n] of votes) {
    if (!best || n > best[1] || (n === best[1] && (r === prefer ? best[0] !== prefer : best[0] !== prefer && r.length < best[0].length))) best = [r, n];
  }
  if (!best || best[1] / copied.length < COPY_GUESS_MIN_SHARE) return undefined;
  return { path: best[0], matched: best[1], total: copied.length };
}

/**
 * 来源在记下的提交之后改过几个被复制的文件、几个提交。commits 是来源文件夹（srcPath）的提交和各自改的文件，
 * copied 是副本里的文件（相对副本文件夹）；只数来源里 `srcPath/<相对路径>` 和副本对得上的。
 */
export function countCopiedChanges(commits: { files: string[] }[], copied: string[], srcPath: string): { files: number; commits: number } {
  const pre = srcPath ? `${srcPath}/` : "";
  const want = new Set(copied.map((f) => pre + f));
  const files = new Set<string>();
  let n = 0;
  for (const c of commits) {
    const hit = c.files.filter((f) => want.has(f));
    if (!hit.length) continue;
    n++;
    for (const f of hit) files.add(f);
  }
  return { files: files.size, commits: n };
}

const worse = (a: Level, b: Level): Level => (a === "red" || b === "red" ? "red" : a === "yellow" || b === "yellow" ? "yellow" : "gray");

export async function scanCopies(repo: RepoView, world: World): Promise<Found> {
  const found = emptyFound();
  for (const file of repo.files.keys()) {
    if (file !== "SOURCE.json" && !file.endsWith("/SOURCE.json")) continue;
    const text = await repo.read(file);
    const info = text ? parseSourceJson(text) : undefined;
    const ev = { repo: repo.name, file, line: 1 };
    if (!info?.repo && !info?.commit) {
      found.notes.push(`${repo.name}/${file} 既没写来源仓库（repo）也没写提交（commit），跳过`);
      continue;
    }
    const dir = dirOf(file);
    let src: RepoView | undefined;
    if (info.repo) {
      src = findSourceRepo(world, info.repo);
      if (!src) {
        found.notes.push(`${repo.name}/${file} 的来源 ${info.repo} 不在这次扫的仓库里`);
        continue;
      }
    } else {
      src = await findRepoByCommit(world, repo, info.commit!, info.path ?? dir);
      if (!src) {
        found.notes.push(`${repo.name}/${file}：扫到的仓库里找不到提交 ${info.commit!.slice(0, 7)}（可能是浅克隆），认不出从哪复制的`);
        continue;
      }
    }
    if (src === repo) continue;
    const pre = dir ? `${dir}/` : "";
    const copied = [...repo.files.keys()].filter((f) => f.startsWith(pre) && f !== file && base(f) !== "SOURCE.json").map((f) => f.slice(pre.length));
    let srcPath = (info.path ?? dir).replace(/\\/g, "/").replace(/^\.\/|\/$/g, "");
    let guessed = false;
    if (!info.path) {
      const g = guessSourcePath(copied, src.files.keys(), dir);
      if (g) {
        srcPath = g.path;
        guessed = true;
        found.notes.push(`${repo.name}/${file} 没写 path：来源按文件名猜是 ${src.name}/${srcPath ? `${srcPath}/` : "（仓库根）"}（按文件名猜的，${g.matched}/${g.total} 个文件对得上）`);
      } else found.notes.push(`${repo.name}/${file} 没写 path，按文件名也认不出是 ${src.name} 里哪个文件夹，当作同名的 ${dir || "仓库根"}`);
    }
    const texts: string[] = [];
    const fixes: string[] = [];
    let level: Level | undefined;
    let label: string | undefined;

    if (info.commit) {
      const log = await src.commitsSince(info.commit, srcPath);
      if (log === undefined) found.notes.push(`${src.name} 里找不到 ${repo.name}/${file} 记的提交 ${info.commit.slice(0, 7)}（浅克隆？），没法比副本新旧`);
      else {
        const n = countCopiedChanges(log, copied, srcPath);
        if (n.commits > 0) {
          level = "yellow";
          texts.push(`${src.name} 在 ${info.commit.slice(0, 7)} 之后又改过 ${srcPath || "仓库根"}${guessed ? "（按文件名猜的）" : ""} 里被复制的文件：${n.files} 个文件改过（${n.commits} 个提交）`);
          label = `+${n.files} 文件`;
        }
      }
    }
    if (info.version && info.versionKey) {
      const theirs = await sourceVersion(src, srcPath, info.versionKey);
      const a = parseVersion(info.version);
      const b = theirs ? parseVersion(theirs) : undefined;
      if (a && b) {
        const behind = minorsBehind(a, b);
        if (behind >= 1) {
          level = worse(level ?? "gray", behind >= 2 ? "red" : "yellow");
          texts.unshift(`来源 ${theirs}，这边 ${info.version}`);
          label = `${info.version}→${theirs}`;
        }
      }
    }
    if (level) {
      const script = findSyncScript(await repo.read("package.json"), dir, src.name);
      fixes.push(script ? `跑 npm run ${script}（在 ${repo.name}）` : `重新复制 ${src.name}/${srcPath ? `${srcPath}/` : ""} 到 ${repo.name}/${dir ? `${dir}/` : ""}，更新 SOURCE.json 的 commit（来源 ${src.ref} @ ${src.head}）`);
    }
    const drift: Drift | undefined = level ? { level, text: texts.join("；"), fix: fixes.join("；"), ...(label ? { label } : {}) } : undefined;
    const versionLine = info.version ? lineOf(text!, `"${info.versionKey}"`) : undefined;
    found.edges.push({
      kind: "copy",
      from: src.name,
      to: repo.name,
      what: `${dir || "."}/`,
      files: { from: srcPath, to: dir, ...(guessed ? { guessed: true } : {}) },
      evidence: [{ ...ev, line: versionLine ?? lineOf(text!, `"${info.commit ?? ""}"`) ?? (lines(text!).length > 1 ? 2 : 1) }],
      drift,
    });
  }
  return found;
}
