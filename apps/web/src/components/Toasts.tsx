import { AnimatePresence, LazyMotion, domAnimation, m } from "motion/react";
import { useApp } from "../lib/store.tsx";

export function Toasts() {
  const { toasts, dismissToast } = useApp();
  return (
    <LazyMotion features={domAnimation} strict>
    <div className="toasts" role="region" aria-label="Notifications" aria-live="polite">
      <AnimatePresence initial={false}>
        {toasts.map((t) => (
          <m.div key={t.id} className="toast" data-tone={t.tone} layout initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, x: 24 }} transition={{ duration: 0.18 }}>
            <span>{t.text}</span>
            <button className="toast-x" onClick={() => dismissToast(t.id)} aria-label="Dismiss">
              ×
            </button>
          </m.div>
        ))}
      </AnimatePresence>
    </div>
    </LazyMotion>
  );
}
