import { describe, expect, it } from "vitest";
import { type ModelInfo, goodFits, isChatModel, isPaid, paramsB } from "./index.ts";

const m = (id: string, extra: Partial<ModelInfo> = {}): ModelInfo => ({ id, providerId: "p", ...extra });
const paid = { promptPerMTok: 3, completionPerMTok: 15 };

describe("model helpers", () => {
  it("excludes non-chat models and reads sizes", () => {
    expect(isChatModel(m("text-embedding-3-small"))).toBe(false);
    expect(isChatModel(m("llama-3.1-8b-instant"))).toBe(true);
    expect(paramsB(m("x", { parameterSize: "3.2B" }))).toBe(3.2);
    expect(isPaid(m("x", { pricing: paid }))).toBe(true);
    expect(isPaid(m("x"))).toBe(false);
  });

  it("fits: smallest for fast, largest for smart, code names for coding", () => {
    const list = [m("llama-3.3-70b-versatile"), m("llama-3.1-8b-instant"), m("qwen2.5-coder-32b"), m("text-embedding-3")];
    expect(goodFits("fast", list)[0]!.id).toBe("llama-3.1-8b-instant");
    expect(goodFits("smart", list)[0]!.id).toBe("llama-3.3-70b-versatile");
    expect(goodFits("coding", list).map((x) => x.id)).toEqual(["qwen2.5-coder-32b"]);
  });

  it("never offers a paid model ahead of a free one, and offers nothing when nothing matches", () => {
    const list = [m("vendor/mini-paid", { pricing: paid }), m("meta/mini-free", { pricing: { promptPerMTok: 0, completionPerMTok: 0 } })];
    expect(goodFits("fast", list).map((x) => x.id)).toEqual(["meta/mini-free", "vendor/mini-paid"]);
    expect(goodFits("coding", [m("plain-chat")])).toEqual([]);
  });
});
