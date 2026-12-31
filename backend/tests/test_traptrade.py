"""Trap Trading (app/traptrade.py, built-in `trap-trading`): at a line where price turned, the obvious picture is traded the other way. Hand-drawn charts, one per picture, and the
rules every picture keeps: nothing looks ahead, and the mirrored chart gives the mirrored trade.

Run from backend/:  .venv\\Scripts\\python -m pytest tests/test_traptrade.py -q
"""
import random

import pandas as pd

from app import evaluator, traptrade
from app.builtins import BUILTINS
from app.spec import validate_spec

B = next(x for x in BUILTINS if x["key"] == "trap-trading")
T0 = 1_700_000_040


def frame(cs):
    """cs = [(open, high, low, close)]"""
    return pd.DataFrame([(T0 + 60 * i, *c) for i, c in enumerate(cs)], columns=["t", "open", "high", "low", "close"])


def candle(o, c, up=0.1, down=0.1):
    return (o, max(o, c) + up, min(o, c) - down, c)


def mirror(cs):
    return [(200 - o, 200 - l, 200 - h, 200 - c) for o, h, l, c in cs]


def path(start, steps):
    """one candle for each step, open to open + step"""
    out, at = [], start
    for s in steps:
        out.append(candle(at, at + s))
        at += s
    return out


# a climb to a top (the line: 104.9 to 105.0), a fall well away from it, and the way back to just under it
TOP = path(100.0, [0.1, -0.1] * 10 + [0.6] * 8 + [-0.9] * 6 + [0.1, -0.1] * 6 + [0.7] * 6)


def said(cs, **params):
    return [(x["i"], x["why"], x["dir"]) for x in traptrade.analyse(frame(cs), **params)["signals"]]


def last(cs):
    """the pictures read on the newest candle"""
    return [(why, way) for i, why, way in said(cs) if i == len(cs) - 1]


def test_the_line_is_drawn_from_the_turning_candles_body_to_the_end_of_its_wick():
    z = [z for z in traptrade.analyse(frame(TOP))["lines"] if z["from"] == 27]
    assert z and abs(z[0]["lo"] - 104.8) < 1e-9 and abs(z[0]["hi"] - 104.9) < 1e-9, traptrade.analyse(frame(TOP))["lines"]


def test_a_big_candle_at_the_line_that_does_not_break_it_is_traded_against():
    at = TOP[-1][3]                                                       # 104.2
    big = candle(at, at + 1.0, up=0.0)
    big = (big[0], 105.0, big[2], 104.75)                                 # green, reaches into the line, closes under it
    assert last(TOP + [big]) == [("big", -1)], said(TOP + [big])[-3:]
    assert last(mirror(TOP + [big])) == [("big", 1)]


def test_a_break_answered_by_a_small_candle_still_beyond_the_line_is_traded_against():
    broke = candle(104.2, 105.8)                                          # a strong close through the line
    back = candle(105.8, 105.6)                                           # a small red candle, still above it
    assert last(TOP + [broke, back]) == [("creep", -1)], said(TOP + [broke, back])[-3:]
    assert last(mirror(TOP + [broke, back])) == [("creep", 1)]


def test_a_line_just_broken_and_taken_straight_back_is_traded_with_the_first_break():
    broke, back = candle(104.2, 105.8), candle(105.8, 104.1)
    assert last(TOP + [broke, back]) == [("reclaim", 1)], said(TOP + [broke, back])[-3:]
    assert last(mirror(TOP + [broke, back])) == [("reclaim", -1)]


def test_nothing_looks_ahead_and_the_mirrored_chart_gives_the_mirrored_trade():
    for seed in range(8):
        rnd, at, cs = random.Random(seed), 100.0, []
        for _ in range(300):
            step = rnd.gauss(0, 0.5)
            cs.append(candle(at, at + step, up=abs(rnd.gauss(0, 0.2)), down=abs(rnd.gauss(0, 0.2))))
            at += step
        whole = said(cs)
        assert whole, seed
        assert said(cs[:220]) == [x for x in whole if x[0] < 220], seed
        assert [(i, why, -way) for i, why, way in said(mirror(cs))] == whole, seed


def test_the_built_in_strategy_answers_with_the_picture_on_the_newest_candle():
    v = validate_spec(B["spec"])
    assert v["ok"] and B["status"] == "paper", v["errors"]
    broke, back = candle(104.2, 105.8), candle(105.8, 105.6)
    cs = path(100.0, [0.1, -0.1] * 15) + TOP + [broke, back]              # enough candles for the strategy to speak
    rows = [{"t": T0 + 60 * i, "o": o, "h": h, "l": l, "c": c, "n": 5} for i, (o, h, l, c) in enumerate(cs)]
    res = evaluator.evaluate(v["spec"], rows)
    assert res.direction == ("PUT" if last(cs)[0][1] < 0 else "CALL"), (res, last(cs))
