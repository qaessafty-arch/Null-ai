import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { ActionStatus, ApproveActionRequest, NullError } from "@null/shared";
import type { NullContext } from "../context.ts";
import { parse } from "../http.ts";

export function actionRoutes(app: FastifyInstance, ctx: NullContext) {
  app.get("/api/tools", async () => ctx.registry.describe());

  app.get("/api/actions", async (req) => {
    const q = parse(z.object({ status: ActionStatus.optional(), conversationId: z.string().optional() }), req.query);
    return ctx.actions.list({ ...(q.status ? { status: q.status } : {}), ...(q.conversationId ? { conversationId: q.conversationId } : {}) });
  });

  /** A user-initiated action (e.g. from the Files page). Reads in scope run right away. */
  app.post("/api/actions", async (req) => {
    const b = parse(z.object({ toolId: z.string(), input: z.unknown(), execute: z.boolean().default(true) }), req.body);
    const a = await ctx.actions.propose({ toolId: b.toolId, input: b.input ?? {}, requestedBy: "user" });
    if (a.status === "approved" && b.execute) return ctx.actions.execute(a.id);
    return a;
  });

  app.post("/api/actions/:id/approve", async (req) => {
    const { id } = req.params as { id: string };
    const b = parse(ApproveActionRequest, req.body ?? {});
    return ctx.actions.approve(id, b.confirmationPhrase ? { confirmationPhrase: b.confirmationPhrase } : {});
  });
  app.post("/api/actions/:id/deny", async (req) => ctx.actions.deny((req.params as { id: string }).id));
  app.post("/api/actions/:id/execute", async (req) => {
    const { id } = req.params as { id: string };
    const a = ctx.actions.get(id);
    if (a?.requestedBy === "workflow") throw new NullError("forbidden", "Workflow actions are executed by their workflow.", 403);
    return ctx.actions.execute(id);
  });
  app.post("/api/actions/:id/cancel", async (req) => ctx.actions.cancel((req.params as { id: string }).id));
}
