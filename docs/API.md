# NULL HTTP API

Base URL: `http://127.0.0.1:4317` (configurable). All request and response bodies are
JSON unless noted. Every schema is defined with zod in
[`packages/shared/src/schemas.ts`](../packages/shared/src/schemas.ts); that file is
the source of truth for field names and limits.

## Authentication and errors

* Every endpoint except `GET /api/health` needs `Authorization: Bearer <token>`.
  The token comes from `NULL_API_TOKEN` or `<data dir>/api-token`.
* Browser requests must come from an origin in `NULL_ALLOWED_ORIGINS`; others get `403`. When the server serves the web app (`NULL_STATIC_DIR`), its own `http://127.0.0.1:<port>` and `http://localhost:<port>` origins are allowed automatically.
* Errors look like `{ "error": { "code": "<code>", "message": "<what happened>" } }`.

| Status | Meaning |
| --- | --- |
| `401` | missing or wrong token |
| `403` | origin not allowed, or the action is not permitted |
| `404` | not found |
| `422` | request body or query failed validation (message lists the fields) |
| `423` | emergency stop is active |
| `429` | rate limited (API routes only; default 600 requests/minute, `NULL_RATE_LIMIT`) |

## Streaming (Server-Sent Events)

`POST /api/chat` and `GET /api/events` respond with `text/event-stream`. Use `fetch`
with a streaming body reader (EventSource cannot send the auth header).

## System

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/api/health` | `{ ok: true }`. No auth. |
| GET | `/api/info` | `ServerInfo`: version, mode, `halted`, data dir. |
| GET | `/api/system/stats` | Real CPU, memory, storage and uptime. `cpu.usagePercent` is `null` until two samples exist. |
| POST | `/api/system/emergency-stop` | Cancels running actions, chat streams and workflow runs, then halts. Returns `{ halted: true, cancelled }`. |
| POST | `/api/system/resume` | Leaves the halted state. |
| GET / PUT | `/api/settings/preferences` | `Preferences`: name, routing mode, default model, voice, personality, … |
| GET / PUT | `/api/settings/permissions` | `PermissionSettings`: allowed roots, auto-approve reads, apps, scripts, git writes, elevated. |
| GET | `/api/audit?limit&before` | Audit trail, newest first. |
| GET | `/api/logs` | Recent server log entries (secrets redacted). |
| POST | `/api/backup` | Writes a consistent SQLite snapshot to `<data dir>/backups/`; returns its path. |
| GET | `/api/models/recommendations` | Local model sizes suited to this machine's memory. |
| GET | `/api/privacy` | What stays local and what can leave, computed from current configuration. |
| GET | `/api/events` | SSE: `hello`, `action`, `audit`, `halted`, `resumed`, `workflow`. |

## AI providers and chat

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/api/providers` | Configured providers with live health and the models each one really lists. Keys are never included; `hasApiKey` says whether one is set. |
| POST | `/api/providers` | Add an `ollama` or `openai-compatible` provider (`ProviderInput`). |
| PUT / DELETE | `/api/providers/:id` | Update or remove. |
| POST | `/api/providers/refresh` | Re-run health checks. |
| PUT | `/api/providers/:id/key` | `{ apiKey }`. Stored encrypted; write-only. |
| DELETE | `/api/providers/:id/key` | Remove the stored key. |
| GET | `/api/usage` | Token usage per provider and model. |
| POST | `/api/chat` | `ChatRequest` → SSE `ChatStreamEvent`s. |

### `POST /api/chat`

```json
{ "message": "What's in notes.txt?", "conversationId": "cnv_…", "toolsEnabled": true,
  "mode": "prefer-local", "task": "general", "model": "llama3.2:3b" }
```

Events, in order:

| Event | Content |
| --- | --- |
| `start` | `conversationId`, `messageId`, `providerId`, `model` |
| `delta` | `text`; repeated as tokens arrive |
| `tool_call` | a tool call the model made |
| `action` | the resulting `ActionRequest` |
| `usage` | token counts |
| `done` | `finishReason`: `stop`, `awaiting_approval`, `interrupted`, `tool_round_limit` (or the provider's own reason, e.g. `length`) |
| `error` | `code`, `message` |

When `finishReason` is `awaiting_approval`, approve or deny the pending actions. Then send
`{ "conversationId": "…", "actionResults": ["act_…"] }` to continue: the results go back
to the model as untrusted data.

## Actions (tool execution)

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/api/tools` | Registered tools with JSON Schema inputs, risk and category. |
| GET | `/api/actions?status&conversationId` | Action requests. |
| POST | `/api/actions` | `{ toolId, input, execute? }`. Proposed as the user; runs immediately only if the permission engine allows it without asking. |
| POST | `/api/actions/:id/approve` | `{ confirmationPhrase? }`. Destructive actions need the exact phrase; elevated ones need two approvals. |
| POST | `/api/actions/:id/deny` | |
| POST | `/api/actions/:id/execute` | Runs an approved action (or retries a failed one). Not allowed for workflow-owned actions. |
| POST | `/api/actions/:id/cancel` | Aborts a running action or withdraws an approved one. |

`ActionRequest.status`: `pending`, `approved`, `denied`, `running`, `succeeded`, `failed`,
`timeout`, `cancelled`.

## Conversations, memory, projects

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/api/conversations?q&projectId&limit&offset` | With `q`: full-text search with snippets. |
| GET / PATCH / DELETE | `/api/conversations/:id` | Read with messages, rename, delete. |
| DELETE | `/api/conversations` | Delete all conversations. |
| GET | `/api/conversations/:id/export?format=md\|json` | Download. |
| GET | `/api/memory?q&category&projectId&scope` | `projectId=global` for global items. Project queries include global items. |
| POST | `/api/memory` | `MemoryInput`. Rejected if it contains a secret, or if `scope` is `cloud` (sync is not implemented). |
| PATCH / DELETE | `/api/memory/:id` | |
| DELETE | `/api/memory` | Delete all memory. |
| GET | `/api/memory/export` | All memory as JSON. |
| GET / POST | `/api/projects` | |
| GET / PUT / DELETE | `/api/projects/:id` | |
| GET | `/api/projects/:id/git` | Status, branch, recent commits. Only for folders inside allowed roots. |
| PUT / DELETE | `/api/integrations/github/token` | Store (encrypted) or remove a GitHub token. |
| GET | `/api/integrations/github/status` | `{ configured: boolean }`. |
| GET | `/api/integrations/github/:owner/:repo` | Repo info, open PRs, recent Actions runs. Read-only. |

## Workflows

| Method | Path | Notes |
| --- | --- | --- |
| GET / POST | `/api/workflows` | `WorkflowInput`. Unknown tools or invalid steps → `422`. |
| PUT / DELETE | `/api/workflows/:id` | |
| POST | `/api/workflows/plan` | Permission plan for an unsaved workflow: per step `auto`, `approval`, `typed-confirmation`, `denied`, `user-gate`. |
| GET | `/api/workflows/:id/plan` | Same for a saved workflow. |
| POST | `/api/workflows/:id/run` | Starts a run; returns the `WorkflowRun`. Steps that need approval appear as pending actions. |
| POST | `/api/workflow-events` | `{ event }`. Starts every enabled workflow with a matching event trigger. |
| GET | `/api/workflow-runs?workflowId` | Run history. |
| POST | `/api/workflow-runs/:id/cancel` | |
| POST | `/api/workflow-runs/:id/gates/:stepId` | `{ approved: boolean }` for an approval-gate step. |
