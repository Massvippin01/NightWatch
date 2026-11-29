import { Flagsmith } from "@flagsmith/nodejs";

const API_KEY = process.env.FLAGSMITH_CLIENT_KEY!;
const USER_TOKEN = process.env.FLAGSMITH_USER_TOKEN!;
const SERVER_KEY = process.env.FLAGSMITH_SERVER_SIDE_KEY!;
const API_URL = "http://localhost:8000/api/v1/";
const EXP_ID = 3;
const MV_ID = 3;

async function patchRollout(percentage: number) {
  const payload = {
    enabled: true,
    rollout_percentage: percentage,
    feature_state_value: {
      type: "string",
      value: "control",
    },
    multivariate_feature_state_values: [
      {
        multivariate_feature_option: MV_ID,
        percentage_allocation: 50.0,
      },
    ],
  };

  const res = await fetch(`${API_URL}environments/${API_KEY}/experiments/${EXP_ID}/rollout/`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Token ${USER_TOKEN}`,
    },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`PATCH rollout failed: ${res.status} ${txt}`);
  }
  return await res.json();
}

async function main() {
  console.log("Starting Rollout PATCH Latency Spike...");

  const flagsmith = new Flagsmith({
    environmentKey: SERVER_KEY,
    apiUrl: API_URL,
    enableLocalEvaluation: true,
    environmentRefreshIntervalSeconds: 2,
    enableEvents: true,
    eventProcessorConfig: { eventsApiUrl: "http://localhost:8000/api" },
  });

  // Give SDK time to perform initial sync
  await new Promise((r) => setTimeout(r, 2500));

  // Count how many users are in treatment out of 50 users at 10%
  async function countTreatment(sampleSize = 100): Promise<number> {
    let count = 0;
    for (let i = 1; i <= sampleSize; i++) {
      const f = await flagsmith.getExperimentFlag("new_checkout", `latency-user-${i}`);
      if (f.variant === "treatment") {
        count++;
      }
    }
    return count;
  }

  const initialCount = await countTreatment();
  console.log(`Initial treatment count (at 10% rollout): ${initialCount} / 100`);

  // Step 1: PATCH 10 -> 50
  console.log("PATCHing rollout to 50%...");
  const t0 = Date.now();
  const patchRes50 = await patchRollout(50);
  console.log("PATCH 50% response received:", JSON.stringify(patchRes50));

  let elapsed50 = 0;
  while (true) {
    await new Promise((r) => setTimeout(r, 200));
    const count = await countTreatment();
    if (count >= 15) { // At 50% rollout (50/50 split), expected ~25% treatment (much higher than 10%)
      elapsed50 = (Date.now() - t0) / 1000;
      console.log(`SDK updated to 50% rollout! Detected treatment count ${count}/100 in ${elapsed50.toFixed(2)}s`);
      break;
    }
    if ((Date.now() - t0) > 15000) {
      console.warn("Timeout waiting for 50% rollout propagation");
      break;
    }
  }

  // Step 2: PATCH 50 -> 100
  console.log("PATCHing rollout to 100%...");
  const t1 = Date.now();
  const patchRes100 = await patchRollout(100);
  console.log("PATCH 100% response received:", JSON.stringify(patchRes100));

  let elapsed100 = 0;
  while (true) {
    await new Promise((r) => setTimeout(r, 200));
    const count = await countTreatment();
    if (count >= 35) { // At 100% rollout (50/50 split), expected ~50% treatment
      elapsed100 = (Date.now() - t1) / 1000;
      console.log(`SDK updated to 100% rollout! Detected treatment count ${count}/100 in ${elapsed100.toFixed(2)}s`);
      break;
    }
    if ((Date.now() - t1) > 15000) {
      console.warn("Timeout waiting for 100% rollout propagation");
      break;
    }
  }

  console.log(`Summary:`);
  console.log(`- 10% -> 50% propagation time: ${elapsed50.toFixed(2)}s`);
  console.log(`- 50% -> 100% propagation time: ${elapsed100.toFixed(2)}s`);

  await flagsmith.close();
}

main().catch(console.error);
