// 跑 git：execFile，不经过 shell；参数是固定的或校验过的。所有命令共用这一个入口（测试里能换）。
// 只读命令带 GIT_OPTIONAL_LOCKS=0（不和开着的编辑器抢 index.lock）；不弹登录框。

import { execFile } from "node:child_process";

export type GitRunner = (cwd: string, args: string[], opts?: { timeoutMs?: number }) => Promise<string>;

export class GitError extends Error {
  readonly stderr: string;
  constructor(message: string, stderr: string) {
    super(message);
    this.stderr = stderr;
  }
}

export const runGit: GitRunner = (cwd, args, opts = {}) =>
  new Promise((resolve, reject) => {
    execFile(
      "git",
      args,
      {
        cwd,
        timeout: opts.timeoutMs ?? 20_000,
        windowsHide: true,
        maxBuffer: 16 * 1024 * 1024,
        env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never", LC_ALL: "C" },
      },
      (err, stdout, stderr) => {
        if (err) {
          const code = (err as NodeJS.ErrnoException).code;
          reject(new GitError(code === "ENOENT" ? "找不到 git：装好 Git 并放进 PATH" : `git ${args[0]} 失败`, String(stderr)));
        } else resolve(String(stdout));
      },
    );
  });
