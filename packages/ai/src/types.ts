import type { ChatMessage, ModelInfo, ProviderConfig, ProviderHealth, RateLimits, ToolCall, Usage } from "@null/shared";

export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ChatOptions {
  model: string;
  messages: ChatMessage[];
  tools?: ToolSpec[];
  temperature?: number;
  signal?: AbortSignal;
}

export type StreamChunk =
  | { type: "delta"; text: string }
  | { type: "tool_call"; call: ToolCall }
  | { type: "usage"; usage: Usage }
  | { type: "done"; finishReason: string };

export interface AIProvider {
  readonly config: ProviderConfig;
  listModels(signal?: AbortSignal): Promise<ModelInfo[]>;
  health(): Promise<ProviderHealth>;
  chat(opts: ChatOptions): AsyncIterable<StreamChunk>;
  /** Rate limits from the provider's last response headers, if it sends any. */
  limits?(): RateLimits | null;
}

export type ProviderErrorKind = "connection" | "unauthorized" | "http" | "timeout" | "aborted" | "protocol" | "model_not_found";

export class ProviderError extends Error {
  constructor(
    public readonly kind: ProviderErrorKind,
    message: string,
    public readonly status?: number,
  ) {
    super(message);
    this.name = "ProviderError";
  }

  get retryable(): boolean {
    return this.kind === "connection" || this.kind === "timeout" || (this.kind === "http" && (this.status === 429 || (this.status ?? 0) >= 500));
  }
}

export interface AdapterOptions {
  fetch?: typeof fetch;
  /** Resolved server-side from the credential vault. Never shipped to a browser. */
  getApiKey?: () => string | undefined | Promise<string | undefined>;
  retries?: number;
}
