import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as http from "node:http";
import React from "react";
import { ParachuteClient } from "@parachute-dev/sdk";
import { ReleaseErrorBoundary } from "@parachute-dev/sdk/react";
import { createReadOnlyApiServer } from "../api.js";
import { createApiKeyRecord, loadParachuteDb, saveParachuteDb } from "./store.js";
import { toCompanionFlagName, type FlagsmithSyncAdapter } from "./flagsmith_sync.js";
import {
  bootstrapAndRegisterPasskey,
  CookieJar,
  httpWithJar,
  VirtualNodePasskey,
} from "./webauthn_test_helper.test.js";

function httpJson(
  port: number,
  method: string,
  reqPath: string,
  options: { key?: string; jar?: CookieJar; body?: any; headers?: Record<string, string> } = {}
): Promise<{ status: number; body: any }> {
  return httpWithJar(port, method, reqPath, options);
}

describe("Phase P2 Brain, Scoped Auth (G5), Escalation, Shadow Analytics & All Planted Bug E2E", () => {
  let tmpDir = "";
  let server: http.Server;
  let port = 0;
  let browserKey = "";
  let ingestKey = "";
  let agentKey = "";
  let adminKey = "";
  let ownerJar: CookieJar;
  let ownerPasskey: VirtualNodePasskey;
  let ownerUserId = "";

  async function approveSettings(
    p: number,
    flag: string,
    _actor: string,
    settings: Record<string, unknown>
  ) {
    const stepUp = await httpWithJar(p, "POST", "/api/parachute/auth/passkey/step-up/options", {
      jar: ownerJar,
      body: { flag, action: "settings_patch", settings },
    });
    if (stepUp.status !== 201) {
      throw new Error(`Step-up options failed: ${stepUp.status} ${JSON.stringify(stepUp.body)}`);
    }
    const resp = ownerPasskey.signChallenge(
      stepUp.body.options.challenge,
      `http://localhost:${p}`,
      "localhost",
      ownerUserId
    );
    return httpWithJar(p, "POST", `/api/parachute/releases/${encodeURIComponent(flag)}/settings`, {
      jar: ownerJar,
      body: {
        settings,
        passkeyAssertion: { challengeId: stepUp.body.challengeId, response: resp },
      },
    });
  }

  // Simulated Flagsmith environment document updated in real time by FlagsmithSyncAdapter
  const pushedConfigs = new Map<string, string>();
  const identityOverrides = new Map<string, { featureStateId: number; value: string }>();
  const segmentStops = new Map<string, Array<{ trait: string; value: string; valueJson: string }>>();
  const healthUpdates: Array<{ flag: string; status: string; reasonText: string }> = [];
  let seqId = 1;

  const mockSync: FlagsmithSyncAdapter = {
    async ensureReleaseProvisioned() {
      return { featureId: 101, mvOptionId: 202, experimentId: 303 };
    },
    async pushFlagConfig(flag, _fid, configJson) {
      pushedConfigs.set(toCompanionFlagName(flag), configJson);
    },
    async quarantineIdentity({ flag, identity, reason, expiresAt }) {
      const cf = toCompanionFlagName(flag);
      const id = seqId++;
      identityOverrides.set(`${cf}:${identity}`, {
        featureStateId: id,
        value: JSON.stringify({ mode: "off", quarantine: true, reason, expiresAt }),
      });
      return { identityId: id, featureStateId: id };
    },
    async removeIdentityQuarantine({ flag, featureStateId }) {
      const cf = toCompanionFlagName(flag);
      for (const [k, v] of identityOverrides.entries()) {
        if (k.startsWith(`${cf}:`) && v.featureStateId === featureStateId) {
          identityOverrides.delete(k);
        }
      }
    },
    async stopSegment({ flag, trait, value, reason }) {
      const cf = toCompanionFlagName(flag);
      const list = segmentStops.get(cf) ?? [];
      list.push({
        trait,
        value,
        valueJson: JSON.stringify({ mode: "off", quarantine: true, reason }),
      });
      segmentStops.set(cf, list);
      const id = seqId++;
      return { segmentId: id, featureStateId: id + 100, featureSegmentId: id + 200 };
    },
    async removeSegmentStop() { },
    async reportFeatureHealth(p) {
      healthUpdates.push(p);
    },
  };

  function makeLocalEvalSdkFlagsmith() {
    return {
      enableLocalEvaluation: true,
      getIdentityFlags: async (identifier: string, traits?: Record<string, string | number | boolean>) => ({
        getFeatureValue: (flag: string) => {
          const ov = identityOverrides.get(`${flag}:${identifier}`);
          if (ov) return ov.value;
          const segs = segmentStops.get(flag) ?? [];
          for (const s of segs) {
            if (traits && traits[s.trait] !== undefined && String(traits[s.trait]) === s.value) {
              return s.valueJson;
            }
          }
          return pushedConfigs.get(flag) ?? JSON.stringify({ mode: "off" });
        },
      }),
    };
  }

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nw-p2-brain-"));
    process.env.STATE_FILE_PATH = path.join(tmpDir, "state.json");
    process.env.PARACHUTE_DB_PATH = path.join(tmpDir, "parachute-db.json");
    pushedConfigs.clear();
    identityOverrides.clear();
    segmentStops.clear();
    healthUpdates.length = 0;

    const db = loadParachuteDb();
    browserKey = createApiKeyRecord(db, "sdk-browser", "browser").rawKey;
    ingestKey = createApiKeyRecord(db, "sdk-ingest", "ingest").rawKey;
    agentKey = createApiKeyRecord(db, "parachute-agent", "agent").rawKey;
    adminKey = createApiKeyRecord(db, "human-admin", "admin").rawKey;
    saveParachuteDb(db);

    server = createReadOnlyApiServer({ parachuteSync: mockSync });
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => {
        port = (server.address() as any).port;
        resolve();
      });
    });

    const boot = await bootstrapAndRegisterPasskey(port, "alice", "alice-owner-pass");
    ownerJar = boot.jar;
    ownerPasskey = boot.passkey;
    ownerUserId = boot.user.id;
  });

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    delete process.env.STATE_FILE_PATH;
    delete process.env.PARACHUTE_DB_PATH;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("enforces G5 human-proof control (a)-(g): no localhost/approver spoofing, WebAuthn binding, single-use replay, and role checks", async () => {
    // (a) Local script calling /confirmations or localhost body.approver without session -> 403 / 401
    const legacyConf = await httpJson(port, "POST", "/api/parachute/releases/pay_v2/confirmations", {
      body: { approver: "Owner", action: "settings_patch", settings: { mode: "live" } },
    });
    expect(legacyConf.status).toBe(403);

    const localhostNoSession = await httpJson(port, "POST", "/api/parachute/releases/pay_v2/settings", {
      body: { approver: "Owner", settings: { mode: "live" } },
    });
    expect(localhostNoSession.status).toBe(401);

    // (b) Admin key ALONE (even with approver name) CANNOT raise risk -> 403!
    const adminAloneSettings = await httpJson(port, "POST", "/api/parachute/releases/pay_v2/settings", {
      key: adminKey,
      body: { approver: "alice", settings: { mode: "live", timeoutMs: 300 } },
    });
    expect(adminAloneSettings.status).toBe(403);
    expect(adminAloneSettings.body.error).toContain("G5 violation");

    const adminAlonePromote = await httpJson(port, "POST", "/api/parachute/releases/pay_v2/actions", {
      key: adminKey,
      body: { action: "promote", approver: "alice", targetMode: "released" },
    });
    expect(adminAlonePromote.status).toBe(403);

    // (c) Valid logged-in owner session + CSRF WITHOUT passkey assertion -> 403!
    const sessionNoPasskey = await httpWithJar(port, "POST", "/api/parachute/releases/pay_v2/settings", {
      jar: ownerJar,
      body: { settings: { mode: "live", timeoutMs: 300 } },
    });
    expect(sessionNoPasskey.status).toBe(403);
    expect(sessionNoPasskey.body.error).toContain("G5 violation");

    // Also verify missing CSRF header with valid session cookie is rejected -> 403
    const csrfMissing = await httpJson(port, "POST", "/api/parachute/releases/pay_v2/actions", {
      headers: { Cookie: ownerJar.toCookieHeader() },
      body: { action: "lower_mode" },
    });
    expect(csrfMissing.status).toBe(403);

    // (d) Bound WebAuthn assertion for change A CANNOT approve change B -> 403!
    const changeAStepUp = await httpWithJar(port, "POST", "/api/parachute/auth/passkey/step-up/options", {
      jar: ownerJar,
      body: { flag: "pay_v2", action: "settings_patch", settings: { mode: "live", timeoutMs: 300 } },
    });
    expect(changeAStepUp.status).toBe(201);
    const assertForA = ownerPasskey.signChallenge(
      changeAStepUp.body.options.challenge,
      `http://localhost:${port}`,
      "localhost",
      ownerUserId
    );

    const wrongChangeRes = await httpWithJar(port, "POST", "/api/parachute/releases/pay_v2/settings", {
      jar: ownerJar,
      body: {
        settings: { mode: "released", timeoutMs: 300 },
        passkeyAssertion: { challengeId: changeAStepUp.body.challengeId, response: assertForA },
      },
    });
    expect(wrongChangeRes.status).toBe(403);
    expect(wrongChangeRes.body.error).toContain("mismatch");

    // (g) Using exact matching change A -> 200 applied & audited!
    const exactMatchRes = await httpWithJar(port, "POST", "/api/parachute/releases/pay_v2/settings", {
      jar: ownerJar,
      body: {
        settings: { mode: "live", timeoutMs: 300 },
        passkeyAssertion: { challengeId: changeAStepUp.body.challengeId, response: assertForA },
      },
    });
    expect(exactMatchRes.status).toBe(200);
    expect(exactMatchRes.body.settings.version).toBe(2);
    expect(JSON.parse(pushedConfigs.get("pc_pay_v2")!).mode).toBe("live");
    expect(pushedConfigs.has("pay_v2")).toBe(false);

    // (e) Replaying exact same single-use assertion after lowering back to off (identical bindingHash!) -> 403!
    const revertOffRes = await httpWithJar(port, "POST", "/api/parachute/releases/pay_v2/actions", {
      jar: ownerJar,
      body: { action: "lower_mode", targetMode: "off", reason: "reset for replay check" },
    });
    expect(revertOffRes.status).toBe(200);

    const replayRes = await httpWithJar(port, "POST", "/api/parachute/releases/pay_v2/settings", {
      jar: ownerJar,
      body: {
        settings: { mode: "live", timeoutMs: 300 },
        passkeyAssertion: { challengeId: changeAStepUp.body.challengeId, response: assertForA },
      },
    });
    expect(replayRes.status).toBe(403);
    expect(replayRes.body.error).toContain("Replayed");

    // Re-promote cleanly to live using a fresh assertion for the remainder of the test
    const freshStepUp = await httpWithJar(port, "POST", "/api/parachute/auth/passkey/step-up/options", {
      jar: ownerJar,
      body: { flag: "pay_v2", action: "settings_patch", settings: { mode: "live", timeoutMs: 300 } },
    });
    expect(freshStepUp.status).toBe(201);
    const freshAssert = ownerPasskey.signChallenge(
      freshStepUp.body.options.challenge,
      `http://localhost:${port}`,
      "localhost",
      ownerUserId
    );
    const freshApply = await httpWithJar(port, "POST", "/api/parachute/releases/pay_v2/settings", {
      jar: ownerJar,
      body: {
        settings: { mode: "live", timeoutMs: 300 },
        passkeyAssertion: { challengeId: freshStepUp.body.challengeId, response: freshAssert },
      },
    });
    expect(freshApply.status).toBe(200);

    // (f) Viewer with valid registered passkey CANNOT obtain step-up or raise risk -> 403!
    const createViewerRes = await httpWithJar(port, "POST", "/api/parachute/project-settings/team", {
      jar: ownerJar,
      body: { member: { username: "bob", name: "Bob", password: "bob-password", role: "viewer" } },
    });
    expect(createViewerRes.status).toBe(200);
    const viewerJar = new CookieJar();
    const viewerLogin = await httpWithJar(port, "POST", "/api/parachute/auth/login", {
      jar: viewerJar,
      body: { username: "bob", password: "bob-password" },
    });
    expect(viewerLogin.status).toBe(200);
    const viewerPasskey = new VirtualNodePasskey();
    await viewerPasskey.registerOverHttp(port, viewerJar);

    const viewerStepUp = await httpWithJar(port, "POST", "/api/parachute/auth/passkey/step-up/options", {
      jar: viewerJar,
      body: { flag: "pay_v2", action: "promote", targetMode: "released" },
    });
    expect(viewerStepUp.status).toBe(403);

    // Non-owner cannot change their own role to owner -> 403
    const selfEscalate = await httpWithJar(port, "POST", "/api/parachute/project-settings/team", {
      jar: viewerJar,
      body: { memberId: viewerLogin.body.user.id, role: "owner" },
    });
    expect(selfEscalate.status).toBe(403);

    // Unauthenticated, browser, or ingest key cannot modify actions or settings
    expect(
      (await httpJson(port, "POST", "/api/parachute/ingest", { body: { events: [] } })).status
    ).toBe(401);
    for (const k of [browserKey, ingestKey]) {
      expect(
        (
          await httpJson(port, "POST", "/api/parachute/releases/pay_v2/actions", {
            key: k,
            body: { action: "lower_mode" },
          })
        ).status
      ).toBe(403);
    }

    // Agent key CANNOT raise risk (promote / raise_risk / live->released / unquarantine / loosen threshold)
    for (const attempt of [
      { path: "/api/parachute/releases/pay_v2/actions", body: { action: "promote", targetMode: "released" } },
      { path: "/api/parachute/releases/pay_v2/actions", body: { action: "unquarantine", identity: "u1" } },
      { path: "/api/parachute/releases/pay_v2/settings", body: { settings: { mode: "released" } } },
      { path: "/api/parachute/releases/pay_v2/settings", body: { settings: { autoActions: { confirmedUsers: 10 } } } },
    ]) {
      const blocked = await httpJson(port, "POST", attempt.path, { key: agentKey, body: attempt.body });
      expect(blocked.status).toBe(403);
      expect(blocked.body.error).toContain("G5 violation");
    }

    // Agent key CAN lower risk (live -> shadow); undo to raise back requires passkey assertion!
    const lowerRes = await httpJson(port, "POST", "/api/parachute/releases/pay_v2/actions", {
      key: agentKey,
      body: { action: "lower_mode", reason: "agent detected anomaly" },
    });
    expect(lowerRes.status).toBe(200);
    expect(lowerRes.body.release.settings.mode).toBe("shadow");
    expect(lowerRes.body.release.healthStatus).toBe("unhealthy");

    // Admin alone cannot undo back to live -> 403
    expect(
      (
        await httpJson(port, "POST", "/api/parachute/releases/pay_v2/settings/undo", {
          key: adminKey,
          body: { approver: "alice" },
        })
      ).status
    ).toBe(403);

    const undoStepUp = await httpWithJar(port, "POST", "/api/parachute/auth/passkey/step-up/options", {
      jar: ownerJar,
      body: { flag: "pay_v2", action: "settings_undo", targetMode: "live" },
    });
    expect(undoStepUp.status).toBe(201);
    const undoAssert = ownerPasskey.signChallenge(
      undoStepUp.body.options.challenge,
      `http://localhost:${port}`,
      "localhost",
      ownerUserId
    );
    const undoRes = await httpWithJar(port, "POST", "/api/parachute/releases/pay_v2/settings/undo", {
      jar: ownerJar,
      body: { passkeyAssertion: { challengeId: undoStepUp.body.challengeId, response: undoAssert } },
    });
    expect(undoRes.status).toBe(200);
    expect(undoRes.body.settings.mode).toBe("live");
    expect(undoRes.body.settings.version).toBe(6);

    // Audit trail captures +passkey verification
    const auditRes = await httpWithJar(port, "GET", "/api/parachute/audit?flag=pay_v2", {
      jar: ownerJar,
    });
    expect(auditRes.status).toBe(200);
    expect(JSON.stringify(auditRes.body.entries)).toContain("owner+passkey");
  });

  it("E2E Bug 1 (guest crash) + G6 (both_failed) + telemetry metrics", async () => {
    await approveSettings(port, "checkout_v2", "alice", {
      mode: "live",
      timeoutMs: 300,
      autoActions: {
        confirmedUsers: 3,
        regressionRatePct: 5,
        minRateSamples: 20,
        mismatchRatePct: 20,
        quarantineTtlSeconds: 86400,
        quarantineCap: 1000,
        segmentTraits: ["user_type", "platform"],
      },
    });

    const sdk = new ParachuteClient({
      ingestUrl: `http://127.0.0.1:${port}/api/parachute/ingest`,
      apiKey: ingestKey,
      localEvaluation: true,
      flagsmith: makeLocalEvalSdkFlagsmith(),
      flushIntervalMs: 0,
    });

    const callCheckout = (identity: string, isGuest: boolean, bothBad = false) =>
      sdk.release(
        "checkout_v2",
        {
          sideEffects: "none",
          current: () => {
            if (bothBad) throw new Error("invalid cart input");
            return { ok: true, engine: "current", total: 100 };
          },
          next: () => {
            if (bothBad) throw new Error("invalid cart input");
            if (isGuest) {
              const cfg: any = undefined;
              return { ok: true, engine: "next", total: cfg.discount_code };
            }
            return { ok: true, engine: "next", total: 95 };
          },
        },
        { identity, traits: { user_type: isGuest ? "guest" : "logged_in", platform: "web" } }
      );

    const tGuest0 = performance.now();
    // G6: "both failed" throws caller's error and counts NOTHING
    const tBoth0 = performance.now();
    await expect(callCheckout("bad-input-user", false, true)).rejects.toThrow("invalid cart input");
    await sdk.drain();
    const bothMs = performance.now() - tBoth0;
    let relRes = await httpJson(port, "GET", "/api/parachute/releases/checkout_v2");
    expect(relRes.body.release.metrics.bothFailedCount).toBe(1);
    expect(relRes.body.release.metrics.usersSaved).toBe(0);
    expect(relRes.body.release.quarantines).toHaveLength(0);

    // Healthy logged-in users succeed on next()
    expect((await callCheckout("auth-1", false)).engine).toBe("next");
    expect((await callCheckout("auth-2", false)).engine).toBe("next");

    // 1st guest gets old result (200/current) & is quarantined!
    const tGuestCrash0 = performance.now();
    const g1 = await callCheckout("guest-1", true);
    expect(g1.engine).toBe("current");
    await sdk.drain();
    expect(identityOverrides.has("pc_checkout_v2:guest-1")).toBe(true);
    expect(identityOverrides.has("checkout_v2:guest-1")).toBe(false);

    // Next request for guest-1 runs current() directly (quarantined)
    const g1Again = await callCheckout("guest-1", true);
    expect(g1Again.engine).toBe("current");

    // 2nd & 3rd distinct guests hit crash -> 3rd triggers segment isolation stopping user_type=guest ONLY
    expect((await callCheckout("guest-2", true)).engine).toBe("current");
    expect((await callCheckout("guest-3", true)).engine).toBe("current");
    await sdk.drain();
    const guestMs = performance.now() - tGuestCrash0;

    relRes = await httpJson(port, "GET", "/api/parachute/releases/checkout_v2");
    const rel = relRes.body.release;
    expect(rel.metrics.usersSaved).toBe(3);
    expect(rel.metrics.usersHarmed).toBe(0);
    expect(rel.segmentStops.some((s: any) => s.trait === "user_type" && s.value === "guest")).toBe(true);
    expect(rel.settings.mode).toBe("live"); // still live for non-guests!
    expect(rel.healthStatus).toBe("unhealthy");
    expect(rel.healthReason).toContain("guest");

    // Verify 4th unseen guest automatically receives current() via segment override & logged-in still gets next()
    expect((await callCheckout("guest-4", true)).engine).toBe("current");
    expect((await callCheckout("auth-3", false)).engine).toBe("next");
    // eslint-disable-next-line no-console
    console.log(`E2E_BUG guest-crash harmed=${rel.metrics.usersHarmed} ms=${guestMs.toFixed(1)} | both-failed harmed=0 ms=${bothMs.toFixed(1)} (total ${(performance.now() - tGuest0).toFixed(1)}ms)`);
  });

  it("E2E Bugs 2-5 (wrong-price shadow w/ 5 diffs, slow timeout, post-commit no double charge, React crash)", async () => {
    // 1. Wrong price in shadow mode: 0 harmed, groups by trait combo, caps at 5 diffs, records noise
    await approveSettings(port, "pricing_v2", "alice", {
      mode: "shadow",
      shadowSample: 1,
      calibrationSample: 1,
    });

    const sdk = new ParachuteClient({
      ingestUrl: `http://127.0.0.1:${port}/api/parachute/ingest`,
      apiKey: ingestKey,
      localEvaluation: true,
      flagsmith: makeLocalEvalSdkFlagsmith(),
      rng: () => 0,
      flushIntervalMs: 0,
    });

    const tWrong0 = performance.now();
    for (let i = 0; i < 7; i++) {
      const priceOut = await sdk.release(
        "pricing_v2",
        {
          sideEffects: "none",
          current: () => ({ total: 116.99, ts: Date.now() + i }),
          next: () => ({ total: 999.99, ts: Date.now() + 5000 + i }),
        },
        { identity: `sh-${i}`, traits: { coupon: "LOYALTY10", user_type: "guest", secretEmail: "u@test.com" } }
      );
      expect(priceOut.total).toBe(116.99);
    }
    await sdk.drain();
    const wrongPriceMs = performance.now() - tWrong0;
    const shRel = (await httpJson(port, "GET", "/api/parachute/releases/pricing_v2")).body.release;
    expect(shRel.metrics.usersHarmed).toBe(0);
    expect(shRel.shadowAnalytics.mismatchRate).toBe(1);
    expect(shRel.shadowAnalytics.mismatchGroups).toHaveLength(1);
    expect(shRel.shadowAnalytics.mismatchGroups[0].count).toBe(7);
    expect(shRel.shadowAnalytics.mismatchGroups[0].examples).toHaveLength(5); // capped at 5 redacted examples
    expect(String(shRel.shadowAnalytics.mismatchGroups[0].traits.secretEmail)).toContain("[REDACTED");

    // 2. Slow bug: timeoutMs AbortSignal falls back to current()
    await approveSettings(port, "slow_api", "alice", { mode: "live", timeoutMs: 25 });
    const tSlow0 = performance.now();
    const slowOut = await sdk.release(
      "slow_api",
      {
        sideEffects: "none",
        current: () => "fast-old",
        next: async (ctx) => {
          await new Promise<void>((resolve) => {
            const t = setTimeout(resolve, 150);
            ctx.signal.addEventListener("abort", () => {
              clearTimeout(t);
              resolve();
            });
          });
          return "slow-new";
        },
      },
      { identity: "slow-u1" }
    );
    expect(slowOut).toBe("fast-old");
    await sdk.drain();
    const slowMs = performance.now() - tSlow0;
    const slowRel = (await httpJson(port, "GET", "/api/parachute/releases/slow_api")).body.release;
    expect(slowRel.metrics.usersSaved).toBe(1);
    expect(slowRel.metrics.usersHarmed).toBe(0);

    // 3. Post-commit failure: charge runs ONCE, throws, quarantines, feeds escalation
    await approveSettings(port, "charge_v2", "alice", {
      mode: "live",
      autoActions: {
        confirmedUsers: 2,
        regressionRatePct: 50,
        minRateSamples: 20,
        mismatchRatePct: 20,
        quarantineTtlSeconds: 60,
        quarantineCap: 1000,
        segmentTraits: [],
      },
    });
    let chargeCount = 0;
    const tPc0 = performance.now();
    for (let i = 1; i <= 2; i++) {
      await expect(
        sdk.release(
          "charge_v2",
          {
            sideEffects: "yes",
            current: () => "old-charge-fallback",
            next: async (ctx) => {
              await ctx.commit(() => {
                chargeCount++;
              });
              throw new Error("receipt webhook failed after charge");
            },
          },
          { identity: `pc-${i}` }
        )
      ).rejects.toThrow("receipt webhook failed after charge");
    }
    await sdk.drain();
    const postCommitMs = performance.now() - tPc0;
    expect(chargeCount).toBe(2); // never double charged!
    const pcRel = (await httpJson(port, "GET", "/api/parachute/releases/charge_v2")).body.release;
    expect(pcRel.metrics.postCommitCount).toBe(2);
    expect(pcRel.metrics.usersHarmed).toBe(2);
    expect(pcRel.settings.mode).toBe("shadow"); // lowered mode live -> shadow when no single segment isolated

    // 4. React crash -> ReleaseErrorBoundary reports ui_crash_recovered
    await approveSettings(port, "banner_ui", "alice", { mode: "live" });
    const tUi0 = performance.now();
    const instance = new ReleaseErrorBoundary({
      flag: "banner_ui",
      mode: "live",
      current: React.createElement("div", null, "Old Banner"),
      next: React.createElement("div", null, "New Banner"),
      identity: "ui-u1",
      onEvent: (ev) => sdk.eventQueue.enqueue(ev),
    });
    const derived = ReleaseErrorBoundary.getDerivedStateFromError();
    expect(derived.hasError).toBe(true);
    instance.state = derived;
    expect(instance.render()).toEqual(instance.props.current);
    instance.componentDidCatch(new Error("render crash"));
    await sdk.drain();
    const uiMs = performance.now() - tUi0;
    const uiRel = (await httpJson(port, "GET", "/api/parachute/releases/banner_ui")).body.release;
    expect(uiRel.metrics.usersSaved).toBe(1);
    expect(uiRel.metrics.usersHarmed).toBe(0);
    // eslint-disable-next-line no-console
    console.log(`E2E_BUGS_2_5 wrong-price=${wrongPriceMs.toFixed(1)}ms(harm=${shRel.metrics.usersHarmed}) slow=${slowMs.toFixed(1)}ms(harm=${slowRel.metrics.usersHarmed}) post-commit=${postCommitMs.toFixed(1)}ms(harm=${pcRel.metrics.usersHarmed}) react-crash=${uiMs.toFixed(1)}ms(harm=${uiRel.metrics.usersHarmed})`);
  });

  it("handles async_post_return_error + regressionRatePct rate escalation + expiry cleanup sweep", async () => {
    await approveSettings(port, "async_flag", "alice", {
      mode: "live",
      autoActions: {
        confirmedUsers: 50,
        regressionRatePct: 10,
        minRateSamples: 10,
        mismatchRatePct: 20,
        quarantineTtlSeconds: -1, // already expired upon next sweep
        quarantineCap: 1000,
        segmentTraits: ["user_type"],
      },
    });

    // 10 live executions + 2 async_post_return_error (2/12 = 16.7%): anytime-valid SPRT avoids false alarm at n=12, k=2!
    const events: any[] = [];
    for (let i = 0; i < 10; i++) {
      events.push({ flag: "async_flag", kind: "execution", mode: "live", identity: `ex-${i}` });
    }
    events.push({
      flag: "async_flag",
      kind: "async_post_return_error",
      mode: "live",
      identity: "a1",
      errorMessage: "background queue error",
    });
    events.push({
      flag: "async_flag",
      kind: "async_post_return_error",
      mode: "live",
      identity: "a2",
      errorMessage: "background queue error",
    });

    const ingestRes = await httpJson(port, "POST", "/api/parachute/ingest", {
      key: ingestKey,
      body: { events },
    });
    expect(ingestRes.status).toBe(200);
    expect(ingestRes.body.escalatedFlags).not.toContain("async_flag");

    // Adding sustained failures pushes Mixture SPRT E-value >= 100 and triggers anytime-valid rate escalation cleanly
    const burstEvents: any[] = [];
    for (let i = 3; i <= 14; i++) {
      burstEvents.push({
        flag: "async_flag",
        kind: "async_post_return_error",
        mode: "live",
        identity: `a${i}`,
        errorMessage: "background queue error",
      });
    }
    const burstRes = await httpJson(port, "POST", "/api/parachute/ingest", {
      key: ingestKey,
      body: { events: burstEvents },
    });
    expect(burstRes.status).toBe(200);
    expect(burstRes.body.escalatedFlags).toContain("async_flag");

    let rel = (await httpJson(port, "GET", "/api/parachute/releases/async_flag")).body.release;
    expect(rel.metrics.asyncPostReturnCount).toBe(14);
    expect(rel.settings.mode).toBe("shadow"); // lowered live -> shadow due to rate rule
    expect(rel.healthStatus).toBe("unhealthy");

    // Sweep expires TTL quarantines
    const sweepRes = await httpJson(port, "POST", "/api/parachute/sweep", {
      key: agentKey,
      body: { flag: "async_flag" },
    });
    expect(sweepRes.status).toBe(200);
    rel = (await httpJson(port, "GET", "/api/parachute/releases/async_flag")).body.release;
    expect(rel.quarantines).toHaveLength(0);
  });

  it("enforces quarantine expiry cleanup and per-flag override cap escalation + droppedEvents warning", async () => {
    await approveSettings(port, "cap_flag", "alice", {
      mode: "live",
      autoActions: {
        confirmedUsers: 99,
        regressionRatePct: 99,
        minRateSamples: 999,
        mismatchRatePct: 20,
        quarantineTtlSeconds: 1,
        quarantineCap: 3,
        segmentTraits: ["user_type"],
      },
    });

    const res = await httpJson(port, "POST", "/api/parachute/ingest", {
      key: ingestKey,
      body: {
        droppedCount: 4,
        events: [
          { flag: "cap_flag", kind: "regression_recovered", identity: "c1", errorMessage: "e" },
          { flag: "cap_flag", kind: "regression_recovered", identity: "c2", errorMessage: "e" },
          { flag: "cap_flag", kind: "regression_recovered", identity: "c3", errorMessage: "e" },
          { flag: "cap_flag", kind: "regression_recovered", identity: "c4", errorMessage: "e" },
        ],
      },
    });
    expect(res.status).toBe(200);
    const rel = (await httpJson(port, "GET", "/api/parachute/releases/cap_flag")).body.release;
    // Cap is 3 -> 4th regression escalated to lowering mode (and cleaned quarantines) instead of growing overrides past 3!
    expect(rel.quarantines.length).toBeLessThanOrEqual(3);
    expect(rel.settings.mode).toBe("shadow");
    expect(rel.metrics.droppedEvents).toBe(4);

    // Dashboard /api/rollouts exposes totalDroppedEvents > 0
    const rolloutsRes = await httpJson(port, "GET", "/api/rollouts");
    expect(rolloutsRes.status).toBe(200);
    expect(rolloutsRes.body.totalDroppedEvents).toBe(4);
  });

  it("Gap 1 Trust Boundary: forged browser events from 500 fake identities cause 0 segment/global actions + rate limit + project ownership", async () => {
    await approveSettings(port, "browser_ui_flag", "alice", {
      mode: "live",
      autoActions: {
        confirmedUsers: 3,
        regressionRatePct: 5,
        minRateSamples: 10,
        mismatchRatePct: 20,
        quarantineTtlSeconds: 86400,
        quarantineCap: 1000,
        segmentTraits: ["user_type"],
      },
    });

    // 1. Send 500 forged browser ui_crash_recovered events across 500 distinct fake identities (guest trait)
    for (let b = 0; b < 5; b++) {
      const batch = Array.from({ length: 100 }, (_, i) => ({
        flag: "browser_ui_flag",
        kind: "ui_crash_recovered",
        mode: "live",
        identity: `fake-browser-${b * 100 + i}`,
        traits: { user_type: "guest" },
        errorMessage: "forged UI error",
      }));
      const bRes = await httpJson(port, "POST", "/api/parachute/ingest", {
        key: browserKey,
        body: { events: batch },
      });
      expect(bRes.status).toBe(200);
      expect(bRes.body.trustLevel).toBe("browser");
    }

    let rel = (await httpJson(port, "GET", "/api/parachute/releases/browser_ui_flag")).body.release;
    // Quarantined only per-identity; ZERO segment stops and mode STILL live (0 global actions)!
    expect(rel.quarantines).toHaveLength(500);
    expect(rel.segmentStops).toHaveLength(0);
    expect(rel.settings.mode).toBe("live");
    expect(rel.metrics.browserOnlyEvents).toBe(500);

    // 2. When a corroborating server-side regression hits the SAME flag within 10m -> escalates cleanly!
    const corrRes = await httpJson(port, "POST", "/api/parachute/ingest", {
      key: ingestKey,
      body: {
        events: [
          {
            flag: "browser_ui_flag",
            kind: "regression_recovered",
            mode: "live",
            identity: "srv-guest-1",
            traits: { user_type: "guest" },
            errorMessage: "server crash matching flag",
          },
        ],
      },
    });
    expect(corrRes.status).toBe(200);
    rel = (await httpJson(port, "GET", "/api/parachute/releases/browser_ui_flag")).body.release;
    expect(rel.segmentStops.length + (rel.settings.mode === "shadow" ? 1 : 0)).toBeGreaterThan(0);

    // 3. Per-identity rate limit (30 events/min/identity): 31st event for same identity -> 429
    const floodOk = await httpJson(port, "POST", "/api/parachute/ingest", {
      key: browserKey,
      body: {
        events: Array.from({ length: 30 }, () => ({
          flag: "browser_ui_flag",
          kind: "execution",
          identity: "flood-user-1",
        })),
      },
    });
    expect(floodOk.status).toBe(200);
    const floodBlocked = await httpJson(port, "POST", "/api/parachute/ingest", {
      key: browserKey,
      body: {
        events: [{ flag: "browser_ui_flag", kind: "execution", identity: "flood-user-1" }],
      },
    });
    expect(floodBlocked.status).toBe(429);
    expect(floodBlocked.body.rateLimited).toBe(true);

    // 4. Project ownership & allowedFlags isolation -> 403 Forbidden
    const proj2KeyRes = await httpJson(port, "POST", "/api/parachute/keys", {
      key: adminKey,
      body: { name: "other-project", scope: "ingest", projectId: 2 },
    });
    expect(proj2KeyRes.status).toBe(201);
    const crossProj = await httpJson(port, "POST", "/api/parachute/ingest", {
      key: proj2KeyRes.body.secret,
      body: { events: [{ flag: "browser_ui_flag", kind: "execution", identity: "u1" }] },
    });
    expect(crossProj.status).toBe(403);

    const restrictedKeyRes = await httpJson(port, "POST", "/api/parachute/keys", {
      key: adminKey,
      body: { name: "single-flag", scope: "ingest", projectId: 1, allowedFlags: ["only_this_flag"] },
    });
    expect(restrictedKeyRes.status).toBe(201);
    const wrongFlag = await httpJson(port, "POST", "/api/parachute/ingest", {
      key: restrictedKeyRes.body.secret,
      body: { events: [{ flag: "browser_ui_flag", kind: "execution", identity: "u1" }] },
    });
    expect(wrongFlag.status).toBe(403);
  });

  it("maps all Flagsmith companion flags strictly to pc_<flag> without repurposing app flags", () => {
    expect(toCompanionFlagName("new_checkout")).toBe("pc_new_checkout");
    expect(toCompanionFlagName("pricing_v2")).toBe("pc_pricing_v2");
    expect(toCompanionFlagName("pc_checkout_commit")).toBe("pc_checkout_commit");
  });
});
