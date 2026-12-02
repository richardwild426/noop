import { describe, expect, open, test } from "nsh/test";
import { createDemoHub, isDemo } from "./demo";
import { modelTestError } from "./model-service-errors";

describe("demo server", () => {
  test("demo addresses are recognised, real ones are not", () => {
    expect(isDemo("http://demo")).toBe(true);
    expect(isDemo("demo")).toBe(true);
    expect(isDemo("https://demo.example.com")).toBe(false);
    expect(isDemo("https://noop.acme.workers.dev")).toBe(false);
  });

  test("signs in with any code and a message becomes a finished task", async () => {
    const hub = createDemoHub({ pace: 0 });
    expect((await hub.handle("POST", "/api/auth/start", { email: "x@y.z" })).data).toEqual({ ok: true, delivery: "demo" });
    expect((await hub.handle("POST", "/api/auth/verify", { code: "ANYTHING", totp: "123456" })).status).toBe(200);
    const frames: string[] = [];
    hub.connect((f) => frames.push(f));
    const before = hub.status().tasks.done;
    await hub.handle("POST", "/api/messages", { text: "Check the website for broken links" });
    expect(hub.status().tasks.done).toBe(before + 1);
    const feed = (await hub.handle("GET", "/api/feed")).data as { events: { from: string; text: string }[] };
    expect(feed.events.some((e) => e.from === "lead@studio" && e.text.includes("214 links"))).toBe(true);
    expect(frames.some((f) => f.includes("$status"))).toBe(true);
  });

  test("answering the open decision closes it", async () => {
    const hub = createDemoHub({ pace: 0 });
    expect(hub.status().decisions.map((d) => d.id)).toEqual(["D-0041", "P-0007"]);
    await hub.handle("POST", "/api/messages", { text: "D-0041 A", reply_to: "D-0041" });
    expect(hub.status().decisions.map((d) => d.id)).toEqual(["P-0007"]);
  });

  test("history, task detail, channels, files and settings answer", async () => {
    const hub = createDemoHub({ pace: 0 });
    const list = (await hub.handle("GET", "/api/tasks?limit=30&offset=0&q=login")).data as { tasks: { id: string }[]; total: number };
    expect(list.tasks.map((t) => t.id)).toEqual(["T-0116"]);
    const task = (await hub.handle("GET", "/api/tasks/get?id=T-0116")).data as { decisions: string[]; events: unknown[] };
    expect(task.decisions).toEqual(["D-0041"]);
    expect(task.events.length).toBeGreaterThan(0);
    const ch = (await hub.handle("GET", "/api/channels")).data as { channels: { slug: string }[] };
    expect(ch.channels.map((c) => c.slug)).toEqual(["website"]);
    expect((await hub.handle("GET", "/api/files/read?path=memory%2Fpreferences.md")).status).toBe(200);
    expect((await hub.handle("GET", "/media/demo-report.md")).text).toContain("PR #42");
    expect((await hub.handle("PUT", "/api/settings", { max_parallel: 2 })).status).toBe(200);
  });
});

describe("demo in the app", () => {
  test("the test account opens a working chat at once, without codes or any network", async () => {
    const app = await open("./App.tsx", { network: {} });
    await app.waitFor("Sign in to Noop");
    await app.type("id:email", "Demo@noop.dev");
    await app.press("id:send-code");
    await app.waitFor("id:composer");
    await app.waitFor("text:/Merge PR #42/");
    expect(app.storage()["hub.url"]).toBe("http://demo");
    expect(app.storage()["hub.email"]).toBe("demo@noop.dev");
  });

  test("the visible Try the demo link opens the demo on every platform", async () => {
    const app = await open("./App.tsx", { network: {} });
    await app.waitFor("id:try-demo");
    await app.press("id:try-demo");
    await app.waitFor("id:composer");
    expect(app.storage()["hub.url"]).toBe("http://demo");
  });

  test("the address demo signs in with the codes it shows", async () => {
    const app = await open("./App.tsx", { network: {} });
    await app.waitFor("Sign in to Noop");
    await app.clear("id:url");
    await app.type("id:url", "demo");
    await app.type("id:email", "review@example.com");
    await app.press("id:send-code");
    await app.waitFor("text:/Demo server: enter DEMO2026/");
    await app.type("id:totp", "000000");
    await app.type("id:code", "DEMO2026");
    await app.waitFor("id:composer");
  });
});

describe("model services", () => {
  test("probe failures explain the recovery without exposing provider response text", () => {
    expect(modelTestError("Model service HTTP 401")).toContain("permissions");
    expect(modelTestError("Model service HTTP 404")).toContain("model ID");
    expect(modelTestError("Model service HTTP 429")).toContain("quota");
    expect(modelTestError("Invalid model response")).toContain("protocol");
    expect(modelTestError("Test host is offline")).toContain("online machine");
    expect(modelTestError("Model service HTTP 401: private-response-body").includes("private-response-body")).toBe(false);
  });

  test("demo keeps public records, checks bindings, and simulates host-specific tests", async () => {
    const hub = createDemoHub({ pace: 0 });
    const path = "/api/model-services";
    const draft = { id: "example", name: "Example", protocol: "chat-completions", model: "custom", baseUrl: "https://gateway.example/v1", revision: 0 };
    const saved = await hub.handle("PUT", path, { ...draft, apiKey: "demo-secret-marker" });
    expect(saved.status).toBe(200);
    expect(JSON.stringify(saved.data).includes("demo-secret-marker")).toBe(false);
    expect(JSON.stringify((await hub.handle("GET", path)).data).includes("apiKey")).toBe(false);
    expect((await hub.handle("PUT", path + "/bindings", { purpose: "member:dev", serviceId: draft.id })).status).toBe(400);
    expect((await hub.handle("PUT", path + "/bindings", { purpose: "chat", serviceId: draft.id })).status).toBe(200);
    expect((await hub.handle("DELETE", path, { id: draft.id, revision: 1 })).status).toBe(409);
    const probe = await hub.handle("POST", path + "/test", { id: draft.id, revision: 1, host: "studio" });
    expect(probe.status).toBe(202);
    const { testId } = probe.data as { testId: string };
    expect((await hub.handle("GET", path + "/test/" + testId)).data).toEqual({ state: "ok", host: "studio", model: "custom", ms: 860, simulated: true });
    await hub.handle("PUT", path + "/bindings", { purpose: "chat", serviceId: null });
    expect((await hub.handle("DELETE", path, { id: draft.id, revision: 1 })).status).toBe(200);
  });

  test("desktop saves a service with a write-only key and tests it on the selected host", async () => {
    const app = await open("./App.tsx", { width: 1200, height: 800, platform: "macos", network: {}, storage: { "hub.url": "http://demo", "hub.token": "demo" } });
    await app.press("id:user-menu");
    await app.press("id:settings");
    await app.press("id:settings-tab-models");
    await app.waitFor("id:model-service-team");
    await app.press("id:model-service-new");
    await app.type("id:model-service-name", "Example");
    await app.type("id:model-service-base", "https://gateway.example/v1");
    await app.type("id:model-service-model", "custom");
    await app.type("id:model-service-key", "secret-for-demo-only");
    await app.press("id:model-service-save");
    await app.waitFor("id:model-service-test");
    await app.press("id:model-service-test");
    await app.waitFor("text:Simulated success");
    await app.waitFor("text:860 ms");
    expect(app.shows("text:Verification scope")).toBe(true);
    await app.press("id:model-service-edit");
    expect(app.value("id:model-service-key")).toBe("");
    expect(JSON.stringify(app.storage()).includes("secret-for-demo-only")).toBe(false);
  });

  test("phone opens model services and offers compatible bindings for member tasks", async () => {
    const app = await open("./App.tsx", { width: 390, height: 844, platform: "ios", network: {}, storage: { "hub.url": "http://demo", "hub.token": "demo" } });
    await app.press("id:settings-top");
    await app.press("id:settings-section-models");
    await app.waitFor("id:model-service-team");
    await app.press("id:binding-member:dev");
    await app.waitFor("id:binding-use-team");
    expect(app.shows("id:binding-use-dialog")).toBe(false);
    await app.press("id:binding-default");
    await app.press("id:model-service-team");
    await app.press("id:model-service-edit");
    const longName = "这是一个用来验证窄屏上模型服务名称和测试状态可以同时显示的团队网关";
    await app.clear("id:model-service-name");
    await app.type("id:model-service-name", longName);
    await app.press("id:model-service-save");
    await app.press("id:model-service-test");
    await app.waitFor("text:Simulated success");
    await app.press("id:model-service-back");
    await app.waitFor("id:model-service-team >> text:Simulated pass");
    expect(app.shows("id:model-service-dialog >> text:Untested")).toBe(true);
    const row = app.layout("id:model-service-team")!;
    const label = app.layout("id:model-service-team >> text:" + longName)!;
    const badge = app.layout("id:service-status-team")!;
    expect(label.width > 0 && badge.width > 0 && label.x + label.width <= badge.x + 1 && badge.x + badge.width <= row.x + row.width).toBe(true);
  });
});
