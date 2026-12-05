import type { ProviderKind } from "./schemas.ts";

/**
 * Connection presets for known providers. They hold only addresses and where to get a key:
 * no model names, prices or quotas, because those change. NULL reads models from each
 * provider's live list and shows prices and limits only when the provider reports them.
 */
export interface ProviderPreset {
  id: string;
  name: string;
  kind: ProviderKind;
  /** May contain {accountId}, filled in from the form. */
  baseUrl: string;
  local: boolean;
  needsKey: boolean;
  needsAccountId?: boolean;
  /** Where the user creates a key. */
  keyUrl?: string;
  keyLabel?: string;
  note: string;
}

export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: "gemini",
    name: "Google Gemini",
    kind: "openai-compatible",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    local: false,
    needsKey: true,
    keyUrl: "https://aistudio.google.com/apikey",
    keyLabel: "Gemini API key",
    note: "Google's models through their OpenAI-compatible endpoint. Pricing and limits depend on your Google account.",
  },
  {
    id: "groq",
    name: "Groq",
    kind: "openai-compatible",
    baseUrl: "https://api.groq.com/openai/v1",
    local: false,
    needsKey: true,
    keyUrl: "https://console.groq.com/keys",
    keyLabel: "Groq API key",
    note: "Open models on fast hardware. Groq reports rate limits with each reply; NULL shows them.",
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    kind: "openai-compatible",
    baseUrl: "https://openrouter.ai/api/v1",
    local: false,
    needsKey: true,
    keyUrl: "https://openrouter.ai/keys",
    keyLabel: "OpenRouter API key",
    note: "Many providers behind one key. OpenRouter reports each model's price, so free models are marked and paid ones are never picked automatically.",
  },
  {
    id: "cloudflare",
    name: "Cloudflare Workers AI",
    kind: "openai-compatible",
    baseUrl: "https://api.cloudflare.com/client/v4/accounts/{accountId}/ai/v1",
    local: false,
    needsKey: true,
    needsAccountId: true,
    keyUrl: "https://dash.cloudflare.com/profile/api-tokens",
    keyLabel: "API token with Workers AI permission",
    note: "Models on Cloudflare's network. Needs your account ID (shown in the Cloudflare dashboard) and an API token.",
  },
  {
    id: "openai",
    name: "OpenAI",
    kind: "openai-compatible",
    baseUrl: "https://api.openai.com/v1",
    local: false,
    needsKey: true,
    keyUrl: "https://platform.openai.com/api-keys",
    keyLabel: "OpenAI API key",
    note: "Paid API. Usage is billed to your OpenAI account.",
  },
  {
    id: "lm-studio",
    name: "LM Studio",
    kind: "openai-compatible",
    baseUrl: "http://127.0.0.1:1234/v1",
    local: true,
    needsKey: false,
    note: "Models running in LM Studio on this computer. Start its local server first.",
  },
  {
    id: "ollama-lan",
    name: "Ollama on another machine",
    kind: "ollama",
    baseUrl: "http://192.168.1.10:11434",
    local: true,
    needsKey: false,
    note: "An Ollama server on your network. Change the address to that machine's.",
  },
];

/** Fill a preset's address. Account IDs are hex strings; anything else is rejected. */
export function presetBaseUrl(preset: ProviderPreset, accountId?: string): string {
  if (!preset.needsAccountId) return preset.baseUrl;
  const id = (accountId ?? "").trim();
  if (!/^[a-f0-9]{32}$/i.test(id)) throw new Error("The Cloudflare account ID is 32 letters and digits (0-9, a-f).");
  return preset.baseUrl.replace("{accountId}", id);
}
