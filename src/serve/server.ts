// 本机网页的服务（设计 §12）：只监听 127.0.0.1；页面是 web/ 下的静态文件，数据走 /api/*。
// 只读：除了「拉取」（git fetch）和增删记下的文件夹列表（~/.codeatlas/config.json），不改任何东西。
// 别的网站不能借浏览器来调：Host 必须是本机地址；会改东西的请求要 JSON、Origin（有的话）必须是自己。

import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { findRepos, type RepoDir } from "../workspace.ts";
import { checkFolder, readFolders, sameFolder, writeFolders } from "./config.ts";
import { loadDeps, loadImpact, loadStatus, type LoadOptions } from "./load.ts";

export const DEFAULT_PORT = 4780;

/** web/ 在仓库根目录：src/serve/ 往上两层（编成 dist/serve/ 也一样）。 */
export const WEB_DIR = fileURLToPath(new URL("../../web/", import.meta.url));

export type FolderSource = "args" | "config" | "cwd";

export interface ServeOptions extends LoadOptions {
  /** 命令行给的文件夹；空就读记下的列表，没有记下的就用当前文件夹。 */
  folders: string[];
  /** 记下的列表放在 <home>/.codeatlas/config.json。 */
  home?: string;
  cwd?: string;
  webDir?: string;
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8",
};

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** 出错时给页面的一行原因：git 的错带上 stderr 第一行。 */
export function reason(e: unknown): string {
  const err = e as { message?: string; stderr?: string };
  const first = (err?.stderr ?? "").split(/\r?\n/).find((l) => l.trim())?.trim();
  return [err?.message ?? String(e), first].filter(Boolean).join("：").slice(0, 300);
}

export function createApp(o: ServeOptions): Server {
  const cwd = o.cwd ?? process.cwd();
  const webDir = o.webDir ?? WEB_DIR;
  let folders: string[];
  let source: FolderSource;
  if (o.folders.length) {
    folders = o.folders.map((f) => resolve(cwd, f));
    source = "args";
  } else {
    let saved: string[] | null = null;
    try {
      saved = readFolders(o.home);
    } catch {
      saved = null; // 坏掉的配置：当没有，页面上能改好
    }
    folders = saved ?? [cwd];
    source = saved ? "config" : "cwd";
  }

  const repos = (): RepoDir[] => {
    const found = findRepos(folders);
    if (!found.length) throw new HttpError(404, folders.length ? "这些文件夹里没找到 git 仓库（往下找了两层）" : "还没有文件夹：先加一个");
    return found;
  };

  const folderList = () => ({
    source,
    folders: folders.map((path) => ({ path, repos: findRepos([path]).map((r) => r.name) })),
  });

  async function api(req: IncomingMessage, url: URL): Promise<unknown> {
    const route = `${req.method} ${url.pathname}`;
    switch (route) {
      case "GET /api/status":
        return loadStatus(repos(), o);
      case "POST /api/fetch":
        await body(req);
        return loadStatus(repos(), o, true);
      case "GET /api/deps":
        return loadDeps(repos(), o);
      case "GET /api/impact": {
        const q = (url.searchParams.get("q") ?? "").trim();
        if (!q) throw new HttpError(400, "输入一个文件名、仓库名或名字");
        const got = await loadImpact(repos(), q, o);
        if (typeof got === "string") throw new HttpError(400, got);
        return got;
      }
      case "GET /api/folders":
        return folderList();
      case "POST /api/folders": {
        const b = await body(req);
        const p = checkFolder(String(b.path ?? ""), cwd);
        if (typeof p === "string") throw new HttpError(400, p);
        if (!folders.some((f) => sameFolder(f, p.path))) folders = [...folders, p.path];
        writeFolders(folders, o.home);
        source = "config";
        return folderList();
      }
      case "DELETE /api/folders": {
        const b = await body(req);
        const path = String(b.path ?? "");
        if (!folders.some((f) => sameFolder(f, path))) throw new HttpError(404, `列表里没有：${path}`);
        folders = folders.filter((f) => !sameFolder(f, path));
        writeFolders(folders, o.home);
        source = "config";
        return folderList();
      }
    }
    throw new HttpError(404, `没有这个接口：${route}`);
  }

  async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
    if (!/^application\/json\b/i.test(req.headers["content-type"] ?? "")) throw new HttpError(415, "要用 JSON");
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const c of req as AsyncIterable<Buffer>) {
      size += c.length;
      if (size > 64 * 1024) throw new HttpError(413, "太大了");
      chunks.push(c);
    }
    const text = Buffer.concat(chunks).toString("utf8").trim();
    if (!text) return {};
    try {
      const v = JSON.parse(text) as unknown;
      return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
    } catch {
      throw new HttpError(400, "不是合法的 JSON");
    }
  }

  async function file(res: ServerResponse, pathname: string): Promise<void> {
    const rel = pathname === "/" ? "index.html" : decodeURIComponent(pathname.slice(1));
    const full = normalize(join(webDir, rel));
    if (!full.startsWith(normalize(webDir.endsWith(sep) ? webDir : webDir + sep))) throw new HttpError(404, "没有这个文件");
    let data: Buffer;
    try {
      data = await readFile(full);
    } catch {
      throw new HttpError(404, "没有这个文件");
    }
    res.writeHead(200, { "content-type": TYPES[extname(full).toLowerCase()] ?? "application/octet-stream", "cache-control": "no-store", "x-content-type-options": "nosniff" });
    res.end(data);
  }

  const server = createServer(async (req, res) => {
    const port = (server.address() as AddressInfo | null)?.port;
    const host = req.headers.host ?? "";
    const send = (status: number, value: unknown) => {
      res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
      res.end(JSON.stringify(value));
    };
    try {
      if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) throw new HttpError(403, "只接受本机地址");
      const url = new URL(req.url ?? "/", `http://${host}`);
      if (url.pathname.startsWith("/api/")) {
        if (req.method !== "GET") {
          const origin = req.headers.origin;
          if (origin !== undefined && origin !== `http://${host}`) throw new HttpError(403, "不接受别的网站的请求");
        }
        send(200, await api(req, url));
      } else if (req.method === "GET" || req.method === "HEAD") await file(res, url.pathname);
      else throw new HttpError(405, "不支持");
    } catch (e) {
      if (res.headersSent) return void res.end();
      send(e instanceof HttpError ? e.status : 500, { error: e instanceof HttpError ? e.message : reason(e) });
    }
  });
  return server;
}

/** 从 port 开始找一个空着的端口（被占就换下一个，最多试 tries 个）；port 是 0 就让系统挑。 */
export function listen(server: Server, port: number, tries = 20): Promise<number> {
  return new Promise((resolve, reject) => {
    let p = port;
    let left = tries;
    const attempt = () => {
      const onError = (e: NodeJS.ErrnoException) => {
        server.off("listening", onListening);
        if (e.code === "EADDRINUSE" && p !== 0 && --left > 0) {
          p++;
          attempt();
        } else reject(e);
      };
      const onListening = () => {
        server.off("error", onError);
        resolve((server.address() as AddressInfo).port);
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(p, "127.0.0.1");
    };
    attempt();
  });
}
