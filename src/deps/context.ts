// 各条规则共用的东西：所有仓库的索引、本机路径落在哪个仓库里、扫出来的结果怎么攒。

import type { RepoView } from "./gitview.ts";
import type { Edge, Issue } from "./types.ts";
import { dirOf, joinPath, relativeInside, slugKey } from "./util.ts";

export interface World {
  repos: RepoView[];
  /** 按文件夹名或远端仓库名找（不分大小写）。 */
  byName(name: string): RepoView | undefined;
  /** 按 "owner/repo" 找（不分大小写）。 */
  bySlug(slug: string): RepoView | undefined;
  /** 扫到的仓库的远端 owner（小写）。 */
  owners: Set<string>;
  /** 本机路径落在哪个仓库里，返回仓库和仓库内的相对路径。 */
  locate(abs: string): { repo: RepoView; rel: string } | undefined;
  exists(abs: string): boolean;
}

export function makeWorld(repos: RepoView[], exists: (abs: string) => boolean): World {
  const names = new Map<string, RepoView>();
  const slugs = new Map<string, RepoView>();
  const owners = new Set<string>();
  for (const r of repos) {
    if (!names.has(r.name.toLowerCase())) names.set(r.name.toLowerCase(), r);
    if (r.remote) {
      const key = slugKey(r.remote);
      slugs.set(key, r);
      owners.add(key.split("/")[0]!);
      const rn = key.split("/")[1]!;
      if (!names.has(rn)) names.set(rn, r);
    }
  }
  // 长路径优先，嵌套的文件夹落到最里面那个仓库。
  const byLen = [...repos].sort((a, b) => b.path.length - a.path.length);
  return {
    repos,
    byName: (n) => names.get(n.toLowerCase()),
    bySlug: (s) => slugs.get(s.toLowerCase().replace(/\.git$/, "")),
    owners,
    locate(abs) {
      for (const r of byLen) {
        const rel = relativeInside(r.path, abs);
        if (rel !== undefined) return { repo: r, rel };
      }
      return undefined;
    },
    exists,
  };
}

export interface Found {
  edges: Edge[];
  issues: Issue[];
  notes: string[];
  uses: Record<string, string[]>;
}

export function emptyFound(): Found {
  return { edges: [], issues: [], notes: [], uses: {} };
}

export interface LocalTarget {
  /** 落到的仓库（可能是自己）。 */
  repo?: RepoView;
  /** 仓库内的相对路径（"" 是仓库根）。 */
  sub: string;
  exists: boolean;
  /** 给人看的短路径（不带本机前缀）。 */
  show: string;
}

/**
 * 解析仓库里写的一个本机路径（相对或绝对）。相对路径先按所在文件的文件夹算，
 * 不存在再按仓库根算（配置常常相对工作目录）。
 */
export function resolveLocal(world: World, repo: RepoView, file: string, written: string, bases: ("file" | "root")[] = ["file", "root"]): LocalTarget {
  const tries: LocalTarget[] = [];
  const seen = new Set<string>();
  for (const b of bases) {
    const base = b === "file" ? joinPath(repo.path, dirOf(file)) : repo.path;
    const abs = joinPath(base, written);
    if (seen.has(abs)) continue;
    seen.add(abs);
    const hit = world.locate(abs);
    const t: LocalTarget = { repo: hit?.repo, sub: hit?.rel ?? "", exists: world.exists(abs), show: hit ? `${hit.repo.name}/${hit.rel}`.replace(/\/$/, "") : shortPath(abs) };
    if (t.exists) return t;
    tries.push(t);
  }
  return tries.find((t) => t.repo && t.repo !== repo) ?? tries[0]!;
}

/** 不在任何扫到的仓库里的路径，只留最后两段（快照里不放本机绝对路径）。 */
export function shortPath(abs: string): string {
  const parts = abs.replace(/\\/g, "/").split("/").filter(Boolean);
  return parts.length <= 2 ? parts.join("/") : `…/${parts.slice(-2).join("/")}`;
}
