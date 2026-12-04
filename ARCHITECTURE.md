# NULL — Architecture

> NULL — Build. Execute. Automate.

This document is the source of truth for how NULL is put together, why, and what
state each part is in. If the code and this document disagree, the code wins and
this document has a bug.

## 1. Repository audit (2026-12-04)

| Item | Finding | Consequence |
| --- | --- | --- |
| Existing code | None. Empty repository, no commits. | Greenfield. Nothing to preserve or migrate. |
| Node.js | 22.23 with built-in `node:sqlite` (SQLite 3.54) | Local SQLite storage with **no native module builds** (no `better-sqlite3` toolchain pain on Windows). |
| pnpm | 10.28 | pnpm workspaces monorepo. |
| Rust | 1.97 | Tauri 2 desktop backend can be written and unit tested. |
| WebKitGTK | Not installed in CI container | Full Tauri bundle cannot be linked in the Linux build container. Windows (WebView2) is the target platform; desktop is built on Windows. |
| Ollama | Not running in CI container | Adapters are tested against real local HTTP servers speaking the Ollama/OpenAI wire protocols in tests. Production code never fabricates responses. |

## 2. Architectural risks and decisions

| Risk | Decision |
| --- | --- |
| Model-driven computer control is dangerous (prompt injection, hallucinated commands). | No shell tool exists. Every capability is a **registered tool** with a strict schema, risk level and permission scope. The model can only *propose*. Approval is a separate authenticated user request. |
| Credentials leaking into the frontend bundle. | Cloud API keys live only in the server/desktop backend (encrypted at rest). The UI only ever sees `configured: true/false`. |
| Native SQLite modules break on Windows installs. | Use the built-in `node:sqlite` (Node 22+). The desktop app runs the same server, so there is one storage implementation and no native module to build. |
| A hosted web deployment cannot touch the user's computer. | Hosted web app runs in **browser mode**: chat via a NULL server the user points it at, IndexedDB memory, and computer-control sections show an honest "requires NULL server / desktop" state. |
| Huge scope. | Phased delivery. Each phase ships tested, documented, working code before the next starts. |
| Fake data creeping into dashboards. | System stats come from Node's `os` and `fs.statfs` on the server. When data is unavailable the UI shows an explicit unavailable state (e.g. CPU "measuring…" until two samples exist), never placeholder numbers. |

## 3. System overview

```
┌──────────────── apps/web (React + Vite PWA) ────────────────┐
│ Home · Assistant · Projects · Files · Automations · Terminal │
│ Models · Memory · Activity · System · Settings              │
│      uses @null/ui, @null/shared, @null/memory (IndexedDB)  │
└──────────────┬──────────────────────────────┬────────────────┘
               │ HTTP + SSE (bearer token)    │ (inside desktop)
┌──────────────▼──────────────┐   ┌───────────▼──────────────┐
│ apps/server (Fastify)       │   │ apps/desktop (Tauri 2)   │
│  auth · rate limit · zod    │   │  Rust: keyring, tray,    │
│  /chat (SSE) /actions       │   │  global emergency stop,  │
│  /memory /workflows /system │   │  starts + stops server   │
└──────────────┬──────────────┘   └──────────────────────────┘
               │
┌──────────────▼──────────────────────────────────────────────┐
│ packages/core       event bus · logger · permission manager │
│                     tool registry · action engine · audit   │
│ packages/ai         provider adapters · model router        │
│ packages/tools      fs · system · git · apps · scripts      │
│ packages/memory     SQLite + IndexedDB stores               │
│ packages/automation workflow engine                         │
│ packages/shared     types + zod API contracts               │
└──────────────────────────────────────────────────────────────┘
```

### 3.1 Packages

| Package | Responsibility |
| --- | --- |
| `@null/shared` | Domain types and zod schemas shared by every runtime. The API contract. |
| `@null/core` | Event bus, structured logger, permission manager, tool registry, action engine (propose → evaluate → approve → execute), emergency stop, context builder (system prompt + memory + history within a token budget). Runtime-agnostic. Conversation flow (tool rounds, approvals, continuation) lives in `apps/server/src/chat.ts`. |
| `@null/ai` | `AIProvider` interface, Ollama adapter, OpenAI-compatible adapter, health checks, retry/timeout, model router with fallback, usage accounting. Uses `fetch` only. |
| `@null/tools` | Node implementations of registered tools (filesystem within allowed roots, system info, git read/approved writes, allowlisted apps, approved scripts). |
| `@null/memory` | `MemoryStore` interface, SQLite implementation (`node:sqlite`) with migrations, IndexedDB implementation for the browser, secret detection. |
| `@null/automation` | Workflow definitions, validation, execution plan, engine with conditions, retries, approval gates, cancellation, scheduling. |
| `@null/ui` | Design tokens and React primitives (the NULL look). |
| `@null/config` | Shared TS configuration. |

### 3.2 The action pipeline (security core)

```
model tool-call ─► ActionEngine.propose()
                     │ 1. registry lookup (unknown tool → rejected)
                     │ 2. zod input validation (invalid → rejected)
                     │ 3. halted? (emergency stop → rejected)
                     │ 4. PermissionManager.evaluate() → deny | allow | ask
                     ▼
               ActionRequest{status: pending|denied|approved}
                     │ user approves via authenticated API (never the model)
                     ▼
               ActionEngine.execute()  timeout + AbortSignal + audit log
```

* Risk levels: `read`, `write`, `destructive`, `elevated`.
* `read` inside an allowed scope may be auto-approved if the user enabled it.
* `write` and above always ask. `destructive` asks with a typed confirmation.
  `elevated` requires a second confirmation and is disabled by default.
* Tool outputs are wrapped as untrusted data before being returned to a model.
* The emergency stop aborts every running action, stream and workflow and puts the
  engine into a halted state until the user resumes.

### 3.3 AI routing

`ModelRouter.select({ mode, task, preferred })`:

* modes: `local-only`, `cloud-only`, `prefer-local`, `prefer-cloud`.
* considers only providers whose last health check succeeded and that report the model.
* on a connection failure *before* any token is streamed, falls back to the next candidate
  and reports the fallback; never after tokens have been emitted.
* never reports a model as running unless the provider lists it.

### 3.4 Storage

* Server/desktop: SQLite (`node:sqlite`), WAL mode, numbered migrations in `@null/memory`.
* Browser: IndexedDB, same `MemoryStore` interface.
* Optional PostgreSQL sync: not implemented (see `docs/STATUS.md`).
* Backups: `POST /api/backup` writes a consistent `VACUUM INTO` snapshot to `<data dir>/backups/`.

## 4. Phased execution plan

Status legend: ✅ done · 🟡 partial · ⬜ not started. Details and verification: `docs/STATUS.md`.

| Phase | Scope | Completion criteria | Status |
| --- | --- | --- | --- |
| 1 Foundation & branding | Monorepo, shared types, tokens, docs, test harness | Workspace installs, typechecks, tests run; brand system in `@null/ui` | ✅ |
| 2 Desktop & web apps | Vite PWA shell with all 11 sections, responsive layout; Tauri 2 shell | Web builds; desktop Rust code compiles on supported platforms | 🟡 desktop not built/run on Windows yet |
| 3 Core & AI adapters | Event bus, permissions, registry, Ollama + OpenAI adapters, router | Adapter tests against wire-compatible servers; router fallback tests | ✅ |
| 4 Conversation & voice | Streaming chat, history, search, export, push-to-talk, TTS, AI core states | Chat streams end to end; voice uses Web Speech API where available | 🟡 browser speech only; text attachments only |
| 5 Secure computer control | fs/system/git/apps/scripts tools, approvals, audit, emergency stop | Permission tests incl. path traversal & injection | ✅ |
| 6 Developer workspace | Projects, git info, GitHub API, build/test monitoring | Project CRUD + git status in UI | 🟡 GitHub read-only |
| 7 Automation engine | Workflows, triggers, conditions, retries, approvals, cancellation | Engine tests for each control path | ✅ (no cron/file-watch triggers) |
| 8 Memory & sync | Memory CRUD/search/export, project isolation, secret rejection | Store tests on SQLite | 🟡 no PostgreSQL sync, no semantic search |
| 9 Security/testing/perf | Security tests, e2e, perf checks | Playwright suite green | 🟡 no CI pipeline, no perf budget |
| 10 Packaging | Tauri bundling, Vercel/Netlify config | Deploy config + installer docs | 🟡 installer not produced yet |

The smallest working MVP is: **server + web app where a user can chat with a local Ollama
model (or any OpenAI-compatible endpoint) with streaming, see real system stats, and have
the model propose a file read inside an allowed folder that the user approves.**
