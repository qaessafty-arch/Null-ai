import { flushSync } from "react-dom";

export type TransitionKind = "route" | "theme";

type DocWithVT = Document & { startViewTransition?: (cb: () => void) => { finished: Promise<void> } };

export function prefersReducedMotion(): boolean {
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Run a state change inside a view transition when the browser supports it and the user
 * hasn't asked for less motion; otherwise just run it. `x`/`y` set where a theme reveal
 * starts. The CSS for each kind lives in styles/motion.css.
 */
export function viewTransition(update: () => void, opts: { kind: TransitionKind; x?: number; y?: number }, doc: DocWithVT = document) {
  if (!doc.startViewTransition || prefersReducedMotion()) {
    update();
    return;
  }
  const root = doc.documentElement;
  root.dataset.vt = opts.kind;
  if (opts.x !== undefined && opts.y !== undefined) {
    root.style.setProperty("--vt-x", `${Math.round(opts.x)}px`);
    root.style.setProperty("--vt-y", `${Math.round(opts.y)}px`);
  }
  const t = doc.startViewTransition(() => flushSync(update));
  t.finished.finally(() => {
    if (root.dataset.vt === opts.kind) delete root.dataset.vt;
  });
}
