import { defineConfig } from "vitest/config";

// Windows 上起一个 git 进程慢得多（整套假工作区扫一遍要好几秒），超时放宽；别的系统照默认。
const win = process.platform === "win32";

export default defineConfig({ test: { include: ["test/**/*.test.ts"], ...(win ? { testTimeout: 60_000, hookTimeout: 60_000 } : {}) } });
