export interface ModelRecommendation {
  tier: "minimal" | "light" | "standard" | "large";
  reason: string;
  /** Ollama model tags. Suggestions only: nothing is downloaded automatically. */
  models: string[];
}

/**
 * Suggest local models that will run acceptably on this machine. Assumes CPU-only
 * inference unless a GPU is known to exist: NULL never assumes a powerful GPU.
 */
export function recommendLocalModels(totalMemoryBytes: number, opts: { gpuMemoryBytes?: number } = {}): ModelRecommendation {
  const gb = totalMemoryBytes / 1024 ** 3;
  const vram = (opts.gpuMemoryBytes ?? 0) / 1024 ** 3;
  if (vram >= 16 || gb >= 32) return { tier: "large", reason: `${Math.round(gb)} GB RAM${vram ? `, ${Math.round(vram)} GB VRAM` : ""}`, models: ["qwen2.5-coder:14b", "llama3.1:8b", "mistral-nemo:12b"] };
  if (gb >= 16) return { tier: "standard", reason: `${Math.round(gb)} GB RAM`, models: ["llama3.1:8b", "qwen2.5-coder:7b", "gemma2:9b"] };
  if (gb >= 8) return { tier: "light", reason: `${Math.round(gb)} GB RAM`, models: ["llama3.2:3b", "qwen2.5-coder:3b", "phi3.5:3.8b"] };
  return { tier: "minimal", reason: `${gb.toFixed(1)} GB RAM — local models will be slow; consider a cloud provider`, models: ["llama3.2:1b", "qwen2.5:0.5b"] };
}
