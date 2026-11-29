import asyncio
import json
import random
import pytest

from parachute_sdk import (
    ParachuteClient,
    ParachuteConfigError,
    release,
    validate_release_config,
)


def test_differential_failure_and_both_failed():
    events = []
    client = ParachuteClient(on_event=events.append)
    client.set_static_config("checkout", {"mode": "live"})

    # 1. next fails, current succeeds -> fallback + regression_recovered
    res = client.release(
        "checkout",
        current=lambda: {"total": 100},
        next=lambda ctx: (_ for _ in ()).throw(RuntimeError("discount_code undefined")),
        side_effects="none",
        identity="user-1",
        traits={"user_type": "guest"},
    )
    assert res == {"total": 100}
    assert events[-1]["kind"] == "regression_recovered"

    # 2. both fail -> rethrow current's error, count both_failed (never regression)
    with pytest.raises(ValueError, match="bad input"):
        client.release(
            "checkout",
            current=lambda: (_ for _ in ()).throw(ValueError("bad input")),
            next=lambda ctx: (_ for _ in ()).throw(RuntimeError("next boom")),
            side_effects="none",
            identity="user-2",
        )
    assert events[-1]["kind"] == "both_failed"


def test_commit_point_never_runs_twice_and_blocks_fallback():
    charges = []
    events = []
    client = ParachuteClient(on_event=events.append)
    client.set_static_config("charge", {"mode": "live"})

    # Fail BEFORE commit -> fallback allowed
    res = client.release(
        "charge",
        current=lambda: {"charged": "old"},
        next=lambda ctx: (_ for _ in ()).throw(RuntimeError("pre-commit error")),
        side_effects="yes",
        identity="u1",
    )
    assert res == {"charged": "old"}
    assert events[-1]["kind"] == "regression_recovered"

    # Fail AFTER commit -> no fallback, no double charge, rethrow
    def _next_after_commit(ctx):
        ctx.commit(lambda: charges.append("card_charged"))
        raise RuntimeError("analytics crash after charge")

    with pytest.raises(RuntimeError, match="analytics crash after charge"):
        client.release(
            "charge",
            current=lambda: charges.append("DOUBLE_CHARGE"),
            next=_next_after_commit,
            side_effects="yes",
            identity="u2",
        )
    assert charges == ["card_charged"]
    assert events[-1]["kind"] == "post_commit_failure"


def test_shadow_mode_noise_cancellation_and_side_effects_refusal():
    with pytest.raises(ParachuteConfigError):
        validate_release_config("pay", side_effects="yes", config={"mode": "shadow"})

    events = []
    rng = random.Random(42)
    client = ParachuteClient(on_event=events.append, rng=rng.random)
    client.set_static_config("pricing", {
        "mode": "shadow",
        "shadowSample": 1.0,
        "calibrationSample": 1.0,
        "shadowKind": "refactor",
        "compare": {"numericTolerance": 0.01, "unorderedArrays": ["tags"]},
    })

    seq = {"n": 0}
    def _current():
        seq["n"] += 1
        return {"total": 100.00, "req_id": f"id-{seq['n']}", "tags": ["a", "b"]}

    def _next(ctx):
        return {"total": 100.005, "req_id": "id-next", "tags": ["b", "a"]}

    out = client.release("pricing", current=_current, next=_next, side_effects="none", identity="u3")
    client.flush()
    assert out["total"] == 100.00
    assert events[-1]["kind"] == "shadow_match"


def test_async_timeout_and_chaos_unreachable():
    events = []
    client = ParachuteClient(
        ingest_url="http://127.0.0.1:19999/dead",
        on_event=events.append,
    )
    client.set_static_config("slow_flag", {"mode": "live", "timeoutMs": 30})

    async def _run():
        async def _slow_next(ctx):
            await asyncio.sleep(0.2)
            return "new"
        res = await client.async_release(
            "slow_flag",
            current=lambda: "old_fast",
            next=_slow_next,
            side_effects="none",
            identity="u4",
        )
        assert res == "old_fast"

    asyncio.run(_run())
    client.flush()  # dead ingest URL never raises
    assert events[-1]["kind"] == "regression_recovered"

    # Unknown flag -> G4 current()
    out = client.release(
        "missing_flag",
        current=lambda: "safe_current",
        next=lambda ctx: "unsafe_next",
        side_effects="none",
        identity="u5",
    )
    assert out == "safe_current"


def test_p1_1_hardening_holes_python():
    import inspect
    events = []
    tracked = []

    class DummyFs:
        def get_identity_flags(self, *a, **kw):
            import time
            time.sleep(0.5)
            raise TimeoutError("slow flagsmith")

        def track_event(self, name, **kw):
            tracked.append(name)

    client = ParachuteClient(flagsmith=DummyFs(), on_event=events.append, config_timeout_ms=30)

    # Hole 3: side_effects is required with NO default
    sig = inspect.signature(client.release)
    assert sig.parameters["side_effects"].default is inspect.Parameter.empty
    with pytest.raises(TypeError):
        client.release("f", current=lambda: 1, next=lambda ctx: 2)  # type: ignore[call-arg]

    # Hole 3b: typo/unknown side_effects refuses shadow
    client.set_static_config("sh_typo", {"mode": "shadow", "shadowSample": 1.0})
    ran = {"next": 0}
    res = client.release(
        "sh_typo",
        current=lambda: "cur",
        next=lambda ctx: ran.__setitem__("next", 1) or "nxt",
        side_effects="maybe",
        identity="u-typo",
    )
    client.flush()
    assert res == "cur"
    assert ran["next"] == 0
    assert events[-1]["kind"] == "config_refused"

    # Hole 6: validator exception -> parachute_internal_error, NO regression
    client.set_static_config("val_boom", {"mode": "live"})
    def _broken_validator(val):
        raise RuntimeError("validator internal crash")

    res2 = client.release(
        "val_boom",
        current=lambda: "safe",
        next=lambda ctx: "candidate",
        validate=_broken_validator,
        side_effects="none",
        identity="u-val",
    )
    assert res2 == "safe"
    assert events[-1]["kind"] == "parachute_internal_error"
    assert tracked == []
    assert sig is not None

    # Hole 4: slow Flagsmith (500ms) hits config_timeout_ms (30ms) and falls back immediately
    import time
    t_cfg0 = time.monotonic()
    res_slow_cfg = client.release(
        "unseen_slow_flag",
        current=lambda: "fast_fallback",
        next=lambda ctx: "slow_next",
        side_effects="none",
        identity="u-slow-cfg",
    )
    elapsed_ms = (time.monotonic() - t_cfg0) * 1000
    assert res_slow_cfg == "fast_fallback"
    assert elapsed_ms < 250

    # Hole 5: learned contract needs >=200 samples (or >=1000 for null-rate) and is off in behaviour_change
    from parachute_sdk.compare import verify_learned_contract
    small_contract = {"sample_count": 50, "fields": {"a": {"types": ["number"], "null_rate": 0.0}}}
    assert verify_learned_contract({"b": 1}, small_contract)[0] is True
    mature_contract = {"sample_count": 250, "fields": {"a": {"types": ["number"], "null_rate": 0.0}}}
    assert verify_learned_contract({"b": 1}, mature_contract)[0] is True  # <1000 for missing key
    assert verify_learned_contract({"a": "wrong"}, mature_contract)[0] is False  # wrong type at >=200
    assert verify_learned_contract({"a": "wrong"}, mature_contract, shadow_kind="behaviour_change")[0] is True

    # Hole 1 & 2 (async): commit refused after timeout + late failure caught without unhandled task exception
    async def _async_late_holes():
        client.set_static_config("async_late", {"mode": "live", "timeoutMs": 20})
        charges = []

        async def _slow_late_commit_and_reject(ctx):
            await asyncio.sleep(0.06)
            ctx.commit(lambda: charges.append("bad_charge"))
            raise RuntimeError("late boom")

        async def _slow_late_reject(ctx):
            await asyncio.sleep(0.06)
            raise RuntimeError("late unhandled boom")

        from parachute_sdk.release import ReleaseContext
        refused_ctx = ReleaseContext(_fallback_chosen=True)
        with pytest.raises(RuntimeError, match="commit refused: fallback already chosen"):
            refused_ctx.commit(lambda: charges.append("never"))
        assert charges == []

        out_a = await client.async_release(
            "async_late",
            current=lambda: "old_safe",
            next=_slow_late_commit_and_reject,
            side_effects="yes",
            identity="u-async-1",
        )
        assert out_a == "old_safe"
        await asyncio.sleep(0.08)
        assert charges == []
        assert any(e["kind"] == "late_commit_refused" for e in events)

        out_b = await client.async_release(
            "async_late",
            current=lambda: "old_safe_2",
            next=_slow_late_reject,
            side_effects="none",
            identity="u-async-2",
        )
        assert out_b == "old_safe_2"
        await asyncio.sleep(0.08)
        assert any(e["kind"] == "late_failure_after_timeout" for e in events)

    asyncio.run(_async_late_holes())


def test_scale_dropped_counter_and_local_eval_bounded_memory():
    class LocalEvalFs:
        enable_local_evaluation = True

        def __init__(self):
            self.id_calls = 0

        def get_identity_flags(self, identifier, traits=None):
            self.id_calls += 1
            mode = "off" if identifier == "id-99" else "live"
            return type("Flags", (), {"get_feature_value": lambda _s, _f: {"mode": mode}})()

    fs = LocalEvalFs()
    client = ParachuteClient(flagsmith=fs, max_queue_size=4, local_evaluation=True)
    for i in range(150):
        out = client.release(
            "py_scale",
            current=lambda: "cur",
            next=lambda ctx, _i=i: (_ for _ in ()).throw(RuntimeError(f"err-{_i}")) if _i < 10 else "nxt",
            side_effects="none",
            identity=f"id-{i}",
        )
        if i == 99 or i < 10:
            assert out == "cur"
        else:
            assert out == "nxt"

    assert fs.id_calls == 150
    assert len(client._last_known) <= 1
    assert client.get_dropped_count() == 145  # 149 live events (10 regressions + 139 executions) into max_queue_size=4


def test_companion_flag_pc_prefix_never_repurposes_app_flag():
    seen_flags: list[str] = []

    class CompanionOnlyFs:
        enable_local_evaluation = True

        def get_identity_flags(self, identifier, traits=None):
            def _get_val(flag_name: str):
                seen_flags.append(flag_name)
                if flag_name == "new_checkout":
                    # App's own feature value (must NOT be repurposed as Parachute config)
                    return json.dumps({"mode": "live", "appVariant": "treatment"})
                if flag_name == "pc_new_checkout":
                    return json.dumps({"mode": "shadow", "shadowSample": 1.0, "shadowKind": "refactor"})
                return None

            return type("Flags", (), {"get_feature_value": lambda _s, f: _get_val(f)})()

    client = ParachuteClient(flagsmith=CompanionOnlyFs(), local_evaluation=True)
    out = client.release(
        "new_checkout",
        current=lambda: "old_val",
        next=lambda _ctx: "new_val",
        side_effects="none",
        identity="user-pc-1",
    )
    assert out == "old_val"  # shadow mode from pc_new_checkout returns current!
    assert seen_flags == ["pc_new_checkout"]
    assert "new_checkout" not in seen_flags


def test_input_capture_only_failures_redacted_allowlist_and_side_effects_guard():
    events_off: list[dict] = []
    client_off = ParachuteClient(on_event=events_off.append)
    client_off.set_static_config("py_cap_off", {"mode": "live"})
    client_off.release(
        "py_cap_off",
        input={"subtotal": 100, "secret": "s3cr3t"},
        current=lambda inp: {"total": inp["subtotal"]},
        next=lambda _inp, _ctx: (_ for _ in ()).throw(RuntimeError("boom")),
        side_effects="none",
        identity="u-off",
    )
    reg_off = next(e for e in events_off if e["kind"] == "regression_recovered")
    assert "capturedCase" not in reg_off

    events_on: list[dict] = []
    client = ParachuteClient(on_event=events_on.append)
    client.set_static_config(
        "py_cap_on",
        {
            "mode": "live",
            "capture": {
                "enabled": True,
                "fieldAllowlist": ["subtotal", "email", "coupon"],
                "maxBytes": 2048,
            },
        },
    )

    # Passing run never attaches capturedCase
    res_ok = client.release(
        "py_cap_on",
        input={"subtotal": 50, "email": "pass@example.com"},
        current=lambda inp: {"total": inp["subtotal"]},
        next=lambda inp, _ctx: {"total": inp["subtotal"] * 2},
        side_effects="none",
        identity="u-ok",
    )
    assert res_ok == {"total": 100}
    exec_ev = next(e for e in events_on if e["kind"] == "execution")
    assert "capturedCase" not in exec_ev

    # Failing run captures allowlisted + redacted fields
    res_fail = client.release(
        "py_cap_on",
        input={"subtotal": 120, "coupon": "SAVE20", "email": "pii@company.com", "secret": "drop-me"},
        current=lambda inp: {"total": inp["subtotal"]},
        next=lambda _inp, _ctx: (_ for _ in ()).throw(RuntimeError("npe")),
        side_effects="none",
        identity="u-fail",
    )
    assert res_fail == {"total": 120}
    reg_ev = next(e for e in events_on if e["kind"] == "regression_recovered")
    cap = reg_ev["capturedCase"]
    assert cap["input"]["subtotal"] == 120
    assert cap["input"]["coupon"] == "SAVE20"
    assert "secret" not in cap["input"]
    assert "pii@company.com" not in json.dumps(cap)

    # Refuses capture on side_effects='yes' unless allowWithSideEffects=True
    events_se: list[dict] = []
    client_se = ParachuteClient(on_event=events_se.append)
    client_se.set_static_config("py_cap_se", {"mode": "live", "capture": {"enabled": True}})
    client_se.release(
        "py_cap_se",
        input={"order": 1},
        current=lambda inp: inp,
        next=lambda _inp, _ctx: (_ for _ in ()).throw(RuntimeError("boom-se")),
        side_effects="yes",
        identity="u-se",
    )
    reg_se = next(e for e in events_se if e["kind"] == "regression_recovered")
    assert "capturedCase" not in reg_se


def test_exposure_pct_and_segment_boundaries():
    events: list[dict] = []
    client = ParachuteClient(on_event=events.append)
    client.set_static_config(
        "py_checkout_v2",
        {
            "mode": "live",
            "exposurePct": 25,
            "allowedSegments": [{"trait": "user_type", "value": "logged_in"}],
            "excludedSegments": [{"trait": "user_type", "value": "guest"}],
        },
    )

    # Excluded guest users stay on current regardless of identity bucket
    for i in range(40):
        out = client.release(
            "py_checkout_v2",
            current=lambda: "old",
            next=lambda _ctx: "new",
            side_effects="none",
            identity=f"guest-{i}",
            traits={"user_type": "guest"},
        )
        assert out == "old"

    # Non-allowed segment stays on current
    out_trial = client.release(
        "py_checkout_v2",
        current=lambda: "old",
        next=lambda _ctx: "new",
        side_effects="none",
        identity="trial-1",
        traits={"user_type": "trial"},
    )
    assert out_trial == "old"

    # Logged-in cohort receives deterministic ~25% exposure
    moved = 0
    for i in range(400):
        ident = f"py-member-{i}"
        traits = {"user_type": "logged_in"}
        first = client.release(
            "py_checkout_v2",
            current=lambda: "old",
            next=lambda _ctx: "new",
            side_effects="none",
            identity=ident,
            traits=traits,
        )
        second = client.release(
            "py_checkout_v2",
            current=lambda: "old",
            next=lambda _ctx: "new",
            side_effects="none",
            identity=ident,
            traits=traits,
        )
        assert first == second
        if first == "new":
            moved += 1
    assert 60 < moved < 140





