from __future__ import annotations

import json
import math
import re
from typing import Any

from .redact import redact_value


def _match_path(actual: str, pattern: str) -> bool:
    if actual == pattern:
        return True
    if pattern.endswith(".*") and actual.startswith(pattern[:-1]):
        return True
    escaped = re.escape(pattern).replace(r"\*", r"[^.]+")
    return bool(re.match(f"^{escaped}$", actual))


def _is_ignored(actual: str, ignore_paths: list[str]) -> bool:
    return any(_match_path(actual, p) for p in ignore_paths)


def _stable_key(v: Any) -> str:
    if isinstance(v, list):
        return "[" + ",".join(sorted(_stable_key(x) for x in v)) + "]"
    if isinstance(v, dict):
        return "{" + ",".join(f"{k}:{_stable_key(v[k])}" for k in sorted(v.keys())) + "}"
    return json.dumps(v, sort_keys=True, default=str)


def _is_unordered_array(path: str, rule: bool | list[str] | None) -> bool:
    if rule is True:
        return True
    if isinstance(rule, list):
        return any(_match_path(path, p) for p in rule)
    return False


def diff_values(
    current_val: Any,
    next_val: Any,
    *,
    ignore_paths: list[str] | None = None,
    noisy_paths: list[str] | None = None,
    numeric_tolerance: float = 0.0,
    unordered_arrays: bool | list[str] | None = None,
    base_path: str = "",
    out: list[dict[str, Any]] | None = None,
) -> list[dict[str, Any]]:
    if out is None:
        out = []
    ignores = list(ignore_paths or []) + list(noisy_paths or [])
    if base_path and _is_ignored(base_path, ignores):
        return out

    if isinstance(current_val, bool) or isinstance(next_val, bool):
        if current_val is not next_val:
            out.append({"path": base_path or "$", "kind": "value_mismatch", "current": current_val, "next": next_val})
        return out

    if isinstance(current_val, (int, float)) and isinstance(next_val, (int, float)):
        if math.isfinite(current_val) and math.isfinite(next_val) and abs(current_val - next_val) <= numeric_tolerance:
            return out
        out.append({"path": base_path or "$", "kind": "value_mismatch", "current": current_val, "next": next_val})
        return out

    if current_val == next_val and type(current_val) is type(next_val):
        return out

    if not isinstance(current_val, (dict, list)) or not isinstance(next_val, (dict, list)):
        out.append({
            "path": base_path or "$",
            "kind": "type_mismatch" if type(current_val) is not type(next_val) else "value_mismatch",
            "current": redact_value(current_val),
            "next": redact_value(next_val),
        })
        return out

    if isinstance(current_val, list) or isinstance(next_val, list):
        if not (isinstance(current_val, list) and isinstance(next_val, list)):
            out.append({
                "path": base_path or "$",
                "kind": "type_mismatch",
                "current": redact_value(current_val),
                "next": redact_value(next_val),
            })
            return out
        if len(current_val) != len(next_val):
            out.append({"path": base_path or "$", "kind": "array_length", "current": len(current_val), "next": len(next_val)})
            return out
        a_list, b_list = current_val, next_val
        if _is_unordered_array(base_path or "$", unordered_arrays):
            a_list = sorted(current_val, key=_stable_key)
            b_list = sorted(next_val, key=_stable_key)
        for idx, (a_item, b_item) in enumerate(zip(a_list, b_list)):
            diff_values(
                a_item,
                b_item,
                ignore_paths=ignore_paths,
                noisy_paths=noisy_paths,
                numeric_tolerance=numeric_tolerance,
                unordered_arrays=unordered_arrays,
                base_path=f"{base_path}[{idx}]" if base_path else f"[{idx}]",
                out=out,
            )
        return out

    keys = set(current_val.keys()) | set(next_val.keys())
    for k in sorted(keys):
        child = f"{base_path}.{k}" if base_path else k
        if _is_ignored(child, ignores):
            continue
        if k not in next_val:
            out.append({"path": child, "kind": "missing_key", "current": redact_value(current_val[k]), "next": None})
        elif k not in current_val:
            out.append({"path": child, "kind": "extra_key", "current": None, "next": redact_value(next_val[k])})
        else:
            diff_values(
                current_val[k],
                next_val[k],
                ignore_paths=ignore_paths,
                noisy_paths=noisy_paths,
                numeric_tolerance=numeric_tolerance,
                unordered_arrays=unordered_arrays,
                base_path=child,
                out=out,
            )
    return out


def _type_name(val: Any) -> str:
    if val is None:
        return "null"
    if isinstance(val, bool):
        return "boolean"
    if isinstance(val, (int, float)):
        return "number"
    if isinstance(val, list):
        return "array"
    if isinstance(val, dict):
        return "object"
    return "string"


def _collect_fields(val: Any, prefix: str = "", out: dict[str, str] | None = None) -> dict[str, str]:
    if out is None:
        out = {}
    if not isinstance(val, dict):
        if prefix:
            out[prefix] = _type_name(val)
        return out
    for k, v in val.items():
        p = f"{prefix}.{k}" if prefix else str(k)
        out[p] = _type_name(v)
        if isinstance(v, dict):
            _collect_fields(v, p, out)
    return out


class SchemaContractLearner:
    def __init__(self) -> None:
        self._contracts: dict[str, dict[str, Any]] = {}

    def observe(self, flag: str, value: Any) -> dict[str, Any]:
        entry = self._contracts.setdefault(flag, {"sample_count": 0, "fields": {}})
        entry["sample_count"] += 1
        observed = _collect_fields(value)
        fields = entry["fields"]
        for existing_key, meta in fields.items():
            if existing_key not in observed:
                meta["nulls"] += 1
        for key, tname in observed.items():
            if key not in fields:
                fields[key] = {"types": set(), "nulls": entry["sample_count"] - 1}
            if tname == "null":
                fields[key]["nulls"] += 1
            else:
                fields[key]["types"].add(tname)
        return self.get_contract(flag)  # type: ignore[return-value]

    def get_contract(self, flag: str) -> dict[str, Any] | None:
        entry = self._contracts.get(flag)
        if not entry:
            return None
        sc = entry["sample_count"]
        return {
            "sample_count": sc,
            "fields": {
                k: {"types": sorted(m["types"]), "null_rate": m["nulls"] / sc if sc > 0 else 0.0}
                for k, m in entry["fields"].items()
            },
        }


def verify_learned_contract(
    value: Any,
    contract: dict[str, Any] | None,
    *,
    min_samples: int = 200,
    min_null_rate_samples: int = 1000,
    shadow_kind: str | None = None,
    enforce_in_behaviour_change: bool = False,
) -> tuple[bool, str | None]:
    if shadow_kind == "behaviour_change" and not enforce_in_behaviour_change:
        return True, None
    sc = contract.get("sample_count", contract.get("sampleCount", 0)) if contract else 0
    if not contract or sc < min_samples:
        return True, None
    if value is None:
        return False, "Result was None against learned contract"
    actual = _collect_fields(value)
    for field, spec in (contract.get("fields") or {}).items():
        null_rate = spec.get("null_rate", spec.get("nullRate", 0.0))
        expected_types = spec.get("types") or []
        if null_rate > 0.0 or len(expected_types) != 1:
            continue
        tname = actual.get(field, "undefined")
        is_missing = tname in ("null", "undefined")
        if is_missing:
            if sc >= min_null_rate_samples:
                return False, f"Learned contract violated: '{field}' missing/null"
            continue
        if tname != expected_types[0]:
            return False, f"Learned contract violated: '{field}' expected {expected_types[0]}, got {tname}"
    return True, None
