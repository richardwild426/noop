import { Database } from "bun:sqlite";
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { type FilesSql } from "../cloud/src/files";
import { MODEL_SERVICES_FILE } from "../cloud/src/model-services";
import { initModelServiceSchema, modelServiceApi, readModelServiceManifest, serviceCredential } from "../cloud/src/model-service-storage";
import { HOME_DIR, P, type Cfg } from "./core";

const privatePath = () => join(HOME_DIR, "model-services.sqlite");
let local: { db: Database; sql: FilesSql } | undefined;
function localModelDB() {
  if (local) return local;
  const privateFile = privatePath();
  mkdirSync(dirname(privateFile), { recursive: true });
  // Create with restricted permissions before SQLite opens the database.
  closeSync(openSync(privateFile, "a", 0o600));
  const db = new Database(privateFile);
  db.exec("PRAGMA busy_timeout=5000");
  const sql: FilesSql = { exec(q, ...args) { const rows = db.query(q).all(...args); return { toArray: () => rows }; } };
  initModelServiceSchema(sql);
  return local = { db, sql };
}
function publishLocal(data: Uint8Array) {
  const path = P(MODEL_SERVICES_FILE);
  mkdirSync(dirname(path), { recursive: true });
  const tmp = path + "." + crypto.randomUUID() + ".tmp";
  try {
    const fd = openSync(tmp, "wx", 0o600);
    try { writeFileSync(fd, data); fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(tmp, path);
  } finally { rmSync(tmp, { force: true }); }
}
/** Repair a derived manifest after an interrupted local DB transaction.
 * The authoritative endpoint, model and key are always decrypted together. */
export function restoreLocalModelManifest(cfg: Cfg) {
  if (cfg.cloud?.url || !existsSync(privatePath())) return;
  const { db, sql } = localModelDB();
  db.transaction(() => {
    const manifest = JSON.stringify(readModelServiceManifest(sql));
    const path = P(MODEL_SERVICES_FILE);
    if (!existsSync(path) || readFileSync(path, "utf8") !== manifest) publishLocal(new TextEncoder().encode(manifest));
  }).immediate();
}
export async function readModelServiceCredential(cfg: Cfg, id: string, revision: number) {
  if (cfg.cloud?.url || !cfg.server?.token || !existsSync(privatePath())) return null;
  return serviceCredential(localModelDB().sql, String(cfg.server.token), id, revision);
}
export async function localModelServiceApi(cfg: Cfg, req: Request) {
  if (cfg.cloud?.url) return Response.json({ error: "Open the cloud hub to manage fleet model services" }, { status: 409 });
  if (!cfg.server?.token) return Response.json({ error: "no machine key" }, { status: 503 });
  const { db, sql } = localModelDB();
  return modelServiceApi({
    sql, token: String(cfg.server.token),
    transaction: (fn) => db.transaction(fn).immediate(),
    publish: publishLocal,
  }, req, "owner");
}
