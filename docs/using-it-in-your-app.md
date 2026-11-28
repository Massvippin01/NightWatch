# Using Nightwatch in Your App

1. **Run Pre-Flight Check**
   ```bash
   nightwatch init
   ```
   This verifies Flagsmith CLI connectivity, Postgres read-only privileges, GitHub repo access, creates the `error` and `checkout` metrics, and prints the SDK snippet.

2. **Create a Keyed Multivariate Flag**
   In Flagsmith, create a `MULTIVARIATE` feature flag with a variant whose `key` is `"treatment"` (without `key`, the SDK emits `variant = undefined` and records no `$flag_exposure`).

3. **Initialize `@flagsmith/nodejs` for Self-Hosted Events**
   ```ts
   const flagsmith = new Flagsmith({
     environmentKey: process.env.FLAGSMITH_SERVER_SIDE_KEY!,
     apiUrl: process.env.FLAGSMITH_API_URL,
     enableLocalEvaluation: true,
     environmentRefreshIntervalSeconds: 2,
     enableEvents: true,
     eventProcessorConfig: {
       eventsApiUrl: `${new URL(process.env.FLAGSMITH_API_URL!).origin}/api`,
     },
   });
   ```

4. **Evaluate Only Where Visible + Track Outcomes**
   ```ts
   const flag = await flagsmith.getExperimentFlag("new_checkout", userId);
   await flagsmith.trackEvent("checkout_view", { identifier: userId });
   // On order completion:
   await flagsmith.trackEvent("checkout", { identifier: userId, value: 129.99 });
   // On caught error:
   await flagsmith.trackEvent("error", {
     identifier: userId,
     metadata: { message: err.message, stack: err.stack?.split("\n").slice(0, 3).join("\n") },
   });
   ```

5. **Start & Monitor**
   ```bash
   nightwatch start new_checkout --hypothesis "New checkout improves conversion cleanly"
   nightwatch watch
   ```

6. **Optional: Synthetic Preflight Before Step 1**
   When `preflight.enabled: true` is set in `nightwatch.yml` (or `PREFLIGHT_ENABLED=true`), Nightwatch creates temporary synthetic identities tagged `nightwatch_synthetic=true` (sending demo-shop cookies by default, plus optional `X-Nightwatch-Test` HMAC headers when `preflight.signed_header_secret` is configured in non-production environments) and runs `preflight.flows` before Step 1 starts:
   - Signed test headers (`X-Nightwatch-Test: <base64url({ identifier, traits, ts })>.<hmac-sha256>`) should be honored **only** outside `NODE_ENV=production` unless explicitly enabled for a staging environment.
   - Always propagate `nightwatch_synthetic: "true"` as a Flagsmith trait so SQL analytics and experiment metrics exclude synthetic test traffic, and Nightwatch deletes all synthetic identities immediately afterwards.
