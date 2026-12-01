// 一套假的多仓库工作区：shared-kit（被依赖的库）、app-core（本体）、plugin-hub（插件源）、
// plugin-dist（发布列表）、game-a（用库的游戏）。每种关系、每种落后都放一处。
// 成对：plugin-hub/src/schema.ts 注释说和 app-core/src/schema.ts 保持同步，app-core 那边晚改了 45 天、内容也差得多。
// 端口：app-core 监听 8765，plugin-hub 连它；game-a 的 README 里写的 localhost 不算（文档）。

import { join } from "node:path";
import { commit, git, json, repo, write } from "./fixture.ts";

export interface Workspace {
  root: string;
  copiedAt: string;
}

export function buildWorkspace(root: string): Workspace {
  // shared-kit：两个版本标签，最新 v1.3.0。
  const kit = repo(root, "shared-kit", { "package.json": json({ name: "shared-kit", version: "1.2.0" }) }, { branch: "main", remote: "https://github.com/acme/shared-kit.git" });
  git(kit, "tag", "v1.2.0");
  commit(kit, { "package.json": json({ name: "shared-kit", version: "1.3.0" }) });
  git(kit, "tag", "v1.3.0");

  // app-core：api/ 被 plugin-hub 复制过，之后又改了两次，版本到 1.46。
  const core = repo(
    root,
    "app-core",
    {
      "package.json": json({ name: "app-core", version: "2.0.0" }),
      "api/types.ts": "export interface Host { windows: unknown }\n",
      "api/version.json": json({ api: "1.44" }),
      "sidecar/settings.json": json({ port: 1 }),
      "sidecar/server.js": 'server.listen(8765, "127.0.0.1");\n',
      "src/schema.ts": "export const FIELDS = [\"a\", \"b\"];\n",
      "README.md": "# app-core\n\n插件在 https://github.com/acme/plugin-hub 。\n",
      "文档/说明.md": "发布列表见 plugin-dist。\n",
      ".codeatlas.json": json({ rules: [{ type: "paths", kind: "load", file: "config/local.json", json: "pluginDirs[*]", untracked: true }] }),
      "node_modules/x/package.json": json({ name: "x", dependencies: { "shared-kit": "github:acme/shared-kit#v0.1.0" } }),
      ".github/notes.md": "github.com/acme/ghost-repo\n",
    },
    { remote: "git@github.com:acme/app-core.git" },
  );
  const copiedAt = git(core, "rev-parse", "HEAD").trim();
  commit(core, { "api/types.ts": "export interface Host { windows: unknown; tools: unknown }\n", "api/version.json": json({ api: "1.45" }) });
  commit(core, { "api/version.json": json({ api: "1.46" }) });
  commit(core, { "src/schema.ts": "export const FIELDS = [\"a\", \"b\", \"c\"];\nexport const LIMIT = 3;\nexport type Field = string;\n" }, "schema", "2026-11-15T10:00:00Z");
  // 不进 git 的本机配置（工作树里才有）：一个指到 plugin-hub/dist，一个指到不存在的地方。
  write(core, { "config/local.json": json({ pluginDirs: ["../plugin-hub/dist", "../missing-plugins/dist"] }) });
  // 集成分支是 DEV；当前切在别的分支上、改了一半，不应该影响结果。
  git(core, "checkout", "-q", "-b", "feature/x");
  commit(core, { "package.json": json({ name: "app-core", dependencies: { "plugin-hub": "file:../plugin-hub" } }) });
  write(core, { "README.md": "改了一半 github.com/acme/game-a\n" });

  // plugin-hub：依赖 shared-kit 的旧标签；复制了 app-core 的 api/；配置里有 Windows 写法的路径；声明插件。
  repo(
    root,
    "plugin-hub",
    {
      "package.json": json({ name: "plugin-hub", version: "0.1.0", workspaces: ["plugins/*"], dependencies: { "shared-kit": "github:acme/shared-kit#v1.2.0" }, scripts: { "sync-api": "node scripts/copy.js api", test: "vitest run" }, devDependencies: { vitest: "^5.0.0" } }),
      "plugins/a/package.json": json({ name: "plugin-a-pkg", dependencies: { "app-core": "^2.0.0" } }),
      "plugins/a/plugin.json": json({ id: "plugin-a", version: "1.2.0" }),
      "plugins/b/plugin.json": json({ id: "plugin-b" }),
      "plugins/a/src/main.ts": "host.windows.open();\nhost.tools.add('x');\n",
      "plugins/b/src/main.ts": "host.windows.close();\n",
      "plugins/b/src/net.ts": 'export const url = "http://127.0.0.1:8765/api";\n',
      "src/schema.ts": "// keep in sync with app-core/src/schema.ts\nexport const FIELDS = [\"a\", \"b\"];\n",
      // 只写提交和版本，不写来源仓库：要靠「谁有这个提交」认出来源。
      "api/SOURCE.json": json({ commit: copiedAt, api: "1.44" }),
      "api/types.ts": "export interface Host { windows: unknown }\n",
      "dist/index.js": "// 生成的\n",
      "config/dev.json": '{\r\n  "core": "..\\\\..\\\\app-core\\\\sidecar",\r\n  "old": "../../app-core/gone"\r\n}\r\n',
      "README.md": "旧链接 github.com/acme/app-cor 和 github.com/acme/elsewhere。\n",
      ".codeatlas.json": json({
        rules: [
          { type: "provides", kind: "plugin", files: "plugins/*/plugin.json", name: "id", version: "version" },
          { type: "usage", files: "plugins/*/src/**/*.ts", pattern: "host\\.(\\w+)", group: "plugins/*" },
        ],
      }),
    },
    { remote: "https://github.com/acme/plugin-hub", date: "2026-10-01T10:00:00Z" },
  );
  // dist 在工作树里（编出来的），load 规则要能看到它存在。
  write(join(root, "plugin-hub"), { "dist/index.js": "// built\n" });

  // plugin-dist：发布列表；.env.example 里一个相对路径；开发依赖还写着 shared-kit 改名前的旧名字。
  repo(
    root,
    "plugin-dist",
    {
      "index.json": json({ plugins: [{ id: "plugin-a", version: "1.1.0" }, { id: "ghost-plugin", version: "0.1.0" }] }),
      ".env.example": "PLUGIN_SRC=../plugin-hub/plugins\n",
      "package.json": json({ name: "plugin-dist", devDependencies: { "shared-kit": "github:acme/old-kit#v1.2.0" } }),
      ".codeatlas.json": json({ rules: [{ type: "refs", kind: "publish", provides: "plugin", file: "index.json", json: "plugins[*]", name: "id", version: "version" }] }),
    },
    { remote: "https://github.com/acme/plugin-dist.git" },
  );

  // game-a：没有 DEV，集成分支是 origin/HEAD（origin/main）；当前分支 work 上多了一条依赖，不该算。
  const game = repo(
    root,
    "game-a",
    {
      "package.json": json({ name: "game-a", dependencies: { "shared-kit": "git+https://github.com/acme/shared-kit.git#v1.3.0" }, scripts: { test: "node --test" } }),
      "README.md": "本地跑起来后打开 http://localhost:8765 。\n",
      "requirements.txt": "# tools\r\nshared_kit @ git+https://github.com/acme/shared-kit.git@v1.2.0#egg=shared_kit\r\n-e ../plugin-hub\r\n",
    },
    { branch: "main", remote: "https://github.com/acme/game-a.git" },
  );
  git(game, "update-ref", "refs/remotes/origin/main", "main");
  git(game, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
  git(game, "checkout", "-q", "-b", "work");
  commit(game, { "package.json": json({ name: "game-a", dependencies: { "plugin-dist": "file:../plugin-dist" } }) });

  return { root, copiedAt };
}
