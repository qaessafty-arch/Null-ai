import { useState } from "react";
import type { Preferences, ProviderConfig, ProviderHealth, RoutingMode } from "@null/shared";
import { Badge, Button, EmptyState, Field, Input, Panel, Skeleton, Switch } from "@null/ui";
import { bytes } from "../lib/format.ts";
import { useApi, useApp, useLoad } from "../lib/store.tsx";
import { ProviderBadge } from "./Home.tsx";

type ProviderRow = ProviderConfig & { health: ProviderHealth | null };
interface UsageRow { providerId: string; model: string; day: string; requests: number; errors: number; promptTokens: number; completionTokens: number }

const MODES: Array<[RoutingMode, string, string]> = [
  ["prefer-local", "Prefer local", "Use models on this device; fall back to cloud if none is available."],
  ["local-only", "Local only", "Nothing leaves this device. Fails if no local model is running."],
  ["prefer-cloud", "Prefer cloud", "Use cloud providers first, local as a fallback."],
  ["cloud-only", "Cloud only", "Never use local models."],
];

export default function Models() {
  const api = useApi();
  const { prefs, refreshPrefs, toast } = useApp();
  const providers = useLoad((s) => api.get<ProviderRow[]>("/api/providers", s), []);
  const usage = useLoad((s) => api.get<UsageRow[]>("/api/usage", s), []);
  const rec = useLoad((s) => api.get<{ tier: string; reason: string; models: string[] }>("/api/models/recommendations", s), []);
  const [checking, setChecking] = useState(false);
  const [adding, setAdding] = useState(false);

  const refresh = async () => {
    setChecking(true);
    try {
      await api.post("/api/providers/refresh");
      providers.reload();
    } finally {
      setChecking(false);
    }
  };
  const savePrefs = async (patch: Partial<Preferences>) => {
    if (!prefs) return;
    await api.put("/api/settings/preferences", { ...prefs, ...patch });
    await refreshPrefs();
    toast("Routing updated.", "ok");
  };

  const totals = (usage.data ?? []).reduce<Record<string, UsageRow>>((acc, u) => {
    const k = `${u.providerId}/${u.model}`;
    const cur = acc[k] ?? { ...u, requests: 0, errors: 0, promptTokens: 0, completionTokens: 0 };
    acc[k] = { ...cur, requests: cur.requests + u.requests, errors: cur.errors + u.errors, promptTokens: cur.promptTokens + u.promptTokens, completionTokens: cur.completionTokens + u.completionTokens };
    return acc;
  }, {});

  return (
    <div className="page stack-lg">
      <header className="page-head">
        <h1>Models</h1>
        <div className="row">
          <Button onClick={refresh} disabled={checking}>{checking ? "Checking…" : "Check providers"}</Button>
          <Button variant="primary" onClick={() => setAdding(true)}>Add provider</Button>
        </div>
      </header>

      {adding && <AddProvider onDone={() => { setAdding(false); providers.reload(); }} />}

      <Panel title="Providers" hint="Status comes from each provider's own model list. A model is shown only if the provider reports it.">
        {providers.loading && !providers.data ? <Skeleton height={80} /> : providers.data?.length === 0 ? <EmptyState title="No providers" /> : (
          <div className="stack">
            {providers.data?.map((p) => <ProviderCard key={p.id} p={p} onChanged={providers.reload} />)}
          </div>
        )}
      </Panel>

      <div className="two-col">
        <Panel title="Routing" hint="Which models NULL may use when you don't pick one.">
          <fieldset className="radio-list">
            <legend className="sr-only">Routing mode</legend>
            {MODES.map(([m, label, desc]) => (
              <label key={m}>
                <input type="radio" name="mode" checked={prefs?.routingMode === m} onChange={() => savePrefs({ routingMode: m })} />
                <span><b>{label}</b><small>{desc}</small></span>
              </label>
            ))}
          </fieldset>
          <Switch checked={prefs?.allowFallback ?? true} onChange={(v) => savePrefs({ allowFallback: v })} label="Fall back to another model if the chosen one is unreachable (reported in the chat)" />
        </Panel>
        <Panel title="Local models for this machine" hint={rec.data?.reason}>
          {rec.data ? (
            <>
              <p className="muted">Suggested Ollama models that should run acceptably here without assuming a GPU. NULL does not download anything automatically.</p>
              <ul className="plain-list">{rec.data.models.map((m) => <li key={m}><code>ollama pull {m}</code></li>)}</ul>
            </>
          ) : <Skeleton height={60} />}
        </Panel>
      </div>

      <Panel title="Usage, last 30 days" hint="Token counts as reported by providers. Some OpenAI-compatible servers report none.">
        {Object.keys(totals).length === 0 ? <p className="muted">No requests yet.</p> : (
          <table className="table">
            <thead><tr><th>Model</th><th>Requests</th><th>Errors</th><th>Prompt tokens</th><th>Output tokens</th></tr></thead>
            <tbody>
              {Object.entries(totals).map(([k, u]) => (
                <tr key={k}><td>{k}</td><td>{u.requests}</td><td>{u.errors}</td><td>{u.promptTokens.toLocaleString()}</td><td>{u.completionTokens.toLocaleString()}</td></tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>
    </div>
  );
}

function ProviderCard({ p, onChanged }: { p: ProviderRow; onChanged: () => void }) {
  const api = useApi();
  const { prefs, refreshPrefs, toast } = useApp();
  const [key, setKey] = useState("");
  const [open, setOpen] = useState(false);
  const setDefault = async (model: string) => {
    if (!prefs) return;
    await api.put("/api/settings/preferences", { ...prefs, defaultProviderId: p.id, defaultModel: model });
    await refreshPrefs();
    toast(`Default model set to ${model}.`, "ok");
  };
  return (
    <article className="provider">
      <div className="row-between">
        <div>
          <b>{p.name}</b> <small className="muted">{p.local ? "Runs on this device or network" : "Cloud: prompts are sent to this service"}</small>
          <div className="small muted">{p.baseUrl}</div>
        </div>
        <div className="row">
          <ProviderBadge p={p} />
          <Button size="sm" variant="ghost" onClick={() => setOpen((o) => !o)} aria-expanded={open}>{open ? "Close" : "Configure"}</Button>
        </div>
      </div>
      {p.health?.error && <p className="small form-error">{p.health.error}{p.kind === "ollama" && p.health.status === "offline" ? <> Start Ollama with <code>ollama serve</code>.</> : null}</p>}
      {!!p.health?.models.length && (
        <ul className="model-list">
          {p.health.models.map((m) => {
            const isDefault = prefs?.defaultProviderId === p.id && prefs.defaultModel === m.id;
            return (
              <li key={m.id}>
                <span>{m.id}</span>
                <small className="muted">{[m.parameterSize, m.quantization, m.sizeBytes ? bytes(m.sizeBytes) : null].filter(Boolean).join(", ")}</small>
                {isDefault ? <Badge tone="arc">Default</Badge> : <Button size="sm" variant="ghost" onClick={() => setDefault(m.id)}>Make default</Button>}
              </li>
            );
          })}
        </ul>
      )}
      {open && (
        <div className="provider-config">
          {p.kind === "openai-compatible" && (
            <form className="row" onSubmit={async (e) => {
              e.preventDefault();
              try {
                await api.put(`/api/providers/${p.id}/key`, { apiKey: key });
                setKey("");
                toast("API key stored encrypted on the server.", "ok");
                onChanged();
              } catch (err) { toast((err as Error).message, "error"); }
            }}>
              <Input type="password" placeholder={p.hasApiKey ? "Key stored — enter a new one to replace it" : "API key"} value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" aria-label="API key" />
              <Button type="submit" disabled={key.length < 8}>Save key</Button>
              {p.hasApiKey && <Button variant="ghost" onClick={async () => { await api.del(`/api/providers/${p.id}/key`); onChanged(); }}>Remove key</Button>}
            </form>
          )}
          <div className="row">
            <Switch checked={p.enabled} onChange={async (v) => { const { hasApiKey: _h, health: _x, ...rest } = p; await api.put(`/api/providers/${p.id}`, { ...rest, enabled: v }); onChanged(); }} label="Enabled" />
            <Button size="sm" variant="ghost" onClick={async () => { if (confirm(`Remove ${p.name}? Its stored key is deleted.`)) { await api.del(`/api/providers/${p.id}`); onChanged(); } }}>Remove provider</Button>
          </div>
        </div>
      )}
    </article>
  );
}

const PRESETS = [
  { name: "OpenAI", baseUrl: "https://api.openai.com/v1", local: false, kind: "openai-compatible" as const },
  { name: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", local: false, kind: "openai-compatible" as const },
  { name: "Groq", baseUrl: "https://api.groq.com/openai/v1", local: false, kind: "openai-compatible" as const },
  { name: "LM Studio", baseUrl: "http://127.0.0.1:1234/v1", local: true, kind: "openai-compatible" as const },
  { name: "Ollama (another machine)", baseUrl: "http://192.168.1.10:11434", local: true, kind: "ollama" as const },
];

function AddProvider({ onDone }: { onDone: () => void }) {
  const api = useApi();
  const { toast } = useApp();
  const [form, setForm] = useState({ id: "", name: "", baseUrl: "", local: false, kind: "openai-compatible" as ProviderConfig["kind"] });
  const [error, setError] = useState<string | null>(null);
  return (
    <Panel title="Add provider" hint="Any OpenAI-compatible API or an Ollama server." actions={<Button size="sm" variant="ghost" onClick={onDone}>Cancel</Button>}>
      <div className="row wrap">
        {PRESETS.map((p) => (
          <Button key={p.name} size="sm" onClick={() => setForm({ ...p, id: p.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) })}>{p.name}</Button>
        ))}
      </div>
      <form className="form-grid two" onSubmit={async (e) => {
        e.preventDefault();
        try {
          await api.post("/api/providers", { ...form, enabled: true, timeoutMs: 120000 });
          toast(`${form.name} added. Add its API key under Configure.`, "ok");
          onDone();
        } catch (err) { setError((err as Error).message); }
      }}>
        <Field label="Name"><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required /></Field>
        <Field label="Id" hint="Lowercase letters, digits and dashes."><Input value={form.id} onChange={(e) => setForm({ ...form, id: e.target.value })} required pattern="[a-z0-9][a-z0-9-]*" /></Field>
        <Field label="Base URL"><Input value={form.baseUrl} onChange={(e) => setForm({ ...form, baseUrl: e.target.value })} required type="url" /></Field>
        <Field label="Type">
          <select className="n-input" value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as ProviderConfig["kind"] })}>
            <option value="openai-compatible">OpenAI-compatible</option>
            <option value="ollama">Ollama</option>
          </select>
        </Field>
        <Switch checked={form.local} onChange={(v) => setForm({ ...form, local: v })} label="Runs on my device or network (data stays local)" />
        {error && <p className="form-error">{error}</p>}
        <div><Button variant="primary" type="submit">Add provider</Button></div>
      </form>
    </Panel>
  );
}
