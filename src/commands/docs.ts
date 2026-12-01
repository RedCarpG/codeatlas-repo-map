// codeatlas docs [文件夹…]：核对仓库里手写的结构图、代码地图有没有过时（设计 §8、§10 第 5 步）。只报事实，不改文件。
//   --detail   每处的说明、图里少了的关系、看了哪些文档
//   --json     结构化结果：每处的出处、现在写的、应该是什么（给 AI 起草改法用）
// 退出码：看完就是 0（过时的看输出）；没找到仓库 1；参数错 2。

import { collectDocs } from "../docs/collect.ts";
import { renderDocsText } from "../render/docs-text.ts";
import { findRepos } from "../workspace.ts";

export const summary = "核对手写的结构图、代码地图有没有过时（--detail、--json）";

export async function run(args: string[]): Promise<number> {
  const folders: string[] = [];
  let json = false;
  let detail = false;
  for (const x of args) {
    if (x === "--json") json = true;
    else if (x === "--detail") detail = true;
    else if (x.startsWith("--")) {
      console.error(`不认识的参数：${x}\n用法：codeatlas docs [文件夹…] [--detail] [--json]`);
      return 2;
    } else folders.push(x);
  }
  const dirs = findRepos(folders.length ? folders : ["."]);
  if (!dirs.length) {
    console.log("这里没找到 git 仓库（往下找了两层）");
    return 1;
  }
  const report = await collectDocs(dirs);
  process.stdout.write(json ? JSON.stringify(report, null, 2) + "\n" : renderDocsText(report, { detail }));
  return 0;
}
