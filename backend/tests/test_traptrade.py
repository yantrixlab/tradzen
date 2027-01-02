"""Trap Trading (app/traptrade.py, built-in `trap-trading`): at a line where price turned, the obvious picture is traded the other way. Hand-drawn charts, one per picture, and the
rules every picture keeps: nothing looks ahead, and the mirrored chart gives the mirrored trade.

Run from backend/:  .venv\\Scripts\\python -m pytest tests/test_traptrade.py -q
"""
import random

import pandas as pd

from app import evaluator, traptrade
from app import indicators as ind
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


PICTURE_ONLY = {"oneway_atr": 999, "surge_atr": 999, "messy_wick": 9, "structure": 0, "bounce": 0, "follow": 0, "weak": 0}          # the hand-drawn charts are tiny and steep: the "stay out" rules and the
                                                                                                       # structure set-ups are tested on their own below


def said(cs, **params):
    params = {**PICTURE_ONLY, **params}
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


def answer(cs):
    v = validate_spec({**B["spec"], "indicators": [{"id": "tp", "type": "trap", "oneway_atr": 999, "messy_wick": 9}]})
    assert v["ok"], v["errors"]
    rows = [{"t": T0 + 60 * i, "o": o, "h": h, "l": l, "c": c, "n": 5} for i, (o, h, l, c) in enumerate(cs)]
    return evaluator.evaluate(v["spec"], rows).direction


def test_the_built_in_strategy_answers_with_the_picture_on_the_newest_candle():
    assert validate_spec(B["spec"])["ok"] and B["status"] == "paper"
    # the break answered by a small candle (a PUT on its own, above) comes in an up structure here: nothing is traded against it
    assert answer(path(100.0, [0.1, -0.1] * 15) + TOP + [candle(104.2, 105.8), candle(105.8, 105.6)]) == "SKIP"
    cs = walk(0)
    signals = [x for x in said(cs, structure=1, bounce=1, follow=1, surge_atr=2.0, weak=1) if x[0] > 200]
    for i, _, way in signals[:5]:
        assert answer(cs[:i + 1]) == ("CALL" if way > 0 else "PUT"), (i, way)
    assert signals


# ------------------------------------------------------------------ the market's structure: no trade against it, and two set-ups that go with it
def walk(seed, n=600):
    rnd, at, cs = random.Random(seed), 100.0, []
    for i in range(n):
        step = rnd.gauss(0.08 if (i // 150) % 2 == 0 else -0.08, 0.5)           # stretches that drift up, then down
        cs.append(candle(at, at + step, up=abs(rnd.gauss(0, 0.3)), down=abs(rnd.gauss(0, 0.3))))
        at += step
    return cs


def test_no_trade_goes_against_the_structure_and_the_trend_set_ups_are_what_they_say():
    seen = {"bounce": 0, "follow": 0}
    for seed in range(8):
        cs = walk(seed)
        an = traptrade.analyse(frame(cs), messy_wick=9)
        assert an["trend"].any()
        for s in an["signals"]:
            i, d, t = s["i"], s["dir"], int(an["trend"][s["i"]])
            assert t in (0, d) or s["why"] in ("surge", "weak"), (seed, s, t)          # only a strong push or a weak bounce overrides the structure
            assert s["why"] != "reject"
            o, h, l, c = cs[i]
            tail = (min(o, c) - l) if d > 0 else (h - max(o, c))
            if s["why"] == "bounce":
                line = an["sup" if d > 0 else "res"][i - 1]
                assert t == d and (c - line) * d > 0 and tail >= 0.5 * (h - l) - 1e-9 and ((l if d > 0 else h) - line) * d <= 0.15 * an["atr"][i] + 1e-9, (seed, s)
                seen["bounce"] += 1
            if s["why"] == "follow":
                before = cs[i - 1]
                assert t == d and (c - o) * d > 0 and (before[3] - before[0]) * d < 0, (seed, s)
                seen["follow"] += 1
    assert seen["bounce"] > 3 and seen["follow"] > 3, seen


def test_with_the_structure_rules_on_nothing_looks_ahead_and_the_mirror_still_holds():
    rules = {"structure": 1, "bounce": 1, "follow": 1}
    for seed in range(4):
        cs = walk(seed)
        whole = said(cs, **rules)
        assert whole, seed
        assert said(cs[:400], **rules) == [x for x in whole if x[0] < 400], seed
        assert [(i, why, -way) for i, why, way in said(mirror(cs), **rules)] == whole, seed


# ------------------------------------------------------------------ no trade against a strong push
def test_a_trade_against_a_strong_push_is_turned_to_go_with_it():
    turned = 0
    for seed in range(8):
        cs = walk(seed)
        free = traptrade.analyse(frame(cs), messy_wick=9, oneway_atr=999, surge_atr=999, weak=0)
        ruled = traptrade.analyse(frame(cs), messy_wick=9, oneway_atr=999, weak=0)
        atr = ruled["atr"]
        now = {s["i"]: s for s in ruled["signals"]}
        assert set(now) <= {s["i"] for s in free["signals"]}, "the rule adds no trade of its own"
        for s in free["signals"]:
            i, d = s["i"], s["dir"]
            last12 = cs[max(0, i - 11):i + 1]
            up, down = cs[i][3] - min(k[2] for k in last12), max(k[1] for k in last12) - cs[i][3]
            against, along = (up, down) if d < 0 else (down, up)
            if against < 2.0 * atr[i]:
                assert (now[i]["dir"], now[i]["why"]) == (d, s["why"]), (seed, s)
            elif along < 2.0 * atr[i]:
                assert i not in now or (now[i]["dir"], now[i]["why"]) == (-d, "surge"), (seed, s, now.get(i))
                turned += i in now
            else:
                assert i not in now, (seed, s)
        flipped = traptrade.analyse(frame(mirror(cs)), messy_wick=9, oneway_atr=999, weak=0)
        assert list(flipped["surge"]) == list(-ruled["surge"]) and ruled["surge"].any()
    assert turned > 5, turned


# ------------------------------------------------------------------ no trade against a one-way run
# the trader's own screenshot (USD/COP OTC, 1 minute), read off its pixels as price = 1000 - y: 18 candles falling straight, on which the bot had pressed CALL
FALL = [(888, 895, 839, 868), (865, 901, 840, 855), (850, 854, 789, 813), (814, 829, 722, 730), (735, 775, 719, 721), (721, 762, 692, 758), (758, 758, 712, 725), (726, 726, 649, 651),
        (653, 692, 641, 668), (668, 668, 606, 608), (608, 676, 608, 652), (652, 676, 585, 586), (587, 589, 530, 559), (560, 600, 529, 539), (540, 540, 476, 478), (479, 479, 374, 382),
        (383, 411, 335, 337), (338, 385, 307, 308)]


def test_a_trade_at_a_level_left_after_a_weak_bounce_is_turned_to_go_through_it():
    turned = {1: 0, -1: 0}
    for seed in range(8):
        cs = walk(seed)
        free = {s["i"]: s for s in traptrade.analyse(frame(cs), messy_wick=9, oneway_atr=999, weak=0)["signals"]}
        an = traptrade.analyse(frame(cs), messy_wick=9, oneway_atr=999)
        now = {s["i"]: s for s in an["signals"]}
        assert set(now) == set(free), seed                          # the rule makes no set-up and drops none
        df = frame(cs)
        for i, s in now.items():
            if s["why"] != "weak":
                assert s == free[i], (seed, s)
                continue
            d = s["dir"]
            assert d == -free[i]["dir"] and an["surge"][i] != -d, (seed, s, free[i])
            assert (df.close[i] - df.open[i]) * d > 0, (seed, s)                                    # the candle goes the trade's way
            assert 0 <= (df.close[i] - s["price"]) * -d <= 2.0 * an["atr"][i] + 1e-9, (seed, s)    # still just short of the level it is about to go through
            turned[d] += 1
        mirrored = traptrade.analyse(frame(mirror(cs)), messy_wick=9, oneway_atr=999)["signals"]
        assert [(s["i"], s["dir"], s["why"]) for s in mirrored] == [(i, -s["dir"], s["why"]) for i, s in sorted(now.items())], seed
    assert turned[1] and turned[-1], turned


def before_the_fall(level=600):
    """What led up to it (not in the screenshot): price turned at `level` twice, so there are lines under the fall for it to break"""
    def draw(start, steps):
        out, at = [], start
        for s in steps:
            out.append(candle(at, at + s, up=8, down=8))
            at += s
        return out
    cs = draw(level + 300, [6, -6] * 10 + [-37.5] * 8 + [37.5] * 8 + [6, -6] * 4 + [-33] * 8 + [33] * 8 + [6, -6] * 4)
    return cs + draw(cs[-1][3], [(888 - cs[-1][3]) / 6] * 6)


def test_no_call_while_price_is_falling_hard_and_no_put_while_it_climbs_hard():
    cs = before_the_fall() + FALL
    base = len(cs) - len(FALL)
    calls = lambda bars, way, **p: [i - base for i, _, d in said(bars, **{"oneway_atr": 3.0, **p}) if d == way and i - base >= 10]           # noqa: E731
    assert calls(cs, 1, oneway_n=0), said(cs)                                                # without the rule: CALLs inside the fall
    assert calls(cs, 1) == [], said(cs, oneway_atr=3.0)
    flipped = [(2000 - o, 2000 - l, 2000 - h, 2000 - c) for o, h, l, c in cs]
    assert calls(flipped, -1, oneway_n=0) and calls(flipped, -1) == []


def test_the_one_way_run_is_read_the_same_upside_down_and_not_in_a_range():
    close = frame(FALL)["close"].to_numpy(float)
    atr = traptrade.analyse(frame(FALL))["atr"]
    way = ind.one_way(close, atr, 10, 3.0, 0.45)
    assert list(way[-4:]) == [-1] * 4 and list(ind.one_way(2000 - close, atr, 10, 3.0, 0.45)) == list(-way)
    ranging = frame(path(100.0, [1.0, -1.0] * 30))
    assert not ind.one_way(ranging["close"].to_numpy(float), traptrade.analyse(ranging)["atr"], 10, 3.0, 0.45).any()
    assert not ind.one_way(close, atr, 0, 3.0, 0.45).any()


# ------------------------------------------------------------------ the pictures of the trader's later two videos (the line: 104.8 to 104.9, price just under it)
def test_a_long_wick_that_throws_price_off_the_line_is_traded_through_it():
    bar = (104.2, 104.95, 104.15, 104.3)
    assert last(TOP + [bar]) == [("reject", 1)], said(TOP + [bar])[-3:]
    assert last(mirror(TOP + [bar])) == [(w, -d) for w, d in last(TOP + [bar])]


def test_a_candle_with_hardly_a_body_on_the_line_is_traded_through_it():
    bar = (104.6, 104.92, 104.2, 104.61)
    assert [d for _, d in last(TOP + [bar])] == [1], said(TOP + [bar])[-3:]
    assert [d for _, d in last(mirror(TOP + [bar]))] == [-1]


def test_a_turn_just_short_of_the_line_is_traded_on_to_it():
    cs = TOP + [candle(104.2, 103.85, up=0.05, down=0.05), candle(103.85, 104.62, up=0.02, down=0.05), candle(104.62, 104.52, up=0.02, down=0.05)]
    assert last(cs) == [("short", 1)], said(cs)[-3:]
    assert last(mirror(cs)) == [("short", -1)]


def test_a_reversal_offered_after_a_long_fall_is_traded_with_the_fall():
    fall = path(120.0, [0.1, -0.1] * 10 + [-0.5, -0.5, 0.2] * 9)
    hammer = (fall[-1][3], fall[-1][3] + 0.12, fall[-1][3] - 0.9, fall[-1][3] + 0.1)
    assert last(fall + [hammer]) == [("turnback", -1)], said(fall + [hammer])[-3:]
    assert last(mirror(fall + [hammer])) == [("turnback", 1)]


def test_nothing_is_traded_on_a_messy_chart():
    bar = (104.6, 104.92, 104.2, 104.61)
    wicky = [(o, max(o, c) + 0.4, min(o, c) - 0.4, c) for o, h, l, c in TOP[-10:]]
    cs = TOP[:-10] + wicky + [bar]
    assert not [x for x in said(cs, messy_wick=0.65) if x[0] == len(cs) - 1]
