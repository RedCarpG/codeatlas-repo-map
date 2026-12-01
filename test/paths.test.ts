import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { canonicalKey, pathKey, samePath } from "../src/paths.ts";

describe("pathKey / samePath：写法不同的同一个路径", () => {
  it("Windows：大小写、/ 和 \\、结尾分隔符、\\\\?\\ 前缀都不影响", () => {
    const a = "C:\\Users\\runner\\AppData\\Local\\Temp\\x\\app\\.git";
    for (const b of [
      "C:/Users/runner/AppData/Local/Temp/x/app/.git",
      "c:\\users\\RUNNER\\appdata\\local\\temp\\x\\app\\.git\\",
      "\\\\?\\C:\\Users\\runner\\AppData\\Local\\Temp\\x\\app\\.git",
      "C:\\Users\\runner\\AppData\\Local\\Temp\\x\\app\\sub\\..\\.git",
    ]) expect(samePath(a, b, true), b).toBe(true);
    expect(samePath(a, "C:\\Users\\runner\\AppData\\Local\\Temp\\x\\app2\\.git", true)).toBe(false);
  });

  it("Windows：UNC 和 \\\\?\\UNC\\ 是同一个；盘符根目录保留结尾的 \\", () => {
    expect(samePath("\\\\server\\share\\repo", "\\\\?\\UNC\\server\\share\\repo", true)).toBe(true);
    expect(pathKey("C:\\", true)).toBe("c:\\");
    expect(pathKey("C:/", true)).toBe("c:\\");
  });

  it("别的系统：分大小写，只去掉结尾的 / 和多余的 ./..", () => {
    expect(samePath("/tmp/x/app/.git", "/tmp/x/app/./.git/", false)).toBe(true);
    expect(samePath("/tmp/x/App", "/tmp/x/app", false)).toBe(false);
    expect(pathKey("/", false)).toBe("/");
  });
});

describe("canonicalKey", () => {
  const root = mkdtempSync(join(tmpdir(), "codeatlas-paths-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("经链接的写法和真实路径是同一个；不存在的路径按写法比", () => {
    const real = join(root, "real");
    mkdirSync(real);
    const link = join(root, "link");
    try {
      symlinkSync(real, link, "junction");
    } catch {
      return; // 建不了链接（权限）就跳过这一半
    }
    expect(canonicalKey(link)).toBe(canonicalKey(real));
    expect(canonicalKey(join(root, "nope"))).toBe(pathKey(join(root, "nope")));
  });
});
