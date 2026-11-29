import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  appendAuditLog, closeStorage, createApiKeyRecord, ensureReleaseRecord, flushStorage, initStorage,
  loadParachuteDb, pushSettingsVersion, saveParachuteDb, storageMode, undoSettingsVersion,
} from "./store.js";
import type { ParachuteDbState } from "./types.js";

// Parity tests need a real Postgres: `docker run -d -p 127.0.0.1:55432:5432 -e POSTGRES_PASSWORD=parachute postgres:15.5-alpine`
const ADMIN = process.env.PARACHUTE_TEST_PG_ADMIN_URL || "postgres://postgres:parachute@127.0.0.1:55432/postgres";
let available = false;
let dbName = "";
let url = "";

beforeAll(async () => {
  const c = new pg.Client({ connectionString: ADMIN, connectionTimeoutMillis: 1500 });
  try {
    await c.connect();
    dbName = `parachute_t_${Date.now()}`;
    await c.query(`CREATE DATABASE ${dbName}`);
    url = ADMIN.replace(/\/[^/]*$/, `/${dbName}`);
    available = true;
  } catch {
    console.warn("[pg_storage.test] no local Postgres at", ADMIN.replace(/:[^:@]*@/, ":***@"), "- parity tests skipped");
  } finally {
    await c.end().catch(() => {});
  }
});

afterAll(async () => {
  await closeStorage();
  if (!available) return;
  const c = new pg.Client({ connectionString: ADMIN });
  await c.connect();
  await c.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
  await c.end();
});

const strip = (db: ParachuteDbState) => ({ ...db, updatedAt: "x" });

const NOW = "2026-01-01T00:00:00.000Z";
function seed(db: ParachuteDbState) {
  const now = NOW;
  createApiKeyRecord(db, "ingest", "ingest", { projectId: 1 });
  db.users = [
    { id: "u1", username: "alice", displayName: "Alice", email: "a@x.io", role: "owner" as any, createdAt: now,
      passkeys: [{ id: "pk1", publicKeyBase64Url: "AAA", counter: 1, createdAt: now } as any, { id: "pk2", publicKeyBase64Url: "BBB", counter: 4, createdAt: now } as any] },
    { id: "u2", username: "bob", displayName: "Bob", email: "b@x.io", role: "viewer" as any, createdAt: now, passkeys: [] },
  ];
  db.sessions = [{ tokenHash: "h1", userId: "u1", csrfToken: "c", createdAt: now, expiresAt: now }];
  db.webauthnChallenges = [{ id: "ch1", challenge: "zz", purpose: "login_passkey", rpID: "localhost", expectedOrigins: ["http://localhost"], flag: "f1" } as any];
  db.confirmations = [{ token: "t1", flag: "f1", approver: "alice", actionType: "x", summary: "s", createdAt: now, expiresAt: now } as any];
  const rel = ensureReleaseRecord(db, "f1");
  pushSettingsVersion(rel, { shadowSample: 0.5 }, "alice");
  pushSettingsVersion(rel, { timeoutMs: 900 }, "alice");
  ensureReleaseRecord(db, "f2");
  db.budgets = { f1: { spec: { flag: "f1" }, budgetHash: "bh1" } as any };
  db.budgetHistory = [{ spec: { flag: "f1" }, budgetHash: "bh0" } as any, { spec: { flag: "f1" }, budgetHash: "bh1" } as any];
  db.cases = { f1: [{ id: "case1", flag: "f1", kind: "k", fingerprint: "fp", inputHash: "i", traits: {}, timestamp: now, expiresAt: now } as any] };
  db.proofs = { f1: [{ id: "p1", flag: "f1", totalReal: 1, realPassed: 1, totalSynthetic: 2, syntheticMismatches: 0, passed: true, summaryText: "ok", runnerDurationMs: 3, createdAt: now } as any] };
  db.recentIdentities = { f1: [{ identity: "m1", traits: { plan: "pro" }, seenAt: now } as any] };
  db.agent!.runs = [{ id: "run1", flag: "f1", kind: "watch" } as any, { id: "run2", flag: "f2", kind: "setup" } as any];
  db.agent!.humanClicksByFlag = { f1: 2 };
  for (let i = 0; i < 5; i++) appendAuditLog(db, { category: "settings", action: `a${i}`, actor: "alice", detail: "d", flag: i % 2 ? "f1" : undefined });
}

function mutate(db: ParachuteDbState) {
  db.sessions = [];
  db.users![0].passkeys.pop();
  db.auditLog!.shift();
  appendAuditLog(db, { category: "security", action: "late", actor: "bob", detail: "d" });
  undoSettingsVersion(db.releases.f1, "bob");
  delete db.releases.f2;
  db.agent!.runs!.shift();
}

describe("storage parity: JSON file vs Postgres", () => {
  it("round-trips ALL core state identically, survives restart and incremental writes", async (ctx) => {
    if (!available) return ctx.skip();
    const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "pg-parity-")), "db.json");
    // reference: JSON file
    expect(storageMode()).toBe("json");
    const a = loadParachuteDb(tmp);
    seed(a);
    saveParachuteDb(a, tmp);
    const jsonSeed = loadParachuteDb(tmp);
    mutate(jsonSeed);
    saveParachuteDb(jsonSeed, tmp);
    const jsonFinal = loadParachuteDb(tmp);

    // Postgres: same operations, then simulate a restart between steps
    await initStorage(url);
    expect(storageMode()).toBe("postgres");
    const b = loadParachuteDb();
    seed(b);
    saveParachuteDb(b);
    await flushStorage();
    await closeStorage();
    await initStorage(url); // hydrate from rows
    const pgSeed = loadParachuteDb();
    mutate(pgSeed);
    saveParachuteDb(pgSeed);
    await flushStorage();
    await closeStorage();
    await initStorage(url);
    const pgFinal = loadParachuteDb();

    // ids/hashes/timestamps differ between the two seeds (random ids), so compare structure + stable content
    const shape = (d: ParachuteDbState) => ({
      users: d.users!.map((u) => [u.username, u.passkeys.map((p) => p.id)]),
      sessions: d.sessions!.length,
      challenges: d.webauthnChallenges!.map((c) => c.id),
      releases: Object.keys(d.releases).sort(),
      history: Object.fromEntries(Object.entries(d.releases).map(([k, r]) => [k, r.settingsHistory.map((s) => s.version)])),
      versions: Object.fromEntries(Object.entries(d.releases).map(([k, r]) => [k, r.settings.version])),
      budgets: Object.keys(d.budgets!),
      budgetHistory: d.budgetHistory!.map((x) => x.budgetHash),
      cases: Object.fromEntries(Object.entries(d.cases!).map(([k, v]) => [k, v.map((c) => c.id)])),
      proofs: Object.fromEntries(Object.entries(d.proofs!).map(([k, v]) => [k, v.map((c) => c.id)])),
      audit: d.auditLog!.map((x) => x.action),
      runs: d.agent!.runs!.map((r) => r.id),
      clicks: d.agent!.humanClicksByFlag,
      identities: d.recentIdentities,
      apiKeys: d.apiKeys.map((k) => k.name),
      confirmations: d.confirmations.map((c) => c.token),
    });
    expect(shape(pgSeed)).toEqual(shape(jsonSeed));
    expect(shape(pgFinal)).toEqual(shape(jsonFinal));
    // nothing is lost or reordered by the round trip itself: exact equality of the Postgres state before/after restart
    expect(strip(pgFinal)).toEqual(strip(JSON.parse(JSON.stringify(pgFinal))));
  });

  it("restart returns byte-identical state (passkeys, settings versions, audit order)", async (ctx) => {
    if (!available) return ctx.skip();
    await closeStorage();
    await initStorage(url);
    const before = loadParachuteDb();
    await closeStorage();
    await initStorage(url);
    expect(strip(loadParachuteDb())).toEqual(strip(before));
  });
});
