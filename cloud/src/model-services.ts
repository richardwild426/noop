// Public model-service contracts are shared by the app, Worker and daemon. Only the
// machine credential route returns ModelServiceCredential.
export type ModelServiceProtocol = "responses" | "chat-completions" | "anthropic";
export type ModelService = { id: string; name: string; protocol: ModelServiceProtocol; baseUrl: string; model: string; revision: number };
export type ModelServiceCredential = ModelService & { apiKey: string };
export type ModelServiceManifest = { services: ModelService[]; bindings: Record<string, string> };
export const MODEL_SERVICES_FILE = "fleet/model-services.json";
export const emptyModelServices = (): ModelServiceManifest => ({ services: [], bindings: {} });

const suffix = { responses: "/responses", "chat-completions": "/chat/completions", anthropic: "/v1/messages" } as const;
const isProtocol = (s: unknown): s is ModelServiceProtocol => s === "responses" || s === "chat-completions" || s === "anthropic";
export const validModelPurpose = (p: unknown): p is string => typeof p === "string" && /^(?:chat|router|judge|member:[\w.-]{1,64})$/.test(p);
export const validServiceId = (id: unknown): id is string => typeof id === "string" && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(id);
export const modelServiceSupports = (protocol: ModelServiceProtocol, purpose: string) =>
  validModelPurpose(purpose) && (!purpose.startsWith("member:") || protocol !== "chat-completions");

/** Canonical CLI base. Claude Code appends /v1/messages; OpenAI SDKs append the resource to the supplied API root. */
export function normalizeModelServiceBase(raw: unknown, protocol: ModelServiceProtocol): string | null {
  if (typeof raw !== "string" || !isProtocol(protocol)) return null;
  const input = raw.trim();
  if (input.length > 2048 || !/^https?:\/\//i.test(input) || /[?#\\\s\x00-\x1f\x7f]/.test(input)) return null;
  let u: URL;
  try { u = new URL(input); } catch { return null; }
  const loopback = u.hostname === "localhost" || u.hostname === "[::1]" || /^127(?:\.\d+){3}$/.test(u.hostname);
  if (u.username || u.password || (u.protocol !== "https:" && !(u.protocol === "http:" && loopback))) return null;
  let path = u.pathname.replace(/\/+$/, "");
  const resource = Object.values(suffix).find((s) => path.endsWith(s));
  if (resource && resource !== suffix[protocol]) return null;
  if (resource) path = path.slice(0, -resource.length);
  else if (protocol === "anthropic") path = path.replace(/\/v1$/, "");
  else if (!path) path = "/v1";
  return u.origin + path;
}
export function modelServiceEndpoint(s: Pick<ModelService, "protocol" | "baseUrl">): string {
  return s.baseUrl + suffix[s.protocol];
}
export function previewModelServiceEndpoint(s: Pick<ModelService, "protocol" | "baseUrl">): string {
  const base = normalizeModelServiceBase(s.baseUrl, s.protocol);
  return base ? base + suffix[s.protocol] : "";
}

type Problem = { error: string; status: number };
const problem = (error: string, status = 400): Problem => ({ error, status });
const safeLabel = (s: unknown, max: number): s is string =>
  typeof s === "string" && !!s.trim() && s.trim().length <= max && !/[\x00-\x1f\x7f]/.test(s);
export function prepareModelServiceEdit(manifest: ModelServiceManifest, action: "put" | "delete" | "bind", body: unknown):
  { manifest: ModelServiceManifest; service?: ModelService } | Problem {
  if (!body || typeof body !== "object" || Array.isArray(body)) return problem("expected an object");
  const b = body as Record<string, unknown>;
  if (action === "bind") {
    if (!validModelPurpose(b.purpose)) return problem("invalid purpose");
    if (b.expectedServiceId !== undefined && (manifest.bindings[b.purpose] ?? null) !== b.expectedServiceId)
      return problem("binding changed; reload before editing", 409);
    const bindings = { ...manifest.bindings };
    if (b.serviceId === null) delete bindings[b.purpose];
    else {
      const service = manifest.services.find((s) => s.id === b.serviceId);
      if (!service) return problem("unknown model service");
      if (b.serviceRevision !== undefined && b.serviceRevision !== service.revision) return problem("model service changed; reload before binding", 409);
      if (!modelServiceSupports(service.protocol, b.purpose)) return problem("protocol does not support this purpose");
      bindings[b.purpose] = service.id;
    }
    if (Object.keys(bindings).length > 128) return problem("too many model bindings");
    return { manifest: { services: manifest.services, bindings } };
  }
  if (!validServiceId(b.id) || !Number.isSafeInteger(b.revision) || Number(b.revision) < 0) return problem("invalid service ID or revision");
  const old = manifest.services.find((s) => s.id === b.id);
  if ((old?.revision ?? 0) !== b.revision) return problem("model service changed; reload before editing", 409);
  const purposes = Object.keys(manifest.bindings).filter((p) => manifest.bindings[p] === b.id);
  if (action === "delete") {
    if (!old) return problem("model service not found", 404);
    if (purposes.length) return problem("remove model bindings before deleting", 409);
    return { manifest: { bindings: manifest.bindings, services: manifest.services.filter((s) => s.id !== b.id) } };
  }
  if (!old && manifest.services.length >= 32) return problem("too many model services");
  if (!safeLabel(b.name, 80) || !safeLabel(b.model, 256) || !isProtocol(b.protocol)) return problem("invalid service name, protocol, or model ID");
  const protocol = b.protocol;
  const baseUrl = old && old.protocol === protocol && b.baseUrl === old.baseUrl ? old.baseUrl : normalizeModelServiceBase(b.baseUrl, protocol);
  if (!baseUrl) return problem("invalid API base URL");
  if (purposes.some((p) => !modelServiceSupports(protocol, p))) return problem("protocol conflicts with an existing binding", 409);
  if (b.apiKey !== undefined && (typeof b.apiKey !== "string" || !/^[\x21-\x7e]{1,8192}$/.test(b.apiKey))) return problem("invalid API key");
  if ((!old || baseUrl !== old.baseUrl || protocol !== old.protocol) && !b.apiKey) return problem("enter the API key for this endpoint");
  const service: ModelService = { id: b.id, name: b.name.trim(), model: b.model.trim(), baseUrl, protocol, revision: Number(b.revision) + 1 };
  const services = old ? manifest.services.map((s) => s === old ? service : s) : [...manifest.services, service];
  return { manifest: { bindings: manifest.bindings, services }, service };
}
