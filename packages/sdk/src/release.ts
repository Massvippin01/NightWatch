import { AsyncLocalStorage } from "node:async_hooks";
import {
  diffValues,
  NoiseCalibrator,
  runDeclarativeValidators,
  SchemaContractLearner,
  verifyLearnedContract,
} from "./compare.js";
import { FlagConfigStore, type ConfigStoreOptions } from "./config.js";
import {
  applyFieldAllowlist,
  extractErrorLocation,
  redactString,
  redactValue,
  truncateToMaxBytes,
} from "./redact.js";
import { ParachuteEventQueue, type TransportOptions } from "./transport.js";
import type {
  CapturedCasePayload,
  CapturePolicyConfig,
  ParachuteFlagConfig,
  ReleaseCaller,
  ReleaseContext,
  ReleaseSpec,
  ReleaseSpecNoInput,
  ReleaseSpecWithInput,
  SideEffectsMode,
} from "./types.js";

class ParachuteValidationFailure extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ParachuteValidationFailure";
  }
}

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

function matchesSegmentRule(
  traits: Record<string, string | number | boolean>,
  rules: Array<{ trait: string; value: string }> | undefined
): boolean {
  if (!rules || rules.length === 0) return false;
  return rules.some((r) => String(traits?.[r.trait] ?? "") === String(r.value));
}

function hashExposureBucket(flag: string, identity: string): number {
  let h = 2166136261;
  const key = `${flag}:${identity}`;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 10_000) / 100;
}

export function isIdentityEligibleForNext(
  flag: string,
  identity: string,
  traits: Record<string, string | number | boolean>,
  cfg: ParachuteFlagConfig
): boolean {
  if (matchesSegmentRule(traits, cfg.excludedSegments)) {
    return false;
  }
  if (cfg.allowedSegments && cfg.allowedSegments.length > 0) {
    if (!matchesSegmentRule(traits, cfg.allowedSegments)) {
      return false;
    }
  }
  if (typeof cfg.exposurePct === "number") {
    if (cfg.exposurePct <= 0) return false;
    if (cfg.exposurePct < 100 && hashExposureBucket(flag, identity) >= cfg.exposurePct) {
      return false;
    }
  }
  return true;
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
  private readonly capturedCountByFlag = new Map<string, number>();

  constructor(opts: ParachuteClientOptions = {}) {
    this.configStore = new FlagConfigStore({
      flagsmith: opts.flagsmith,
      staticConfigs: opts.staticConfigs,
      cacheTtlMs: opts.cacheTtlMs,
      configTimeoutMs: opts.configTimeoutMs,
      localEvaluation: opts.localEvaluation,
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

  getDroppedCount(): number {
    return this.eventQueue.getDroppedCount();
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

  private maybeBuildCapturedCase(params: {
    flag: string;
    cfg: ParachuteFlagConfig;
    sideEffects: SideEffectsMode;
    kind: CapturedCasePayload["kind"];
    hasInput: boolean;
    input: unknown;
    currentResult?: unknown;
    nextResult?: unknown;
    nextError?: string;
    traits: Record<string, string | number | boolean>;
  }): CapturedCasePayload | undefined {
    const policy: CapturePolicyConfig | undefined = params.cfg.capture;
    if (!policy?.enabled) return undefined;
    if (params.sideEffects !== "none" && !policy.allowWithSideEffects) {
      return undefined;
    }
    const sampleRate = typeof policy.sampleRate === "number" ? policy.sampleRate : 1.0;
    if (sampleRate <= 0 || (sampleRate < 1 && this.rng() >= sampleRate)) {
      return undefined;
    }
    const maxCases = typeof policy.maxCases === "number" && policy.maxCases > 0 ? policy.maxCases : 500;
    const seenCount = this.capturedCountByFlag.get(params.flag) ?? 0;
    if (seenCount >= maxCases) return undefined;

    const maxBytes = typeof policy.maxBytes === "number" && policy.maxBytes > 128 ? policy.maxBytes : 8192;
    const allowlistedInput = params.hasInput
      ? applyFieldAllowlist(params.input, policy.fieldAllowlist)
      : null;
    const itemBudget = Math.max(128, Math.floor(maxBytes * 0.6));
    let safeInput = truncateToMaxBytes(redactValue(allowlistedInput), itemBudget);
    const safeCurrent =
      params.currentResult !== undefined
        ? truncateToMaxBytes(redactValue(params.currentResult), Math.max(128, Math.floor(maxBytes * 0.25)))
        : undefined;
    const safeNext =
      params.nextResult !== undefined
        ? truncateToMaxBytes(redactValue(params.nextResult), Math.max(128, Math.floor(maxBytes * 0.25)))
        : undefined;
    const safeErr = params.nextError ? redactString(params.nextError) : undefined;

    const payload: CapturedCasePayload = {
      flag: params.flag,
      kind: params.kind,
      input: safeInput,
      ...(safeCurrent !== undefined ? { currentResult: safeCurrent } : {}),
      ...(safeNext !== undefined ? { nextResult: safeNext } : {}),
      ...(safeErr ? { nextError: safeErr } : {}),
      traits: (redactValue(params.traits) as Record<string, string | number | boolean>) ?? {},
      timestamp: new Date().toISOString(),
    };
    const totalBytes = Buffer.byteLength(JSON.stringify(payload), "utf8");
    if (totalBytes > maxBytes) {
      const overhead = totalBytes - Buffer.byteLength(JSON.stringify(safeInput) ?? "null", "utf8");
      const remaining = Math.max(64, maxBytes - overhead - 16);
      payload.input = truncateToMaxBytes(safeInput, remaining);
      if (Buffer.byteLength(JSON.stringify(payload), "utf8") > maxBytes) {
        payload.input = "[TRUNCATED_MAX_BYTES]";
      }
    }

    this.capturedCountByFlag.set(params.flag, seenCount + 1);
    return payload;
  }

  async release<T>(
    flag: string,
    spec: ReleaseSpecNoInput<T>,
    caller: ReleaseCaller
  ): Promise<T>;
  async release<T, I>(
    flag: string,
    spec: ReleaseSpecWithInput<T, I>,
    caller: ReleaseCaller
  ): Promise<T>;
  async release<T, I = any>(
    flag: string,
    spec: ReleaseSpec<T, I>,
    caller: ReleaseCaller
  ): Promise<T> {
    const identity = caller?.identity || "anonymous";
    const traits = caller?.traits ?? {};
    const hasInput =
      Object.prototype.hasOwnProperty.call(spec, "input") && (spec as any).input !== undefined;
    const rawInput = hasInput ? (spec as any).input : undefined;
    const invokeCurrent = () =>
      hasInput ? (spec.current as (inp: I) => T | Promise<T>)(rawInput) : (spec.current as () => T | Promise<T>)();

    let cfg: ParachuteFlagConfig;
    try {
      cfg = await this.configStore.resolveConfig(flag, { identity, traits });
    } catch {
      cfg = { mode: "off" };
    }

    // G4 / off: unknown, disabled, or quarantined -> always run current()
    if (!cfg || cfg.mode === "off") {
      return await invokeCurrent();
    }

    // SPEC Mechanism 2 / Hole 3: shadow runs ONLY when sideEffects === "none" explicitly
    if (cfg.mode === "shadow" && spec.sideEffects !== "none") {
      this.eventQueue.enqueue({
        flag,
        kind: "config_refused",
        mode: cfg.mode,
        identity,
        traits,
        reason: `Shadow mode refused because sideEffects must be explicitly 'none' (got '${String((spec as any).sideEffects)}')`,
        timestamp: new Date().toISOString(),
      });
      return await invokeCurrent();
    }

    if (cfg.mode === "shadow") {
      return await this.runShadow(flag, spec, cfg, identity, traits);
    }

    // G7 Budget / Segment / Percentage Exposure targeting on live/released
    if (cfg.mode === "live" && !isIdentityEligibleForNext(flag, identity, traits, cfg)) {
      return await invokeCurrent();
    }

    // mode === "live" | "released"
    return await this.runLiveWithParachute(flag, spec, cfg, identity, traits);
  }

  private async runLiveWithParachute<T, I = any>(
    flag: string,
    spec: ReleaseSpec<T, I>,
    cfg: ParachuteFlagConfig,
    identity: string,
    traits: Record<string, string | number | boolean>
  ): Promise<T> {
    const hasInput =
      Object.prototype.hasOwnProperty.call(spec, "input") && (spec as any).input !== undefined;
    const rawInput = hasInput ? (spec as any).input : undefined;
    const invokeCurrent = () =>
      hasInput ? (spec.current as (inp: I) => T | Promise<T>)(rawInput) : (spec.current as () => T | Promise<T>)();
    const invokeNext = (c: ReleaseContext) =>
      hasInput
        ? (spec.next as (inp: I, ctx: ReleaseContext) => T | Promise<T>)(rawInput, c)
        : (spec.next as (ctx: ReleaseContext) => T | Promise<T>)(c);
    const timeoutMs = cfg.timeoutMs ?? this.defaultTimeoutMs;
    const scope: AsyncFlagScope = { flag, identity, traits, mode: cfg.mode === "released" ? "released" : "live" };
    let commitCount = 0;
    let committed = false;
    let fallbackChosen = false;
    let timedOut = false;

    const controller = new AbortController();
    const ctx: ReleaseContext = {
      signal: controller.signal,
      commit: async <R>(fn: () => R | Promise<R>): Promise<R> => {
        // Hole 1 (G3): once timeout fired or fallback started, refuse late commit without running fn()
        if (fallbackChosen || timedOut || controller.signal.aborted) {
          this.eventQueue.enqueue({
            flag,
            kind: "late_commit_refused",
            mode: cfg.mode,
            identity,
            traits,
            reason: "commit refused: fallback already chosen",
            timestamp: new Date().toISOString(),
          });
          throw new Error("commit refused: fallback already chosen");
        }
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
    let raceSettled = false;
    let nextVal!: T;

    try {
      nextVal = await this.als.run(scope, async () => {
        const execPromise = Promise.resolve().then(() => invokeNext(ctx));
        // Hole 2: ensure late rejections after timeout are caught and recorded cleanly (never unhandledRejection)
        execPromise.catch((lateErr) => {
          if (raceSettled && (timedOut || fallbackChosen)) {
            this.eventQueue.enqueue({
              flag,
              kind: "late_failure_after_timeout",
              mode: cfg.mode,
              identity,
              traits,
              reason: "next() rejected after timeout/fallback already chosen",
              errorMessage: lateErr instanceof Error ? lateErr.message : String(lateErr),
              location: extractErrorLocation(lateErr),
              timestamp: new Date().toISOString(),
            });
          }
        });

        const timeoutPromise = new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            timedOut = true;
            fallbackChosen = true;
            const err = new Error(`Parachute timeout after ${timeoutMs}ms for flag '${flag}'`);
            err.name = "TimeoutError";
            controller.abort(err);
            reject(err);
          }, timeoutMs);
          timer.unref?.();
        });
        const raced = await Promise.race([execPromise, timeoutPromise]);
        raceSettled = true;
        return raced;
      });
      if (timer) clearTimeout(timer);
      scope.returnedAtMs = Date.now();
    } catch (nextErr) {
      raceSettled = true;
      fallbackChosen = true;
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
        const currentVal = await invokeCurrent();
        const errMsg = nextErr instanceof Error ? nextErr.message : String(nextErr);
        const capKind: CapturedCasePayload["kind"] = timedOut ? "timeout" : "regression_recovered";
        const capturedCase = this.maybeBuildCapturedCase({
          flag,
          cfg,
          sideEffects: spec.sideEffects,
          kind: capKind,
          hasInput,
          input: rawInput,
          currentResult: currentVal,
          nextError: errMsg,
          traits,
        });
        this.eventQueue.enqueue({
          flag,
          kind: "regression_recovered",
          mode: cfg.mode,
          identity,
          traits,
          reason: errMsg,
          errorMessage: errMsg,
          location: extractErrorLocation(nextErr),
          latencyMs,
          ...(capturedCase ? { capturedCase } : {}),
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

    // Hole 6: Isolate Parachute/validator/contract internal exceptions from release regressions
    let validationFailure: ParachuteValidationFailure | null = null;
    let failureCategory: "invalid" | "contract_violation" = "invalid";
    try {
      if (spec.validate) {
        const valid = await spec.validate(nextVal);
        if (!valid) {
          validationFailure = new ParachuteValidationFailure("Parachute validator returned false");
        }
      }
      if (!validationFailure) {
        const declCheck = runDeclarativeValidators(nextVal, cfg.validators);
        if (!declCheck.valid) {
          validationFailure = new ParachuteValidationFailure(declCheck.reason || "Parachute declarative validator failed");
        }
      }
      if (!validationFailure) {
        const activeContract = cfg.learnedContract ?? this.contractLearner.getContract(flag);
        const contractCheck = verifyLearnedContract(nextVal, activeContract, {
          minSamples: cfg.learnedContractMinSamples ?? 200,
          minNullRateSamples: cfg.learnedContractNullMinSamples ?? 1000,
          shadowKind: cfg.shadowKind,
          enforceInBehaviourChange: cfg.enforceContractInBehaviourChange,
        });
        if (!contractCheck.valid) {
          failureCategory = "contract_violation";
          validationFailure = new ParachuteValidationFailure(contractCheck.reason || "Parachute learned contract violated");
        }
      }
    } catch (internalErr) {
      if (committed) throw internalErr;
      this.eventQueue.enqueue({
        flag,
        kind: "parachute_internal_error",
        mode: cfg.mode,
        identity,
        traits,
        reason: "Internal exception inside validator/contract; falling back without counting regression",
        errorMessage: internalErr instanceof Error ? internalErr.message : String(internalErr),
        location: extractErrorLocation(internalErr),
        latencyMs: Date.now() - tStart,
        timestamp: new Date().toISOString(),
      });
      return await invokeCurrent();
    }

    if (validationFailure) {
      const latencyMs = Date.now() - tStart;
      fallbackChosen = true;
      if (committed) {
        this.eventQueue.enqueue({
          flag,
          kind: "post_commit_failure",
          mode: cfg.mode,
          identity,
          traits,
          reason: validationFailure.message,
          errorMessage: validationFailure.message,
          latencyMs,
          timestamp: new Date().toISOString(),
        });
        throw validationFailure;
      }
      try {
        const currentVal = await invokeCurrent();
        const capturedCase = this.maybeBuildCapturedCase({
          flag,
          cfg,
          sideEffects: spec.sideEffects,
          kind: failureCategory,
          hasInput,
          input: rawInput,
          currentResult: currentVal,
          nextResult: nextVal,
          nextError: validationFailure.message,
          traits,
        });
        this.eventQueue.enqueue({
          flag,
          kind: "regression_recovered",
          mode: cfg.mode,
          identity,
          traits,
          reason: validationFailure.message,
          errorMessage: validationFailure.message,
          latencyMs,
          ...(capturedCase ? { capturedCase } : {}),
          timestamp: new Date().toISOString(),
        });
        return currentVal;
      } catch (currentErr) {
        this.eventQueue.enqueue({
          flag,
          kind: "both_failed",
          mode: cfg.mode,
          identity,
          traits,
          reason: "Validation failed on next() and current() failed; not counted",
          errorMessage: currentErr instanceof Error ? currentErr.message : String(currentErr),
          latencyMs,
          timestamp: new Date().toISOString(),
        });
        throw currentErr;
      }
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
  }

  private async runShadow<T, I = any>(
    flag: string,
    spec: ReleaseSpec<T, I>,
    cfg: ParachuteFlagConfig,
    identity: string,
    traits: Record<string, string | number | boolean>
  ): Promise<T> {
    const hasInput =
      Object.prototype.hasOwnProperty.call(spec, "input") && (spec as any).input !== undefined;
    const rawInput = hasInput ? (spec as any).input : undefined;
    const invokeCurrent = () =>
      hasInput ? (spec.current as (inp: I) => T | Promise<T>)(rawInput) : (spec.current as () => T | Promise<T>)();
    const invokeNext = (c: ReleaseContext) =>
      hasInput
        ? (spec.next as (inp: I, ctx: ReleaseContext) => T | Promise<T>)(rawInput, c)
        : (spec.next as (ctx: ReleaseContext) => T | Promise<T>)(c);

    const tCurStart = Date.now();
    // G2: shadow mode ALWAYS returns current()'s exact value (or rethrows current's error)
    const currentVal = await invokeCurrent();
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
              const secondCur = await invokeCurrent();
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

          let shadowRaceSettled = false;
          let shadowTimedOut = false;
          const tNext = Date.now();
          let nextVal: T;
          try {
            nextVal = await this.als.run(
              { flag, identity, traits, mode: "shadow" },
              async () => {
                const execPromise = Promise.resolve().then(() => invokeNext(ctx));
                execPromise.catch((lateErr) => {
                  if (shadowRaceSettled && shadowTimedOut) {
                    this.eventQueue.enqueue({
                      flag,
                      kind: "late_failure_after_timeout",
                      mode: "shadow",
                      identity,
                      traits,
                      reason: "shadow next() rejected after timeout",
                      errorMessage: lateErr instanceof Error ? lateErr.message : String(lateErr),
                      timestamp: new Date().toISOString(),
                    });
                  }
                });
                const timeoutPromise = new Promise<never>((_, reject) => {
                  shadowTimer = setTimeout(() => {
                    shadowTimedOut = true;
                    const err = new Error(`Parachute shadow timeout after ${timeoutMs}ms`);
                    err.name = "TimeoutError";
                    controller.abort(err);
                    reject(err);
                  }, timeoutMs);
                  shadowTimer.unref?.();
                });
                const raced = await Promise.race([execPromise, timeoutPromise]);
                shadowRaceSettled = true;
                return raced;
              }
            );
            if (shadowTimer) clearTimeout(shadowTimer);
          } catch (shadowErr) {
            shadowRaceSettled = true;
            if (shadowTimer) clearTimeout(shadowTimer);
            const errMsg = shadowErr instanceof Error ? shadowErr.message : String(shadowErr);
            const capturedCase = this.maybeBuildCapturedCase({
              flag,
              cfg,
              sideEffects: spec.sideEffects,
              kind: shadowTimedOut ? "timeout" : "shadow_error",
              hasInput,
              input: rawInput,
              currentResult: currentVal,
              nextError: errMsg,
              traits,
            });
            this.eventQueue.enqueue({
              flag,
              kind: "shadow_error",
              mode: "shadow",
              identity,
              traits,
              reason: errMsg,
              errorMessage: errMsg,
              location: extractErrorLocation(shadowErr),
              latencyMs: Date.now() - tNext,
              currentLatencyMs,
              learnedContract,
              ...(capturedCase ? { capturedCase } : {}),
              timestamp: new Date().toISOString(),
            });
            return;
          }

          const nextLatencyMs = Date.now() - tNext;
          try {
            if (spec.validate) {
              const ok = await spec.validate(nextVal);
              if (!ok) {
                const capturedCase = this.maybeBuildCapturedCase({
                  flag,
                  cfg,
                  sideEffects: spec.sideEffects,
                  kind: "invalid",
                  hasInput,
                  input: rawInput,
                  currentResult: currentVal,
                  nextResult: nextVal,
                  nextError: "Shadow validate() returned false",
                  traits,
                });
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
                  ...(capturedCase ? { capturedCase } : {}),
                  timestamp: new Date().toISOString(),
                });
                return;
              }
            }
            const decl = runDeclarativeValidators(nextVal, cfg.validators);
            if (!decl.valid) {
              const capturedCase = this.maybeBuildCapturedCase({
                flag,
                cfg,
                sideEffects: spec.sideEffects,
                kind: "invalid",
                hasInput,
                input: rawInput,
                currentResult: currentVal,
                nextResult: nextVal,
                nextError: decl.reason,
                traits,
              });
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
                ...(capturedCase ? { capturedCase } : {}),
                timestamp: new Date().toISOString(),
              });
              return;
            }

            const shadowKind = cfg.shadowKind ?? "refactor";
            if (shadowKind === "behaviour_change") {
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
              const capturedCase = equal
                ? undefined
                : this.maybeBuildCapturedCase({
                    flag,
                    cfg,
                    sideEffects: spec.sideEffects,
                    kind: "shadow_mismatch",
                    hasInput,
                    input: rawInput,
                    currentResult: currentVal,
                    nextResult: nextVal,
                    nextError: "Custom compare() returned false",
                    traits,
                  });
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
                ...(capturedCase ? { capturedCase } : {}),
                timestamp: new Date().toISOString(),
              });
              return;
            }

            const noisyPaths = this.calibrator.getNoisyPaths(flag);
            const diffs = diffValues(currentVal, nextVal, {
              ...(cfg.compare ?? {}),
              noisyPaths,
            });
            const capturedCase =
              diffs.length === 0
                ? undefined
                : this.maybeBuildCapturedCase({
                    flag,
                    cfg,
                    sideEffects: spec.sideEffects,
                    kind: "shadow_mismatch",
                    hasInput,
                    input: rawInput,
                    currentResult: currentVal,
                    nextResult: nextVal,
                    nextError: `Shadow mismatch at ${diffs[0].path}`,
                    traits,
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
              ...(capturedCase ? { capturedCase } : {}),
              timestamp: new Date().toISOString(),
            });
          } catch (internalErr) {
            this.eventQueue.enqueue({
              flag,
              kind: "parachute_internal_error",
              mode: "shadow",
              identity,
              traits,
              reason: "Internal exception in shadow validator/comparer",
              errorMessage: internalErr instanceof Error ? internalErr.message : String(internalErr),
              timestamp: new Date().toISOString(),
            });
            return;
          }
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
  spec: ReleaseSpecNoInput<T>,
  caller: ReleaseCaller
): Promise<T>;
export function release<T, I>(
  flag: string,
  spec: ReleaseSpecWithInput<T, I>,
  caller: ReleaseCaller
): Promise<T>;
export function release<T, I = any>(
  flag: string,
  spec: ReleaseSpec<T, I>,
  caller: ReleaseCaller
): Promise<T> {
  return defaultClient.release(flag, spec as any, caller);
}
