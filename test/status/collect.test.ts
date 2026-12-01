// 用临时的真仓库（裸仓库当远端）造出各种状态，跑收集 + 判断。
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runGit } from "../../src/git.ts";
import { collectAll, collectRepo, relPath } from "../../src/status/collect.ts";
import type { GhRunner } from "../../src/status/gh.ts";
import { GhError } from "../../src/status/gh.ts";
import { buildReport, judgeRepo } from "../../src/status/judge.ts";

let root: string;
let A: string; // 被看的仓库
let B: string; // 另一个人的克隆，用来往远端推
const WT = "工作树 一";

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "init.defaultBranch=DEV", "-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}
function commit(cwd: string, file: string, text: string, msg = file) {
  writeFileSync(join(cwd, file), text);
  git(cwd, "add", file);
  git(cwd, "commit", "-q", "-m", msg);
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "codeatlas-status-"));
  const remote = join(root, "remote.git");
  git(root, "init", "-q", "--bare", remote);
  const seed = join(root, "seed");
  git(root, "init", "-q", seed);
  commit(seed, "f.txt", "base\n");
  git(seed, "remote", "add", "origin", remote);
  git(seed, "push", "-q", "origin", "DEV");
  git(remote, "symbolic-ref", "HEAD", "refs/heads/DEV");

  A = join(root, "app");
  B = join(root, "other");
  git(root, "clone", "-q", remote, A);
  git(root, "clone", "-q", remote, B);

  // 已合进 DEV、远端分支还在
  git(A, "switch", "-q", "-c", "feature/merged");
  commit(A, "m.txt", "m");
  git(A, "push", "-q", "-u", "origin", "feature/merged");
  // 已合进、远端分支删了
  git(A, "switch", "-q", "-c", "feature/gone", "DEV");
  commit(A, "g.txt", "g");
  git(A, "push", "-q", "-u", "origin", "feature/gone");
  // squash 合并的 PR：本地看不出合进，远端删了
  git(A, "switch", "-q", "-c", "feature/squashed", "DEV");
  commit(A, "s.txt", "s");
  git(A, "push", "-q", "-u", "origin", "feature/squashed");
  // 只在本地
  git(A, "switch", "-q", "-c", "feature/local", "DEV");
  commit(A, "l.txt", "l");
  // 领先没推
  git(A, "switch", "-q", "-c", "feature/ahead", "DEV");
  commit(A, "a.txt", "a");
  git(A, "push", "-q", "-u", "origin", "feature/ahead");
  commit(A, "a.txt", "a2");

  git(A, "switch", "-q", "DEV");
  git(A, "merge", "-q", "--no-ff", "-m", "merge merged", "feature/merged");
  git(A, "merge", "-q", "--no-ff", "-m", "merge gone", "feature/gone");
  commit(A, "f.txt", "dev side\n", "dev edits f");
  git(A, "push", "-q", "origin", "DEV");
  // 刚开、没自己的提交
  git(A, "branch", "feature/new");

  // 别人删掉远端分支、往 DEV 推了一个
  git(B, "fetch", "-q");
  git(B, "push", "-q", "origin", "--delete", "feature/gone", "feature/squashed");
  git(B, "pull", "-q", "--ff-only");
  commit(B, "b.txt", "b");
  git(B, "push", "-q", "origin", "DEV");
  git(A, "fetch", "-q", "--prune");

  // 中文名、带空格的工作树：合并做到一半、有冲突
  git(A, "worktree", "add", "-q", "-b", "feature/wip", join(A, ".worktrees", WT), "DEV~1");
  const w = join(A, ".worktrees", WT);
  commit(w, "f.txt", "wip side\n", "wip edits f");
  try {
    git(w, "merge", "DEV");
  } catch {
    /* 冲突，正是要的 */
  }
  writeFileSync(join(w, "新文件.txt"), "x");
  // 主工作树一个没提交的改动
  writeFileSync(join(A, "f.txt"), "dirty\n");
}, 60_000);

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("collectRepo（真仓库）", () => {
  it("分支、工作树的事实", async () => {
    const f = await collectRepo({ name: "app", path: A }, { git: runGit });
    expect(f.integration).toBe("DEV");
    expect(f.hasRemote).toBe(true);
    expect(f.fetchedAt).not.toBeNull();
    const by = Object.fromEntries(f.branches.map((b) => [b.name, b]));
    expect(by.DEV).toMatchObject({ behind: 1, ahead: 0 });
    expect(by["feature/merged"]).toMatchObject({ merged: true, onMainline: false, gone: false });
    expect(by["feature/gone"]).toMatchObject({ merged: true, gone: true });
    expect(by["feature/squashed"]).toMatchObject({ merged: false, gone: true });
    expect(by["feature/local"]).toMatchObject({ upstream: null, merged: false });
    expect(by["feature/ahead"]).toMatchObject({ ahead: 1, behind: 0 });
    expect(by["feature/new"]).toMatchObject({ merged: true, onMainline: true });

    expect(f.worktrees.map((w) => w.rel)).toEqual([".", `.worktrees/${WT}`]);
    const wip = f.worktrees[1]!;
    expect(wip).toMatchObject({ branch: "feature/wip", operation: "merge", main: false });
    expect(wip.state).toMatchObject({ conflicts: 1, untracked: 1 });
    // .worktrees/ 里的工作树不算主工作树的新文件
    expect(f.worktrees[0]!.state).toMatchObject({ changes: 1, untracked: 0 });
  });

  it("判断：每件事和命令", async () => {
    const f = await collectRepo({ name: "app", path: A }, { git: runGit });
    f.prs = [{ number: 9, title: "", state: "MERGED", draft: false, branch: "feature/squashed", url: "", ci: "none" }];
    // 工作树是刚造的，30 分钟内动过；把时间往后拨一小时看「久了」的样子。
    const later = Date.now() + 3600_000;
    const rep = judgeRepo(f, later);
    const get = (where: string) => rep.issues.filter((i) => i.where === where).map((i) => [i.level, i.text, i.fix ?? null]);
    expect(get("DEV")).toEqual([["yellow", "落后远端 1 个提交", "git pull --ff-only"]]);
    expect(get("feature/merged")).toEqual([["yellow", "已合进 DEV，远端分支还在：能清理", "git branch -d feature/merged && git push origin --delete feature/merged"]]);
    expect(get("feature/gone")).toEqual([["yellow", "已合进 DEV，远端分支删了：能清理", "git branch -d feature/gone"]]);
    expect(get("feature/squashed")).toEqual([["yellow", "PR #9 合并了，远端分支删了：能清理", "git branch -D feature/squashed"]]);
    expect(get("feature/local")).toEqual([["yellow", "只在本地，没推过", "git push -u origin feature/local"]]);
    expect(get("feature/ahead")).toEqual([["yellow", "1 个提交没推", "git push origin feature/ahead"]]);
    expect(get("feature/new")).toEqual([["gray", "还没有自己的提交", null]]);
    expect(get("feature/wip")).toEqual([["yellow", "只在本地，没推过", `git -C ".worktrees/${WT}" push -u origin feature/wip`]]);
    const wip = get(`工作树 .worktrees/${WT}`);
    expect(wip[0]).toEqual(["red", "合并做到一半，1 处冲突", `git -C ".worktrees/${WT}" status，解决后 git -C ".worktrees/${WT}" merge --continue（或 --abort）`]);
    expect(wip[1]![0]).toBe("yellow");
    expect(get("主工作树")[0]![1]).toMatch(/^1 处改动没提交，上次动是/);

    // 现在看：刚动过的工作树只给灰色提示
    const now = judgeRepo(f, Date.now());
    expect(now.issues.find((i) => i.where === "主工作树")!.level).toBe("gray");
  });

  it("--fetch 才拉：别人又推了一个，拉了才看得到", async () => {
    commit(B, "b2.txt", "b2");
    git(B, "push", "-q", "origin", "DEV");
    const before = await collectRepo({ name: "app", path: A }, { git: runGit });
    expect(before.branches.find((b) => b.name === "DEV")!.behind).toBe(1);
    const after = await collectRepo({ name: "app", path: A }, { git: runGit, fetch: true });
    expect(after.fetched).toBe("ok");
    expect(after.branches.find((b) => b.name === "DEV")!.behind).toBe(2);
  });

  it("没有远端的仓库", async () => {
    const solo = join(root, "solo");
    git(root, "init", "-q", solo);
    commit(solo, "x.txt", "x");
    const f = await collectRepo({ name: "solo", path: solo }, { git: runGit, fetch: true });
    expect(f).toMatchObject({ hasRemote: false, fetched: "skipped", integration: "DEV", remote: null });
    const rep = judgeRepo(f, Date.now() + 3600_000);
    expect(rep.ok).toBe(true);
    expect(rep.line).toBe("正常 · DEV · 1 个分支 · 没有远端");
  });

  it("给的是工作树：路径照样相对主工作树；和主仓库一起给只算一次", async () => {
    const w = join(A, ".worktrees", WT);
    const f = await collectRepo({ name: WT, path: w }, { git: runGit });
    expect(f.worktrees.map((x) => [x.rel, x.main])).toEqual([[".", true], [`.worktrees/${WT}`, false]]);
    const { facts, notes } = await collectAll([{ name: "app", path: A }, { name: WT, path: w }], { git: runGit });
    expect(facts.map((x) => x.name)).toEqual(["app"]);
    expect(notes).toEqual([`${WT} 是 app 的工作树，合在一起看`]);
  });

  it("浅克隆、没有 origin/HEAD：集成分支选 origin/main，不选当前的临时分支（和 deps 同一个选法）", async () => {
    const remote = join(root, "shallow-remote.git");
    git(root, "init", "-q", "--bare", "-b", "main", remote);
    const seed = join(root, "shallow-seed");
    git(root, "init", "-q", "-b", "main", seed);
    commit(seed, "x.txt", "x");
    git(seed, "remote", "add", "origin", remote);
    git(seed, "push", "-q", "origin", "main");
    git(seed, "switch", "-q", "-c", "tmp/try");
    commit(seed, "y.txt", "y");
    git(seed, "push", "-q", "origin", "tmp/try");
    const clone = join(root, "shallow");
    git(root, "clone", "-q", "--depth", "1", "--no-single-branch", "--branch", "tmp/try", pathToFileURL(remote).href, clone);
    git(clone, "remote", "set-head", "origin", "-d");
    const f = await collectRepo({ name: "shallow", path: clone }, { git: runGit });
    expect(f.integration).toBe("main");
    expect(f.integrationNote).toBeUndefined();
  });

  it("只能用当前分支时，notes 里说一声（--detail 才打印）", async () => {
    const solo = join(root, "solo-work");
    git(root, "init", "-q", "-b", "work", solo);
    commit(solo, "x.txt", "x");
    const { facts, notes } = await collectAll([{ name: "solo-work", path: solo }], { git: runGit });
    expect(facts[0]!.integration).toBe("work");
    expect(notes.some((n) => n.startsWith("solo-work：") && n.includes("当前的 work"))).toBe(true);
  });

  it("relPath：用 /，主工作树是 .", () => {
    expect(relPath(A, A)).toBe(".");
    expect(relPath(A, join(A, ".worktrees", WT))).toBe(`.worktrees/${WT}`);
  });
});

describe("collectAll 和 gh", () => {
  const github = (dir: string) => git(dir, "remote", "set-url", "origin", "https://github.com/o/app.git");
  const reset = (dir: string) => git(dir, "remote", "set-url", "origin", join(root, "remote.git"));

  it("没装 gh：跳过并说一句", async () => {
    github(A);
    try {
      const gh: GhRunner = async () => {
        throw new GhError("没装 gh", "", true);
      };
      const { facts, notes, prNote } = await collectAll([{ name: "app", path: A }], { git: runGit, gh });
      expect(facts[0]!.remote).toBe("github.com/o/app");
      expect(facts[0]!.prs).toBeNull();
      expect(notes).toEqual(["没装 gh，PR 和检查跳过了"]);
      expect(prNote).toBe("PR 没查（--detail 看原因）");
    } finally {
      reset(A);
    }
  });

  it("没登录：跳过并说一句，只问一次", async () => {
    github(A);
    github(B);
    let calls = 0;
    try {
      const gh: GhRunner = async () => {
        calls++;
        throw new GhError("gh pr 失败", "To get started with GitHub CLI, please run:  gh auth login", false);
      };
      const { notes } = await collectAll([{ name: "app", path: A }, { name: "other", path: B }], { git: runGit, gh });
      expect(notes).toEqual(["gh 没登录（gh auth login），PR 和检查跳过了"]);
      expect(calls).toBe(1);
    } finally {
      reset(A);
      reset(B);
    }
  });

  it("有 gh：PR 对上分支，参数是只读的 pr list", async () => {
    github(A);
    const seen: string[][] = [];
    try {
      const gh: GhRunner = async (_cwd, args) => {
        seen.push(args);
        return JSON.stringify([
          { number: 4, title: "x", state: "OPEN", isDraft: false, headRefName: "feature/ahead", url: "u", statusCheckRollup: [{ status: "COMPLETED", conclusion: "FAILURE" }] },
        ]);
      };
      const { facts, notes } = await collectAll([{ name: "app", path: A }], { git: runGit, gh });
      expect(notes).toEqual([]);
      expect(seen[0]!.slice(0, 4)).toEqual(["pr", "list", "--repo", "o/app"]);
      const rep = buildReport(facts, Date.now() + 3600_000);
      expect(rep.actions.find((a) => a.where === "feature/ahead" && a.level === "red")).toMatchObject({ text: "PR #4 的检查没过", fix: "gh pr checks 4" });
      expect(rep.counts.red).toBeGreaterThan(0);
      expect(rep.headline).toMatch(/^\d+ 件事要处理，最要紧：app /);
      expect(JSON.stringify(rep)).not.toContain(root);
    } finally {
      reset(A);
    }
  });

  it("远端不是 GitHub：不问 gh，说一句", async () => {
    let calls = 0;
    const gh: GhRunner = async () => {
      calls++;
      return "[]";
    };
    const { notes, prNote } = await collectAll([{ name: "app", path: A }], { git: runGit, gh });
    expect(calls).toBe(0);
    expect(notes).toEqual(["1 个仓库的远端不是 GitHub，没查 PR"]);
    expect(prNote).toBeNull(); // 本来就不查，默认输出不提
  });
});
