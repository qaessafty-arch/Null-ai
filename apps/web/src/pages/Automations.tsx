import { useEffect, useMemo, useState } from "react";
import type { ToolDescriptor, Workflow, WorkflowInput, WorkflowRun, WorkflowStep } from "@null/shared";
import { Badge, Button, EmptyState, Field, Input, Panel, Skeleton, Switch, type Tone } from "@null/ui";
import { ago } from "../lib/format.ts";
import { navigate } from "../lib/router.ts";
import { useApi, useApp, useLoad } from "../lib/store.tsx";

interface PlanStep { stepId: string; name: string; type: string; summary: string; risk?: string; permission: string; reason?: string; conditional: boolean }

const PERMISSION_COPY: Record<string, [string, Tone]> = {
  auto: ["Runs automatically", "ok"],
  approval: ["Needs your approval", "wait"],
  "typed-confirmation": ["Needs typed confirmation", "bad"],
  denied: ["Will be blocked", "bad"],
  "user-gate": ["Pauses for you", "wait"],
  none: ["No permission needed", "off"],
};
const STEP_TONE: Record<string, Tone> = { succeeded: "ok", failed: "bad", running: "arc", awaiting_approval: "wait", skipped: "off", cancelled: "off", pending: "off" };

const blank = (): WorkflowInput => ({ name: "", description: "", enabled: true, trigger: { type: "manual" }, steps: [{ id: "step_1", type: "tool", name: "Read system information", toolId: "system.info", input: {}, onError: "stop" }] });

export default function Automations({ param }: { param: string | undefined }) {
  const api = useApi();
  const list = useLoad((s) => api.get<Workflow[]>("/api/workflows", s), []);
  const tools = useLoad((s) => api.get<ToolDescriptor[]>("/api/tools", s), []);
  const selected = param && param !== "new" ? list.data?.find((w) => w.id === param) : undefined;

  return (
    <div className="page split">
      <div className="split-side">
        <header className="page-head">
          <h1>Automations</h1>
          <Button variant="primary" onClick={() => navigate("automations", "new")}>New workflow</Button>
        </header>
        {list.loading && !list.data ? <Skeleton height={60} /> : list.data?.length === 0 ? (
          <EmptyState title="No workflows yet">Chain tools into a workflow: run it by hand, on a schedule, or when something happens. Every step goes through the same approvals as the assistant.</EmptyState>
        ) : (
          <ul className="select-list">
            {list.data?.map((w) => (
              <li key={w.id}>
                <a href={`#/automations/${w.id}`} aria-current={w.id === param ? "page" : undefined}>
                  <b>{w.name}</b>
                  <small className="muted">{w.trigger.type === "manual" ? "Manual" : w.trigger.type === "interval" ? `Every ${w.trigger.minutes} min` : `On ${w.trigger.event}`}{w.enabled ? "" : ", disabled"}</small>
                </a>
              </li>
            ))}
          </ul>
        )}
        <RunHistory workflowId={selected?.id} />
      </div>
      <div className="split-main">
        {param === "new" || selected ? (
          <Editor key={selected?.id ?? "new"} initial={selected} tools={tools.data ?? []} onSaved={(w) => { list.reload(); navigate("automations", w.id); }} onDeleted={() => { list.reload(); navigate("automations"); }} />
        ) : (
          <EmptyState title="Select or create a workflow" />
        )}
      </div>
    </div>
  );
}

function Editor({ initial, tools, onSaved, onDeleted }: { initial?: Workflow; tools: ToolDescriptor[]; onSaved: (w: Workflow) => void; onDeleted: () => void }) {
  const api = useApi();
  const { toast } = useApp();
  const [wf, setWf] = useState<WorkflowInput>(() => (initial ? { name: initial.name, description: initial.description, enabled: initial.enabled, trigger: initial.trigger, steps: initial.steps } : blank()));
  const [inputs, setInputs] = useState<Record<string, string>>(() => Object.fromEntries(wf.steps.map((s) => [s.id, s.type === "tool" ? JSON.stringify(s.input, null, 2) : ""])));
  const [plan, setPlan] = useState<PlanStep[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const jsonErrors = useMemo(() => {
    const e: Record<string, string> = {};
    for (const [id, text] of Object.entries(inputs)) {
      try { JSON.parse(text || "{}"); } catch { e[id] = "Input must be valid JSON."; }
    }
    return e;
  }, [inputs]);

  const compiled = (): WorkflowInput => ({ ...wf, steps: wf.steps.map((s) => (s.type === "tool" ? { ...s, input: JSON.parse(inputs[s.id] || "{}") as Record<string, unknown> } : s)) });

  useEffect(() => {
    if (Object.keys(jsonErrors).length || !wf.name) return setPlan(null);
    const t = setTimeout(() => {
      api.post<PlanStep[]>("/api/workflows/plan", compiled()).then(setPlan).catch(() => setPlan(null));
    }, 350);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wf, inputs, jsonErrors]);

  const updateStep = (i: number, patch: Partial<WorkflowStep>) => setWf((w) => ({ ...w, steps: w.steps.map((s, j) => (j === i ? ({ ...s, ...patch } as WorkflowStep) : s)) }));
  const addStep = (type: WorkflowStep["type"]) => {
    const id = `step_${wf.steps.length + 1}_${Math.random().toString(36).slice(2, 5)}`;
    const step: WorkflowStep = type === "tool" ? { id, type, name: "New step", toolId: tools[0]?.id ?? "system.info", input: {}, onError: "stop" } : type === "approval" ? { id, type, name: "Approval", message: "Continue?" } : { id, type, name: "Wait", ms: 1000 };
    setWf((w) => ({ ...w, steps: [...w.steps, step] }));
    if (type === "tool") setInputs((x) => ({ ...x, [id]: "{}" }));
  };
  const move = (i: number, d: -1 | 1) => setWf((w) => {
    const steps = w.steps.slice();
    const j = i + d;
    if (j < 0 || j >= steps.length) return w;
    [steps[i], steps[j]] = [steps[j]!, steps[i]!];
    return { ...w, steps };
  });

  const save = async () => {
    setError(null);
    try {
      const body = compiled();
      const saved = initial ? await api.put<Workflow>(`/api/workflows/${initial.id}`, body) : await api.post<Workflow>("/api/workflows", body);
      toast("Workflow saved.", "ok");
      onSaved(saved);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <div className="stack-lg">
      <Panel title={initial ? "Edit workflow" : "New workflow"} actions={
        <>
          {initial && <Button onClick={async () => { try { await api.post(`/api/workflows/${initial.id}/run`); toast("Workflow started.", "ok"); } catch (e) { toast((e as Error).message, "error"); } }}>Run now</Button>}
          {initial && <Button variant="ghost" onClick={async () => { if (confirm("Delete this workflow and its run history?")) { await api.del(`/api/workflows/${initial.id}`); onDeleted(); } }}>Delete</Button>}
          <Button variant="primary" onClick={save} disabled={!wf.name || Object.keys(jsonErrors).length > 0}>Save workflow</Button>
        </>
      }>
        <div className="form-grid two">
          <Field label="Name"><Input value={wf.name} onChange={(e) => setWf({ ...wf, name: e.target.value })} required /></Field>
          <Field label="Trigger">
            <div className="row">
              <select className="n-input" value={wf.trigger.type} onChange={(e) => setWf({ ...wf, trigger: e.target.value === "interval" ? { type: "interval", minutes: 60 } : e.target.value === "event" ? { type: "event", event: "project.opened" } : { type: "manual" } })}>
                <option value="manual">Manual</option>
                <option value="interval">On a schedule</option>
                <option value="event">On an event</option>
              </select>
              {wf.trigger.type === "interval" && <Input type="number" min={1} value={wf.trigger.minutes} onChange={(e) => setWf({ ...wf, trigger: { type: "interval", minutes: Math.max(1, Number(e.target.value)) } })} aria-label="Minutes between runs" />}
              {wf.trigger.type === "event" && <Input value={wf.trigger.event} onChange={(e) => setWf({ ...wf, trigger: { type: "event", event: e.target.value } })} aria-label="Event name" />}
            </div>
          </Field>
          <Field label="Description"><Input value={wf.description} onChange={(e) => setWf({ ...wf, description: e.target.value })} /></Field>
          <Switch checked={wf.enabled} onChange={(v) => setWf({ ...wf, enabled: v })} label="Enabled (schedules and events fire)" />
        </div>
        {error && <p className="form-error">{error}</p>}
      </Panel>

      <ol className="pipeline" aria-label="Steps">
        {wf.steps.map((s, i) => {
          const p = plan?.find((x) => x.stepId === s.id);
          const earlier = wf.steps.slice(0, i);
          return (
            <li key={s.id} className="node" data-type={s.type}>
              <div className="node-head">
                <Input value={s.name} onChange={(e) => updateStep(i, { name: e.target.value })} aria-label="Step name" />
                {p && <Badge tone={PERMISSION_COPY[p.permission]?.[1] ?? "off"} title={p.reason}>{PERMISSION_COPY[p.permission]?.[0] ?? p.permission}</Badge>}
                <div className="row">
                  <Button size="sm" variant="ghost" onClick={() => move(i, -1)} disabled={i === 0} aria-label="Move up">Up</Button>
                  <Button size="sm" variant="ghost" onClick={() => move(i, 1)} disabled={i === wf.steps.length - 1} aria-label="Move down">Down</Button>
                  <Button size="sm" variant="ghost" onClick={() => setWf((w) => ({ ...w, steps: w.steps.filter((_, j) => j !== i) }))} disabled={wf.steps.length === 1}>Remove</Button>
                </div>
              </div>
              {s.type === "tool" && (
                <div className="form-grid two">
                  <Field label="Tool">
                    <select className="n-input" value={s.toolId} onChange={(e) => updateStep(i, { toolId: e.target.value })}>
                      {tools.map((t) => <option key={t.id} value={t.id}>{t.title} ({t.id})</option>)}
                    </select>
                  </Field>
                  <Field label="If it fails">
                    <div className="row">
                      <select className="n-input" value={s.onError} onChange={(e) => updateStep(i, { onError: e.target.value as "stop" | "continue" })}>
                        <option value="stop">Stop the workflow</option>
                        <option value="continue">Continue</option>
                      </select>
                      <Input type="number" min={1} max={10} value={s.retry?.attempts ?? 1} onChange={(e) => updateStep(i, { retry: { attempts: Number(e.target.value), backoffMs: s.retry?.backoffMs ?? 1000 } })} aria-label="Attempts" title="Attempts" />
                    </div>
                  </Field>
                  <Field label="Input (JSON)" hint={jsonErrors[s.id] ?? (p?.summary && p.permission !== "denied" ? p.summary : p?.reason)}>
                    <textarea className="n-input code-input" rows={3} value={inputs[s.id] ?? "{}"} onChange={(e) => setInputs((x) => ({ ...x, [s.id]: e.target.value }))} spellCheck={false} />
                  </Field>
                </div>
              )}
              {s.type === "approval" && <Field label="Message shown when the workflow pauses"><Input value={s.message} onChange={(e) => updateStep(i, { message: e.target.value })} /></Field>}
              {s.type === "delay" && <Field label="Wait (milliseconds)"><Input type="number" min={0} value={s.ms} onChange={(e) => updateStep(i, { ms: Number(e.target.value) })} /></Field>}
              {i > 0 && (
                <div className="condition">
                  <Switch checked={!!s.when} onChange={(v) => updateStep(i, { when: v ? { stepId: earlier.at(-1)!.id, path: "", op: "succeeded" } : undefined })} label="Only run if…" />
                  {s.when && (
                    <div className="row">
                      <select className="n-input" value={s.when.stepId} onChange={(e) => updateStep(i, { when: { ...s.when!, stepId: e.target.value } })} aria-label="Condition step">
                        {earlier.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
                      </select>
                      <select className="n-input" value={s.when.op} onChange={(e) => updateStep(i, { when: { ...s.when!, op: e.target.value as NonNullable<WorkflowStep["when"]>["op"] } })} aria-label="Condition">
                        <option value="succeeded">succeeded</option>
                        <option value="failed">failed</option>
                        <option value="truthy">output field is true</option>
                        <option value="falsy">output field is false</option>
                        <option value="eq">output field equals</option>
                        <option value="exists">output field exists</option>
                      </select>
                      {!["succeeded", "failed"].includes(s.when.op) && <Input placeholder="field, e.g. clean" value={s.when.path} onChange={(e) => updateStep(i, { when: { ...s.when!, path: e.target.value } })} aria-label="Output field" />}
                      {s.when.op === "eq" && <Input placeholder="value" value={String(s.when.value ?? "")} onChange={(e) => updateStep(i, { when: { ...s.when!, value: e.target.value === "true" ? true : e.target.value === "false" ? false : e.target.value } })} aria-label="Value" />}
                    </div>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ol>
      <div className="row">
        <Button onClick={() => addStep("tool")}>Add tool step</Button>
        <Button onClick={() => addStep("approval")}>Add approval gate</Button>
        <Button onClick={() => addStep("delay")}>Add wait</Button>
      </div>
    </div>
  );
}

function RunHistory({ workflowId }: { workflowId?: string }) {
  const api = useApi();
  const { runs: live, toast } = useApp();
  const runs = useLoad((s) => api.get<WorkflowRun[]>(`/api/workflow-runs${workflowId ? `?workflowId=${workflowId}` : ""}`, s), [workflowId, live]);
  return (
    <Panel title="Runs" className="runs-panel">
      {!runs.data?.length ? <p className="muted">No runs yet.</p> : (
        <ul className="plain-list">
          {runs.data.slice(0, 20).map((r) => (
            <li key={r.id} className="run">
              <div className="row-between">
                <small className="muted">{ago(r.startedAt)}, {r.trigger}</small>
                <Badge tone={r.status === "succeeded" ? "ok" : r.status === "failed" ? "bad" : r.status === "cancelled" ? "off" : r.status === "awaiting_approval" ? "wait" : "arc"}>{r.status.replace("_", " ")}</Badge>
              </div>
              <div className="run-steps">
                {r.steps.map((s) => (
                  <span key={s.stepId} className="run-step" title={s.error ?? s.status}>
                    <Badge tone={STEP_TONE[s.status] ?? "off"}>{s.stepId}</Badge>
                    {s.status === "awaiting_approval" && !s.actionId && (
                      <>
                        <Button size="sm" variant="approve" onClick={() => api.post(`/api/workflow-runs/${r.id}/gates/${s.stepId}`, { approved: true }).catch((e) => toast(e.message, "error"))}>Continue</Button>
                        <Button size="sm" variant="ghost" onClick={() => api.post(`/api/workflow-runs/${r.id}/gates/${s.stepId}`, { approved: false })}>Stop</Button>
                      </>
                    )}
                    {s.status === "awaiting_approval" && s.actionId && <a href="#/activity" className="small">Approve in Activity</a>}
                  </span>
                ))}
              </div>
              {(r.status === "running" || r.status === "awaiting_approval") && <Button size="sm" variant="ghost" onClick={() => api.post(`/api/workflow-runs/${r.id}/cancel`)}>Cancel run</Button>}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
