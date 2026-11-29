import { spawn, execSync, type ChildProcess } from "node:child_process";
import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as path from "node:path";
import * as readline from "node:readline";
import { pathToFileURL } from "node:url";

/**
 * `pnpm video-demo`: ONE repeatable story for the demo video, on the local stack, with presenter cues.
 *   Rehearse (shadow finds the wrong-price bug, 0 users exposed, replay test exported)
 *   Release  (who-moves preview, YOU sign a budget with a REAL passkey, Jumpmaster advances inside it, a raise beyond it gets 403)
 *   Rescue   (guest crash: parachute opens, user gets 200; quarantine + guests-only containment + Feature Health in Flagsmith)
 * Fixed seed 42. The script waits for your real passkey: it never creates a virtual authenticator.
 * Traffic is simulated by this script through the real SDK and the real Flagsmith. Cues start with "PRESENTER".
 * Flags: --no-pause skips the "press Enter" pauses (the passkey wait always stays).
 */
const ROOT = process.cwd();
const SEED = 42;
const NO_PAUSE = process.argv.includes("--no-pause");
const CORE_PORT = 4041;
const DASH_PORT = 3041;
const CORE = `http://127.0.0.1:${CORE_PORT}`;
const DASH = `http://localhost:${DASH_PORT}`;
const FLAGSMITH_UI = "http://localhost:8000";
const t0 = Date.now();
const imp = (rel: string) => import(pathToFileURL(path.join(ROOT, rel)).href);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const stamp = () => `[${((Date.now() - t0) / 1000).toFixed(0).padStart(3)}s]`;
const say = (m: string) => console.log(`${stamp()} ${m}`);
const cue = (m: string) => console.log(`\n${stamp()} >>> PRESENTER: ${m}`);
const chapter = (m: string) => console.log(`\n${"=".repeat(70)}\n${m}\n${"=".repeat(70)}`);

function mulberry32(a: number) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function pause(msg: string) {
  if (NO_PAUSE) return;
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  await new Promise<void>((r) => rl.question(`\n    [Enter] ${msg} `, () => { rl.close(); r(); }));
}

function loadEnv() {
  const p = path.join(ROOT, ".env");
  if (!fs.existsSync(p)) return;
  for (const line of fs.readFileSync(p, "utf8").split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].trim();
  }
}

async function httpStatus(url: string, headers: Record<string, string> = {}): Promise<number> {
  try { return (await fetch(url, { headers, signal: AbortSignal.timeout(3000) })).status; } catch { return 0; }
}
async function waitHttp(url: string, ms: number) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if ((await httpStatus(url)) > 0) return; await sleep(400); }
  throw new Error(`timeout waiting for ${url}`);
}
async function api(method: string, p: string, key: string, body?: unknown): Promise<{ status: number; json: any }> {
  const r = await fetch(`${CORE}/api/parachute${p}`, {
    method, headers: { "content-type": "application/json", "x-parachute-key": key },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json: any = {};
  try { json = await r.json(); } catch { /* empty body */ }
  return { status: r.status, json };
}

// ---- the bug under rehearsal: a wrong-price logic bug that never throws -------------------------------------------
type Cart = { subtotal: number; coupon: string | null; guest: boolean };
const priceLegacy = (c: Cart) => ({ total: Math.round(c.subtotal * (c.coupon === "LOYALTY10" ? 0.9 : 1) * 100) / 100 });
// next: the new pricing rule has a bug: guests with LOYALTY10 are charged the list price times 10
const priceNew = (c: Cart) => ({ total: c.guest && c.coupon === "LOYALTY10" ? Math.round(c.subtotal * 10 * 100) / 100 : priceLegacy(c).total });
// the fix (guests are priced like everyone else); the proof gate replays the captured cases through it
const priceFixed = (c: Cart) => priceLegacy(c);
// next in the Rescue chapter: the new checkout throws for guests (no email on file)
const checkoutNewCrashesForGuests = (c: Cart) => {
  if (c.guest) throw new TypeError("Cannot read properties of undefined (reading 'discount_code')");
  return priceLegacy(c);
};

const kids: ChildProcess[] = [];
function stopAll() {
  for (const k of kids) {
    try {
      if (process.platform === "win32" && k.pid) execSync(`taskkill /PID ${k.pid} /F /T`, { stdio: "ignore" });
      else k.kill("SIGTERM");
    } catch { /* already gone */ }
  }
}
process.on("SIGINT", () => { stopAll(); process.exit(130); });

async function main() {
  loadEnv();
  const rnd = mulberry32(SEED); // SDK exposure sampling
  const cartRnd = mulberry32(SEED + 1); // traffic (kept separate so timing cannot change the carts)
  console.log(`Parachute video demo, seed ${SEED}. Presenter cues start with ">>> PRESENTER".`);

  // ---------- stack ----------
  if ((await httpStatus("http://localhost:8000/health")) !== 200) {
    say("starting Flagsmith (docker compose)");
    execSync("docker compose up -d postgres migrate-db flagsmith flagsmith-task-processor", { cwd: ROOT, stdio: "ignore" });
    await waitHttp("http://localhost:8000/health", 120_000);
  }
  const apiBase = (process.env.FLAGSMITH_API_URL || "http://localhost:8000/api/v1/").replace(/\/?$/, "/");
  // repeatable: remove the previous run's companion flag (and with it its overrides) from Flagsmith
  const fsm = await imp("apps/nightwatch-core/dist/flagsmith.js");
  const feats = fsm.flagsmithCliApi(`/api/v1/projects/${process.env.FLAGSMITH_PROJECT_ID}/features/?search=pc_checkout_video`);
  for (const f of feats?.results ?? []) if (f.name === "pc_checkout_video") fsm.flagsmithCliApi(`/api/v1/projects/${process.env.FLAGSMITH_PROJECT_ID}/features/${f.id}/`, { method: "DELETE" });
  say("starting a throwaway Parachute core (real Flagsmith sync) ...");
  const core = spawn("node", ["scripts/video-demo-core.mjs"], { cwd: ROOT, env: { ...process.env, VIDEO_CORE_PORT: String(CORE_PORT), PARACHUTE_DASHBOARD_URL: DASH }, stdio: ["ignore", "pipe", "inherit"] });
  kids.push(core);
  const boot: any = await new Promise((resolve, reject) => {
    let buf = "";
    const timer = setTimeout(() => reject(new Error("core did not start in 60s")), 60_000);
    core.stdout!.on("data", (d) => {
      buf += d.toString();
      for (const line of buf.split(/\r?\n/)) if (line.startsWith("{") && line.includes('"ready":true')) { clearTimeout(timer); resolve(JSON.parse(line)); }
    });
    core.on("exit", (c) => reject(new Error(`core exited (${c})`)));
  });
  const { flag, ingestKey, agentKey } = boot as { flag: string; ingestKey: string; agentKey: string };
  say("starting the dashboard (production build) ...");
  const dash = spawn(`pnpm --filter @parachute-dev/dashboard start -p ${DASH_PORT}`, { cwd: ROOT, shell: true, stdio: "ignore", env: { ...process.env, NIGHTWATCH_CORE_URL: CORE, PORT: String(DASH_PORT) } });
  kids.push(dash);
  await waitHttp(`${CORE}/api/parachute/health`, 30_000);
  await waitHttp(`${DASH}/`, 60_000);

  const demoRequire = createRequire(path.join(ROOT, "apps/demo-shop/package.json"));
  const { Flagsmith } = demoRequire("@flagsmith/nodejs");
  const { ParachuteClient } = await imp("packages/sdk/dist/index.js");
  const fl = new Flagsmith({ environmentKey: process.env.FLAGSMITH_SERVER_SIDE_KEY!, apiUrl: apiBase, enableLocalEvaluation: true, environmentRefreshIntervalSeconds: 2, enableAnalytics: false });
  const parachute = new ParachuteClient({
    localEvaluation: true, cacheTtlMs: 200, configTimeoutMs: 400, rng: rnd,
    ingestUrl: `${CORE}/api/parachute/ingest`, apiKey: ingestKey, flushIntervalMs: 200,
    flagsmith: { enableLocalEvaluation: true, getEnvironmentFlags: () => fl.getEnvironmentFlags(), getIdentityFlags: (id: string, traits: any) => fl.getIdentityFlags(id, traits) },
  });
  const waitMode = async (mode: string) => {
    for (let i = 0; i < 60; i++) {
      if (parachute.configStore.getLastKnown(flag)?.mode === mode) return;
      await parachute.release(flag, { current: () => 0, next: () => 0, sideEffects: "none" }, { identity: "warmup", traits: {} });
      await sleep(500);
    }
    throw new Error(`SDK never saw mode ${mode} from Flagsmith`);
  };
  const view = async () => (await api("GET", `/releases/${flag}`, agentKey)).json.release ?? {};
  const mkCart = (i: number): { cart: Cart; id: string; traits: Record<string, string> } => {
    const guest = cartRnd() < 0.3;
    return { cart: { subtotal: Math.round((20 + cartRnd() * 180) * 100) / 100, coupon: cartRnd() < 0.5 ? "LOYALTY10" : null, guest }, id: `${guest ? "guest" : "member"}-${(i % 40) + 1}`, traits: { user_type: guest ? "guest" : "logged_in" } };
  };

  cue(`Open the Parachute dashboard ${DASH}/login in a browser, and the Flagsmith UI ${FLAGSMITH_UI} in another tab. Flag in play: pc_${flag}.`);
  await pause("when both are on screen, start the Rehearse chapter");

  // ================= REHEARSE =================
  chapter("1. REHEARSE: the new pricing runs silently next to the old one");
  cue("Say: 'A new pricing rule is ready. Nobody sees it yet. It only runs in shadow, next to the old one.'");
  await waitMode("shadow");
  const N = 200;
  let exposed = 0;
  let mismatches = 0;
  for (let i = 0; i < N; i++) {
    const { cart, id, traits } = mkCart(i);
    const shown = await parachute.release(flag, { input: cart, current: priceLegacy, next: priceNew, sideEffects: "none" } as any, { identity: id, traits });
    if (shown.total !== priceLegacy(cart).total) exposed++; // the user is always shown the OLD result in shadow
    if (priceNew(cart).total !== priceLegacy(cart).total) mismatches++;
  }
  await parachute.drain();
  await sleep(1500);
  const cases = (await api("GET", `/releases/${flag}/cases`, agentKey)).json;
  say(`${N} real-shaped requests ran in shadow. Users who saw a wrong price: ${exposed}. Requests where new != old: ${mismatches}. Captured cases: ${cases.total ?? 0}.`);
  const ex = await api("GET", `/releases/${flag}/export-test`, agentKey);
  if (ex.status === 200 && ex.json.content) {
    const out = path.join(ROOT, "reports", "video-demo");
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, ex.json.filename), ex.json.content);
    fs.writeFileSync(path.join(out, ex.json.fixturesFilename), ex.json.fixtures ?? "");
    say(`Replay test exported with ${ex.json.casesCount} real cases: ${path.join("reports", "video-demo", ex.json.filename)}`);
  } else {
    say(`Replay test export not available (HTTP ${ex.status}).`);
  }
  cue(`Show the Shadow tab at ${DASH}/releases/${flag}: mismatches grouped, 0 users exposed. Show the exported test file in the terminal.`);
  cue("Say: 'The bug is a plausible wrong price, not a crash. A normal rollout would not have noticed. The captured failing cases become a replay test.'");
  await pause("then show the proof gate on the fix");

  // proof gate: replay the real captured cases and 500 seeded synthetic carts through the FIXED code
  const real: any[] = cases.cases ?? [];
  const realPassed = real.filter((k) => k.input && priceFixed(k.input as Cart).total === priceLegacy(k.input as Cart).total).length;
  let synMismatch = 0;
  for (let i = 0; i < 500; i++) { const { cart } = mkCart(5000 + i); if (priceFixed(cart).total !== priceLegacy(cart).total) synMismatch++; }
  const proof = await api("POST", "/proofs", agentKey, { flag, totalReal: real.length, realPassed, totalSynthetic: 500, syntheticMismatches: synMismatch });
  say(`Proof gate on the fix: ${realPassed}/${real.length} real cases pass, 500 synthetic, ${synMismatch} mismatches (HTTP ${proof.status}).`);
  if (!(real.length > 0 && realPassed === real.length && synMismatch === 0)) throw new Error("the fix did not pass its own proof gate");
  await pause("when Rehearse is done");

  // ================= RELEASE =================
  chapter("2. RELEASE: who moves, and a human signs the budget");
  const wm = await api("POST", `/releases/${flag}/who-moves`, agentKey, { exposurePct: 25, mode: "live" });
  const w = wm.json.whoMoves ?? {};
  say(`Who-moves at 25%: ${w.movingToNextCount ?? "?"} moving to next, ${w.stayingCount ?? "?"} staying (Flagsmith's own engine, real recent identities).`);
  cue(`Open ${DASH}/login. Create the owner, click 'Register passkey' and use YOUR REAL passkey (fingerprint / Windows Hello). Then open ${DASH}/releases/${flag}, 'Sign budget' (max 25%). In Segment Boundaries UNTICK both boxes (allow logged_in, never expose guest) so the budget covers everyone, then approve with your fingerprint. I am waiting for it.`);
  say("waiting for a passkey-signed budget (up to 15 minutes) ...");
  const waitEnd = Date.now() + 15 * 60_000;
  while ((await view()).activeBudget?.status !== "active") {
    if (Date.now() > waitEnd) throw new Error("no signed budget appeared in 15 minutes");
    await sleep(1000);
  }
  say("budget signed by a human passkey: ACTIVE");
  cue("Say: 'Jumpmaster now works inside that budget. It can step up, one notch at a time, while proof holds.'");
  await pause("start Jumpmaster stepping");
  for (const pct of [5, 10, 25]) {
    const r = await api("POST", `/releases/${flag}/exposure`, agentKey, { targetPct: pct });
    say(`Jumpmaster -> ${pct}%: HTTP ${r.status} ${r.json.status}`);
    await sleep(1200);
  }
  const beyond = await api("POST", `/releases/${flag}/exposure`, agentKey, { targetPct: 50 });
  say(`An agent asks for 50% (beyond the 25% budget): HTTP ${beyond.status} ${beyond.json.status}. ${beyond.json.reason ?? ""}`);
  say(`Approval link it hands back: ${beyond.json.approvalUrl ?? "(none)"}`);
  cue("Say: 'Exposure is the line. Lower it any time. Raise it beyond what a human signed, and the answer is 403.'");
  await pause("when Release is done");

  // ================= RESCUE =================
  chapter("3. RESCUE: the new code crashes for guests");
  await waitMode("live");
  cue("Say: 'Now the bug nobody rehearsed: the new checkout crashes for guests.'");
  const M = 400;
  let userErrors = 0, served200 = 0, firstSaved = -1;
  for (let i = 0; i < M; i++) {
    const { cart, id, traits } = mkCart(1000 + i);
    try {
      const out = await parachute.release(flag, { input: cart, current: priceLegacy, next: checkoutNewCrashesForGuests, sideEffects: "none" } as any, { identity: id, traits });
      if (out && typeof out.total === "number") { served200++; if (cart.guest && firstSaved < 0 && priceNew(cart)) firstSaved = i; }
    } catch { userErrors++; }
    if (i % 50 === 0) await sleep(150);
  }
  await parachute.drain();
  say(`${M} requests at the signed exposure: ${served200} answered with a price (HTTP 200), ${userErrors} user-visible errors. First guest saved on request #${firstSaved + 1}.`);
  say("letting the brain act (quarantine, containment, Feature Health) ...");
  let rv: any = {};
  for (let i = 0; i < 40; i++) {
    rv = await view();
    if (rv.healthStatus === "unhealthy" || rv.health === "unhealthy") break;
    await sleep(500);
  }
  const quarantined = (rv.quarantines ?? []).length ?? 0;
  say(`Release now: mode=${rv.settings?.mode}, exposure=${rv.settings?.exposurePct ?? rv.exposurePct}%, quarantined users=${quarantined}, health=${rv.healthStatus ?? rv.health}.`);
  const stops = (rv.segmentStops ?? []).map((x: any) => `${x.trait ?? x.segment?.trait}=${x.value ?? x.segment?.value}`);
  say(`Segment containment: ${stops.length ? stops.join(", ") : "none yet"}. Metrics: ${JSON.stringify(rv.metrics ?? {}).slice(0, 220)}`);
  cue(`Show Flagsmith ${FLAGSMITH_UI}: Features > pc_${flag} (Feature Health: Unhealthy), Segments / segment overrides (guests only), Identities (quarantine overrides). Then show the Parachute release page: parachute opened, user river.`);
  await pause("when the Flagsmith UI has been shown");

  const harmed = userErrors;
  const saved = rv.metrics?.usersSaved ?? quarantined;
  chapter(`ZERO-HARM RESULT: ${harmed} users harmed in ${N + M} requests (users saved by the parachute: ${saved})`);
  cue(`Say: 'Zero-harm releases. ${harmed} users harmed.'  Seed ${SEED}; traffic simulated by this script on the real SDK and real Flagsmith.`);
  await parachute.close?.();
  stopAll();
  process.exit(harmed === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); stopAll(); process.exit(1); });
