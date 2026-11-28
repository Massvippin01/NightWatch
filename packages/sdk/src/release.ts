import { AsyncLocalStorage } from "node:async_hooks";
import {
  diffValues,
  NoiseCalibrator,
  runDeclarativeValidators,
  SchemaContractLearner,
  verifyLearnedContract,
} from "./compare.js";
import { FlagConfigStore, type ConfigStoreOptions } from "./config.js";
import { extractErrorLocation, redactValue } from "./redact.js";
import { ParachuteEventQueue, type TransportOptions } from "./transport.js";
import type {
  ParachuteFlagConfig,
  ReleaseCaller,
  ReleaseContext,
  ReleaseSpec,
} from "./types.js";

export interface ParachuteClientOptions extends ConfigStoreOptions, TransportOptions {
  rng?: () => number;
  defaultTimeoutMs?: number;
  defaultMaxConcurrentShadow?: number;
}

interface AsyncFlagScope {
  flag: string;
  identity: string;
  traits: Record<string, string | number | boolean>;
  mode: "live" | "released" | "shadow";
  returnedAtMs?: number;
}

/**
 * Main Parachute client implementing differential failure, commit points,
 * noise-cancelled shadow verification, learned schema contracts, ALS async
 * post-return attribution, and zero-self-throw fail-safe guarantees (G1-G6).
 */
export class ParachuteClient {
  readonly configStore: FlagConfigStore;
  readonly eventQueue: ParachuteEventQueue;
  readonly calibrator = new NoiseCalibrator();
  readonly contractLearner = new SchemaContractLearner();
  private readonly als = new AsyncLocalStorage<AsyncFlagScope>();
  private readonly rng: () => number;
  private readonly defaultTimeoutMs: number;
  private readonly defaultMaxConcurrentShadow: number;
  private activeShadowCount = 0;
  private readonly pendingShadows = new Set<Promise<void>>();

  constructor(opts: ParachuteClientOptions = {}) {
    this.configStore = new FlagConfigStore({
      flagsmith: opts.flagsmith,
      staticConfigs: opts.staticConfigs,
      cacheTtlMs: opts.cacheTtlMs,
    });
    this.eventQueue = new ParachuteEventQueue({
      ingestUrl: opts.ingestUrl,
      apiKey: opts.apiKey,
      flagsmith: opts.flagsmith,
      redact: opts.redact,
      flushIntervalMs: opts.flushIntervalMs,
      maxBatchSize: opts.maxBatchSize,
      maxQueueSize: opts.maxQueueSize,
      requestTimeoutMs: opts.requestTimeoutMs,
      onEvent: opts.onEvent,
      onInternalError: opts.onInternalError,
    });
    this.rng = opts.rng ?? Math.random;
    this.defaultTimeoutMs = opts.defaultTimeoutMs ?? 5000;
    this.defaultMaxConcurrentShadow = opts.defaultMaxConcurrentShadow ?? 16;
  }

  getActiveAttribution(): AsyncFlagScope | undefined {
    return this.als.getStore();
  }

  /**
   * Attribute an asynchronous background failure after release() returned using AsyncLocalStorage.
   */
  captureAsyncError(err: unknown, overrideFlag?: string): boolean {
    try {
      const store = this.als.getStore();
      const flag = overrideFlag ?? store?.flag;
      if (!flag) return false;
      this.eventQueue.enqueue({
        flag,
        kind: "async_post_return_error",
        mode: store?.mode ?? "live",
        identity: store?.identity ?? "unknown",
        traits: store?.traits ?? {},
        reason: "Async error after call returned (attributed via AsyncLocalStorage)",
        errorMessage: err instanceof Error ? err.message : String(err),
        location: extractErrorLocation(err),
        timestamp: new Date().toISOString(),
      });
      return true;
    } catch {
      return false;
    }
  }

  async release<T>(
    flag: string,
    spec: ReleaseSpec<T>,
    caller: ReleaseCaller
  ): Promise<T> {
    const identity = caller?.identity || "anonymous";
    const traits = caller?.traits ?? {};

    let cfg: ParachuteFlagConfig;
    try {
      cfg = await this.configStore.resolveConfig(flag, { identity, traits });
    } catch {
      cfg = { mode: "off" };
    }

    // G4 / off: unknown, disabled, or quarantined -> always run current()
    if (!cfg || cfg.mode === "off") {
      return await spec.current();
    }

    // SPEC Mechanism 2: shadow is refused when sideEffects === "yes" (G2/G3 safe fallback)
    if (cfg.mode === "shadow" && spec.sideEffects === "yes") {
      this.eventQueue.enqueue({
        flag,
        kind: "config_refused",
        mode: cfg.mode,
        identity,
        traits,
        reason: "Shadow mode refused because sideEffects is 'yes'; falling back to current()",
        timestamp: new Date().toISOString(),
      });
      return await spec.current();
    }

    if (cfg.mode === "shadow") {
      return await this.runShadow(flag, spec, cfg, identity, traits);
    }

    // mode === "live" | "released"
    return await this.runLiveWithParachute(flag, spec, cfg, identity, traits);
  }

  private async runLiveWithParachute<T>(
    flag: string,
    spec: ReleaseSpec<T>,
    cfg: ParachuteFlagConfig,
    identity: string,
    traits: Record<string, string | number | boolean>
  ): Promise<T> {
    const timeoutMs = cfg.timeoutMs ?? this.defaultTimeoutMs;
    const scope: AsyncFlagScope = { flag, identity, traits, mode: cfg.mode === "released" ? "released" : "live" };
    let commitCount = 0;
    let committed = false;

    const controller = new AbortController();
    const ctx: ReleaseContext = {
      signal: controller.signal,
      commit: async <R>(fn: () => R | Promise<R>): Promise<R> => {
        // G3: code marked with side effects never runs twice
        if (commitCount >= 1) {
          throw new Error("Parachute commit violation: ctx.commit() cannot execute more than once");
        }
        commitCount += 1;
        committed = true;
        return await fn();
      },
      isCommitted: () => committed,
    };

    const tStart = Date.now();
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const nextVal = await this.als.run(scope, async () => {
        const execPromise = Promise.resolve().then(() => spec.next(ctx));
        const timeoutPromise = new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            const err = new Error(`Parachute timeout after ${timeoutMs}ms for flag '${flag}'`);
            err.name = "TimeoutError";
            controller.abort(err);
            reject(err);
          }, timeoutMs);
          timer.unref?.();
        });
        return await Promise.race([execPromise, timeoutPromise]);
      });
      if (timer) clearTimeout(timer);
      scope.returnedAtMs = Date.now();

      // Custom + declarative + learned contract validation
      if (spec.validate) {
        const valid = await spec.validate(nextVal);
        if (!valid) {
          throw new Error("Parachute validator returned false");
        }
      }
      const declCheck = runDeclarativeValidators(nextVal, cfg.validators);
      if (!declCheck.valid) {
        throw new Error(declCheck.reason || "Parachute declarative validator failed");
      }
      const activeContract = cfg.learnedContract ?? this.contractLearner.getContract(flag);
      const contractCheck = verifyLearnedContract(nextVal, activeContract);
      if (!contractCheck.valid) {
        throw new Error(contractCheck.reason || "Parachute learned contract violated");
      }

      this.eventQueue.enqueue({
        flag,
        kind: "execution",
        mode: cfg.mode,
        identity,
        traits,
        latencyMs: Date.now() - tStart,
        timestamp: new Date().toISOString(),
      });
      return nextVal;
    } catch (nextErr) {
      if (timer) clearTimeout(timer);
      const latencyMs = Date.now() - tStart;

      // G3: post-commit failure must NOT fall back to current() (would double side effects)
      if (committed) {
        this.eventQueue.enqueue({
          flag,
          kind: "post_commit_failure",
          mode: cfg.mode,
          identity,
          traits,
          reason: "Failure occurred after ctx.commit(); no fallback allowed",
          errorMessage: nextErr instanceof Error ? nextErr.message : String(nextErr),
          location: extractErrorLocation(nextErr),
          latencyMs,
          timestamp: new Date().toISOString(),
        });
        throw nextErr;
      }

      // Mechanism 1 Differential Failure: run current() on the exact same request
      try {
        const currentVal = await spec.current();
        this.eventQueue.enqueue({
          flag,
          kind: "regression_recovered",
          mode: cfg.mode,
          identity,
          traits,
          reason: nextErr instanceof Error ? nextErr.message : String(nextErr),
          errorMessage: nextErr instanceof Error ? nextErr.message : String(nextErr),
          location: extractErrorLocation(nextErr),
          latencyMs,
          timestamp: new Date().toISOString(),
        });
        return currentVal;
      } catch (currentErr) {
        // G6: current() also failed -> bad input or outage, count nothing against the release
        this.eventQueue.enqueue({
          flag,
          kind: "both_failed",
          mode: cfg.mode,
          identity,
          traits,
          reason: "Both next() and current() failed on same request; not counted as regression",
          errorMessage: currentErr instanceof Error ? currentErr.message : String(currentErr),
          location: extractErrorLocation(currentErr),
          latencyMs,
          timestamp: new Date().toISOString(),
        });
        throw currentErr;
      }
    }
  }

  private async runShadow<T>(
    flag: string,
    spec: ReleaseSpec<T>,
    cfg: ParachuteFlagConfig,
    identity: string,
    traits: Record<string, string | number | boolean>
  ): Promise<T> {
    const tCurStart = Date.now();
    // G2: shadow mode ALWAYS returns current()'s exact value (or rethrows current's error)
    const currentVal = await spec.current();
    const currentLatencyMs = Date.now() - tCurStart;

    let learnedContract = cfg.learnedContract;
    try {
      learnedContract = this.contractLearner.observe(flag, currentVal);
    } catch {
      // non-fatal
    }

    const calSample = cfg.calibrationSample ?? 0.1;
    const shadowSample = cfg.shadowSample ?? 1.0;
    const budget = cfg.maxConcurrentShadow ?? this.defaultMaxConcurrentShadow;

    const shouldCalibrate = this.rng() < calSample;
    const shouldShadow = this.rng() < shadowSample;

    if ((shouldCalibrate || shouldShadow) && this.activeShadowCount < budget) {
      this.activeShadowCount += 1;
      const p = (async () => {
        try {
          if (shouldCalibrate) {
            try {
              const secondCur = await spec.current();
              this.calibrator.recordCalibrationPair(flag, currentVal, secondCur, cfg.compare);
            } catch {
              // ignore calibration current() failure
            }
          }
          if (!shouldShadow) return;

          const timeoutMs = cfg.timeoutMs ?? this.defaultTimeoutMs;
          const controller = new AbortController();
          let shadowTimer: ReturnType<typeof setTimeout> | null = null;
          const ctx: ReleaseContext = {
            signal: controller.signal,
            commit: async () => {
              throw new Error("Parachute: ctx.commit() cannot be used in shadow mode");
            },
            isCommitted: () => false,
          };

          const tNext = Date.now();
          let nextVal: T;
          try {
            nextVal = await this.als.run(
              { flag, identity, traits, mode: "shadow" },
              async () => {
                const execPromise = Promise.resolve().then(() => spec.next(ctx));
                const timeoutPromise = new Promise<never>((_, reject) => {
                  shadowTimer = setTimeout(() => {
                    const err = new Error(`Parachute shadow timeout after ${timeoutMs}ms`);
                    err.name = "TimeoutError";
                    controller.abort(err);
                    reject(err);
                  }, timeoutMs);
                  shadowTimer.unref?.();
                });
                return await Promise.race([execPromise, timeoutPromise]);
              }
            );
            if (shadowTimer) clearTimeout(shadowTimer);
          } catch (shadowErr) {
            if (shadowTimer) clearTimeout(shadowTimer);
            this.eventQueue.enqueue({
              flag,
              kind: "shadow_error",
              mode: "shadow",
              identity,
              traits,
              reason: shadowErr instanceof Error ? shadowErr.message : String(shadowErr),
              errorMessage: shadowErr instanceof Error ? shadowErr.message : String(shadowErr),
              location: extractErrorLocation(shadowErr),
              latencyMs: Date.now() - tNext,
              currentLatencyMs,
              learnedContract,
              timestamp: new Date().toISOString(),
            });
            return;
          }

          const nextLatencyMs = Date.now() - tNext;
          if (spec.validate) {
            const ok = await spec.validate(nextVal);
            if (!ok) {
              this.eventQueue.enqueue({
                flag,
                kind: "shadow_error",
                mode: "shadow",
                identity,
                traits,
                reason: "Shadow validate() returned false",
                latencyMs: nextLatencyMs,
                currentLatencyMs,
                learnedContract,
                timestamp: new Date().toISOString(),
              });
              return;
            }
          }
          const decl = runDeclarativeValidators(nextVal, cfg.validators);
          if (!decl.valid) {
            this.eventQueue.enqueue({
              flag,
              kind: "shadow_error",
              mode: "shadow",
              identity,
              traits,
              reason: decl.reason,
              latencyMs: nextLatencyMs,
              currentLatencyMs,
              learnedContract,
              timestamp: new Date().toISOString(),
            });
            return;
          }

          const shadowKind = cfg.shadowKind ?? "refactor";
          if (shadowKind === "behaviour_change") {
            // Behaviour-change shadow judges failures, invariants (validate above), and latency only
            this.eventQueue.enqueue({
              flag,
              kind: "shadow_match",
              mode: "shadow",
              identity,
              traits,
              reason: "behaviour_change shadow passed invariants",
              latencyMs: nextLatencyMs,
              currentLatencyMs,
              learnedContract,
              timestamp: new Date().toISOString(),
            });
            return;
          }

          // Refactor shadow: compare current vs next with noise cancellation
          if (spec.compare) {
            const equal = spec.compare(currentVal, nextVal);
            this.eventQueue.enqueue({
              flag,
              kind: equal ? "shadow_match" : "shadow_mismatch",
              mode: "shadow",
              identity,
              traits,
              reason: equal ? undefined : "Custom compare() returned false",
              diffs: equal
                ? undefined
                : [
                    {
                      path: "$",
                      kind: "value_mismatch",
                      current: redactValue(currentVal),
                      next: redactValue(nextVal),
                    },
                  ],
              noisyPaths: this.calibrator.getNoisyPaths(flag),
              latencyMs: nextLatencyMs,
              currentLatencyMs,
              learnedContract,
              timestamp: new Date().toISOString(),
            });
            return;
          }

          const noisyPaths = this.calibrator.getNoisyPaths(flag);
          const diffs = diffValues(currentVal, nextVal, {
            ...(cfg.compare ?? {}),
            noisyPaths,
          });
          this.eventQueue.enqueue({
            flag,
            kind: diffs.length === 0 ? "shadow_match" : "shadow_mismatch",
            mode: "shadow",
            identity,
            traits,
            reason: diffs.length === 0 ? undefined : `Shadow mismatch at ${diffs[0].path}`,
            diffs: diffs.length === 0 ? undefined : diffs.slice(0, 10),
            noisyPaths,
            latencyMs: nextLatencyMs,
            currentLatencyMs,
            learnedContract,
            timestamp: new Date().toISOString(),
          });
        } catch {
          // Never throw from background shadow (G2)
        }
      })().finally(() => {
        this.activeShadowCount = Math.max(0, this.activeShadowCount - 1);
      });
      this.pendingShadows.add(p);
      void p.finally(() => this.pendingShadows.delete(p));
    }

    return currentVal;
  }

  async drain(): Promise<void> {
    if (this.pendingShadows.size > 0) {
      await Promise.allSettled(Array.from(this.pendingShadows));
    }
    await this.eventQueue.flush();
  }

  async close(): Promise<void> {
    await this.drain();
    await this.eventQueue.stop();
  }
}

let defaultClient = new ParachuteClient();

export function configureParachute(opts: ParachuteClientOptions): ParachuteClient {
  defaultClient = new ParachuteClient(opts);
  return defaultClient;
}

export function getDefaultParachuteClient(): ParachuteClient {
  return defaultClient;
}

export function release<T>(
  flag: string,
  spec: ReleaseSpec<T>,
  caller: ReleaseCaller
): Promise<T> {
  return defaultClient.release(flag, spec, caller);
}
