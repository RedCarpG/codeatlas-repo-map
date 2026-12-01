// 选集成分支（设计 §3）：deps、impact、status 共用一个规则。
// 本地 DEV → origin/HEAD 指向的 → origin/DEV、origin/main、origin/master（浅克隆常常没有 origin/HEAD）
// → 本地 main、master → 当前分支 → HEAD。用到当前分支或 HEAD 时 fallback 为真，输出里要说一声。
// 判断是纯函数 pickIntegration；readIntegration 只跑几条只读的 git 命令拿事实。

import type { GitRunner } from "./git.ts";

export const REMOTE_FALLBACKS = ["origin/DEV", "origin/main", "origin/master"];
export const LOCAL_FALLBACKS = ["main", "master"];

export interface IntegrationFacts {
  /** 存在的本地分支（只看 DEV、main、master）。 */
  localBranches?: string[];
  /** origin/HEAD 指向的，形如 "origin/main"。 */
  originHead?: string;
  /** 存在的远端分支（只看 origin/DEV、origin/main、origin/master）。 */
  remoteBranches?: string[];
  /** 当前分支名；分离 HEAD 时没有。 */
  current?: string;
}

export interface Integration {
  /** 给 git 用的名字："DEV"、"origin/main"、"main"、当前分支或 "HEAD"。 */
  ref: string;
  /** 分支名（去掉 origin/）："DEV"、"main"；分离 HEAD 时是 null。 */
  name: string | null;
  /** 用的是当前分支或 HEAD，不是认得的集成分支。 */
  fallback: boolean;
}

const stripOrigin = (r: string) => r.replace(/^origin\//, "");

export function pickIntegration(f: IntegrationFacts): Integration {
  const local = f.localBranches ?? [];
  if (local.includes("DEV")) return { ref: "DEV", name: "DEV", fallback: false };
  if (f.originHead && f.originHead !== "origin/HEAD") return { ref: f.originHead, name: stripOrigin(f.originHead), fallback: false };
  for (const b of REMOTE_FALLBACKS) if (f.remoteBranches?.includes(b)) return { ref: b, name: stripOrigin(b), fallback: false };
  for (const b of LOCAL_FALLBACKS) if (local.includes(b)) return { ref: b, name: b, fallback: false };
  if (f.current) return { ref: f.current, name: f.current, fallback: true };
  return { ref: "HEAD", name: null, fallback: true };
}

/** 用到当前分支或 HEAD 时说的那一句。 */
export function fallbackNote(repo: string, i: Integration): string {
  return `${repo}：没有 DEV、origin/HEAD、${REMOTE_FALLBACKS.join("、")}、${LOCAL_FALLBACKS.join("、")}，集成分支用的是当前的 ${i.ref}`;
}

const tryGit = async (git: GitRunner, cwd: string, args: string[]): Promise<string | undefined> => {
  try {
    return await git(cwd, args);
  } catch {
    return undefined;
  }
};

export async function readIntegration(git: GitRunner, cwd: string): Promise<Integration> {
  const watched = [...["DEV", ...LOCAL_FALLBACKS].map((b) => `refs/heads/${b}`), ...REMOTE_FALLBACKS.map((b) => `refs/remotes/${b}`)];
  const [refs, originHead, current] = await Promise.all([
    tryGit(git, cwd, ["for-each-ref", "--format=%(refname)", ...watched]),
    tryGit(git, cwd, ["symbolic-ref", "-q", "--short", "refs/remotes/origin/HEAD"]),
    tryGit(git, cwd, ["symbolic-ref", "-q", "--short", "HEAD"]),
  ]);
  const have = new Set((refs ?? "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean));
  return pickIntegration({
    localBranches: ["DEV", ...LOCAL_FALLBACKS].filter((b) => have.has(`refs/heads/${b}`)),
    originHead: originHead?.trim() || undefined,
    remoteBranches: REMOTE_FALLBACKS.filter((b) => have.has(`refs/remotes/${b}`)),
    current: current?.trim() || undefined,
  });
}
