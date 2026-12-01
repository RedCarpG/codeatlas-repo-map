// codeatlas impact <文件路径或名字> [文件夹…]：改它会碰到谁（设计 §5）。
//   输入：「仓库/路径」、只给文件名、仓库名，或 .codeatlas.json 的 usage 收集到的名字
//   --detail          每一处出处（文件:行）
//   --svg <文件>      只画受影响部分的小图（--theme dark 深色背景）
//   --json            结构化结果（不带本机路径）
// 退出码：算完就是 0；没找到仓库 1；参数错、认不出输入 2。

import { writeFileSync } from "node:fs";
import { collectImpact } from "../impact/collect.ts";
import type { Theme } from "../render/deps-svg.ts";
import { renderImpactSvg } from "../render/impact-svg.ts";
import { renderImpactText } from "../render/impact-text.ts";
import { findRepos } from "../workspace.ts";

export const summary = "改一个文件或名字会碰到哪些仓库、要跑什么测试（--detail、--svg <文件>）";

export interface ImpactArgs {
  target?: string;
  folders: string[];
  detail: boolean;
  json: boolean;
  svg?: string;
  theme: Theme;
}

export function parseArgs(args: string[]): ImpactArgs | string {
  const a: ImpactArgs = { folders: [], detail: false, json: false, theme: "light" };
  for (let i = 0; i < args.length; i++) {
    const x = args[i]!;
    const val = () => {
      const v = args[++i];
      if (v === undefined || v.startsWith("--")) throw new Error(`${x} 后面要跟一个值`);
      return v;
    };
    try {
      if (x === "--detail") a.detail = true;
      else if (x === "--json") a.json = true;
      else if (x === "--svg") a.svg = val();
      else if (x === "--theme") {
        const v = val();
        if (v !== "light" && v !== "dark") return "--theme 只能是 light 或 dark";
        a.theme = v;
      } else if (x.startsWith("--")) return `不认识的参数：${x}`;
      else if (a.target === undefined) a.target = x;
      else a.folders.push(x);
    } catch (e) {
      return (e as Error).message;
    }
  }
  if (!a.target) return "要给一个文件路径或名字";
  return a;
}

export async function run(args: string[]): Promise<number> {
  const a = parseArgs(args);
  if (typeof a === "string") {
    console.error(`${a}\n用法：codeatlas impact <仓库/路径 | 文件名 | 名字> [文件夹…] [--detail] [--json] [--svg 文件 [--theme dark]]`);
    return 2;
  }
  const dirs = findRepos(a.folders.length ? a.folders : ["."]);
  if (!dirs.length) {
    console.log("这里没找到 git 仓库（往下找了两层）");
    return 1;
  }
  const got = await collectImpact(dirs, a.target!);
  if (typeof got === "string") {
    console.error(got);
    return 2;
  }
  if (a.svg) writeFileSync(a.svg, renderImpactSvg(got.impact, { theme: a.theme }), "utf8");
  if (a.json) process.stdout.write(JSON.stringify(got.impact, null, 2) + "\n");
  else process.stdout.write(renderImpactText(got.impact, { detail: a.detail }));
  if (!a.json && a.svg) console.log(`图写到 ${a.svg}`);
  return 0;
}
