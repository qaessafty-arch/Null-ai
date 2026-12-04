import type { Connection } from "./api.ts";

const KEY = "null.connection";

declare global {
  interface Window {
    __TAURI_INTERNALS__?: { invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> };
  }
}

export const isDesktop = () => typeof window !== "undefined" && !!window.__TAURI_INTERNALS__;

export async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  if (!window.__TAURI_INTERNALS__) throw new Error("Not running in the NULL desktop app.");
  return (await window.__TAURI_INTERNALS__.invoke(cmd, args)) as T;
}

/**
 * Where the UI finds its server:
 *  - desktop: the Rust shell starts the local server and hands over URL + token over IPC
 *  - browser: the user enters them once (stored in this browser only)
 */
export async function loadConnection(): Promise<Connection | null> {
  if (isDesktop()) {
    try {
      return await tauriInvoke<Connection>("server_connection");
    } catch {
      return null;
    }
  }
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return defaultDevConnection();
    const c = JSON.parse(raw) as Connection;
    return c.url && c.token ? c : null;
  } catch {
    return null;
  }
}

function defaultDevConnection(): Connection | null {
  const env = import.meta.env as Record<string, string | undefined>;
  if (env.VITE_NULL_SERVER_URL && env.VITE_NULL_API_TOKEN) return { url: env.VITE_NULL_SERVER_URL, token: env.VITE_NULL_API_TOKEN };
  return null;
}

export function saveConnection(c: Connection | null) {
  if (c) localStorage.setItem(KEY, JSON.stringify(c));
  else localStorage.removeItem(KEY);
}
