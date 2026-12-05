/**
 * NULL shared contract.
 *
 * Every value that crosses a process boundary (HTTP, IPC, storage) is described
 * here with zod so that it can be validated at the boundary. Types are inferred
 * from the schemas so there is a single source of truth.
 */
import { z } from "zod";

export const Id = z.string().min(1).max(128);
export const IsoDate = z.string();

/* ───────────────────────────── AI ───────────────────────────── */

export const ChatRole = z.enum(["system", "user", "assistant", "tool"]);
export type ChatRole = z.infer<typeof ChatRole>;

export const ToolCall = z.object({
  id: z.string(),
  name: z.string(),
  arguments: z.unknown(),
});
export type ToolCall = z.infer<typeof ToolCall>;

export const ChatMessage = z.object({
  role: ChatRole,
  content: z.string(),
  toolCalls: z.array(ToolCall).optional(),
  toolCallId: z.string().optional(),
  name: z.string().optional(),
});
export type ChatMessage = z.infer<typeof ChatMessage>;

export const ProviderKind = z.enum(["ollama", "openai-compatible"]);
export type ProviderKind = z.infer<typeof ProviderKind>;

export const ProviderConfig = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,40}$/, "lowercase letters, digits and dashes"),
  kind: ProviderKind,
  name: z.string().min(1).max(80),
  baseUrl: z.url(),
  enabled: z.boolean().default(true),
  /** true for providers that run on this machine / LAN (no data leaves the device). */
  local: z.boolean(),
  /** Never contains the key itself: only whether one is stored server-side. */
  hasApiKey: z.boolean().default(false),
  defaultModel: z.string().optional(),
  timeoutMs: z.number().int().min(1000).max(600_000).default(120_000),
});
export type ProviderConfig = z.infer<typeof ProviderConfig>;

export const ProviderStatus = z.enum(["unknown", "online", "offline", "unauthorized", "error"]);
export type ProviderStatus = z.infer<typeof ProviderStatus>;

export const ModelInfo = z.object({
  id: z.string(),
  providerId: z.string(),
  sizeBytes: z.number().optional(),
  parameterSize: z.string().optional(),
  quantization: z.string().optional(),
  family: z.string().optional(),
  /** Only when the provider reports it. */
  contextLength: z.number().optional(),
  /** US dollars per million tokens, only when the provider reports prices (e.g. OpenRouter). */
  pricing: z.object({ promptPerMTok: z.number(), completionPerMTok: z.number() }).optional(),
});
export type ModelInfo = z.infer<typeof ModelInfo>;

export const ProviderHealth = z.object({
  providerId: z.string(),
  status: ProviderStatus,
  latencyMs: z.number().nullable(),
  checkedAt: IsoDate,
  error: z.string().optional(),
  models: z.array(ModelInfo),
});
export type ProviderHealth = z.infer<typeof ProviderHealth>;

export const RoutingMode = z.enum(["local-only", "cloud-only", "prefer-local", "prefer-cloud"]);
export type RoutingMode = z.infer<typeof RoutingMode>;

export const TaskKind = z.enum(["chat", "code", "fast", "smart", "long-context"]);
export type TaskKind = z.infer<typeof TaskKind>;

/**
 * What the user wants from a reply. Each profile maps onto a routing mode and task kind:
 * fast orders providers by measured first-token time, private and offline keep everything
 * on this device (offline: this computer only, no network at all).
 */
export const RoutingProfile = z.enum(["automatic", "fast", "smart", "coding", "private", "offline"]);
export type RoutingProfile = z.infer<typeof RoutingProfile>;

/** Rate limits as the provider last reported them in response headers. Never estimated. */
export const RateLimits = z.object({
  checkedAt: IsoDate,
  requestsLimit: z.number().optional(),
  requestsRemaining: z.number().optional(),
  tokensLimit: z.number().optional(),
  tokensRemaining: z.number().optional(),
  resetRequests: z.string().optional(),
  resetTokens: z.string().optional(),
  retryAfterSeconds: z.number().optional(),
});
export type RateLimits = z.infer<typeof RateLimits>;

export const Usage = z.object({
  promptTokens: z.number().int().nonnegative(),
  completionTokens: z.number().int().nonnegative(),
});
export type Usage = z.infer<typeof Usage>;

export const ChatStreamEvent = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("start"),
    conversationId: z.string(),
    messageId: z.string(),
    providerId: z.string(),
    model: z.string(),
    fallbackFrom: z.array(z.object({ providerId: z.string(), model: z.string(), error: z.string() })).optional(),
  }),
  z.object({ type: z.literal("delta"), text: z.string() }),
  z.object({ type: z.literal("tool_call"), call: ToolCall, actionId: z.string().optional() }),
  z.object({ type: z.literal("action"), action: z.lazy(() => ActionRequest) }),
  z.object({ type: z.literal("usage"), usage: Usage }),
  z.object({ type: z.literal("done"), finishReason: z.string() }),
  z.object({ type: z.literal("error"), message: z.string(), code: z.string() }),
]);
export type ChatStreamEvent = z.infer<typeof ChatStreamEvent>;

export const Attachment = z.object({
  name: z.string().max(260),
  mime: z.string().max(120),
  /** Text content only. Binary attachments are rejected at the boundary. */
  content: z.string().max(200_000),
});
export type Attachment = z.infer<typeof Attachment>;

export const ChatRequest = z.object({
  conversationId: Id.optional(),
  /** May be empty only when continuing with action results. */
  message: z.string().max(100_000).default(""),
  /** Finished action ids whose results are fed back to the model (continue after approval). */
  actionResults: z.array(z.string()).max(20).optional(),
  providerId: z.string().optional(),
  model: z.string().optional(),
  mode: RoutingMode.optional(),
  task: TaskKind.optional(),
  profile: RoutingProfile.optional(),
  projectId: Id.optional(),
  attachments: z.array(Attachment).max(10).optional(),
  toolsEnabled: z.boolean().default(false),
  systemPrompt: z.string().max(10_000).optional(),
}).refine((r) => r.message.trim().length > 0 || (r.actionResults?.length ?? 0) > 0, { message: "message is required", path: ["message"] });
export type ChatRequest = z.infer<typeof ChatRequest>;

export const Preferences = z.object({
  userName: z.string().max(60).default(""),
  routingMode: RoutingMode.default("prefer-local"),
  defaultProviderId: z.string().nullable().default(null),
  defaultModel: z.string().nullable().default(null),
  allowFallback: z.boolean().default(true),
  /** Off: a model the provider reports as paid is used only when you pick it yourself. */
  allowPaidModels: z.boolean().default(false),
  routingProfile: RoutingProfile.default("automatic"),
  assistantName: z.string().min(1).max(40).default("NULL"),
  personality: z.enum(["precise", "friendly", "terse", "mentor"]).default("precise"),
  voiceName: z.string().max(200).nullable().default(null),
  speechRate: z.number().min(0.5).max(2).default(1),
  speakResponses: z.boolean().default(false),
  toolsEnabled: z.boolean().default(true),
  useMemory: z.boolean().default(true),
});
export type Preferences = z.infer<typeof Preferences>;

export const ProviderInput = ProviderConfig.omit({ hasApiKey: true });
export type ProviderInput = z.infer<typeof ProviderInput>;

/* ─────────────────────────── Actions ─────────────────────────── */

export const RiskLevel = z.enum(["read", "write", "destructive", "elevated"]);
export type RiskLevel = z.infer<typeof RiskLevel>;

export const ActionStatus = z.enum([
  "pending",
  "approved",
  "denied",
  "running",
  "succeeded",
  "failed",
  "cancelled",
  "timeout",
]);
export type ActionStatus = z.infer<typeof ActionStatus>;

export const Actor = z.enum(["model", "user", "workflow", "system"]);
export type Actor = z.infer<typeof Actor>;

export const ActionRequest = z.object({
  id: z.string(),
  toolId: z.string(),
  input: z.unknown(),
  risk: RiskLevel,
  status: ActionStatus,
  reason: z.string(),
  requestedBy: Actor,
  conversationId: z.string().optional(),
  workflowRunId: z.string().optional(),
  /** The phrase the user must type to approve destructive actions. */
  confirmationPhrase: z.string().optional(),
  /** Elevated actions need two separate approvals. */
  approvalsRequired: z.number().int().min(1).max(2),
  approvalsGiven: z.number().int().min(0),
  createdAt: IsoDate,
  decidedAt: IsoDate.optional(),
  startedAt: IsoDate.optional(),
  finishedAt: IsoDate.optional(),
  result: z.unknown().optional(),
  error: z.string().optional(),
  summary: z.string(),
});
export type ActionRequest = z.infer<typeof ActionRequest>;

export const ToolCategory = z.enum(["filesystem", "system", "git", "apps", "scripts", "workspace", "memory"]);
export type ToolCategory = z.infer<typeof ToolCategory>;

export const ToolDescriptor = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string(),
  category: ToolCategory,
  risk: RiskLevel,
  inputSchema: z.record(z.string(), z.unknown()),
  timeoutMs: z.number().int(),
});
export type ToolDescriptor = z.infer<typeof ToolDescriptor>;

export const AppEntry = z.object({
  id: z.string().regex(/^[a-z0-9-]{1,40}$/),
  name: z.string().min(1).max(80),
  /** Absolute path to an executable. Arguments are fixed and never model supplied. */
  command: z.string().min(1).max(1024),
  args: z.array(z.string().max(512)).max(16).default([]),
  /** If true, a single path argument (validated against allowed roots) may be appended. */
  acceptsPath: z.boolean().default(false),
});
export type AppEntry = z.infer<typeof AppEntry>;

export const ScriptEntry = z.object({
  id: z.string().regex(/^[a-z0-9-]{1,40}$/),
  name: z.string().min(1).max(80),
  command: z.string().min(1).max(1024),
  args: z.array(z.string().max(512)).max(32).default([]),
  cwd: z.string().max(1024).optional(),
  timeoutMs: z.number().int().min(1000).max(3_600_000).default(300_000),
  risk: RiskLevel.default("write"),
});
export type ScriptEntry = z.infer<typeof ScriptEntry>;

export const PermissionSettings = z.object({
  allowedRoots: z.array(z.string().min(1)).max(64).default([]),
  autoApproveReads: z.boolean().default(false),
  allowedApps: z.array(AppEntry).max(64).default([]),
  approvedScripts: z.array(ScriptEntry).max(64).default([]),
  gitWritesEnabled: z.boolean().default(false),
  elevatedEnabled: z.boolean().default(false),
  maxFileReadBytes: z.number().int().min(1024).max(10_000_000).default(1_000_000),
});
export type PermissionSettings = z.infer<typeof PermissionSettings>;

export const ApproveActionRequest = z.object({
  confirmationPhrase: z.string().max(200).optional(),
});

/* ─────────────────────────── Memory ─────────────────────────── */

export const MemoryCategory = z.enum(["preference", "project", "conversation_summary", "development", "workflow"]);
export type MemoryCategory = z.infer<typeof MemoryCategory>;

export const MemoryScope = z.enum(["local", "cloud"]);
export type MemoryScope = z.infer<typeof MemoryScope>;

export const MemoryItem = z.object({
  id: z.string(),
  category: MemoryCategory,
  content: z.string().min(1).max(20_000),
  projectId: z.string().nullable(),
  scope: MemoryScope,
  tags: z.array(z.string().max(40)).max(20),
  source: Actor,
  createdAt: IsoDate,
  updatedAt: IsoDate,
});
export type MemoryItem = z.infer<typeof MemoryItem>;

export const MemoryInput = MemoryItem.pick({ category: true, content: true }).extend({
  projectId: z.string().nullable().default(null),
  scope: MemoryScope.default("local"),
  tags: z.array(z.string().max(40)).max(20).default([]),
});
export type MemoryInput = z.infer<typeof MemoryInput>;

export const Conversation = z.object({
  id: z.string(),
  title: z.string(),
  projectId: z.string().nullable(),
  createdAt: IsoDate,
  updatedAt: IsoDate,
});
export type Conversation = z.infer<typeof Conversation>;

export const StoredMessage = z.object({
  id: z.string(),
  conversationId: z.string(),
  role: ChatRole,
  content: z.string(),
  createdAt: IsoDate,
  providerId: z.string().nullable(),
  model: z.string().nullable(),
  promptTokens: z.number().nullable(),
  completionTokens: z.number().nullable(),
});
export type StoredMessage = z.infer<typeof StoredMessage>;

export const Project = z.object({
  id: z.string(),
  name: z.string().min(1).max(120),
  path: z.string().max(1024).nullable(),
  description: z.string().max(2000),
  repoUrl: z.string().max(500).nullable(),
  createdAt: IsoDate,
  updatedAt: IsoDate,
});
export type Project = z.infer<typeof Project>;

export const ProjectInput = z.object({
  name: z.string().min(1).max(120),
  path: z.string().max(1024).nullable().default(null),
  description: z.string().max(2000).default(""),
  repoUrl: z.string().max(500).nullable().default(null),
});
export type ProjectInput = z.infer<typeof ProjectInput>;

/* ───────────────────────── Automation ───────────────────────── */

export const Condition = z.object({
  stepId: z.string(),
  /** Dot path into the step output, e.g. "result.clean". Empty = whole output. */
  path: z.string().max(200).default(""),
  op: z.enum(["eq", "neq", "truthy", "falsy", "exists", "succeeded", "failed"]),
  value: z.union([z.string(), z.number(), z.boolean(), z.null()]).optional(),
});
export type Condition = z.infer<typeof Condition>;

export const RetryPolicy = z.object({
  attempts: z.number().int().min(1).max(10).default(1),
  backoffMs: z.number().int().min(0).max(600_000).default(1000),
});
export type RetryPolicy = z.infer<typeof RetryPolicy>;

export const WorkflowStep = z.discriminatedUnion("type", [
  z.object({
    id: z.string().regex(/^[a-z0-9_-]{1,40}$/),
    type: z.literal("tool"),
    name: z.string().max(120),
    toolId: z.string(),
    input: z.record(z.string(), z.unknown()).default({}),
    retry: RetryPolicy.optional(),
    onError: z.enum(["stop", "continue"]).default("stop"),
    when: Condition.optional(),
  }),
  z.object({
    id: z.string().regex(/^[a-z0-9_-]{1,40}$/),
    type: z.literal("approval"),
    name: z.string().max(120),
    message: z.string().max(1000),
    when: Condition.optional(),
  }),
  z.object({
    id: z.string().regex(/^[a-z0-9_-]{1,40}$/),
    type: z.literal("delay"),
    name: z.string().max(120),
    ms: z.number().int().min(0).max(3_600_000),
    when: Condition.optional(),
  }),
]);
export type WorkflowStep = z.infer<typeof WorkflowStep>;

export const WorkflowTrigger = z.discriminatedUnion("type", [
  z.object({ type: z.literal("manual") }),
  z.object({ type: z.literal("interval"), minutes: z.number().int().min(1).max(10_080) }),
  z.object({ type: z.literal("event"), event: z.string().max(80) }),
]);
export type WorkflowTrigger = z.infer<typeof WorkflowTrigger>;

export const WorkflowInput = z.object({
  name: z.string().min(1).max(120),
  description: z.string().max(2000).default(""),
  enabled: z.boolean().default(true),
  trigger: WorkflowTrigger,
  steps: z.array(WorkflowStep).min(1).max(50),
});
export type WorkflowInput = z.infer<typeof WorkflowInput>;

export const Workflow = WorkflowInput.extend({
  id: z.string(),
  createdAt: IsoDate,
  updatedAt: IsoDate,
});
export type Workflow = z.infer<typeof Workflow>;

export const StepRunStatus = z.enum([
  "pending",
  "running",
  "awaiting_approval",
  "succeeded",
  "failed",
  "skipped",
  "cancelled",
]);
export type StepRunStatus = z.infer<typeof StepRunStatus>;

export const StepRun = z.object({
  stepId: z.string(),
  status: StepRunStatus,
  attempts: z.number().int(),
  output: z.unknown().optional(),
  error: z.string().optional(),
  actionId: z.string().optional(),
  startedAt: IsoDate.optional(),
  finishedAt: IsoDate.optional(),
});
export type StepRun = z.infer<typeof StepRun>;

export const WorkflowRun = z.object({
  id: z.string(),
  workflowId: z.string(),
  status: z.enum(["running", "awaiting_approval", "succeeded", "failed", "cancelled"]),
  trigger: z.string(),
  startedAt: IsoDate,
  finishedAt: IsoDate.optional(),
  steps: z.array(StepRun),
});
export type WorkflowRun = z.infer<typeof WorkflowRun>;

/* ─────────────────────────── System ─────────────────────────── */

export const SystemStats = z.object({
  hostname: z.string(),
  platform: z.string(),
  release: z.string(),
  arch: z.string(),
  uptimeSec: z.number(),
  cpu: z.object({
    model: z.string(),
    cores: z.number(),
    /** null until two samples exist: we never invent a number. */
    usagePercent: z.number().nullable(),
    loadAvg: z.array(z.number()),
  }),
  memory: z.object({ totalBytes: z.number(), freeBytes: z.number(), usedBytes: z.number() }),
  storage: z.array(z.object({ path: z.string(), totalBytes: z.number(), freeBytes: z.number() })),
  sampledAt: IsoDate,
});
export type SystemStats = z.infer<typeof SystemStats>;

export const AuditEntry = z.object({
  id: z.string(),
  at: IsoDate,
  kind: z.string(),
  actor: Actor,
  summary: z.string(),
  data: z.record(z.string(), z.unknown()).optional(),
});
export type AuditEntry = z.infer<typeof AuditEntry>;

export const AssistantState = z.enum([
  "idle",
  "listening",
  "processing",
  "thinking",
  "speaking",
  "executing",
  "interrupted",
  "error",
]);
export type AssistantState = z.infer<typeof AssistantState>;

export const ServerInfo = z.object({
  name: z.literal("NULL"),
  version: z.string(),
  mode: z.enum(["server", "desktop"]),
  halted: z.boolean(),
  dataDir: z.string().optional(),
  capabilities: z.object({
    computerControl: z.boolean(),
    git: z.boolean(),
    scripts: z.boolean(),
  }),
});
export type ServerInfo = z.infer<typeof ServerInfo>;
