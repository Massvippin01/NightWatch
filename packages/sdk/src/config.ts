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
 * Shadow is refused when sideEffects === "yes".
 */
export function validateReleaseConfig(
  flag: string,
  opts: { sideEffects: SideEffectsMode },
  config?: Partial<ParachuteFlagConfig> | null
): void {
  if (config?.mode === "shadow" && opts.sideEffects === "yes") {
    throw new ParachuteConfigError(
      `Parachute refused shadow mode for flag '${flag}': sideEffects is 'yes' (shadow mode is allowed only for sideEffects: 'none').`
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
  quarantineApiUrl?: string;
}

/**
 * Resolves flag release configs from Flagsmith remote config / static overrides,
 * caching last-known-good config per flag and defaulting unknown/unreachable to 'off' (G4).
 */
export class FlagConfigStore {
  private readonly lastKnown = new Map<string, { config: ParachuteFlagConfig; fetchedAt: number }>();
  private readonly staticConfigs: Record<string, ParachuteFlagConfig>;
  private readonly flagsmith?: FlagsmithLike;
  private readonly cacheTtlMs: number;

  constructor(opts: ConfigStoreOptions = {}) {
    this.staticConfigs = { ...(opts.staticConfigs ?? {}) };
    this.flagsmith = opts.flagsmith;
    this.cacheTtlMs = opts.cacheTtlMs ?? 2000;
  }

  setStaticConfig(flag: string, cfg: ParachuteFlagConfig): void {
    this.staticConfigs[flag] = cfg;
    this.lastKnown.set(flag, { config: cfg, fetchedAt: Date.now() });
  }

  getLastKnown(flag: string): ParachuteFlagConfig | undefined {
    return this.lastKnown.get(flag)?.config;
  }

  async resolveConfig(
    flag: string,
    caller: { identity?: string; traits?: Record<string, string | number | boolean> } = {}
  ): Promise<ParachuteFlagConfig> {
    if (this.staticConfigs[flag]) {
      return this.staticConfigs[flag];
    }

    const cached = this.lastKnown.get(flag);
    const now = Date.now();
    if (cached && now - cached.fetchedAt < this.cacheTtlMs && !this.flagsmith?.getIdentityFlags) {
      return cached.config;
    }

    if (this.flagsmith) {
      try {
        // Identity-specific check supports quarantine overrides cleanly
        if (caller.identity && this.flagsmith.getIdentityFlags) {
          const flags = await this.flagsmith.getIdentityFlags(caller.identity, caller.traits);
          const raw = flags?.getFeatureValue?.(flag);
          const norm = normalizeFlagConfig(raw);
          if (norm) {
            if (!raw || typeof raw !== "string" || !raw.includes('"quarantine":true')) {
              this.lastKnown.set(flag, { config: norm, fetchedAt: now });
            }
            return norm;
          }
          if (flags?.isFeatureEnabled && flags.isFeatureEnabled(flag) === false) {
            return { mode: "off" };
          }
        }

        if (this.flagsmith.getEnvironmentFlags) {
          const envFlags = await this.flagsmith.getEnvironmentFlags();
          const raw = envFlags?.getFeatureValue?.(flag);
          const norm = normalizeFlagConfig(raw);
          if (norm) {
            this.lastKnown.set(flag, { config: norm, fetchedAt: now });
            return norm;
          }
          if (envFlags?.isFeatureEnabled && envFlags.isFeatureEnabled(flag) === false) {
            const offCfg: ParachuteFlagConfig = { mode: "off" };
            this.lastKnown.set(flag, { config: offCfg, fetchedAt: now });
            return offCfg;
          }
        }
      } catch {
        // Fall through cleanly to last-known config or safe 'off' (G4)
      }
    }

    if (cached) return cached.config;
    return { mode: "off" };
  }
}
