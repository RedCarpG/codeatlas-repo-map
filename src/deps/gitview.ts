// 依赖扫描读仓库的薄薄一层：打开集成分支（选法在 src/integration.ts）、列文件、读文件、git grep、标签、某个提交之后改过没有、改了哪些文件。
// 都是只读命令，跑 git 只经过 src/git.ts 的 GitRunner；解析输出的是纯函数（导出了好测）。

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { GitRunner } from "../git.ts";
import { readIntegration } from "../integration.ts";
import { MAX_FILE_BYTES, normalizeRemote, skipPath } from "./util.ts";

/** 集成分支的选法在 src/integration.ts（和 status 共用）。 */
export { pickIntegration, REMOTE_FALLBACKS } from "../integration.ts";

/** `git ls-tree -r -l -z` 的输出 → 文件和大小（只要 blob；跳过 §3 说的那些）。 */
export function parseLsTree(out: string): Map<string, number> {
  const files = new Map<string, number>();
  for (const rec of out.split("\0")) {
    if (!rec) continue;
    const tab = rec.indexOf("\t");
    if (tab < 0) continue;
    const [, type, , size] = rec.slice(0, tab).trim().split(/\s+/);
    const path = rec.slice(tab + 1);
    if (type !== "blob" || skipPath(path)) continue;
    const n = Number(size);
    if (!Number.isFinite(n) || n > MAX_FILE_BYTES) continue;
    files.set(path, n);
  }
  return files;
}

export interface GrepHit {
  file: string;
  line: number;
  text: string;
}

/** `git grep -n -z <ref>` 的输出（每行 `<ref>:<文件>\0<行>\0<内容>`）→ 命中。 */
export function parseGrep(out: string, ref: string): GrepHit[] {
  const hits: GrepHit[] = [];
  const prefix = `${ref}:`;
  for (const row of out.split("\n")) {
    if (!row) continue;
    const parts = row.split("\0");
    if (parts.length < 3) continue;
    let file = parts[0]!;
    if (file.startsWith(prefix)) file = file.slice(prefix.length);
    hits.push({ file, line: Number(parts[1]), text: parts.slice(2).join("\0").replace(/\r$/, "") });
  }
  return hits;
}

/** 一个提交改了哪些文件。 */
export interface ChangedCommit {
  sha: string;
  files: string[];
}

/** `git log --format=%x01%H --name-only` 的输出 → 每个提交和它改的文件。 */
export function parseNameLog(out: string): ChangedCommit[] {
  const commits: ChangedCommit[] = [];
  for (const block of out.split("\x01")) {
    const [sha, ...rest] = block.split(/\r?\n/);
    if (!sha?.trim()) continue;
    commits.push({ sha: sha.trim(), files: rest.map((f) => f.trim()).filter(Boolean) });
  }
  return commits;
}

export interface RepoView {
  name: string;
  /** 本机路径：只在内存里用（解析相对路径），不进快照。 */
  path: string;
  ref: string;
  /** 没找到集成分支，用的是当前分支或 HEAD。 */
  fallback: boolean;
  head: string;
  remote?: string;
  /** 集成分支上的文件 → 大小（已跳过 node_modules、dist、点开头的文件夹、大于 1 MB 的）。 */
  files: Map<string, number>;
  read(file: string): Promise<string | undefined>;
  /** 读工作树里的文件（给不进 git 的文件用，比如本机配置）。 */
  readWorktree(file: string): Promise<string | undefined>;
  grep(patterns: string[], opts?: { fixed?: boolean; ignoreCase?: boolean; pathspec?: string[] }): Promise<GrepHit[]>;
  /** 集成分支上最后一次改这个文件的提交时间（秒）；没有返回 undefined。 */
  lastChanged(file: string): Promise<number | undefined>;
  /** 本地的标签（浅克隆可能没有）。 */
  tags(): Promise<string[]>;
  /** commit 之后集成分支上改过 path 下文件的提交，各带改了哪些文件；commit 不在本地返回 undefined。 */
  commitsSince(commit: string, path: string): Promise<ChangedCommit[] | undefined>;
  /** 本地有没有这个提交。 */
  hasCommit(commit: string): Promise<boolean>;
}

async function tryGit(git: GitRunner, cwd: string, args: string[]): Promise<string | undefined> {
  try {
    return await git(cwd, args);
  } catch {
    return undefined;
  }
}

export async function openRepo(git: GitRunner, name: string, path: string): Promise<RepoView> {
  const [{ ref, fallback }, remoteUrl] = await Promise.all([readIntegration(git, path), tryGit(git, path, ["remote", "get-url", "origin"])]);
  const head = (await tryGit(git, path, ["rev-parse", "--short", ref]))?.trim() ?? "";
  const files = head ? parseLsTree((await tryGit(git, path, ["ls-tree", "-r", "-l", "-z", "--full-tree", ref])) ?? "") : new Map<string, number>();
  const cache = new Map<string, Promise<string | undefined>>();
  const commits = new Map<string, Promise<boolean>>();
  const hasCommit = (commit: string): Promise<boolean> => {
    if (!/^[0-9a-f]{4,40}$/i.test(commit)) return Promise.resolve(false);
    let p = commits.get(commit);
    if (!p) {
      p = tryGit(git, path, ["cat-file", "-e", `${commit}^{commit}`]).then((o) => o !== undefined);
      commits.set(commit, p);
    }
    return p;
  };
  return {
    name,
    path,
    ref,
    fallback,
    head,
    remote: remoteUrl ? normalizeRemote(remoteUrl) : undefined,
    files,
    read(file) {
      if (!files.has(file)) return Promise.resolve(undefined);
      let p = cache.get(file);
      if (!p) {
        p = tryGit(git, path, ["cat-file", "blob", `${ref}:${file}`]);
        cache.set(file, p);
      }
      return p;
    },
    async readWorktree(file) {
      try {
        return await readFile(join(path, ...file.split("/")), "utf8");
      } catch {
        return undefined;
      }
    },
    async grep(patterns, opts = {}) {
      if (!head || !patterns.length) return [];
      const args = ["grep", "-n", "-z", "-I", opts.fixed ? "-F" : "-E", ...(opts.ignoreCase ? ["-i"] : [])];
      for (const p of patterns) args.push("-e", p);
      args.push(ref, "--", ...(opts.pathspec ?? []));
      // 没有命中时 git grep 退出码是 1，当作空。
      return parseGrep((await tryGit(git, path, args)) ?? "", ref).filter((h) => files.has(h.file));
    },
    async tags() {
      return ((await tryGit(git, path, ["tag", "--list"])) ?? "").split(/\r?\n/).filter(Boolean);
    },
    hasCommit,
    async lastChanged(file) {
      if (!head) return undefined;
      const out = (await tryGit(git, path, ["log", "-1", "--format=%ct", ref, "--", file]))?.trim();
      return out ? Number(out) : undefined;
    },
    async commitsSince(commit, p) {
      if (!(await hasCommit(commit))) return undefined;
      // --no-renames：改名的两边都列出来；quotePath=false：中文文件名原样输出。
      const out = await tryGit(git, path, ["-c", "core.quotePath=false", "log", "--no-renames", "--format=%x01%H", "--name-only", `${commit}..${ref}`, "--", p || "."]);
      return out === undefined ? undefined : parseNameLog(out);
    },
  };
}
