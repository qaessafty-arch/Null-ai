import { ProviderError } from "./types.ts";

/**
 * Streams need an *idle* timeout, not a total one: a long answer that keeps
 * producing tokens is healthy, a stream that goes silent is not.
 */
export class StreamGuard {
  readonly controller = new AbortController();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private onUserAbort = () => this.controller.abort(new ProviderError("aborted", "Request was cancelled."));

  constructor(
    private readonly idleMs: number,
    private readonly userSignal?: AbortSignal,
  ) {
    if (userSignal?.aborted) this.onUserAbort();
    userSignal?.addEventListener("abort", this.onUserAbort, { once: true });
    this.touch();
  }

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  touch() {
    clearTimeout(this.timer);
    this.timer = setTimeout(
      () => this.controller.abort(new ProviderError("timeout", `Provider sent nothing for ${this.idleMs} ms.`)),
      this.idleMs,
    );
  }

  /** Translate whatever was thrown into the reason we aborted with, if any. */
  error(err: unknown): unknown {
    if (this.controller.signal.aborted && this.controller.signal.reason instanceof ProviderError) return this.controller.signal.reason;
    return err;
  }

  dispose() {
    clearTimeout(this.timer);
    this.userSignal?.removeEventListener("abort", this.onUserAbort);
  }
}
