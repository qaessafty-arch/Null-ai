import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ActionRequest, Attachment, ChatStreamEvent, Conversation, ProviderConfig, ProviderHealth, StoredMessage, TaskKind } from "@null/shared";
import { Badge, Button, EmptyState, Skeleton, Switch } from "@null/ui";
import { ActionCard } from "../components/ActionCard.tsx";
import { Icon } from "../components/icons.tsx";
import { ago, downloadBlob } from "../lib/format.ts";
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
}

const MAX_ATTACHMENT = 200_000;

export default function Assistant({ param }: { param: string | undefined }) {
  const api = useApi();
  const { prefs, setAssistant, actions: liveActions, toast, halted } = useApp();
  const [convId, setConvId] = useState<string | null>(param && param !== "new" ? param : null);
  const [messages, setMessages] = useState<UiMessage[]>([]);
  // Phones: the conversation list is a full-screen panel opened from the chat header.
  const [historyOpen, setHistoryOpen] = useState(false);
  useEffect(() => setHistoryOpen(false), [param]);
  const [convActions, setConvActions] = useState<ActionRequest[]>([]);
  const [input, setInput] = useState("");
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [toolsEnabled, setToolsEnabled] = useState(prefs?.toolsEnabled ?? true);
  const [model, setModel] = useState<string>(""); // "" = automatic routing
  const [task, setTask] = useState<TaskKind>("chat");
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
        const stored: UiMessage[] = c.messages.map((m) => ({ id: m.id, role: m.role, content: m.content, model: m.model, providerId: m.providerId }));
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
      setMessages((m) => [
        ...m,
        ...(text.trim() ? [{ id: `u-${Date.now()}`, role: "user" as const, content: text, note: attachments.length ? `${attachments.length} attachment${attachments.length > 1 ? "s" : ""}` : undefined }] : []),
        ...(opts.actionResults ? [{ id: `t-${Date.now()}`, role: "tool" as const, content: "Action results sent to the assistant." }] : []),
        { id: pendingId, role: "assistant", content: "", streaming: true },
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
            task,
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
              full += e.text;
              setAssistant("speaking");
              patch((m) => ({ ...m, content: m.content + e.text }));
            } else if (e.type === "action") {
              setAssistant(e.action.status === "running" ? "executing" : "thinking");
              setConvActions((cur) => [...cur.filter((a) => a.id !== e.action.id), e.action]);
            } else if (e.type === "error") {
              setAssistant("error");
              patch((m) => ({ ...m, error: e.message }));
            } else if (e.type === "done") {
              if (e.finishReason === "interrupted") setAssistant("interrupted");
            }
          },
          ac.signal,
        );
      } catch (err) {
        setAssistant("error");
        patch((m) => ({ ...m, error: (err as Error).message }));
      } finally {
        setStreaming(false);
        abort.current = null;
        patch((m) => ({ ...m, streaming: false, ...(ac.signal.aborted ? { note: "Interrupted" } : {}) }));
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
    [api, attachments, convId, model, prefs, setAssistant, streaming, task, toolsEnabled],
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

  return (
    <div className="assistant" data-history={historyOpen || undefined}>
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
        <header className="chat-head">
          <div className="chat-controls">
            <Button className="history-open" size="sm" onClick={() => setHistoryOpen(true)} aria-expanded={historyOpen}>
              History
            </Button>
            <select className="n-input" value={model} onChange={(e) => setModel(e.target.value)} aria-label="Model">
              <option value="">Automatic ({prefs?.routingMode.replace("-", " ") ?? "prefer local"})</option>
              {modelOptions.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label} — {o.provider}
                </option>
              ))}
            </select>
            <select className="n-input narrow" value={task} onChange={(e) => setTask(e.target.value as TaskKind)} aria-label="Task type">
              <option value="chat">General</option>
              <option value="code">Code</option>
              <option value="fast">Quick</option>
              <option value="long-context">Long context</option>
            </select>
            <Switch checked={toolsEnabled} onChange={setToolsEnabled} label="Allow actions" />
          </div>
          {convId && (
            <div className="chat-controls">
              <Button size="sm" variant="ghost" onClick={() => exportConv("md")}>Export Markdown</Button>
              <Button size="sm" variant="ghost" onClick={() => exportConv("json")}>Export JSON</Button>
              <Button size="sm" variant="ghost" onClick={remove}>Delete</Button>
            </div>
          )}
        </header>

        <div className="messages" role="log" aria-live="polite" aria-busy={streaming}>
          {loadingConv ? (
            <div className="stack">
              <Skeleton height={60} /> <Skeleton height={90} width="80%" />
            </div>
          ) : messages.length === 0 ? (
            <EmptyState title="Start a conversation">
              {modelOptions.length
                ? "Type below or hold the microphone. With actions allowed, NULL can propose reading files, checking git or running approved scripts — you approve each one."
                : "No model is online yet. Start Ollama and pull a model, or add a cloud provider on the Models page."}
            </EmptyState>
          ) : (
            messages.map((m) => <MessageView key={m.id} m={m} />)
          )}
          {convActions.length > 0 && (
            <div className="stack chat-actions">
              {convActions.map((a) => (
                <ActionCard key={a.id} action={a} onDone={(next) => setConvActions((cur) => cur.map((x) => (x.id === next.id ? next : x)))} />
              ))}
            </div>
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

        <form
          className="composer"
          onSubmit={(e) => {
            e.preventDefault();
            void send(input);
          }}
        >
          {attachments.length > 0 && (
            <ul className="attachments">
              {attachments.map((a, i) => (
                <li key={i}>
                  {a.name}
                  <button type="button" aria-label={`Remove ${a.name}`} onClick={() => setAttachments((x) => x.filter((_, j) => j !== i))}>
                    ×
                  </button>
                </li>
              ))}
            </ul>
          )}
          {voice.error && <p className="form-error">{voice.error}</p>}
          <div className="composer-row">
            <textarea
              className="n-input"
              rows={2}
              value={voice.listening ? voice.interim : input}
              placeholder={halted ? "Emergency stop is active." : voice.listening ? "Listening…" : "Message NULL (Enter to send, Shift+Enter for a new line)"}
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
            <div className="composer-buttons">
              <input ref={fileInput} type="file" hidden multiple accept=".txt,.md,.json,.ts,.tsx,.js,.py,.rs,.go,.java,.c,.cpp,.cs,.css,.html,.yml,.yaml,.toml,.log,.csv,.sql,.sh" onChange={(e) => void addFiles(e.target.files)} />
              <Button variant="ghost" onClick={() => fileInput.current?.click()} disabled={streaming} title="Attach text files">
                Attach
              </Button>
              <button
                type="button"
                className="mic"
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
              {streaming ? (
                <Button variant="danger" onClick={interrupt}>
                  Stop
                </Button>
              ) : (
                <Button variant="primary" type="submit" disabled={!input.trim() || halted}>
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

function renderSnippet(s: string): ReactNode {
  return s.split(/(\[[^\]]*\])/g).map((part, i) => (part.startsWith("[") && part.endsWith("]") ? <mark key={i}>{part.slice(1, -1)}</mark> : part));
}

/** "[Proposed actions: …]" is NULL's own bookkeeping (the action cards show the actions). */
const visibleContent = (content: string) => content.replace(/\s*\[Proposed actions: [^\]]*\]\s*$/, "");

function MessageView({ m }: { m: UiMessage }) {
  if (m.role === "tool" && m.content.startsWith("Already done:")) return null;
  if (m.role === "tool") return <div className="msg msg-tool">{m.content.startsWith("<tool_output") || m.content.includes("tool_output") ? "Action results were shared with the assistant." : m.content}</div>;
  return (
    <article className={`msg msg-${m.role}`} aria-label={m.role === "user" ? "You" : "NULL"}>
      {m.role === "assistant" && (m.model || m.note) && (
        <div className="msg-meta">
          {m.model && <Badge tone="arc">{m.model}</Badge>}
          {m.note && <small className="muted">{m.note}</small>}
        </div>
      )}
      {m.role === "user" && m.note && <small className="muted">{m.note}</small>}
      <div className="msg-body">{visibleContent(m.content) ? <RichText text={visibleContent(m.content)} /> : m.streaming ? <span className="typing" aria-label="Generating">▍</span> : null}</div>
      {m.error && (
        <p className="msg-error" role="alert">
          {m.error}
        </p>
      )}
    </article>
  );
}

/** Safe rendering: code fences, inline code, paragraphs. Never injects HTML from model output. */
export function RichText({ text }: { text: string }) {
  const visible = text.replace(/<attachment[\s\S]*?<\/attachment>/g, "[attachment]");
  const parts = visible.split(/```(\w*)\n?([\s\S]*?)(?:```|$)/g);
  const out: ReactNode[] = [];
  for (let i = 0; i < parts.length; i += 3) {
    const prose = parts[i] ?? "";
    prose
      .split(/\n{2,}/)
      .filter((p) => p.trim())
      .forEach((p, j) =>
        out.push(
          <p key={`p${i}-${j}`}>
            {p.split(/(`[^`]+`)/g).map((seg, k) => (seg.startsWith("`") && seg.endsWith("`") && seg.length > 2 ? <code key={k}>{seg.slice(1, -1)}</code> : <span key={k}>{seg}</span>))}
          </p>,
        ),
      );
    if (parts[i + 2] !== undefined) {
      out.push(
        <pre key={`c${i}`} className="n-code" data-lang={parts[i + 1] || undefined}>
          {parts[i + 2]}
        </pre>,
      );
    }
  }
  return <>{out}</>;
}
