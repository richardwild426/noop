// Model inference stays on the host. The cloud stores configuration and never relays prompts.
import { type ModelService, type ModelServiceCredential, type ModelServiceManifest, modelServiceEndpoint } from "../cloud/src/model-services";
import type { Model } from "./brain";

type Turn = { role: "user" | "assistant"; content: string };

export function serviceFor(manifest: ModelServiceManifest, purpose: string, pinned?: string): ModelService | undefined {
  const id = pinned || manifest.bindings[purpose];
  if (!id) return;
  const service = manifest.services.find((s) => s.id === id);
  if (!service) throw new Error("Model service is unavailable");
  return service;
}

export function taskServiceCli(service: ModelService): "codex" | "claude" {
  if (service.protocol === "responses") return "codex";
  if (service.protocol === "anthropic") return "claude";
  throw new Error("This protocol does not support workspace tasks");
}

/** Only public, fixed diagnostics leave the HTTP boundary. Providers may echo request headers in their errors. */
export class ModelServiceError extends Error {}
const invalid = () => new ModelServiceError("Invalid model response");
export const modelFailure = (error: unknown) => error instanceof ModelServiceError ? error.message : "Model service unavailable";

async function inference(service: ModelServiceCredential, system: string, turns: Turn[], timeoutMs: number, probe = false): Promise<string> {
  const anthropic = service.protocol === "anthropic";
  const responses = service.protocol === "responses";
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const headers = new Headers({ "content-type": "application/json" });
    if (anthropic) {
      headers.set("x-api-key", service.apiKey);
      headers.set("anthropic-version", "2023-06-01");
    } else headers.set("Authorization", `Bearer ${service.apiKey}`);
    const body = anthropic ? { model: service.model, system, messages: turns, max_tokens: probe ? 128 : 4096 }
      : responses ? { model: service.model, instructions: system, input: turns, store: false }
      : { model: service.model, messages: [{ role: "system", content: system }, ...turns] };
    const res = await fetch(modelServiceEndpoint(service), { method: "POST", redirect: "manual", headers, body: JSON.stringify(body), signal });
    if (!res.ok) {
      void res.body?.cancel();
      if (res.status >= 300 && res.status < 400) throw new ModelServiceError("Model service redirect refused");
      throw new ModelServiceError(`Model service HTTP ${res.status}`);
    }
    const data = await res.json() as any;
    let answer: unknown;
    if (anthropic) {
      if (data?.type !== "message" || data.role !== "assistant" || !Array.isArray(data.content)) throw invalid();
      answer = data.content.filter((part: any) => part?.type === "text" && typeof part.text === "string").map((part: any) => part.text).join("");
    } else if (responses) {
      if (data?.status !== "completed" || !Array.isArray(data.output)) throw invalid();
      answer = data.output.filter((item: any) => item?.type === "message" && item.role === "assistant" && Array.isArray(item.content))
        .flatMap((item: any) => item.content.filter((part: any) => part?.type === "output_text" && typeof part.text === "string").map((part: any) => part.text)).join("");
    } else {
      const choice = data?.choices?.[0];
      if (choice?.message?.role !== "assistant" || choice.finish_reason === "content_filter") throw invalid();
      answer = choice.message.content;
    }
    if (typeof answer !== "string" || !answer.trim()) throw invalid();
    return answer.replaceAll(service.apiKey, "[redacted]");
  } catch (error) {
    if (error instanceof ModelServiceError) throw error;
    if (signal.aborted) throw new ModelServiceError("Model service timed out");
    if (error instanceof SyntaxError) throw invalid();
    throw new ModelServiceError("Cannot connect to model service");
  }
}

export async function probeModelService(service: ModelServiceCredential): Promise<void> {
  const output = await inference(service, 'Answer with exactly {"ok":true}.', [{ role: "user", content: "Connection test" }], 20_000, true);
  let value;
  try { value = JSON.parse(output); } catch { throw invalid(); }
  if (value?.ok !== true || Object.keys(value).length !== 1) throw invalid();
}

/** Re-resolve credentials before every send, including later turns of a conversation. */
export function serviceModel(credentials: () => Promise<ModelServiceCredential>, timeoutMs: number): Model {
  return { async open(system) {
    const turns: Turn[] = [];
    return {
      async send(text) {
        const user: Turn = { role: "user", content: text };
        const reply = await inference(await credentials(), system, [...turns, user], timeoutMs);
        turns.push(user, { role: "assistant", content: reply });
        return reply;
      },
      close() { turns.length = 0; },
    };
  } };
}

/** Use an isolated provider ID so switching credentials never rewrites the owner's CLI configuration. */
export function taskServiceLaunch(service: ModelServiceCredential): { args: string[]; env: Record<string, string> } {
  const cli = taskServiceCli(service);
  if (cli === "claude") {
    return { args: ["--setting-sources", ""], env: {
      ANTHROPIC_BASE_URL: service.baseUrl, ANTHROPIC_API_KEY: service.apiKey, ANTHROPIC_AUTH_TOKEN: "", CLAUDE_CODE_OAUTH_TOKEN: "",
      // An ambient gateway may have its own Authorization header or cloud provider selection.
      ANTHROPIC_CUSTOM_HEADERS: "", CLAUDE_CODE_USE_MANTLE: "0", CLAUDE_CODE_USE_ANTHROPIC_AWS: "0",
      CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD: "0", CLAUDE_CODE_SUBAGENT_MODEL_FORCE: "1",
      CLAUDE_CODE_USE_BEDROCK: "0", CLAUDE_CODE_USE_VERTEX: "0", CLAUDE_CODE_USE_FOUNDRY: "0",
      ANTHROPIC_MODEL: service.model, ANTHROPIC_DEFAULT_HAIKU_MODEL: service.model, ANTHROPIC_DEFAULT_SONNET_MODEL: service.model,
      ANTHROPIC_DEFAULT_OPUS_MODEL: service.model, CLAUDE_CODE_SUBAGENT_MODEL: service.model,
    } };
  }
  // The provider table is replaced as a whole: no bearer token, auth command or alternate headers from a local table.
  const table = `{ name = "Noop", base_url = ${JSON.stringify(service.baseUrl)}, wire_api = "responses", env_key = "NOOP_MODEL_API_KEY", requires_openai_auth = false, supports_websockets = false }`;
  return { args: ["-c", 'model_provider="noop_byok"', "-c", `model_providers.noop_byok=${table}`], env: { NOOP_MODEL_API_KEY: service.apiKey } };
}
