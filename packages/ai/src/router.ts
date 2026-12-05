import type { ModelInfo, ProviderConfig, ProviderHealth, RoutingMode, RoutingProfile, TaskKind, Usage } from "@null/shared";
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
  /** Fastest measured providers first. */
  byLatency?: boolean;
  /** Only providers on this computer (offline profile). */
  loopbackOnly?: boolean;
  /** Allow automatic use of models the provider reports as paid. Pinned models are always allowed. */
  allowPaid?: boolean;
}

/** Turn a profile into concrete routing. `base` is the user's routing mode for Automatic. */
export function resolveProfile(profile: RoutingProfile, base: RoutingMode, task?: TaskKind): Pick<RouteRequest, "mode" | "task" | "byLatency" | "loopbackOnly"> {
  switch (profile) {
    case "fast":
      return { mode: base, task: "fast", byLatency: true };
    case "smart":
      return { mode: base, task: "smart" };
    case "coding":
      return { mode: base, task: "code" };
    case "private":
      return { mode: "local-only", ...(task ? { task } : {}) };
    case "offline":
      return { mode: "local-only", loopbackOnly: true, ...(task ? { task } : {}) };
    default:
      return { mode: base, ...(task ? { task } : {}) };
  }
}

export function isLoopback(baseUrl: string): boolean {
  try {
    const h = new URL(baseUrl).hostname;
    return h === "localhost" || h === "::1" || h === "[::1]" || /^127\./.test(h);
  } catch {
    return false;
  }
}

/** True only when the provider reported a price above zero. Unknown prices are not "paid". */
export function isPaid(m: ModelInfo): boolean {
  return !!m.pricing && (m.pricing.promptPerMTok > 0 || m.pricing.completionPerMTok > 0);
}

/** Models that can't hold a conversation: embeddings, speech, images, moderation. */
const NOT_CHAT = /embed|whisper|tts|dall-e|moderation|imagen|veo|image-gen|transcri|rerank|guard|aqa|\bbge-/i;

/** Parameter count in billions, from the provider's metadata or the model name. */
export function paramsB(m: ModelInfo): number | undefined {
  const src = m.parameterSize ?? m.id;
  const all = [...src.matchAll(/(\d+(?:\.\d+)?)\s*[bB](?![a-zA-Z])/g)].map((x) => Number(x[1]));
  if (!all.length) return undefined;
  // Mixture-of-experts names like "8x7b" or "17b-16e": the first number is the size class.
  return all[0];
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
export function pickModel(all: ModelInfo[], task: TaskKind = "chat", preferred?: string, opts: { allowPaid?: boolean } = {}): string | undefined {
  // The user's own default is honoured even if it is paid: they chose it.
  if (preferred && all.some((m) => m.id === preferred)) return preferred;
  const models = all.filter((m) => !NOT_CHAT.test(m.id) && (opts.allowPaid || !isPaid(m)));
  if (!models.length) return undefined;
  // Prefer models reported as free over ones with unknown prices.
  const free = models.filter((m) => m.pricing && !isPaid(m));
  const pool = free.length ? free : models;
  const byName = (re: RegExp) => pool.find((m) => re.test(m.id))?.id;
  if (task === "code") return byName(/coder|code|deepseek|starcoder|codestral|devstral/i) ?? pool[0]!.id;
  if (task === "fast") {
    const sized = pool.filter((m) => m.sizeBytes).sort((a, b) => a.sizeBytes! - b.sizeBytes!);
    if (sized[0]) return sized[0].id;
    const named = byName(/instant|mini|small|lite|flash|haiku|\b[1-8]b\b/i);
    if (named) return named;
    const counted = pool.filter((m) => paramsB(m) !== undefined).sort((a, b) => paramsB(a)! - paramsB(b)!);
    return counted[0]?.id ?? pool[0]!.id;
  }
  if (task === "smart") {
    const sized = pool.filter((m) => m.sizeBytes).sort((a, b) => b.sizeBytes! - a.sizeBytes!);
    if (sized[0]) return sized[0].id;
    const counted = pool.filter((m) => paramsB(m) !== undefined).sort((a, b) => paramsB(b)! - paramsB(a)!);
    return counted[0]?.id ?? byName(/\bpro\b|large|ultra|opus/i) ?? pool[0]!.id;
  }
  return pool[0]!.id;
}

export interface SpeedRecord {
  providerId: string;
  model: string;
  /** Rolling average over recent replies, measured from request to first token. */
  firstTokenMs: number;
  samples: number;
}

/**
 * Holds providers, their last known health and usage, and routes chat requests.
 * Never claims a model is available unless the provider listed it.
 */
export class ModelRouter {
  private providers = new Map<string, AIProvider>();
  private healthCache = new Map<string, ProviderHealth>();
  private usage = new Map<string, UsageRecord>();
  private speed = new Map<string, SpeedRecord>();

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

  speedStats(): SpeedRecord[] {
    return [...this.speed.values()];
  }

  /** Best measured first-token time for a provider, across its models. */
  providerSpeed(id: string): number | undefined {
    const xs = [...this.speed.values()].filter((s) => s.providerId === id).map((s) => s.firstTokenMs);
    return xs.length ? Math.min(...xs) : undefined;
  }

  private recordSpeed(providerId: string, model: string, ms: number) {
    const key = `${providerId}::${model}`;
    const cur = this.speed.get(key);
    // Exponential average: recent replies count most, one slow reply doesn't dominate.
    const firstTokenMs = cur ? Math.round(cur.firstTokenMs * 0.7 + ms * 0.3) : Math.round(ms);
    this.speed.set(key, { providerId, model, firstTokenMs, samples: (cur?.samples ?? 0) + 1 });
  }

  async candidates(req: RouteRequest): Promise<Candidate[]> {
    const enabled = this.list().filter((p) => p.config.enabled);
    const allowedByMode = (p: AIProvider) =>
      (!req.loopbackOnly || (p.config.local && isLoopback(p.config.baseUrl))) &&
      (req.mode === "local-only" ? p.config.local : req.mode === "cloud-only" ? !p.config.local : true);

    const out: Candidate[] = [];
    if (req.providerId && req.model) {
      const p = this.providers.get(req.providerId);
      if (!p || !p.config.enabled) throw new ProviderError("model_not_found", `Provider "${req.providerId}" is not configured or disabled.`);
      if (!allowedByMode(p)) throw new ProviderError("model_not_found", `${p.config.name} is not allowed by this profile (${req.loopbackOnly ? "offline: this computer only" : req.mode}). Pick another model or profile.`);
      // Explicit user choice: attempt exactly what they asked for.
      out.push({ provider: p, model: req.model });
      if (!req.allowFallback) return out;
    }

    const ordered = enabled.filter(allowedByMode).sort((a, b) => {
      if (req.providerId) {
        if (a.config.id === req.providerId) return -1;
        if (b.config.id === req.providerId) return 1;
      }
      if (req.byLatency) {
        // Measured first-token time from real replies; then health-check latency; unknown last.
        const sa = this.providerSpeed(a.config.id) ?? this.healthCache.get(a.config.id)?.latencyMs ?? Infinity;
        const sb = this.providerSpeed(b.config.id) ?? this.healthCache.get(b.config.id)?.latencyMs ?? Infinity;
        if (sa !== sb) return sa - sb;
      }
      const localFirst = req.mode !== "prefer-cloud" && req.mode !== "cloud-only";
      return a.config.local === b.config.local ? 0 : a.config.local === localFirst ? -1 : 1;
    });
    const pickOpts = { allowPaid: !!req.allowPaid };

    for (const p of ordered) {
      const preferred = p.config.id === req.providerId ? req.model ?? p.config.defaultModel : p.config.defaultModel;
      let h = this.healthCache.get(p.config.id);
      // A cached "offline" or "no models" answer goes stale as soon as the user starts Ollama
      // or pulls a model, so it is re-checked before giving up. Healthy answers are reused
      // for a minute to keep chat fast.
      const stale = !h || h.status !== "online" || !pickModel(h.models, req.task, preferred, pickOpts) || Date.now() - Date.parse(h.checkedAt) > HEALTH_TTL_MS;
      if (stale) {
        h = await p.health();
        this.healthCache.set(p.config.id, h);
      }
      if (!h || h.status !== "online") continue;
      const model = pickModel(h.models, req.task, preferred, pickOpts);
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
      const onlyPaid =
        !req.allowPaid &&
        this.health().some((h) => h.status === "online" && !pickModel(h.models, req.task) && !!pickModel(h.models, req.task, undefined, { allowPaid: true }));
      throw new ProviderError(
        "model_not_found",
        req.loopbackOnly
          ? "Offline needs a model on this computer. Start Ollama and pull a model, or pick another profile."
          : req.mode === "local-only"
            ? "No local model is available. Start Ollama and pull a model, or change the routing mode."
            : onlyPaid
              ? "The only models online are ones the provider reports as paid. Pick one yourself, or allow paid models on the Models page."
              : "No AI provider is online with an available model. Check the Models page.",
      );
    }
    const failures: Array<{ providerId: string; model: string; error: string }> = [];
    for (const { provider, model } of candidates) {
      let emitted = false;
      const started = performance.now();
      let timed = false;
      try {
        for await (const chunk of provider.chat({ ...opts, model })) {
          if (!timed && (chunk.type === "delta" || chunk.type === "tool_call")) {
            timed = true;
            this.recordSpeed(provider.config.id, model, performance.now() - started);
          }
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
