import pg from "pg";
import { extractCohortLabel } from "./evidence.js";
import {
  ErrorFingerprintStat,
  SegmentVariantStats,
  fingerprintError,
  getDefaultDetectorThresholds,
} from "./detectors.js";

const { Pool } = pg;

export interface VariantEventMetrics {
  exposed: number;
  errors: number;
  checkouts: number;
  views?: number;
}

export interface WindowMetrics {
  windowStart: Date;
  variant: string;
  exposed: number;
  errors: number;
}

export interface CohortBreakdown {
  guestErrors: number;
  authenticatedErrors: number;
  topErrorCode: string | null;
}

export interface BrakeEventData {
  control: VariantEventMetrics;
  treatment: VariantEventMetrics;
  checkoutViews: number;
  windows: WindowMetrics[];
  treatmentCohort?: CohortBreakdown;
  controlFingerprints?: ErrorFingerprintStat[];
  treatmentFingerprints?: ErrorFingerprintStat[];
  segmentStats?: SegmentVariantStats[];
  controlLatencies?: number[];
  treatmentLatencies?: number[];
  browserErrorUsers?: number;
}

let poolInstance: pg.Pool | null = null;

export function getEventsDbPool(): pg.Pool {
  if (!poolInstance) {
    const host = process.env.POSTGRES_HOST || "localhost";
    const port = parseInt(process.env.POSTGRES_PORT || "5432", 10);
    const database = process.env.POSTGRES_DB || "flagsmith";
    const user = process.env.POSTGRES_READONLY_USER || "nightwatch_readonly";
    const password = process.env.POSTGRES_READONLY_PASSWORD || "nightwatch_readonly_secure_pass";

    poolInstance = new Pool({
      host,
      port,
      database,
      user,
      password,
      max: 5,
      idleTimeoutMillis: 10000,
    });
  }
  return poolInstance;
}

export async function closeEventsDbPool(): Promise<void> {
  if (poolInstance) {
    await poolInstance.end();
    poolInstance = null;
  }
}

export interface EventNameConfig {
  guardrailEvents?: string[];
  successEvent?: string;
  viewEvent?: string;
  latencyEvent?: string;
  segmentTraits?: string[];
  excludedSegmentRules?: Array<{ trait: string; value: string }>;
}

/**
 * Shared SQL predicate that excludes all Nightwatch synthetic preflight identities & events.
 */
export function nonSyntheticSqlPredicate(alias = ""): string {
  const col = (name: string) => (alias ? `${alias}.${name}` : name);
  return `${col("identifier")} NOT LIKE 'nw-synth-%' AND COALESCE(CASE WHEN ${col("traits")} IS NOT NULL AND left(ltrim(${col("traits")}), 1) = '{' THEN ${col("traits")}::jsonb->>'nightwatch_synthetic' ELSE '' END, '') <> 'true'`;
}

function parseJsonRecord(raw: unknown): Record<string, unknown> {
  if (!raw) return {};
  if (typeof raw === "object" && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return {};
    }
  }
  return {};
}

/**
 * Fetch raw event aggregates, post-exposure conversions/errors, 30-second windows,
 * error fingerprints, segment stats, latency samples, and cohort breakdown directly from Postgres.
 */
export async function getBrakeEventsData(
  featureName: string,
  startedAt: Date,
  environmentKey: string,
  eventNames: EventNameConfig = {}
): Promise<BrakeEventData> {
  const pool = getEventsDbPool();
  const defaults = getDefaultDetectorThresholds();
  const guardrailEvents =
    eventNames.guardrailEvents && eventNames.guardrailEvents.length > 0
      ? eventNames.guardrailEvents
      : ["error"];
  const successEvent = eventNames.successEvent || "checkout";
  const viewEvent = eventNames.viewEvent || "checkout_view";
  const latencyEvent = eventNames.latencyEvent || defaults.latencyEvent || "latency_ms";
  const segmentTraits =
    eventNames.segmentTraits && eventNames.segmentTraits.length > 0
      ? eventNames.segmentTraits
      : defaults.segmentTraits;

  const nonSynth = nonSyntheticSqlPredicate();
  const nonSynthEv = nonSyntheticSqlPredicate("ev");

  // 1. Distinct exposed identities per variant (using earliest exposure timestamp per user)
  const exposuresQuery = `
    SELECT value as variant, COUNT(DISTINCT identifier)::int as count
    FROM experimentation_sdkexperimentationevent
    WHERE event = '$flag_exposure'
      AND feature_name = $1
      AND timestamp >= $2
      AND environment_key = $3
      AND ${nonSynth}
    GROUP BY value;
  `;
  const exposuresRes = await pool.query<{ variant: string; count: number }>(exposuresQuery, [
    featureName,
    startedAt,
    environmentKey,
  ]);

  // 2. Distinct error identities per variant (strictly post-exposure)
  const errorsQuery = `
    WITH exposures AS (
      SELECT identifier, value as variant, MIN(timestamp) as first_exposure_ts
      FROM experimentation_sdkexperimentationevent
      WHERE event = '$flag_exposure'
        AND feature_name = $1
        AND timestamp >= $2
        AND environment_key = $3
        AND ${nonSynth}
      GROUP BY identifier, value
    )
    SELECT e.variant, COUNT(DISTINCT ev.identifier)::int as count
    FROM exposures e
    JOIN experimentation_sdkexperimentationevent ev
      ON e.identifier = ev.identifier
    WHERE ev.event = ANY($4)
      AND ev.timestamp >= e.first_exposure_ts
      AND ev.environment_key = $3
      AND ${nonSynthEv}
    GROUP BY e.variant;
  `;
  const errorsRes = await pool.query<{ variant: string; count: number }>(errorsQuery, [
    featureName,
    startedAt,
    environmentKey,
    guardrailEvents,
  ]);

  // 3. Distinct checkout/success identities per variant (strictly post-exposure)
  const checkoutsQuery = `
    WITH exposures AS (
      SELECT identifier, value as variant, MIN(timestamp) as first_exposure_ts
      FROM experimentation_sdkexperimentationevent
      WHERE event = '$flag_exposure'
        AND feature_name = $1
        AND timestamp >= $2
        AND environment_key = $3
        AND ${nonSynth}
      GROUP BY identifier, value
    )
    SELECT e.variant, COUNT(DISTINCT ev.identifier)::int as count
    FROM exposures e
    JOIN experimentation_sdkexperimentationevent ev
      ON e.identifier = ev.identifier
    WHERE ev.event = $4
      AND ev.timestamp >= e.first_exposure_ts
      AND ev.environment_key = $3
      AND ${nonSynthEv}
    GROUP BY e.variant;
  `;
  const checkoutsRes = await pool.query<{ variant: string; count: number }>(checkoutsQuery, [
    featureName,
    startedAt,
    environmentKey,
    successEvent,
  ]);

  // 4. Distinct view identities (across all visitors)
  const checkoutViewsQuery = `
    SELECT COUNT(DISTINCT identifier)::int as count
    FROM experimentation_sdkexperimentationevent
    WHERE event = $3
      AND timestamp >= $1
      AND environment_key = $2
      AND ${nonSynth};
  `;
  const checkoutViewsRes = await pool.query<{ count: number }>(checkoutViewsQuery, [
    startedAt,
    environmentKey,
    viewEvent,
  ]);

  // 5. Grouped 30-second windows for both variants (for Not Your Fault check)
  const windowsQuery = `
    WITH window_exposures AS (
      SELECT
        to_timestamp(floor(extract(epoch from timestamp) / 30) * 30) as window_start,
        value as variant,
        identifier
      FROM experimentation_sdkexperimentationevent
      WHERE event = '$flag_exposure'
        AND feature_name = $1
        AND timestamp >= $2
        AND environment_key = $3
        AND ${nonSynth}
    ),
    window_errors AS (
      SELECT
        to_timestamp(floor(extract(epoch from timestamp) / 30) * 30) as window_start,
        identifier
      FROM experimentation_sdkexperimentationevent
      WHERE event = ANY($4)
        AND timestamp >= $2
        AND environment_key = $3
        AND ${nonSynth}
    )
    SELECT
      we.window_start,
      we.variant,
      COUNT(DISTINCT we.identifier)::int as exposed_count,
      COUNT(DISTINCT err.identifier)::int as error_count
    FROM window_exposures we
    LEFT JOIN window_errors err
      ON we.identifier = err.identifier AND we.window_start = err.window_start
    GROUP BY we.window_start, we.variant
    ORDER BY we.window_start DESC;
  `;
  const windowsRes = await pool.query<{
    window_start: Date;
    variant: string;
    exposed_count: number;
    error_count: number;
  }>(windowsQuery, [featureName, startedAt, environmentKey, guardrailEvents]);

  // 6. Treatment cohort breakdown (from traits -> metadata -> identifier) for forensics
  const cohortQuery = `
    WITH trt_exposures AS (
      SELECT identifier, MIN(timestamp) as first_exposure_ts
      FROM experimentation_sdkexperimentationevent
      WHERE event = '$flag_exposure'
        AND feature_name = $1
        AND value = 'treatment'
        AND timestamp >= $2
        AND environment_key = $3
        AND ${nonSynth}
      GROUP BY identifier
    )
    SELECT DISTINCT ON (ev.identifier) ev.identifier, ev.traits, ev.metadata
    FROM trt_exposures e
    JOIN experimentation_sdkexperimentationevent ev
      ON e.identifier = ev.identifier
    WHERE ev.event = ANY($4)
      AND ev.timestamp >= e.first_exposure_ts
      AND ev.environment_key = $3
      AND ${nonSynthEv}
    ORDER BY ev.identifier, ev.timestamp ASC;
  `;
  const cohortRes = await pool.query<{ identifier: string; traits: any; metadata: any }>(cohortQuery, [
    featureName,
    startedAt,
    environmentKey,
    guardrailEvents,
  ]);

  // 7. Distinct exposed users + traits for per-segment scan
  const exposedUsersQuery = `
    SELECT DISTINCT ON (identifier) identifier, value as variant, traits
    FROM experimentation_sdkexperimentationevent
    WHERE event = '$flag_exposure'
      AND feature_name = $1
      AND timestamp >= $2
      AND environment_key = $3
      AND ${nonSynth}
    ORDER BY identifier, timestamp DESC;
  `;
  const exposedUsersRes = await pool.query<{ identifier: string; variant: string; traits: any }>(
    exposedUsersQuery,
    [featureName, startedAt, environmentKey]
  );

  // 8. Post-exposure error details (for fingerprinting, browser errors, and per-segment errors)
  const errorDetailsQuery = `
    WITH exposures AS (
      SELECT identifier, value as variant, MIN(timestamp) as first_exposure_ts
      FROM experimentation_sdkexperimentationevent
      WHERE event = '$flag_exposure'
        AND feature_name = $1
        AND timestamp >= $2
        AND environment_key = $3
        AND ${nonSynth}
      GROUP BY identifier, value
    )
    SELECT e.variant, ev.identifier, ev.traits, ev.metadata
    FROM exposures e
    JOIN experimentation_sdkexperimentationevent ev
      ON e.identifier = ev.identifier
    WHERE ev.event = ANY($4)
      AND ev.timestamp >= e.first_exposure_ts
      AND ev.environment_key = $3
      AND ${nonSynthEv};
  `;
  const errorDetailsRes = await pool.query<{
    variant: string;
    identifier: string;
    traits: any;
    metadata: any;
  }>(errorDetailsQuery, [featureName, startedAt, environmentKey, guardrailEvents]);

  // 9. Post-exposure per-variant checkout views (for completion drop-off rate per version)
  const variantViewsQuery = `
    WITH exposures AS (
      SELECT identifier, value as variant, MIN(timestamp) as first_exposure_ts
      FROM experimentation_sdkexperimentationevent
      WHERE event = '$flag_exposure'
        AND feature_name = $1
        AND timestamp >= $2
        AND environment_key = $3
        AND ${nonSynth}
      GROUP BY identifier, value
    )
    SELECT e.variant, COUNT(DISTINCT ev.identifier)::int as count
    FROM exposures e
    JOIN experimentation_sdkexperimentationevent ev
      ON e.identifier = ev.identifier
    WHERE ev.event = $4
      AND ev.timestamp >= e.first_exposure_ts
      AND ev.environment_key = $3
      AND ${nonSynthEv}
    GROUP BY e.variant;
  `;
  const variantViewsRes = await pool.query<{ variant: string; count: number }>(
    variantViewsQuery,
    [featureName, startedAt, environmentKey, viewEvent]
  );

  // 10. Post-exposure latency_ms numeric samples per variant
  const latencyQuery = `
    WITH exposures AS (
      SELECT identifier, value as variant, MIN(timestamp) as first_exposure_ts
      FROM experimentation_sdkexperimentationevent
      WHERE event = '$flag_exposure'
        AND feature_name = $1
        AND timestamp >= $2
        AND environment_key = $3
        AND ${nonSynth}
      GROUP BY identifier, value
    )
    SELECT e.variant, ev.value::numeric as latency_ms
    FROM exposures e
    JOIN experimentation_sdkexperimentationevent ev
      ON e.identifier = ev.identifier
    WHERE ev.event = $4
      AND ev.timestamp >= e.first_exposure_ts
      AND ev.environment_key = $3
      AND ${nonSynthEv}
      AND ev.value ~ '^[0-9]+(\\.[0-9]+)?$'
    LIMIT 5000;
  `;
  const latencyRes = await pool.query<{ variant: string; latency_ms: string }>(latencyQuery, [
    featureName,
    startedAt,
    environmentKey,
    latencyEvent,
  ]);

  const controlExposed = exposuresRes.rows.find((r) => r.variant === "control")?.count ?? 0;
  const treatmentExposed = exposuresRes.rows.find((r) => r.variant === "treatment")?.count ?? 0;

  const controlErrors = errorsRes.rows.find((r) => r.variant === "control")?.count ?? 0;
  const treatmentErrors = errorsRes.rows.find((r) => r.variant === "treatment")?.count ?? 0;

  const controlCheckouts = checkoutsRes.rows.find((r) => r.variant === "control")?.count ?? 0;
  const treatmentCheckouts = checkoutsRes.rows.find((r) => r.variant === "treatment")?.count ?? 0;

  const controlViews = variantViewsRes.rows.find((r) => r.variant === "control")?.count ?? 0;
  const treatmentViews = variantViewsRes.rows.find((r) => r.variant === "treatment")?.count ?? 0;

  const checkoutViews = checkoutViewsRes.rows[0]?.count ?? 0;

  const windows: WindowMetrics[] = windowsRes.rows.map((r) => ({
    windowStart: new Date(r.window_start),
    variant: r.variant,
    exposed: r.exposed_count,
    errors: r.error_count,
  }));

  let guestErrors = 0;
  let authenticatedErrors = 0;
  for (const row of cohortRes.rows) {
    const label = extractCohortLabel({
      identifier: row.identifier,
      timestamp: "",
      traits: row.traits,
      metadata: row.metadata,
    });
    if (label === "guest users") guestErrors++;
    else authenticatedErrors++;
  }

  // Build user trait index from exposures + errors (errors can enrich user traits if omitted on exposure)
  const userInfo = new Map<string, { variant: string; traits: Record<string, unknown> }>();
  for (const row of exposedUsersRes.rows) {
    userInfo.set(row.identifier, {
      variant: row.variant,
      traits: parseJsonRecord(row.traits),
    });
  }

  // Error fingerprints + browser error tracking
  const excludedSegs = eventNames.excludedSegmentRules ?? [];
  const matchesExcludedSeg = (traits: Record<string, unknown>): boolean =>
    excludedSegs.some(
      (rule) => String(traits[rule.trait] ?? "").trim() === String(rule.value).trim()
    );
  const excludedUserIds = new Set<string>();
  if (excludedSegs.length > 0) {
    for (const row of errorDetailsRes.rows) {
      const merged = {
        ...(userInfo.get(row.identifier)?.traits ?? {}),
        ...parseJsonRecord(row.traits),
      };
      if (matchesExcludedSeg(merged)) {
        excludedUserIds.add(row.identifier);
      }
    }
    for (const [id, info] of userInfo.entries()) {
      if (matchesExcludedSeg(info.traits)) {
        excludedUserIds.add(id);
      }
    }
  }

  const ctrlFpMap = new Map<string, { message: string; topFrame: string; users: Set<string>; count: number; browserUsers: Set<string> }>();
  const trtFpMap = new Map<string, { message: string; topFrame: string; users: Set<string>; count: number; browserUsers: Set<string> }>();
  const browserErrUsers = new Set<string>();
  const errorTraitsByUser = new Map<string, Record<string, unknown>>();
  const activeCtrlErrUsers = new Set<string>();
  const activeTrtErrUsers = new Set<string>();

  for (const row of errorDetailsRes.rows) {
    const meta = parseJsonRecord(row.metadata);
    const errTraits = parseJsonRecord(row.traits);
    if (Object.keys(errTraits).length > 0) {
      errorTraitsByUser.set(row.identifier, errTraits);
      const u = userInfo.get(row.identifier);
      if (u) {
        u.traits = { ...u.traits, ...errTraits };
      }
    }
    if (excludedUserIds.has(row.identifier)) {
      continue;
    }
    if (row.variant === "control") activeCtrlErrUsers.add(row.identifier);
    else if (row.variant === "treatment") activeTrtErrUsers.add(row.identifier);
    const isBrowser =
      String(meta.source || errTraits.source || "").toLowerCase() === "browser";
    if (row.variant === "treatment" && isBrowser) {
      browserErrUsers.add(row.identifier);
    }

    const { fingerprint, message, topFrame } = fingerprintError(
      String(meta.message || meta.code || "Unknown error"),
      String(meta.stack || meta.location || "")
    );
    const targetMap = row.variant === "control" ? ctrlFpMap : trtFpMap;
    const entry = targetMap.get(fingerprint) ?? {
      message,
      topFrame,
      users: new Set<string>(),
      count: 0,
      browserUsers: new Set<string>(),
    };
    entry.users.add(row.identifier);
    entry.count++;
    if (isBrowser) entry.browserUsers.add(row.identifier);
    targetMap.set(fingerprint, entry);
  }

  const effectiveControlErrors =
    excludedSegs.length > 0 ? activeCtrlErrUsers.size : controlErrors;
  const effectiveTreatmentErrors =
    excludedSegs.length > 0 ? activeTrtErrUsers.size : treatmentErrors;

  const toFpStats = (
    m: Map<string, { message: string; topFrame: string; users: Set<string>; count: number; browserUsers: Set<string> }>
  ): ErrorFingerprintStat[] =>
    Array.from(m.entries()).map(([fingerprint, entry]) => ({
      fingerprint,
      message: entry.message,
      topFrame: entry.topFrame,
      distinctUsers: entry.users.size,
      count: entry.count,
      browserUsers: entry.browserUsers.size,
    }));

  // Build per-segment variant stats across configured traits (excluding already rolled-back segments)
  const segMap = new Map<
    string,
    {
      trait: string;
      value: string;
      ctrlUsers: Set<string>;
      trtUsers: Set<string>;
      ctrlErrUsers: Set<string>;
      trtErrUsers: Set<string>;
    }
  >();

  for (const [id, info] of userInfo.entries()) {
    if (excludedUserIds.has(id)) continue;
    for (const trait of segmentTraits) {
      const rawVal = info.traits[trait];
      if (rawVal === undefined || rawVal === null || String(rawVal).trim() === "") continue;
      const val = String(rawVal).trim();
      if (excludedSegs.some((r) => r.trait === trait && String(r.value) === val)) continue;
      const key = `${trait}::${val}`;
      const bucket = segMap.get(key) ?? {
        trait,
        value: val,
        ctrlUsers: new Set<string>(),
        trtUsers: new Set<string>(),
        ctrlErrUsers: new Set<string>(),
        trtErrUsers: new Set<string>(),
      };
      if (info.variant === "control") bucket.ctrlUsers.add(id);
      else if (info.variant === "treatment") bucket.trtUsers.add(id);
      segMap.set(key, bucket);
    }
  }

  for (const row of errorDetailsRes.rows) {
    if (excludedUserIds.has(row.identifier)) continue;
    const traits = userInfo.get(row.identifier)?.traits ?? errorTraitsByUser.get(row.identifier) ?? {};
    for (const trait of segmentTraits) {
      const rawVal = traits[trait];
      if (rawVal === undefined || rawVal === null || String(rawVal).trim() === "") continue;
      const val = String(rawVal).trim();
      if (excludedSegs.some((r) => r.trait === trait && String(r.value) === val)) continue;
      const key = `${trait}::${val}`;
      const bucket = segMap.get(key);
      if (!bucket) continue;
      if (row.variant === "control") bucket.ctrlErrUsers.add(row.identifier);
      else if (row.variant === "treatment") bucket.trtErrUsers.add(row.identifier);
    }
  }

  const segmentStats: SegmentVariantStats[] = Array.from(segMap.values()).map((b) => ({
    trait: b.trait,
    value: b.value,
    control: { exposed: b.ctrlUsers.size, errors: b.ctrlErrUsers.size },
    treatment: { exposed: b.trtUsers.size, errors: b.trtErrUsers.size },
  }));

  const controlLatencies: number[] = [];
  const treatmentLatencies: number[] = [];
  for (const r of latencyRes.rows) {
    const val = Number(r.latency_ms);
    if (!Number.isFinite(val)) continue;
    if (r.variant === "control") controlLatencies.push(val);
    else if (r.variant === "treatment") treatmentLatencies.push(val);
  }

  return {
    control: {
      exposed: controlExposed,
      errors: effectiveControlErrors,
      checkouts: controlCheckouts,
      views: controlViews,
    },
    treatment: {
      exposed: treatmentExposed,
      errors: effectiveTreatmentErrors,
      checkouts: treatmentCheckouts,
      views: treatmentViews,
    },
    checkoutViews,
    windows,
    treatmentCohort: {
      guestErrors,
      authenticatedErrors,
      topErrorCode: null,
    },
    controlFingerprints: toFpStats(ctrlFpMap),
    treatmentFingerprints: toFpStats(trtFpMap),
    segmentStats,
    controlLatencies,
    treatmentLatencies,
    browserErrorUsers: browserErrUsers.size,
  };
}

export interface KillErrorEventRow {
  identifier: string;
  timestamp: string;
  traits: Record<string, unknown> | null;
  metadata: Record<string, unknown>;
}

/**
 * Fetch all post-exposure treatment error rows (traits + metadata) for deterministic post-kill Evidence grouping.
 */
export async function getKillErrorRows(
  featureName: string,
  startedAt: Date,
  environmentKey: string,
  limit = 500,
  guardrailEvents: string[] = ["error"]
): Promise<KillErrorEventRow[]> {
  const pool = getEventsDbPool();
  const eventsList = guardrailEvents.length > 0 ? guardrailEvents : ["error"];
  const nonSynth = nonSyntheticSqlPredicate();
  const nonSynthEv = nonSyntheticSqlPredicate("ev");
  const query = `
    WITH trt_exposures AS (
      SELECT identifier, MIN(timestamp) as first_exposure_ts
      FROM experimentation_sdkexperimentationevent
      WHERE event = '$flag_exposure'
        AND feature_name = $1
        AND value = 'treatment'
        AND timestamp >= $2
        AND environment_key = $3
        AND ${nonSynth}
      GROUP BY identifier
    )
    SELECT ev.identifier, ev.timestamp, ev.traits, ev.metadata
    FROM trt_exposures e
    JOIN experimentation_sdkexperimentationevent ev
      ON e.identifier = ev.identifier
    WHERE ev.event = ANY($5)
      AND ev.timestamp >= e.first_exposure_ts
      AND ev.environment_key = $3
      AND ${nonSynthEv}
    ORDER BY ev.timestamp ASC
    LIMIT $4;
  `;

  const res = await pool.query<{
    identifier: string;
    timestamp: Date;
    traits: any;
    metadata: any;
  }>(query, [featureName, startedAt, environmentKey, limit, eventsList]);

  return res.rows.map((r) => {
    const traits =
      typeof r.traits === "string"
        ? JSON.parse(r.traits)
        : r.traits && typeof r.traits === "object"
          ? r.traits
          : null;
    const metadata =
      typeof r.metadata === "string" ? JSON.parse(r.metadata) : r.metadata || {};
    return {
      identifier: String(r.identifier || ""),
      timestamp: new Date(r.timestamp).toISOString(),
      traits,
      metadata,
    };
  });
}

export interface AffectedUserRow {
  maskedId: string;
  sawNewVersionAt: string;
  hitError: boolean;
  errorAt?: string;
  errorMessage?: string;
  platform?: string;
  userType?: string;
  country?: string;
  segments: Record<string, string>;
}

export interface AffectedSegmentGroup {
  trait: string;
  value: string;
  label: string;
  exposedCount: number;
  errorCount: number;
}

export interface AffectedUsersReport {
  featureName: string;
  totalNewVersionUsers: number;
  totalErrorUsers: number;
  bySegment: AffectedSegmentGroup[];
  users: AffectedUserRow[];
}

export function maskUserId(identifier: string): string {
  const id = String(identifier || "").trim();
  if (!id) return "";
  if (id.length <= 4) {
    return `${"*".repeat(Math.max(1, id.length - 1))}${id.slice(-1)}`;
  }
  if (id.length <= 8) {
    return `${id.slice(0, 2)}***${id.slice(-2)}`;
  }
  return `${id.slice(0, 4)}***${id.slice(-3)}`;
}

function csvEscapeCell(raw: string): string {
  const s = String(raw ?? "");
  if (/[,"\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function formatAffectedUsersCsv(report: AffectedUsersReport): string {
  const header = [
    "masked_user_id",
    "saw_new_version_at",
    "hit_error",
    "error_at",
    "error_message",
    "platform",
    "user_type",
    "country",
  ].join(",");

  const lines = report.users.map((u) =>
    [
      u.maskedId,
      u.sawNewVersionAt,
      u.hitError ? "true" : "false",
      u.errorAt || "",
      u.errorMessage || "",
      u.platform || "",
      u.userType || "",
      u.country || "",
    ]
      .map(csvEscapeCell)
      .join(",")
  );

  return [header, ...lines].join("\n");
}

/**
 * Query Postgres for users who saw the new version and users who hit a post-exposure error,
 * partially masked and grouped by segment for the dashboard & support CSV export.
 */
export async function getAffectedUsersReport(
  featureName: string,
  startedAt: Date,
  environmentKey: string,
  eventNames: Pick<EventNameConfig, "guardrailEvents" | "segmentTraits"> = {}
): Promise<AffectedUsersReport> {
  const pool = getEventsDbPool();
  const defaults = getDefaultDetectorThresholds();
  const guardrailEvents =
    eventNames.guardrailEvents && eventNames.guardrailEvents.length > 0
      ? eventNames.guardrailEvents
      : ["error"];
  const segmentTraits =
    eventNames.segmentTraits && eventNames.segmentTraits.length > 0
      ? eventNames.segmentTraits
      : defaults.segmentTraits;
  const nonSynth = nonSyntheticSqlPredicate();
  const nonSynthEv = nonSyntheticSqlPredicate("ev");

  const exposedRes = await pool.query<{
    identifier: string;
    first_exposure_ts: Date;
    traits: any;
  }>(
    `
      SELECT identifier, MIN(timestamp) as first_exposure_ts, MAX(traits) as traits
      FROM experimentation_sdkexperimentationevent
      WHERE event = '$flag_exposure'
        AND feature_name = $1
        AND timestamp >= $2
        AND environment_key = $3
        AND value = 'treatment'
        AND ${nonSynth}
      GROUP BY identifier
      ORDER BY MIN(timestamp) DESC;
    `,
    [featureName, startedAt, environmentKey]
  );

  const errRes = await pool.query<{
    identifier: string;
    error_ts: Date;
    traits: any;
    metadata: any;
  }>(
    `
      WITH trt_exposures AS (
        SELECT identifier, MIN(timestamp) as first_exposure_ts
        FROM experimentation_sdkexperimentationevent
        WHERE event = '$flag_exposure'
          AND feature_name = $1
          AND timestamp >= $2
          AND environment_key = $3
          AND value = 'treatment'
          AND ${nonSynth}
        GROUP BY identifier
      )
      SELECT DISTINCT ON (ev.identifier)
        ev.identifier,
        ev.timestamp as error_ts,
        ev.traits,
        ev.metadata
      FROM trt_exposures e
      JOIN experimentation_sdkexperimentationevent ev
        ON e.identifier = ev.identifier
      WHERE ev.event = ANY($4)
        AND ev.timestamp >= e.first_exposure_ts
        AND ev.environment_key = $3
        AND ${nonSynthEv}
      ORDER BY ev.identifier, ev.timestamp ASC;
    `,
    [featureName, startedAt, environmentKey, guardrailEvents]
  );

  const errByUser = new Map<
    string,
    { errorAt: string; errorMessage: string; traits: Record<string, unknown> }
  >();
  for (const row of errRes.rows) {
    const meta = parseJsonRecord(row.metadata);
    const errTraits = parseJsonRecord(row.traits);
    const msg = String(meta.message || meta.code || "Error recorded").trim();
    errByUser.set(row.identifier, {
      errorAt: new Date(row.error_ts).toISOString(),
      errorMessage: msg,
      traits: errTraits,
    });
  }

  const segMap = new Map<string, AffectedSegmentGroup>();
  const users: AffectedUserRow[] = [];

  for (const row of exposedRes.rows) {
    const baseTraits = parseJsonRecord(row.traits);
    const errInfo = errByUser.get(row.identifier);
    const mergedTraits = { ...baseTraits, ...(errInfo?.traits || {}) };
    const segments: Record<string, string> = {};

    for (const trait of segmentTraits) {
      const val = mergedTraits[trait];
      if (val === undefined || val === null || String(val).trim() === "") continue;
      const valStr = String(val).trim();
      segments[trait] = valStr;
      const key = `${trait}::${valStr}`;
      const grp = segMap.get(key) ?? {
        trait,
        value: valStr,
        label: `${trait}=${valStr}`,
        exposedCount: 0,
        errorCount: 0,
      };
      grp.exposedCount++;
      if (errInfo) grp.errorCount++;
      segMap.set(key, grp);
    }

    users.push({
      maskedId: maskUserId(row.identifier),
      sawNewVersionAt: new Date(row.first_exposure_ts).toISOString(),
      hitError: Boolean(errInfo),
      ...(errInfo ? { errorAt: errInfo.errorAt, errorMessage: errInfo.errorMessage } : {}),
      ...(mergedTraits.platform ? { platform: String(mergedTraits.platform) } : {}),
      ...(mergedTraits.user_type ? { userType: String(mergedTraits.user_type) } : {}),
      ...(mergedTraits.country ? { country: String(mergedTraits.country) } : {}),
      segments,
    });
  }

  users.sort((a, b) => Number(b.hitError) - Number(a.hitError));

  const bySegment = Array.from(segMap.values()).sort(
    (a, b) => b.errorCount - a.errorCount || b.exposedCount - a.exposedCount
  );

  return {
    featureName,
    totalNewVersionUsers: exposedRes.rows.length,
    totalErrorUsers: errRes.rows.length,
    bySegment,
    users,
  };
}

/**
 * Discover distinct real user cohorts from the last N days (default 7d) of non-synthetic SDK events.
 */
export async function discoverCohortsFromEvents(
  environmentKey: string,
  traits: string[] = ["user_type", "platform"],
  lookbackDays = 7
): Promise<Array<{ trait: string; value: string }>> {
  const pool = getEventsDbPool();
  const since = new Date(Date.now() - lookbackDays * 24 * 60 * 60 * 1000);
  const nonSynth = nonSyntheticSqlPredicate();
  const wantedTraits = new Set(traits.map((t) => t.trim()).filter(Boolean));
  if (wantedTraits.size === 0) return [];

  const res = await pool.query<{ traits: any }>(
    `
      SELECT DISTINCT traits
      FROM experimentation_sdkexperimentationevent
      WHERE environment_key = $1
        AND timestamp >= $2
        AND traits IS NOT NULL
        AND ${nonSynth}
      LIMIT 2000;
    `,
    [environmentKey, since]
  );

  const seen = new Set<string>();
  const discovered: Array<{ trait: string; value: string }> = [];
  for (const row of res.rows) {
    const rec = parseJsonRecord(row.traits);
    if (String(rec.nightwatch_synthetic || "") === "true") continue;
    for (const trait of wantedTraits) {
      const val = rec[trait];
      if (val === undefined || val === null) continue;
      const valStr = String(val).trim();
      if (!valStr) continue;
      const key = `${trait}::${valStr}`;
      if (!seen.has(key)) {
        seen.add(key);
        discovered.push({ trait, value: valStr });
      }
    }
  }

  return discovered.sort((a, b) => a.trait.localeCompare(b.trait) || a.value.localeCompare(b.value));
}

/**
 * Fetch guardrail error rows emitted exclusively by synthetic preflight identities during the run.
 */
export async function getPreflightSyntheticErrorRows(
  identifiers: string[],
  since: Date,
  environmentKey: string,
  guardrailEvents: string[] = ["error"]
): Promise<KillErrorEventRow[]> {
  if (identifiers.length === 0) return [];
  const pool = getEventsDbPool();
  const eventsList = guardrailEvents.length > 0 ? guardrailEvents : ["error"];
  const res = await pool.query<{
    identifier: string;
    timestamp: Date;
    traits: any;
    metadata: any;
  }>(
    `
      SELECT identifier, timestamp, traits, metadata
      FROM experimentation_sdkexperimentationevent
      WHERE environment_key = $1
        AND identifier = ANY($2)
        AND timestamp >= $3
        AND event = ANY($4)
      ORDER BY timestamp ASC
      LIMIT 500;
    `,
    [environmentKey, identifiers, since, eventsList]
  );

  return res.rows.map((r) => ({
    identifier: String(r.identifier || ""),
    timestamp: new Date(r.timestamp).toISOString(),
    traits: parseJsonRecord(r.traits),
    metadata: parseJsonRecord(r.metadata),
  }));
}
