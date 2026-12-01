// port 端口（§3.1）：代码里写死的 127.0.0.1:<端口>、localhost:<端口>。同一行有 listen(、--port、PORT=、0.0.0.0 这类
// 的算监听，别的算连接；单独的 listen(3000)、--port 3000、PORT=3000 也算监听。
// 同一个端口一个仓库监听、另一个仓库连 → 一条边（监听的是 from，连的是 to）。不标颜色。

import type { RepoView } from "../gitview.ts";
import type { Edge, Evidence } from "../types.ts";

/** 只看代码和配置（文档里的「打开 http://localhost:3000」不算）。 */
export const PORT_FILES = [
  "*.ts", "*.tsx", "*.mts", "*.cts", "*.js", "*.jsx", "*.mjs", "*.cjs", "*.vue", "*.svelte",
  "*.py", "*.go", "*.rs", "*.java", "*.kt", "*.cs", "*.rb", "*.php", "*.lua",
  "*.sh", "*.ps1", "*.bat", "*.cmd",
  "*.json", "*.toml", "*.yaml", "*.yml", "*.ini", "*.cfg", "*.conf", "*.env", ".env.example", "Dockerfile", "*.dockerfile", "Makefile", "Procfile",
];
const EXCLUDE = [":(exclude,glob)**/*-lock.json", ":(exclude,glob)**/*.lock", ":(exclude,glob)**/pnpm-lock.yaml"];

const S = "[[:space:]]";
/** git grep -E 用（POSIX 写法，Windows 上的 git 也认）。 */
const GREP = `(127\\.0\\.0\\.1|localhost|0\\.0\\.0\\.0|\\[::1\\]):[0-9]{2,5}|listen${S}*\\(${S}*[0-9]{2,5}|--port[= ]+[0-9]{2,5}|PORT${S}*[=:]${S}*["']?[0-9]{2,5}`;

const HOST_RE = /(127\.0\.0\.1|localhost|0\.0\.0\.0|\[::1\]):(\d{2,5})(?!\d)/gi;
const LISTEN_ONLY = [/\blisten\s*\(\s*(\d{2,5})(?!\d)/g, /--port[= ]+(\d{2,5})(?!\d)/g, /\bPORT\s*[=:]\s*["']?(\d{2,5})(?!\d)/g];
const LISTEN_HINT = /\blisten\s*\(|--port\b|\bPORT\s*[=:]|\bbind\s*\(|createServer|\bserve\s*\(|--listen\b|--host\b/;

export type PortRole = "listen" | "connect";

/** 一行里的端口和角色；同一行同一个端口既像监听又像连接时算监听。 */
export function portsInLine(text: string): { port: number; role: PortRole }[] {
  const out = new Map<number, PortRole>();
  const put = (p: string, role: PortRole) => {
    const n = Number(p);
    if (!(n >= 1 && n <= 65535)) return;
    if (out.get(n) !== "listen") out.set(n, role);
  };
  const hint = LISTEN_HINT.test(text);
  for (const m of text.matchAll(HOST_RE)) put(m[2]!, hint || m[1] === "0.0.0.0" ? "listen" : "connect");
  for (const re of LISTEN_ONLY) for (const m of text.matchAll(re)) put(m[1]!, "listen");
  return [...out].map(([port, role]) => ({ port, role }));
}

export interface PortHit {
  repo: string;
  port: number;
  role: PortRole;
  evidence: Evidence;
}

export async function findPorts(repo: RepoView): Promise<PortHit[]> {
  const hits = await repo.grep([GREP], { pathspec: [...PORT_FILES, ...EXCLUDE] });
  const out: PortHit[] = [];
  for (const h of hits) for (const p of portsInLine(h.text)) out.push({ repo: repo.name, ...p, evidence: { repo: repo.name, file: h.file, line: h.line } });
  return out;
}

/** 同一个端口：每个监听的仓库 → 每个连它的别的仓库，一条边，出处是两边的那几行。 */
export function portEdges(hits: PortHit[]): Edge[] {
  const by = new Map<number, PortHit[]>();
  for (const h of hits) by.set(h.port, [...(by.get(h.port) ?? []), h]);
  const edges: Edge[] = [];
  for (const [port, list] of [...by].sort((a, b) => a[0] - b[0])) {
    const listeners = [...new Set(list.filter((h) => h.role === "listen").map((h) => h.repo))].sort();
    const clients = [...new Set(list.filter((h) => h.role === "connect").map((h) => h.repo))].sort();
    for (const l of listeners) {
      for (const c of clients) {
        if (l === c) continue;
        const evidence = [...list.filter((h) => h.repo === c && h.role === "connect"), ...list.filter((h) => h.repo === l && h.role === "listen")].map((h) => h.evidence);
        edges.push({ kind: "port", from: l, to: c, what: `:${port}`, evidence });
      }
    }
  }
  return edges;
}
