import { useState } from "react";
import type { AuditEntry } from "@null/shared";
import { Badge, Button, EmptyState, Panel, Skeleton } from "@null/ui";
import { ActionCard } from "../components/ActionCard.tsx";
import { VirtualList } from "../components/VirtualList.tsx";
import { useApi, useApp, useLoad } from "../lib/store.tsx";

interface LogRecord { at: string; level: string; scope: string; message: string }

export default function Activity() {
  const api = useApi();
  const { actions, liveEvents } = useApp();
  const [tab, setTab] = useState<"audit" | "logs">("audit");
  const audit = useLoad((s) => api.get<AuditEntry[]>("/api/audit?limit=1000", s), [liveEvents]);
  const logs = useLoad((s) => api.get<LogRecord[]>("/api/logs", s), [tab]);
  const pending = actions.filter((a) => a.status === "pending" || a.status === "approved" || a.status === "running");

  return (
    <div className="page stack-lg">
      <header className="page-head"><h1>Activity</h1></header>
      <Panel title="Waiting for you" hint="Approve or deny what NULL wants to do.">
        {pending.length === 0 ? <p className="muted">Nothing is waiting.</p> : <div className="stack">{pending.map((a) => <ActionCard key={a.id} action={a} />)}</div>}
      </Panel>
      <Panel
        title={tab === "audit" ? "Audit trail" : "Server log"}
        hint={tab === "audit" ? "Every proposal, approval, denial and result. Stored locally." : "Recent server messages, secrets redacted."}
        actions={
          <div className="row" role="tablist">
            <Button size="sm" variant={tab === "audit" ? "primary" : "ghost"} role="tab" aria-selected={tab === "audit"} onClick={() => setTab("audit")}>Audit trail</Button>
            <Button size="sm" variant={tab === "logs" ? "primary" : "ghost"} role="tab" aria-selected={tab === "logs"} onClick={() => setTab("logs")}>Server log</Button>
          </div>
        }
      >
        {tab === "audit" ? (
          audit.loading && !audit.data ? <Skeleton height={200} /> : !audit.data?.length ? <EmptyState title="No activity recorded yet" /> : (
            <VirtualList
              items={audit.data}
              getKey={(a) => a.id}
              estimate={52}
              height="min(60vh, 560px)"
              render={(a) => (
                <div className="audit-row">
                  <time dateTime={a.at}>{new Date(a.at).toLocaleString()}</time>
                  <Badge tone={a.kind.includes("failed") || a.kind.includes("denied") ? "bad" : a.kind.includes("pending") ? "wait" : a.kind.includes("succeeded") ? "ok" : "off"}>{a.kind.replace("action.", "")}</Badge>
                  <span>{a.summary}</span>
                  <small className="muted">{a.actor}</small>
                </div>
              )}
            />
          )
        ) : !logs.data?.length ? <p className="muted">No log messages.</p> : (
          <VirtualList items={[...logs.data].reverse()} getKey={(l) => l.at + l.message} estimate={36} height="min(60vh, 560px)" render={(l) => (
            <div className="audit-row" data-level={l.level}>
              <time>{new Date(l.at).toLocaleTimeString()}</time>
              <Badge tone={l.level === "error" ? "bad" : l.level === "warn" ? "wait" : "off"}>{l.level}</Badge>
              <span>{l.message}</span>
              <small className="muted">{l.scope}</small>
            </div>
          )} />
        )}
      </Panel>
    </div>
  );
}
