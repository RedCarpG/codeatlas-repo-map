// 在线演示站点：造假仓库（repos.ts）→ 用 serve 给接口用的同一套函数录下页面要的 JSON → 和 web/ 一起放进 site/。
// site/ 是静态的：页面对 /api/... 的请求由 demo-api.js 改读录好的文件。site/ 不进 git。
//
//   node scripts/demo/build.ts [输出文件夹]     不给就是仓库根目录的 site/

import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runGit } from "../../src/git.ts";
import { loadDeps, loadImpact, loadStatus, type LoadOptions } from "../../src/serve/load.ts";
import { WEB_DIR } from "../../src/serve/server.ts";
import { findRepos } from "../../src/workspace.ts";
import { buildDemoRepos, DEMO_NOW } from "./repos.ts";

/** 录下的影响面查询（页面输入框里能试的就这几个）。 */
export const IMPACT_QUERIES = ["host.ts", "api/types.ts", "app-core/src/schema.ts", "shared-kit", "schema.ts"];

/** 页面上显示的假文件夹。 */
export const SHOWN_ROOT = "~/projects";

export const REPO_URL = "https://github.com/RedCarpG/codeatlas-repo-map";

const HERE = fileURLToPath(new URL(".", import.meta.url));

/** 把 JSON 里的临时文件夹路径换成 ~/projects（正反斜杠、JSON 转义过的都换）。 */
export function hidePaths(text: string, real: string[]): string {
  let out = text;
  for (const p of real) {
    for (const v of new Set([p, p.replace(/\\/g, "/"), JSON.stringify(p).slice(1, -1)])) out = out.split(v).join(SHOWN_ROOT);
  }
  return out;
}

export async function buildSite(outDir: string): Promise<{ files: string[] }> {
  const base = mkdtempSync(join(tmpdir(), "codeatlas-demo-"));
  try {
    const { projects } = buildDemoRepos(base);
    const dirs = findRepos([projects]);
    const o: LoadOptions = { git: runGit, now: () => DEMO_NOW };

    const recorded: Record<string, unknown> = {
      status: await loadStatus(dirs, o),
      deps: await loadDeps(dirs, o),
      folders: { source: "config", folders: [{ path: SHOWN_ROOT, repos: dirs.map((d) => d.name) }] },
    };
    const impact: Record<string, { ok: unknown } | { error: string }> = {};
    for (const q of IMPACT_QUERIES) {
      const got = await loadImpact(dirs, q, o);
      impact[q] = typeof got === "string" ? { error: got } : { ok: got };
    }
    recorded.impact = impact;
    recorded.meta = { recordedAt: new Date(DEMO_NOW).toISOString(), queries: IMPACT_QUERIES };

    rmSync(outDir, { recursive: true, force: true });
    cpSync(WEB_DIR, outDir, { recursive: true });
    mkdirSync(join(outDir, "api"), { recursive: true });
    const files: string[] = [];
    // 长的在前：先换 projects，再换它的上一层；Windows 上临时文件夹可能有短名和长名两种写法。
    const real = [...new Set([projects, realpathSync.native(projects), base, realpathSync.native(base)])].sort((a, b) => b.length - a.length);
    for (const [name, value] of Object.entries(recorded)) {
      const text = hidePaths(JSON.stringify(value), real);
      if (real.some((p) => text.includes(p) || text.includes(p.replace(/\\/g, "/")))) throw new Error(`api/${name}.json 里还有临时文件夹的路径`);
      writeFileSync(join(outDir, "api", `${name}.json`), text);
      files.push(`api/${name}.json`);
    }

    cpSync(join(HERE, "demo-api.js"), join(outDir, "demo-api.js"));
    const index = join(outDir, "index.html");
    const html = readFileSync(index, "utf8");
    const banner =
      `<p class="demo-note">演示：仓库都是假的 · <a href="${REPO_URL}">GitHub</a></p>\n` +
      `<style>.demo-note{margin:0;padding:4px 16px;font-size:12px;color:var(--sub);background:var(--soft);border-bottom:1px solid var(--line);overflow-wrap:anywhere}.demo-note a{color:var(--accent)}</style>\n`;
    const patched = html.replace(/<body>\r?\n/, (m) => `${m}${banner}`).replace('<script src="app.js"></script>', '<script src="demo-api.js"></script>\n<script src="app.js"></script>');
    if (patched === html || !patched.includes("demo-api.js") || !patched.includes("demo-note")) throw new Error("web/index.html 变了：没找到插提示和 demo-api.js 的位置");
    writeFileSync(index, patched);
    writeFileSync(join(outDir, ".nojekyll"), "");
    return { files };
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = resolve(process.argv[2] ?? join(HERE, "..", "..", "site"));
  const { files } = await buildSite(out);
  console.log(`site → ${out}（${files.length} 份录好的数据）`);
}
