// One user-initiated connection test per host. A worker's normal sync carries a nudge;
// taking a pending test is atomic, so a reconnect cannot issue a second paid request.
import type { FilesSql } from "./files";
import { type ModelService, type ModelServiceManifest } from "./model-services";

export const PROBE_TTL = 150_000;
export type ProbeRequest = { id: string; revision: number; host: string };
export type ProbeResult = { state: "pending" | "ok" | "error"; host: string; model: string; ms?: number; error?: string };
type ProbeHost = { host: string; caps?: string[]; seen?: string; primary?: boolean };
const json = (value: unknown, status = 200) => Response.json(value, { status, headers: { "cache-control": "no-store" } });

export function probeService(
  manifest: ModelServiceManifest,
  b: Partial<ProbeRequest>,
  hosts: ProbeHost[],
  now = Date.now(),
): ModelService | Response {
  const service = manifest.services.find((s) => s.id === b.id);
  if (!service || service.revision !== b.revision) return json({ error: "Service changed. Reload and test again." }, 409);
  const host = hosts.find((h) => h.host === b.host);
  if (!host || (host.seen && now - Date.parse(host.seen) > 9 * 60_000)) return json({ error: "Test host is offline" }, 409);
  if (!host.caps?.includes("byok-v1")) return json({ error: "Update the selected host to test model services" }, 409);
  return service;
}

export function initProbeSchema(sql: FilesSql) {
  sql.exec(`CREATE TABLE IF NOT EXISTS model_probes (host TEXT PRIMARY KEY, test_id TEXT UNIQUE NOT NULL,
    service_id TEXT NOT NULL, revision INTEGER NOT NULL, model TEXT NOT NULL, started INTEGER NOT NULL,
    state TEXT NOT NULL, ms INTEGER, error TEXT);
    CREATE INDEX IF NOT EXISTS model_probes_pending ON model_probes(host) WHERE state='pending'`);
}

export function pendingModelProbe(sql: FilesSql, host: string): string | undefined {
  return sql
    .exec("SELECT test_id FROM model_probes WHERE host=? AND state='pending' AND started>?", host, Date.now() - PROBE_TTL)
    .toArray()[0]?.test_id;
}

const publicResult = (r: any): ProbeResult => {
  const active = r.state === "pending" || r.state === "running";
  if (active && r.started <= Date.now() - PROBE_TTL)
    return { state: "error", host: r.host, model: r.model, error: "Test host did not respond in time" };
  return {
    state: active ? "pending" : r.state,
    host: r.host,
    model: r.model,
    ...(typeof r.ms === "number" ? { ms: r.ms } : {}),
    ...(r.error ? { error: r.error } : {}),
  };
};

export async function cloudModelProbe(
  sql: FilesSql,
  req: Request,
  path: string,
  machine: boolean,
  manifest: () => ModelServiceManifest,
  hosts: () => ProbeHost[],
  nudge: (id: string, host: string) => void,
  finished: (r: ProbeResult & { testId: string }) => void,
): Promise<Response> {
  const host = req.headers.get("x-noop-host") ?? "";
  if (path === "/api/model-services/test" && req.method === "POST") {
    if (machine) return json({ error: "owner session required" }, 403);
    const b = (await req.json().catch(() => null)) as ProbeRequest | null;
    const fleet = hosts(),
      service = probeService(manifest(), b ?? {}, fleet);
    if (!b || service instanceof Response)
      return service instanceof Response ? service : json({ error: "Invalid test" }, 400);
    const now = Date.now(),
      id = crypto.randomUUID();
    const busy = sql
      .exec("SELECT started FROM model_probes WHERE host=? AND state IN ('pending','running')", b.host)
      .toArray()[0];
    if (busy && busy.started > now - PROBE_TTL)
      return json({ error: "A connection test is already running on this host" }, 409);
    sql.exec(
      "INSERT OR REPLACE INTO model_probes(host,test_id,service_id,revision,model,started,state) VALUES(?,?,?,?,?,?,'pending')",
      b.host,
      id,
      service.id,
      service.revision,
      service.model,
      now,
    );
    if (fleet.find((h) => h.host === b.host)?.primary) nudge(id, b.host);
    return json({ testId: id }, 202);
  }
  const id = path.split("/").at(-1) ?? "";
  if (!/^[0-9a-f-]{36}$/.test(id)) return json({ error: "Unknown test" }, 404);
  const control = path.startsWith("/api/host/");
  if (machine !== control) return json({ error: "forbidden" }, 403);
  if (!control && req.method === "GET") {
    const r = sql.exec("SELECT * FROM model_probes WHERE test_id=?", id).toArray()[0];
    return r ? json(publicResult(r)) : json({ error: "Test expired" }, 404);
  }
  if (control && req.method === "POST") {
    const r = sql
      .exec(
        "UPDATE model_probes SET state='running' WHERE test_id=? AND host=? AND started>? AND state='pending' RETURNING service_id,revision",
        id,
        host,
        Date.now() - PROBE_TTL,
      )
      .toArray()[0];
    return r ? json({ id: r.service_id, revision: r.revision }) : json({ error: "Test is no longer pending" }, 409);
  }
  if (control && req.method === "PUT") {
    const b = (await req.json().catch(() => null)) as Partial<ProbeResult> | null;
    if (!b || !["ok", "error"].includes(b.state ?? "") || !Number.isFinite(b.ms) || (b.ms ?? -1) < 0)
      return json({ error: "Invalid result" }, 400);
    const error = b.state === "error" ? cleanProbeError(b.error) : null;
    const r = sql
      .exec(
        "UPDATE model_probes SET state=?, ms=?, error=? WHERE test_id=? AND host=? AND started>? AND state='running' RETURNING model",
        b.state,
        Math.round(b.ms!),
        error,
        id,
        host,
        Date.now() - PROBE_TTL,
      )
      .toArray()[0];
    if (!r) return json({ error: "Test expired" }, 409);
    finished({ testId: id, host, model: r.model, state: b.state!, ms: Math.round(b.ms!), ...(error ? { error } : {}) });
    return json({ ok: true });
  }
  return json({ error: "Method not allowed" }, 405);
}

// Store only public diagnostics, even when a future gateway client returns its raw error body.
export function cleanProbeError(error: unknown): string {
  if (
    typeof error === "string" &&
    /^(?:Model service HTTP [1-5]\d\d|Model service redirect refused|Model service timed out|Invalid model response|Cannot connect to model service|Service changed\. Reload and test again\.)$/.test(
      error,
    )
  )
    return error;
  return "Model service unavailable";
}
