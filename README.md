# CodeAtlas

一眼看清你本机的几个仓库：**谁依赖谁**、**哪里落后了**、**每个仓库现在什么状态**。

在线演示：<https://redcarpg.github.io/codeatlas-repo-map/>（`codeatlas serve` 的网页，仓库都是造出来的假仓库，不用装任何东西）。

- 不依赖任何别的应用：一个命令行（`codeatlas`），以后加一个本机网页界面。
- 只读：只读文件、跑只读的 git 命令（看远端时 `git fetch`，只拉不推）。
- 关系由程序从仓库里现有的文件扫出来（`package.json`、复制文件时留的 `SOURCE.json`、配置里的路径、文档里的链接……），项目特有的关系由项目自己在 `.codeatlas.json` 里声明；每一条都能指回出处，AI 只负责解释，不凭空画图。
- 给人看的是文字和图（SVG），给 agent 用的是同一份 JSON。

别的应用也能把它当库打包进去用（设计 §9）。

## 用法

要 Node 22.18 以上（直接跑 TypeScript，不用先编）和 git。

```
npm install
npm run atlas -- repos <文件夹…>      # 会看哪些仓库（文件夹本身是仓库就用它，不是就往下找两层）
npm run atlas -- status <文件夹…>     # 每个仓库现在什么状态：第一行结论，然后要处理的一件一行（带命令）；都正常就一行
npm run atlas -- deps <文件夹…>       # 谁依赖谁：一行结论，然后红黄的几条（每条下一行是怎么修）；--detail 看出处和明细
npm run atlas -- impact <文件或名字> <文件夹…>   # 改它会碰到哪些仓库、每个仓库要跑什么测试
npm run atlas -- serve [文件夹…]      # 本机网页：现状、依赖、影响放在一个页面里
npm run atlas -- docs <文件夹…>       # 手写的结构图、代码地图有没有过时：一行结论，然后一处一行
```

`serve`：只监听 `127.0.0.1`，端口默认 4780（被占就往后找，打印实际地址；`--port <端口>` 换，`--no-pr` 不查 PR）。文件夹：命令行给的优先，不给就用 `~/.codeatlas/config.json` 记下的（`{ "folders": [...] }`），都没有就用当前文件夹；页面上「文件夹」能增删，改了写回这个文件。页面顶上一行结论，有事的一件一行放在图旁边：点一行在图上高亮那个仓库或分支，点命令复制，点「⋯」看完整说明和出处；没事的折起来。除了「拉取」（`git fetch`）和改文件夹列表，网页不改任何东西；不从网上加载任何东西，亮暗跟系统。

`status` 的参数：`--fetch` 先 `git fetch --all --prune`（不加就用上次拉的远端信息）；`--detail` 看各仓库的明细、工作树、PR 没查的原因；`--json` 出结构化结果（不带本机路径）；`--no-pr` 不查 PR；`--svg <文件>` 画分支泳道图（`--theme dark` 深色背景，`--repo <名字>` 只画一个仓库）。PR 和检查用本机的 `gh`，没装或没登录就跳过，默认输出最后说一行。

默认输出一件一行：`✗/! 仓库 分支  短说明  命令`，比如 `! app-core fix/tray-icon  可删  git branch -d fix/tray-icon`。泳道图里集成分支是横的主干（最近 30 个提交，更早的折成一段），别的分支从分叉点分出去、合进去的连回合并点；颜色只表示要不要管：红要管、黄留意（没推、落后）、灰可删；末端只写分支名和 `↑2 ↓1`、`可删` 这样的标注。

`deps` 的参数：`--detail` 加上每条的出处和完整说明、按仓库列「谁用我、我用谁」、互相提到、顺带说一声；`--json` 打印快照（不带本机路径）；`--out <文件>` 快照写进文件；`--svg <文件>` 画全景图（`--theme dark` 深色背景；默认不画「互相提到」，`--links` 才画）；`--focus <仓库>` 只看一个仓库的上下游。只读各仓库的集成分支（本地 `DEV` → `origin/HEAD` → `origin/DEV`、`origin/main`、`origin/master` → 当前分支，用到当前分支时会说一声），不看没提交的改动。通用规则认不出的关系，在那个仓库根目录放 `.codeatlas.json` 声明，格式见设计 §3.2。

`impact` 的输入：`仓库/路径`、只给文件名（重名时会让你挑）、仓库名，或 `.codeatlas.json` 的 `usage` 收集到的名字。关系分三种：副本（`SOURCE.json` 复制的）、成对（注释里「keep in sync with」「和 X 一样」这类话或 `pair` 规则）、用到（依赖、路径、端口、发布列表、usage）。测试命令只认通用约定：有 vitest 给 `npx vitest related --run <文件>`，有 `test` 脚本给 `npm test`，认不出写「这个仓库的测试」。参数：`--detail` 列每一处出处（文件:行）；`--svg <文件>` 画一张只有受影响部分的小图（`--theme dark` 深色背景）；`--json` 出结构化结果。

`docs`：核对各仓库手写的结构文档（集成分支上的 `docs/system-map.md`、`docs/code-map.md`、`docs/architecture.md`、`ARCHITECTURE.md`，存在的才看；仓库的 `.codeatlas.json` 写 `"docs": ["路径或 glob", …]` 换列表）。只报事实、不改文件，一处一行：`文件:行  过时的那几个字  → 应该是`。查四种：反引号、链接、目录树代码块里的路径在集成分支上找不到（黄；后缀对得上的、别的仓库里有的、被 `.gitignore` 挡的不算，`--detail` 里列出来）；仓库名和扫到的某个很像（改名、拼错，红）；「名字 1.2.3」「名字（1.2.3）」「名字@1.2.3」写的版本对不上仓库的 `package.json` 版本、最新标签、依赖钉的标签、副本记的版本（黄；`.codeatlas.json` 的 `versions` 能声明「名字 → 从哪个文件读版本」，见设计 §3.2）；快照里的强关系（dep、copy、path、声明的）两边文档都没提到（灰，只在 `--detail`）。`--json` 给每处的出处、现在写的、应该是什么，方便交给 AI 起草改法。

## 当库用

包里是编好的 JS（`dist/`，带类型），装上就能用，不用 TypeScript。现在不发 npm：用 GitHub Release 上的 tgz，或者自己 `npm run pack` 出一个 `codeatlas-<版本>.tgz`。

```
npm install ./codeatlas-0.3.0.tgz          # 或者 Release 上 tgz 的地址
npm install github:<owner>/<repo>#<tag 或提交>   # 当 git 依赖装：装的时候会自己编（prepare）
```

```js
import { findRepos, scanDeps, renderDepsText } from "codeatlas";
console.log(renderDepsText(await scanDeps(findRepos(["path/to/repos"]))));
```

只有 `src/index.ts` 导出的算对外接口：`findRepos`、`scanDeps`、`readStatus`、`computeImpact`、`checkDocs`，和渲染用的 `renderDepsText`、`renderDepsSvg`、`renderStatusText`、`renderLanesSvg`、`renderImpactText`、`renderImpactSvg`、`renderDocsText`，以及它们的参数、返回值类型。

- `computeImpact(repos, target, { snapshot })`、`checkDocs(repos, { snapshot })`：给一份 `scanDeps` 已经扫好的快照（不带 focus），就不重扫依赖，只补读要的文件；结果和不给一样。
- `renderDepsSvg`、`renderImpactSvg` 出的图里，每个仓库节点带 `data-repo="<名字>"`，用的应用能按它高亮（`repoIds: false` 不加）。别的文件是内部的，随时会改。装上包也带命令行：`npx codeatlas status <文件夹…>`。

开发：`npm run build` 编到 `dist/`；`npm run pack` 编好再打 tgz。在线演示：`node scripts/demo/build.ts` 造假仓库、录下网页要的数据，出静态站点到 `site/`（不进 git）；推 `DEV` 时 `.github/workflows/pages.yml` 发到 GitHub Pages。

更多命令见 `docs/next-steps.md` 的进度。设计在 `docs/design.md`。

## 许可证

MIT，见 [LICENSE](LICENSE)。
