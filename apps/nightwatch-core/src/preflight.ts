import { PreflightCohortSpec, PreflightConfig, PreflightFlowStep } from "./config.js";
import { buildEvidenceReport, EvidenceReport } from "./evidence.js";
import { formatCodeLocationShort } from "./health.js";
import { formatSegmentHumanLabel } from "./detectors.js";
import {
  discoverCohortsFromEvents,
  getPreflightSyntheticErrorRows,
  KillErrorEventRow,
} from "./events.js";
import {
  buildSignedPreflightHeader,
  deleteIdentity,
  executePreflightHttpStep,
  getEnvironmentIdByKey,
  getOrCreateIdentity,
  listSyntheticIdentities,
  setIdentityOverride,
  setIdentityTraits,
} from "./flagsmith.js";
import { PreflightCohortVerdict, PreflightResultState, loadState, updateState } from "./state.js";

export interface PreflightDeps {
  discoverSqlCohorts?: (envKey: string, traits: string[], lookbackDays: number) => Promise<PreflightCohortSpec[]>;
  getEnvironmentId?: (envKey: string) => Promise<number>;
  getOrCreateIdentity?: typeof getOrCreateIdentity;
  setIdentityTraits?: typeof setIdentityTraits;
  setIdentityOverride?: typeof setIdentityOverride;
  deleteIdentity?: typeof deleteIdentity;
  listSyntheticIdentities?: typeof listSyntheticIdentities;
  executeHttpStep?: typeof executePreflightHttpStep;
  getSyntheticErrorRows?: (
    identifiers: string[],
    since: Date,
    envKey: string,
    guardrailEvents: string[]
  ) => Promise<KillErrorEventRow[]>;
  sleep?: (ms: number) => Promise<void>;
  refreshWaitMs?: number;
}

export function getDefaultPreflightFlows(): PreflightFlowStep[] {
  return [
    {
      name: "View checkout",
      method: "GET",
      path: "/checkout",
    },
    {
      name: "Submit checkout",
      method: "post".toUpperCase(),
      path: "/api/checkout",
      body: JSON.stringify({
        userId: "{{userId}}",
        variant: "{{variant}}",
        userType: "{{user_type}}",
        platform: "{{platform}}",
        country: "{{country}}",
      }),
    },
  ];
}

export function getDefaultPreflightCohorts(): PreflightCohortSpec[] {
  return [
    { trait: "user_type", value: "guest" },
    { trait: "user_type", value: "logged_in" },
    { trait: "platform", value: "web" },
    { trait: "platform", value: "mobile_ios" },
  ];
}

export function renderPreflightTemplate(
  raw: string,
  vars: Record<string, string>
): string {
  return raw.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_m, key: string) =>
    Object.prototype.hasOwnProperty.call(vars, key) ? vars[key] : ""
  );
}

export function extractVariantFromResponse(bodyText: string): "treatment" | "control" {
  const txt = String(bodyText || "");
  if (
    txt.includes("Treatment: New Checkout Flow") ||
    /name=["']variant["']\s+value=["']treatment["']/i.test(txt) ||
    /"variant"\s*:\s*"treatment"/i.test(txt)
  ) {
    return "treatment";
  }
  return "control";
}

function makeCohortVars(cohort: PreflightCohortSpec, identifier: string): Record<string, string> {
  const base: Record<string, string> = {
    userId: identifier,
    nightwatch_synthetic: "true",
    user_type: "logged_in",
    platform: "web",
    country: "US",
    variant: "treatment",
    trait: cohort.trait,
    value: cohort.value,
  };
  base[cohort.trait] = cohort.value;
  return base;
}

function formatCohortVerdictLabel(cohort: PreflightCohortSpec): string {
  return formatSegmentHumanLabel(cohort.trait, cohort.value);
}

function sanitizeIdentifierSlug(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "val";
}

function extractInlineErrorDetails(bodyText: string, status: number): { message: string; stack?: string } {
  try {
    const json = JSON.parse(bodyText);
    const msg = String(json?.error || json?.message || `HTTP ${status}`);
    const stack = typeof json?.stack === "string" ? json.stack : undefined;
    return { message: msg, stack };
  } catch {
    const clean = bodyText.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 140);
    return { message: clean ? `HTTP ${status}: ${clean}` : `HTTP ${status}` };
  }
}

export function formatPreflightSummaryComment(result: PreflightResultState): string {
  const lines: string[] = [];
  if (result.status === "blocked") {
    const firstFail = result.verdicts.find((v) => !v.passed);
    const failLoc = firstFail?.topCodeLocation ? formatCodeLocationShort(firstFail.topCodeLocation) : undefined;
    const causeText = failLoc
      ? `crash at ${failLoc}`
      : firstFail?.errorMessage || `HTTP ${firstFail?.httpStatus ?? 500}`;
    lines.push(
      `🚫 **Preflight:** ${result.cohortsTested} groups tested · ❌ **${firstFail?.label || "cohort"}**: ${causeText} · **Release blocked · 0 real users affected**`
    );
  } else {
    lines.push(
      `✅ **Preflight:** ${result.cohortsTested} groups tested · All passed (${result.syntheticIdentitiesCreated} synthetic runs, cleaned up) · **0 real users affected**`
    );
  }
  lines.push("");
  lines.push("| Cohort | Identities | Variant Forced | Verdict | Detail |");
  lines.push("|---|---|---|---|---|");
  for (const v of result.verdicts) {
    const badge = v.passed ? "✅ Passed" : "❌ Failed";
    const loc = v.topCodeLocation ? ` (${formatCodeLocationShort(v.topCodeLocation)})` : "";
    const detail = v.passed
      ? `${v.stepsRun} steps OK`
      : `${v.failedStep || "flow"} -> HTTP ${v.httpStatus ?? "err"}: ${v.errorMessage || "error"}${loc}`;
    lines.push(
      `| ${v.label} (\`${v.trait}=${v.value}\`) | ${v.identitiesTested} | \`${v.variantObserved || "treatment"}\` | ${badge} | ${detail} |`
    );
  }
  if (result.evidenceMarkdown) {
    lines.push("");
    lines.push(result.evidenceMarkdown);
  }
  lines.push("");
  lines.push("<sub>🌙 Nightwatch Preflight · Synthetic identities (`nightwatch_synthetic=true`) deleted & excluded from stats</sub>");
  return lines.join("\n");
}

/**
 * Discover target cohorts from 7d non-synthetic SQL events, falling back to nightwatch.yml cohorts or defaults.
 * Moves AI risk-hinted cohorts to the front so Preflight tests risky cohorts first.
 */
export async function discoverPreflightCohorts(
  params: {
    envApiKey: string;
    traits?: string[];
    fallbackCohorts?: PreflightCohortSpec[];
    priorityCohorts?: PreflightCohortSpec[];
    lookbackDays?: number;
  },
  deps: Pick<PreflightDeps, "discoverSqlCohorts"> = {}
): Promise<{ source: PreflightResultState["source"]; cohorts: PreflightCohortSpec[] }> {
  const traits = params.traits && params.traits.length > 0 ? params.traits : ["user_type", "platform"];
  const sqlDiscover = deps.discoverSqlCohorts ?? ((ek, tr, days) => discoverCohortsFromEvents(ek, tr, days));
  let source: PreflightResultState["source"] = "default";
  let cohorts: PreflightCohortSpec[] = getDefaultPreflightCohorts();
  try {
    const discovered = await sqlDiscover(params.envApiKey, traits, params.lookbackDays ?? 7);
    if (discovered.length > 0) {
      source = "sql_7d";
      cohorts = discovered;
    } else if (params.fallbackCohorts && params.fallbackCohorts.length > 0) {
      source = "config_fallback";
      cohorts = params.fallbackCohorts;
    }
  } catch {
    if (params.fallbackCohorts && params.fallbackCohorts.length > 0) {
      source = "config_fallback";
      cohorts = params.fallbackCohorts;
    }
  }

  if (params.priorityCohorts && params.priorityCohorts.length > 0) {
    const seen = new Set<string>();
    const ordered: PreflightCohortSpec[] = [];
    for (const c of [...params.priorityCohorts, ...cohorts]) {
      const k = `${c.trait}=${c.value}`;
      if (!seen.has(k)) {
        seen.add(k);
        ordered.push(c);
      }
    }
    cohorts = ordered;
  }

  return { source, cohorts };
}

/**
 * Sweep and delete any synthetic identities left behind in state.json or Flagsmith after a crash/restart.
 */
export async function sweepOrphanedSyntheticIdentities(
  envApiKey: string,
  deps: Pick<PreflightDeps, "deleteIdentity" | "listSyntheticIdentities"> = {}
): Promise<number> {
  if (!envApiKey) return 0;
  const delFn = deps.deleteIdentity ?? deleteIdentity;
  const listFn = deps.listSyntheticIdentities ?? listSyntheticIdentities;

  let removed = 0;
  const st = loadState();
  const seenIds = new Set<number>();

  for (const item of st?.syntheticIdentityIds ?? []) {
    try {
      await delFn(envApiKey, item.identityId);
      seenIds.add(item.identityId);
      removed++;
    } catch {
      // continue sweeping
    }
  }

  try {
    const orphaned = await listFn(envApiKey, "nw-synth-");
    for (const item of orphaned) {
      if (seenIds.has(item.id)) continue;
      try {
        await delFn(envApiKey, item.id);
        removed++;
      } catch {
        // ignore best-effort orphan cleanup error
      }
    }
  } catch {
    // ignore list errors on unreachable Flagsmith
  }

  if (st?.syntheticIdentityIds && st.syntheticIdentityIds.length > 0) {
    updateState({ syntheticIdentityIds: [] });
  }
  return removed;
}

/**
 * Run preflight across discovered/configured cohorts before Step 1 using temporary Flagsmith
 * identity overrides, always deleting every synthetic identity afterwards.
 */
export async function runPreflightChecks(
  params: {
    envApiKey: string;
    featureName: string;
    featureId: number;
    mvOptionId: number;
    preflightConfig?: PreflightConfig;
    priorityCohorts?: PreflightCohortSpec[];
    guardrailEvents?: string[];
    appBaseUrl?: string;
    sourceDir?: string;
  },
  deps: PreflightDeps = {}
): Promise<PreflightResultState> {
  const startedMs = Date.now();
  const startedAt = new Date(startedMs);
  const cfg = params.preflightConfig;
  const identitiesPerCohort = cfg?.identitiesPerCohort ?? 3;
  const traits = cfg?.traits && cfg.traits.length > 0 ? cfg.traits : ["user_type", "platform"];
  const flows = cfg?.flows && cfg.flows.length > 0 ? cfg.flows : getDefaultPreflightFlows();
  const appBaseUrl =
    cfg?.appBaseUrl ||
    params.appBaseUrl ||
    process.env.APP_BASE_URL?.trim() ||
    process.env.DEMO_SHOP_URL?.trim() ||
    "http://localhost:3000";

  const getEnvIdFn = deps.getEnvironmentId ?? getEnvironmentIdByKey;
  const createIdFn = deps.getOrCreateIdentity ?? getOrCreateIdentity;
  const setTraitsFn = deps.setIdentityTraits ?? setIdentityTraits;
  const setOverrideFn = deps.setIdentityOverride ?? setIdentityOverride;
  const deleteIdFn = deps.deleteIdentity ?? deleteIdentity;
  const execHttpFn = deps.executeHttpStep ?? executePreflightHttpStep;
  const getSynthErrsFn = deps.getSyntheticErrorRows ?? getPreflightSyntheticErrorRows;
  const sleepFn = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const refreshWaitMs = deps.refreshWaitMs ?? 2500;

  const { source, cohorts } = await discoverPreflightCohorts(
    {
      envApiKey: params.envApiKey,
      traits,
      fallbackCohorts: cfg?.cohorts,
      priorityCohorts: params.priorityCohorts,
    },
    deps
  );

  const envId = await getEnvIdFn(params.envApiKey);
  const runNonce = Date.now().toString(36);
  const createdIdentities: Array<{
    identifier: string;
    identityId: number;
    cohort: PreflightCohortSpec;
    vars: Record<string, string>;
  }> = [];

  let cleanedUpCount = 0;
  let finalResult: PreflightResultState | null = null;

  try {
    // 1. Provision synthetic identities per cohort with traits + identity override -> treatment
    for (const cohort of cohorts) {
      const traitSlug = sanitizeIdentifierSlug(cohort.trait);
      const valSlug = sanitizeIdentifierSlug(cohort.value);
      for (let i = 1; i <= identitiesPerCohort; i++) {
        const identifier = `nw-synth-${traitSlug}-${valSlug}-${i}-${runNonce}`;
        const vars = makeCohortVars(cohort, identifier);
        const identityId = await createIdFn(params.envApiKey, envId, identifier);
        createdIdentities.push({ identifier, identityId, cohort, vars });

        // Persist immediately so crash recovery always cleans up created synthetic identities
        if (loadState()) {
          updateState({
            syntheticIdentityIds: createdIdentities.map((c) => ({
              identifier: c.identifier,
              identityId: c.identityId,
            })),
          });
        }

        await setTraitsFn(params.envApiKey, identityId, {
          nightwatch_synthetic: "true",
          user_type: vars.user_type,
          platform: vars.platform,
          country: vars.country,
          [cohort.trait]: cohort.value,
        });
        await setOverrideFn(params.envApiKey, identityId, {
          featureId: params.featureId,
          mvOptionId: params.mvOptionId,
          variant: "treatment",
        });
      }
    }

    if (refreshWaitMs > 0) {
      await sleepFn(refreshWaitMs);
    }

    // 2. Execute HTTP flows per cohort
    const verdicts: PreflightCohortVerdict[] = [];
    const failedSyntheticIds: string[] = [];
    const inlineSynthErrors: KillErrorEventRow[] = [];

    for (const cohort of cohorts) {
      const cohortIdents = createdIdentities.filter(
        (c) => c.cohort.trait === cohort.trait && c.cohort.value === cohort.value
      );
      let cohortPassed = true;
      let stepsRun = 0;
      let failedStep: string | undefined;
      let httpStatus: number | undefined;
      let errorMessage: string | undefined;
      let variantObserved: string = "treatment";

      for (const synth of cohortIdents) {
        const vars = { ...synth.vars };
        const cookieHeader = [
          `nightwatch_user_id=${vars.userId}`,
          `nw_synthetic=true`,
          `nw_user_type=${vars.user_type}`,
          `nw_platform=${vars.platform}`,
          `nw_country=${vars.country}`,
        ].join("; ");

        const signedHeaders =
          cfg?.signedHeaderSecret && process.env.NODE_ENV !== "production"
            ? buildSignedPreflightHeader({
                identifier: synth.identifier,
                traits: {
                  nightwatch_synthetic: "true",
                  user_type: vars.user_type,
                  platform: vars.platform,
                  country: vars.country,
                },
                secret: cfg.signedHeaderSecret,
              })
            : {};

        for (const step of flows) {
          stepsRun++;
          const reqPath = renderPreflightTemplate(step.path, vars);
          const reqBody = step.body !== undefined ? renderPreflightTemplate(step.body, vars) : undefined;
          const headers: Record<string, string> = {
            Cookie: cookieHeader,
            "x-nw-synthetic": "true",
            "x-nw-user-type": vars.user_type,
            "x-nw-platform": vars.platform,
            "x-nw-country": vars.country,
            ...signedHeaders,
            ...(step.headers || {}),
          };

          const res = await execHttpFn({
            baseUrl: appBaseUrl,
            method: step.method,
            path: reqPath,
            body: reqBody,
            headers,
          });

          if (step.method === "GET") {
            variantObserved = extractVariantFromResponse(res.bodyText);
            vars.variant = variantObserved;
          }

          const stepOk =
            step.expectStatus !== undefined ? res.status === step.expectStatus : res.ok;
          if (!stepOk) {
            cohortPassed = false;
            failedStep = step.name || `${step.method} ${reqPath}`;
            httpStatus = res.status;
            const parsed = extractInlineErrorDetails(res.bodyText, res.status);
            errorMessage = parsed.message;
            failedSyntheticIds.push(synth.identifier);
            inlineSynthErrors.push({
              identifier: synth.identifier,
              timestamp: new Date().toISOString(),
              traits: {
                nightwatch_synthetic: "true",
                user_type: vars.user_type,
                platform: vars.platform,
                country: vars.country,
                cohort: vars.user_type === "guest" ? "guest" : "authenticated",
              },
              metadata: {
                message: parsed.message,
                ...(parsed.stack ? { stack: parsed.stack } : {}),
              },
            });
            break;
          }
        }
      }

      verdicts.push({
        trait: cohort.trait,
        value: cohort.value,
        label: formatCohortVerdictLabel(cohort),
        passed: cohortPassed,
        identitiesTested: cohortIdents.length,
        stepsRun,
        ...(failedStep ? { failedStep } : {}),
        ...(httpStatus !== undefined ? { httpStatus } : {}),
        ...(errorMessage ? { errorMessage } : {}),
        variantObserved,
      });
    }

    const anyFailed = verdicts.some((v) => !v.passed);
    let evidence: EvidenceReport | undefined;

    if (anyFailed) {
      // Allow brief SDK flush to Postgres if failed, then merge SQL stack trace rows with inline errors
      let sqlRows: KillErrorEventRow[] = [];
      try {
        await sleepFn(Math.min(1200, Math.max(0, refreshWaitMs / 2)));
        sqlRows = await getSynthErrsFn(
          failedSyntheticIds,
          startedAt,
          params.envApiKey,
          params.guardrailEvents ?? ["error"]
        );
      } catch {
        sqlRows = [];
      }
      const rowsForEvidence = sqlRows.length > 0 ? sqlRows : inlineSynthErrors;
      evidence = buildEvidenceReport({
        rows: rowsForEvidence,
        controlExposed: 0,
        controlErrors: 0,
        treatmentExposed: createdIdentities.length,
        treatmentErrors: failedSyntheticIds.length,
        stepNumber: 0,
        rolloutPercentage: 0,
        stepStartedAt: startedAt.toISOString(),
        sourceDir: params.sourceDir ?? (process.env.APP_SOURCE_DIR?.trim() || undefined),
        detectorName: "Preflight synthetic probe",
        detectorHeadline: `Preflight blocked before Step 1 (${verdicts.filter((v) => !v.passed).map((v) => v.label).join(", ")})`,
      });

      const topLoc = evidence.topCodeLocation?.location;
      if (topLoc) {
        for (const v of verdicts) {
          if (!v.passed && !v.topCodeLocation) {
            v.topCodeLocation = topLoc;
          }
        }
      }
    }

    const firstFail = verdicts.find((v) => !v.passed);
    const shortLoc = firstFail?.topCodeLocation ? formatCodeLocationShort(firstFail.topCodeLocation) : undefined;
    const summaryLine = anyFailed
      ? `Preflight: ${verdicts.length} groups tested · ❌ ${firstFail?.label || "cohort"}: ${
          shortLoc ? `crash at ${shortLoc}` : firstFail?.errorMessage || "flow failed"
        } · Release blocked · 0 real users affected`
      : `Preflight: ${verdicts.length} groups tested · ✅ All passed · 0 real users affected`;

    const completedAt = new Date().toISOString();
    finalResult = {
      status: anyFailed ? "blocked" : "passed",
      ranAt: startedAt.toISOString(),
      completedAt,
      durationMs: Math.max(1, Date.now() - startedMs),
      source,
      cohortsTested: verdicts.length,
      syntheticIdentitiesCreated: createdIdentities.length,
      cleanedUpCount,
      verdicts,
      summaryLine,
      ...(evidence ? { evidence, evidenceMarkdown: evidence.markdown } : {}),
    };
    return finalResult;
  } finally {
    for (const synth of createdIdentities) {
      try {
        await deleteIdFn(params.envApiKey, synth.identityId);
        cleanedUpCount++;
      } catch {
        // continue deleting all remaining synthetic identities
      }
    }
    if (finalResult) {
      finalResult.cleanedUpCount = cleanedUpCount;
    }
    if (loadState()) {
      updateState({ syntheticIdentityIds: [] });
    }
  }
}
