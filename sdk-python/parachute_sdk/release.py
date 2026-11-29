from __future__ import annotations

import asyncio
import contextvars
import json
import random
import threading
import time
import traceback
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Callable, TypeVar

from .compare import SchemaContractLearner, diff_values, verify_learned_contract
from .redact import apply_field_allowlist, redact_string, redact_value, truncate_to_max_bytes

T = TypeVar("T")
_UNSET = object()

_ACTIVE_FLAG_CTX: contextvars.ContextVar[dict[str, Any] | None] = contextvars.ContextVar(
    "parachute_active_flag", default=None
)


class ParachuteConfigError(ValueError):
    """Raised when configuration violates SPEC rules (e.g., shadow + sideEffects='yes')."""


def to_companion_flag_name(flag: str) -> str:
    """Parachute stores config strictly on `pc_<flag>`, never repurposing app flags."""
    clean = flag.strip()
    return clean if clean.startswith("pc_") else f"pc_{clean}"


@dataclass
class ReleaseContext:
    signal_aborted: bool = False
    _committed: bool = False
    _commit_count: int = 0
    _fallback_chosen: bool = False
    _on_late_commit: Callable[[], None] | None = None

    def is_committed(self) -> bool:
        return self._committed

    def commit(self, fn: Callable[[], Any]) -> Any:
        if self._fallback_chosen or self.signal_aborted:
            if self._on_late_commit:
                try:
                    self._on_late_commit()
                except Exception:
                    pass
            raise RuntimeError("commit refused: fallback already chosen")
        if self._commit_count >= 1:
            raise RuntimeError("Parachute commit violation: ctx.commit() cannot run twice")
        self._commit_count += 1
        self._committed = True
        return fn()


def validate_release_config(flag: str, *, side_effects: str, config: dict[str, Any] | None) -> None:
    if config and config.get("mode") == "shadow" and side_effects != "none":
        raise ParachuteConfigError(
            f"Parachute refused shadow mode for flag '{flag}': side_effects must be explicitly 'none'."
        )


def _normalize_config(raw: Any) -> dict[str, Any] | None:
    try:
        parsed = raw
        if isinstance(raw, str):
            trimmed = raw.strip()
            if not trimmed:
                return None
            if trimmed in ("off", "shadow", "live", "released"):
                return {"mode": trimmed}
            parsed = json.loads(trimmed)
        if not isinstance(parsed, dict):
            return None
        mode = parsed.get("mode")
        if mode not in ("off", "shadow", "live", "released"):
            return None
        if parsed.get("quarantine") is True:
            return {"mode": "off"}
        return parsed
    except Exception:
        return None


@dataclass
class ParachuteClient:
    flagsmith: Any = None
    ingest_url: str | None = None
    api_key: str | None = None
    static_configs: dict[str, dict[str, Any]] = field(default_factory=dict)
    on_event: Callable[[dict[str, Any]], None] | None = None
    rng: Callable[[], float] = field(default=random.random)
    default_timeout_ms: int = 5000
    config_timeout_ms: int = 50
    cache_ttl_ms: int = 2000
    max_queue_size: int = 500
    local_evaluation: bool = False

    def __post_init__(self) -> None:
        self._last_known: dict[str, tuple[dict[str, Any], float]] = {}
        self._noisy_by_flag: dict[str, set[str]] = {}
        self._contract_learner = SchemaContractLearner()
        self._queue: list[dict[str, Any]] = []
        self._dropped_count: int = 0
        self._reported_dropped_count: int = 0
        self._captured_count_by_flag: dict[str, int] = {}
        self._lock = threading.Lock()
        self._executor = ThreadPoolExecutor(max_workers=8)
        self._config_executor = ThreadPoolExecutor(max_workers=4)
        self._pending_futures: list[Any] = []

    def get_dropped_count(self) -> int:
        with self._lock:
            return self._dropped_count

    def set_static_config(self, flag: str, cfg: dict[str, Any]) -> None:
        self.static_configs[flag] = cfg
        self._last_known[flag] = (cfg, time.monotonic())

    def _is_local_eval(self) -> bool:
        return bool(
            self.local_evaluation
            or getattr(self.flagsmith, "enable_local_evaluation", False)
            or getattr(self.flagsmith, "environment_data_polling_manager", None) is not None
        )

    def _fetch_flagsmith_sync(self, flag: str, identity: str, traits: dict[str, Any]) -> dict[str, Any] | None:
        if self.flagsmith is None:
            return None
        companion = to_companion_flag_name(flag)
        try:
            if self._is_local_eval() and hasattr(self.flagsmith, "get_identity_flags"):
                fl = self.flagsmith.get_identity_flags(identity, traits=traits)
                raw = fl.get_feature_value(companion)
                norm = _normalize_config(raw)
                if norm:
                    is_quarantine = isinstance(raw, str) and '"quarantine":true' in raw
                    if not is_quarantine:
                        self._last_known[flag] = (norm, time.monotonic())
                    return norm
            if hasattr(self.flagsmith, "get_environment_flags"):
                efl = self.flagsmith.get_environment_flags()
                norm = _normalize_config(efl.get_feature_value(companion))
                if norm:
                    self._last_known[flag] = (norm, time.monotonic())
                    return norm
        except Exception:
            pass
        return None

    def _resolve_config(self, flag: str, identity: str, traits: dict[str, Any]) -> dict[str, Any]:
        companion = to_companion_flag_name(flag)
        if flag in self.static_configs:
            return self.static_configs[flag]
        if companion in self.static_configs:
            return self.static_configs[companion]
        if self._is_local_eval() and self.flagsmith is not None and hasattr(self.flagsmith, "get_identity_flags"):
            try:
                fut = self._config_executor.submit(self._fetch_flagsmith_sync, flag, identity, traits)
                res = fut.result(timeout=max(0.005, self.config_timeout_ms / 1000.0))
                if res:
                    return res
            except Exception:
                pass
            cached_local = self._last_known.get(flag)
            return cached_local[0] if cached_local else {"mode": "off"}
        cached = self._last_known.get(flag)
        if cached:
            cfg, fetched_at = cached
            if (time.monotonic() - fetched_at) * 1000.0 >= self.cache_ttl_ms and self.flagsmith is not None:
                self._config_executor.submit(self._fetch_flagsmith_sync, flag, "", {})
            return cfg
        if self.flagsmith is not None:
            try:
                fut = self._config_executor.submit(self._fetch_flagsmith_sync, flag, "", {})
                res = fut.result(timeout=max(0.005, self.config_timeout_ms / 1000.0))
                if res:
                    return res
            except Exception:
                pass
        cached_after = self._last_known.get(flag)
        return cached_after[0] if cached_after else {"mode": "off"}

    def _emit(self, ev: dict[str, Any]) -> None:
        try:
            safe = {
                **ev,
                "traits": redact_value(ev.get("traits") or {}),
                "error_message": redact_string(ev["error_message"]) if ev.get("error_message") else None,
                "diffs": redact_value(ev["diffs"]) if ev.get("diffs") else None,
                "timestamp": datetime.now(timezone.utc).isoformat(),
            }
            if self.on_event:
                try:
                    self.on_event(safe)
                except Exception:
                    pass
            with self._lock:
                if len(self._queue) >= self.max_queue_size:
                    self._queue.pop(0)
                    self._dropped_count += 1
                self._queue.append(safe)
            if self.flagsmith and hasattr(self.flagsmith, "track_event"):
                try:
                    kind = safe.get("kind")
                    if kind in (
                        "regression_recovered",
                        "post_commit_failure",
                        "async_post_return_error",
                        "ui_crash_recovered",
                    ):
                        self.flagsmith.track_event("parachute", identifier=safe["identity"], traits=safe["traits"])
                    elif kind == "shadow_mismatch":
                        self.flagsmith.track_event("mismatch", identifier=safe["identity"], traits=safe["traits"])
                except Exception:
                    pass
        except Exception:
            pass

    def capture_async_error(self, err: BaseException, flag: str | None = None) -> bool:
        scope = _ACTIVE_FLAG_CTX.get()
        use_flag = flag or (scope["flag"] if scope else None)
        if not use_flag:
            return False
        self._emit({
            "flag": use_flag,
            "kind": "async_post_return_error",
            "mode": (scope or {}).get("mode", "live"),
            "identity": (scope or {}).get("identity", "unknown"),
            "traits": (scope or {}).get("traits", {}),
            "reason": "Async error after call returned (contextvars)",
            "error_message": str(err),
        })
        return True

    def flush(self) -> None:
        with self._lock:
            futures = list(self._pending_futures)
            self._pending_futures.clear()
        for f in futures:
            try:
                f.result(timeout=5)
            except Exception:
                pass
        with self._lock:
            batch = list(self._queue)
            self._queue.clear()
            dropped_delta = max(0, self._dropped_count - self._reported_dropped_count)
        if not self.ingest_url or not batch:
            return
        try:
            payload: dict[str, Any] = {"events": batch}
            if dropped_delta > 0:
                payload["droppedCount"] = dropped_delta
            data = json.dumps(payload).encode("utf-8")
            headers = {"Content-Type": "application/json"}
            if self.api_key:
                headers["x-parachute-key"] = self.api_key
            req = urllib.request.Request(self.ingest_url, data=data, headers=headers, method="POST")
            with urllib.request.urlopen(req, timeout=2):
                pass
            if dropped_delta > 0:
                with self._lock:
                    self._reported_dropped_count += dropped_delta
        except Exception:
            pass

    def _maybe_build_captured_case(
        self,
        *,
        flag: str,
        cfg: dict[str, Any],
        side_effects: str,
        kind: str,
        has_input: bool,
        raw_input: Any,
        current_result: Any = _UNSET,
        next_result: Any = _UNSET,
        next_error: str | None = None,
        traits: dict[str, Any],
    ) -> dict[str, Any] | None:
        policy = cfg.get("capture") if isinstance(cfg, dict) else None
        if not isinstance(policy, dict) or not policy.get("enabled"):
            return None
        if side_effects != "none" and not policy.get("allowWithSideEffects"):
            return None
        sample_rate = float(policy.get("sampleRate", 1.0))
        if sample_rate <= 0 or (sample_rate < 1.0 and self.rng() >= sample_rate):
            return None
        max_cases = int(policy.get("maxCases", 500))
        with self._lock:
            seen = self._captured_count_by_flag.get(flag, 0)
            if seen >= max_cases:
                return None
            self._captured_count_by_flag[flag] = seen + 1
        max_bytes = max(128, int(policy.get("maxBytes", 8192)))
        allow_in = apply_field_allowlist(raw_input, policy.get("fieldAllowlist")) if has_input else None
        safe_input = truncate_to_max_bytes(redact_value(allow_in), max_bytes)
        payload: dict[str, Any] = {
            "flag": flag,
            "kind": kind,
            "input": safe_input,
            "traits": redact_value(traits) or {},
            "timestamp": datetime.now(timezone.utc).isoformat(),
        }
        if current_result is not _UNSET:
            payload["currentResult"] = truncate_to_max_bytes(redact_value(current_result), max(512, max_bytes // 2))
        if next_result is not _UNSET:
            payload["nextResult"] = truncate_to_max_bytes(redact_value(next_result), max(512, max_bytes // 2))
        if next_error:
            payload["nextError"] = redact_string(next_error)
        return payload

    def release(
        self,
        flag: str,
        *,
        input: Any = _UNSET,
        current: Callable[..., T],
        next: Callable[..., T],
        side_effects: str,
        validate: Callable[[T], bool] | None = None,
        compare: Callable[[T, T], bool] | None = None,
        identity: str = "anonymous",
        traits: dict[str, Any] | None = None,
    ) -> T:
        tr = traits or {}
        has_input = input is not _UNSET
        invoke_current = (lambda: current(input)) if has_input else (lambda: current())
        invoke_next = (lambda c: next(input, c)) if has_input else (lambda c: next(c))

        try:
            cfg = self._resolve_config(flag, identity, tr)
        except Exception:
            cfg = {"mode": "off"}

        mode = cfg.get("mode", "off")
        if mode == "off":
            return invoke_current()

        if mode == "shadow" and side_effects != "none":
            self._emit({
                "flag": flag,
                "kind": "config_refused",
                "mode": mode,
                "identity": identity,
                "traits": tr,
                "reason": f"Shadow mode refused because side_effects must be explicitly 'none' (got {side_effects!r})",
            })
            return invoke_current()

        if mode == "shadow":
            current_val = invoke_current()
            contract = self._contract_learner.observe(flag, current_val)
            cal_sample = float(cfg.get("calibrationSample", 0.1))
            sh_sample = float(cfg.get("shadowSample", 1.0))
            do_cal = self.rng() < cal_sample
            do_sh = self.rng() < sh_sample
            if do_cal or do_sh:
                def _run_bg() -> None:
                    try:
                        if do_cal:
                            try:
                                second = invoke_current()
                                cal_diffs = diff_values(current_val, second)
                                if cal_diffs:
                                    s = self._noisy_by_flag.setdefault(flag, set())
                                    for d in cal_diffs:
                                        s.add(d["path"])
                            except Exception:
                                pass
                        if not do_sh:
                            return
                        ctx = ReleaseContext()
                        t0 = time.monotonic()
                        try:
                            nv = invoke_next(ctx)
                        except Exception as ex:
                            cap = self._maybe_build_captured_case(
                                flag=flag, cfg=cfg, side_effects=side_effects, kind="shadow_error",
                                has_input=has_input, raw_input=input, current_result=current_val,
                                next_error=str(ex), traits=tr,
                            )
                            ev: dict[str, Any] = {
                                "flag": flag,
                                "kind": "shadow_error",
                                "mode": "shadow",
                                "identity": identity,
                                "traits": tr,
                                "error_message": str(ex),
                            }
                            if cap:
                                ev["capturedCase"] = cap
                            self._emit(ev)
                            return
                        if validate is not None and not validate(nv):
                            cap = self._maybe_build_captured_case(
                                flag=flag, cfg=cfg, side_effects=side_effects, kind="invalid",
                                has_input=has_input, raw_input=input, current_result=current_val,
                                next_result=nv, next_error="Shadow validate() returned False", traits=tr,
                            )
                            ev = {
                                "flag": flag,
                                "kind": "shadow_error",
                                "mode": "shadow",
                                "identity": identity,
                                "traits": tr,
                                "reason": "Shadow validate() returned False",
                            }
                            if cap:
                                ev["capturedCase"] = cap
                            self._emit(ev)
                            return
                        if cfg.get("shadowKind", "refactor") == "behaviour_change":
                            self._emit({
                                "flag": flag,
                                "kind": "shadow_match",
                                "mode": "shadow",
                                "identity": identity,
                                "traits": tr,
                                "latency_ms": int((time.monotonic() - t0) * 1000),
                            })
                            return
                        if compare is not None:
                            eq = bool(compare(current_val, nv))
                            cap = None if eq else self._maybe_build_captured_case(
                                flag=flag, cfg=cfg, side_effects=side_effects, kind="shadow_mismatch",
                                has_input=has_input, raw_input=input, current_result=current_val,
                                next_result=nv, next_error="Custom compare() returned False", traits=tr,
                            )
                            ev = {
                                "flag": flag,
                                "kind": "shadow_match" if eq else "shadow_mismatch",
                                "mode": "shadow",
                                "identity": identity,
                                "traits": tr,
                            }
                            if cap:
                                ev["capturedCase"] = cap
                            self._emit(ev)
                            return
                        cmp_cfg = cfg.get("compare") or {}
                        diffs = diff_values(
                            current_val,
                            nv,
                            ignore_paths=cmp_cfg.get("ignorePaths"),
                            noisy_paths=list(self._noisy_by_flag.get(flag, set())),
                            numeric_tolerance=float(cmp_cfg.get("numericTolerance", 0.0)),
                            unordered_arrays=cmp_cfg.get("unorderedArrays"),
                        )
                        cap = self._maybe_build_captured_case(
                            flag=flag, cfg=cfg, side_effects=side_effects, kind="shadow_mismatch",
                            has_input=has_input, raw_input=input, current_result=current_val,
                            next_result=nv, next_error=f"Shadow mismatch at {diffs[0]['path']}", traits=tr,
                        ) if diffs else None
                        ev = {
                            "flag": flag,
                            "kind": "shadow_mismatch" if diffs else "shadow_match",
                            "mode": "shadow",
                            "identity": identity,
                            "traits": tr,
                            "diffs": diffs or None,
                            "learned_contract": contract,
                        }
                        if cap:
                            ev["capturedCase"] = cap
                        self._emit(ev)
                    except Exception:
                        pass

                fut = self._executor.submit(_run_bg)
                with self._lock:
                    self._pending_futures.append(fut)
            return current_val

        # live / released
        if mode == "live":
            excl = cfg.get("excludedSegments") or []
            if any(str(tr.get(r.get("trait", ""), "")) == str(r.get("value", "")) for r in excl):
                return invoke_current()
            allow = cfg.get("allowedSegments") or []
            if allow and not any(str(tr.get(r.get("trait", ""), "")) == str(r.get("value", "")) for r in allow):
                return invoke_current()
            exp_pct = cfg.get("exposurePct")
            if isinstance(exp_pct, (int, float)):
                if exp_pct <= 0:
                    return invoke_current()
                if exp_pct < 100:
                    h = 2166136261
                    for ch in f"{flag}:{identity}":
                        h = ((h ^ ord(ch)) * 16777619) & 0xFFFFFFFF
                    if (h % 10000) / 100.0 >= float(exp_pct):
                        return invoke_current()
        ctx = ReleaseContext(
            _on_late_commit=lambda: self._emit({
                "flag": flag,
                "kind": "late_commit_refused",
                "mode": mode,
                "identity": identity,
                "traits": tr,
                "reason": "commit refused: fallback already chosen",
            })
        )
        token = _ACTIVE_FLAG_CTX.set({"flag": flag, "identity": identity, "traits": tr, "mode": mode})
        t0 = time.monotonic()
        next_val: Any = None
        validation_err: ValueError | None = None
        failure_cat = "invalid"
        try:
            next_val = invoke_next(ctx)
        except Exception as next_err:
            ctx._fallback_chosen = True
            if ctx.is_committed():
                self._emit({
                    "flag": flag,
                    "kind": "post_commit_failure",
                    "mode": mode,
                    "identity": identity,
                    "traits": tr,
                    "error_message": str(next_err),
                    "reason": "Failure after ctx.commit(); no fallback allowed",
                })
                raise
            try:
                fallback = invoke_current()
                cap = self._maybe_build_captured_case(
                    flag=flag, cfg=cfg, side_effects=side_effects, kind="regression_recovered",
                    has_input=has_input, raw_input=input, current_result=fallback,
                    next_error=str(next_err), traits=tr,
                )
                ev = {
                    "flag": flag,
                    "kind": "regression_recovered",
                    "mode": mode,
                    "identity": identity,
                    "traits": tr,
                    "error_message": str(next_err),
                    "reason": str(next_err),
                }
                if cap:
                    ev["capturedCase"] = cap
                self._emit(ev)
                return fallback
            except Exception as cur_err:
                self._emit({
                    "flag": flag,
                    "kind": "both_failed",
                    "mode": mode,
                    "identity": identity,
                    "traits": tr,
                    "error_message": str(cur_err),
                    "reason": "Both next() and current() failed; not counted",
                })
                raise
        finally:
            _ACTIVE_FLAG_CTX.reset(token)

        # Hole 6: internal error inside validator/contract -> parachute_internal_error, NO regression
        try:
            if validate is not None and not validate(next_val):
                validation_err = ValueError("Parachute validator returned False")
            if validation_err is None:
                active_contract = cfg.get("learnedContract") or self._contract_learner.get_contract(flag)
                ok, reason = verify_learned_contract(
                    next_val,
                    active_contract,
                    min_samples=int(cfg.get("learnedContractMinSamples", 200)),
                    min_null_rate_samples=int(cfg.get("learnedContractNullMinSamples", 1000)),
                    shadow_kind=cfg.get("shadowKind"),
                    enforce_in_behaviour_change=bool(cfg.get("enforceContractInBehaviourChange", False)),
                )
                if not ok:
                    failure_cat = "contract_violation"
                    validation_err = ValueError(reason or "Learned contract failed")
        except Exception as internal_err:
            if ctx.is_committed():
                raise
            self._emit({
                "flag": flag,
                "kind": "parachute_internal_error",
                "mode": mode,
                "identity": identity,
                "traits": tr,
                "error_message": str(internal_err),
                "reason": "Internal exception in validator/contract; fallback without regression",
            })
            return invoke_current()

        if validation_err is not None:
            ctx._fallback_chosen = True
            if ctx.is_committed():
                self._emit({
                    "flag": flag,
                    "kind": "post_commit_failure",
                    "mode": mode,
                    "identity": identity,
                    "traits": tr,
                    "error_message": str(validation_err),
                })
                raise validation_err
            try:
                fallback = invoke_current()
                cap = self._maybe_build_captured_case(
                    flag=flag, cfg=cfg, side_effects=side_effects, kind=failure_cat,
                    has_input=has_input, raw_input=input, current_result=fallback,
                    next_result=next_val, next_error=str(validation_err), traits=tr,
                )
                ev = {
                    "flag": flag,
                    "kind": "regression_recovered",
                    "mode": mode,
                    "identity": identity,
                    "traits": tr,
                    "error_message": str(validation_err),
                }
                if cap:
                    ev["capturedCase"] = cap
                self._emit(ev)
                return fallback
            except Exception as cur_err:
                self._emit({
                    "flag": flag,
                    "kind": "both_failed",
                    "mode": mode,
                    "identity": identity,
                    "traits": tr,
                    "error_message": str(cur_err),
                })
                raise

        self._emit({
            "flag": flag,
            "kind": "execution",
            "mode": mode,
            "identity": identity,
            "traits": tr,
            "latency_ms": int((time.monotonic() - t0) * 1000),
        })
        return next_val

    async def async_release(
        self,
        flag: str,
        *,
        current: Callable[[], Any],
        next: Callable[[ReleaseContext], Any],
        side_effects: str,
        validate: Callable[[Any], Any] | None = None,
        identity: str = "anonymous",
        traits: dict[str, Any] | None = None,
    ) -> Any:
        tr = traits or {}
        try:
            cfg = self._resolve_config(flag, identity, tr)
        except Exception:
            cfg = {"mode": "off"}
        mode = cfg.get("mode", "off")
        if mode == "off":
            res = current()
            return await res if asyncio.iscoroutine(res) else res
        if mode == "shadow":
            if side_effects != "none":
                self._emit({
                    "flag": flag,
                    "kind": "config_refused",
                    "mode": mode,
                    "identity": identity,
                    "traits": tr,
                    "reason": "Shadow mode refused because side_effects must be explicitly 'none'",
                })
            res = current()
            return await res if asyncio.iscoroutine(res) else res
        timeout_sec = float(cfg.get("timeoutMs", self.default_timeout_ms)) / 1000.0
        ctx = ReleaseContext(
            _on_late_commit=lambda: self._emit({
                "flag": flag,
                "kind": "late_commit_refused",
                "mode": mode,
                "identity": identity,
                "traits": tr,
                "reason": "commit refused: fallback already chosen",
            })
        )
        token = _ACTIVE_FLAG_CTX.set({"flag": flag, "identity": identity, "traits": tr, "mode": mode})
        try:
            async def _invoke_next() -> Any:
                out = next(ctx)
                return await out if asyncio.iscoroutine(out) else out

            task = asyncio.ensure_future(_invoke_next())

            def _on_late_done(t: asyncio.Future[Any]) -> None:
                if ctx._fallback_chosen and t.done() and not t.cancelled():
                    exc = t.exception()
                    if exc is not None:
                        self._emit({
                            "flag": flag,
                            "kind": "late_failure_after_timeout",
                            "mode": mode,
                            "identity": identity,
                            "traits": tr,
                            "error_message": str(exc),
                        })

            task.add_done_callback(_on_late_done)
            try:
                nv = await asyncio.wait_for(asyncio.shield(task), timeout=timeout_sec)
            except asyncio.TimeoutError as te:
                ctx.signal_aborted = True
                ctx._fallback_chosen = True
                raise te
            if validate is not None:
                try:
                    v_out = validate(nv)
                    ok = await v_out if asyncio.iscoroutine(v_out) else v_out
                except Exception as internal_err:
                    if ctx.is_committed():
                        raise
                    self._emit({
                        "flag": flag,
                        "kind": "parachute_internal_error",
                        "mode": mode,
                        "identity": identity,
                        "traits": tr,
                        "error_message": str(internal_err),
                    })
                    cur_res = current()
                    return await cur_res if asyncio.iscoroutine(cur_res) else cur_res
                if not ok:
                    raise ValueError("Parachute validator returned False")
            return nv
        except Exception as next_err:
            ctx._fallback_chosen = True
            if ctx.is_committed():
                self._emit({"flag": flag, "kind": "post_commit_failure", "mode": mode, "identity": identity, "traits": tr, "error_message": str(next_err)})
                raise
            try:
                cur_res = current()
                val = await cur_res if asyncio.iscoroutine(cur_res) else cur_res
                self._emit({"flag": flag, "kind": "regression_recovered", "mode": mode, "identity": identity, "traits": tr, "error_message": str(next_err)})
                return val
            except Exception as cur_err:
                self._emit({"flag": flag, "kind": "both_failed", "mode": mode, "identity": identity, "traits": tr, "error_message": str(cur_err)})
                raise
        finally:
            _ACTIVE_FLAG_CTX.reset(token)


_default_client = ParachuteClient()


def configure_parachute(**kwargs: Any) -> ParachuteClient:
    global _default_client
    _default_client = ParachuteClient(**kwargs)
    return _default_client


def release(flag: str, **kwargs: Any) -> Any:
    return _default_client.release(flag, **kwargs)


async def async_release(flag: str, **kwargs: Any) -> Any:
    return await _default_client.async_release(flag, **kwargs)
