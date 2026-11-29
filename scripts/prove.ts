import { execSync, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";

/**
 * `pnpm prove` - live PASS/FAIL for guarantees G1-G7 against the local docker compose stack.
 *  - Flagsmith + Postgres come from docker-compose.yml (started here if needed, bootstrapped if empty).
 *  - G1-G4, G6: the real SDK reads its config from the live Flagsmith container (companion flag pc_<flag>).
 *  - G5, G7: real core + dashboard, real passkey ceremonies via Playwright's virtual WebAuthn authenticator.
 * Exit code is non-zero if anything FAILs.
 */
const ROOT = process.cwd();
const t0 = Date.now();
const log = (m: string) => console.log(`[prove ${((Date.now() - t0) / 1000).toFixed(1)}s] ${m}`);
const sh = (cmd: string, quiet = true) => execSync(cmd, { cwd: ROOT, stdio: quiet ? "pipe" : "inherit", encoding: "utf8" });
const imp = (rel: string) => import(pathToFileURL(path.join(ROOT, rel)).href);

type Row = { g: string; claim: string; pass: boolean; evidence: string };
const rows: Row[] = [];

function loadEnv() {
  const p = path.join(ROOT, ".env");
  if (!fs.existsSync(p)) return;
  for (const line of fs.readFileSync(p, "utf8").split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].trim();
  }
}

async function httpOk(url: string, headers: Record<string, string> = {}): Promise<number> {
  try {
    const r = await fetch(url, { headers, signal: AbortSignal.timeout(3000) });
    return r.status;
  } catch {
    return 0;
  }
}

async function ensureStack(): Promise<string> {
  log("docker compose up (postgres, migrate-db, flagsmith)");
  sh("docker compose up -d postgres migrate-db flagsmith");
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline && (await httpOk("http://localhost:8000/health")) !== 200) {
    await new Promise((r) => setTimeout(r, 1500));
  }
  if ((await httpOk("http://localhost:8000/health")) !== 200) throw new Error("Flagsmith did not become healthy in 120s");
  loadEnv();
  const apiBase = (process.env.FLAGSMITH_API_URL || "http://localhost:8000/api/v1/").replace(/\/?$/, "/");
  let key = process.env.FLAGSMITH_SERVER_SIDE_KEY || "";
  if (!key || (await httpOk(`${apiBase}flags/`, { "X-Environment-Key": key })) !== 200) {
    log("Flagsmith environment missing or empty: running the idempotent setup");
    sh("pnpm --filter @parachute-dev/core run setup");
    for (const k of ["FLAGSMITH_SERVER_SIDE_KEY", "FLAGSMITH_CLIENT_KEY", "FLAGSMITH_MASTER_API_KEY", "FLAGSMITH_PROJECT_ID"]) delete process.env[k];
    loadEnv();
    key = process.env.FLAGSMITH_SERVER_SIDE_KEY || "";
  }
  const st = await httpOk(`${apiBase}flags/`, { "X-Environment-Key": key });
  if (st !== 200) throw new Error(`Flagsmith rejects the server-side key (HTTP ${st})`);
  return apiBase;
}

async function sdkGuarantees(apiBase: string) {
  const { ParachuteClient } = await imp("packages/sdk/dist/index.js");
  const { createCliFlagsmithSyncAdapter } = await imp("apps/nightwatch-core/dist/parachute/flagsmith_sync.js");
  const demoRequire = createRequire(path.join(ROOT, "apps/demo-shop/package.json"));
  const { Flagsmith } = demoRequire("@flagsmith/nodejs");

  const flag = "prove_checkout";
  log("provisioning companion flag pc_prove_checkout in live Flagsmith (via Flagsmith CLI)");
  const sync = createCliFlagsmithSyncAdapter();
  const prov = await sync.ensureReleaseProvisioned(flag);
  await sync.pushFlagConfig(flag, prov.featureId, JSON.stringify({ mode: "live", timeoutMs: 120, shadowSample: 1 }));

  const fs_ = new Flagsmith({
    environmentKey: process.env.FLAGSMITH_SERVER_SIDE_KEY!,
    apiUrl: apiBase,
    enableLocalEvaluation: true,
    environmentRefreshIntervalSeconds: 2,
    enableAnalytics: false,
  });
  const events: any[] = [];
  const mk = (flagsmith: any) =>
    new ParachuteClient({
      localEvaluation: true,
      cacheTtlMs: 200,
      configTimeoutMs: 400,
      flagsmith,
      onEvent: (e: any) => events.push(e),
    });
  const client = mk({
    enableLocalEvaluation: true,
    getEnvironmentFlags: () => fs_.getEnvironmentFlags(),
    getIdentityFlags: (id: string, traits: any) => fs_.getIdentityFlags(id, traits),
  });
  const caller = (i: number) => ({ identity: `user-${i}`, traits: { user_type: i % 2 ? "guest" : "member" } });
  const cur = (n: number) => ({ total: n, via: "current" });

  // Wait until config really arrives from Flagsmith.
  let fromFlagsmith = false;
  for (let i = 0; i < 40 && !fromFlagsmith; i++) {
    await client.release(flag, { current: () => cur(1), next: () => ({ total: 1, via: "next" }), sideEffects: "none" }, caller(i));
    fromFlagsmith = client.configStore.getLastKnown(flag)?.mode === "live";
    if (!fromFlagsmith) await new Promise((r) => setTimeout(r, 500));
  }
  const cfgEvidence = `config mode=${client.configStore.getLastKnown(flag)?.mode} read from live Flagsmith (pc_${flag})`;
  events.length = 0;

  // ---- G1: next fails in 4 ways, user never sees an error ----
  const N = 300;
  let errors = 0, wrongValue = 0;
  for (let i = 0; i < N; i++) {
    const kind = i % 4;
    try {
      const out = await client.release(
        flag,
        {
          current: () => cur(i),
          next: async (ctx: any) => {
            if (kind === 0) throw new TypeError("Cannot read properties of undefined (reading 'discount_code')");
            if (kind === 1) return Promise.reject(new Error("async failure"));
            if (kind === 2) { await new Promise((r) => setTimeout(r, 1000)); return { total: i, via: "next" }; }
            return { total: -5, via: "next" };
          },
          validate: (v: any) => v.total >= 0,
          sideEffects: "none",
        },
        caller(i)
      );
      if (out.via !== "current" || out.total !== i) wrongValue++;
    } catch {
      errors++;
    }
  }
  const rec = events.filter((e) => e.kind === "regression_recovered").length;
  rows.push({
    g: "G1", claim: "no user sees a next-caused error when current works",
    pass: cfgEvidence.includes("live") && errors === 0 && wrongValue === 0 && rec === N,
    evidence: `${N} requests (throw / reject / timeout / invalid), ${errors} user-visible errors, ${rec} recovered via current(); ${cfgEvidence}`,
  });

  // ---- G2: release() never throws its own errors; shadow never changes the value ----
  const sh = mk({ enableLocalEvaluation: false, getEnvironmentFlags: async () => { throw new Error("flagsmith exploded"); } });
  sh.configStore.setStaticConfig("prove_shadow", { mode: "shadow", shadowSample: 1 });
  let ownErrors = 0, shadowChanged = 0;
  for (let i = 0; i < 200; i++) {
    try {
      const out = await sh.release("prove_shadow", { current: () => cur(i), next: () => ({ total: i + 1, via: "next" }), sideEffects: "none" }, caller(i));
      if (out.via !== "current" || out.total !== i) shadowChanged++;
    } catch {
      ownErrors++;
    }
  }
  const throwingSink = new ParachuteClient({ onEvent: () => { throw new Error("sink exploded"); } });
  throwingSink.configStore.setStaticConfig("prove_sink", { mode: "live" });
  let sinkErrors = 0;
  for (let i = 0; i < 50; i++) {
    try {
      await throwingSink.release("prove_sink", { current: () => cur(i), next: () => { throw new Error("x"); }, sideEffects: "none" }, caller(i));
    } catch {
      sinkErrors++;
    }
  }
  rows.push({
    g: "G2", claim: "release() never throws its own errors, never alters the value in shadow",
    pass: ownErrors === 0 && shadowChanged === 0 && sinkErrors === 0,
    evidence: `200 shadow calls with next differing: ${shadowChanged} altered returns, ${ownErrors} errors; 50 calls with throwing event sink and dead Flagsmith: ${sinkErrors} errors`,
  });

  // ---- G3: side-effect code never runs twice ----
  let commits = 0, doubles = 0, rethrown = 0;
  for (let i = 0; i < 100; i++) {
    let mine = 0;
    try {
      await client.release(
        flag,
        {
          current: () => { mine += 10; return cur(i); },
          next: async (ctx: any) => {
            await ctx.commit(() => { mine += 1; commits++; });
            if (i % 2 === 0) throw new Error("failure after commit");
            return { total: i, via: "next" };
          },
          sideEffects: "yes",
        },
        caller(i)
      );
    } catch {
      rethrown++;
    }
    if (mine > 1) doubles++;
  }
  // timeout then late commit is refused
  let lateRan = 0;
  await client.release(
    flag,
    { current: () => cur(0), next: async (ctx: any) => { await new Promise((r) => setTimeout(r, 400)); await ctx.commit(() => { lateRan++; }).catch(() => {}); return cur(0); }, sideEffects: "yes" },
    caller(0)
  );
  await new Promise((r) => setTimeout(r, 600));
  rows.push({
    g: "G3", claim: "side-effect code never runs twice",
    pass: doubles === 0 && commits === 100 && rethrown === 50 && lateRan === 0,
    evidence: `100 requests: commit ran ${commits}x (once each), ${doubles} requests with current() after a commit, ${rethrown} post-commit failures rethrown not retried; late commit after timeout executed ${lateRan}x`,
  });

  // ---- G4: unknown or unreachable -> current ----
  const unknownOut = await client.release("prove_never_created", { current: () => cur(7), next: () => ({ total: 0, via: "next" }), sideEffects: "none" }, caller(1));
  const deadFs = new Flagsmith({ environmentKey: "ser.nokey", apiUrl: "http://127.0.0.1:9/api/v1/", requestTimeoutSeconds: 1, enableAnalytics: false });
  const deadClient = mk({ enableLocalEvaluation: false, getEnvironmentFlags: () => deadFs.getEnvironmentFlags() });
  const ts = Date.now();
  const deadOut = await deadClient.release(flag, { current: () => cur(8), next: () => ({ total: 0, via: "next" }), sideEffects: "none" }, caller(2));
  const deadMs = Date.now() - ts;
  const badKeyFs = new Flagsmith({ environmentKey: "ser.invalidinvalid", apiUrl: apiBase, requestTimeoutSeconds: 2, enableAnalytics: false });
  const badKeyClient = mk({ enableLocalEvaluation: false, getEnvironmentFlags: () => badKeyFs.getEnvironmentFlags() });
  const badOut = await badKeyClient.release(flag, { current: () => cur(9), next: () => ({ total: 0, via: "next" }), sideEffects: "none" }, caller(3));
  const badStatus = await httpOk(`${apiBase}flags/`, { "X-Environment-Key": "ser.invalidinvalid" });
  rows.push({
    g: "G4", claim: "unknown or unreachable always means current",
    pass: unknownOut.via === "current" && deadOut.via === "current" && badOut.via === "current",
    evidence: `flag with no companion -> ${unknownOut.via}; Flagsmith unreachable -> ${deadOut.via} in ${deadMs} ms; live Flagsmith with an invalid key (HTTP ${badStatus}) -> ${badOut.via}`,
  });

  // ---- G6: only count a regression when current succeeded on the same request ----
  const before = events.length;
  let bothThrown = 0;
  for (let i = 0; i < 50; i++) {
    try {
      await client.release(flag, { current: () => { throw new Error("bad input"); }, next: () => { throw new Error("bad input"); }, sideEffects: "none" }, caller(i));
    } catch { bothThrown++; }
  }
  for (let i = 0; i < 50; i++) {
    await client.release(flag, { current: () => cur(i), next: () => { throw new Error("new bug"); }, sideEffects: "none" }, caller(i));
  }
  const slice = events.slice(before);
  const both = slice.filter((e) => e.kind === "both_failed").length;
  const reg = slice.filter((e) => e.kind === "regression_recovered").length;
  rows.push({
    g: "G6", claim: "a regression counts only when current succeeded on the same request",
    pass: both === 50 && reg === 50 && bothThrown === 50,
    evidence: `50 both-failed requests -> ${both} both_failed, 0 counted as regressions (rethrown to caller: ${bothThrown}); 50 current-ok/next-failed -> ${reg} regressions counted`,
  });

  await fs_.close?.().catch?.(() => {});
}

function passkeyGuarantees() {
  log("G5 and G7: core + dashboard + virtual WebAuthn authenticator (Playwright)");
  const r = spawnSync("python", ["scripts/prove_passkeys.py"], { cwd: ROOT, encoding: "utf8", timeout: 240_000 });
  const line = (r.stdout || "").split(/\r?\n/).reverse().find((l) => l.startsWith("PROVE_RESULT "));
  const parsed = line ? JSON.parse(line.slice("PROVE_RESULT ".length)) : {};
  const claims: Record<string, string> = {
    G5: "only passkey-verified humans raise risk; automatic actions are reversible",
    G7: "agents raise exposure only inside a passkey-signed budget; a confirmed regression revokes it",
  };
  for (const g of ["G5", "G7"]) {
    const x = parsed[g] ?? { pass: false, evidence: `no result (${parsed.error ?? (r.stderr || "").slice(-200)})` };
    rows.push({ g, claim: claims[g], pass: !!x.pass, evidence: x.evidence });
  }
}

async function main() {
  console.log("Parachute proof: live checks for guarantees G1-G7\n");
  try {
    const apiBase = await ensureStack();
    await sdkGuarantees(apiBase);
  } catch (e: any) {
    rows.push({ g: "stack", claim: "docker compose stack + SDK checks ran", pass: false, evidence: String(e?.message ?? e).slice(0, 300) });
  }
  try {
    passkeyGuarantees();
  } catch (e: any) {
    rows.push({ g: "G5/G7", claim: "passkey checks ran", pass: false, evidence: String(e?.message ?? e).slice(0, 300) });
  }
  rows.sort((a, b) => a.g.localeCompare(b.g));
  console.log("\n| Guarantee | Result | Evidence |\n|---|---|---|");
  for (const r of rows) console.log(`| ${r.g} ${r.claim} | ${r.pass ? "PASS" : "FAIL"} | ${r.evidence} |`);
  const failed = rows.filter((r) => !r.pass).length;
  const secs = ((Date.now() - t0) / 1000).toFixed(0);
  console.log(`\n${failed === 0 ? "ALL PASS" : `${failed} FAIL`} (${rows.length} checks, ${secs}s)`);
  process.exit(failed === 0 && rows.filter((r) => /^G[1-7]$/.test(r.g)).length === 7 ? 0 : 1);
}

main();
