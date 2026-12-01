// 记下的文件夹列表 `~/.codeatlas/config.json`（设计 §11 第 1 条）：`{ "folders": [...] }`，只在本机。
// 这是 CodeAtlas 唯一会写的文件；别的键原样留着。home 从参数来（测试里用临时文件夹）。

import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export function configPath(home: string = homedir()): string {
  return join(home, ".codeatlas", "config.json");
}

function readRaw(file: string): Record<string, unknown> | null {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return null;
  }
  try {
    const v = JSON.parse(text.replace(/^﻿/, "")) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    throw new Error(`${file} 不是合法的 JSON`);
  }
}

/** 记下的文件夹；没有这个文件（或没有 folders）是 null。 */
export function readFolders(home?: string): string[] | null {
  const raw = readRaw(configPath(home));
  if (!raw || !Array.isArray(raw.folders)) return null;
  return raw.folders.filter((x): x is string => typeof x === "string" && x.trim() !== "");
}

/** 写回列表：先写临时文件再改名，别的键不动。 */
export function writeFolders(folders: string[], home?: string): void {
  const file = configPath(home);
  let raw: Record<string, unknown> = {};
  try {
    raw = readRaw(file) ?? {};
  } catch {
    raw = {}; // 坏掉的文件直接覆盖：网页上能改好
  }
  mkdirSync(join(file, ".."), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ ...raw, folders }, null, 2) + "\n", "utf8");
  renameSync(tmp, file);
}

/** 网页上加的一个文件夹：去掉引号和空白，转成绝对路径；不存在或不是文件夹返回一句原因。 */
export function checkFolder(input: string, base = process.cwd()): string | { path: string } {
  const s = input.trim().replace(/^["']|["']$/g, "").trim();
  if (!s) return "要给一个文件夹路径";
  const p = resolve(base, s);
  try {
    if (!statSync(p).isDirectory()) return `不是文件夹：${p}`;
  } catch {
    return `找不到：${p}`;
  }
  return { path: p };
}

/** 同一个文件夹只留一个（Windows 上不分大小写）。 */
export function sameFolder(a: string, b: string, win = process.platform === "win32"): boolean {
  const n = (s: string) => resolve(s).replace(/[\\/]+$/, "");
  return win ? n(a).toLowerCase() === n(b).toLowerCase() : n(a) === n(b);
}
