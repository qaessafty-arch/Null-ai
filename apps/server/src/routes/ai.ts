import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { ChatRequest, NullError, ProviderInput, errorMessage, type ChatStreamEvent } from "@null/shared";
import type { NullContext } from "../context.ts";
import { runChat } from "../chat.ts";
import { openSse, parse } from "../http.ts";

export function aiRoutes(app: FastifyInstance, ctx: NullContext) {
  app.get("/api/providers", async () => {
    const health = ctx.router.health();
    const speed = ctx.router.speedStats();
    return ctx.providerConfigs().map((c) => ({
      ...c,
      health: health.find((h) => h.providerId === c.id) ?? null,
      limits: ctx.router.get(c.id)?.limits?.() ?? null,
      speed: speed.filter((s) => s.providerId === c.id),
    }));
  });

  app.post("/api/providers/refresh", async () => ctx.router.refreshHealth());

  app.post("/api/providers", async (req) => {
    const p = parse(ProviderInput, req.body);
    const list = ctx.providerConfigs().map(({ hasApiKey: _k, ...rest }) => rest);
    if (list.some((x) => x.id === p.id)) throw new NullError("exists", "A provider with that id already exists.", 409);
    ctx.saveProviders([...list, p]);
    return ctx.providerConfigs().find((x) => x.id === p.id);
  });

  app.put("/api/providers/:id", async (req) => {
    const { id } = req.params as { id: string };
    const p = parse(ProviderInput, { ...(req.body as object), id });
    const list = ctx.providerConfigs().map(({ hasApiKey: _k, ...rest }) => rest);
    if (!list.some((x) => x.id === id)) throw new NullError("not_found", "Provider not found.", 404);
    ctx.saveProviders(list.map((x) => (x.id === id ? p : x)));
    return ctx.providerConfigs().find((x) => x.id === id);
  });

  app.delete("/api/providers/:id", async (req) => {
    const { id } = req.params as { id: string };
    ctx.saveProviders(ctx.providerConfigs().filter((x) => x.id !== id).map(({ hasApiKey: _k, ...rest }) => rest));
    ctx.vault.delete(`provider:${id}`);
    return { ok: true };
  });

  /** Keys go in, never come out: there is no endpoint that returns a stored key. */
  app.put("/api/providers/:id/key", async (req) => {
    const { id } = req.params as { id: string };
    const { apiKey } = parse(z.object({ apiKey: z.string().min(8).max(500) }), req.body);
    if (!ctx.providerConfigs().some((p) => p.id === id)) throw new NullError("not_found", "Provider not found.", 404);
    ctx.vault.set(`provider:${id}`, apiKey.trim());
    ctx.reloadProviders();
    ctx.bus.emit("audit", { id: crypto.randomUUID(), at: new Date().toISOString(), kind: "credential.set", actor: "user", summary: `API key stored for provider ${id}` });
    return { ok: true, hasApiKey: true };
  });
  app.delete("/api/providers/:id/key", async (req) => {
    const { id } = req.params as { id: string };
    ctx.vault.delete(`provider:${id}`);
    ctx.reloadProviders();
    return { ok: true, hasApiKey: false };
  });

  app.get("/api/usage", async () => ctx.store.listUsage(30));

  app.post("/api/chat", async (req, reply) => {
    if (ctx.actions.isHalted) throw new NullError("halted", "NULL is in emergency stop. Resume from the System page.", 423);
    const body = parse(ChatRequest, req.body);
    const sse = openSse(req, reply, req.headers.origin);
    const controller = new AbortController();
    sse.signal.addEventListener("abort", () => controller.abort());
    ctx.chatControllers.add(controller);
    try {
      await runChat(ctx, body, (e: ChatStreamEvent) => sse.send(e), controller.signal);
    } catch (err) {
      sse.send({ type: "error", code: err instanceof NullError ? err.code : "error", message: errorMessage(err) } satisfies ChatStreamEvent);
    } finally {
      ctx.chatControllers.delete(controller);
      sse.close();
    }
  });
}
