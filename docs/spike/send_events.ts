/**
 * Throwaway spike script to send exposures, error, and checkout events for ~200 identities.
 * Matches Section 12 Phase 0 criteria.
 */
import { Flagsmith } from "@flagsmith/nodejs";

const API_URL = process.env.FLAGSMITH_API_URL || "http://localhost:8000/api/v1/";
const ENV_KEY = process.env.FLAGSMITH_SERVER_SIDE_KEY || "";

if (!ENV_KEY) {
  console.error("Please set FLAGSMITH_SERVER_SIDE_KEY environment variable.");
  process.exit(1);
}

const flagsmith = new Flagsmith({
  environmentKey: ENV_KEY,
  apiUrl: API_URL,
  enableLocalEvaluation: true,
  environmentRefreshIntervalSeconds: 2,
  enableEvents: true,
  eventProcessorConfig: {
    eventsApiUrl: "http://localhost:8000/api",
  },
});

async function main() {
  const totalUsers = parseInt(process.env.EVENT_USERS || "600", 10);
  console.log(`Sending events to ${API_URL} for ${totalUsers} identities...`);
  
  // Wait a moment for initial environment sync
  await new Promise((r) => setTimeout(r, 2000));

  let controlCount = 0;
  let treatmentCount = 0;

  for (let i = 1; i <= totalUsers; i++) {
    const userId = `spike-user-${i}`;

    // 1. Exposure event
    const flag = await flagsmith.getExperimentFlag("new_checkout", userId);
    const variant = flag.variant;
    if (variant === "treatment") {
      treatmentCount++;
    } else if (variant === "control") {
      controlCount++;
    }

    // 2. checkout_view event for everyone who saw checkout
    await flagsmith.trackEvent("checkout_view", { identifier: userId });

    // 3. Conversions & errors (for users enrolled in the experiment)
    if (variant === "treatment") {
      // Treatment conversion rate ~40%, error rate ~20% (simulating bug)
      if (i % 2 === 0 || i % 5 === 0) {
        await flagsmith.trackEvent("checkout", { identifier: userId });
      }
      if (i % 5 === 0) {
        await flagsmith.trackEvent("error", {
          identifier: userId,
          metadata: { message: "Cannot read properties of undefined (reading 'discount')", stack: "TypeError: discount is undefined" },
        });
      }
    } else if (variant === "control") {
      // Control conversion rate ~30%, error rate ~2%
      if (i % 3 === 0) {
        await flagsmith.trackEvent("checkout", { identifier: userId });
      }
      if (i % 50 === 0) {
        await flagsmith.trackEvent("error", {
          identifier: userId,
          metadata: { message: "Network timeout in gateway", stack: "Error: gateway timeout" },
        });
      }
    }
  }

  console.log(`Evaluated ${totalUsers} users: ${controlCount} control, ${treatmentCount} treatment.`);
  console.log("Closing SDK and flushing events...");
  await flagsmith.close();
  console.log("Done.");
}

main().catch((err) => {
  console.error("Error running spike script:", err);
  process.exit(1);
});
