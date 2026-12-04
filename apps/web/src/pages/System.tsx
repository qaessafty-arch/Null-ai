import { useEffect, useState } from "react";
import type { SystemStats } from "@null/shared";
import { Badge, Button, Panel, Skeleton } from "@null/ui";
import { duration } from "../lib/format.ts";
import { useApi, useApp, useLoad } from "../lib/store.tsx";
import { speechInputSupported } from "../lib/voice.ts";
import { Resources } from "./Home.tsx";

interface Privacy {
  dataDir: string;
  localProviders: Array<{ id: string; name: string; baseUrl: string; enabled: boolean }>;
  cloudProviders: Array<{ id: string; name: string; baseUrl: string; enabled: boolean }>;
  routingMode: string;
  memory: { local: number; cloud: number };
  storedSecrets: number;
  cloudSync: boolean;
  telemetry: boolean;
}

export default function System() {
  const api = useApi();
  const { halted, setHalted, toast, info } = useApp();
  const [stats, setStats] = useState<SystemStats | null>(null);
  const privacy = useLoad((s) => api.get<Privacy>("/api/privacy", s), []);

  useEffect(() => {
    let alive = true;
    const load = () => api.get<SystemStats>("/api/system/stats").then((s) => alive && setStats(s)).catch(() => {});
    void load();
    const t = setInterval(() => document.visibilityState === "visible" && load(), 3000);
    return () => { alive = false; clearInterval(t); };
  }, [api]);

  return (
    <div className="page stack-lg">
      <header className="page-head"><h1>System</h1></header>
      <div className="two-col">
        <Panel title="Emergency stop" hint="Cancels every running action, chat stream and workflow, and refuses new ones until you resume.">
          <div className="emergency">
            <Badge tone={halted ? "bad" : "ok"}>{halted ? "Halted" : "Operating normally"}</Badge>
            <Button variant={halted ? "approve" : "danger"} onClick={async () => {
              try {
                await api.post(halted ? "/api/system/resume" : "/api/system/emergency-stop");
                setHalted(!halted);
                toast(halted ? "NULL resumed." : "Emergency stop active.", halted ? "ok" : "error");
              } catch (e) { toast((e as Error).message, "error"); }
            }}>{halted ? "Resume NULL" : "Stop everything now"}</Button>
          </div>
        </Panel>
        <Panel title="Backup" hint="A consistent snapshot of conversations, memory, projects, workflows and audit.">
          <Button onClick={async () => { const r = await api.post<{ file: string }>("/api/backup"); toast(`Backup written to ${r.file}`, "ok"); }}>Create backup</Button>
        </Panel>
      </div>
      <Panel title="Resources" hint={stats ? `${stats.hostname}, ${stats.platform} ${stats.release}, up ${duration(stats.uptimeSec)}` : undefined}>
        {!stats ? <Skeleton height={100} /> : (
          <>
            <Resources s={stats} />
            <p className="small muted">{stats.cpu.model}, {stats.cpu.cores} cores{stats.cpu.loadAvg.some((l) => l > 0) ? `, load ${stats.cpu.loadAvg.map((l) => l.toFixed(2)).join(" / ")}` : ""}</p>
          </>
        )}
      </Panel>
      <Panel title="Privacy" hint="Computed from your current configuration.">
        {!privacy.data ? <Skeleton height={140} /> : (
          <div className="privacy">
            <section>
              <h3 className="sub">Stays on this device</h3>
              <ul className="plain-list">
                <li>Conversations, memory ({privacy.data.memory.local} items), projects, workflows and the audit log, in <code>{privacy.data.dataDir}</code></li>
                <li>API keys ({privacy.data.storedSecrets} stored), encrypted with a key kept outside the database. They are never sent to the browser.</li>
                <li>File contents NULL reads, unless they are part of a prompt sent to a cloud model.</li>
                {privacy.data.localProviders.map((p) => <li key={p.id}>Prompts to {p.name} ({p.baseUrl}){p.enabled ? "" : ", disabled"}</li>)}
              </ul>
            </section>
            <section>
              <h3 className="sub">Can leave this device</h3>
              <ul className="plain-list">
                {privacy.data.cloudProviders.length === 0 ? <li>No cloud AI provider is configured.</li> : privacy.data.cloudProviders.map((p) => <li key={p.id}>Prompts, attachments and tool results in conversations routed to <b>{p.name}</b> ({p.baseUrl}){p.enabled ? "" : ", currently disabled"}</li>)}
                <li>Routing mode is <b>{privacy.data.routingMode.replace("-", " ")}</b>{privacy.data.routingMode === "local-only" ? ", so nothing is sent to cloud providers." : "."}</li>
                {speechInputSupported() && <li>Voice input uses your browser's speech service. In Chrome and Edge, audio is processed by the browser vendor's servers.</li>}
                <li>GitHub requests, only when you open a project linked to a repository.</li>
              </ul>
            </section>
            <section>
              <h3 className="sub">Never</h3>
              <ul className="plain-list">
                <li>Telemetry or analytics: {privacy.data.telemetry ? "on" : "none"}.</li>
                <li>Cloud memory sync: {privacy.data.cloudSync ? "on" : "not enabled"}.</li>
                <li>Secrets in memory: rejected on save.</li>
              </ul>
            </section>
          </div>
        )}
      </Panel>
      {info && <p className="small muted">NULL {info.version}, {info.mode} mode</p>}
    </div>
  );
}
