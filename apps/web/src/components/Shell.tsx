import { useState, type ReactNode } from "react";
import { Button, NullMark } from "@null/ui";
import { navigate, type Route } from "../lib/router.ts";
import { useApp } from "../lib/store.tsx";
import { Icon } from "./icons.tsx";

export const NAV: Array<{ route: Route; label: string; desc: string }> = [
  { route: "home", label: "Home", desc: "Overview and command line" },
  { route: "assistant", label: "Assistant", desc: "Chat, voice and history" },
  { route: "projects", label: "Projects", desc: "Workspaces, git and GitHub" },
  { route: "files", label: "Files", desc: "Browse authorized folders" },
  { route: "automations", label: "Automations", desc: "Workflows and runs" },
  { route: "terminal", label: "Terminal", desc: "Approved scripts and tools" },
  { route: "models", label: "Models", desc: "Providers, routing and usage" },
  { route: "memory", label: "Memory", desc: "What NULL remembers" },
  { route: "activity", label: "Activity", desc: "Audit trail and logs" },
  { route: "system", label: "System", desc: "Resources, privacy, emergency stop" },
  { route: "settings", label: "Settings", desc: "Connection, voice, permissions" },
];
const MOBILE_PRIMARY: Route[] = ["home", "assistant", "projects", "automations"];

export function Shell({ route, children, onOpenPalette }: { route: Route; children: ReactNode; onOpenPalette: () => void }) {
  const { status, halted, actions, api, toast, setHalted, online } = useApp();
  const [sheet, setSheet] = useState(false);
  const [railCollapsed, setRailCollapsed] = useState(() => localStorage.getItem("null.rail") === "collapsed");
  const toggleRail = () =>
    setRailCollapsed((c) => {
      localStorage.setItem("null.rail", c ? "open" : "collapsed");
      return !c;
    });
  const pending = actions.filter((a) => a.status === "pending").length;

  const emergency = async () => {
    if (!api) return;
    try {
      if (halted) {
        await api.post("/api/system/resume");
        setHalted(false);
        toast("NULL resumed. New actions can run again.", "ok");
      } else {
        const r = await api.post<{ cancelled: number }>("/api/system/emergency-stop");
        setHalted(true);
        toast(`Emergency stop: ${r.cancelled} action${r.cancelled === 1 ? "" : "s"} cancelled. Everything is halted.`, "error");
      }
    } catch (e) {
      toast((e as Error).message, "error");
    }
  };

  return (
    <div className="shell" data-halted={halted || undefined} data-rail={railCollapsed ? "collapsed" : undefined}>
      <a href="#main" className="skip">Skip to content</a>
      <nav className="rail" aria-label="Sections">
        <a className="brand" href="#/home" aria-label="NULL home">
          <NullMark size={26} />
          <span className="brand-word">NULL</span>
        </a>
        <ul>
          {NAV.map((n) => (
            <li key={n.route}>
              <a href={`#/${n.route}`} aria-current={route === n.route ? "page" : undefined} title={n.label}>
                {route === n.route && <i className="nav-ind" aria-hidden="true" />}
                <Icon name={n.route} />
                <span>{n.label}</span>
                {n.route === "activity" && pending > 0 && <em className="count" aria-label={`${pending} waiting`}>{pending}</em>}
              </a>
            </li>
          ))}
        </ul>
        <div className="rail-foot">
          <p className="rail-tag">Build. Execute. Automate.</p>
          <button type="button" className="rail-toggle" onClick={toggleRail} aria-label={railCollapsed ? "Expand navigation" : "Collapse navigation"} title={railCollapsed ? "Expand navigation" : "Collapse navigation"}>
            <Icon name="collapse" size={16} />
          </button>
        </div>
      </nav>

      <header className="strip">
        <button className="strip-search" onClick={onOpenPalette} aria-label="Open command palette">
          <Icon name="search" size={16} />
          <span>Search or run a command</span>
          <kbd>Ctrl K</kbd>
        </button>
        <div className="strip-right">
          {!online && <span className="strip-flag" data-tone="wait">Browser offline</span>}
          <ConnDot />
          {pending > 0 && (
            <button className="strip-flag" data-tone="wait" onClick={() => navigate("activity")}>
              {pending} waiting for approval
            </button>
          )}
          <Button variant={halted ? "approve" : "danger"} size="sm" onClick={emergency} disabled={!api || status !== "online"} title={halted ? "Resume NULL" : "Stop every running action, stream and workflow"}>
            <Icon name="stop" size={14} />
            {halted ? "Resume" : "Emergency stop"}
          </Button>
        </div>
      </header>

      {halted && (
        <div className="halt-banner" role="alert">
          Emergency stop is active. Nothing will run until you resume.
        </div>
      )}

      <main id="main" className="main" tabIndex={-1}>
        {children}
      </main>

      <nav className="bottom" aria-label="Sections">
        {MOBILE_PRIMARY.map((r) => {
          const n = NAV.find((x) => x.route === r)!;
          return (
            <a key={r} href={`#/${r}`} aria-current={route === r ? "page" : undefined}>
              {route === r && <i className="nav-ind-m" aria-hidden="true" />}
              <Icon name={r} />
              <span>{n.label}</span>
            </a>
          );
        })}
        <button onClick={() => setSheet(true)} aria-expanded={sheet} aria-label="More sections">
          <Icon name="more" />
          <span>More{pending > 0 ? ` (${pending})` : ""}</span>
        </button>
      </nav>
      {sheet && (
        <div className="sheet-backdrop" onClick={() => setSheet(false)}>
          <div className="sheet" role="dialog" aria-label="All sections" onClick={(e) => e.stopPropagation()}>
            {NAV.filter((n) => !MOBILE_PRIMARY.includes(n.route)).map((n) => (
              <a key={n.route} href={`#/${n.route}`} onClick={() => setSheet(false)}>
                <Icon name={n.route} />
                <span>
                  <b>{n.label}</b>
                  <small>{n.desc}</small>
                </span>
              </a>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function ConnDot() {
  const { status, liveEvents } = useApp();
  const label = { loading: "Starting", unconfigured: "No server", connecting: "Connecting", online: "Connected", offline: "Server unreachable", unauthorized: "Token rejected" }[status];
  return (
    <a className="conn" href="#/settings" data-status={status} title={`${label}${status === "online" ? ` (${liveEvents} live events)` : ""}`}>
      <i />
      <span>{label}</span>
    </a>
  );
}
