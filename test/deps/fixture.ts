// 测试用的临时真仓库：git init、提交几个假文件。仓库名、owner、内容都是假的。

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// 不读本机的全局 git 配置：指向一个空的临时文件（Windows 的 git 不认 /dev/null 和 \\.\nul）。
const EMPTY_GITCONFIG = join(mkdtempSync(join(tmpdir(), "codeatlas-gitconfig-")), "gitconfig");
writeFileSync(EMPTY_GITCONFIG, "");

const ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.invalid",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: EMPTY_GITCONFIG,
};

export function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, env: ENV, encoding: "utf8" });
}

/** 指定提交时间（ISO）跑 git commit。 */
function gitAt(cwd: string, date: string | undefined, ...args: string[]): string {
  const env = date ? { ...ENV, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : ENV;
  return execFileSync("git", args, { cwd, env, encoding: "utf8" });
}

const made: string[] = [];

export function tempRoot(): string {
  const d = mkdtempSync(join(tmpdir(), "codeatlas-deps-"));
  made.push(d);
  return d;
}

export function cleanup(): void {
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
}

export function write(dir: string, files: Record<string, string>): void {
  for (const [p, content] of Object.entries(files)) {
    const full = join(dir, ...p.split("/"));
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
}

/** 在 root 下建一个仓库，第一次提交放 files；返回仓库路径。 */
export function repo(root: string, name: string, files: Record<string, string>, opts: { branch?: string; remote?: string; date?: string } = {}): string {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", opts.branch ?? "DEV");
  git(dir, "config", "core.autocrlf", "false");
  if (opts.remote) git(dir, "remote", "add", "origin", opts.remote);
  commit(dir, files, "init", opts.date);
  return dir;
}

export function commit(dir: string, files: Record<string, string>, msg = "change", date?: string): string {
  write(dir, files);
  git(dir, "add", "-A");
  gitAt(dir, date, "commit", "-q", "--allow-empty", "-m", msg);
  return git(dir, "rev-parse", "HEAD").trim();
}

export const json = (o: unknown) => JSON.stringify(o, null, 2) + "\n";
