/** Small runtime-agnostic helpers shared by every NULL package. */

export function newId(prefix = ""): string {
  const raw = globalThis.crypto.randomUUID().replace(/-/g, "");
  return prefix ? `${prefix}_${raw.slice(0, 24)}` : raw;
}

export function nowIso(): string {
  return new Date().toISOString();
}

/** Error with a stable machine-readable code. Messages are safe to show users. */
export class NullError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status = 400,
  ) {
    super(message);
    this.name = "NullError";
  }
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  return typeof err === "string" ? err : "Unknown error";
}

/**
 * Patterns for secrets that must never be persisted into conversational memory
 * or written to logs. Conservative by design: false positives are cheap
 * (user rephrases), false negatives leak credentials.
 */
const SECRET_PATTERNS: Array<[string, RegExp]> = [
  ["openai-key", /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}/],
  ["github-token", /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}/],
  ["aws-access-key", /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ["google-api-key", /\bAIza[0-9A-Za-z_-]{35}\b/],
  ["slack-token", /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
  ["private-key", /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/],
  ["jwt", /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
  ["password-assignment", /\b(?:password|passwd|pwd|secret|api[_-]?key|token)\s*[:=]\s*\S{6,}/i],
];

export function detectSecrets(text: string): string[] {
  const found: string[] = [];
  for (const [name, re] of SECRET_PATTERNS) if (re.test(text)) found.push(name);
  return found;
}

export function redactSecrets(text: string): string {
  let out = text;
  for (const [name, re] of SECRET_PATTERNS) {
    out = out.replace(new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g"), `[redacted:${name}]`);
  }
  return out;
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? new Error("aborted"));
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(signal?.reason ?? new Error("aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Read a dot path ("a.b.0.c") from an unknown value. */
export function getPath(value: unknown, path: string): unknown {
  if (!path) return value;
  let cur: unknown = value;
  for (const key of path.split(".")) {
    if (cur === null || cur === undefined || typeof cur !== "object") return undefined;
    if (key === "__proto__" || key === "constructor" || key === "prototype") return undefined;
    cur = (cur as Record<string, unknown>)[key];
  }
  return cur;
}
