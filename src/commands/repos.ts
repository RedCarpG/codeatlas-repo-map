// codeatlas repos [文件夹…]：列出会看哪些仓库（不给文件夹就是当前文件夹）。用来先确认范围。

import { findRepos } from "../workspace.ts";

export const summary = "列出会看哪些仓库";

export async function run(args: string[]): Promise<number> {
  const repos = findRepos(args.length ? args : ["."]);
  if (!repos.length) {
    console.log("这里没找到 git 仓库（往下找了两层）");
    return 1;
  }
  for (const r of repos) console.log(`${r.name}\t${r.path}`);
  return 0;
}
