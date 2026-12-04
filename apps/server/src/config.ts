import { homedir } from "node:os";
import path from "node:path";

export interface ServerConfig {
  host: string;
  port: number;
  dataDir: string;
  /** Exact origins allowed to call the API from a browser. */
  allowedOrigins: string[];
  apiToken?: string;
  masterKey?: string;
  mode: "server" | "desktop";
  ollamaUrl: string;
  rateLimitPerMinute: number;
  /** Serve the built web app from this directory (desktop / single-process installs). */
  staticDir?: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const rawPort = Number(env.NULL_PORT ?? 4317);
  const port = Number.isInteger(rawPort) && rawPort > 0 && rawPort < 65536 ? rawPort : 4317;
  const host = env.NULL_HOST ?? "127.0.0.1";
  const origins = (env.NULL_ALLOWED_ORIGINS ?? "http://localhost:5173,http://127.0.0.1:5173,tauri://localhost,http://tauri.localhost")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  // When the server serves the web app itself, the page's own origin must be allowed:
  // browsers send Origin on same-origin POSTs (chat, approvals).
  if (env.NULL_STATIC_DIR) {
    const self = [`http://${host.includes(":") ? `[${host}]` : host}:${port}`];
    if (host === "127.0.0.1" || host === "localhost") self.push(`http://127.0.0.1:${port}`, `http://localhost:${port}`);
    for (const o of self) if (!origins.includes(o)) origins.push(o);
  }
  const rate = Number(env.NULL_RATE_LIMIT ?? 600);
  return {
    host,
    port,
    dataDir: path.resolve(env.NULL_DATA_DIR ?? path.join(homedir(), ".null")),
    allowedOrigins: origins,
    ...(env.NULL_API_TOKEN ? { apiToken: env.NULL_API_TOKEN } : {}),
    ...(env.NULL_MASTER_KEY ? { masterKey: env.NULL_MASTER_KEY } : {}),
    mode: env.NULL_MODE === "desktop" ? "desktop" : "server",
    ollamaUrl: env.OLLAMA_URL ?? "http://127.0.0.1:11434",
    rateLimitPerMinute: Number.isInteger(rate) && rate > 0 ? rate : 600,
    ...(env.NULL_STATIC_DIR ? { staticDir: path.resolve(env.NULL_STATIC_DIR) } : {}),
  };
}
