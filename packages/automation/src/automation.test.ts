import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ActionEngine, EventBus, Logger, PermissionManager, ToolRegistry, defineTool } from "@null/core";
import { PermissionSettings, sleep, type Workflow, type WorkflowInput } from "@null/shared";
import { WorkflowEngine, evaluateCondition, executionPlan, validateWorkflow } from "./index.ts";

function setup(opts: { autoApproveReads?: boolean } = {}) {
  const settings = PermissionSettings.parse({ autoApproveReads: opts.autoApproveReads ?? true });
  const bus = new EventBus();
  const log = new Logger();
  const registry = new ToolRegistry();
  const permissions = new PermissionManager(() => settings);
  let flaky = 0;
  registry.register(defineTool({ id: "t.check", title: "", description: "", category: "system", input: z.object({ clean: z.boolean() }), risk: "read", summarize: (i) => `check ${i.clean}`, execute: async (i) => ({ clean: i.clean }) }));
  registry.register(defineTool({ id: "t.flaky", title: "", description: "", category: "system", input: z.object({ failTimes: z.number() }), risk: "read", summarize: () => "flaky", execute: async (i) => { if (flaky++ < i.failTimes) throw new Error("transient"); return "ok"; } }));
  registry.register(defineTool({ id: "t.write", title: "", description: "", category: "filesystem", input: z.object({}), risk: "write", summarize: () => "write something", execute: async () => "written" }));
  const actions = new ActionEngine({ registry, permissions, bus, log });
  const runs: string[] = [];
  const engine = new WorkflowEngine({ actions, registry, bus, log, onRunUpdate: (r) => runs.push(r.status) });
  return { engine, actions, registry, permissions, bus };
}

const wf = (steps: WorkflowInput["steps"], extra: Partial<Workflow> = {}): Workflow => ({
  id: "wf_1", name: "Test", description: "", enabled: true, trigger: { type: "manual" }, steps, createdAt: "", updatedAt: "", ...extra,
});

describe("validation & plan", () => {
  it("flags unknown tools, bad input, duplicates and forward conditions", () => {
    const { registry } = setup();
    const errs = validateWorkflow(wf([
      { id: "a", type: "tool", name: "a", toolId: "nope", input: {}, onError: "stop" },
      { id: "b", type: "tool", name: "b", toolId: "t.check", input: { clean: "yes" }, onError: "stop" },
      { id: "b", type: "delay", name: "c", ms: 1, when: { stepId: "z", path: "", op: "truthy" } },
    ]), registry);
    expect(errs.join("\n")).toMatch(/unknown tool "nope"/);
    expect(errs.join("\n")).toMatch(/Step "b": clean/);
    expect(errs.join("\n")).toMatch(/Duplicate step id "b"/);
    expect(errs.join("\n")).toMatch(/earlier step/);
  });

  it("produces an execution plan with permission requirements", async () => {
    const { registry, permissions } = setup({ autoApproveReads: true });
    const plan = await executionPlan(wf([
      { id: "a", type: "tool", name: "check", toolId: "t.check", input: { clean: true }, onError: "stop" },
      { id: "g", type: "approval", name: "gate", message: "Proceed?" },
      { id: "w", type: "tool", name: "write", toolId: "t.write", input: {}, onError: "stop", when: { stepId: "a", path: "clean", op: "eq", value: true } },
    ]), registry, permissions);
    expect(plan.map((p) => p.permission)).toEqual(["auto", "user-gate", "approval"]);
    expect(plan[2]).toMatchObject({ risk: "write", conditional: true });
  });
});

describe("execution", () => {
  it("runs steps, branches on conditions and records outputs", async () => {
    const { engine } = setup();
    const { done } = engine.start(wf([
      { id: "check", type: "tool", name: "c", toolId: "t.check", input: { clean: false }, onError: "stop" },
      { id: "if_clean", type: "delay", name: "only when clean", ms: 1, when: { stepId: "check", path: "clean", op: "eq", value: true } },
      { id: "if_dirty", type: "delay", name: "only when dirty", ms: 1, when: { stepId: "check", path: "clean", op: "falsy" } },
    ]));
    const run = await done;
    expect(run.status).toBe("succeeded");
    expect(run.steps.map((s) => s.status)).toEqual(["succeeded", "skipped", "succeeded"]);
    expect(run.steps[0]!.output).toEqual({ clean: false });
  });

  it("retries with backoff and respects onError", async () => {
    const { engine } = setup();
    const ok = await engine.start(wf([{ id: "f", type: "tool", name: "f", toolId: "t.flaky", input: { failTimes: 2 }, retry: { attempts: 3, backoffMs: 1 }, onError: "stop" }])).done;
    expect(ok.status).toBe("succeeded");
    expect(ok.steps[0]!.attempts).toBe(3);

    const s2 = setup();
    const cont = await s2.engine.start(wf([
      { id: "f", type: "tool", name: "f", toolId: "t.flaky", input: { failTimes: 5 }, retry: { attempts: 2, backoffMs: 1 }, onError: "continue" },
      { id: "after", type: "delay", name: "after", ms: 1, when: { stepId: "f", path: "", op: "failed" } },
    ])).done;
    expect(cont.status).toBe("succeeded");
    expect(cont.steps.map((s) => s.status)).toEqual(["failed", "succeeded"]);
  });

  it("waits for user approval of write steps; denial fails the run", async () => {
    const { engine, actions } = setup();
    const { run, done } = engine.start(wf([{ id: "w", type: "tool", name: "w", toolId: "t.write", input: {}, onError: "stop" }]));
    await sleep(10);
    expect(engine.getRun(run.id)!.status).toBe("awaiting_approval");
    const pending = actions.list({ status: "pending" })[0]!;
    expect(pending.requestedBy).toBe("workflow");
    actions.approve(pending.id);
    expect((await done).status).toBe("succeeded");

    const second = engine.start(wf([{ id: "w", type: "tool", name: "w", toolId: "t.write", input: {}, onError: "stop" }]));
    await sleep(10);
    actions.deny(actions.list({ status: "pending" })[0]!.id);
    const res = await second.done;
    expect(res.status).toBe("failed");
    expect(res.steps[0]!.error).toMatch(/denied/);
  });

  it("supports approval gates", async () => {
    const { engine } = setup();
    const a = engine.start(wf([{ id: "g", type: "approval", name: "g", message: "ok?" }, { id: "d", type: "delay", name: "d", ms: 1 }]));
    await sleep(5);
    engine.decideGate(a.run.id, "g", true);
    expect((await a.done).status).toBe("succeeded");
    const b = engine.start(wf([{ id: "g", type: "approval", name: "g", message: "ok?" }]));
    await sleep(5);
    engine.decideGate(b.run.id, "g", false);
    expect((await b.done).status).toBe("failed");
  });

  it("cancels runs and stops on emergency stop", async () => {
    const { engine, actions } = setup();
    const a = engine.start(wf([{ id: "d", type: "delay", name: "long", ms: 60_000 }, { id: "e", type: "delay", name: "next", ms: 1 }]));
    await sleep(5);
    engine.cancel(a.run.id);
    const res = await a.done;
    expect(res.status).toBe("cancelled");
    expect(res.steps.map((s) => s.status)).toEqual(["cancelled", "cancelled"]);

    const b = engine.start(wf([{ id: "w", type: "tool", name: "w", toolId: "t.write", input: {}, onError: "stop" }]));
    await sleep(10);
    actions.emergencyStop();
    expect((await b.done).status).toBe("cancelled");
    expect(() => engine.start(wf([{ id: "d", type: "delay", name: "d", ms: 1 }]))).toThrow(/Emergency/);
  });

  it("fires event-triggered workflows", async () => {
    const { engine } = setup();
    const w = wf([{ id: "d", type: "delay", name: "d", ms: 1 }], { trigger: { type: "event", event: "project.opened" } });
    expect(engine.emitEvent("other", [w])).toHaveLength(0);
    expect(engine.emitEvent("project.opened", [w])).toHaveLength(1);
  });

  it("evaluates conditions safely", () => {
    const res = new Map([["a", { stepId: "a", status: "succeeded" as const, attempts: 1, output: { n: 1 } }]]);
    expect(evaluateCondition({ stepId: "a", path: "n", op: "eq", value: 1 }, res)).toBe(true);
    expect(evaluateCondition({ stepId: "a", path: "__proto__", op: "exists" }, res)).toBe(false);
    expect(evaluateCondition({ stepId: "missing", path: "", op: "truthy" }, res)).toBe(false);
  });
});
