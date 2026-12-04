import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ActionRequest, AssistantState, Preferences, ServerInfo, WorkflowRun } from "@null/shared";
import { ApiError, NullApi, type Connection } from "./api.ts";
import { loadConnection, saveConnection } from "./connection.ts";

export type ConnStatus = "loading" | "unconfigured" | "connecting" | "online" | "offline" | "unauthorized";

export interface Toast {
  id: number;
  tone: "info" | "ok" | "error" | "wait";
  text: string;
}

interface AppState {
  api: NullApi | null;
  status: ConnStatus;
  info: ServerInfo | null;
  prefs: Preferences | null;
  halted: boolean;
  actions: ActionRequest[];
  runs: WorkflowRun[];
  assistant: AssistantState;
  liveEvents: number;
  online: boolean;
  setAssistant: (s: AssistantState) => void;
  connect: (c: Connection) => Promise<void>;
  disconnect: () => void;
  refreshPrefs: () => Promise<void>;
  setHalted: (h: boolean) => void;
  toast: (text: string, tone?: Toast["tone"]) => void;
  toasts: Toast[];
  dismissToast: (id: number) => void;
}

const Ctx = createContext<AppState | null>(null);

export function useApp(): AppState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useApp outside AppProvider");
  return v;
}

/** The api, asserting a connection. Pages that need the server render behind <RequireServer>. */
export function useApi(): NullApi {
  const { api } = useApp();
  if (!api) throw new Error("No server connection");
  return api;
}

export function AppProvider({ children }: { children: ReactNode }) {
  const [api, setApi] = useState<NullApi | null>(null);
  const [status, setStatus] = useState<ConnStatus>("loading");
  const [info, setInfo] = useState<ServerInfo | null>(null);
  const [prefs, setPrefs] = useState<Preferences | null>(null);
  const [halted, setHalted] = useState(false);
  const [actions, setActions] = useState<ActionRequest[]>([]);
  const [runs, setRuns] = useState<WorkflowRun[]>([]);
  const [assistant, setAssistant] = useState<AssistantState>("idle");
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [liveEvents, setLiveEvents] = useState(0);
  const [online, setOnline] = useState(typeof navigator === "undefined" ? true : navigator.onLine);
  const toastId = useRef(0);

  const toast = useCallback((text: string, tone: Toast["tone"] = "info") => {
    const id = ++toastId.current;
    setToasts((t) => [...t.slice(-3), { id, tone, text }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), tone === "error" ? 8000 : 4500);
  }, []);
  const dismissToast = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), []);

  const probe = useCallback(async (client: NullApi) => {
    setStatus("connecting");
    try {
      const i = await client.get<ServerInfo>("/api/info");
      setInfo(i);
      setHalted(i.halted);
      setPrefs(await client.get<Preferences>("/api/settings/preferences"));
      setActions(await client.get<ActionRequest[]>("/api/actions"));
      setRuns((await client.get<WorkflowRun[]>("/api/workflow-runs")).filter((r) => r.status === "running" || r.status === "awaiting_approval"));
      setStatus("online");
    } catch (err) {
      setStatus(err instanceof ApiError && err.status === 401 ? "unauthorized" : "offline");
    }
  }, []);

  useEffect(() => {
    loadConnection().then((c) => {
      if (!c) return setStatus("unconfigured");
      const client = new NullApi(c);
      setApi(client);
      void probe(client);
    });
  }, [probe]);

  useEffect(() => {
    const on = () => setOnline(navigator.onLine);
    window.addEventListener("online", on);
    window.addEventListener("offline", on);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", on);
    };
  }, []);

  // Live updates from the server: actions, workflow runs, halt state.
  useEffect(() => {
    if (!api || status === "unauthorized" || status === "unconfigured") return;
    const ac = new AbortController();
    void api.events(
      (name, data) => {
        setLiveEvents((n) => n + 1);
        if (name === "action") {
          const a = data as ActionRequest;
          setActions((list) => [a, ...list.filter((x) => x.id !== a.id)].slice(0, 300));
        } else if (name === "workflow") {
          const r = data as WorkflowRun;
          setRuns((list) => (r.status === "running" || r.status === "awaiting_approval" ? [r, ...list.filter((x) => x.id !== r.id)] : list.filter((x) => x.id !== r.id)));
        } else if (name === "halted") setHalted(true);
        else if (name === "resumed") setHalted(false);
        else if (name === "hello") setHalted((data as { halted: boolean }).halted);
      },
      ac.signal,
      (connected) => {
        if (connected && status === "offline") void probe(api);
        if (!connected && status === "online") setStatus("offline");
      },
    );
    return () => ac.abort();
  }, [api, status, probe]);

  const connect = useCallback(
    async (c: Connection) => {
      const client = new NullApi(c);
      await client.get("/api/info"); // throws with a clear message if wrong
      saveConnection(c);
      setApi(client);
      await probe(client);
    },
    [probe],
  );

  const disconnect = useCallback(() => {
    saveConnection(null);
    setApi(null);
    setInfo(null);
    setStatus("unconfigured");
  }, []);

  const refreshPrefs = useCallback(async () => {
    if (api) setPrefs(await api.get<Preferences>("/api/settings/preferences"));
  }, [api]);

  const value = useMemo<AppState>(
    () => ({ api, status, info, prefs, halted, actions, runs, assistant, liveEvents, online, setAssistant, connect, disconnect, refreshPrefs, setHalted, toast, toasts, dismissToast }),
    [api, status, info, prefs, halted, actions, runs, assistant, liveEvents, online, connect, disconnect, refreshPrefs, toast, toasts, dismissToast],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** Small data hook: load on mount / deps change, expose reload and error. */
export function useLoad<T>(fn: (signal: AbortSignal) => Promise<T>, deps: unknown[]): { data: T | undefined; error: string | null; loading: boolean; reload: () => void } {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const ac = new AbortController();
    setLoading(true);
    fn(ac.signal)
      .then((d) => {
        if (!ac.signal.aborted) {
          setData(d);
          setError(null);
        }
      })
      .catch((e: unknown) => {
        if (!ac.signal.aborted) setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => !ac.signal.aborted && setLoading(false));
    return () => ac.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);
  return { data, error, loading, reload: () => setTick((t) => t + 1) };
}
