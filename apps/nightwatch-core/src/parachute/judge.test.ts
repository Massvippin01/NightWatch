import fs from "node:fs";
import * as http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createReadOnlyApiServer } from "../api.js";
import { createNoopFlagsmithSyncAdapter } from "./flagsmith_sync.js";
import { sandboxMayAccess } from "./judge.js";
import { CookieJar, VirtualNodePasskey, httpWithJar } from "./webauthn_test_helper.test.js";

const dirs: string[] = [];
beforeEach(() => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "parachute-judge-"));
  dirs.push(d);
  process.env.PARACHUTE_DB_PATH = path.join(d, "db.json");
  process.env.PARACHUTE_CASE_ENCRYPTION_KEY = "judge-test-key";
  process.env.JUDGE_MODE = "true";
});
afterEach(() => {
  for (const k of ["PARACHUTE_DB_PATH", "PARACHUTE_CASE_ENCRYPTION_KEY", "JUDGE_MODE"]) delete process.env[k];
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

async function boot() {
  const server = createReadOnlyApiServer({ parachuteSync: createNoopFlagsmithSyncAdapter() });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  return { server, port: (server.address() as { port: number }).port };
}

describe("Judge Mode", () => {
  it("plays rehearse -> signed budget -> rescue on the real brain, gated by a sandbox passkey", async () => {
    const { server, port } = await boot();
    try {
      const jar = new CookieJar();
      const reset = await httpWithJar(port, "POST", "/api/parachute/judge/story/reset", { jar, body: {} });
      expect(reset.status).toBe(200);
      const s0 = await httpWithJar(port, "GET", "/api/parachute/judge/state", { jar });
      expect(s0.body.release.settings.mode).toBe("shadow");

      const a = await httpWithJar(port, "POST", "/api/parachute/judge/story/next", { jar, body: {} });
      expect(a.body.story.step).toBe(0);
      expect(a.body.release.shadowAnalytics.mismatches).toBeGreaterThan(0);
      const b = await httpWithJar(port, "POST", "/api/parachute/judge/story/next", { jar, body: {} });
      expect(b.body.release.latestProof.passed).toBe(true);
      const c = await httpWithJar(port, "POST", "/api/parachute/judge/story/next", { jar, body: {} });
      expect(c.body.story.step).toBe(2);
      expect(c.body.budgetSpec.maxExposurePct).toBe(25);

      // Jumpmaster cannot move without the human signature (G7)
      const blocked = await httpWithJar(port, "POST", "/api/parachute/judge/story/next", { jar, body: {} });
      expect(blocked.status).toBe(409);

      // sandbox account + passkey + signature
      const signup = await httpWithJar(port, "POST", "/api/parachute/judge/sandbox/signup", { jar, body: {} });
      expect(signup.status).toBe(201);
      const pk = new VirtualNodePasskey();
      await pk.registerOverHttp(port, jar);
      const spec = c.body.budgetSpec;
      const opt = await httpWithJar(port, "POST", "/api/parachute/auth/passkey/step-up/options", { jar, body: { flag: "judge_checkout", action: "sign_budget", budgetSpec: spec } });
      expect(opt.status).toBe(201);
      const assertion = pk.signChallenge(opt.body.options.challenge, `http://localhost:${port}`);
      const sign = await httpWithJar(port, "POST", "/api/parachute/releases/judge_checkout/budget/sign", { jar, body: { budgetSpec: spec, passkeyAssertion: { challengeId: opt.body.challengeId, response: assertion } } });
      expect(sign.status).toBe(200);

      const d = await httpWithJar(port, "POST", "/api/parachute/judge/story/next", { jar, body: {} });
      expect(d.status).toBe(200);
      expect(d.body.release.exposurePct).toBeLessThanOrEqual(25);
      expect(d.body.release.metrics.usersSaved).toBeGreaterThanOrEqual(3);
      expect(d.body.release.segmentStops.some((s: any) => s.trait === "user_type" && s.value === "guest")).toBe(true);

      // sandbox accounts cannot reach keys / settings / other flags
      expect((await httpWithJar(port, "GET", "/api/parachute/keys", { jar })).status).toBe(403);
      expect((await httpWithJar(port, "POST", "/api/parachute/releases/prod_checkout/budget/sign", { jar, body: {} })).status).toBe(403);
      expect((await httpWithJar(port, "POST", "/api/parachute/judge/story/next", { jar, body: {} })).body.story.step).toBe(4);
    } finally {
      server.close();
    }
  });

  it("scopes sandbox paths and is off unless JUDGE_MODE or DEMO_MODE is set", async () => {
    expect(sandboxMayAccess("/api/parachute/releases/judge_checkout/exposure")).toBe(true);
    expect(sandboxMayAccess("/api/parachute/releases/checkout/exposure")).toBe(false);
    expect(sandboxMayAccess("/api/parachute/audit")).toBe(true); // the route filters it to judge_* entries
    delete process.env.JUDGE_MODE;
    const { server, port } = await boot();
    try {
      expect((await httpWithJar(port, "GET", "/api/parachute/judge/state", { jar: new CookieJar() })).status).toBe(404);
    } finally {
      server.close();
    }
  });
});
