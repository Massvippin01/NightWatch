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
