import json
import sys
from pathlib import Path

# Add reference dir
sys.path.append(str(Path(__file__).parent / "reference"))
import stats
from stats import VariantStats, compare_to_control, srm_p_value

test_cases = [
    # 1. Normal checkout increase (5% vs 6%, 1000 users each)
    {
        "name": "checkout_increase_normal",
        "control": {"n": 1000, "sum": 50.0, "sum_squares": 50.0},
        "treatment": {"n": 1000, "sum": 60.0, "sum_squares": 60.0},
    },
    # 2. Buggy error spike (0.5% vs 9.8%, 1200 users each)
    {
        "name": "error_spike_bug",
        "control": {"n": 1200, "sum": 6.0, "sum_squares": 6.0},
        "treatment": {"n": 1200, "sum": 118.0, "sum_squares": 118.0},
    },
    # 3. Tiny sample below threshold (e.g., n=1) -> None
    {
        "name": "tiny_sample_n1",
        "control": {"n": 1, "sum": 1.0, "sum_squares": 1.0},
        "treatment": {"n": 100, "sum": 5.0, "sum_squares": 5.0},
    },
    # 4. Zero conversions in control (mean == 0) -> None
    {
        "name": "zero_conversions_control",
        "control": {"n": 500, "sum": 0.0, "sum_squares": 0.0},
        "treatment": {"n": 500, "sum": 10.0, "sum_squares": 10.0},
    },
    # 5. Identical performance (every value identical, no variance)
    {
        "name": "identical_performance",
        "control": {"n": 50, "sum": 50.0, "sum_squares": 50.0},
        "treatment": {"n": 50, "sum": 50.0, "sum_squares": 50.0},
    },
    # 6. Continuous revenue / value metric
    {
        "name": "continuous_value_metric",
        "control": {"n": 200, "sum": 5420.50, "sum_squares": 195430.25},
        "treatment": {"n": 200, "sum": 6120.75, "sum_squares": 241200.50},
    },
    # 7. Small conversion count (5 conversions in 100 users)
    {
        "name": "small_sample_conversions",
        "control": {"n": 100, "sum": 5.0, "sum_squares": 5.0},
        "treatment": {"n": 100, "sum": 8.0, "sum_squares": 8.0},
    },
]

fixtures = []
for tc in test_cases:
    c = VariantStats(**tc["control"])
    t = VariantStats(**tc["treatment"])
    inf = compare_to_control(c, t)
    fixtures.append({
        "name": tc["name"],
        "control": tc["control"],
        "treatment": tc["treatment"],
        "inference": None if inf is None else {
            "lift": inf.lift,
            "ci_low": inf.ci_low,
            "ci_high": inf.ci_high,
            "chance_to_win": inf.chance_to_win,
        }
    })

srm_cases = [
    # 1. Balanced 50/50 split with large sample -> p close to 1
    {"name": "srm_balanced_50_50", "observed": [500, 500], "expected": [0.5, 0.5]},
    # 2. Slight drift within normal variance
    {"name": "srm_slight_drift", "observed": [485, 515], "expected": [0.5, 0.5]},
    # 3. Severe mismatch (e.g., 400 vs 600) -> p < 0.001
    {"name": "srm_severe_mismatch", "observed": [400, 600], "expected": [0.5, 0.5]},
    # 4. Multi-variant split 3-way (e.g. 50/25/25)
    {"name": "srm_three_way", "observed": [500, 260, 240], "expected": [0.5, 0.25, 0.25]},
    # 5. Invalid / empty -> None
    {"name": "srm_empty", "observed": [0, 0], "expected": [0.5, 0.5]},
    # 6. Single variant -> None
    {"name": "srm_single_variant", "observed": [100], "expected": [1.0]},
]

srm_fixtures = []
for sc in srm_cases:
    p = srm_p_value(sc["observed"], sc["expected"])
    srm_fixtures.append({
        "name": sc["name"],
        "observed": sc["observed"],
        "expected": sc["expected"],
        "srm_p_value": p,
    })

output = {
    "compare_to_control": fixtures,
    "srm_p_value": srm_fixtures,
}

out_path = Path(__file__).parent / "stats_fixtures.json"
out_path.write_text(json.dumps(output, indent=2), encoding="utf-8")
print(f"Wrote {len(fixtures)} compare_to_control and {len(srm_fixtures)} srm fixtures to {out_path}")
