import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findRepos } from "../src/workspace.ts";

const made: string[] = [];
afterEach(() => {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tree(paths: string[]): string {
  const root = mkdtempSync(join(tmpdir(), "codeatlas-"));
  made.push(root);
  for (const p of paths) mkdirSync(join(root, p), { recursive: true });
  return root;
}

describe("findRepos", () => {
  it("一个文件夹本身是仓库就只用它", () => {
    const root = tree([".git", "sub/.git"]);
    expect(findRepos([root]).map((r) => r.path)).toEqual([root]);
  });

  it("往下找两层，跳过 node_modules 和点开头的", () => {
    const root = tree(["a/.git", "group/b/.git", "x/y/z/.git", "node_modules/m/.git", ".hidden/h/.git"]);
    expect(findRepos([root]).map((r) => r.name)).toEqual(["a", "b"]);
  });

  it("同名的加 #2", () => {
    const root = tree(["one/app/.git", "two/app/.git"]);
    expect(findRepos([root]).map((r) => r.name)).toEqual(["app", "app#2"]);
  });
});
