// codeatlas deps [文件夹…]：扫仓库之间的依赖关系（设计 §3–§5）。
//   --json            打印快照
//   --out <文件>      快照写进文件
//   --svg <文件>      全景图写进文件（--theme dark 深色背景；--links 也画互相提到的）
//   --focus <仓库>    只看一个仓库：上游、下游各一层
//   --detail          出处、完整说明、谁用我 / 我用谁、互相提到、顺带说一声（默认只有结论和红黄的几条）
// 退出码：扫完就是 0（红黄看输出）；没找到仓库 1；参数错 2。

import { writeFileSync } from "node:fs";
import { focus, scan } from "../deps/scan.ts";
import { renderFocus, renderText } from "../render/deps-text.ts";
import { renderSvg, type Theme } from "../render/deps-svg.ts";
import { findRepos } from "../workspace.ts";

export const summary = "扫仓库之间的依赖关系（--detail、--json、--svg <文件>、--focus <仓库>）";

export interface DepsArgs {
  folders: string[];
  json: boolean;
  out?: string;
  svg?: string;
  focus?: string;
  theme: Theme;
  links: boolean;
  detail: boolean;
}

export function parseArgs(args: string[]): DepsArgs | string {
  const a: DepsArgs = { folders: [], json: false, theme: "light", links: false, detail: false };
  for (let i = 0; i < args.length; i++) {
    const x = args[i]!;
    const val = () => {
      const v = args[++i];
      if (v === undefined || v.startsWith("--")) throw new Error(`${x} 后面要跟一个值`);
      return v;
    };
    try {
      if (x === "--json") a.json = true;
      else if (x === "--links") a.links = true;
      else if (x === "--detail") a.detail = true;
      else if (x === "--out") a.out = val();
      else if (x === "--svg") a.svg = val();
      else if (x === "--focus") a.focus = val();
      else if (x === "--theme") {
        const v = val();
        if (v !== "light" && v !== "dark") return "--theme 只能是 light 或 dark";
        a.theme = v;
      } else if (x.startsWith("--")) return `不认识的参数：${x}`;
      else a.folders.push(x);
    } catch (e) {
      return (e as Error).message;
    }
  }
  return a;
}

export async function run(args: string[]): Promise<number> {
  const a = parseArgs(args);
  if (typeof a === "string") {
    console.error(`${a}\n用法：codeatlas deps [文件夹…] [--json] [--out 文件] [--svg 文件 [--theme dark] [--links]] [--focus 仓库] [--detail]`);
    return 2;
  }
  const dirs = findRepos(a.folders.length ? a.folders : ["."]);
  if (!dirs.length) {
    console.log("这里没找到 git 仓库（往下找了两层）");
    return 1;
  }
  let snap = await scan(dirs);
  if (a.focus) {
    const f = focus(snap, a.focus);
    if (!f) {
      console.error(`没有叫 ${a.focus} 的仓库；扫到的有：${snap.repos.map((r) => r.name).join("、")}`);
      return 2;
    }
    snap = f;
  }
  if (a.out) writeFileSync(a.out, JSON.stringify(snap, null, 2) + "\n", "utf8");
  if (a.svg) writeFileSync(a.svg, renderSvg(snap, { theme: a.theme, links: a.links }), "utf8");
  if (a.json) process.stdout.write(JSON.stringify(snap, null, 2) + "\n");
  else process.stdout.write(a.focus ? renderFocus(snap, snap.repos.find((r) => r.name.toLowerCase() === a.focus!.toLowerCase())!.name, { detail: a.detail }) : renderText(snap, { detail: a.detail }));
  if (!a.json && (a.out || a.svg)) console.log([a.out && `快照写到 ${a.out}`, a.svg && `图写到 ${a.svg}`].filter(Boolean).join("；"));
  return 0;
}
