import { join } from "node:path";
import { readFileSync } from "node:fs";
import { type Cfg, P, hostName, hostCaps } from "./core";
import {
  emptyModelServices,
  MODEL_SERVICES_FILE,
  validServiceId,
  type ModelService,
  type ModelServiceCredential,
  type ModelServiceManifest,
} from "../cloud/src/model-services";
import { cleanProbeError, probeService, PROBE_TTL, type ProbeRequest, type ProbeResult } from "../cloud/src/model-probes";
import { readModelServiceCredential } from "./model-service-store";
import { probeModelService } from "./model-runtime";
import { modelSyncEpoch, modelSyncOnline, syncBaseDir } from "./sync";

export function readModelServiceManifest(cfg?: Cfg): ModelServiceManifest {
  try {
    const value = JSON.parse(
      readFileSync(cfg?.cloud?.url ? join(syncBaseDir(), MODEL_SERVICES_FILE) : P(MODEL_SERVICES_FILE), "utf8"),
    );
    if (
      !Array.isArray(value?.services) ||
      !value.bindings ||
      typeof value.bindings !== "object" ||
      Array.isArray(value.bindings)
    )
      throw new Error();
    return value;
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return emptyModelServices();
    throw new Error("Model service configuration cannot be read");
  }
}

async function hubCall(cfg: Cfg, path: string, method = "GET", body?: unknown) {
  return fetch(String(cfg.cloud.url).replace(/\/$/, "") + path, {
    method,
    redirect: "error",
    signal: AbortSignal.timeout(12_000),
    headers: {
      Authorization: "Bearer " + cfg.server.token,
      "Content-Type": "application/json",
      "X-Noop-Host": hostName(cfg),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

// Never combine an address from the mirror with a key from a different revision.
let cacheHub = "",
  cacheToken = "",
  epoch = -1;
const credentials = new Map<string, { revision: number; pending: Promise<ModelServiceCredential> }>();
export async function getModelServiceCredential(
  cfg: Cfg,
  service: Pick<ModelService, "id" | "revision">,
): Promise<ModelServiceCredential> {
  const { id, revision } = service;
  if (!validServiceId(id) || !Number.isSafeInteger(revision) || revision < 1)
    throw new Error("Invalid model service revision");
  if (!cfg.cloud?.url) {
    const result = await readModelServiceCredential(cfg, id, revision);
    if (!result) throw new Error("Model service unavailable");
    return result;
  }
  if (!cfg.server?.token || !modelSyncOnline(cfg.cloud.url)) throw new Error("Model service unavailable");
  if (cacheHub !== cfg.cloud.url || cacheToken !== cfg.server.token || epoch !== modelSyncEpoch()) {
    credentials.clear();
    cacheHub = cfg.cloud.url;
    cacheToken = cfg.server.token;
    epoch = modelSyncEpoch();
  }
  // A conversation can span several config edits. Retire cached secrets as soon
  // as this machine sees the new mirror, including on later turns of that chat.
  const current = readModelServiceManifest(cfg).services;
  for (const [cachedId, entry] of credentials) {
    if (!current.some((s) => s.id === cachedId && s.revision === entry.revision)) credentials.delete(cachedId);
  }
  if (!current.some((s) => s.id === id && s.revision === revision)) throw new Error("Model service revision unavailable");
  const prior = credentials.get(id);
  if (prior?.revision === revision) return prior.pending;
  const pending = (async () => {
    const r = await hubCall(cfg, "/api/host/model-services/" + encodeURIComponent(id) + "?revision=" + revision);
    if (!r.ok) throw new Error("Model service unavailable");
    const { service: value } = (await r.json()) as { service: ModelServiceCredential };
    if (!value?.apiKey || value.id !== id || value.revision !== revision) throw new Error("Model service unavailable");
    return value;
  })();
  credentials.set(id, { revision, pending });
  try {
    return await pending;
  } catch {
    if (credentials.get(id)?.pending === pending) credentials.delete(id);
    throw new Error("Model service unavailable");
  }
}

async function runProbe(
  cfg: Cfg,
  service: Pick<ModelService, "id" | "revision">,
): Promise<Pick<ProbeResult, "state" | "error" | "ms">> {
  const start = Date.now();
  try {
    await probeModelService(await getModelServiceCredential(cfg, service));
    return { state: "ok", ms: Date.now() - start };
  } catch (e) {
    return { state: "error", error: cleanProbeError((e as Error)?.message), ms: Date.now() - start };
  }
}
const inFlight = new Set<string>();
export async function runCloudModelProbe(cfg: Cfg, testId: string) {
  if (!/^[0-9a-f-]{36}$/.test(testId) || inFlight.has(testId)) return;
  const path = "/api/host/model-tests/" + testId;
  inFlight.add(testId);
  try {
    const take = await hubCall(cfg, path, "POST");
    if (!take.ok) return;
    const service = (await take.json()) as Pick<ModelService, "id" | "revision">;
    const result = await runProbe(cfg, service);
    // Retry reporting, never inference, when the request that carried the result failed.
    if (!(await hubCall(cfg, path, "PUT", result).catch(() => null))) await hubCall(cfg, path, "PUT", result);
  } catch {
    /* an unreachable host is reported by the test deadline */
  } finally {
    inFlight.delete(testId);
  }
}

let local: { id: string; started: number; result: ProbeResult } | undefined;
export async function localModelProbe(
  req: Request,
  path: string,
  cfg: Cfg,
  finished: (r: ProbeResult & { testId: string }) => void,
): Promise<Response> {
  const json = (value: unknown, status = 200) => Response.json(value, { status, headers: { "cache-control": "no-store" } });
  if (cfg.cloud?.url) return json({ error: "Open your Cloudflare hub to manage model services" }, 409);
  if (path === "/api/model-services/test" && req.method === "POST") {
    const b = (await req.json().catch(() => null)) as ProbeRequest | null;
    const service = probeService(readModelServiceManifest(cfg), b ?? {}, [{ host: hostName(cfg), caps: hostCaps(cfg) }]);
    if (service instanceof Response) return service;
    if (local?.result.state === "pending" && local.started > Date.now() - PROBE_TTL)
      return json({ error: "A connection test is already running on this host" }, 409);
    const entry = (local = {
      id: crypto.randomUUID(),
      started: Date.now(),
      result: { host: hostName(cfg), model: service.model, state: "pending" },
    });
    void runProbe(cfg, service).then((result) => {
      Object.assign(entry.result, result);
      finished({ ...entry.result, testId: entry.id });
    });
    return json({ testId: entry.id }, 202);
  }
  if (req.method === "GET" && local && path === "/api/model-services/test/" + local.id) return json(local.result);
  return json({ error: "Unknown test" }, 404);
}
