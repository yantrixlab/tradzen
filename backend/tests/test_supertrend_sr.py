"""The "Supertrend + Support/Resistance" built-in: a trend-continuation bounce.

CALL = Supertrend up + price touched a demand zone (support) + the closed candle is a decisive green one that closed back above the zone's top, with room above.
PUT is the mirror. All three must agree, so every missing piece means no signal.

Run from backend/:  .venv\\Scripts\\python tests\\test_supertrend_sr.py"""
import random
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

from app import evaluator  # noqa: E402
from app.builtins import BUILTINS  # noqa: E402
from app.spec import validate_spec  # noqa: E402

B = next(b for b in BUILTINS if b["key"] == "supertrend-sr")
SPEC = validate_spec(B["spec"])["spec"]
T0 = 1_700_000_040


def row(i, o, h, l, c):
    return {"t": T0 + 60 * i, "o": o, "h": h, "l": l, "c": c, "n": 60}


def uptrend_bounce(seed=1, pull=0.4, last="bounce"):
    """~70 noisy candles drifting up, a tight 8-candle base (the future support), a strong departure and two more up-candles, a slow pullback into the base,
    then `last`: 'bounce' = a wick into the base and a decisive green close back above it; 'inside' = a flat candle that stays inside; 'far' = a green candle far above."""
    random.seed(seed)
    rows, p = [], 100.0

    def add(o, c, wu=0.2, wd=0.2):
        rows.append(row(len(rows), o, max(o, c) + wu, min(o, c) - wd, c))
    for _ in range(70):
        o = p
        c = p + random.uniform(-0.2, 0.35)
        add(o, c, 0.25, 0.25)
        p = c
    for _ in range(8):
        add(p + random.uniform(-0.08, 0.08), p + random.uniform(-0.08, 0.08), 0.1, 0.1)
    hi, lo = max(r["h"] for r in rows[-8:]), min(r["l"] for r in rows[-8:])
    add(p, p + 1.1, 0.05, 0.05)
    p += 1.1
    for _ in range(2):
        add(p, p + 0.45, 0.1, 0.1)
        p += 0.45
    while p - pull > hi + 0.2:
        add(p, p - pull, 0.1, 0.1)
        p -= pull
    if last == "bounce":
        rows.append(row(len(rows), p, hi + 1.0, lo + 0.1, hi + 0.9))
    elif last == "inside":
        rows.append(row(len(rows), p, p + 0.02, p - 0.02, p + 0.01))
    else:
        rows.append(row(len(rows), p, p + 3.0, p - 0.02, p + 2.9))
    return rows


def mirror(rows, pivot=200.0):
    return [{**r, "o": pivot - r["o"], "h": pivot - r["l"], "l": pivot - r["h"], "c": pivot - r["c"]} for r in rows]


def ev(rows):
    return evaluator.evaluate(SPEC, rows, None, {})


def test_a_bounce_off_support_in_an_up_trend_is_a_call():
    for seed in range(1, 6):
        r = ev(uptrend_bounce(seed))
        assert r.direction == "CALL" and r.agree == 3, (seed, r.direction, r.reason)
        assert [f["key"] for f in r.factors] == ["trend", "level", "bounce"]


def test_the_mirror_a_rejection_at_resistance_in_a_down_trend_is_a_put():
    for seed in range(1, 6):
        r = ev(mirror(uptrend_bounce(seed)))
        assert r.direction == "PUT" and r.agree == 3, (seed, r.direction, r.reason)


def test_every_missing_piece_means_no_signal():
    assert ev(uptrend_bounce(1, last="inside")).direction == "SKIP", "no decisive candle off the level"
    assert ev(uptrend_bounce(1, last="far")).direction == "SKIP", "price is nowhere near a zone"
    assert ev(uptrend_bounce(1)).direction == "CALL"
    # a trend that is already down: the same bounce candle does not count
    down = uptrend_bounce(1)
    for r in down[-14:-1]:
        d = 2.2
        r["o"] -= d * 3; r["h"] -= d * 3; r["l"] -= d * 3; r["c"] -= d * 3
    assert ev(down).direction != "CALL"
    assert ev(uptrend_bounce(1)[:50]).direction == "SKIP", "too few candles: the strategy needs 60"


def test_it_fits_any_price_scale():
    for k in (0.001, 1000.0):
        rows = [{**r, "o": r["o"] * k, "h": r["h"] * k, "l": r["l"] * k, "c": r["c"] * k} for r in uptrend_bounce(2)]
        assert ev(rows).direction == "CALL", k


def test_it_is_a_paper_strategy_in_the_library():
    assert B["status"] == "paper" and "support resistance" in B["tags"] and B["spec"]["timeframes"] == [60, 300, 900]


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
    print("supertrend + support/resistance tests passed")
