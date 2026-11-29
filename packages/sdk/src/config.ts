import type { FlagsmithLike, ParachuteFlagConfig, ParachuteMode, SideEffectsMode } from "./types.js";

const VALID_MODES = new Set<ParachuteMode>(["off", "shadow", "live", "released"]);

/**
 * Companion flag naming (MASTER §6): Parachute stores its remote config and
 * overrides strictly on `pc_<flag>` and never repurposes an existing app flag.
 */
export function toCompanionFlagName(flag: string): string {
  const clean = flag.trim();
  return clean.startsWith("pc_") ? clean : `pc_${clean}`;
}

export class ParachuteConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ParachuteConfigError";
  }
}

/**
 * Config-time enforcement per SPEC Mechanism 2:
 * Shadow runs ONLY when sideEffects === "none" was declared explicitly.
 */
export function validateReleaseConfig(
  flag: string,
  opts: { sideEffects?: SideEffectsMode | string },
  config?: Partial<ParachuteFlagConfig> | null
): void {
  if (config?.mode === "shadow" && opts.sideEffects !== "none") {
    throw new ParachuteConfigError(
      `Parachute refused shadow mode for flag '${flag}': sideEffects must be explicitly 'none' (got '${String(opts.sideEffects)}').`
    );
  }
}

export function normalizeFlagConfig(raw: unknown): ParachuteFlagConfig | null {
  try {
    let parsed: unknown = raw;
    if (typeof raw === "string") {
      const trimmed = raw.trim();
      if (!trimmed) return null;
      if (VALID_MODES.has(trimmed as ParachuteMode)) {
        return { mode: trimmed as ParachuteMode };
      }
      parsed = JSON.parse(trimmed);
    }
    if (!parsed || typeof parsed !== "object") return null;
    const obj = parsed as Record<string, unknown>;
    if (typeof obj.mode !== "string" || !VALID_MODES.has(obj.mode as ParachuteMode)) {
      return null;
    }
    if (obj.quarantine === true) {
      return { mode: "off", version: typeof obj.version === "number" ? obj.version : undefined };
    }
    return {
      mode: obj.mode as ParachuteMode,
      shadowSample: typeof obj.shadowSample === "number" ? Math.max(0, Math.min(1, obj.shadowSample)) : undefined,
      calibrationSample:
        typeof obj.calibrationSample === "number" ? Math.max(0, Math.min(1, obj.calibrationSample)) : undefined,
      shadowKind: obj.shadowKind === "behaviour_change" ? "behaviour_change" : obj.shadowKind === "refactor" ? "refactor" : undefined,
      compare: obj.compare && typeof obj.compare === "object" ? (obj.compare as ParachuteFlagConfig["compare"]) : undefined,
      timeoutMs: typeof obj.timeoutMs === "number" && obj.timeoutMs > 0 ? obj.timeoutMs : undefined,
      validators: obj.validators && typeof obj.validators === "object" ? (obj.validators as ParachuteFlagConfig["validators"]) : undefined,
      learnedContract:
        obj.learnedContract && typeof obj.learnedContract === "object"
          ? (obj.learnedContract as ParachuteFlagConfig["learnedContract"])
          : undefined,
      enforceContractInBehaviourChange:
        typeof obj.enforceContractInBehaviourChange === "boolean"
          ? obj.enforceContractInBehaviourChange
          : undefined,
      learnedContractMinSamples:
        typeof obj.learnedContractMinSamples === "number" ? obj.learnedContractMinSamples : undefined,
      learnedContractNullMinSamples:
        typeof obj.learnedContractNullMinSamples === "number" ? obj.learnedContractNullMinSamples : undefined,
      maxConcurrentShadow:
        typeof obj.maxConcurrentShadow === "number" && obj.maxConcurrentShadow > 0
          ? obj.maxConcurrentShadow
          : undefined,
      autoActions:
        obj.autoActions && typeof obj.autoActions === "object"
          ? (obj.autoActions as ParachuteFlagConfig["autoActions"])
          : undefined,
      capture:
        obj.capture && typeof obj.capture === "object"
          ? (obj.capture as ParachuteFlagConfig["capture"])
          : undefined,
      exposurePct:
        typeof obj.exposurePct === "number"
          ? Math.max(0, Math.min(100, obj.exposurePct))
          : undefined,
      allowedSegments: Array.isArray(obj.allowedSegments)
        ? (obj.allowedSegments as ParachuteFlagConfig["allowedSegments"])
        : undefined,
      excludedSegments: Array.isArray(obj.excludedSegments)
        ? (obj.excludedSegments as ParachuteFlagConfig["excludedSegments"])
        : undefined,
      version: typeof obj.version === "number" ? obj.version : undefined,
    };
  } catch {
    return null;
  }
}

export interface ConfigStoreOptions {
  flagsmith?: FlagsmithLike;
  staticConfigs?: Record<string, ParachuteFlagConfig>;
  cacheTtlMs?: number;
  configTimeoutMs?: number;
  localEvaluation?: boolean;
}

/**
 * Resolves flag release configs from Flagsmith remote config / static overrides.
 * Never blocks requests on slow network calls and never makes per-identity network fetches:
 * uses local-eval getIdentityFlags (in-memory from environment document) when enabled,
 * or environment-level stale-while-revalidate caching with a hard timeout (default 50ms) -> 'off' (G4).
 */
export class FlagConfigStore {
  private readonly lastKnown = new Map<string, { config: ParachuteFlagConfig; fetchedAt: number }>();
  private readonly inflightRefresh = new Set<string>();
  private readonly staticConfigs: Record<string, ParachuteFlagConfig>;
  private readonly flagsmith?: FlagsmithLike;
  private readonly cacheTtlMs: number;
  private readonly configTimeoutMs: number;
  private readonly localEvaluation: boolean;

  constructor(opts: ConfigStoreOptions = {}) {
    this.staticConfigs = { ...(opts.staticConfigs ?? {}) };
    this.flagsmith = opts.flagsmith;
    this.cacheTtlMs = opts.cacheTtlMs ?? 2000;
    this.configTimeoutMs = opts.configTimeoutMs ?? 50;
    this.localEvaluation = Boolean(opts.localEvaluation ?? opts.flagsmith?.enableLocalEvaluation);
  }

  setStaticConfig(flag: string, cfg: ParachuteFlagConfig): void {
    this.staticConfigs[flag] = cfg;
    this.lastKnown.set(flag, { config: cfg, fetchedAt: Date.now() });
  }

  getLastKnown(flag: string): ParachuteFlagConfig | undefined {
    return this.lastKnown.get(flag)?.config;
  }

  getCacheSize(): number {
    return this.lastKnown.size;
  }

  private async fetchFromFlagsmith(
    flag: string,
    caller: { identity?: string; traits?: Record<string, string | number | boolean> }
  ): Promise<ParachuteFlagConfig | null> {
    if (!this.flagsmith) return null;
    const companionFlag = toCompanionFlagName(flag);

    // 1. When local evaluation is enabled on Flagsmith, getIdentityFlags evaluates overrides &
    // segments in-memory from the refreshed environment document (0 per-identity HTTP RTT, 0 leak).
    if (this.localEvaluation && caller.identity && this.flagsmith.getIdentityFlags) {
      const idFlags = await this.flagsmith.getIdentityFlags(caller.identity, caller.traits);
      const raw = idFlags?.getFeatureValue?.(companionFlag);
      const idNorm = normalizeFlagConfig(raw);
      if (idNorm) {
        const isQuarantine = typeof raw === "string" && raw.includes('"quarantine":true');
        if (!isQuarantine) {
          this.lastKnown.set(flag, { config: idNorm, fetchedAt: Date.now() });
        }
        return idNorm;
      }
      if (idFlags?.isFeatureEnabled && idFlags.isFeatureEnabled(companionFlag) === false) {
        return { mode: "off" };
      }
    }

    // 2. Otherwise use environment-level flags (never per-identity network fetches)
    if (this.flagsmith.getEnvironmentFlags) {
      const envFlags = await this.flagsmith.getEnvironmentFlags();
      const raw = envFlags?.getFeatureValue?.(companionFlag);
      let envNorm = normalizeFlagConfig(raw);
      if (!envNorm && envFlags?.isFeatureEnabled && envFlags.isFeatureEnabled(companionFlag) === false) {
        envNorm = { mode: "off" };
      }
      if (envNorm) {
        this.lastKnown.set(flag, { config: envNorm, fetchedAt: Date.now() });
      }
      return envNorm;
    }

    return null;
  }

  private refreshInBackground(flag: string): void {
    if (this.inflightRefresh.has(flag)) return;
    this.inflightRefresh.add(flag);
    void this.fetchFromFlagsmith(flag, {})
      .catch(() => null)
      .finally(() => {
        this.inflightRefresh.delete(flag);
      });
  }

  private async fetchWithTimeout(
    flag: string,
    caller: { identity?: string; traits?: Record<string, string | number | boolean> }
  ): Promise<ParachuteFlagConfig | null> {
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const fetchPromise = this.fetchFromFlagsmith(flag, caller);
      fetchPromise.catch(() => null);
      const timeoutPromise = new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), this.configTimeoutMs);
        timer.unref?.();
      });
      const resolved = await Promise.race([fetchPromise, timeoutPromise]);
      if (timer) clearTimeout(timer);
      return resolved;
    } catch {
      if (timer) clearTimeout(timer);
      return null;
    }
  }

  async resolveConfig(
    flag: string,
    caller: { identity?: string; traits?: Record<string, string | number | boolean> } = {}
  ): Promise<ParachuteFlagConfig> {
    const companion = toCompanionFlagName(flag);
    if (this.staticConfigs[flag]) {
      return this.staticConfigs[flag];
    }
    if (this.staticConfigs[companion]) {
      return this.staticConfigs[companion];
    }

    // Local evaluation evaluates per-identity overrides/segments in memory against the environment doc
    if (this.localEvaluation && caller.identity && this.flagsmith?.getIdentityFlags) {
      const localCfg = await this.fetchWithTimeout(flag, caller);
      if (localCfg) return localCfg;
      return this.lastKnown.get(flag)?.config ?? { mode: "off" };
    }

    const now = Date.now();
    const cached = this.lastKnown.get(flag);

    // Warm / stale-while-revalidate: never block requests once env cached config exists
    if (cached) {
      if (now - cached.fetchedAt >= this.cacheTtlMs && this.flagsmith) {
        this.refreshInBackground(flag);
      }
      return cached.config;
    }

    if (this.flagsmith) {
      const resolved = await this.fetchWithTimeout(flag, caller);
      if (resolved) return resolved;
    }

    return this.lastKnown.get(flag)?.config ?? { mode: "off" };
  }
}
