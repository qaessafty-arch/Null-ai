/**
 * Frost theme only: the glass panel under the pointer catches a soft light. One listener,
 * at most one update per frame, and nothing at all in other themes or on touch input.
 */
export function startPointerLight(root: HTMLElement = document.documentElement): () => void {
  let frame = 0;
  let last: PointerEvent | null = null;
  let lit: HTMLElement | null = null;

  const paint = () => {
    frame = 0;
    const e = last;
    if (!e) return;
    const panel = e.target instanceof Element ? (e.target.closest(".n-panel") as HTMLElement | null) : null;
    if (lit && lit !== panel) {
      lit.style.removeProperty("--mx");
      lit.style.removeProperty("--my");
    }
    lit = panel;
    if (!panel) return;
    const r = panel.getBoundingClientRect();
    panel.style.setProperty("--mx", `${Math.round(e.clientX - r.left)}px`);
    panel.style.setProperty("--my", `${Math.round(e.clientY - r.top)}px`);
  };

  const onMove = (e: PointerEvent) => {
    if (root.dataset.theme !== "frost" || e.pointerType === "touch") return;
    last = e;
    if (!frame) frame = requestAnimationFrame(paint);
  };

  window.addEventListener("pointermove", onMove, { passive: true });
  return () => {
    window.removeEventListener("pointermove", onMove);
    if (frame) cancelAnimationFrame(frame);
  };
}
