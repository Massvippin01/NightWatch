import { Flagsmith } from "@flagsmith/nodejs";

const flagsmith = new Flagsmith({
  environmentKey: process.env.FLAGSMITH_SERVER_SIDE_KEY || "ser.ZxSFuV668GXAbQBsjgy2Dk",
  apiUrl: process.env.FLAGSMITH_API_URL || "http://localhost:8000/api/v1/",
  enableLocalEvaluation: true,
  enableEvents: true,
  eventProcessorConfig: { eventsApiUrl: "http://localhost:8000/api" },
});

async function main() {
  await new Promise(r => setTimeout(r, 1000));
  let inExpCount = 0;
  for (let i = 1; i <= 100; i++) {
    const f = await flagsmith.getExperimentFlag("new_checkout", `user-${i}`);
    if (f.experiment?.inExperiment) {
      inExpCount++;
      console.log(`user-${i}: inExp=true, val=${f.value}, variant=${f.variant}, expId=${f.experiment.id}`);
    }
  }
  console.log(`Total in experiment out of 100: ${inExpCount}`);
  await flagsmith.close();
}

main().catch(console.error);
