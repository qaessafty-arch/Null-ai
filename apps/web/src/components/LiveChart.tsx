import { useRef, useState } from "react";

export interface Sample {
  t: number; // epoch ms
  v: number; // 0–100
}

const W = 320;
const H = 88;

/**
 * Single-series percentage chart over time. Real samples only: until two exist it says so.
 * Thin 2px line, light area, recessive gridlines at 50 % and 100 %, crosshair + tooltip on hover.
 */
export function LiveChart({ samples, title, windowMs, format = (v) => `${Math.round(v)}%` }: { samples: Sample[]; title: string; windowMs: number; format?: (v: number) => string }) {
  const [hover, setHover] = useState<number | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const now = samples.at(-1)?.t ?? Date.now();
  const x = (t: number) => W - ((now - t) / windowMs) * W;
  const y = (v: number) => H - (Math.min(100, Math.max(0, v)) / 100) * H;
  const pts = samples.filter((s) => now - s.t <= windowMs);
  const line = pts.map((s, i) => `${i ? "L" : "M"}${x(s.t).toFixed(1)},${y(s.v).toFixed(1)}`).join("");
  const area = pts.length > 1 ? `${line}L${x(pts.at(-1)!.t).toFixed(1)},${H}L${x(pts[0]!.t).toFixed(1)},${H}Z` : "";
  const current = pts.at(-1);
  const h = hover !== null ? pts[hover] : undefined;

  const onMove = (e: React.PointerEvent) => {
    const r = box.current?.getBoundingClientRect();
    if (!r || pts.length < 2) return;
    const px = ((e.clientX - r.left) / r.width) * W;
    let best = 0;
    for (let i = 1; i < pts.length; i++) if (Math.abs(x(pts[i]!.t) - px) < Math.abs(x(pts[best]!.t) - px)) best = i;
    setHover(best);
  };

  return (
    <figure className="live-chart">
      <figcaption>
        <span>{title}</span>
        <b>{current ? format(current.v) : "measuring…"}</b>
      </figcaption>
      <div ref={box} className="live-plot" onPointerMove={onMove} onPointerLeave={() => setHover(null)} role="img" aria-label={`${title}, last ${Math.round(windowMs / 60000)} minutes${current ? `, now ${format(current.v)}` : ""}`}>
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden>
          <line className="grid" x1="0" x2={W} y1={y(50)} y2={y(50)} />
          <line className="grid" x1="0" x2={W} y1={y(100) + 0.5} y2={y(100) + 0.5} />
          {area && <path className="area" d={area} />}
          {pts.length > 1 && <path className="line" d={line} />}
          {h && <line className="cross" x1={x(h.t)} x2={x(h.t)} y1="0" y2={H} />}
        </svg>
        {pts.length < 2 && <span className="live-wait">Collecting samples…</span>}
        {h && (
          <>
            <i className="live-dot" style={{ left: `${(x(h.t) / W) * 100}%`, top: `${(y(h.v) / H) * 100}%` }} />
            <span className="live-tip" data-flip={y(h.v) / H < 0.45 || undefined} style={{ left: `${Math.min(80, Math.max(20, (x(h.t) / W) * 100))}%` }}>
              {format(h.v)} · {Math.round((now - h.t) / 1000)} s ago
            </span>
          </>
        )}
        <span className="live-axis live-axis-top">100%</span>
        <span className="live-axis live-axis-mid">50%</span>
      </div>
      <div className="live-time" aria-hidden>
        <span>{Math.round(windowMs / 60000)} min ago</span>
        <span>now</span>
      </div>
    </figure>
  );
}
