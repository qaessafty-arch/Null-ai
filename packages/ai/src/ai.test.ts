import { afterAll, beforeAll, describe, expect, it } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { ProviderConfig } from "@null/shared";
import { ModelRouter, OllamaProvider, OpenAICompatibleProvider, ProviderError, createProvider, pickModel, recommendLocalModels, type StreamChunk } from "./index.ts";

/**
 * Test servers that speak the real Ollama / OpenAI wire protocols. They exist
 * only in tests so adapters are exercised over actual HTTP, chunking included.
 */
type Handler = (req: http.IncomingMessage, body: string, res: http.ServerResponse) => void;
const servers: http.Server[] = [];
async function serve(handler: Handler): Promise<string> {
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => handler(req, body, res));
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
afterAll(() => servers.forEach((s) => { s.closeAllConnections(); s.close(); }));

function cfg(over: Partial<ProviderConfig> & Pick<ProviderConfig, "id" | "kind" | "baseUrl" | "local">) {
  return ProviderConfig.parse({ name: over.id, ...over });
}

async function collect(it: AsyncIterable<StreamChunk | { type: string }>) {
  const out: any[] = [];
  for await (const c of it) out.push(c);
  return out;
}

let ollamaUrl = "";
let openaiUrl = "";
let lastOpenAIBody: any;

beforeAll(async () => {
  ollamaUrl = await serve((req, body, res) => {
    if (req.url === "/api/tags") {
      res.setHeader("content-type", "application/json");
      return res.end(JSON.stringify({ models: [
        { name: "llama3.2:3b", size: 2_000_000_000, details: { parameter_size: "3.2B", quantization_level: "Q4_K_M", family: "llama" } },
        { name: "qwen2.5-coder:7b", size: 4_700_000_000, details: {} },
      ] }));
    }
    if (req.url === "/api/chat") {
      const { model } = JSON.parse(body);
      if (model === "missing") {
        res.statusCode = 404;
        return res.end(JSON.stringify({ error: `model "missing" not found, try pulling it first` }));
      }
      res.setHeader("content-type", "application/x-ndjson");
      const lines = [
        { message: { role: "assistant", content: "Hel" } },
        { message: { role: "assistant", content: "lo" } },
        { message: { role: "assistant", content: "", tool_calls: [{ function: { name: "fs.list", arguments: { path: "/tmp" } } }] } },
        { done: true, done_reason: "stop", prompt_eval_count: 12, eval_count: 3 },
      ].map((l) => JSON.stringify(l) + "\n").join("");
      // Split mid-line to exercise chunk-boundary handling.
      const mid = Math.floor(lines.length / 2) + 3;
      res.write(lines.slice(0, mid));
      setTimeout(() => res.end(lines.slice(mid)), 10);
      return;
    }
    res.statusCode = 404;
    res.end();
  });

  openaiUrl = await serve((req, body, res) => {
    if (req.headers.authorization !== "Bearer test-key") {
      res.statusCode = 401;
      return res.end(JSON.stringify({ error: { message: "Invalid API key" } }));
    }
    if (req.url === "/v1/models") return res.end(JSON.stringify({ data: [{ id: "gpt-test" }, { id: "gpt-test-mini" }] }));
    if (req.url === "/v1/chat/completions") {
      lastOpenAIBody = JSON.parse(body);
      if (lastOpenAIBody.model === "silent") return res.write("data: " + JSON.stringify({ choices: [{ delta: { content: "x" } }] }) + "\n\n"); // never ends
      res.setHeader("content-type", "text/event-stream");
      const events = [
        { choices: [{ delta: { content: "Hi " } }] },
        { choices: [{ delta: { content: "there" } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, id: "call_1", function: { name: "system.info", arguments: '{"de' } }] } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'tail":true}' } }] } }] },
        { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
        { choices: [], usage: { prompt_tokens: 20, completion_tokens: 5 } },
      ];
      res.end(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("") + "data: [DONE]\n\n");
      return;
    }
    res.statusCode = 404;
    res.end();
  });
});

describe("OllamaProvider", () => {
  it("lists models with details and reports health", async () => {
    const p = new OllamaProvider(cfg({ id: "ollama", kind: "ollama", baseUrl: ollamaUrl, local: true }));
    const h = await p.health();
    expect(h.status).toBe("online");
    expect(h.models[0]).toMatchObject({ id: "llama3.2:3b", parameterSize: "3.2B", quantization: "Q4_K_M" });
  });

  it("streams deltas, tool calls and usage across chunk boundaries", async () => {
    const p = new OllamaProvider(cfg({ id: "ollama", kind: "ollama", baseUrl: ollamaUrl, local: true }));
    const out = await collect(p.chat({ model: "llama3.2:3b", messages: [{ role: "user", content: "hi" }] }));
    expect(out.filter((c) => c.type === "delta").map((c) => c.text).join("")).toBe("Hello");
    expect(out.find((c) => c.type === "tool_call").call).toMatchObject({ name: "fs.list", arguments: { path: "/tmp" } });
    expect(out.find((c) => c.type === "usage").usage).toEqual({ promptTokens: 12, completionTokens: 3 });
    expect(out.at(-1)).toEqual({ type: "done", finishReason: "stop" });
  });

  it("maps a missing model to model_not_found", async () => {
    const p = new OllamaProvider(cfg({ id: "ollama", kind: "ollama", baseUrl: ollamaUrl, local: true }));
    await expect(collect(p.chat({ model: "missing", messages: [] }))).rejects.toMatchObject({ kind: "model_not_found" });
  });

  it("reports offline when nothing is listening", async () => {
    const p = new OllamaProvider(cfg({ id: "ollama", kind: "ollama", baseUrl: "http://127.0.0.1:9", local: true }), { retries: 0 });
    const h = await p.health();
    expect(h.status).toBe("offline");
    expect(h.models).toEqual([]);
  });
});

describe("OpenAICompatibleProvider", () => {
  const make = (key?: string, over: Partial<ProviderConfig> = {}) =>
    new OpenAICompatibleProvider(cfg({ id: "cloud", kind: "openai-compatible", baseUrl: `${openaiUrl}/v1`, local: false, ...over }), { getApiKey: () => key });

  it("sends the key server-side and lists models", async () => {
    expect((await make("test-key").health()).models.map((m) => m.id)).toEqual(["gpt-test", "gpt-test-mini"]);
  });

  it("reports unauthorized for a bad key", async () => {
    const h = await make("wrong").health();
    expect(h.status).toBe("unauthorized");
    expect(h.error).toMatch(/Invalid API key/);
  });

  it("streams text, assembles fragmented tool-call arguments and reads usage", async () => {
    const out = await collect(make("test-key").chat({
      model: "gpt-test",
      messages: [{ role: "user", content: "hi" }],
      tools: [{ name: "system.info", description: "d", parameters: { type: "object" } }],
    }));
    expect(out.filter((c) => c.type === "delta").map((c) => c.text).join("")).toBe("Hi there");
    expect(out.find((c) => c.type === "tool_call").call).toEqual({ id: "call_1", name: "system.info", arguments: { detail: true } });
    expect(out.find((c) => c.type === "usage").usage).toEqual({ promptTokens: 20, completionTokens: 5 });
    expect(out.at(-1)).toEqual({ type: "done", finishReason: "tool_calls" });
    expect(lastOpenAIBody.tools[0]).toMatchObject({ type: "function", function: { name: "system.info" } });
    expect(lastOpenAIBody.stream_options).toEqual({ include_usage: true });
  });

  it("aborts a stream that goes silent (idle timeout)", async () => {
    const p = make("test-key", { timeoutMs: 1000 });
    await expect(collect(p.chat({ model: "silent", messages: [] }))).rejects.toMatchObject({ kind: "timeout" });
  });

  it("supports user cancellation", async () => {
    const c = new AbortController();
    const p = make("test-key");
    const run = collect(p.chat({ model: "silent", messages: [], signal: c.signal }));
    setTimeout(() => c.abort(), 50);
    await expect(run).rejects.toMatchObject({ kind: "aborted" });
  });
});

describe("ModelRouter", () => {
  const local = () => createProvider(cfg({ id: "ollama", kind: "ollama", baseUrl: ollamaUrl, local: true }));
  const deadLocal = () => createProvider(cfg({ id: "dead", kind: "ollama", baseUrl: "http://127.0.0.1:9", local: true }), { retries: 0 });
  const cloud = () => createProvider(cfg({ id: "cloud", kind: "openai-compatible", baseUrl: `${openaiUrl}/v1`, local: false }), { getApiKey: () => "test-key" });

  it("prefers local providers and picks a task-appropriate model", async () => {
    const r = new ModelRouter();
    r.setProviders([cloud(), local()]);
    const c = await r.candidates({ mode: "prefer-local", task: "code" });
    expect(c.map((x) => `${x.provider.config.id}/${x.model}`)).toEqual(["ollama/qwen2.5-coder:7b", "cloud/gpt-test"]);
    const cc = await r.candidates({ mode: "prefer-cloud" });
    expect(cc[0]!.provider.config.id).toBe("cloud");
  });

  it("re-checks a provider that was offline or had no models when last checked", async () => {
    let models: string[] = [];
    let up = false;
    const url = await serve((req, _body, res) => {
      if (!up) { res.statusCode = 503; return res.end(); }
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ models: models.map((name) => ({ name, size: 1, details: {} })) }));
    });
    const r = new ModelRouter();
    r.setProviders([createProvider(cfg({ id: "late", kind: "ollama", baseUrl: url, local: true }), { retries: 0 })]);
    await r.refreshHealth(); // server start: Ollama not running yet
    expect(await r.candidates({ mode: "prefer-local" })).toEqual([]);
    up = true; // Ollama started, but no model pulled yet
    expect(await r.candidates({ mode: "prefer-local" })).toEqual([]);
    models = ["llama3.2:3b"]; // user ran `ollama pull`
    expect((await r.candidates({ mode: "prefer-local" })).map((c) => c.model)).toEqual(["llama3.2:3b"]);
  });

  it("local-only never routes to the cloud", async () => {
    const r = new ModelRouter();
    r.setProviders([cloud(), deadLocal()]);
    await expect(collect(r.chat({ mode: "local-only" }, { messages: [] }))).rejects.toThrow(/No local model/);
  });

  it("falls back before the first token and reports the fallback", async () => {
    const r = new ModelRouter();
    r.setProviders([deadLocal(), cloud()]);
    // force the dead provider to be considered by pinning it with fallback allowed
    const out = await collect(r.chat({ mode: "prefer-local", providerId: "dead", model: "llama3.2:3b", allowFallback: true }, { messages: [{ role: "user", content: "x" }] }));
    const route = out[0];
    expect(route).toMatchObject({ type: "route", providerId: "cloud" });
    expect(route.fallbackFrom[0]).toMatchObject({ providerId: "dead" });
    expect(r.usageStats().find((u) => u.providerId === "cloud")).toMatchObject({ requests: 1, promptTokens: 20, completionTokens: 5 });
  });

  it("does not silently replace a pinned model", async () => {
    const r = new ModelRouter();
    r.setProviders([deadLocal(), cloud()]);
    await expect(collect(r.chat({ mode: "prefer-local", providerId: "dead", model: "x" }, { messages: [] }))).rejects.toThrow(/All candidate models failed/);
  });

  it("rejects pinned providers forbidden by mode", async () => {
    const r = new ModelRouter();
    r.setProviders([cloud()]);
    await expect(r.candidates({ mode: "local-only", providerId: "cloud", model: "gpt-test" })).rejects.toBeInstanceOf(ProviderError);
  });
});

describe("helpers", () => {
  it("pickModel only returns listed models", () => {
    expect(pickModel([], "chat")).toBeUndefined();
    expect(pickModel([{ id: "nomic-embed", providerId: "p" }, { id: "llama", providerId: "p" }])).toBe("llama");
    expect(pickModel([{ id: "a", providerId: "p", sizeBytes: 9 }, { id: "b", providerId: "p", sizeBytes: 1 }], "fast")).toBe("b");
    expect(pickModel([{ id: "a", providerId: "p" }], "chat", "not-listed")).toBe("a");
  });
  it("recommends conservative models for low-memory machines", () => {
    expect(recommendLocalModels(4 * 1024 ** 3).tier).toBe("minimal");
    expect(recommendLocalModels(16 * 1024 ** 3).tier).toBe("standard");
  });
});
