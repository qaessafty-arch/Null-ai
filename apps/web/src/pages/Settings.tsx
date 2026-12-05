import { useEffect, useRef, useState } from "react";
import type { AppEntry, PermissionSettings, Preferences, ScriptEntry } from "@null/shared";
import { Badge, Button, Field, Input, Panel, Skeleton, Switch } from "@null/ui";
import { ConnectForm } from "../components/Connect.tsx";
import { ACCENTS, THEMES, setAppearance, useAppearance } from "../lib/appearance.ts";
import { isDesktop } from "../lib/connection.ts";
import { viewTransition } from "../lib/transitions.ts";
import { useApp } from "../lib/store.tsx";
import { speak, speechOutputSupported } from "../lib/voice.ts";

export default function Settings() {
  const { status, api, disconnect } = useApp();
  return (
    <div className="page stack-lg settings">
      <header className="page-head"><h1>Settings</h1></header>
      <Panel title="Connection" hint={isDesktop() ? "The desktop app runs a private NULL server on this machine." : "This browser talks to a NULL server you run."}>
        {status === "online" && api ? (
          <div className="row-between">
            <span className="row"><Badge tone="ok">Connected</Badge><code>{api.conn.url}</code></span>
            {!isDesktop() && <Button variant="ghost" onClick={disconnect}>Disconnect</Button>}
          </div>
        ) : isDesktop() ? <p className="muted">Starting the local server…</p> : <ConnectForm />}
      </Panel>
      <AppearancePanel />
      {status === "online" && <PreferencesPanel />}
      {status === "online" && <PermissionsPanel />}
      {status === "online" && <IntegrationsPanel />}
    </div>
  );
}

function AppearancePanel() {
  const a = useAppearance();
  // Where the reveal starts: the pointer if the card was clicked, else the card's centre.
  const lastPointer = useRef<{ x: number; y: number } | null>(null);
  const pickTheme = (id: (typeof THEMES)[number]["id"], card: HTMLElement) => {
    const r = card.getBoundingClientRect();
    const origin = lastPointer.current ?? { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    lastPointer.current = null;
    viewTransition(() => setAppearance({ theme: id }), { kind: "theme", ...origin });
  };
  return (
    <Panel title="Appearance" hint="Stored in this browser only. Your server, conversations and providers are not affected.">
      <div className="stack">
        <fieldset className="theme-grid">
          <legend className="sr-only">Theme</legend>
          {THEMES.map((t) => (
            <label key={t.id} className="theme-card" onPointerDown={(e) => (lastPointer.current = { x: e.clientX, y: e.clientY })}>
              <input type="radio" name="theme" value={t.id} checked={a.theme === t.id} onChange={(e) => pickTheme(t.id, e.currentTarget.closest(".theme-card") as HTMLElement)} />
              <span className="theme-swatch" aria-hidden="true">
                {t.swatch.map((c) => <i key={c} style={{ background: c }} />)}
              </span>
              <b>{t.label}</b>
              <small>{t.desc}</small>
            </label>
          ))}
        </fieldset>
        <div className="accent-row" role="group" aria-label="Accent colour">
          <span>Accent</span>
          {ACCENTS.map((c) => (
            <button key={c.id} type="button" className="accent-swatch" aria-pressed={a.accent === c.id} onClick={() => setAppearance({ accent: c.id })} style={{ ["--c" as string]: c.value }}>
              <i aria-hidden="true" />
              {c.label}
            </button>
          ))}
        </div>
        <Switch checked={a.fx} onChange={(v) => setAppearance({ fx: v })} label="Animated backgrounds: the Brutalist grid, the Frost drift and the glow behind the NULL core. They stay still if your system asks for reduced motion." />
      </div>
    </Panel>
  );
}

function PreferencesPanel() {
  const { api, prefs, refreshPrefs, toast } = useApp();
  const [p, setP] = useState<Preferences | null>(prefs);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  useEffect(() => setP(prefs), [prefs]);
  useEffect(() => {
    if (!speechOutputSupported()) return;
    const load = () => setVoices(window.speechSynthesis.getVoices());
    load();
    window.speechSynthesis.addEventListener("voiceschanged", load);
    return () => window.speechSynthesis.removeEventListener("voiceschanged", load);
  }, []);
  if (!p) return <Skeleton height={200} />;
  const save = async () => {
    await api!.put("/api/settings/preferences", p);
    await refreshPrefs();
    toast("Preferences saved.", "ok");
  };
  return (
    <Panel title="Assistant" actions={<Button variant="primary" onClick={save}>Save preferences</Button>}>
      <div className="form-grid two">
        <Field label="Your name" hint="Used in the greeting and shared with the model."><Input value={p.userName} onChange={(e) => setP({ ...p, userName: e.target.value })} maxLength={60} /></Field>
        <Field label="Assistant name"><Input value={p.assistantName} onChange={(e) => setP({ ...p, assistantName: e.target.value })} maxLength={40} /></Field>
        <Field label="Personality">
          <select className="n-input" value={p.personality} onChange={(e) => setP({ ...p, personality: e.target.value as Preferences["personality"] })}>
            <option value="precise">Precise</option>
            <option value="friendly">Friendly</option>
            <option value="terse">Terse</option>
            <option value="mentor">Mentor</option>
          </select>
        </Field>
        <Field label="Voice" hint={speechOutputSupported() ? `${voices.length} voices available on this device` : "Text-to-speech isn't supported here."}>
          <div className="row">
            <select className="n-input" value={p.voiceName ?? ""} onChange={(e) => setP({ ...p, voiceName: e.target.value || null })} disabled={!voices.length}>
              <option value="">System default</option>
              {voices.map((v) => <option key={v.name} value={v.name}>{v.name} ({v.lang}){v.localService ? "" : ", online"}</option>)}
            </select>
            <Button size="sm" onClick={() => speak(`Hello, I'm ${p.assistantName}.`, { voiceName: p.voiceName, rate: p.speechRate })} disabled={!speechOutputSupported()}>Test</Button>
          </div>
        </Field>
        <Field label={`Speech rate: ${p.speechRate.toFixed(1)}×`}><input type="range" min={0.5} max={2} step={0.1} value={p.speechRate} onChange={(e) => setP({ ...p, speechRate: Number(e.target.value) })} /></Field>
        <div className="stack">
          <Switch checked={p.speakResponses} onChange={(v) => setP({ ...p, speakResponses: v })} label="Read responses aloud" />
          <Switch checked={p.toolsEnabled} onChange={(v) => setP({ ...p, toolsEnabled: v })} label="Let the assistant propose actions" />
          <Switch checked={p.useMemory} onChange={(v) => setP({ ...p, useMemory: v })} label="Include saved memory in conversations" />
        </div>
      </div>
      <p className="small muted">Voice uses push-to-talk only. Wake-word listening is not available: NULL never listens in the background.</p>
    </Panel>
  );
}

function PermissionsPanel() {
  const { api, toast } = useApp();
  const [p, setP] = useState<PermissionSettings | null>(null);
  const [root, setRoot] = useState("");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api!.get<PermissionSettings>("/api/settings/permissions").then(setP).catch((e) => setError((e as Error).message));
  }, [api]);
  if (!p) return error ? <p className="form-error">{error}</p> : <Skeleton height={200} />;
  const save = async () => {
    setError(null);
    try {
      setP(await api!.put<PermissionSettings>("/api/settings/permissions", p));
      toast("Permissions saved.", "ok");
    } catch (e) {
      setError((e as Error).message);
    }
  };
  return (
    <Panel title="Permissions" hint="What NULL is allowed to touch. Everything outside this is refused, whatever the assistant asks for." actions={<Button variant="primary" onClick={save}>Save permissions</Button>}>
      {error && <p className="form-error">{error}</p>}
      <h3 className="sub">Authorized folders</h3>
      <ul className="plain-list">
        {p.allowedRoots.map((r) => (
          <li key={r} className="row-between"><code>{r}</code><Button size="sm" variant="ghost" onClick={() => setP({ ...p, allowedRoots: p.allowedRoots.filter((x) => x !== r) })}>Remove</Button></li>
        ))}
        {p.allowedRoots.length === 0 && <li className="muted">None. NULL cannot see any files.</li>}
      </ul>
      <form className="row" onSubmit={(e) => { e.preventDefault(); if (root.trim()) { setP({ ...p, allowedRoots: [...new Set([...p.allowedRoots, root.trim()])] }); setRoot(""); } }}>
        <Input placeholder="Absolute folder path, e.g. C:\Users\you\code" value={root} onChange={(e) => setRoot(e.target.value)} aria-label="Folder to authorize" />
        <Button type="submit">Add folder</Button>
      </form>

      <h3 className="sub">Rules</h3>
      <div className="stack">
        <Switch checked={p.autoApproveReads} onChange={(v) => setP({ ...p, autoApproveReads: v })} label="Let the assistant read inside authorized folders without asking each time" />
        <Switch checked={p.gitWritesEnabled} onChange={(v) => setP({ ...p, gitWritesEnabled: v })} label="Allow git commits and pushes (each still needs your approval; pushes need typed confirmation)" />
        <Switch checked={p.elevatedEnabled} onChange={(v) => setP({ ...p, elevatedEnabled: v })} label="Allow elevated actions (two confirmations each). Leave off unless you need it." />
      </div>

      <h3 className="sub">Approved applications</h3>
      <EntryEditor<AppEntry>
        items={p.allowedApps}
        onChange={(allowedApps) => setP({ ...p, allowedApps })}
        blank={{ id: "", name: "", command: "", args: [], acceptsPath: false }}
        render={(a) => <><b>{a.name}</b> <code className="small">{[a.command, ...a.args].join(" ")}</code>{a.acceptsPath && <small className="muted"> opens paths</small>}</>}
        fields={(a, set) => (
          <>
            <Field label="Id"><Input value={a.id} onChange={(e) => set({ ...a, id: e.target.value })} pattern="[a-z0-9-]{1,40}" required /></Field>
            <Field label="Name"><Input value={a.name} onChange={(e) => set({ ...a, name: e.target.value })} required /></Field>
            <Field label="Executable" hint="Full path, e.g. C:\Program Files\Microsoft VS Code\Code.exe"><Input value={a.command} onChange={(e) => set({ ...a, command: e.target.value })} required /></Field>
            <Field label="Fixed arguments" hint="Space separated."><Input value={a.args.join(" ")} onChange={(e) => set({ ...a, args: e.target.value.split(" ").filter(Boolean) })} /></Field>
            <Switch checked={a.acceptsPath} onChange={(v) => set({ ...a, acceptsPath: v })} label="Can open a file or folder inside authorized folders" />
          </>
        )}
      />

      <h3 className="sub">Approved scripts</h3>
      <EntryEditor<ScriptEntry>
        items={p.approvedScripts}
        onChange={(approvedScripts) => setP({ ...p, approvedScripts })}
        blank={{ id: "", name: "", command: "", args: [], timeoutMs: 300000, risk: "write" }}
        render={(s) => <><b>{s.name}</b> <code className="small">{[s.command, ...s.args].join(" ")}</code>{s.cwd && <small className="muted"> in {s.cwd}</small>}</>}
        fields={(s, set) => (
          <>
            <Field label="Id"><Input value={s.id} onChange={(e) => set({ ...s, id: e.target.value })} pattern="[a-z0-9-]{1,40}" required /></Field>
            <Field label="Name"><Input value={s.name} onChange={(e) => set({ ...s, name: e.target.value })} required /></Field>
            <Field label="Executable" hint="e.g. npm, cargo, or a full path"><Input value={s.command} onChange={(e) => set({ ...s, command: e.target.value })} required /></Field>
            <Field label="Arguments" hint="Space separated. Passed directly, never through a shell."><Input value={s.args.join(" ")} onChange={(e) => set({ ...s, args: e.target.value.split(" ").filter(Boolean) })} /></Field>
            <Field label="Working folder" hint="Must be inside an authorized folder."><Input value={s.cwd ?? ""} onChange={(e) => set({ ...s, cwd: e.target.value || undefined })} /></Field>
            <Field label="Risk">
              <select className="n-input" value={s.risk} onChange={(e) => set({ ...s, risk: e.target.value as ScriptEntry["risk"] })}>
                <option value="read">Read only (e.g. tests, lint)</option>
                <option value="write">Changes files (e.g. build, format)</option>
                <option value="destructive">Destructive (typed confirmation)</option>
              </select>
            </Field>
          </>
        )}
      />
    </Panel>
  );
}

function EntryEditor<T extends { id: string }>({ items, onChange, blank, render, fields }: { items: T[]; onChange: (v: T[]) => void; blank: T; render: (t: T) => React.ReactNode; fields: (t: T, set: (t: T) => void) => React.ReactNode }) {
  const [draft, setDraft] = useState<T | null>(null);
  return (
    <div className="stack">
      <ul className="plain-list">
        {items.map((it) => (
          <li key={it.id} className="row-between"><span>{render(it)}</span><Button size="sm" variant="ghost" onClick={() => onChange(items.filter((x) => x.id !== it.id))}>Remove</Button></li>
        ))}
        {items.length === 0 && <li className="muted">None yet.</li>}
      </ul>
      {draft ? (
        <form className="form-grid two entry-form" onSubmit={(e) => { e.preventDefault(); onChange([...items.filter((x) => x.id !== draft.id), draft]); setDraft(null); }}>
          {fields(draft, setDraft)}
          <div className="row"><Button type="submit" variant="primary">Add</Button><Button variant="ghost" onClick={() => setDraft(null)}>Cancel</Button></div>
        </form>
      ) : (
        <div><Button size="sm" onClick={() => setDraft(blank)}>Add</Button></div>
      )}
    </div>
  );
}

function IntegrationsPanel() {
  const { api, toast } = useApp();
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [token, setToken] = useState("");
  useEffect(() => {
    api!.get<{ configured: boolean }>("/api/integrations/github/status").then((r) => setConfigured(r.configured)).catch(() => setConfigured(false));
  }, [api]);
  return (
    <Panel title="GitHub" hint="Read-only access for project pull requests and CI runs. A fine-grained token with read access is enough.">
      <div className="row">
        <Badge tone={configured ? "ok" : "off"}>{configured ? "Token stored" : "No token (public repositories only)"}</Badge>
      </div>
      <form className="row" onSubmit={async (e) => {
        e.preventDefault();
        try { await api!.put("/api/integrations/github/token", { token }); setToken(""); setConfigured(true); toast("GitHub token stored encrypted.", "ok"); } catch (err) { toast((err as Error).message, "error"); }
      }}>
        <Input type="password" placeholder="GitHub token" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="off" aria-label="GitHub token" />
        <Button type="submit" disabled={token.length < 10}>Save token</Button>
        {configured && <Button variant="ghost" onClick={async () => { await api!.del("/api/integrations/github/token"); setConfigured(false); }}>Remove</Button>}
      </form>
    </Panel>
  );
}
