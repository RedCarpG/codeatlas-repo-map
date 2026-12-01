// 出的包真能用（设计 §9）：编好、`npm pack` 出 tgz，在临时文件夹里装上，
// (a) 当库 import 调一个导出的函数，(b) `npx codeatlas repos <临时仓库>`。
// 慢（编译 + 打包 + 装包，十几秒），单放一个文件。会重新生成本仓库的 dist/（不进 git）。

import { execFileSync, type ExecFileSyncOptions } from "node:child_process";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cleanup, json, repo, tempRoot } from "./deps/fixture.ts";

const ROOT = resolve(import.meta.dirname, "..");
const VERSION = (JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { version: string }).version;

/** 跑 npm / npx：Windows 上它们是 .cmd，得经过 shell（参数都是固定的或临时文件夹，引号包好）。 */
function npm(bin: "npm" | "npx", args: string[], cwd: string): string {
  const opts: ExecFileSyncOptions = { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, npm_config_audit: "false", npm_config_fund: "false", npm_config_update_notifier: "false" } };
  if (process.platform === "win32") return execFileSync(`${bin}.cmd`, args.map((a) => `"${a}"`), { ...opts, shell: true }) as string;
  return execFileSync(bin, args, opts) as string;
}

describe("出包：装上 tgz 能 import、能跑命令", { timeout: 30_000 }, () => {
  let app = "";
  let repos = "";
  beforeAll(() => {
    const out = tempRoot();
    npm("npm", ["run", "build"], ROOT);
    npm("npm", ["pack", "--pack-destination", out], ROOT);
    const tgz = readdirSync(out).find((f) => f.endsWith(".tgz"))!;
    expect(tgz).toBe(`codeatlas-${VERSION}.tgz`);

    app = tempRoot();
    writeFileSync(join(app, "package.json"), json({ name: "some-app", version: "1.0.0", private: true, type: "module" }));
    npm("npm", ["install", "--no-save", "--ignore-scripts", "--offline", join(out, tgz)], app);

    repos = tempRoot();
    repo(repos, "app-core", { "package.json": json({ name: "app-core" }) });
    repo(repos, "plugin-a", { "package.json": json({ name: "plugin-a", dependencies: { "app-core": "^1.0.0" } }) });
  }, 30_000);
  afterAll(cleanup);

  it("包里只有编好的 JS 和类型，没有 .ts 源码和测试", () => {
    const files = readdirSync(join(app, "node_modules", "codeatlas"), { recursive: true }).map((f) => String(f).replace(/\\/g, "/"));
    expect(files).toContain("dist/index.js");
    expect(files).toContain("dist/index.d.ts");
    expect(files).toContain("dist/cli.js");
    expect(files).toContain("dist/commands/repos.js");
    expect(files.filter((f) => f.endsWith(".ts") && !f.endsWith(".d.ts"))).toEqual([]);
    expect(files.some((f) => f.startsWith("test/") || f.startsWith("src/"))).toBe(false);
  });

  it("(a) 当库 import，调导出的函数", () => {
    const code = `import("codeatlas").then(async (m) => { const r = m.findRepos([process.argv[1]]); const s = await m.scanDeps(r); console.log(JSON.stringify({ names: r.map((x) => x.name).sort(), edges: s.edges.length })); })`;
    const out = execFileSync(process.execPath, ["-e", code, repos], { cwd: app, encoding: "utf8" });
    const got = JSON.parse(out) as { names: string[]; edges: number };
    expect(got.names).toEqual(["app-core", "plugin-a"]);
    expect(got.edges).toBeGreaterThan(0);
  });

  it("(b) npx codeatlas repos <文件夹>：编好的命令行能找到 commands/*.js", () => {
    const out = npm("npx", ["--no-install", "codeatlas", "repos", repos], app);
    expect(out).toContain("app-core");
    expect(out).toContain("plugin-a");
    expect(npm("npx", ["--no-install", "codeatlas", "help"], app)).toContain("impact");
  });
});
