// 跑命令的薄薄一层：照命令行的 status、deps、impact 一样收集，再交给 views.ts 整理。
// 只读：只有 fetch 为 true 时跑 `git fetch --all --prune`（在 src/status/collect.ts 里，走 GitRunner）。

import { scan } from "../deps/scan.ts";
import type { GitRunner } from "../git.ts";
import { collectImpact } from "../impact/collect.ts";
import { renderSvg } from "../render/deps-svg.ts";
import { renderImpactSvg } from "../render/impact-svg.ts";
import { buildLanes, laneInput } from "../render/lanes-layout.ts";
import { renderLanesSvg } from "../render/lanes-svg.ts";
import { collectAll } from "../status/collect.ts";
import type { GhRunner } from "../status/gh.ts";
import { collectGraph } from "../status/graph.ts";
import { buildReport } from "../status/judge.ts";
import type { RepoDir } from "../workspace.ts";
import { depsView, impactView, statusView, type DepsView, type ImpactView, type StatusView } from "./views.ts";

export interface LoadOptions {
  git: GitRunner;
  /** 不给就不查 PR。 */
  gh?: GhRunner;
  now?: () => number;
}

export async function loadStatus(dirs: RepoDir[], o: LoadOptions, fetch = false): Promise<StatusView> {
  const { facts, notes, prNote } = await collectAll(dirs, { git: o.git, gh: o.gh, fetch });
  const report = buildReport(facts, (o.now ?? Date.now)(), notes, prNote);
  const models = await Promise.all(
    facts.map(async (f) => {
      const dir = dirs.find((d) => d.name === f.name)!;
      const graph = await collectGraph(o.git, dir.path, f);
      return buildLanes(laneInput(f, report.repos.find((r) => r.name === f.name)!, graph));
    }),
  );
  return statusView(report, {
    light: renderLanesSvg(models, { theme: "light", ids: true }),
    dark: renderLanesSvg(models, { theme: "dark", ids: true }),
  });
}

export async function loadDeps(dirs: RepoDir[], o: LoadOptions): Promise<DepsView> {
  const snap = await scan(dirs, { git: o.git });
  return depsView(snap, {
    light: renderSvg(snap, { theme: "light", ids: true }),
    dark: renderSvg(snap, { theme: "dark", ids: true }),
  });
}

/** 认不出输入时返回一句原因（和命令行一样）。 */
export async function loadImpact(dirs: RepoDir[], input: string, o: LoadOptions): Promise<ImpactView | string> {
  const got = await collectImpact(dirs, input, { git: o.git });
  if (typeof got === "string") return got;
  return impactView(got.impact, {
    light: renderImpactSvg(got.impact, { theme: "light", ids: true }),
    dark: renderImpactSvg(got.impact, { theme: "dark", ids: true }),
  });
}
