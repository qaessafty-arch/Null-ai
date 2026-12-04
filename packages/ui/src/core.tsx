import type { AssistantState } from "@null/shared";

const TICKS = 72;

const LABEL: Record<AssistantState, string> = {
  idle: "Ready",
  listening: "Listening",
  processing: "Processing",
  thinking: "Thinking",
  speaking: "Speaking",
  executing: "Executing",
  interrupted: "Interrupted",
  error: "Error",
};

/**
 * The NULL core: an aperture of ticks around the ∅ mark. Each assistant state
 * has its own behaviour (see core.css). Pure SVG + CSS: no JS animation loop,
 * near-zero idle cost, and reduced-motion users get a static ring.
 */
export function NullCore({ state, size = 280, level = 0 }: { state: AssistantState; size?: number; level?: number }) {
  return (
    <div className="n-core" data-state={state} style={{ width: size, height: size, ["--level" as string]: String(Math.min(1, Math.max(0, level))) }} role="img" aria-label={`Assistant ${LABEL[state].toLowerCase()}`}>
      <svg viewBox="-100 -100 200 200" aria-hidden>
        <circle className="n-core-halo" r="92" />
        <g className="n-core-ring">
          {Array.from({ length: TICKS }, (_, i) => (
            <line key={i} className="n-core-tick" x1="0" y1="-84" x2="0" y2={i % 6 === 0 ? -72 : -77} transform={`rotate(${(i * 360) / TICKS})`} style={{ ["--i" as string]: String(i) }} />
          ))}
        </g>
        <circle className="n-core-orbit" r="62" />
        <g className="n-core-mark">
          <circle r="30" className="n-core-o" />
          <line x1="-26" y1="38" x2="26" y2="-38" className="n-core-slash" />
        </g>
      </svg>
      <span className="n-core-label">{LABEL[state]}</span>
    </div>
  );
}
