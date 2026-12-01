import { describe, expect, it } from "vitest";
import type { Impact } from "../../src/impact/compute.ts";
import { renderImpactSvg as renderImpactSvgLib } from "../../src/index.ts";
import { renderImpactSvg } from "../../src/render/impact-svg.ts";
import { cols, renderImpactText } from "../../src/render/impact-text.ts";
import { wellFormed } from "./xml.ts";

const impact: Impact = {
  target: { type: "file", repo: "app-core", path: "api/types.ts" },
  label: "app-core/api/types.ts",
  hits: [
    { repo: "plugin-a", relations: ["副本"], files: ["vendor/api/types.ts"], level: "red", test: "npx vitest related --run vendor/api/types.ts", details: [{ relation: "副本", what: "vendor/api/types.ts", evidence: [{ repo: "plugin-a", file: "vendor/api/SOURCE.json", line: 2 }] }] },
    { repo: "插件-b", relations: ["成对", "用到"], files: [], test: "npm test", details: [{ relation: "成对", what: "src/types.ts", evidence: [{ repo: "插件-b", file: "src/types.ts", line: 1 }] }, { relation: "用到", what: "dep app-core", evidence: [] }] },
    { repo: "tool-<x>", relations: ["用到"], files: [], test: "这个仓库的测试", details: [{ relation: "用到", what: "port :8765", evidence: [] }] },
  ],
};

describe("impact 文字", () => {
  it("第一行结论，一仓库一行（名字、关系、测试命令，对齐）；默认没有出处", () => {
    expect(renderImpactText(impact)).toBe(
      [
        "改 app-core/api/types.ts 会碰到 3 个仓库",
        "  plugin-a  副本（红）  npx vitest related --run vendor/api/types.ts",
        "  插件-b    成对、用到  npm test",
        "  tool-<x>  用到        这个仓库的测试",
        "",
      ].join("\n"),
    );
  });

  it("--detail 列每一处出处", () => {
    const t = renderImpactText(impact, { detail: true });
    expect(t).toContain("      副本 vendor/api/types.ts  ← plugin-a/vendor/api/SOURCE.json:2");
    expect(t).toContain("      用到 port :8765\n");
  });

  it("没碰到别的仓库就一行；改副本时提示改源头", () => {
    expect(renderImpactText({ ...impact, hits: [] })).toBe("改 app-core/api/types.ts 不会碰到别的仓库\n");
    expect(renderImpactText({ ...impact, hits: [], source: "app-core/x.ts" })).toContain("  改源头：app-core/x.ts（这里是副本）");
  });

  it("中文按两列算", () => {
    expect(cols("插件-b")).toBe(6);
  });
});

describe("impact 小图", () => {
  it("良构；中间是被改的，一圈是受影响的；线上只有关系词；图例一行", () => {
    for (const theme of ["light", "dark"] as const) {
      const svg = renderImpactSvg(impact, { theme });
      expect(wellFormed(svg)).toBeUndefined();
      expect(svg).toContain(">app-core</text>");
      expect(svg).toContain(">types.ts</text>");
      expect(svg).toContain(">tool-&lt;x&gt;</text>");
      expect(svg).toContain(">成对·用到</text>");
      // 看得见的字里没有命令、句子（悬停的 title 里可以有）
      expect(svg.replace(/<title>[^<]*<\/title>/g, "")).not.toMatch(/npx|npm test|。/);
    }
  });

  it("没有受影响的、或是一个名字时也能画", () => {
    expect(wellFormed(renderImpactSvg({ ...impact, hits: [] }))).toBeUndefined();
    const svg = renderImpactSvg({ target: { type: "ident", ident: "windows", matches: ["windows"] }, label: "windows", hits: impact.hits.slice(0, 1) });
    expect(wellFormed(svg)).toBeUndefined();
    expect(svg).toContain(">windows</text>");
  });

  it("库接口 renderImpactSvg：受影响仓库的框默认带 data-repo，别的不变", () => {
    const svg = renderImpactSvgLib(impact);
    expect(svg.match(/data-repo=/g)).toHaveLength(impact.hits.length);
    expect(svg).toContain(`<g data-repo="tool-&lt;x&gt;"><title>`);
    expect(svg.replace(/ data-repo="[^"]*"/g, "")).toBe(renderImpactSvg(impact));
    expect(wellFormed(svg)).toBeUndefined();
  });
});
