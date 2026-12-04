import type { ChatMessage, ModelInfo, ProviderConfig, ProviderHealth } from "@null/shared";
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

  constructor(
    readonly config: ProviderConfig,
    private readonly opts: AdapterOptions = {},
  ) {
    this.f = opts.fetch ?? globalThis.fetch;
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
        const res = await request(this.f, this.url("/models"), { method: "GET", headers: await this.headers(), timeoutMs: 8000, ...(signal ? { signal } : {}) });
        const body = (await res.json()) as { data?: Array<{ id: string }> };
        if (!Array.isArray(body.data)) throw new ProviderError("protocol", "Unexpected /models response.");
        return body.data.map((m) => ({ id: m.id, providerId: this.config.id }));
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
      let res: Response;
      try {
        res = await request(this.f, this.url("/chat/completions"), {
          method: "POST",
          headers: await this.headers(),
          body: JSON.stringify({
            model: opts.model,
            messages: opts.messages.map(toOpenAIMessage),
            stream: true,
            stream_options: { include_usage: true },
            ...(opts.tools?.length ? { tools: opts.tools.map((t) => ({ type: "function", function: t })) } : {}),
            ...(opts.temperature !== undefined ? { temperature: opts.temperature } : {}),
          }),
          timeoutMs: 2_147_000_000,
          signal: guard.signal,
        });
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
