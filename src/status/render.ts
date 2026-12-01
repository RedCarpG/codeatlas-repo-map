// 文字输出（设计 §7 第 7 条）。
// 默认：第一行结论；然后要处理的一件一行「✗/! 仓库 分支  短说明  命令」；PR 没查全就最后一行说一声。都正常就只有一行。
// --detail：要处理的写完整的一句、命令单独一行；再按仓库给明细（只放上面没说过的）；最后是 notes（PR 没查的原因等）。
// 颜色只在终端里、没设 NO_COLOR 时加：红要管、黄留意、灰不用管。

import type { Level, StatusReport } from "./types.ts";

const MARK: Record<Level, string> = { red: "✗", yellow: "!", gray: "·" };
const CODE: Record<Level, string> = { red: "31", yellow: "33", gray: "90" };

export interface TextOptions {
  color?: boolean;
  detail?: boolean;
}

/** 终端里占几格：中日韩文字、全角符号算两格。 */
export function displayWidth(s: string): number {
  let w = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    w += (c >= 0x1100 && c <= 0x115f) || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3) || (c >= 0xf900 && c <= 0xfaff) || (c >= 0xfe30 && c <= 0xfe4f) || (c >= 0xff00 && c <= 0xff60) || (c >= 0xffe0 && c <= 0xffe6) || (c >= 0x20000 && c <= 0x3fffd) ? 2 : 1;
  }
  return w;
}

function pad(s: string, width: number): string {
  return s + " ".repeat(Math.max(0, width - displayWidth(s)));
}

export function renderText(r: StatusReport, opts: TextOptions | boolean = {}): string {
  const o: TextOptions = typeof opts === "boolean" ? { color: opts } : opts;
  const c = (lv: Level, s: string) => (o.color ? `\x1b[${CODE[lv]}m${s}\x1b[0m` : s);
  return o.detail ? renderDetail(r, c) : renderShort(r, c);
}

function renderShort(r: StatusReport, c: (lv: Level, s: string) => string): string {
  if (!r.actions.length) return [r.headline, r.prNote].filter(Boolean).join(" · ");
  const lines: string[] = [r.headline];
  const who = r.actions.map((a) => `${a.repo}${a.where ? ` ${a.where}` : ""}`);
  const whoW = Math.max(...who.map(displayWidth));
  const shortW = Math.max(...r.actions.map((a) => displayWidth(a.short)));
  r.actions.forEach((a, i) => {
    const cols = `${pad(who[i]!, whoW)}  ${a.fix ? `${pad(a.short, shortW)}  ${a.fix}` : a.short}`;
    lines.push(`${c(a.level, MARK[a.level])} ${cols}`);
  });
  if (r.prNote) lines.push(c("gray", r.prNote));
  return lines.join("\n");
}

function renderDetail(r: StatusReport, c: (lv: Level, s: string) => string): string {
  const lines: string[] = [r.headline];

  if (r.actions.length) {
    lines.push("", "要处理");
    for (const a of r.actions) {
      lines.push(`  ${c(a.level, MARK[a.level])} ${a.repo}${a.where ? ` ${a.where}` : ""}：${a.text}`);
      if (a.fix) lines.push(`      ${a.fix}`);
    }
  }

  if (r.repos.length) {
    lines.push("", "各仓库");
    for (const repo of r.repos) {
      lines.push(`  ${repo.name}  ${repo.ok ? c("gray", repo.line) : repo.line}`);
      // 红黄的上面「要处理」里说过了；这里只放灰的（不用管，但想知道的）。
      // 正常仓库的仓库级提示已经在那一行里。
      for (const i of repo.issues) {
        if (i.level !== "gray" || (repo.ok && i.where === "")) continue;
        lines.push(`    ${c(i.level, MARK[i.level])} ${i.where ? `${i.where}：` : ""}${i.text}`);
      }
    }
  }

  if (r.notes.length) {
    lines.push("");
    for (const n of r.notes) lines.push(c("gray", n));
  }
  return lines.join("\n");
}

export function renderJson(r: StatusReport): string {
  return JSON.stringify(r, null, 2);
}
