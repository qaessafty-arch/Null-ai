import { useState } from "react";
import type { ActionRequest } from "@null/shared";
import { Badge, Button, type Tone } from "@null/ui";
import { useApp } from "../lib/store.tsx";

const STATUS_TONE: Record<ActionRequest["status"], Tone> = {
  pending: "wait",
  approved: "arc",
  running: "arc",
  succeeded: "ok",
  denied: "off",
  cancelled: "off",
  failed: "bad",
  timeout: "bad",
};

const RISK_COPY: Record<ActionRequest["risk"], string> = {
  read: "Reads data",
  write: "Changes data",
  destructive: "Can remove or overwrite data",
  elevated: "Elevated privileges",
};

/**
 * The permission dialog. Shows exactly what will run, who asked, the risk, and
 * requires typing a phrase for destructive actions. Only a human click here approves.
 */
export function ActionCard({ action, onDone, compact }: { action: ActionRequest; onDone?: (a: ActionRequest) => void; compact?: boolean }) {
  const { api, toast } = useApp();
  const [phrase, setPhrase] = useState("");
  const [busy, setBusy] = useState(false);
  const [showResult, setShowResult] = useState(false);

  const call = async (path: string, body?: unknown) => {
    if (!api) return;
    setBusy(true);
    try {
      let a = await api.post<ActionRequest>(`/api/actions/${action.id}/${path}`, body);
      if (path === "approve" && a.status === "approved" && a.requestedBy !== "workflow") a = await api.post<ActionRequest>(`/api/actions/${action.id}/execute`);
      onDone?.(a);
      if (a.status === "succeeded") toast(`Done: ${a.summary}`, "ok");
      else if (a.status === "failed" || a.status === "timeout") toast(`${a.summary} — ${a.error ?? a.status}`, "error");
    } catch (e) {
      toast((e as Error).message, "error");
    } finally {
      setBusy(false);
    }
  };

  const pending = action.status === "pending";
  const needsPhrase = !!action.confirmationPhrase;
  const destructive = action.risk === "destructive" || action.risk === "elevated";

  return (
    <article className="action-card" data-status={action.status} data-risk={action.risk} aria-live="polite">
      <div className="action-head">
        <strong>{action.summary}</strong>
        <Badge tone={STATUS_TONE[action.status]}>{action.status === "pending" ? "Waiting for you" : action.status}</Badge>
      </div>
      {!compact && (
        <p className="action-meta">
          <span>{RISK_COPY[action.risk]}</span>
          <span>Requested by {action.requestedBy === "model" ? "the assistant" : action.requestedBy}</span>
          <span>Tool {action.toolId}</span>
          {action.approvalsRequired > 1 && <span>Approvals {action.approvalsGiven}/{action.approvalsRequired}</span>}
          {action.startedAt && action.finishedAt && <span>Took {durationMs(action.startedAt, action.finishedAt)}</span>}
        </p>
      )}
      {pending && action.reason && <p className="action-reason">{action.reason}</p>}
      {pending && needsPhrase && (
        <label className="n-field">
          <span>Type <b className="phrase">{action.confirmationPhrase}</b> to approve</span>
          <input className="n-input" value={phrase} onChange={(e) => setPhrase(e.target.value)} autoComplete="off" spellCheck={false} aria-label="Confirmation phrase" />
        </label>
      )}
      {pending && (
        <div className="action-buttons">
          <Button variant={destructive ? "danger" : "approve"} disabled={busy || (needsPhrase && phrase.trim() !== action.confirmationPhrase)} onClick={() => call("approve", needsPhrase ? { confirmationPhrase: phrase.trim() } : {})}>
            {action.requestedBy === "workflow" ? "Approve step" : "Approve and run"}
          </Button>
          <Button variant="ghost" disabled={busy} onClick={() => call("deny")}>
            Deny
          </Button>
        </div>
      )}
      {action.status === "approved" && action.requestedBy !== "workflow" && (
        <div className="action-buttons">
          <Button variant="primary" disabled={busy} onClick={() => call("execute")}>
            Run now
          </Button>
          <Button variant="ghost" disabled={busy} onClick={() => call("cancel")}>
            Cancel
          </Button>
        </div>
      )}
      {action.status === "running" && (
        <div className="action-buttons">
          <Button variant="ghost" disabled={busy} onClick={() => call("cancel")}>
            Cancel
          </Button>
        </div>
      )}
      {action.error && <p className="action-error">{action.error}</p>}
      {action.status === "succeeded" && action.result !== undefined && (
        <>
          <Button size="sm" variant="ghost" onClick={() => setShowResult((s) => !s)} aria-expanded={showResult}>
            {showResult ? "Hide result" : "Show result"}
          </Button>
          {showResult && <pre className="n-code">{typeof action.result === "string" ? action.result : JSON.stringify(action.result, null, 2)}</pre>}
        </>
      )}
    </article>
  );
}

function durationMs(start: string, end: string): string {
  const ms = Date.parse(end) - Date.parse(start);
  return ms < 1000 ? `${Math.max(0, ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}
