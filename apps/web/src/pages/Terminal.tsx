import { useState } from "react";
import type { ActionRequest, PermissionSettings, ToolDescriptor } from "@null/shared";
import { Badge, Button, EmptyState, Field, Panel } from "@null/ui";
import { ActionCard } from "../components/ActionCard.tsx";
import { navigate } from "../lib/router.ts";
import { useApi, useApp, useLoad } from "../lib/store.tsx";

interface RunResult { exitCode: number | null; stdout: string; stderr: string; truncated: boolean; durationMs: number }

/**
 * Not a shell. NULL deliberately has no way to run arbitrary commands: this
 * console runs scripts you pre-approved in Settings, and individual registered tools.
 */
export default function Terminal() {
  const api = useApi();
  const { toast } = useApp();
  const perms = useLoad((s) => api.get<PermissionSettings>("/api/settings/permissions", s), []);
  const tools = useLoad((s) => api.get<ToolDescriptor[]>("/api/tools", s), []);
  const [history, setHistory] = useState<ActionRequest[]>([]);
  const [toolId, setToolId] = useState("system.info");
  const [input, setInput] = useState("{}");

  const propose = async (tid: string, inp: unknown) => {
    try {
      const a = await api.post<ActionRequest>("/api/actions", { toolId: tid, input: inp });
      setHistory((h) => [a, ...h].slice(0, 30));
    } catch (e) {
      toast((e as Error).message, "error");
    }
  };
  const update = (a: ActionRequest) => setHistory((h) => h.map((x) => (x.id === a.id ? a : x)));
  const tool = tools.data?.find((t) => t.id === toolId);

  return (
    <div className="page stack-lg">
      <header className="page-head">
        <div>
          <h1>Terminal</h1>
          <p className="muted">Run pre-approved scripts and individual tools. There is no free-form shell: commands can only come from your approved list.</p>
        </div>
      </header>
      <div className="two-col">
        <Panel title="Approved scripts" actions={<Button size="sm" variant="ghost" onClick={() => navigate("settings")}>Manage</Button>}>
          {!perms.data?.approvedScripts.length ? (
            <EmptyState title="No approved scripts">Add scripts like "npm test" or "cargo build" in Settings → Permissions. Each has a fixed command, arguments and working folder.</EmptyState>
          ) : (
            <ul className="plain-list">
              {perms.data.approvedScripts.map((s) => (
                <li key={s.id} className="row-between">
                  <span>
                    <b>{s.name}</b>
                    <br />
                    <code className="small">{[s.command, ...s.args].join(" ")}</code>
                  </span>
                  <span className="row">
                    <Badge tone={s.risk === "read" ? "ok" : s.risk === "write" ? "wait" : "bad"}>{s.risk}</Badge>
                    <Button size="sm" onClick={() => propose("scripts.run", { scriptId: s.id })}>Run</Button>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
        <Panel title="Tool console">
          <form className="form-grid" onSubmit={(e) => {
            e.preventDefault();
            try {
              void propose(toolId, JSON.parse(input || "{}"));
            } catch {
              toast("Input must be valid JSON.", "error");
            }
          }}>
            <Field label="Tool" hint={tool?.description}>
              <select className="n-input" value={toolId} onChange={(e) => setToolId(e.target.value)}>
                {tools.data?.map((t) => <option key={t.id} value={t.id}>{t.title} ({t.id}, {t.risk})</option>)}
              </select>
            </Field>
            <Field label="Input (JSON)" hint={tool ? `Accepts: ${Object.keys((tool.inputSchema.properties as object | undefined) ?? {}).join(", ") || "nothing"}` : undefined}>
              <textarea className="n-input code-input" rows={4} value={input} onChange={(e) => setInput(e.target.value)} spellCheck={false} />
            </Field>
            <div><Button variant="primary" type="submit">Propose</Button></div>
          </form>
        </Panel>
      </div>
      <Panel title="Output">
        {history.length === 0 ? <p className="muted">Results of runs in this session appear here.</p> : (
          <div className="stack">
            {history.map((a) => (
              <div key={a.id} className="stack">
                <ActionCard action={a} onDone={update} />
                {a.toolId === "scripts.run" && a.status === "succeeded" && <ScriptOutput r={a.result as RunResult} />}
              </div>
            ))}
          </div>
        )}
      </Panel>
    </div>
  );
}

function ScriptOutput({ r }: { r: RunResult }) {
  return (
    <div>
      <p className="small muted">Exit code {r.exitCode ?? "none"} after {(r.durationMs / 1000).toFixed(1)} s{r.truncated ? ", output truncated" : ""}</p>
      <pre className="n-code terminal-out">{r.stdout}{r.stderr && <span className="stderr">{r.stderr}</span>}</pre>
    </div>
  );
}
