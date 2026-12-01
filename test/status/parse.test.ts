import { describe, expect, it } from "vitest";
import {
  ciState,
  detectOperation,
  githubSlug,
  parsePrs,
  parseRefs,
  parseRemoteHead,
  parseStatusV2,
  parseTrack,
  parseWorktrees,
  prForBranch,
} from "../../src/status/parse.ts";

describe("parseTrack", () => {
  it("领先、落后、gone、空", () => {
    expect(parseTrack("ahead 2, behind 3")).toEqual({ ahead: 2, behind: 3, gone: false });
    expect(parseTrack("behind 1")).toEqual({ ahead: 0, behind: 1, gone: false });
    expect(parseTrack("gone")).toEqual({ ahead: 0, behind: 0, gone: true });
    expect(parseTrack("")).toEqual({ ahead: 0, behind: 0, gone: false });
  });
});

describe("parseRefs", () => {
  it("一行一个分支，字段用 NUL 分开；CRLF 也行", () => {
    const out = [["DEV", "aaa", "origin/DEV", "", "1700000000", "/w/repo"], ["feature/中文", "bbb", "", "", "1700000060", ""]].map((f) => f.join("\0")).join("\r\n") + "\r\n";
    const refs = parseRefs(out);
    expect(refs).toHaveLength(2);
    expect(refs[0]).toMatchObject({ name: "DEV", upstream: "origin/DEV", ahead: 0, worktreePath: "/w/repo", committedAt: 1700000000000 });
    expect(refs[1]).toMatchObject({ name: "feature/中文", upstream: null, worktreePath: null });
  });
});

describe("parseWorktrees", () => {
  const items = [
    ["worktree C:/x/repo", "HEAD 111", "branch refs/heads/DEV"],
    ["worktree C:/x/repo/.worktrees/工作树 一", "HEAD 222", "detached"],
    ["worktree C:/x/gone", "HEAD 333", "branch refs/heads/feature/a", "prunable gitdir file points to non-existent location"],
  ];
  it("-z 的格式", () => {
    const out = items.map((i) => i.join("\0") + "\0").join("\0") + "\0";
    const wts = parseWorktrees(out, "\0");
    expect(wts.map((w) => [w.path, w.branch, w.detached, w.prunable])).toEqual([
      ["C:/x/repo", "DEV", false, false],
      ["C:/x/repo/.worktrees/工作树 一", null, true, false],
      ["C:/x/gone", "feature/a", false, true],
    ]);
  });
  it("老 git 不带 -z 的格式", () => {
    const out = items.map((i) => i.join("\n")).join("\n\n") + "\n";
    expect(parseWorktrees(out, "\n").map((w) => w.branch)).toEqual(["DEV", null, "feature/a"]);
  });
});

describe("parseStatusV2", () => {
  it("改动、改名、冲突、新文件；路径里有空格和中文", () => {
    const out = [
      "# branch.oid abc",
      "# branch.head DEV",
      "1 .M N... 100644 100644 100644 aaa aaa src/a b.ts",
      "2 R. N... 100644 100644 100644 aaa aaa R100 新 名字.ts",
      "旧名字.ts",
      "u UU N... 100644 100644 100644 100644 a b c 冲突.ts",
      "? 新文件.txt",
      "",
    ].join("\0");
    const s = parseStatusV2(out);
    expect(s).toMatchObject({ changes: 2, conflicts: 1, untracked: 1 });
    expect(s.paths).toEqual(["src/a b.ts", "新 名字.ts", "冲突.ts", "新文件.txt"]);
    expect(s.untrackedPaths).toEqual(["新文件.txt"]);
  });
  it("干净的", () => {
    expect(parseStatusV2("")).toEqual({ changes: 0, untracked: 0, conflicts: 0, paths: [], untrackedPaths: [] });
  });
});

describe("detectOperation", () => {
  it("看 git 目录里的文件", () => {
    expect(detectOperation((n) => n === "rebase-merge")).toBe("rebase");
    expect(detectOperation((n) => n === "rebase-apply")).toBe("rebase");
    expect(detectOperation((n) => n === "MERGE_HEAD")).toBe("merge");
    expect(detectOperation((n) => n === "CHERRY_PICK_HEAD")).toBe("cherry-pick");
    expect(detectOperation((n) => n === "REVERT_HEAD")).toBe("revert");
    expect(detectOperation((n) => n === "BISECT_LOG")).toBe("bisect");
    expect(detectOperation(() => false)).toBeNull();
  });
});

describe("远端", () => {
  it("parseRemoteHead", () => {
    expect(parseRemoteHead("refs/remotes/origin/main\n")).toBe("main");
    expect(parseRemoteHead("refs/remotes/origin/release/1.x")).toBe("release/1.x");
    expect(parseRemoteHead("")).toBeNull();
  });
  it("githubSlug：https、ssh、带账号的；别的不认", () => {
    expect(githubSlug("https://github.com/o/r.git")).toBe("o/r");
    expect(githubSlug("https://user:tok@github.com/o/r")).toBe("o/r");
    expect(githubSlug("git@github.com:o/my.repo.git")).toBe("o/my.repo");
    expect(githubSlug("ssh://git@github.com/o/r.git")).toBe("o/r");
    expect(githubSlug("https://gitlab.com/o/r.git")).toBeNull();
    expect(githubSlug("http://127.0.0.1:1234/git/o/r")).toBeNull();
  });
});

describe("PR", () => {
  const json = JSON.stringify([
    { number: 3, title: "a", state: "MERGED", isDraft: false, headRefName: "feature/a", url: "u3", statusCheckRollup: [] },
    { number: 7, title: "a again", state: "OPEN", isDraft: true, headRefName: "feature/a", url: "u7", statusCheckRollup: [{ __typename: "CheckRun", status: "IN_PROGRESS", conclusion: "" }] },
    { number: 5, title: "b", state: "CLOSED", headRefName: "feature/b", statusCheckRollup: null },
    { number: 6, title: "b2", state: "MERGED", headRefName: "feature/b" },
  ]);
  it("parsePrs", () => {
    const prs = parsePrs(json);
    expect(prs.map((p) => [p.number, p.state, p.draft, p.ci])).toEqual([
      [3, "MERGED", false, "none"],
      [7, "OPEN", true, "pending"],
      [5, "CLOSED", false, "none"],
      [6, "MERGED", false, "none"],
    ]);
  });
  it("prForBranch：开着的优先，否则号最大的", () => {
    const prs = parsePrs(json);
    expect(prForBranch(prs, "feature/a")?.number).toBe(7);
    expect(prForBranch(prs, "feature/b")?.number).toBe(6);
    expect(prForBranch(prs, "feature/c")).toBeNull();
  });
  it("ciState", () => {
    expect(ciState([{ status: "COMPLETED", conclusion: "SUCCESS" }, { state: "SUCCESS" }])).toBe("pass");
    expect(ciState([{ status: "COMPLETED", conclusion: "SUCCESS" }, { status: "COMPLETED", conclusion: "FAILURE" }])).toBe("fail");
    expect(ciState([{ state: "ERROR" }])).toBe("fail");
    expect(ciState([{ state: "PENDING" }])).toBe("pending");
    expect(ciState([{ status: "COMPLETED", conclusion: "SKIPPED" }])).toBe("pass");
    expect(ciState(undefined)).toBe("none");
  });
});
