import type { ModelInfo } from "./schemas.ts";

/** True only when the provider reported a price above zero. Unknown prices are not "paid". */
export function isPaid(m: ModelInfo): boolean {
  return !!m.pricing && (m.pricing.promptPerMTok > 0 || m.pricing.completionPerMTok > 0);
}

/** Models that can't hold a conversation: embeddings, speech, images, moderation. */
const NOT_CHAT = /embed|whisper|tts|dall-e|moderation|imagen|veo|image-gen|transcri|rerank|guard|aqa|\bbge-/i;
export function isChatModel(m: ModelInfo): boolean {
  return !NOT_CHAT.test(m.id);
}

/** Parameter count in billions, from the provider's metadata or the model name. */
export function paramsB(m: ModelInfo): number | undefined {
  const src = m.parameterSize ?? m.id;
  const all = [...src.matchAll(/(\d+(?:\.\d+)?)\s*[bB](?![a-zA-Z])/g)].map((x) => Number(x[1]));
  if (!all.length) return undefined;
  // Mixture-of-experts names like "8x7b" or "17b-16e": the first number is the size class.
  return all[0];
}

/** Name patterns that suit each profile. They only pick from models a provider lists now. */
const FIT: Record<"fast" | "smart" | "coding", RegExp> = {
  fast: /instant|mini|flash|lite|small|nano|\b(1|3|7|8)b\b/i,
  smart: /\b(70|72|120|235|405)b\b|large|\bpro\b|opus|sonnet/i,
  coding: /coder|codestral|devstral|deepseek-coder|\bcode\b/i,
};

/**
 * Up to `limit` models from a live list that suit a profile: smallest for Fast, largest for
 * Smart, name match for Coding. Paid models come last and only as a note, never as a pick.
 */
export function goodFits(profile: "fast" | "smart" | "coding", models: ModelInfo[], limit = 3): ModelInfo[] {
  const hits = models.filter((m) => isChatModel(m) && FIT[profile].test(m.id));
  const sized = (m: ModelInfo) => paramsB(m) ?? Number.NaN;
  const sorted = [...hits].sort((a, b) => {
    const pa = isPaid(a) ? 1 : 0;
    const pb = isPaid(b) ? 1 : 0;
    if (pa !== pb) return pa - pb;
    if (profile === "fast") return (sized(a) || 1e9) - (sized(b) || 1e9);
    if (profile === "smart") return (sized(b) || 0) - (sized(a) || 0);
    return 0;
  });
  return sorted.slice(0, limit);
}
