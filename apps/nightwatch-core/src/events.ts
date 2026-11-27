import pg from "pg";
import { extractCohortLabel } from "./evidence.js";

const { Pool } = pg;

export interface VariantEventMetrics {
  exposed: number;
  errors: number;
  checkouts: number;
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
}

/**
 * Fetch raw event aggregates, post-exposure conversions/errors, 30-second windows,
 * and treatment cohort breakdown directly from Postgres using read-only credentials.
 */
export async function getBrakeEventsData(
  featureName: string,
  startedAt: Date,
  environmentKey: string,
  eventNames: EventNameConfig = {}
): Promise<BrakeEventData> {
  const pool = getEventsDbPool();
  const guardrailEvents =
    eventNames.guardrailEvents && eventNames.guardrailEvents.length > 0
      ? eventNames.guardrailEvents
      : ["error"];
  const successEvent = eventNames.successEvent || "checkout";
  const viewEvent = eventNames.viewEvent || "checkout_view";

  // 1. Distinct exposed identities per variant (using earliest exposure timestamp per user)
  const exposuresQuery = `
    SELECT value as variant, COUNT(DISTINCT identifier)::int as count
    FROM experimentation_sdkexperimentationevent
    WHERE event = '$flag_exposure'
      AND feature_name = $1
      AND timestamp >= $2
      AND environment_key = $3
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
      GROUP BY identifier, value
    )
    SELECT e.variant, COUNT(DISTINCT ev.identifier)::int as count
    FROM exposures e
    JOIN experimentation_sdkexperimentationevent ev
      ON e.identifier = ev.identifier
    WHERE ev.event = ANY($4)
      AND ev.timestamp >= e.first_exposure_ts
      AND ev.environment_key = $3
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
      GROUP BY identifier, value
    )
    SELECT e.variant, COUNT(DISTINCT ev.identifier)::int as count
    FROM exposures e
    JOIN experimentation_sdkexperimentationevent ev
      ON e.identifier = ev.identifier
    WHERE ev.event = $4
      AND ev.timestamp >= e.first_exposure_ts
      AND ev.environment_key = $3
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
      AND environment_key = $2;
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
    ),
    window_errors AS (
      SELECT
        to_timestamp(floor(extract(epoch from timestamp) / 30) * 30) as window_start,
        identifier
      FROM experimentation_sdkexperimentationevent
      WHERE event = ANY($4)
        AND timestamp >= $2
        AND environment_key = $3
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
      GROUP BY identifier
    )
    SELECT DISTINCT ON (ev.identifier) ev.identifier, ev.traits, ev.metadata
    FROM trt_exposures e
    JOIN experimentation_sdkexperimentationevent ev
      ON e.identifier = ev.identifier
    WHERE ev.event = ANY($4)
      AND ev.timestamp >= e.first_exposure_ts
      AND ev.environment_key = $3
    ORDER BY ev.identifier, ev.timestamp ASC;
  `;
  const cohortRes = await pool.query<{ identifier: string; traits: any; metadata: any }>(cohortQuery, [
    featureName,
    startedAt,
    environmentKey,
    guardrailEvents,
  ]);

  const controlExposed = exposuresRes.rows.find((r) => r.variant === "control")?.count ?? 0;
  const treatmentExposed = exposuresRes.rows.find((r) => r.variant === "treatment")?.count ?? 0;

  const controlErrors = errorsRes.rows.find((r) => r.variant === "control")?.count ?? 0;
  const treatmentErrors = errorsRes.rows.find((r) => r.variant === "treatment")?.count ?? 0;

  const controlCheckouts = checkoutsRes.rows.find((r) => r.variant === "control")?.count ?? 0;
  const treatmentCheckouts = checkoutsRes.rows.find((r) => r.variant === "treatment")?.count ?? 0;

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

  return {
    control: {
      exposed: controlExposed,
      errors: controlErrors,
      checkouts: controlCheckouts,
    },
    treatment: {
      exposed: treatmentExposed,
      errors: treatmentErrors,
      checkouts: treatmentCheckouts,
    },
    checkoutViews,
    windows,
    treatmentCohort: {
      guestErrors,
      authenticatedErrors,
      topErrorCode: null,
    },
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
  const query = `
    WITH trt_exposures AS (
      SELECT identifier, MIN(timestamp) as first_exposure_ts
      FROM experimentation_sdkexperimentationevent
      WHERE event = '$flag_exposure'
        AND feature_name = $1
        AND value = 'treatment'
        AND timestamp >= $2
        AND environment_key = $3
      GROUP BY identifier
    )
    SELECT ev.identifier, ev.timestamp, ev.traits, ev.metadata
    FROM trt_exposures e
    JOIN experimentation_sdkexperimentationevent ev
      ON e.identifier = ev.identifier
    WHERE ev.event = ANY($5)
      AND ev.timestamp >= e.first_exposure_ts
      AND ev.environment_key = $3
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
