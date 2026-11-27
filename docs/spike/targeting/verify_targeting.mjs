/**
 * Live Verification Spike: Segment Overrides, Identity Overrides, Experiment Priority,
 * Audience Locking, Live Partial Rollback, Mean Metrics & Trait Grouping.
 *
 * Run against local Flagsmith stack (http://localhost:8000):
 *   node docs/spike/targeting/verify_targeting.mjs
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const sdkPath = path.resolve(
  import.meta.dirname,
  "..",
  "node_modules",
  "@flagsmith",
  "nodejs",
  "build",
  "esm",
  "sdk",
  "index.js"
);
const { Flagsmith } = await import(pathToFileURL(sdkPath).href);

const API_URL = (process.env.FLAGSMITH_API_URL || "http://localhost:8000/api/v1/").replace(/\/?$/, "/");
const ROOT_ORIGIN = new URL(API_URL).origin;
const EMAIL = process.env.FLAGSMITH_ADMIN_EMAIL || "admin@nightwatch.local";
const PASSWORD = process.env.FLAGSMITH_ADMIN_PASSWORD || "S3cure!SpikePass99";
const RUN_TAG = Date.now().toString().slice(-6);

async function api(relPath, { method = "GET", token, envKey, body, okStatuses } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (token) headers["Authorization"] = `Token ${token}`;
  if (envKey) headers["X-Environment-Key"] = envKey;
  const res = await fetch(`${API_URL}${relPath.replace(/^\//, "")}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  const allowed = okStatuses || [200, 201, 202, 204];
  if (!allowed.includes(res.status)) {
    throw new Error(`API ${method} ${relPath} failed (${res.status}): ${JSON.stringify(json)}`);
  }
  return { status: res.status, data: json };
}

function psql(sql) {
  return execFileSync(
    "docker",
    ["exec", "flagsmith_postgres", "psql", "-U", "postgres", "-d", "flagsmith", "-At", "-F", "\t", "-c", sql],
    { encoding: "utf8" }
  ).trim();
}

function psqlPretty(sql) {
  return execFileSync(
    "docker",
    ["exec", "flagsmith_postgres", "psql", "-U", "postgres", "-d", "flagsmith", "-c", sql],
    { encoding: "utf8" }
  ).trim();
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function bootstrapProject() {
  let token;
  try {
    const res = await api("auth/login/", { method: "POST", body: { email: EMAIL, password: PASSWORD } });
    token = res.data.key;
  } catch {
    const res = await api("auth/users/", {
      method: "POST",
      body: { email: EMAIL, password: PASSWORD, first_name: "Admin", last_name: "User" },
    });
    token = res.data.key;
  }

  const orgs = (await api("organisations/", { token })).data.results || [];
  let orgId = orgs.find((o) => o.name === "Nightwatch")?.id ?? orgs[0]?.id;
  if (!orgId) {
    orgId = (await api("organisations/", { method: "POST", token, body: { name: "Nightwatch" } })).data.id;
  }

  const projects = (await api("projects/", { token })).data;
  const projectList = Array.isArray(projects) ? projects : projects?.results || [];
  let projectId = projectList.find((p) => p.organisation === orgId)?.id;
  if (!projectId) {
    projectId = (await api("projects/", { method: "POST", token, body: { name: `Targeting Spike ${RUN_TAG}`, organisation: orgId } })).data.id;
  }

  const envs = (await api(`environments/?project=${projectId}`, { token })).data;
  const envList = Array.isArray(envs) ? envs : envs?.results || [];
  let env = envList.find((e) => e.name === "Production") || envList[0];
  if (!env) {
    env = (await api("environments/", { method: "POST", token, body: { name: "Production", project: projectId } })).data;
  }
  const envKey = env.api_key;
  const keys = (await api(`environments/${envKey}/api-keys/`, { token })).data;
  const keyList = Array.isArray(keys) ? keys : keys?.results || [];
  const serverKey = keyList[0]?.key || (await api(`environments/${envKey}/api-keys/`, { method: "POST", token, body: { name: "Spike Server Key" } })).data.key;

  const whs = (await api(`environments/${envKey}/warehouse-connections/`, { token })).data;
  if (!Array.isArray(whs) || whs.length === 0) {
    await api(`environments/${envKey}/warehouse-connections/`, {
      method: "POST",
      token,
      body: { warehouse_type: "postgres", name: "Local Postgres", config: { source: "flagsmith_database" } },
    });
  }

  return { token, orgId, projectId, envId: env.id, envKey, serverKey };
}

async function createSegment(projectId, token, name, property, operator, value) {
  const { data } = await api(`projects/${projectId}/segments/`, {
    method: "POST",
    token,
    body: {
      name,
      project: projectId,
      rules: [
        {
          type: "ALL",
          rules: [],
          conditions: [{ property, operator, value: String(value) }],
        },
      ],
    },
  });
  return data;
}

async function createSegmentOverride(envKey, featureId, token, segmentId, { enabled, stringValue, mvAllocations, priority }) {
  const body = {
    feature_segment: { segment: segmentId, ...(priority !== undefined ? { priority } : {}) },
    enabled,
    feature_state_value: { type: "unicode", string_value: stringValue },
    multivariate_feature_state_values: mvAllocations,
  };
  const { data } = await api(`environments/${envKey}/features/${featureId}/create-segment-override/`, {
    method: "POST",
    token,
    body,
  });
  return data;
}

async function createIdentityOverride(envKey, envId, featureId, token, identifier, { stringValue, mvAllocations }) {
  const identRes = await api(`environments/${envKey}/identities/`, {
    method: "POST",
    token,
    body: { identifier, environment: envId },
  });
  const identityId = identRes.data.id;
  const { data } = await api(`environments/${envKey}/identities/${identityId}/featurestates/`, {
    method: "POST",
    token,
    body: {
      feature: featureId,
      enabled: true,
      feature_state_value: stringValue,
      multivariate_feature_state_values: mvAllocations,
    },
  });
  return { identityId, featureState: data };
}

function makeSdk(serverKey) {
  return new Flagsmith({
    environmentKey: serverKey,
    apiUrl: API_URL,
    enableLocalEvaluation: true,
    environmentRefreshIntervalSeconds: 1,
    enableEvents: true,
    eventProcessorConfig: {
      eventsApiUrl: `${ROOT_ORIGIN}/api`,
      flushInterval: 400,
    },
  });
}

async function main() {
  const report = {};
  console.log("=== Bootstrapping Flagsmith Targeting Spike Project ===");
  const ctx = await bootstrapProject();
  console.log("Ctx:", { projectId: ctx.projectId, envKey: ctx.envKey, envId: ctx.envId });

  const FEATURE_MAIN = `checkout_v3_${RUN_TAG}`;
  // Create feature + keyed MV option "treatment"
  const feat = (
    await api(`projects/${ctx.projectId}/features/`, {
      method: "POST",
      token: ctx.token,
      body: { name: FEATURE_MAIN, type: "MULTIVARIATE", initial_value: "control", default_enabled: true },
    })
  ).data;
  const mvOpt = (
    await api(`projects/${ctx.projectId}/features/${feat.id}/mv-options/`, {
      method: "POST",
      token: ctx.token,
      body: {
        feature: feat.id,
        type: "unicode",
        string_value: "treatment",
        key: "treatment",
        default_percentage_allocation: 0,
      },
    })
  ).data;

  const metricsRes = (await api(`environments/${ctx.envKey}/experiment-metrics/`, { token: ctx.token })).data;
  const existingMetrics = metricsRes?.results || metricsRes || [];
  const checkoutMetric =
    existingMetrics.find((m) => m.name === "checkout") ||
    (
      await api(`environments/${ctx.envKey}/experiment-metrics/`, {
        method: "POST",
        token: ctx.token,
        body: {
          name: "checkout",
          aggregation: "occurrence",
          direction: "up",
          definition: { version: 1, event: "checkout" },
        },
      })
    ).data;

  const latencyMetric =
    existingMetrics.find((m) => m.name === "checkout_latency_ms") ||
    (
      await api(`environments/${ctx.envKey}/experiment-metrics/`, {
        method: "POST",
        token: ctx.token,
        body: {
          name: "checkout_latency_ms",
          aggregation: "mean",
          direction: "down",
          definition: { version: 1, event: "checkout_latency_ms" },
        },
      })
    ).data;

  console.log("Latency metric created:", {
    id: latencyMetric.id,
    name: latencyMetric.name,
    aggregation: latencyMetric.aggregation,
    direction: latencyMetric.direction,
  });

  // =========================================================================
  // TEST 1 & 2: Segment override priority vs Experiment vs Identity override
  // =========================================================================
  console.log("\n=== TEST 1 & 2: Priority Order & Identity Overrides ===");
  const segInternal = await createSegment(ctx.projectId, ctx.token, `Internal Team ${RUN_TAG}`, "is_internal", "EQUAL", "true");
  const segInternalFs = await createSegmentOverride(ctx.envKey, feat.id, ctx.token, segInternal.id, {
    enabled: true,
    stringValue: "treatment",
    mvAllocations: [{ multivariate_feature_option: mvOpt.id, percentage_allocation: 100 }],
  });
  console.log("segInternalFs created:", JSON.stringify(segInternalFs));

  const exp1 = (
    await api(`environments/${ctx.envKey}/experiments/`, {
      method: "POST",
      token: ctx.token,
      body: {
        name: `Spike Exp1 ${RUN_TAG}`,
        hypothesis: "Targeting spike test 1",
        feature: feat.id,
        metrics: [
          { metric: checkoutMetric.id, expected_direction: "increase" },
          { metric: latencyMetric.id, expected_direction: "not_increase" },
        ],
        experiment_rollout: {
          enabled: true,
          rollout_percentage: 100,
          feature_state_value: { type: "string", value: "control" },
          multivariate_feature_state_values: [{ multivariate_feature_option: mvOpt.id, percentage_allocation: 50 }],
        },
      },
    })
  ).data;

  await api(`environments/${ctx.envKey}/experiments/${exp1.id}/start/`, { method: "POST", token: ctx.token });

  // Fetch feature-segments to observe assigned priorities!
  const fsList = (
    await api(`features/feature-segments/?environment=${ctx.envId}&feature=${feat.id}`, { token: ctx.token })
  ).data;
  console.log(
    "Feature segments after experiment start:",
    fsList.results.map((r) => ({ id: r.id, segment: r.segment, priority: r.priority }))
  );
  const internalFeatureSegId = segInternalFs.feature_segment?.id ?? segInternalFs.feature_segment;
  const expRolloutSegRow = fsList.results.find((r) => r.segment !== segInternal.id);

  // Create pinned identity overrides while experiment runs
  await createIdentityOverride(ctx.envKey, ctx.envId, feat.id, ctx.token, `pin-trt-${RUN_TAG}`, {
    stringValue: "treatment",
    mvAllocations: [{ multivariate_feature_option: mvOpt.id, percentage_allocation: 100 }],
  });
  await createIdentityOverride(ctx.envKey, ctx.envId, feat.id, ctx.token, `pin-ctrl-${RUN_TAG}`, {
    stringValue: "control",
    mvAllocations: [{ multivariate_feature_option: mvOpt.id, percentage_allocation: 0 }],
  });
  // Pinned identity who ALSO matches is_internal=true segment -> proves identity beats segment!
  await createIdentityOverride(ctx.envKey, ctx.envId, feat.id, ctx.token, `pin-internal-ctrl-${RUN_TAG}`, {
    stringValue: "control",
    mvAllocations: [{ multivariate_feature_option: mvOpt.id, percentage_allocation: 0 }],
  });

  const sdk = makeSdk(ctx.serverKey);
  await sdk.updateEnvironment();

  // Case 1A: Internal Team (priority 0) < Experiment rollout (priority 1)
  await sleep(1600);
  await sdk.updateEnvironment();
  const envDoc = (await api(`environments/${ctx.envKey}/environment-document/`, { envKey: ctx.serverKey })).data;
  const fsInDoc = (envDoc?.feature_states || []).filter((fs) => fs.feature?.name === FEATURE_MAIN);
  console.log("1A env-doc feature_states for main feature:", JSON.stringify(fsInDoc, null, 2));

  const internalResultsA = [];
  for (let i = 1; i <= 10; i++) {
    const f = await sdk.getExperimentFlag(FEATURE_MAIN, `emp-a-${RUN_TAG}-${i}`, { is_internal: "true" });
    if (i === 1) console.log("1A sample flag obj:", JSON.stringify(f));
    internalResultsA.push({ val: f.value, variant: f.variant, inExp: Boolean(f.experiment?.inExperiment) });
  }
  const allInternalGotTreatment = internalResultsA.every((r) => r.val === "treatment" && !r.inExp);
  console.log("1A Internal (seg prio 0 < exp prio 1):", {
    count: internalResultsA.length,
    values: [...new Set(internalResultsA.map((r) => r.val))],
    inExperimentValues: [...new Set(internalResultsA.map((r) => r.inExp))],
  });

  // Case 1B: Flip priority -> Experiment priority 0, Internal Team priority 1!
  await api("features/feature-segments/update-priorities/", {
    method: "POST",
    token: ctx.token,
    body: [
      { id: expRolloutSegRow.id, priority: 0 },
      { id: internalFeatureSegId, priority: 1 },
    ],
  });
  await sleep(1600);
  await sdk.updateEnvironment();

  const internalResultsB = [];
  for (let i = 1; i <= 20; i++) {
    const f = await sdk.getExperimentFlag(FEATURE_MAIN, `emp-b-${RUN_TAG}-${i}`, { is_internal: "true" });
    internalResultsB.push({ val: f.value, variant: f.variant, inExp: Boolean(f.experiment?.inExperiment) });
  }
  const bCtrl = internalResultsB.filter((r) => r.variant === "control").length;
  const bTrt = internalResultsB.filter((r) => r.variant === "treatment").length;
  console.log("1B Internal AFTER priority flip (exp prio 0 < seg prio 1):", {
    control: bCtrl,
    treatment: bTrt,
    inExperimentTrueCount: internalResultsB.filter((r) => r.inExp).length,
  });

  // Restore Internal priority 0, Exp priority 1
  await api("features/feature-segments/update-priorities/", {
    method: "POST",
    token: ctx.token,
    body: [
      { id: internalFeatureSegId, priority: 0 },
      { id: expRolloutSegRow.id, priority: 1 },
    ],
  });
  await sdk.updateEnvironment();

  // Test 2: Pinned identities vs regular experiment user
  const fPinTrt = await sdk.getExperimentFlag(FEATURE_MAIN, `pin-trt-${RUN_TAG}`, {});
  const fPinCtrl = await sdk.getExperimentFlag(FEATURE_MAIN, `pin-ctrl-${RUN_TAG}`, {});
  const fPinIntCtrl = await sdk.getExperimentFlag(FEATURE_MAIN, `pin-internal-ctrl-${RUN_TAG}`, { is_internal: "true" });
  const fRegular = await sdk.getExperimentFlag(FEATURE_MAIN, `regular-exp-${RUN_TAG}`, {});

  await sdk.flushEvents();
  await sleep(500);

  const exposureCheck = psqlPretty(`
    SELECT identifier, event, feature_name, value
    FROM experimentation_sdkexperimentationevent
    WHERE environment_key = '${ctx.envKey}'
      AND identifier IN ('pin-trt-${RUN_TAG}', 'pin-ctrl-${RUN_TAG}', 'pin-internal-ctrl-${RUN_TAG}', 'regular-exp-${RUN_TAG}', 'emp-a-${RUN_TAG}-1')
    ORDER BY id;
  `);

  console.log("2 Identity Override checks:", {
    pinTrt: { value: fPinTrt.value, inExp: Boolean(fPinTrt.experiment?.inExperiment), exp: fPinTrt.experiment },
    pinCtrl: { value: fPinCtrl.value, inExp: Boolean(fPinCtrl.experiment?.inExperiment) },
    pinInternalCtrl: { value: fPinIntCtrl.value, inExp: Boolean(fPinIntCtrl.experiment?.inExperiment) },
    regular: { value: fRegular.value, variant: fRegular.variant, inExp: Boolean(fRegular.experiment?.inExperiment) },
  });
  console.log("Postgres exposure rows for pinned vs internal vs regular:\n" + (exposureCheck || "(none)"));

  report.q1_priority = {
    allInternalGotTreatmentWhenSegPrio0: allInternalGotTreatment,
    whenExpPrio0Split: { control: bCtrl, treatment: bTrt },
    identityBeatsSegmentAndExp: fPinIntCtrl.value === "control",
  };
  report.q2_identityOverrides = {
    pinTrtValue: fPinTrt.value,
    pinTrtInExperiment: Boolean(fPinTrt.experiment?.inExperiment),
    pinCtrlValue: fPinCtrl.value,
    pinCtrlInExperiment: Boolean(fPinCtrl.experiment?.inExperiment),
  };

  // =========================================================================
  // TEST 3: Experiment Audience (max 1 segment & locked after start)
  // =========================================================================
  console.log("\n=== TEST 3: Experiment Audience Limits ===");
  const segBeta = await createSegment(ctx.projectId, ctx.token, `Beta Users ${RUN_TAG}`, "tier", "EQUAL", "beta");
  const segPro = await createSegment(ctx.projectId, ctx.token, `Pro Users ${RUN_TAG}`, "tier", "EQUAL", "pro");
  const featAud = (
    await api(`projects/${ctx.projectId}/features/`, {
      method: "POST",
      token: ctx.token,
      body: { name: `checkout_aud_${RUN_TAG}`, type: "MULTIVARIATE", initial_value: "control", default_enabled: true },
    })
  ).data;
  const mvAud = (
    await api(`projects/${ctx.projectId}/features/${featAud.id}/mv-options/`, {
      method: "POST",
      token: ctx.token,
      body: { feature: featAud.id, type: "unicode", string_value: "treatment", key: "treatment", default_percentage_allocation: 0 },
    })
  ).data;

  // Attempt 2 audience segments at creation
  const twoSegsRes = await api(`environments/${ctx.envKey}/experiments/`, {
    method: "POST",
    token: ctx.token,
    okStatuses: [400],
    body: {
      name: `TwoSegs ${RUN_TAG}`,
      hypothesis: "Audience max segment test",
      feature: featAud.id,
      metrics: [{ metric: checkoutMetric.id, expected_direction: "increase" }],
      experiment_rollout: {
        enabled: false,
        rollout_percentage: 50,
        feature_state_value: { type: "string", value: "control" },
        multivariate_feature_state_values: [{ multivariate_feature_option: mvAud.id, percentage_allocation: 50 }],
        audience: { match: "any", segment_ids: [segBeta.id, segPro.id] },
      },
    },
  });
  console.log("3A Create with 2 audience segments ->", twoSegsRes.status, twoSegsRes.data);

  // Create with 1 segment disabled -> attempt change while enabled=true BEFORE start -> start -> attempt change AFTER start
  const expAud = (
    await api(`environments/${ctx.envKey}/experiments/`, {
      method: "POST",
      token: ctx.token,
      body: {
        name: `OneSeg ${RUN_TAG}`,
        hypothesis: "Audience lock test",
        feature: featAud.id,
        metrics: [{ metric: checkoutMetric.id, expected_direction: "increase" }],
        experiment_rollout: {
          enabled: true,
          rollout_percentage: 50,
          feature_state_value: { type: "string", value: "control" },
          multivariate_feature_state_values: [{ multivariate_feature_option: mvAud.id, percentage_allocation: 50 }],
          audience: { match: "any", segment_ids: [segBeta.id] },
        },
      },
    })
  ).data;

  const changeWhileEnabledBeforeStart = await api(`environments/${ctx.envKey}/experiments/${expAud.id}/rollout/`, {
    method: "PATCH",
    token: ctx.token,
    okStatuses: [400],
    body: {
      enabled: true,
      rollout_percentage: 100,
      feature_state_value: { type: "string", value: "control" },
      multivariate_feature_state_values: [{ multivariate_feature_option: mvAud.id, percentage_allocation: 50 }],
      audience: { match: "any", segment_ids: [segPro.id] },
    },
  });
  console.log("3B Change audience while enabled BEFORE start ->", changeWhileEnabledBeforeStart.status, changeWhileEnabledBeforeStart.data);

  await api(`environments/${ctx.envKey}/experiments/${expAud.id}/start/`, { method: "POST", token: ctx.token });

  const changeAfterStart = await api(`environments/${ctx.envKey}/experiments/${expAud.id}/rollout/`, {
    method: "PATCH",
    token: ctx.token,
    okStatuses: [400],
    body: {
      enabled: true,
      rollout_percentage: 100,
      feature_state_value: { type: "string", value: "control" },
      multivariate_feature_state_values: [{ multivariate_feature_option: mvAud.id, percentage_allocation: 50 }],
      audience: { match: "any", segment_ids: [] },
    },
  });
  console.log("3C Change audience AFTER start ->", changeAfterStart.status, changeAfterStart.data);

  const rampPctSameAudience = await api(`environments/${ctx.envKey}/experiments/${expAud.id}/rollout/`, {
    method: "PATCH",
    token: ctx.token,
    body: {
      enabled: true,
      rollout_percentage: 100,
      feature_state_value: { type: "string", value: "control" },
      multivariate_feature_state_values: [{ multivariate_feature_option: mvAud.id, percentage_allocation: 50 }],
    },
  });
  console.log("3D Ramp rollout_percentage (audience omitted) AFTER start ->", rampPctSameAudience.status);

  report.q3_audience = {
    twoSegmentsStatus: twoSegsRes.status,
    twoSegmentsError: twoSegsRes.data,
    changeWhileEnabledStatus: changeWhileEnabledBeforeStart.status,
    changeAfterStartStatus: changeAfterStart.status,
    changeAfterStartError: changeAfterStart.data,
    rampPctSameAudienceStatus: rampPctSameAudience.status,
  };

  // =========================================================================
  // TEST 4: Live Partial Rollback (force CURRENT version for guest users only)
  // =========================================================================
  console.log("\n=== TEST 4: Partial Rollback for Guest Cohort Only ===");
  let preGuestTrt = 0;
  let preLoginTrt = 0;
  for (let i = 1; i <= 30; i++) {
    const fg = await sdk.getExperimentFlag(FEATURE_MAIN, `pre-guest-${RUN_TAG}-${i}`, { user_type: "guest" });
    if (fg.variant === "treatment") preGuestTrt++;
    const fl = await sdk.getExperimentFlag(FEATURE_MAIN, `pre-login-${RUN_TAG}-${i}`, { user_type: "logged_in" });
    if (fl.variant === "treatment") preLoginTrt++;
  }
  console.log("4 Pre-rollback treatment counts (out of 30):", { preGuestTrt, preLoginTrt });

  // Add higher-priority segment override forcing CURRENT ("control", 0% MV) for user_type == "guest"
  const segGuestKill = await createSegment(ctx.projectId, ctx.token, `Partial Rollback Guests ${RUN_TAG}`, "user_type", "EQUAL", "guest");
  const segGuestKillFs = await createSegmentOverride(ctx.envKey, feat.id, ctx.token, segGuestKill.id, {
    enabled: true,
    stringValue: "control",
    mvAllocations: [{ multivariate_feature_option: mvOpt.id, percentage_allocation: 0 }],
  });
  const guestKillFsId = segGuestKillFs.feature_segment?.id ?? segGuestKillFs.feature_segment;

  const tPatchStart = Date.now();
  await api("features/feature-segments/update-priorities/", {
    method: "POST",
    token: ctx.token,
    body: [
      { id: guestKillFsId, priority: 0 },
      { id: internalFeatureSegId, priority: 1 },
      { id: expRolloutSegRow.id, priority: 2 },
    ],
  });

  // Measure cutoff latency until a batch of 10 guest probes gets 0% treatment & inExperiment === false
  let cutoffMs = -1;
  while (Date.now() - tPatchStart < 15000) {
    let anyTrtOrExp = false;
    for (let i = 1; i <= 10; i++) {
      const f = await sdk.getExperimentFlag(FEATURE_MAIN, `probe-guest-${RUN_TAG}-${i}`, { user_type: "guest" });
      if (f.value === "treatment" || f.experiment?.inExperiment) {
        anyTrtOrExp = true;
        break;
      }
    }
    if (!anyTrtOrExp) {
      cutoffMs = Date.now() - tPatchStart;
      break;
    }
    await sleep(250);
  }
  console.log("4 Guest rollback propagation latency (ms):", cutoffMs);

  // Verify post-cutoff evaluations for NEW guest vs logged_in users
  let postGuestTrt = 0;
  let postLoginTrt = 0;
  for (let i = 1; i <= 30; i++) {
    const fg = await sdk.getExperimentFlag(FEATURE_MAIN, `post-guest-${RUN_TAG}-${i}`, { user_type: "guest" });
    if (fg.value === "treatment" || fg.experiment?.inExperiment) postGuestTrt++;
    const fl = await sdk.getExperimentFlag(FEATURE_MAIN, `post-login-${RUN_TAG}-${i}`, { user_type: "logged_in" });
    if (fl.variant === "treatment" && fl.experiment?.inExperiment) postLoginTrt++;
  }
  await sdk.flushEvents();
  await sleep(600);

  const postGuestExposures = psql(`
    SELECT count(*)::int FROM experimentation_sdkexperimentationevent
    WHERE environment_key = '${ctx.envKey}'
      AND event = '$flag_exposure'
      AND identifier LIKE 'post-guest-${RUN_TAG}-%';
  `);
  const postLoginExposures = psql(`
    SELECT count(*)::int FROM experimentation_sdkexperimentationevent
    WHERE environment_key = '${ctx.envKey}'
      AND event = '$flag_exposure'
      AND identifier LIKE 'post-login-${RUN_TAG}-%';
  `);

  console.log("4 Post-rollback check:", {
    cutoffMs,
    postGuestTrt,
    postGuestExposures: Number(postGuestExposures),
    postLoginTrt,
    postLoginExposures: Number(postLoginExposures),
  });
  report.q4_partialRollback = {
    preGuestTrt,
    preLoginTrt,
    cutoffMs,
    postGuestTrt,
    postGuestExposures: Number(postGuestExposures),
    postLoginTrt,
    postLoginExposures: Number(postLoginExposures),
  };

  // =========================================================================
  // TEST 5: Mean Latency Metric (lower is better) & Traits Cohort Grouping
  // =========================================================================
  console.log("\n=== TEST 5: Mean Latency Metric & Trait Grouping ===");
  const FEATURE_LAT = `checkout_latency_${RUN_TAG}`;
  const featLat = (
    await api(`projects/${ctx.projectId}/features/`, {
      method: "POST",
      token: ctx.token,
      body: { name: FEATURE_LAT, type: "MULTIVARIATE", initial_value: "control", default_enabled: true },
    })
  ).data;
  const mvLat = (
    await api(`projects/${ctx.projectId}/features/${featLat.id}/mv-options/`, {
      method: "POST",
      token: ctx.token,
      body: { feature: featLat.id, type: "unicode", string_value: "treatment", key: "treatment", default_percentage_allocation: 0 },
    })
  ).data;

  const expLat = (
    await api(`environments/${ctx.envKey}/experiments/`, {
      method: "POST",
      token: ctx.token,
      body: {
        name: `Latency Exp ${RUN_TAG}`,
        hypothesis: "Mean latency guardrail test",
        feature: featLat.id,
        metrics: [{ metric: latencyMetric.id, expected_direction: "not_increase" }],
        experiment_rollout: {
          enabled: true,
          rollout_percentage: 100,
          feature_state_value: { type: "string", value: "control" },
          multivariate_feature_state_values: [{ multivariate_feature_option: mvLat.id, percentage_allocation: 50 }],
        },
      },
    })
  ).data;
  await api(`environments/${ctx.envKey}/experiments/${expLat.id}/start/`, { method: "POST", token: ctx.token });
  await sleep(1600);
  await sdk.updateEnvironment();

  const platforms = ["web", "mobile_ios", "mobile_android"];
  const userTypes = ["guest", "logged_in"];
  const countries = ["US", "IN", "DE"];

  for (let i = 1; i <= 120; i++) {
    const uid = `lat-user-${RUN_TAG}-${i}`;
    const platform = platforms[i % platforms.length];
    const user_type = userTypes[i % userTypes.length];
    const country = countries[i % countries.length];
    const traits = { platform, user_type, country };

    const flag = await sdk.getExperimentFlag(FEATURE_LAT, uid, traits);
    // Simulate treatment latency regression specifically on mobile_ios + guest (~620ms vs ~115ms baseline)
    let latencyMs = 115 + (i % 15);
    if (flag.variant === "treatment" && platform === "mobile_ios" && user_type === "guest") {
      latencyMs = 620 + (i % 40);
    } else if (flag.variant === "treatment") {
      latencyMs = 130 + (i % 15);
    }

    await sdk.trackEvent("checkout_latency_ms", {
      identifier: uid,
      value: latencyMs,
      traits,
      metadata: { platform, user_type, country },
    });
  }

  await sdk.flushEvents();
  await sleep(800);

  // Trigger Flagsmith official results refresh
  await api(`environments/${ctx.envKey}/experiments/${expLat.id}/results/refresh/`, { method: "POST", token: ctx.token });
  let resultsPayload = null;
  for (let attempt = 0; attempt < 25; attempt++) {
    await sleep(1000);
    const res = await api(`environments/${ctx.envKey}/experiments/${expLat.id}/results/`, { token: ctx.token });
    if (res.data?.results?.payload) {
      resultsPayload = res.data.results.payload;
      break;
    }
  }
  console.log("5A Official Flagsmith Mean metric results:", JSON.stringify(resultsPayload, null, 2));

  // Query raw Postgres events grouped by variant + platform/user_type/country traits!
  const cohortSql = psqlPretty(`
    WITH exp AS (
      SELECT DISTINCT ON (identifier) identifier, value AS variant
      FROM experimentation_sdkexperimentationevent
      WHERE environment_key = '${ctx.envKey}'
        AND feature_name = '${FEATURE_LAT}'
        AND event = '$flag_exposure'
      ORDER BY identifier, timestamp ASC
    )
    SELECT
      exp.variant,
      (ev.traits::jsonb)->>'platform' AS platform,
      (ev.traits::jsonb)->>'user_type' AS user_type,
      (ev.traits::jsonb)->>'country' AS country,
      count(*)::int AS n,
      round(avg(ev.value::numeric), 1) AS avg_latency_ms
    FROM experimentation_sdkexperimentationevent ev
    JOIN exp ON exp.identifier = ev.identifier
    WHERE ev.environment_key = '${ctx.envKey}'
      AND ev.event = 'checkout_latency_ms'
      AND ev.value ~ '^[0-9]+(\.[0-9]+)?$'
    GROUP BY 1, 2, 3, 4
    ORDER BY avg_latency_ms DESC, 1, 2
    LIMIT 12;
  `);
  console.log("5B Postgres trait cohort group-by (platform, user_type, country):\n" + cohortSql);

  await sdk.close();
  console.log("\n=== SUMMARY JSON ===");
  console.log(JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error("SPIKE FAILED:", err);
  process.exit(1);
});
