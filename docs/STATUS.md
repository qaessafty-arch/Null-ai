# NULL — Implementation status

Last updated 2026-12-05 (first run on Windows with Ollama). This file says what works, how it was verified, and what is
missing. If something is not listed as working, assume it does not exist yet.

Legend: ✅ working and tested · 🟡 partial (limits listed) · ⬜ not implemented

## How it was verified (audit of 2026-12-04)

| Check | Result |
| --- | --- |
| `pnpm install --frozen-lockfile` | clean, reproducible |
| `pnpm typecheck` (10 workspace projects) | clean |
| `pnpm test` (Vitest) | **107 passing**: shared 9, core 16, ai 16, memory 12, tools 12, automation 9, server 20, web 13 |
| `pnpm test:e2e` (Playwright, desktop + phone viewport) | **13 passing** |
| `pnpm test:desktop` (Rust, `null-desktop-core`) | 9 unit tests + 1 integration test that launches the real server bundle |
| `pnpm build` (web + server) | succeeds; largest chunks: React 210 KB, motion 92 KB, app shell 37 KB (pre-gzip) |
| Tauri crate | `cargo check --target x86_64-pc-windows-msvc` clean. A native Linux build stops at missing WebKitGTK system libraries (expected in the CI container). **No installer built and not run on Windows yet.** |
| `pnpm audit` (prod and dev) | no known vulnerabilities |
| `cargo audit` | no vulnerabilities; 4 "unmaintained" notices (`chrono` via a Tauri build-time dependency; `zbus`/`zvariant` via the Linux keychain backend), no fixed versions available |
| Run as documented | Option A (dev, two processes) and Option B (one process) from the README, driven in a browser: connect, chat, console clean |
| Layout sweep | all 11 sections × 5 viewports (360, 390, 768, 1024, 1440 px) × 2 servers (no model / model online): no console errors, no failed requests, no sideways scrolling, one `h1` per page, no tap target under 24 px on phones |

E2E runs the real server, SQLite and permission engine against the production web build.
Only the model is replaced, by a test server that speaks the Ollama wire protocol
(`apps/web/e2e/fixtures/model-server.mjs`). The adapters are tested against the documented
wire formats.

### First run on a real machine (Windows, Ollama, `llama3.2:3b`)

Run by the owner on a Windows laptop (CPU only). Chat, routing and an auto-approved
`system.info` call worked. Bugs found and fixed, each with a regression test:

| Problem | Fix |
| --- | --- |
| Provider health was checked only at server start: pulling a model later still gave "No AI provider is online" | Offline or model-less results are re-checked before routing; healthy ones are reused for 60 s |
| Llama 3.2 3B writes tool calls as JSON text and repeats them after getting the result; the raw JSON was shown as the answer | An exact JSON call to a registered tool is treated as a tool call (same permission checks). A repeated call gets one final round without tools. Tool results now tell the model what they are for. |
| "Cannot reach the server" shown when the server was up but the browser blocked the request, or the pasted token had stray characters | Connect form tells these cases apart |

Not yet run against a cloud (OpenAI-compatible) provider.

### Found and fixed in the audit

| Problem | Effect before the fix |
| --- | --- |
| One-process mode (`NULL_STATIC_DIR`) did not allow the server's own origin | Every POST (chat, approvals) failed with 403. The README's own instructions didn't work. |
| Rate limiter also counted static files | Normal navigation hit 429 on JS chunks; pages rendered blank. |
| No-model error was dropped when the new conversation reloaded | Sending a message without a model showed nothing at all, the most common first-run case. |
| Phone: conversation history hidden with no replacement | No way to reopen, search or start conversations on phones. |
| Phone: Home overflowed at 360 px; panel headers squeezed text; model names broke mid-word; tap targets under 24 px | Layout and touch issues. |
| Desktop integration test skipped silently unless an env var was set | `pnpm test:desktop` reported a pass without launching the server. |
| Memory page bundled every zod schema | 110 KB chunk, now 10 KB. |
| Stale docs: API error shape; ARCHITECTURE mentioned `rusqlite`, `sysinfo`, native notifications and a "conversation manager" that don't exist | Docs disagreed with the code. |

Each code fix has a test that fails without it (server, unit or e2e).

## By phase

### 1. Foundation & branding — ✅
pnpm monorepo, shared zod contract (`@null/shared`), strict TypeScript, Vitest projects,
design tokens and primitives (`@null/ui`), ∅ brand mark, animated core with 8 states.

### 2. Desktop & web apps — 🟡
* ✅ Web: Vite PWA with all 11 sections, responsive (rail → icon rail at 1100px → bottom
  bar at 720px), service worker for the app shell (never caches `/api`).
* ✅ Hosting config: `vercel.json` and `netlify.toml` with security headers.
* 🟡 Desktop (Tauri 2): local server launch with per-launch token, master key in the OS
  keychain, tray + **Ctrl+Shift+Backspace** emergency stop, server stopped on exit.
  Limits:
  * Requires **Node.js 22+ on PATH**. A bundled Node sidecar is ⬜.
  * Compile-checked only; installer build and run on Windows are ⬜ verified.
  * Native OS notifications ⬜ (in-app toasts are used).
  * Auto-update ⬜.
  * Code signing ⬜.

### 3. Core & AI adapters — ✅
* Event bus, redacting logger, permission manager, tool registry, action engine.
* Ollama and OpenAI-compatible adapters with streaming, tool calls, health, retries,
  timeouts and usage.
* Model router with four routing modes, fallback before the first token only, and no
  silent fallback from a pinned model.
* Hardware-based local model recommendations (🟡 heuristic, by RAM/CPU only; no GPU
  detection).

### Assistant workspace redesign (stage 2 of [`UPGRADE-PLAN.md`](UPGRADE-PLAN.md)) — ✅
* Collapsible navigation rail and conversation list; the choice is remembered in the browser.
* Presence bar with the live NULL core:
  * state, model and provider (this computer or cloud)
  * time to first word and tokens/s, measured in the browser for replies streamed in this
    session, using the token count the provider reports
* Timeline: action cards appear where they happened, with how long the action took.
  Replies that only requested an action show just the card.
* Markdown subset:
  * headings, lists, bold, italics, inline code
  * code blocks with language label, copy button and light syntax highlighting
  * still React elements only, never injected HTML; links stay plain text
* Response actions: copy, read aloud, and try again after a failed reply.
  Regenerating a successful reply ⬜, because the server has no endpoint to replace a
  stored reply.
* One composer card holds attachments, voice, model, task type, the actions switch and
  send/stop.
* Phone layout: conversation list as a full-screen panel, composer controls wrap into two
  rows.
* Checked by screenshots at 1440, 1024 and 390 px; no sideways scrolling and no console
  errors.

### Home command center (stage 3 of [`UPGRADE-PLAN.md`](UPGRADE-PLAN.md)) — ✅
* Live CPU and memory charts covering the last 2 minutes, sampled every 2.5 s from the
  server's real system stats while the page is visible. Nothing is drawn until two real
  samples exist, and the history starts empty when the page opens (it is not stored).
* Hover or touch shows the exact value and its age; the current value is shown as text.
* AI providers show their measured response time from the last health check.
* "Needs you" (pending approvals and running tasks) and recent activity, as before.
* Checked by screenshots at 1440, 1024 and 390 px; no sideways scrolling and no console
  errors.

### Cloud providers and routing profiles (stage 4 of [`UPGRADE-PLAN.md`](UPGRADE-PLAN.md)) — ✅
* One-step presets for Google Gemini, Groq, OpenRouter, Cloudflare Workers AI, OpenAI,
  LM Studio and a networked Ollama, plus "Other" for any OpenAI-compatible API. Presets
  hold only addresses and key links: no model names, prices or quotas.
* Models come from each provider's live list, including Cloudflare's model search. Price
  and context length are shown only when the provider reports them; OpenRouter's zero-price
  models are marked Free. Long lists can be filtered.
* Never silently paid: a model the provider reports as paid is used only when you pick it,
  unless you switch on "Let NULL choose models the provider reports as paid". Embedding,
  speech and image models are never picked for chat.
* Six profiles, in the composer and as a default on the Models page:
  * **Automatic:** your routing mode and the kind of request
  * **Fast:** small models, from the provider with the lowest measured first-token time
  * **Smart:** the largest model each provider offers
  * **Coding:** a code model when a provider has one
  * **Private:** models on this device or your network only
  * **Offline:** models on this computer only
* First-token time is measured from real replies (rolling average per model) and shown
  per provider. Rate limits are read from the provider's `x-ratelimit-*` headers and
  shown as they were last reported; providers that send none show nothing.
* Servers that reject the streaming usage option are retried once without it.
* ⬜ Not tested against the real cloud services from here (no keys in this environment).
  The adapters are tested over HTTP against servers that speak each wire format.
* ⬜ Verification of a reply by a second model.

### Appearance and model fits — ✅
* Five themes in Settings → Appearance, applied at once and kept in this browser only:
  * **NULL:** the original dark workspace
  * **Brutalist:** hard edges, heavy outlines, offset shadows, and an animated electronic
    background (grid, scan line, glitch slices, signal trace) drawn on a canvas at 30 fps
    and paused while the tab is hidden
  * **Editorial:** light paper, serif headings, hairline rules and a narrow reading column
  * **Minimal:** near-black and grey, thin borders, accent colour only where it matters
  * **Frost:** translucent glass panels over soft gradients, rounded corners, system fonts
* Four accent colours (Arc blue, Mint, Violet, Amber) apply to every theme.
* The animated background is off by default in other themes; the switch in Settings
  turns it off in Brutalist. If the system asks for reduced motion, it draws one still frame.
* Themes are token sets plus a few component rules (`apps/web/src/styles/themes.css`).
  Unknown stored values fall back to the default.
* Models → "Good fits right now" lists models per profile, picked by name from what
  providers report at that moment. It holds no fixed model list and shows "None listed
  right now" when nothing matches.
* Checked by screenshots: all five themes on Home at 1440 px; Settings and Models in
  Brutalist; Brutalist and Frost at 390 px; no sideways scrolling; no console errors.
* ⬜ Not checked on a real Windows display or with a screen reader.

### Motion pass — ✅
* **NULL core:** a one-time ignition (ticks light around the ring, the ∅ draws itself), a
  soft glow that breathes and brightens with activity, a slowly turning orbit, ripples
  while speaking, a faster orbit while processing, and a short shake on error. Still pure
  SVG and CSS.
* **Home entrance**, once per browser session: core ignition, the greeting rising word by
  word, then the command bar, suggestions and panels.
* **Theme switch:** the new theme is revealed in a circle growing from the card you
  clicked (View Transitions API).
* **Section changes:** the page slides in and the navigation marker glides to the new item.
* **Feedback:**
  * buttons, chips and cards press in
  * the command bar glows while focused
  * switches move with a little spring
  * the command palette pops in over a blurred backdrop
  * new messages settle into place
* **Action cards:** pending ones glow amber, running ones show a moving bar, success
  flashes green, and failure nudges.
* **Charts and meters:** live chart lines glide between samples; meters fill on first show.
* **Animated backgrounds** (one switch in Settings): the Brutalist grid, a slow drift of
  light behind the Frost glass, and a breathing aperture of light behind the NULL core.
  In Frost, the glass panel under the pointer catches a soft light.
* With reduced motion requested, view transitions and the entrance are skipped and
  everything else is cut to a still frame. Checked in Chromium with reduced motion at 390 px.
* Not done: the Three.js core and Anime.js from the upgrade plan. The SVG/CSS core
  covers the states at near-zero cost. A WebGL core should wait until frame rates can be
  measured on the Surface.

### 4. Conversation & voice — 🟡
* ✅ Streaming chat, history, full-text search (SQLite FTS5), Markdown/JSON export,
  delete, Stop/interrupt, per-task model routing.
* 🟡 A reply that fails (e.g. no model online) is shown when it happens but not stored:
  reopening that conversation later shows your message without the explanation.
* 🟡 Attachments: text files up to 200 KB, passed to the model as untrusted content.
  Images/PDFs ⬜.
* 🟡 Voice uses the browser Web Speech API: push-to-talk input and spoken replies. It
  depends on the browser. In Chrome, recognition audio is processed by Google's service;
  the Privacy panel says so. Local speech recognition ⬜.
* ⬜ Wake word (by design: push-to-talk only, no background listening).

### 5. Secure computer control — ✅
* Tools:
  * `fs.list`, `fs.read`, `fs.search`, `fs.write`, `fs.mkdir`, `fs.move`, `fs.trash`
    (recoverable)
  * `git.status`, `git.log`, `git.diff`, `git.branches`, `git.commit`, `git.push`
  * `apps.launch` (allowlist), `scripts.run` (approved scripts), `system.info`
* Allowed-root scoping with symlink resolution; sensitive-file blocklist.
* Risk levels with approvals, typed confirmation and double approval for elevated actions.
* Timeouts, cancellation, audit log, emergency stop.
* No shell tool exists.
* Elevated actions (off by default) apply to approved scripts the user marks `elevated`. NULL never raises privileges itself (no UAC/sudo prompt); the script runs as the user.

### 6. Developer workspace — 🟡
* ✅ Projects CRUD, git status/log/diff/branches, approved commit/push (off by default).
* ✅ GitHub: token stored encrypted; repo info, open PRs and recent Actions runs (read-only).
* ⬜ Creating PRs or issues from NULL.
* 🟡 Build/test monitoring is only `scripts.run` with approved scripts plus GitHub
  Actions run status. There is no live log streaming.

### 7. Automation engine — ✅ (🟡 triggers)
* Steps: tool, approval gate, delay. Conditions, retries with backoff, `onError`
  continue, cancellation, live permission plan.
* Triggers:
  * Manual.
  * Interval: runs only while the server is running; missed runs are not caught up.
  * Event: fired via `POST /api/workflow-events`, e.g. from a git hook.
* ⬜ Cron expressions, file-watch triggers.

### 8. Memory & sync — 🟡
* ✅ Memory CRUD, search, export, project isolation, secret rejection.
* ✅ SQLite (server) and IndexedDB (browser) behind one interface.
* ⬜ Semantic/embedding search (keyword/FTS only).
* ⬜ **PostgreSQL sync**: no interface or implementation yet. Memories marked `cloud`
  are rejected by the server rather than silently stored locally.

### 9. Security, testing, performance — 🟡
* ✅ Security tests:
  * path traversal, symlink escape, option injection in git refs
  * prompt injection in file content
  * secret redaction
  * token auth, origin allowlist
  * API keys never returned
* ✅ Playwright e2e for chat, approval flow, denial, emergency stop, connect/offline
  states and phone layout.
* 🟡 Performance: code-split per page, virtualized long lists, motion loaded lazily.
  No formal benchmarks or Lighthouse budget in CI.
* ⬜ CI pipeline configuration (GitHub Actions).
* ⬜ Third-party security audit.

### 10. Packaging — 🟡
* ✅ Web: Vercel/Netlify config; server can also serve the web build itself
  (`NULL_STATIC_DIR`).
* 🟡 Desktop: NSIS/MSI bundle configured; not yet produced (see phase 2).

## Known issues

* The hosted web app (HTTPS) calling a server on `http://127.0.0.1` relies on browsers
  treating loopback as trustworthy. Recent Chrome versions may ask for *local network
  access* permission. You must also add the hosted origin to `NULL_ALLOWED_ORIGINS`.
* `node:sqlite` prints an "experimental" warning on Node 22; the warning is suppressed
  in the start scripts.
