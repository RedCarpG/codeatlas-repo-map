# CodeAtlas（codeatlas-repo-map）

本机多个仓库的依赖关系和现状。先读 `README.md`、`docs/design.md`，进度在 `docs/next-steps.md`。

## 结构

```
src/cli.ts            入口：codeatlas <命令>；每个命令一个文件 src/commands/<命令>.ts（导出 summary、run），加命令只加文件
src/git.ts            唯一跑 git 的地方（execFile、不经 shell、不弹登录框）；测试里能换 GitRunner
src/workspace.ts      找仓库（文件夹本身是仓库就用它，不是就往下找两层）
src/deps/             依赖扫描（设计 §3）           src/status/   现状：分支、工作树、和远端差多少、PR（设计 §6）
src/render/           出文字、JSON、SVG              test/         vitest，测试用临时的真仓库
docs/                 设计、进度
```

## 规矩

- commit 信息、PR 标题和说明用英文；文档、界面文字、和用户说话用中文（短句口语，不堆字）。
- **只有一条长期分支 `DEV`，也是默认分支**。功能分支 `feature/…`、`fix/…`、`docs/…`、`refactor/…`、`test/…`、`chore/…`，从 `origin/DEV` 开，一个分支一件事。
- 云端会话：推自己的分支，开**草稿** PR 到 `DEV`，不自己合；管理会话核对后用 merge commit 合进 `DEV`。本机会话：做完检查过就 `merge --no-ff` 进本地 `DEV`，推送由管理会话做。
- **只读**：不改任何被看的仓库。除了 `git fetch`（只拉不推）不做任何写 git 的事；不 checkout、不 merge、不删分支。
- 不加运行时依赖（先问）；开发依赖照 `package.json`。直接用 Node 跑 TypeScript：只用能被擦掉的语法（不用 enum、namespace、参数属性），import 写 `.ts` 后缀。
- 用户在 Windows 上：路径分隔符、CRLF、中文路径都要能处理。
- **公开仓库，只放通用的东西**（2026-12-01 定、同日公开）：代码、测试、文档、提交说明、PR 描述里都不出现本机路径、私人信息、token，也不出现任何具体项目（包括作者自己的仓库）的名字、路径、内容、扫描结果。例子和测试数据用假的项目名（`app-core`、`plugin-a`、`shared-kit`）。对着真仓库试的结果只写在会话的结束报告里，不进提交、不进 PR。开发过程（设计、进度、取舍）可以留。
- 不内置任何具体项目的规则：项目特有的关系由那个项目自己在仓库里放 `.codeatlas.json` 声明（设计 §3.2）；不执行被扫仓库里的代码。
- 截图、GIF 不进这个仓库，PR 里也不放真实仓库的截图。
- 计算和跑命令分开：解析、判断写成纯函数（好测），跑 git 的只在薄薄一层里。
- CI（`.github/workflows/ci.yml`）在 PR 和推 `DEV` 时跑 `npm run typecheck`、`npm test`、`npm run pack`；推之前自己也先跑一遍，PR 里写跑了什么。
