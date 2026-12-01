// 在线演示用的假仓库：在一个临时文件夹里用 git 造 9 个假仓库，状态覆盖网页能展示的各种情况。
// 名字、owner、内容都是假的；作者和时间固定，每次造出来一样（提交号也一样）。
// 远端是同一个临时文件夹里的 bare 仓库；仓库里的远端地址写成 https://github.com/example/<名字>.git（不联网）。
//
// 直接跑：node scripts/demo/repos.ts [文件夹]   → 在那里（不给就新建临时文件夹）造好，打印 projects 文件夹的路径。

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** 录数据时当作「现在」的时间；提交时间、文件修改时间都按它往前推。 */
export const DEMO_NOW = Date.parse("2026-11-30T09:00:00Z");

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export interface DemoRepos {
  /** 放仓库的文件夹（扫它）。 */
  projects: string;
  /** 放 bare 远端的文件夹。 */
  remotes: string;
}

export function buildDemoRepos(base: string): DemoRepos {
  const projects = join(base, "projects");
  const remotes = join(base, "remotes");
  mkdirSync(projects, { recursive: true });
  mkdirSync(remotes, { recursive: true });
  const gitconfig = join(base, "gitconfig");
  writeFileSync(gitconfig, "");
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: "Demo",
    GIT_AUTHOR_EMAIL: "demo@example.invalid",
    GIT_COMMITTER_NAME: "Demo",
    GIT_COMMITTER_EMAIL: "demo@example.invalid",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: gitconfig,
  };
  const iso = (ms: number) => new Date(ms).toISOString();
  const git = (cwd: string, args: string[], at?: number) =>
    execFileSync("git", args, { cwd, encoding: "utf8", env: at == null ? env : { ...env, GIT_AUTHOR_DATE: iso(at), GIT_COMMITTER_DATE: iso(at) } });

  const write = (dir: string, files: Record<string, string>) => {
    for (const [p, content] of Object.entries(files)) {
      const full = join(dir, ...p.split("/"));
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, content);
    }
  };
  /** 提交；daysAgo 是距 DEMO_NOW 几天（可以带小数）。 */
  const commit = (dir: string, daysAgo: number, msg: string, files: Record<string, string> = {}) => {
    write(dir, files);
    git(dir, ["add", "-A"]);
    git(dir, ["commit", "-q", "--allow-empty", "-m", msg], DEMO_NOW - daysAgo * DAY);
  };
  const repo = (name: string, branch: string, daysAgo: number, files: Record<string, string>) => {
    const dir = join(projects, name);
    mkdirSync(dir, { recursive: true });
    git(dir, ["init", "-q", "-b", branch]);
    git(dir, ["config", "core.autocrlf", "false"]);
    commit(dir, daysAgo, "init", files);
    return dir;
  };
  const tag = (dir: string, t: string) => git(dir, ["tag", t]);

  /** 建 bare 远端、推上去，origin 写成 github 地址，远端分支按 bare 里的样子拉回来。 */
  const publish = (dir: string, name: string) => {
    const bare = join(remotes, `${name}.git`);
    execFileSync("git", ["init", "-q", "--bare", bare], { env });
    git(dir, ["push", "-q", bare, "refs/heads/*:refs/heads/*", "refs/tags/*:refs/tags/*"]);
    git(dir, ["remote", "add", "origin", `https://github.com/example/${name}.git`]);
    sync(dir, name);
    const head = git(dir, ["symbolic-ref", "--short", "HEAD"]).trim();
    git(dir, ["symbolic-ref", "refs/remotes/origin/HEAD", `refs/remotes/origin/${head}`]);
    for (const b of git(dir, ["for-each-ref", "--format=%(refname:short)", "refs/heads"]).split("\n").filter(Boolean)) track(dir, b);
  };
  /** 推一个分支到 bare，再拉回远端分支（不改本地分支）。 */
  const push = (dir: string, name: string, branch: string) => {
    git(dir, ["push", "-q", join(remotes, `${name}.git`), `refs/heads/${branch}:refs/heads/${branch}`]);
    sync(dir, name);
  };
  const sync = (dir: string, name: string) => {
    git(dir, ["fetch", "-q", "--prune", "--tags", join(remotes, `${name}.git`), "+refs/heads/*:refs/remotes/origin/*"]);
    // 上次拉取是 10 分钟前（FETCH_HEAD 的修改时间）。
    const t = (DEMO_NOW - 10 * MIN) / 1000;
    utimesSync(join(dir, ".git", "FETCH_HEAD"), t, t);
  };
  const track = (dir: string, branch: string) => {
    git(dir, ["config", `branch.${branch}.remote`, "origin"]);
    git(dir, ["config", `branch.${branch}.merge`, `refs/heads/${branch}`]);
  };
  const deleteRemote = (dir: string, name: string, branch: string) => {
    git(dir, ["push", "-q", join(remotes, `${name}.git`), "--delete", branch]);
    sync(dir, name);
  };
  /** 工作树里的文件改成 minutesAgo 分钟前动过（index 也一样）。 */
  const touch = (dir: string, minutesAgo: number, paths: string[]) => {
    const t = (DEMO_NOW - minutesAgo * MIN) / 1000;
    for (const p of [...paths, ".git/index"]) utimesSync(join(dir, ...p.split("/")), t, t);
  };
  const json = (o: unknown) => JSON.stringify(o, null, 2) + "\n";

  // ---------- shared-kit：被大家依赖的小库，两个版本标签，最新 v1.3.0。一切正常。 ----------
  const kit = repo("shared-kit", "main", 120, {
    "package.json": json({ name: "shared-kit", version: "1.2.0", scripts: { test: "vitest run" }, devDependencies: { vitest: "^5.0.0" } }),
    "src/index.ts": "export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));\n",
  });
  tag(kit, "v1.2.0");
  commit(kit, 40, "feat: add debounce", {
    "package.json": json({ name: "shared-kit", version: "1.3.0", scripts: { test: "vitest run" }, devDependencies: { vitest: "^5.0.0" } }),
    "src/debounce.ts": "export function debounce(fn: () => void, ms: number) {\n  let t: ReturnType<typeof setTimeout>;\n  return () => { clearTimeout(t); t = setTimeout(fn, ms); };\n}\n",
  });
  tag(kit, "v1.3.0");
  publish(kit, "shared-kit");

  // ---------- app-core：宿主。api/ 被两个插件复制；DEV 落后远端；两个能删的分支。 ----------
  const hostV1 = "export interface Host {\n  windows: WindowApi;\n  tools: ToolApi;\n}\n";
  const core = repo("app-core", "DEV", 90, {
    "package.json": json({ name: "app-core", version: "2.0.0", dependencies: { "shared-kit": "github:example/shared-kit#v1.3.0" }, scripts: { test: "vitest run" }, devDependencies: { vitest: "^5.0.0" } }),
    "api/host.ts": hostV1,
    "api/types.ts": "export interface WindowApi { open(id: string): void }\nexport interface ToolApi { add(name: string): void }\n",
    "api/version.json": json({ api: "1.44" }),
    "sidecar/server.js": 'server.listen(8765, "127.0.0.1");\n',
    "src/schema.ts": 'export const FIELDS = ["id", "title"];\n',
    "src/loader.ts": "// 读 config/local.json 的 pluginDirs，逐个加载\nexport {};\n",
    "README.md": "# app-core\n\n插件在 https://github.com/example/plugin-a 和 https://github.com/example/plugin-b 。\n",
    "docs/system-map.md": [
      "# 结构",
      "",
      "- `src/loader.ts`：加载插件（目录来自 `config/local.json`）",
      "- `src/plugin-registry.ts`：登记插件",
      "- `api/`：给插件用的接口，插件接口 1.44；plugin-a、plugin-b 各复制一份",
      "- 依赖 shared-kit 1.3.0",
      "",
    ].join("\n"),
    ".codeatlas.json": json({
      rules: [{ type: "paths", kind: "load", file: "config/local.json", json: "pluginDirs[*]", untracked: true }],
      versions: { 插件接口: { file: "api/version.json", json: "api" } },
    }),
  });
    commit(core, 60, "feat(api): tools.remove", {
    "api/types.ts": "export interface WindowApi { open(id: string): void }\nexport interface ToolApi { add(name: string): void; remove(name: string): void }\n",
    "api/version.json": json({ api: "1.45" }),
  });
  const copiedV2 = git(core, ["rev-parse", "HEAD"]).trim();
  commit(core, 30, "feat(api): windows.close", {
    "api/types.ts": "export interface WindowApi { open(id: string): void; close(id: string): void }\nexport interface ToolApi { add(name: string): void; remove(name: string): void }\n",
    "api/version.json": json({ api: "1.46" }),
  });
  const copiedV3 = git(core, ["rev-parse", "HEAD"]).trim();
  commit(core, 12, "feat: schema adds tags", { "src/schema.ts": 'export const FIELDS = ["id", "title", "tags"];\nexport const LIMIT = 50;\nexport type Field = (typeof FIELDS)[number];\n' });
  // 已合进 DEV、远端分支还在：能删。
  git(core, ["switch", "-q", "-c", "fix/tray-icon"]);
  commit(core, 9, "fix: tray icon on high dpi", { "src/tray.ts": "export const ICON_SIZE = 32;\n" });
  git(core, ["switch", "-q", "DEV"]);
  git(core, ["merge", "-q", "--no-ff", "-m", "Merge fix/tray-icon", "fix/tray-icon"], DEMO_NOW - 8 * DAY);
  // 已合进 DEV、远端分支删了：能删。
  git(core, ["switch", "-q", "-c", "feature/old-sync"]);
  commit(core, 7, "feat: sync settings", { "src/sync.ts": "export const SYNC_EVERY = 60;\n" });
  git(core, ["switch", "-q", "DEV"]);
  git(core, ["merge", "-q", "--no-ff", "-m", "Merge feature/old-sync", "feature/old-sync"], DEMO_NOW - 6 * DAY);
  publish(core, "app-core");
  deleteRemote(core, "app-core", "feature/old-sync");
  // 别人推了两个提交，本地还没拉：DEV 落后 2。
  commit(core, 2, "feat: plugin reload", { "src/reload.ts": "export const RELOAD_DEBOUNCE = 200;\n" });
  commit(core, 1, "docs: reload", { "docs/reload.md": "# 热加载\n" });
  push(core, "app-core", "DEV");
  git(core, ["reset", "-q", "--hard", "HEAD~2"]);
  // 不进 git 的本机配置：两个插件的 dist 和一个不存在的目录。
  write(core, { "config/local.json": json({ pluginDirs: ["../plugin-a/dist", "../plugin-b/dist", "../plugin-c/dist"] }) });
  write(core, { ".git/info/exclude": "config/local.json\n" });

  // ---------- plugin-a：钉旧标签、api/ 副本落后；两个提交没推；工作树有改动。 ----------
  const pluginSrc = (calls: string) => `import type { Host } from "../api/host.ts";\nexport function start(host: Host) {\n${calls}}\n`;
  const pa = repo("plugin-a", "DEV", 80, {
    "package.json": json({ name: "plugin-a", version: "1.2.0", dependencies: { "shared-kit": "github:example/shared-kit#v1.2.0" }, scripts: { test: "vitest run" }, devDependencies: { vitest: "^5.0.0" } }),
    ".gitignore": "dist/\n",
    "plugin.json": json({ id: "plugin-a", version: "1.2.0" }),
    "api/SOURCE.json": json({ commit: copiedV2, api: "1.45" }),
    "api/host.ts": hostV1,
    "api/types.ts": "export interface WindowApi { open(id: string): void }\nexport interface ToolApi { add(name: string): void; remove(name: string): void }\n",
    "src/main.ts": pluginSrc("  host.windows.open(\"a\");\n  host.tools.add(\"ruler\");\n"),
    ".codeatlas.json": json({
      rules: [
        { type: "provides", kind: "plugin", files: "plugin.json", name: "id", version: "version" },
        { type: "usage", kind: "host", files: "src/**/*.ts", pattern: "host\\.(\\w+)" },
      ],
    }),
  });
  write(pa, { "dist/index.js": "// built\n" });
  commit(pa, 20, "feat: ruler tool", { "src/ruler.ts": "export const UNIT = \"mm\";\n" });
  publish(pa, "plugin-a");
  commit(pa, 0.3, "feat: snap to grid", { "src/grid.ts": "export const GRID = 8;\n" });
  commit(pa, 0.2, "fix: grid offset", { "src/grid.ts": "export const GRID = 8;\nexport const OFFSET = 0;\n" });
  write(pa, { "src/main.ts": pluginSrc("  host.windows.open(\"a\");\n  host.tools.add(\"ruler\");\n  host.tools.add(\"grid\");\n"), "src/notes.txt": "待办：网格颜色\n" });
  touch(pa, 3 * 60, ["src/main.ts", "src/notes.txt"]);

  // ---------- plugin-b：api/ 副本是最新的；README 里仓库名拼错；DEV 和远端分叉。 ----------
  const pb = repo("plugin-b", "DEV", 70, {
    "package.json": json({ name: "plugin-b", version: "0.4.0", dependencies: { "shared-kit": "github:example/shared-kit#v1.3.0" }, scripts: { test: "vitest run" }, devDependencies: { vitest: "^5.0.0" } }),
    ".gitignore": "dist/\n",
    "plugin.json": json({ id: "plugin-b", version: "0.4.0" }),
    "api/SOURCE.json": json({ commit: copiedV3, api: "1.46" }),
    "api/host.ts": hostV1,
    "api/types.ts": "export interface WindowApi { open(id: string): void; close(id: string): void }\nexport interface ToolApi { add(name: string): void; remove(name: string): void }\n",
    "src/main.ts": pluginSrc('  host.windows.close("b");\n'),
    "src/net.ts": 'export const SIDECAR = "http://127.0.0.1:8765/api";\n',
    "README.md": "# plugin-b\n\n宿主是 https://github.com/example/app-cor 。\n",
    ".codeatlas.json": json({
      rules: [
        { type: "provides", kind: "plugin", files: "plugin.json", name: "id", version: "version" },
        { type: "usage", kind: "host", files: "src/**/*.ts", pattern: "host\\.(\\w+)" },
      ],
    }),
  });
  write(pb, { "dist/index.js": "// built\n" });
  publish(pb, "plugin-b");
  commit(pb, 4, "feat: export csv", { "src/csv.ts": "export const SEP = \",\";\n" });
  push(pb, "plugin-b", "DEV");
  git(pb, ["reset", "-q", "--hard", "HEAD~1"]);
  commit(pb, 3, "feat: export json", { "src/json.ts": "export const INDENT = 2;\n" });

  // ---------- desk-app：用 app-core 和 ui-kit；一个远端删了、还有没合的提交的分支；一个只在本地的分支。 ----------
  const desk = repo("desk-app", "main", 100, {
    "package.json": json({ name: "desk-app", version: "0.9.0", dependencies: { "app-core": "github:example/app-core#v2.0.0", "ui-kit": "file:../ui-kit" }, scripts: { test: "vitest run" }, devDependencies: { vitest: "^5.0.0" } }),
    "src/schema.ts": '// keep in sync with app-core/src/schema.ts\nexport const FIELDS = ["id", "title"];\n',
    "src/main.ts": "export {};\n",
  });
  commit(desk, 25, "feat: window layout", { "src/layout.ts": "export const COLUMNS = 3;\n" });
  git(desk, ["switch", "-q", "-c", "feature/split-view"]);
  commit(desk, 15, "wip: split view", { "src/split.ts": "export const RATIO = 0.5;\n" });
  git(desk, ["switch", "-q", "main"]);
  publish(desk, "desk-app");
  deleteRemote(desk, "desk-app", "feature/split-view");
  git(desk, ["switch", "-q", "-c", "feature/shortcuts"]);
  commit(desk, 5, "feat: shortcuts", { "src/keys.ts": 'export const SAVE = "Ctrl+S";\n' });
  git(desk, ["switch", "-q", "main"]);

  // ---------- ui-kit：用 shared-kit 最新标签。一切正常。 ----------
  const ui = repo("ui-kit", "main", 110, {
    "package.json": json({ name: "ui-kit", version: "0.3.1", dependencies: { "shared-kit": "github:example/shared-kit#v1.3.0" } }),
    "src/button.ts": "export const BUTTON_HEIGHT = 28;\n",
  });
  commit(ui, 35, "feat: slider", { "src/slider.ts": "export const STEP = 1;\n" });
  publish(ui, "ui-kit");

  // ---------- release-index：发布列表引用插件（plugin-a 还是旧版本、一个没人声明的名字）。 ----------
  const rel = repo("release-index", "DEV", 50, {
    "index.json": json({ plugins: [{ id: "plugin-a", version: "1.1.0" }, { id: "plugin-b", version: "0.4.0" }, { id: "plugin-legacy", version: "0.1.0" }] }),
    ".env.example": "PLUGIN_SRC=../plugin-a\n",
    ".codeatlas.json": json({ rules: [{ type: "refs", kind: "publish", provides: "plugin", file: "index.json", json: "plugins[*]", name: "id", version: "version" }] }),
  });
  commit(rel, 18, "release: plugin-b 0.4.0");
  publish(rel, "release-index");

  // ---------- notes：笔记，没有远端。 ----------
  repo("notes", "main", 10, {
    "README.md": "# 笔记\n\n- app-core 的热加载：见 https://github.com/example/app-core\n- 发布流程：release-index\n",
  });

  return { projects, remotes };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const base = process.argv[2] ? resolve(process.argv[2]) : mkdtempSync(join(tmpdir(), "codeatlas-demo-"));
  console.log(buildDemoRepos(base).projects);
}
