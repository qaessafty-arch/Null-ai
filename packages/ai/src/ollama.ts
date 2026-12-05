import type { ChatMessage, ModelInfo, ProviderConfig, ProviderHealth } from "@null/shared";
import { errorMessage, newId, nowIso } from "@null/shared";
import { mapFetchError, readLines, request, withRetry } from "./http.ts";
import { StreamGuard } from "./stream-guard.ts";
import { type AdapterOptions, type AIProvider, type ChatOptions, ProviderError, type StreamChunk } from "./types.ts";

interface OllamaTag {
  name: string;
  size?: number;
  details?: { parameter_size?: string; quantization_level?: string; family?: string };
}

interface OllamaChatLine {
  message?: { role: string; content?: string; tool_calls?: Array<{ function: { name: string; arguments: unknown } }> };
  done?: boolean;
  done_reason?: string;
  prompt_eval_count?: number;
  eval_count?: number;
  error?: string;
}

/** Adapter for a local (or LAN) Ollama server. Works fully offline. */
export class OllamaProvider implements AIProvider {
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

  async listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    return withRetry(
      async () => {
        const res = await request(this.f, this.url("/api/tags"), { method: "GET", timeoutMs: 5000, ...(signal ? { signal } : {}) });
        const body = (await res.json()) as { models?: OllamaTag[] };
        if (!Array.isArray(body.models)) throw new ProviderError("protocol", "Unexpected /api/tags response.");
        return body.models.map((m) => ({
          id: m.name,
          providerId: this.config.id,
          ...(m.size !== undefined ? { sizeBytes: m.size } : {}),
          ...(m.details?.parameter_size ? { parameterSize: m.details.parameter_size } : {}),
          ...(m.details?.quantization_level ? { quantization: m.details.quantization_level } : {}),
          ...(m.details?.family ? { family: m.details.family } : {}),
        }));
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
      return {
        providerId: this.config.id,
        status: err instanceof ProviderError && err.kind === "unauthorized" ? "unauthorized" : err instanceof ProviderError && err.kind === "connection" ? "offline" : "error",
        latencyMs: null,
        checkedAt: nowIso(),
        error: errorMessage(err),
        models: [],
      };
    }
  }

  async *chat(opts: ChatOptions): AsyncGenerator<StreamChunk> {
    const guard = new StreamGuard(this.config.timeoutMs, opts.signal);
    try {
      let res: Response;
      try {
        res = await request(this.f, this.url("/api/chat"), {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            model: opts.model,
            messages: opts.messages.map(toOllamaMessage),
            stream: true,
            // Keep the model in memory between messages. Ollama's default unloads it after 5
            // idle minutes, and reloading a multi-GB model on a laptop CPU takes many seconds.
            keep_alive: "30m",
            ...(opts.tools?.length ? { tools: opts.tools.map((t) => ({ type: "function", function: t })) } : {}),
            ...(opts.temperature !== undefined ? { options: { temperature: opts.temperature } } : {}),
          }),
          timeoutMs: 2_147_000_000,
          signal: guard.signal,
        });
      } catch (err) {
        throw guard.error(err);
      }
      if (!res.body) throw new ProviderError("protocol", "Ollama returned no body.");
      for await (const line of readLines(res.body, guard.signal)) {
        guard.touch();
        let msg: OllamaChatLine;
        try {
          msg = JSON.parse(line) as OllamaChatLine;
        } catch {
          throw new ProviderError("protocol", "Malformed stream line from Ollama.");
        }
        if (msg.error) throw new ProviderError(/not found/i.test(msg.error) ? "model_not_found" : "http", msg.error);
        if (msg.message?.content) yield { type: "delta", text: msg.message.content };
        for (const tc of msg.message?.tool_calls ?? []) {
          yield { type: "tool_call", call: { id: newId("call"), name: tc.function.name, arguments: tc.function.arguments } };
        }
        if (msg.done) {
          yield { type: "usage", usage: { promptTokens: msg.prompt_eval_count ?? 0, completionTokens: msg.eval_count ?? 0 } };
          yield { type: "done", finishReason: msg.done_reason ?? "stop" };
          return;
        }
      }
      throw new ProviderError("protocol", "Stream ended before completion.");
    } catch (err) {
      const e = guard.error(err);
      throw e instanceof ProviderError ? e : mapFetchError(e, opts.signal, this.config.timeoutMs);
    } finally {
      guard.dispose();
    }
  }
}

function toOllamaMessage(m: ChatMessage) {
  return {
    role: m.role,
    content: m.content,
    ...(m.toolCalls?.length ? { tool_calls: m.toolCalls.map((c) => ({ function: { name: c.name, arguments: c.arguments } })) } : {}),
    ...(m.role === "tool" && m.name ? { tool_name: m.name } : {}),
  };
}
