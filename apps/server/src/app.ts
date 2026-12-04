import Fastify, { type FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import rateLimit from "@fastify/rate-limit";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { NullError, errorMessage } from "@null/shared";
import type { ServerConfig } from "./config.ts";
import { NullContext } from "./context.ts";
import { safeEqual } from "./vault.ts";
import { registerRoutes } from "./routes/index.ts";

export interface BuildOptions {
  dbPath?: string;
  fetch?: typeof fetch;
  context?: NullContext;
  logger?: boolean;
}

export async function buildApp(config: ServerConfig, opts: BuildOptions = {}): Promise<{ app: FastifyInstance; ctx: NullContext }> {
  const ctx = opts.context ?? new NullContext(config, { ...(opts.dbPath ? { dbPath: opts.dbPath } : {}), ...(opts.fetch ? { fetch: opts.fetch } : {}) });
  const app = Fastify({ logger: opts.logger ?? false, bodyLimit: 2_000_000, trustProxy: false });

  await app.register(cors, {
    origin: (origin, cb) => cb(null, !origin || config.allowedOrigins.includes(origin)),
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
    allowedHeaders: ["authorization", "content-type"],
    maxAge: 600,
  });
  // Limits API calls (slows token guessing). Static files of the web app are not limited:
  // one page load fetches many assets, and a 429 on a JS chunk breaks the whole page.
  await app.register(rateLimit, { max: config.rateLimitPerMinute, timeWindow: "1 minute", allowList: (req) => !req.url.startsWith("/api/") });

  app.addHook("onSend", async (req, reply) => {
    reply.header("x-content-type-options", "nosniff");
    reply.header("referrer-policy", "no-referrer");
    reply.header("x-frame-options", "DENY");
    // /api/health is public and lets the web app tell "server down" from "origin refused".
    reply.header("cross-origin-resource-policy", req.url === "/api/health" ? "cross-origin" : "same-site");
  });

  // Authentication: bearer token on every API route except health.
  // The token lives in a header (never a cookie), so cross-site requests cannot carry it: no CSRF surface.
  app.addHook("onRequest", async (req) => {
    if (!req.url.startsWith("/api/") || req.url === "/api/health") return;
    const origin = req.headers.origin;
    if (origin && !config.allowedOrigins.includes(origin)) throw new NullError("forbidden_origin", "Origin not allowed.", 403);
    const header = req.headers.authorization ?? "";
    const token = header.startsWith("Bearer ") ? header.slice(7) : "";
    if (!token || !safeEqual(token, ctx.apiToken)) throw new NullError("unauthorized", "Missing or invalid API token.", 401);
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof NullError) return reply.status(err.status).send({ error: { code: err.code, message: err.message } });
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status < 500) return reply.status(status).send({ error: { code: (err as { code?: string }).code ?? "bad_request", message: errorMessage(err) } });
    ctx.log.error("Unhandled server error", { url: req.url, error: errorMessage(err) });
    return reply.status(500).send({ error: { code: "internal", message: "Internal error. See the Activity log for details." } });
  });

  registerRoutes(app, ctx);

  if (config.staticDir && existsSync(config.staticDir)) registerStatic(app, config.staticDir);

  app.addHook("onClose", async () => ctx.close());
  return { app, ctx };
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

/** Minimal static file server for the built web app (single-process installs). */
function registerStatic(app: FastifyInstance, dir: string) {
  const root = path.resolve(dir);
  app.get("/*", async (req, reply) => {
    const rel = decodeURIComponent((req.params as { "*": string })["*"] || "index.html");
    let file = path.resolve(root, rel);
    if (!file.startsWith(root + path.sep) && file !== root) return reply.status(404).send();
    if (!existsSync(file) || statSync(file).isDirectory()) file = path.join(root, "index.html");
    reply.header("content-type", MIME[path.extname(file)] ?? "application/octet-stream");
    if (file.includes(`${path.sep}assets${path.sep}`)) reply.header("cache-control", "public, max-age=31536000, immutable");
    return reply.send(readFileSync(file));
  });
}
