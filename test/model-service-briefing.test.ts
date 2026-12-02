import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

test("a failed bound owner task enters the Briefing once and stays failed", () => {
  const home = mkdtempSync(join(tmpdir(), "noop-byok-brief-"));
  try {
    const data = join(home, "data");
    for (const dir of ["journal", "tasks/inbox", "agents/lead"]) mkdirSync(join(data, dir), { recursive: true });
    writeFileSync(join(data, "config.toml"), `[fleet]
primary = "fixture"
[resources]
mem_min_pct = 0
disk_hard_min_gb = 0
[idle]
enabled = false
[[routine]]
name = "security-check"
enabled = false
[[routine]]
name = "usage-report"
enabled = false
`);
    // A queued task keeps its original service ID even if the owner has since removed the service.
    const task = "T-0001.md";
    writeFileSync(join(data, "tasks/inbox", task), `---
id: T-0001
title: owner request
source: owner@chat
agent: lead
model_service: retired
requires: byok-v1
planned: 2026-01-01T00:00:00Z
---
Complete my request.
`);
    const proc = Bun.spawnSync([process.execPath, resolve(import.meta.dir, "../src/cli.ts"), "tick"], {
      cwd: home,
      env: { HOME: home, USERPROFILE: home, NOOP_HOME: home, HUB_DATA: data, HUB_HOST: "fixture", HUB_SYNC: "local",
        NODE_ENV: "test", PATH: home, ...(process.platform === "win32" ? { SystemRoot: process.env.SystemRoot } : {}) },
      stdout: "pipe", stderr: "pipe", timeout: 15_000,
    });
    expect(proc.exitCode).toBe(0);
    expect(existsSync(join(data, "tasks/failed", task))).toBe(true);
    expect(existsSync(join(data, "tasks/inbox", task))).toBe(false);
    const feed = join(home, "feed");
    const events = readdirSync(feed).flatMap((file) => readFileSync(join(feed, file), "utf8").trim().split("\n").map((row) => JSON.parse(row)));
    expect(events.filter((e) => e.ref === "T-0001")).toMatchObject([{ kind: "notice", brief: { tag: "asked" } }]);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
