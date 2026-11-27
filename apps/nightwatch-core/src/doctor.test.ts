import { describe, it, expect } from "vitest";
import { runDoctorChecks, formatDoctorReport, DoctorDeps } from "./doctor.js";

function allPassDeps(): DoctorDeps {
  return {
    loadConfig: () => ({
      configPath: null,
      flag: "new_checkout",
      steps: [10, 50, 100],
      holdMinutes: 3,
      mode: "guarded",
      ship: "ask",
      guardrailEvents: ["error"],
      successEvent: "checkout",
      viewEvent: "checkout_view",
    }),
    checkFlagsmithReachable: async () => true,
    checkCliAuthenticated: async () => ({ path: "/usr/local/bin/flagsmith" }),
    checkExperimentationEnabled: async () => {},
    checkDbSelect: async () => 120,
    checkRecentEvents: async () => 18,
    getGithubAuth: async () => "nightwatch-bot",
    getRepoPushAccess: async () => ({ push: true, detail: "write" }),
    closeDb: async () => {},
    env: {
      FLAGSMITH_API_URL: "http://localhost:8000/api/v1/",
      FLAGSMITH_CLIENT_KEY: "env_key_123",
      FLAGSMITH_PROJECT_ID: "1",
      GITHUB_TOKEN: "ghp_valid_token",
      GITHUB_REPO: "acme/shop",
    },
  };
}

describe("Nightwatch Doctor Checks", () => {
  it("passes all 9 checks when everything is healthy and bot differs from owner", async () => {
    const summary = await runDoctorChecks(allPassDeps());
    expect(summary.ok).toBe(true);
    expect(summary.checks).toHaveLength(9);
    expect(summary.checks.every((c) => c.status === "pass")).toBe(true);
    expect(formatDoctorReport(summary)).toContain("DOCTOR PASSED");
  });

  it("warns without failing when token user equals repo owner", async () => {
    const summary = await runDoctorChecks({
      ...allPassDeps(),
      getGithubAuth: async () => "acme",
    });
    expect(summary.ok).toBe(true);
    const ownerCheck = summary.checks.find((c) => c.id === "github_token_not_owner");
    expect(ownerCheck?.status).toBe("warn");
    expect(ownerCheck?.fix).toContain("separate bot GitHub user");
  });

  it("fails each individual check with an exact actionable fix when unhealthy", async () => {
    // 1. Invalid config
    let res = await runDoctorChecks({
      ...allPassDeps(),
      loadConfig: () => {
        throw new Error("unknown key 'bad'");
      },
    });
    expect(res.ok).toBe(false);
    expect(res.checks.find((c) => c.id === "config_valid")?.status).toBe("fail");
    expect(res.checks.find((c) => c.id === "config_valid")?.fix).toContain("nightwatch.yml");

    // 2. Flagsmith unreachable
    res = await runDoctorChecks({
      ...allPassDeps(),
      checkFlagsmithReachable: async () => false,
    });
    expect(res.ok).toBe(false);
    expect(res.checks.find((c) => c.id === "flagsmith_reachable")?.status).toBe("fail");
    expect(res.checks.find((c) => c.id === "flagsmith_reachable")?.fix).toContain("docker compose up");

    // 3. CLI not authenticated
    res = await runDoctorChecks({
      ...allPassDeps(),
      checkCliAuthenticated: async () => {
        throw new Error("401 Unauthorized");
      },
    });
    expect(res.ok).toBe(false);
    expect(res.checks.find((c) => c.id === "cli_authenticated")?.status).toBe("fail");
    expect(res.checks.find((c) => c.id === "cli_authenticated")?.fix).toContain("pnpm run setup");

    // 4. Experimentation disabled / missing key
    res = await runDoctorChecks({
      ...allPassDeps(),
      checkExperimentationEnabled: async () => {
        throw new Error("No keyed treatment option");
      },
    });
    expect(res.ok).toBe(false);
    expect(res.checks.find((c) => c.id === "experimentation_enabled")?.status).toBe("fail");

    // 5. DB read-only user cannot SELECT
    res = await runDoctorChecks({
      ...allPassDeps(),
      checkDbSelect: async () => {
        throw new Error("permission denied for table");
      },
    });
    expect(res.ok).toBe(false);
    expect(res.checks.find((c) => c.id === "db_readonly_select")?.status).toBe("fail");
    expect(res.checks.find((c) => c.id === "recent_events")?.status).toBe("fail");

    // 6. Zero recent events in last 10 min
    res = await runDoctorChecks({
      ...allPassDeps(),
      checkRecentEvents: async () => 0,
    });
    expect(res.ok).toBe(false);
    expect(res.checks.find((c) => c.id === "recent_events")?.status).toBe("fail");
    expect(res.checks.find((c) => c.id === "recent_events")?.fix).toContain("pnpm sim");

    // 7. Missing GITHUB_TOKEN
    res = await runDoctorChecks({
      ...allPassDeps(),
      env: {
        ...allPassDeps().env,
        GITHUB_TOKEN: "",
      },
    });
    expect(res.ok).toBe(false);
    const ghCheck = res.checks.find((c) => c.id === "github_token");
    expect(ghCheck?.status).toBe("fail");
    expect(ghCheck?.fix).toContain("GITHUB_TOKEN");

    // 8. Repo lacks push access
    res = await runDoctorChecks({
      ...allPassDeps(),
      getRepoPushAccess: async () => ({ push: false, detail: "read" }),
    });
    expect(res.ok).toBe(false);
    expect(res.checks.find((c) => c.id === "github_repo_push")?.status).toBe("fail");
    expect(res.checks.find((c) => c.id === "github_repo_push")?.fix).toContain("Write/Push access");
  });
});
