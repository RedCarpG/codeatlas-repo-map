// 看哪些仓库：命令行给的文件夹；一个文件夹本身是仓库就用它，不是就往下找两层（跳过 node_modules、点开头的、.worktrees）。

import { existsSync, readdirSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { canonicalKey } from "./paths.ts";

export interface RepoDir {
  /** 文件夹名，用作仓库的短名字（同名的后面加 #2）。 */
  name: string;
  path: string;
}

const SKIP = new Set(["node_modules", "dist", "out", "target"]);

export function isRepo(dir: string): boolean {
  return existsSync(join(dir, ".git"));
}

export function findRepos(roots: string[], depth = 2): RepoDir[] {
  const found: string[] = [];
  const walk = (dir: string, left: number) => {
    if (isRepo(dir)) {
      found.push(dir);
      return;
    }
    if (left <= 0) return;
    let names: string[] = [];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const n of names.sort()) {
      if (n.startsWith(".") || SKIP.has(n)) continue;
      const p = join(dir, n);
      try {
        if (statSync(p).isDirectory()) walk(p, left - 1);
      } catch {
        /* 读不了的跳过 */
      }
    }
  };
  for (const r of roots) walk(resolve(r), depth);
  // 同一个文件夹换个写法给了两次（Windows 上大小写、/ 和 \ 不同）只算一次。
  const keys = new Set<string>();
  const distinct = found.filter((p) => {
    const k = canonicalKey(p);
    if (keys.has(k)) return false;
    keys.add(k);
    return true;
  });
  const seen = new Map<string, number>();
  return distinct.map((path) => {
    const base = basename(path);
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return { name: n === 1 ? base : `${base}#${n}`, path };
  });
}
