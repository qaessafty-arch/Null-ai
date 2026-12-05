import { useEffect, useState, type ReactNode } from "react";
import { Button, EmptyState, Field, Input, NullMark, Panel, Skeleton } from "@null/ui";
import { ApiError, explainUnreachable } from "../lib/api.ts";
import { isDesktop } from "../lib/connection.ts";
import { useApp } from "../lib/store.tsx";

export function ConnectForm() {
  const { connect, toast } = useApp();
  const [url, setUrl] = useState("http://127.0.0.1:4317");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // If this page is served by a NULL server (single-process mode), suggest that server.
  useEffect(() => {
    if (!location.protocol.startsWith("http")) return;
    fetch("/api/health", { signal: AbortSignal.timeout(2000) })
      .then((r) => (r.ok ? r.json() : null))
      .then((h: { name?: string } | null) => h?.name === "NULL" && setUrl(location.origin))
      .catch(() => {});
  }, []);
  return (
    <form
      className="connect-form"
      onSubmit={async (e) => {
        e.preventDefault();
        setError(null);
        // Browsers refuse header values with spaces or non-ASCII characters before sending
        // anything, which would otherwise look like an unreachable server.
        if (!/^[\x21-\x7e]+$/.test(token.trim()))
          return setError("The token contains spaces or characters that aren't part of it. Copy it again from the api-token file.");
        setBusy(true);
        try {
          await connect({ url: url.trim(), token: token.trim() });
          toast("Connected to NULL server.", "ok");
        } catch (err) {
          const offline = err instanceof ApiError && err.code === "offline";
          setError(offline ? await explainUnreachable(url.trim(), location.origin) : (err as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <Field label="Server address" hint="Where the NULL server or desktop app is running.">
        <Input value={url} onChange={(e) => setUrl(e.target.value)} required inputMode="url" />
      </Field>
      <Field label="API token" hint="Printed when the server starts; stored in the api-token file in your NULL data folder.">
        <Input value={token} onChange={(e) => setToken(e.target.value)} required type="password" autoComplete="off" />
      </Field>
      {error && <p className="form-error" role="alert">{error}</p>}
      <Button variant="primary" type="submit" disabled={busy || !token}>
        {busy ? "Connecting…" : "Connect"}
      </Button>
    </form>
  );
}

/** Pages that need the server render through this gate: loading, unconfigured, offline and rejected-token states. */
export function RequireServer({ children, feature }: { children: ReactNode; feature: string }) {
  const { status, api, connect } = useApp();
  if (status === "loading" || status === "connecting")
    return (
      <div className="page" aria-busy="true">
        <Skeleton width="40%" height={28} />
        <Skeleton height={120} style={{ marginTop: 20 }} />
        <Skeleton height={120} style={{ marginTop: 12 }} />
      </div>
    );
  if (status === "online") return <>{children}</>;
  if (status === "offline")
    return (
      <div className="page">
        <EmptyState title="The NULL server is not reachable" action={<Button variant="primary" onClick={() => api && connect(api.conn).catch(() => {})}>Try again</Button>}>
          {feature} runs on the NULL server{isDesktop() ? ", which the desktop app starts for you. Restart the app if this persists." : <>. Start it again (double-click <code>NULL.cmd</code> or run <code>pnpm start</code>), then try again.</>}
        </EmptyState>
      </div>
    );
  return (
    <div className="page connect-page">
      <Panel>
        <div className="connect-head">
          <NullMark size={40} />
          <div>
            <h1>{status === "unauthorized" ? "The server rejected this token" : "Connect to your NULL server"}</h1>
            <p className="muted">
              {feature} needs a NULL server. In the browser, NULL keeps memory locally, but AI, files and automation run through a server you control — your API keys never reach this page.
            </p>
          </div>
        </div>
        <ConnectForm />
      </Panel>
    </div>
  );
}
