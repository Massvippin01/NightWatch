import pg from "pg";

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

/**
 * Fetch raw event aggregates, post-exposure conversions/errors, 30-second windows,
 * and treatment cohort breakdown directly from Postgres using read-only credentials.
 */
export async function getBrakeEventsData(
  featureName: string,
  startedAt: Date,
  environmentKey: string
): Promise<BrakeEventData> {
  const pool = getEventsDbPool();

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
    WHERE ev.event = 'error'
      AND ev.timestamp >= e.first_exposure_ts
      AND ev.environment_key = $3
    GROUP BY e.variant;
  `;
  const errorsRes = await pool.query<{ variant: string; count: number }>(errorsQuery, [
    featureName,
    startedAt,
    environmentKey,
  ]);

  // 3. Distinct checkout identities per variant (strictly post-exposure)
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
    WHERE ev.event = 'checkout'
      AND ev.timestamp >= e.first_exposure_ts
      AND ev.environment_key = $3
    GROUP BY e.variant;
  `;
  const checkoutsRes = await pool.query<{ variant: string; count: number }>(checkoutsQuery, [
    featureName,
    startedAt,
    environmentKey,
  ]);

  // 4. Distinct checkout_view identities (across all visitors)
  const checkoutViewsQuery = `
    SELECT COUNT(DISTINCT identifier)::int as count
    FROM experimentation_sdkexperimentationevent
    WHERE event = 'checkout_view'
      AND timestamp >= $1
      AND environment_key = $2;
  `;
  const checkoutViewsRes = await pool.query<{ count: number }>(checkoutViewsQuery, [
    startedAt,
    environmentKey,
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
      WHERE event = 'error'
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
  }>(windowsQuery, [featureName, startedAt, environmentKey]);

  // 6. Treatment cohort breakdown (guest vs authenticated) for root-cause forensics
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
    SELECT
      CASE WHEN ev.identifier LIKE 'guest-%' THEN 'guest' ELSE 'authenticated' END as cohort,
      COUNT(DISTINCT ev.identifier)::int as error_count
    FROM trt_exposures e
    JOIN experimentation_sdkexperimentationevent ev
      ON e.identifier = ev.identifier
    WHERE ev.event = 'error'
      AND ev.timestamp >= e.first_exposure_ts
      AND ev.environment_key = $3
    GROUP BY cohort;
  `;
  const cohortRes = await pool.query<{ cohort: string; error_count: number }>(cohortQuery, [
    featureName,
    startedAt,
    environmentKey,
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

  const guestErrors = cohortRes.rows.find((r) => r.cohort === "guest")?.error_count ?? 0;
  const authenticatedErrors =
    cohortRes.rows.find((r) => r.cohort === "authenticated")?.error_count ?? 0;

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

export interface ErrorEventSnippet {
  timestamp: string;
  message: string;
  stack: string;
  code: string;
  cohort: string;
}

/**
 * Fetch up to 5 recent treatment error event metadata snippets for AI root-cause analysis.
 */
export async function getRecentErrorSnippets(
  featureName: string,
  startedAt: Date,
  environmentKey: string,
  limit = 5
): Promise<ErrorEventSnippet[]> {
  const pool = getEventsDbPool();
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
    SELECT ev.timestamp, ev.metadata
    FROM trt_exposures e
    JOIN experimentation_sdkexperimentationevent ev
      ON e.identifier = ev.identifier
    WHERE ev.event = 'error'
      AND ev.timestamp >= e.first_exposure_ts
      AND ev.environment_key = $3
    ORDER BY ev.timestamp DESC
    LIMIT $4;
  `;

  const res = await pool.query<{ timestamp: Date; metadata: any }>(query, [
    featureName,
    startedAt,
    environmentKey,
    limit,
  ]);

  return res.rows.map((r) => {
    const meta = typeof r.metadata === "string" ? JSON.parse(r.metadata) : r.metadata || {};
    return {
      timestamp: new Date(r.timestamp).toISOString(),
      message: String(meta.message || "Unknown error"),
      stack: String(meta.stack || ""),
      code: String(meta.code || ""),
      cohort: String(meta.cohort || "unknown"),
    };
  });
}
