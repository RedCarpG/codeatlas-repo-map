// docs 的文字输出（设计 §7 第 7 条）：一行结论（几份文档、几处过时）；然后一处一行 `文件:行  过时的那几个字  → 应该是`；没问题就一行。
// --detail：每处下面加一句说明；再列「图里少了」的关系（灰，默认不算问题）、认出来了的路径、看了哪些文档、顺带说一声。

import { DEFAULT_DOCS, type DocFinding, type DocsReport } from "../docs/check.ts";

const LEVEL = { red: "红", yellow: "黄", gray: "灰" } as const;
const HOW = { suffix: "按相对路径认出来的", "other-repo": "在别的仓库里", ignored: "不进 git 的文件" } as const;

const at = (f: DocFinding) => `${f.repo}/${f.file}${f.line ? `:${f.line}` : ""}`;

export function docsHeadline(r: DocsReport): string {
  if (!r.docs.length) return `${r.repos} 个仓库里没有结构文档（默认看 ${DEFAULT_DOCS.join("、")}；.codeatlas.json 的 docs 能改）`;
  const stale = r.findings.filter((f) => f.level !== "gray");
  const docs = `${r.docs.length} 份文档`;
  if (!stale.length) return `${docs}，没有过时的`;
  const red = stale.filter((f) => f.level === "red").length;
  return `${docs}，${stale.length} 处过时${red ? `（${red} 处仓库名对不上）` : ""}`;
}

export function renderDocsText(r: DocsReport, opts: { detail?: boolean } = {}): string {
  const out = [docsHeadline(r)];
  for (const f of r.findings) {
    if (f.level === "gray") continue;
    out.push(`${at(f)}  ${f.written}  → ${f.expected}`);
    if (opts.detail) out.push(`    ${LEVEL[f.level]}：${f.text}`);
  }
  if (opts.detail) {
    const gray = r.findings.filter((f) => f.level === "gray");
    if (gray.length) {
      out.push("", "图里少了（提示，不算问题）：");
      for (const f of gray) out.push(`  ${f.expected}  ${at(f)}`);
    }
    if (r.resolved.length) {
      out.push("", "按字面没找到、但认出来了（不算过时）：");
      for (const x of r.resolved) out.push(`  ${x.repo}/${x.file}:${x.line}  ${x.written}  ${HOW[x.how]}${x.matches.length ? `：${x.matches.join("、")}` : ""}`);
    }
    if (r.docs.length) out.push("", "看了：", ...r.docs.map((d) => `  ${d.repo}/${d.file}`));
    if (r.notes.length) out.push("", "顺带说一声：", ...r.notes.map((n) => `  ${n}`));
  }
  return out.join("\n") + "\n";
}
