// pair 成对的文件（§3.1）：注释、文档里「改一边要改另一边」「和 X 一样」「照 X 复制」这类话后面跟着另一个仓库的路径
// （`仓库名/路径`、`../仓库名/路径`、github.com/<owner>/<仓库>/blob/<分支>/<路径>），两个文件连成一对；
// 也认 `.codeatlas.json` 里写明的 `{ "type": "pair", "file": "…", "with": "仓库/路径" }`。
// 两边最后一次修改隔得久（> PAIR_STALE_DAYS 天）或内容差得多（同一种文件、一样的行 < PAIR_MIN_SIMILAR）：黄。
// 只比代码文件之间的（说法写在代码注释里、两边都不是文档），和 `.codeatlas.json` 写明的；
// 文档（.md 等）里的「和 X 一样」只连关系、不比、不报黄（两篇说明本来就不该逐行一样）。

import type { Found, World } from "../context.ts";
import { emptyFound } from "../context.ts";
import type { RepoView } from "../gitview.ts";
import type { Drift, Evidence } from "../types.ts";
import { lines, slash } from "../util.ts";

/** 认「成对」的说法（不分大小写，包含就算）。这一行里还要有另一个仓库的路径才连。 */
export const PAIR_KEYWORDS = [
  "keep in sync with",
  "kept in sync with",
  "in sync with",
  "sync with",
  "mirrors",
  "mirror of",
  "mirrored from",
  "copied from",
  "copy of",
  "same as",
  "must match",
  "keep consistent with",
  "改一边要改另一边",
  "要改另一边",
  "保持一致",
  "保持同步",
  "同步",
  "一样",
  "照着",
  "复制",
  "抄自",
];

/** 两边最后一次修改隔多少天以上算「隔得久」。 */
export const PAIR_STALE_DAYS = 14;
/** 同一种文件，一样的行占比低于这个算「内容差得多」。 */
export const PAIR_MIN_SIMILAR = 0.5;

/** 算文档的扩展名；没有扩展名的 README、CHANGELOG 这类也算。 */
export const DOC_EXTS = [".md", ".markdown", ".mdx", ".txt", ".rst", ".adoc", ".org", ".html", ".htm"];
const DOC_NAMES = /^(readme|changelog|changes|history|license|licence|notice|authors|contributing|todo)$/i;

export function isDocFile(path: string): boolean {
  const base = path.slice(path.lastIndexOf("/") + 1);
  const i = base.lastIndexOf(".");
  if (i <= 0) return DOC_NAMES.test(base);
  return DOC_EXTS.includes(base.slice(i).toLowerCase()) || DOC_NAMES.test(base.slice(0, i));
}

const EXCLUDE = [":(exclude,glob)**/*-lock.json", ":(exclude,glob)**/*.lock", ":(exclude,glob)**/pnpm-lock.yaml", ":(exclude,glob)**/SOURCE.json", ":(exclude).codeatlas.json"];

export interface PairRule {
  type: "pair";
  /** 这个仓库里的文件。 */
  file: string;
  /** 另一边：`仓库名/路径`。 */
  with: string;
}

export interface PathMention {
  /** 写的仓库名（还没对到扫到的仓库）。 */
  repo: string;
  path: string;
}

const TOKEN = /[^\s"'`()<>[\]{}，。、：；（）！？,;|*]+/g;
const BLOB = /github\.com\/[^/\s]+\/([^/\s]+)\/(?:blob|tree)\/[^/\s]+\/([^\s"'`()<>#?]+)/g;

/**
 * 一行里所有「仓库名/路径」：`app-core/src/a.ts`、`../app-core/src/a.ts`、`..\app-core\src\a.ts`、
 * github.com/<owner>/<仓库>/blob/<分支>/<路径>。去掉结尾的行号（`:12`、`#L12`）和标点。
 * 只认第一段是 isRepo 认得的名字、后面还有路径的。
 */
export function pathMentions(text: string, isRepo: (name: string) => boolean): PathMention[] {
  const out: PathMention[] = [];
  const seen = new Set<string>();
  const push = (repo: string, path: string) => {
    const p = path.replace(/#L\d+(-L?\d+)?$/i, "").replace(/:\d+(:\d+)?$/, "").replace(/[.:]+$/, "").replace(/\/+$/, "");
    if (!p) return;
    const k = `${repo.toLowerCase()}\0${p}`;
    if (seen.has(k)) return;
    seen.add(k);
    out.push({ repo, path: p });
  };
  const rest = text.replace(BLOB, (_, repo: string, path: string) => {
    if (isRepo(repo.replace(/\.git$/, ""))) push(repo.replace(/\.git$/, ""), path);
    return " ";
  });
  for (const m of rest.matchAll(TOKEN)) {
    const tok = slash(m[0]);
    if (!tok.includes("/") || /^[a-z]+:\/\//i.test(tok)) continue;
    const segs = tok.replace(/^(?:\.{1,2}\/)+/, "").split("/").filter(Boolean);
    if (segs.length < 2 || !isRepo(segs[0]!)) continue;
    push(segs[0]!, segs.slice(1).join("/"));
  }
  return out;
}

/** 两份文本里一样的行（去掉首尾空白、空行）占多少（Dice 系数，0–1）。 */
export function similarity(a: string, b: string): number {
  const bag = (t: string) => {
    const m = new Map<string, number>();
    for (const l of lines(t)) {
      const k = l.trim();
      if (k) m.set(k, (m.get(k) ?? 0) + 1);
    }
    return m;
  };
  const x = bag(a);
  const y = bag(b);
  let nx = 0;
  let ny = 0;
  let both = 0;
  for (const v of x.values()) nx += v;
  for (const v of y.values()) ny += v;
  if (!nx && !ny) return 1;
  for (const [k, v] of x) both += Math.min(v, y.get(k) ?? 0);
  return (2 * both) / (nx + ny);
}

const ext = (f: string) => {
  const base = f.slice(f.lastIndexOf("/") + 1);
  const i = base.lastIndexOf(".");
  return i <= 0 ? base : base.slice(i).toLowerCase();
};

export interface PairSide {
  /** 「仓库/路径」。 */
  at: string;
  /** 最后一次修改（秒）。 */
  time?: number;
  text?: string;
}

/** 两边隔得久或内容差得多：黄，「怎么修」是照新的改旧的。 */
export function pairDrift(a: PairSide, b: PairSide, opts: { staleDays?: number; minSimilar?: number } = {}): Drift | undefined {
  const staleDays = opts.staleDays ?? PAIR_STALE_DAYS;
  const minSimilar = opts.minSimilar ?? PAIR_MIN_SIMILAR;
  const texts: string[] = [];
  let label: string | undefined;
  const [older, newer] = (a.time ?? 0) <= (b.time ?? 0) ? [a, b] : [b, a];
  if (a.time !== undefined && b.time !== undefined) {
    const days = Math.floor(Math.abs(a.time - b.time) / 86400);
    if (days > staleDays) {
      texts.push(`两边最后一次修改差 ${days} 天，${newer.at} 新`);
      label = `差 ${days} 天`;
    }
  }
  if (a.text !== undefined && b.text !== undefined && ext(a.at) === ext(b.at)) {
    const sim = similarity(a.text, b.text);
    if (sim < minSimilar) {
      const pct = Math.round(sim * 100);
      texts.push(`内容只有 ${pct}% 的行一样`);
      label ??= `${pct}% 一样`;
    }
  }
  if (!texts.length) return undefined;
  const fix = older.time === newer.time ? `对一遍：${a.at} 和 ${b.at}` : `改 ${older.at}：照 ${newer.at}`;
  return { level: "yellow", text: texts.join("；"), fix, ...(label ? { label } : {}) };
}

interface Side {
  repo: RepoView;
  path: string;
}

const key = (s: Side) => `${s.repo.name}/${s.path}`;

/** 文件在不在：是文件返回 "file"，是文件夹返回 "dir"。 */
function kindOf(r: RepoView, path: string): "file" | "dir" | undefined {
  if (r.files.has(path)) return "file";
  const pre = `${path}/`;
  for (const f of r.files.keys()) if (f.startsWith(pre)) return "dir";
  return undefined;
}

async function sideFacts(s: Side, isFile: boolean): Promise<PairSide> {
  const [time, text] = await Promise.all([s.repo.lastChanged(s.path), isFile ? s.repo.read(s.path) : Promise.resolve(undefined)]);
  return { at: key(s), time, text };
}

export async function scanPairs(repo: RepoView, world: World, rules: PairRule[] = []): Promise<Found> {
  const found = emptyFound();
  // compare：要不要比修改时间和内容（写明的、或代码注释里说的代码文件对）。
  const pairs = new Map<string, { a: Side; b: Side; evidence: Evidence[]; compare: boolean }>();
  const add = (x: Side, y: Side, ev: Evidence, compare: boolean) => {
    const [a, b] = key(x) <= key(y) ? [x, y] : [y, x];
    const k = `${key(a)}\0${key(b)}`;
    const cur = pairs.get(k) ?? { a, b, evidence: [], compare: false };
    if (!cur.evidence.some((e) => e.repo === ev.repo && e.file === ev.file && e.line === ev.line)) cur.evidence.push(ev);
    cur.compare ||= compare;
    pairs.set(k, cur);
  };
  const isRepo = (n: string) => !!world.byName(n);

  // 注释、文档里的说法
  const hits = await repo.grep(PAIR_KEYWORDS, { fixed: true, ignoreCase: true, pathspec: [".", ...EXCLUDE] });
  for (const h of hits) {
    if (!h.text.includes("/") && !h.text.includes("\\")) continue;
    const ms = pathMentions(h.text, isRepo).map((m) => ({ repo: world.byName(m.repo)!, path: m.path }));
    const others = ms.filter((m) => m.repo !== repo);
    if (!others.length) continue;
    const ev = { repo: repo.name, file: h.file, line: h.line };
    const sides: Side[] = ms.length >= 2 ? [ms[0]!, ms[1]!] : [{ repo, path: h.file }, others[0]!];
    const missing = sides.find((s) => !kindOf(s.repo, s.path));
    if (missing) {
      found.notes.push(`${repo.name}/${h.file}:${h.line} 说和 ${key(missing)} 成对，那边没有这个文件`);
      continue;
    }
    if (sides[0]!.repo === sides[1]!.repo) continue;
    const code = !isDocFile(h.file) && sides.every((x) => !isDocFile(x.path));
    add(sides[0]!, sides[1]!, ev, code);
  }

  // .codeatlas.json 里写明的
  const rulesText = rules.length ? await repo.read(".codeatlas.json") : undefined;
  for (const r of rules) {
    const segs = slash(r.with).replace(/^(?:\.{1,2}\/)+/, "").split("/").filter(Boolean);
    const other = segs.length >= 2 ? world.byName(segs[0]!) : undefined;
    const line = rulesText ? lines(rulesText).findIndex((l) => l.includes(JSON.stringify(r.with))) + 1 || undefined : undefined;
    const ev: Evidence = { repo: repo.name, file: ".codeatlas.json", ...(line ? { line } : {}) };
    if (!other) {
      found.notes.push(`${repo.name}/.codeatlas.json：pair 的 with（${r.with}）要写成「仓库名/路径」，仓库要在这次扫的里面`);
      continue;
    }
    const self: Side = { repo, path: slash(r.file).replace(/^\.\//, "") };
    const that: Side = { repo: other, path: segs.slice(1).join("/") };
    const gone = [self, that].filter((s) => !kindOf(s.repo, s.path));
    if (gone.length) {
      found.issues.push({ kind: "pair", level: "yellow", text: `写明成对的 ${gone.map(key).join("、")} 不存在`, fix: `改 ${repo.name}/.codeatlas.json 里的路径`, evidence: [ev] });
      continue;
    }
    if (other === repo) continue;
    add(self, that, ev, true);
  }

  for (const { a, b, evidence, compare } of pairs.values()) {
    let drift: Drift | undefined;
    if (compare) {
      const bothFiles = kindOf(a.repo, a.path) === "file" && kindOf(b.repo, b.path) === "file";
      const [fa, fb] = await Promise.all([sideFacts(a, bothFiles), sideFacts(b, bothFiles)]);
      drift = pairDrift(fa, fb);
    }
    found.edges.push({
      kind: "pair",
      from: a.repo.name,
      to: b.repo.name,
      what: `${a.path} ↔ ${b.path}`,
      files: { from: a.path, to: b.path },
      evidence,
      ...(drift ? { drift } : {}),
    });
  }
  return found;
}
