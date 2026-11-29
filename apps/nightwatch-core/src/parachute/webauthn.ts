import crypto from "node:crypto";
import type * as http from "node:http";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type AuthenticatorTransport,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { ParachuteAuthError } from "./auth.js";
import type {
  ParachuteDbState,
  ParachuteMode,
  UserAccountRecord,
  UserSessionRecord,
  WebAuthnChallengeRecord,
} from "./types.js";

export const SESSION_COOKIE_NAME = "parachute_session";
export const CSRF_COOKIE_NAME = "parachute_csrf";
export const STEP_UP_TTL_MS = 120_000; // <= 2 minutes
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string | undefined): boolean {
  if (!storedHash || !password) return false;
  const parts = storedHash.split(":");
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  const actualBuf = crypto.scryptSync(password, salt, 64);
  const expectedBuf = Buffer.from(expectedHex, "hex");
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

function hashSessionToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken, "utf8").digest("hex");
}

export function parseCookies(req: Pick<http.IncomingMessage, "headers">): Record<string, string> {
  const raw = req.headers.cookie;
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== "string") return out;
  for (const part of raw.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

export function createUserSession(
  db: ParachuteDbState,
  userId: string
): { rawToken: string; csrfToken: string; session: UserSessionRecord } {
  if (!Array.isArray(db.sessions)) db.sessions = [];
  const nowMs = Date.now();
  db.sessions = db.sessions.filter((s) => new Date(s.expiresAt).getTime() > nowMs).slice(-100);
  const rawToken = `psess_${crypto.randomBytes(24).toString("hex")}`;
  const csrfToken = `pcsrf_${crypto.randomBytes(18).toString("hex")}`;
  const session: UserSessionRecord = {
    tokenHash: hashSessionToken(rawToken),
    userId,
    csrfToken,
    createdAt: new Date(nowMs).toISOString(),
    expiresAt: new Date(nowMs + SESSION_TTL_MS).toISOString(),
  };
  db.sessions.push(session);
  return { rawToken, csrfToken, session };
}

/** Hosted deployments (https PARACHUTE_PUBLIC_URL) must send Secure cookies. */
export function cookieSecureSuffix(): string {
  return (process.env.PARACHUTE_PUBLIC_URL || "").trim().toLowerCase().startsWith("https://") ? "; Secure" : "";
}

export function buildSessionSetCookieHeaders(rawToken: string, csrfToken: string): string[] {
  const maxAge = Math.floor(SESSION_TTL_MS / 1000);
  return [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(rawToken)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${cookieSecureSuffix()}`,
    `${CSRF_COOKIE_NAME}=${encodeURIComponent(csrfToken)}; SameSite=Strict; Path=/; Max-Age=${maxAge}${cookieSecureSuffix()}`,
  ];
}

export function buildClearCookieHeaders(): string[] {
  return [
    `${SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${cookieSecureSuffix()}`,
    `${CSRF_COOKIE_NAME}=; SameSite=Strict; Path=/; Max-Age=0${cookieSecureSuffix()}`,
  ];
}

export function authenticateHumanSession(
  req: Pick<http.IncomingMessage, "headers">,
  db: ParachuteDbState,
  opts: { requireCsrf?: boolean } = {}
): { user: UserAccountRecord; session: UserSessionRecord } | null {
  const cookies = parseCookies(req);
  const rawToken = cookies[SESSION_COOKIE_NAME];
  if (!rawToken) return null;
  const tokenHash = hashSessionToken(rawToken);
  const nowMs = Date.now();
  const session = (db.sessions ?? []).find(
    (s) => s.tokenHash === tokenHash && new Date(s.expiresAt).getTime() > nowMs
  );
  if (!session) return null;
  const user = (db.users ?? []).find((u) => u.id === session.userId);
  if (!user) return null;

  if (opts.requireCsrf) {
    const headerRaw = req.headers["x-parachute-csrf"];
    const providedCsrf = Array.isArray(headerRaw) ? headerRaw[0] : headerRaw;
    if (!providedCsrf || typeof providedCsrf !== "string") {
      throw new ParachuteAuthError(403, "Forbidden: Missing CSRF protection header.");
    }
    const a = Buffer.from(providedCsrf.trim(), "utf8");
    const b = Buffer.from(session.csrfToken, "utf8");
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      throw new ParachuteAuthError(403, "Forbidden: Invalid CSRF token.");
    }
  }

  return { user, session };
}

export function destroyHumanSession(
  req: Pick<http.IncomingMessage, "headers">,
  db: ParachuteDbState
): void {
  const cookies = parseCookies(req);
  const rawToken = cookies[SESSION_COOKIE_NAME];
  if (!rawToken || !Array.isArray(db.sessions)) return;
  const tokenHash = hashSessionToken(rawToken);
  db.sessions = db.sessions.filter((s) => s.tokenHash !== tokenHash);
}

function canonicalSort(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalSort);
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    const out: Record<string, unknown> = {};
    for (const [k, v] of entries) out[k] = canonicalSort(v);
    return out;
  }
  return value;
}

export function computeChangeBindingHash(params: {
  flag: string;
  actionType: string;
  fromMode: ParachuteMode;
  toMode?: ParachuteMode;
  settingsPatch?: Record<string, unknown>;
  identity?: string;
  overrideReason?: string;
  budgetHash?: string;
  whoMovesPreviewHash?: string;
}): string {
  const normalized = canonicalSort({
    flag: params.flag,
    actionType: params.actionType,
    fromMode: params.fromMode,
    toMode: params.toMode ?? params.fromMode,
    settingsPatch: params.settingsPatch ?? {},
    identity: params.identity ?? "",
    ...(params.overrideReason?.trim() ? { overrideReason: params.overrideReason.trim() } : {}),
    ...(params.budgetHash ? { budgetHash: params.budgetHash } : {}),
    ...(params.whoMovesPreviewHash ? { whoMovesPreviewHash: params.whoMovesPreviewHash } : {}),
  });
  return crypto.createHash("sha256").update(JSON.stringify(normalized)).digest("hex");
}

/**
 * Derive WebAuthn rpID & expectedOrigins ONLY from PARACHUTE_PUBLIC_URL when set (Requirement #5:
 * prevents header-spoofing in hosted deployments on Vercel + Render).
 * Falls back to local ephemeral localhost only when PARACHUTE_PUBLIC_URL is unset in local dev/tests.
 */
export function resolveRpContext(req: Pick<http.IncomingMessage, "headers">): {
  rpID: string;
  expectedOrigins: string[];
} {
  const publicUrlRaw = (process.env.PARACHUTE_PUBLIC_URL || "").trim();
  if (publicUrlRaw) {
    const parsed = new URL(publicUrlRaw);
    const rpID = parsed.hostname === "127.0.0.1" ? "127.0.0.1" : parsed.hostname;
    return {
      rpID,
      expectedOrigins: [parsed.origin],
    };
  }

  if (process.env.NODE_ENV === "production") {
    throw new ParachuteAuthError(
      500,
      "PARACHUTE_PUBLIC_URL must be configured in production so WebAuthn rpID/origin never trust request headers."
    );
  }

  // Local non-production fallback: map loopback 127.0.0.1 to 'localhost' because WebAuthn rejects IP rpIDs
  const hostHeader = typeof req.headers.host === "string" ? req.headers.host.trim() : "localhost:3001";
  const rawHostname = hostHeader.split(":")[0] || "localhost";
  const rpID = rawHostname === "127.0.0.1" ? "localhost" : rawHostname;
  const originHeader = typeof req.headers.origin === "string" ? req.headers.origin.trim() : "";
  const origins = new Set<string>([`http://${hostHeader}`]);
  if (rawHostname === "127.0.0.1") {
    origins.add("http://localhost:3001");
    origins.add("http://localhost:3000");
  }
  if (originHeader.startsWith("http://localhost:")) {
    origins.add(originHeader);
  }
  return {
    rpID,
    expectedOrigins: Array.from(origins),
  };
}

function storeWebAuthnChallenge(
  db: ParachuteDbState,
  rec: Omit<WebAuthnChallengeRecord, "id" | "createdAt">
): WebAuthnChallengeRecord {
  if (!Array.isArray(db.webauthnChallenges)) db.webauthnChallenges = [];
  const nowMs = Date.now();
  db.webauthnChallenges = db.webauthnChallenges
    .filter((c) => !c.consumedAt && new Date(c.expiresAt).getTime() > nowMs)
    .slice(-100);
  const full: WebAuthnChallengeRecord = {
    id: crypto.randomUUID(),
    createdAt: new Date(nowMs).toISOString(),
    ...rec,
  };
  db.webauthnChallenges.push(full);
  return full;
}

export async function beginPasskeyRegistration(
  db: ParachuteDbState,
  user: UserAccountRecord,
  req: Pick<http.IncomingMessage, "headers">
) {
  const { rpID, expectedOrigins } = resolveRpContext(req);
  const options = await generateRegistrationOptions({
    rpName: "Parachute",
    rpID,
    userName: user.username,
    userDisplayName: user.displayName,
    userID: new TextEncoder().encode(user.id),
    attestationType: "none",
    excludeCredentials: user.passkeys.map((pk) => ({
      id: pk.id,
      transports: pk.transports as AuthenticatorTransport[] | undefined,
    })),
    authenticatorSelection: {
      residentKey: "preferred",
      userVerification: "required",
    },
  });

  const challengeRec = storeWebAuthnChallenge(db, {
    challenge: options.challenge,
    purpose: "register_passkey",
    userId: user.id,
    rpID,
    expectedOrigins,
    expiresAt: new Date(Date.now() + STEP_UP_TTL_MS).toISOString(),
  });

  return { challengeId: challengeRec.id, options };
}

export async function finishPasskeyRegistration(
  db: ParachuteDbState,
  user: UserAccountRecord,
  params: { challengeId: string; response: RegistrationResponseJSON; name?: string }
) {
  const nowMs = Date.now();
  const ch = (db.webauthnChallenges ?? []).find(
    (c) =>
      c.id === params.challengeId &&
      c.purpose === "register_passkey" &&
      c.userId === user.id &&
      !c.consumedAt &&
      new Date(c.expiresAt).getTime() > nowMs
  );
  if (!ch) {
    throw new ParachuteAuthError(403, "Invalid, expired, or already used passkey registration challenge.");
  }

  let verification;
  try {
    verification = await verifyRegistrationResponse({
      response: params.response,
      expectedChallenge: ch.challenge,
      expectedOrigin: ch.expectedOrigins,
      expectedRPID: ch.rpID,
      requireUserVerification: true,
    });
  } catch (err: any) {
    throw new ParachuteAuthError(403, `Passkey registration verification failed: ${err?.message || err}`);
  }

  if (!verification.verified || !verification.registrationInfo) {
    throw new ParachuteAuthError(403, "Passkey registration could not be verified.");
  }

  ch.consumedAt = new Date(nowMs).toISOString();
  const { credential, credentialDeviceType, credentialBackedUp } = verification.registrationInfo;
  const passkeyRecord = {
    id: credential.id,
    publicKeyBase64Url: Buffer.from(credential.publicKey).toString("base64url"),
    counter: credential.counter,
    transports: credential.transports,
    deviceType: credentialDeviceType,
    backedUp: credentialBackedUp,
    name: params.name?.trim() || `Passkey #${user.passkeys.length + 1}`,
    createdAt: new Date(nowMs).toISOString(),
  };
  user.passkeys.push(passkeyRecord);
  return passkeyRecord;
}

export async function beginPasskeyLogin(
  db: ParachuteDbState,
  username: string | undefined,
  req: Pick<http.IncomingMessage, "headers">
) {
  const { rpID, expectedOrigins } = resolveRpContext(req);
  const user = username?.trim()
    ? (db.users ?? []).find((u) => u.username.toLowerCase() === username.trim().toLowerCase())
    : undefined;
  const allowCredentials = user
    ? user.passkeys.map((pk) => ({
        id: pk.id,
        transports: pk.transports as AuthenticatorTransport[] | undefined,
      }))
    : undefined;

  const options = await generateAuthenticationOptions({
    rpID,
    userVerification: "required",
    ...(allowCredentials ? { allowCredentials } : {}),
  });

  const challengeRec = storeWebAuthnChallenge(db, {
    challenge: options.challenge,
    purpose: "login_passkey",
    ...(user ? { userId: user.id } : {}),
    rpID,
    expectedOrigins,
    expiresAt: new Date(Date.now() + STEP_UP_TTL_MS).toISOString(),
  });

  return { challengeId: challengeRec.id, options };
}

export async function finishPasskeyLogin(
  db: ParachuteDbState,
  params: { challengeId: string; response: AuthenticationResponseJSON }
): Promise<{ user: UserAccountRecord; rawToken: string; csrfToken: string }> {
  const nowMs = Date.now();
  const ch = (db.webauthnChallenges ?? []).find(
    (c) =>
      c.id === params.challengeId &&
      c.purpose === "login_passkey" &&
      !c.consumedAt &&
      new Date(c.expiresAt).getTime() > nowMs
  );
  if (!ch) {
    throw new ParachuteAuthError(403, "Invalid, expired, or consumed passkey login challenge.");
  }

  let matchedUser: UserAccountRecord | undefined;
  let matchedCred;
  for (const u of db.users ?? []) {
    if (ch.userId && u.id !== ch.userId) continue;
    const found = u.passkeys.find((pk) => pk.id === params.response.id);
    if (found) {
      matchedUser = u;
      matchedCred = found;
      break;
    }
  }
  if (!matchedUser || !matchedCred) {
    throw new ParachuteAuthError(403, "Unknown passkey credential.");
  }

  let verification;
  try {
    verification = await verifyAuthenticationResponse({
      response: params.response,
      expectedChallenge: ch.challenge,
      expectedOrigin: ch.expectedOrigins,
      expectedRPID: ch.rpID,
      credential: {
        id: matchedCred.id,
        publicKey: Uint8Array.from(Buffer.from(matchedCred.publicKeyBase64Url, "base64url")),
        counter: matchedCred.counter,
        transports: matchedCred.transports as AuthenticatorTransport[] | undefined,
      },
      requireUserVerification: true,
    });
  } catch (err: any) {
    throw new ParachuteAuthError(403, `Passkey login verification failed: ${err?.message || err}`);
  }

  if (!verification.verified || !verification.authenticationInfo.userVerified) {
    throw new ParachuteAuthError(403, "Passkey login failed user verification.");
  }

  ch.consumedAt = new Date(nowMs).toISOString();
  matchedCred.counter = verification.authenticationInfo.newCounter;
  const { rawToken, csrfToken } = createUserSession(db, matchedUser.id);
  return { user: matchedUser, rawToken, csrfToken };
}

export async function beginPasskeyStepUp(
  db: ParachuteDbState,
  user: UserAccountRecord,
  params: {
    flag: string;
    actionType: string;
    fromMode: ParachuteMode;
    toMode?: ParachuteMode;
    settingsPatch?: Record<string, unknown>;
    identity?: string;
    overrideReason?: string;
    budgetHash?: string;
    whoMovesPreviewHash?: string;
    summary: string;
  },
  req: Pick<http.IncomingMessage, "headers">
) {
  if (user.role !== "owner" && user.role !== "approver") {
    throw new ParachuteAuthError(
      403,
      `Forbidden: '${user.username}' has role '${user.role}'. Raising risk requires role 'owner' or 'approver'.`
    );
  }
  if (!user.passkeys || user.passkeys.length === 0) {
    throw new ParachuteAuthError(
      403,
      `Forbidden: Account '${user.username}' must register a passkey before approving risk-raising changes.`
    );
  }

  const { rpID, expectedOrigins } = resolveRpContext(req);
  const bindingHash = computeChangeBindingHash({
    flag: params.flag,
    actionType: params.actionType,
    fromMode: params.fromMode,
    toMode: params.toMode,
    settingsPatch: params.settingsPatch,
    identity: params.identity,
    overrideReason: params.overrideReason,
    budgetHash: params.budgetHash,
    whoMovesPreviewHash: params.whoMovesPreviewHash,
  });

  const options = await generateAuthenticationOptions({
    rpID,
    userVerification: "required",
    allowCredentials: user.passkeys.map((pk) => ({
      id: pk.id,
      transports: pk.transports as AuthenticatorTransport[] | undefined,
    })),
  });

  const expiresAt = new Date(Date.now() + STEP_UP_TTL_MS).toISOString();
  const challengeRec = storeWebAuthnChallenge(db, {
    challenge: options.challenge,
    purpose: "step_up",
    userId: user.id,
    rpID,
    expectedOrigins,
    bindingHash,
    flag: params.flag,
    fromMode: params.fromMode,
    toMode: params.toMode ?? params.fromMode,
    actionType: params.actionType,
    summary: params.summary,
    expiresAt,
  });

  return {
    challengeId: challengeRec.id,
    bindingHash,
    expiresAt,
    options,
  };
}

export async function verifyPasskeyStepUpAssertion(
  db: ParachuteDbState,
  user: UserAccountRecord,
  assertion: { challengeId?: string; response?: AuthenticationResponseJSON } | undefined,
  expectedBinding: {
    flag: string;
    actionType: string;
    fromMode: ParachuteMode;
    toMode?: ParachuteMode;
    settingsPatch?: Record<string, unknown>;
    identity?: string;
    overrideReason?: string;
    budgetHash?: string;
    whoMovesPreviewHash?: string;
  }
): Promise<{ verifiedBy: UserAccountRecord; bindingHash: string; credentialId: string }> {
  if (user.role !== "owner" && user.role !== "approver") {
    throw new ParachuteAuthError(
      403,
      `G5 violation: role '${user.role}' cannot perform risk-raising approvals.`
    );
  }
  if (!assertion?.challengeId || !assertion?.response) {
    throw new ParachuteAuthError(
      403,
      "G5 violation: Missing fresh WebAuthn passkey step-up assertion bound to this change."
    );
  }

  const nowMs = Date.now();
  const ch = (db.webauthnChallenges ?? []).find(
    (c) => c.id === assertion.challengeId && c.purpose === "step_up"
  );
  if (!ch) {
    throw new ParachuteAuthError(403, "G5 violation: Unknown passkey step-up challenge.");
  }
  if (ch.consumedAt) {
    throw new ParachuteAuthError(403, "G5 violation: Replayed passkey assertion rejected (single-use).");
  }
  if (new Date(ch.expiresAt).getTime() <= nowMs) {
    throw new ParachuteAuthError(403, "G5 violation: Passkey step-up challenge expired (> 2 min).");
  }
  if (ch.userId !== user.id) {
    throw new ParachuteAuthError(403, "G5 violation: Passkey challenge belongs to a different user.");
  }

  const expectedHash = computeChangeBindingHash(expectedBinding);
  if (ch.bindingHash !== expectedHash) {
    throw new ParachuteAuthError(
      403,
      "G5 violation: Passkey assertion is bound to a different change (flag/mode/diff mismatch)."
    );
  }

  const cred = user.passkeys.find((pk) => pk.id === assertion.response!.id);
  if (!cred) {
    throw new ParachuteAuthError(403, "G5 violation: Passkey credential does not belong to logged-in user.");
  }

  let verification;
  try {
    verification = await verifyAuthenticationResponse({
      response: assertion.response,
      expectedChallenge: ch.challenge,
      expectedOrigin: ch.expectedOrigins,
      expectedRPID: ch.rpID,
      credential: {
        id: cred.id,
        publicKey: Uint8Array.from(Buffer.from(cred.publicKeyBase64Url, "base64url")),
        counter: cred.counter,
        transports: cred.transports as AuthenticatorTransport[] | undefined,
      },
      requireUserVerification: true,
    });
  } catch (err: any) {
    throw new ParachuteAuthError(403, `G5 violation: Invalid passkey signature (${err?.message || err}).`);
  }

  if (!verification.verified || !verification.authenticationInfo.userVerified) {
    throw new ParachuteAuthError(
      403,
      "G5 violation: Passkey verification failed or userVerification (UV) was not satisfied."
    );
  }

  ch.consumedAt = new Date(nowMs).toISOString();
  cred.counter = verification.authenticationInfo.newCounter;
  return { verifiedBy: user, bindingHash: expectedHash, credentialId: cred.id };
}
