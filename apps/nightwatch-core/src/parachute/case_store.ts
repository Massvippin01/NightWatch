import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { getParachuteDbPath } from "./store.js";
import type {
  CapturedCaseInput,
  EncryptedCaseRecord,
  LearnedInputShape,
  ParachuteCase,
  ParachuteDbState,
  ProofRunRecord,
  ReleaseRecord,
} from "./types.js";

export const DEFAULT_CASE_CAP_PER_FLAG = 500;
export const DEFAULT_CASE_TTL_SECONDS = 7 * 24 * 60 * 60; // 7 days

/**
 * Postgres-ready storage abstraction for encrypted captured cases.
 * Current JSON-backed implementation operates against ParachuteDbState;
 * W3 Neon Postgres will implement this exact async interface.
 */
export interface CaseStorageDriver {
  listEncryptedCases(flag: string): Promise<EncryptedCaseRecord[]>;
  upsertEncryptedCase(
    flag: string,
    record: EncryptedCaseRecord,
    maxCap?: number
  ): Promise<{ stored: boolean; deduplicated: boolean }>;
  purgeExpired(flag?: string, nowMs?: number): Promise<number>;
  deleteFlagCases(flag: string): Promise<number>;
}

/**
 * Derive a 32-byte AES-256-GCM key from PARACHUTE_CASE_ENCRYPTION_KEY (hex, base64, or passphrase),
 * or deterministically from a persisted local key file beside the DB in local dev.
 */
export function resolveCaseEncryptionKey(explicitKey?: string, dbPath = getParachuteDbPath()): Buffer {
  const raw = (explicitKey ?? process.env.PARACHUTE_CASE_ENCRYPTION_KEY ?? "").trim();
  if (raw) {
    if (/^[0-9a-fA-F]{64}$/.test(raw)) {
      return Buffer.from(raw, "hex");
    }
    try {
      const b64 = Buffer.from(raw, "base64");
      if (b64.length === 32 && raw.endsWith("=")) {
        return b64;
      }
    } catch {
      // treat as passphrase
    }
    return crypto.createHash("sha256").update(raw, "utf8").digest();
  }

  if (process.env.NODE_ENV === "production") {
    throw new Error("PARACHUTE_CASE_ENCRYPTION_KEY must be set in production.");
  }

  const keyFile = path.join(path.dirname(dbPath), ".parachute-case.key");
  try {
    if (fs.existsSync(keyFile)) {
      const saved = fs.readFileSync(keyFile, "utf8").trim();
      if (/^[0-9a-fA-F]{64}$/.test(saved)) {
        return Buffer.from(saved, "hex");
      }
    }
    const generated = crypto.randomBytes(32).toString("hex");
    fs.mkdirSync(path.dirname(keyFile), { recursive: true });
    fs.writeFileSync(keyFile, generated, { encoding: "utf8", mode: 0o600 });
    return Buffer.from(generated, "hex");
  } catch {
    return crypto.createHash("sha256").update("parachute-local-dev-case-key").digest();
  }
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "undefined";
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(",")}}`;
}

export function computeCaseInputHash(input: unknown): string {
  return crypto.createHash("sha256").update(stableStringify(input)).digest("hex").slice(0, 24);
}

export function encryptCasePayload(
  payload: CapturedCaseInput,
  key: Buffer
): { iv: string; tag: string; ciphertext: string } {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const plaintext = Buffer.from(JSON.stringify(payload), "utf8");
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    iv: iv.toString("base64"),
    tag: tag.toString("base64"),
    ciphertext: encrypted.toString("base64"),
  };
}

export function decryptCasePayload(
  envelope: { iv: string; tag: string; ciphertext: string },
  key: Buffer
): CapturedCaseInput {
  const iv = Buffer.from(envelope.iv, "base64");
  const tag = Buffer.from(envelope.tag, "base64");
  const ciphertext = Buffer.from(envelope.ciphertext, "base64");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  return JSON.parse(decrypted) as CapturedCaseInput;
}

export class JsonCaseStorageDriver implements CaseStorageDriver {
  constructor(private readonly db: ParachuteDbState) {
    if (!this.db.cases) this.db.cases = {};
  }

  async listEncryptedCases(flag: string): Promise<EncryptedCaseRecord[]> {
    return [...(this.db.cases?.[flag] ?? [])];
  }

  async upsertEncryptedCase(
    flag: string,
    record: EncryptedCaseRecord,
    maxCap = DEFAULT_CASE_CAP_PER_FLAG
  ): Promise<{ stored: boolean; deduplicated: boolean }> {
    if (!this.db.cases) this.db.cases = {};
    const list = (this.db.cases[flag] ??= []);
    const existing = list.find(
      (c) => c.fingerprint === record.fingerprint && c.inputHash === record.inputHash
    );
    if (existing) {
      // Refresh expiry & encrypted payload on repeat occurrence of the identical failing case
      existing.timestamp = record.timestamp;
      existing.expiresAt = record.expiresAt;
      existing.iv = record.iv;
      existing.tag = record.tag;
      existing.ciphertext = record.ciphertext;
      return { stored: true, deduplicated: true };
    }
    list.push(record);
    if (list.length > maxCap) {
      list.splice(0, list.length - maxCap);
    }
    return { stored: true, deduplicated: false };
  }

  async purgeExpired(flag?: string, nowMs = Date.now()): Promise<number> {
    if (!this.db.cases) return 0;
    let purged = 0;
    const targets = flag ? [flag] : Object.keys(this.db.cases);
    for (const f of targets) {
      const list = this.db.cases[f];
      if (!Array.isArray(list)) continue;
      const kept = list.filter((c) => new Date(c.expiresAt).getTime() > nowMs);
      purged += list.length - kept.length;
      this.db.cases[f] = kept;
    }
    return purged;
  }

  async deleteFlagCases(flag: string): Promise<number> {
    if (!this.db.cases?.[flag]) return 0;
    const count = this.db.cases[flag].length;
    delete this.db.cases[flag];
    return count;
  }
}

export function upsertEncryptedCaseSync(
  db: ParachuteDbState,
  params: {
    flag: string;
    kind: string;
    fingerprint: string;
    traits?: Record<string, string | number | boolean>;
    payload: CapturedCaseInput;
    ttlSeconds?: number;
    maxCap?: number;
    timestamp?: string;
    encryptionKey?: string;
  }
): { stored: boolean; deduplicated: boolean; record: EncryptedCaseRecord } {
  if (!db.cases) db.cases = {};
  const list = (db.cases[params.flag] ??= []);
  const key = resolveCaseEncryptionKey(params.encryptionKey);
  const tsIso = params.timestamp || new Date().toISOString();
  const tsMs = new Date(tsIso).getTime();
  const ttlSec = params.ttlSeconds ?? DEFAULT_CASE_TTL_SECONDS;
  const expiresAt = new Date(tsMs + ttlSec * 1000).toISOString();
  const inputHash = computeCaseInputHash(params.payload.input);
  const enc = encryptCasePayload(params.payload, key);

  const existing = list.find(
    (c) => c.fingerprint === params.fingerprint && c.inputHash === inputHash
  );
  if (existing) {
    existing.timestamp = tsIso;
    existing.expiresAt = expiresAt;
    existing.iv = enc.iv;
    existing.tag = enc.tag;
    existing.ciphertext = enc.ciphertext;
    return { stored: true, deduplicated: true, record: existing };
  }

  const record: EncryptedCaseRecord = {
    id: crypto.randomUUID(),
    flag: params.flag,
    kind: params.kind,
    fingerprint: params.fingerprint,
    inputHash,
    traits: { ...(params.traits ?? {}) },
    timestamp: tsIso,
    expiresAt,
    ...enc,
  };
  list.push(record);
  const cap = params.maxCap ?? DEFAULT_CASE_CAP_PER_FLAG;
  if (list.length > cap) {
    list.splice(0, list.length - cap);
  }
  return { stored: true, deduplicated: false, record };
}

export function listDecryptedCases(
  db: ParachuteDbState,
  flag: string,
  opts: { encryptionKey?: string; includeExpired?: boolean; nowMs?: number } = {}
): ParachuteCase[] {
  const raw = db.cases?.[flag] ?? [];
  const key = resolveCaseEncryptionKey(opts.encryptionKey);
  const nowMs = opts.nowMs ?? Date.now();
  const out: ParachuteCase[] = [];
  for (const item of raw) {
    if (!opts.includeExpired && new Date(item.expiresAt).getTime() <= nowMs) {
      continue;
    }
    const payload = decryptCasePayload(item, key);
    out.push({
      id: item.id,
      flag: item.flag,
      kind: item.kind,
      fingerprint: item.fingerprint,
      inputHash: item.inputHash,
      traits: item.traits,
      timestamp: item.timestamp,
      expiresAt: item.expiresAt,
      input: payload.input,
      ...(payload.currentResult !== undefined ? { currentResult: payload.currentResult } : {}),
      ...(payload.nextResult !== undefined ? { nextResult: payload.nextResult } : {}),
      ...(payload.nextError !== undefined ? { nextError: payload.nextError } : {}),
    });
  }
  return out;
}

export function purgeExpiredCasesSync(
  db: ParachuteDbState,
  flag?: string,
  nowMs = Date.now()
): number {
  if (!db.cases) return 0;
  let purged = 0;
  const targets = flag ? [flag] : Object.keys(db.cases);
  for (const f of targets) {
    const list = db.cases[f];
    if (!Array.isArray(list)) continue;
    const kept = list.filter((c) => new Date(c.expiresAt).getTime() > nowMs);
    purged += list.length - kept.length;
    db.cases[f] = kept;
  }
  return purged;
}

function classifyValueType(val: unknown): string {
  if (val === null) return "null";
  if (Array.isArray(val)) return "array";
  return typeof val;
}

export function learnInputShapeFromValue(rel: ReleaseRecord, input: unknown): void {
  if (input === undefined) return;
  if (!rel.learnedInputShape) {
    rel.learnedInputShape = {
      sampleCount: 0,
      rootTypes: [],
      fields: {},
      updatedAt: new Date().toISOString(),
    };
  }
  const shape: LearnedInputShape = rel.learnedInputShape;
  shape.sampleCount += 1;
  const rt = classifyValueType(input);
  if (!shape.rootTypes.includes(rt)) shape.rootTypes.push(rt);
  shape.updatedAt = new Date().toISOString();

  if (input && typeof input === "object" && !Array.isArray(input)) {
    const obj = input as Record<string, unknown>;
    const seenKeys = new Set(Object.keys(obj));

    for (const [existingKey, meta] of Object.entries(shape.fields)) {
      if (!seenKeys.has(existingKey)) {
        meta.optional = true;
      }
    }

    for (const [k, v] of Object.entries(obj)) {
      if (!shape.fields[k]) {
        shape.fields[k] = {
          types: [],
          examples: [],
          optional: shape.sampleCount > 1,
        };
      }
      const fieldMeta = shape.fields[k];
      const t = classifyValueType(v);
      if (!fieldMeta.types.includes(t)) fieldMeta.types.push(t);
      if (typeof v === "number" && Number.isFinite(v)) {
        fieldMeta.min = fieldMeta.min === undefined ? v : Math.min(fieldMeta.min, v);
        fieldMeta.max = fieldMeta.max === undefined ? v : Math.max(fieldMeta.max, v);
      }
      if (fieldMeta.examples.length < 5) {
        const serialized = JSON.stringify(v);
        if (!fieldMeta.examples.some((e) => JSON.stringify(e) === serialized)) {
          fieldMeta.examples.push(v);
        }
      }
    }
  }
}

export function recordProofRun(db: ParachuteDbState, run: ProofRunRecord): ProofRunRecord {
  if (!db.proofs) db.proofs = {};
  const list = (db.proofs[run.flag] ??= []);
  list.push(run);
  if (list.length > 50) {
    list.splice(0, list.length - 50);
  }
  return run;
}

export function getLatestProofForFlag(
  db: ParachuteDbState,
  flag: string,
  commitSha?: string
): ProofRunRecord | null {
  const list = db.proofs?.[flag];
  if (!Array.isArray(list) || list.length === 0) return null;
  if (commitSha) {
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i].commitSha === commitSha) return list[i];
    }
  }
  return list[list.length - 1];
}
