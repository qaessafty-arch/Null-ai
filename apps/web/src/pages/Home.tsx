import { useCallback, useEffect, useRef, useState } from "react";
import type { AuditEntry, ProviderConfig, ProviderHealth, SystemStats } from "@null/shared";
import { Badge, Button, EmptyState, Meter, NullCore, Panel, Skeleton } from "@null/ui";
import { ActionCard } from "../components/ActionCard.tsx";
import { LiveChart, type Sample } from "../components/LiveChart.tsx";
import { Icon } from "../components/icons.tsx";
import { ago, bytes, greeting } from "../lib/format.ts";
import { navigate } from "../lib/router.ts";
import { useApp } from "../lib/store.tsx";
import { prefersReducedMotion } from "../lib/transitions.ts";
import { usePushToTalk } from "../lib/voice.ts";

/** The entrance plays on the first Home visit of a browser session, not on every return. */
const INTRO_KEY = "null.intro";
let introPending = (() => {
  try {
    return !sessionStorage.getItem(INTRO_KEY) && !prefersReducedMotion();
  } catch {
    return false;
  }
})();

type ProviderRow = ProviderConfig & { health: ProviderHealth | null };

const SAMPLE_MS = 2500;
const WINDOW_MS = 2 * 60_000;

const QUICK = [
  { label: "Summarize my git changes", prompt: "Look at the git status of my active project and summarize what changed." },
  { label: "What's using my disk?", prompt: "Check system information and tell me how much storage and memory I have left." },
  { label: "Plan my next task", prompt: "Help me break down the next task I'm working on into concrete steps." },
];

export default function Home() {
  const { api, status, prefs, assistant, actions, runs, liveEvents } = useApp();
  const [command, setCommand] = useState("");
  const [intro] = useState(introPending);
  useEffect(() => {
    if (!intro) return;
    introPending = false;
    try {
      sessionStorage.setItem(INTRO_KEY, "1");
    } catch {
      /* storage blocked: the entrance may play again next visit */
    }
  }, [intro]);
  const [stats, setStats] = useState<SystemStats | null>(null);
  // Rolling window of real samples, kept in this tab only.
  const history = useRef<{ cpu: Sample[]; mem: Sample[] }>({ cpu: [], mem: [] });
  const [providers, setProviders] = useState<ProviderRow[] | null>(null);
  const [audit, setAudit] = useState<AuditEntry[] | null>(null);

  const ask = useCallback((text: string) => {
    if (!text.trim()) return;
    sessionStorage.setItem("null.prefill.send", text.trim());
    navigate("assistant", "new");
  }, []);
  const voice = usePushToTalk(ask);

  useEffect(() => {
    if (!api || status !== "online") return;
    let alive = true;
    const load = () =>
      api
        .get<SystemStats>("/api/system/stats")
        .then((s) => {
          if (!alive) return;
          const t = Date.parse(s.sampledAt);
          const h = history.current;
          const cut = t - WINDOW_MS - 5000;
          if (s.cpu.usagePercent !== null) h.cpu = [...h.cpu.filter((x) => x.t > cut), { t, v: s.cpu.usagePercent }];
          h.mem = [...h.mem.filter((x) => x.t > cut), { t, v: (s.memory.usedBytes / s.memory.totalBytes) * 100 }];
          setStats(s);
        })
        .catch(() => {});
    void load();
    api.get<ProviderRow[]>("/api/providers").then((p) => alive && setProviders(p)).catch(() => setProviders([]));
    const t = setInterval(() => document.visibilityState === "visible" && load(), SAMPLE_MS);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [api, status]);

  useEffect(() => {
    if (!api || status !== "online") return;
    api.get<AuditEntry[]>("/api/audit?limit=8").then(setAudit).catch(() => setAudit([]));
  }, [api, status, liveEvents]);

  const pending = actions.filter((a) => a.status === "pending");
  const running = actions.filter((a) => a.status === "running");
  const coreState = voice.listening ? "listening" : running.length ? "executing" : assistant;
  const connected = status === "online";

  return (
    <div className="page home">
      <section className="home-hero" aria-label="Command" data-intro={intro || undefined}>
        <div className="home-core">
          <NullCore state={coreState} level={voice.level} size={300} intro={intro} />
        </div>
        <div className="home-command">
          <h1 className="greeting">
            {greeting(prefs?.userName ?? "").split(" ").map((word, i, all) => (
              <span key={i}>
                <span className="w" style={{ ["--w" as string]: i }}>{word}</span>
                {i < all.length - 1 ? " " : ""}
              </span>
            ))}
          </h1>
          <p className="muted">
            {connected
              ? pending.length
                ? `${pending.length} action${pending.length > 1 ? "s are" : " is"} waiting for your decision.`
                : "Ask, plan, or hand off a task. Nothing touches your system without your approval."
              : "Connect a NULL server to start. Settings has the details."}
          </p>
          <form
            className="command-bar"
            onSubmit={(e) => {
              e.preventDefault();
              ask(command);
            }}
          >
            <label htmlFor="home-command" className="sr-only">Command</label>
            <input id="home-command" value={voice.listening ? voice.interim : command} onChange={(e) => setCommand(e.target.value)} placeholder={voice.listening ? "Listening…" : "What should NULL do?"} disabled={!connected} autoComplete="off" />
            <button
              type="button"
              className="mic"
              data-active={voice.listening || undefined}
              disabled={!connected || !voice.supported}
              title={voice.supported ? "Hold to talk" : "Voice input isn't supported in this browser"}
              aria-label="Hold to talk"
              onPointerDown={() => void voice.start()}
              onPointerUp={voice.stop}
              onPointerLeave={() => voice.listening && voice.stop()}
              onKeyDown={(e) => e.key === " " && !voice.listening && void voice.start()}
              onKeyUp={(e) => e.key === " " && voice.stop()}
            >
              <Icon name="mic" />
            </button>
            <button type="submit" className="send" disabled={!connected || !command.trim()} aria-label="Send">
              <Icon name="send" />
            </button>
          </form>
          {voice.error && <p className="form-error">{voice.error}</p>}
          <div className="quick">
            {QUICK.map((q, i) => (
              <button key={q.label} className="quick-chip" style={{ ["--c" as string]: i }} onClick={() => ask(q.prompt)} disabled={!connected}>
                {q.label}
              </button>
            ))}
          </div>
        </div>
      </section>

      <div className="home-grid">
        <Panel title="Needs you" className="span-2">
          {pending.length === 0 && running.length === 0 && runs.length === 0 ? (
            <p className="muted">Nothing is waiting. Approval requests and running tasks show up here as they happen.</p>
          ) : (
            <div className="stack">
              {pending.slice(0, 3).map((a) => <ActionCard key={a.id} action={a} compact />)}
              {running.map((a) => <ActionCard key={a.id} action={a} compact />)}
              {runs.map((r) => (
                <a key={r.id} className="run-row" href="#/automations">
                  <span>Workflow run {r.trigger}</span>
                  <Badge tone={r.status === "awaiting_approval" ? "wait" : "arc"}>{r.status === "awaiting_approval" ? "Waiting for you" : "Running"}</Badge>
                </a>
              ))}
              {pending.length > 3 && <Button variant="ghost" onClick={() => navigate("activity")}>See all {pending.length}</Button>}
            </div>
          )}
        </Panel>

        <Panel title="AI providers" actions={<Button size="sm" variant="ghost" onClick={() => navigate("models")}>Manage</Button>}>
          {!connected ? (
            <p className="muted">Unavailable without a server.</p>
          ) : !providers ? (
            <StatSkeleton />
          ) : providers.length === 0 ? (
            <EmptyState title="No providers yet" action={<Button onClick={() => navigate("models")}>Add a provider</Button>} />
          ) : (
            <ul className="plain-list">
              {providers.map((p) => (
                <li key={p.id} className="row-between">
                  <span>
                    {p.name}
                    <small className="muted">
                      {" "}
                      {p.local ? "on this device" : "cloud"}
                      {p.health?.status === "online" && p.health.latencyMs !== null ? `, answered in ${p.health.latencyMs} ms` : ""}
                    </small>
                  </span>
                  <ProviderBadge p={p} />
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel title="This machine" className="span-2" hint={stats ? `${stats.hostname}, ${stats.platform} ${stats.arch}` : undefined} actions={<Button size="sm" variant="ghost" onClick={() => navigate("system")}>Details</Button>}>
          {!connected ? (
            <p className="muted">Unavailable without a server.</p>
          ) : !stats ? (
            <StatSkeleton />
          ) : (
            <div className="stack">
              <div className="live-pair">
                <LiveChart title="CPU" samples={history.current.cpu} windowMs={WINDOW_MS} />
                <LiveChart title="Memory" samples={history.current.mem} windowMs={WINDOW_MS} />
              </div>
              <Resources s={stats} />
            </div>
          )}
        </Panel>

        <Panel title="Recent activity" actions={<Button size="sm" variant="ghost" onClick={() => navigate("activity")}>Open log</Button>}>
          {!connected ? (
            <p className="muted">Unavailable without a server.</p>
          ) : !audit ? (
            <StatSkeleton />
          ) : audit.length === 0 ? (
            <p className="muted">No activity yet. Every action NULL proposes or runs is recorded here.</p>
          ) : (
            <ul className="plain-list activity-list">
              {audit.map((a) => (
                <li key={a.id}>
                  <span>{a.summary}</span>
                  <small className="muted">{ago(a.at)}</small>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </div>
  );
}

export function ProviderBadge({ p }: { p: ProviderRow }) {
  if (!p.enabled) return <Badge tone="off">Disabled</Badge>;
  const h = p.health;
  if (!h || h.status === "unknown") return <Badge tone="off">Not checked</Badge>;
  if (h.status === "online") return <Badge tone="ok" title={`${h.latencyMs} ms`}>{h.models.length} model{h.models.length === 1 ? "" : "s"}</Badge>;
  if (h.status === "unauthorized") return <Badge tone="bad">Key rejected</Badge>;
  return <Badge tone="bad" title={h.error}>{h.status === "offline" ? "Offline" : "Error"}</Badge>;
}

function StatSkeleton() {
  return (
    <div className="stack">
      <Skeleton height={12} />
      <Skeleton height={12} width="80%" />
      <Skeleton height={12} width="60%" />
    </div>
  );
}

export function Resources({ s }: { s: SystemStats }) {
  const mem = (s.memory.usedBytes / s.memory.totalBytes) * 100;
  return (
    <dl className="resources">
      <div>
        <dt>CPU</dt>
        <dd>{s.cpu.usagePercent === null ? "measuring…" : `${s.cpu.usagePercent}%`}</dd>
        <Meter value={s.cpu.usagePercent} label="CPU usage" />
      </div>
      <div>
        <dt>Memory</dt>
        <dd>
          {bytes(s.memory.usedBytes)} of {bytes(s.memory.totalBytes)}
        </dd>
        <Meter value={mem} label="Memory usage" />
      </div>
      {s.storage.map((d) => (
        <div key={d.path}>
          <dt>Disk {d.path}</dt>
          <dd>{bytes(d.freeBytes)} free</dd>
          <Meter value={((d.totalBytes - d.freeBytes) / d.totalBytes) * 100} label={`Disk ${d.path} usage`} />
        </div>
      ))}
    </dl>
  );
}
