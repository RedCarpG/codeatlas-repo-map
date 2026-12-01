// link 跨仓库链接（§3.1）：文档、代码里的 github.com/<owner>/<仓库>，和 Markdown 里直接写的仓库名。
// 同一个 owner 下、名字和某个扫到的仓库差一两个字：红（改过名或拼错）；同 owner 但没扫到的：灰。

import type { Found, World } from "../context.ts";
import { emptyFound } from "../context.ts";
import type { GrepHit, RepoView } from "../gitview.ts";
import type { Evidence } from "../types.ts";
import { escapeRe, looksLike, slugKey } from "../util.ts";

const URL_GREP = "github\\.com[:/][A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+";
const URL_RE = /github\.com[:/]([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)/g;
/** 锁文件、依赖清单不看（dep 那边已经算过）。 */
const EXCLUDE = [":(exclude,glob)**/*-lock.json", ":(exclude,glob)**/*.lock", ":(exclude,glob)**/pnpm-lock.yaml", ":(exclude,glob)**/package.json", ":(exclude,glob)**/requirements*.txt", ":(exclude,glob)**/pyproject.toml"];

/** 一行里所有 github.com/owner/repo → "owner/repo"（去掉 .git 和句尾的点）。 */
export function githubSlugs(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(URL_RE)) {
    const repo = m[2]!.replace(/\.git$/, "").replace(/\.+$/, "");
    if (repo) out.push(`${m[1]}/${repo}`);
  }
  return out;
}

/** text 里有没有单独的 name（前后不是字母数字 - _）。 */
export function mentionsName(text: string, name: string): boolean {
  return new RegExp(`(^|[^A-Za-z0-9_-])${escapeRe(name)}($|[^A-Za-z0-9_-])`, "i").test(text);
}

export async function scanLinks(repo: RepoView, world: World): Promise<Found> {
  const found = emptyFound();
  const self = repo.remote ? slugKey(repo.remote) : undefined;
  const linked = new Map<string, Evidence[]>();
  const unknown = new Map<string, Evidence[]>();
  const add = (m: Map<string, Evidence[]>, k: string, e: Evidence) => {
    const list = m.get(k) ?? [];
    if (!list.some((x) => x.file === e.file && x.line === e.line)) list.push(e);
    m.set(k, list);
  };

  const hits: GrepHit[] = await repo.grep([URL_GREP], { pathspec: [".", ...EXCLUDE] });
  for (const h of hits) {
    for (const slug of githubSlugs(h.text)) {
      const key = slug.toLowerCase();
      if (key === self) continue;
      const ev = { repo: repo.name, file: h.file, line: h.line };
      const target = world.bySlug(key);
      if (target) {
        if (target !== repo) add(linked, target.name, ev);
      } else if (world.owners.has(key.split("/")[0]!)) add(unknown, slug, ev);
    }
  }

  // Markdown 里直接写别的仓库的名字。
  const others = world.repos.filter((r) => r !== repo && r.name.length >= 4);
  if (others.length) {
    const nameHits = await repo.grep(others.map((r) => r.name), { fixed: true, pathspec: ["*.md"] });
    for (const h of nameHits) {
      for (const r of others) {
        if (h.text.toLowerCase().includes(r.name.toLowerCase()) && mentionsName(h.text, r.name)) add(linked, r.name, { repo: repo.name, file: h.file, line: h.line });
      }
    }
  }

  for (const [name, evidence] of linked) found.edges.push({ kind: "link", from: name, to: repo.name, what: "链接、提到", evidence });

  for (const [slug, evidence] of unknown) {
    const name = slug.split("/")[1]!;
    const like = world.repos.find((r) => looksLike(name, r.remote ? slugKey(r.remote).split("/")[1]! : r.name));
    if (like) {
      found.issues.push({
        kind: "link",
        level: "red",
        text: `${slug} 对不上，像是 ${like.name}（改过名或拼错）`,
        fix: `改成 ${like.remote ? like.remote.split("/").slice(1).join("/") : like.name}：${repo.name} 里 ${evidence.length} 处 ${slug}`,
        evidence,
        target: like.name,
      });
    } else {
      found.issues.push({ kind: "link", level: "gray", text: `指向没扫到的仓库 ${slug}`, target: slug, fix: `确认 ${slug} 还在；改过名就改链接，要看它就把它的文件夹加进来`, evidence });
    }
  }
  return found;
}
