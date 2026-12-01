// docs：核对仓库里手写的结构图、代码地图有没有过时（设计 §8 最后一条、§10 第 5 步）。
// 这里全是纯函数：找哪些文档、从一行里认出路径 / 仓库名 / 版本号、拿扫到的事实比。跑 git 的在 collect.ts。
// 只报事实，不改文件；每条都带出处、现在写的、应该是什么，起草改法交给用它的 AI。

import { githubSlugs, mentionsName } from "../deps/rules/link.ts";
import type { Edge, Level } from "../deps/types.ts";
import { compareVersions, dirOf, escapeRe, globToRegExp, jsonSelect, lines, looksLike, parseJson, parseVersion, skipPath, slash } from "../deps/util.ts";

/** 默认看的结构文档（存在的才看）；仓库的 `.codeatlas.json` 可以用 `docs: [...]` 改。 */
export const DEFAULT_DOCS = ["docs/system-map.md", "docs/code-map.md", "docs/architecture.md", "ARCHITECTURE.md"];

/** path：路径不存在；name：仓库名对不上；version：版本号过时；relation：图里少了一条强关系（灰，只在 --detail）。 */
export type DocProblem = "path" | "name" | "version" | "relation";

export interface DocFinding {
  kind: DocProblem;
  level: Level;
  /** 哪个仓库的哪份文档、第几行（relation 没有行）。 */
  repo: string;
  file: string;
  line?: number;
  /** 文档里现在写的那几个字（relation 是空的）。 */
  written: string;
  /** 应该是什么；不知道就是「找不到」。 */
  expected: string;
  /** 一句话：哪里对不上。 */
  text: string;
  /** relation：快照里的那条关系（to 用 from）。 */
  edge?: { from: string; to: string; kinds: string[] };
  /** path：在哪个仓库里找的、找的是哪个路径（仓库内路径）。 */
  target?: { repo: string; path: string; dir: boolean };
}

/** 像路径、按字面没找到、但认出来了的（不算过时，只在 --detail 里列）。 */
export interface DocResolved {
  repo: string;
  file: string;
  line: number;
  written: string;
  /** 怎么认出来的：按相对路径（后缀）对上的、在别的仓库里的、不进 git 的。 */
  how: "suffix" | "other-repo" | "ignored";
  /** 对上的是哪些（仓库/路径），最多几个。 */
  matches: string[];
}

export interface DocRef {
  repo: string;
  file: string;
}

export interface DocsReport {
  /** 看了哪些文档。 */
  docs: DocRef[];
  /** 扫了几个仓库。 */
  repos: number;
  /** 过时的（红黄）在前，图里少了的（灰）在后。 */
  findings: DocFinding[];
  /** 按字面找不到、但认出来了的路径（不算过时）。 */
  resolved: DocResolved[];
  /** 顺带说一声的（.codeatlas.json 里列的文档不存在……）。 */
  notes: string[];
}

/** 一个仓库的事实（从集成分支来）。 */
export interface RepoFacts {
  name: string;
  /** 别的叫法：远端的仓库名、发布的包名。 */
  aliases: string[];
  /** 远端的 owner（小写）和仓库名，github 链接比名字时用。 */
  owner?: string;
  remote?: string;
  /** 集成分支上的文件（仓库内路径，斜杠）。 */
  files: string[];
}

/** 一个有版本的名字：现在是多少，哪些写法都算对（依赖钉的标签、副本记的版本）。 */
export interface VersionFact {
  names: string[];
  current: string;
  accepted: string[];
  /**
   * 名字和版本号之间最多隔几个字（不含数字、不跨行）。不写：只认「名字 1.2」「名字（1.2）」「名字@1.2」；
   * `.codeatlas.json` 声明的认「插件接口 PLUGIN_API 1.40」这种（隔 20 个字以内）。
   */
  gap?: number;
  /** 只看这些仓库的文档（不写：所有文档）。 */
  repos?: string[];
  /** 名字分大小写（内置的「API」）。 */
  caseSensitive?: boolean;
}

export interface DocFacts {
  repos: RepoFacts[];
  /** 别的认得的名字（依赖的包名），不当成拼错的仓库名。 */
  known: string[];
  versions: VersionFact[];
  edges: Edge[];
}

export interface DocText extends DocRef {
  text: string;
}

// ---------- 找哪些文档 ----------

/** `.codeatlas.json` 里的 `docs`：字符串数组（路径或 glob）；没写或写错返回 undefined。 */
export function parseDocsConfig(text: string | undefined): string[] | undefined {
  if (!text) return undefined;
  const o = parseJson(text) as { docs?: unknown } | undefined;
  if (!o || typeof o !== "object" || !Array.isArray(o.docs)) return undefined;
  const list = o.docs.filter((x): x is string => typeof x === "string" && !!x.trim()).map((x) => slash(x.trim()).replace(/^\.\//, ""));
  return list.length ? list : undefined;
}

/** `.codeatlas.json` 里的 `versions`：名字 → 从哪个文件读版本（`pattern` 正则的第 1 组，或 `json` 取值路径）。 */
export interface VersionSource {
  name: string;
  file: string;
  pattern?: string;
  json?: string;
}

export function parseVersionsConfig(text: string | undefined): { sources: VersionSource[]; problems: string[] } {
  const sources: VersionSource[] = [];
  const problems: string[] = [];
  const o = text ? (parseJson(text) as { versions?: unknown } | undefined) : undefined;
  if (!o || typeof o !== "object" || o.versions === undefined) return { sources, problems };
  if (!o.versions || typeof o.versions !== "object" || Array.isArray(o.versions)) return { sources, problems: ["versions 要是对象：名字 → { file, pattern }"] };
  for (const [name, v] of Object.entries(o.versions as Record<string, unknown>)) {
    const x = v as Record<string, unknown> | undefined;
    const str = (k: string) => (typeof x?.[k] === "string" && x[k] ? (x[k] as string) : undefined);
    const file = str("file");
    const pattern = str("pattern");
    const json = str("json");
    if (!name.trim() || !file || !(pattern || json)) {
      problems.push(`versions 的「${name}」要有 file，和 pattern 或 json`);
      continue;
    }
    if (pattern) {
      try {
        new RegExp(pattern);
      } catch {
        problems.push(`versions 的「${name}」正则写错了：${pattern}`);
        continue;
      }
    }
    sources.push({ name: name.trim(), file: slash(file).replace(/^\.\//, ""), ...(pattern ? { pattern } : {}), ...(json ? { json } : {}) });
  }
  return { sources, problems };
}

/** 按声明从文件内容里读出版本号；读不到返回 undefined。 */
export function readDeclaredVersion(src: VersionSource, text: string | undefined): string | undefined {
  if (text === undefined) return undefined;
  if (src.pattern) {
    const m = new RegExp(src.pattern).exec(text);
    const v = m?.[1] ?? m?.[0];
    return v?.trim() || undefined;
  }
  const doc = parseJson(text);
  const v = doc === undefined ? undefined : jsonSelect(doc, src.json!)[0];
  return typeof v === "string" || typeof v === "number" ? String(v) : undefined;
}

/** 这个仓库要看哪些文档：列表里每一项是路径或 glob，按列表顺序、去重；missing 是列了但没有的（只算不带 glob 的）。 */
export function pickDocs(files: Iterable<string>, list: string[] = DEFAULT_DOCS): { docs: string[]; missing: string[] } {
  const all = [...files];
  const docs: string[] = [];
  const missing: string[] = [];
  for (const item of list) {
    const re = globToRegExp(item);
    const hits = all.filter((f) => re.test(f)).sort();
    if (!hits.length && !/[*?{]/.test(item)) missing.push(item);
    for (const h of hits) if (!docs.includes(h)) docs.push(h);
  }
  return { docs, missing };
}

// ---------- 从一行里认东西 ----------

/** 常见的文件扩展名：不带 `/` 的写法要有这些才当成路径。 */
const EXT = /\.(?:[cm]?[jt]sx?|json|jsonc|md|mdx|py|toml|ya?ml|css|scss|less|html?|vue|svelte|sh|ps1|bat|cmd|txt|go|rs|java|kt|cs|c|h|cpp|hpp|swift|rb|php|sql|xml|svg|png|ini|cfg|conf|lock)$/i;

export interface PathCandidate {
  /** 原文。 */
  raw: string;
  /** code：反引号里的；link：Markdown 链接的目标；block：代码块（不带语言或 text）里一行开头的。 */
  via: "code" | "link" | "block";
}

/** 不带语言、或者语言是纯文字 / 目录树的代码块：里面一行开头的路径也认。 */
const PLAIN_FENCE = /^(?:|text|txt|plain|plaintext|tree|console)$/i;

export interface DocLine {
  line: number;
  text: string;
  paths: PathCandidate[];
  /** 这一行能不能拿来认名字、版本号（带语言的代码块里不认）。 */
  prose: boolean;
}

/** 按行切开（CRLF、BOM 都行），记下每行里的路径候选；带语言的代码块（```json 等）整段跳过路径。 */
export function docLines(text: string): DocLine[] {
  const out: DocLine[] = [];
  let fence: { mark: string; plain: boolean } | undefined;
  lines(text).forEach((t, i) => {
    const m = /^\s*(`{3,}|~{3,})\s*([\w+-]*)/.exec(t);
    if (m && (!fence || (m[1]![0] === fence.mark[0] && m[1]!.length >= fence.mark.length && !m[2]))) {
      fence = fence ? undefined : { mark: m[1]!, plain: PLAIN_FENCE.test(m[2]!) };
      return;
    }
    const paths: PathCandidate[] = [];
    if (fence) {
      if (!fence.plain) {
        out.push({ line: i + 1, text: t, paths, prose: false });
        return;
      }
      const first = t.replace(/^[\s│├└─|`+\\-]*/, "").split(/\s+/)[0] ?? "";
      if (first.includes("/")) paths.push({ raw: first, via: "block" });
    } else {
      for (const c of t.matchAll(/(`+)([^`]+?)\1(?!`)/g)) paths.push({ raw: c[2]!.trim(), via: "code" });
      for (const l of t.matchAll(/\]\(\s*<?([^)\s>]+)>?(?:\s+["'][^"']*["'])?\s*\)/g)) paths.push({ raw: l[1]!, via: "link" });
    }
    out.push({ line: i + 1, text: t, paths, prose: true });
  });
  return out;
}

/** 整理一个候选：去掉锚点、行号；不像仓库内路径的返回 undefined。 */
export function cleanPath(raw: string, via: PathCandidate["via"]): { path: string; dir: boolean; relative: boolean } | undefined {
  let p = raw.trim();
  if (via === "link") {
    p = p.replace(/[#?].*$/, "");
    try {
      p = decodeURI(p);
    } catch {
      /* 留原样 */
    }
  }
  if (!p || /:\/\/|^mailto:/i.test(p)) return undefined;
  // 网址路径（/api/x、_/static/x）、本机绝对路径、占位、命令行参数都不是仓库内路径。
  if (/^[#/~$@<{\-+!%^&]|^_\//.test(p) || /^[A-Za-z]:[\\/]/.test(p)) return undefined;
  if (/\s|[*?{}[\]<>|=,;'"()]|…|\.\.\.(?!\/)/.test(p)) return undefined;
  p = p.replace(/:\d+(?:[-–]\d+)?(?::\d+)?$/, "").replace(/#L\d+(?:-L?\d+)?$/, "");
  if (p.includes(":")) return undefined;
  p = slash(p);
  const dir = p.endsWith("/");
  p = p.replace(/\/+$/, "");
  if (!p || p === "." || p === "..") return undefined;
  if (!dir && !p.includes("/") && !EXT.test(p)) return undefined;
  const relative = /^\.\.?\//.test(p) || via === "link";
  return { path: p, dir, relative };
}

const lc = (s: string) => s.toLowerCase();

/** 占位的段：xxx、foo、bar、example。 */
const PLACEHOLDER = /^(?:x{2,}|y{2,}|foo|bar|baz|example)$/i;

/** 化简 . 和 ..；跑出仓库根返回 up（跑出去几层）和剩下的段。 */
function normalize(base: string, p: string): { segs: string[]; up: number } {
  const segs = base ? base.split("/") : [];
  let up = 0;
  for (const s of p.split("/")) {
    if (!s || s === ".") continue;
    if (s === "..") {
      if (segs.length) segs.pop();
      else up++;
    } else segs.push(s);
  }
  return { segs, up };
}

interface Index {
  repo: RepoFacts;
  files: Set<string>;
  lower: Map<string, string>;
  dirs: Set<string>;
  lowerDirs: Set<string>;
  byBase: Map<string, string[]>;
  segs: Set<string>;
}

function indexRepo(repo: RepoFacts): Index {
  const files = new Set(repo.files);
  const lower = new Map<string, string>();
  const dirs = new Set<string>();
  const byBase = new Map<string, string[]>();
  const segs = new Set<string>();
  for (const f of repo.files) {
    lower.set(lc(f), f);
    const parts = f.split("/");
    for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join("/"));
    const base = lc(parts[parts.length - 1]!);
    byBase.set(base, [...(byBase.get(base) ?? []), f]);
    for (const s of parts) {
      segs.add(lc(s));
      segs.add(lc(s.replace(/\.[^.]+$/, "")));
    }
  }
  return { repo, files, lower, dirs, lowerDirs: new Set([...dirs].map(lc)), byBase, segs };
}

const hasPath = (ix: Index, p: string) => ix.files.has(p) || ix.dirs.has(p) || ix.lower.has(lc(p)) || ix.lowerDirs.has(lc(p));

/** 后缀对得上的文件或文件夹（代码地图常在小节里写相对路径：「sidecar」那节下写 `src/shared/`）。 */
function bySuffix(ix: Index, p: string): string[] {
  const tail = `/${lc(p)}`;
  const out: string[] = [];
  for (const f of ix.files) if (lc(f).endsWith(tail)) out.push(f);
  for (const d of ix.dirs) if (lc(d).endsWith(tail)) out.push(`${d}/`);
  return out.sort();
}

/** 找不到时猜一个：同名的文件（或文件夹）只有一个就给它。 */
function suggest(ix: Index, p: string, dir: boolean): string | undefined {
  const base = lc(p.split("/").pop()!);
  if (dir) {
    const hits = [...ix.dirs].filter((d) => lc(d.split("/").pop()!) === base);
    return hits.length === 1 ? `${hits[0]}/` : undefined;
  }
  const hits = ix.byBase.get(base) ?? [];
  return hits.length === 1 ? hits[0] : undefined;
}

type PathVerdict =
  | { ok: true; how?: DocResolved["how"]; matches?: string[] }
  | { ok: false; repo: string; path: string; dir: boolean; hint?: string }
  | { name: string; like: string }
  | undefined;

class Checker {
  private ix = new Map<string, Index>();
  private byName = new Map<string, Index>();
  private known = new Set<string>();
  private owners = new Set<string>();
  private versionRes: { fact: VersionFact; re: RegExp }[];
  private facts: DocFacts;

  constructor(facts: DocFacts) {
    this.facts = facts;
    for (const r of facts.repos) {
      const ix = indexRepo(r);
      this.ix.set(r.name, ix);
      for (const n of [r.name, ...r.aliases]) {
        if (!this.byName.has(lc(n))) this.byName.set(lc(n), ix);
        this.known.add(lc(n));
      }
      if (r.owner) this.owners.add(r.owner);
    }
    for (const k of facts.known) this.known.add(lc(k));
    this.versionRes = facts.versions.flatMap((fact) =>
      fact.names.map((n) => {
        // 默认：「名字 1.2.3」「名字（1.2.3）」「名字 (v1.2)」「名字@1.2.3」，名字可以套反引号、加粗；
        // 有 gap：名字后面隔几个字（不含数字、不跨行）以内的版本号。
        const sep = fact.gap ? `[^\\d\\n]{0,${fact.gap}}?` : `(?:\\s*[（(]\\s*|\\s+|@)`;
        const before = /^\w/.test(n) ? `(?<![\\w@/.-])` : "";
        const after = /\w$/.test(n) ? `(?![\\w])` : "";
        return {
          fact,
          re: new RegExp(`${before}((?:\\*\\*|\`)?${escapeRe(n)}${after}(?:\\*\\*|\`)?${sep})(v?\\d+(?:\\.\\d+){1,3})(?![\\w-]|\\.\\d)`, fact.caseSensitive ? "g" : "gi"),
        };
      }),
    );
  }

  /** 和某个扫到的仓库名很像、又不是认得的名字：返回那个仓库名。 */
  likeRepo(token: string, self?: Index): string | undefined {
    const t = lc(token);
    if (this.known.has(t) || self?.segs.has(t)) return undefined;
    for (const r of this.facts.repos) for (const n of [r.name, ...r.aliases]) if (looksLike(token, n)) return r.name;
    return undefined;
  }

  path(c: PathCandidate, doc: DocText): PathVerdict {
    const got = cleanPath(c.raw, c.via);
    if (!got) return undefined;
    const self = this.ix.get(doc.repo);
    if (!self) return undefined;
    const noExt = !got.dir && !EXT.test(got.path);
    // 占位写法（xxx、foo、你的仓库……）不是真路径。
    // 第一段是不带扩展名的中文（「仓库/路径」「仓库名/plugins/a」）也是在说写法。
    if (got.path.split("/").some((seg) => PLACEHOLDER.test(seg)) || /^[^\x00-\x7f/]+\//.test(got.path)) return undefined;
    // 只写文件名（不带 /）：只有 Markdown 链接里的才当成文件；反引号里的多半是在说一类文件（package.json、SOURCE.json）。
    if (!got.path.includes("/") && c.via !== "link") return undefined;

    // 跑到别的仓库里的：../app-core/src/x.ts、或者直接写 app-core/src/x.ts。
    // anchor：写的第一段在这个仓库里对应的文件夹（没扩展名的「a/b」要它存在才当成路径）。
    const tries: { ix: Index; path: string; anchor?: string }[] = [];
    if (got.relative) {
      const { segs, up } = normalize(dirOf(doc.file), got.path);
      if (up > 0) {
        const head = segs[0];
        if (!head) return undefined;
        const other = this.byName.get(lc(head));
        if (!other) {
          const like = this.likeRepo(head);
          return like ? { name: head, like } : undefined;
        }
        if (segs.length === 1) return { ok: true };
        tries.push({ ix: other, path: segs.slice(1).join("/") });
      } else tries.push({ ix: self, path: segs.join("/") });
    } else {
      const { segs, up } = normalize("", got.path);
      if (up > 0 || !segs.length) return undefined;
      const joined = segs.join("/");
      const other = this.byName.get(lc(segs[0]!));
      if (other && other !== self && !self.dirs.has(segs[0]!) && segs.length > 1) tries.push({ ix: other, path: segs.slice(1).join("/"), anchor: segs[1] });
      else {
        tries.push({ ix: self, path: joined, anchor: segs[0] });
        const here = dirOf(doc.file);
        const nearby = normalize(here, got.path);
        if (here && !nearby.up) tries.push({ ix: self, path: nearby.segs.join("/"), anchor: `${here}/${segs[0]}` });
      }
      // 没有扩展名、也不是目录写法的「a/b」：第一段在仓库里有才当成路径（不然多半是分支名、owner/repo）。
      if (noExt && !tries.some((t) => t.anchor && t.ix.dirs.has(t.anchor))) return undefined;
    }
    // 点开头的文件夹、node_modules、dist 不在扫的范围里，不判断。
    if (tries.some((t) => skipPath(`${t.path}/x`))) return undefined;
    if (tries.some((t) => hasPath(t.ix, t.path))) return { ok: true };
    // 按小节写的相对路径：后缀对得上一个或几个文件就算对（链接是按文档位置算的，不放宽）。
    if (c.via !== "link") {
      for (const t of tries) {
        const hits = bySuffix(t.ix, t.path);
        if (hits.length) return { ok: true, how: "suffix", matches: hits.slice(0, 3).map((h) => (t.ix === self ? h : `${t.ix.repo.name}/${h}`)) };
      }
    }
    // 在别的扫到的仓库里有（文档引用兄弟仓库的文件）。
    for (const ix of this.ix.values()) {
      if (tries.some((t) => t.ix === ix)) continue;
      const p = tries[0]!.path;
      const hits = hasPath(ix, p) ? [p] : c.via === "link" ? [] : bySuffix(ix, p);
      if (hits.length) return { ok: true, how: "other-repo", matches: hits.slice(0, 3).map((h) => `${ix.repo.name}/${h}`) };
    }
    const t = tries[0]!;
    const hint = suggest(t.ix, t.path, got.dir);
    return { ok: false, repo: t.ix.repo.name, path: t.path, dir: got.dir, hint: hint && (t.ix === self ? hint : `${t.ix.repo.name}/${hint}`) };
  }

  check(doc: DocText, resolved: DocResolved[] = []): DocFinding[] {
    const out: DocFinding[] = [];
    const self = this.ix.get(doc.repo);
    const at = (line: number) => ({ repo: doc.repo, file: doc.file, line });
    for (const l of docLines(doc.text)) {
      const seen = new Set<string>();
      const once = (k: string) => (seen.has(k) ? false : (seen.add(k), true));
      // 1. 路径不存在
      for (const c of l.paths) {
        const v = this.path(c, doc);
        if (!v) continue;
        if ("name" in v) {
          if (once(`name\0${lc(v.name)}`)) out.push({ kind: "name", level: "red", ...at(l.line), written: v.name, expected: v.like, text: `${v.name} 不是扫到的仓库，像是 ${v.like}（改过名或拼错）` });
        } else if (v.ok) {
          if (v.how && once(`path\0${c.raw}`)) resolved.push({ ...at(l.line), written: c.raw, how: v.how, matches: v.matches ?? [] });
        } else if (once(`path\0${c.raw}`)) {
          const shown = v.repo === doc.repo ? v.path : `${v.repo}/${v.path}`;
          out.push({ kind: "path", level: "yellow", ...at(l.line), written: c.raw, expected: v.hint ?? "找不到", text: `集成分支上没有 ${shown}${v.dir ? "/" : ""}${v.hint ? `，像是 ${v.hint}` : ""}`, target: { repo: v.repo, path: v.path, dir: v.dir } });
        }
      }
      if (!l.prose) continue;
      // 2. 仓库名对不上：github 链接里的仓库名，和带 - _ 的词（app-cor、shared_kit）。
      for (const slug of githubSlugs(l.text)) {
        const [owner, name] = slug.split("/") as [string, string];
        if (this.owners.size && !this.owners.has(lc(owner))) continue;
        const like = this.likeRepo(name);
        if (like && once(`name\0${lc(name)}`)) out.push({ kind: "name", level: "red", ...at(l.line), written: slug, expected: `${owner}/${this.remoteName(like)}`, text: `${slug} 对不上，像是 ${like}（改过名或拼错）` });
      }
      const prose = l.text.replace(/\b[a-z][\w+.-]*:\/\/\S+/gi, " ").replace(/github\.com[:/]\S+/gi, " ");
      for (const m of prose.matchAll(/(?<![\w./@\\-])[A-Za-z][A-Za-z0-9]*(?:[-_][A-Za-z0-9]+)+(?![\w/\\-]|\.\w)/g)) {
        const like = this.likeRepo(m[0], self);
        if (like && once(`name\0${lc(m[0])}`)) out.push({ kind: "name", level: "red", ...at(l.line), written: m[0], expected: like, text: `${m[0]} 不是扫到的仓库，像是 ${like}（改过名或拼错）` });
      }
      // 3. 版本号过时
      for (const { fact, re } of this.versionRes) {
        if (fact.repos && !fact.repos.includes(doc.repo)) continue;
        for (const m of l.text.matchAll(re)) {
          const have = parseVersion(m[2]!);
          if (!have) continue;
          if (fact.accepted.some((a) => sameVersion(a, have))) continue;
          // 同一个版本号被两个名字认到（「插件接口 PLUGIN_API 1.40」）只报一次。
          if (!once(`version\0${m.index! + m[0].length}`)) continue;
          const written = m[0].replace(/\s+/g, " ");
          const name = fact.gap ? fact.names[0]! : m[1]!.replace(/[`*]/g, "").replace(/(?:\s*[（(]\s*|\s+|@)$/, "");
          out.push({ kind: "version", level: "yellow", ...at(l.line), written, expected: `${name} ${fact.current}`, text: `${name} 现在是 ${fact.current}，文档写的 ${m[2]}` });
        }
      }
    }
    return out;
  }

  private remoteName(repo: string): string {
    const r = this.facts.repos.find((x) => x.name === repo)!;
    return r.remote ?? r.name;
  }

  mentions(texts: string[], repo: string): boolean {
    const r = this.facts.repos.find((x) => x.name === repo);
    const names = r ? [r.name, ...r.aliases] : [repo];
    return texts.some((t) => names.some((n) => t.toLowerCase().includes(n.toLowerCase()) && mentionsName(t, n)));
  }
}

function sameVersion(a: string, b: number[]): boolean {
  const v = parseVersion(a);
  return !!v && compareVersions(v, b) === 0;
}

/** 弱的不算：成对、端口、链接。剩下的 dep、copy、path 和仓库声明的都算强关系。 */
const WEAK = new Set(["pair", "port", "link"]);

/**
 * 4. 图里少了：快照里的强关系 A→B，A 和 B 的结构文档里都没提到对方（两边都没有结构文档的不说）。
 * 灰：默认不算问题，只在 --detail 里列。
 */
export function missingRelations(docs: DocText[], facts: DocFacts): DocFinding[] {
  const c = new Checker(facts);
  const byRepo = new Map<string, DocText[]>();
  for (const d of docs) byRepo.set(d.repo, [...(byRepo.get(d.repo) ?? []), d]);
  const pairs = new Map<string, { from: string; to: string; kinds: string[] }>();
  for (const e of facts.edges) {
    if (WEAK.has(e.kind) || e.from === e.to) continue;
    const k = `${e.from}\0${e.to}`;
    const p = pairs.get(k) ?? { from: e.from, to: e.to, kinds: [] };
    if (!p.kinds.includes(e.kind)) p.kinds.push(e.kind);
    pairs.set(k, p);
  }
  const out: DocFinding[] = [];
  for (const p of pairs.values()) {
    const mine = byRepo.get(p.to) ?? [];
    const theirs = byRepo.get(p.from) ?? [];
    if (!mine.length && !theirs.length) continue;
    if (c.mentions(mine.map((d) => d.text), p.from) || c.mentions(theirs.map((d) => d.text), p.to)) continue;
    const where = (mine[0] ?? theirs[0])!;
    const phrase = `${p.to} 用 ${p.from}（${p.kinds.join("、")}）`;
    out.push({ kind: "relation", level: "gray", repo: where.repo, file: where.file, written: "", expected: phrase, text: `图里少了：${phrase}`, edge: p });
  }
  return out;
}

const RANK: Record<Level, number> = { red: 0, yellow: 1, gray: 2 };

/** 核对一批文档：前三种过时一份一份看，第四种看全体；排好序（红、黄、灰，再按文件和行）。resolved 是认出来了、不算过时的路径。 */
export function judgeDocs(docs: DocText[], facts: DocFacts): { findings: DocFinding[]; resolved: DocResolved[] } {
  const c = new Checker(facts);
  const resolved: DocResolved[] = [];
  const found = [...docs.flatMap((d) => c.check(d, resolved)), ...missingRelations(docs, facts)];
  return {
    findings: found.sort((a, b) => RANK[a.level] - RANK[b.level] || a.repo.localeCompare(b.repo) || a.file.localeCompare(b.file) || (a.line ?? 0) - (b.line ?? 0)),
    resolved,
  };
}
