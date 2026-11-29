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
    checkLocalEvalIdentityOverrides: async () => true,
    checkQuarantineOverrideCap: async () => ({ activeCount: 0, cap: 1000 }),
    checkDbSelect: async () => 120,
    checkRecentEvents: async () => 18,
    getGithubAuth: async () => "nightwatch-bot",
    getRepoPushAccess: async () => ({ push: true, detail: "write" }),
    ensureFeatureHealthProvider: async () => ({
      name: "Webhook",
      webhookUrl: "http://localhost:8000/api/v1/feature-health/sig123/",
    }),
    reportPreflightHealth: async () => true,
    closeDb: async () => {},
    env: {
      FLAGSMITH_API_URL: "http://localhost:8000/api/v1/",
      FLAGSMITH_CLIENT_KEY: "env_key_123",
      FLAGSMITH_MASTER_API_KEY: "master.key",
      FLAGSMITH_PROJECT_ID: "1",
      GITHUB_TOKEN: "ghp_valid_token",
      GITHUB_REPO: "acme/shop",
    },
  };
}

describe("Nightwatch Doctor Checks", () => {
  it("passes all 10 core checks + optional AI status check when healthy and bot differs from owner", async () => {
    const summary = await runDoctorChecks(allPassDeps());
    expect(summary.ok).toBe(true);
    expect(summary.checks).toHaveLength(14);
    expect(summary.checks.filter((c) => c.id !== "ai_providers").every((c) => c.status === "pass")).toBe(true);
    expect(summary.checks.find((c) => c.id === "ai_providers")?.status).toBe("warn");
    expect(formatDoctorReport(summary)).toContain("DOCTOR PASSED");

    // Local-eval identity overrides disabled fails; quarantine approaching cap warns
    const disabledLocalEval = await runDoctorChecks({
      ...allPassDeps(),
      checkLocalEvalIdentityOverrides: async () => false,
    });
    expect(disabledLocalEval.ok).toBe(false);
    expect(disabledLocalEval.checks.find((c) => c.id === "local_eval_identity_overrides")?.status).toBe("fail");

    const nearCap = await runDoctorChecks({
      ...allPassDeps(),
      checkQuarantineOverrideCap: async () => ({ activeCount: 850, cap: 1000, flag: "pricing_v2" }),
    });
    expect(nearCap.ok).toBe(true);
    expect(nearCap.checks.find((c) => c.id === "quarantine_override_cap")?.status).toBe("warn");
    expect(nearCap.checks.find((c) => c.id === "quarantine_override_cap")?.detail).toContain("850/1000");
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

    // 9. Feature health provider fails -> reports unhealthy on preflight block
    const preflightPosts: Array<{ status: string; reasonText?: string }> = [];
    res = await runDoctorChecks({
      ...allPassDeps(),
      ensureFeatureHealthProvider: async () => {
        throw new Error("Webhook provider forbidden");
      },
      env: {
        ...allPassDeps().env,
        FLAGSMITH_HEALTH_WEBHOOK_URL: "http://localhost:8000/api/v1/feature-health/sig123/",
      },
      reportPreflightHealth: async (p) => {
        preflightPosts.push({ status: p.status, reasonText: p.reasonText });
        return true;
      },
    });
    expect(res.ok).toBe(false);
    expect(res.checks.find((c) => c.id === "feature_health_provider")?.status).toBe("fail");
    expect(preflightPosts).toHaveLength(1);
    expect(preflightPosts[0].status).toBe("unhealthy");
    expect(preflightPosts[0].reasonText).toContain("Preflight blocked:");

    // 10. Optional AI status check shows providers & daily calls without blocking ok=true
    const aiCheck = res.checks.find((c) => c.id === "ai_providers");
    expect(aiCheck).toBeDefined();
    expect(aiCheck?.status).toBe("warn");
    expect(aiCheck?.detail).toContain("calls today:");
  });
});
