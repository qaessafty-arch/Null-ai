import { useSyncExternalStore } from "react";

/**
 * Appearance is a browser setting: it changes how NULL looks on this device and never
 * touches the server, conversations or providers.
 */
export const THEMES = [
  { id: "null", label: "NULL", desc: "The original dark workspace: navy panels and a quiet electric blue.", swatch: ["#04060c", "#13213f", "#2f7bff"] },
  { id: "brutal", label: "Brutalist", desc: "Hard edges, heavy outlines and offset shadows, over an animated electronic grid.", swatch: ["#050505", "#f2f2f2", "#ff3b3b"] },
  { id: "editorial", label: "Editorial", desc: "Light paper, serif headings, hairline rules and a narrow reading column.", swatch: ["#f5f1e8", "#1c1a16", "#1f4fd1"] },
  { id: "minimal", label: "Minimal", desc: "Near-black and grey, thin borders, almost no colour. Accent only where it matters.", swatch: ["#0b0b0c", "#26262a", "#ececee"] },
  { id: "frost", label: "Frost", desc: "Translucent glass panels, soft depth and rounded corners, in the style of modern Apple interfaces.", swatch: ["#0a0d1a", "#ffffff", "#7aa7ff"] },
] as const;

export const ACCENTS = [
  { id: "arc", label: "Arc blue", value: "#2f7bff" },
  { id: "mint", label: "Mint", value: "#2fd4a0" },
  { id: "violet", label: "Violet", value: "#8b7bff" },
  { id: "amber", label: "Amber", value: "#f0b54a" },
] as const;

export type ThemeId = (typeof THEMES)[number]["id"];
export type AccentId = (typeof ACCENTS)[number]["id"];

export interface Appearance {
  theme: ThemeId;
  accent: AccentId;
  /** Animated background: the Brutalist grid, the Frost drift, the glow behind the NULL core. */
  fx: boolean;
}

const KEY = "null.appearance";
export const DEFAULT_APPEARANCE: Appearance = { theme: "null", accent: "arc", fx: true };

/** Anything unknown from storage falls back to the default, so a bad value can't break the page. */
export function sanitizeAppearance(x: unknown): Appearance {
  const o = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
  const theme = THEMES.find((t) => t.id === o.theme)?.id ?? DEFAULT_APPEARANCE.theme;
  const accent = ACCENTS.find((a) => a.id === o.accent)?.id ?? DEFAULT_APPEARANCE.accent;
  const fx = typeof o.fx === "boolean" ? o.fx : DEFAULT_APPEARANCE.fx;
  return { theme, accent, fx };
}

export function readAppearance(storage: Pick<Storage, "getItem"> | undefined = safeStorage()): Appearance {
  try {
    const raw = storage?.getItem(KEY);
    return raw ? sanitizeAppearance(JSON.parse(raw)) : { ...DEFAULT_APPEARANCE };
  } catch {
    return { ...DEFAULT_APPEARANCE };
  }
}

function safeStorage(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

/** Themes with an animated background. Editorial and Minimal stay still by design. */
export const FX_THEMES: readonly ThemeId[] = ["null", "brutal", "frost"];

/** Sets data attributes and the accent on the root element; the stylesheet does the rest. */
export function applyAppearance(a: Appearance, root: HTMLElement = document.documentElement) {
  root.dataset.theme = a.theme;
  root.dataset.fx = a.fx && FX_THEMES.includes(a.theme) ? "on" : "off";
  const accent = ACCENTS.find((x) => x.id === a.accent)!;
  root.style.setProperty("--arc", accent.value);
}

let current: Appearance = readAppearance();
const listeners = new Set<() => void>();

export function getAppearance(): Appearance {
  return current;
}

export function setAppearance(patch: Partial<Appearance>) {
  current = sanitizeAppearance({ ...current, ...patch });
  try {
    safeStorage()?.setItem(KEY, JSON.stringify(current));
  } catch {
    /* storage full or blocked: the choice still applies for this visit */
  }
  applyAppearance(current);
  listeners.forEach((l) => l());
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useAppearance(): Appearance {
  return useSyncExternalStore(subscribe, getAppearance, getAppearance);
}
