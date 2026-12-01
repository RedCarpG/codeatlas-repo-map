// docs 的纯函数：找文档、认路径、认版本号写法、不乱报。仓库名都是假的。

import { describe, expect, it } from "vitest";
import { cleanPath, docLines, judgeDocs, parseDocsConfig, parseVersionsConfig, pickDocs, readDeclaredVersion, type DocFacts } from "../../src/docs/check.ts";

const facts: DocFacts = {
  repos: [
    { name: "app-core", aliases: [], owner: "acme", files: ["src/main.ts", "src/中文/说明.md", "README.md"] },
    { name: "shared-kit", aliases: ["@acme/shared-kit"], owner: "acme", remote: "shared-kit", files: ["lib/index.js"] },
  ],
  known: ["left-pad"],
  versions: [
    { names: ["shared-kit", "@acme/shared-kit"], current: "1.3.0", accepted: ["1.3.0", "v1.2.0"] },
    { names: ["app-core"], current: "2.3.0", accepted: ["2.3.0"] },
  ],
  edges: [],
};
const check = (text: string) => judgeDocs([{ repo: "app-core", file: "docs/code-map.md", text }], facts).findings.map((f) => [f.kind, f.line, f.written, f.expected]);

describe("找哪些文档", () => {
  it("默认列表里存在的；glob 也行；列了没有的（不带 glob）记下", () => {
    expect(pickDocs(["ARCHITECTURE.md", "docs/code-map.md", "src/a.ts"])).toEqual({ docs: ["docs/code-map.md", "ARCHITECTURE.md"], missing: ["docs/system-map.md", "docs/architecture.md"] });
    expect(pickDocs(["docs/maps/a.md", "docs/maps/b.md"], ["docs/maps/*.md", "x.md"])).toEqual({ docs: ["docs/maps/a.md", "docs/maps/b.md"], missing: ["x.md"] });
  });

  it(".codeatlas.json 的 docs：字符串数组；没有或写错就用默认", () => {
    expect(parseDocsConfig('{ "rules": [], "docs": ["./notes/map.md", 3] }')).toEqual(["notes/map.md"]);
    expect(parseDocsConfig('{ "rules": [] }')).toBeUndefined();
    expect(parseDocsConfig("坏的")).toBeUndefined();
  });
});

describe("认路径", () => {
  it("去掉行号、锚点；URL、glob、占位、命令、包名不认", () => {
    expect(cleanPath("src/a.ts:12", "code")).toEqual({ path: "src/a.ts", dir: false, relative: false });
    expect(cleanPath("../x/README.md#用法", "link")).toEqual({ path: "../x/README.md", dir: false, relative: true });
    expect(cleanPath("src\\win\\a.ts", "code")).toEqual({ path: "src/win/a.ts", dir: false, relative: false });
    expect(cleanPath("docs/", "code")).toEqual({ path: "docs", dir: true, relative: false });
    for (const no of ["https://example.com/a.md", "src/**/*.ts", "<仓库>/a.md", "npm run x", "@types/node", "github:acme/x", "README", "#anchor", "/abs/a.ts", "C:\\x\\a.ts", "~/.x/a.json"])
      expect(cleanPath(no, no.startsWith("#") ? "link" : "code")).toBeUndefined();
  });

  it("带语言的代码块里不认；不带语言的代码块认每行开头的路径；目录树的线去掉", () => {
    const ls = docLines("```\n├── src/main.ts  入口\n```\n```ts\nimport x from \"src/a.ts\";\n```\n`src/b.ts`\n");
    expect(ls.flatMap((l) => l.paths.map((p) => [l.line, p.raw, p.via]))).toEqual([
      [2, "src/main.ts", "block"],
      [7, "src/b.ts", "code"],
    ]);
  });

  it("中文路径；大小写不同不报；只写文件名的只认链接（反引号里的多半在说一类文件）", () => {
    expect(check("`src/中文/说明.md`、`src/中文/没有.md`、`SRC/Main.ts`、`nothing.md`、[说明](../README.md)、[没有](nothing.md)")).toEqual([
      ["path", 1, "src/中文/没有.md", "找不到"],
      ["path", 1, "nothing.md", "找不到"],
    ]);
  });

  it("占位写法、分支名不报（文档在子文件夹里也一样）", () => {
    const r = judgeDocs([{ repo: "app-core", file: "src/notes.md", text: "`../xxx`、`仓库名/路径`、`origin/HEAD`、`fix/a-b`、`foo/bar.ts`、`_/static/a.js`、`/api/x.json`" }], facts);
    expect(r.findings).toEqual([]);
  });

  it("没扩展名的 a/b：第一段在仓库里有才当成路径（分支名、owner/repo 不报）", () => {
    expect(check("`feature/x`、`acme/app-core`、`src/gone`")).toEqual([["path", 1, "src/gone", "找不到"]]);
  });

  it("写成别的仓库开头的路径，到那个仓库里找", () => {
    expect(check("`shared-kit/lib/index.js`、`shared-kit/lib/none.js`")).toEqual([["path", 1, "shared-kit/lib/none.js", "找不到"]]);
  });
});

describe("仓库名、版本号", () => {
  it("仓库名：带 - _ 的词、github 链接、../名字/；认得的名字、文件夹名不报", () => {
    expect(check("shared_kit 和 app-cores；left-pad 不算；github.com/acme/shared-kt；[x](../../app-cor/a.md)")).toEqual([
      ["name", 1, "app-cor", "app-core"],
      ["name", 1, "acme/shared-kt", "acme/shared-kit"],
      ["name", 1, "shared_kit", "shared-kit"],
      ["name", 1, "app-cores", "app-core"],
    ]);
  });

  it("版本号：「名字 版本」「名字（版本）」「名字 (v版本)」「名字@版本」，包名也认；对的、钉的不报", () => {
    expect(check("shared-kit 1.0.0；app-core（2.2）；`shared-kit` (v1.1)；@acme/shared-kit@0.9.0；shared-kit v1.2.0；app-core 2.3；app-core 2 个文件")).toEqual([
      ["version", 1, "shared-kit 1.0.0", "shared-kit 1.3.0"],
      ["version", 1, "`shared-kit` (v1.1", "shared-kit 1.3.0"],
      ["version", 1, "@acme/shared-kit@0.9.0", "@acme/shared-kit 1.3.0"],
      ["version", 1, "app-core（2.2", "app-core 2.3.0"],
    ]);
  });
});

describe("图里少了", () => {
  const withEdges: DocFacts = {
    ...facts,
    edges: [
      { kind: "dep", from: "shared-kit", to: "app-core", what: "shared-kit", evidence: [] },
      { kind: "copy", from: "shared-kit", to: "app-core", what: "lib/", evidence: [] },
      { kind: "link", from: "app-core", to: "shared-kit", what: "链接", evidence: [] },
    ],
  };
  it("两边文档都没提到：灰，一对仓库一行，种类合在一起；提到了（包名也算）就不说；两边都没文档不说", () => {
    const doc = (text: string) => judgeDocs([{ repo: "app-core", file: "ARCHITECTURE.md", text }], withEdges).findings.filter((f) => f.kind === "relation");
    expect(doc("只有自己").map((f) => [f.level, f.text])).toEqual([["gray", "图里少了：app-core 用 shared-kit（dep、copy）"]]);
    expect(doc("用了 @acme/shared-kit")).toEqual([]);
    expect(judgeDocs([], withEdges)).toEqual({ findings: [], resolved: [] });
  });
});

describe("按字面找不到时", () => {
  const sub: DocFacts = { ...facts, repos: [{ ...facts.repos[0]!, files: ["svc/src/a.ts", "plugins/x/src/b.ts", "plugins/y/src/b.ts"] }, facts.repos[1]!] };
  const run = (text: string) => judgeDocs([{ repo: "app-core", file: "docs/code-map.md", text }], sub);
  it("后缀对得上（一个或几个）就不报；链接按文档位置算，不放宽", () => {
    const r = run("`src/a.ts`、`src/b.ts`、[a](../src/a.ts)");
    expect(r.findings.map((f) => f.written)).toEqual(["../src/a.ts"]);
    expect(r.resolved.map((x) => [x.written, x.how, x.matches])).toEqual([
      ["src/a.ts", "suffix", ["svc/src/a.ts"]],
      ["src/b.ts", "suffix", ["plugins/x/src/b.ts", "plugins/y/src/b.ts"]],
    ]);
  });
  it("别的扫到的仓库里有就不报", () => {
    expect(run("`lib/index.js`").resolved.map((x) => [x.how, x.matches])).toEqual([["other-repo", ["shared-kit/lib/index.js"]]]);
  });
});

describe(".codeatlas.json 的 versions", () => {
  it("名字 → { file, pattern | json }；写错的说清楚", () => {
    const { sources, problems } = parseVersionsConfig(JSON.stringify({ versions: { 插件接口: { file: "./src/api.ts", pattern: 'API = "([\\d.]+)"' }, sdk: { file: "sdk.json", json: "version" }, 坏: { file: "x" }, 正则: { file: "x", pattern: "(" } } }));
    expect(sources).toEqual([
      { name: "插件接口", file: "src/api.ts", pattern: 'API = "([\\d.]+)"' },
      { name: "sdk", file: "sdk.json", json: "version" },
    ]);
    expect(problems).toHaveLength(2);
    expect(parseVersionsConfig('{ "rules": [] }')).toEqual({ sources: [], problems: [] });
    expect(readDeclaredVersion(sources[0]!, 'export const API = "1.50";\r\n')).toBe("1.50");
    expect(readDeclaredVersion(sources[1]!, '{ "version": "2.0.1" }')).toBe("2.0.1");
    expect(readDeclaredVersion(sources[0]!, "没有")).toBeUndefined();
  });

  it("声明的名字后面隔几个字的版本号也认；只看指定仓库、分大小写的（内置 API）", () => {
    const vf: DocFacts = { ...facts, versions: [{ names: ["插件接口"], current: "1.50", accepted: ["1.50"], gap: 20 }, { names: ["API"], current: "2.1", accepted: ["2.1"], gap: 3, repos: ["app-core"], caseSensitive: true }] };
    const r = (repo: string, text: string) => judgeDocs([{ repo, file: "ARCHITECTURE.md", text }], vf).findings.map((f) => [f.written, f.expected]);
    expect(r("app-core", "插件接口（PLUGIN_API）是 1.40。api 1.0；API 2.0；API 2.1")).toEqual([
      ["插件接口（PLUGIN_API）是 1.40", "插件接口 1.50"],
      ["API 2.0", "API 2.1"],
    ]);
    expect(r("shared-kit", "API 2.0")).toEqual([]);
  });
});

