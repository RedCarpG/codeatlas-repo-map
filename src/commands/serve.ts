// codeatlas serve [文件夹…] [--port <端口>] [--no-pr]：本机网页（设计 §12）。
// 只监听 127.0.0.1；端口默认 4780，被占就往后找。文件夹：命令行给的优先，不给就用 ~/.codeatlas/config.json 记下的，
// 都没有就用当前文件夹；网页上能增删记下的列表。只读：除了网页上点「拉取」跑 git fetch。

import { runGit } from "../git.ts";
import { createApp, DEFAULT_PORT, listen } from "../serve/server.ts";
import { runGh } from "../status/gh.ts";

export const summary = "本机网页：现状、依赖、影响面放在一个页面里（--port <端口>）";

const USAGE = "codeatlas serve [文件夹…] [--port 端口] [--no-pr]";

export interface ServeArgs {
  folders: string[];
  port: number;
  pr: boolean;
  help?: boolean;
}

export function parseArgs(args: string[]): ServeArgs | string {
  const a: ServeArgs = { folders: [], port: DEFAULT_PORT, pr: true };
  for (let i = 0; i < args.length; i++) {
    const x = args[i]!;
    if (x === "--port") {
      const v = args[++i];
      if (v === undefined || !/^\d+$/.test(v) || Number(v) > 65535) return "--port 后面要跟一个端口号（0–65535）";
      a.port = Number(v);
    } else if (x === "--no-pr") a.pr = false;
    else if (x === "-h" || x === "--help") a.help = true;
    else if (x.startsWith("-")) return `不认识的参数：${x}`;
    else a.folders.push(x);
  }
  return a;
}

export async function run(args: string[]): Promise<number | void> {
  const a = parseArgs(args);
  if (typeof a === "string") {
    console.error(`${a}\n${USAGE}`);
    return 2;
  }
  if (a.help) {
    console.log(USAGE);
    return 0;
  }
  const server = createApp({ folders: a.folders, git: runGit, gh: a.pr ? runGh : undefined });
  let port: number;
  try {
    port = await listen(server, a.port);
  } catch (e) {
    console.error(`开不了端口：${(e as Error).message}`);
    return 1;
  }
  console.log(`CodeAtlas 在 http://127.0.0.1:${port}/ （Ctrl+C 停）`);
  // 一直跑到 Ctrl+C。
  await new Promise<void>((resolve) => {
    const stop = () => {
      server.close(() => resolve());
      server.closeAllConnections();
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
}
