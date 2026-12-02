import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const fork = "https://github.com/richardwild426/noop.git";
const installer = join(import.meta.dir, "..", "install.sh");

describe.skipIf(process.platform === "win32")("Unix host installer", () => {
  let dir: string, hub: string, app: string;
  const git = (...args: string[]) => Bun.spawnSync(["git", ...args]);
  const install = () => Bun.spawnSync(["bash", installer], { env: {
    PATH: `${dir}/bin:/usr/bin:/bin`, NOOP_HOME: hub,
    GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_ALLOW_PROTOCOL: "file",
    GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: `url.file://${dir}/fixture.git.insteadOf`, GIT_CONFIG_VALUE_0: fork,
  } });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "noop-installer-"));
    hub = join(dir, "noop");
    app = join(hub, "app");
    mkdirSync(join(dir, "bin"));
    // Stop at dependency installation, before the installer can create links or start a host service.
    writeFileSync(join(dir, "bin", "bun"), '#!/bin/sh\nif [ "$1" = install ]; then exit 42; fi\n', { mode: 0o755 });
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  test("a new host clones the BYOK fork", () => {
    expect(git("init", "-q", "--bare", join(dir, "fixture.git")).exitCode).toBe(0);
    expect(install().exitCode).toBe(42);
    expect(git("-C", app, "config", "--get", "remote.origin.url").stdout.toString().trim()).toBe(fork);
  });

  test("HTTPS and SSH upstream checkouts keep their remote, edits and install log", () => {
    mkdirSync(app, { recursive: true });
    expect(git("init", "-q", app).exitCode).toBe(0);
    writeFileSync(join(app, "change"), "local edit");
    expect(git("-C", app, "add", "change").exitCode).toBe(0);
    writeFileSync(join(hub, "install.log"), "previous run");
    for (const remote of ["https://github.com/huacnlee/noop.git", "git@github.com:huacnlee/noop.git"]) {
      expect(git("-C", app, "config", "remote.origin.url", remote).exitCode).toBe(0);
      const result = install();
      expect(result.exitCode).toBe(1);
      expect(result.stderr.toString()).toContain("run noop stop");
      expect(git("-C", app, "config", "remote.origin.url").stdout.toString().trim()).toBe(remote);
      expect(git("-C", app, "status", "--porcelain").stdout.toString()).toContain("A  change");
      expect(readFileSync(join(hub, "install.log"), "utf8")).toBe("previous run");
    }
  });
});
