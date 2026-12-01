// 问本机 gh 要 PR：execFile、不经 shell、不弹登录框。测试里换成假的 GhRunner。

import { execFile } from "node:child_process";
import { parsePrs } from "./parse.ts";
import type { PrInfo } from "./types.ts";

export type GhRunner = (cwd: string, args: string[]) => Promise<string>;

export class GhError extends Error {
  readonly missing: boolean;
  readonly stderr: string;
  constructor(message: string, stderr: string, missing: boolean) {
    super(message);
    this.stderr = stderr;
    this.missing = missing;
  }
}

export const runGh: GhRunner = (cwd, args) =>
  new Promise((resolve, reject) => {
    execFile(
      "gh",
      args,
      {
        cwd,
        timeout: 30_000,
        windowsHide: true,
        maxBuffer: 16 * 1024 * 1024,
        env: { ...process.env, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", NO_COLOR: "1" },
      },
      (err, stdout, stderr) => {
        if (err) {
          const missing = (err as NodeJS.ErrnoException).code === "ENOENT";
          reject(new GhError(missing ? "没装 gh" : `gh ${args[0]} 失败`, String(stderr), missing));
        } else resolve(String(stdout));
      },
    );
  });

export type GhResult = { kind: "ok"; prs: PrInfo[] } | { kind: "missing" } | { kind: "auth" } | { kind: "error"; message: string };

const AUTH = /auth login|not logged|authenticat|GH_TOKEN|401|Bad credentials/i;

export async function listPrs(gh: GhRunner, cwd: string, slug: string): Promise<GhResult> {
  let out: string;
  try {
    out = await gh(cwd, [
      "pr", "list", "--repo", slug, "--state", "all", "--limit", "100",
      "--json", "number,title,state,isDraft,headRefName,url,statusCheckRollup",
    ]);
  } catch (e) {
    if (e instanceof GhError && e.missing) return { kind: "missing" };
    const stderr = e instanceof GhError ? e.stderr : String(e);
    if (AUTH.test(stderr)) return { kind: "auth" };
    const first = stderr.trim().split(/\r?\n/)[0] || "gh 失败";
    return { kind: "error", message: first.length > 80 ? `${first.slice(0, 80)}…` : first };
  }
  try {
    return { kind: "ok", prs: parsePrs(out) };
  } catch {
    return { kind: "error", message: "gh 的输出看不懂" };
  }
}
