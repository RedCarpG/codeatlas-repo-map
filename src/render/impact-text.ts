// impact 的文字输出（设计 §5、§7 第 7 条）：第一行「改 X 会碰到 N 个仓库」；然后一仓库一行：名字、关系、要跑的测试。
// --detail 才列每一处出处（文件:行）。

import type { Impact } from "../impact/compute.ts";
import { where } from "./deps-text.ts";

const LEVEL = { red: "红", yellow: "黄" } as const;

/** 终端里占几列（中文两列）。 */
export function cols(s: string): number {
  let w = 0;
  for (const ch of s) w += /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︐-︙︰-﹯＀-｠￠-￦]|[\u{20000}-\u{3FFFD}]/u.test(ch) ? 2 : 1;
  return w;
}

const pad = (s: string, n: number) => s + " ".repeat(Math.max(0, n - cols(s)));

export function impactHeadline(i: Impact): string {
  return i.hits.length ? `改 ${i.label} 会碰到 ${i.hits.length} 个仓库` : `改 ${i.label} 不会碰到别的仓库`;
}

export function renderImpactText(i: Impact, opts: { detail?: boolean } = {}): string {
  const out = [impactHeadline(i)];
  if (i.source) out.push(`  改源头：${i.source}（这里是副本）`);
  const rel = (h: Impact["hits"][number]) => h.relations.join("、") + (h.level ? `（${LEVEL[h.level]}）` : "");
  const wName = Math.max(0, ...i.hits.map((h) => cols(h.repo)));
  const wRel = Math.max(0, ...i.hits.map((h) => cols(rel(h))));
  for (const h of i.hits) {
    out.push(`  ${pad(h.repo, wName)}  ${pad(rel(h), wRel)}  ${h.test ?? "这个仓库的测试"}`.trimEnd());
    if (!opts.detail) continue;
    for (const d of h.details) {
      const evs = d.evidence.slice(0, 5).map(where).join("、");
      out.push(`      ${d.relation} ${d.what}${evs ? `  ← ${evs}` : ""}${d.evidence.length > 5 ? ` 等 ${d.evidence.length} 处` : ""}`);
    }
  }
  return out.join("\n") + "\n";
}
