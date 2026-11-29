import { Flagsmith } from "@flagsmith/nodejs";

const API_KEY = process.env.FLAGSMITH_CLIENT_KEY!;
const USER_TOKEN = process.env.FLAGSMITH_USER_TOKEN!;
const SERVER_KEY = process.env.FLAGSMITH_SERVER_SIDE_KEY!;
const API_URL = "http://localhost:8000/api/v1/";

async function main() {
  console.log("Initializing Flagsmith SDK to generate full conversions traffic...");

  const flagsmith = new Flagsmith({
    environmentKey: SERVER_KEY,
    apiUrl: API_URL,
    enableLocalEvaluation: true,
    enableEvents: true,
    eventProcessorConfig: { eventsApiUrl: "http://localhost:8000/api" },
  });

  await new Promise((r) => setTimeout(r, 2000));

  let controlCount = 0;
  let treatmentCount = 0;
  let controlCheckouts = 0;
  let treatmentCheckouts = 0;
  let controlErrors = 0;
  let treatmentErrors = 0;

  for (let i = 1; i <= 200; i++) {
    const userId = `full-user-${i}`;
    const flag = await flagsmith.getExperimentFlag("new_checkout", userId);
    const variant = flag.variant;

    await flagsmith.trackEvent("checkout_view", { identifier: userId });

    if (variant === "treatment") {
      treatmentCount++;
      // ~40% conversion
      if (i % 2 === 0 || i % 5 === 0) {
        await flagsmith.trackEvent("checkout", { identifier: userId });
        treatmentCheckouts++;
      }
      // ~20% error rate
      if (i % 5 === 0) {
        await flagsmith.trackEvent("error", {
          identifier: userId,
          metadata: { message: "Discount calculation failed", code: "ERR_DISCOUNT" },
        });
        treatmentErrors++;
      }
    } else {
      controlCount++;
      // ~35% conversion
      if (i % 3 === 0) {
        await flagsmith.trackEvent("checkout", { identifier: userId });
        controlCheckouts++;
      }
      // ~1% error rate
      if (i === 10) {
        await flagsmith.trackEvent("error", {
          identifier: userId,
          metadata: { message: "Network flake", code: "ERR_NET" },
        });
        controlErrors++;
      }
    }
  }

  console.log(`Evaluated 200 users:`);
  console.log(`- Control: ${controlCount} users, ${controlCheckouts} checkouts, ${controlErrors} errors`);
  console.log(`- Treatment: ${treatmentCount} users, ${treatmentCheckouts} checkouts, ${treatmentErrors} errors`);

  console.log("Flushing events to Flagsmith...");
  await flagsmith.close();
  console.log("Events flushed successfully.");
}

main().catch(console.error);
