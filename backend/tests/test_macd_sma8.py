"""The "MACD Cross + SMA 8" built-in: MACD(12, 26, 9) line crosses its signal line, with the candle that just closed on the trend's side of the SMA 8.

CALL = the MACD line (green) crosses ABOVE the signal line (red) and the close is above the SMA 8. PUT = it crosses BELOW and the close is below the SMA 8.
A cross on the wrong side of the SMA 8 is ignored. The expected answer is computed here independently of the spec engine, on many random walks.

Run from backend/:  .venv\\Scripts\\python tests\\test_macd_sma8.py"""
import random
import sys
from pathlib import Path

import pandas as pd

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

from app import evaluator, indicators as ind  # noqa: E402
from app.builtins import BUILTINS  # noqa: E402
from app.spec import validate_spec  # noqa: E402

B = next(b for b in BUILTINS if b["key"] == "macd-sma8")
SPEC = validate_spec(B["spec"])["spec"]
T0 = 1_700_000_040


def walk(n, seed, drift=0.0):
    random.seed(seed)
    rows, p = [], 100.0
    for i in range(n):
        o = p
        c = p + random.gauss(drift, 0.35)
        rows.append({"t": T0 + 60 * i, "o": o, "h": max(o, c) + abs(random.gauss(0, 0.1)), "l": min(o, c) - abs(random.gauss(0, 0.1)), "c": c, "n": 60})
        p = c
    return rows


def expected(rows):
    """What the rule says for the LAST candle, worked out straight from the closes."""
    close = pd.Series([r["c"] for r in rows])
    line, sig, _ = ind.macd(close, 12, 26, 9)
    sma = close.rolling(8).mean()
    up = line.iloc[-1] > sig.iloc[-1] and line.iloc[-2] <= sig.iloc[-2]
    dn = line.iloc[-1] < sig.iloc[-1] and line.iloc[-2] >= sig.iloc[-2]
    if up and close.iloc[-1] > sma.iloc[-1]:
        return "CALL"
    if dn and close.iloc[-1] < sma.iloc[-1]:
        return "PUT"
    return "SKIP"


def test_it_follows_the_rule_exactly_on_random_walks():
    seen = {"CALL": 0, "PUT": 0, "SKIP": 0}
    ignored = 0
    for seed in range(40):
        rows = walk(260, seed, drift=0.02 if seed % 2 else -0.02)
        for cut in range(80, 261, 3):
            got = evaluator.evaluate(SPEC, rows[:cut], None, {}).direction
            want = expected(rows[:cut])
            assert got == want, (seed, cut, got, want)
            seen[want] += 1
            close = pd.Series([r["c"] for r in rows[:cut]])
            line, sig, _ = ind.macd(close, 12, 26, 9)
            crossed = (line.iloc[-1] > sig.iloc[-1]) != (line.iloc[-2] > sig.iloc[-2])
            ignored += crossed and want == "SKIP"
    assert seen["CALL"] > 5 and seen["PUT"] > 5, seen
    assert ignored > 0, "some crosses happened on the wrong side of the SMA 8 and were ignored"


def test_a_cross_against_the_sma8_is_ignored():
    for seed in range(40):
        rows = walk(260, seed)
        for cut in range(80, 261):
            close = pd.Series([r["c"] for r in rows[:cut]])
            line, sig, _ = ind.macd(close, 12, 26, 9)
            sma = close.rolling(8).mean()
            if line.iloc[-1] > sig.iloc[-1] and line.iloc[-2] <= sig.iloc[-2] and close.iloc[-1] <= sma.iloc[-1]:
                assert evaluator.evaluate(SPEC, rows[:cut], None, {}).direction == "SKIP"
                return
    raise AssertionError("no up-cross below the SMA 8 found to test")


def test_it_needs_enough_candles_and_is_a_paper_strategy():
    assert evaluator.evaluate(SPEC, walk(30, 1), None, {}).direction == "SKIP"
    assert B["status"] == "paper" and B["spec"]["timeframes"] == [60, 300, 900]


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
    print("macd + sma8 tests passed")
