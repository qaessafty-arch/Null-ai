import { useState } from "react";
import { PROVIDER_PRESETS, goodFits, isChatModel, isPaid, presetBaseUrl, type ModelInfo, type Preferences, type ProviderConfig, type ProviderHealth, type ProviderPreset, type RateLimits, type RoutingMode } from "@null/shared";
import { Badge, Button, EmptyState, Field, Input, Panel, Skeleton, Switch } from "@null/ui";
import { bytes } from "../lib/format.ts";
import { useApi, useApp, useLoad } from "../lib/store.tsx";
import { PROFILES } from "../lib/profiles.ts";
import { ProviderBadge } from "./Home.tsx";

interface SpeedRow { providerId: string; model: string; firstTokenMs: number; samples: number }
type ProviderRow = ProviderConfig & { health: ProviderHealth | null; limits?: RateLimits | null; speed?: SpeedRow[] };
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
  const savePrefs = async (patch: Partial<Preferences>, message = "Routing updated.") => {
    if (!prefs) return;
    await api.put("/api/settings/preferences", { ...prefs, ...patch });
    await refreshPrefs();
    toast(message, "ok");
  };

  const totals = (usage.data ?? []).reduce<Record<string, UsageRow>>((acc, u) => {
    const k = `${u.providerId}/${u.model}`;
    const cur = acc[k] ?? { ...u, requests: 0, errors: 0, promptTokens: 0, completionTokens: 0 };
    acc[k] = { ...cur, requests: cur.requests + u.requests, errors: cur.errors + u.errors, promptTokens: cur.promptTokens + u.promptTokens, completionTokens: cur.completionTokens + u.completionTokens };
    return acc;
  }, {});
  const existing = new Set((providers.data ?? []).map((p) => p.id));

  return (
    <div className="page stack-lg">
      <header className="page-head">
        <h1>Models</h1>
        <div className="row">
          <Button onClick={refresh} disabled={checking}>{checking ? "Checking…" : "Check providers"}</Button>
          <Button variant="primary" onClick={() => setAdding((a) => !a)} aria-expanded={adding}>{adding ? "Close" : "Add provider"}</Button>
        </div>
      </header>

      {adding && <AddProvider existing={existing} onDone={() => { setAdding(false); providers.reload(); }} />}

      <Panel title="Providers" hint="Models, prices and limits come from each provider's own answers. Nothing here is estimated.">
        {providers.loading && !providers.data ? <Skeleton height={80} /> : providers.data?.length === 0 ? <EmptyState title="No providers" /> : (
          <div className="stack">
            {providers.data?.map((p) => <ProviderCard key={p.id} p={p} onChanged={providers.reload} />)}
          </div>
        )}
      </Panel>

      <div className="two-col">
        <Panel title="Default profile" hint="What NULL optimizes for when you don't choose in the chat.">
          <fieldset className="radio-list">
            <legend className="sr-only">Default profile</legend>
            {PROFILES.map(([v, label, desc]) => (
              <label key={v}>
                <input type="radio" name="profile" checked={(prefs?.routingProfile ?? "automatic") === v} onChange={() => savePrefs({ routingProfile: v })} />
                <span><b>{label}</b><small>{desc}</small></span>
              </label>
            ))}
          </fieldset>
        </Panel>
        <Panel title="Routing" hint="Which models Automatic, Fast, Smart and Coding may use.">
          <fieldset className="radio-list">
            <legend className="sr-only">Routing mode</legend>
            {MODES.map(([m, label, desc]) => (
              <label key={m}>
                <input type="radio" name="mode" checked={prefs?.routingMode === m} onChange={() => savePrefs({ routingMode: m })} />
                <span><b>{label}</b><small>{desc}</small></span>
              </label>
            ))}
          </fieldset>
          <div className="stack">
            <Switch checked={prefs?.allowFallback ?? true} onChange={(v) => savePrefs({ allowFallback: v })} label="Fall back to another model if the chosen one is unreachable (reported in the chat)" />
            <Switch
              checked={prefs?.allowPaidModels ?? false}
              onChange={(v) => savePrefs({ allowPaidModels: v }, v ? "Paid models may now be chosen automatically." : "Paid models are used only when you pick them.")}
              label="Let NULL choose models the provider reports as paid. Off: they run only when you pick one yourself."
            />
          </div>
        </Panel>
      </div>

      <FitsPanel providers={providers.data ?? []} />

      <Panel title="Local models for this machine" hint={rec.data?.reason}>
        {rec.data ? (
          <>
            <p className="muted">Suggested Ollama models that should run acceptably here without assuming a GPU. NULL does not download anything automatically.</p>
            <ul className="plain-list">{rec.data.models.map((m) => <li key={m}><code>ollama pull {m}</code></li>)}</ul>
          </>
        ) : <Skeleton height={60} />}
      </Panel>

      <Panel title="Usage, last 30 days" hint="Token counts as reported by providers. Some OpenAI-compatible servers report none.">
        {Object.keys(totals).length === 0 ? <p className="muted">No requests yet.</p> : (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Model</th><th>Requests</th><th>Errors</th><th>Prompt tokens</th><th>Output tokens</th></tr></thead>
              <tbody>
                {Object.entries(totals).map(([k, u]) => (
                  <tr key={k}><td>{k}</td><td>{u.requests}</td><td>{u.errors}</td><td>{u.promptTokens.toLocaleString()}</td><td>{u.completionTokens.toLocaleString()}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </div>
  );
}

const LOOPBACK = /^https?:\/\/(127\.\d+\.\d+\.\d+|localhost|\[::1\])(:|\/|$)/;

/**
 * Which listed models suit each profile. Matches come only from models a provider reports
 * right now; a profile with none says so instead of suggesting a name.
 */
function FitsPanel({ providers }: { providers: ProviderRow[] }) {
  const names = new Map(providers.map((p) => [p.id, p.name]));
  const live = providers.filter((p) => p.enabled && p.health?.status === "online");
  const all = live.flatMap((p) => (p.health?.models ?? []).filter(isChatModel).map((m) => ({ ...m, local: p.local, loopback: LOOPBACK.test(p.baseUrl) })));
  const local = all.filter((m) => m.local);
  const rows: Array<{ label: string; note: string; picks: ModelInfo[] }> = [
    { label: "Fast", note: "Smallest listed models.", picks: goodFits("fast", all) },
    { label: "Smart", note: "Largest listed models.", picks: goodFits("smart", all) },
    { label: "Coding", note: "Models with a code name.", picks: goodFits("coding", all) },
    { label: "Private", note: "Models on this device or your network.", picks: local.slice(0, 3) },
    { label: "Offline", note: "Models on this computer only.", picks: local.filter((m) => m.loopback).slice(0, 3) },
  ];
  return (
    <Panel title="Good fits right now" hint="Chosen by name from the models your providers list today. NULL keeps no fixed model list, so an entry appears only when a provider reports it.">
      {live.length === 0 ? <p className="muted">No provider is online yet. Check the providers above.</p> : (
        <ul className="fit-list">
          {rows.map((r) => (
            <li key={r.label}>
              <b>{r.label}</b>
              <small className="muted">{r.note}</small>
              {r.picks.length === 0 ? <span className="muted small">None listed right now.</span> : (
                <span className="fit-picks">
                  {r.picks.map((m) => (
                    <code key={`${m.providerId}/${m.id}`} title={names.get(m.providerId) ?? m.providerId}>
                      {m.id}
                      {isPaid(m) && <em> · paid</em>}
                    </code>
                  ))}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

/** "Free", "$3 in / $15 out per 1M tokens", or nothing when the provider reports no price. */
export function priceLabel(m: ModelInfo): string | null {
  if (!m.pricing) return null;
  const { promptPerMTok: i, completionPerMTok: o } = m.pricing;
  if (i === 0 && o === 0) return "Free";
  const usd = (n: number) => `$${n < 1 ? n.toFixed(2).replace(/0$/, "") : +n.toFixed(2)}`;
  return `${usd(i)} in, ${usd(o)} out per 1M tokens`;
}

export function contextLabel(n?: number): string | null {
  if (!n) return null;
  return n >= 1_000_000 ? `${+(n / 1_000_000).toFixed(1)}M context` : `${Math.round(n / 1000)}K context`;
}

export function limitsLabel(l: RateLimits): string[] {
  const out: string[] = [];
  if (l.requestsRemaining !== undefined) out.push(`${l.requestsRemaining.toLocaleString()}${l.requestsLimit !== undefined ? ` of ${l.requestsLimit.toLocaleString()}` : ""} requests left${l.resetRequests ? `, resets in ${l.resetRequests}` : ""}`);
  if (l.tokensRemaining !== undefined) out.push(`${l.tokensRemaining.toLocaleString()}${l.tokensLimit !== undefined ? ` of ${l.tokensLimit.toLocaleString()}` : ""} tokens left${l.resetTokens ? `, resets in ${l.resetTokens}` : ""}`);
  if (l.retryAfterSeconds !== undefined) out.push(`asked to wait ${l.retryAfterSeconds} s`);
  return out;
}

const SHOWN = 8;

function ProviderCard({ p, onChanged }: { p: ProviderRow; onChanged: () => void }) {
  const api = useApi();
  const { prefs, refreshPrefs, toast } = useApp();
  const [key, setKey] = useState("");
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState("");
  const [all, setAll] = useState(false);
  const setDefault = async (model: string) => {
    if (!prefs) return;
    await api.put("/api/settings/preferences", { ...prefs, defaultProviderId: p.id, defaultModel: model });
    await refreshPrefs();
    toast(`Default model set to ${model}.`, "ok");
  };
  const models = p.health?.models ?? [];
  const q = filter.trim().toLowerCase();
  const matching = q ? models.filter((m) => m.id.toLowerCase().includes(q) || (q === "free" && priceLabel(m) === "Free")) : models;
  const visible = all || q ? matching : matching.slice(0, SHOWN);
  const freeCount = models.filter((m) => priceLabel(m) === "Free").length;
  const fastest = p.speed?.length ? [...p.speed].sort((a, b) => a.firstTokenMs - b.firstTokenMs)[0] : undefined;
  const limits = p.limits ? limitsLabel(p.limits) : [];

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
      {(fastest || limits.length > 0 || p.health?.latencyMs != null) && (
        <dl className="provider-facts">
          {p.health?.latencyMs != null && <div><dt>Model list</dt><dd>answered in {p.health.latencyMs} ms</dd></div>}
          {fastest && <div><dt>First word</dt><dd>{fastest.firstTokenMs.toLocaleString()} ms with {fastest.model} ({fastest.samples} {fastest.samples === 1 ? "reply" : "replies"})</dd></div>}
          {limits.length > 0 && <div><dt>Limits now</dt><dd>{limits.join("; ")}</dd></div>}
        </dl>
      )}
      {p.health?.error && <p className="small form-error">{p.health.error}{p.kind === "ollama" && p.health.status === "offline" ? <> Start Ollama with <code>ollama serve</code>.</> : null}{p.health.status === "unauthorized" ? " Check the API key under Configure." : null}</p>}
      {models.length > 0 && (
        <>
          {models.length > SHOWN && (
            <div className="model-tools">
              <Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={`Filter ${models.length} models`} aria-label={`Filter ${p.name} models`} />
              {freeCount > 0 && <small className="muted">{freeCount} reported free; type "free" to list them</small>}
            </div>
          )}
          <ul className="model-list">
            {visible.map((m) => {
              const isDefault = prefs?.defaultProviderId === p.id && prefs.defaultModel === m.id;
              const price = priceLabel(m);
              return (
                <li key={m.id}>
                  <span>{m.id}{price && <em className="price" data-free={price === "Free" || undefined}>{price}</em>}</span>
                  <small className="muted">{[m.parameterSize, m.quantization, m.sizeBytes ? bytes(m.sizeBytes) : null, contextLabel(m.contextLength)].filter(Boolean).join(", ")}</small>
                  {isDefault ? <Badge tone="arc">Default</Badge> : <Button size="sm" variant="ghost" onClick={() => setDefault(m.id)}>Make default</Button>}
                </li>
              );
            })}
          </ul>
          {q && matching.length === 0 && <p className="small muted">No model matches "{filter}".</p>}
          {!q && matching.length > SHOWN && (
            <Button size="sm" variant="ghost" onClick={() => setAll((a) => !a)}>{all ? "Show fewer" : `Show all ${matching.length} models`}</Button>
          )}
        </>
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
                await api.post("/api/providers/refresh").catch(() => {});
                onChanged();
              } catch (err) { toast((err as Error).message, "error"); }
            }}>
              <Input type="password" placeholder={p.hasApiKey ? "Key stored. Enter a new one to replace it" : "API key"} value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" aria-label="API key" />
              <Button type="submit" disabled={key.length < 8}>Save key</Button>
              {p.hasApiKey && <Button variant="ghost" onClick={async () => { await api.del(`/api/providers/${p.id}/key`); onChanged(); }}>Remove key</Button>}
            </form>
          )}
          <div className="row">
            <Switch checked={p.enabled} onChange={async (v) => { const { hasApiKey: _h, health: _x, limits: _l, speed: _s, ...rest } = p; await api.put(`/api/providers/${p.id}`, { ...rest, enabled: v }); onChanged(); }} label="Enabled" />
            <Button size="sm" variant="ghost" onClick={async () => { if (confirm(`Remove ${p.name}? Its stored key is deleted.`)) { await api.del(`/api/providers/${p.id}`); onChanged(); } }}>Remove provider</Button>
          </div>
        </div>
      )}
    </article>
  );
}

function AddProvider({ existing, onDone }: { existing: Set<string>; onDone: () => void }) {
  const [preset, setPreset] = useState<ProviderPreset | "custom" | null>(null);
  return (
    <Panel title="Add provider" hint="Pick a service. Keys are stored encrypted on your NULL server and never sent to this browser again." actions={<Button size="sm" variant="ghost" onClick={onDone}>Cancel</Button>}>
      <div className="preset-grid" role="list">
        {PROVIDER_PRESETS.map((p) => (
          <button key={p.id} type="button" role="listitem" className="preset" aria-pressed={preset !== "custom" && preset?.id === p.id} onClick={() => setPreset(p)} disabled={existing.has(p.id)}>
            <b>{p.name}</b>
            <small>{existing.has(p.id) ? "Already added" : p.local ? "On your device or network" : "Cloud"}</small>
          </button>
        ))}
        <button type="button" role="listitem" className="preset" aria-pressed={preset === "custom"} onClick={() => setPreset("custom")}>
          <b>Other</b>
          <small>Any OpenAI-compatible API or Ollama server</small>
        </button>
      </div>
      {preset === "custom" ? <CustomProvider onDone={onDone} /> : preset ? <PresetForm key={preset.id} preset={preset} onDone={onDone} /> : null}
    </Panel>
  );
}

function PresetForm({ preset, onDone }: { preset: ProviderPreset; onDone: () => void }) {
  const api = useApi();
  const { toast } = useApp();
  const [key, setKey] = useState("");
  const [accountId, setAccountId] = useState("");
  const [baseUrl, setBaseUrl] = useState(preset.needsAccountId ? "" : preset.baseUrl);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    let url = baseUrl;
    try {
      if (preset.needsAccountId) url = presetBaseUrl(preset, accountId);
    } catch (err) {
      setError((err as Error).message);
      return;
    }
    setBusy(true);
    try {
      await api.post("/api/providers", { id: preset.id, name: preset.name, kind: preset.kind, baseUrl: url, local: preset.local, enabled: true, timeoutMs: 120000 });
      if (preset.needsKey && key) await api.put(`/api/providers/${preset.id}/key`, { apiKey: key });
      const health = await api.post<ProviderHealth[]>("/api/providers/refresh");
      const h = health.find((x) => x.providerId === preset.id);
      if (h?.status === "online") toast(`${preset.name} connected: ${h.models.length} model${h.models.length === 1 ? "" : "s"} available.`, "ok");
      else toast(`${preset.name} added, but it didn't answer: ${h?.error ?? "not checked"}`, "error");
      onDone();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="preset-form" onSubmit={submit}>
      <p className="muted">{preset.note}</p>
      {preset.needsAccountId && (
        <Field label="Cloudflare account ID" hint="32 letters and digits, from the dashboard's account home.">
          <Input value={accountId} onChange={(e) => setAccountId(e.target.value)} required autoComplete="off" spellCheck={false} />
        </Field>
      )}
      {!preset.needsAccountId && preset.local && (
        <Field label="Address"><Input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} required type="url" /></Field>
      )}
      {preset.needsKey && (
        <Field label={preset.keyLabel ?? "API key"} hint={preset.keyUrl ? undefined : "From the provider's dashboard."}>
          <Input type="password" value={key} onChange={(e) => setKey(e.target.value)} required minLength={8} autoComplete="off" />
        </Field>
      )}
      {preset.keyUrl && (
        <p className="small muted">
          Create a key at <a href={preset.keyUrl} target="_blank" rel="noreferrer noopener">{new URL(preset.keyUrl).host}</a>. Prompts you send through {preset.name} go to that service.
        </p>
      )}
      {error && <p className="form-error">{error}</p>}
      <div><Button variant="primary" type="submit" disabled={busy}>{busy ? "Connecting…" : `Connect ${preset.name}`}</Button></div>
    </form>
  );
}

function CustomProvider({ onDone }: { onDone: () => void }) {
  const api = useApi();
  const { toast } = useApp();
  const [form, setForm] = useState({ id: "", name: "", baseUrl: "", local: false, kind: "openai-compatible" as ProviderConfig["kind"] });
  const [error, setError] = useState<string | null>(null);
  return (
    <form className="form-grid two" onSubmit={async (e) => {
      e.preventDefault();
      try {
        await api.post("/api/providers", { ...form, enabled: true, timeoutMs: 120000 });
        toast(`${form.name} added. Add its API key under Configure if it needs one.`, "ok");
        onDone();
      } catch (err) { setError((err as Error).message); }
    }}>
      <Field label="Name"><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value, id: form.id || e.target.value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) })} required /></Field>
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
  );
}
