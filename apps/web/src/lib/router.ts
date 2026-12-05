import { useEffect, useState } from "react";
import { viewTransition } from "./transitions.ts";

export const ROUTES = ["home", "assistant", "projects", "files", "automations", "terminal", "models", "memory", "activity", "system", "settings"] as const;
export type Route = (typeof ROUTES)[number];

function read(): { route: Route; param: string | undefined } {
  const [first, param] = window.location.hash.replace(/^#\/?/, "").split("/");
  const route = (ROUTES as readonly string[]).includes(first ?? "") ? (first as Route) : "home";
  return { route, param: param ? decodeURIComponent(param) : undefined };
}

export function navigate(route: Route, param?: string) {
  window.location.hash = `/${route}${param ? `/${encodeURIComponent(param)}` : ""}`;
}

export function useRoute() {
  const [state, setState] = useState(read);
  useEffect(() => {
    // Section changes slide the page and glide the nav indicator (see styles/motion.css).
    const on = () => viewTransition(() => setState(read()), { kind: "route" });
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return state;
}
