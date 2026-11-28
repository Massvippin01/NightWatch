from __future__ import annotations

import json
import re
from typing import Any

_EMAIL_RE = re.compile(r"[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}")
_JWT_RE = re.compile(r"\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b")
_BEARER_RE = re.compile(r"\b(Bearer|Token)\s+[A-Za-z0-9._-]{8,}", re.IGNORECASE)
_CARD_RE = re.compile(r"\b(?:\d[ -]*?){13,19}\b")
_SENSITIVE_KEYS = re.compile(
    r"^(password|pass|secret|token|api[_-]?key|auth|authorization|cookie|credit[_-]?card|card[_-]?number|cvv|ssn|email|phone)$",
    re.IGNORECASE,
)


def redact_string(value: str, extra_patterns: list[re.Pattern[str]] | None = None) -> str:
    try:
        out = _EMAIL_RE.sub("[REDACTED_EMAIL]", value)
        out = _JWT_RE.sub("[REDACTED_JWT]", out)
        out = _BEARER_RE.sub(r"\1 [REDACTED_TOKEN]", out)
        out = _CARD_RE.sub("[REDACTED_NUMBER]", out)
        for pat in extra_patterns or []:
            out = pat.sub("[REDACTED]", out)
        return out if len(out) <= 600 else f"{out[:597]}..."
    except Exception:
        return "[REDACTION_SAFE_STRING]"


def redact_value(
    value: Any,
    extra_patterns: list[re.Pattern[str]] | None = None,
    depth: int = 0,
    seen: set[int] | None = None,
) -> Any:
    try:
        if value is None or isinstance(value, (bool, int, float)):
            return value
        if isinstance(value, str):
            return redact_string(value, extra_patterns)
        if depth >= 6:
            return "[MAX_DEPTH]"
        if seen is None:
            seen = set()
        obj_id = id(value)
        if isinstance(value, (dict, list, tuple)):
            if obj_id in seen:
                return "[CIRCULAR]"
            seen.add(obj_id)
        if isinstance(value, list):
            return [redact_value(v, extra_patterns, depth + 1, seen) for v in value[:25]]
        if isinstance(value, tuple):
            return [redact_value(v, extra_patterns, depth + 1, seen) for v in value[:25]]
        if isinstance(value, dict):
            out: dict[str, Any] = {}
            for idx, (k, v) in enumerate(value.items()):
                if idx >= 40:
                    break
                ks = str(k)
                if _SENSITIVE_KEYS.match(ks):
                    out[ks] = "[REDACTED]"
                else:
                    out[ks] = redact_value(v, extra_patterns, depth + 1, seen)
            return out
        if isinstance(value, BaseException):
            return {"name": type(value).__name__, "message": redact_string(str(value), extra_patterns)}
        return redact_string(repr(value), extra_patterns)
    except Exception:
        return "[REDACTED_UNSERIALIZABLE]"


def _get_at_path(obj: Any, dot_path: str) -> tuple[bool, Any]:
    parts = [p for p in re.sub(r"^\$\.?", "", dot_path).split(".") if p]
    cur = obj
    for part in parts:
        if not isinstance(cur, dict) or part not in cur:
            return False, None
        cur = cur[part]
    return True, cur


def _set_at_path(target: dict[str, Any], dot_path: str, val: Any) -> None:
    parts = [p for p in re.sub(r"^\$\.?", "", dot_path).split(".") if p]
    if not parts:
        return
    cur = target
    for p in parts[:-1]:
        if p not in cur or not isinstance(cur[p], dict):
            cur[p] = {}
        cur = cur[p]
    cur[parts[-1]] = val


def apply_field_allowlist(value: Any, allowlist: list[str] | str | None) -> Any:
    if not allowlist or allowlist == "all-with-redaction":
        return value
    if not isinstance(value, (dict, list)):
        return value
    if isinstance(value, list):
        return [apply_field_allowlist(item, allowlist) for item in value[:25]]
    out: dict[str, Any] = {}
    for p in allowlist:
        clean = re.sub(r"^\$\.?", "", str(p)).strip()
        if not clean:
            continue
        found, val = _get_at_path(value, clean)
        if found:
            _set_at_path(out, clean, val)
    return out


def truncate_to_max_bytes(value: Any, max_bytes: int = 8192) -> Any:
    try:
        raw = json.dumps(value)
        if len(raw.encode("utf-8")) <= max_bytes:
            return value
        if isinstance(value, str):
            budget = max(16, max_bytes - 32)
            return f"{value[:budget]}...[TRUNCATED]"
        if isinstance(value, list):
            acc: list[Any] = []
            for item in value:
                acc.append(item)
                if len(json.dumps(acc).encode("utf-8")) > max_bytes - 64:
                    acc.pop()
                    acc.append("[TRUNCATED_ITEMS]")
                    break
            return acc
        if isinstance(value, dict):
            out: dict[str, Any] = {}
            for k, v in value.items():
                out[k] = v
                if len(json.dumps(out).encode("utf-8")) > max_bytes - 64:
                    out[k] = truncate_to_max_bytes(v, max(64, max_bytes // 4))
                    if len(json.dumps(out).encode("utf-8")) > max_bytes:
                        del out[k]
                        out["__truncated"] = True
                        break
            return out
        return "[TRUNCATED_SIZE]"
    except Exception:
        return "[TRUNCATED_UNSERIALIZABLE]"
