import type { ActionEngine, EventBus, Logger, NullEvents, PermissionManager, ToolRegistry } from "@null/core";
import type { ActionRequest, Condition, RiskLevel, StepRun, Workflow, WorkflowInput, WorkflowRun, WorkflowStep } from "@null/shared";
import { NullError, errorMessage, getPath, newId, nowIso, sleep } from "@null/shared";

export interface PlanStep {
  stepId: string;
  name: string;
  type: WorkflowStep["type"];
  toolId?: string;
  summary: string;
  risk?: RiskLevel;
  /** What the permission system will do when this step runs. */
  permission: "auto" | "approval" | "typed-confirmation" | "denied" | "user-gate" | "none";
  reason?: string;
  conditional: boolean;
}

/** Static validation: unknown tools, bad inputs, duplicate ids, conditions pointing forward. */
export function validateWorkflow(wf: WorkflowInput, registry: ToolRegistry): string[] {
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const step of wf.steps) {
    if (seen.has(step.id)) errors.push(`Duplicate step id "${step.id}".`);
    if (step.when && !seen.has(step.when.stepId)) errors.push(`Step "${step.id}" has a condition on "${step.when.stepId}", which must be an earlier step.`);
    if (step.type === "tool") {
      const tool = registry.get(step.toolId);
      if (!tool) errors.push(`Step "${step.id}" uses unknown tool "${step.toolId}".`);
      else {
        const parsed = tool.input.safeParse(step.input);
        if (!parsed.success) errors.push(`Step "${step.id}": ${parsed.error.issues.map((i) => `${i.path.join(".") || "input"} ${i.message}`).join("; ")}`);
      }
    }
    seen.add(step.id);
  }
  return errors;
}

/** The execution plan shown to the user before a workflow is enabled or run. */
export async function executionPlan(wf: WorkflowInput, registry: ToolRegistry, permissions: PermissionManager): Promise<PlanStep[]> {
  const plan: PlanStep[] = [];
  for (const step of wf.steps) {
    const base = { stepId: step.id, name: step.name, type: step.type, conditional: !!step.when };
    if (step.type === "approval") plan.push({ ...base, summary: step.message, permission: "user-gate" });
    else if (step.type === "delay") plan.push({ ...base, summary: `Wait ${step.ms} ms`, permission: "none" });
    else {
      const tool = registry.get(step.toolId);
      const parsed = tool?.input.safeParse(step.input);
      if (!tool || !parsed?.success) {
        plan.push({ ...base, toolId: step.toolId, summary: "Invalid step", permission: "denied", reason: "Unknown tool or invalid input." });
        continue;
      }
      const d = await permissions.evaluate(tool, parsed.data, "workflow");
      plan.push({
        ...base,
        toolId: tool.id,
        summary: tool.summarize(parsed.data),
        risk: d.risk,
        permission: d.decision === "deny" ? "denied" : d.decision === "allow" ? "auto" : d.typedConfirmation ? "typed-confirmation" : "approval",
        reason: d.reason,
      });
    }
  }
  return plan;
}

export function evaluateCondition(c: Condition, results: Map<string, StepRun>): boolean {
  const r = results.get(c.stepId);
  if (!r) return false;
  if (c.op === "succeeded") return r.status === "succeeded";
  if (c.op === "failed") return r.status === "failed";
  const v = getPath(r.output, c.path);
  switch (c.op) {
    case "eq":
      return v === c.value;
    case "neq":
      return v !== c.value;
    case "truthy":
      return !!v;
    case "falsy":
      return !v;
    case "exists":
      return v !== undefined && v !== null;
  }
}

interface ActiveRun {
  run: WorkflowRun;
  controller: AbortController;
  gates: Map<string, (approved: boolean) => void>;
}

/**
 * Runs workflows step by step through the ActionEngine — workflows get no
 * extra privileges: every tool step is a normal proposal with requestedBy="workflow".
 */
export class WorkflowEngine {
  private active = new Map<string, ActiveRun>();
  private timers = new Map<string, ReturnType<typeof setInterval>>();

  constructor(
    private readonly deps: {
      actions: ActionEngine;
      registry: ToolRegistry;
      bus: EventBus<NullEvents>;
      log: Logger;
      onRunUpdate?: (run: WorkflowRun) => void;
      /** How long to wait for a user to approve a step before failing it. */
      approvalTimeoutMs?: number;
    },
  ) {
    deps.bus.on("halted", () => {
      for (const id of [...this.active.keys()]) this.cancel(id, "Emergency stop");
    });
  }

  runs(): WorkflowRun[] {
    return [...this.active.values()].map((a) => a.run);
  }

  getRun(id: string): WorkflowRun | undefined {
    return this.active.get(id)?.run;
  }

  /** Start a run. Resolves when the run has been created; use `wait` for completion. */
  start(wf: Workflow, trigger = "manual"): { run: WorkflowRun; done: Promise<WorkflowRun> } {
    if (this.deps.actions.isHalted) throw new NullError("halted", "Emergency stop is active.", 423);
    const errors = validateWorkflow(wf, this.deps.registry);
    if (errors.length) throw new NullError("invalid_workflow", errors.join(" "), 422);
    const run: WorkflowRun = {
      id: newId("run"),
      workflowId: wf.id,
      status: "running",
      trigger,
      startedAt: nowIso(),
      steps: wf.steps.map((s) => ({ stepId: s.id, status: "pending", attempts: 0 })),
    };
    const entry: ActiveRun = { run, controller: new AbortController(), gates: new Map() };
    this.active.set(run.id, entry);
    this.emit(entry);
    const done = this.execute(wf, entry).finally(() => this.active.delete(run.id));
    return { run, done };
  }

  /** Resolve a manual approval gate (approval step). */
  decideGate(runId: string, stepId: string, approved: boolean) {
    const entry = this.active.get(runId);
    const gate = entry?.gates.get(stepId);
    if (!gate) throw new NullError("not_found", "No approval is waiting for that step.", 404);
    gate(approved);
  }

  cancel(runId: string, reason = "Cancelled by user") {
    const entry = this.active.get(runId);
    if (!entry) throw new NullError("not_found", "Run is not active.", 404);
    entry.controller.abort(new NullError("cancelled", reason));
  }

  /** (Re)schedule interval triggers. Call when workflows change. */
  schedule(workflows: Workflow[]) {
    for (const t of this.timers.values()) clearInterval(t);
    this.timers.clear();
    for (const wf of workflows) {
      if (!wf.enabled || wf.trigger.type !== "interval") continue;
      const t = setInterval(() => {
        if ([...this.active.values()].some((a) => a.run.workflowId === wf.id)) return; // no overlapping runs
        try {
          this.start(wf, `interval:${wf.trigger.type === "interval" ? wf.trigger.minutes : 0}m`).done.catch(() => {});
        } catch (err) {
          this.deps.log.warn("Scheduled workflow did not start", { workflowId: wf.id, error: errorMessage(err) });
        }
      }, wf.trigger.minutes * 60_000);
      t.unref?.();
      this.timers.set(wf.id, t);
    }
  }

  /** Fire event-triggered workflows. */
  emitEvent(event: string, workflows: Workflow[]): WorkflowRun[] {
    return workflows
      .filter((wf) => wf.enabled && wf.trigger.type === "event" && wf.trigger.event === event)
      .map((wf) => {
        const { run, done } = this.start(wf, `event:${event}`);
        done.catch(() => {});
        return run;
      });
  }

  stop() {
    for (const t of this.timers.values()) clearInterval(t);
    this.timers.clear();
  }

  private async execute(wf: Workflow, entry: ActiveRun): Promise<WorkflowRun> {
    const results = new Map<string, StepRun>();
    const signal = entry.controller.signal;
    let failed = false;
    try {
      for (let i = 0; i < wf.steps.length; i++) {
        const step = wf.steps[i]!;
        if (signal.aborted) throw signal.reason;
        if (step.when && !evaluateCondition(step.when, results)) {
          this.patchStep(entry, i, { status: "skipped" });
          results.set(step.id, entry.run.steps[i]!);
          continue;
        }
        this.patchStep(entry, i, { status: "running", startedAt: nowIso() });
        try {
          if (step.type === "delay") {
            await sleep(step.ms, signal);
            this.patchStep(entry, i, { status: "succeeded", attempts: 1, finishedAt: nowIso() });
          } else if (step.type === "approval") {
            const ok = await this.waitGate(entry, i, step.id);
            if (!ok) throw new NullError("rejected", "Approval gate rejected by user.");
            this.patchStep(entry, i, { status: "succeeded", attempts: 1, finishedAt: nowIso() });
          } else {
            const out = await this.runTool(wf, step, entry, i);
            this.patchStep(entry, i, { status: "succeeded", output: out, finishedAt: nowIso() });
          }
        } catch (err) {
          if (signal.aborted) throw signal.reason;
          this.patchStep(entry, i, { status: "failed", error: errorMessage(err), finishedAt: nowIso() });
          if (step.type === "tool" && step.onError === "continue") {
            results.set(step.id, entry.run.steps[i]!);
            continue;
          }
          failed = true;
          break;
        }
        results.set(step.id, entry.run.steps[i]!);
      }
      entry.run = { ...entry.run, status: failed ? "failed" : "succeeded", finishedAt: nowIso() };
    } catch (err) {
      entry.run = {
        ...entry.run,
        status: "cancelled",
        finishedAt: nowIso(),
        steps: entry.run.steps.map((s) => (s.status === "pending" || s.status === "running" || s.status === "awaiting_approval" ? { ...s, status: "cancelled", error: errorMessage(err) } : s)),
      };
    }
    this.emit(entry);
    return entry.run;
  }

  private async runTool(wf: Workflow, step: Extract<WorkflowStep, { type: "tool" }>, entry: ActiveRun, index: number): Promise<unknown> {
    const signal = entry.controller.signal;
    let action = await this.deps.actions.propose({ toolId: step.toolId, input: step.input, requestedBy: "workflow", workflowRunId: entry.run.id, reason: `Workflow "${wf.name}" step "${step.name}"` });
    this.patchStep(entry, index, { actionId: action.id });
    if (action.status === "denied") throw new NullError("denied", action.reason);
    if (action.status === "pending") {
      this.patchStep(entry, index, { status: "awaiting_approval" });
      action = await this.waitForDecision(action.id, signal);
      if (action.status !== "approved") throw new NullError("denied", `Step was ${action.status}.`);
      this.patchStep(entry, index, { status: "running" });
    }
    const attempts = step.retry?.attempts ?? 1;
    const onAbort = () => this.deps.actions.cancel(action.id, "Workflow cancelled");
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      for (let attempt = 1; ; attempt++) {
        const res = await this.deps.actions.execute(action.id, { retry: attempt > 1 });
        this.patchStep(entry, index, { attempts: attempt });
        if (res.status === "succeeded") return res.result;
        if (res.status === "cancelled" || signal.aborted) throw signal.reason ?? new NullError("cancelled", "Cancelled");
        if (attempt >= attempts) throw new NullError("step_failed", res.error ?? `Step ${res.status}`);
        await sleep((step.retry?.backoffMs ?? 1000) * 2 ** (attempt - 1), signal);
      }
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  }

  private waitForDecision(actionId: string, signal: AbortSignal): Promise<ActionRequest> {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        cleanup();
        this.deps.actions.cancel(actionId, "Approval timed out");
        reject(new NullError("approval_timeout", "Nobody approved this step in time."));
      }, this.deps.approvalTimeoutMs ?? 24 * 3_600_000);
      const off = this.deps.bus.on("action.updated", (a) => {
        if (a.id !== actionId || a.status === "pending") return;
        cleanup();
        resolve(a);
      });
      const onAbort = () => {
        cleanup();
        this.deps.actions.cancel(actionId, "Workflow cancelled");
        reject(signal.reason);
      };
      const cleanup = () => {
        clearTimeout(timeout);
        off();
        signal.removeEventListener("abort", onAbort);
      };
      signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  private waitGate(entry: ActiveRun, index: number, stepId: string): Promise<boolean> {
    this.patchStep(entry, index, { status: "awaiting_approval" });
    entry.run = { ...entry.run, status: "awaiting_approval" };
    this.emit(entry);
    return new Promise((resolve, reject) => {
      const signal = entry.controller.signal;
      const onAbort = () => {
        entry.gates.delete(stepId);
        reject(signal.reason);
      };
      signal.addEventListener("abort", onAbort, { once: true });
      entry.gates.set(stepId, (ok) => {
        entry.gates.delete(stepId);
        signal.removeEventListener("abort", onAbort);
        entry.run = { ...entry.run, status: "running" };
        resolve(ok);
      });
    });
  }

  private patchStep(entry: ActiveRun, index: number, patch: Partial<StepRun>) {
    const steps = entry.run.steps.slice();
    steps[index] = { ...steps[index]!, ...patch };
    const awaiting = steps.some((s) => s.status === "awaiting_approval");
    entry.run = { ...entry.run, steps, status: entry.run.status === "running" || entry.run.status === "awaiting_approval" ? (awaiting ? "awaiting_approval" : "running") : entry.run.status };
    this.emit(entry);
  }

  private emit(entry: ActiveRun) {
    this.deps.onRunUpdate?.(entry.run);
    this.deps.bus.emit("workflow.updated", entry.run);
  }
}
