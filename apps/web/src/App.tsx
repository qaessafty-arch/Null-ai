import { lazy, Suspense, useEffect, useState, type ComponentType } from "react";
import { Skeleton } from "@null/ui";
import { BackdropFx } from "./components/BackdropFx.tsx";
import { CommandPalette } from "./components/CommandPalette.tsx";
import { RequireServer } from "./components/Connect.tsx";
import { ErrorBoundary } from "./components/ErrorBoundary.tsx";
import { Shell, NAV } from "./components/Shell.tsx";
import { Toasts } from "./components/Toasts.tsx";
import { useAppearance } from "./lib/appearance.ts";
import { useRoute, type Route } from "./lib/router.ts";

type Page = ComponentType<{ param: string | undefined }>;
// Every section is its own chunk: startup only loads the shell and the current page.
const PAGES: Record<Route, Page> = {
  home: lazy(() => import("./pages/Home.tsx")) as Page,
  assistant: lazy(() => import("./pages/Assistant.tsx")),
  projects: lazy(() => import("./pages/Projects.tsx")),
  files: lazy(() => import("./pages/Files.tsx")) as Page,
  automations: lazy(() => import("./pages/Automations.tsx")),
  terminal: lazy(() => import("./pages/Terminal.tsx")) as Page,
  models: lazy(() => import("./pages/Models.tsx")) as Page,
  memory: lazy(() => import("./pages/Memory.tsx")),
  activity: lazy(() => import("./pages/Activity.tsx")) as Page,
  system: lazy(() => import("./pages/System.tsx")) as Page,
  settings: lazy(() => import("./pages/Settings.tsx")) as Page,
};
/** Pages usable without a server: Home shows connect hints, Memory falls back to IndexedDB, Settings connects. */
const SERVERLESS: Route[] = ["home", "memory", "settings"];

export function App() {
  const { route, param } = useRoute();
  const [palette, setPalette] = useState(false);
  const appearance = useAppearance();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPalette((p) => !p);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    const label = NAV.find((n) => n.route === route)?.label ?? "Home";
    document.title = route === "home" ? "NULL" : `${label} · NULL`;
  }, [route]);

  const Page = PAGES[route];
  const label = NAV.find((n) => n.route === route)?.label ?? "This section";
  const page = (
    <ErrorBoundary key={route} area={label}>
      <Suspense fallback={<div className="page"><Skeleton width="30%" height={28} /><Skeleton height={160} style={{ marginTop: 20 }} /></div>}>
        <Page param={param} />
      </Suspense>
    </ErrorBoundary>
  );

  return (
    <>
      {appearance.theme === "brutal" && appearance.fx && <BackdropFx />}
      <Shell route={route} onOpenPalette={() => setPalette(true)}>
        {SERVERLESS.includes(route) ? page : <RequireServer feature={label}>{page}</RequireServer>}
      </Shell>
      <CommandPalette open={palette} onClose={() => setPalette(false)} />
      <Toasts />
    </>
  );
}
