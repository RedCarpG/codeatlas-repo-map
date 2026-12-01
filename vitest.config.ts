import { defineConfig } from "vitest/config";

// 不少测试要建一整套假的 git 仓库再扫，起 git 进程的开销在 CI 机器上不小：Windows 上尤其慢（放宽到 60 秒），
// 别的系统也放宽到 20 秒，免得扫两遍的测试在慢机器上偶尔超时。
const win = process.platform === "win32";

export default defineConfig({
  test: { include: ["test/**/*.test.ts"], testTimeout: win ? 60_000 : 20_000, hookTimeout: win ? 60_000 : 20_000 },
});
