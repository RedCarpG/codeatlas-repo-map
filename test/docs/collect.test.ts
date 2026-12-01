// docs：对着临时的真仓库核对结构文档。仓库名、owner、内容都是假的；有 CRLF 的、中文的文档。

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { collectDocs } from "../../src/docs/collect.ts";
import type { DocFinding, DocsReport } from "../../src/docs/check.ts";
import { scan } from "../../src/deps/scan.ts";
import { renderDocsText } from "../../src/render/docs-text.ts";
import { findRepos, type RepoDir } from "../../src/workspace.ts";
import { cleanup, commit, git, repo, tempRoot } from "../deps/fixture.ts";

const json = (o: unknown) => JSON.stringify(o, null, 2) + "\n";

let root = "";
let dirs: RepoDir[] = [];
let report: DocsReport;

beforeAll(async () => {
  root = tempRoot();
  const core = repo(
    root,
    "app-core",
    {
      "package.json": json({ name: "app-core", version: "2.3.0" }),
      "src/main.ts": "export {};\n",
      "src/api/types.ts": "export interface Host {}\n",
      "api/types.ts": "export {};\n",
      // 中文文档、CRLF：一处路径过时（src/old.ts），一处版本号过时（shared-kit 1.0.0），文件夹写法对的不报。
      "docs/system-map.md": [
        "# 结构图",
        "",
        "入口在 `src/main.ts`，旧的入口 `src/old.ts` 已经删了。",
        "接口类型在 `src/api/` 和 [类型](../src/api/types.ts)，没有的文件夹 `src/gone/`。",
        "用到 shared-kit 1.0.0 的工具函数。",
        "设计见 `docs/设计.md`。",
        "旧位置 `lib/main.ts:12`。",
        "",
      ].join("\r\n"),
      "docs/设计.md": "设计\n",
      // 按小节写相对路径的代码地图：只有 src/gone.ts、插件接口、API 那三处是真过时的。
      "sidecar/src/shared/util.ts": "export {};\n",
      "sidecar/src/server.ts": "export {};\n",
      "plugins/a/src/repos/logic.ts": "export {};\n",
      "plugins/b/src/repos/logic.ts": "export {};\n",
      "src/plugin-api.ts": 'export const PLUGIN_API = "1.50";\n',
      ".gitignore": "config/local.json\n",
      ".codeatlas.json": json({ versions: { 插件接口: { file: "src/plugin-api.ts", pattern: 'PLUGIN_API = "([\\d.]+)"' }, PLUGIN_API: { file: "src/plugin-api.ts", pattern: 'PLUGIN_API = "([\\d.]+)"' } } }),
      "docs/code-map.md": [
        "# 代码地图",
        "## sidecar",
        "- `src/shared/` 共用的；入口 `src/server.ts`",
        "## 插件",
        "- 每个插件的 `src/repos/logic.ts`；旧的 `src/gone.ts`",
        "- 用 shared-kit 的 `lib/index.js`；本机配置 `config/local.json`",
        "- 插件接口 1.40；插件接口 PLUGIN_API 1.40；插件接口 1.50 是对的",
        "- 对外 API 2.0（副本记的是 2.1）",
        "",
      ].join("\n"),
    },
    { remote: "https://github.com/acme/app-core" },
  );
  git(core, "tag", "v2.3.0");
  repo(
    root,
    "shared-kit",
    {
      "package.json": json({ name: "shared-kit", version: "1.3.0" }),
      "lib/index.js": "module.exports = {};\n",
    },
    { remote: "https://github.com/acme/shared-kit" },
  );
  // plugin-a：钉 shared-kit 的 v1.2.0、复制了 app-core 的 api/（记 api 2.1）；文档里拼错了仓库名、写了钉的版本（不报）和旧版本（报）。
  const coreHead = git(core, "rev-parse", "HEAD").trim();
  repo(
    root,
    "plugin-a",
    {
      "package.json": json({ name: "plugin-a", version: "0.1.0", dependencies: { "shared-kit": "github:acme/shared-kit#v1.2.0", "left-pad": "^1.0.0" } }),
      "vendor/api/SOURCE.json": json({ repo: "app-core", path: "api", commit: coreHead, api: "2.1" }),
      "vendor/api/types.ts": "export {};\n",
      "src/index.ts": "export {};\n",
      "ARCHITECTURE.md": [
        "# Architecture",
        "",
        "- Uses `shared-kit` v1.2.0 (pinned) and app-core（2.1）through `vendor/api/`.",
        "- Host: app-cor, see github.com/acme/app-cor and [core](../app-core/src/main.ts).",
        "- Broken: [missing](../app-core/src/nope.ts), app-core 1.9.0, `src/indx.ts`.",
        "- Not paths: `feature/docs-check`, `owner/repo`, `--detail`, `left-pad`, `npm test`.",
        "",
        "```",
        "src/index.ts     entry",
        "src/missing.ts   gone",
        "```",
        "",
        "```json",
        '{ "file": "src/also-missing.ts" }',
        "```",
        "",
      ].join("\n"),
    },
    { remote: "https://github.com/acme/plugin-a" },
  );
  // game-b：.codeatlas.json 换了文档列表；文档里没提到 shared-kit（图里少了一条 dep）。
  repo(
    root,
    "game-b",
    {
      "package.json": json({ name: "game-b", dependencies: { "shared-kit": "github:acme/shared-kit#v1.3.0" } }),
      ".codeatlas.json": json({ docs: ["notes/map.md", "notes/none.md"] }),
      "notes/map.md": "game-b 自己画的图：只有 `src/game.ts`。\n",
      "src/game.ts": "export {};\n",
      "ARCHITECTURE.md": "这份不看（列表换了）：`src/zzz.ts`\n",
    },
    { remote: "https://github.com/acme/game-b" },
  );
  // 集成分支上没有的改动不算：工作树里加了 src/old.ts 但没提交。
  commit(core, {}, "noop");
  dirs = findRepos([root]);
  report = await collectDocs(dirs);
}, 60_000);
afterAll(cleanup);

const rows = (fs: DocFinding[]) => fs.map((f) => [f.kind, `${f.repo}/${f.file}${f.line ? `:${f.line}` : ""}`, f.written, f.expected]);

describe("对着假的工作区跑 docs", () => {
  it("找文档：默认列表里存在的；.codeatlas.json 的 docs 换列表，列了没有的说一声", () => {
    expect(report.docs).toEqual([
      { repo: "app-core", file: "docs/system-map.md" },
      { repo: "app-core", file: "docs/code-map.md" },
      { repo: "game-b", file: "notes/map.md" },
      { repo: "plugin-a", file: "ARCHITECTURE.md" },
    ]);
    expect(report.notes).toEqual(["game-b/.codeatlas.json 的 docs 里列了 notes/none.md，集成分支上没有"]);
  });

  it("路径不存在（中文、CRLF 的文档也行）：文件和文件夹；对的、链接到别的仓库对的不报", () => {
    expect(rows(report.findings.filter((f) => f.kind === "path"))).toEqual([
      ["path", "app-core/docs/code-map.md:5", "src/gone.ts", "找不到"],
      ["path", "app-core/docs/system-map.md:3", "src/old.ts", "找不到"],
      ["path", "app-core/docs/system-map.md:4", "src/gone/", "找不到"],
      ["path", "app-core/docs/system-map.md:7", "lib/main.ts:12", "src/main.ts"],
      ["path", "plugin-a/ARCHITECTURE.md:5", "src/indx.ts", "找不到"],
      ["path", "plugin-a/ARCHITECTURE.md:5", "../app-core/src/nope.ts", "找不到"],
      ["path", "plugin-a/ARCHITECTURE.md:10", "src/missing.ts", "找不到"],
    ]);
  });

  it("仓库名对不上：红，复用「名字差不多」；同一行同一个名字只报一次", () => {
    expect(rows(report.findings.filter((f) => f.kind === "name"))).toEqual([["name", "plugin-a/ARCHITECTURE.md:4", "acme/app-cor", "acme/app-core"]]);
    expect(report.findings.filter((f) => f.kind === "name").every((f) => f.level === "red")).toBe(true);
  });

  it("版本号过时：黄，写清现在是多少；钉的标签、副本记的版本不报", () => {
    expect(rows(report.findings.filter((f) => f.kind === "version"))).toEqual([
      ["version", "app-core/docs/code-map.md:7", "插件接口 1.40", "插件接口 1.50"],
      ["version", "app-core/docs/code-map.md:7", "插件接口 PLUGIN_API 1.40", "插件接口 1.50"],
      ["version", "app-core/docs/code-map.md:8", "API 2.0", "API 2.1"],
      ["version", "app-core/docs/system-map.md:5", "shared-kit 1.0.0", "shared-kit 1.3.0"],
      ["version", "plugin-a/ARCHITECTURE.md:5", "app-core 1.9.0", "app-core 2.3.0"],
    ]);
  });

  it("按小节写的相对路径、别的仓库里的、不进 git 的：不算过时，--detail 里列出来", () => {
    expect(report.resolved.map((x) => [x.file, x.written, x.how, x.matches.join(" ")])).toEqual([
      ["docs/code-map.md", "src/shared/", "suffix", "sidecar/src/shared/"],
      ["docs/code-map.md", "src/server.ts", "suffix", "sidecar/src/server.ts"],
      ["docs/code-map.md", "src/repos/logic.ts", "suffix", "plugins/a/src/repos/logic.ts plugins/b/src/repos/logic.ts"],
      ["docs/code-map.md", "lib/index.js", "other-repo", "shared-kit/lib/index.js"],
      ["docs/code-map.md", "config/local.json", "ignored", "app-core/config/local.json"],
    ]);
    const d = renderDocsText(report, { detail: true });
    expect(d).toContain("app-core/docs/code-map.md:6  config/local.json  不进 git 的文件");
    // 默认输出里这份代码地图只剩真过时的那几条
    expect(renderDocsText(report).split("\n").filter((l) => l.includes("code-map.md"))).toEqual([
      "app-core/docs/code-map.md:5  src/gone.ts  → 找不到",
      "app-core/docs/code-map.md:7  插件接口 1.40  → 插件接口 1.50",
      "app-core/docs/code-map.md:7  插件接口 PLUGIN_API 1.40  → 插件接口 1.50",
      "app-core/docs/code-map.md:8  API 2.0  → API 2.1",
    ]);
  });

  it("图里少了：灰，只列两边文档都没提到的强关系", () => {
    expect(report.findings.filter((f) => f.kind === "relation").map((f) => f.text)).toEqual(["图里少了：game-b 用 shared-kit（dep）"]);
    expect(report.findings.find((f) => f.kind === "relation")!.edge).toEqual({ from: "shared-kit", to: "game-b", kinds: ["dep"] });
  });

  it("文字：一行结论，一处一行；灰的只在 --detail", () => {
    const t = renderDocsText(report).trimEnd().split("\n");
    expect(t[0]).toBe("4 份文档，13 处过时（1 处仓库名对不上）");
    expect(t).toContain("app-core/docs/system-map.md:3  src/old.ts  → 找不到");
    expect(t).toContain("plugin-a/ARCHITECTURE.md:4  acme/app-cor  → acme/app-core");
    expect(t).toHaveLength(14);
    expect(t.join("\n")).not.toContain("图里少了");
    const d = renderDocsText(report, { detail: true });
    expect(d).toContain("  game-b 用 shared-kit（dep）  game-b/notes/map.md");
    expect(d).toContain("    黄：集成分支上没有 src/old.ts");
  });

  it("给了快照结果一样；结果里不带本机路径", async () => {
    const snapshot = await scan(dirs);
    expect(await collectDocs(dirs, { snapshot })).toEqual(report);
    // 只写了 docs 的 .codeatlas.json，deps 不说「没有 rules」。
    expect(snapshot.notes.filter((n) => n.includes(".codeatlas.json"))).toEqual([]);
    expect(JSON.stringify(report)).not.toContain(root);
  });
});
