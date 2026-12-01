// 泳道排版：喂假的提交图（纯函数），看分叉、合并、多条分支、只有主干、浅克隆缺历史。
import { describe, expect, it } from "vitest";
import { type LaneBranchIn, type LaneModel, type LaneRepoIn, branchMarks, buildLanes, LANE_MAX, TRUNK_WINDOW } from "../../src/render/lanes-layout.ts";
import { geometry, renderLanesSvg } from "../../src/render/lanes-svg.ts";
import type { BranchReport, GraphCommit, Issue } from "../../src/status/types.ts";

/** 小工具：按顺序加提交，时间一个比一个晚。 */
function graph() {
  const commits: GraphCommit[] = [];
  let t = 1_000_000;
  const add = (sha: string, ...parents: string[]) => {
    commits.push({ sha, parents, time: (t += 1000) });
    return sha;
  };
  return { commits, add };
}

function repo(commits: GraphCommit[], head: string | null, branches: LaneBranchIn[] = [], o: Partial<LaneRepoIn> = {}): LaneRepoIn {
  return {
    name: "app-core",
    integration: { name: "DEV", sha: head, level: "ok", tags: [] },
    branches,
    commits,
    shallow: false,
    trunkTotal: null,
    ...o,
  };
}
const b = (name: string, sha: string, level: LaneBranchIn["level"] = "ok", tags: string[] = []): LaneBranchIn => ({ name, sha, level, tags });
const lane = (m: LaneModel, name: string) => m.lanes.find((l) => l.name === name)!;
const col = (m: LaneModel, id: string) => [...m.trunk, ...m.lanes.flatMap((l) => l.nodes)].find((n) => n.id === id)!.col;

describe("buildLanes", () => {
  it("只有主干：几个点排成一行，没有折叠段", () => {
    const g = graph();
    g.add("t1");
    g.add("t2", "t1");
    g.add("t3", "t2");
    const m = buildLanes(repo(g.commits, "t3"));
    expect(m.trunk.map((n) => [n.id, n.col])).toEqual([["t1", 0], ["t2", 1], ["t3", 2]]);
    expect(m.fold).toBeNull();
    expect(m.lanes).toEqual([]);
  });

  it("主干比窗口长：只画最近的，更早的折成一段并带个数", () => {
    const g = graph();
    let prev = g.add("c0");
    for (let i = 1; i < TRUNK_WINDOW + 10; i++) prev = g.add(`c${i}`, prev);
    const m = buildLanes(repo(g.commits, prev, [], { trunkTotal: TRUNK_WINDOW + 10 }));
    expect(m.trunk).toHaveLength(TRUNK_WINDOW);
    expect(m.trunk[0]!.id).toBe("c10");
    expect(m.fold).toEqual({ count: 10, shallow: false });
    expect(m.trunk[0]!.col).toBe(1); // 第 0 列是折叠段
  });

  it("分叉：没合的分支从主干上的分叉点分出去，点都在分叉点右边", () => {
    const g = graph();
    g.add("t1");
    g.add("t2", "t1");
    g.add("f1", "t2");
    g.add("t3", "t2");
    g.add("f2", "f1");
    const m = buildLanes(repo(g.commits, "t3", [b("feature/a", "f2", "yellow", ["↑1"])]));
    const l = lane(m, "feature/a");
    expect(l.fork).toEqual({ kind: "node", id: "t2" });
    expect(l.merge).toBeNull();
    expect(l.nodes.map((n) => n.id)).toEqual(["f1", "f2"]);
    expect(l.startCol).toBe(col(m, "t2"));
    expect(l.nodes[0]!.col).toBeGreaterThan(l.startCol);
    expect(l.endCol).toBe(col(m, "f2"));
    expect(l).toMatchObject({ level: "yellow", tags: ["↑1"], row: 1 });
  });

  it("合并：合进去的分支连回主干上的合并提交，合并点在泳道最后一个点右边", () => {
    const g = graph();
    g.add("t1");
    g.add("f1", "t1");
    g.add("t2", "t1");
    g.add("f2", "f1");
    g.add("m", "t2", "f2");
    g.add("t4", "m");
    const m = buildLanes(repo(g.commits, "t4", [b("fix/tray-icon", "f2", "gray", ["可删"])]));
    const l = lane(m, "fix/tray-icon");
    expect(l.fork).toEqual({ kind: "node", id: "t1" });
    expect(l.merge).toEqual({ kind: "node", id: "m" });
    expect(l.nodes.map((n) => n.id)).toEqual(["f1", "f2"]);
    expect(col(m, "m")).toBeGreaterThan(col(m, "f2"));
    expect(l.endCol).toBe(col(m, "m"));
    // 合进去的提交不算主干上的点
    expect(m.trunk.map((n) => n.id)).toEqual(["t1", "t2", "m", "t4"]);
  });

  it("多条分支：从分支上开的分支从那条泳道分出去；结束得晚的排上面；共用的提交只画一次", () => {
    const g = graph();
    g.add("t1");
    g.add("t2", "t1");
    g.add("a1", "t2");
    g.add("a2", "a1");
    g.add("x1", "t1"); // 合进去的
    g.add("m", "t2", "x1");
    g.add("b1", "a2"); // 从 a 开出来的 b
    g.add("t4", "m");
    g.add("c1", "t4");
    const m = buildLanes(
      repo(g.commits, "t4", [b("feature/a", "a2"), b("feature/b", "b1"), b("feature/merged", "x1", "gray"), b("feature/c", "c1"), b("feature/fresh", "t4")]),
    );
    const B = lane(m, "feature/b");
    expect(B.fork).toEqual({ kind: "node", id: "a2" });
    expect(B.nodes.map((n) => n.id)).toEqual(["b1"]);
    expect(lane(m, "feature/a").nodes.map((n) => n.id)).toEqual(["a1", "a2"]);
    const fresh = lane(m, "feature/fresh");
    expect(fresh).toMatchObject({ onTrunk: true, nodes: [], fork: { kind: "node", id: "t4" } });
    // 行号从 1 开始连续，结束列从大到小
    expect(m.lanes.map((l) => l.row)).toEqual([1, 2, 3, 4, 5]);
    for (let i = 1; i < m.lanes.length; i++) expect(m.lanes[i - 1]!.endCol).toBeGreaterThanOrEqual(m.lanes[i]!.endCol);
    // 每个提交只在一处出现
    const ids = [...m.trunk, ...m.lanes.flatMap((l) => l.nodes)].map((n) => n.id);
    expect(new Set(ids).size).toBe(ids.length);
    // 列号各不相同
    const cols = [...m.trunk, ...m.lanes.flatMap((l) => l.nodes)].map((n) => n.col);
    expect(new Set(cols).size).toBe(cols.length);
  });

  it("泳道太长：旧的折成一个 +n 的点", () => {
    const g = graph();
    g.add("t1");
    let p = "t1";
    for (let i = 0; i < LANE_MAX + 4; i++) p = g.add(`f${i}`, p);
    g.add("t2", "t1");
    const m = buildLanes(repo(g.commits, "t2", [b("feature/long", p)]));
    const l = lane(m, "feature/long");
    expect(l.nodes).toHaveLength(LANE_MAX);
    expect(l.nodes[0]!.hidden).toBe(5);
    expect(l.nodes.slice(1).every((n) => n.hidden === 0)).toBe(true);
  });

  it("浅克隆缺历史：最旧的提交没有父提交，折叠段标浅克隆；分支的分叉点在看不到的地方就从折叠段分出去", () => {
    // 浅克隆里边界提交的父提交不在图里（git log 也不给）
    const g = graph();
    g.add("s1", "missing");
    g.add("s2", "s1");
    g.add("x1", "gone-parent"); // 分支的分叉点在没拉下来的历史里
    g.add("s3", "s2");
    const m = buildLanes(repo(g.commits, "s3", [b("feature/old", "x1")], { shallow: true, trunkTotal: 3 }));
    expect(m.trunk.map((n) => n.id)).toEqual(["s1", "s2", "s3"]);
    expect(m.fold).toEqual({ count: 0, shallow: true });
    expect(lane(m, "feature/old").fork).toEqual({ kind: "fold" });
  });

  it("浅克隆、边界提交根本没有父提交：也标出来", () => {
    const g = graph();
    g.add("s1");
    g.add("s2", "s1");
    const m = buildLanes(repo(g.commits, "s2", [], { shallow: true }));
    expect(m.fold).toEqual({ count: null, shallow: true });
  });

  it("很早以前合进去的：画在折叠段那里", () => {
    const g = graph();
    g.add("o1");
    g.add("x", "o1");
    let p = g.add("m", "o1", "x");
    for (let i = 0; i < TRUNK_WINDOW; i++) p = g.add(`t${i}`, p);
    const m = buildLanes(repo(g.commits, p, [b("feature/ancient", "x", "gray", ["可删"])]));
    const l = lane(m, "feature/ancient");
    expect(l.merge).toEqual({ kind: "fold" });
    expect(l.fork).toEqual({ kind: "fold" });
    expect(l.nodes).toEqual([]);
  });

  it("没有集成分支：没有主干，分支照样画", () => {
    const g = graph();
    g.add("a");
    g.add("b", "a");
    const m = buildLanes({ ...repo(g.commits, null, [b("x", "b")]), integration: null });
    expect(m.trunk).toEqual([]);
    expect(lane(m, "x").nodes.map((n) => n.id)).toEqual(["a", "b"]);
  });
});

describe("branchMarks：颜色和极短标注", () => {
  const rep = (o: Partial<BranchReport> = {}): BranchReport => ({
    name: "x",
    upstream: "origin/x",
    ahead: 0,
    behind: 0,
    gone: false,
    merged: false,
    ownCommits: true,
    onlyLocal: false,
    worktree: null,
    committedAt: "",
    pr: null,
    ...o,
  });
  const iss = (level: Issue["level"], short: string): Issue => ({ level, where: "x", short, text: short });
  it("分叉：红，箭头数字", () => {
    expect(branchMarks(rep({ ahead: 2, behind: 1 }), [iss("red", "分叉了 ↑2 ↓1")])).toEqual({ level: "red", tags: ["↑2", "↓1"] });
  });
  it("没推：黄", () => {
    expect(branchMarks(rep({ ahead: 3 }), [iss("yellow", "推送 ↑3")])).toEqual({ level: "yellow", tags: ["↑3"] });
    expect(branchMarks(rep({ upstream: null, onlyLocal: true }), [iss("yellow", "推上去")])).toEqual({ level: "yellow", tags: ["没推"] });
  });
  it("能清理：灰「可删」", () => {
    expect(branchMarks(rep({ merged: true }), [iss("yellow", "可删")])).toEqual({ level: "gray", tags: ["可删"] });
  });
  it("没事：中性色，没有标注", () => {
    expect(branchMarks(rep(), [])).toEqual({ level: "ok", tags: [] });
  });
});

describe("几何和 SVG", () => {
  function sample() {
    const g = graph();
    g.add("t1");
    g.add("t2", "t1");
    g.add("a1", "t2");
    g.add("x1", "t1");
    g.add("m", "t2", "x1");
    g.add("t4", "m");
    g.add("c1", "t1");
    return buildLanes(repo(g.commits, "t4", [b("feature/a", "a1", "yellow", ["↑1"]), b("feature/x", "x1", "gray", ["可删"]), b("fix/<c>", "c1", "red", ["↑1", "↓2"])]));
  }

  it("下面泳道的连线都在上面泳道标注的左边（不穿过标注）", () => {
    const m = sample();
    const g = geometry(m);
    for (const l of m.lanes) {
      const lb = g.labels.find((x) => x.row === l.row)!;
      for (const below of m.lanes.filter((k) => k.row > l.row)) {
        expect(g.x(below.startCol)).toBeLessThan(lb.x);
        expect(g.x(below.endCol)).toBeLessThan(lb.x);
      }
    }
  });

  it("亮、暗两种；名字转义；只写名字和极短标注", () => {
    const m = sample();
    const light = renderLanesSvg([m]);
    const dark = renderLanesSvg([m], { theme: "dark" });
    expect(light).toMatch(/^<svg /);
    expect(light).toContain("#ffffff");
    expect(dark).toContain("#0d1117");
    expect(light).toContain("fix/&lt;c&gt;");
    expect(light).not.toContain("fix/<c>");
    expect(light).toContain("↑1 ↓2");
    expect(light).toContain("可删");
    expect(light).toContain(">app-core<");
  });
});
