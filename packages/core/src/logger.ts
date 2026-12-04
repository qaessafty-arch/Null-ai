import { nowIso, redactSecrets } from "@null/shared";
import type { EventBus, LogRecord, NullEvents } from "./events.ts";

const ORDER = { debug: 10, info: 20, warn: 30, error: 40 } as const;

/** Structured logger: redacts secrets, keeps a bounded ring buffer, publishes to the bus. */
export class Logger {
  private buffer: LogRecord[] = [];

  constructor(
    private readonly opts: {
      scope?: string;
      level?: LogRecord["level"];
      bus?: EventBus<NullEvents>;
      capacity?: number;
      sink?: (r: LogRecord) => void;
    } = {},
    private readonly root?: Logger,
  ) {}

  child(scope: string): Logger {
    return new Logger({ ...this.opts, scope }, this.root ?? this);
  }

  debug(message: string, data?: Record<string, unknown>) { this.write("debug", message, data); }
  info(message: string, data?: Record<string, unknown>) { this.write("info", message, data); }
  warn(message: string, data?: Record<string, unknown>) { this.write("warn", message, data); }
  error(message: string, data?: Record<string, unknown>) { this.write("error", message, data); }

  recent(limit = 200): LogRecord[] {
    const owner = this.root ?? this;
    return owner.buffer.slice(-limit);
  }

  private write(level: LogRecord["level"], message: string, data?: Record<string, unknown>) {
    if (ORDER[level] < ORDER[this.opts.level ?? "info"]) return;
    const record: LogRecord = {
      at: nowIso(),
      level,
      scope: this.opts.scope ?? "null",
      message: redactSecrets(message),
      ...(data ? { data: JSON.parse(redactSecrets(safeJson(data))) as Record<string, unknown> } : {}),
    };
    const owner = this.root ?? this;
    owner.buffer.push(record);
    if (owner.buffer.length > (this.opts.capacity ?? 1000)) owner.buffer.shift();
    this.opts.sink?.(record);
    this.opts.bus?.emit("log", record);
  }
}

function safeJson(v: unknown): string {
  try {
    return JSON.stringify(v, (_k, val) => (typeof val === "bigint" ? val.toString() : val)) ?? "{}";
  } catch {
    return JSON.stringify({ unserializable: true });
  }
}
