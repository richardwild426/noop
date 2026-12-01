// Offline simulation. Keep only the public service record and synthetic results, never the key.
import { prepareModelServiceEdit, type ModelServiceManifest } from "../cloud/src/model-services";
import { L } from "./i18n";

export function demoModelServices() {
  let manifest: ModelServiceManifest = { services: [
    { id: "team", name: L("Team gateway", "团队网关"), baseUrl: "https://gateway.example/v1", protocol: "responses", model: "team-pro", revision: 1 },
    { id: "dialog", name: L("Chat service", "对话服务"), baseUrl: "https://chat.example/v1", protocol: "chat-completions", model: "chat-lite", revision: 1 },
  ], bindings: { chat: "dialog", "member:dev": "team" } };
  const fail = (status: number, error: string) => ({ status, data: { error } });
  const success = (data: unknown) => ({ status: 200, data });
  const root = "/api/model-services";
  let lastTest: { id: string; host: string; model: string } | undefined;
  return (method: string, path: string, b: Record<string, unknown>, hosts: string[]) => {
    if (method === "GET" && path === root) return success(manifest);
    const id = String(b.id ?? ""), service = manifest.services.find((s) => s.id === id);
    const edit = path === root && method === "PUT" ? "put" : path === root && method === "DELETE" ? "delete"
      : path === root + "/bindings" && method === "PUT" ? "bind" : null;
    if (edit) {
      const value = prepareModelServiceEdit(manifest, edit, b);
      if ("error" in value) return fail(value.status, value.error);
      manifest = value.manifest;
      return success(manifest);
    }
    if (method === "POST" && path === root + "/test") {
      if (!service || service.revision !== b.revision || !hosts.includes(String(b.host))) return fail(400, "Unknown service or host");
      lastTest = { id: crypto.randomUUID(), host: String(b.host), model: service.model };
      return { status: 202, data: { testId: lastTest.id } };
    }
    if (method === "GET" && lastTest && path === root + "/test/" + lastTest.id) {
      return success({ state: "ok", host: lastTest.host, model: lastTest.model, ms: 860, simulated: true });
    }
    return fail(404, "Not found");
  };
}
