const DEFAULT_SENSITIVE_KEY_RE =
  /^(password|pass|secret|token|api[_-]?key|auth|authorization|cookie|credit[_-]?card|card[_-]?number|cvv|ssn|email|phone)$/i;

const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
const BEARER_RE = /\b(Bearer|Token)\s+[A-Za-z0-9._-]{8,}/gi;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const CARD_RE = /\b(?:\d[ -]*?){13,19}\b/g;

export interface RedactOptions {
  sensitiveKeys?: RegExp;
  extraPatterns?: RegExp[];
}

export function redactString(input: string, extraPatterns: RegExp[] = []): string {
  try {
    let out = input
      .replace(EMAIL_RE, "[REDACTED_EMAIL]")
      .replace(JWT_RE, "[REDACTED_JWT]")
      .replace(BEARER_RE, "$1 [REDACTED_TOKEN]")
      .replace(CARD_RE, "[REDACTED_NUMBER]");
    for (const pat of extraPatterns) {
      const re = pat.global ? pat : new RegExp(pat.source, `${pat.flags}g`);
      out = out.replace(re, "[REDACTED]");
    }
    return out.length > 600 ? `${out.slice(0, 597)}...` : out;
  } catch {
    return "[REDACTION_SAFE_STRING]";
  }
}

export function redactValue(
  value: unknown,
  opts: RedactOptions = {},
  depth = 0,
  seen?: WeakSet<object>
): unknown {
  try {
    if (value === null || value === undefined) return value;
    if (typeof value === "string") return redactString(value, opts.extraPatterns);
    if (typeof value === "number" || typeof value === "boolean") return value;
    if (typeof value === "bigint") return String(value);
    if (typeof value === "function" || typeof value === "symbol") return `[${typeof value}]`;
    if (depth >= 6) return "[MAX_DEPTH]";

    const refs = seen ?? new WeakSet<object>();
    if (typeof value === "object") {
      if (refs.has(value)) return "[CIRCULAR]";
      refs.add(value);
    }

    if (Array.isArray(value)) {
      return value.slice(0, 25).map((item) => redactValue(item, opts, depth + 1, refs));
    }

    if (value instanceof Error) {
      return {
        name: value.name,
        message: redactString(value.message || "", opts.extraPatterns),
      };
    }

    const keyRe = opts.sensitiveKeys ?? DEFAULT_SENSITIVE_KEY_RE;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, 40)) {
      if (keyRe.test(k)) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = redactValue(v, opts, depth + 1, refs);
      }
    }
    return out;
  } catch {
    return "[REDACTED_UNSERIALIZABLE]";
  }
}

export function extractErrorLocation(err: unknown): string | undefined {
  try {
    const stack = err instanceof Error ? err.stack : typeof err === "string" ? err : undefined;
    if (!stack) return undefined;
    for (const line of stack.split(/\r?\n/).slice(1)) {
      const m = line.match(/(?:at\s+.*?\(|at\s+)([^()\s]+:\d+:\d+)\)?/);
      if (m && !m[1].includes("node:internal")) {
        const clean = m[1].replace(/\\/g, "/");
        const parts = clean.split("/");
        return parts.slice(-3).join("/");
      }
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function getAtPath(obj: unknown, dotPath: string): { found: boolean; value: unknown } {
  const parts = dotPath.replace(/^\$\.?/, "").split(".").filter(Boolean);
  let cur: any = obj;
  for (const part of parts) {
    if (cur === null || cur === undefined || typeof cur !== "object" || !(part in cur)) {
      return { found: false, value: undefined };
    }
    cur = cur[part];
  }
  return { found: true, value: cur };
}

function setAtPath(target: Record<string, unknown>, dotPath: string, value: unknown): void {
  const parts = dotPath.replace(/^\$\.?/, "").split(".").filter(Boolean);
  if (parts.length === 0) return;
  let cur: Record<string, unknown> = target;
  for (let i = 0; i < parts.length - 1; i++) {
    const k = parts[i];
    if (!cur[k] || typeof cur[k] !== "object" || Array.isArray(cur[k])) {
      cur[k] = {};
    }
    cur = cur[k] as Record<string, unknown>;
  }
  cur[parts[parts.length - 1]] = value;
}

export function applyFieldAllowlist(
  value: unknown,
  allowlist?: string[] | "all-with-redaction"
): unknown {
  if (!allowlist || allowlist === "all-with-redaction") return value;
  if (value === null || value === undefined || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    return value.slice(0, 25).map((item) => applyFieldAllowlist(item, allowlist));
  }
  const out: Record<string, unknown> = {};
  for (const p of allowlist) {
    const clean = p.replace(/^\$\.?/, "").trim();
    if (!clean) continue;
    const hit = getAtPath(value, clean);
    if (hit.found) setAtPath(out, clean, hit.value);
  }
  return out;
}

export function truncateToMaxBytes(value: unknown, maxBytes = 8192): unknown {
  try {
    const raw = JSON.stringify(value);
    if (raw === undefined || Buffer.byteLength(raw, "utf8") <= maxBytes) {
      return value;
    }
    if (typeof value === "string") {
      const budget = Math.max(16, maxBytes - 32);
      return `${value.slice(0, budget)}...[TRUNCATED]`;
    }
    if (Array.isArray(value)) {
      const acc: unknown[] = [];
      for (const item of value) {
        acc.push(item);
        if (Buffer.byteLength(JSON.stringify(acc), "utf8") > maxBytes - 64) {
          acc.pop();
          acc.push("[TRUNCATED_ITEMS]");
          break;
        }
      }
      return acc;
    }
    if (value && typeof value === "object") {
      const entries = Object.entries(value as Record<string, unknown>);
      const out: Record<string, unknown> = {};
      for (const [k, v] of entries) {
        out[k] = v;
        if (Buffer.byteLength(JSON.stringify(out), "utf8") > maxBytes - 64) {
          delete out[k];
          out[k] = truncateToMaxBytes(v, Math.max(64, Math.floor(maxBytes / 4)));
          if (Buffer.byteLength(JSON.stringify(out), "utf8") > maxBytes) {
            delete out[k];
            out.__truncated = true;
            break;
          }
        }
      }
      return out;
    }
    return "[TRUNCATED_SIZE]";
  } catch {
    return "[TRUNCATED_UNSERIALIZABLE]";
  }
}
