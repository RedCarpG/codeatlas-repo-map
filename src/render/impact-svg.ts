// impact 的小图（设计 §5、§7 第 7 条）：被改的在中间，受影响的仓库围一圈；线上只标关系（副本、成对、用到），
// 不写句子。线型分关系，颜色只表示要不要管：相关的边已经落后的仓库框标红黄。图例一行。

import type { Impact, Relation } from "../impact/compute.ts";
import { esc, PROBLEM, textWidth, THEMES, type Theme } from "./deps-svg.ts";

const DASH: Record<Relation, string> = { 副本: "8 4", 成对: "2 4", 用到: "" };

const f = (n: number) => n.toFixed(1);

/**
 * ids：给网页高亮用，受影响的仓库（框、线、关系标注）带 data-repo（默认不加，输出和以前一样）。
 * repoIds：只给仓库的框加 data-repo（库接口 renderImpactSvg 默认开）。
 */
export function renderImpactSvg(i: Impact, opts: { theme?: Theme; ids?: boolean; repoIds?: boolean } = {}): string {
  const rid = (repo: string) => (opts.ids ? ` data-repo="${esc(repo)}"` : "");
  const t = THEMES[opts.theme ?? "light"];
  const line = t.sub;
  const NODE_H = 38;
  const PAD = 28;

  // 中间：仓库名一行，文件名一行（只有仓库或名字时一行）。
  const top = i.target.type === "file" ? i.target.repo : i.label;
  const sub = i.target.type === "file" ? i.target.path.split("/").pop()! : undefined;
  const cw = Math.max(130, Math.ceil(Math.max(textWidth(top, 15), sub ? textWidth(sub, 12) : 0)) + 36);
  const ch = sub ? 54 : NODE_H + 4;

  const nodes = i.hits.map((h) => ({ h, w: Math.max(100, Math.ceil(textWidth(h.repo, 14)) + 32) }));
  const n = nodes.length;
  const ringLen = nodes.reduce((s, x) => s + x.w + 40, 0);
  const maxW = Math.max(0, ...nodes.map((x) => x.w));
  const R = n ? Math.max(n <= 2 ? 110 : 150, ringLen / (2 * Math.PI), n > 2 ? maxW * 0.75 + cw / 2 : 0) : 0;
  const TITLE = 40;
  const LEGEND = 34;
  // 先按圆心 (0,0) 摆，再按实际占的范围定画布（一两个仓库时不留一大片空）。
  const rel = nodes.map((x, k) => {
    const a = -Math.PI / 2 + (2 * Math.PI * k) / Math.max(1, n);
    return { ...x, x: R * Math.cos(a), y: R * Math.sin(a) };
  });
  const minX = Math.min(-cw / 2, ...rel.map((p) => p.x - p.w / 2));
  const maxX = Math.max(cw / 2, ...rel.map((p) => p.x + p.w / 2));
  const minY = Math.min(-ch / 2, ...rel.map((p) => p.y - NODE_H / 2));
  const maxY = Math.max(ch / 2, ...rel.map((p) => p.y + NODE_H / 2));
  const title = `改 ${i.label}  →  ${n} 个仓库`;
  const W = Math.ceil(Math.max(maxX - minX, textWidth(title, 15), 300) + PAD * 2);
  const cx = W / 2 - (maxX + minX) / 2;
  const cy = PAD + TITLE - minY;
  const H = Math.ceil(cy + maxY + LEGEND + PAD);

  const out: string[] = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="system-ui, -apple-system, 'Segoe UI', 'Microsoft YaHei', 'PingFang SC', 'Noto Sans CJK SC', sans-serif">`);
  out.push(`<title>${esc(`改 ${i.label}：${n} 个仓库`)}</title>`);
  out.push(`<rect x="0" y="0" width="${W}" height="${H}" fill="${t.bg}"/>`);
  out.push(`<text x="${PAD}" y="${PAD + 6}" font-size="15" font-weight="600" fill="${t.text}">${esc(`改 ${i.label}`)}<tspan fill="${t.sub}" font-weight="400">  →  ${n} 个仓库</tspan></text>`);

  const placed = rel.map((p) => ({ ...p, x: cx + p.x, y: cy + p.y }));

  // 线（在节点下面），关系标在中点
  out.push(`<g fill="none" stroke-linecap="round">`);
  for (const p of placed) {
    const rel = p.h.relations[0]!;
    out.push(`<g${rid(p.h.repo)}><title>${esc(`${p.h.repo}：${p.h.relations.join("、")}`)}</title><path d="M${f(cx)},${f(cy)} L${f(p.x)},${f(p.y)}" stroke="${line}" stroke-width="1.8"${DASH[rel] ? ` stroke-dasharray="${DASH[rel]}"` : ""}/></g>`);
  }
  out.push(`</g>`);
  for (const p of placed) {
    const mx = cx + (p.x - cx) * 0.5;
    const my = cy + (p.y - cy) * 0.5;
    const label = p.h.relations.join("·");
    const lw = Math.ceil(textWidth(label, 12)) + 12;
    out.push(`<rect x="${f(mx - lw / 2)}" y="${f(my - 10)}" width="${lw}" height="20" rx="10" fill="${t.bg}" stroke="${line}" stroke-width="1"${rid(p.h.repo)}/>`);
    out.push(`<text x="${f(mx)}" y="${f(my + 4)}" font-size="12" text-anchor="middle" fill="${t.text}"${rid(p.h.repo)}>${esc(label)}</text>`);
  }

  // 中间
  out.push(`<g><title>${esc(i.label)}</title>`);
  out.push(`<rect x="${f(cx - cw / 2)}" y="${f(cy - ch / 2)}" width="${cw}" height="${ch}" rx="10" fill="${t.nodeFill}" stroke="${t.text}" stroke-width="2.2"/>`);
  if (sub) {
    out.push(`<text x="${f(cx)}" y="${f(cy - 4)}" font-size="15" font-weight="600" text-anchor="middle" fill="${t.text}">${esc(top)}</text>`);
    out.push(`<text x="${f(cx)}" y="${f(cy + 15)}" font-size="12" text-anchor="middle" fill="${t.sub}">${esc(sub)}</text>`);
  } else out.push(`<text x="${f(cx)}" y="${f(cy + 5)}" font-size="15" font-weight="600" text-anchor="middle" fill="${t.text}">${esc(top)}</text>`);
  out.push(`</g>`);

  // 一圈
  for (const p of placed) {
    const stroke = p.h.level ? PROBLEM[p.h.level] : t.nodeStroke;
    out.push(`<g${opts.ids || opts.repoIds ? ` data-repo="${esc(p.h.repo)}"` : ""}><title>${esc(`${p.h.repo}：${p.h.test ?? ""}`)}</title>`);
    out.push(`<rect x="${f(p.x - p.w / 2)}" y="${f(p.y - NODE_H / 2)}" width="${p.w}" height="${NODE_H}" rx="8" fill="${t.nodeFill}" stroke="${stroke}" stroke-width="${p.h.level ? 2.5 : 1.5}"/>`);
    out.push(`<text x="${f(p.x)}" y="${f(p.y + 5)}" font-size="14" text-anchor="middle" fill="${t.text}">${esc(p.h.repo)}</text>`);
    out.push(`</g>`);
  }

  // 图例一行：用到到的关系，和出现的红黄
  const ly = H - PAD;
  const used = (["副本", "成对", "用到"] as Relation[]).filter((r) => i.hits.some((h) => h.relations.includes(r)));
  let x = PAD;
  out.push(`<g font-size="12" fill="${t.sub}">`);
  for (const r of used) {
    out.push(`<line x1="${x}" y1="${ly - 4}" x2="${x + 28}" y2="${ly - 4}" stroke="${line}" stroke-width="1.8"${DASH[r] ? ` stroke-dasharray="${DASH[r]}"` : ""}/>`);
    out.push(`<text x="${x + 34}" y="${ly}">${r}</text>`);
    x += 34 + textWidth(r, 12) + 18;
  }
  for (const lv of ["red", "yellow"] as const) {
    if (!i.hits.some((h) => h.level === lv)) continue;
    out.push(`<rect x="${x}" y="${ly - 11}" width="14" height="12" rx="3" fill="none" stroke="${PROBLEM[lv]}" stroke-width="2.2"/>`);
    const word = lv === "red" ? "已落后（红）" : "留意（黄）";
    out.push(`<text x="${x + 20}" y="${ly}">${word}</text>`);
    x += 20 + textWidth(word, 12) + 18;
  }
  out.push(`</g>`);
  out.push(`</svg>`);
  return out.join("\n") + "\n";
}
