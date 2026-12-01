import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { focus, hasLocalPaths, scan } from "../../src/deps/scan.ts";
import type { Edge, Snapshot } from "../../src/deps/types.ts";
import { findRepos } from "../../src/workspace.ts";
import { collectImpact } from "../../src/impact/collect.ts";
import { cleanup, commit, git, json, repo, tempRoot } from "./fixture.ts";
import { buildWorkspace, type Workspace } from "./workspace.ts";

let ws: Workspace;
let snap: Snapshot;

beforeAll(async () => {
  ws = buildWorkspace(tempRoot());
  snap = await scan(findRepos([ws.root]), { now: new Date("2026-12-01T10:00:00Z") });
}, 60_000);
afterAll(cleanup);

const find = (kind: string, from: string, to: string, what?: string): Edge | undefined =>
  snap.edges.find((e) => e.kind === kind && e.from === from && e.to === to && (what === undefined || e.what.includes(what)));

describe("扫一套假的工作区", () => {
  it("仓库和集成分支：有 DEV 用 DEV，没有用 origin/HEAD；远端不带账号", () => {
    const by = Object.fromEntries(snap.repos.map((r) => [r.name, r]));
    expect(Object.keys(by).sort()).toEqual(["app-core", "game-a", "plugin-dist", "plugin-hub", "shared-kit"]);
    expect(by["app-core"]!.branch).toBe("DEV");
    expect(by["game-a"]!.branch).toBe("origin/main");
    expect(by["shared-kit"]!.branch).toBe("main");
    expect(by["app-core"]!.remote).toBe("github.com/acme/app-core");
    expect(by["plugin-hub"]!.rules).toBe(true);
    expect(snap.scannedAt).toBe("2026-12-01T10:00:00Z");
  });

  it("只看集成分支：当前分支上的提交、工作树里没提交的改动都不算", () => {
    expect(find("dep", "plugin-dist", "game-a")).toBeUndefined();
    expect(find("dep", "plugin-hub", "app-core")).toBeUndefined();
    expect(find("link", "game-a", "app-core")).toBeUndefined();
  });

  it("dep：github 简写落后最新标签是黄，带怎么修", () => {
    const e = find("dep", "shared-kit", "plugin-hub", "shared-kit#v1.2.0")!;
    expect(e.evidence).toEqual([{ repo: "plugin-hub", file: "package.json", line: 8 }]);
    expect(e.drift).toMatchObject({ level: "yellow", text: "用的 v1.2.0，shared-kit 最新是 v1.3.0" });
    expect(e.drift!.fix).toContain("#v1.3.0");
  });

  it("dep：最新标签不黄；requirements 里的（CRLF）也认；-e 路径；workspaces 里按包名对上的", () => {
    expect(find("dep", "shared-kit", "game-a", "#v1.3.0")!.drift).toBeUndefined();
    const py = find("dep", "shared-kit", "game-a", "shared_kit#v1.2.0")!;
    expect(py.evidence[0]).toEqual({ repo: "game-a", file: "requirements.txt", line: 2 });
    expect(py.drift?.level).toBe("yellow");
    expect(find("dep", "plugin-hub", "game-a", "plugin-hub")!.evidence[0]!.line).toBe(3);
    expect(find("dep", "app-core", "plugin-hub", "app-core@^2.0.0")!.evidence[0]!.file).toBe("plugins/a/package.json");
  });

  it("dep：node_modules 里的不看", () => {
    expect(snap.edges.some((e) => e.what.includes("v0.1.0"))).toBe(false);
  });

  it("dep：写的是改名前的旧名字（按包名认出来）：连上边，另报红；标签落后照样黄", () => {
    const e = find("dep", "shared-kit", "plugin-dist")!;
    expect(e.what).toBe("shared-kit#v1.2.0");
    expect(e.drift?.level).toBe("yellow");
    const red = snap.issues.find((i) => i.kind === "dep" && i.level === "red")!;
    expect(red.text).toContain("旧名字 acme/old-kit");
    expect(red.text).toContain("acme/shared-kit");
    expect(red.fix).toContain("改成 acme/shared-kit");
    expect(red.evidence[0]).toMatchObject({ repo: "plugin-dist", file: "package.json" });
  });

  it("copy：SOURCE.json 没写来源仓库，靠提交认出来源；来源后来改过、版本落后两个小版本是红；有同步脚本就让跑它", () => {
    const e = find("copy", "app-core", "plugin-hub", "api/")!;
    expect(e.drift!.level).toBe("red");
    expect(e.drift!.text).toContain("来源 1.46，这边 1.44");
    // 来源之后改了 api/types.ts 和 api/version.json；副本里只有 types.ts，version.json 的改动不算
    expect(e.drift!.text).toContain("1 个文件改过（1 个提交）");
    expect(e.drift!.fix).toBe("跑 npm run sync-api（在 plugin-hub）");
    expect(e.drift!.label).toBe("1.44→1.46");
    // 没写 path：按文件名猜，正好和副本同名
    expect(e.files).toEqual({ from: "api", to: "api", guessed: true });
    expect(e.evidence[0]).toMatchObject({ repo: "plugin-hub", file: "api/SOURCE.json" });
  });

  it("path：Windows 写法和 CRLF 的配置指到别的仓库；不存在的是红；.env.example 也看", () => {
    const ok = find("path", "app-core", "plugin-hub", "sidecar")!;
    expect(ok.drift).toBeUndefined();
    expect(ok.evidence[0]).toEqual({ repo: "plugin-hub", file: "config/dev.json", line: 2 });
    expect(find("path", "app-core", "plugin-hub", "gone")!.drift!.level).toBe("red");
    expect(find("path", "plugin-hub", "plugin-dist", "plugins")!.evidence[0]!.file).toBe(".env.example");
  });

  it("link：github 链接、Markdown 里提到仓库名（中文路径）；点开头的文件夹不看", () => {
    expect(find("link", "plugin-hub", "app-core")!.evidence[0]).toEqual({ repo: "app-core", file: "README.md", line: 3 });
    expect(find("link", "plugin-dist", "app-core")!.evidence[0]!.file).toBe("文档/说明.md");
    expect(snap.issues.some((i) => i.text.includes("ghost-repo"))).toBe(false);
  });

  it("link：同 owner 下名字差一点是红（改名、拼错），没扫到的是灰", () => {
    const red = snap.issues.find((i) => i.kind === "link" && i.level === "red")!;
    expect(red.text).toContain("acme/app-cor");
    expect(red.text).toContain("app-core");
    expect(snap.issues.find((i) => i.kind === "link" && i.level === "gray")!.text).toContain("acme/elsewhere");
  });

  it(".codeatlas.json paths：读不进 git 的本机文件；第二个指到不存在的地方是红，不带本机路径", () => {
    const load = find("load", "plugin-hub", "app-core")!;
    expect(load.what).toBe("第 1 个：dist");
    expect(load.evidence[0]).toEqual({ repo: "app-core", file: "config/local.json", line: 3 });
    const missing = snap.issues.find((i) => i.kind === "load")!;
    expect(missing.level).toBe("red");
    expect(missing.text).toBe("第 2 个：…/missing-plugins/dist 不存在");
  });

  it(".codeatlas.json provides + refs：发布列表连到声明插件的仓库；版本旧是灰；没人声明的是黄", () => {
    const pub = find("publish", "plugin-hub", "plugin-dist", "plugin-a")!;
    expect(pub.drift).toMatchObject({ level: "gray" });
    expect(pub.evidence.map((e) => e.file)).toEqual(["index.json", "plugins/a/plugin.json"]);
    expect(snap.issues.find((i) => i.kind === "publish")).toMatchObject({ level: "yellow" });
  });

  it(".codeatlas.json usage：按插件文件夹分组收集标识符", () => {
    expect(snap.uses).toEqual({ "plugin-hub/plugins/a": ["tools", "windows"], "plugin-hub/plugins/b": ["windows"] });
  });

  it("pair：注释说和另一个仓库的文件保持同步 → 连成一对；隔了 45 天、内容差得多是黄，照新的改旧的", () => {
    const e = find("pair", "app-core", "plugin-hub")!;
    expect(e.what).toBe("src/schema.ts ↔ src/schema.ts");
    expect(e.files).toEqual({ from: "src/schema.ts", to: "src/schema.ts" });
    expect(e.evidence).toEqual([{ repo: "plugin-hub", file: "src/schema.ts", line: 1 }]);
    expect(e.drift).toMatchObject({ level: "yellow", fix: "改 plugin-hub/src/schema.ts：照 app-core/src/schema.ts", label: "差 45 天" });
    expect(e.drift!.text).toContain("内容只有 0% 的行一样");
  });

  it("port：app-core 监听 8765，plugin-hub 连它 → 一条边，不标颜色；文档里写的 localhost 不算", () => {
    const ports = snap.edges.filter((e) => e.kind === "port");
    expect(ports).toEqual([
      {
        kind: "port",
        from: "app-core",
        to: "plugin-hub",
        what: ":8765",
        evidence: [
          { repo: "plugin-hub", file: "plugins/b/src/net.ts", line: 1 },
          { repo: "app-core", file: "sidecar/server.js", line: 1 },
        ],
      },
    ]);
  });

  it("快照不带本机绝对路径", () => {
    expect(hasLocalPaths(snap, [ws.root])).toBe(false);
    expect(JSON.stringify(snap)).not.toMatch(/codeatlas-deps-/);
  });

  it("--focus 只留一个仓库的上下游一层", () => {
    const f = focus(snap, "Shared-Kit")!;
    expect(f.repos.map((r) => r.name).sort()).toEqual(["game-a", "plugin-dist", "plugin-hub", "shared-kit"]);
    expect(f.edges.every((e) => e.from === "shared-kit" || e.to === "shared-kit")).toBe(true);
    expect(focus(snap, "nope")).toBeUndefined();
  });
});

describe("边角", () => {
  it(".codeatlas.json 写明的成对文件：连上；同时改的、内容一样的不黄；写错的路径是黄", async () => {
    const root = tempRoot();
    repo(root, "app-core", { "src/a.ts": "export const A = 1;\n" });
    repo(root, "plugin-a", {
      "lib/a.ts": "export const A = 1;\n",
      ".codeatlas.json": json({ rules: [{ type: "pair", file: "lib/a.ts", with: "app-core/src/a.ts" }, { type: "pair", file: "lib/a.ts", with: "app-core/src/gone.ts" }] }),
    });
    const s = await scan(findRepos([root]));
    expect(s.edges).toEqual([
      { kind: "pair", from: "app-core", to: "plugin-a", what: "src/a.ts ↔ lib/a.ts", files: { from: "src/a.ts", to: "lib/a.ts" }, evidence: [{ repo: "plugin-a", file: ".codeatlas.json", line: 6 }] },
    ]);
    expect(s.issues).toMatchObject([{ kind: "pair", level: "yellow", text: "写明成对的 app-core/src/gone.ts 不存在" }]);
  });

  it("文档里说「和 X 一样」：只连关系，不比内容、不报黄；代码注释说的代码文件照样比", async () => {
    const root = tempRoot();
    repo(root, "app-core", {
      "docs/guide.md": "# 用法\n\n先装好。\n然后跑起来。\n最后看结果。\n",
      "src/b.ts": "export const B = 1;\nexport const C = 2;\n",
    });
    repo(root, "plugin-a", {
      "docs/guide.md": "# 插件用法\n\n格式和 app-core/docs/guide.md 一样。\n别的都不同。\n",
      "docs/notes.md": "lib/b.ts 和 app-core/src/b.ts 一样\n",
      "lib/b.ts": "export const X = 9;\n",
    });
    const s = await scan(findRepos([root]));
    const doc = s.edges.find((e) => e.kind === "pair" && e.what.includes("guide.md"));
    expect(doc).toMatchObject({ from: "app-core", to: "plugin-a", files: { from: "docs/guide.md", to: "docs/guide.md" } });
    expect(doc!.drift).toBeUndefined();
    // 文档里说两个代码文件一样：也只连，不比。
    const viaDoc = s.edges.find((e) => e.kind === "pair" && e.what.includes("b.ts"));
    expect(viaDoc).toBeDefined();
    expect(viaDoc!.drift).toBeUndefined();

    const root2 = tempRoot();
    repo(root2, "app-core", { "src/b.ts": "export const B = 1;\nexport const C = 2;\n" });
    repo(root2, "plugin-a", { "lib/b.ts": "// 和 app-core/src/b.ts 一样\nexport const X = 9;\n" });
    const s2 = await scan(findRepos([root2]));
    expect(s2.edges.find((e) => e.kind === "pair")!.drift).toMatchObject({ level: "yellow" });
  });

  it("copy 没写 path、副本文件夹和来源不同名：按文件名认出来源，报「之后又改过」，impact 两边都列出另一边", async () => {
    const root = tempRoot();
    const core = repo(root, "app-core", {
      "src/contracts/host.ts": "export interface Host { a: 1 }\n",
      "src/contracts/events.ts": "export type Ev = 1;\n",
      "src/contracts/index.ts": "export * from './host';\n",
      "src/index.ts": "export {};\n",
    }, { remote: "https://github.com/acme/app-core.git" });
    const at = git(core, "rev-parse", "HEAD").trim();
    commit(core, { "src/contracts/host.ts": "export interface Host { a: 1; b: 2 }\n" });
    repo(root, "plugin-a", {
      "vendor/core-api/SOURCE.json": json({ repo: "acme/app-core", commit: at }),
      "vendor/core-api/host.ts": "export interface Host { a: 1 }\n",
      "vendor/core-api/events.ts": "export type Ev = 1;\n",
      "vendor/core-api/index.ts": "export * from './host';\n",
    });
    const { impact, snapshot } = (await collectImpact(findRepos([root]), "app-core/src/contracts/host.ts")) as Exclude<Awaited<ReturnType<typeof collectImpact>>, string>;
    const e = snapshot.edges.find((x) => x.kind === "copy")!;
    expect(e).toMatchObject({ from: "app-core", to: "plugin-a", files: { from: "src/contracts", to: "vendor/core-api", guessed: true } });
    expect(e.drift).toMatchObject({ level: "yellow" });
    expect(e.drift!.text).toContain("src/contracts（按文件名猜的）");
    expect(snapshot.notes.some((n) => n.includes("按文件名猜的") && n.includes("app-core/src/contracts/"))).toBe(true);
    expect(impact.hits.map((h) => [h.repo, h.relations, h.files])).toEqual([["plugin-a", ["副本"], ["vendor/core-api/host.ts"]]]);

    // 只给文件名：两个 host.ts，优先当它是来源；改副本也能看到来源
    const byName = await collectImpact(findRepos([root]), "host.ts");
    expect(typeof byName === "string" ? byName : byName.impact.label).toBe("app-core/src/contracts/host.ts");
    const fromCopy = await collectImpact(findRepos([root]), "plugin-a/vendor/core-api/host.ts");
    if (typeof fromCopy === "string") throw new Error(fromCopy);
    expect(fromCopy.impact.source).toBe("app-core/src/contracts/host.ts");
    expect(fromCopy.impact.hits.map((h) => [h.repo, h.files])).toEqual([["app-core", ["src/contracts/host.ts"]]]);
  });

  it("注释里提到的成对文件那边没有：说一声，不连", async () => {
    const root = tempRoot();
    repo(root, "app-core", { "src/a.ts": "1\n" });
    repo(root, "plugin-a", { "lib/a.ts": "// 和 app-core/src/nope.ts 一样\n" });
    const s = await scan(findRepos([root]));
    expect(s.edges).toEqual([]);
    expect(s.notes).toContain("plugin-a/lib/a.ts:1 说和 app-core/src/nope.ts 成对，那边没有这个文件");
  });

  it("空仓库、浅克隆找不到复制时的提交：说一声，不炸", async () => {
    const root = tempRoot();
    repo(root, "lib-x", { "a.txt": "1\n" }, { remote: "https://github.com/acme/lib-x.git" });
    repo(root, "user-y", { "vendor/SOURCE.json": json({ repo: "lib-x", commit: "0123456789abcdef0123456789abcdef01234567" }) });
    const empty = `${root}/empty-z`;
    git(root, "init", "-q", "empty-z");
    expect(empty).toBeTruthy();
    const s = await scan(findRepos([root]));
    expect(s.notes.some((n) => n.includes("empty-z"))).toBe(true);
    expect(s.notes.some((n) => n.includes("找不到") && n.includes("0123456"))).toBe(true);
    expect(s.edges.find((e) => e.kind === "copy")?.drift).toBeUndefined();
  });

  it("SOURCE.json 只有提交、扫到的仓库里都没有这个提交：说一声可能是浅克隆，不连边", async () => {
    const root = tempRoot();
    repo(root, "lib-x", { "a.txt": "1\n" });
    repo(root, "user-y", { "vendor/SOURCE.json": json({ commit: "fedcba9876543210fedcba9876543210fedcba98", api: "1.0" }) });
    const s = await scan(findRepos([root]));
    expect(s.edges).toEqual([]);
    expect(s.notes.some((n) => n.includes("fedcba9") && n.includes("可能是浅克隆"))).toBe(true);
  });

  it("没有 origin/HEAD 时用 origin/main（浅克隆常见），不用当前的临时分支", async () => {
    const root = tempRoot();
    repo(root, "kit", { "package.json": json({ name: "kit" }) }, { branch: "main" });
    const tool = repo(root, "tool", { "package.json": json({ name: "tool" }) }, { branch: "main", remote: "https://github.com/acme/tool.git" });
    git(tool, "update-ref", "refs/remotes/origin/main", "main");
    git(tool, "checkout", "-q", "-b", "tmp/try");
    commit(tool, { "package.json": json({ name: "tool", dependencies: { kit: "file:../kit" } }) });
    git(tool, "branch", "-q", "-D", "main");
    const s = await scan(findRepos([root]));
    expect(s.repos.find((r) => r.name === "tool")!.branch).toBe("origin/main");
    expect(s.edges).toEqual([]);
    expect(s.notes.some((n) => n.startsWith("tool："))).toBe(false);
  });

  it("依赖的仓库本地没标签：说一句比不了，不联网", async () => {
    const root = tempRoot();
    repo(root, "kit", { "package.json": json({ name: "kit" }) }, { remote: "https://github.com/acme/kit.git" });
    repo(root, "app", { "package.json": json({ name: "app", dependencies: { kit: "github:acme/kit#v1.0.0" } }) });
    const s = await scan(findRepos([root]));
    expect(s.edges[0]?.drift).toBeUndefined();
    expect(s.notes).toContain("kit 本地没标签，比不了 app 用的 kit#v1.0.0 是不是最新");
  });

  it("没有远端时按文件夹名对 git 依赖；分离 HEAD 也能扫", async () => {
    const root = tempRoot();
    const kit = repo(root, "kit", { "package.json": json({ name: "kit" }) }, { branch: "main" });
    git(kit, "tag", "v2.0.0");
    const app = repo(root, "app", { "package.json": json({ name: "app", dependencies: { kit: "github:someone/kit#v1.0.0" } }) }, { branch: "work" });
    commit(app, { "x.txt": "x" });
    git(app, "checkout", "-q", "--detach", "HEAD~1");
    const s = await scan(findRepos([root]));
    // kit 只有本地 main、没有远端：认 main，不算「用的当前分支」。
    expect(s.repos.find((r) => r.name === "kit")!.branch).toBe("main");
    expect(s.notes.some((n) => n.startsWith("kit："))).toBe(false);
    expect(s.repos.find((r) => r.name === "app")!.branch).toBe("HEAD");
    expect(s.notes.some((n) => n.startsWith("app：") && n.includes("用的是当前的 HEAD"))).toBe(true);
    expect(s.edges).toHaveLength(1);
    expect(s.edges[0]).toMatchObject({ kind: "dep", from: "kit", to: "app", drift: { level: "yellow" } });
  });
});
