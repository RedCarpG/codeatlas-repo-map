// 快照（设计 §4）的类型。快照里不放本机绝对路径：仓库用名字，文件用仓库内的相对路径（斜杠分隔）。

/** 红：要管；黄：留意；灰：不用管（只是说一声）。 */
export type Level = "red" | "yellow" | "gray";

export interface Evidence {
  repo: string;
  file: string;
  line?: number;
}

export interface Drift {
  level: Level;
  /** 一句话：哪里对不上。 */
  text: string;
  /** 怎么修：一个动词开头的短句，比如「改成 #v1.3.0：plugin-b/package.json」。 */
  fix: string;
  /** 图上用的极短标注（版本号、数字），比如「v1.2.0→v1.3.0」「差 30 天」；没有就不标字。 */
  label?: string;
}

/** 通用的关系是 dep、copy、path、pair、port、link；`.codeatlas.json` 里声明的规则可以用自己的名字（load、publish……）。 */
export type EdgeKind = "dep" | "copy" | "path" | "pair" | "port" | "link" | (string & {});

export interface Edge {
  kind: EdgeKind;
  /** 被用的一方（提供的）。 */
  from: string;
  /** 用它的一方。 */
  to: string;
  /** 用的是什么：包名、文件夹、路径…… */
  what: string;
  evidence: Evidence[];
  drift?: Drift;
  /**
   * 两边各是哪个文件或文件夹（仓库内的相对路径，"" 是整个仓库）。impact 用它判断改一个文件会不会碰到这条边。
   * copy：from 是来源文件夹、to 是副本文件夹；pair：两边的文件；path、paths 规则：from 是指到的文件夹。
   * guessed：copy 的 SOURCE.json 没写 path，来源文件夹是按文件名猜的。
   */
  files?: { from?: string; to?: string; guessed?: boolean };
}

/** 不挂在某条边上的问题（列表里的名字没人声明、路径指到不存在的地方……）。 */
export interface Issue extends Drift {
  kind: EdgeKind;
  evidence: Evidence[];
  /** 问题指向的仓库（扫到的仓库名，或没扫到的 owner/repo）。 */
  target?: string;
}

export interface RepoInfo {
  name: string;
  /** 扫的是哪个分支（集成分支，§3）。 */
  branch: string;
  head: string;
  /** 远端，形如 github.com/owner/repo；没有 origin 就没有这一项。 */
  remote?: string;
  /** 根目录有 `.codeatlas.json`。 */
  rules?: boolean;
}

export interface Snapshot {
  scannedAt: string;
  repos: RepoInfo[];
  edges: Edge[];
  issues: Issue[];
  /** usage 规则收集到的标识符：分组名 → 排好序的标识符。 */
  uses: Record<string, string[]>;
  /** 扫的时候顺带说一声的（读不到的文件、浅克隆没有标签……）。 */
  notes: string[];
}
