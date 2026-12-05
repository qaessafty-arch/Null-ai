import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ActionRequest, AssistantState, Attachment, ChatStreamEvent, Conversation, ProviderConfig, ProviderHealth, RoutingProfile, StoredMessage } from "@null/shared";
import { Button, NullCore, NullMark, Skeleton, Switch } from "@null/ui";
import { ActionCard } from "../components/ActionCard.tsx";
import { RichText } from "../components/RichText.tsx";
import { Icon } from "../components/icons.tsx";
import { ago, downloadBlob } from "../lib/format.ts";
import { PROFILES } from "../lib/profiles.ts";
import { navigate } from "../lib/router.ts";
import { useApi, useApp, useLoad } from "../lib/store.tsx";
import { speak, stopSpeaking, usePushToTalk } from "../lib/voice.ts";

type ProviderRow = ProviderConfig & { health: ProviderHealth | null };
interface UiMessage {
  id: string;
  role: StoredMessage["role"];
  content: string;
  model?: string | null;
  providerId?: string | null;
  streaming?: boolean;
  error?: string;
  note?: string;
  /** ISO time, used to place action cards where they happened in the conversation. */
  at: string;
  /** Measured in this browser for replies streamed here; not stored. */
  metrics?: { firstTokenMs?: number; totalMs?: number; tokens?: number };
  /** The text to send again when a reply failed. */
  retry?: string;
}

const MAX_ATTACHMENT = 200_000;

export default function Assistant({ param }: { param: string | undefined }) {
  const api = useApi();
  const { prefs, setAssistant, actions: liveActions, toast, halted, assistant: assistantState } = useApp();
  const [convId, setConvId] = useState<string | null>(param && param !== "new" ? param : null);
  const [messages, setMessages] = useState<UiMessage[]>([]);
  // Phones: the conversation list is a full-screen panel opened from the chat header.
  const [historyOpen, setHistoryOpen] = useState(false);
  // Wider screens: the conversation list can be hidden to give the conversation more room.
  const [historyHidden, setHistoryHidden] = useState(() => localStorage.getItem("null.history.hidden") === "1");
  useEffect(() => localStorage.setItem("null.history.hidden", historyHidden ? "1" : "0"), [historyHidden]);
  useEffect(() => setHistoryOpen(false), [param]);
  const [convActions, setConvActions] = useState<ActionRequest[]>([]);
  const [input, setInput] = useState("");
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [toolsEnabled, setToolsEnabled] = useState(prefs?.toolsEnabled ?? true);
  const [model, setModel] = useState<string>(""); // "" = automatic routing
  const [profile, setProfile] = useState<RoutingProfile | "">(""); // "" = the default from Models
  const [search, setSearch] = useState("");
  const [loadingConv, setLoadingConv] = useState(false);
  const [listTick, setListTick] = useState(0);
  const abort = useRef<AbortController | null>(null);
  // Set when this page's own stream created the conversation (see the loader below).
  const createdHere = useRef<string | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const conversations = useLoad(
    (s) => api.get<Array<Conversation & { snippet?: string }>>(`/api/conversations?limit=100${search.trim() ? `&q=${encodeURIComponent(search.trim())}` : ""}`, s),
    [search, listTick],
  );
  const providers = useLoad((s) => api.get<ProviderRow[]>("/api/providers", s), []);
  const modelOptions = useMemo(
    () => (providers.data ?? []).filter((p) => p.enabled && p.health?.status === "online").flatMap((p) => p.health!.models.map((m) => ({ value: `${p.id}::${m.id}`, label: `${m.id}`, provider: p.name, local: p.local }))),
    [providers.data],
  );

  // Route param drives which conversation is open.
  useEffect(() => {
    const next = param && param !== "new" ? param : null;
    if (next === convId && (next !== null || messages.length)) return;
    setConvId(next);
    if (!next) {
      setMessages([]);
      setConvActions([]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [param]);

  useEffect(() => {
    if (!convId || streaming) return;
    const justCreated = createdHere.current === convId;
    createdHere.current = null;
    let alive = true;
    setLoadingConv(true);
    api
      .get<Conversation & { messages: StoredMessage[]; actions: ActionRequest[] }>(`/api/conversations/${convId}`)
      .then((c) => {
        if (!alive) return;
        const stored: UiMessage[] = c.messages.map((m) => ({ id: m.id, role: m.role, content: m.content, model: m.model, providerId: m.providerId, at: m.createdAt }));
        setMessages((prev) => {
          // Failed replies are not stored by the server. Keep the one this page just showed,
          // so the reason (e.g. no model online) doesn't vanish when the conversation reloads.
          const failed = justCreated ? prev.filter((m) => m.role === "assistant" && m.error && !m.content).at(-1) : undefined;
          const answered = stored.at(-1)?.role === "assistant";
          return failed && !answered ? [...stored, failed] : stored;
        });
        setConvActions(c.actions);
      })
      .catch((e) => alive && toast((e as Error).message, "error"))
      .finally(() => alive && setLoadingConv(false));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [convId]);

  // Keep this conversation's action cards in sync with live server events.
  useEffect(() => {
    if (!convId) return;
    setConvActions((cur) => {
      const mine = liveActions.filter((a) => a.conversationId === convId);
      if (!mine.length) return cur;
      const map = new Map(cur.map((a) => [a.id, a]));
      for (const a of mine) map.set(a.id, a);
      return [...map.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    });
  }, [liveActions, convId]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end", behavior: "smooth" });
  }, [messages, convActions.length]);

  const send = useCallback(
    async (text: string, opts: { actionResults?: string[] } = {}) => {
      if ((!text.trim() && !opts.actionResults?.length) || streaming) return;
      stopSpeaking();
      const ac = new AbortController();
      abort.current = ac;
      setStreaming(true);
      setAssistant("processing");
      const pendingId = `pending-${Date.now()}`;
      const at = new Date().toISOString();
      const t0 = performance.now();
      let firstToken: number | undefined;
      setMessages((m) => [
        ...m,
        ...(text.trim() ? [{ id: `u-${Date.now()}`, role: "user" as const, content: text, at, note: attachments.length ? `${attachments.length} attachment${attachments.length > 1 ? "s" : ""}` : undefined }] : []),
        ...(opts.actionResults ? [{ id: `t-${Date.now()}`, role: "tool" as const, content: "Action results sent to the assistant.", at }] : []),
        { id: pendingId, role: "assistant", content: "", streaming: true, at },
      ]);
      setInput("");
      const sentAttachments = attachments;
      setAttachments([]);
      const [providerId, modelId] = model ? model.split("::") : [undefined, undefined];
      let full = "";
      let newConv: string | null = null;
      const patch = (fn: (m: UiMessage) => UiMessage) => setMessages((all) => all.map((m) => (m.id === pendingId ? fn(m) : m)));
      try {
        await api.chat(
          {
            ...(convId ? { conversationId: convId } : {}),
            message: text,
            toolsEnabled,
            ...(profile ? { profile } : {}),
            ...(providerId && modelId ? { providerId, model: modelId } : {}),
            ...(sentAttachments.length ? { attachments: sentAttachments } : {}),
            ...(opts.actionResults ? { actionResults: opts.actionResults } : {}),
          },
          (e: ChatStreamEvent) => {
            if (e.type === "start") {
              if (!convId && e.conversationId) newConv = e.conversationId;
              setAssistant("thinking");
              patch((m) => ({ ...m, model: e.model, providerId: e.providerId, note: e.fallbackFrom?.length ? `Fell back from ${e.fallbackFrom.map((f) => f.model).join(", ")}` : undefined }));
            } else if (e.type === "delta") {
              if (firstToken === undefined) {
                firstToken = performance.now() - t0;
                const ft = firstToken;
                patch((m) => ({ ...m, metrics: { ...m.metrics, firstTokenMs: ft } }));
              }
              full += e.text;
              setAssistant("speaking");
              patch((m) => ({ ...m, content: m.content + e.text }));
            } else if (e.type === "action") {
              setAssistant(e.action.status === "running" ? "executing" : "thinking");
              setConvActions((cur) => [...cur.filter((a) => a.id !== e.action.id), e.action]);
            } else if (e.type === "usage") {
              const tokens = e.usage.completionTokens;
              patch((m) => ({ ...m, metrics: { ...m.metrics, tokens: (m.metrics?.tokens ?? 0) + tokens } }));
            } else if (e.type === "error") {
              setAssistant("error");
              patch((m) => ({ ...m, error: e.message, ...(text.trim() ? { retry: text } : {}) }));
            } else if (e.type === "done") {
              if (e.finishReason === "interrupted") setAssistant("interrupted");
            }
          },
          ac.signal,
        );
      } catch (err) {
        setAssistant("error");
        patch((m) => ({ ...m, error: (err as Error).message, ...(text.trim() ? { retry: text } : {}) }));
      } finally {
        setStreaming(false);
        abort.current = null;
        const totalMs = performance.now() - t0;
        patch((m) => ({ ...m, streaming: false, metrics: { ...m.metrics, totalMs }, ...(ac.signal.aborted ? { note: "Interrupted" } : {}) }));
        if (ac.signal.aborted) setAssistant("interrupted");
        setTimeout(() => setAssistant("idle"), 1600);
        if (newConv) {
          createdHere.current = newConv;
          setConvId(newConv);
          history.replaceState(null, "", `#/assistant/${newConv}`);
        }
        setListTick((t) => t + 1);
        if (full && prefs?.speakResponses && !ac.signal.aborted) {
          speak(full, { voiceName: prefs.voiceName, rate: prefs.speechRate, onStart: () => setAssistant("speaking"), onEnd: () => setAssistant("idle") });
        }
      }
    },
    [api, attachments, convId, model, prefs, setAssistant, streaming, profile, toolsEnabled],
  );

  const voice = usePushToTalk(useCallback((t: string) => void send(t), [send]));

  // Prefill from Home / palette.
  useEffect(() => {
    const auto = sessionStorage.getItem("null.prefill.send");
    const fill = sessionStorage.getItem("null.prefill");
    sessionStorage.removeItem("null.prefill.send");
    sessionStorage.removeItem("null.prefill");
    if (auto) void send(auto);
    else if (fill) setInput(fill);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const interrupt = () => {
    abort.current?.abort();
    stopSpeaking();
  };

  const finishedUnreported = convActions.filter((a) => a.requestedBy === "model" && ["succeeded", "failed", "denied", "cancelled", "timeout"].includes(a.status));
  const awaiting = convActions.filter((a) => a.status === "pending" || a.status === "approved" || a.status === "running");
  const lastAssistant = [...messages].reverse().find((m) => m.role === "assistant");
  const canContinue = !streaming && awaiting.length === 0 && finishedUnreported.length > 0 && !!lastAssistant?.content.includes("[Proposed actions");

  const addFiles = async (files: FileList | null) => {
    if (!files) return;
    const next: Attachment[] = [];
    for (const f of Array.from(files).slice(0, 10 - attachments.length)) {
      if (f.size > MAX_ATTACHMENT) {
        toast(`${f.name} is larger than 200 KB. Attach a smaller text file.`, "error");
        continue;
      }
      const text = await f.text();
      if (text.includes("\u0000")) {
        toast(`${f.name} is a binary file. Only text files can be attached.`, "error");
        continue;
      }
      next.push({ name: f.name, mime: f.type || "text/plain", content: text });
    }
    setAttachments((a) => [...a, ...next]);
  };

  const exportConv = async (format: "md" | "json") => {
    if (!convId) return;
    const blob = await api.download(`/api/conversations/${convId}/export?format=${format}`);
    downloadBlob(blob, `null-conversation.${format}`);
  };

  const remove = async () => {
    if (!convId || !confirm("Delete this conversation? This cannot be undone.")) return;
    await api.del(`/api/conversations/${convId}`);
    toast("Conversation deleted.", "ok");
    setListTick((t) => t + 1);
    navigate("assistant", "new");
  };

  const timeline = useMemo(() => {
    // Messages keep their own order; each action card goes after the last message written
    // before it was proposed.
    const items: Array<{ key: string; m?: UiMessage; a?: ActionRequest }> = messages.map((m) => ({ key: m.id, m }));
    for (const a of convActions) {
      let at = items.length;
      while (at > 0) {
        const prev = items[at - 1]!;
        const prevAt = prev.m?.at ?? prev.a!.createdAt;
        if (prevAt <= a.createdAt) break;
        at--;
      }
      items.splice(at, 0, { key: a.id, a });
    }
    return items;
  }, [messages, convActions]);

  const lastReply = [...messages].reverse().find((m) => m.role === "assistant" && m.model);
  const providerOf = (id?: string | null) => (providers.data ?? []).find((p) => p.id === id);
  const replyProvider = providerOf(lastReply?.providerId);
  const title = conversations.data?.find((c) => c.id === convId)?.title;
  const onlineModels = modelOptions.length;

  const toggleHistory = () => {
    if (matchMedia("(max-width: 720px)").matches) setHistoryOpen(true);
    else setHistoryHidden((h) => !h);
  };

  return (
    <div className="assistant" data-history={historyOpen || undefined} data-history-hidden={historyHidden || undefined}>
      <h1 className="sr-only">Assistant</h1>
      <aside className="conv-list" aria-label="Conversations">
        <div className="conv-list-head">
          <div className="row-between">
            <Button variant="primary" onClick={() => navigate("assistant", "new")}>
              New conversation
            </Button>
            <Button className="history-close" variant="ghost" onClick={() => setHistoryOpen(false)}>
              Close
            </Button>
          </div>
          <input className="n-input" placeholder="Search history" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search conversations" />
        </div>
        {conversations.loading && !conversations.data ? (
          <div className="stack" style={{ padding: "0.75rem" }}>
            <Skeleton /> <Skeleton width="70%" /> <Skeleton width="85%" />
          </div>
        ) : conversations.data?.length === 0 ? (
          <p className="muted pad">{search ? "No conversation matches." : "Your conversations will be listed here."}</p>
        ) : (
          <ul>
            {conversations.data?.map((c) => (
              <li key={c.id}>
                <a href={`#/assistant/${c.id}`} aria-current={c.id === convId ? "page" : undefined}>
                  <span>{c.title}</span>
                  {c.snippet ? <small className="snippet">{renderSnippet(c.snippet)}</small> : <small className="muted">{ago(c.updatedAt)}</small>}
                </a>
              </li>
            ))}
          </ul>
        )}
      </aside>

      <section className="chat" aria-label="Conversation">
        <header className="presence">
          <button type="button" className="presence-toggle" onClick={toggleHistory} aria-expanded={historyOpen || !historyHidden} title="Show or hide conversations">
            <Icon name="history" size={18} />
            <span className="sr-only">History</span>
          </button>
          <div className="presence-core" aria-hidden>
            <NullCore state={assistantState} size={40} />
          </div>
          <div className="presence-text">
            <strong>{title ?? "New conversation"}</strong>
            <span className="presence-meta">
              <span className="presence-state" data-state={assistantState}>{STATE_COPY[assistantState]}</span>
              {lastReply?.model ? (
                <>
                  <span>{lastReply.model}</span>
                  {replyProvider && <span>{replyProvider.name}{replyProvider.local ? ", on this computer" : ", cloud"}</span>}
                  {lastReply.metrics?.firstTokenMs !== undefined && <span>{seconds(lastReply.metrics.firstTokenMs)} to first word</span>}
                  {speedOf(lastReply) && <span>{speedOf(lastReply)}</span>}
                </>
              ) : (
                <span>{onlineModels ? `${onlineModels} model${onlineModels === 1 ? "" : "s"} online` : "No model online"}</span>
              )}
            </span>
          </div>
          {convId && (
            <details className="menu">
              <summary aria-label="Conversation options">
                <Icon name="more" />
              </summary>
              <div className="menu-pop" role="menu">
                <button type="button" role="menuitem" onClick={() => exportConv("md")}>Export as Markdown</button>
                <button type="button" role="menuitem" onClick={() => exportConv("json")}>Export as JSON</button>
                <button type="button" role="menuitem" className="danger" onClick={remove}>Delete conversation</button>
              </div>
            </details>
          )}
        </header>

        <div className="messages" role="log" aria-live="polite" aria-busy={streaming}>
          <div className="timeline">
            {loadingConv ? (
              <div className="stack">
                <Skeleton height={60} /> <Skeleton height={90} width="80%" />
              </div>
            ) : messages.length === 0 ? (
              <div className="chat-empty">
                <NullCore state={assistantState} size={150} />
                <h2>What should NULL do?</h2>
                <p className="muted">
                  {onlineModels
                    ? toolsEnabled
                      ? "Ask anything. With actions allowed, NULL can look at folders you've authorized, check git or run approved scripts, and asks you before changing anything."
                      : "Ask anything. Actions are off, so NULL only answers and won't touch your computer."
                    : "No model is online. Start Ollama and pull a model, or add a cloud provider on the Models page."}
                </p>
                {onlineModels > 0 && (
                  <div className="quick">
                    {(toolsEnabled ? SUGGEST_TOOLS : SUGGEST_CHAT).map((q) => (
                      <button key={q} type="button" className="quick-chip" onClick={() => void send(q)}>{q}</button>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              timeline.map((it) =>
                it.m ? (
                  <MessageView key={it.key} m={it.m} provider={providerOf(it.m.providerId)} onRetry={(t) => void send(t)} onSpeak={(t) => speak(t, { voiceName: prefs?.voiceName, rate: prefs?.speechRate, onStart: () => setAssistant("speaking"), onEnd: () => setAssistant("idle") })} />
                ) : (
                  <ActionCard key={it.key} action={it.a!} onDone={(next) => setConvActions((cur) => cur.map((x) => (x.id === next.id ? next : x)))} />
                ),
              )
            )}
            {canContinue && (
              <div className="continue">
                <p className="muted">The actions above have finished. Send their results to the assistant to continue.</p>
                <Button variant="primary" onClick={() => send("", { actionResults: finishedUnreported.map((a) => a.id) })}>
                  Continue with results
                </Button>
              </div>
            )}
            <div ref={bottom} />
          </div>
        </div>

        <form
          className="composer"
          onSubmit={(e) => {
            e.preventDefault();
            void send(input);
          }}
        >
          <div className="composer-card" data-listening={voice.listening || undefined}>
            {attachments.length > 0 && (
              <ul className="attachments">
                {attachments.map((a, i) => (
                  <li key={i} title={`${a.content.length.toLocaleString()} characters`}>
                    <Icon name="files" size={14} />
                    {a.name}
                    <button type="button" aria-label={`Remove ${a.name}`} onClick={() => setAttachments((x) => x.filter((_, j) => j !== i))}>
                      <Icon name="x" size={12} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {voice.error && <p className="form-error">{voice.error}</p>}
            <textarea
              rows={Math.min(8, Math.max(2, (voice.listening ? voice.interim : input).split("\n").length))}
              value={voice.listening ? voice.interim : input}
              placeholder={halted ? "Emergency stop is active." : voice.listening ? "Listening…" : "Message NULL"}
              onChange={(e) => setInput(e.target.value)}
              disabled={halted}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void send(input);
                }
              }}
              aria-label="Message"
            />
            <div className="composer-bar">
              <input ref={fileInput} type="file" hidden multiple accept=".txt,.md,.json,.ts,.tsx,.js,.py,.rs,.go,.java,.c,.cpp,.cs,.css,.html,.yml,.yaml,.toml,.log,.csv,.sql,.sh" onChange={(e) => void addFiles(e.target.files)} />
              <button type="button" className="icon-btn" onClick={() => fileInput.current?.click()} disabled={streaming} title="Attach text files" aria-label="Attach text files">
                <Icon name="attach" />
              </button>
              <button
                type="button"
                className="icon-btn mic"
                data-active={voice.listening || undefined}
                disabled={!voice.supported || streaming || halted}
                title={voice.supported ? "Hold to talk" : "Voice input isn't supported in this browser"}
                aria-label="Hold to talk"
                onPointerDown={() => void voice.start()}
                onPointerUp={voice.stop}
                onPointerLeave={() => voice.listening && voice.stop()}
              >
                <Icon name="mic" />
              </button>
              <select className="bar-select" value={model} onChange={(e) => setModel(e.target.value)} aria-label="Model">
                <option value="">Model: chosen by profile</option>
                {modelOptions.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label} ({o.provider})
                  </option>
                ))}
              </select>
              <select className="bar-select narrow" value={profile} onChange={(e) => setProfile(e.target.value as RoutingProfile | "")} aria-label="Profile" title={PROFILES.find(([v]) => v === (profile || prefs?.routingProfile))?.[2]}>
                <option value="">{PROFILES.find(([v]) => v === (prefs?.routingProfile ?? "automatic"))?.[1] ?? "Automatic"}</option>
                {PROFILES.filter(([v]) => v !== (prefs?.routingProfile ?? "automatic")).map(([v, label]) => (
                  <option key={v} value={v}>{label}</option>
                ))}
              </select>
              <Switch checked={toolsEnabled} onChange={setToolsEnabled} label="Allow actions" />
              <span className="bar-hint">Enter to send, Shift+Enter for a new line</span>
              {streaming ? (
                <Button variant="danger" onClick={interrupt}>
                  Stop
                </Button>
              ) : (
                <Button variant="primary" type="submit" disabled={!input.trim() || halted} aria-label="Send">
                  <Icon name="send" size={16} />
                  Send
                </Button>
              )}
            </div>
          </div>
        </form>
      </section>
    </div>
  );
}

const STATE_COPY: Record<AssistantState, string> = {
  idle: "Ready",
  listening: "Listening",
  processing: "Sending",
  thinking: "Thinking",
  speaking: "Answering",
  executing: "Running an action",
  interrupted: "Stopped",
  error: "Something went wrong",
};

const SUGGEST_TOOLS = ["What's using my disk space?", "Summarize the git changes in my project", "What can you do on this computer?"];
const SUGGEST_CHAT = ["Explain how NULL keeps my files safe", "Help me plan my day", "Write a short Python script that renames photos by date"];

const seconds = (ms: number) => (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);

/** Words per second while writing, from the provider's token count. Shown only when measured. */
function speedOf(m: UiMessage): string | null {
  const { tokens, totalMs, firstTokenMs } = m.metrics ?? {};
  if (!tokens || totalMs === undefined || firstTokenMs === undefined) return null;
  const writing = (totalMs - firstTokenMs) / 1000;
  return writing > 0.2 ? `${Math.round(tokens / writing)} tokens/s` : null;
}

function renderSnippet(s: string): ReactNode {
  return s.split(/(\[[^\]]*\])/g).map((part, i) => (part.startsWith("[") && part.endsWith("]") ? <mark key={i}>{part.slice(1, -1)}</mark> : part));
}

/** "[Proposed actions: …]" is NULL's own bookkeeping (the action cards show the actions). */
const visibleContent = (content: string) => content.replace(/\s*\[Proposed actions: [^\]]*\]\s*$/, "");

function MessageView({ m, provider, onRetry, onSpeak }: { m: UiMessage; provider?: ProviderRow; onRetry: (text: string) => void; onSpeak: (text: string) => void }) {
  const [copied, setCopied] = useState(false);
  if (m.role === "tool" && m.content.startsWith("Already done:")) return null;
  if (m.role === "tool") return <div className="msg msg-tool">{m.content.includes("tool_output") ? "Action results were shared with the assistant." : m.content}</div>;
  const text = visibleContent(m.content);
  if (m.role === "user")
    return (
      <article className="msg msg-user" aria-label="You">
        {m.note && <small className="muted">{m.note}</small>}
        <div className="msg-body">
          <RichText text={text} />
        </div>
      </article>
    );
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard blocked */
    }
  };
  const waiting = m.streaming && !text;
  // A reply that only proposed actions has no words of its own: its action cards say it all.
  if (!text && !m.streaming && !m.error) return null;
  return (
    <article className="msg msg-assistant" aria-label="NULL" data-streaming={m.streaming || undefined}>
      <header className="msg-head">
        <NullMark size={18} />
        <b>NULL</b>
        {m.model && <span className="msg-model" title={provider ? `${provider.name}${provider.local ? " (this computer)" : " (cloud)"}` : undefined}>{m.model}</span>}
        {m.note && <small className="muted">{m.note}</small>}
      </header>
      {waiting ? (
        <div className="thinking" aria-label="Thinking">
          <i />
          <i />
          <i />
          <span>{m.model ? "Thinking" : "Choosing a model"}</span>
        </div>
      ) : text ? (
        <div className="msg-body">
          <RichText text={text} />
          {m.streaming && <span className="caret" aria-hidden />}
        </div>
      ) : null}
      {m.error && (
        <p className="msg-error" role="alert">
          {m.error}
        </p>
      )}
      {!m.streaming && (text || m.retry) && (
        <footer className="msg-actions">
          {text && (
            <button type="button" onClick={copy}>
              {copied ? "Copied" : "Copy"}
            </button>
          )}
          {text && (
            <button type="button" onClick={() => onSpeak(text)}>
              Read aloud
            </button>
          )}
          {m.retry && m.error && (
            <button type="button" onClick={() => onRetry(m.retry!)}>
              Try again
            </button>
          )}
          {m.metrics?.firstTokenMs !== undefined && (
            <small>
              {seconds(m.metrics.firstTokenMs)} to first word
              {speedOf(m) ? `, ${speedOf(m)}` : ""}
            </small>
          )}
        </footer>
      )}
    </article>
  );
}

export { RichText };
