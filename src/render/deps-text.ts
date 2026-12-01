// deps 的文字输出（设计 §5、§7 第 7 条）。
// 默认：一行结论 + 红黄的几条（每条一行，下一行是一个动词开头的「怎么修」）；没有红黄就只有一行。
// --detail：每条的出处和完整说明、按仓库「谁用我、我用谁」、互相提到、顺带说一声。

import type { Edge, Evidence, Issue, Level, Snapshot } from "../deps/types.ts";

const LEVEL: Record<Level, string> = { red: "红", yellow: "黄", gray: "灰" };

export function where(e: Evidence): string {
  return `${e.repo}/${e.file}${e.line ? `:${e.line}` : ""}`;
}

function whereList(evs: Evidence[], max = 2): string {
  const shown = evs.slice(0, max).map(where).join("、");
  return evs.length > max ? `${shown} 等 ${evs.length} 处` : shown;
}

/** 「plugin-a 用 app-core（copy shared/）」；成对的是「a/x.ts ↔ b/y.ts」。 */
export function edgePhrase(e: Edge): string {
  if (e.kind === "pair" && e.files?.from !== undefined && e.files.to !== undefined) return `${e.from}/${e.files.from} ↔ ${e.to}/${e.files.to}`;
  return `${e.to} 用 ${e.from}（${e.kind} ${e.what}）`;
}

/** 强关系：dep、copy、path、仓库声明的。link（链接、提到）是弱的，不分方向。 */
export const isStrong = (e: Edge) => e.kind !== "link";

/** 互相提到的仓库对，不分方向：[A, B, 次数]，次数多的在前。 */
export function mentionPairs(edges: Edge[]): [string, string, number][] {
  const by = new Map<string, [string, string, number]>();
  for (const e of edges) {
    if (isStrong(e) || e.from === e.to) continue;
    const [a, b] = e.from < e.to ? [e.from, e.to] : [e.to, e.from];
    const k = `${a}\0${b}`;
    const cur = by.get(k) ?? [a, b, 0];
    cur[2] += e.evidence.length;
    by.set(k, cur);
  }
  return [...by.values()].sort((x, y) => y[2] - x[2] || x[0].localeCompare(y[0]) || x[1].localeCompare(y[1]));
}

function mentionLines(edges: Edge[], indent = "  "): string[] {
  return mentionPairs(edges).map(([a, b, n]) => `${indent}${a}、${b}（${n} 处）`);
}

interface Problem {
  level: Level;
  head: string;
  text: string;
  fix: string;
  evidence: Evidence[];
}

export function problems(snap: Snapshot, levels: Level[] = ["red", "yellow"]): Problem[] {
  const out: Problem[] = [];
  for (const e of snap.edges) if (e.drift && levels.includes(e.drift.level)) out.push({ level: e.drift.level, head: edgePhrase(e), text: e.drift.text, fix: e.drift.fix, evidence: e.evidence });
  for (const i of snap.issues as Issue[]) if (levels.includes(i.level)) out.push({ level: i.level, head: i.kind, text: i.text, fix: i.fix, evidence: i.evidence });
  const rank = { red: 0, yellow: 1, gray: 2 };
  return out.sort((a, b) => rank[a.level] - rank[b.level]);
}

/**
 * 第一行：几个仓库、几条关系、几处红黄。默认就这些（下面紧跟着红黄的几条，第一条就是最要紧的）；
 * detail 时加上互相提到的对数和「最要紧」。
 */
export function headline(snap: Snapshot, opts: { short?: boolean; detail?: boolean } = {}): string {
  const ps = problems(snap);
  const red = ps.filter((p) => p.level === "red").length;
  const yellow = ps.length - red;
  const strong = snap.edges.filter(isStrong).length;
  const pairs = opts.detail ? mentionPairs(snap.edges).length : 0;
  const base = `${snap.repos.length} 个仓库，${strong} 条依赖关系${pairs ? `（另有 ${pairs} 对互相提到）` : ""}`;
  if (!ps.length) return `${base}，没有要管的`;
  const parts = [red ? `${red} 处要管（红）` : "", yellow ? `${yellow} 处留意（黄）` : ""].filter(Boolean).join("、");
  if (!opts.detail || opts.short) return `${base}；${parts}`;
  const top = ps[0]!;
  return `${base}；${parts}。最要紧：${top.head === top.text ? top.text : `${top.head}：${top.text}`}`;
}

/** 说明里第一句（「；」前面）：默认输出只放这一句。 */
const firstClause = (s: string) => s.split("；")[0]!;

/** 默认：一条一行，下一行是怎么修。 */
function problemLines(ps: Problem[]): string[] {
  const out: string[] = [];
  for (const p of ps) {
    const text = firstClause(p.text);
    out.push(`${LEVEL[p.level]}  ${p.head === p.text ? text : `${p.head}：${text}`}`);
    out.push(`    ${p.fix}`);
  }
  return out;
}

function problemBlock(ps: Problem[]): string[] {
  const out: string[] = [];
  for (const p of ps) {
    out.push(`${LEVEL[p.level]}  ${p.head}：${p.text}`);
    out.push(`    出处：${whereList(p.evidence, 3)}`);
    out.push(`    怎么修：${p.fix}`);
  }
  return out;
}

function grouped(edges: Edge[], side: "from" | "to"): string {
  const by = new Map<string, string[]>();
  for (const e of edges) {
    const k = e[side];
    by.set(k, [...(by.get(k) ?? []), `${e.kind} ${e.what}`]);
  }
  return [...by].map(([k, v]) => `${k}（${v.join("、")}）`).join("；");
}

export function renderText(snap: Snapshot, opts: { detail?: boolean } = {}): string {
  const ps = problems(snap);
  if (!opts.detail) return [headline(snap), ...problemLines(ps)].join("\n") + "\n";
  const out: string[] = [headline(snap, { detail: true }), ""];
  if (ps.length) out.push(...problemBlock(ps), "");

  const idle: string[] = [];
  const strong = snap.edges.filter(isStrong);
  for (const r of snap.repos) {
    const usedBy = strong.filter((e) => e.from === r.name);
    const uses = strong.filter((e) => e.to === r.name);
    if (!usedBy.length && !uses.length) {
      idle.push(r.name);
      continue;
    }
    out.push(`${r.name}  （${r.branch} @ ${r.head || "?"}）`);
    out.push(`  谁用我：${usedBy.length ? grouped(usedBy, "to") : "没有"}`);
    out.push(`  我用谁：${uses.length ? grouped(uses, "from") : "没有"}`);
  }
  if (idle.length) out.push(`没有依赖关系的：${idle.join("、")}`);
  const mentions = mentionLines(snap.edges);
  if (mentions.length) out.push("", "互相提到（链接、文档里写了名字，不分方向）：", ...mentions);

  const tail = tailLines(snap);
  if (tail.length) out.push("", "顺带说一声：", ...tail);
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
}

/** 指向没扫到的仓库：按目标合成一行，带次数，最多列 5 个。 */
export function unscannedLine(snap: Snapshot): string | undefined {
  const count = new Map<string, number>();
  for (const i of snap.issues) {
    if (i.kind !== "link" || i.level !== "gray") continue;
    const t = i.target ?? i.text;
    count.set(t, (count.get(t) ?? 0) + i.evidence.length);
  }
  if (!count.size) return undefined;
  const list = [...count].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const shown = list.slice(0, 5).map(([t, n]) => `${t}（${n} 处）`).join("、");
  return `指向没扫到的仓库：${shown}${list.length > 5 ? ` 等 ${list.length} 个` : ""}`;
}

function tailLines(snap: Snapshot, onlyRepo?: string): string[] {
  const out: string[] = [];
  for (const p of problems(snap, ["gray"])) {
    if (p.head === "link") continue;
    out.push(`  · ${p.head === p.text ? "" : `${p.head}：`}${p.text}（${whereList(p.evidence)}）`);
  }
  const unscanned = unscannedLine(snap);
  if (unscanned) out.push(`  · ${unscanned}`);
  const uses = Object.entries(snap.uses).filter(([k]) => !onlyRepo || k === onlyRepo || k.startsWith(`${onlyRepo}/`) || !snap.repos.some((r) => r.name === k));
  for (const [k, v] of uses) out.push(`  · ${k} 用到 ${v.length} 个：${v.slice(0, 12).join("、")}${v.length > 12 ? "……" : ""}`);
  for (const n of snap.notes) out.push(`  · ${n}`);
  return out;
}

/** --focus：只看一个仓库，上游、下游各一层。默认每个方向一行；--detail 每条带出处。 */
export function renderFocus(snap: Snapshot, name: string, opts: { detail?: boolean } = {}): string {
  const up = snap.edges.filter((e) => isStrong(e) && e.to === name);
  const down = snap.edges.filter((e) => isStrong(e) && e.from === name);
  const ps = problems(snap);
  const out: string[] = [];
  const head = `${name}：用了 ${new Set(up.map((e) => e.from)).size} 个仓库，被 ${new Set(down.map((e) => e.to)).size} 个仓库用；${ps.length ? `${ps.length} 处红黄` : "没有要管的"}`;
  if (!opts.detail) {
    out.push(head, ...problemLines(ps));
    if (up.length) out.push(`上游：${grouped(up, "from")}`);
    if (down.length) out.push(`下游：${grouped(down, "to")}`);
    return out.join("\n") + "\n";
  }
  out.push(head, "");
  if (ps.length) out.push(...problemBlock(ps), "");
  const block = (title: string, es: Edge[], other: "from" | "to") => {
    out.push(`${title}：${es.length ? "" : "没有"}`);
    for (const e of es) {
      const mark = e.drift ? `  [${LEVEL[e.drift.level]}]` : "";
      out.push(`  ${e[other]}  ${e.kind} ${e.what}${mark}`);
      for (const ev of e.evidence.slice(0, 5)) out.push(`      ${where(ev)}`);
      if (e.evidence.length > 5) out.push(`      …还有 ${e.evidence.length - 5} 处`);
    }
  };
  block("我用谁（上游）", up, "from");
  block("谁用我（下游）", down, "to");
  const mentions = mentionPairs(snap.edges.filter((e) => e.from === name || e.to === name)).map(([a, b, n]) => `${a === name ? b : a}（${n} 处）`);
  if (mentions.length) out.push(`互相提到：${mentions.join("、")}`);
  const tail = tailLines(snap, name);
  if (tail.length) out.push("", "顺带说一声：", ...tail);
  return out.join("\n").trimEnd() + "\n";
}
