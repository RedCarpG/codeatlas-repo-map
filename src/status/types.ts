// 现状（设计 §6）用到的数据形状。Facts 是从 git、gh 读来的原样事实；Report 是判断后的结果（--json 出的就是它）。
// 不放本机绝对路径：仓库用名字，工作树用相对仓库的路径（主工作树是 "."）。

export type Level = "red" | "yellow" | "gray";

export interface BranchRef {
  name: string;
  sha: string;
  /** 跟踪的远端分支，比如 origin/feature/x；没设就是 null。 */
  upstream: string | null;
  ahead: number;
  behind: number;
  /** 设了跟踪，但远端分支已经没了（fetch --prune 之后）。 */
  gone: boolean;
  /** 最后一个提交的时间（毫秒）。 */
  committedAt: number;
  /** 在哪个工作树里检出着（绝对路径，只在收集层用）。 */
  worktreePath: string | null;
}

export type Operation = "merge" | "rebase" | "cherry-pick" | "revert" | "bisect";

export interface WorktreeEntry {
  path: string;
  sha: string | null;
  /** 短名字（不带 refs/heads/）；detached 时 null。 */
  branch: string | null;
  detached: boolean;
  bare: boolean;
  prunable: boolean;
}

export interface WorkingState {
  /** 改了的（含已暂存的、改名的）。 */
  changes: number;
  untracked: number;
  conflicts: number;
  /** 改动文件的路径（相对工作树），用来看多久前动过。 */
  paths: string[];
  /** 没跟踪的路径（文件夹带结尾的 /），用来去掉放在仓库里的别的工作树。 */
  untrackedPaths: string[];
}

export type CiState = "pass" | "fail" | "pending" | "none";

export interface PrInfo {
  number: number;
  title: string;
  state: "OPEN" | "MERGED" | "CLOSED";
  draft: boolean;
  branch: string;
  url: string;
  ci: CiState;
}

export interface WorktreeFacts {
  /** 相对仓库的路径，主工作树是 "."；用 / 分隔。 */
  rel: string;
  main: boolean;
  branch: string | null;
  detached: boolean;
  prunable: boolean;
  state: WorkingState | null;
  operation: Operation | null;
  /** 改动文件和 index 里最新的修改时间（毫秒）。 */
  touchedAt: number | null;
}

export interface BranchFacts extends BranchRef {
  /** 已经是集成分支（本地或远端）的祖先。 */
  merged: boolean;
  /** 在集成分支的第一父链上：没有自己的提交（刚开的分支，或快进合并的）。 */
  onMainline: boolean;
}

export interface RepoFacts {
  name: string;
  /** 集成分支（分支名，不带 origin/）：选法见 src/integration.ts。 */
  integration: string | null;
  /** 集成分支用的是当前分支时说的那一句（放进 notes，--detail 才看到）。 */
  integrationNote?: string;
  hasRemote: boolean;
  /** 比如 github.com/owner/repo；不是 GitHub 就是 null。不放原始地址（可能带账号、代理）。 */
  remote: string | null;
  fetchedAt: number | null;
  fetched: "ok" | "failed" | "skipped";
  branches: BranchFacts[];
  worktrees: WorktreeFacts[];
  /** null：没查（没装 gh、没登录、不是 GitHub）。 */
  prs: PrInfo[] | null;
  errors: string[];
}

export interface Issue {
  level: Level;
  /** 说的是哪个：分支名、工作树路径，或者空（整个仓库）。 */
  where: string;
  /** 极短的说明，动词开头（「可删」「推送 ↑2」）：默认输出和泳道图用。 */
  short: string;
  /** 完整的一句：--detail 用。 */
  text: string;
  /** 怎么做：在仓库根目录跑的命令。 */
  fix?: string;
}

export interface BranchReport {
  name: string;
  upstream: string | null;
  ahead: number;
  behind: number;
  gone: boolean;
  merged: boolean;
  ownCommits: boolean;
  onlyLocal: boolean;
  worktree: string | null;
  committedAt: string;
  pr: { number: number; state: PrInfo["state"]; draft: boolean; ci: CiState; url: string } | null;
}

export interface WorktreeReport {
  path: string;
  branch: string | null;
  detached: boolean;
  prunable: boolean;
  changes: number;
  untracked: number;
  conflicts: number;
  operation: Operation | null;
  touchedAt: string | null;
  /** 30 分钟内动过：可能有会话在用。 */
  recent: boolean;
}

export interface RepoReport {
  name: string;
  integration: string | null;
  remote: string | null;
  fetchedAt: string | null;
  ok: boolean;
  /** 一句话：正常的仓库就靠这一句。 */
  line: string;
  issues: Issue[];
  branches: BranchReport[];
  worktrees: WorktreeReport[];
}

export interface Action extends Issue {
  repo: string;
}

export interface StatusReport {
  generatedAt: string;
  headline: string;
  counts: { repos: number; ok: number; red: number; yellow: number };
  actions: Action[];
  repos: RepoReport[];
  /** 细节（--detail 才打印）：PR 没查的原因、合在一起看的工作树。 */
  notes: string[];
  /** PR 没查全时的一行短提示（默认输出放最后）；都查了就是 null。 */
  prNote: string | null;
}

/** 泳道图用的提交：只要 sha、父提交、时间（毫秒）。 */
export interface GraphCommit {
  sha: string;
  parents: string[];
  time: number;
}

/** 一个仓库最近的提交图（从集成分支和各本地分支往回拿一段）。 */
export interface RepoGraph {
  /** 集成分支头；本地没有就用 origin/<集成分支>；都没有是 null。 */
  integrationSha: string | null;
  commits: GraphCommit[];
  /** 浅克隆：更早的历史本地没有。 */
  shallow: boolean;
  /** 集成分支第一父链一共多少个提交（拿不到是 null）。 */
  trunkTotal: number | null;
}
