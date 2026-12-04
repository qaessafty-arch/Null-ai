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
  const port = Number(env.NULL_PORT ?? 4317);
  return {
    host: env.NULL_HOST ?? "127.0.0.1",
    port: Number.isInteger(port) && port > 0 && port < 65536 ? port : 4317,
    dataDir: path.resolve(env.NULL_DATA_DIR ?? path.join(homedir(), ".null")),
    allowedOrigins: (env.NULL_ALLOWED_ORIGINS ?? "http://localhost:5173,http://127.0.0.1:5173,tauri://localhost,http://tauri.localhost")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    ...(env.NULL_API_TOKEN ? { apiToken: env.NULL_API_TOKEN } : {}),
    ...(env.NULL_MASTER_KEY ? { masterKey: env.NULL_MASTER_KEY } : {}),
    mode: env.NULL_MODE === "desktop" ? "desktop" : "server",
    ollamaUrl: env.OLLAMA_URL ?? "http://127.0.0.1:11434",
    rateLimitPerMinute: Number(env.NULL_RATE_LIMIT ?? 300),
    ...(env.NULL_STATIC_DIR ? { staticDir: path.resolve(env.NULL_STATIC_DIR) } : {}),
  };
}
