// deps 的全景图（设计 §5）：自己排版画 SVG，不加依赖。
// 仓库是节点，被依赖多的在上层（提供的一方在上，用它的在下）；边按种类分颜色和线型，有问题的边标红黄；
// 箭头指向被用的一方（成对的不带箭头）；有问题的边上只标极短的标注（版本号、天数），不写句子；图例一行。
// 默认浅色背景，--theme dark 深色背景；种类的颜色在两种背景上都看得清。

import type { Edge, Level, Snapshot } from "../deps/types.ts";
import { isStrong, problems } from "./deps-text.ts";

export type Theme = "light" | "dark";

export const THEMES: Record<Theme, { bg: string; text: string; sub: string; nodeFill: string; nodeStroke: string }> = {
  light: { bg: "#ffffff", text: "#1f2328", sub: "#59636e", nodeFill: "#f6f8fa", nodeStroke: "#8c959f" },
  dark: { bg: "#0d1117", text: "#e6edf3", sub: "#9198a1", nodeFill: "#161b22", nodeStroke: "#6e7681" },
};

export const PROBLEM: Record<"red" | "yellow", string> = { red: "#e5534b", yellow: "#d4a72c" };

interface KindStyle {
  color: string;
  dash: string;
  width: number;
  label: string;
}

const KINDS: Record<string, KindStyle> = {
  dep: { color: "#4c78a8", dash: "", width: 2, label: "依赖" },
  copy: { color: "#9467bd", dash: "8 4", width: 2, label: "复制" },
  path: { color: "#1f9eb3", dash: "2 4", width: 2, label: "路径" },
  pair: { color: "#c27c0e", dash: "1 4", width: 2.4, label: "成对" },
  port: { color: "#2e8b57", dash: "10 3 2 3", width: 2, label: "端口" },
  link: { color: "#8c8c8c", dash: "6 3 1 3", width: 1, label: "提到" },
};
const EXTRA: Omit<KindStyle, "label">[] = [
  { color: "#c44e9a", dash: "12 4 3 4", width: 2 },
  { color: "#7a8c2e", dash: "4 2", width: 2 },
  { color: "#a0703a", dash: "14 4", width: 2 },
  { color: "#5f6fd1", dash: "1 3", width: 2.4 },
];

export function kindStyles(kinds: string[]): Map<string, KindStyle> {
  const m = new Map<string, KindStyle>();
  let i = 0;
  for (const k of kinds) {
    if (KINDS[k]) m.set(k, KINDS[k]!);
    else m.set(k, { ...EXTRA[i++ % EXTRA.length]!, label: k });
  }
  return m;
}

export function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/** 估计文字宽度（中文按两倍算）。 */
export function textWidth(s: string, size = 13): number {
  let w = 0;
  for (const ch of s) w += /[ᄀ-￿]/.test(ch) ? size : size * 0.6;
  return w;
}

export interface Placed {
  name: string;
  layer: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Layout {
  nodes: Placed[];
  /** 跨好几层的两个仓库之间，边要经过的点（从上往下，按无序对 "a\0b" 存，a < b）。 */
  bends: Map<string, { x: number; y: number }[]>;
}

export const pairKey = (a: string, b: string) => (a < b ? `${a}\0${b}` : `${b}\0${a}`);

/**
 * 先定上下顺序：反复挑「提供给别人的多、用别人的少」的仓库排前面（按边数加权，link 不算），
 * 逆着这个顺序的边当作环里被断开的那条。然后最长路径分层：用别人的在提供者下面。
 */
export function rankNodes(names: string[], edges: Edge[]): Map<string, number> {
  // 成对的没有方向，不参与上下排序。
  const strong = edges.filter((e) => e.kind !== "link" && e.kind !== "pair" && e.from !== e.to);
  const w = new Map<string, number>();
  for (const e of strong) w.set(`${e.from}\0${e.to}`, (w.get(`${e.from}\0${e.to}`) ?? 0) + 1);
  const left = new Set(names);
  const order = new Map<string, number>();
  while (left.size) {
    let best: string | undefined;
    let bestScore = -Infinity;
    for (const n of [...left].sort()) {
      let score = 0;
      for (const m of left) {
        if (m === n) continue;
        score += (w.get(`${n}\0${m}`) ?? 0) - (w.get(`${m}\0${n}`) ?? 0);
      }
      // 没有提供者的（源头）优先
      const hasProvider = [...left].some((m) => m !== n && w.has(`${m}\0${n}`));
      if (!hasProvider) score += 1e6;
      if (score > bestScore) {
        bestScore = score;
        best = n;
      }
    }
    order.set(best!, order.size);
    left.delete(best!);
  }
  const layer = new Map<string, number>();
  for (const n of [...names].sort((a, b) => order.get(a)! - order.get(b)!)) {
    let d = 0;
    for (const e of strong) if (e.to === n && order.get(e.from)! < order.get(n)!) d = Math.max(d, (layer.get(e.from) ?? 0) + 1);
    layer.set(n, d);
  }
  const touched = new Set(strong.flatMap((e) => [e.from, e.to]));
  const maxStrong = touched.size ? Math.max(...[...touched].map((n) => layer.get(n)!)) : -1;
  // 只有 link 的放在最下一层之后，什么关系都没有的再下一层。
  const linked = new Set(edges.filter((e) => e.from !== e.to).flatMap((e) => [e.from, e.to]));
  for (const n of names) if (!touched.has(n)) layer.set(n, linked.has(n) ? maxStrong + 1 : maxStrong + 2);
  const used = [...new Set(layer.values())].sort((a, b) => a - b);
  for (const n of names) layer.set(n, used.indexOf(layer.get(n)!));
  return layer;
}

const NODE_H = 38;
const GAP_X = 48;
const GAP_Y = 120;
const BEND_W = 28;

/** 分层、层内排序（重心法几轮）、给跨层的边在中间层留通道，算出坐标。 */
export function layout(names: string[], edges: Edge[]): Layout {
  const layer = rankNodes(names, edges);
  const usersCount = (n: string) => new Set(edges.filter((e) => e.from === n && e.to !== n).map((e) => e.to)).size;
  const nLayers = Math.max(0, ...[...layer.values()].map((l) => l + 1));
  const rows: string[][] = Array.from({ length: nLayers }, () => []);
  for (const n of [...names].sort((a, b) => usersCount(b) - usersCount(a) || a.localeCompare(b))) rows[layer.get(n)!]!.push(n);

  // 跨层的对：中间每层放一个通道点（id 以 \u0001 开头）。
  const neighbors = new Map<string, Set<string>>();
  const link = (a: string, b: string) => {
    if (!neighbors.has(a)) neighbors.set(a, new Set());
    if (!neighbors.has(b)) neighbors.set(b, new Set());
    neighbors.get(a)!.add(b);
    neighbors.get(b)!.add(a);
  };
  const pairs = new Set<string>();
  for (const e of edges) if (e.from !== e.to && layer.has(e.from) && layer.has(e.to)) pairs.add(pairKey(e.from, e.to));
  const bendIds = new Map<string, string[]>();
  const kindsPerPair = new Map<string, number>();
  for (const e of edges) if (e.from !== e.to) {
    const k = pairKey(e.from, e.to);
    kindsPerPair.set(k, new Set([...(edges.filter((x) => pairKey(x.from, x.to) === k).map((x) => x.kind))]).size);
  }
  for (const k of pairs) {
    const [a, b] = k.split("\0") as [string, string];
    const [top, bottom] = layer.get(a)! <= layer.get(b)! ? [a, b] : [b, a];
    const lt = layer.get(top)!;
    const lb = layer.get(bottom)!;
    if (lb - lt <= 1) {
      link(top, bottom);
      continue;
    }
    const ids: string[] = [];
    let prev = top;
    for (let l = lt + 1; l < lb; l++) {
      const id = `\u0001${k}\u0001${l}`;
      rows[l]!.push(id);
      layer.set(id, l);
      ids.push(id);
      link(prev, id);
      prev = id;
    }
    link(prev, bottom);
    bendIds.set(k, ids);
  }

  const pos = () => {
    const p = new Map<string, number>();
    for (const row of rows) row.forEach((n, i) => p.set(n, i - (row.length - 1) / 2));
    return p;
  };
  for (let pass = 0; pass < 8; pass++) {
    const p = pos();
    const idx = [...rows.keys()];
    for (const li of pass % 2 === 0 ? idx : idx.reverse()) {
      const row = rows[li]!;
      const bary = new Map(
        row.map((n, i) => {
          const ns = [...(neighbors.get(n) ?? [])].filter((m) => layer.get(m) !== li);
          return [n, ns.length ? ns.reduce((s, m) => s + p.get(m)!, 0) / ns.length : i - (row.length - 1) / 2] as const;
        }),
      );
      row.sort((a, b) => bary.get(a)! - bary.get(b)! || a.localeCompare(b));
    }
  }

  const isBend = (n: string) => n.startsWith("\u0001");
  const widthOf = (n: string) => {
    if (!isBend(n)) return Math.max(120, Math.ceil(textWidth(n, 14)) + 32);
    const k = n.split("\u0001")[1]!;
    return BEND_W + 10 * Math.max(0, (kindsPerPair.get(k) ?? 1) - 1);
  };
  const rowW = rows.map((r) => r.reduce((s, n) => s + widthOf(n), 0) + GAP_X * Math.max(0, r.length - 1));
  const maxW = Math.max(0, ...rowW);
  const nodes: Placed[] = [];
  const bendAt = new Map<string, { x: number; y: number }>();
  rows.forEach((row, li) => {
    let x = (maxW - rowW[li]!) / 2;
    const y = li * (NODE_H + GAP_Y);
    for (const n of row) {
      const w = widthOf(n);
      if (isBend(n)) bendAt.set(n, { x: x + w / 2, y: y + NODE_H / 2 });
      else nodes.push({ name: n, layer: li, x, y, w, h: NODE_H });
      x += w + GAP_X;
    }
  });
  const bends = new Map<string, { x: number; y: number }[]>();
  for (const [k, ids] of bendIds) bends.set(k, ids.map((id) => bendAt.get(id)!));
  return { nodes, bends };
}

const f = (n: number) => n.toFixed(1);

const worst = (ls: (Level | undefined)[]): "red" | "yellow" | undefined => (ls.includes("red") ? "red" : ls.includes("yellow") ? "yellow" : undefined);

/**
 * links：也画 link（链接、提到）；默认不画，画的时候两个仓库之间只画一条、很淡、不带箭头。
 * ids：给网页高亮用，节点带 data-repo、边和边上的标注带 data-from、data-to、data-kind（默认不加，输出和以前一样）。
 * repoIds：只给仓库节点加 data-repo（库接口 renderDepsSvg 默认开，用的应用按它高亮）。
 */
export function renderSvg(snap: Snapshot, opts: { theme?: Theme; links?: boolean; ids?: boolean; repoIds?: boolean } = {}): string {
  const t = THEMES[opts.theme ?? "light"];
  const names = snap.repos.map((r) => r.name);
  const drawn = opts.links ? snap.edges : snap.edges.filter(isStrong);
  const { nodes: placed, bends } = layout(names, drawn);
  const at = new Map(placed.map((p) => [p.name, p]));
  const kinds = [...new Set(drawn.map((e) => e.kind))].sort((a, b) => (KINDS[a] ? 0 : 1) - (KINDS[b] ? 0 : 1) || a.localeCompare(b));
  const styles = kindStyles(kinds);

  // 同一对仓库、同一种关系画一条。
  const groups = new Map<string, Edge[]>();
  for (const e of drawn) {
    if (e.from === e.to || !at.has(e.from) || !at.has(e.to)) continue;
    const k = e.kind === "link" ? `${pairKey(e.from, e.to)}\0link` : `${e.from}\0${e.to}\0${e.kind}`;
    groups.set(k, [...(groups.get(k) ?? []), e]);
  }
  // 节点上的问题（不挂在边上的红黄）
  const nodeLevel = new Map<string, "red" | "yellow">();
  for (const i of snap.issues) {
    if (i.level === "gray") continue;
    for (const ev of i.evidence) {
      const cur = nodeLevel.get(ev.repo);
      if (cur !== "red") nodeLevel.set(ev.repo, i.level);
    }
  }

  const PAD = 32;
  const TOP = 56;
  const diagramW = Math.max(0, ...placed.map((p) => p.x + p.w));
  const diagramH = Math.max(0, ...placed.map((p) => p.y + p.h));
  const legendItems = kinds.map((k) => ({ k, s: styles.get(k)! }));
  const ps = problems(snap);
  const nRed = ps.filter((p) => p.level === "red").length;
  const nYellow = ps.length - nRed;
  const legendW = legendItems.reduce((w, { s }) => w + 40 + textWidth(s.label, 12) + 18, 0) + (nRed ? 40 + 18 : 0) + (nYellow ? 40 + 18 : 0) + 60;
  const legendH = 30;
  const head = [`${snap.repos.length} 个仓库`, nRed ? `${nRed} 红` : "", nYellow ? `${nYellow} 黄` : ""].filter(Boolean).join(" · ");
  const W = Math.ceil(Math.max(diagramW, legendW, textWidth(head, 14)) + PAD * 2);
  const H = Math.ceil(TOP + diagramH + 40 + legendH + PAD);
  const ox = PAD + (W - PAD * 2 - diagramW) / 2;
  const oy = TOP + 20;

  const out: string[] = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="system-ui, -apple-system, 'Segoe UI', 'Microsoft YaHei', 'PingFang SC', 'Noto Sans CJK SC', sans-serif">`);
  out.push(`<title>${esc(head)}</title>`);
  out.push("<defs>");
  const markerColors = new Set<string>([...styles.values()].map((s) => s.color).concat(Object.values(PROBLEM)));
  for (const c of markerColors) {
    out.push(`<marker id="arrow-${c.slice(1)}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="${c}"/></marker>`);
  }
  out.push("</defs>");
  out.push(`<rect x="0" y="0" width="${W}" height="${H}" fill="${t.bg}"/>`);
  out.push(`<text x="${PAD}" y="${PAD + 4}" font-size="14" font-weight="600" fill="${t.text}">${esc(head)}</text>`);

  // 边
  out.push(`<g fill="none" stroke-linecap="round">`);
  const kindIdx = new Map(kinds.map((k, i) => [k, i]));
  const marks: string[] = [];
  const taken: { x: number; y: number; w: number; h: number }[] = placed.map((p) => ({ x: ox + p.x, y: oy + p.y, w: p.w, h: p.h }));
  /** 标注不压着别的标注：从中点开始上下挪，找一个空位。 */
  const spot = (mx: number, my: number, w: number) => {
    const free = (x: number, y: number) => {
      const r = { x: x - w / 2 - 3, y: y - 11, w: w + 6, h: 22 };
      return taken.some((o) => r.x < o.x + o.w && o.x < r.x + r.w && r.y < o.y + o.h && o.y < r.y + r.h) ? undefined : r;
    };
    for (const dy of [0, 22, -22, 44, -44, 66, -66]) {
      for (const dx of [0, -(w + 8), w + 8]) {
        const r = free(mx + dx, my + dy);
        if (r) {
          taken.push(r);
          return { x: mx + dx, y: my + dy };
        }
      }
    }
    return { x: mx, y: my };
  };
  for (const es of groups.values()) {
    const e0 = es[0]!;
    const eid = opts.ids ? ` data-from="${esc(e0.from)}" data-to="${esc(e0.to)}" data-kind="${esc(e0.kind)}"` : "";
    const st = styles.get(e0.kind)!;
    const user = at.get(e0.to)!;
    const prov = at.get(e0.from)!;
    const off = ((kindIdx.get(e0.kind)! - (kinds.length - 1) / 2) * 10) | 0;
    const ux = ox + user.x + user.w / 2 + off;
    const px = ox + prov.x + prov.w / 2 + off;
    let d: string;
    let mx: number;
    let my: number;
    if (prov.layer !== user.layer) {
      // 从用的一方出发，经过中间层的通道点，到被用的一方。
      const down = prov.layer > user.layer;
      const start = { x: ux, y: oy + user.y + (down ? user.h : 0) };
      const end = { x: px, y: oy + prov.y + (down ? 0 : prov.h) };
      const mids = (bends.get(pairKey(e0.from, e0.to)) ?? []).map((p) => ({ x: ox + p.x + off, y: oy + p.y }));
      const pts = [start, ...(down ? mids : [...mids].reverse()), end];
      d = `M${f(start.x)},${f(start.y)}`;
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1]!;
        const b = pts[i]!;
        const c = (b.y - a.y) * 0.5;
        d += ` C${f(a.x)},${f(a.y + c)} ${f(b.x)},${f(b.y - c)} ${f(b.x)},${f(b.y)}`;
      }
      const mid = Math.floor((pts.length - 1) / 2);
      const a = pts[mid]!;
      const b = pts[mid + 1]!;
      mx = (a.x + b.x) / 2;
      my = (a.y + b.y) / 2;
    } else {
      const y = oy + user.y;
      const lift = 36 + Math.min(60, Math.abs(ux - px) * 0.15);
      d = `M${f(ux)},${y} C${f(ux)},${f(y - lift)} ${f(px)},${f(y - lift)} ${f(px)},${y}`;
      mx = (ux + px) / 2;
      my = y - lift * 0.75;
    }
    const lvl = worst(es.map((e) => e.drift?.level));
    const color = lvl ? PROBLEM[lvl] : st.color;
    if (e0.kind === "link") {
      const n = es.reduce((sum, e) => sum + e.evidence.length, 0);
      out.push(`<g${eid}><title>${esc(`${[e0.from, e0.to].sort().join("、")} 互相提到（${n} 处）`)}</title><path d="${d}" stroke="${st.color}" stroke-opacity="0.35" stroke-width="1"${st.dash ? ` stroke-dasharray="${st.dash}"` : ""}/></g>`);
      continue;
    }
    const head = e0.kind === "pair" ? `${e0.from} ↔ ${e0.to}（pair）` : `${e0.to} 用 ${e0.from}（${e0.kind}）`;
    const tip = [head, ...es.map((e) => `· ${e.what}${e.drift ? `：${e.drift.text}` : ""}`)].join("\n");
    const arrow = e0.kind === "pair" ? "" : ` marker-end="url(#arrow-${color.slice(1)})"`;
    out.push(`<g${eid}><title>${esc(tip)}</title>`);
    if (lvl) out.push(`<path d="${d}" stroke="${color}" stroke-opacity="0.25" stroke-width="${st.width + 5}"/>`);
    out.push(`<path d="${d}" stroke="${color}" stroke-width="${lvl ? st.width + 0.6 : st.width}"${st.dash ? ` stroke-dasharray="${st.dash}"` : ""}${arrow}/>`);
    out.push(`</g>`);
    if (lvl) {
      // 标注：最重的那条的极短标注（版本号、天数）；没有就是「!」。
      const worstEdge = es.find((e) => e.drift?.level === lvl);
      const label = worstEdge?.drift?.label ?? "!";
      const lw = label === "!" ? 16 : Math.ceil(textWidth(label, 11)) + 12;
      ({ x: mx, y: my } = spot(mx, my, lw));
      marks.push(`<g${eid}><title>${esc(tip)}</title><rect x="${(mx - lw / 2).toFixed(1)}" y="${(my - 9).toFixed(1)}" width="${lw}" height="18" rx="9" fill="${color}"/><text x="${mx.toFixed(1)}" y="${(my + 4).toFixed(1)}" font-size="11" font-weight="700" text-anchor="middle" fill="#ffffff">${esc(label)}</text></g>`);
    }
  }
  out.push("</g>");

  // 节点
  out.push(`<g>`);
  for (const p of placed) {
    const lvl = nodeLevel.get(p.name);
    const stroke = lvl ? PROBLEM[lvl] : t.nodeStroke;
    const info = snap.repos.find((r) => r.name === p.name)!;
    out.push(`<g${opts.ids || opts.repoIds ? ` data-repo="${esc(p.name)}"` : ""}><title>${esc(`${p.name}（${info.branch} @ ${info.head || "?"}）`)}</title>`);
    out.push(`<rect x="${(ox + p.x).toFixed(1)}" y="${oy + p.y}" width="${p.w}" height="${p.h}" rx="8" fill="${t.nodeFill}" stroke="${stroke}" stroke-width="${lvl ? 2.5 : 1.5}"/>`);
    out.push(`<text x="${(ox + p.x + p.w / 2).toFixed(1)}" y="${oy + p.y + p.h / 2 + 5}" font-size="14" text-anchor="middle" fill="${t.text}">${esc(p.name)}</text>`);
    out.push(`</g>`);
  }
  out.push("</g>");
  out.push(...marks);

  // 图例一行：线型 + 种类，红黄只在有的时候放
  const ly = oy + diagramH + 40 + 16;
  out.push(`<g font-size="12" fill="${t.sub}">`);
  let x = PAD;
  for (const { s } of legendItems) {
    out.push(`<line x1="${x}" y1="${ly - 4}" x2="${x + 32}" y2="${ly - 4}" stroke="${s.color}" stroke-width="${s.width}"${s.dash ? ` stroke-dasharray="${s.dash}"` : ""}/>`);
    out.push(`<text x="${x + 38}" y="${ly}">${esc(s.label)}</text>`);
    x += 38 + textWidth(s.label, 12) + 18;
  }
  for (const [lv, n] of [["red", nRed], ["yellow", nYellow]] as const) {
    if (!n) continue;
    out.push(`<rect x="${x}" y="${ly - 11}" width="16" height="12" rx="6" fill="${PROBLEM[lv]}"/>`);
    out.push(`<text x="${x + 22}" y="${ly}">${lv === "red" ? "红" : "黄"}</text>`);
    x += 22 + 12 + 18;
  }
  out.push(`<text x="${x}" y="${ly}">→ 被用方</text>`);
  out.push("</g>");
  out.push("</svg>");
  return out.join("\n") + "\n";
}
