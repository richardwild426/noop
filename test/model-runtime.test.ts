import { expect, test } from "bun:test";
import type { ModelServiceCredential, ModelServiceProtocol } from "../cloud/src/model-services";
import { probeModelService, serviceFor, serviceModel, taskServiceLaunch } from "../src/model-runtime";

const credential = (protocol: ModelServiceProtocol, origin: string): ModelServiceCredential => ({
  id: "example", name: "Example", protocol, model: "org/custom-model", revision: 1,
  baseUrl: origin + (protocol === "anthropic" ? "/prefix" : "/prefix/v1"), apiKey: "local-fixture-secret",
});
const output = (p: ModelServiceProtocol, text: string) => p === "anthropic"
  ? { type: "message", role: "assistant", content: [{ type: "text", text }] }
  : p === "responses" ? { status: "completed", output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text }] }] }
  : { choices: [{ message: { role: "assistant", content: text }, finish_reason: "stop" }] };

for (const protocol of ["responses", "chat-completions", "anthropic"] as const) {
  test(`the ${protocol} host probe and conversation use the configured model and preserve turns`, async () => {
    const requests: { path: string; key: string | null; body: any }[] = [];
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(req) {
      requests.push({ path: new URL(req.url).pathname, key: req.headers.get(protocol === "anthropic" ? "x-api-key" : "authorization"), body: await req.json() });
      return Response.json(output(protocol, requests.length === 1 ? '{"ok":true}' : "answer"));
    } });
    try {
      const service = credential(protocol, server.url.origin);
      await probeModelService(service);
      const conversation = await serviceModel(async () => service, 1500).open("system");
      expect(await conversation.send("one")).toBe("answer");
      expect(await conversation.send("two")).toBe("answer");
      conversation.close();
      for (const req of requests) {
        expect(req.path).toBe("/prefix/v1/" + (protocol === "anthropic" ? "messages" : protocol === "responses" ? "responses" : "chat/completions"));
        expect(req.body.model).toBe(service.model);
        expect(req.key).toBe((protocol === "anthropic" ? "" : "Bearer ") + service.apiKey);
      }
      const turns = requests[2].body.input ?? requests[2].body.messages;
      expect(turns.slice(-3).map((t: any) => t.content)).toEqual(["one", "answer", "two"]);
    } finally { server.stop(true); }
  });
}

test("the probe refuses redirects, echoed HTTP errors and incomplete or malformed successful responses", async () => {
  const service = credential("responses", "");
  let reply: Response, calls = 0;
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch() { calls++; return reply; } });
  service.baseUrl = server.url.origin;
  try {
    reply = Response.redirect(server.url.origin + "/other", 307);
    await expect(probeModelService(service)).rejects.toThrow("redirect refused");
    reply = new Response(service.apiKey, { status: 401 });
    await expect(probeModelService(service)).rejects.toThrow("Model service HTTP 401");
    reply = Response.json({ ...output("responses", '{"ok":true}'), status: "incomplete" });
    await expect(probeModelService(service)).rejects.toThrow("Invalid model response");
    reply = Response.json(output("responses", '{"ok":true,"extra":"wrong"}'));
    await expect(probeModelService(service)).rejects.toThrow("Invalid model response");
    expect(calls).toBe(4);
  } finally { server.stop(true); }
});

test("a missing bound service is an error and credentials are absent from executable arguments", () => {
  expect(() => serviceFor({ services: [], bindings: { chat: "missing" } }, "chat")).toThrow();
  expect(serviceFor({ services: [], bindings: {} }, "chat")).toBeUndefined();
  for (const protocol of ["responses","anthropic"] as const) {
    const service = credential(protocol, "https://gateway.example");
    const launch = taskServiceLaunch(service);
    expect(launch.args.join(" ")).not.toContain(service.apiKey);
    expect(Object.values(launch.env)).toContain(service.apiKey);
    if (protocol === "anthropic") expect(launch.env.ANTHROPIC_CUSTOM_HEADERS).toBe("");
  }
  expect(() => taskServiceLaunch(credential("chat-completions", "https://example.com"))).toThrow("workspace tasks");
});
