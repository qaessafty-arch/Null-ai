import { afterAll, describe, expect, it } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { type ModelInfo, PROVIDER_PRESETS, ProviderConfig, nowIso, presetBaseUrl } from "@null/shared";
import { type AIProvider, ModelRouter, OpenAICompatibleProvider, isLoopback, isPaid, paramsB, parseRateLimits, pickModel, resolveProfile, type StreamChunk } from "./index.ts";

const servers: http.Server[] = [];
async function serve(handler: (req: http.IncomingMessage, body: string, res: http.ServerResponse) => void): Promise<string> {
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

const cfg = (over: Partial<ProviderConfig> & Pick<ProviderConfig, "id" | "baseUrl" | "local">) =>
  ProviderConfig.parse({ name: over.id, kind: "openai-compatible", ...over });
const m = (id: string, extra: Partial<ModelInfo> = {}): ModelInfo => ({ id, providerId: "p", ...extra });
const free = { promptPerMTok: 0, completionPerMTok: 0 };
const paid = { promptPerMTok: 3, completionPerMTok: 15 };

describe("pickModel", () => {
  it("never picks embedding, speech or image models for chat", () => {
    expect(pickModel([m("text-embedding-3-small"), m("whisper-large-v3"), m("llama-3.1-8b-instant")])).toBe("llama-3.1-8b-instant");
    expect(pickModel([m("text-embedding-004"), m("imagen-3.0")])).toBeUndefined();
  });

  it("skips models the provider reports as paid unless allowed, and prefers reported-free ones", () => {
    const list = [m("big/paid", { pricing: paid }), m("unknown-price"), m("small/free:free", { pricing: free })];
    expect(pickModel(list)).toBe("small/free:free");
    expect(pickModel([m("big/paid", { pricing: paid })])).toBeUndefined();
    expect(pickModel([m("big/paid", { pricing: paid })], "chat", undefined, { allowPaid: true })).toBe("big/paid");
    // The user's own default is honoured even when paid.
    expect(pickModel(list, "chat", "big/paid")).toBe("big/paid");
  });

  it("chooses the smallest model for fast and the largest for smart", () => {
    const list = [m("llama-3.3-70b-versatile"), m("llama-3.1-8b-instant"), m("gemma2-9b-it")];
    expect(pickModel(list, "fast")).toBe("llama-3.1-8b-instant");
    expect(pickModel(list, "smart")).toBe("llama-3.3-70b-versatile");
    const sized = [m("a", { sizeBytes: 2e9 }), m("b", { sizeBytes: 9e9 })];
    expect(pickModel(sized, "fast")).toBe("a");
    expect(pickModel(sized, "smart")).toBe("b");
  });

  it("reads parameter counts from metadata or names", () => {
    expect(paramsB(m("x", { parameterSize: "3.2B" }))).toBe(3.2);
    expect(paramsB(m("meta-llama/llama-3.3-70b-instruct"))).toBe(70);
    expect(paramsB(m("gemini-flash-latest"))).toBeUndefined();
    expect(isPaid(m("x"))).toBe(false);
  });
});

describe("profiles", () => {
  it("map onto routing modes and tasks", () => {
    expect(resolveProfile("automatic", "prefer-cloud", "code")).toEqual({ mode: "prefer-cloud", task: "code" });
    expect(resolveProfile("fast", "prefer-local")).toEqual({ mode: "prefer-local", task: "fast", byLatency: true });
    expect(resolveProfile("smart", "prefer-local")).toMatchObject({ task: "smart" });
    expect(resolveProfile("coding", "prefer-local")).toMatchObject({ task: "code" });
    expect(resolveProfile("private", "prefer-cloud")).toMatchObject({ mode: "local-only" });
    expect(resolveProfile("offline", "prefer-cloud")).toMatchObject({ mode: "local-only", loopbackOnly: true });
  });

  it("tells this computer apart from the network", () => {
    expect(isLoopback("http://127.0.0.1:11434")).toBe(true);
    expect(isLoopback("http://localhost:1234/v1")).toBe(true);
    expect(isLoopback("http://192.168.1.10:11434")).toBe(false);
    expect(isLoopback("not a url")).toBe(false);
  });
});

/** A provider that answers from memory after a fixed delay; used to test ordering only. */
function fake(id: string, opts: { local: boolean; baseUrl?: string; delayMs?: number; models?: ModelInfo[] }): AIProvider & { calls: number } {
  const config = cfg({ id, local: opts.local, baseUrl: opts.baseUrl ?? (opts.local ? "http://127.0.0.1:1" : "https://cloud.example/v1") });
  const models = opts.models ?? [m(`${id}-model`, { providerId: id })];
  return {
    config,
    calls: 0,
    async listModels() { return models; },
    async health() { return { providerId: id, status: "online", latencyMs: 50, checkedAt: nowIso(), models }; },
    async *chat(): AsyncGenerator<StreamChunk> {
      this.calls++;
      await new Promise((r) => setTimeout(r, opts.delayMs ?? 0));
      yield { type: "delta", text: id };
      yield { type: "done", finishReason: "stop" };
    },
  };
}

async function drain(it: AsyncIterable<unknown>) {
  for await (const _ of it) { /* consume */ }
}

describe("router with profiles", () => {
  it("orders by measured first-token time for the fast profile", async () => {
    const slow = fake("slow", { local: true, delayMs: 60 });
    const quick = fake("quick", { local: false, delayMs: 1 });
    const r = new ModelRouter();
    r.setProviders([slow, quick]);
    // Teach the router each provider's real speed.
    await drain(r.chat({ mode: "prefer-local", providerId: "slow", model: "slow-model" }, { messages: [] }));
    await drain(r.chat({ mode: "prefer-local", providerId: "quick", model: "quick-model" }, { messages: [] }));
    expect(r.providerSpeed("slow")!).toBeGreaterThan(r.providerSpeed("quick")!);
    const prefer = await r.candidates({ mode: "prefer-local" });
    expect(prefer[0]!.provider.config.id).toBe("slow"); // local first without the fast profile
    const fast = await r.candidates({ ...resolveProfile("fast", "prefer-local") });
    expect(fast[0]!.provider.config.id).toBe("quick");
  });

  it("offline uses only providers on this computer, even if a LAN one is marked local", async () => {
    const r = new ModelRouter();
    r.setProviders([fake("lan", { local: true, baseUrl: "http://192.168.1.10:11434" }), fake("here", { local: true }), fake("cloud", { local: false })]);
    const ids = (await r.candidates(resolveProfile("offline", "prefer-cloud"))).map((c) => c.provider.config.id);
    expect(ids).toEqual(["here"]);
    await expect(r.candidates({ ...resolveProfile("offline", "prefer-cloud"), providerId: "cloud", model: "cloud-model" })).rejects.toThrow(/offline/);
  });

  it("explains when only paid models are online", async () => {
    const r = new ModelRouter();
    r.setProviders([fake("or", { local: false, models: [m("vendor/big", { providerId: "or", pricing: paid })] })]);
    await r.refreshHealth();
    await expect(drain(r.chat({ mode: "prefer-cloud" }, { messages: [] }))).rejects.toThrow(/reports as paid/);
    await drain(r.chat({ mode: "prefer-cloud", allowPaid: true }, { messages: [] }));
  });
});

describe("OpenAI-compatible extras", () => {
  it("reads prices, context length and Gemini-style ids from the live model list", async () => {
    const url = await serve((req, _b, res) => {
      if (req.url === "/v1/models") {
        return res.end(JSON.stringify({ data: [
          { id: "meta/llama:free", context_length: 131072, pricing: { prompt: "0", completion: "0" } },
          { id: "vendor/big", context_length: 200000, pricing: { prompt: "0.000003", completion: "0.000015" } },
          { id: "models/gemini-flash-latest" },
          { id: "groq-model", context_window: 8192 },
        ] }));
      }
      res.statusCode = 404;
      res.end();
    });
    const models = await new OpenAICompatibleProvider(cfg({ id: "or", baseUrl: `${url}/v1`, local: false })).listModels();
    expect(models).toEqual([
      { id: "meta/llama:free", providerId: "or", contextLength: 131072, pricing: { promptPerMTok: 0, completionPerMTok: 0 } },
      { id: "vendor/big", providerId: "or", contextLength: 200000, pricing: { promptPerMTok: 3, completionPerMTok: 15 } },
      { id: "gemini-flash-latest", providerId: "or" },
      { id: "groq-model", providerId: "or", contextLength: 8192 },
    ]);
  });

  it("keeps the rate limits the provider reports, and retries once without stream_options when rejected", async () => {
    const bodies: any[] = [];
    const url = await serve((req, body, res) => {
      const b = JSON.parse(body || "{}");
      bodies.push(b);
      res.setHeader("x-ratelimit-limit-requests", "30");
      res.setHeader("x-ratelimit-remaining-requests", "29");
      res.setHeader("x-ratelimit-limit-tokens", "6000");
      res.setHeader("x-ratelimit-remaining-tokens", "5900");
      res.setHeader("x-ratelimit-reset-requests", "2s");
      if (b.stream_options) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ error: { message: "Unknown field: stream_options" } }));
      }
      res.setHeader("content-type", "text/event-stream");
      res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
    });
    const p = new OpenAICompatibleProvider(cfg({ id: "g", baseUrl: `${url}/v1`, local: false }));
    expect(p.limits()).toBeNull();
    const out: StreamChunk[] = [];
    for await (const c of p.chat({ model: "x", messages: [{ role: "user", content: "hi" }] })) out.push(c);
    expect(out).toContainEqual({ type: "delta", text: "ok" });
    expect(bodies.map((b) => !!b.stream_options)).toEqual([true, false]);
    expect(p.limits()).toMatchObject({ requestsLimit: 30, requestsRemaining: 29, tokensLimit: 6000, tokensRemaining: 5900, resetRequests: "2s" });
    // Remembered: the next request leaves the option out straight away.
    for await (const _ of p.chat({ model: "x", messages: [] })) { /* drain */ }
    expect(bodies).toHaveLength(3);
  });

  it("lists Cloudflare models through its model search", async () => {
    const seen: string[] = [];
    const f: typeof fetch = async (input) => {
      seen.push(String(input));
      return new Response(JSON.stringify({ success: true, result: [{ name: "@cf/meta/llama-3.1-8b-instruct", properties: [{ property_id: "context_window", value: "7968" }] }] }), { headers: { "content-type": "application/json" } });
    };
    const base = presetBaseUrl(PROVIDER_PRESETS.find((p) => p.id === "cloudflare")!, "0123456789abcdef0123456789abcdef");
    const models = await new OpenAICompatibleProvider(cfg({ id: "cf", baseUrl: base, local: false }), { fetch: f }).listModels();
    expect(seen[0]).toBe("https://api.cloudflare.com/client/v4/accounts/0123456789abcdef0123456789abcdef/ai/models/search?task=Text%20Generation&per_page=100");
    expect(models).toEqual([{ id: "@cf/meta/llama-3.1-8b-instruct", providerId: "cf", contextLength: 7968 }]);
    expect(() => presetBaseUrl(PROVIDER_PRESETS.find((p) => p.id === "cloudflare")!, "../evil")).toThrow(/32/);
  });

  it("ignores responses without rate-limit headers", () => {
    expect(parseRateLimits(new Headers({ "content-type": "application/json" }))).toBeNull();
    expect(parseRateLimits(new Headers({ "retry-after": "12" }))).toMatchObject({ retryAfterSeconds: 12 });
  });
});
