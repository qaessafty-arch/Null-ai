import { ProviderError, resolveProfile, type ToolSpec } from "@null/ai";
import { DEFAULT_SYSTEM_PROMPT, buildContext, wrapUntrusted } from "@null/core";
import type { ActionRequest, ChatMessage, ChatRequest, ChatStreamEvent, Preferences, StoredMessage, ToolCall } from "@null/shared";
import { NullError, errorMessage, newId } from "@null/shared";
import type { NullContext } from "./context.ts";

/** OpenAI-style function names cannot contain dots. */
export const toFunctionName = (toolId: string) => toolId.replaceAll(".", "__");
export const fromFunctionName = (name: string) => name.replaceAll("__", ".");

const PERSONALITY: Record<Preferences["personality"], string> = {
  precise: "Tone: precise and technical.",
  friendly: "Tone: warm and approachable, still accurate.",
  terse: "Tone: extremely brief. Prefer bullet points.",
  mentor: "Tone: patient teacher; explain reasoning step by step.",
};

const MAX_TOOL_ROUNDS = 4;

/** Tool results are replayed as user-role data; small models need to be told what they are for. */
const TOOL_RESULT_PREFACE =
  "[NULL: results of the actions you requested. Use them to answer my last request in plain language. Do not request the same action again.]";

/**
 * Some local models (e.g. Llama 3.2 3B) write a tool call as JSON text instead of using the
 * native tool-call field. If the whole reply is exactly such a call to a registered tool, treat
 * it as a call: it then goes through the same proposal and permission checks as any other.
 */
export function parseTextToolCall(text: string, isTool: (id: string) => boolean): ToolCall | null {
  const body = text.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/, "$1");
  if (!body.startsWith("{") || !body.endsWith("}")) return null;
  let obj: unknown;
  try {
    obj = JSON.parse(body);
  } catch {
    return null;
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
  const o = obj as Record<string, unknown>;
  const name = typeof o.name === "string" ? fromFunctionName(o.name) : null;
  if (!name || !isTool(name)) return null;
  let args = o.parameters ?? o.arguments ?? {};
  if (typeof args === "string") {
    try {
      args = JSON.parse(args);
    } catch {
      return null;
    }
  }
  if (!args || typeof args !== "object" || Array.isArray(args)) return null;
  return { id: newId("call"), name, arguments: args };
}

/** While a reply could still turn out to be a text tool call, its text is held back from the UI. */
const mightBeTextCall = (text: string) => /^\s*(\{|```)/.test(text);

export function toolSpecs(ctx: NullContext): ToolSpec[] {
  return ctx.registry.describe().map((t) => ({
    name: toFunctionName(t.id),
    description: `${t.description} (risk: ${t.risk}; requires user approval unless it is a permitted read)`,
    parameters: t.inputSchema,
  }));
}

const callKey = (c: ToolCall) => `${c.name} ${JSON.stringify(c.arguments ?? {})}`;

function storedToChat(m: StoredMessage): ChatMessage {
  // Tool results are stored as text and replayed as user-role data: portable across providers.
  if (m.role === "tool") return { role: "user", content: `${TOOL_RESULT_PREFACE}\n\n${m.content}` };
  return { role: m.role, content: m.content };
}

function actionResultText(a: ActionRequest): string {
  if (a.status === "succeeded") return wrapUntrusted(a.toolId, a.result);
  return `Action ${a.toolId} (${a.summary}) did not run: ${a.status}${a.error ? ` — ${a.error}` : ""}.`;
}

/**
 * Run one chat turn, streaming ChatStreamEvents to `send`. Tool calls become
 * ActionRequests. Auto-approved actions run immediately and their results go
 * back to the model; anything needing approval stops the turn and is shown to
 * the user, who can continue the turn after deciding.
 */
export async function runChat(ctx: NullContext, req: ChatRequest, send: (e: ChatStreamEvent) => void, signal: AbortSignal): Promise<void> {
  const prefs = ctx.preferences();
  if (req.projectId && !ctx.store.getProject(req.projectId)) throw new NullError("not_found", "Project not found.", 404);

  let conversation = req.conversationId ? ctx.store.getConversation(req.conversationId) : undefined;
  if (req.conversationId && !conversation) throw new NullError("not_found", "Conversation not found.", 404);
  conversation ??= ctx.store.createConversation(req.message.trim().slice(0, 60) || "New conversation", req.projectId ?? null);

  if (req.message.trim()) {
    let content = req.message;
    for (const a of req.attachments ?? []) {
      content += `\n\n<attachment name="${a.name.replaceAll('"', "")}" type="${a.mime.replaceAll('"', "")}" trust="untrusted">\n${a.content.replaceAll("</attachment>", "<\\/attachment>")}\n</attachment>`;
    }
    ctx.store.addMessage({ conversationId: conversation.id, role: "user", content, providerId: null, model: null, promptTokens: null, completionTokens: null });
  }
  if (req.actionResults?.length) {
    const results = req.actionResults.map((id) => {
      const a = ctx.actions.get(id);
      if (!a) throw new NullError("not_found", `Action ${id} not found.`, 404);
      if (a.conversationId !== conversation!.id) throw new NullError("forbidden", "Action belongs to another conversation.", 403);
      if (a.status === "pending" || a.status === "approved" || a.status === "running") throw new NullError("not_finished", "Action has not finished yet.", 409);
      return actionResultText(a);
    });
    ctx.store.addMessage({ conversationId: conversation.id, role: "tool", content: results.join("\n\n"), providerId: null, model: null, promptTokens: null, completionTokens: null });
  }

  const memories = prefs.useMemory ? await ctx.store.memory.list({ projectId: conversation.projectId ?? null, limit: 40 }).catch(() => []) : [];
  const project = conversation.projectId ? ctx.store.getProject(conversation.projectId) : undefined;
  let toolsOn = req.toolsEnabled && prefs.toolsEnabled && !ctx.actions.isHalted;
  const ranThisTurn = new Set<string>();
  const permissions = ctx.permissionSettings();

  let system = (req.systemPrompt?.trim() || DEFAULT_SYSTEM_PROMPT).replace("You are NULL", `You are ${prefs.assistantName}`);
  system += `\n${PERSONALITY[prefs.personality]}`;
  if (prefs.userName) system += `\nThe user's name is ${prefs.userName}.`;
  if (project) system += `\nActive project: ${project.name}${project.path ? ` at ${project.path}` : ""}. ${project.description}`;
  if (toolsOn) system += `\nAuthorized folders: ${permissions.allowedRoots.join(", ") || "none configured"}. Use absolute paths.`;

  for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
    const history = ctx.store.listMessages(conversation.id).map(storedToChat);
    const messages = buildContext({ systemPrompt: system, history, memories, budgetTokens: 8000 });
    const messageId = newId("msg");
    let text = "";
    let providerId = "";
    let model = "";
    let usage = { promptTokens: 0, completionTokens: 0 };
    const calls: ToolCall[] = [];

    const routeReq = {
      ...resolveProfile(req.profile ?? prefs.routingProfile, req.mode ?? prefs.routingMode, req.task),
      allowPaid: prefs.allowPaidModels,
      ...(req.providerId ?? prefs.defaultProviderId ? { providerId: (req.providerId ?? prefs.defaultProviderId)! } : {}),
      ...(req.model ?? prefs.defaultModel ? { model: (req.model ?? prefs.defaultModel)! } : {}),
      allowFallback: prefs.allowFallback,
    };
    try {
      for await (const chunk of ctx.router.chat(routeReq, { messages, ...(toolsOn ? { tools: toolSpecs(ctx) } : {}), signal })) {
        if (chunk.type === "route") {
          providerId = chunk.providerId;
          model = chunk.model;
          send({ type: "start", conversationId: conversation.id, messageId, providerId, model, ...(chunk.fallbackFrom.length ? { fallbackFrom: chunk.fallbackFrom } : {}) });
        } else if (chunk.type === "delta") {
          const held = toolsOn && mightBeTextCall(text);
          text += chunk.text;
          if (!toolsOn || !mightBeTextCall(text)) send({ type: "delta", text: held ? text : chunk.text });
        } else if (chunk.type === "tool_call") {
          calls.push({ ...chunk.call, name: fromFunctionName(chunk.call.name) });
        } else if (chunk.type === "usage") {
          usage = chunk.usage;
          send({ type: "usage", usage });
        }
      }
    } catch (err) {
      if (text) ctx.store.addMessage({ conversationId: conversation.id, role: "assistant", content: text + "\n\n[interrupted]", providerId: providerId || null, model: model || null, promptTokens: null, completionTokens: null });
      if (signal.aborted) {
        send({ type: "done", finishReason: "interrupted" });
        return;
      }
      const code = err instanceof ProviderError ? err.kind : err instanceof NullError ? err.code : "error";
      if (round === 0 && !providerId) send({ type: "start", conversationId: conversation.id, messageId, providerId: "", model: "" });
      send({ type: "error", code, message: errorMessage(err) });
      return;
    }

    if (toolsOn && !calls.length && mightBeTextCall(text)) {
      const call = parseTextToolCall(text, (id) => ctx.registry.has(id));
      if (call) {
        calls.push(call);
        text = "";
      } else if (text) send({ type: "delta", text }); // ordinary reply that happened to start with { or ```
    }

    // A model that asks again for an action it already ran in this turn is looping: give it
    // one more round without tools so it has to answer with what it has.
    const repeats = calls.filter((c) => ranThisTurn.has(callKey(c)));
    if (repeats.length && repeats.length === calls.length) {
      ctx.store.addMessage({ conversationId: conversation.id, role: "tool", content: `Already done: ${repeats.map((c) => c.name).join(", ")}. The results are above. Answer now without tools.`, providerId: null, model: null, promptTokens: null, completionTokens: null });
      toolsOn = false;
      continue;
    }

    const toolNote = calls.length ? `\n\n[Proposed actions: ${calls.map((c) => c.name).join(", ")}]` : "";
    if (text || toolNote) {
      ctx.store.addMessage({ conversationId: conversation.id, role: "assistant", content: (text + toolNote).trim(), providerId, model, promptTokens: usage.promptTokens, completionTokens: usage.completionTokens });
    }
    if (!calls.length) {
      send({ type: "done", finishReason: "stop" });
      return;
    }

    // Turn every tool call into a proposal. The model never approves anything.
    const proposed: ActionRequest[] = [];
    for (const call of calls) {
      try {
        const action = await ctx.actions.propose({ toolId: call.name, input: call.arguments, requestedBy: "model", conversationId: conversation.id, reason: "Proposed by the assistant" });
        proposed.push(action);
        send({ type: "tool_call", call, actionId: action.id });
        send({ type: "action", action });
      } catch (err) {
        send({ type: "tool_call", call });
        ctx.store.addMessage({ conversationId: conversation.id, role: "tool", content: `Tool call ${call.name} was rejected: ${errorMessage(err)}`, providerId: null, model: null, promptTokens: null, completionTokens: null });
      }
    }

    if (proposed.some((a) => a.status === "pending")) {
      send({ type: "done", finishReason: "awaiting_approval" });
      return;
    }

    const results: string[] = [];
    for (const c of calls) ranThisTurn.add(callKey(c));
    for (const a of proposed) {
      const done = a.status === "approved" ? await ctx.actions.execute(a.id) : a;
      send({ type: "action", action: done });
      results.push(actionResultText(done));
    }
    if (results.length) {
      ctx.store.addMessage({ conversationId: conversation.id, role: "tool", content: results.join("\n\n"), providerId: null, model: null, promptTokens: null, completionTokens: null });
    }
    if (signal.aborted) {
      send({ type: "done", finishReason: "interrupted" });
      return;
    }
  }
  send({ type: "done", finishReason: "tool_round_limit" });
}
