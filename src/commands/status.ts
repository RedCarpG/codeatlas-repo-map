// codeatlas status [文件夹…]：每个仓库现在什么状态（设计 §6）。
//   --fetch          先 `git fetch --all --prune`
//   --detail         各仓库的明细、工作树、PR 没查的原因
//   --json           结构化结果（不带本机路径）
//   --no-pr          不查 PR
//   --svg <文件>     分支泳道图（--theme dark 深色背景；--repo <名字> 只画一个仓库）
// 只读；PR 用本机 gh，没装或没登录就跳过。

import { writeFileSync } from "node:fs";
import { runGit } from "../git.ts";
import { buildLanes, laneInput } from "../render/lanes-layout.ts";
import { renderLanesSvg, type Theme } from "../render/lanes-svg.ts";
import { collectAll } from "../status/collect.ts";
import { runGh } from "../status/gh.ts";
import { collectGraph } from "../status/graph.ts";
import { buildReport } from "../status/judge.ts";
import { renderJson, renderText } from "../status/render.ts";
import { findRepos } from "../workspace.ts";

export const summary = "每个仓库现在什么状态（--detail 看明细，--svg <文件> 画分支泳道图）";

const USAGE = "codeatlas status [文件夹…] [--fetch] [--detail] [--json] [--no-pr] [--svg 文件 [--theme dark] [--repo 名字]]";

export interface StatusArgs {
  folders: string[];
  fetch: boolean;
  detail: boolean;
  json: boolean;
  pr: boolean;
  svg?: string;
  repo?: string;
  theme: Theme;
  help?: boolean;
}

export function parseArgs(args: string[]): StatusArgs | string {
  const a: StatusArgs = { folders: [], fetch: false, detail: false, json: false, pr: true, theme: "light" };
  for (let i = 0; i < args.length; i++) {
    const x = args[i]!;
    const val = (): string | null => {
      const v = args[++i];
      return v === undefined || v.startsWith("--") ? null : v;
    };
    if (x === "--fetch") a.fetch = true;
    else if (x === "--detail") a.detail = true;
    else if (x === "--json") a.json = true;
    else if (x === "--no-pr") a.pr = false;
    else if (x === "-h" || x === "--help") a.help = true;
    else if (x === "--svg" || x === "--repo" || x === "--theme") {
      const v = val();
      if (v == null) return `${x} 后面要跟一个值`;
      if (x === "--svg") a.svg = v;
      else if (x === "--repo") a.repo = v;
      else if (v !== "light" && v !== "dark") return "--theme 只能是 light 或 dark";
      else a.theme = v;
    } else if (x.startsWith("-")) return `不认识的参数：${x}`;
    else a.folders.push(x);
  }
  if ((a.repo || a.theme !== "light") && !a.svg) return "--repo、--theme 要和 --svg 一起用";
  return a;
}

export async function run(args: string[]): Promise<number> {
  const a = parseArgs(args);
  if (typeof a === "string") {
    console.error(`${a}\n${USAGE}`);
    return 2;
  }
  if (a.help) {
    console.log(USAGE);
    return 0;
  }
  const repos = findRepos(a.folders.length ? a.folders : ["."]);
  if (!repos.length) {
    console.log("这里没找到 git 仓库（往下找了两层）");
    return 1;
  }
  const { facts, notes, prNote } = await collectAll(repos, { git: runGit, gh: a.pr ? runGh : undefined, fetch: a.fetch });
  const report = buildReport(facts, Date.now(), notes, prNote);

  if (a.svg) {
    let picked = facts;
    if (a.repo) {
      picked = facts.filter((f) => f.name.toLowerCase() === a.repo!.toLowerCase());
      if (!picked.length) {
        console.error(`没有叫 ${a.repo} 的仓库；看到的有：${facts.map((f) => f.name).join("、")}`);
        return 2;
      }
    }
    const models = await Promise.all(
      picked.map(async (f) => {
        const dir = repos.find((r) => r.name === f.name)!;
        const graph = await collectGraph(runGit, dir.path, f);
        return buildLanes(laneInput(f, report.repos.find((r) => r.name === f.name)!, graph));
      }),
    );
    writeFileSync(a.svg, renderLanesSvg(models, { theme: a.theme }), "utf8");
  }

  const color = !a.json && process.stdout.isTTY && !process.env.NO_COLOR;
  console.log(a.json ? renderJson(report) : renderText(report, { color, detail: a.detail }));
  if (a.svg && !a.json) console.log(`图写到 ${a.svg}`);
  return 0;
}
