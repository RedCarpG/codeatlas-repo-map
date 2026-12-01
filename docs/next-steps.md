# 进度和接下来

2026-12-01 公开：第 0–5 步在私有开发仓库里做完，公开时只带当前内容（一个提交），之前的提交和 PR 不在这里。

以 Git 为准：开工前先看 `git log`。设计在 [design.md](design.md)，§10 是分步。

| 步 | 状态 |
|---|---|
| 起步骨架：`cli.ts`、`git.ts`、`workspace.ts`、`repos` 命令 | 做完（2026-12-01） |
| 1：依赖扫描、`.codeatlas.json`、快照、`deps`（文字、JSON、SVG、`--focus`） | 做完。快照比 §4 多了 `issues`（不挂在边上的问题）和 `notes`（顺带说一声的） |
| 1′：现状 `status` | 做完 |
| 2a：成对文件、端口、`impact`；`deps` 默认输出收短 | 做完。成对：关键词表在 `src/deps/rules/pair.ts`，隔 14 天以上或一样的行不到一半算黄；`.codeatlas.json` 加了 `pair`。快照的边多了 `files`（两边的文件或文件夹，impact 用）、问题多了 `label`（图上的极短标注） |
| 2b：分支泳道图；`status` 默认输出收短 | 做完：`status --svg`（`--theme dark`、`--repo`）；默认一件一行，明细进 `--detail` |
| 2 的补漏（`fix/step2-followups`） | ① copy 的 SOURCE.json 没写 `path` 时按文件名猜来源文件夹（`COPY_GUESS_MIN_SHARE` 成以上对得上才认，边上标 `files.guessed`，notes 里写「按文件名猜的」）；impact 改副本也列来源和别的副本，重名优先当来源。② 文档里的「和 X 一样」只连成对、不比不报黄，只比代码文件之间和 `.codeatlas.json` 写明的。③ 集成分支选法抽到 `src/integration.ts`，deps 和 status 共用，加了本地 `main`/`master`；用当前分支时都说一声 |
| 3a：`serve` 本机网页 | 做完（`feature/serve`）：`src/serve/`（服务、整理 JSON、`~/.codeatlas/config.json`）、`web/`（静态页面，不加框架）。三种 SVG 加了可选的 `ids`（`data-repo`、`data-branch`、`data-from`/`data-to`/`data-kind`，给页面高亮；不开输出不变）。窄屏时图在自己的框里左右划 |
| 3b：库接口、编成 JS、出包；副本落后只数被复制的文件 | 做完（`feature/package`）。`src/index.ts` 导出 10 个函数和类型（名字由 `test/index.test.ts` 锁住）；`npm run build` 用 `tsc` 的 `rewriteRelativeImportExtensions` 编到 `dist/`；`npm run pack` 出 `codeatlas-<版本>.tgz`，`test/pack.test.ts` 装上验证 import 和 `npx codeatlas`。copy 落后改成只数副本里有的文件：「N 个文件改过（M 个提交）」。打 tag、建 Release 留给用户在本机做 |
| 5a：核对手画结构图 `docs`；库接口小改进；版本 0.3.0 | 做完（`feature/docs-check`）：`src/docs/`（纯函数 `check.ts`、读文件的 `collect.ts`）、`src/render/docs-text.ts`、`src/commands/docs.ts`；四种过时见设计 §10 第 5 步。库接口加 `checkDocs`、`renderDocsText`；`renderDepsSvg`、`renderImpactSvg` 仓库节点默认带 `data-repo`；`computeImpact` 能接扫好的快照。`.codeatlas.json` 没有 `rules` 不再算错（可以只写 `docs`）。管理会话对着真仓库跑后收紧了路径（后缀对得上、别的仓库里有、`.gitignore` 挡的都不报），加了 `.codeatlas.json` 的 `versions` 和内置的「API 版本」 |
| 在线演示（GitHub Pages） | 做完（`feature/pages-demo`）：`scripts/demo/repos.ts` 造 8 个假仓库（作者、时间固定），`build.ts` 调 `src/serve/load.ts` 录现状、依赖、文件夹和 5 个影响面查询到 `site/api/`，`demo-api.js` 拦下页面的 `/api/...`；`pages.yml` 推 `DEV` 时发布。要在仓库设置里把 Pages 的 Source 选成 GitHub Actions |
| 4、5b（agent 用的 skill） | 没开 |

## 派开发会话时写进简报的

- 写入边界按 `AGENTS.md` 的结构分：依赖扫描只动 `src/deps/`、`src/render/`、`src/commands/deps.ts`；现状只动 `src/status/`、`src/commands/status.ts`。`src/git.ts`、`src/workspace.ts`、`src/cli.ts`、`package.json` 是共用的，要改先在报告里说，由管理会话改。
- 测试数据用临时的真仓库或假数据，不提交别人仓库的内容。
- 对着真仓库试可以，结果只写在结束报告里；测试、文档、PR 用假的项目名（`AGENTS.md`「只放通用的东西」）。
