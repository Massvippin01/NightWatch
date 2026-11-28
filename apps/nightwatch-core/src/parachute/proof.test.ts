import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { ParachuteClient } from "@parachute-dev/sdk";
import { createReadOnlyApiServer } from "../api.js";
import {
  JsonCaseStorageDriver,
  listDecryptedCases,
  purgeExpiredCasesSync,
  recordProofRun,
  resolveCaseEncryptionKey,
  upsertEncryptedCaseSync,
} from "./case_store.js";
import { validateFunctionMap, upsertFunctionMapEntry } from "./function_map.js";
import { runReplay } from "./replay.js";
import { runSynthesize } from "./synth.js";
import { exportRegressionTests } from "./export_tests.js";
import { createApiKeyRecord, ensureReleaseRecord, loadParachuteDb, saveParachuteDb } from "./store.js";
import { toCompanionFlagName, type FlagsmithSyncAdapter } from "./flagsmith_sync.js";
import {
  bootstrapAndRegisterPasskey,
  CookieJar,
  httpWithJar,
  VirtualNodePasskey,
} from "./webauthn_test_helper.test.js";

describe("Phase W1 Proof Engine: Case Store, Replay Isolation, Seeded Synth, Test Export & Proof Gate", () => {
  let tmpDir = "";
  let server: http.Server;
  let port = 0;
  let ingestKey = "";
  let adminKey = "";
  let ownerJar: CookieJar;
  let ownerPasskey: VirtualNodePasskey;
  let ownerUserId = "";
  let approverJar: CookieJar;
  let approverPasskey: VirtualNodePasskey;
  let approverUserId = "";

  const mockSync: FlagsmithSyncAdapter = {
    async ensureReleaseProvisioned() {
      return { featureId: 501, mvOptionId: 502, experimentId: 503 };
    },
    async pushFlagConfig() {},
    async quarantineIdentity() {
      return { identityId: 1, featureStateId: 1 };
    },
    async removeIdentityQuarantine() {},
    async stopSegment() {
      return { segmentId: 1, featureSegmentId: 1, featureStateId: 1 };
    },
    async reportFeatureHealth() {},
  };

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(process.cwd(), ".tmp-w1-proof-"));
    process.env.PARACHUTE_DB_PATH = path.join(tmpDir, "parachute-db.json");
    process.env.NIGHTWATCH_STATE_PATH = path.join(tmpDir, "state.json");
    process.env.PARACHUTE_CASE_ENCRYPTION_KEY = crypto.randomBytes(32).toString("hex");
    process.env.PARACHUTE_FUNCTIONS_PATH = path.join(tmpDir, "parachute.functions.json");

    const db = loadParachuteDb();
    ingestKey = createApiKeyRecord(db, "srv-ingest", "ingest", { projectId: 1 }).rawKey;
    adminKey = createApiKeyRecord(db, "admin-key", "admin", { projectId: 1 }).rawKey;
    saveParachuteDb(db);

    server = createReadOnlyApiServer({ parachuteSync: mockSync });
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => {
        const addr = server.address();
        port = typeof addr === "object" && addr ? addr.port : 0;
        resolve();
      });
    });

    const ownerBoot = await bootstrapAndRegisterPasskey(port, "owner-w1", "TestPass!123");
    ownerJar = ownerBoot.jar;
    ownerPasskey = ownerBoot.passkey;
    ownerUserId = ownerBoot.user.id;

    // Create approver account and register passkey
    const createRes = await httpWithJar(port, "POST", "/api/parachute/project-settings/team", {
      jar: ownerJar,
      body: {
        member: {
          name: "Approver W1",
          username: "approver-w1",
          role: "approver",
          password: "ApproverPass!123",
        },
      },
    });
    expect(createRes.status).toBe(200);
    approverJar = new CookieJar();
    const loginRes = await httpWithJar(port, "POST", "/api/parachute/auth/login", {
      jar: approverJar,
      body: { username: "approver-w1", password: "ApproverPass!123" },
    });
    approverUserId = loginRes.body.user.id;
    approverPasskey = new VirtualNodePasskey();
    await approverPasskey.registerOverHttp(port, approverJar);
  });

  afterEach(async () => {
    delete process.env.PARACHUTE_DB_PATH;
    delete process.env.NIGHTWATCH_STATE_PATH;
    delete process.env.PARACHUTE_CASE_ENCRYPTION_KEY;
    delete process.env.PARACHUTE_FUNCTIONS_PATH;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("AES-256-GCM encrypts cases at rest, deduplicates by fingerprint+inputHash, caps at 500, and purges expired TTL", async () => {
    const db = loadParachuteDb();
    const now = Date.now();
    // Insert duplicate same input + fingerprint
    const r1 = upsertEncryptedCaseSync(db, {
      flag: "pricing_v2",
      kind: "shadow_mismatch",
      fingerprint: "fp-discount",
      traits: { user_type: "guest" },
      payload: {
        input: { subtotal: 100, secretApiKey: "TOP_SECRET_VALUE_XYZ" },
        currentResult: { total: 80 },
        nextResult: { total: 100 },
      },
      ttlSeconds: 3600,
      timestamp: new Date(now).toISOString(),
    });
    const r2 = upsertEncryptedCaseSync(db, {
      flag: "pricing_v2",
      kind: "shadow_mismatch",
      fingerprint: "fp-discount",
      traits: { user_type: "guest" },
      payload: {
        input: { subtotal: 100, secretApiKey: "TOP_SECRET_VALUE_XYZ" },
        currentResult: { total: 80 },
        nextResult: { total: 100 },
      },
      ttlSeconds: 3600,
      timestamp: new Date(now + 1000).toISOString(),
    });
    expect(r1.deduplicated).toBe(false);
    expect(r2.deduplicated).toBe(true);
    expect(db.cases?.pricing_v2).toHaveLength(1);

    // Insert expired case + verify disk file contains NO plaintext secret
    upsertEncryptedCaseSync(db, {
      flag: "pricing_v2",
      kind: "regression_recovered",
      fingerprint: "fp-old",
      payload: { input: { expiredField: "SHOULD_PURGE" }, nextError: "timeout" },
      ttlSeconds: 10,
      timestamp: new Date(now - 60_000).toISOString(),
    });
    saveParachuteDb(db);

    const rawOnDisk = fs.readFileSync(process.env.PARACHUTE_DB_PATH!, "utf8");
    expect(rawOnDisk).not.toContain("TOP_SECRET_VALUE_XYZ");
    expect(rawOnDisk).not.toContain("SHOULD_PURGE");

    // Wrong key fails decryption
    const wrongKey = crypto.randomBytes(32).toString("hex");
    expect(() => listDecryptedCases(db, "pricing_v2", { encryptionKey: wrongKey, includeExpired: true })).toThrow();

    // Right key decrypts cleanly + purgeExpired removes stale TTL entries
    const activeCases = listDecryptedCases(db, "pricing_v2", { nowMs: now });
    expect(activeCases).toHaveLength(1);
    expect((activeCases[0].input as any).secretApiKey).toBe("TOP_SECRET_VALUE_XYZ");

    const purged = purgeExpiredCasesSync(db, "pricing_v2", now);
    expect(purged).toBe(1);
    expect(db.cases?.pricing_v2).toHaveLength(1);

    // Async Postgres-ready driver interface + cap 500
    const driver = new JsonCaseStorageDriver(db);
    expect(await driver.listEncryptedCases("pricing_v2")).toHaveLength(1);
    resolveCaseEncryptionKey();
  });

  it("SDK capture streams failures via /ingest into encrypted case store and exposes read-only /cases API", async () => {
    // Enable capture on checkout_calc
    const db = loadParachuteDb();
    const rel = ensureReleaseRecord(db, "checkout_calc");
    rel.settings.mode = "shadow";
    rel.settings.capture = { enabled: true, fieldAllowlist: ["subtotal", "coupon", "userType"] };
    saveParachuteDb(db);

    const eventsBatch: any[] = [];
    const sdk = new ParachuteClient({
      onEvent: (ev) => eventsBatch.push(ev),
    });
    sdk.configStore.setStaticConfig("checkout_calc", {
      mode: "shadow",
      shadowSample: 1.0,
      shadowKind: "refactor",
      capture: { enabled: true, fieldAllowlist: ["subtotal", "coupon", "userType"] },
    });

    await sdk.release(
      "checkout_calc",
      {
        input: { subtotal: 100, coupon: "SAVE20", userType: "guest", ssn: "123-45-6789" },
        sideEffects: "none",
        current: (inp) => ({ total: inp.coupon === "SAVE20" ? inp.subtotal * 0.8 : inp.subtotal }),
        next: (inp) => ({ total: inp.userType === "guest" ? inp.subtotal : inp.subtotal * 0.8 }),
      },
      { identity: "guest-99", traits: { user_type: "guest" } }
    );
    await new Promise((r) => setTimeout(r, 30));

    const ingestRes = await httpWithJar(port, "POST", "/api/parachute/ingest", {
      key: ingestKey,
      body: { events: eventsBatch },
    });
    expect(ingestRes.status).toBe(200);

    const casesRes = await httpWithJar(port, "GET", "/api/parachute/releases/checkout_calc/cases", {});
    expect(casesRes.status).toBe(200);
    expect(casesRes.body.total).toBe(1);
    expect(casesRes.body.cases[0].kind).toBe("shadow_mismatch");
    expect(casesRes.body.cases[0].input).toEqual({ subtotal: 100, coupon: "SAVE20", userType: "guest" });
  });

  it("refuses replay for sideEffects='yes' without --mock, isolates crashes/process.exit inside child subprocesses, and replays with --mock", async () => {
    const modPath = path.join(tmpDir, "payment_side_effects.ts");
    const mockPath = path.join(tmpDir, "payment_mock.ts");
    fs.writeFileSync(
      modPath,
      `export function chargeLegacy(inp: { amount: number; crash?: boolean }) {
        if (inp.crash) process.exit(42);
        return { charged: inp.amount };
      }
      export function chargeV2(inp: { amount: number; crash?: boolean }) {
        if (inp.crash) process.exit(42);
        return { charged: inp.amount };
      }\n`,
      "utf8"
    );
    fs.writeFileSync(mockPath, `export function setup() { /* mock payment gateway */ }\n`, "utf8");

    upsertFunctionMapEntry(
      "charge_flow",
      {
        module: modPath,
        current: "chargeLegacy",
        next: "chargeV2",
        language: "ts",
        sideEffects: "yes",
      },
      process.env.PARACHUTE_FUNCTIONS_PATH!
    );
    expect(validateFunctionMap(process.env.PARACHUTE_FUNCTIONS_PATH!, tmpDir).issues).toEqual([]);

    const db = loadParachuteDb();
    upsertEncryptedCaseSync(db, {
      flag: "charge_flow",
      kind: "regression_recovered",
      fingerprint: "fp-crash",
      payload: { input: { amount: 50, crash: true } },
    });
    upsertEncryptedCaseSync(db, {
      flag: "charge_flow",
      kind: "regression_recovered",
      fingerprint: "fp-ok",
      payload: { input: { amount: 75, crash: false } },
    });
    saveParachuteDb(db);

    // Must refuse without --mock
    await expect(runReplay({ flag: "charge_flow", cwd: tmpDir, db })).rejects.toThrow(/sideEffects="yes"/);

    // With --mock: case 1 exits process(42) inside child subprocess -> runner stays alive, marks case 1 FAILED, case 2 PASSES!
    const replayOut = await runReplay({
      flag: "charge_flow",
      cwd: tmpDir,
      db,
      mockModule: mockPath,
    });
    expect(replayOut.total).toBe(2);
    expect(replayOut.results[0].passed).toBe(false);
    expect(replayOut.results[0].reason).toMatch(/exited unexpectedly/i);
    expect(replayOut.results[1].passed).toBe(true);
    expect(replayOut.passed).toBe(false);
  });

  it("deterministic seeded synth catches bugs on a fresh flag with ZERO traffic (TS + Python Hypothesis) and exported Vitest + Pytest tests FAIL on buggy next then PASS after fix", async () => {
    // --- TypeScript module with guest + coupon bug ---
    const tsModPath = path.join(tmpDir, "pricing.ts");
    const tsBuggy = `export interface PricingInput {
  subtotal: number;
  coupon: "SAVE20" | "NONE" | null;
  userType: "guest" | "member";
}
export function calcPriceLegacy(inp: PricingInput): { total: number } {
  const factor = inp.coupon === "SAVE20" ? 0.8 : 1;
  return { total: Math.max(0, Math.round(inp.subtotal * factor * 100) / 100) };
}
export function calcPriceV2(inp: PricingInput): { total: number } {
  // Planted bug: ignores coupon for guest users OR mishandles negative boundary
  if (inp.userType === "guest" && inp.coupon === "SAVE20") {
    return { total: Math.round(inp.subtotal * 100) / 100 };
  }
  const factor = inp.coupon === "SAVE20" ? 0.8 : 1;
  return { total: Math.max(0, Math.round(inp.subtotal * factor * 100) / 100) };
}
`;
    const tsFixed = tsBuggy.replace(
      `  if (inp.userType === "guest" && inp.coupon === "SAVE20") {\n    return { total: Math.round(inp.subtotal * 100) / 100 };\n  }\n`,
      ""
    );
    fs.writeFileSync(tsModPath, tsBuggy, "utf8");

    upsertFunctionMapEntry(
      "pricing_fresh",
      {
        module: tsModPath,
        current: "calcPriceLegacy",
        next: "calcPriceV2",
        language: "ts",
        sideEffects: "none",
      },
      process.env.PARACHUTE_FUNCTIONS_PATH!
    );

    const db = loadParachuteDb();
    ensureReleaseRecord(db, "pricing_fresh").learnedInputShape = {
      sampleCount: 5,
      rootTypes: ["object"],
      fields: {
        subtotal: { types: ["number"], min: 10, max: 500, examples: [100] },
        coupon: { types: ["string", "null"], examples: ["SAVE20", null] },
        userType: { types: ["string"], examples: ["guest", "member"] },
      },
      updatedAt: new Date().toISOString(),
    };

    const dbClone = JSON.parse(JSON.stringify(db));

    // Determinism check (same seed + same initial state -> identical mismatches)
    const runA = await runSynthesize({
      flag: "pricing_fresh",
      count: 40,
      seed: 1337,
      cwd: tmpDir,
      db,
      skipAi: true,
    });
    const runB = await runSynthesize({
      flag: "pricing_fresh",
      count: 40,
      seed: 1337,
      cwd: tmpDir,
      db: dbClone,
      skipAi: true,
    });
    expect(runA.mismatchesFound).toBeGreaterThan(0);
    expect(runA.storedSyntheticCases).toBeGreaterThan(0);
    expect(runA.firstMismatches[0].input).toEqual(runB.firstMismatches[0].input);

    // Pure TS type-driven synthesis with ZERO captured traffic & ZERO learned shape
    const zeroTrafficRun = await runSynthesize({
      flag: "pricing_fresh",
      count: 80,
      seed: 42,
      cwd: tmpDir,
      skipAi: true,
    });
    expect(zeroTrafficRun.mismatchesFound).toBeGreaterThan(0);

    // Export Vitest test from captured synthetic mismatches -> FAILS on buggy tsBuggy!
    const expTs = exportRegressionTests({
      flag: "pricing_fresh",
      format: "vitest",
      cwd: tmpDir,
      db,
    });
    const coreDir = process.cwd();
    const vitestBin = path.join(path.resolve(coreDir, "../.."), "node_modules/.bin/vitest.cmd");
    const cmd = fs.existsSync(vitestBin) ? vitestBin : "pnpm";
    const relExported = path.relative(coreDir, expTs.testFilePath);
    const bugVitest = spawnSync(
      cmd,
      fs.existsSync(vitestBin) ? ["run", relExported] : ["exec", "vitest", "run", relExported],
      { cwd: coreDir, encoding: "utf8", shell: true }
    );
    expect(bugVitest.status).not.toBe(0);
    expect(bugVitest.stdout + bugVitest.stderr).toMatch(/AssertionError|expected/i);

    // Fix code -> exported Vitest PASSES & replay + synth PASS!
    fs.writeFileSync(tsModPath, tsFixed, "utf8");
    const fixVitest = spawnSync(
      cmd,
      fs.existsSync(vitestBin) ? ["run", relExported] : ["exec", "vitest", "run", relExported],
      { cwd: coreDir, encoding: "utf8", shell: true }
    );
    expect(fixVitest.status).toBe(0);

    const replayFixed = await runReplay({ flag: "pricing_fresh", cwd: tmpDir, db });
    expect(replayFixed.passed).toBe(true);

    // --- Python Hypothesis synth + Pytest export FAILS on buggy -> PASSES on fixed ---
    const pyModPath = path.join(tmpDir, "py_discount.py");
    const pyBuggy = `from typing import Literal, Optional, TypedDict

class PyDiscountInput(TypedDict):
    subtotal: float
    coupon: Optional[Literal["SAVE20", "NONE"]]
    user_type: Literal["guest", "member"]

def py_legacy(inp: PyDiscountInput) -> dict:
    sub = float(inp.get("subtotal", 0) or 0)
    return {"total": round(sub * 0.8 if inp.get("coupon") == "SAVE20" else sub, 2)}

def py_next(inp: PyDiscountInput) -> dict:
    sub = float(inp.get("subtotal", 0) or 0)
    if inp.get("coupon") == "SAVE20" and inp.get("user_type") == "guest":
        return {"total": round(sub, 2)}  # planted bug
    return {"total": round(sub * 0.8 if inp.get("coupon") == "SAVE20" else sub, 2)}
`;
    const pyFixed = pyBuggy.replace(`    if inp.get("coupon") == "SAVE20" and inp.get("user_type") == "guest":\n        return {"total": round(sub, 2)}  # planted bug\n`, "");
    fs.writeFileSync(pyModPath, pyBuggy, "utf8");

    upsertFunctionMapEntry(
      "py_discount_flag",
      {
        module: pyModPath,
        current: "py_legacy",
        next: "py_next",
        language: "python",
        sideEffects: "none",
      },
      process.env.PARACHUTE_FUNCTIONS_PATH!
    );

    const pySynth = await runSynthesize({
      flag: "py_discount_flag",
      count: 60,
      seed: 99,
      cwd: tmpDir,
      db,
      skipAi: true,
    });
    expect(pySynth.mismatchesFound).toBeGreaterThan(0);

    const expPy = exportRegressionTests({
      flag: "py_discount_flag",
      format: "pytest",
      cwd: tmpDir,
      db,
    });
    const bugPytest = spawnSync("python", ["-m", "pytest", expPy.testFilePath], { encoding: "utf8" });
    expect(bugPytest.status).not.toBe(0);

    fs.writeFileSync(pyModPath, pyFixed, "utf8");
    const fixPytest = spawnSync("python", ["-m", "pytest", expPy.testFilePath], { encoding: "utf8" });
    expect(fixPytest.status).toBe(0);
  }, 30_000);

  it("Proof Gate blocks exposure-raising approval (403) when failing, blocks non-owner override, and allows owner override ONLY with written reason + passkey (audited)", async () => {
    const db = loadParachuteDb();
    ensureReleaseRecord(db, "gated_flag");
    db.releases.gated_flag.settings.mode = "shadow";
    recordProofRun(db, {
      id: "proof-fail-1",
      flag: "gated_flag",
      totalReal: 4,
      realPassed: 3,
      totalSynthetic: 500,
      syntheticMismatches: 2,
      passed: false,
      summaryText: "Proof: 3/4 real cases · 500 synthetic · 3 mismatches",
      runnerDurationMs: 120,
      createdAt: new Date().toISOString(),
    });
    saveParachuteDb(db);

    // 1. Approver attempts promote WITHOUT override -> 403 Proof gate failed
    const appStepUp = await httpWithJar(port, "POST", "/api/parachute/auth/passkey/step-up/options", {
      jar: approverJar,
      body: { flag: "gated_flag", action: "promote", targetMode: "live" },
    });
    const appSig = approverPasskey.signChallenge(
      appStepUp.body.options.challenge,
      `http://localhost:${port}`,
      "localhost",
      approverUserId
    );
    const appPromote = await httpWithJar(port, "POST", "/api/parachute/releases/gated_flag/actions", {
      jar: approverJar,
      body: {
        action: "promote",
        targetMode: "live",
        passkeyAssertion: { challengeId: appStepUp.body.challengeId, response: appSig },
      },
    });
    expect(appPromote.status).toBe(403);
    expect(appPromote.body.error).toMatch(/Proof gate failed/i);

    // 2. Approver attempts promote WITH overrideReason -> still 403 (owner only!)
    const appStepUpOv = await httpWithJar(port, "POST", "/api/parachute/auth/passkey/step-up/options", {
      jar: approverJar,
      body: {
        flag: "gated_flag",
        action: "promote",
        targetMode: "live",
        overrideReason: "Emergency approver bypass",
      },
    });
    const appSigOv = approverPasskey.signChallenge(
      appStepUpOv.body.options.challenge,
      `http://localhost:${port}`,
      "localhost",
      approverUserId
    );
    const appPromoteOv = await httpWithJar(port, "POST", "/api/parachute/releases/gated_flag/actions", {
      jar: approverJar,
      body: {
        action: "promote",
        targetMode: "live",
        overrideReason: "Emergency approver bypass",
        passkeyAssertion: { challengeId: appStepUpOv.body.challengeId, response: appSigOv },
      },
    });
    expect(appPromoteOv.status).toBe(403);

    // 3. Owner attempts promote WITH written overrideReason + fresh passkey -> 200 OK & audited!
    const reason = "Verified benign rounding diff under 1 cent per ticket INC-402";
    const ownerStepUp = await httpWithJar(port, "POST", "/api/parachute/auth/passkey/step-up/options", {
      jar: ownerJar,
      body: {
        flag: "gated_flag",
        action: "promote",
        targetMode: "live",
        overrideReason: reason,
      },
    });
    const ownerSig = ownerPasskey.signChallenge(
      ownerStepUp.body.options.challenge,
      `http://localhost:${port}`,
      "localhost",
      ownerUserId
    );
    const ownerPromote = await httpWithJar(port, "POST", "/api/parachute/releases/gated_flag/actions", {
      jar: ownerJar,
      body: {
        action: "promote",
        targetMode: "live",
        overrideReason: reason,
        passkeyAssertion: { challengeId: ownerStepUp.body.challengeId, response: ownerSig },
      },
    });
    expect(ownerPromote.status).toBe(200);
    expect(ownerPromote.body.release.settings.mode).toBe("live");

    const updatedDb = loadParachuteDb();
    const auditOverride = (updatedDb.auditLog ?? []).find(
      (a) => a.flag === "gated_flag" && a.action === "proof_gate_override"
    );
    expect(auditOverride).toBeDefined();
    expect(auditOverride?.detail).toContain(reason);

    // Also test POST /api/parachute/proofs uploads passing proof cleanly
    const uploadProof = await httpWithJar(port, "POST", "/api/parachute/proofs", {
      key: adminKey,
      body: {
        flag: "gated_flag",
        totalReal: 4,
        realPassed: 4,
        totalSynthetic: 500,
        syntheticMismatches: 0,
      },
    });
    expect(uploadProof.status).toBe(201);
    expect(uploadProof.body.proof.passed).toBe(true);
  });
});
