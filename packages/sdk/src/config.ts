import type { FlagsmithLike, ParachuteFlagConfig, ParachuteMode, SideEffectsMode } from "./types.js";

const VALID_MODES = new Set<ParachuteMode>(["off", "shadow", "live", "released"]);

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
  quarantineApiUrl?: string;
}

/**
 * Resolves flag release configs from Flagsmith remote config / static overrides.
 * Never blocks requests on slow network calls: uses local-env / stale-while-revalidate
 * caching and a hard remote timeout (default 50 ms) falling back to last-known or 'off' (G4).
 */
export class FlagConfigStore {
  private readonly lastKnown = new Map<string, { config: ParachuteFlagConfig; fetchedAt: number }>();
  private readonly identityKnown = new Map<string, { config: ParachuteFlagConfig; fetchedAt: number }>();
  private readonly inflightRefresh = new Set<string>();
  private readonly staticConfigs: Record<string, ParachuteFlagConfig>;
  private readonly flagsmith?: FlagsmithLike;
  private readonly cacheTtlMs: number;
  private readonly configTimeoutMs: number;

  constructor(opts: ConfigStoreOptions = {}) {
    this.staticConfigs = { ...(opts.staticConfigs ?? {}) };
    this.flagsmith = opts.flagsmith;
    this.cacheTtlMs = opts.cacheTtlMs ?? 2000;
    this.configTimeoutMs = opts.configTimeoutMs ?? 50;
  }

  setStaticConfig(flag: string, cfg: ParachuteFlagConfig): void {
    this.staticConfigs[flag] = cfg;
    this.lastKnown.set(flag, { config: cfg, fetchedAt: Date.now() });
  }

  getLastKnown(flag: string): ParachuteFlagConfig | undefined {
    return this.lastKnown.get(flag)?.config;
  }

  private async fetchFromFlagsmith(
    flag: string,
    caller: { identity?: string; traits?: Record<string, string | number | boolean> }
  ): Promise<ParachuteFlagConfig | null> {
    if (!this.flagsmith) return null;

    // Prefer local-evaluation environment document first (zero remote RTT when enabled)
    let envNorm: ParachuteFlagConfig | null = null;
    if (this.flagsmith.getEnvironmentFlags) {
      const envFlags = await this.flagsmith.getEnvironmentFlags();
      const raw = envFlags?.getFeatureValue?.(flag);
      envNorm = normalizeFlagConfig(raw);
      if (!envNorm && envFlags?.isFeatureEnabled && envFlags.isFeatureEnabled(flag) === false) {
        envNorm = { mode: "off" };
      }
      if (envNorm) {
        this.lastKnown.set(flag, { config: envNorm, fetchedAt: Date.now() });
      }
    }

    // Also check identity override (e.g., quarantine) if provided
    if (caller.identity && this.flagsmith.getIdentityFlags) {
      const idFlags = await this.flagsmith.getIdentityFlags(caller.identity, caller.traits);
      const raw = idFlags?.getFeatureValue?.(flag);
      const idNorm = normalizeFlagConfig(raw);
      if (idNorm) {
        const isQuarantine = typeof raw === "string" && raw.includes('"quarantine":true');
        this.identityKnown.set(`${flag}:${caller.identity}`, { config: idNorm, fetchedAt: Date.now() });
        if (!isQuarantine && !envNorm) {
          this.lastKnown.set(flag, { config: idNorm, fetchedAt: Date.now() });
        }
        return idNorm;
      }
      if (idFlags?.isFeatureEnabled && idFlags.isFeatureEnabled(flag) === false) {
        const offCfg: ParachuteFlagConfig = { mode: "off" };
        this.identityKnown.set(`${flag}:${caller.identity}`, { config: offCfg, fetchedAt: Date.now() });
        return offCfg;
      }
    }

    return envNorm;
  }

  private refreshInBackground(
    flag: string,
    caller: { identity?: string; traits?: Record<string, string | number | boolean> }
  ): void {
    const refreshKey = caller.identity ? `${flag}:${caller.identity}` : flag;
    if (this.inflightRefresh.has(refreshKey)) return;
    this.inflightRefresh.add(refreshKey);
    void this.fetchFromFlagsmith(flag, caller)
      .catch(() => null)
      .finally(() => {
        this.inflightRefresh.delete(refreshKey);
      });
  }

  async resolveConfig(
    flag: string,
    caller: { identity?: string; traits?: Record<string, string | number | boolean> } = {}
  ): Promise<ParachuteFlagConfig> {
    if (this.staticConfigs[flag]) {
      return this.staticConfigs[flag];
    }

    const now = Date.now();
    const idCacheKey = caller.identity ? `${flag}:${caller.identity}` : null;
    const idCached = idCacheKey ? this.identityKnown.get(idCacheKey) : undefined;
    const cached = idCached ?? this.lastKnown.get(flag);

    // Warm / stale-while-revalidate: never block requests once cached config exists
    if (cached) {
      if (now - cached.fetchedAt >= this.cacheTtlMs && this.flagsmith) {
        this.refreshInBackground(flag, caller);
      }
      return cached.config;
    }

    if (this.flagsmith) {
      let timer: ReturnType<typeof setTimeout> | null = null;
      try {
        const fetchPromise = this.fetchFromFlagsmith(flag, caller);
        // Prevent late unhandled rejection if timeout fires first
        fetchPromise.catch(() => null);
        const timeoutPromise = new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), this.configTimeoutMs);
          timer.unref?.();
        });
        const resolved = await Promise.race([fetchPromise, timeoutPromise]);
        if (timer) clearTimeout(timer);
        if (resolved) return resolved;
      } catch {
        if (timer) clearTimeout(timer);
      }
    }

    return this.lastKnown.get(flag)?.config ?? { mode: "off" };
  }
}
