import { describe, expect, it } from "vitest";
import { parseRules } from "../../src/deps/rules/declared.ts";
import { isDocFile, pairDrift, pathMentions, PAIR_KEYWORDS, PAIR_STALE_DAYS, similarity } from "../../src/deps/rules/pair.ts";
import { portEdges, portsInLine, type PortHit } from "../../src/deps/rules/port.ts";

const repos = new Set(["app-core", "plugin-a", "shared-kit"]);
const isRepo = (n: string) => repos.has(n);

describe("pair：找路径", () => {
  it("认「仓库/路径」、../仓库/路径、Windows 写法、github blob 地址；去掉行号和标点", () => {
    expect(pathMentions("// keep in sync with app-core/src/schema.ts.", isRepo)).toEqual([{ repo: "app-core", path: "src/schema.ts" }]);
    expect(pathMentions("# 和 ../plugin-a/lib/a.py:12 一样", isRepo)).toEqual([{ repo: "plugin-a", path: "lib/a.py" }]);
    expect(pathMentions("照 ..\\\\shared-kit\\\\中文/配置.json 复制", isRepo)).toEqual([{ repo: "shared-kit", path: "中文/配置.json" }]);
    expect(pathMentions("mirrors https://github.com/acme/app-core/blob/DEV/src/a.ts#L10", isRepo)).toEqual([{ repo: "app-core", path: "src/a.ts" }]);
    expect(pathMentions("改一边要改另一边：（app-core/x.ts）、plugin-a/y.ts", isRepo)).toEqual([
      { repo: "app-core", path: "x.ts" },
      { repo: "plugin-a", path: "y.ts" },
    ]);
  });

  it("只有仓库名、不认识的仓库、网址不算", () => {
    expect(pathMentions("same as app-core", isRepo)).toEqual([]);
    expect(pathMentions("same as other/src/a.ts", isRepo)).toEqual([]);
    expect(pathMentions("see https://example.com/app-core/a.ts", isRepo)).toEqual([]);
  });

  it("关键词表中英文都有", () => {
    expect(PAIR_KEYWORDS).toContain("keep in sync with");
    expect(PAIR_KEYWORDS).toContain("mirrors");
    expect(PAIR_KEYWORDS).toContain("copied from");
    expect(PAIR_KEYWORDS).toContain("改一边要改另一边");
    expect(PAIR_KEYWORDS).toContain("一样");
  });
});

describe("pair：落后", () => {
  const day = 86400;
  it("一样的行占比（CRLF、首尾空白不算差）", () => {
    expect(similarity("a\nb\n", "  a\r\nb\r\n")).toBe(1);
    expect(similarity("a\nb\n", "c\nd\n")).toBe(0);
    expect(similarity("a\nb\nc\nd\n", "a\nb\nx\ny\n")).toBe(0.5);
  });

  it("隔得久：黄，照新的改旧的，标注是天数", () => {
    const d = pairDrift({ at: "app-core/a.ts", time: 0 }, { at: "plugin-a/a.ts", time: (PAIR_STALE_DAYS + 6) * day })!;
    expect(d).toEqual({ level: "yellow", text: `两边最后一次修改差 ${PAIR_STALE_DAYS + 6} 天，plugin-a/a.ts 新`, fix: "改 app-core/a.ts：照 plugin-a/a.ts", label: `差 ${PAIR_STALE_DAYS + 6} 天` });
    expect(pairDrift({ at: "a/x.ts", time: 0 }, { at: "b/x.ts", time: PAIR_STALE_DAYS * day })).toBeUndefined();
  });

  it("内容差得多：同一种文件才比；同时改的就「对一遍」", () => {
    const d = pairDrift({ at: "a/x.ts", time: 5, text: "1\n2\n3\n" }, { at: "b/x.ts", time: 5, text: "4\n5\n6\n" })!;
    expect(d.text).toBe("内容只有 0% 的行一样");
    expect(d.fix).toBe("对一遍：a/x.ts 和 b/x.ts");
    expect(pairDrift({ at: "a/x.ts", time: 5, text: "1\n" }, { at: "b/x.py", time: 5, text: "2\n" })).toBeUndefined();
  });
});

describe("pair：文档不比内容", () => {
  it("isDocFile：.md、.txt、README 这类算文档，代码和配置不算", () => {
    for (const f of ["README.md", "docs/a.MD", "说明.txt", "x/README", "CHANGELOG", "guide.rst", "LICENSE.txt"]) expect(isDocFile(f)).toBe(true);
    for (const f of ["src/a.ts", "a.py", "config.json", "Makefile", "x/.env.example"]) expect(isDocFile(f)).toBe(false);
  });
});

describe("pair：.codeatlas.json", () => {
  it("认 pair 规则；缺字段说一声", () => {
    const { rules, problems } = parseRules(JSON.stringify({ rules: [{ type: "pair", file: "src/a.ts", with: "app-core/src/a.ts" }, { type: "pair", file: "x" }] }));
    expect(rules).toEqual([{ type: "pair", file: "src/a.ts", with: "app-core/src/a.ts" }]);
    expect(problems).toEqual(["第 2 条规则（pair）要有 file 和 with（仓库名/路径）"]);
  });
});

describe("port", () => {
  it("区分监听和连接", () => {
    expect(portsInLine('fetch("http://127.0.0.1:8765/api")')).toEqual([{ port: 8765, role: "connect" }]);
    expect(portsInLine("const u = 'ws://localhost:3000';")).toEqual([{ port: 3000, role: "connect" }]);
    expect(portsInLine("app.listen(3000)")).toEqual([{ port: 3000, role: "listen" }]);
    expect(portsInLine('server.listen(8765, "127.0.0.1")')).toEqual([{ port: 8765, role: "listen" }]);
    expect(portsInLine("uvicorn main:app --host 127.0.0.1 --port 9000")).toEqual([{ port: 9000, role: "listen" }]);
    expect(portsInLine("PORT=4000")).toEqual([{ port: 4000, role: "listen" }]);
    expect(portsInLine('"dev": "vite --port 5173"')).toEqual([{ port: 5173, role: "listen" }]);
    expect(portsInLine("bind 0.0.0.0:7000")).toEqual([{ port: 7000, role: "listen" }]);
    expect(portsInLine("localhost:99999 and 127.0.0.1:123456")).toEqual([]);
    expect(portsInLine("nothing here 3000")).toEqual([]);
  });

  it("同一端口一边监听一边连 → 一条边（监听的是被用方）；同一个仓库自己连自己不算", () => {
    const h = (repo: string, port: number, role: "listen" | "connect", line = 1): PortHit => ({ repo, port, role, evidence: { repo, file: "a.ts", line } });
    const edges = portEdges([h("app-core", 8765, "listen"), h("plugin-a", 8765, "connect", 3), h("app-core", 8765, "connect", 9), h("shared-kit", 3000, "connect")]);
    expect(edges).toEqual([
      { kind: "port", from: "app-core", to: "plugin-a", what: ":8765", evidence: [{ repo: "plugin-a", file: "a.ts", line: 3 }, { repo: "app-core", file: "a.ts", line: 1 }] },
    ]);
  });
});
