import { describe, expect, it, vi } from "vitest";
import { viewTransition } from "./transitions.ts";

describe("viewTransition", () => {
  it("just runs the update when the browser has no view transitions", () => {
    const update = vi.fn();
    viewTransition(update, { kind: "route" }, { documentElement: document.documentElement } as unknown as Document);
    expect(update).toHaveBeenCalledTimes(1);
    expect(document.documentElement.dataset.vt).toBeUndefined();
  });

  it("marks the kind and origin during a transition, then clears the mark", async () => {
    const update = vi.fn();
    let resolve!: () => void;
    const finished = new Promise<void>((r) => (resolve = r));
    const doc = {
      documentElement: document.documentElement,
      startViewTransition: (cb: () => void) => {
        cb();
        return { finished };
      },
    } as unknown as Document;
    viewTransition(update, { kind: "theme", x: 120.4, y: 80 }, doc);
    expect(update).toHaveBeenCalledTimes(1);
    expect(document.documentElement.dataset.vt).toBe("theme");
    expect(document.documentElement.style.getPropertyValue("--vt-x")).toBe("120px");
    resolve();
    await finished;
    await Promise.resolve();
    expect(document.documentElement.dataset.vt).toBeUndefined();
  });
});
