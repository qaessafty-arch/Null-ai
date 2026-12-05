import type { ModelInfo, ProviderConfig, ProviderHealth, RoutingMode, TaskKind, Usage } from "@null/shared";
import { errorMessage, nowIso } from "@null/shared";
import { OllamaProvider } from "./ollama.ts";
import { OpenAICompatibleProvider } from "./openai.ts";
import { type AdapterOptions, type AIProvider, type ChatOptions, ProviderError, type StreamChunk } from "./types.ts";

const HEALTH_TTL_MS = 60_000;

export function createProvider(config: ProviderConfig, opts: AdapterOptions = {}): AIProvider {
  switch (config.kind) {
    case "ollama":
      return new OllamaProvider(config, opts);
    case "openai-compatible":
      return new OpenAICompatibleProvider(config, opts);
  }
}

export interface RouteRequest {
  mode: RoutingMode;
  task?: TaskKind;
  providerId?: string;
  model?: string;
  /** When the user pinned a provider+model, fall back only if this is true. */
  allowFallback?: boolean;
}

export interface Candidate {
  provider: AIProvider;
  model: string;
}

export type RoutedChunk =
  | StreamChunk
  | { type: "route"; providerId: string; model: string; fallbackFrom: Array<{ providerId: string; model: string; error: string }> };

export interface UsageRecord {
  providerId: string;
  model: string;
  requests: number;
  errors: number;
  promptTokens: number;
  completionTokens: number;
  lastUsedAt: string;
}

/** Choose a model from what a provider *actually* reports, guided by the task. */
export function pickModel(models: ModelInfo[], task: TaskKind = "chat", preferred?: string): string | undefined {
  if (!models.length) return undefined;
  if (preferred && models.some((m) => m.id === preferred)) return preferred;
  const byName = (re: RegExp) => models.find((m) => re.test(m.id))?.id;
  if (task === "code") return byName(/coder|code|deepseek|starcoder|codestral/i) ?? models[0]!.id;
  if (task === "fast") {
    const sized = models.filter((m) => m.sizeBytes).sort((a, b) => a.sizeBytes! - b.sizeBytes!);
    return sized[0]?.id ?? byName(/mini|small|1b|3b|haiku|flash/i) ?? models[0]!.id;
  }
  return models.find((m) => !/embed/i.test(m.id))?.id ?? models[0]!.id;
}

/**
 * Holds providers, their last known health and usage, and routes chat requests.
 * Never claims a model is available unless the provider listed it.
 */
export class ModelRouter {
  private providers = new Map<string, AIProvider>();
  private healthCache = new Map<string, ProviderHealth>();
  private usage = new Map<string, UsageRecord>();

  constructor(private readonly onUsage?: (r: UsageRecord, delta: Usage & { error: boolean }) => void) {}

  setProviders(list: AIProvider[]) {
    this.providers = new Map(list.map((p) => [p.config.id, p]));
    for (const id of this.healthCache.keys()) if (!this.providers.has(id)) this.healthCache.delete(id);
  }

  list(): AIProvider[] {
    return [...this.providers.values()];
  }

  get(id: string): AIProvider | undefined {
    return this.providers.get(id);
  }

  health(): ProviderHealth[] {
    return this.list().map(
      (p) => this.healthCache.get(p.config.id) ?? { providerId: p.config.id, status: "unknown", latencyMs: null, checkedAt: nowIso(), models: [] },
    );
  }

  async refreshHealth(ids?: string[]): Promise<ProviderHealth[]> {
    const targets = this.list().filter((p) => p.config.enabled && (!ids || ids.includes(p.config.id)));
    const results = await Promise.all(targets.map((p) => p.health()));
    for (const h of results) this.healthCache.set(h.providerId, h);
    return results;
  }

  usageStats(): UsageRecord[] {
    return [...this.usage.values()];
  }

  async candidates(req: RouteRequest): Promise<Candidate[]> {
    const enabled = this.list().filter((p) => p.config.enabled);
    const allowedByMode = (p: AIProvider) =>
      req.mode === "local-only" ? p.config.local : req.mode === "cloud-only" ? !p.config.local : true;

    const out: Candidate[] = [];
    if (req.providerId && req.model) {
      const p = this.providers.get(req.providerId);
      if (!p || !p.config.enabled) throw new ProviderError("model_not_found", `Provider "${req.providerId}" is not configured or disabled.`);
      if (!allowedByMode(p)) throw new ProviderError("model_not_found", `Provider "${p.config.name}" is not allowed in ${req.mode} mode.`);
      // Explicit user choice: attempt exactly what they asked for.
      out.push({ provider: p, model: req.model });
      if (!req.allowFallback) return out;
    }

    const ordered = enabled.filter(allowedByMode).sort((a, b) => {
      if (req.providerId) {
        if (a.config.id === req.providerId) return -1;
        if (b.config.id === req.providerId) return 1;
      }
      const localFirst = req.mode !== "prefer-cloud" && req.mode !== "cloud-only";
      return a.config.local === b.config.local ? 0 : a.config.local === localFirst ? -1 : 1;
    });

    for (const p of ordered) {
      const preferred = p.config.id === req.providerId ? req.model ?? p.config.defaultModel : p.config.defaultModel;
      let h = this.healthCache.get(p.config.id);
      // A cached "offline" or "no models" answer goes stale as soon as the user starts Ollama
      // or pulls a model, so it is re-checked before giving up. Healthy answers are reused
      // for a minute to keep chat fast.
      const stale = !h || h.status !== "online" || !pickModel(h.models, req.task, preferred) || Date.now() - Date.parse(h.checkedAt) > HEALTH_TTL_MS;
      if (stale) {
        h = await p.health();
        this.healthCache.set(p.config.id, h);
      }
      if (!h || h.status !== "online") continue;
      const model = pickModel(h.models, req.task, preferred);
      if (!model) continue;
      if (out.some((c) => c.provider === p && c.model === model)) continue;
      out.push({ provider: p, model });
    }
    return out;
  }

  /**
   * Stream a chat through the first working candidate. Falls back only when a
   * candidate fails *before* emitting anything, so users never get a reply
   * stitched together from two models.
   */
  async *chat(req: RouteRequest, opts: Omit<ChatOptions, "model">): AsyncGenerator<RoutedChunk> {
    const candidates = await this.candidates(req);
    if (!candidates.length) {
      throw new ProviderError(
        "model_not_found",
        req.mode === "local-only"
          ? "No local model is available. Start Ollama and pull a model, or change the routing mode."
          : "No AI provider is online with an available model. Check the Models page.",
      );
    }
    const failures: Array<{ providerId: string; model: string; error: string }> = [];
    for (const { provider, model } of candidates) {
      let emitted = false;
      try {
        for await (const chunk of provider.chat({ ...opts, model })) {
          if (!emitted) {
            emitted = true;
            yield { type: "route", providerId: provider.config.id, model, fallbackFrom: failures };
          }
          if (chunk.type === "usage") this.record(provider.config.id, model, chunk.usage, false);
          yield chunk;
        }
        return;
      } catch (err) {
        this.record(provider.config.id, model, { promptTokens: 0, completionTokens: 0 }, true);
        const fatal = emitted || opts.signal?.aborted || (err instanceof ProviderError && err.kind === "aborted");
        if (fatal) throw err;
        if (err instanceof ProviderError && err.kind === "connection") {
          this.healthCache.set(provider.config.id, { providerId: provider.config.id, status: "offline", latencyMs: null, checkedAt: nowIso(), error: err.message, models: [] });
        }
        failures.push({ providerId: provider.config.id, model, error: errorMessage(err) });
      }
    }
    const summary = failures.map((f) => `${f.providerId}/${f.model}: ${f.error}`).join("; ");
    throw new ProviderError("connection", `All candidate models failed. ${summary}`);
  }

  private record(providerId: string, model: string, u: Usage, error: boolean) {
    const key = `${providerId}::${model}`;
    const r = this.usage.get(key) ?? { providerId, model, requests: 0, errors: 0, promptTokens: 0, completionTokens: 0, lastUsedAt: nowIso() };
    if (error) r.errors++;
    else r.requests++;
    r.promptTokens += u.promptTokens;
    r.completionTokens += u.completionTokens;
    r.lastUsedAt = nowIso();
    this.usage.set(key, r);
    this.onUsage?.(r, { ...u, error });
  }
}
