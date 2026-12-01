import { describe, expect, it } from "vitest";
import type { Snapshot } from "../../src/deps/types.ts";
import { computeImpact, identMatches, resolveTarget, testCommand } from "../../src/impact/compute.ts";

const snap: Snapshot = {
  scannedAt: "2026-12-01T10:00:00Z",
  repos: ["app-core", "plugin-a", "plugin-b", "shared-kit", "tool-x"].map((name) => ({ name, branch: "DEV", head: "abc1234" })),
  edges: [
    { kind: "copy", from: "app-core", to: "plugin-a", what: "vendor/api/", files: { from: "api", to: "vendor/api" }, evidence: [{ repo: "plugin-a", file: "vendor/api/SOURCE.json", line: 2 }], drift: { level: "red", text: "t", fix: "f" } },
    { kind: "pair", from: "app-core", to: "plugin-b", what: "api/types.ts ↔ src/types.ts", files: { from: "api/types.ts", to: "src/types.ts" }, evidence: [{ repo: "plugin-b", file: "src/types.ts", line: 1 }] },
    { kind: "dep", from: "shared-kit", to: "plugin-a", what: "shared-kit#v1.0.0", evidence: [{ repo: "plugin-a", file: "package.json", line: 5 }] },
    { kind: "path", from: "app-core", to: "tool-x", what: "sidecar", files: { from: "sidecar" }, evidence: [{ repo: "tool-x", file: "config.json", line: 2 }] },
    { kind: "port", from: "app-core", to: "tool-x", what: ":8765", evidence: [{ repo: "tool-x", file: "a.ts", line: 1 }, { repo: "app-core", file: "server.js", line: 4 }] },
    { kind: "link", from: "app-core", to: "shared-kit", what: "链接、提到", evidence: [{ repo: "shared-kit", file: "README.md", line: 1 }] },
  ],
  issues: [],
  uses: { "plugin-a/plugins/x": ["api:windows", "tools"], "plugin-b": ["windows"] },
  notes: [],
};

const files = [
  { name: "app-core", files: ["api/types.ts", "api/index.ts", "sidecar/run.py", "server.js", "README.md"] },
  { name: "plugin-a", files: ["vendor/api/types.ts", "vendor/api/SOURCE.json", "package.json"] },
  { name: "plugin-b", files: ["src/types.ts"] },
  { name: "shared-kit", files: ["index.ts"] },
  { name: "tool-x", files: ["config.json", "a.ts"] },
];

describe("认输入", () => {
  it("仓库/路径、只写仓库名、Windows 写法", () => {
    expect(resolveTarget("app-core/api/types.ts", files, snap)).toEqual({ type: "file", repo: "app-core", path: "api/types.ts" });
    expect(resolveTarget("App-Core\\api", files, snap)).toEqual({ type: "file", repo: "app-core", path: "api", dir: true });
    expect(resolveTarget("shared-kit", files, snap)).toEqual({ type: "repo", repo: "shared-kit" });
    expect(resolveTarget("app-core/nope.ts", files, snap)).toBe("app-core 的集成分支上没有 nope.ts");
  });

  it("只给文件名：唯一就用它；重名时优先当它是来源那一边；认不出才列出来", () => {
    expect(resolveTarget("run.py", files, snap)).toEqual({ type: "file", repo: "app-core", path: "sidecar/run.py" });
    expect(resolveTarget("api/index.ts", files, snap)).toEqual({ type: "file", repo: "app-core", path: "api/index.ts" });
    // types.ts：app-core 的、plugin-a 的副本、plugin-b 碰巧同名的 → app-core 那个是副本的来源，用它
    expect(resolveTarget("types.ts", files, snap)).toEqual({ type: "file", repo: "app-core", path: "api/types.ts" });
    // 两个都不是副本、也都不是来源：列出来挑
    expect(resolveTarget("index.ts", files, snap)).toBe("有 2 个叫 index.ts 的文件，写成「仓库/路径」挑一个：app-core/api/index.ts、shared-kit/index.ts");
    expect(resolveTarget("api/types.ts", files, snap)).toEqual({ type: "file", repo: "app-core", path: "api/types.ts" });
  });

  it("都不是文件 → usage 收集到的名字（带不带 kind 前缀都认）", () => {
    expect(resolveTarget("windows", files, snap)).toEqual({ type: "ident", ident: "windows", matches: ["api:windows", "windows"] });
    expect(resolveTarget("api:windows", files, snap)).toEqual({ type: "ident", ident: "api:windows", matches: ["api:windows"] });
    expect(resolveTarget("nothing", files, snap)).toMatch(/^没找到 nothing/);
    expect(identMatches("a:b:c", "c")).toBe(false);
  });
});

describe("算影响", () => {
  it("文件：副本（带副本那边的路径、已经落后的标红）、成对、按路径和出处用到的；link 不算", () => {
    const i = computeImpact(snap, { type: "file", repo: "app-core", path: "api/types.ts" });
    expect(i.label).toBe("app-core/api/types.ts");
    expect(i.hits.map((h) => [h.repo, h.relations, h.files, h.level])).toEqual([
      ["plugin-a", ["副本"], ["vendor/api/types.ts"], "red"],
      ["plugin-b", ["成对"], ["src/types.ts"], undefined],
    ]);
    expect(i.hits[0]!.details).toEqual([{ relation: "副本", what: "vendor/api/types.ts", evidence: [{ repo: "plugin-a", file: "vendor/api/SOURCE.json", line: 2 }] }]);

    const side = computeImpact(snap, { type: "file", repo: "app-core", path: "sidecar/run.py" });
    expect(side.hits.map((h) => [h.repo, h.relations])).toEqual([["tool-x", ["用到"]]]);
    const port = computeImpact(snap, { type: "file", repo: "app-core", path: "server.js" });
    expect(port.hits.map((h) => [h.repo, h.details[0]!.what])).toEqual([["tool-x", "port :8765"]]);
    expect(computeImpact(snap, { type: "file", repo: "app-core", path: "README.md" }).hits).toEqual([]);
  });

  it("改的是副本：指出源头，来源那边和同一个来源的别的副本都列出来", () => {
    const i = computeImpact(snap, { type: "file", repo: "plugin-a", path: "vendor/api/types.ts" });
    expect(i.source).toBe("app-core/api/types.ts");
    expect(i.hits.map((h) => [h.repo, h.relations, h.files])).toEqual([["app-core", ["副本"], ["api/types.ts"]]]);
    expect(i.hits[0]!.details[0]!.what).toBe("api/types.ts（来源）");

    const two: Snapshot = {
      ...snap,
      edges: [...snap.edges, { kind: "copy", from: "app-core", to: "tool-x", what: "lib/api/", files: { from: "api", to: "lib/api", guessed: true }, evidence: [{ repo: "tool-x", file: "lib/api/SOURCE.json", line: 1 }] }],
    };
    const j = computeImpact(two, { type: "file", repo: "plugin-a", path: "vendor/api/types.ts" });
    expect(j.hits.map((h) => [h.repo, h.files])).toEqual([
      ["app-core", ["api/types.ts"]],
      ["tool-x", ["lib/api/types.ts"]],
    ]);
  });

  it("成对的另一边也能反过来查", () => {
    const i = computeImpact(snap, { type: "file", repo: "plugin-b", path: "src/types.ts" });
    expect(i.hits.map((h) => [h.repo, h.relations, h.files])).toEqual([["app-core", ["成对"], ["api/types.ts"]]]);
  });

  it("仓库：所有用它的（依赖整个仓库）", () => {
    expect(computeImpact(snap, { type: "repo", repo: "shared-kit" }).hits.map((h) => [h.repo, h.relations])).toEqual([["plugin-a", ["用到"]]]);
    expect(computeImpact(snap, { type: "repo", repo: "app-core" }).hits.map((h) => [h.repo, h.relations])).toEqual([
      ["plugin-a", ["副本"]],
      ["plugin-b", ["成对"]],
      ["tool-x", ["用到"]],
    ]);
  });

  it("名字：用到它的分组所在的仓库，带每一处", () => {
    const i = computeImpact(snap, { type: "ident", ident: "windows", matches: ["api:windows", "windows"] }, [
      { repo: "plugin-a", file: "plugins/x/src/a.ts", line: 3 },
      { repo: "plugin-b", file: "src/b.ts", line: 7 },
    ]);
    expect(i.hits.map((h) => [h.repo, h.files])).toEqual([
      ["plugin-a", ["plugins/x/src/a.ts"]],
      ["plugin-b", ["src/b.ts"]],
    ]);
    expect(i.hits[0]!.details[0]!.what).toBe("plugins/x 用 windows");
  });
});

describe("测试命令（只认通用约定）", () => {
  it("vitest + 知道文件 → vitest related；有 test 脚本 → npm test；都没有 → 这个仓库的测试", () => {
    const vit = JSON.stringify({ scripts: { test: "vitest run" }, devDependencies: { vitest: "^5" } });
    expect(testCommand(vit, ["src/a.ts", "中文 目录/b.ts"])).toBe('npx vitest related --run src/a.ts "中文 目录/b.ts"');
    expect(testCommand(vit, [])).toBe("npm test");
    expect(testCommand(JSON.stringify({ scripts: { test: "node --test" } }), ["a.ts"])).toBe("npm test");
    expect(testCommand(JSON.stringify({ devDependencies: { vitest: "^5" } }), [])).toBe("npx vitest run");
    expect(testCommand(undefined, ["a.ts"], true)).toBe("npx vitest related --run a.ts");
    expect(testCommand(JSON.stringify({ scripts: { test: 'echo "Error: no test specified" && exit 1' } }), [])).toBe("这个仓库的测试");
    expect(testCommand(undefined, [])).toBe("这个仓库的测试");
  });
});
