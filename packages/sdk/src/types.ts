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
  version?: number;
}

export interface ReleaseContext {
  signal: AbortSignal;
  commit: <R>(fn: () => R | Promise<R>) => Promise<R>;
  isCommitted: () => boolean;
}

export interface ReleaseSpec<T> {
  current: () => T | Promise<T>;
  next: (ctx: ReleaseContext) => T | Promise<T>;
  validate?: (value: T) => boolean | Promise<boolean>;
  compare?: (currentValue: T, nextValue: T) => boolean;
  sideEffects: SideEffectsMode;
}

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
