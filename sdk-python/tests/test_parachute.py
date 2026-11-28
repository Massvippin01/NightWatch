import asyncio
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
