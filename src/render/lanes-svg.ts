// 分支泳道图 SVG：自己画，不加依赖。排版在 lanes-layout.ts。
// 颜色只表示要不要管：红要管、黄留意、灰可删或不用管；正常的分支用中性色。图上只写仓库名、分支名和极短标注。

import type { Anchor, LaneLevel, LaneModel } from "./lanes-layout.ts";

export type Theme = "light" | "dark";

interface Palette {
  bg: string;
  text: string;
  sub: string;
  trunk: string;
  level: Record<LaneLevel, string>;
}

const THEMES: Record<Theme, Palette> = {
  light: {
    bg: "#ffffff",
    text: "#1f2328",
    sub: "#59636e",
    trunk: "#1f2328",
    level: { red: "#cf222e", yellow: "#bf8700", gray: "#b1bac4", ok: "#57606a" },
  },
  dark: {
    bg: "#0d1117",
    text: "#e6edf3",
    sub: "#9198a1",
    trunk: "#e6edf3",
    level: { red: "#f85149", yellow: "#d29922", gray: "#545d68", ok: "#9198a1" },
  },
};

export const COL = 18;
export const ROW = 26;
const PAD = 16;
const HEAD = 30;
const GAP = 28;
const R = 6; // 拐角半径
const FONT = 12;

export function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** 估计文字宽度（中文按两倍算）。 */
export function textWidth(s: string, size = FONT): number {
  let w = 0;
  for (const ch of s) w += /[ᄀ-￿]/.test(ch) && !/[↑↓✗]/.test(ch) ? size : size * 0.62;
  return w;
}

export interface Geometry {
  width: number;
  height: number;
  x(col: number): number;
  y(row: number): number;
  /** 每条泳道（含主干，row 0）末端标注的起点和宽度。 */
  labels: { row: number; x: number; w: number; text: string }[];
}

function label(name: string, tags: string[]): string {
  return tags.length ? `${name}  ${tags.join(" ")}` : name;
}

/** 一个仓库块里的坐标（相对块的左上角）。纯函数。 */
export function geometry(m: LaneModel): Geometry {
  const x = (col: number) => PAD + col * COL;
  const y = (row: number) => HEAD + 14 + row * ROW;
  const labels: Geometry["labels"] = [];
  const trunkEnd = m.trunk.length ? m.trunk.at(-1)!.col : 0;
  const trunkText = m.integration ? label(m.integration.name, m.integration.tags) : "没有集成分支";
  labels.push({ row: 0, x: x(trunkEnd) + 12, w: textWidth(trunkText), text: trunkText });
  for (const l of m.lanes) {
    const end = l.nodes.length ? x(l.endCol) : x(l.startCol) + COL;
    const t = label(l.name, l.tags);
    labels.push({ row: l.row, x: end + 10, w: textWidth(t), text: t });
  }
  const width = Math.max(x(Math.max(m.cols - 1, 0)), ...labels.map((l) => l.x + l.w), textWidth(m.name, 14) + PAD) + PAD;
  const height = y(m.lanes.length) + 4;
  return { width, height, x, y, labels };
}

function anchorXY(m: LaneModel, g: Geometry, a: Anchor): [number, number] {
  if (a.kind === "fold") return [g.x(0), g.y(0)];
  const t = m.trunk.find((n) => n.id === a.id);
  if (t) return [g.x(t.col), g.y(0)];
  for (const l of m.lanes) {
    const n = l.nodes.find((k) => k.id === a.id);
    if (n) return [g.x(n.col), g.y(l.row)];
  }
  return [g.x(0), g.y(0)];
}

/** 从 (ax, ay) 竖着到 y，拐个弯往右到 x2。 */
function bendDown(ax: number, ay: number, y: number, x2: number): string {
  const dir = y > ay ? 1 : -1;
  const r = Math.min(R, Math.abs(y - ay), Math.max(0, x2 - ax));
  return `M${ax} ${ay} V${y - dir * r} Q${ax} ${y} ${ax + r} ${y} H${Math.max(x2, ax + r)}`;
}

/** 从 (x1, y) 往右到 mx，拐上去到主干 ty。 */
function bendUp(x1: number, y: number, mx: number, ty: number): string {
  const r = Math.min(R, Math.max(0, mx - x1), Math.abs(y - ty));
  return `M${x1} ${y} H${mx - r} Q${mx} ${y} ${mx} ${y - r} V${ty}`;
}

function block(m: LaneModel, g: Geometry, p: Palette, oy: number, ids = false): string {
  // ids：给网页高亮用，仓库块带 data-repo、每条泳道（含主干）的线、点、标注带 data-branch。不开时输出不变。
  const br = (name: string | undefined) => (ids && name != null ? ` data-branch="${esc(name)}"` : "");
  const out: string[] = [`<g transform="translate(0 ${oy})"${ids ? ` data-repo="${esc(m.name)}"` : ""}>`];
  out.push(`<text x="${PAD}" y="18" font-size="14" font-weight="600" fill="${p.text}">${esc(m.name)}</text>`);
  const ty = g.y(0);

  // 泳道先画（在主干下面）。
  for (const l of m.lanes) {
    const c = p.level[l.level];
    const ly = g.y(l.row);
    const [ax, ay] = anchorXY(m, g, l.fork);
    const first = l.nodes[0];
    const last = l.nodes.at(-1);
    const dash = l.fork.kind === "fold" && !l.nodes.length ? ` stroke-dasharray="3 3"` : "";
    const lineEnd = last ? g.x(last.col) : ax + COL;
    const b = br(l.name);
    out.push(`<path d="${bendDown(ax, ay, ly, first ? g.x(first.col) : lineEnd)}${last ? ` H${lineEnd}` : ""}" fill="none" stroke="${c}" stroke-width="2"${dash}${b}/>`);
    if (l.merge?.kind === "node") {
      const [mx] = anchorXY(m, g, l.merge);
      out.push(`<path d="${bendUp(lineEnd, ly, mx, ty)}" fill="none" stroke="${c}" stroke-width="2"${b}/>`);
    }
    for (const n of l.nodes) {
      const nx = g.x(n.col);
      if (n.hidden) {
        const t = `+${n.hidden}`;
        const w = textWidth(t, 10) + 8;
        out.push(`<rect x="${nx - w / 2}" y="${ly - 7}" width="${w}" height="14" rx="7" fill="${p.bg}" stroke="${c}" stroke-width="1.5"${b}/>`);
        out.push(`<text x="${nx}" y="${ly + 3.5}" font-size="10" text-anchor="middle" fill="${c}"${b}>${t}</text>`);
      } else out.push(`<circle cx="${nx}" cy="${ly}" r="3.5" fill="${c}"${b}/>`);
    }
  }

  // 主干：折起来的一段虚线，然后实线和点。
  const t0 = m.trunk[0];
  if (m.fold) {
    const fx = g.x(0);
    const tx = t0 ? g.x(t0.col) : fx + COL;
    out.push(`<line x1="${fx - 6}" y1="${ty}" x2="${tx}" y2="${ty}" stroke="${p.trunk}" stroke-width="3" stroke-dasharray="2 4" opacity="0.6"/>`);
    const ft = m.fold.shallow ? "浅克隆" : m.fold.count != null ? `更早 ${m.fold.count}` : "更早";
    out.push(`<text x="${fx - 6}" y="${ty - 9}" font-size="10" fill="${p.sub}">${ft}</text>`);
  }
  if (t0) {
    const b = br(m.integration?.name);
    out.push(`<line x1="${g.x(t0.col)}" y1="${ty}" x2="${g.x(m.trunk.at(-1)!.col)}" y2="${ty}" stroke="${p.trunk}" stroke-width="3"${b}/>`);
    for (const n of m.trunk) out.push(`<circle cx="${g.x(n.col)}" cy="${ty}" r="4" fill="${p.bg}" stroke="${p.trunk}" stroke-width="2"${b}/>`);
  }

  // 末端标注：名字用正文色（灰的用浅色），标注用要不要管的颜色。
  const levelOfRow = (row: number): LaneLevel => (row === 0 ? m.integration?.level ?? "ok" : m.lanes.find((l) => l.row === row)!.level);
  const tagsOfRow = (row: number): { name: string; tags: string[] } =>
    row === 0 ? { name: m.integration?.name ?? "没有集成分支", tags: m.integration?.tags ?? [] } : m.lanes.find((l) => l.row === row)!;
  for (const lb of g.labels) {
    const lv = levelOfRow(lb.row);
    const { name, tags } = tagsOfRow(lb.row);
    const nameColor = lv === "gray" ? p.sub : p.text;
    const weight = lb.row === 0 ? ` font-weight="600"` : "";
    const tagSpan = tags.length ? `<tspan dx="8" font-weight="600" fill="${p.level[lv === "ok" ? "ok" : lv]}">${esc(tags.join(" "))}</tspan>` : "";
    const b = lb.row === 0 ? br(m.integration?.name) : br(name);
    out.push(`<text x="${lb.x}" y="${g.y(lb.row) + 4}" font-size="${FONT}"${weight} fill="${nameColor}"${b}>${esc(name)}${tagSpan}</text>`);
  }
  out.push("</g>");
  return out.join("\n");
}

function legend(p: Palette, oy: number): { svg: string; width: number } {
  const items: [LaneLevel, string][] = [
    ["red", "要管"],
    ["yellow", "留意"],
    ["gray", "可删"],
  ];
  let x = PAD;
  const parts: string[] = [];
  for (const [lv, t] of items) {
    parts.push(`<line x1="${x}" y1="${oy}" x2="${x + 16}" y2="${oy}" stroke="${p.level[lv]}" stroke-width="3"/>`);
    parts.push(`<text x="${x + 22}" y="${oy + 4}" font-size="11" fill="${p.sub}">${t}</text>`);
    x += 22 + textWidth(t, 11) + 18;
  }
  return { svg: parts.join("\n"), width: x };
}

/** ids：给网页用，加 data-repo、data-branch（默认不加，输出和以前一样）。 */
export function renderLanesSvg(models: LaneModel[], opts: { theme?: Theme; ids?: boolean } = {}): string {
  const p = THEMES[opts.theme ?? "light"];
  const gs = models.map(geometry);
  let oy = 8;
  const blocks: string[] = [];
  models.forEach((m, i) => {
    blocks.push(block(m, gs[i]!, p, oy, opts.ids));
    oy += gs[i]!.height + GAP;
  });
  const lg = legend(p, oy);
  const width = Math.ceil(Math.max(lg.width, ...gs.map((g) => g.width)));
  const height = Math.ceil(oy + 16);
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="system-ui, -apple-system, 'Segoe UI', 'Microsoft YaHei', 'PingFang SC', sans-serif">`,
    `<rect width="100%" height="100%" fill="${p.bg}"/>`,
    ...blocks,
    lg.svg,
    "</svg>",
    "",
  ].join("\n");
}
