export type ParachuteMode = "off" | "shadow" | "live" | "released";
export type ShadowKind = "refactor" | "behaviour_change";
export type SideEffectsMode = "none" | "yes";

export interface ParachuteCompareRules {
  ignorePaths?: string[];
  numericTolerance?: number;
  unorderedArrays?: boolean | string[];
}

export interface ParachuteValidators {
  requiredFields?: string[];
  nonNegativeFields?: string[];
  maxFields?: Record<string, number>;
}

export interface FieldContractSpec {
  types: string[];
  nullRate: number;
}

export interface LearnedContract {
  sampleCount: number;
  fields: Record<string, FieldContractSpec>;
}

export interface AutoActionThresholds {
  confirmedUsers?: number;
  regressionRatePct?: number;
  mismatchRatePct?: number;
  quarantineTtlSeconds?: number;
  quarantineCap?: number;
}

export interface CapturePolicyConfig {
  enabled?: boolean;
  sampleRate?: number;
  maxCases?: number;
  fieldAllowlist?: string[] | "all-with-redaction";
  maxBytes?: number;
  ttlSeconds?: number;
  allowWithSideEffects?: boolean;
}

export interface ParachuteSegmentRule {
  trait: string;
  value: string;
}

export interface ParachuteFlagConfig {
  mode: ParachuteMode;
  shadowSample?: number;
  calibrationSample?: number;
  shadowKind?: ShadowKind;
  compare?: ParachuteCompareRules;
  timeoutMs?: number;
  validators?: ParachuteValidators;
  learnedContract?: LearnedContract;
  enforceContractInBehaviourChange?: boolean;
  learnedContractMinSamples?: number;
  learnedContractNullMinSamples?: number;
  maxConcurrentShadow?: number;
  autoActions?: AutoActionThresholds;
  capture?: CapturePolicyConfig;
  /** Percentage of eligible traffic (0-100) exposed to next in live mode (default 100). */
  exposurePct?: number;
  /** Optional allowlist of segments; if non-empty, identity must match at least one. */
  allowedSegments?: ParachuteSegmentRule[];
  /** Optional blocklist of segments; matching identities stay on current(). */
  excludedSegments?: ParachuteSegmentRule[];
  version?: number;
}

export interface ReleaseContext {
  signal: AbortSignal;
  commit: <R>(fn: () => R | Promise<R>) => Promise<R>;
  isCommitted: () => boolean;
}

export interface ReleaseSpecBase<T> {
  validate?: (value: T) => boolean | Promise<boolean>;
  compare?: (currentValue: T, nextValue: T) => boolean;
  sideEffects: SideEffectsMode;
}

export interface ReleaseSpecNoInput<T> extends ReleaseSpecBase<T> {
  input?: never;
  current: () => T | Promise<T>;
  next: (ctx: ReleaseContext) => T | Promise<T>;
}

export interface ReleaseSpecWithInput<T, I = unknown> extends ReleaseSpecBase<T> {
  input: I;
  current: (input: I) => T | Promise<T>;
  next: (input: I, ctx: ReleaseContext) => T | Promise<T>;
}

export type ReleaseSpec<T, I = any> = ReleaseSpecNoInput<T> | ReleaseSpecWithInput<T, I>;

export interface ReleaseCaller {
  identity: string;
  traits?: Record<string, string | number | boolean>;
}

export type ParachuteEventKind =
  | "regression_recovered"
  | "both_failed"
  | "post_commit_failure"
  | "late_commit_refused"
  | "late_failure_after_timeout"
  | "shadow_mismatch"
  | "shadow_error"
  | "shadow_match"
  | "async_post_return_error"
  | "config_refused"
  | "parachute_internal_error"
  | "ui_crash_recovered"
  | "execution";

export interface ShadowDiffItem {
  path: string;
  kind: "value_mismatch" | "missing_key" | "extra_key" | "type_mismatch" | "array_length";
  current: unknown;
  next: unknown;
}

export interface CapturedCasePayload {
  flag: string;
  kind:
    | "regression_recovered"
    | "shadow_mismatch"
    | "shadow_error"
    | "timeout"
    | "invalid"
    | "contract_violation"
    | "synthetic";
  input: unknown;
  currentResult?: unknown;
  nextResult?: unknown;
  nextError?: string;
  fingerprint?: string;
  traits: Record<string, string | number | boolean>;
  timestamp: string;
}

export interface ParachuteEvent {
  flag: string;
  kind: ParachuteEventKind;
  mode: ParachuteMode;
  identity: string;
  traits: Record<string, string | number | boolean>;
  reason?: string;
  location?: string;
  errorMessage?: string;
  latencyMs?: number;
  currentLatencyMs?: number;
  diffs?: ShadowDiffItem[];
  noisyPaths?: string[];
  learnedContract?: LearnedContract;
  capturedCase?: CapturedCasePayload;
  timestamp: string;
}

export interface FlagsmithLike {
  enableLocalEvaluation?: boolean;
  getEnvironmentFlags?: () => Promise<{
    getFeatureValue?: (flag: string) => unknown;
    isFeatureEnabled?: (flag: string) => boolean;
  }>;
  getIdentityFlags?: (
    identifier: string,
    traits?: Record<string, string | number | boolean>
  ) => Promise<{
    getFeatureValue?: (flag: string) => unknown;
    isFeatureEnabled?: (flag: string) => boolean;
  }>;
  trackEvent?: (
    eventName: string,
    opts: {
      identifier: string;
      value?: number;
      traits?: Record<string, string | number | boolean>;
      metadata?: Record<string, unknown>;
    }
  ) => Promise<unknown> | void;
}
