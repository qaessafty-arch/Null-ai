import { useEffect, useRef } from "react";

/**
 * Electronic background for the Brutalist theme: a grid, a scan line, glitch slices and a
 * noisy signal trace. Drawn on a canvas behind the interface, at most 30 frames a second,
 * paused while the tab is hidden, and reduced to one still frame when the system asks for
 * less motion. It never receives input and holds no data.
 */
export function BackdropFx() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    const accentColor = () => getComputedStyle(document.documentElement).getPropertyValue("--arc").trim() || "#2f7bff";
    let w = 0;
    let h = 0;
    let raf = 0;
    let last = 0;
    let glitchUntil = 0;
    let nextGlitch = 0;
    const slices: Array<{ y: number; hgt: number; dx: number }> = [];

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      w = window.innerWidth;
      h = window.innerHeight;
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const draw = (t: number, animate: boolean) => {
      const accent = accentColor();
      ctx.clearRect(0, 0, w, h);
      // Grid.
      const step = 56;
      ctx.strokeStyle = "rgba(242, 242, 242, 0.07)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = 0.5; x < w; x += step) { ctx.moveTo(x, 0); ctx.lineTo(x, h); }
      for (let y = 0.5; y < h; y += step) { ctx.moveTo(0, y); ctx.lineTo(w, y); }
      ctx.stroke();

      // Signal trace near the bottom: deterministic noise so it reads as a live line.
      ctx.strokeStyle = "rgba(242, 242, 242, 0.22)";
      ctx.beginPath();
      const base = h * 0.86;
      for (let x = 0; x <= w; x += 6) {
        const n = Math.sin(x * 0.021 + t * 0.0009) * 10 + Math.sin(x * 0.067 - t * 0.0021) * 5 + (animate ? Math.sin(x * 0.9 + t * 0.03) * 2 : 0);
        if (x === 0) ctx.moveTo(x, base + n);
        else ctx.lineTo(x, base + n);
      }
      ctx.stroke();

      if (animate) {
        // Scan line.
        const y = ((t * 0.06) % (h + 80)) - 40;
        const g = ctx.createLinearGradient(0, y - 24, 0, y + 24);
        g.addColorStop(0, "rgba(0,0,0,0)");
        g.addColorStop(0.5, accent);
        g.addColorStop(1, "rgba(0,0,0,0)");
        ctx.globalAlpha = 0.22;
        ctx.fillStyle = g;
        ctx.fillRect(0, y - 24, w, 48);
        ctx.globalAlpha = 1;

        // Glitch slices, now and then.
        if (t > nextGlitch) {
          glitchUntil = t + 180;
          nextGlitch = t + 1400 + Math.random() * 2600;
          slices.length = 0;
          const count = 2 + Math.floor(Math.random() * 3);
          for (let i = 0; i < count; i++) {
            slices.push({ y: Math.random() * h, hgt: 4 + Math.random() * 26, dx: (Math.random() - 0.5) * 60 });
          }
        }
        if (t < glitchUntil) {
          ctx.globalAlpha = 0.35;
          for (const s of slices) {
            ctx.fillStyle = accent;
            ctx.fillRect(s.dx > 0 ? 0 : w - 40, s.y, Math.abs(s.dx) + 40, s.hgt);
          }
          ctx.globalAlpha = 1;
        }
      }
    };

    const frame = (t: number) => {
      raf = requestAnimationFrame(frame);
      if (t - last < 1000 / 30) return;
      last = t;
      draw(t, true);
    };

    const start = () => {
      cancelAnimationFrame(raf);
      if (reduced.matches || document.hidden) {
        draw(0, false);
        return;
      }
      raf = requestAnimationFrame(frame);
    };

    const onResize = () => {
      resize();
      start();
    };
    resize();
    start();
    window.addEventListener("resize", onResize);
    document.addEventListener("visibilitychange", start);
    reduced.addEventListener("change", start);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", onResize);
      document.removeEventListener("visibilitychange", start);
      reduced.removeEventListener("change", start);
    };
  }, []);

  return <canvas ref={ref} className="fx-canvas" aria-hidden="true" />;
}
