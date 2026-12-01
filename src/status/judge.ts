// 判断：RepoFacts → RepoReport；几个仓库 → StatusReport。纯函数，时间从参数来。
// 颜色只表示要不要管（设计 §7）：红要管、黄留意、灰不用管。红黄的进「要处理」，每件带命令。

import { prForBranch } from "./parse.ts";
import type {
  Action,
  BranchFacts,
  BranchReport,
  Issue,
  RepoFacts,
  RepoReport,
  StatusReport,
  WorktreeFacts,
  WorktreeReport,
} from "./types.ts";

export const RECENT_MS = 30 * 60_000;
const STALE_FETCH_MS = 24 * 3600_000;

const OP_NAME = { merge: "合并", rebase: "rebase ", "cherry-pick": "cherry-pick ", revert: "revert ", bisect: "bisect " } as const;

export function ago(ms: number): string {
  const min = Math.floor(ms / 60_000);
  if (min < 1) return "刚刚";
  if (min < 60) return `${min} 分钟前`;
  const h = Math.floor(min / 60);
  if (h < 48) return `${h} 小时前`;
  return `${Math.floor(h / 24)} 天前`;
}

/** 命令里的路径：有空格、引号之类的加引号。 */
export function q(s: string): string {
  return /^[\w./@+:-]+$/.test(s) ? s : `"${s.replace(/"/g, '\\"')}"`;
}

/** 在某个工作树里跑的命令：主工作树就不加 -C。 */
function inWt(wt: WorktreeFacts | undefined, cmd: string): string {
  return !wt || wt.rel === "." ? cmd : cmd.replace(/^git /, `git -C ${q(wt.rel)} `);
}

function isRecent(wt: WorktreeFacts | undefined, now: number): boolean {
  return !!wt && wt.touchedAt != null && now - wt.touchedAt < RECENT_MS;
}

function plural(n: number, unit: string): string {
  return `${n} ${unit}`;
}

/** 删一个分支要先做什么：检出在别的工作树就先移掉工作树，检出在主工作树就先切回集成分支。 */
function deleteCmd(b: BranchFacts, wt: WorktreeFacts | undefined, integration: string, force: boolean, remoteToo: boolean): string {
  const parts: string[] = [];
  if (wt) parts.push(wt.main ? `git switch ${q(integration)}` : `git worktree remove ${q(wt.rel)}`);
  parts.push(`git branch ${force ? "-D" : "-d"} ${q(b.name)}`);
  if (remoteToo && b.upstream) {
    const slash = b.upstream.indexOf("/");
    parts.push(`git push ${q(b.upstream.slice(0, slash))} --delete ${q(b.upstream.slice(slash + 1))}`);
  }
  return parts.join(" && ");
}

function judgeBranch(r: RepoFacts, b: BranchFacts, wt: WorktreeFacts | undefined, now: number): Issue[] {
  const out: Issue[] = [];
  const I = r.integration ?? "集成分支";
  const where = b.name;
  const pr = r.prs ? prForBranch(r.prs, b.name) : null;
  const recent = isRecent(wt, now);
  const ownCommits = !(b.merged && b.onMainline);
  // 能清理的：最近 30 分钟有人动过的工作树就先不建议删。
  const cleanup = (text: string, fix: string) => {
    if (recent) out.push({ level: "gray", where, short: "先别删", text: `${text}；工作树 30 分钟内动过，可能有会话在用，先别删` });
    else out.push({ level: "yellow", where, short: "可删", text, fix });
  };

  if (b.name === r.integration) {
    if (!b.upstream) {
      if (r.hasRemote) out.push({ level: "gray", where, short: "没跟踪远端", text: `没设跟踪的远端分支` });
    } else if (b.gone) {
      out.push({ level: "yellow", where, short: "查看跟踪", text: `跟踪的远端分支没了`, fix: `git branch -vv` });
    } else if (b.ahead && b.behind) {
      out.push({ level: "red", where, short: `分叉了 ↑${b.ahead} ↓${b.behind}`, text: `和远端分叉了：领先 ${b.ahead}、落后 ${b.behind}`, fix: wt ? inWt(wt, "git pull --rebase") : `git switch ${q(I)} && git pull --rebase` });
    } else if (b.behind) {
      out.push({ level: "yellow", where, short: `拉取 ↓${b.behind}`, text: `落后远端 ${b.behind} 个提交`, fix: wt ? inWt(wt, "git pull --ff-only") : `git fetch ${q(remoteOf(b))} ${q(`${branchOf(b)}:${b.name}`)}` });
    } else if (b.ahead) {
      out.push({ level: "yellow", where, short: `推送 ↑${b.ahead}`, text: `${b.ahead} 个提交没推`, fix: wt ? inWt(wt, "git push") : `git push ${q(remoteOf(b))} ${q(b.name)}` });
    }
    return out;
  }

  if (pr && pr.state === "MERGED" && (b.gone || !b.merged)) {
    // squash 合并认不出祖先关系，靠 PR 说已经合了；删要 -D。
    const text = b.gone ? `PR #${pr.number} 合并了，远端分支删了：能清理` : `PR #${pr.number} 合并了（本地看不出来，多半是 squash）：能清理`;
    cleanup(text, deleteCmd(b, wt, I, !b.merged, !b.gone));
    return out;
  }
  if (b.gone) {
    if (b.merged) cleanup(`已合进 ${I}，远端分支删了：能清理`, deleteCmd(b, wt, I, false, false));
    else out.push({ level: "yellow", where, short: "先看再删", text: `远端分支删了，本地还有没合进 ${I} 的提交：先看一眼再决定`, fix: `git log --oneline ${q(`${I}..${b.name}`)}` });
    return out;
  }
  if (b.merged && b.onMainline) {
    out.push({ level: "gray", where, short: "没自己的提交", text: `还没有自己的提交` });
    return out;
  }
  if (b.merged) {
    cleanup(b.upstream ? `已合进 ${I}，远端分支还在：能清理` : `已合进 ${I}：能清理`, deleteCmd(b, wt, I, false, true));
    return out;
  }

  if (ownCommits) {
    if (!b.upstream || foreignUpstream(b)) {
      // 跟踪的是别的分支（比如从 origin/DEV 开出来时自动设的）：等于没用自己的名字推过。
      const via = b.upstream ? `（跟踪的是 ${b.upstream}）` : "";
      if (r.hasRemote) out.push({ level: "yellow", where, short: "推上去", text: `只在本地，没推过${via}`, fix: inWt(wt, `git push -u origin ${q(b.name)}`) });
      else out.push({ level: "gray", where, short: "只在本地", text: `只在本地（仓库没有远端）` });
    } else if (b.ahead && b.behind) {
      out.push({ level: "red", where, short: `分叉了 ↑${b.ahead} ↓${b.behind}`, text: `和远端分叉了：领先 ${b.ahead}、落后 ${b.behind}`, fix: wt ? inWt(wt, "git pull --rebase") : `git switch ${q(b.name)} && git pull --rebase` });
    } else if (b.ahead) {
      out.push({ level: "yellow", where, short: `推送 ↑${b.ahead}`, text: `${b.ahead} 个提交没推`, fix: wt ? inWt(wt, "git push") : `git push ${q(remoteOf(b))} ${q(b.name)}` });
    } else if (b.behind) {
      out.push({ level: "yellow", where, short: `拉取 ↓${b.behind}`, text: `落后远端 ${b.behind} 个提交`, fix: wt ? inWt(wt, "git pull --ff-only") : `git fetch ${q(remoteOf(b))} ${q(`${branchOf(b)}:${b.name}`)}` });
    }
  }

  if (pr && pr.state === "OPEN") {
    if (pr.ci === "fail") out.push({ level: "red", where, short: `修检查 #${pr.number}`, text: `PR #${pr.number} 的检查没过`, fix: `gh pr checks ${pr.number}` });
    else out.push({ level: "gray", where, short: `PR #${pr.number}`, text: `PR #${pr.number} 开着${pr.draft ? "（草稿）" : ""}${pr.ci === "pending" ? "，检查在跑" : ""}` });
  }
  return out;
}

/** 跟踪的远端分支名字和自己不一样。 */
function foreignUpstream(b: BranchFacts): boolean {
  return !!b.upstream && branchOf(b) !== b.name;
}

function remoteOf(b: BranchFacts): string {
  return b.upstream ? b.upstream.slice(0, b.upstream.indexOf("/")) : "origin";
}
function branchOf(b: BranchFacts): string {
  return b.upstream ? b.upstream.slice(b.upstream.indexOf("/") + 1) : b.name;
}

function judgeWorktree(wt: WorktreeFacts, now: number): Issue[] {
  const out: Issue[] = [];
  const where = wt.main ? "主工作树" : `工作树 ${wt.rel}`;
  if (wt.prunable) {
    out.push({ level: "yellow", where, short: "清理工作树", text: `工作树的文件夹没了`, fix: `git worktree prune` });
    return out;
  }
  const recent = isRecent(wt, now);
  const s = wt.state;
  if (wt.operation) {
    const op = wt.operation;
    const fix = op === "bisect" ? inWt(wt, "git bisect reset") : `${inWt(wt, `git ${op} --continue`)}（或 --abort）`;
    const conflicts = s?.conflicts ? `，${s.conflicts} 处冲突` : "";
    out.push({ level: "red", where, short: `做完${OP_NAME[op].trim()}`, text: `${OP_NAME[op]}做到一半${conflicts}`, fix: s?.conflicts ? `${inWt(wt, "git status")}，解决后 ${fix}` : fix });
  } else if (s?.conflicts) {
    out.push({ level: "red", where, short: `解决 ${s.conflicts} 处冲突`, text: `${s.conflicts} 处冲突`, fix: inWt(wt, "git status") });
  }
  if (s && s.changes + s.untracked > 0) {
    const parts = [s.changes ? `${s.changes} 处改动` : "", s.untracked ? `${s.untracked} 个新文件` : ""].filter(Boolean).join("、");
    if (recent) out.push({ level: "gray", where, short: "有人在改", text: `${parts}没提交；30 分钟内动过，可能有会话在用` });
    else {
      const when = wt.touchedAt != null ? `，上次动是 ${ago(now - wt.touchedAt)}` : "";
      out.push({ level: "yellow", where, short: `提交 ${s.changes + s.untracked} 处改动`, text: `${parts}没提交${when}`, fix: inWt(wt, "git status") });
    }
  } else if (recent) {
    out.push({ level: "gray", where, short: "有人在改", text: `30 分钟内动过，可能有会话在用` });
  }
  if (wt.detached) out.push({ level: "gray", where, short: "没在分支上", text: `没在分支上（detached HEAD）` });
  return out;
}

export function judgeRepo(r: RepoFacts, now: number): RepoReport {
  const issues: Issue[] = [];
  for (const e of r.errors) issues.push({ level: "yellow", where: "", short: "看一眼", text: e });
  if (!r.hasRemote) issues.push({ level: "gray", where: "", short: "没有远端", text: "没有远端" });
  else if (r.fetched === "failed") issues.push({ level: "yellow", where: "", short: "重新拉取", text: "拉取远端失败（网络或登录），下面和远端的比较是旧的", fix: "git fetch --all --prune" });
  else if (r.fetchedAt == null) issues.push({ level: "gray", where: "", short: "没拉过远端", text: "没拉取过远端，加 --fetch 看最新的" });
  else if (r.fetched === "skipped" && now - r.fetchedAt > STALE_FETCH_MS) issues.push({ level: "gray", where: "", short: "远端信息旧了", text: `远端信息是 ${ago(now - r.fetchedAt)}拉的，加 --fetch 看最新的` });

  const wtByBranch = new Map<string, WorktreeFacts>();
  for (const w of r.worktrees) if (w.branch) wtByBranch.set(w.branch, w);

  // 集成分支排最前，其它按名字。
  const branches = [...r.branches].sort((a, b) => (a.name === r.integration ? -1 : b.name === r.integration ? 1 : a.name.localeCompare(b.name)));
  for (const b of branches) issues.push(...judgeBranch(r, b, wtByBranch.get(b.name), now));
  for (const w of r.worktrees) issues.push(...judgeWorktree(w, now));

  const ok = !issues.some((i) => i.level !== "gray");
  return {
    name: r.name,
    integration: r.integration,
    remote: r.remote,
    fetchedAt: r.fetchedAt != null ? new Date(r.fetchedAt).toISOString() : null,
    ok,
    line: repoLine(r, ok, issues),
    issues: sortIssues(issues),
    branches: branches.map((b) => branchReport(r, b, wtByBranch.get(b.name))),
    worktrees: r.worktrees.map((w) => worktreeReport(w, now)),
  };
}

function repoLine(r: RepoFacts, ok: boolean, issues: Issue[]): string {
  const I = r.integration;
  const ib = r.branches.find((b) => b.name === I);
  const sync = !I ? "没有集成分支" : !ib ? `${I}（只在远端）` : !ib.upstream ? I : ib.ahead || ib.behind ? `${I} 和远端差 ${ib.ahead + ib.behind} 个提交` : `${I} 和远端一致`;
  const parts = [sync, plural(r.branches.length, "个分支")];
  if (r.worktrees.length > 1) parts.push(plural(r.worktrees.length, "个工作树"));
  if (ok) {
    // 正常的一行带过：仓库级的灰色提示（没远端、好久没拉）也放这一行。
    const notes = issues.filter((i) => i.level === "gray" && i.where === "").map((i) => i.text);
    return ["正常", ...parts, ...notes].join(" · ");
  }
  const red = issues.filter((i) => i.level === "red").length;
  const yellow = issues.filter((i) => i.level === "yellow").length;
  return [`${red + yellow} 件事`, ...parts].join(" · ");
}

const RANK = { red: 0, yellow: 1, gray: 2 } as const;
function sortIssues(list: Issue[]): Issue[] {
  return list.map((x, i) => [x, i] as const).sort((a, b) => RANK[a[0].level] - RANK[b[0].level] || a[1] - b[1]).map(([x]) => x);
}

function branchReport(r: RepoFacts, b: BranchFacts, wt: WorktreeFacts | undefined): BranchReport {
  const pr = r.prs ? prForBranch(r.prs, b.name) : null;
  return {
    name: b.name,
    upstream: b.upstream,
    ahead: b.ahead,
    behind: b.behind,
    gone: b.gone,
    merged: b.merged,
    ownCommits: !(b.merged && b.onMainline),
    onlyLocal: !b.upstream || foreignUpstream(b),
    worktree: wt ? wt.rel : null,
    committedAt: new Date(b.committedAt).toISOString(),
    pr: pr ? { number: pr.number, state: pr.state, draft: pr.draft, ci: pr.ci, url: pr.url } : null,
  };
}

function worktreeReport(w: WorktreeFacts, now: number): WorktreeReport {
  return {
    path: w.rel,
    branch: w.branch,
    detached: w.detached,
    prunable: w.prunable,
    changes: w.state?.changes ?? 0,
    untracked: w.state?.untracked ?? 0,
    conflicts: w.state?.conflicts ?? 0,
    operation: w.operation,
    touchedAt: w.touchedAt != null ? new Date(w.touchedAt).toISOString() : null,
    recent: isRecent(w, now),
  };
}

export function buildReport(facts: RepoFacts[], now: number, notes: string[] = [], prNote: string | null = null): StatusReport {
  const repos = facts.map((f) => judgeRepo(f, now));
  const actions: Action[] = [];
  for (const r of repos) for (const i of r.issues) if (i.level !== "gray") actions.push({ repo: r.name, ...i });
  actions.sort((a, b) => RANK[a.level] - RANK[b.level]);
  const red = actions.filter((a) => a.level === "red").length;
  const yellow = actions.length - red;
  const ok = repos.filter((r) => r.ok).length;
  return {
    generatedAt: new Date(now).toISOString(),
    headline: headline(repos.length, actions),
    counts: { repos: repos.length, ok, red, yellow },
    actions,
    repos,
    notes,
    prNote,
  };
}

export function headline(repoCount: number, actions: Action[]): string {
  if (repoCount === 0) return "没有仓库";
  if (!actions.length) return repoCount === 1 ? "1 个仓库，正常" : `${repoCount} 个仓库都正常`;
  if (actions.length === 1) return "1 件事要处理";
  // 最要紧的就是下面第一行：这里只点名，不把那件事再说一遍。
  const top = actions[0]!;
  return `${actions.length} 件事要处理，最要紧：${top.repo}${top.where ? ` ${top.where}` : ""}`;
}
