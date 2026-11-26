import * as http from "node:http";

interface SimOptions {
  users: number;
  rate: number;
  scenario: "normal" | "bug" | "outage";
  guestShare: number;
  seed: number;
  baseUrl: string;
}

function parseArgs(): SimOptions {
  const args = process.argv.slice(2);
  const options: SimOptions = {
    users: 100,
    rate: 10, // requests per second
    scenario: "normal",
    guestShare: 0.3,
    seed: 42,
    baseUrl: process.env.DEMO_SHOP_URL || "http://localhost:3000",
  };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--users" && args[i + 1]) options.users = parseInt(args[++i], 10);
    else if (arg === "--rate" && args[i + 1]) options.rate = parseFloat(args[++i]);
    else if (arg === "--scenario" && args[i + 1]) options.scenario = args[++i] as any;
    else if (arg === "--guest-share" && args[i + 1]) options.guestShare = parseFloat(args[++i]);
    else if (arg === "--seed" && args[i + 1]) options.seed = parseInt(args[++i], 10);
    else if (arg === "--baseUrl" && args[i + 1]) options.baseUrl = args[++i];
  }

  return options;
}

// Pseudo-random number generator for deterministic seeds
function createRng(seed: number) {
  let s = seed % 2147483647;
  if (s <= 0) s += 2147483646;
  return function () {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

async function request(url: string, options: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
  const res = await fetch(url, {
    method: options.method || "GET",
    headers: options.headers,
    body: options.body,
  });
  const text = await res.text();
  return { status: res.status, text, headers: res.headers };
}

async function main() {
  const opts = parseArgs();
  console.log(`=== NIGHTWATCH TRAFFIC SIMULATOR ===`);
  console.log(`Target: ${opts.baseUrl}`);
  console.log(`Users: ${opts.users} | Rate: ${opts.rate} req/s | Scenario: ${opts.scenario} | Seed: ${opts.seed}`);

  const rng = createRng(opts.seed);
  const delayMs = Math.max(10, Math.floor(1000 / opts.rate));

  let totalVisits = 0;
  let checkoutsAttempted = 0;
  let checkoutsSucceeded = 0;
  let errorsEncountered = 0;
  let treatmentObserved = 0;
  let controlObserved = 0;

  for (let i = 1; i <= opts.users; i++) {
    const effectiveGuestShare = opts.scenario === "bug" ? Math.max(opts.guestShare, 0.4) : opts.guestShare;
    const isGuest = rng() < effectiveGuestShare;
    let userId = isGuest ? `guest-${Math.floor(rng() * 100000)}` : `user-${i}`;

    if (opts.scenario === "bug" && isGuest) {
      userId = `guest-bug-${i}-${Math.floor(rng() * 10000)}`;
    }

    // 1. Visit Catalog & Cart
    await request(`${opts.baseUrl}/`);
    await request(`${opts.baseUrl}/cart`);

    // 2. Visit Checkout (triggers getExperimentFlag & checkout_view)
    const checkoutRes = await request(`${opts.baseUrl}/checkout`, {
      headers: {
        Cookie: `nightwatch_user_id=${userId}`,
      },
    });
    totalVisits++;

    // Determine variant from rendered HTML
    let variant = "control";
    if (checkoutRes.text.includes("Treatment: New Checkout Flow")) {
      variant = "treatment";
      treatmentObserved++;
    } else {
      controlObserved++;
    }

    // 3. User Decision: Convert or Bounce
    // Treatment converts slightly higher (45% vs 35%)
    const conversionProbability = variant === "treatment" ? 0.45 : 0.35;
    const willConvert = rng() < conversionProbability || opts.scenario === "bug";

    if (willConvert) {
      checkoutsAttempted++;
      const orderRes = await request(`${opts.baseUrl}/api/checkout`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: `nightwatch_user_id=${userId}`,
        },
        body: JSON.stringify({ userId, variant }),
      });

      if (orderRes.status >= 200 && orderRes.status < 300) {
        checkoutsSucceeded++;
      } else {
        errorsEncountered++;
      }
    }

    if (i % 25 === 0 || i === opts.users) {
      console.log(
        `[sim] Processed ${i}/${opts.users} users: ${treatmentObserved} treatment (~${((treatmentObserved / i) * 100).toFixed(1)}%), ${checkoutsSucceeded} checkouts, ${errorsEncountered} errors`
      );
    }

    await new Promise((r) => setTimeout(r, delayMs));
  }

  console.log(`\n=== SIMULATION SUMMARY ===`);
  console.log(`Total Visits: ${totalVisits}`);
  console.log(`- Control: ${controlObserved} users`);
  console.log(`- Treatment: ${treatmentObserved} users (${((treatmentObserved / totalVisits) * 100).toFixed(1)}%)`);
  console.log(`Checkouts Attempted: ${checkoutsAttempted}`);
  console.log(`- Succeeded: ${checkoutsSucceeded}`);
  console.log(`- Errors: ${errorsEncountered}`);
  console.log(`==========================`);
}

main().catch((err) => {
  console.error("Simulation error:", err);
  process.exit(1);
});
