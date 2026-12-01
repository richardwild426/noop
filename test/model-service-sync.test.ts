import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DATA, HOME_DIR } from "../src/core";
import * as sync from "../src/sync";
import { getModelServiceCredential, readModelServiceManifest } from "../src/model-service-host";
import { emptyModelServices, MODEL_SERVICES_FILE, type ModelServiceManifest } from "../cloud/src/model-services";

test("changing hubs discards another hub's bindings; a rotated key cannot be reused by an older conversation", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "noop-model-sync-"));
  let calls = 0;
  const service = {
    id: "same",
    name: "test",
    model: "one",
    revision: 1,
    protocol: "responses" as const,
    baseUrl: "https://models.example/v1",
  };
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => {
      calls++;
      return Response.json({ service: { ...service, apiKey: "synthetic" } });
    },
  });
  const cfg = { cloud: { url: server.url.origin }, server: { token: "fixture" } };
  const data = join(scratch, "data");
  const manifest: ModelServiceManifest = { services: [service], bindings: { chat: service.id } };
  let hubReads = 0,
    revision = 1;
  let catalog = manifest;
  const transport: sync.Transport = Object.assign(
    async (path: string) => {
      if (path === "/api/host/model-services") {
        hubReads++;
        return { status: 200, json: { version: revision, manifest: catalog } };
      }
      return { status: 200, json: { files: [], more: false, rev: revision } };
    },
    { modelHub: cfg.cloud.url },
  );
  try {
    sync.setSyncData(data, scratch);
    sync.setTransport(transport);
    expect(await sync.pull({ force: true })).toBe(true);
    expect(readModelServiceManifest(cfg)).toEqual(manifest);
    const path = join(data, MODEL_SERVICES_FILE);
    writeFileSync(path, JSON.stringify(emptyModelServices()));
    expect(readModelServiceManifest(cfg).bindings.chat).toBe(service.id);
    expect(sync.scan(sync._test.loadState()).some((f) => f.path === MODEL_SERVICES_FILE)).toBe(false);
    await Promise.all([getModelServiceCredential(cfg, service), getModelServiceCredential(cfg, service)]);
    expect(calls).toBe(1);
    expect(await sync.pull({ force: true })).toBe(true);
    expect(hubReads).toBe(1);
    const update: ModelServiceManifest = { services: [{ ...service, revision: 2 }], bindings: manifest.bindings };
    sync.setTransport(
      Object.assign(
        async () => ({
          status: 200,
          json: {
            rev: 2,
            more: false,
            files: [
              {
                path: MODEL_SERVICES_FILE,
                version: 2,
                content: Buffer.from(JSON.stringify(update)).toString("base64"),
                deleted: false,
                hash: null,
              },
            ],
          },
        }),
        { modelHub: cfg.cloud.url },
      ),
    );
    expect(await sync.pull({ force: true })).toBe(true);
    await expect(getModelServiceCredential(cfg, service)).rejects.toThrow();
    expect(calls).toBe(1);
    catalog = emptyModelServices();
    revision = 0;
    transport.modelHub = cfg.cloud.url = "https://other-hub.example";
    sync.setTransport(transport);
    expect(await sync.pull({ force: true })).toBe(true);
    expect(readModelServiceManifest(cfg)).toEqual(emptyModelServices());
    expect(hubReads).toBe(2);
    expect(() => readFileSync(path)).toThrow();
  } finally {
    server.stop(true);
    sync.setSyncData(DATA, process.env.NOOP_HOME ? HOME_DIR : dirname(DATA));
    rmSync(scratch, { recursive: true, force: true });
  }
});
