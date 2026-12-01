// 收集层：跑 git（只经 GitRunner）、读几个文件的修改时间、问 gh。只拿事实，不做判断。
// 只读：除了 --fetch 时的 `git fetch --all --prune`，不跑任何写 git 的命令。

import { existsSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { GitRunner } from "../git.ts";
import { canonicalKey } from "../paths.ts";
import { fallbackNote, readIntegration } from "../integration.ts";
import type { RepoDir } from "../workspace.ts";
import { type GhResult, type GhRunner, listPrs } from "./gh.ts";
import { detectOperation, githubSlug, parseRefs, parseStatusV2, parseWorktrees, REF_FORMAT } from "./parse.ts";
import type { BranchFacts, PrInfo, RepoFacts, WorktreeEntry, WorktreeFacts } from "./types.ts";

export interface CollectOptions {
  git: GitRunner;
  /** 不给就不查 PR。 */
  gh?: GhRunner;
  fetch?: boolean;
}

const tryGit = async (git: GitRunner, cwd: string, args: string[], timeoutMs?: number): Promise<string | null> => {
  try {
    return await git(cwd, args, timeoutMs ? { timeoutMs } : undefined);
  } catch {
    return null;
  }
};

function mtime(p: string): number | null {
  try {
    return statSync(p).mtimeMs;
  } catch {
    return null;
  }
}

/** 相对仓库的路径，用 / 分隔；主工作树是 "."。 */
export function relPath(repo: string, p: string): string {
  const r = relative(resolve(repo), resolve(p));
  return r === "" ? "." : r.split("\\").join("/");
}

async function listWorktrees(git: GitRunner, cwd: string): Promise<WorktreeEntry[]> {
  const z = await tryGit(git, cwd, ["worktree", "list", "--porcelain", "-z"]);
  if (z != null) return parseWorktrees(z, "\0");
  const plain = await tryGit(git, cwd, ["worktree", "list", "--porcelain"]); // 老 git 没有 -z
  return plain != null ? parseWorktrees(plain, "\n") : [];
}

async function worktreeFacts(git: GitRunner, repo: string, e: WorktreeEntry, main: boolean): Promise<WorktreeFacts> {
  const base: WorktreeFacts = {
    rel: relPath(repo, e.path),
    main,
    branch: e.branch,
    detached: e.detached,
    prunable: e.prunable || !existsSync(e.path),
    state: null,
    operation: null,
    touchedAt: null,
  };
  if (base.prunable) return base;
  const [status, gitDirOut] = await Promise.all([
    tryGit(git, e.path, ["status", "--porcelain=v2", "-z", "--untracked-files=normal"]),
    tryGit(git, e.path, ["rev-parse", "--absolute-git-dir"]),
  ]);
  if (status != null) base.state = parseStatusV2(status);
  const gitDir = gitDirOut?.trim();
  if (gitDir) {
    base.operation = detectOperation((n) => existsSync(join(gitDir, n)));
    // 多久前动过：改动文件和这个工作树 index 的修改时间里最新的（工作树的 git 目录名不一定等于文件夹名，所以用 rev-parse 拿）。
    const times = [mtime(join(gitDir, "index")), ...(base.state?.paths ?? []).map((p) => mtime(join(e.path, p)))];
    const t = times.filter((x): x is number => x != null);
    base.touchedAt = t.length ? Math.max(...t) : null;
  }
  return base;
}

/** 放在仓库里的别的工作树（比如 .worktrees/x）会被算成没跟踪的新文件：去掉。 */
function dropNestedWorktrees(entries: WorktreeEntry[], facts: WorktreeFacts[]) {
  const others = entries.map((e) => resolve(e.path));
  entries.forEach((e, i) => {
    const s = facts[i]!.state;
    if (!s) return;
    const keep = s.untrackedPaths.filter((u) => {
      const abs = resolve(e.path, u);
      return !others.some((o) => o !== resolve(e.path) && (o === abs || o.startsWith(abs + sep)));
    });
    const dropped = new Set(s.untrackedPaths.filter((u) => !keep.includes(u)));
    s.untracked = keep.length;
    s.untrackedPaths = keep;
    s.paths = s.paths.filter((p) => !dropped.has(p));
  });
}

export async function collectRepo(repo: RepoDir, opts: CollectOptions, prs: PrInfo[] | null = null): Promise<RepoFacts> {
  const { git } = opts;
  const cwd = repo.path;
  const errors: string[] = [];

  const remotes = (await tryGit(git, cwd, ["remote"]))?.split(/\r?\n/).filter(Boolean) ?? [];
  const hasRemote = remotes.length > 0;
  let fetched: RepoFacts["fetched"] = "skipped";
  if (opts.fetch && hasRemote) fetched = (await tryGit(git, cwd, ["fetch", "--all", "--prune", "--quiet"], 120_000)) != null ? "ok" : "failed";

  const originUrl = remotes.includes("origin") ? (await tryGit(git, cwd, ["config", "--get", "remote.origin.url"]))?.trim() ?? "" : "";
  const slug = githubSlug(originUrl);

  const refsOut = await tryGit(git, cwd, ["for-each-ref", `--format=${REF_FORMAT}`, "refs/heads"]);
  if (refsOut == null) errors.push("读不了分支（git for-each-ref 失败）");
  const refs = parseRefs(refsOut ?? "");
  const names = new Set(refs.map((r) => r.name));

  // 集成分支：和 deps 共用一个选法（src/integration.ts）。用到当前分支时在 --detail 里说一声。
  const picked = await readIntegration(git, cwd);
  const integration = picked.name;

  // 已合进：本地集成分支或它的远端，任一个包含分支头就算。
  const targets: string[] = [];
  if (integration && names.has(integration)) targets.push(`refs/heads/${integration}`);
  if (integration && hasRemote && (await tryGit(git, cwd, ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${integration}`])) != null)
    targets.push(`refs/remotes/origin/${integration}`);
  const merged = new Set<string>();
  const mainline = new Set<string>();
  for (const t of targets) {
    const m = await tryGit(git, cwd, ["for-each-ref", "--format=%(refname:short)", `--merged=${t}`, "refs/heads"]);
    for (const n of m?.split(/\r?\n/) ?? []) if (n) merged.add(n);
    const fp = await tryGit(git, cwd, ["rev-list", "--first-parent", "--max-count=5000", t]);
    for (const s of fp?.split(/\r?\n/) ?? []) if (s) mainline.add(s);
  }
  const branches: BranchFacts[] = refs.map((r) => ({ ...r, merged: merged.has(r.name), onMainline: mainline.has(r.sha) }));

  // 路径都相对主工作树（第一项）；给的文件夹是别的工作树也一样。裸仓库没有主工作树，就相对给的文件夹。
  const all = await listWorktrees(git, cwd);
  const root = all[0] && !all[0].bare ? all[0].path : cwd;
  const mainPath = all[0] && !all[0].bare ? all[0].path : null;
  const entries = all.filter((e) => !e.bare);
  const worktrees = await Promise.all(entries.map((e) => worktreeFacts(git, root, e, e.path === mainPath)));
  dropNestedWorktrees(entries, worktrees);

  // 上次拉取：共用 git 目录和各工作树自己 git 目录里 FETCH_HEAD 的修改时间，取最新的（不是 FETCH_HEAD 里提交的日期）。
  let fetchedAt: number | null = null;
  const common = (await tryGit(git, cwd, ["rev-parse", "--git-common-dir"]))?.trim();
  const dirs = new Set<string>();
  if (common) dirs.add(isAbsolute(common) ? common : resolve(cwd, common));
  for (const e of entries) {
    if (!existsSync(e.path)) continue;
    const d = (await tryGit(git, e.path, ["rev-parse", "--absolute-git-dir"]))?.trim();
    if (d) dirs.add(d);
  }
  for (const d of dirs) {
    const t = mtime(join(d, "FETCH_HEAD"));
    if (t != null && (fetchedAt == null || t > fetchedAt)) fetchedAt = t;
  }

  return {
    name: repo.name,
    integration,
    hasRemote,
    remote: slug ? `github.com/${slug}` : null,
    fetchedAt,
    fetched,
    branches,
    worktrees,
    prs,
    errors,
    ...(picked.fallback ? { integrationNote: fallbackNote(repo.name, picked) } : {}),
  };
}

/** 收集几个仓库；PR 用本机 gh，没装或没登录就跳过并在 notes 里说一句。 */
export async function collectAll(repos: RepoDir[], opts: CollectOptions): Promise<{ facts: RepoFacts[]; notes: string[]; prNote: string | null }> {
  const notes: string[] = [];
  // 同一个仓库的几个工作树只算一次（findRepos 会把带 .git 文件的工作树也当成仓库）。
  const unique: RepoDir[] = [];
  const byCommon = new Map<string, string>();
  for (const r of repos) {
    const c = (await tryGit(opts.git, r.path, ["rev-parse", "--git-common-dir"]))?.trim();
    // git 给的路径和我们手上的写法可能不一样（Windows：大小写、/ 和 \、短名），比较前统一。
    const key = canonicalKey(c ? resolve(r.path, c) : r.path);
    const first = byCommon.get(key);
    if (first) notes.push(`${r.name} 是 ${first} 的工作树，合在一起看`);
    else {
      byCommon.set(key, r.name);
      unique.push(r);
    }
  }
  repos = unique;
  const facts = await Promise.all(repos.map((r) => collectRepo(r, opts)));
  for (const f of facts) if (f.integrationNote) notes.push(f.integrationNote);
  if (!opts.gh) return { facts, notes, prNote: null };
  let skipped: GhResult | null = null;
  let nonGithub = 0;
  const failed = new Map<string, string[]>(); // 同一个报错的仓库放一起说
  for (let i = 0; i < facts.length; i++) {
    const f = facts[i]!;
    if (!f.remote) {
      if (f.hasRemote) nonGithub++;
      continue;
    }
    if (skipped) continue;
    const res = await listPrs(opts.gh, repos[i]!.path, f.remote.replace(/^github\.com\//, ""));
    if (res.kind === "ok") f.prs = res.prs;
    else if (res.kind === "missing" || res.kind === "auth") skipped = res;
    else failed.set(res.message, [...(failed.get(res.message) ?? []), f.name]);
  }
  for (const [msg, names] of failed) notes.push(`${names.join("、")}：PR 没查到（${msg}）`);
  if (skipped?.kind === "missing") notes.push("没装 gh，PR 和检查跳过了");
  else if (skipped?.kind === "auth") notes.push("gh 没登录（gh auth login），PR 和检查跳过了");
  if (nonGithub) notes.push(`${nonGithub} 个仓库的远端不是 GitHub，没查 PR`);
  // 默认输出只放一行：几个 GitHub 仓库没查到 PR；原因在 notes 里（--detail）。远端不是 GitHub 的本来就不查，不算。
  const github = facts.filter((f) => f.remote);
  const missed = github.filter((f) => f.prs == null).length;
  const prNote = !missed ? null : missed === github.length ? "PR 没查（--detail 看原因）" : `${missed} 个仓库的 PR 没查（--detail 看原因）`;
  return { facts, notes, prNote };
}
