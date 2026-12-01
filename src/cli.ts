#!/usr/bin/env node
// codeatlas <命令> [参数]：每个命令一个文件 src/commands/<命令>.ts，导出 `summary`（一句话）和 `run(args)`。
// 加命令只加文件，不改这里。

import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

interface Command {
  summary: string;
  run(args: string[]): Promise<number | void>;
}

// 开发时直接跑 src/cli.ts，命令是 .ts；编进包里（dist/）是 .js，旁边还有 .d.ts。两种都认。
const dir = fileURLToPath(new URL("./commands/", import.meta.url));
const files = readdirSync(dir).filter((f) => /\.[jt]s$/.test(f) && !/\.d\.ts$|\.test\.[jt]s$/.test(f));
const ext = new Map(files.map((f) => [f.slice(0, -3), f.slice(-3)]));
const names = [...ext.keys()].sort();

async function load(name: string): Promise<Command> {
  return (await import(`./commands/${name}${ext.get(name)}`)) as Command;
}

const [cmd, ...rest] = process.argv.slice(2);
if (!cmd || cmd === "help" || cmd === "--help" || !names.includes(cmd)) {
  if (cmd && cmd !== "help" && cmd !== "--help") console.error(`没有这个命令：${cmd}\n`);
  console.log("codeatlas <命令> [文件夹…]\n");
  for (const n of names) console.log(`  ${n.padEnd(10)} ${(await load(n)).summary}`);
  process.exitCode = cmd && cmd !== "help" && cmd !== "--help" ? 2 : 0;
} else {
  const code = await (await load(cmd)).run(rest);
  if (typeof code === "number") process.exitCode = code;
}
