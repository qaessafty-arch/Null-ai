import type { ChatRequest, ChatStreamEvent } from "@null/shared";

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface Connection {
  url: string;
  token: string;
}

/** Typed client for the NULL server. The token travels in a header, never in a URL. */
export class NullApi {
  constructor(readonly conn: Connection) {}

  private url(path: string) {
    return this.conn.url.replace(/\/+$/, "") + path;
  }

  private headers(json: boolean): HeadersInit {
    return { authorization: `Bearer ${this.conn.token}`, ...(json ? { "content-type": "application/json" } : {}) };
  }

  async request<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    let res: Response;
    try {
      res = await fetch(this.url(path), {
        method,
        headers: this.headers(body !== undefined),
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        ...(signal ? { signal } : {}),
      });
    } catch (err) {
      if ((err as Error).name === "AbortError") throw err;
      throw new ApiError(0, "offline", "Cannot reach the NULL server. Is it running?");
    }
    const text = await res.text();
    const data = text ? safeJson(text) : undefined;
    if (!res.ok) {
      const e = (data as { error?: { code?: string; message?: string } } | undefined)?.error;
      throw new ApiError(res.status, e?.code ?? "http_error", e?.message ?? `Request failed (${res.status})`);
    }
    return (data ?? text) as T;
  }

  get<T>(path: string, signal?: AbortSignal) {
    return this.request<T>("GET", path, undefined, signal);
  }
  post<T>(path: string, body?: unknown) {
    return this.request<T>("POST", path, body ?? {});
  }
  put<T>(path: string, body: unknown) {
    return this.request<T>("PUT", path, body);
  }
  patch<T>(path: string, body: unknown) {
    return this.request<T>("PATCH", path, body);
  }
  del<T>(path: string) {
    return this.request<T>("DELETE", path);
  }

  async download(path: string): Promise<Blob> {
    const res = await fetch(this.url(path), { headers: this.headers(false) });
    if (!res.ok) throw new ApiError(res.status, "download_failed", "Download failed.");
    return res.blob();
  }

  /** POST that answers with Server-Sent Events (chat). */
  async chat(body: Partial<ChatRequest>, onEvent: (e: ChatStreamEvent) => void, signal: AbortSignal): Promise<void> {
    let res: Response;
    try {
      res = await fetch(this.url("/api/chat"), { method: "POST", headers: this.headers(true), body: JSON.stringify(body), signal });
    } catch (err) {
      if ((err as Error).name === "AbortError") return;
      throw new ApiError(0, "offline", "Cannot reach the NULL server.");
    }
    if (!res.ok || !res.body) {
      const data = safeJson(await res.text()) as { error?: { code?: string; message?: string } } | undefined;
      throw new ApiError(res.status, data?.error?.code ?? "http_error", data?.error?.message ?? `Chat failed (${res.status})`);
    }
    await readSse(res.body, (_name, data) => onEvent(data as ChatStreamEvent), signal);
  }

  /** Long-lived event stream. Reconnects with backoff until aborted. */
  async events(onEvent: (name: string, data: unknown) => void, signal: AbortSignal, onState?: (connected: boolean) => void) {
    let delay = 1000;
    while (!signal.aborted) {
      try {
        const res = await fetch(this.url("/api/events"), { headers: this.headers(false), signal });
        if (res.ok && res.body) {
          onState?.(true);
          delay = 1000;
          await readSse(res.body, onEvent, signal);
        }
      } catch {
        /* reconnect below */
      }
      onState?.(false);
      if (signal.aborted) return;
      await new Promise((r) => setTimeout(r, delay));
      delay = Math.min(delay * 2, 15_000);
    }
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export async function readSse(body: ReadableStream<Uint8Array>, onEvent: (name: string, data: unknown) => void, signal: AbortSignal) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  const abort = () => reader.cancel().catch(() => {});
  signal.addEventListener("abort", abort, { once: true });
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = buf.indexOf("\n\n")) >= 0) {
        const block = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        let name = "message";
        const data: string[] = [];
        for (const line of block.split("\n")) {
          if (line.startsWith("event:")) name = line.slice(6).trim();
          else if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
        }
        if (data.length) {
          const parsed = safeJson(data.join("\n"));
          if (parsed !== undefined) onEvent(name, parsed);
        }
      }
    }
  } catch {
    /* aborted or dropped */
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

/**
 * Explains a failed connection. The browser reports a CORS refusal (or an extension blocking
 * the request) the same way as a server that is down, so probe the public health endpoint
 * without CORS: an opaque answer means the server is running and the request was blocked.
 */
export async function explainUnreachable(serverUrl: string, origin: string, probe: typeof fetch = fetch): Promise<string> {
  try {
    await probe(serverUrl.replace(/\/+$/, "") + "/api/health", { mode: "no-cors", signal: AbortSignal.timeout(3000) });
  } catch {
    return "Cannot reach the NULL server. Is it running?";
  }
  return `The server is running, but the browser blocked the request. Either the server doesn't accept this page's address (${origin}: restart it with NULL_ALLOWED_ORIGINS including it), or a browser extension, privacy setting or antivirus is blocking requests to 127.0.0.1. Press F12 and check the Console for the reason.`;
}
