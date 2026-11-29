import * as fs from "node:fs";
import * as path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

/**
 * Track 1: ONE real Flagsmith Experimentation test on the local self-hosted stack.
 * Hypothesis: the new pricing raises checkout completion without raising failures.
 * Traffic is SIMULATED (a seeded script emits events through the real Flagsmith Node SDK).
 * Usage: node --experimental-strip-types scripts/track1-experiment.ts [users] [output json]
 */
const ROOT = process.cwd();
const imp = (rel: string) => import(pathToFileURL(path.join(ROOT, rel)).href);
for (const line of fs.readFileSync(path.join(ROOT, ".env"), "utf8").split(/\r?\n/)) {
  const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
  if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].trim();
}
const USERS = Number(process.argv[2] || 400);
const OUT = process.argv[3] || "docs/track1/results.json";
const FEATURE = "pc_pricing_v2";
const NAME = `Track1 pricing_v2 ${new Date().toISOString().slice(0, 16)}`;
const HYPOTHESIS = "The new pricing raises checkout completion without raising failures.";

// mulberry32: fixed seed so a rerun draws the same traffic
let seed = 20261129;
const rnd = () => {
  seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
// Simulated ground truth (stated in docs/track1/experiment.md): new pricing converts 38% vs 30%, 1.5% mismatch, 0.5% rescue.
const MODEL = { control: { checkout: 0.30, mismatch: 0.0, parachute: 0.005 }, treatment: { checkout: 0.38, mismatch: 0.015, parachute: 0.005 } };

async function main() {
  const fsm = await imp("apps/nightwatch-core/dist/flagsmith.js");
  const env = process.env.FLAGSMITH_CLIENT_KEY!;
  const projectId = Number(process.env.FLAGSMITH_PROJECT_ID);
  const { featureId, mvOptionId } = await fsm.ensureFeatureReady(projectId, FEATURE);
  const metric = (name: string, event: string, direction: string) =>
    fsm.getOrCreateMetric(env, { name, aggregation: "occurrence", direction, event });
  const mCheckout = await metric("track1 checkout completion", "checkout", "up");
  const mParachute = await metric("track1 parachute opened (guardrail)", "parachute", "down");
  const mMismatch = await metric("track1 shadow mismatch (guardrail)", "mismatch", "down");
  const exp = fsm.flagsmithCliApi(`/api/v1/environments/${env}/experiments/`, {
    method: "POST",
    body: {
      feature: featureId, name: NAME, hypothesis: HYPOTHESIS,
      metrics: [
        { metric: mCheckout, expected_direction: "increase" },
        { metric: mParachute, expected_direction: "not_increase" },
        { metric: mMismatch, expected_direction: "not_increase" },
      ],
      experiment_rollout: {
        enabled: true, rollout_percentage: 100.0,
        feature_state_value: { type: "string", value: "control" },
        multivariate_feature_state_values: [{ multivariate_feature_option: mvOptionId, percentage_allocation: 50.0 }],
      },
    },
  });
  console.log("experiment", exp.id, exp.status);
  await fsm.startExperiment(env, exp.id);

  const demoRequire = createRequire(path.join(ROOT, "apps/demo-shop/package.json"));
  const { Flagsmith } = demoRequire("@flagsmith/nodejs");
  const flagsmith = new Flagsmith({
    environmentKey: process.env.FLAGSMITH_SERVER_SIDE_KEY!,
    apiUrl: process.env.FLAGSMITH_API_URL,
    enableLocalEvaluation: true, enableEvents: true,
    eventProcessorConfig: { eventsApiUrl: "http://localhost:8000/api" },
  });
  await new Promise((r) => setTimeout(r, 3000));
  const tally: Record<string, any> = { control: { n: 0, checkout: 0, mismatch: 0, parachute: 0 }, treatment: { n: 0, checkout: 0, mismatch: 0, parachute: 0 } };
  for (let i = 1; i <= USERS; i++) {
    const id = `t1-user-${i}`;
    const flag = await flagsmith.getExperimentFlag(FEATURE, id);
    const v: "control" | "treatment" = flag.variant === "treatment" ? "treatment" : "control";
    const t = tally[v]; t.n++;
    for (const ev of ["parachute", "mismatch", "checkout"] as const) {
      if (rnd() < MODEL[v][ev]) { await flagsmith.trackEvent(ev, { identifier: id }); t[ev]++; }
    }
  }
  await flagsmith.close();
  console.log("tally", JSON.stringify(tally));
  await new Promise((r) => setTimeout(r, 8000));
  let results: any = null;
  for (let i = 0; i < 6 && !results?.results?.payload; i++) {
    try { await fsm.refreshExperimentResults(env, exp.id); } catch (e) { console.log("refresh skipped (rate limited, 5 min):", String(e).slice(0, 80)); }
    await new Promise((r) => setTimeout(r, 5000));
    results = fsm.flagsmithCliApi(`/api/v1/environments/${env}/experiments/${exp.id}/results/`);
  }
  const out = { experimentId: exp.id, name: NAME, hypothesis: HYPOTHESIS, users: USERS, model: MODEL, tally, results };
  fs.writeFileSync(path.join(ROOT, OUT), JSON.stringify(out, null, 2));
  console.log("saved", OUT);
}
main().catch((e) => { console.error(e); process.exit(1); });
