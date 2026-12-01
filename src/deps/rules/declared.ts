// 仓库自己在根目录 `.codeatlas.json` 里声明的关系（设计 §3.2）。CodeAtlas 只实现通用的几种规则，
// 不认任何具体项目；不执行被扫仓库里的代码，只读文件、取 JSON 字段、跑正则。
//
//   paths    某个文件里某个字段的值是指向别的仓库的路径（可以是不进 git 的本机文件）
//   provides 一些清单文件各自声明一个名字（和版本）
//   refs     某个文件里的名字列表，引用别人 provides 的名字
//   usage    在一些文件里用正则（或 JSON 字段）收集用到的标识符
//   pair     这个文件和另一个仓库的某个文件成对（改一边要改另一边；在 rules/pair.ts 里算）

import type { Found, World } from "../context.ts";
import { emptyFound, resolveLocal } from "../context.ts";
import type { RepoView } from "../gitview.ts";
import type { PairRule } from "./pair.ts";
import type { Evidence } from "../types.ts";
import { compareVersions, globToRegExp, jsonSelect, lineOf, parseJson, parseVersion } from "../util.ts";

export const RULES_FILE = ".codeatlas.json";

export interface PathsRule {
  type: "paths";
  kind?: string;
  file: string;
  json: string;
  /** 文件不进 git：读工作树。 */
  untracked?: boolean;
  /** 相对路径按什么算：仓库根（默认）或这个文件所在的文件夹。 */
  base?: "root" | "file";
}
export interface ProvidesRule {
  type: "provides";
  kind: string;
  files: string;
  /** 名字字段（`json` 是同义写法）。 */
  name?: string;
  json?: string;
  version?: string;
}
export interface RefsRule {
  type: "refs";
  kind?: string;
  /** 引用哪种 provides 的名字。 */
  provides: string;
  file: string;
  /** 选出列表里的每一项。 */
  json: string;
  /** 每一项里的名字字段；不写就是每一项本身。 */
  name?: string;
  version?: string;
}
export interface UsageRule {
  type: "usage";
  kind?: string;
  files: string;
  /** 正则：有第 1 组就收第 1 组，没有收整段。 */
  pattern?: string;
  /** 或者：从 JSON 文件里取这些字段的值。 */
  json?: string;
  /** 按哪一层文件夹分组，比如 "plugins/*"：分组名是「仓库/plugins/a」；不写就用仓库名。 */
  group?: string;
}
export type Rule = PathsRule | ProvidesRule | RefsRule | UsageRule | PairRule;

export interface RulesFile {
  rules: Rule[];
}

/** 读 `.codeatlas.json`：返回认得的规则，和认不出的说明。 */
export function parseRules(text: string): { rules: Rule[]; problems: string[] } {
  const doc = parseJson(text) as { rules?: unknown } | undefined;
  const problems: string[] = [];
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return { rules: [], problems: ["不是合法的 JSON 对象"] };
  // 没有 rules 不算错：文件里可能只写了别的（比如 docs 用的 `docs` 列表）。
  if (doc.rules === undefined) return { rules: [], problems };
  if (!Array.isArray(doc.rules)) return { rules: [], problems: ["rules 要是数组"] };
  const rules: Rule[] = [];
  doc.rules.forEach((r: unknown, i: number) => {
    const o = r as Record<string, unknown>;
    const str = (k: string) => typeof o?.[k] === "string" && (o[k] as string).length > 0;
    const bad = (why: string) => problems.push(`第 ${i + 1} 条规则${why}`);
    switch (o?.type) {
      case "paths":
        if (!str("file") || !str("json")) bad("（paths）要有 file 和 json");
        else rules.push(o as unknown as PathsRule);
        break;
      case "provides":
        if (!str("kind") || !str("files") || !(str("name") || str("json"))) bad("（provides）要有 kind、files、name");
        else rules.push(o as unknown as ProvidesRule);
        break;
      case "refs":
        if (!str("provides") || !str("file") || !str("json")) bad("（refs）要有 provides、file、json");
        else rules.push(o as unknown as RefsRule);
        break;
      case "usage":
        if (!str("files") || !(str("pattern") || str("json"))) bad("（usage）要有 files，和 pattern 或 json");
        else if (str("pattern")) {
          try {
            new RegExp(o.pattern as string);
            rules.push(o as unknown as UsageRule);
          } catch {
            bad(`（usage）的正则写错了：${o.pattern as string}`);
          }
        } else rules.push(o as unknown as UsageRule);
        break;
      case "pair":
        if (!str("file") || !str("with")) bad("（pair）要有 file 和 with（仓库名/路径）");
        else rules.push(o as unknown as PairRule);
        break;
      default:
        bad(`的 type 不认识：${String(o?.type)}（认 paths、provides、refs、usage、pair）`);
    }
  });
  return { rules, problems };
}

export async function loadRules(repo: RepoView): Promise<{ rules: Rule[]; notes: string[] } | undefined> {
  const text = await repo.read(RULES_FILE);
  if (text === undefined) return undefined;
  const { rules, problems } = parseRules(text);
  return { rules, notes: problems.map((p) => `${repo.name}/${RULES_FILE}：${p}`) };
}

const matching = (repo: RepoView, glob: string) => {
  const re = globToRegExp(glob);
  return [...repo.files.keys()].filter((f) => re.test(f)).sort();
};

const asStrings = (vals: unknown[]): string[] => vals.flatMap((v) => (typeof v === "string" ? [v] : Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []));

export interface Provided {
  kind: string;
  name: string;
  version?: string;
  repo: string;
  file: string;
  line?: number;
}

/** 第一遍：所有仓库 provides 的名字。 */
export async function collectProvides(repo: RepoView, rules: Rule[]): Promise<Provided[]> {
  const out: Provided[] = [];
  for (const r of rules) {
    if (r.type !== "provides") continue;
    const namePath = r.name ?? r.json!;
    for (const file of matching(repo, r.files)) {
      const text = await repo.read(file);
      const doc = text ? parseJson(text) : undefined;
      if (doc === undefined) continue;
      const version = r.version ? asStrings(jsonSelect(doc, r.version))[0] : undefined;
      for (const name of asStrings(jsonSelect(doc, namePath))) {
        out.push({ kind: r.kind, name, version, repo: repo.name, file, line: lineOf(text!, JSON.stringify(name)) });
      }
    }
  }
  return out;
}

/** 同一种、同一个名字在两个仓库都声明了：黄。 */
export function duplicateProvides(all: Provided[]): Found["issues"] {
  const by = new Map<string, Provided[]>();
  for (const p of all) {
    const k = `${p.kind}\0${p.name}`;
    by.set(k, [...(by.get(k) ?? []), p]);
  }
  const issues: Found["issues"] = [];
  for (const list of by.values()) {
    const repos = [...new Set(list.map((p) => p.repo))];
    if (repos.length < 2) continue;
    const p = list[0]!;
    issues.push({
      kind: p.kind,
      level: "yellow",
      text: `${p.kind} ${p.name} 在 ${repos.join("、")} 都有声明，用的时候可能拿错`,
      fix: `留一处，另一处改名或删掉：${list.map((x) => `${x.repo}/${x.file}`).join("、")}`,
      evidence: list.map((x) => ({ repo: x.repo, file: x.file, line: x.line })),
    });
  }
  return issues;
}

/** 第二遍：paths、refs、usage。 */
export async function applyRules(repo: RepoView, rules: Rule[], world: World, provided: Provided[]): Promise<Found> {
  const found = emptyFound();
  for (const r of rules) {
    if (r.type === "paths") await applyPaths(repo, r, world, found);
    else if (r.type === "refs") await applyRefs(repo, r, provided, found);
    else if (r.type === "usage") await applyUsage(repo, r, found);
  }
  return found;
}

async function applyPaths(repo: RepoView, r: PathsRule, world: World, found: Found) {
  const kind = r.kind ?? "path";
  const text = r.untracked ? await repo.readWorktree(r.file) : await repo.read(r.file);
  if (text === undefined) {
    found.notes.push(
      r.untracked
        ? `${repo.name}/${r.file} 不进 git、本机没有这个文件，${kind} 关系没扫到`
        : `${repo.name}/${r.file} 不在集成分支 ${repo.ref} 上，${kind} 关系没扫到`,
    );
    return;
  }
  const doc = parseJson(text);
  if (doc === undefined) {
    found.notes.push(`${repo.name}/${r.file} 不是合法的 JSON，${kind} 关系没扫到`);
    return;
  }
  const vals = asStrings(jsonSelect(doc, r.json));
  vals.forEach((v, i) => {
    const ev: Evidence[] = [{ repo: repo.name, file: r.file, line: lineOf(text, JSON.stringify(v).slice(1, -1)) }];
    const loc = resolveLocal(world, repo, r.file, v, [r.base === "file" ? "file" : "root"]);
    const order = vals.length > 1 ? `第 ${i + 1} 个：` : "";
    if (loc.repo && loc.repo !== repo) {
      found.edges.push({
        kind,
        from: loc.repo.name,
        to: repo.name,
        what: `${order}${loc.sub || "（仓库根）"}`,
        files: { from: loc.sub },
        evidence: ev,
        drift: loc.exists ? undefined : { level: "red", text: `${order}${loc.show} 不存在`, fix: `改 ${repo.name}/${r.file}（${r.json}），或在 ${loc.repo.name} 里先生成 ${loc.sub}`, label: "不存在" },
      });
    } else if (!loc.repo && !loc.exists) {
      found.issues.push({ kind, level: "red", text: `${order}${loc.show} 不存在`, fix: `改 ${repo.name}/${r.file}（${r.json}）`, evidence: ev });
    }
  });
}

async function applyRefs(repo: RepoView, r: RefsRule, provided: Provided[], found: Found) {
  const kind = r.kind ?? "ref";
  const text = await repo.read(r.file);
  const doc = text ? parseJson(text) : undefined;
  if (doc === undefined) {
    found.notes.push(`${repo.name}/${r.file} 读不到或不是 JSON，${kind} 关系没扫到`);
    return;
  }
  for (const item of jsonSelect(doc, r.json)) {
    const name = r.name ? asStrings(jsonSelect(item, r.name))[0] : typeof item === "string" ? item : undefined;
    if (!name) continue;
    const listed = r.version ? asStrings(jsonSelect(item, r.version))[0] : undefined;
    const ev: Evidence[] = [{ repo: repo.name, file: r.file, line: lineOf(text!, JSON.stringify(name)) }];
    const owners = provided.filter((p) => p.kind === r.provides && p.name === name);
    if (!owners.length) {
      found.issues.push({ kind, level: "yellow", text: `${r.file} 里的 ${name} 没有哪个扫到的仓库声明（${r.provides}）`, fix: `查 ${name} 是不是改了名：${repo.name}/${r.file}；或者把发它的仓库加进来`, evidence: ev });
      continue;
    }
    for (const p of owners) {
      if (p.repo === repo.name) continue;
      const a = listed ? parseVersion(listed) : undefined;
      const b = p.version ? parseVersion(p.version) : undefined;
      const newer = a && b && compareVersions(b, a) > 0;
      found.edges.push({
        kind,
        from: p.repo,
        to: repo.name,
        what: `${name}${listed ? ` ${listed}` : ""}`,
        evidence: [...ev, { repo: p.repo, file: p.file, line: p.line }],
        drift: newer ? { level: "gray", text: `${p.repo} 里 ${name} 已经是 ${p.version}，${repo.name} 的列表里还是 ${listed}（还没发）`, fix: `要发就在 ${p.repo} 走发布流程，更新 ${repo.name} 的 ${r.file}` } : undefined,
      });
    }
  }
}

export interface UsageSite {
  /** 分组名（「仓库/plugins/a」，不写 group 就是仓库名）。 */
  group: string;
  /** 收进 uses 的样子（带 kind 前缀）。 */
  ident: string;
  file: string;
  line: number;
}

/** 按一条 usage 规则，列出每一处用到（带行号）。uses 和 impact 都从这里来。 */
export async function usageSitesOf(repo: RepoView, r: UsageRule): Promise<UsageSite[]> {
  const re = r.pattern ? new RegExp(r.pattern, "g") : undefined;
  const groupRe = r.group ? globToRegExp(r.group.replace(/\/+$/, "") + "/**") : undefined;
  const groupDepth = r.group ? r.group.replace(/\/+$/, "").split("/").length : 0;
  const prefix = r.kind ? `${r.kind}:` : "";
  const out: UsageSite[] = [];
  for (const file of matching(repo, r.files)) {
    const text = await repo.read(file);
    if (!text) continue;
    let group = repo.name;
    if (groupRe) {
      if (!groupRe.test(file)) continue;
      group = `${repo.name}/${file.split("/").slice(0, groupDepth).join("/")}`;
    }
    if (re) {
      re.lastIndex = 0;
      for (const m of text.matchAll(re)) {
        const got = m[1] ?? m[0];
        if (got) out.push({ group, ident: prefix + got, file, line: text.slice(0, m.index).split("\n").length });
      }
    } else {
      const doc = parseJson(text);
      if (doc !== undefined) for (const v of asStrings(jsonSelect(doc, r.json!))) out.push({ group, ident: prefix + v, file, line: lineOf(text, JSON.stringify(v)) ?? 1 });
    }
  }
  return out;
}

async function applyUsage(repo: RepoView, r: UsageRule, found: Found) {
  for (const s of await usageSitesOf(repo, r)) {
    const list = found.uses[s.group] ?? [];
    if (!list.includes(s.ident)) list.push(s.ident);
    found.uses[s.group] = list;
  }
  for (const k of Object.keys(found.uses)) found.uses[k]!.sort();
}
