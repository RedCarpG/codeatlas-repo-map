// 对外的库接口：锁住导出的名字（以后要改得有意识地改这里），再用一套假的工作区走一遍每个函数。

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as atlas from "../src/index.ts";
import { cleanup, tempRoot } from "./deps/fixture.ts";
import { buildWorkspace } from "./deps/workspace.ts";

describe("src/index.ts 导出的名字", () => {
  it("只有这几个（类型不在运行时里，靠 tsc 检查）", () => {
    expect(Object.keys(atlas).sort()).toEqual([
      "checkDocs",
      "computeImpact",
      "findRepos",
      "readStatus",
      "renderDepsSvg",
      "renderDepsText",
      "renderDocsText",
      "renderImpactSvg",
      "renderImpactText",
      "renderLanesSvg",
      "renderStatusText",
      "scanDeps",
    ]);
  });
});

describe("当库用：走一遍", () => {
  let root = "";
  beforeAll(() => {
    root = tempRoot();
    buildWorkspace(root);
  });
  afterAll(cleanup);

  it("找仓库 → 扫依赖 → 文字和图", async () => {
    const repos = atlas.findRepos([root]);
    expect(repos.map((r) => r.name).sort()).toEqual(["app-core", "game-a", "plugin-dist", "plugin-hub", "shared-kit"]);
    const snap = (await atlas.scanDeps(repos))!;
    expect(snap.edges.some((e) => e.kind === "copy" && e.from === "app-core" && e.to === "plugin-hub")).toBe(true);
    expect(atlas.renderDepsText(snap)).toContain("plugin-hub");
    expect(atlas.renderDepsSvg(snap, { theme: "dark" })).toMatch(/^<svg/);
    const one = (await atlas.scanDeps(repos, { focus: "shared-kit" }))!;
    expect(atlas.renderDepsText(one, { focus: "shared-kit" })).toContain("shared-kit");
    expect(await atlas.scanDeps(repos, { focus: "no-such-repo" })).toBeUndefined();
  });

  it("读现状 → 文字和泳道图（不查 PR）", async () => {
    const repos = atlas.findRepos([root]);
    const st = await atlas.readStatus(repos, { pr: false });
    expect(st.report.counts.repos).toBe(5);
    expect(atlas.renderStatusText(st.report).split("\n")[0]).toBeTruthy();
    expect(await atlas.renderLanesSvg(st, { repo: "app-core" })).toMatch(/^<svg/);
    expect(await atlas.renderLanesSvg(st, { repo: "no-such-repo" })).toBeUndefined();
  });

  it("算影响面 → 文字和图；认不出的输入返回一句话", async () => {
    const repos = atlas.findRepos([root]);
    const got = await atlas.computeImpact(repos, "app-core/api/types.ts");
    if (typeof got === "string") throw new Error(got);
    expect(got.impact.hits.some((h) => h.repo === "plugin-hub")).toBe(true);
    expect(atlas.renderImpactText(got.impact)).toContain("plugin-hub");
    expect(atlas.renderImpactSvg(got.impact)).toMatch(/^<svg/);
    expect(typeof (await atlas.computeImpact(repos, "nothing-like-this.xyz"))).toBe("string");
  });

  it("核对结构文档 → 文字；给了快照结果一样", async () => {
    const repos = atlas.findRepos([root]);
    const report = await atlas.checkDocs(repos);
    expect(report.repos).toBe(5);
    expect(atlas.renderDocsText(report).split("\n")[0]).toContain("个仓库里没有结构文档");
    const snapshot = (await atlas.scanDeps(repos))!;
    expect(await atlas.checkDocs(repos, { snapshot })).toEqual(report);
    const got = await atlas.computeImpact(repos, "app-core/api/types.ts", { snapshot });
    if (typeof got === "string") throw new Error(got);
    expect(got.snapshot).toBe(snapshot);
    expect(atlas.renderImpactSvg(got.impact)).toContain('data-repo="plugin-hub"');
  });
});
