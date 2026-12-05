import type { Route } from "../lib/router.ts";

const P: Record<Route | "stop" | "mic" | "send" | "search" | "more" | "x" | "history" | "attach" | "collapse", string> = {
  home: "M4 11 12 4l8 7v9h-5v-6H9v6H4z",
  assistant: "M5 5h14v10H9l-4 4zM9 9h6M9 12h4",
  projects: "M3 7h7l2 2h9v10H3zM3 7V5h6",
  files: "M7 3h7l5 5v13H7zM14 3v5h5",
  automations: "M6 6h4v4H6zM14 14h4v4h-4zM10 8h4a2 2 0 0 1 2 2v4",
  terminal: "M4 5h16v14H4zM8 10l3 2-3 2M13 15h3",
  models: "M12 3 20 7.5v9L12 21l-8-4.5v-9zM12 12l8-4.5M12 12v9M12 12 4 7.5",
  memory: "M7 4h10v16H7zM10 8h4M10 12h4M10 16h2",
  activity: "M3 12h4l3-7 4 14 3-7h4",
  system: "M5 5h14v10H5zM9 19h6M12 15v4",
  settings: "M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1",
  stop: "M7 7h10v10H7z",
  mic: "M12 3a3 3 0 0 1 3 3v6a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3zM5 11a7 7 0 0 0 14 0M12 18v3",
  send: "M4 12 20 4l-6 16-3-7z",
  search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4",
  more: "M5 12h.01M12 12h.01M19 12h.01",
  x: "M6 6l12 12M18 6 6 18",
  history: "M4 5h16M4 12h10M4 19h16",
  attach: "M16 7v9a4 4 0 0 1-8 0V6a2.5 2.5 0 0 1 5 0v9a1 1 0 0 1-2 0V8",
  collapse: "M15 6l-6 6 6 6M5 4v16",
};

export function Icon({ name, size = 18 }: { name: keyof typeof P; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={P[name]} />
    </svg>
  );
}
