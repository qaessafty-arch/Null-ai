import type { ActionRequest, AuditEntry, WorkflowRun } from "@null/shared";

export interface LogRecord {
  at: string;
  level: "debug" | "info" | "warn" | "error";
  scope: string;
  message: string;
  data?: Record<string, unknown>;
}

export interface NullEvents {
  "action.updated": ActionRequest;
  audit: AuditEntry;
  log: LogRecord;
  halted: { at: string; reason: string };
  resumed: { at: string };
  "workflow.updated": WorkflowRun;
}

type Handler<T> = (payload: T) => void;

/** Minimal typed synchronous event bus. Listener errors never break emitters. */
export class EventBus<E extends object = NullEvents> {
  private handlers = new Map<keyof E, Set<Handler<never>>>();

  on<K extends keyof E>(event: K, handler: Handler<E[K]>): () => void {
    let set = this.handlers.get(event);
    if (!set) this.handlers.set(event, (set = new Set()));
    set.add(handler as Handler<never>);
    return () => set!.delete(handler as Handler<never>);
  }

  emit<K extends keyof E>(event: K, payload: E[K]): void {
    const set = this.handlers.get(event);
    if (!set) return;
    for (const h of [...set]) {
      try {
        (h as Handler<E[K]>)(payload);
      } catch {
        /* a broken listener must not take down the emitter */
      }
    }
  }

  listenerCount(event: keyof E): number {
    return this.handlers.get(event)?.size ?? 0;
  }
}
