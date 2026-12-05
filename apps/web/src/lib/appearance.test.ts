import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_APPEARANCE, applyAppearance, readAppearance, sanitizeAppearance } from "./appearance.ts";

afterEach(() => {
  delete document.documentElement.dataset.theme;
  delete document.documentElement.dataset.fx;
  document.documentElement.style.removeProperty("--arc");
});

describe("appearance", () => {
  it("falls back to the default for anything unknown", () => {
    expect(sanitizeAppearance({ theme: "neon", accent: "pink", fx: "yes" })).toEqual(DEFAULT_APPEARANCE);
    expect(sanitizeAppearance(null)).toEqual(DEFAULT_APPEARANCE);
    expect(sanitizeAppearance({ theme: "brutal", accent: "mint", fx: false })).toEqual({ theme: "brutal", accent: "mint", fx: false });
  });

  it("reads storage defensively", () => {
    const store = { getItem: () => "{not json" } as unknown as Storage;
    expect(readAppearance(store)).toEqual(DEFAULT_APPEARANCE);
    const good = { getItem: () => JSON.stringify({ theme: "frost", accent: "violet", fx: false }) } as unknown as Storage;
    expect(readAppearance(good)).toEqual({ theme: "frost", accent: "violet", fx: false });
  });

  it("applies the theme, accent and background switch to the root element", () => {
    applyAppearance({ theme: "brutal", accent: "amber", fx: true });
    expect(document.documentElement.dataset.theme).toBe("brutal");
    expect(document.documentElement.dataset.fx).toBe("on");
    expect(document.documentElement.style.getPropertyValue("--arc")).toBe("#f0b54a");
    applyAppearance({ theme: "editorial", accent: "arc", fx: true });
    expect(document.documentElement.dataset.fx).toBe("off"); // Editorial has no animated background
    applyAppearance({ theme: "frost", accent: "arc", fx: true });
    expect(document.documentElement.dataset.fx).toBe("on");
    applyAppearance({ theme: "frost", accent: "arc", fx: false });
    expect(document.documentElement.dataset.fx).toBe("off");
  });
});
