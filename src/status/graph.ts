// 泳道图要的提交图：薄薄一层跑 git，解析是纯函数。只读。

import type { GitRunner } from "../git.ts";
import type { GraphCommit, RepoFacts, RepoGraph } from "./types.ts";

/** 最多往回拿多少个提交（几个分支合起来）。更早的在图上折成一段。 */
export const LOG_LIMIT = 1000;

export const LOG_FORMAT = "%H%x00%P%x00%ct";

/** `git log --format=%H%x00%P%x00%ct` 的输出 → 提交。 */
export function parseLog(out: string): GraphCommit[] {
  const list: GraphCommit[] = [];
  for (const line of out.split(/\r?\n/)) {
    if (!line) continue;
    const [sha, parents, time] = line.split("\0");
    if (!sha) continue;
    list.push({ sha, parents: parents ? parents.split(" ").filter(Boolean) : [], time: Number(time || 0) * 1000 });
  }
  return list;
}

const tryGit = async (git: GitRunner, cwd: string, args: string[]): Promise<string | null> => {
  try {
    return await git(cwd, args);
  } catch {
    return null;
  }
};

export async function collectGraph(git: GitRunner, cwd: string, facts: RepoFacts): Promise<RepoGraph> {
  const I = facts.integration;
  let integrationSha = facts.branches.find((b) => b.name === I)?.sha ?? null;
  if (!integrationSha && I && facts.hasRemote) integrationSha = (await tryGit(git, cwd, ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${I}^{commit}`]))?.trim() || null;
  const heads = [...new Set([integrationSha, ...facts.branches.map((b) => b.sha)].filter((x): x is string => !!x))];
  const [log, shallow, total] = await Promise.all([
    heads.length ? tryGit(git, cwd, ["log", "--date-order", `--max-count=${LOG_LIMIT}`, `--format=${LOG_FORMAT}`, ...heads, "--"]) : Promise.resolve(""),
    tryGit(git, cwd, ["rev-parse", "--is-shallow-repository"]),
    integrationSha ? tryGit(git, cwd, ["rev-list", "--count", "--first-parent", integrationSha]) : Promise.resolve(null),
  ]);
  const n = total != null ? Number(total.trim()) : NaN;
  return {
    integrationSha,
    commits: parseLog(log ?? ""),
    shallow: shallow?.trim() === "true",
    trunkTotal: Number.isFinite(n) ? n : null,
  };
}
