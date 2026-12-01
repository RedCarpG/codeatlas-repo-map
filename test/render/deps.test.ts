import { describe, expect, it } from "vitest";
import { focus } from "../../src/deps/scan.ts";
import { renderDepsSvg } from "../../src/index.ts";
import type { Snapshot } from "../../src/deps/types.ts";
import { layout, rankNodes, renderSvg } from "../../src/render/deps-svg.ts";
import { headline, renderFocus, renderText } from "../../src/render/deps-text.ts";
import { wellFormed } from "./xml.ts";

const snap: Snapshot = {
  scannedAt: "2026-12-01T10:00:00Z",
  repos: [
    { name: "app-core", branch: "DEV", head: "aaa1111" },
    { name: "plugin-a", branch: "DEV", head: "bbb2222" },
    { name: "shared-kit", branch: "origin/main", head: "ccc3333" },
    { name: "game-<b>&\"c\"", branch: "main", head: "ddd4444" },
    { name: "lonely", branch: "main", head: "eee5555" },
  ],
  edges: [
    { kind: "dep", from: "shared-kit", to: "plugin-a", what: "shared-kit#v1.2.0", evidence: [{ repo: "plugin-a", file: "package.json", line: 8 }], drift: { level: "yellow", text: "用的 v1.2.0，shared-kit 最新是 v1.3.0", fix: "改成 #v1.3.0", label: "v1.2.0→v1.3.0" } },
    { kind: "copy", from: "app-core", to: "plugin-a", what: "api/", evidence: [{ repo: "plugin-a", file: "api/SOURCE.json", line: 3 }], drift: { level: "red", text: "来源 1.46，这边 1.44", fix: "在 plugin-a 跑 npm run sync-api" } },
    { kind: "load", from: "plugin-a", to: "app-core", what: "第 1 个：dist", evidence: [{ repo: "app-core", file: "config/local.json", line: 3 }] },
    { kind: "dep", from: "shared-kit", to: "game-<b>&\"c\"", what: "shared-kit#v1.3.0", evidence: [{ repo: "game-<b>&\"c\"", file: "package.json", line: 4 }] },
    { kind: "link", from: "lonely", to: "app-core", what: "链接、提到", evidence: [{ repo: "app-core", file: "README.md", line: 1 }] },
  ],
  issues: [{ kind: "path", level: "red", text: "../gone 指的地方不存在（…/x/gone）", fix: "改 app-core 的 a.json 第 2 行的路径", evidence: [{ repo: "app-core", file: "a.json", line: 2 }] }],
  uses: { "plugin-a": ["tools", "windows"] },
  notes: ["shared-kit 在本地没有标签（浅克隆？）"],
};

describe("文字：默认", () => {
  it("一行结论 + 红黄每条一行，下一行是怎么修；没有出处、谁用我、互相提到、顺带说一声", () => {
    const t = renderText(snap).trimEnd().split("\n");
    expect(t).toEqual([
      "5 个仓库，4 条依赖关系；2 处要管（红）、1 处留意（黄）",
      "红  plugin-a 用 app-core（copy api/）：来源 1.46，这边 1.44",
      "    在 plugin-a 跑 npm run sync-api",
      "红  path：../gone 指的地方不存在（…/x/gone）",
      "    改 app-core 的 a.json 第 2 行的路径",
      "黄  plugin-a 用 shared-kit（dep shared-kit#v1.2.0）：用的 v1.2.0，shared-kit 最新是 v1.3.0",
      "    改成 #v1.3.0",
    ]);
  });

  it("没有红黄就只有一行", () => {
    const quiet: Snapshot = { ...snap, edges: [snap.edges[2]!, snap.edges[4]!], issues: [] };
    expect(renderText(quiet)).toBe("5 个仓库，1 条依赖关系，没有要管的\n");
  });

  it("说明只放第一句（；前面），完整的在 --detail", () => {
    const long: Snapshot = { ...snap, edges: [{ ...snap.edges[1]!, drift: { level: "red", text: "来源 1.46，这边 1.44；app-core 在 abc1234 之后又改过 api（2 个提交）", fix: "跑 npm run sync-api（在 plugin-a）" } }], issues: [] };
    expect(renderText(long)).not.toContain("2 个提交");
    expect(renderText(long, { detail: true })).toContain("2 个提交");
  });

  it("成对的写成「a/x ↔ b/y」", () => {
    const pair: Snapshot = {
      ...snap,
      edges: [{ kind: "pair", from: "app-core", to: "plugin-a", what: "src/a.ts ↔ lib/a.ts", files: { from: "src/a.ts", to: "lib/a.ts" }, evidence: [{ repo: "plugin-a", file: "lib/a.ts", line: 1 }], drift: { level: "yellow", text: "两边最后一次修改差 30 天", fix: "改 plugin-a/lib/a.ts：照 app-core/src/a.ts", label: "差 30 天" } }],
      issues: [],
    };
    expect(renderText(pair).split("\n")[1]).toBe("黄  app-core/src/a.ts ↔ plugin-a/lib/a.ts：两边最后一次修改差 30 天");
  });

  it("--focus 默认：结论、红黄、上游下游各一行", () => {
    const t = renderFocus(focus(snap, "plugin-a")!, "plugin-a").trimEnd().split("\n");
    expect(t[0]).toBe("plugin-a：用了 2 个仓库，被 1 个仓库用；2 处红黄");
    expect(t).toContain("上游：shared-kit（dep shared-kit#v1.2.0）；app-core（copy api/）");
    expect(t).toContain("下游：app-core（load 第 1 个：dist）");
    expect(t.join("\n")).not.toContain("plugin-a/package.json:8");
  });
});

describe("文字：--detail", () => {
  it("第一行是结论（带互相提到、最要紧）；红在黄前面，每条带出处和怎么修；然后按仓库", () => {
    const t = renderText(snap, { detail: true }).split("\n");
    expect(t[0]).toBe("5 个仓库，4 条依赖关系（另有 1 对互相提到）；2 处要管（红）、1 处留意（黄）。最要紧：plugin-a 用 app-core（copy api/）：来源 1.46，这边 1.44");
    const reds = t.findIndex((l) => l.startsWith("红"));
    const yellow = t.findIndex((l) => l.startsWith("黄"));
    expect(reds).toBe(2);
    expect(yellow).toBeGreaterThan(reds);
    expect(t[reds + 1]).toBe("    出处：plugin-a/api/SOURCE.json:3");
    expect(t[reds + 2]).toBe("    怎么修：在 plugin-a 跑 npm run sync-api");
    const core = t.indexOf("app-core  （DEV @ aaa1111）");
    expect(core).toBeGreaterThan(yellow);
    expect(t[core + 1]).toBe("  谁用我：plugin-a（copy api/）");
    // 「谁用我 / 我用谁」只列强关系；链接、提到单独列，不分方向
    expect(t[core + 2]).toBe("  我用谁：plugin-a（load 第 1 个：dist）");
    expect(t).toContain("没有依赖关系的：lonely");
    const m = t.indexOf("互相提到（链接、文档里写了名字，不分方向）：");
    expect(t[m + 1]).toBe("  app-core、lonely（1 处）");
    expect(t).toContain("顺带说一声：");
    expect(t.some((l) => l.includes("plugin-a 用到 2 个：tools、windows"))).toBe(true);
  });

  it("没事就说没事", () => {
    const quiet: Snapshot = { ...snap, edges: [snap.edges[2]!], issues: [] };
    expect(headline(quiet)).toBe("5 个仓库，1 条依赖关系，没有要管的");
    expect(renderText(quiet, { detail: true })).toContain("没有依赖关系的：shared-kit、game-<b>&\"c\"、lonely");
  });

  it("指向没扫到的仓库按目标合成一行，带次数，最多列 5 个", () => {
    const ev = (n: number) => Array.from({ length: n }, (_, i) => ({ repo: "app-core", file: "README.md", line: i + 1 }));
    const issues = ["a", "b", "c", "d", "e", "f", "b"].map((x, i) => ({ kind: "link", level: "gray" as const, text: `指向没扫到的仓库 acme/${x}`, fix: "", target: `acme/${x}`, evidence: ev(i === 2 ? 4 : 1) }));
    const t = renderText({ ...snap, issues }, { detail: true });
    const lines = t.split("\n").filter((l) => l.includes("没扫到"));
    expect(lines).toEqual(["  · 指向没扫到的仓库：acme/c（4 处）、acme/b（2 处）、acme/a（1 处）、acme/d（1 处）、acme/e（1 处） 等 6 个"]);
    expect(renderText({ ...snap, issues })).not.toContain("没扫到");
  });

  it("--focus --detail：上游下游各列出处", () => {
    const t = renderFocus(focus(snap, "plugin-a")!, "plugin-a", { detail: true });
    expect(t.split("\n")[0]).toBe("plugin-a：用了 2 个仓库，被 1 个仓库用；2 处红黄");
    expect(t).not.toContain("../gone");
    expect(t).toContain("我用谁（上游）：\n  shared-kit  dep shared-kit#v1.2.0  [黄]\n      plugin-a/package.json:8\n  app-core  copy api/  [红]");
    expect(t).toContain("谁用我（下游）：\n  app-core  load 第 1 个：dist");
  });
});

describe("SVG", () => {
  it("是良构的 XML，名字转义了；有每个仓库、图例、标题", () => {
    const svg = renderSvg(snap);
    expect(wellFormed(svg)).toBeUndefined();
    expect(svg.startsWith("<svg xmlns=\"http://www.w3.org/2000/svg\"")).toBe(true);
    expect(svg).toContain("game-&lt;b&gt;&amp;&quot;c&quot;");
    for (const n of ["app-core", "plugin-a", "shared-kit", "lonely"]) expect(svg).toContain(`>${n}</text>`);
    // 图例一行、只有短词；不写句子
    expect(svg).toContain(">依赖</text>");
    expect(svg).toContain(">load</text>");
    expect(svg).not.toContain("图例");
    expect(svg).not.toContain("悬停");
    expect(svg).not.toMatch(/最要紧|没有要管的|。/);
    // 标题只有数字
    expect(svg).toContain("5 个仓库 · 2 红 · 1 黄");
    // 有问题的边标极短的标注；没有标注的是「!」
    expect(svg).toContain(">v1.2.0→v1.3.0</text>");
    expect(svg).toContain(">!</text>");
    // 默认不画 link
    expect(svg).not.toContain('stroke-opacity="0.35"');
    expect(svg).not.toContain(">提到</text>");
    // 有问题的边用红黄
    expect(svg).toContain('stroke="#e5534b"');
    expect(svg).toContain('stroke="#d4a72c"');
  });

  it("--links 才画 link：两个仓库之间一条、很淡、没有箭头", () => {
    const both = { ...snap, edges: [...snap.edges, { kind: "link", from: "app-core", to: "lonely", what: "链接、提到", evidence: [{ repo: "lonely", file: "a.md", line: 1 }] }] };
    const svg = renderSvg(both, { links: true });
    expect(wellFormed(svg)).toBeUndefined();
    const linkPaths = svg.split("\n").filter((l) => l.includes('stroke-opacity="0.35"'));
    expect(linkPaths).toHaveLength(1);
    expect(linkPaths[0]).toContain("app-core、lonely 互相提到（2 处）");
    expect(linkPaths[0]).toContain('stroke-opacity="0.35"');
    expect(linkPaths[0]).not.toContain("marker-end");
  });

  it("深色主题换背景；两种都良构", () => {
    const dark = renderSvg(snap, { theme: "dark" });
    expect(wellFormed(dark)).toBeUndefined();
    expect(dark).toContain('fill="#0d1117"');
    expect(renderSvg(snap)).toContain('fill="#ffffff"');
  });

  it("被依赖的在上层；有环时按边多的方向断开；没关系的在最下面", () => {
    const layer = rankNodes(snap.repos.map((r) => r.name), snap.edges);
    expect(layer.get("shared-kit")).toBe(0);
    expect(layer.get("app-core")).toBe(0);
    expect(layer.get("plugin-a")).toBe(1);
    // plugin-a 和 app-core 互相用（copy ↔ load）：一条对一条，按名字稳定地断开，不出错
    const cyc = rankNodes(["x", "y"], [
      { kind: "dep", from: "x", to: "y", what: "", evidence: [] },
      { kind: "copy", from: "x", to: "y", what: "", evidence: [] },
      { kind: "load", from: "y", to: "x", what: "", evidence: [] },
    ]);
    expect(cyc.get("x")).toBe(0);
    expect(cyc.get("y")).toBe(1);
    expect(layer.get("lonely")!).toBeGreaterThan(layer.get("plugin-a")!);
  });

  it("跨两层以上的边在中间层留通道，不穿过节点", () => {
    const edges = [
      { kind: "dep", from: "a", to: "b", what: "", evidence: [] },
      { kind: "dep", from: "b", to: "c", what: "", evidence: [] },
      { kind: "dep", from: "a", to: "c", what: "", evidence: [] },
    ];
    const { nodes, bends } = layout(["a", "b", "c"], edges);
    const b = nodes.find((n) => n.name === "b")!;
    const pts = bends.get("a\0c")!;
    expect(pts).toHaveLength(1);
    expect(pts[0]!.x < b.x || pts[0]!.x > b.x + b.w).toBe(true);
  });

  it("成对的边不带箭头；标注不互相压着", () => {
    const e = (to: string, label: string) => ({ kind: "dep", from: "shared-kit", to, what: "x", evidence: [], drift: { level: "yellow" as const, text: "t", fix: "f", label } });
    const many: Snapshot = {
      ...snap,
      edges: [
        e("plugin-a", "v1.2.0→v1.3.0"),
        e("app-core", "v1.1.0→v1.3.0"),
        e("lonely", "v1.0.0→v1.3.0"),
        { kind: "pair", from: "app-core", to: "plugin-a", what: "a ↔ b", files: { from: "a", to: "b" }, evidence: [] },
      ],
      issues: [],
    };
    const svg = renderSvg(many);
    expect(wellFormed(svg)).toBeUndefined();
    const pairPath = svg.split("\n").find((l) => l.includes('stroke-dasharray="1 4"') && l.includes("<path"))!;
    expect(pairPath).not.toContain("marker-end");
    const pills = [...svg.matchAll(/<rect x="([\d.-]+)" y="([\d.-]+)" width="(\d+)" height="18"/g)].map((m) => ({ x: +m[1]!, y: +m[2]!, w: +m[3]!, h: 18 }));
    expect(pills).toHaveLength(3);
    for (let i = 0; i < pills.length; i++)
      for (let j = i + 1; j < pills.length; j++) {
        const [a, b] = [pills[i]!, pills[j]!];
        expect(a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h).toBe(false);
      }
  });

  it("空快照也能画", () => {
    const svg = renderSvg({ ...snap, repos: [], edges: [], issues: [] });
    expect(wellFormed(svg)).toBeUndefined();
  });

  it("库接口 renderDepsSvg：每个仓库节点默认带 data-repo，别的不变", () => {
    const svg = renderDepsSvg(snap);
    for (const r of snap.repos) expect(svg).toContain(`<g data-repo="${r.name.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")}"><title>`);
    expect(svg.match(/data-repo=/g)).toHaveLength(snap.repos.length);
    expect(svg).not.toMatch(/data-(?:from|to|kind)=/);
    expect(svg.replace(/ data-repo="[^"]*"/g, "")).toBe(renderSvg(snap));
    expect(wellFormed(svg)).toBeUndefined();
  });
});
