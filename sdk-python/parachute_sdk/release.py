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
from .redact import redact_string, redact_value

T = TypeVar("T")

_ACTIVE_FLAG_CTX: contextvars.ContextVar[dict[str, Any] | None] = contextvars.ContextVar(
    "parachute_active_flag", default=None
)


class ParachuteConfigError(ValueError):
    """Raised when configuration violates SPEC rules (e.g., shadow + sideEffects='yes')."""


@dataclass
class ReleaseContext:
    signal_aborted: bool = False
    _committed: bool = False
    _commit_count: int = 0

    def is_committed(self) -> bool:
        return self._committed

    def commit(self, fn: Callable[[], Any]) -> Any:
        if self._commit_count >= 1:
            raise RuntimeError("Parachute commit violation: ctx.commit() cannot run twice")
        self._commit_count += 1
        self._committed = True
        return fn()


def validate_release_config(flag: str, *, side_effects: str, config: dict[str, Any] | None) -> None:
    if config and config.get("mode") == "shadow" and side_effects == "yes":
        raise ParachuteConfigError(
            f"Parachute refused shadow mode for flag '{flag}': side_effects='yes' cannot run in shadow."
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

    def __post_init__(self) -> None:
        self._last_known: dict[str, dict[str, Any]] = {}
        self._noisy_by_flag: dict[str, set[str]] = {}
        self._contract_learner = SchemaContractLearner()
        self._queue: list[dict[str, Any]] = []
        self._lock = threading.Lock()
        self._executor = ThreadPoolExecutor(max_workers=8)
        self._pending_futures: list[Any] = []

    def set_static_config(self, flag: str, cfg: dict[str, Any]) -> None:
        self.static_configs[flag] = cfg
        self._last_known[flag] = cfg

    def _resolve_config(self, flag: str, identity: str, traits: dict[str, Any]) -> dict[str, Any]:
        if flag in self.static_configs:
            return self.static_configs[flag]
        if self.flagsmith is not None:
            try:
                if hasattr(self.flagsmith, "get_identity_flags"):
                    fl = self.flagsmith.get_identity_flags(identity, traits=traits)
                    norm = _normalize_config(fl.get_feature_value(flag))
                    if norm:
                        self._last_known[flag] = norm
                        return norm
                if hasattr(self.flagsmith, "get_environment_flags"):
                    efl = self.flagsmith.get_environment_flags()
                    norm = _normalize_config(efl.get_feature_value(flag))
                    if norm:
                        self._last_known[flag] = norm
                        return norm
            except Exception:
                pass
        return self._last_known.get(flag, {"mode": "off"})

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
                if len(self._queue) >= 500:
                    self._queue.pop(0)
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
        if not self.ingest_url or not batch:
            return
        try:
            data = json.dumps({"events": batch}).encode("utf-8")
            headers = {"Content-Type": "application/json"}
            if self.api_key:
                headers["x-parachute-key"] = self.api_key
            req = urllib.request.Request(self.ingest_url, data=data, headers=headers, method="POST")
            with urllib.request.urlopen(req, timeout=2):
                pass
        except Exception:
            pass

    def release(
        self,
        flag: str,
        *,
        current: Callable[[], T],
        next: Callable[[ReleaseContext], T],
        validate: Callable[[T], bool] | None = None,
        compare: Callable[[T, T], bool] | None = None,
        side_effects: str = "none",
        identity: str = "anonymous",
        traits: dict[str, Any] | None = None,
    ) -> T:
        tr = traits or {}
        try:
            cfg = self._resolve_config(flag, identity, tr)
        except Exception:
            cfg = {"mode": "off"}

        mode = cfg.get("mode", "off")
        if mode == "off":
            return current()

        if mode == "shadow" and side_effects == "yes":
            self._emit({
                "flag": flag,
                "kind": "config_refused",
                "mode": mode,
                "identity": identity,
                "traits": tr,
                "reason": "Shadow mode refused because side_effects='yes'",
            })
            return current()

        if mode == "shadow":
            current_val = current()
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
                                second = current()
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
                            nv = next(ctx)
                        except Exception as ex:
                            self._emit({
                                "flag": flag,
                                "kind": "shadow_error",
                                "mode": "shadow",
                                "identity": identity,
                                "traits": tr,
                                "error_message": str(ex),
                            })
                            return
                        if validate is not None and not validate(nv):
                            self._emit({
                                "flag": flag,
                                "kind": "shadow_error",
                                "mode": "shadow",
                                "identity": identity,
                                "traits": tr,
                                "reason": "Shadow validate() returned False",
                            })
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
                            self._emit({
                                "flag": flag,
                                "kind": "shadow_match" if eq else "shadow_mismatch",
                                "mode": "shadow",
                                "identity": identity,
                                "traits": tr,
                            })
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
                        self._emit({
                            "flag": flag,
                            "kind": "shadow_mismatch" if diffs else "shadow_match",
                            "mode": "shadow",
                            "identity": identity,
                            "traits": tr,
                            "diffs": diffs or None,
                            "learned_contract": contract,
                        })
                    except Exception:
                        pass

                fut = self._executor.submit(_run_bg)
                with self._lock:
                    self._pending_futures.append(fut)
            return current_val

        # live / released
        ctx = ReleaseContext()
        token = _ACTIVE_FLAG_CTX.set({"flag": flag, "identity": identity, "traits": tr, "mode": mode})
        t0 = time.monotonic()
        try:
            next_val = next(ctx)
            if validate is not None and not validate(next_val):
                raise ValueError("Parachute validator returned False")
            active_contract = cfg.get("learnedContract") or self._contract_learner.get_contract(flag)
            ok, reason = verify_learned_contract(next_val, active_contract)
            if not ok:
                raise ValueError(reason or "Learned contract failed")
            self._emit({
                "flag": flag,
                "kind": "execution",
                "mode": mode,
                "identity": identity,
                "traits": tr,
                "latency_ms": int((time.monotonic() - t0) * 1000),
            })
            return next_val
        except Exception as next_err:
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
                fallback = current()
                self._emit({
                    "flag": flag,
                    "kind": "regression_recovered",
                    "mode": mode,
                    "identity": identity,
                    "traits": tr,
                    "error_message": str(next_err),
                    "reason": str(next_err),
                })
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

    async def async_release(
        self,
        flag: str,
        *,
        current: Callable[[], Any],
        next: Callable[[ReleaseContext], Any],
        validate: Callable[[Any], Any] | None = None,
        side_effects: str = "none",
        identity: str = "anonymous",
        traits: dict[str, Any] | None = None,
    ) -> Any:
        tr = traits or {}
        cfg = self._resolve_config(flag, identity, tr)
        mode = cfg.get("mode", "off")
        if mode == "off":
            res = current()
            return await res if asyncio.iscoroutine(res) else res
        if mode == "shadow":
            if side_effects == "yes":
                res = current()
                return await res if asyncio.iscoroutine(res) else res
            res = current()
            return await res if asyncio.iscoroutine(res) else res
        timeout_sec = float(cfg.get("timeoutMs", self.default_timeout_ms)) / 1000.0
        ctx = ReleaseContext()
        token = _ACTIVE_FLAG_CTX.set({"flag": flag, "identity": identity, "traits": tr, "mode": mode})
        try:
            async def _invoke_next() -> Any:
                out = next(ctx)
                return await out if asyncio.iscoroutine(out) else out

            try:
                nv = await asyncio.wait_for(_invoke_next(), timeout=timeout_sec)
            except asyncio.TimeoutError as te:
                ctx.signal_aborted = True
                raise te
            if validate is not None:
                v_out = validate(nv)
                ok = await v_out if asyncio.iscoroutine(v_out) else v_out
                if not ok:
                    raise ValueError("Parachute validator returned False")
            return nv
        except Exception as next_err:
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
