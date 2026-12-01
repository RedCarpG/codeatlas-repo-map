// 依赖扫描用的纯函数：路径、glob、JSON 取值、版本、行号、远端地址。都不碰文件和 git，好测。

/** 反斜杠换成斜杠（Windows 路径、配置里写的 ..\\x）。 */
export function slash(p: string): string {
  return p.replace(/\\/g, "/");
}

/** 去掉 BOM、统一换行，按行切开。 */
export function lines(text: string): string[] {
  return text.replace(/^﻿/, "").split(/\r?\n/);
}

/** 第一处出现 needle 的行号（从 1 起）；没找到返回 undefined。 */
export function lineOf(text: string, needle: string, from = 1): number | undefined {
  const ls = lines(text);
  for (let i = Math.max(0, from - 1); i < ls.length; i++) if (ls[i]!.includes(needle)) return i + 1;
  if (from > 1) return lineOf(text, needle, 1);
  return undefined;
}

/** 解析 JSON（容忍 BOM）；坏的返回 undefined。 */
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text.replace(/^﻿/, ""));
  } catch {
    return undefined;
  }
}

// ---------- 跳过哪些文件（§3） ----------

export const MAX_FILE_BYTES = 1024 * 1024;
const SKIP_DIRS = new Set(["node_modules", "dist"]);

/** 跳过 node_modules、dist、点开头的文件夹（文件本身点开头不跳：.env.example、.codeatlas.json）。 */
export function skipPath(path: string): boolean {
  const parts = path.split("/");
  for (let i = 0; i < parts.length - 1; i++) {
    const p = parts[i]!;
    if (SKIP_DIRS.has(p) || p.startsWith(".")) return true;
  }
  return false;
}

// ---------- 路径 ----------

function isAbs(p: string): boolean {
  return p.startsWith("/") || /^[A-Za-z]:\//.test(p) || p.startsWith("//");
}

/** 把 rel 接到 base 后面并化简 . 和 ..（两边都先换成斜杠）。rel 是绝对路径就直接化简它。 */
export function joinPath(base: string, rel: string): string {
  const b = slash(base);
  const r = slash(rel);
  const full = isAbs(r) ? r : `${b.replace(/\/+$/, "")}/${r}`;
  const m = /^([A-Za-z]:|\/\/[^/]+\/[^/]+|)(\/?)(.*)$/.exec(full)!;
  const root = m[1]! + m[2]!;
  const out: string[] = [];
  for (const seg of m[3]!.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") out.pop();
    else out.push(seg);
  }
  return root + out.join("/");
}

/** Windows 上不分大小写。 */
function samePathKey(p: string): string {
  return /^[A-Za-z]:\//.test(p) || p.startsWith("//") ? p.toLowerCase() : p;
}

/** abs 在 dir 里面（或就是 dir）时返回仓库内的相对路径（"" 表示就是 dir），不在就 undefined。 */
export function relativeInside(dir: string, abs: string): string | undefined {
  const d = samePathKey(slash(dir).replace(/\/+$/, ""));
  const a = samePathKey(slash(abs));
  if (a === d) return "";
  if (a.startsWith(d + "/")) return slash(abs).slice(d.length + 1);
  return undefined;
}

export function dirOf(path: string): string {
  const i = path.lastIndexOf("/");
  return i < 0 ? "" : path.slice(0, i);
}

// ---------- glob ----------

/** 小 glob：`**` 跨文件夹，`*`、`?` 不跨，`{a,b}` 任选。匹配仓库内的相对路径。 */
export function globToRegExp(glob: string): RegExp {
  let re = "";
  const g = slash(glob).replace(/^\.\//, "");
  for (let i = 0; i < g.length; i++) {
    const c = g[i]!;
    if (c === "*") {
      if (g[i + 1] === "*") {
        const slashAfter = g[i + 2] === "/";
        re += slashAfter ? "(?:.*/)?" : ".*";
        i += slashAfter ? 2 : 1;
      } else re += "[^/]*";
    } else if (c === "?") re += "[^/]";
    else if (c === "{") {
      const end = g.indexOf("}", i);
      if (end < 0) re += "\\{";
      else {
        re += "(?:" + g.slice(i + 1, end).split(",").map(escapeRe).join("|") + ")";
        i = end;
      }
    } else re += escapeRe(c);
  }
  return new RegExp(`^${re}$`);
}

export function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}

// ---------- JSON 取值 ----------

/**
 * 小 JSON 路径：`a.b`、`a[*]`、`a[0]`、`a.*`（对象的所有值）、`$`（整个文件）。
 * 返回所有取到的值（`[*]` 会展开成多个）。
 */
export function jsonSelect(doc: unknown, path: string): unknown[] {
  const tokens = tokenize(path);
  let cur: unknown[] = [doc];
  for (const t of tokens) {
    const next: unknown[] = [];
    for (const v of cur) {
      if (t === "*") {
        if (Array.isArray(v)) next.push(...v);
        else if (v && typeof v === "object") next.push(...Object.values(v));
      } else if (typeof t === "number") {
        if (Array.isArray(v) && t < v.length) next.push(v[t]);
      } else if (v && typeof v === "object" && !Array.isArray(v) && Object.hasOwn(v, t)) {
        next.push((v as Record<string, unknown>)[t]);
      }
    }
    cur = next;
  }
  return cur.filter((v) => v !== undefined);
}

function tokenize(path: string): (string | number)[] {
  const out: (string | number)[] = [];
  const p = path.trim().replace(/^\$\.?/, "");
  const re = /([^.[\]]+)|\[(\*|\d+|"[^"]*"|'[^']*')\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(p))) {
    if (m[1] !== undefined) out.push(m[1] === "*" ? "*" : m[1]);
    else {
      const inner = m[2]!;
      if (inner === "*") out.push("*");
      else if (/^\d+$/.test(inner)) out.push(Number(inner));
      else out.push(inner.slice(1, -1));
    }
  }
  return out;
}

// ---------- 版本 ----------

/** "v1.2.3"、"1.45"、"semver:^1.2" → [1,2,3]；认不出返回 undefined。 */
export function parseVersion(s: string): number[] | undefined {
  const m = /^(?:semver:)?[\^~=v]*\s*(\d+(?:\.\d+){0,3})(?:[-+].*)?$/.exec(s.trim());
  return m ? m[1]!.split(".").map(Number) : undefined;
}

/** 是一个确定的版本（不是 ^、~ 范围）。 */
export function isExactVersion(s: string): boolean {
  return /^v?\d+(\.\d+){0,3}(?:[-+][\w.]+)?$/.test(s.trim());
}

export function compareVersions(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

/** 从一堆标签里挑最新的版本标签（v1.2.3、1.2.3）；没有返回 undefined。 */
export function latestVersionTag(tags: string[]): string | undefined {
  let best: { tag: string; v: number[] } | undefined;
  for (const t of tags) {
    const tag = t.trim();
    if (!/^v?\d+(\.\d+)+$/.test(tag)) continue;
    const v = parseVersion(tag)!;
    if (!best || compareVersions(v, best.v) > 0) best = { tag, v };
  }
  return best?.tag;
}

/** 小版本差几个：同一个大版本时是 minor 之差，大版本不同算 99。 */
export function minorsBehind(have: number[], want: number[]): number {
  if ((have[0] ?? 0) !== (want[0] ?? 0)) return (want[0] ?? 0) > (have[0] ?? 0) ? 99 : 0;
  return Math.max(0, (want[1] ?? 0) - (have[1] ?? 0));
}

// ---------- 远端地址 ----------

/**
 * 远端地址 → "github.com/owner/repo"（去掉账号、token、.git）。认不出返回 undefined。
 * 认：https://[user[:token]@]host/o/r(.git)、ssh://git@host/o/r、git@host:o/r、git+https://…
 */
export function normalizeRemote(url: string): string | undefined {
  const u = url.trim().replace(/^git\+/, "");
  let m = /^(?:https?|ssh|git):\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/([^/]+)\/([^/#?]+?)(?:\.git)?\/?(?:[#?].*)?$/.exec(u);
  if (!m) m = /^(?:[^@/]+@)?([^/:]+):([^/]+)\/([^/#?]+?)(?:\.git)?\/?(?:#.*)?$/.exec(u);
  if (!m) return undefined;
  return `${m[1]!.toLowerCase()}/${m[2]}/${m[3]}`;
}

/** "github.com/Owner/Repo" → "owner/repo"（比较用）。 */
export function slugKey(remote: string): string {
  return remote.split("/").slice(-2).join("/").toLowerCase();
}

// ---------- 名字像不像 ----------

export function levenshtein(a: string, b: string): number {
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let diag = prev[0]!;
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j]!;
      prev[j] = Math.min(prev[j]! + 1, prev[j - 1]! + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[b.length]!;
}

/** 像是同一个名字拼错或小改（差 1–2 个字，或去掉 -_ 后一样）。 */
export function looksLike(a: string, b: string): boolean {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  if (x === y) return false;
  if (x.replace(/[-_.]/g, "") === y.replace(/[-_.]/g, "")) return true;
  return Math.min(x.length, y.length) >= 5 && levenshtein(x, y) <= 2;
}
