import type { ChatMessage, ModelInfo, ProviderConfig, ProviderHealth, RateLimits } from "@null/shared";
import { errorMessage, newId, nowIso } from "@null/shared";
import { mapFetchError, readLines, request, withRetry } from "./http.ts";
import { StreamGuard } from "./stream-guard.ts";
import { type AdapterOptions, type AIProvider, type ChatOptions, ProviderError, type StreamChunk } from "./types.ts";

interface OAIDelta {
  choices?: Array<{
    delta?: { content?: string | null; tool_calls?: Array<{ index: number; id?: string; function?: { name?: string; arguments?: string } }> };
    finish_reason?: string | null;
  }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number } | null;
  error?: { message?: string };
}

/**
 * Adapter for any OpenAI-compatible Chat Completions API: OpenAI, OpenRouter,
 * Groq, Together, LM Studio, vLLM, llama.cpp server, etc.
 */
export class OpenAICompatibleProvider implements AIProvider {
  private readonly f: typeof fetch;
  private lastLimits: RateLimits | null = null;
  /** Set once a server rejects `stream_options`; later requests leave it out. */
  private noStreamOptions = false;

  constructor(
    readonly config: ProviderConfig,
    private readonly opts: AdapterOptions = {},
  ) {
    const base = opts.fetch ?? globalThis.fetch;
    // Every response, including 429s, carries the provider's own rate-limit headers.
    this.f = async (input, init) => {
      const res = await base(input, init);
      const limits = parseRateLimits(res.headers);
      if (limits) this.lastLimits = limits;
      return res;
    };
  }

  limits(): RateLimits | null {
    return this.lastLimits;
  }

  /** Cloudflare's OpenAI-compatible API has no /models; its own model search does the job. */
  private get cloudflareModelsUrl(): string | null {
    const m = /^https:\/\/api\.cloudflare\.com\/client\/v4\/accounts\/([a-f0-9]+)\/ai\/v1\/?$/i.exec(this.config.baseUrl);
    return m ? `https://api.cloudflare.com/client/v4/accounts/${m[1]}/ai/models/search?task=Text%20Generation&per_page=100` : null;
  }

  private url(path: string) {
    return this.config.baseUrl.replace(/\/+$/, "") + path;
  }

  private async headers(): Promise<Record<string, string>> {
    const key = await this.opts.getApiKey?.();
    return { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) };
  }

  async listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    return withRetry(
      async () => {
        const cf = this.cloudflareModelsUrl;
        const res = await request(this.f, cf ?? this.url("/models"), { method: "GET", headers: await this.headers(), timeoutMs: 8000, ...(signal ? { signal } : {}) });
        if (cf) {
          const body = (await res.json()) as { result?: Array<{ name?: string; properties?: Array<{ property_id?: string; value?: unknown }> }> };
          if (!Array.isArray(body.result)) throw new ProviderError("protocol", "Unexpected Cloudflare model list.");
          return body.result.filter((m) => typeof m.name === "string").map((m) => {
            const ctx = Number(m.properties?.find((p) => p.property_id === "context_window")?.value);
            return { id: m.name!, providerId: this.config.id, ...(ctx > 0 ? { contextLength: ctx } : {}) };
          });
        }
        const body = (await res.json()) as { data?: OAIModel[] };
        if (!Array.isArray(body.data)) throw new ProviderError("protocol", "Unexpected /models response.");
        return body.data.filter((m) => typeof m?.id === "string").map((m) => toModelInfo(m, this.config.id));
      },
      this.opts.retries ?? 1,
      signal,
    );
  }

  async health(): Promise<ProviderHealth> {
    const started = performance.now();
    try {
      const models = await this.listModels();
      return { providerId: this.config.id, status: "online", latencyMs: Math.round(performance.now() - started), checkedAt: nowIso(), models };
    } catch (err) {
      const kind = err instanceof ProviderError ? err.kind : "error";
      return {
        providerId: this.config.id,
        status: kind === "unauthorized" ? "unauthorized" : kind === "connection" ? "offline" : "error",
        latencyMs: null,
        checkedAt: nowIso(),
        error: errorMessage(err),
        models: [],
      };
    }
  }

  async *chat(opts: ChatOptions): AsyncGenerator<StreamChunk> {
    const guard = new StreamGuard(this.config.timeoutMs, opts.signal);
    const pending = new Map<number, { id: string; name: string; args: string }>();
    let finishReason: string | null = null;
    try {
      const send = async () =>
        request(this.f, this.url("/chat/completions"), {
          method: "POST",
          headers: await this.headers(),
          body: JSON.stringify({
            model: opts.model,
            messages: opts.messages.map(toOpenAIMessage),
            stream: true,
            ...(this.noStreamOptions ? {} : { stream_options: { include_usage: true } }),
            ...(opts.tools?.length ? { tools: opts.tools.map((t) => ({ type: "function", function: t })) } : {}),
            ...(opts.temperature !== undefined ? { temperature: opts.temperature } : {}),
          }),
          timeoutMs: 2_147_000_000,
          signal: guard.signal,
        });
      let res: Response;
      try {
        try {
          res = await send();
        } catch (err) {
          // Some compatible servers reject the usage option; ask once more without it.
          if (!(err instanceof ProviderError && err.status === 400 && /stream_options/i.test(err.message)) || this.noStreamOptions) throw err;
          this.noStreamOptions = true;
          res = await send();
        }
      } catch (err) {
        throw guard.error(err);
      }
      if (!res.body) throw new ProviderError("protocol", "Provider returned no body.");

      const flushToolCalls = function* (): Generator<StreamChunk> {
        for (const [, tc] of [...pending.entries()].sort((a, b) => a[0] - b[0])) {
          let args: unknown = {};
          try {
            args = tc.args ? JSON.parse(tc.args) : {};
          } catch {
            args = { __unparsed: tc.args };
          }
          yield { type: "tool_call", call: { id: tc.id, name: tc.name, arguments: args } };
        }
        pending.clear();
      };

      for await (const line of readLines(res.body, guard.signal)) {
        guard.touch();
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (data === "[DONE]") break;
        let msg: OAIDelta;
        try {
          msg = JSON.parse(data) as OAIDelta;
        } catch {
          throw new ProviderError("protocol", "Malformed SSE event from provider.");
        }
        if (msg.error) throw new ProviderError("http", msg.error.message ?? "Provider error");
        const choice = msg.choices?.[0];
        if (choice?.delta?.content) yield { type: "delta", text: choice.delta.content };
        for (const tc of choice?.delta?.tool_calls ?? []) {
          const cur = pending.get(tc.index) ?? { id: tc.id ?? newId("call"), name: "", args: "" };
          if (tc.id) cur.id = tc.id;
          if (tc.function?.name) cur.name += tc.function.name;
          if (tc.function?.arguments) cur.args += tc.function.arguments;
          pending.set(tc.index, cur);
        }
        if (choice?.finish_reason) {
          finishReason = choice.finish_reason;
          yield* flushToolCalls();
        }
        if (msg.usage) {
          yield { type: "usage", usage: { promptTokens: msg.usage.prompt_tokens ?? 0, completionTokens: msg.usage.completion_tokens ?? 0 } };
        }
      }
      if (!finishReason) throw new ProviderError("protocol", "Stream ended before completion.");
      yield* flushToolCalls();
      yield { type: "done", finishReason };
    } catch (err) {
      const e = guard.error(err);
      throw e instanceof ProviderError ? e : mapFetchError(e, opts.signal, this.config.timeoutMs);
    } finally {
      guard.dispose();
    }
  }
}

interface OAIModel {
  id: string;
  context_length?: number;
  context_window?: number;
  pricing?: { prompt?: string | number; completion?: string | number };
}

function toModelInfo(m: OAIModel, providerId: string): ModelInfo {
  // Gemini lists ids as "models/gemini-…"; chat takes the bare name.
  const id = m.id.replace(/^models\//, "");
  const ctx = Number(m.context_length ?? m.context_window);
  const prompt = Number(m.pricing?.prompt);
  const completion = Number(m.pricing?.completion);
  const priced = m.pricing && Number.isFinite(prompt) && Number.isFinite(completion) && prompt >= 0 && completion >= 0;
  return {
    id,
    providerId,
    ...(ctx > 0 ? { contextLength: ctx } : {}),
    // OpenRouter reports dollars per token.
    ...(priced ? { pricing: { promptPerMTok: round(prompt * 1e6), completionPerMTok: round(completion * 1e6) } } : {}),
  };
}

const round = (n: number) => Math.round(n * 10_000) / 10_000;

/** Read the de-facto x-ratelimit-* headers (OpenAI, Groq, OpenRouter and others). */
export function parseRateLimits(h: Headers): RateLimits | null {
  const num = (name: string) => {
    const v = h.get(name);
    const n = v === null ? NaN : Number(v);
    return Number.isFinite(n) ? n : undefined;
  };
  const out: RateLimits = { checkedAt: nowIso() };
  const set = <K extends keyof RateLimits>(k: K, v: RateLimits[K] | undefined) => {
    if (v !== undefined && v !== null) out[k] = v;
  };
  set("requestsLimit", num("x-ratelimit-limit-requests") ?? num("x-ratelimit-limit"));
  set("requestsRemaining", num("x-ratelimit-remaining-requests") ?? num("x-ratelimit-remaining"));
  set("tokensLimit", num("x-ratelimit-limit-tokens"));
  set("tokensRemaining", num("x-ratelimit-remaining-tokens"));
  set("resetRequests", h.get("x-ratelimit-reset-requests") ?? h.get("x-ratelimit-reset") ?? undefined);
  set("resetTokens", h.get("x-ratelimit-reset-tokens") ?? undefined);
  set("retryAfterSeconds", num("retry-after"));
  return Object.keys(out).length > 1 ? out : null;
}

function toOpenAIMessage(m: ChatMessage) {
  if (m.role === "tool") return { role: "tool", tool_call_id: m.toolCallId ?? "", content: m.content };
  if (m.role === "assistant" && m.toolCalls?.length) {
    return {
      role: "assistant",
      content: m.content || null,
      tool_calls: m.toolCalls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.arguments ?? {}) } })),
    };
  }
  return { role: m.role, content: m.content };
}
