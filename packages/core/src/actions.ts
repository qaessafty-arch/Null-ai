import type { ActionRequest, Actor } from "@null/shared";
import { NullError, errorMessage, newId, nowIso } from "@null/shared";
import type { EventBus, NullEvents } from "./events.ts";
import type { Logger } from "./logger.ts";
import type { PermissionManager } from "./permissions.ts";
import { DEFAULT_TOOL_TIMEOUT_MS, type ToolRegistry } from "./tool.ts";

export interface ProposeInput {
  toolId: string;
  input: unknown;
  requestedBy: Actor;
  reason?: string;
  conversationId?: string;
  workflowRunId?: string;
}

const TERMINAL = new Set(["denied", "succeeded", "failed", "cancelled", "timeout"]);

/**
 * The action engine is the only code path that executes tools.
 *
 *   propose → (deny | pending | approved) → approve* → execute → terminal state
 *
 * Approval is never something a model can do: `approve` is only reachable via
 * an authenticated user request (HTTP route / desktop IPC / workflow approval gate).
 */
export class ActionEngine {
  private actions = new Map<string, ActionRequest>();
  private running = new Map<string, AbortController>();
  private halted = false;
  private haltReason = "";

  constructor(
    private readonly deps: {
      registry: ToolRegistry;
      permissions: PermissionManager;
      bus: EventBus<NullEvents>;
      log: Logger;
      maxHistory?: number;
    },
  ) {}

  get isHalted(): boolean {
    return this.halted;
  }

  list(filter?: { status?: ActionRequest["status"]; conversationId?: string }): ActionRequest[] {
    return [...this.actions.values()]
      .filter((a) => (!filter?.status || a.status === filter.status) && (!filter?.conversationId || a.conversationId === filter.conversationId))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  get(id: string): ActionRequest | undefined {
    return this.actions.get(id);
  }

  async propose(p: ProposeInput): Promise<ActionRequest> {
    const tool = this.deps.registry.get(p.toolId);
    if (!tool) throw new NullError("unknown_tool", `No registered tool named "${p.toolId}".`, 404);
    if (this.halted) throw new NullError("halted", "NULL is in emergency stop. Resume from the System page to continue.", 423);

    const parsed = tool.input.safeParse(p.input);
    if (!parsed.success) {
      const issues = parsed.error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ");
      throw new NullError("invalid_input", `Invalid input for ${tool.id}: ${issues}`, 422);
    }
    const input = parsed.data;
    const decision = await this.deps.permissions.evaluate(tool, input, p.requestedBy);

    const action: ActionRequest = {
      id: newId("act"),
      toolId: tool.id,
      input,
      risk: decision.risk,
      status: decision.decision === "deny" ? "denied" : decision.decision === "allow" ? "approved" : "pending",
      reason: decision.reason,
      requestedBy: p.requestedBy,
      ...(p.conversationId ? { conversationId: p.conversationId } : {}),
      ...(p.workflowRunId ? { workflowRunId: p.workflowRunId } : {}),
      approvalsRequired: decision.decision === "ask" ? decision.approvalsRequired : 1,
      approvalsGiven: decision.decision === "allow" ? 1 : 0,
      createdAt: nowIso(),
      ...(decision.decision !== "ask" ? { decidedAt: nowIso() } : {}),
      ...(decision.decision === "ask" && decision.typedConfirmation
        ? { confirmationPhrase: `CONFIRM ${Math.random().toString(36).slice(2, 6).toUpperCase()}` }
        : {}),
      summary: tool.summarize(input),
    };
    this.store(action);
    this.audit(action, `proposed by ${p.requestedBy}: ${action.summary} → ${action.status}`);
    return action;
  }

  /** User approval. For destructive/elevated actions the typed phrase must match exactly. */
  approve(id: string, opts: { confirmationPhrase?: string } = {}): ActionRequest {
    const action = this.require(id);
    if (this.halted) throw new NullError("halted", "Emergency stop is active.", 423);
    if (action.status !== "pending") throw new NullError("not_pending", `Action is ${action.status}, not pending.`, 409);
    if (action.confirmationPhrase && opts.confirmationPhrase?.trim() !== action.confirmationPhrase) {
      throw new NullError("confirmation_mismatch", `Type "${action.confirmationPhrase}" to approve this action.`, 422);
    }
    const approvalsGiven = action.approvalsGiven + 1;
    const next: ActionRequest = {
      ...action,
      approvalsGiven,
      ...(approvalsGiven >= action.approvalsRequired ? { status: "approved", decidedAt: nowIso() } : {}),
    };
    this.store(next);
    this.audit(next, `approval ${approvalsGiven}/${action.approvalsRequired} for ${action.summary}`, "user");
    return next;
  }

  deny(id: string): ActionRequest {
    const action = this.require(id);
    if (action.status !== "pending") throw new NullError("not_pending", `Action is ${action.status}, not pending.`, 409);
    const next: ActionRequest = { ...action, status: "denied", decidedAt: nowIso(), reason: "Denied by user." };
    this.store(next);
    this.audit(next, `denied: ${action.summary}`, "user");
    return next;
  }

  /**
   * Execute an approved action. `retry` re-runs a failed/timed-out action with the
   * exact input that was approved (inputs are immutable), so the approval still applies.
   */
  async execute(id: string, opts: { retry?: boolean } = {}): Promise<ActionRequest> {
    const action = this.require(id);
    if (this.halted) throw new NullError("halted", "Emergency stop is active.", 423);
    const retryable = opts.retry && (action.status === "failed" || action.status === "timeout") && action.decidedAt !== undefined && action.approvalsGiven >= action.approvalsRequired;
    if (action.status !== "approved" && !retryable) throw new NullError("not_approved", `Action is ${action.status}; it must be approved first.`, 409);
    const tool = this.deps.registry.get(action.toolId);
    if (!tool) throw new NullError("unknown_tool", `Tool ${action.toolId} is no longer registered.`, 404);

    const controller = new AbortController();
    this.running.set(id, controller);
    const timeoutMs = tool.timeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS;
    const timer = setTimeout(() => controller.abort(new NullError("timeout", `Timed out after ${timeoutMs} ms`)), timeoutMs);
    const { error: _prevError, result: _prevResult, finishedAt: _prevFinished, ...fresh } = action;
    this.store({ ...fresh, status: "running", startedAt: nowIso() });

    let final: ActionRequest;
    try {
      // Re-check scope at execution time: settings may have changed since approval.
      const permissions = this.deps.permissions.settings();
      if (tool.checkScope) {
        const scope = await tool.checkScope(action.input, permissions);
        if (!scope.ok) throw new NullError("out_of_scope", scope.reason, 403);
      }
      const result = await raceAbort(
        tool.execute(action.input, { signal: controller.signal, permissions, log: this.deps.log.child(`tool:${tool.id}`) }),
        controller.signal,
      );
      final = { ...this.require(id), status: "succeeded", result, finishedAt: nowIso() };
    } catch (err) {
      const reason = controller.signal.reason;
      const status: ActionRequest["status"] =
        reason instanceof NullError && reason.code === "timeout" ? "timeout" : controller.signal.aborted ? "cancelled" : "failed";
      final = { ...this.require(id), status, error: errorMessage(controller.signal.aborted ? reason : err), finishedAt: nowIso() };
    } finally {
      clearTimeout(timer);
      this.running.delete(id);
    }
    this.store(final);
    this.audit(final, `${final.status}: ${final.summary}${final.error ? ` (${final.error})` : ""}`);
    return final;
  }

  cancel(id: string, reason = "Cancelled by user."): ActionRequest {
    const action = this.require(id);
    const controller = this.running.get(id);
    if (controller) {
      controller.abort(new NullError("cancelled", reason));
      return action;
    }
    if (TERMINAL.has(action.status)) return action;
    const next: ActionRequest = { ...action, status: "cancelled", error: reason, finishedAt: nowIso() };
    this.store(next);
    this.audit(next, `cancelled: ${action.summary}`, "user");
    return next;
  }

  /** Global emergency stop: abort everything running, cancel everything pending, refuse new work. */
  emergencyStop(reason = "Emergency stop activated."): { cancelled: number } {
    this.halted = true;
    this.haltReason = reason;
    let cancelled = 0;
    for (const action of this.actions.values()) {
      if (action.status === "running" || action.status === "pending" || action.status === "approved") {
        this.cancel(action.id, reason);
        cancelled++;
      }
    }
    this.deps.bus.emit("halted", { at: nowIso(), reason });
    this.deps.log.warn("Emergency stop", { reason, cancelled });
    return { cancelled };
  }

  resume(): void {
    this.halted = false;
    this.haltReason = "";
    this.deps.bus.emit("resumed", { at: nowIso() });
    this.deps.log.info("Resumed after emergency stop");
  }

  haltState(): { halted: boolean; reason: string } {
    return { halted: this.halted, reason: this.haltReason };
  }

  private require(id: string): ActionRequest {
    const a = this.actions.get(id);
    if (!a) throw new NullError("not_found", "Action not found.", 404);
    return a;
  }

  private store(action: ActionRequest) {
    this.actions.set(action.id, action);
    const max = this.deps.maxHistory ?? 500;
    if (this.actions.size > max) {
      for (const [k, v] of this.actions) {
        if (TERMINAL.has(v.status)) {
          this.actions.delete(k);
          break;
        }
      }
    }
    this.deps.bus.emit("action.updated", action);
  }

  private audit(action: ActionRequest, summary: string, actor: Actor = action.requestedBy) {
    this.deps.bus.emit("audit", {
      id: newId("aud"),
      at: nowIso(),
      kind: `action.${action.status}`,
      actor,
      summary,
      data: { actionId: action.id, toolId: action.toolId, risk: action.risk },
    });
  }
}

function raceAbort<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    p.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener("abort", onAbort);
        reject(e);
      },
    );
  });
}
