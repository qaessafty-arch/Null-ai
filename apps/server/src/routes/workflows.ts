import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { executionPlan, validateWorkflow } from "@null/automation";
import { NullError, WorkflowInput } from "@null/shared";
import type { NullContext } from "../context.ts";
import { parse } from "../http.ts";

export function workflowRoutes(app: FastifyInstance, ctx: NullContext) {
  const reschedule = () => ctx.workflows.schedule(ctx.store.listWorkflows());
  const validated = (body: unknown) => {
    const input = parse(WorkflowInput, body);
    const errors = validateWorkflow(input, ctx.registry);
    if (errors.length) throw new NullError("invalid_workflow", errors.join(" "), 422);
    return input;
  };

  app.get("/api/workflows", async () => ctx.store.listWorkflows());
  app.post("/api/workflows", async (req) => {
    const wf = ctx.store.createWorkflow(validated(req.body));
    reschedule();
    return wf;
  });
  app.put("/api/workflows/:id", async (req) => {
    const wf = ctx.store.updateWorkflow((req.params as { id: string }).id, validated(req.body));
    reschedule();
    return wf;
  });
  app.delete("/api/workflows/:id", async (req) => {
    ctx.store.deleteWorkflow((req.params as { id: string }).id);
    reschedule();
    return { ok: true };
  });
  app.post("/api/workflows/plan", async (req) => executionPlan(parse(WorkflowInput, req.body), ctx.registry, ctx.permissions));
  app.get("/api/workflows/:id/plan", async (req) => {
    const wf = ctx.store.getWorkflow((req.params as { id: string }).id);
    if (!wf) throw new NullError("not_found", "Workflow not found.", 404);
    return executionPlan(wf, ctx.registry, ctx.permissions);
  });
  /** Fires an event trigger (e.g. from a git hook or script). Runs still go through approvals. */
  app.post("/api/workflow-events", async (req) => {
    const { event } = parse(z.object({ event: z.string().min(1).max(80) }), req.body);
    if (ctx.actions.isHalted) throw new NullError("halted", "Emergency stop is active.", 423);
    const runs = ctx.workflows.emitEvent(event, ctx.store.listWorkflows());
    ctx.log.info("Workflow event fired", { event, runs: runs.length });
    return { event, runs };
  });
  app.post("/api/workflows/:id/run", async (req) => {
    const wf = ctx.store.getWorkflow((req.params as { id: string }).id);
    if (!wf) throw new NullError("not_found", "Workflow not found.", 404);
    const { run, done } = ctx.workflows.start(wf, "manual");
    done.catch((err) => ctx.log.error("Workflow run crashed", { runId: run.id, error: String(err) }));
    return run;
  });

  app.get("/api/workflow-runs", async (req) => {
    const q = parse(z.object({ workflowId: z.string().optional() }), req.query);
    const active = ctx.workflows.runs().filter((r) => !q.workflowId || r.workflowId === q.workflowId);
    const stored = ctx.store.listRuns(q.workflowId).filter((r) => !active.some((a) => a.id === r.id));
    return [...active, ...stored];
  });
  app.post("/api/workflow-runs/:id/cancel", async (req) => {
    ctx.workflows.cancel((req.params as { id: string }).id);
    return { ok: true };
  });
  app.post("/api/workflow-runs/:id/gates/:stepId", async (req) => {
    const { id, stepId } = req.params as { id: string; stepId: string };
    const { approved } = parse(z.object({ approved: z.boolean() }), req.body);
    ctx.workflows.decideGate(id, stepId, approved);
    return { ok: true };
  });
}
