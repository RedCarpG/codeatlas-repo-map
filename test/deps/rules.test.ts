import { describe, expect, it } from "vitest";
import { parseGrep, parseLsTree, parseNameLog } from "../../src/deps/gitview.ts";
import { COPY_GUESS_MIN_SHARE, countCopiedChanges, findSyncScript, guessSourcePath, parseSourceJson } from "../../src/deps/rules/copy.ts";
import { parseRules } from "../../src/deps/rules/declared.ts";
import { npmDeps, parseNpmSpec, pyDeps, tagDrift } from "../../src/deps/rules/dep.ts";
import { githubSlugs, mentionsName } from "../../src/deps/rules/link.ts";
import { findRelativePaths, isConfigFile } from "../../src/deps/rules/path.ts";

describe("copy：没写 path 时按文件名猜来源文件夹", () => {
  const src = ["src/contracts/host.ts", "src/contracts/events.ts", "src/contracts/sub/x.ts", "src/index.ts", "test/host.ts", "README.md"];
  it("大多数文件落在同一个文件夹下就认它；带子文件夹的按整段对齐", () => {
    expect(guessSourcePath(["host.ts", "events.ts", "sub/x.ts"], src)).toEqual({ path: "src/contracts", matched: 3, total: 3 });
  });
  it("对得上的不到 COPY_GUESS_MIN_SHARE：不猜", () => {
    expect(COPY_GUESS_MIN_SHARE).toBeGreaterThan(0.5);
    expect(guessSourcePath(["host.ts", "a.ts", "b.ts"], src)).toBeUndefined();
    expect(guessSourcePath([], src)).toBeUndefined();
  });
  it("同票时优先和副本同名的文件夹，再取路径短的；来源在仓库根也认", () => {
    expect(guessSourcePath(["host.ts"], ["b/long/host.ts", "a/host.ts"])!.path).toBe("a");
    expect(guessSourcePath(["host.ts"], ["b/host.ts", "api/host.ts"], "api")!.path).toBe("api");
    expect(guessSourcePath(["host.ts", "README.md"], ["host.ts", "README.md"])!.path).toBe("");
  });
});

describe("git 输出解析", () => {
  it("ls-tree：只要 blob，跳过大文件和该跳的，中文路径原样", () => {
    const out = [
      "100644 blob aaa      12\tpackage.json",
      "100644 blob bbb 2000000\tbig.json",
      "100644 blob ccc       5\tnode_modules/x/package.json",
      "160000 commit ddd       -\tsub",
      "100644 blob eee       7\t文档/说明.md",
    ].join("\0") + "\0";
    expect([...parseLsTree(out).keys()]).toEqual(["package.json", "文档/说明.md"]);
  });
  it("grep：去掉分支前缀，内容里的 CR 去掉", () => {
    const out = "origin/main:docs/a.md\x0012\x00see github.com/acme/kit\r\nDEV:b.md\x003\x00x\n";
    expect(parseGrep(out, "origin/main")[0]).toEqual({ file: "docs/a.md", line: 12, text: "see github.com/acme/kit" });
  });
});

describe("dep", () => {
  it("npm 的各种写法", () => {
    expect(parseNpmSpec("github:acme/kit#v1.2.0")).toEqual({ type: "git", slug: "acme/kit", ref: "v1.2.0" });
    expect(parseNpmSpec("acme/kit#semver:^1.2.0")).toEqual({ type: "git", slug: "acme/kit", ref: "semver:^1.2.0" });
    expect(parseNpmSpec("git+https://github.com/acme/kit.git#v2")).toEqual({ type: "git", slug: "acme/kit", ref: "v2" });
    expect(parseNpmSpec("git+ssh://git@github.com:acme/kit.git#abc123")).toEqual({ type: "git", slug: "acme/kit", ref: "abc123" });
    expect(parseNpmSpec("https://github.com/acme/kit/releases/download/v1.0.0/kit-1.0.0.tgz")).toEqual({ type: "git", slug: "acme/kit", ref: "v1.0.0" });
    expect(parseNpmSpec("file:../kit")).toEqual({ type: "file", path: "../kit" });
    expect(parseNpmSpec("file:..\\kit")).toEqual({ type: "file", path: "..\\kit" });
    expect(parseNpmSpec("^1.2.0")).toEqual({ type: "range", range: "^1.2.0" });
    expect(parseNpmSpec("@scope/pkg")).toEqual({ type: "range", range: "@scope/pkg" });
  });
  it("package.json 各段都看，坏的 JSON 不炸", () => {
    const r = npmDeps(JSON.stringify({ name: "x", dependencies: { a: "^1" }, devDependencies: { b: "file:../b" } }));
    expect(r.name).toBe("x");
    expect(r.deps.map((d) => d.name)).toEqual(["a", "b"]);
    expect(npmDeps("{oops").deps).toEqual([]);
  });
  it("Python：git 地址带 @ref、-e 路径、poetry 的 path、CRLF", () => {
    const r = pyDeps('[project]\r\nname = "tool"\r\ndependencies = [\r\n  "kit @ git+https://github.com/acme/kit.git@v1.2.0",\r\n]\r\n[tool.poetry.dependencies]\r\nlib = { path = "../lib" }\r\n');
    expect(r.name).toBe("tool");
    expect(r.deps.map((d) => [d.name, d.spec, d.line])).toEqual([
      ["kit", { type: "git", slug: "acme/kit", ref: "v1.2.0" }, 4],
      ["lib", { type: "file", path: "../lib" }, 7],
    ]);
    const req = pyDeps("# c\n-e ..\\lib\ngit+ssh://git@github.com/acme/kit@main#egg=kit\n");
    expect(req.deps.map((d) => [d.name, d.spec])).toEqual([
      ["lib", { type: "file", path: "..\\lib" }],
      ["kit", { type: "git", slug: "acme/kit", ref: "main" }],
    ]);
  });
  it("标签落后才算；范围、分支、提交不比", () => {
    expect(tagDrift("v1.2.0", "v1.3.0")).toEqual({ have: "v1.2.0", latest: "v1.3.0" });
    expect(tagDrift("v1.3.0", "v1.3.0")).toBeUndefined();
    expect(tagDrift("semver:^1.2.0", "v1.3.0")).toBeUndefined();
    expect(tagDrift("main", "v1.3.0")).toBeUndefined();
  });
});

describe("copy", () => {
  it("SOURCE.json 的字段", () => {
    expect(parseSourceJson('{ "repo": "acme/core", "commit": "abc1234", "api": "1.45", "path": "api" }')).toEqual({ repo: "acme/core", path: "api", commit: "abc1234", versionKey: "api", version: "1.45" });
    expect(parseSourceJson("[]")).toBeUndefined();
  });
  it("找现成的同步脚本", () => {
    const pkg = JSON.stringify({ scripts: { build: "tsc", "sync-api": "node scripts/copy.js api" } });
    expect(findSyncScript(pkg, "api", "core")).toBe("sync-api");
    expect(findSyncScript(pkg, "vendor/other", "elsewhere")).toBeUndefined();
  });
  it("git log --name-only 的输出（CRLF、中文名）", () => {
    const out = "\x01aaa111\n\napi/host.ts\napi/说明.md\n\x01bbb222\r\n\r\napi/other.ts\r\n\x01ccc333\n";
    expect(parseNameLog(out)).toEqual([
      { sha: "aaa111", files: ["api/host.ts", "api/说明.md"] },
      { sha: "bbb222", files: ["api/other.ts"] },
      { sha: "ccc333", files: [] },
    ]);
    expect(parseNameLog("")).toEqual([]);
  });
  it("落后只数被复制的文件：来源文件夹里没复制过来的改动不算", () => {
    const log = [
      { files: ["src/api/host.ts", "src/api/internal.ts"] },
      { files: ["src/api/internal.ts"] },
      { files: ["src/api/sub/x.ts", "src/api/host.ts"] },
      { files: [] },
    ];
    expect(countCopiedChanges(log, ["host.ts", "sub/x.ts"], "src/api")).toEqual({ files: 2, commits: 2 });
    expect(countCopiedChanges(log, ["README.md"], "src/api")).toEqual({ files: 0, commits: 0 });
    // 来源是仓库根
    expect(countCopiedChanges([{ files: ["host.ts", "x/host.ts"] }], ["host.ts"], "")).toEqual({ files: 1, commits: 1 });
  });
});

describe("path", () => {
  it("哪些算配置文件", () => {
    expect(isConfigFile("config/a.json")).toBe(true);
    expect(isConfigFile(".env.example")).toBe(true);
    expect(isConfigFile("x/settings.toml")).toBe(true);
    expect(isConfigFile("package.json")).toBe(false);
    expect(isConfigFile("package-lock.json")).toBe(false);
  });
  it("JSON 里的 ../（含 Windows 写法、CRLF）带行号", () => {
    const text = '{\r\n  "a": "..\\\\kit\\\\dist",\r\n  "b": ["./x", "../other"]\r\n}\r\n';
    expect(findRelativePaths("c.json", text)).toEqual([
      { value: "..\\kit\\dist", line: 2 },
      { value: "../other", line: 3 },
    ]);
  });
  it("toml、.env 里的", () => {
    expect(findRelativePaths("a.toml", 'root = "../kit"\n# x = "../no"\n')).toEqual([{ value: "../kit", line: 1 }]);
    expect(findRelativePaths(".env.example", "SRC=../kit/src\nX=1\n")).toEqual([{ value: "../kit/src", line: 1 }]);
  });
});

describe("link", () => {
  it("一行里的 github 链接，去掉 .git 和句尾的点", () => {
    expect(githubSlugs("see https://github.com/acme/kit.git and github.com/acme/core.")).toEqual(["acme/kit", "acme/core"]);
  });
  it("仓库名要单独出现", () => {
    expect(mentionsName("用 shared-kit 的", "shared-kit")).toBe(true);
    expect(mentionsName("shared-kit-extra", "shared-kit")).toBe(false);
  });
});

describe(".codeatlas.json", () => {
  it("认四种规则，坏的说清楚", () => {
    const { rules, problems } = parseRules(
      JSON.stringify({
        rules: [
          { type: "paths", kind: "load", file: "local.json", json: "dirs[*]", untracked: true },
          { type: "provides", kind: "plugin", files: "plugins/*/plugin.json", json: "id" },
          { type: "refs", provides: "plugin", file: "index.json", json: "items[*]", name: "id" },
          { type: "usage", files: "src/**/*.ts", pattern: "host\\.(\\w+)" },
          { type: "usage", files: "x", pattern: "(" },
          { type: "run", command: "rm -rf /" },
          { type: "refs", file: "index.json" },
        ],
      }),
    );
    expect(rules.map((r) => r.type)).toEqual(["paths", "provides", "refs", "usage"]);
    expect(problems).toHaveLength(3);
    expect(problems[1]).toContain("type 不认识");
    expect(parseRules('{ "rules": 3 }').problems).toEqual(["rules 要是数组"]);
    expect(parseRules("坏的").problems).toEqual(["不是合法的 JSON 对象"]);
    expect(parseRules("[]").problems).toEqual(["不是合法的 JSON 对象"]);
  });

  it("没有 rules 不算错（只写了 docs 列表）", () => {
    expect(parseRules('{ "docs": ["notes/map.md"] }')).toEqual({ rules: [], problems: [] });
  });
});
