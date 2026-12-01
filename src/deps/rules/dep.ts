// dep 代码依赖（§3.1）：package.json（各层的，workspaces 也就都扫到了）、pyproject.toml、requirements*.txt。
// 认 git 地址、github: 简写、file: 路径、release 的 tgz，或者名字对得上别的本地仓库的包名。

import type { Found, World } from "../context.ts";
import { emptyFound, resolveLocal } from "../context.ts";
import type { RepoView } from "../gitview.ts";
import { compareVersions, isExactVersion, latestVersionTag, lineOf, lines, looksLike, parseJson, parseVersion, slugKey } from "../util.ts";

export type DepSpec =
  | { type: "git"; slug: string; ref?: string }
  | { type: "file"; path: string }
  | { type: "range"; range: string };

/** npm 的依赖写法 → 是什么。 */
export function parseNpmSpec(spec: string): DepSpec {
  const s = spec.trim();
  const file = /^(?:file|link|portal):(.+)$/.exec(s);
  if (file) return { type: "file", path: file[1]!.replace(/^\/\/(?=\.)/, "") };
  if (/^\.{1,2}[\\/]/.test(s)) return { type: "file", path: s };
  const [body, hash] = splitHash(s);
  const gh = /^(?:github|gitlab|bitbucket):([^/\s]+)\/([^/\s]+?)(?:\.git)?$/.exec(body);
  if (gh) return { type: "git", slug: `${gh[1]}/${gh[2]}`, ref: hash };
  const short = /^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/.exec(body);
  if (short && !body.startsWith("@")) return { type: "git", slug: `${short[1]}/${short[2]}`.replace(/\.git$/, ""), ref: hash };
  const rel = /^https?:\/\/[^/]+\/([^/]+)\/([^/]+)\/releases\/download\/([^/]+)\/[^/]+$/.exec(body);
  if (rel) return { type: "git", slug: `${rel[1]}/${rel[2]}`, ref: decodeURIComponent(rel[3]!) };
  const codeload = /^https?:\/\/codeload\.[^/]+\/([^/]+)\/([^/]+)\/tar\.gz\/(.+)$/.exec(body);
  if (codeload) return { type: "git", slug: `${codeload[1]}/${codeload[2]}`, ref: codeload[3] };
  const git = /^(?:git\+)?(?:https?|ssh|git):\/\/(?:[^@/]+@)?[^/:]+(?::\d+)?[/:]([^/]+)\/([^/#]+?)(?:\.git)?$/.exec(body) ?? /^(?:git\+ssh:\/\/)?git@[^:/]+[:/]([^/]+)\/([^/#]+?)(?:\.git)?$/.exec(body);
  if (git) return { type: "git", slug: `${git[1]}/${git[2]}`, ref: hash };
  return { type: "range", range: s };
}

function splitHash(s: string): [string, string | undefined] {
  const i = s.indexOf("#");
  return i < 0 ? [s, undefined] : [s.slice(0, i), s.slice(i + 1) || undefined];
}

export interface DepEntry {
  name: string;
  spec: DepSpec;
  /** 原文（找行号用）。 */
  raw: string;
}

const SECTIONS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"];

export function npmDeps(text: string): { name?: string; version?: string; deps: DepEntry[] } {
  const pkg = parseJson(text) as Record<string, unknown> | undefined;
  if (!pkg || typeof pkg !== "object") return { deps: [] };
  const deps: DepEntry[] = [];
  for (const sec of SECTIONS) {
    const o = pkg[sec];
    if (!o || typeof o !== "object") continue;
    for (const [name, v] of Object.entries(o as Record<string, unknown>)) {
      if (typeof v === "string") deps.push({ name, spec: parseNpmSpec(v), raw: `"${name}"` });
    }
  }
  return { name: typeof pkg.name === "string" ? pkg.name : undefined, version: typeof pkg.version === "string" ? pkg.version : undefined, deps };
}

/** Python 的 git 地址：git+https://host/o/r.git@ref#egg=x、git+ssh://git@host/o/r@ref。 */
export function parsePyGit(url: string): DepSpec | undefined {
  const m = /git\+(?:https?|ssh|git):\/\/(?:[^@/]+@)?[^/:]+(?::\d+)?[/:]([^/]+)\/([^/@#\s"']+?)(?:\.git)?(?:@([^#\s"';]+))?(?:#|$|[\s"';])/.exec(url + " ");
  return m ? { type: "git", slug: `${m[1]}/${m[2]}`, ref: m[3] } : undefined;
}

/** pyproject.toml、requirements*.txt：逐行找 git 地址、file: 和 path = "…"。 */
export function pyDeps(text: string): { name?: string; deps: (DepEntry & { line: number })[] } {
  const deps: (DepEntry & { line: number })[] = [];
  let name: string | undefined;
  let section = "";
  lines(text).forEach((raw, i) => {
    const l = raw.replace(/^\s*#.*$/, "").replace(/\s+#(?!egg=).*$/, "").trim();
    const sec = /^\[([^\]]+)\]/.exec(l);
    if (sec) section = sec[1]!;
    if (!name && /^(project|tool\.poetry)$/.test(section)) {
      const n = /^name\s*=\s*["']([^"']+)["']/.exec(l);
      if (n) name = n[1];
    }
    const pkgName = /^["']?([A-Za-z0-9_.-]+)/.exec(l.replace(/^-e\s+/, ""))?.[1] ?? "";
    const git = parsePyGit(l);
    if (git) {
      deps.push({ name: /#egg=([\w.-]+)/.exec(l)?.[1] ?? pkgName, spec: git, raw: raw.trim(), line: i + 1 });
      return;
    }
    const file = /file:(?:\/\/)?([^\s"';,]+)/.exec(l) ?? /\bpath\s*=\s*["']([^"']+)["']/.exec(l) ?? /^-e\s+(\.{1,2}[\\/][^\s]*)/.exec(l);
    if (file) {
      const fromPath = file[1]!.replace(/[\\/]+$/, "").split(/[\\/]/).pop()!;
      deps.push({ name: /^-e\s/.test(l) || /^\./.test(pkgName) ? fromPath : pkgName, spec: { type: "file", path: file[1]! }, raw: raw.trim(), line: i + 1 });
    }
  });
  return { name, deps };
}

function isDepFile(f: string): "npm" | "py" | undefined {
  const base = f.slice(f.lastIndexOf("/") + 1);
  if (base === "package.json") return "npm";
  if (base === "pyproject.toml" || /^requirements[\w.-]*\.txt$/.test(base)) return "py";
  return undefined;
}

/** 每个仓库自己发布的包名（package.json 的 name、pyproject 的 name）。 */
export async function packageNames(repo: RepoView): Promise<string[]> {
  const out: string[] = [];
  for (const f of repo.files.keys()) {
    const t = isDepFile(f);
    if (!t) continue;
    const text = await repo.read(f);
    if (!text) continue;
    const n = t === "npm" ? npmDeps(text).name : pyDeps(text).name;
    if (n) out.push(n);
  }
  return out;
}

/** 依赖的标签是不是对方最新的（只比确定的版本标签）。 */
export function tagDrift(ref: string | undefined, latest: string | undefined): { have: string; latest: string } | undefined {
  if (!ref || !latest) return undefined;
  const r = ref.replace(/^semver:/, "");
  if (!isExactVersion(r)) return undefined;
  const a = parseVersion(r);
  const b = parseVersion(latest);
  if (!a || !b || compareVersions(a, b) >= 0) return undefined;
  return { have: r, latest };
}

/**
 * git 依赖指的是哪个扫到的仓库。名字一样就是；对不上时，名字差不多、或者依赖名就是那个仓库的包名，
 * 也连上，但记成「改过名」（GitHub 会跳转，装得上，但写的是旧名字）。
 */
export function matchGitTarget(world: World, slug: string, depName: string, pkgOwners: Map<string, string>): { repo: RepoView; renamed: boolean } | undefined {
  const exact = world.bySlug(slug);
  if (exact) return { repo: exact, renamed: false };
  const [owner, name] = slug.split("/") as [string, string];
  if (!world.owners.has(owner.toLowerCase())) {
    const byName = world.byName(name);
    if (byName) return { repo: byName, renamed: false };
  }
  const like = world.repos.find((r) => looksLike(name, r.remote ? slugKey(r.remote).split("/")[1]! : r.name));
  if (like) return { repo: like, renamed: true };
  const owner2 = pkgOwners.get(depName);
  const byPkg = owner2 ? world.byName(owner2) : undefined;
  return byPkg ? { repo: byPkg, renamed: true } : undefined;
}

export async function scanDeps(repo: RepoView, world: World, pkgOwners: Map<string, string>, tagCache: Map<string, Promise<string[]>>): Promise<Found> {
  const found = emptyFound();
  const tagsOf = (r: RepoView) => {
    let p = tagCache.get(r.name);
    if (!p) {
      p = r.tags();
      tagCache.set(r.name, p);
    }
    return p;
  };
  for (const file of repo.files.keys()) {
    const t = isDepFile(file);
    if (!t) continue;
    const text = await repo.read(file);
    if (!text) continue;
    const entries = t === "npm" ? npmDeps(text).deps.map((d) => ({ ...d, line: lineOf(text, d.raw) })) : pyDeps(text).deps;
    for (const d of entries) {
      const ev = [{ repo: repo.name, file, line: d.line }];
      const sp = d.spec;
      if (sp.type === "git") {
        const m = matchGitTarget(world, sp.slug, d.name, pkgOwners);
        if (!m || m.repo === repo) continue;
        const target = m.repo;
        const what = `${d.name}${sp.ref ? `#${sp.ref}` : ""}`;
        if (m.renamed) {
          const now = target.remote ? target.remote.split("/").slice(1).join("/") : target.name;
          found.issues.push({
            kind: "dep",
            level: "red",
            text: `${repo.name} 的 ${d.name} 写的是旧名字 ${sp.slug}，扫到的仓库叫 ${now}（改过名？）`,
            fix: `改成 ${now}：${repo.name}/${file}（现在写的 ${sp.slug}）`,
            evidence: ev,
            target: target.name,
          });
        }
        const tags = await tagsOf(target);
        const latest = latestVersionTag(tags);
        const behind = tagDrift(sp.ref, latest);
        if (sp.ref && isExactVersion(sp.ref.replace(/^semver:/, "")) && !tags.length) {
          found.notes.push(`${target.name} 本地没标签，比不了 ${repo.name} 用的 ${d.name}#${sp.ref} 是不是最新`);
        }
        found.edges.push({
          kind: "dep",
          from: target.name,
          to: repo.name,
          what,
          evidence: ev,
          drift: behind && {
            level: "yellow",
            text: `用的 ${behind.have}，${target.name} 最新是 ${behind.latest}`,
            fix: `改成 #${behind.latest}：${repo.name}/${file}（${d.name}），再装一次依赖`,
            label: `${behind.have}→${behind.latest}`,
          },
        });
      } else if (sp.type === "file") {
        const loc = resolveLocal(world, repo, file, sp.path, ["file"]);
        if (loc.repo === repo) continue;
        if (loc.repo) {
          found.edges.push({
            kind: "dep",
            from: loc.repo.name,
            to: repo.name,
            what: `${d.name}（${sp.path}）`,
            files: { from: loc.sub },
            evidence: ev,
            drift: loc.exists ? undefined : { level: "red", text: `${sp.path} 指的地方不存在`, fix: `改路径：${repo.name}/${file}（${d.name}），或者把 ${loc.repo.name} 放回原来的位置`, label: "不存在" },
          });
        } else if (!loc.exists) {
          found.issues.push({ kind: "dep", level: "red", text: `${d.name} 的路径 ${sp.path} 指的地方不存在（${loc.show}）`, fix: `改路径：${repo.name}/${file}（${d.name}）`, evidence: ev });
        }
      } else {
        const owner = pkgOwners.get(d.name);
        if (!owner || owner === repo.name) continue;
        found.edges.push({ kind: "dep", from: owner, to: repo.name, what: `${d.name}@${sp.range}`, evidence: ev });
      }
    }
  }
  return found;
}
