import type { FastifyInstance } from "fastify";
import path from "node:path";
import { mkdirSync } from "node:fs";
import { z } from "zod";
import { recommendLocalModels } from "@null/ai";
import { NULL_VERSION, NullError, PermissionSettings, Preferences, type ServerInfo } from "@null/shared";
import type { NullContext } from "../context.ts";
import { openSse, parse } from "../http.ts";

export function systemRoutes(app: FastifyInstance, ctx: NullContext) {
  app.get("/api/health", async () => ({ ok: true, name: "NULL", version: NULL_VERSION }));

  app.get("/api/info", async (): Promise<ServerInfo> => ({
    name: "NULL",
    version: NULL_VERSION,
    mode: ctx.config.mode,
    halted: ctx.actions.isHalted,
    dataDir: ctx.config.dataDir,
    capabilities: { computerControl: true, git: true, scripts: ctx.permissionSettings().approvedScripts.length > 0 },
  }));

  app.get("/api/system/stats", async () => ctx.monitor.stats());

  app.post("/api/system/emergency-stop", async () => {
    const r = ctx.actions.emergencyStop("Emergency stop activated by user.");
    return { halted: true, ...r };
  });
  app.post("/api/system/resume", async () => {
    ctx.actions.resume();
    return { halted: false };
  });

  app.get("/api/settings/preferences", async () => ctx.preferences());
  app.put("/api/settings/preferences", async (req) => {
    const p = parse(Preferences, req.body);
    ctx.setPreferences(p);
    return ctx.preferences();
  });
  app.get("/api/settings/permissions", async () => ctx.permissionSettings());
  app.put("/api/settings/permissions", async (req) => {
    const p = parse(PermissionSettings, req.body);
    for (const r of p.allowedRoots) if (!path.isAbsolute(r)) throw new NullError("invalid_request", `Folder must be an absolute path: ${r}`, 422);
    ctx.setPermissions(p);
    ctx.bus.emit("audit", { id: crypto.randomUUID(), at: new Date().toISOString(), kind: "permissions.updated", actor: "user", summary: `Permissions updated: ${p.allowedRoots.length} folders, git writes ${p.gitWritesEnabled ? "on" : "off"}, elevated ${p.elevatedEnabled ? "on" : "off"}` });
    return ctx.permissionSettings();
  });

  app.get("/api/audit", async (req) => {
    const q = parse(z.object({ limit: z.coerce.number().int().min(1).max(1000).default(100), before: z.string().optional() }), req.query);
    return ctx.store.listAudit({ limit: q.limit, ...(q.before ? { before: q.before } : {}) });
  });
  app.get("/api/logs", async () => ctx.log.recent(300));

  app.post("/api/backup", async () => {
    const dir = path.join(ctx.config.dataDir, "backups");
    mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `null-${new Date().toISOString().replace(/[:.]/g, "-")}.db`);
    ctx.store.backup(file);
    return { file };
  });

  app.get("/api/models/recommendations", async () => {
    const stats = await ctx.monitor.stats();
    return recommendLocalModels(stats.memory.totalBytes);
  });

  /** What stays local and what leaves the machine, computed from live configuration. */
  app.get("/api/privacy", async () => {
    const providers = ctx.providerConfigs();
    const memories = await ctx.store.memory.list({ limit: 100_000 });
    return {
      dataDir: ctx.config.dataDir,
      localProviders: providers.filter((p) => p.local).map((p) => ({ id: p.id, name: p.name, baseUrl: p.baseUrl, enabled: p.enabled })),
      cloudProviders: providers.filter((p) => !p.local).map((p) => ({ id: p.id, name: p.name, baseUrl: p.baseUrl, enabled: p.enabled })),
      routingMode: ctx.preferences().routingMode,
      memory: { local: memories.filter((m) => m.scope === "local").length, cloud: memories.filter((m) => m.scope === "cloud").length },
      storedSecrets: ctx.store.listSecretNames().length,
      cloudSync: false,
      telemetry: false,
    };
  });

  /** Live event stream (actions, workflows, audit, halt state) for the UI. */
  app.get("/api/events", async (req, reply) => {
    const sse = openSse(req, reply, req.headers.origin);
    const offs = [
      ctx.bus.on("action.updated", (a) => sse.send(a, "action")),
      ctx.bus.on("workflow.updated", (r) => sse.send(r, "workflow")),
      ctx.bus.on("audit", (a) => sse.send(a, "audit")),
      ctx.bus.on("halted", (h) => sse.send(h, "halted")),
      ctx.bus.on("resumed", (h) => sse.send(h, "resumed")),
    ];
    sse.send({ halted: ctx.actions.isHalted }, "hello");
    sse.onClose(() => offs.forEach((off) => off()));
  });
}
