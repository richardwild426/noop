// One indexed row for the bounded catalog; a separate row per credential so a
// host reads only the one service it is about to use. Retired IDs cannot be
// recreated at revision 1 while another machine might still cache that version.
import type { FilesSql } from "./files";
import { sha256hex } from "./files";
import { MODEL_SERVICES_FILE, emptyModelServices, prepareModelServiceEdit, validServiceId, type ModelServiceManifest, type ModelServiceCredential } from "./model-services";
import { seal, unseal } from "./secrets";

export function initModelServiceSchema(sql: FilesSql) {
  sql.exec("CREATE TABLE IF NOT EXISTS model_service_catalog (id INTEGER PRIMARY KEY, generation INTEGER, manifest TEXT)");
  sql.exec("CREATE TABLE IF NOT EXISTS model_service_credentials (id TEXT PRIMARY KEY, revision INTEGER NOT NULL, sealed TEXT)");
}
function catalog(sql: FilesSql): { generation: number; manifest: ModelServiceManifest } {
  const row = sql.exec("SELECT generation, manifest FROM model_service_catalog WHERE id = 1").toArray()[0];
  return row ? { generation: row.generation, manifest: JSON.parse(row.manifest) } : { generation: 0, manifest: emptyModelServices() };
}
export const readModelServiceManifest = (sql: FilesSql) => catalog(sql).manifest;

export async function serviceCredential(sql: FilesSql, token: string, id: string, revision: number): Promise<ModelServiceCredential | null> {
  if (!validServiceId(id) || !Number.isSafeInteger(revision) || revision < 1) return null;
  const row = sql.exec("SELECT sealed FROM model_service_credentials WHERE id = ? AND revision = ?", id, revision).toArray()[0];
  if (!row?.sealed) return null;
  const data = await unseal(token, "model-service:" + id + ":" + revision, row.sealed);
  return data ? JSON.parse(data) : null;
}
const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
const fail = (error: string, status: number) => json({ error }, status);

async function input(req: Request): Promise<Record<string, unknown> | null> {
  const reader = req.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder();
  let size = 0, text = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 16_384) { await reader.cancel(); return null; }
      text += decoder.decode(value, { stream: true });
    }
    const body = JSON.parse(text + decoder.decode());
    return body && typeof body === "object" && !Array.isArray(body) ? body : null;
  } catch { return null; }
}
export type ModelServiceDB = {
  sql: FilesSql;
  token: string;
  transaction: (fn: () => Response) => Response;
  // Synchronous: the public snapshot and the private row change together.
  publish: (data: Uint8Array, hash: string) => void;
  canBind?: () => boolean;
};

/** Called only after the outer API authenticated the request. Local owner clients
 * share a token with the local daemon, so the local HTTP server mounts owner routes only. */
export async function modelServiceApi(db: ModelServiceDB, req: Request, role: "machine" | "owner"): Promise<Response> {
  const { sql, token } = db, url = new URL(req.url);
  if (url.pathname === "/api/host/model-services") {
    if (role !== "machine") return fail("forbidden", 403);
    if (req.method !== "GET") return fail("method not allowed", 405);
    const version = sql.exec("SELECT version FROM files WHERE path = ? AND deleted = 0", MODEL_SERVICES_FILE).toArray()[0]?.version ?? 0;
    return json({ manifest: readModelServiceManifest(sql), version });
  }
  if (url.pathname.startsWith("/api/host/model-services/")) {
    if (role !== "machine") return fail("forbidden", 403);
    if (req.method !== "GET") return fail("method not allowed", 405);
    const service = await serviceCredential(sql, token, url.pathname.slice("/api/host/model-services/".length), Number(url.searchParams.get("revision")));
    return service ? json({ service }) : fail("model service revision unavailable", 404);
  }
  if (role !== "owner") return fail("forbidden", 403);
  const routes = url.pathname === "/api/model-services";
  const bindings = url.pathname === "/api/model-services/bindings";
  if (!routes && !bindings) return fail("not found", 404);
  if (routes && req.method === "GET") return json(readModelServiceManifest(sql));
  const action = bindings && req.method === "PUT" ? "bind" : routes && req.method === "PUT" ? "put" : routes && req.method === "DELETE" ? "delete" : null;
  if (!action) return fail("method not allowed", 405);
  const body = await input(req);
  if (!body) return fail("invalid model service request", 400);
  const current = catalog(sql);
  const edit = prepareModelServiceEdit(current.manifest, action, body);
  if ("error" in edit) return fail(edit.error, edit.status);
  if (action === "bind" && body.serviceId !== null && db.canBind && !db.canBind()) return fail("Upgrade the primary host to enable model service bindings", 409);
  const snapshot = JSON.stringify(edit.manifest);
  if (snapshot === JSON.stringify(current.manifest)) return json(edit.manifest);
  const id = body.id as string;
  let sealed: string | undefined;
  if (edit.service) {
    if (body.revision === 0 && sql.exec("SELECT 1 FROM model_service_credentials WHERE id = ?", id).toArray().length)
      return fail("this model service ID was retired; choose a new ID", 409);
    const apiKey = body.apiKey ?? (await serviceCredential(sql, token, id, Number(body.revision)))?.apiKey;
    if (!apiKey) return fail("saved API key unavailable; enter it again", 409);
    sealed = await seal(token, "model-service:" + id + ":" + edit.service.revision, JSON.stringify({ ...edit.service, apiKey }));
  }
  const data = new TextEncoder().encode(snapshot);
  const hash = await sha256hex(data);
  return db.transaction(() => {
    const generation = sql.exec("SELECT generation FROM model_service_catalog WHERE id = 1").toArray()[0]?.generation ?? 0;
    if (generation !== current.generation) return fail("model services changed; reload before editing", 409);
    if (edit.service) sql.exec("INSERT INTO model_service_credentials(id, revision, sealed) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET revision=excluded.revision, sealed=excluded.sealed", id, edit.service.revision, sealed);
    else if (action === "delete") sql.exec("UPDATE model_service_credentials SET sealed=NULL WHERE id=?", id);
    sql.exec("INSERT INTO model_service_catalog(id, generation, manifest) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET generation=excluded.generation, manifest=excluded.manifest", generation + 1, snapshot);
    db.publish(data, hash);
    return json(edit.manifest);
  });
}
