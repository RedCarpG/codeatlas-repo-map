// impact 跑命令的薄薄一层：扫仓库（或用给好的快照）、认输入、找 usage 的每一处、读各仓库的 package.json 定测试命令。
// 判断都在 compute.ts 的纯函数里。

import { runGit } from "../git.ts";
import { loadRules, usageSitesOf, type Rule, type UsageRule } from "../deps/rules/declared.ts";
import { openRepo, type RepoView } from "../deps/gitview.ts";
import { scanRepos, type ScanOptions } from "../deps/scan.ts";
import type { Snapshot } from "../deps/types.ts";
import type { RepoDir } from "../workspace.ts";
import { computeImpact, resolveTarget, testCommand, type Impact, type Site } from "./compute.ts";

const VITEST_CONFIG = /^vitest\.(?:config|workspace)\.[cm]?[jt]s$/;

export interface ImpactOptions extends ScanOptions {
  /** 已经扫好的快照（scanDeps 出的）：有它就不重扫依赖，只打开仓库读文件列表，要时再读 `.codeatlas.json`。 */
  snapshot?: Snapshot;
}

export async function collectImpact(dirs: RepoDir[], input: string, opts: ImpactOptions = {}): Promise<{ impact: Impact; snapshot: Snapshot } | string> {
  let snapshot: Snapshot;
  let repos: RepoView[];
  let rulesOf: (r: RepoView) => Promise<Rule[]>;
  if (opts.snapshot) {
    const git = opts.git ?? runGit;
    snapshot = opts.snapshot;
    repos = await Promise.all(dirs.map((d) => openRepo(git, d.name, d.path)));
    rulesOf = async (r) => (await loadRules(r))?.rules ?? [];
  } else {
    const scanned = await scanRepos(dirs, opts);
    snapshot = scanned.snapshot;
    repos = scanned.repos;
    rulesOf = async (r) => scanned.rules.get(r.name) ?? [];
  }
  const live = repos.filter((r) => r.head);
  const target = resolveTarget(input, live.map((r) => ({ name: r.name, files: r.files.keys() })), snapshot);
  if (typeof target === "string") return target;

  const sites: Site[] = [];
  if (target.type === "ident") {
    for (const r of live) {
      for (const rule of await rulesOf(r)) {
        if (rule.type !== "usage") continue;
        for (const s of await usageSitesOf(r, rule as UsageRule)) if (target.matches.includes(s.ident)) sites.push({ repo: r.name, file: s.file, line: s.line });
      }
    }
  }
  const impact = computeImpact(snapshot, target, sites);
  for (const h of impact.hits) {
    const r = live.find((x) => x.name === h.repo);
    if (!r) continue;
    const vitestConfig = [...r.files.keys()].some((f) => VITEST_CONFIG.test(f));
    h.test = testCommand(await r.read("package.json"), h.files, vitestConfig);
  }
  return { impact, snapshot };
}
