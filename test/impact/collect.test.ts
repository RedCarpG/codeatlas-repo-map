import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { scan } from "../../src/deps/scan.ts";
import { runGit } from "../../src/git.ts";
import { collectImpact } from "../../src/impact/collect.ts";
import type { Impact } from "../../src/impact/compute.ts";
import { findRepos, type RepoDir } from "../../src/workspace.ts";
import { cleanup, tempRoot } from "../deps/fixture.ts";
import { buildWorkspace } from "../deps/workspace.ts";

let dirs: RepoDir[];
let root: string;

beforeAll(() => {
  root = buildWorkspace(tempRoot()).root;
  dirs = findRepos([root]);
}, 60_000);
afterAll(cleanup);

const run = async (input: string): Promise<Impact> => {
  const got = await collectImpact(dirs, input);
  if (typeof got === "string") throw new Error(got);
  return got.impact;
};
const rows = (i: Impact) => i.hits.map((h) => [h.repo, h.relations.join("、"), h.test]);

describe("对着一套假的工作区跑 impact", () => {
  it("被复制的文件：有副本的仓库，有 vitest 就给 vitest related", async () => {
    const i = await run("app-core/api/types.ts");
    expect(rows(i)).toEqual([["plugin-hub", "副本、用到", "npx vitest related --run api/types.ts"]]);
    expect(i.hits[0]!.level).toBe("red");
  });

  it("成对的文件（注释里写的）", async () => {
    const i = await run("app-core/src/schema.ts");
    expect(rows(i)).toEqual([["plugin-hub", "成对、用到", "npx vitest related --run src/schema.ts"]]);
  });

  it("监听端口的文件：连它的仓库", async () => {
    expect(rows(await run("app-core/sidecar/server.js"))).toEqual([["plugin-hub", "用到", "npm test"]]);
  });

  it("仓库名：所有依赖它的；没有 test 脚本写「这个仓库的测试」", async () => {
    expect(rows(await run("shared-kit"))).toEqual([
      ["game-a", "用到", "npm test"],
      ["plugin-dist", "用到", "这个仓库的测试"],
      ["plugin-hub", "用到", "npm test"],
    ]);
  });

  it("usage 收集到的名字：带每一处（文件:行）", async () => {
    const i = await run("windows");
    expect(rows(i)).toEqual([["plugin-hub", "用到", "npx vitest related --run plugins/a/src/main.ts plugins/b/src/main.ts"]]);
    expect(i.hits[0]!.details.flatMap((d) => d.evidence)).toEqual([
      { repo: "plugin-hub", file: "plugins/a/src/main.ts", line: 1 },
      { repo: "plugin-hub", file: "plugins/b/src/main.ts", line: 1 },
    ]);
  });

  it("改的是副本：指出源头", async () => {
    expect((await run("plugin-hub/api/types.ts")).source).toBe("app-core/api/types.ts");
  });

  it("好几个同名文件、认不出：返回一句话", async () => {
    expect(await collectImpact(dirs, "schema.ts")).toBe("有 2 个叫 schema.ts 的文件，写成「仓库/路径」挑一个：app-core/src/schema.ts、plugin-hub/src/schema.ts");
  });

  it("结果里不带本机路径", async () => {
    expect(JSON.stringify(await run("windows"))).not.toContain(root);
  });

  it("给了扫好的快照：不重扫，结果和不给一样", async () => {
    const snapshot = await scan(dirs);
    let calls = 0;
    const counting = (cwd: string, args: string[]) => (calls++, runGit(cwd, args));
    for (const input of ["app-core/api/types.ts", "app-core/src/schema.ts", "shared-kit", "windows", "plugin-hub/api/types.ts", "schema.ts"]) {
      const fresh = await collectImpact(dirs, input);
      calls = 0;
      const reused = await collectImpact(dirs, input, { snapshot, git: counting });
      expect(reused).toEqual(typeof fresh === "string" ? fresh : { impact: fresh.impact, snapshot });
      const full = { n: 0 };
      await collectImpact(dirs, input, { git: (cwd, args) => (full.n++, runGit(cwd, args)) });
      expect(calls).toBeLessThan(full.n);
    }
  });
});
