// path 路径引用（§3.1）：配置文件（*.json、*.toml、.env.example）里写的 ../xxx，指到另一个本地仓库。
// 指的地方不存在：红。

import type { Found, World } from "../context.ts";
import { emptyFound, resolveLocal } from "../context.ts";
import type { RepoView } from "../gitview.ts";
import { lines, parseJson } from "../util.ts";

const SKIP_BASE = new Set(["package.json", "package-lock.json", "SOURCE.json", ".codeatlas.json", "pyproject.toml", "composer.lock"]);

export function isConfigFile(file: string): boolean {
  const base = file.slice(file.lastIndexOf("/") + 1);
  if (SKIP_BASE.has(base) || /-lock\.json$|\.lock$/.test(base)) return false;
  return /\.(json|toml)$/i.test(base) || base === ".env.example";
}

const looksRelative = (s: string) => /^(?:\.\/)?\.\.[\\/]/.test(s.trim());

export interface PathRef {
  value: string;
  line: number;
}

/** 配置文件里所有像 ../xxx 的字符串，带行号。 */
export function findRelativePaths(file: string, text: string): PathRef[] {
  const out: PathRef[] = [];
  const ls = lines(text);
  if (file.toLowerCase().endsWith(".json")) {
    const doc = parseJson(text);
    if (doc === undefined) return out;
    const vals: string[] = [];
    const walk = (v: unknown) => {
      if (typeof v === "string") {
        if (looksRelative(v)) vals.push(v);
      } else if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === "object") Object.values(v).forEach(walk);
    };
    walk(doc);
    let from = 0;
    for (const v of vals) {
      const needle = JSON.stringify(v).slice(1, -1);
      let at = ls.findIndex((l, i) => i >= from && l.includes(needle));
      if (at < 0) at = ls.findIndex((l) => l.includes(needle));
      out.push({ value: v, line: at + 1 || 1 });
      if (at >= 0) from = at;
    }
    return out;
  }
  // toml、.env：引号里的，或 = 后面没引号的。
  ls.forEach((l, i) => {
    if (/^\s*#/.test(l)) return;
    const re = /["']((?:\.\/)?\.\.[\\/][^"']*)["']|=\s*((?:\.\/)?\.\.[\\/][^\s#"']*)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(l))) {
      let v = m[1] ?? m[2]!;
      if (m[1] !== undefined && l[m.index] === '"') v = v.replace(/\\\\/g, "\\");
      out.push({ value: v, line: i + 1 });
    }
  });
  return out;
}

export async function scanPaths(repo: RepoView, world: World): Promise<Found> {
  const found = emptyFound();
  for (const file of repo.files.keys()) {
    if (!isConfigFile(file)) continue;
    const text = await repo.read(file);
    if (!text || !text.includes("..")) continue;
    for (const ref of findRelativePaths(file, text)) {
      const loc = resolveLocal(world, repo, file, ref.value);
      const ev = [{ repo: repo.name, file, line: ref.line }];
      if (loc.repo === repo) continue;
      if (loc.repo) {
        found.edges.push({
          kind: "path",
          from: loc.repo.name,
          to: repo.name,
          what: loc.sub ? `${loc.sub}` : "（仓库根）",
          files: { from: loc.sub },
          evidence: ev,
          drift: loc.exists ? undefined : { level: "red", text: `${ref.value} 指的地方不存在（${loc.show}）`, fix: `改路径：${repo.name}/${file}:${ref.line}，或在 ${loc.repo.name} 里补上 ${loc.sub}`, label: "不存在" },
        });
      } else if (!loc.exists) {
        found.issues.push({ kind: "path", level: "red", text: `${ref.value} 指的地方不存在（${loc.show}）`, fix: `改路径：${repo.name}/${file}:${ref.line}（那个仓库改过名或没放在旁边？）`, evidence: ev });
      }
    }
  }
  return found;
}
