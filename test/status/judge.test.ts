import { describe, expect, it } from "vitest";
import { ago, buildReport, judgeRepo, q } from "../../src/status/judge.ts";
import { displayWidth, renderText } from "../../src/status/render.ts";
import type { BranchFacts, PrInfo, RepoFacts, WorktreeFacts } from "../../src/status/types.ts";

const NOW = Date.parse("2026-12-01T12:00:00Z");
const MIN = 60_000;

function br(name: string, o: Partial<BranchFacts> = {}): BranchFacts {
  return {
    name,
    sha: `sha-${name}`,
    upstream: `origin/${name}`,
    ahead: 0,
    behind: 0,
    gone: false,
    committedAt: NOW - 3 * 86400_000,
    worktreePath: null,
    merged: false,
    onMainline: false,
    ...o,
  };
}

function wt(rel: string, o: Partial<WorktreeFacts> = {}): WorktreeFacts {
  return {
    rel,
    main: rel === ".",
    branch: null,
    detached: false,
    prunable: false,
    state: { changes: 0, untracked: 0, conflicts: 0, paths: [], untrackedPaths: [] },
    operation: null,
    touchedAt: NOW - 5 * 86400_000,
    ...o,
  };
}

function repo(o: Partial<RepoFacts> = {}): RepoFacts {
  return {
    name: "app",
    integration: "DEV",
    hasRemote: true,
    remote: "github.com/o/app",
    fetchedAt: NOW - 10 * MIN,
    fetched: "skipped",
    branches: [br("DEV", { merged: true, onMainline: true })],
    worktrees: [wt(".", { branch: "DEV" })],
    prs: null,
    errors: [],
    ...o,
  };
}

const issuesOf = (r: RepoFacts) => judgeRepo(r, NOW).issues.map((i) => [i.level, i.where, i.text, i.fix ?? null]);

describe("judgeRepo：集成分支", () => {
  it("和远端一致：正常，一行带过", () => {
    const rep = judgeRepo(repo(), NOW);
    expect(rep.ok).toBe(true);
    expect(rep.line).toBe("正常 · DEV 和远端一致 · 1 个分支");
    expect(rep.issues).toEqual([]);
  });
  it("落后：检出着就 pull --ff-only", () => {
    const r = repo({ branches: [br("DEV", { behind: 3, merged: true, onMainline: true })] });
    expect(issuesOf(r)).toEqual([["yellow", "DEV", "落后远端 3 个提交", "git pull --ff-only"]]);
  });
  it("落后、没检出：fetch origin DEV:DEV", () => {
    const r = repo({ branches: [br("DEV", { behind: 1, merged: true, onMainline: true })], worktrees: [wt(".", { branch: "feature/x" })] });
    expect(issuesOf(r)[0]![3]).toBe("git fetch origin DEV:DEV");
  });
  it("分叉：红", () => {
    const r = repo({ branches: [br("DEV", { ahead: 1, behind: 2, merged: true, onMainline: true })] });
    expect(issuesOf(r)).toEqual([["red", "DEV", "和远端分叉了：领先 1、落后 2", "git pull --rebase"]]);
  });
});

describe("judgeRepo：分支", () => {
  it("已合进集成分支、远端还在：能清理（本地和远端都删）", () => {
    const r = repo({ branches: [br("DEV", { merged: true, onMainline: true }), br("feature/a", { merged: true })] });
    expect(issuesOf(r)).toEqual([
      ["yellow", "feature/a", "已合进 DEV，远端分支还在：能清理", "git branch -d feature/a && git push origin --delete feature/a"],
    ]);
  });
  it("刚开、没自己的提交：灰，不建议删", () => {
    const r = repo({ branches: [br("DEV", { merged: true, onMainline: true }), br("feature/new", { merged: true, onMainline: true, upstream: null })] });
    expect(issuesOf(r)).toEqual([["gray", "feature/new", "还没有自己的提交", null]]);
  });
  it("只在本地", () => {
    const r = repo({ branches: [br("DEV", { merged: true, onMainline: true }), br("feature/l", { upstream: null })] });
    expect(issuesOf(r)).toEqual([["yellow", "feature/l", "只在本地，没推过", "git push -u origin feature/l"]]);
  });
  it("跟踪的是 origin/DEV（从它开出来的）：算没推过", () => {
    const r = repo({ branches: [br("DEV", { merged: true, onMainline: true }), br("feature/x", { upstream: "origin/DEV", ahead: 2 })] });
    expect(issuesOf(r)).toEqual([["yellow", "feature/x", "只在本地，没推过（跟踪的是 origin/DEV）", "git push -u origin feature/x"]]);
    expect(judgeRepo(r, NOW).branches[1]!.onlyLocal).toBe(true);
  });
  it("仓库没远端时只在本地是灰的", () => {
    const r = repo({ hasRemote: false, remote: null, fetchedAt: null, branches: [br("DEV", { upstream: null, merged: true, onMainline: true }), br("x", { upstream: null })] });
    const rep = judgeRepo(r, NOW);
    expect(rep.ok).toBe(true);
    expect(rep.line).toContain("没有远端");
  });
  it("领先没推：在它的工作树里 push", () => {
    const r = repo({
      branches: [br("DEV", { merged: true, onMainline: true }), br("feature/p", { ahead: 2 })],
      worktrees: [wt(".", { branch: "DEV" }), wt(".worktrees/p 一", { branch: "feature/p" })],
    });
    expect(issuesOf(r)).toEqual([["yellow", "feature/p", "2 个提交没推", 'git -C ".worktrees/p 一" push']]);
  });
  it("远端删了、已合进：能清理；检出在工作树里就先移掉工作树", () => {
    const r = repo({
      branches: [br("DEV", { merged: true, onMainline: true }), br("feature/g", { gone: true, merged: true })],
      worktrees: [wt(".", { branch: "DEV" }), wt("../g", { branch: "feature/g" })],
    });
    expect(issuesOf(r)).toEqual([["yellow", "feature/g", "已合进 DEV，远端分支删了：能清理", "git worktree remove ../g && git branch -d feature/g"]]);
  });
  it("远端删了、没合进：先看一眼", () => {
    const r = repo({ branches: [br("DEV", { merged: true, onMainline: true }), br("feature/g", { gone: true })] });
    expect(issuesOf(r)).toEqual([["yellow", "feature/g", "远端分支删了，本地还有没合进 DEV 的提交：先看一眼再决定", "git log --oneline DEV..feature/g"]]);
  });
  it("PR squash 合并了、远端删了：能清理，用 -D", () => {
    const prs: PrInfo[] = [{ number: 12, title: "", state: "MERGED", draft: false, branch: "feature/s", url: "", ci: "none" }];
    const r = repo({ prs, branches: [br("DEV", { merged: true, onMainline: true }), br("feature/s", { gone: true })] });
    expect(issuesOf(r)).toEqual([["yellow", "feature/s", "PR #12 合并了，远端分支删了：能清理", "git branch -D feature/s"]]);
  });
  it("能清理但工作树 30 分钟内动过：灰，不建议删", () => {
    const r = repo({
      branches: [br("DEV", { merged: true, onMainline: true }), br("feature/g", { gone: true, merged: true })],
      worktrees: [wt(".", { branch: "DEV" }), wt("../g", { branch: "feature/g", touchedAt: NOW - 5 * MIN })],
    });
    const rep = judgeRepo(r, NOW);
    expect(rep.ok).toBe(true);
    expect(rep.issues[0]!.text).toContain("可能有会话在用，先别删");
  });
  it("PR 开着：灰；检查没过：红", () => {
    const prs: PrInfo[] = [
      { number: 1, title: "", state: "OPEN", draft: true, branch: "a", url: "", ci: "pending" },
      { number: 2, title: "", state: "OPEN", draft: false, branch: "b", url: "", ci: "fail" },
    ];
    const r = repo({ prs, branches: [br("DEV", { merged: true, onMainline: true }), br("a"), br("b")] });
    expect(issuesOf(r)).toEqual([
      ["red", "b", "PR #2 的检查没过", "gh pr checks 2"],
      ["gray", "a", "PR #1 开着（草稿），检查在跑", null],
    ]);
  });
});

describe("judgeRepo：工作树", () => {
  it("rebase 做到一半、有冲突：红", () => {
    const r = repo({ worktrees: [wt(".", { branch: "DEV", operation: "rebase", state: { changes: 0, untracked: 0, conflicts: 2, paths: [], untrackedPaths: [] } })] });
    expect(issuesOf(r)).toEqual([["red", "主工作树", "rebase 做到一半，2 处冲突", "git status，解决后 git rebase --continue（或 --abort）"]]);
  });
  it("没提交的改动：久了黄，30 分钟内灰", () => {
    const old = repo({ worktrees: [wt(".", { branch: "DEV", state: { changes: 2, untracked: 1, conflicts: 0, paths: [], untrackedPaths: [] } })] });
    expect(issuesOf(old)).toEqual([["yellow", "主工作树", "2 处改动、1 个新文件没提交，上次动是 5 天前", "git status"]]);
    const fresh = repo({ worktrees: [wt(".", { branch: "DEV", touchedAt: NOW - MIN, state: { changes: 1, untracked: 0, conflicts: 0, paths: [], untrackedPaths: [] } })] });
    expect(judgeRepo(fresh, NOW).ok).toBe(true);
  });
  it("文件夹没了：worktree prune", () => {
    const r = repo({ worktrees: [wt(".", { branch: "DEV" }), wt("../gone", { prunable: true, state: null })] });
    expect(issuesOf(r)).toEqual([["yellow", "工作树 ../gone", "工作树的文件夹没了", "git worktree prune"]]);
  });
});

describe("judgeRepo：远端信息", () => {
  it("拉取失败：黄", () => {
    expect(issuesOf(repo({ fetched: "failed" }))[0]![0]).toBe("yellow");
  });
  it("好多天没拉：灰，写进那一行", () => {
    const rep = judgeRepo(repo({ fetchedAt: NOW - 3 * 86400_000 }), NOW);
    expect(rep.ok).toBe(true);
    expect(rep.line).toContain("远端信息是 3 天前拉的");
  });
});

describe("buildReport 和文字输出", () => {
  it("都正常", () => {
    const rep = buildReport([repo(), repo({ name: "lib" })], NOW);
    expect(rep.headline).toBe("2 个仓库都正常");
    expect(rep.counts).toEqual({ repos: 2, ok: 2, red: 0, yellow: 0 });
    const text = renderText(rep);
    expect(text.split("\n")[0]).toBe("2 个仓库都正常");
    expect(text).not.toContain("要处理");
  });
  it("有事：第一行说几件、点名最要紧的；然后一件一行「标记 仓库 分支  短说明  命令」，对齐", () => {
    const a = repo({ branches: [br("DEV", { behind: 2, merged: true, onMainline: true })] });
    const b = repo({ name: "lib", worktrees: [wt(".", { branch: "DEV", state: { changes: 0, untracked: 0, conflicts: 1, paths: [], untrackedPaths: [] } })] });
    const rep = buildReport([a, b, repo({ name: "ok" })], NOW, ["没装 gh，PR 和检查跳过了"], "PR 没查（--detail 看原因）");
    expect(rep.headline).toBe("2 件事要处理，最要紧：lib 主工作树");
    expect(rep.counts).toEqual({ repos: 3, ok: 1, red: 1, yellow: 1 });
    expect(renderText(rep).split("\n")).toEqual([
      "2 件事要处理，最要紧：lib 主工作树",
      "✗ lib 主工作树  解决 1 处冲突  git status",
      "! app DEV       拉取 ↓2        git pull --ff-only",
      "PR 没查（--detail 看原因）",
    ]);
  });
  it("一件事：第一行不重复那件事", () => {
    const a = repo({ branches: [br("DEV", { merged: true, onMainline: true }), br("fix/tray-icon", { merged: true, upstream: null })] });
    const rep = buildReport([a], NOW);
    expect(renderText(rep).split("\n")).toEqual(["1 件事要处理", "! app fix/tray-icon  可删  git branch -d fix/tray-icon"]);
  });
  it("都正常：默认就一行（PR 没查也放这一行）", () => {
    expect(renderText(buildReport([repo(), repo({ name: "lib" })], NOW))).toBe("2 个仓库都正常");
    expect(renderText(buildReport([repo()], NOW, ["没装 gh，PR 和检查跳过了"], "PR 没查（--detail 看原因）"))).toBe("1 个仓库，正常 · PR 没查（--detail 看原因）");
  });
  it("--detail：要处理写完整的一句；各仓库只放灰的，不重复上面的；最后写原因", () => {
    const a = repo({
      branches: [br("DEV", { behind: 2, merged: true, onMainline: true }), br("feature/new", { merged: true, onMainline: true })],
      worktrees: [wt(".", { branch: "DEV", touchedAt: NOW - MIN })],
    });
    const rep = buildReport([a, repo({ name: "ok" })], NOW, ["没装 gh，PR 和检查跳过了"], "PR 没查（--detail 看原因）");
    const text = renderText(rep, { detail: true });
    expect(text.split("\n")).toEqual([
      "1 件事要处理",
      "",
      "要处理",
      "  ! app DEV：落后远端 2 个提交",
      "      git pull --ff-only",
      "",
      "各仓库",
      "  app  1 件事 · DEV 和远端差 2 个提交 · 2 个分支",
      "    · feature/new：还没有自己的提交",
      "    · 主工作树：30 分钟内动过，可能有会话在用",
      "  ok  正常 · DEV 和远端一致 · 1 个分支",
      "",
      "没装 gh，PR 和检查跳过了",
    ]);
    // 默认输出里没有这些明细
    expect(renderText(rep)).not.toContain("30 分钟内");
    expect(renderText(rep)).not.toContain("没装 gh");
  });
  it("displayWidth：中文两格", () => {
    expect(displayWidth("ab")).toBe(2);
    expect(displayWidth("主工作树")).toBe(8);
    expect(displayWidth("↑2")).toBe(2);
  });
  it("JSON 里没有绝对路径", () => {
    const r = repo({ branches: [br("DEV", { merged: true, onMainline: true, worktreePath: "/abs/app" })], worktrees: [wt("."), wt("../side")] });
    const json = JSON.stringify(buildReport([r], NOW));
    expect(json).not.toContain("/abs/");
    expect(json).toContain('"path":"../side"');
  });
});

describe("小工具", () => {
  it("ago", () => {
    expect(ago(10_000)).toBe("刚刚");
    expect(ago(5 * MIN)).toBe("5 分钟前");
    expect(ago(3 * 3600_000)).toBe("3 小时前");
    expect(ago(3 * 86400_000)).toBe("3 天前");
  });
  it("q：有空格、中文的加引号", () => {
    expect(q("feature/a-1")).toBe("feature/a-1");
    expect(q("工作树 一")).toBe('"工作树 一"');
  });
});
