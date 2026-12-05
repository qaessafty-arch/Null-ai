# NULL upgrade: audit and plan

Written 2026-12-05, after NULL's first real run on Windows with Ollama. It responds to the
"next-generation redesign" brief. It says what exists, what the brief asks for, what is
feasible on which hardware, and the order of work. Status per feature stays in
[`STATUS.md`](STATUS.md).

## 1. Audit summary

**Works and is tested** (details in STATUS.md):
* **Server:** Fastify server, token auth, origin allowlist, SQLite with FTS search.
* **Tools:** registered tool system with risk levels, approvals, typed confirmations,
  audit log and emergency stop. No shell tool.
* **Models:** Ollama and OpenAI-compatible adapters, streaming, router with fallback,
  usage tracking.
* **Assistant:** streaming chat with history, search and export; text attachments;
  push-to-talk and spoken replies through the browser's Web Speech API.
* **Automation:** workflow engine with approval gates.
* **Other sections:** projects with git and read-only GitHub; files, memory, activity,
  system and settings.
* **Desktop:** Tauri shell. It passes a compile check only and has never run on Windows.

**Found on the first real run (fixed):**
* Health was cached at server start.
* Llama 3.2's text-written tool calls were shown as raw JSON.
* Misleading connection errors.
* A slow multi-step start.

**UI problems** (agreeing with the brief):
* **Space:** the assistant canvas is empty; the sidebar and history are fixed-width and
  take space even when not needed.
* **Hierarchy:** assistant and user messages differ only by a thin border; tool results
  are a separate list at the bottom instead of sitting where they happened.
* **Status:** no visible latency, provider or "who is answering" status.
* **Composer:** model, task and actions controls sit in a header far from the input.
* **Markdown:** only paragraphs and code fences; no lists, headings, copy buttons or
  highlighting.

**Not built** (from STATUS):
* PostgreSQL sync, accounts and online sync
* local speech engines, wake word
* image and PDF input
* semantic memory search
* PR and issue creation
* CI

## 2. What the brief asks for, and what is realistic

| Area | Plan | Notes |
| --- | --- | --- |
| Visual redesign | **Do now**, in stages, starting with the assistant workspace | Keeps the existing tokens (Void, Arc, Amber, Red) and adds a controlled cyan. One memorable element, the live NULL core as the assistant's presence, rather than effects everywhere. |
| Cloud providers | **Do next.** Gemini, Groq, OpenRouter and Cloudflare Workers AI all offer OpenAI-compatible endpoints, so they become presets of the existing adapter. Models come from each provider's live `/models` list. | Needs your API keys. Free-tier limits change often, so NULL shows the limits the provider reports instead of a hardcoded list. Nothing switches to a paid model silently: pinned models never fall back. |
| Routing profiles | Fast, Smart, Coding, Private, Offline, Automatic map onto the existing router modes and task kinds, plus measured latency. | Verification by a second model: opt-in per message. Off by default because it doubles cost and time. |
| Speed | First-token latency and tokens per second are measured and shown. Context trimming exists; conversation summarization comes later. | A 3B model on a Surface CPU stays at a few seconds per reply. Cloud models are faster. |
| Voice | Stage 1: Web Speech, adding continuous conversation, interruption and device selection. Stage 2: local Whisper through a `whisper.cpp` binary run by the desktop app, and Piper for speech. | Local speech recognition needs a native binary, so it fits the desktop app, not the browser. The wake word stays **opt-in** and runs locally only. It was excluded at first for privacy. |
| 3D core | Three.js core, loaded only when shown, with an SVG fallback and a reduced-motion mode. Renders only while the state changes or audio plays. | Must stay smooth on the Surface's integrated graphics; the frame rate will be measured there. |
| Motion | Replace the current `motion` library with Anime.js as the single animation system. GSAP only if a concrete effect needs it. | Two libraries for the same job means a heavier app for no gain. |
| Online | Stage 1: the web app on Netlify or Cloudflare Pages, connecting to your own NULL server (already supported). Stage 2: a Cloudflare Worker with accounts, settings and conversation sync on D1, and cloud-model routing only. | The public site never gets file, terminal or Ollama access: those exist only on your machine. Stage 2 is a second backend with sign-in and needs your Cloudflare account. |
| Desktop | Build and test the Windows installer on a real machine; bundle Node so it isn't a requirement. | Needs a Windows build: GitHub Actions or your PC. |

## 3. Order of work

1. ✅ **Audit** (this document).
2. ✅ **Assistant workspace redesign:**
   * collapsible navigation and history
   * presence and status bar (state, model, provider, first-token latency, speed)
   * tool cards inline in the timeline
   * Markdown with lists and headings; code blocks with copy and highlighting
   * response actions (copy, read aloud, retry a failed reply; regenerating a
     successful reply needs a server endpoint and is not done yet)
   * a composer that holds model, task and actions controls
   * separate phone and tablet layouts
3. ✅ **Home as a command center:**
   * live system charts
   * provider health
   * pending approvals
   * recent runs
4. ✅ **Cloud provider presets**, live model discovery, latency measurements, routing profiles,
   per-provider limits. Verification by a second model is not done yet.
5. **Voice stage 1:** continuous mode, interruption, device selection, the eight visual
   states.
6. 🟡 **3D core and Anime.js motion system.** Motion pass done in CSS and View
   Transitions (see STATUS); the WebGL core and Anime.js are not done.
7. **Online stage 1:** deploy the web app.
8. **Desktop:** Windows installer build and test, bundled Node.
9. **Voice stage 2**, local engines (desktop).
10. **Online stage 2**, accounts and sync (needs your decision and accounts).

After every stage: tests, a screenshot check at phone, tablet and desktop widths, a
STATUS.md update, then commit.

## 4. Decisions (answered: "do all")

* **Cloud providers:** all four presets (Gemini, Groq, OpenRouter, Cloudflare). Keys are
  entered in NULL's Models page, never in chat or code.
* **Online stage 2:** yes, on Cloudflare (Worker and D1). Deploying it needs your
  Cloudflare account.
* **Wake word:** yes, local only and opt-in.
