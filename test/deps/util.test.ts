import { describe, expect, it } from "vitest";
import {
  globToRegExp,
  joinPath,
  jsonSelect,
  latestVersionTag,
  lineOf,
  lines,
  looksLike,
  minorsBehind,
  normalizeRemote,
  parseVersion,
  relativeInside,
  skipPath,
} from "../../src/deps/util.ts";

describe("路径", () => {
  it("相对路径化简，反斜杠也认", () => {
    expect(joinPath("/w/app", "../kit/dist")).toBe("/w/kit/dist");
    expect(joinPath("/w/app/config", "..\\..\\kit\\x")).toBe("/w/kit/x");
    expect(joinPath("C:\\work\\app", "..\\kit")).toBe("C:/work/kit");
    expect(joinPath("/w/app", "C:\\Users\\someone\\kit")).toBe("C:/Users/someone/kit");
    expect(joinPath("D:/中文/应用", "../工具")).toBe("D:/中文/工具");
  });

  it("在不在某个文件夹里；Windows 盘符不分大小写", () => {
    expect(relativeInside("/w/kit", "/w/kit/dist")).toBe("dist");
    expect(relativeInside("/w/kit", "/w/kit")).toBe("");
    expect(relativeInside("/w/kit", "/w/kit2/x")).toBeUndefined();
    expect(relativeInside("C:\\Work\\Kit", "c:/work/kit/a/b")).toBe("a/b");
  });

  it("跳过 node_modules、dist、点开头的文件夹，不跳点开头的文件", () => {
    expect(skipPath("node_modules/x/package.json")).toBe(true);
    expect(skipPath("a/dist/x.js")).toBe(true);
    expect(skipPath(".github/x.md")).toBe(true);
    expect(skipPath(".env.example")).toBe(false);
    expect(skipPath("src/.codeatlas.json")).toBe(false);
  });
});

describe("glob", () => {
  it("* 不跨文件夹，** 跨，{a,b} 任选", () => {
    expect(globToRegExp("plugins/*/plugin.json").test("plugins/a/plugin.json")).toBe(true);
    expect(globToRegExp("plugins/*/plugin.json").test("plugins/a/b/plugin.json")).toBe(false);
    expect(globToRegExp("src/**/*.ts").test("src/a.ts")).toBe(true);
    expect(globToRegExp("src/**/*.ts").test("src/x/y/a.ts")).toBe(true);
    expect(globToRegExp("**/*.{ts,js}").test("a/b.js")).toBe(true);
  });
});

describe("JSON 取值", () => {
  const doc = { plugins: [{ id: "a", v: "1" }, { id: "b" }], dirs: ["x", "y"], map: { k1: 1, k2: 2 } };
  it("字段、[*]、[n]、.*、$", () => {
    expect(jsonSelect(doc, "plugins[*].id")).toEqual(["a", "b"]);
    expect(jsonSelect(doc, "dirs[1]")).toEqual(["y"]);
    expect(jsonSelect(doc, "map.*")).toEqual([1, 2]);
    expect(jsonSelect(doc, "$.dirs[*]")).toEqual(["x", "y"]);
    expect(jsonSelect(doc, "nope.x")).toEqual([]);
    expect(jsonSelect("plain", "$")).toEqual(["plain"]);
  });
});

describe("版本", () => {
  it("认 v 前缀、semver:、两段的", () => {
    expect(parseVersion("v1.2.3")).toEqual([1, 2, 3]);
    expect(parseVersion("semver:^1.2")).toEqual([1, 2]);
    expect(parseVersion("1.45")).toEqual([1, 45]);
    expect(parseVersion("main")).toBeUndefined();
  });
  it("挑最新的版本标签（按数字比，不按字母）", () => {
    expect(latestVersionTag(["v1.9.0", "v1.10.0", "nightly", "v1.2.0"])).toBe("v1.10.0");
    expect(latestVersionTag(["release"])).toBeUndefined();
  });
  it("小版本差几个", () => {
    expect(minorsBehind([1, 44], [1, 46])).toBe(2);
    expect(minorsBehind([1, 46], [1, 44])).toBe(0);
    expect(minorsBehind([1, 9], [2, 0])).toBe(99);
  });
});

describe("远端地址", () => {
  it("各种写法都变成 host/owner/repo，去掉账号和 token", () => {
    expect(normalizeRemote("https://github.com/acme/kit.git")).toBe("github.com/acme/kit");
    expect(normalizeRemote("https://user:secret-token@github.com/acme/kit")).toBe("github.com/acme/kit");
    expect(normalizeRemote("git@github.com:acme/kit.git")).toBe("github.com/acme/kit");
    expect(normalizeRemote("ssh://git@github.com/acme/kit.git")).toBe("github.com/acme/kit");
    expect(normalizeRemote("/local/path")).toBeUndefined();
  });
});

describe("其他", () => {
  it("行：去 BOM、认 CRLF；行号从 1 起", () => {
    expect(lines("\uFEFFa\r\nb\nc")).toEqual(["a", "b", "c"]);
    expect(lineOf("a\r\nneedle\r\n", "needle")).toBe(2);
  });
  it("名字像不像（拼错、少个连字符）", () => {
    expect(looksLike("app-cor", "app-core")).toBe(true);
    expect(looksLike("appcore", "app-core")).toBe(true);
    expect(looksLike("game-a", "game-b")).toBe(true);
    expect(looksLike("shared-kit", "plugin-hub")).toBe(false);
    expect(looksLike("same", "same")).toBe(false);
  });
});
