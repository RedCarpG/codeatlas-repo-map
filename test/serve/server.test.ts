// 本机网页的服务：用临时的真仓库（假项目名）、临时 HOME 跑接口。
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { request, type Server } from "node:http";
import { createServer } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runGit } from "../../src/git.ts";
import { configPath, readFolders } from "../../src/serve/config.ts";
import { createApp, listen } from "../../src/serve/server.ts";
import { wellFormed } from "../render/xml.ts";
import { cleanup, commit, git, repo, tempRoot } from "../deps/fixture.ts";
import { buildWorkspace } from "../deps/workspace.ts";

interface Res {
  status: number;
  body: string;
  json: any;
  type: string;
}

function call(port: number, method: string, path: string, opts: { body?: unknown; headers?: Record<string, string> } = {}): Promise<Res> {
  return new Promise((resolve, reject) => {
    const data = opts.body === undefined ? undefined : typeof opts.body === "string" ? opts.body : JSON.stringify(opts.body);
    const headers: Record<string, string> = { ...(data !== undefined ? { "content-type": "application/json", "content-length": String(Buffer.byteLength(data)) } : {}), ...opts.headers };
    const r = request({ host: "127.0.0.1", port, method, path, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
        let json: unknown = null;
        try {
          json = JSON.parse(body);
        } catch {
          /* 不是 JSON */
        }
        resolve({ status: res.statusCode ?? 0, body, json, type: String(res.headers["content-type"] ?? "") });
      });
    });
    r.on("error", reject);
    if (data !== undefined) r.write(data);
    r.end();
  });
}

const servers: Server[] = [];
async function start(o: Partial<Parameters<typeof createApp>[0]> & { folders: string[] }): Promise<number> {
  const s = createApp({ git: runGit, ...o });
  servers.push(s);
  return listen(s, 0);
}

let root: string;
let home: string;
let port: number;

beforeAll(async () => {
  root = tempRoot();
  buildWorkspace(root);
  home = tempRoot();
  port = await start({ folders: [root], home });
}, 60_000);

afterAll(async () => {
  await Promise.all(servers.map((s) => new Promise((r) => s.close(r))));
  cleanup();
});

describe("取数据", () => {
  it("现状：一行结论、有事的一件一行、泳道图带 data-repo", async () => {
    const r = await call(port, "GET", "/api/status");
    expect(r.status).toBe(200);
    const v = r.json;
    expect(v.summary.line).toMatch(/件要处理|都正常/);
    expect(v.summary.todo).toBe(v.items.length);
    expect(v.svg.light).toContain('data-repo="app-core"');
    expect(v.svg.dark).toContain('data-repo="app-core"');
    expect(wellFormed(v.svg.light)).toBeUndefined();
    // 不带本机路径
    expect(JSON.stringify({ ...v, svg: null })).not.toContain(root);
  });

  it("依赖：红黄一条一行，带要高亮的仓库；全景图带 data-repo、data-from", async () => {
    const r = await call(port, "GET", "/api/deps");
    expect(r.status).toBe(200);
    const v = r.json;
    expect(v.summary.todo).toBeGreaterThan(0);
    expect(v.summary.red + v.summary.yellow).toBe(v.summary.todo);
    expect(v.items[0].level).toBe("red");
    const copy = v.items.find((i: any) => i.edge?.from === "app-core" && i.edge?.to === "plugin-hub" && /copy/.test(i.head));
    expect(copy).toBeTruthy();
    expect(copy.repos).toEqual(["app-core", "plugin-hub"]);
    expect(copy.evidence[0]).toMatch(/^plugin-hub\/api\/SOURCE\.json/);
    expect(v.svg.light).toContain('data-from="app-core" data-to="plugin-hub" data-kind="copy"');
    expect(copy.edge.kind).toBe("copy");
    expect(wellFormed(v.svg.dark)).toBeUndefined();
  });

  it("影响：受影响的仓库带测试命令；认不出输入给一句原因", async () => {
    const r = await call(port, "GET", `/api/impact?q=${encodeURIComponent("app-core/api/types.ts")}`);
    expect(r.status).toBe(200);
    expect(r.json.line).toMatch(/^改 app-core\/api\/types\.ts 会碰到 \d+ 个仓库/);
    const hub = r.json.items.find((h: any) => h.repo === "plugin-hub");
    expect(hub.relations).toContain("副本");
    expect(hub.test).toMatch(/vitest/);
    expect(r.json.svg.light).toContain('data-repo="plugin-hub"');

    const bad = await call(port, "GET", `/api/impact?q=${encodeURIComponent("没有这个东西.xyz")}`);
    expect(bad.status).toBe(400);
    expect(bad.json.error).toBeTruthy();
    const empty = await call(port, "GET", "/api/impact?q=");
    expect(empty.status).toBe(400);
  });

  it("没有仓库时给一行原因，不是白屏", async () => {
    const p = await start({ folders: [tempRoot()], home: tempRoot() });
    const r = await call(p, "GET", "/api/deps");
    expect(r.status).toBe(404);
    expect(r.json.error).toMatch(/没找到 git 仓库/);
  });
});

describe("文件夹列表", () => {
  it("命令行给的优先；增删写回 <home>/.codeatlas/config.json，别的键留着", async () => {
    const h = tempRoot();
    mkdirSync(join(h, ".codeatlas"));
    writeFileSync(configPath(h), JSON.stringify({ folders: ["/nowhere"], other: 1 }));
    const p = await start({ folders: [join(root, "app-core")], home: h });
    let r = await call(p, "GET", "/api/folders");
    expect(r.json.source).toBe("args");
    expect(r.json.folders).toEqual([{ path: join(root, "app-core"), repos: ["app-core"] }]);

    r = await call(p, "POST", "/api/folders", { body: { path: join(root, "game-a") } });
    expect(r.status).toBe(200);
    expect(r.json.source).toBe("config");
    expect(r.json.folders.map((f: any) => f.repos[0])).toEqual(["app-core", "game-a"]);
    const saved = JSON.parse(readFileSync(configPath(h), "utf8"));
    expect(saved).toEqual({ folders: [join(root, "app-core"), join(root, "game-a")], other: 1 });

    // 加两次只留一个
    await call(p, "POST", "/api/folders", { body: { path: join(root, "game-a") + "/" } });
    expect(readFolders(h)).toHaveLength(2);
    // 数据跟着列表走
    const st = await call(p, "GET", "/api/deps");
    expect(st.json.counts.repos).toBe(2);

    r = await call(p, "DELETE", "/api/folders", { body: { path: join(root, "app-core") } });
    expect(r.json.folders.map((f: any) => f.path)).toEqual([join(root, "game-a")]);
    expect(readFolders(h)).toEqual([join(root, "game-a")]);

    const bad = await call(p, "POST", "/api/folders", { body: { path: join(root, "missing") } });
    expect(bad.status).toBe(400);
    expect(bad.json.error).toMatch(/找不到/);
    const notIn = await call(p, "DELETE", "/api/folders", { body: { path: "/elsewhere" } });
    expect(notIn.status).toBe(404);
  });

  it("命令行不给就读记下的；没记过就用当前文件夹，加了才写文件", async () => {
    const h = tempRoot();
    mkdirSync(join(h, ".codeatlas"));
    writeFileSync(configPath(h), JSON.stringify({ folders: [join(root, "shared-kit")] }));
    const p = await start({ folders: [], home: h });
    const r = await call(p, "GET", "/api/folders");
    expect(r.json).toEqual({ source: "config", folders: [{ path: join(root, "shared-kit"), repos: ["shared-kit"] }] });

    const h2 = tempRoot();
    const p2 = await start({ folders: [], home: h2, cwd: join(root, "plugin-dist") });
    const r2 = await call(p2, "GET", "/api/folders");
    expect(r2.json.source).toBe("cwd");
    expect(r2.json.folders[0].repos).toEqual(["plugin-dist"]);
    expect(readFolders(h2)).toBeNull();
    await call(p2, "POST", "/api/folders", { body: { path: "../game-a" } }); // 相对路径按 cwd 算
    expect(readFolders(h2)).toEqual([join(root, "plugin-dist"), join(root, "game-a")]);
  });
});

describe("拉取", () => {
  it("POST /api/fetch 跑 git fetch，拿到远端新的提交（只拉不推、不动本地分支）", async () => {
    const r0 = tempRoot();
    const remote = join(r0, "remote.git");
    git(r0, "init", "-q", "--bare", "-b", "DEV", remote);
    const mine = repo(r0, "app-core", { "a.txt": "1\n" });
    git(mine, "remote", "add", "origin", remote);
    git(mine, "push", "-q", "-u", "origin", "DEV");
    const other = join(r0, "other");
    git(r0, "clone", "-q", remote, other);
    commit(other, { "a.txt": "2\n" });
    git(other, "push", "-q", "origin", "HEAD:DEV");
    const before = git(mine, "rev-parse", "DEV").trim();

    const p = await start({ folders: [mine], home: tempRoot() });
    const s0 = await call(p, "GET", "/api/status");
    expect(s0.json.items.some((i: any) => /↓/.test(i.short))).toBe(false);
    const s1 = await call(p, "POST", "/api/fetch", { body: {} });
    expect(s1.status).toBe(200);
    expect(s1.json.items.some((i: any) => i.repo === "app-core" && i.where === "DEV" && /↓1/.test(i.short))).toBe(true);
    expect(git(mine, "rev-parse", "DEV").trim()).toBe(before);
    expect(git(mine, "rev-parse", "origin/DEV").trim()).not.toBe(before);
  }, 30_000);
});

describe("只接本机的请求", () => {
  it("Host 不是本机地址：403", async () => {
    const r = await call(port, "GET", "/api/status", { headers: { host: "evil.example:80" } });
    expect(r.status).toBe(403);
  });
  it("会改东西的请求：要 JSON，别的网站的 Origin 不行", async () => {
    const plain = await call(port, "POST", "/api/folders", { body: "path=/tmp", headers: { "content-type": "text/plain" } });
    expect(plain.status).toBe(415);
    const cross = await call(port, "POST", "/api/fetch", { body: {}, headers: { origin: "http://evil.example" } });
    expect(cross.status).toBe(403);
    expect(readFolders(home)).toBeNull();
  });
  it("没有的接口 404", async () => {
    const r = await call(port, "PUT", "/api/status", { body: {} });
    expect(r.status).toBe(404);
  });
});

describe("静态文件", () => {
  it("首页和脚本从 web/ 来；不出 web/", async () => {
    const r = await call(port, "GET", "/");
    expect(r.status).toBe(200);
    expect(r.type).toMatch(/text\/html/);
    expect(r.body).toContain('<script src="app.js">');
    expect(r.body).not.toMatch(/https?:\/\//); // 不从网上加载任何东西
    const js = await call(port, "GET", "/app.js");
    expect(js.type).toMatch(/javascript/);
    expect((await call(port, "GET", "/style.css")).body).not.toMatch(/@import|url\(/);
    expect((await call(port, "GET", "/%2e%2e/package.json")).status).toBe(404);
    expect((await call(port, "GET", "/..%2fpackage.json")).status).toBe(404);
    expect((await call(port, "GET", "/nope.html")).status).toBe(404);
  });
});

describe("端口", () => {
  it("被占就换下一个", async () => {
    const blocker = createServer();
    const taken = await new Promise<number>((r) => blocker.listen(0, "127.0.0.1", () => r((blocker.address() as any).port)));
    const s = createApp({ folders: [root], git: runGit, home });
    servers.push(s);
    const got = await listen(s, taken);
    expect(got).toBe(taken + 1);
    blocker.close();
  });
});
