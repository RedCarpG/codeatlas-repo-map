// 提交图的收集：临时的真仓库，加一个浅克隆（缺历史）。
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runGit } from "../../src/git.ts";
import { buildLanes, laneInput } from "../../src/render/lanes-layout.ts";
import { renderLanesSvg } from "../../src/render/lanes-svg.ts";
import { collectRepo } from "../../src/status/collect.ts";
import { collectGraph, parseLog } from "../../src/status/graph.ts";
import { judgeRepo } from "../../src/status/judge.ts";

let root: string;
let A: string;

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "init.defaultBranch=DEV", "-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}
function commit(cwd: string, file: string, text: string) {
  writeFileSync(join(cwd, file), text);
  git(cwd, "add", file);
  git(cwd, "commit", "-q", "-m", `${file} ${text}`);
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "codeatlas-graph-"));
  const remote = join(root, "remote.git");
  git(root, "init", "-q", "--bare", remote);
  A = join(root, "app-core");
  git(root, "init", "-q", A);
  for (let i = 0; i < 40; i++) commit(A, "f.txt", `dev ${i}`);
  git(A, "remote", "add", "origin", remote);
  git(A, "push", "-q", "origin", "DEV");
  git(remote, "symbolic-ref", "HEAD", "refs/heads/DEV");
  git(A, "switch", "-q", "-c", "fix/tray-icon");
  commit(A, "i.txt", "icon");
  git(A, "switch", "-q", "DEV");
  commit(A, "f.txt", "dev 40");
  git(A, "merge", "-q", "--no-ff", "-m", "merge icon", "fix/tray-icon");
  git(A, "switch", "-q", "-c", "feature/sync");
  commit(A, "s.txt", "s1");
  commit(A, "s.txt", "s2");
  git(A, "switch", "-q", "DEV");
  git(A, "push", "-q", "origin", "DEV");
  git(A, "fetch", "-q");
}, 60_000);

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("collectGraph（真仓库）", () => {
  it("拿到集成分支和各分支的提交、第一父链的总数", async () => {
    const f = await collectRepo({ name: "app-core", path: A }, { git: runGit });
    const g = await collectGraph(runGit, A, f);
    expect(g.integrationSha).toBe(git(A, "rev-parse", "DEV").trim());
    expect(g.shallow).toBe(false);
    expect(g.trunkTotal).toBe(42); // 40 + dev 40 + merge
    expect(g.commits.length).toBe(45); // 再加 icon、s1、s2
    const m = buildLanes(laneInput(f, judgeRepo(f, Date.now() + 3600_000), g));
    expect(m.trunk).toHaveLength(30);
    expect(m.fold).toEqual({ count: 12, shallow: false });
    const icon = m.lanes.find((l) => l.name === "fix/tray-icon")!;
    expect(icon).toMatchObject({ level: "gray", tags: ["可删"] });
    expect(icon.merge).toMatchObject({ kind: "node", id: g.integrationSha });
    const sync = m.lanes.find((l) => l.name === "feature/sync")!;
    expect(sync).toMatchObject({ level: "yellow", tags: ["没推"], merge: null });
    expect(sync.nodes).toHaveLength(2);
    expect(renderLanesSvg([m])).toContain("feature/sync");
  });

  it("浅克隆：标出来，主干只画拿到的那几个", async () => {
    const S = join(root, "shallow");
    git(root, "clone", "-q", "--depth", "5", pathToFileURL(join(root, "remote.git")).href, S);
    const f = await collectRepo({ name: "shallow", path: S }, { git: runGit });
    const g = await collectGraph(runGit, S, f);
    expect(g.shallow).toBe(true);
    const m = buildLanes(laneInput(f, judgeRepo(f, Date.now()), g));
    expect(m.trunk.length).toBeLessThanOrEqual(5);
    expect(m.fold?.shallow).toBe(true);
    expect(renderLanesSvg([m])).toContain("浅克隆");
  });

  it("parseLog：没有父提交的、合并提交、CRLF", () => {
    expect(parseLog("a\0\x001\r\nb\0a c\x002\n")).toEqual([
      { sha: "a", parents: [], time: 1000 },
      { sha: "b", parents: ["a", "c"], time: 2000 },
    ]);
  });
});
