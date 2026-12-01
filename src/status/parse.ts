// 解析 git 输出：都是纯函数，测试直接喂字符串。

import type { BranchRef, CiState, Operation, PrInfo, WorkingState, WorktreeEntry } from "./types.ts";

/** for-each-ref 用的格式：字段之间用 %00 分开，一行一个分支。 */
export const REF_FORMAT = [
  "%(refname:short)",
  "%(objectname)",
  "%(upstream:short)",
  "%(upstream:track,nobracket)",
  "%(committerdate:unix)",
  "%(worktreepath)",
].join("%00");

/** "ahead 1, behind 2" / "gone" / "" → 数字。 */
export function parseTrack(track: string): { ahead: number; behind: number; gone: boolean } {
  const t = track.trim();
  if (t === "gone") return { ahead: 0, behind: 0, gone: true };
  const ahead = /ahead (\d+)/.exec(t);
  const behind = /behind (\d+)/.exec(t);
  return { ahead: ahead ? Number(ahead[1]) : 0, behind: behind ? Number(behind[1]) : 0, gone: false };
}

export function parseRefs(out: string): BranchRef[] {
  const refs: BranchRef[] = [];
  for (const line of out.split(/\r?\n/)) {
    if (!line) continue;
    const [name, sha, upstream, track, date, wt] = line.split("\0");
    if (!name || !sha) continue;
    refs.push({
      name,
      sha,
      upstream: upstream || null,
      ...parseTrack(track ?? ""),
      committedAt: Number(date || 0) * 1000,
      worktreePath: wt || null,
    });
  }
  return refs;
}

/** `git worktree list --porcelain`：-z 时 sep 是 "\0"，不加 -z 是 "\n"。空的一项是一个工作树的结尾。 */
export function parseWorktrees(out: string, sep: "\0" | "\n" = "\0"): WorktreeEntry[] {
  const list: WorktreeEntry[] = [];
  let cur: WorktreeEntry | null = null;
  const tokens = sep === "\n" ? out.split(/\r?\n/) : out.split("\0");
  for (const tok of tokens) {
    if (tok === "") {
      if (cur) list.push(cur);
      cur = null;
      continue;
    }
    const sp = tok.indexOf(" ");
    const key = sp < 0 ? tok : tok.slice(0, sp);
    const val = sp < 0 ? "" : tok.slice(sp + 1);
    if (key === "worktree") {
      if (cur) list.push(cur);
      cur = { path: val, sha: null, branch: null, detached: false, bare: false, prunable: false };
    } else if (cur) {
      if (key === "HEAD") cur.sha = val;
      else if (key === "branch") cur.branch = val.replace(/^refs\/heads\//, "");
      else if (key === "detached") cur.detached = true;
      else if (key === "bare") cur.bare = true;
      else if (key === "prunable") cur.prunable = true;
    }
  }
  if (cur) list.push(cur);
  return list;
}

/** `git status --porcelain=v2 -z`：数改动、没跟踪的、冲突，记下改动的路径。 */
export function parseStatusV2(out: string): WorkingState {
  const s: WorkingState = { changes: 0, untracked: 0, conflicts: 0, paths: [], untrackedPaths: [] };
  const tokens = out.split("\0");
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (!t || t.startsWith("#")) continue;
    const kind = t[0];
    if (kind === "1") {
      s.changes++;
      s.paths.push(afterFields(t, 8));
    } else if (kind === "2") {
      s.changes++;
      s.paths.push(afterFields(t, 9));
      i++; // 下一项是改名前的路径
    } else if (kind === "u") {
      s.conflicts++;
      s.paths.push(afterFields(t, 10));
    } else if (kind === "?") {
      s.untracked++;
      s.paths.push(t.slice(2));
      s.untrackedPaths.push(t.slice(2));
    }
  }
  return s;
}

/** 跳过前 n 个空格分开的字段，剩下的是路径（路径里可以有空格）。 */
function afterFields(line: string, n: number): string {
  let at = 0;
  for (let k = 0; k < n; k++) {
    at = line.indexOf(" ", at) + 1;
    if (at === 0) return "";
  }
  return line.slice(at);
}

/** 工作树自己的 git 目录里有哪些文件 → 做到一半的是什么。 */
export function detectOperation(has: (name: string) => boolean): Operation | null {
  if (has("rebase-merge") || has("rebase-apply")) return "rebase";
  if (has("MERGE_HEAD")) return "merge";
  if (has("CHERRY_PICK_HEAD")) return "cherry-pick";
  if (has("REVERT_HEAD")) return "revert";
  if (has("BISECT_LOG")) return "bisect";
  return null;
}

/** refs/remotes/origin/HEAD 指向的 → 分支名。 */
export function parseRemoteHead(out: string): string | null {
  const m = /^refs\/remotes\/[^/]+\/(.+)$/.exec(out.trim());
  return m ? m[1]! : null;
}

/** 远端地址 → github.com/owner/repo；不是 GitHub 就是 null。 */
export function githubSlug(url: string): string | null {
  const m = /^(?:https?:\/\/(?:[^@/]+@)?|ssh:\/\/(?:[^@/]+@)?|git@)github\.com[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(url.trim());
  return m ? `${m[1]}/${m[2]}` : null;
}

interface GhPr {
  number: number;
  title?: string;
  state: string;
  isDraft?: boolean;
  headRefName: string;
  url?: string;
  statusCheckRollup?: Array<{ __typename?: string; status?: string; conclusion?: string; state?: string }> | null;
}

const FAILED = new Set(["FAILURE", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE", "ERROR"]);

export function ciState(rollup: GhPr["statusCheckRollup"]): CiState {
  if (!rollup || rollup.length === 0) return "none";
  let pending = false;
  for (const c of rollup) {
    const result = c.conclusion || c.state || "";
    if (FAILED.has(result)) return "fail";
    if ((c.status && c.status !== "COMPLETED") || result === "PENDING" || result === "EXPECTED" || result === "") pending = true;
  }
  return pending ? "pending" : "pass";
}

/** `gh pr list --json number,title,state,isDraft,headRefName,url,statusCheckRollup` 的输出。 */
export function parsePrs(json: string): PrInfo[] {
  const raw = JSON.parse(json) as GhPr[];
  return raw.map((p) => ({
    number: p.number,
    title: p.title ?? "",
    state: p.state === "MERGED" || p.state === "CLOSED" ? p.state : "OPEN",
    draft: !!p.isDraft,
    branch: p.headRefName,
    url: p.url ?? "",
    ci: ciState(p.statusCheckRollup),
  }));
}

/** 一个分支对哪个 PR：开着的优先，其次号最大的。 */
export function prForBranch(prs: PrInfo[], branch: string): PrInfo | null {
  const mine = prs.filter((p) => p.branch === branch);
  if (!mine.length) return null;
  return mine.find((p) => p.state === "OPEN") ?? mine.sort((a, b) => b.number - a.number)[0]!;
}
