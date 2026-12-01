// 在线演示的站点：造假仓库、录数据、拷页面；录下的 JSON 里不能有临时文件夹的路径。
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { buildSite, hidePaths, IMPACT_QUERIES } from "../scripts/demo/build.ts";

const out = mkdtempSync(join(tmpdir(), "codeatlas-site-"));
afterAll(() => rmSync(out, { recursive: true, force: true }));

describe("演示站点", () => {
  it("hidePaths 把正反斜杠、JSON 转义的路径都换成 ~/projects", () => {
    const p = "C:\\Temp\\demo\\projects";
    const text = JSON.stringify({ a: `${p}\\app-core`, b: "C:/Temp/demo/projects/x" });
    expect(hidePaths(text, [p])).not.toContain("Temp");
  });

  it("录好页面要的几份 JSON，页面加了提示和 demo-api.js，没有临时路径", async () => {
    const { files } = await buildSite(out);
    expect(files.sort()).toEqual(["api/deps.json", "api/folders.json", "api/impact.json", "api/meta.json", "api/status.json"]);
    const status = JSON.parse(readFileSync(join(out, "api/status.json"), "utf8"));
    const deps = JSON.parse(readFileSync(join(out, "api/deps.json"), "utf8"));
    const impact = JSON.parse(readFileSync(join(out, "api/impact.json"), "utf8"));
    // 现状、依赖红黄都有；影响面录的查询都在
    expect(status.summary.red).toBeGreaterThan(0);
    expect(status.summary.yellow).toBeGreaterThan(0);
    expect(deps.summary.red).toBeGreaterThan(0);
    expect(deps.summary.yellow).toBeGreaterThan(0);
    expect(Object.keys(impact)).toEqual(IMPACT_QUERIES);
    expect(impact["host.ts"].ok.items.length).toBeGreaterThan(0);
    const html = readFileSync(join(out, "index.html"), "utf8");
    expect(html.indexOf("demo-api.js")).toBeLessThan(html.indexOf('src="app.js"'));
    expect(html).toContain("演示：仓库都是假的");
    expect(existsSync(join(out, "demo-api.js"))).toBe(true);
    for (const f of files) {
      const text = readFileSync(join(out, f), "utf8");
      expect(text).not.toContain("codeatlas-demo-");
      expect(text).not.toContain(tmpdir());
    }
  }, 120_000);
});
