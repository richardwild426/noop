// Exercise the authenticated owner endpoint and the daemon's real tool loop in a fresh local fleet.
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

test("bound chat reads and writes once, and a failed model turn never creates fallback work", async () => {
  const fixture = mkdtempSync(join(tmpdir(), "noop-byok-chat-"));
  const data = join(fixture, "data");
  for (const d of ["agents/lead", "logs", "journal", "memory", "tasks/inbox"]) mkdirSync(join(data, d), { recursive: true });
  const apiKey = "test-only-model-key", token = "test-only-hub-token";
  const memory = join(data, "memory", "taste.md"), marker = "Keep the review brief";
  writeFileSync(memory, "# Taste\n");
  writeFileSync(join(data, "logs", "last-restart"), new Date().toISOString()); // skip automatic code updates
  writeFileSync(join(data, "config.toml"), `[server]\nhost="127.0.0.1"\nport=0\ntoken="${token}"\n[fleet]\nprimary="fixture"\n[host]\ntick_seconds=120\n[idle]\nenabled=false\n[router]\ncli="record-fallback"\n[telemetry]\nenabled=false\n[[routine]]\nname="security-check"\nenabled=false\n[[routine]]\nname="usage-report"\nenabled=false\n`);
  const bin = join(fixture, "bin");
  mkdirSync(bin);
  const lookup = { calls: [{ tool: "list_tasks", args: {} }], reply: "" };
  let mode: "success" | "midturn" | "revoked" = "success";
  let calls = 0, followup = 0;
  const gateway = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
    calls++;
    const body = await req.json() as any;
    if (new URL(req.url).pathname !== "/v1/chat/completions" || req.headers.get("authorization") !== "Bearer " + apiKey || body.model !== "fixture-chat") return new Response(null, { status: 400 });
    if (mode === "revoked") return new Response(apiKey, { status: 401 });
    const gotLookup = body.messages.at(-1)?.content.includes("list_tasks({}) →");
    if (gotLookup) followup++;
    if (mode === "midturn" && gotLookup) return new Response(apiKey, { status: 429 });
    const reply = gotLookup ? { calls: [{ tool: "remember", args: { text: marker, file: "memory/taste.md" } }], reply: "记下了。" } : lookup;
    return Response.json({ choices: [{ message: { role: "assistant", content: JSON.stringify(reply) }, finish_reason: "stop" }] });
  } });
  const daemon = Bun.spawn([process.execPath, resolve(import.meta.dir, "../src/cli.ts"), "start", "--foreground"], {
    cwd: fixture, env: {
      HOME: fixture, USERPROFILE: fixture, NOOP_HOME: fixture, HUB_DATA: data, HUB_HOST: "fixture", HUB_SYNC: "local",
      NODE_ENV: "test", HUB_NO_MEDIC: "1", NOOP_TELEMETRY: "0", DO_NOT_TRACK: "1", PATH: bin,
      ...(process.platform === "win32" ? { SystemRoot: process.env.SystemRoot, TEMP: fixture, TMP: fixture } : {}),
    }, stdin: "ignore", stdout: "pipe", stderr: "pipe",
  });
  try {
    const reader = daemon.stdout.getReader();
    let start = "";
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("Local fixture did not start")), 12_000); });
      while (!start.includes("(phone:")) {
        const { value, done } = await Promise.race([reader.read(), timeout]);
        if (done) throw new Error("Local fixture exited before opening the server");
        start += new TextDecoder().decode(value);
      }
    } finally { clearTimeout(timer); reader.releaseLock(); }
    const origin = start.match(/hub server on (http:\/\/127\.0\.0\.1:\d+)/)?.[1];
    if (!origin) throw new Error("Fixture server did not bind loopback");
    const api = async (path: string, method = "GET", body?: unknown) => {
      const response = await fetch(origin+path, { method, headers: { authorization: "Bearer "+token, "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      expect(response.status).toBe(200);
      return await response.json() as any;
    };
    await api("/api/model-services","PUT",{ id:"chatfixture", revision:0, name:"Fixture", model:"fixture-chat", protocol:"chat-completions", baseUrl:gateway.url.origin, apiKey });
    await api("/api/model-services/bindings","PUT",{ purpose:"chat", serviceId:"chatfixture" });
    // A legacy fallback invocation would leave a marker, even if its executable couldn't answer.
    const fallbackMarker = join(fixture,"unexpected-fallback");
    if (process.platform !== "win32") writeFileSync(join(bin,"record-fallback"), `#!/bin/sh\n: > "${fallbackMarker}"\nexit 1\n`, { mode: 0o755 });
    await api("/api/messages", "POST", { text: "先查当前任务，再记住我对评审的偏好。" });
    const feed = async () => (await api("/api/feed")).events as {kind:string; text:string}[];
    expect((await feed()).some((e) => e.kind === "system" && e.text === "记下了。")).toBe(true);
    expect(readFileSync(memory,"utf8").split(marker)).toHaveLength(2);
    mode = "midturn";
    await api("/api/messages","POST",{text:"再查一次任务。"});
    mode = "revoked";
    await api("/api/messages","POST",{text:"查查队列。"});
    const events = await feed();
    expect(events.filter((e) => e.kind === "system" && /429|401/.test(e.text))).toHaveLength(2);
    expect(JSON.stringify(events)).not.toContain(apiKey);
    expect(readFileSync(memory,"utf8").split(marker)).toHaveLength(2);
    expect(readdirSync(join(data,"tasks"),{recursive:true}).filter((p)=>String(p).endsWith(".md"))).toHaveLength(0);
    expect(existsSync(fallbackMarker)).toBe(false);
    expect([calls,followup]).toEqual([5,2]);
  } finally {
    daemon.kill("SIGKILL"); await daemon.exited;
    gateway.stop(true);
    rmSync(fixture,{recursive:true,force:true});
  }
});
