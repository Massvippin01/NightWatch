import { redactValue, type RedactOptions } from "./redact.js";
import type { FlagsmithLike, ParachuteEvent } from "./types.js";

export interface TransportOptions {
  ingestUrl?: string;
  apiKey?: string;
  flagsmith?: FlagsmithLike;
  redact?: RedactOptions;
  flushIntervalMs?: number;
  maxBatchSize?: number;
  maxQueueSize?: number;
  requestTimeoutMs?: number;
  onEvent?: (event: ParachuteEvent) => void;
  onInternalError?: (err: unknown) => void;
}

/**
 * Non-blocking, PII-redacting, batched telemetry dispatcher.
 * Never throws its own errors (G2).
 */
export class ParachuteEventQueue {
  private readonly queue: ParachuteEvent[] = [];
  private readonly ingestUrl?: string;
  private readonly apiKey?: string;
  private readonly flagsmith?: FlagsmithLike;
  private readonly redactOpts: RedactOptions;
  private readonly maxBatchSize: number;
  private readonly maxQueueSize: number;
  private readonly requestTimeoutMs: number;
  private readonly onEvent?: (event: ParachuteEvent) => void;
  private readonly onInternalError?: (err: unknown) => void;
  private timer: ReturnType<typeof setInterval> | null = null;
  private flushing: Promise<void> | null = null;
  private droppedCount = 0;
  private reportedDroppedCount = 0;

  constructor(opts: TransportOptions = {}) {
    this.ingestUrl = opts.ingestUrl?.trim() || undefined;
    this.apiKey = opts.apiKey?.trim() || undefined;
    this.flagsmith = opts.flagsmith;
    this.redactOpts = opts.redact ?? {};
    this.maxBatchSize = opts.maxBatchSize ?? 25;
    this.maxQueueSize = opts.maxQueueSize ?? 500;
    this.requestTimeoutMs = opts.requestTimeoutMs ?? 2000;
    this.onEvent = opts.onEvent;
    this.onInternalError = opts.onInternalError;

    const flushMs = opts.flushIntervalMs ?? 500;
    if (this.ingestUrl && flushMs > 0) {
      this.timer = setInterval(() => {
        void this.flush();
      }, flushMs);
      this.timer.unref?.();
    }
  }

  enqueue(rawEvent: ParachuteEvent): void {
    try {
      const safeEvent: ParachuteEvent = {
        ...rawEvent,
        traits: (redactValue(rawEvent.traits, this.redactOpts) as Record<string, string | number | boolean>) ?? {},
        errorMessage: rawEvent.errorMessage
          ? String(redactValue(rawEvent.errorMessage, this.redactOpts))
          : undefined,
        diffs: rawEvent.diffs
          ? (redactValue(rawEvent.diffs, this.redactOpts) as ParachuteEvent["diffs"])
          : undefined,
      };

      try {
        this.onEvent?.(safeEvent);
      } catch (cbErr) {
        this.onInternalError?.(cbErr);
      }

      if (this.queue.length >= this.maxQueueSize) {
        this.queue.shift();
        this.droppedCount++;
      }
      this.queue.push(safeEvent);

      // Fire non-blocking Flagsmith event tracking (SPEC: "parachute", "mismatch", "error")
      this.dispatchFlagsmithEvent(safeEvent);

      if (this.ingestUrl && this.queue.length >= this.maxBatchSize) {
        void this.flush();
      }
    } catch (err) {
      this.onInternalError?.(err);
    }
  }

  private dispatchFlagsmithEvent(ev: ParachuteEvent): void {
    if (!this.flagsmith?.trackEvent) return;
    try {
      const metadata = {
        flag: ev.flag,
        kind: ev.kind,
        mode: ev.mode,
        reason: ev.reason,
        location: ev.location,
        errorMessage: ev.errorMessage,
        traits: ev.traits,
      };
      if (
        ev.kind === "regression_recovered" ||
        ev.kind === "post_commit_failure" ||
        ev.kind === "async_post_return_error" ||
        ev.kind === "ui_crash_recovered"
      ) {
        void Promise.resolve(
          this.flagsmith.trackEvent("parachute", {
            identifier: ev.identity,
            traits: ev.traits,
            metadata,
          })
        ).catch((err) => this.onInternalError?.(err));
      } else if (ev.kind === "shadow_mismatch") {
        void Promise.resolve(
          this.flagsmith.trackEvent("mismatch", {
            identifier: ev.identity,
            traits: ev.traits,
            metadata,
          })
        ).catch((err) => this.onInternalError?.(err));
      }
    } catch (err) {
      this.onInternalError?.(err);
    }
  }

  async flush(): Promise<void> {
    if (this.flushing) return this.flushing;
    this.flushing = this.doFlush().finally(() => {
      this.flushing = null;
    });
    return this.flushing;
  }

  private async doFlush(): Promise<void> {
    if (!this.ingestUrl) {
      this.queue.length = 0;
      return;
    }
    while (this.queue.length > 0) {
      const batch = this.queue.splice(0, this.maxBatchSize);
      const droppedDelta = Math.max(0, this.droppedCount - this.reportedDroppedCount);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.requestTimeoutMs);
      try {
        const res = await fetch(this.ingestUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            ...(this.apiKey ? { "x-parachute-key": this.apiKey, Authorization: `Bearer ${this.apiKey}` } : {}),
          },
          body: JSON.stringify({
            events: batch,
            ...(droppedDelta > 0 ? { droppedCount: droppedDelta } : {}),
          }),
          signal: controller.signal,
        });
        if (!res.ok) {
          this.onInternalError?.(new Error(`Parachute ingest HTTP ${res.status}`));
        } else if (droppedDelta > 0) {
          this.reportedDroppedCount += droppedDelta;
        }
      } catch (err) {
        this.onInternalError?.(err);
      } finally {
        clearTimeout(timer);
      }
    }
  }

  getDroppedCount(): number {
    return this.droppedCount;
  }

  getQueuedCount(): number {
    return this.queue.length;
  }

  async stop(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    await this.flush();
  }
}
