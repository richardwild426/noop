import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { type FilesSql, handleFiles, initFilesSchema, publishModelServices } from "../cloud/src/files";
import { initModelServiceSchema, modelServiceApi, type ModelServiceDB } from "../cloud/src/model-service-storage";
import { modelServiceEndpoint, previewModelServiceEndpoint, MODEL_SERVICES_FILE, normalizeModelServiceBase } from "../cloud/src/model-services";
import { localModelServiceApi, readModelServiceCredential } from "../src/model-service-store";
import { HOME_DIR, P } from "../src/core";

const root = "/api/model-services";
const service = { id: "sample", revision: 0, name: "Team", baseUrl: "https://gw.example/base/v2", protocol: "responses", model: "alias-1", apiKey: "storage-test-only" };
function request(path: string, method = "GET", body?: unknown) {
  return new Request("https://hub.example" + path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
}
function fixture() {
  const db = new Database(":memory:");
  const sql: FilesSql = { exec(q, ...args) {
    if (q.replace(/;\s*$/, "").includes(";")) { db.exec(q); return { toArray: () => [] }; }
    const rows = db.query(q).all(...args.map((a) => a instanceof ArrayBuffer ? new Uint8Array(a) : a));
    return { toArray: () => rows };
  } };
  initFilesSchema(sql);
  initModelServiceSchema(sql);
  const provider: ModelServiceDB = { sql, token: "isolated-hub", transaction: (f) => db.transaction(f)(), publish: (d, h) => publishModelServices(sql, d, h) };
  return { sql, provider, owner: (method: string, body?: unknown, path = root) => modelServiceApi(provider, request(path, method, body), "owner") };
}
describe("model service administration", () => {
  test("validates and previews the same endpoint as the runner", () => {
    const endpoint = (baseUrl: string, protocol: "anthropic" | "responses" | "chat-completions") => previewModelServiceEndpoint({ baseUrl, protocol });
    expect(endpoint("https://gw.example/vendor/v1/", "anthropic")).toBe("https://gw.example/vendor/v1/messages");
    expect(endpoint("https://gw.example/vendor/v1/messages", "anthropic")).toBe("https://gw.example/vendor/v1/messages");
    expect(endpoint("https://gw.example/responses", "responses")).toBe("https://gw.example/responses");
    expect(modelServiceEndpoint({baseUrl:"https://gw.example",protocol:"responses"})).toBe("https://gw.example/responses");
    expect(endpoint("http://[::1]:8181", "responses")).toBe("http://[::1]:8181/v1/responses");
    expect(endpoint("https://gw.example/api/v2/chat/completions", "chat-completions")).toBe("https://gw.example/api/v2/chat/completions");
    for (const bad of ["http://gw.example", "https://foo@host", "https://host/?", "https://host/#f", "https:\\x", "https://host/chat/completions"]) {
      expect(normalizeModelServiceBase(bad, "responses")).toBeNull();
    }
  });
  test("returns metadata to owner, complete pinned credentials to machine, zero cleartext in durable state", async () => {
    const { sql, owner, provider } = fixture();
    const route = "/api/host/model-services/sample?revision=1";
    expect((await modelServiceApi(provider, request(root, "PUT", service), "machine")).status).toBe(403);
    expect((await owner("GET", undefined, route)).status).toBe(403);
    const hostCatalog = () => modelServiceApi(provider, request("/api/host/model-services"), "machine");
    expect(await (await hostCatalog()).json()).toEqual({ manifest: { services: [], bindings: {} }, version: 0 });
    expect((await owner("GET", undefined, "/api/host/model-services")).status).toBe(403);
    const create = await owner("PUT", service);
    expect(create.status).toBe(200);
    const snapshot = await (await hostCatalog()).json() as any;
    expect(snapshot.version).toBe(1);
    expect(snapshot.manifest.services[0].revision).toBe(1);
    expect(JSON.stringify(snapshot)).not.toContain(service.apiKey);
    expect(await create.text()).not.toContain(service.apiKey);
    expect(await (await owner("GET")).text()).not.toContain(service.apiKey);
    const read = await modelServiceApi(provider, request(route), "machine");
    expect(read.headers.get("cache-control")).toBe("no-store");
    expect(await read.json()).toEqual({ service: { ...service, revision: 1 } });
    const sealed = sql.exec("SELECT sealed FROM model_service_credentials WHERE id=?", service.id).toArray()[0].sealed;
    expect(sealed).not.toContain(service.apiKey);
    const sync = sql.exec("SELECT content FROM files WHERE path=?", MODEL_SERVICES_FILE).toArray()[0];
    expect(new TextDecoder().decode(sync.content)).not.toContain(service.apiKey);
    const fake = request("/api/files/commit", "POST", { changes: [{path: MODEL_SERVICES_FILE, base_version: 1, deleted: true}] });
    expect((await handleFiles(sql, fake, new URL(fake.url), "machine"))?.status).toBe(403);
    expect((await modelServiceApi(provider, request(route.replace("=1","=0")), "machine")).status).toBe(404);
  });
  test("version conflict, key rotation, atomic save, purpose capability, and retirement", async () => {
    const { owner, provider } = fixture();
    const old = { ...service, revision: 1, apiKey: undefined };
    const bind = (purpose: string, serviceId: string | null) => owner("PUT", { purpose, serviceId }, root + "/bindings");
    await owner("PUT", service);
    expect((await owner("PUT", { ...old, baseUrl: "https://new.example" })).status).toBe(400);
    expect((await owner("PUT", { ...old, protocol: "anthropic" })).status).toBe(400);
    const results = await Promise.all([owner("PUT", { ...old, name: "a" }), owner("PUT", { ...old, name: "b" })]);
    expect(results.map((r) => r.status).sort()).toEqual([200,409]);
    provider.canBind = () => false;
    expect((await bind("member:dev", old.id)).status).toBe(409);
    provider.canBind = () => true;
    expect((await owner("PUT", { purpose: "chat", serviceId: old.id, serviceRevision: 1 }, root + "/bindings")).status).toBe(409);
    expect((await bind("member:dev", old.id)).status).toBe(200);
    expect((await owner("PUT", { purpose: "member:dev", serviceId: null, expectedServiceId: null }, root + "/bindings")).status).toBe(409);
    expect((await owner("DELETE", {id: old.id, revision: 2})).status).toBe(409);
    expect((await owner("PUT", { ...old, revision: 2, protocol: "chat-completions", apiKey: "rotated" })).status).toBe(409);
    expect((await bind("member:dev", null)).status).toBe(200);
    const publish = provider.publish;
    provider.publish = () => { throw new Error("injected sync failure"); };
    await expect(owner("PUT", { ...old, revision: 2, apiKey: "discarded" })).rejects.toThrow("injected");
    provider.publish = publish;
    const get = async (rev: number) => modelServiceApi(provider, request("/api/host/model-services/sample?revision=" + rev), "machine");
    expect((await (await get(2)).json() as any).service.apiKey).toBe(service.apiKey);
    expect((await owner("PUT", { ...old, revision: 2, protocol: "chat-completions", apiKey: "rotated" })).status).toBe(200);
    expect((await bind("member:dev", old.id)).status).toBe(400);
    expect((await get(2)).status).toBe(404);
    expect((await (await get(3)).json() as any).service.apiKey).toBe("rotated");
    expect((await owner("DELETE", {id: old.id, revision: 3})).status).toBe(200);
    expect((await get(3)).status).toBe(404);
    expect((await owner("PUT", service)).status).toBe(409);
  });
  test("local owner store uses a private database and a public-only fleet manifest", async () => {
    const cfg = { server: { token: "local-storage-test" } };
    const entry = { ...service, id: crypto.randomUUID() };
    const result = await localModelServiceApi(cfg, request(root,"PUT",entry));
    expect(result.status).toBe(200);
    expect(await result.text()).not.toContain(entry.apiKey);
    const db = join(HOME_DIR,"model-services.sqlite");
    if (process.platform !== "win32") expect(statSync(db).mode & 0o077).toBe(0);
    expect(readFileSync(db).includes(Buffer.from(entry.apiKey))).toBe(false);
    expect(readFileSync(P(MODEL_SERVICES_FILE),"utf8")).not.toContain(entry.apiKey);
    expect((await readModelServiceCredential(cfg,entry.id,1))?.apiKey).toBe(entry.apiKey);
    expect((await localModelServiceApi(cfg,request("/api/host/model-services/"+entry.id+"?revision=1"))).status).toBe(403);
    expect((await localModelServiceApi({ ...cfg, cloud:{url:"https://hub.example"} },request(root,"PUT",entry))).status).toBe(409);
    await localModelServiceApi(cfg, request(root,"DELETE",{id:entry.id,revision:1}));
  });
});
