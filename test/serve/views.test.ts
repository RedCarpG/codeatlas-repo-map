// 网页要的 JSON 怎么整理（纯函数），和 SVG 的 ids 选项：开了只多 data-* 属性，不开输出和以前一样。
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { scan } from "../../src/deps/scan.ts";
import type { Snapshot } from "../../src/deps/types.ts";
import type { Impact } from "../../src/impact/compute.ts";
import { renderSvg } from "../../src/render/deps-svg.ts";
import { renderImpactSvg } from "../../src/render/impact-svg.ts";
import { buildLanes } from "../../src/render/lanes-layout.ts";
import { renderLanesSvg } from "../../src/render/lanes-svg.ts";
import { depsView, statusView, summarize } from "../../src/serve/views.ts";
import type { StatusReport } from "../../src/status/types.ts";
import { findRepos } from "../../src/workspace.ts";
import { cleanup, tempRoot } from "../deps/fixture.ts";
import { buildWorkspace } from "../deps/workspace.ts";
import { wellFormed } from "../render/xml.ts";

const strip = (svg: string) => svg.replace(/ data-(?:repo|branch|from|to|kind)="[^"]*"/g, "");
const svg = { light: "", dark: "" };

let snap: Snapshot;
beforeAll(async () => {
  const root = tempRoot();
  buildWorkspace(root);
  snap = await scan(findRepos([root]));
}, 60_000);
afterAll(cleanup);

describe("summarize", () => {
  it("都没有就是「都正常」；灰的不算", () => {
    expect(summarize([])).toEqual({ todo: 0, red: 0, yellow: 0, line: "都正常" });
    expect(summarize(["gray"])).toMatchObject({ todo: 0, line: "都正常" });
    expect(summarize(["red", "yellow", "yellow"])).toEqual({ todo: 3, red: 1, yellow: 2, line: "3 件要处理" });
    expect(summarize(["yellow"], "处要管").line).toBe("1 处要管");
  });
});

describe("statusView", () => {
  const report: StatusReport = {
    generatedAt: "2026-12-01T00:00:00Z",
    headline: "",
    counts: { repos: 2, ok: 1, red: 1, yellow: 1 },
    actions: [
      { repo: "app-core", level: "red", where: "DEV", short: "分叉了 ↑1 ↓2", text: "和远端分叉了", fix: "git pull --rebase" },
      { repo: "app-core", level: "yellow", where: ".worktrees/x", short: "提交 3 处", text: "没提交 3 处" },
    ],
    repos: [
      { name: "app-core", integration: "DEV", remote: null, fetchedAt: null, ok: false, line: "", issues: [], branches: [{ name: "DEV" } as never], worktrees: [] },
      { name: "shared-kit", integration: "main", remote: null, fetchedAt: null, ok: true, line: "main 和远端一样", issues: [], branches: [], worktrees: [] },
    ],
    notes: ["说明一"],
    prNote: "PR 没查",
  };
  it("一件一行；where 是分支名时带上 branch（图上高亮那条泳道）；正常的单独放", () => {
    const v = statusView(report, svg);
    expect(v.summary).toMatchObject({ todo: 2, red: 1, yellow: 1 });
    expect(v.items[0]).toMatchObject({ repo: "app-core", branch: "DEV", fix: "git pull --rebase" });
    expect(v.items[1]!.branch).toBeUndefined();
    expect(v.items[1]!.fix).toBeUndefined();
    expect(v.ok).toEqual([{ name: "shared-kit", line: "main 和远端一样" }]);
    expect(v.notes).toEqual(["说明一", "PR 没查"]);
  });
});

describe("depsView", () => {
  it("红在前；每条带要高亮的仓库；没事的仓库单独列", () => {
    const v = depsView(snap, svg);
    expect(v.items.length).toBe(v.summary.todo);
    const ranks = v.items.map((i) => (i.level === "red" ? 0 : 1));
    expect(ranks).toEqual([...ranks].sort());
    for (const i of v.items) {
      expect(i.repos.every((r) => snap.repos.some((x) => x.name === r))).toBe(true);
      expect(i.short).not.toContain("；");
    }
    const names = snap.repos.map((r) => r.name);
    expect([...v.ok, ...v.items.flatMap((i) => i.repos)].every((n) => names.includes(n))).toBe(true);
    expect(v.ok.every((n) => !v.items.some((i) => i.repos.includes(n)))).toBe(true);
  });
});

describe("SVG 的 ids 选项", () => {
  it("全景图：不开时没有 data-*；开了只多属性", () => {
    const plain = renderSvg(snap);
    expect(plain).not.toContain("data-");
    const ids = renderSvg(snap, { ids: true });
    expect(ids).toContain(`data-repo="app-core"`);
    expect(ids).toMatch(/data-from="[^"]+" data-to="[^"]+"/);
    expect(strip(ids)).toBe(plain);
    expect(wellFormed(ids)).toBeUndefined();
  });

  it("影响小图", () => {
    const impact: Impact = {
      target: { type: "file", repo: "app-core", path: "api/types.ts" },
      label: "app-core/api/types.ts",
      hits: [{ repo: "tool-<x>", relations: ["用到"], files: [], level: "yellow", details: [] }],
    };
    const plain = renderImpactSvg(impact, { theme: "dark" });
    const ids = renderImpactSvg(impact, { theme: "dark", ids: true });
    expect(plain).not.toContain("data-");
    expect(ids).toContain(`data-repo="tool-&lt;x&gt;"`);
    expect(strip(ids)).toBe(plain);
  });

  it("泳道图：仓库块带 data-repo，泳道和主干带 data-branch", () => {
    const m = buildLanes({
      name: "app-core",
      integration: { name: "DEV", sha: "t2", level: "ok", tags: [] },
      branches: [{ name: "fix/<c>", sha: "f1", level: "red", tags: ["↑1"] }],
      commits: [
        { sha: "t1", parents: [], time: 1000 },
        { sha: "t2", parents: ["t1"], time: 2000 },
        { sha: "f1", parents: ["t1"], time: 3000 },
      ],
      shallow: false,
      trunkTotal: null,
    });
    const plain = renderLanesSvg([m]);
    const ids = renderLanesSvg([m], { ids: true });
    expect(plain).not.toContain("data-");
    expect(ids).toContain(`data-repo="app-core"`);
    expect(ids).toContain(`data-branch="fix/&lt;c&gt;"`);
    expect(ids).toContain(`data-branch="DEV"`);
    expect(strip(ids)).toBe(plain);
    expect(wellFormed(ids)).toBeUndefined();
  });
});
