import { describe, expect, it } from "vitest";
import { fallbackNote, pickIntegration } from "../src/integration.ts";

describe("集成分支（deps 和 status 共用）", () => {
  it("本地 DEV → origin/HEAD → origin/DEV、main、master → 本地 main、master → 当前分支 → HEAD", () => {
    expect(pickIntegration({ localBranches: ["DEV"], originHead: "origin/main", current: "x" })).toEqual({ ref: "DEV", name: "DEV", fallback: false });
    expect(pickIntegration({ originHead: "origin/main", current: "x" })).toEqual({ ref: "origin/main", name: "main", fallback: false });
    expect(pickIntegration({ remoteBranches: ["origin/main", "origin/DEV"], current: "x" }).ref).toBe("origin/DEV");
    expect(pickIntegration({ remoteBranches: ["origin/master"], current: "x" }).ref).toBe("origin/master");
    expect(pickIntegration({ remoteBranches: ["origin/main"], localBranches: ["main"], current: "x" }).ref).toBe("origin/main");
    expect(pickIntegration({ localBranches: ["master"], current: "x" })).toEqual({ ref: "master", name: "master", fallback: false });
    expect(pickIntegration({ localBranches: ["main", "master"], current: "x" }).ref).toBe("main");
    expect(pickIntegration({ current: "x" })).toEqual({ ref: "x", name: "x", fallback: true });
    expect(pickIntegration({})).toEqual({ ref: "HEAD", name: null, fallback: true });
  });

  it("用到当前分支时的那句话说清楚找过哪些", () => {
    const n = fallbackNote("app-core", pickIntegration({ current: "tmp/try" }));
    expect(n).toContain("app-core");
    expect(n).toContain("origin/main");
    expect(n).toContain("master");
    expect(n).toContain("tmp/try");
  });
});
