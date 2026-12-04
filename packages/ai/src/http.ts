import { sleep } from "@null/shared";
import { ProviderError } from "./types.ts";

export function combineSignals(timeoutMs: number, signal?: AbortSignal): AbortSignal {
  const t = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, t]) : t;
}

/** fetch wrapper that maps every failure to a typed ProviderError. */
export async function request(
  f: typeof fetch,
  url: string,
  init: RequestInit & { timeoutMs: number; signal?: AbortSignal },
): Promise<Response> {
  const { timeoutMs, signal, ...rest } = init;
  const combined = combineSignals(timeoutMs, signal);
  let res: Response;
  try {
    res = await f(url, { ...rest, signal: combined });
  } catch (err) {
    throw mapFetchError(err, signal, timeoutMs);
  }
  if (res.ok) return res;
  const body = await res.text().catch(() => "");
  const detail = extractError(body) ?? res.statusText;
  if (res.status === 401 || res.status === 403) throw new ProviderError("unauthorized", `Authentication failed (${res.status}): ${detail}`, res.status);
  if (res.status === 404 && /model/i.test(detail)) throw new ProviderError("model_not_found", detail, 404);
  throw new ProviderError("http", `HTTP ${res.status}: ${detail}`, res.status);
}

export function mapFetchError(err: unknown, userSignal: AbortSignal | undefined, timeoutMs: number): ProviderError {
  if (err instanceof ProviderError) return err;
  if (userSignal?.aborted) return new ProviderError("aborted", "Request was cancelled.");
  const name = (err as { name?: string })?.name;
  if (name === "TimeoutError" || name === "AbortError") return new ProviderError("timeout", `No response within ${timeoutMs} ms.`);
  const cause = (err as { cause?: { code?: string } })?.cause?.code;
  return new ProviderError("connection", `Cannot reach provider${cause ? ` (${cause})` : ""}.`);
}

function extractError(body: string): string | undefined {
  try {
    const j = JSON.parse(body) as { error?: string | { message?: string } };
    if (typeof j.error === "string") return j.error;
    if (j.error?.message) return j.error.message;
  } catch {
    /* not json */
  }
  return body ? body.slice(0, 300) : undefined;
}

export async function withRetry<T>(fn: () => Promise<T>, retries: number, signal?: AbortSignal): Promise<T> {
  let attempt = 0;
  for (;;) {
    try {
      return await fn();
    } catch (err) {
      if (!(err instanceof ProviderError) || !err.retryable || attempt >= retries || signal?.aborted) throw err;
      attempt++;
      await sleep(Math.min(250 * 2 ** (attempt - 1), 4000), signal);
    }
  }
}

/** Split a byte stream into lines, tolerating chunk boundaries anywhere. */
export async function* readLines(body: ReadableStream<Uint8Array>, signal?: AbortSignal): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  try {
    for (;;) {
      if (signal?.aborted) throw new ProviderError("aborted", "Request was cancelled.");
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await reader.read();
      } catch (err) {
        throw mapFetchError(err, signal, 0);
      }
      if (chunk.done) break;
      buf += decoder.decode(chunk.value, { stream: true });
      let idx: number;
      while ((idx = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, idx).replace(/\r$/, "");
        buf = buf.slice(idx + 1);
        if (line) yield line;
      }
    }
    buf += decoder.decode();
    if (buf.trim()) yield buf.trim();
  } finally {
    reader.releaseLock();
    await body.cancel().catch(() => {});
  }
}
