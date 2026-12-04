import { useEffect, useMemo, useRef, useState } from "react";
import { navigate } from "../lib/router.ts";
import { useApp } from "../lib/store.tsx";
import { NAV } from "./Shell.tsx";

interface Command {
  id: string;
  label: string;
  hint: string;
  run: () => void;
}

export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { api, toast, halted, setHalted } = useApp();
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const input = useRef<HTMLInputElement>(null);

  const commands = useMemo<Command[]>(() => {
    const go = NAV.map((n) => ({ id: `go-${n.route}`, label: `Go to ${n.label}`, hint: n.desc, run: () => navigate(n.route) }));
    return [
      { id: "ask", label: q ? `Ask NULL: “${q}”` : "Ask NULL…", hint: "Start a conversation", run: () => { sessionStorage.setItem("null.prefill", q); navigate("assistant", "new"); } },
      ...go,
      { id: "new-project", label: "Create project", hint: "Projects", run: () => navigate("projects", "new") },
      { id: "new-workflow", label: "Create workflow", hint: "Automations", run: () => navigate("automations", "new") },
      { id: "add-memory", label: "Add a memory", hint: "Memory", run: () => navigate("memory", "new") },
      {
        id: "halt",
        label: halted ? "Resume NULL" : "Emergency stop",
        hint: halted ? "Allow actions again" : "Cancel everything running",
        run: async () => {
          if (!api) return;
          await api.post(halted ? "/api/system/resume" : "/api/system/emergency-stop");
          setHalted(!halted);
          toast(halted ? "NULL resumed." : "Emergency stop active.", halted ? "ok" : "error");
        },
      },
    ];
  }, [q, api, halted, setHalted, toast]);

  const filtered = useMemo(() => {
    const t = q.trim().toLowerCase();
    if (!t) return commands;
    const hits = commands.filter((c) => c.id !== "ask" && (c.label.toLowerCase().includes(t) || c.hint.toLowerCase().includes(t)));
    return [...hits, commands[0]!];
  }, [commands, q]);

  useEffect(() => {
    if (open) {
      setQ("");
      setSel(0);
      setTimeout(() => input.current?.focus(), 10);
    }
  }, [open]);
  useEffect(() => setSel(0), [q]);

  if (!open) return null;
  const choose = (c: Command | undefined) => {
    if (!c) return;
    onClose();
    c.run();
  };
  return (
    <div className="palette-backdrop" onMouseDown={onClose}>
      <div className="palette" role="dialog" aria-modal="true" aria-label="Command palette" onMouseDown={(e) => e.stopPropagation()}>
        <input
          ref={input}
          className="palette-input"
          placeholder="Type a command, a section, or a question"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          aria-controls="palette-list"
          aria-activedescendant={filtered[sel] ? `cmd-${filtered[sel]!.id}` : undefined}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") { e.preventDefault(); setSel((s) => Math.min(filtered.length - 1, s + 1)); }
            else if (e.key === "ArrowUp") { e.preventDefault(); setSel((s) => Math.max(0, s - 1)); }
            else if (e.key === "Enter") choose(filtered[sel]);
            else if (e.key === "Escape") onClose();
          }}
        />
        <ul id="palette-list" role="listbox">
          {filtered.map((c, i) => (
            <li key={c.id} id={`cmd-${c.id}`} role="option" aria-selected={i === sel} onMouseEnter={() => setSel(i)} onClick={() => choose(c)}>
              <span>{c.label}</span>
              <small>{c.hint}</small>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
