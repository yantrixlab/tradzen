"""Structure Shift Zones (app/shiftzones.py, built-in `structure-shift-zones`) on hand-drawn charts that follow the trader's marked chart:
a move breaks the last swing high (the structure shifts) -> the place it started is a DEMAND zone -> price leaves, comes back -> a red candle reaches into the zone and a strong green candle
answers it (CALL; the bot trades the next one). Supply is the mirror. A zone signals every time this happens until a close goes through it; no trend filter.

Run from backend/:  .venv\\Scripts\\python -m pytest tests/test_shiftzones.py -q
"""
import random
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

import numpy as np  # noqa: E402
import pytest  # noqa: E402
import pandas as pd  # noqa: E402

from app import evaluator, shiftzones, spec as spec_mod  # noqa: E402
from app.builtins import BUILTINS  # noqa: E402

B = next(x for x in BUILTINS if x["key"] == "structure-shift-zones")
SPEC = spec_mod.validate_spec(B["spec"])["spec"]
K = 40.0


def leg(a, b, n):
    step = (b - a) / n
    return [(a + step * i, max(a + step * i, a + step * (i + 1)) + 0.03, min(a + step * i, a + step * (i + 1)) - 0.03, a + step * (i + 1)) for i in range(n)]


def chart(*points, per=8):
    out = []
    for a, b in zip(points, points[1:]):
        out += leg(a, b, per)
    return out


def frame(cs):
    return pd.DataFrame([{"t": 1_700_000_000 + 60 * i, "open": o, "high": h, "low": l, "close": c, "n": 10} for i, (o, h, l, c) in enumerate(cs)])


def rows_of(cs):
    return [{"t": 1_700_000_000 + 60 * i, "o": o, "h": h, "l": l, "c": c, "n": 10} for i, (o, h, l, c) in enumerate(cs)]


def mirror(cs):
    return [(K - o, K - l, K - h, K - c) for o, h, l, c in cs]


def signals(cs, **params):
    params = {"wick_x": 0, **(params or {"fill_run": 99, "swing_run": 99, "swing_depth": 1e9})}       # the zone rules alone, unless a test asks for the other setups
    # (wick_x = 0: the long-wick rule has its own tests, at the end of this file)
    f = shiftzones.compute(frame(cs), **params)
    return [(i, "CALL" if f.call.iloc[i] else "PUT") for i in range(len(cs)) if f.call.iloc[i] or f.put.iloc[i]]


# a high at 12, a low at 11, then a rally that closes above 12 (the shift: demand at the low), away to 14, and back down to the zone
BASE = chart(10, 12, 11, 14)
BACK = chart(14, 11.2, per=14)
GREEN = (11.2, 11.75, 11.17, 11.7)
SETUP = BASE + BACK


def demand_zone(cs):
    return next(z for z in shiftzones.analyse(frame(cs))["zones"] if z["kind"] == "demand" and z["from"] != "engulf" and abs(z["lo"] - 10.97) < 0.05)


def test_the_break_of_the_last_high_draws_demand_where_that_move_started():
    before = shiftzones.analyse(frame(chart(10, 12, 11, 11.9)))
    assert not any(abs(z["lo"] - 10.97) < 0.05 for z in before["zones"])            # 12 is not passed yet: no shift, no zone
    z = demand_zone(BASE)
    assert z["born"] > z["base"] and z["lo"] < z["hi"] < 12


def test_a_green_candle_that_engulfs_the_red_one_in_the_zone_is_the_call():
    assert signals(SETUP) == []                                                     # red candles inside the zone only wait
    cs = SETUP + [GREEN]
    assert signals(cs) == [(len(cs) - 1, "CALL")]
    assert demand_zone(cs)["confirms"] == [len(cs) - 1]
    res = evaluator.evaluate({**SPEC, "gates": {**SPEC["gates"], "min_candles": 20}}, rows_of(cs), {}, {})
    assert res.direction == "CALL"


def test_supply_is_the_mirror():
    cs = mirror(SETUP + [GREEN])
    assert signals(cs) == [(len(cs) - 1, "PUT")]


def test_a_weak_green_candle_that_does_not_clear_the_red_one_is_no_signal():
    short = (11.2, 11.32, 11.17, 11.23)                                             # green, a small body, and it takes back little of the red candle (11.17 to 11.43)
    assert signals(SETUP + [short]) == []
    cs = SETUP + [short, (11.3, 11.75, 11.27, 11.7)]                                # a second green candle closes past it
    assert signals(cs) == [(len(cs) - 1, "CALL")]
    assert signals(mirror(cs)) == [(len(cs) - 1, "PUT")]


def test_a_small_green_candle_whose_wick_covers_the_red_one_is_the_call():
    small = (11.2, 11.4, 11.18, 11.24)                                              # a small body; the wick reaches most of the way up the red candle
    cs = SETUP + [small]
    assert signals(cs) == [(len(cs) - 1, "CALL")]
    assert signals(mirror(cs)) == [(len(cs) - 1, "PUT")]
    assert signals(SETUP + [(11.2, 11.34, 11.18, 11.24)]) == []                     # about 60 %: not enough
    two = SETUP + [(11.2, 11.3, 11.17, 11.25), (11.3, 11.37, 11.28, 11.32)]          # 50 %, then a second green candle takes the rest of the way past 70 %
    assert signals(two) == [(len(two) - 1, "CALL")]
    assert signals(mirror(two)) == [(len(two) - 1, "PUT")]
    assert signals(SETUP + [(11.3, 11.42, 11.17, 11.2)]) == []                      # covered, but it closed red


def test_a_touch_and_a_strong_answer_is_the_signal_without_closing_inside_or_engulfing():
    top = demand_zone(BASE)["hi"]
    way = BASE + chart(14, 12.0, per=10)
    hammer = (12.0, 12.02, top - 0.02, 11.9)                                        # red, its wick reaches the zone, it closes well above it
    answer = (11.9, 12.01, 11.89, 12.0)                                             # a firm green candle that stays under the hammer's high
    cs = way + [hammer, answer]
    assert signals(cs)[-1] == (len(cs) - 1, "CALL"), signals(cs)
    assert signals(mirror(cs))[-1] == (len(cs) - 1, "PUT")                          # the trader's picture: a green candle rejected from supply, then the red one
    no_touch = way + [(12.0, 12.02, top + 0.3, 11.9), answer]
    assert (len(no_touch) - 1, "CALL") not in signals(no_touch)
    tiny = way + [hammer, (11.9, 11.92, 11.895, 11.915)]                            # firm in shape, but far too small to mean anything
    assert (len(tiny) - 1, "CALL") not in signals(tiny)
    late = way + [hammer, (11.9, 12.0, 11.85, 11.92), answer]                       # the first answer was weak: a later one has to close past or cover
    assert (len(late) - 1, "CALL") not in signals(late)


def test_a_weak_candle_far_from_the_red_one_is_no_signal_even_when_it_closes_past():
    assert signals(SETUP + [(11.45, 12.4, 11.44, 11.6)]) == []                      # above the red candle, then sold back: a long upper wick


def test_a_red_candle_outside_the_zone_is_not_the_one_to_beat():
    cs = BASE + chart(14, 12.4, per=8) + [(12.4, 12.9, 12.37, 12.85)]               # it never came back to the zone
    assert not any(i >= len(BASE) for i, d in signals(cs) if d == "CALL" and i == len(cs) - 1)


def test_a_zone_signals_every_time_strength_shows_again():
    again = SETUP + [GREEN] + chart(11.7, 13, per=6) + chart(13, 11.2, per=8) + [GREEN]
    assert [d for d in signals(again) if d[0] >= len(SETUP)] == [(len(SETUP), "CALL"), (len(again) - 1, "CALL")]
    assert shiftzones.sideways(frame(again[:-1]))                                   # up, down, up, down is a range by now: the same CALL comes from its bottom
    z = next(z for z in shiftzones.analyse(frame(again), range_on=0)["zones"] if z["kind"] == "demand" and abs(z["lo"] - 10.97) < 0.05)
    assert z["confirms"] == [len(SETUP), len(again) - 1] and z["why"] is None


def test_too_long_after_the_red_candle_it_is_forgotten():
    flat = [(11.2, 11.3, 11.15, 11.25)] * 6                                         # six small candles go by before the push
    assert signals(SETUP + flat + [(11.25, 11.75, 11.22, 11.7)]) == []


def test_a_base_and_a_strong_departure_draw_a_zone_too():
    cs = chart(10, 10.4, per=20) + [candle(10.4, 10.42), candle(10.42, 10.41), candle(10.41, 11.4)]
    z = next(z for z in shiftzones.analyse(frame(cs))["zones"] if z["from"] == "base")
    assert z["kind"] == "demand" and z["born"] == len(cs) - 1 and z["base"] >= len(cs) - 4 and z["lo"] < 10.4 < z["hi"], z
    assert any(z["kind"] == "supply" and z["from"] == "base" for z in shiftzones.analyse(frame(mirror(cs)))["zones"])


def test_a_close_through_the_zone_ends_it():
    cs = SETUP + [(11.2, 11.22, 10.4, 10.45), (10.45, 11.2, 10.42, 11.15)]
    assert demand_zone(cs)["why"] == "broken"
    assert not any(d == "CALL" for _, d in signals(cs))


def candle(o, c, wick=0.03):
    return (o, max(o, c) + wick, min(o, c) - wick, c)


# the trader's picture: a rally with one big candle in it, then ONE red candle, then the rally goes on
PULLBACK = chart(12, 10, per=8) + chart(10, 10.8, per=4) + [candle(10.8, 11.6)] + chart(11.6, 12.0, per=2) + [candle(12.0, 11.75)] + [candle(11.75, 12.5)]


def test_a_single_red_candle_in_a_rally_is_a_higher_low_and_the_demand_zone():
    an = shiftzones.analyse(frame(PULLBACK))
    red = len(PULLBACK) - 2
    z = next(z for z in an["zones"] if z["from"] == "single")
    assert z["kind"] == "demand" and z["base"] == red and z["born"] == red + 1, an["zones"]
    assert abs(z["lo"] - 11.72) < 1e-6 and 11.9 < z["hi"] <= 12.1, z                 # from the pullback's low up to the high that broke
    big = chart(12, 10, per=8) + chart(10, 10.8, per=4)
    assert not any(z["base"] == len(big) for z in an["zones"]), "the big candle in the middle of the move is not a zone"
    assert any(s["single"] and s["i"] == red for s in an["swings"] if s["kind"] == "low")
    # price leaves, comes back to it, and a green candle that engulfs the red one there is the CALL
    back = PULLBACK + chart(12.5, 13.2, per=3) + chart(13.2, 11.9, per=6) + [candle(11.9, 12.4)]
    assert (len(back) - 1, "CALL") in signals(back)
    sup = shiftzones.analyse(frame(mirror(PULLBACK)))
    assert any(z["kind"] == "supply" and z["from"] == "single" and z["base"] == red for z in sup["zones"])


def test_a_pullback_that_makes_no_higher_low_draws_no_single_candle_zone():
    cs = chart(12, 10, per=8) + [candle(10.0, 10.4), candle(10.4, 9.7), candle(9.7, 10.8)]     # the red candle goes BELOW the low before it
    assert not any(z["from"] == "single" and z["base"] >= 8 for z in shiftzones.analyse(frame(cs))["zones"])


def test_a_doji_turns_nothing():
    cs = chart(10, 11, per=6) + [(11.0, 11.05, 10.9, 10.999)] + chart(11, 12, per=6)
    assert not any(s["single"] and 5 <= s["i"] <= 7 for s in shiftzones.analyse(frame(cs))["swings"])


def walk(n, seed):
    rnd = random.Random(seed)
    p, out = 100.0, []
    for _ in range(n):
        o = p
        p = o + rnd.gauss(0, 0.2)
        out.append((o, max(o, p) + abs(rnd.gauss(0, 0.07)), min(o, p) - abs(rnd.gauss(0, 0.07)), p))
    return out


def every(cs):
    return signals(cs, fill_run=shiftzones.DEFAULTS["fill_run"])                    # everything the strategy does


def test_the_trend_of_the_major_structure_decides_which_zones_are_traded():
    up = chart(10, 12, 11, 14, per=8)
    assert shiftzones.trend(frame(up)) == 1 and shiftzones.trend(frame(mirror(up))) == -1
    for seed in (3, 7, 11):                                                        # no trade of any kind against the trend as it stands at the signal candle's close
        cs = walk(1500, seed)
        an = shiftzones.analyse(frame(cs), range_on=0, grip=0, wick_x=0, fill_weak=0)         # (sideways trades both edges, a takeover and a weak last candle trade against the trend: each tested on its own)
        ways = an["trend"]
        found = [(i, 1 if z["kind"] == "demand" else -1) for z in an["zones"] for i in z["confirms"]] + [(x["i"], x["dir"]) for x in an["extra"]]
        assert any(d > 0 for _, d in found) and any(d < 0 for _, d in found)
        assert not [(i, d) for i, d in found if ways[i] == -d or ways[i - 1] == -d]


def test_a_break_of_structure_turns_the_trend_long_before_the_top_of_the_fall():
    way = chart(16, 12, 13, 10, per=8)                                                 # a down-trend whose last major swing high is up at 13
    bounce = [candle(10.0, 10.4), candle(10.4, 10.9)]                                  # a small lower high at 10.9 ...
    low = [candle(10.9, 10.4), candle(10.4, 10.0), candle(10.0, 9.6), candle(9.6, 9.3)]     # ... and the lowest low after it
    climb = [candle(9.3, 9.8), candle(9.8, 10.4), candle(10.4, 10.7)]
    cs = way + bounce + low + climb
    assert shiftzones.trend(frame(cs)) == -1, "still under that small high"
    broke = cs + [candle(10.7, 11.4)]                                                  # a clear close above it: the structure is broken, well under 13
    assert shiftzones.trend(frame(broke), prove=0) == 1 and shiftzones.trend(frame(mirror(broke)), prove=0) == -1
    assert shiftzones.trend(frame(broke)) == -1, "one higher high does not prove it yet"
    on = broke + [candle(11.4, 11.8), candle(11.8, 11.65), candle(11.65, 12.2), candle(12.2, 12.6)]      # it goes on making higher highs
    assert shiftzones.trend(frame(on)) == 1 and shiftzones.trend(frame(mirror(on))) == -1
    assert not [x for x in every(on) if x[0] >= len(broke) and x[1] == "PUT"], every(on)
    assert not [x for x in every(mirror(on)) if x[0] >= len(broke) and x[1] == "CALL"]


def test_the_first_close_at_the_end_of_the_last_candles_wick_is_a_trade_with_the_trend():
    run = chart(10, 12, 11, 14, per=8)                                                 # up-trend; the last candle is green
    opened, low, closed = run[-1][0], run[-1][2], run[-1][3]
    red = lambda o, c, wick=None: (o, o + 0.01, c - 0.01 if wick is None else wick, c)
    at, under, short = red(closed, low), red(closed, low - 0.3), red(closed, opened - 0.01, wick=low - 0.3)      # (short: under the open, not under the wick)
    only = {"swing_run": 99, "swing_depth": 1e9}
    for back in (at, under):                                                           # just at the wick's end, or past it
        assert signals(run + [back], **only)[-1] == (len(run), "CALL"), signals(run + [back], **only)[-3:]
        assert signals(mirror(run + [back]), **only)[-1] == (len(run), "PUT")
    assert (len(run), "CALL") not in signals(run + [short], **only)                    # only its wick got there: wait
    two = run + [short, red(short[3], low - 0.1)]                                      # the next red candle closes under it
    assert signals(two, **only)[-1] == (len(run) + 1, "CALL") and (len(run), "CALL") not in signals(two, **only)
    w = [x for x in shiftzones.watch(frame(run + [short]), **only) if x["kind"] == "open"]
    assert [x["dir"] for x in w] == ["CALL"] and w[0]["ref"][0] == rows_of(run)[-1]["t"] and abs(w[0]["level"] - low) < 1e-9, w
    assert not [x for x in shiftzones.watch(frame(run + [at]), **only) if x["kind"] == "open"]          # said once


def test_the_candle_of_the_trend_right_after_a_fill_is_one_more_trade():
    run = chart(10, 12, 11, 14, per=8)
    last = run[-1]
    fill = (last[3], last[3] + 0.01, last[2] - 0.01, last[2])
    only = {"swing_run": 99, "swing_depth": 1e9}
    doji = (fill[3], fill[3] + 0.1, fill[3] - 0.1, fill[3] + 0.001)                    # green, hardly any body: still the trend's colour
    cs = run + [fill, doji]
    assert signals(cs, **only)[-2:] == [(len(run), "CALL"), (len(run) + 1, "CALL")], signals(cs, **only)[-3:]
    assert signals(mirror(cs), **only)[-2:] == [(len(run), "PUT"), (len(run) + 1, "PUT")]
    assert (len(run) + 1, "CALL") not in signals(run + [fill, (fill[3], fill[3] + 0.01, fill[3] - 0.1, fill[3] - 0.09)], **only)     # red: no
    on = cs + [(doji[3], doji[3] + 0.3, doji[3] - 0.01, doji[3] + 0.28)]
    assert (len(run) + 2, "CALL") not in signals(on, **only), "one follow-up, not a chain"


def test_the_whole_last_swing_filled_by_a_strong_candle_is_a_trade_with_it():
    run = chart(10, 12, 11, 14, per=8) + [candle(14.0, 13.8)] + [candle(13.8, 14.1), candle(14.1, 14.4), candle(14.4, 14.7)]          # three green candles from 13.8 to 14.7
    back = [candle(14.7, 14.35), candle(14.35, 13.85)]                                  # two red ones, the second completes it
    only = {"fill_run": 99, "swing_run": 3, "swing_depth": 1e9}
    assert signals(run + back, **only)[-1] == (len(run) + 1, "CALL"), signals(run + back, **only)[-3:]
    assert signals(mirror(run + back), **only)[-1] == (len(run) + 1, "PUT")
    assert (len(run), "CALL") not in signals(run + back[:1], **only)                    # not filled yet


def test_a_candle_taking_back_a_swing_through_its_last_pullback_is_a_break_not_a_trade_with_the_old_trend():
    start = chart(10, 12, 11, 14, per=8) + [candle(14.0, 13.8)]
    cs = start + [candle(13.8, 14.1), candle(14.1, 14.4), candle(14.4, 14.7), candle(14.7, 14.55), candle(14.55, 14.85), candle(14.85, 13.85)]
    assert shiftzones.trend(frame(cs[:-1])) == 1 and shiftzones.trend(frame(cs), prove=0) == -1
    assert (len(cs) - 1, "CALL") not in signals(cs, fill_run=99, swing_run=3, swing_depth=1e9)


def test_a_swing_with_one_small_pause_in_it_filled_is_a_trade_and_so_is_the_firm_candle_after_it(monkeypatch):
    monkeypatch.setattr(shiftzones, "_trend", lambda o, h, l, c, *a, **k: np.full(len(c), 1 if c[7] > o[0] else -1))      # the shape alone, the trend held
    start = chart(10, 12, 11, 14, per=8) + [candle(14.0, 13.8)]
    run = start + [candle(13.8, 14.1), candle(14.1, 14.4), candle(14.4, 14.7), candle(14.7, 14.55), candle(14.55, 14.85)]     # a swing up with one small red pause in it
    fill = candle(14.85, 13.85)                                                        # one red candle takes the whole swing back
    only = {"fill_run": 99, "swing_run": 3, "swing_depth": 1e9}
    cs = run + [fill]
    assert signals(cs, **only)[-1] == (len(run), "CALL"), signals(cs, **only)[-3:]
    assert signals(mirror(cs), **only)[-1] == (len(run), "PUT")
    then = cs + [candle(13.85, 14.4)]                                                  # and a firm green candle answers it: the second trade
    assert signals(then, **only)[-2:] == [(len(run), "CALL"), (len(run) + 1, "CALL")], signals(then, **only)[-3:]
    assert signals(mirror(then), **only)[-2:] == [(len(run), "PUT"), (len(run) + 1, "PUT")]
    assert (len(run) + 1, "CALL") not in signals(cs + [candle(13.85, 13.6)], **only)                          # a red candle is not an answer
    w = [x for x in shiftzones.watch(frame(cs), **only) if x["kind"] == "follow"]
    assert [x["dir"] for x in w] == ["CALL"] and w[0]["ref"][0] == rows_of(cs)[-1]["t"], w
    deep = start + [candle(13.8, 14.1), candle(14.1, 14.4), candle(14.4, 14.7), candle(14.7, 14.2), candle(14.2, 14.85), fill]   # that red one undid more than a pause
    assert (len(deep) - 1, "CALL") not in signals(deep, **only)


def test_the_low_of_the_last_one_candle_pullback_before_the_top_is_the_level_to_break():
    up = chart(10, 12, 11, 14, per=8)                                                  # an up-trend ...
    last = [candle(14.0, 13.6), candle(13.6, 14.8)]                                    # ... one red candle back, and the push to the top
    fall = [candle(14.8, 14.2), candle(14.2, 13.7)]                                    # falling, still above that pullback's low (13.57)
    assert shiftzones.trend(frame(up + last + fall)) == 1
    assert shiftzones.trend(frame(up + last + fall + [candle(13.7, 13.4)])) == 1        # only just under it: not a break yet
    broke = up + last + fall + [candle(13.7, 13.2)]                                    # a clear close under it: the structure is broken, far above the last big low
    assert shiftzones.trend(frame(broke), prove=0) == -1 and shiftzones.trend(frame(mirror(broke)), prove=0) == 1
    back = broke + [candle(13.2, 14.0), candle(14.0, 13.6), candle(13.6, 14.5)]       # a bounce to 14.03 and the buyers close clearly past it again
    assert shiftzones.trend(frame(back), prove=0) == 1 and shiftzones.trend(frame(mirror(back)), prove=0) == -1
    assert not [x for x in every(back + [candle(14.5, 14.8)]) if x[0] >= len(back) - 1 and x[1] == "PUT"]
    on = broke + [candle(13.2, 13.8), candle(13.8, 13.2), candle(13.2, 12.8)]
    assert not [x for x in every(on) if x[0] >= len(broke) - 1 and x[1] == "CALL"], every(on)
    assert not [x for x in every(mirror(on)) if x[0] >= len(broke) - 1 and x[1] == "PUT"]


def test_price_climbing_back_to_the_top_of_a_fall_is_a_put_however_the_fall_went():
    way = chart(16, 12, 13, 10, per=8)                                                 # a down-trend
    top = [candle(10.0, 10.6), candle(10.6, 11.2)]                                     # a swing high at 11.2
    fall = [candle(11.2, 10.5), candle(10.5, 10.53), candle(10.53, 9.95), candle(9.95, 9.98), candle(9.98, 9.6)]   # down to 9.6, with two green pauses in it
    climb = [candle(9.6, 10.0), candle(10.0, 10.4), candle(10.4, 10.2), candle(10.2, 10.7)]
    last = candle(10.7, 11.18)                                                         # and this one gets back to the top, not through it
    only = {"fill_run": 99, "swing_run": 99}
    cs = way + top + fall + climb + [last]
    assert shiftzones.trend(frame(cs[:-1])) == -1
    at = len(cs) - 1
    swung = lambda rows: [(x["i"], x["dir"]) for x in shiftzones.analyse(frame(rows), **only)["extra"] if x["why"] == "swing"]
    assert (at, -1) in swung(cs) and (at, 1) in swung(mirror(cs)), swung(cs)
    broke = way + top + fall + climb + [candle(10.7, 11.6)]                            # closing clearly through the top turns the trend up: no PUT from that candle
    assert shiftzones.trend(frame(broke), prove=0) == 1 and (at, -1) not in swung(broke) and (at, 1) not in swung(mirror(broke))
    assert not any(i >= len(way + top + fall) for i, _ in swung(cs[:-1])), "not there yet"
    w = [x for x in shiftzones.watch(frame(cs[:-1]), **only) if x.get("what") == "swing"]
    assert [x["dir"] for x in w] == ["PUT"] and w[0]["level"] <= 11.25 and w[0]["cover_max"] > 5, w
    assert (at + 1, -1) not in swung(cs + [candle(11.18, 10.9), candle(10.9, 11.2)]), "a swing is filled once"


def test_a_bounce_that_is_all_wick_and_then_a_firm_candle_goes_through_the_zone():
    way = chart(14, 12, 13, 10, per=8)                                                  # a down-trend that left a demand zone behind on the way
    down = shiftzones.analyse(frame(way))
    assert down["trend"][-1] == -1
    cs = walk(3000, 3)
    found = [x for x in shiftzones.analyse(frame(cs))["extra"] if x["why"] == "bounce"]
    assert len(found) > 1          # (sideways stretches, where it is silent, last longer: a break out of one has to prove itself)
    for x in found:
        i, d = x["i"], x["dir"]
        (wo, wh, wl, wc), (o, h, l, c) = cs[i - 1], cs[i]
        assert (wc - wo) * d < 0 and (c - o) * d > 0 and abs(c - o) >= 0.6 * (h - l), x                  # a weak candle one way, a firm one the other
        tip = wh - max(wo, wc) if d < 0 else min(wo, wc) - wl
        assert tip >= 0.45 * (wh - wl) - 1e-9 and wl <= x["hi"] and wh >= x["lo"], x


def test_a_bounce_taken_back_is_not_traded_against_the_trend():
    cs = SETUP + [(11.2, 11.27, 11.18, 11.25), (11.25, 11.33, 11.22, 11.31), (11.31, 11.32, 11.04, 11.06)]
    assert shiftzones.trend(frame(cs)) == 1 and (len(cs) - 1, "PUT") not in signals(cs) and (len(cs) - 1, "CALL") not in signals(mirror(cs))
    assert not [x for x in shiftzones.watch(frame(cs[:-1])) if x["dir"] == "PUT"]


def test_a_bounce_from_a_zone_taken_back_by_one_firm_candle_is_a_trade_the_other_way(monkeypatch):
    monkeypatch.setattr(shiftzones, "_trend", lambda o, h, l, c, *a, **k: np.zeros(len(c), dtype=int))      # no trend: only the shape is looked at
    bounce = [(11.2, 11.27, 11.18, 11.25), (11.25, 11.33, 11.22, 11.31)]              # two small green candles from the demand zone
    red = (11.31, 11.32, 11.04, 11.06)                                              # and one red candle takes back all they won
    cs = SETUP + bounce + [red]
    found = [x for x in shiftzones.analyse(frame(cs))["extra"] if x["why"] == "taken" and x["i"] == len(cs) - 1]
    assert found and found[0]["dir"] == -1 and found[0]["lo"] <= 11.18, found
    assert signals(cs)[-1] == (len(cs) - 1, "PUT"), signals(cs)
    assert signals(mirror(cs))[-1] == (len(cs) - 1, "CALL")
    part = (11.31, 11.32, 11.2, 11.22)                                              # a red candle that leaves part of the bounce standing
    assert (len(cs) - 1, "PUT") not in signals(SETUP + bounce + [part])
    w = [x for x in shiftzones.watch(frame(SETUP + bounce)) if x["kind"] == "take"]
    assert [x["dir"] for x in w] == ["PUT"] and abs(w[0]["level"] - 11.2) < 1e-9 and w[0]["ref"][4] == 11.31, w


def test_a_breakout_covered_again_that_holds_above_the_old_high_is_a_call():
    base = chart(10, 12, 11, 11.9)                                                  # an earlier high at 12
    base = chart(8, 10.5, 10, per=8) + base
    break_out = candle(11.9, 12.6)                                                  # a firm green candle closes past it
    red = (12.6, 12.63, 12.3, 12.4)                                                 # covers a third of it: nothing yet
    green = (12.4, 12.52, 12.0, 12.5)                                               # green, a long lower wick down to the old high: now most of it is covered
    cs = base + [break_out, red, green]
    held = lambda rows: [(x["i"], x["dir"]) for x in shiftzones.analyse(frame(rows))["extra"] if x["why"] == "held" and x["i"] >= len(base)]
    assert held(cs) == [(len(cs) - 1, 1)], held(cs)
    assert held(mirror(cs)) == [(len(cs) - 1, -1)]
    deep = (12.6, 12.62, 12.0, 12.35)                                               # one red candle does it all by itself, and closes above the old high
    assert held(base + [break_out, deep]) == [(len(base) + 1, 1)]
    assert held(base + [break_out, (12.6, 12.62, 11.7, 11.8)]) == []                # closed back under the old high
    assert held(base + [break_out, (12.6, 12.62, 12.0, 12.02)]) == []               # no rejection wick
    assert held(base + [break_out, red]) == []
    w = [x for x in shiftzones.watch(frame(base + [break_out, red])) if x["kind"] == "held"]
    assert [x["dir"] for x in w] == ["CALL"] and w[0]["counter"] is False and w[0]["ref"][0] == rows_of(cs)[len(base)]["t"], w


def test_a_broken_swing_low_come_back_to_and_answered_is_a_put():
    down = chart(14, 12, 12.8, 11, per=6)                               # a swing low at 12, closed under, price away at 11
    back = [candle(11.0, 11.45), candle(11.45, 11.96)]                   # up again to the level
    red = [candle(11.96, 11.4)]                                         # and sellers take it back
    only = {"fill_run": 99, "swing_run": 99, "swing_depth": 1e9, "mom_look": 0}
    assert shiftzones.trend(frame(down)) == -1
    assert signals(down + back + red, **only)[-1] == (len(down) + 2, "PUT"), signals(down + back + red, **only)
    assert signals(mirror(down + back + red), **only)[-1] == (len(down) + 2, "CALL")
    assert (len(down) + 2, "PUT") not in signals(down + back + [candle(11.96, 11.82)], **only)            # too little of the green one taken back
    assert (len(down) + 1, "PUT") not in signals(down + [candle(11.0, 11.3), candle(11.3, 10.9)], **only)  # price never got back to the level
    w = [x for x in shiftzones.watch(frame(down + back)) if x["kind"] == "retest"]
    assert [x["dir"] for x in w] == ["PUT"] and abs(w[0]["level"] - 11.97) < 0.05, w
    again = down + back + red + [candle(11.35, 11.9)] + [candle(11.96, 11.4)]
    assert (len(again) - 1, "PUT") not in signals(again, **only)                                        # a level is answered once


def test_nothing_looks_into_the_future_and_live_agrees_with_the_backtest():
    cs = walk(1500, 7)
    full = every(cs)
    assert len(full) > 20 and {d for _, d in full} == {"CALL", "PUT"}
    lb = evaluator.lookback(SPEC)
    assert lb == 2 * 200 + 250
    rows = rows_of(cs)
    checks = [i for i, _ in full if i >= lb][:25] + list(range(900, 1500, 37))
    for i in checks:
        live = evaluator.evaluate(SPEC, evaluator.tail_for(SPEC, rows[:i + 1]), {}, {}).direction
        want = next((d for j, d in full if j == i), "SKIP")
        assert live == want, (i, live, want)


# a rally, then price going back and forth between 14 and 12.5: a sideways market
RANGE = chart(10, 12, 11, 14) + chart(14, 12.5, 13.6, 12.7, 13.8, 12.6, per=4)


def boxed(cs, **params):
    an = shiftzones.analyse(frame(cs), **params)
    return [(i, x["dir"], x["why"]) for i in range(1, len(cs)) if an["boxes"][i - 1] for x in an["extra"] if x["i"] == i]


def test_a_market_going_back_and_forth_is_sideways_and_one_leg_there_and_back_is_not():
    box = shiftzones.sideways(frame(RANGE))
    assert box and abs(box["top"] - 14.03) < 1e-6 and abs(box["bottom"] - 12.47) < 1e-6, box
    assert shiftzones.sideways(frame(mirror(RANGE)))
    assert shiftzones.sideways(frame(chart(10, 12, 11, 14))) is None and shiftzones.sideways(frame(SETUP)) is None           # a rally, or a rally and the way back
    assert shiftzones.sideways(frame(RANGE), range_on=0) is None
    out = RANGE + chart(12.6, 15, per=6)                                            # a close above the top ends the box, and the trend is up
    assert shiftzones.sideways(frame(out)) is None and shiftzones.trend(frame(out)) == 1
    down = RANGE + chart(12.6, 11.5, per=4)
    assert shiftzones.sideways(frame(down)) is None and shiftzones.trend(frame(down), prove=0) == -1
    assert shiftzones.trend(frame(down), prove_run=0) == 1, "out of the bottom once: not proven"
    assert shiftzones.trend(frame(down + chart(11.5, 11.9, per=2) + chart(11.9, 11.0, per=3)), prove_run=0) == -1     # a pullback and a second lower low
    assert shiftzones.trend(frame(down)) == -1, "four strong red candles back to back prove it on their own"


def test_in_a_sideways_market_only_the_edges_are_traded():
    bottom = RANGE + [(12.6, 13.0, 12.55, 12.95)]                                   # a green candle off the bottom
    assert boxed(bottom)[-1] == (len(bottom) - 1, 1, "edge")
    top = RANGE + chart(12.6, 13.9, per=4) + [(13.9, 13.95, 13.45, 13.5)]           # a red candle off the top: price ROSE into this box, so the top alone
    assert not [x for x in boxed(top) if x[0] == len(top) - 1]                      # is no reason to sell
    failed = RANGE + chart(12.6, 13.9, per=4) + [(13.9, 14.4, 13.85, 14.3), (14.3, 14.35, 13.6, 13.65)]     # out of the top and straight back in: the buyers could not hold
    assert boxed(failed)[-1] == (len(failed) - 1, -1, "edge")
    assert shiftzones.sideways(frame(failed)), "a break that did not hold leaves the box standing"
    fell = mirror(top)                                                              # the same market after a FALL: the side it came from needs no break
    assert boxed(fell)[-1][1:] == (1, "edge") if boxed(fell) and boxed(fell)[-1][0] == len(fell) - 1 else True
    assert all(why == "edge" for _, _, why in boxed(top))                           # none of the other setups count inside the box
    middle = RANGE + chart(12.6, 13.2, per=2) + [(13.2, 13.45, 13.18, 13.4)]        # the same kind of candle in the middle: nothing
    assert not [x for x in boxed(middle) if x[0] == len(middle) - 1]
    at = shiftzones.watch(frame(RANGE))
    assert {w["kind"] for w in at} == {"edge"} and {w["dir"]: w["far"] for w in at} == {"CALL": False, "PUT": True}, at
    between = RANGE + chart(12.6, 13.3, per=3)
    assert not shiftzones.near_zone(frame(between)) and shiftzones.near_zone(frame(RANGE))


def test_the_built_in_is_a_valid_paper_strategy():
    assert spec_mod.validate_spec(B["spec"])["errors"] == [] and B["status"] == "paper"


def test_near_a_zone_is_said_only_when_price_is_back_at_it():
    assert not shiftzones.near_zone(frame(BASE), fill_run=99, swing_run=99, swing_depth=1e9)          # price has just left the zone and is far above it
    assert {w["kind"] for w in shiftzones.watch(frame(BASE))} == {"open", "fill"}   # (but its last candle or run can be filled by the next candle: worth waiting on)
    assert shiftzones.near_zone(frame(SETUP))                                       # it is back, waiting for the green candle that beats the red one
    assert shiftzones.near_zone(frame(mirror(SETUP)))                               # (supply: the same)
    assert not shiftzones.near_zone(frame(SETUP + [GREEN] + chart(11.7, 13, per=6)), fill_run=99, swing_run=99, swing_depth=1e9)   # it has signalled and price is gone


def test_the_watch_list_says_what_the_running_candle_has_to_do():
    w = next(x for x in shiftzones.watch(frame(SETUP)) if x["kind"] == "zone")
    assert w["dir"] == "CALL" and abs(w["level"] - 11.43) < 1e-6 and w["ref"][0] == rows_of(SETUP)[-1]["t"] and w["left"] == 3, w     # the last red candle's high
    assert shiftzones.watch(frame(mirror(SETUP)))[0]["dir"] == "PUT"
    for seed in range(3):                                     # what it says before a candle closes is exactly what that candle then does
        cs = walk(600, seed)
        f = shiftzones.compute(frame(cs), wick_x=0)                               # (a long wick is not in this list: it has wick_watch)
        for i in range(60, len(cs)):
            o, h, l, c = cs[i]
            got = set()
            for x in shiftzones.watch(frame(cs[:i]), wick_x=0):
                call = x["dir"] == "CALL"
                if x.get("flip") is not None and (c < x["flip"] if call else c > x["flip"]):
                    continue
                way = 1 if call else -1

                def lifted(g, trend):                                 # the candle speaks as the filled last candle, or at the old high: no takeover then
                    y, z, end = g.get("yields"), g.get("yields_level"), l if trend > 0 else h
                    if (c - o) * trend >= 0:
                        return False
                    weak = y and y["weak"] and (c - y["weak"]["floor"]) * trend >= 0 and (end - y["weak"]["tip"]) * trend > 0
                    return bool((y and (c - y["line"]) * trend <= 1e-12 and not weak) or (z and (end - z["reach"]) * trend <= 0 and (c - z["floor"]) * trend >= 0))

                hold = x.get("hold")                                  # a takeover of the other side, unless this candle runs into its walls
                if hold and not lifted(hold, way) and (c < hold["at"] if call else c > hold["at"]) and not any((l <= hi and c >= lo) if call else (h >= lo and c <= hi) for lo, hi in hold["walls"]):
                    continue
                a = x.get("after")                                    # on its way to an old high: not before it is there, unless it walks away
                if a and ((l if call else h) - a["reach"]) * way > 0 and (c - a["past"]) * way <= 0:
                    continue
                u = x.get("unless_weak")
                if u and (c - o) * way < 0 and (c - u["line"]) * way <= 1e-12 and (c - u["floor"]) * way >= 0 and ((l if call else h) - u["tip"]) * way > 0:
                    continue
                if lifted(x, -way):                                  # (a takeover's own item: it is against the trend)
                    continue
                if x["kind"] == "weak":                              # against the trend: past the weak candle's wick, the old high still ahead
                    if (c - o) * way > 0 and (c - x["level"]) * way >= -1e-12 and (c - x["floor"]) * way <= 0 and ((h if call else l) - x["tip"]) * way < 0:
                        got.add(x["dir"])
                    continue
                if x["kind"] == "level":                             # the old high reached and held
                    if (c - o) * way < 0 and ((l if call else h) - x["reach"]) * way <= 0 and (c - x["floor"]) * way >= 0:
                        got.add(x["dir"])
                    continue
                if x["kind"] == "edge":
                    tail, back = (min(o, c) - l, h - max(o, c)) if call else (h - max(o, c), min(o, c) - l)
                    low, high = sorted((x["level"], x["room"]))
                    if ((c > o if call else c < o) and (l <= x["reach"] if call else h >= x["reach"]) and (x["turned"] or tail >= x["wick"] * (h - l))
                            and abs(c - o) >= x["size"] - 1e-12 and abs(c - o) >= x["body"] * (h - l) - 1e-12 and back <= x["max_wick"] * (h - l) and low <= c <= high):
                        got.add(x["dir"])
                    continue
                if x["kind"] == "momentum":                          # a run off a live zone goes on
                    body = abs(c - o)
                    if "inside" in x and not x["inside"][0] <= c <= x["inside"][1]:
                        continue
                    if any((h >= lo and c <= hi) if call else (l <= hi and c >= lo) for lo, hi in x.get("walls", [])):      # run into the last lower high (higher low)
                        continue
                    if (c > o and c > x["level"] if call else c < o and c < x["level"]) and body >= x["body"] * (h - l) and body >= x["size"] and body > x["beat"]:
                        got.add(x["dir"])
                    continue
                if x["kind"] == "lower":                             # a pullback: one more low broken
                    if (c < o and c < x["level"] if call else c > o and c > x["level"]) and (x["floor"] is None or (c >= x["floor"] if call else c <= x["floor"])):
                        got.add(x["dir"])
                    continue
                if x["kind"] == "turn":
                    if x["prior"] and (c > o and c > x["level"] if call else c < o and c < x["level"]):
                        got.add(x["dir"])
                    continue
                if x["kind"] == "rejected":                          # the candle after an engulfing at a zone: no new high (low), not taken back
                    if (c < o and c > x["level"] and l >= x["cap"] if call else c > o and c < x["level"] and h <= x["cap"]):
                        got.add(x["dir"])
                    continue
                if x["kind"] == "follow":
                    if c > o if call else c < o:
                        got.add(x["dir"])
                    continue
                if x["kind"] == "open":
                    weak = x["weak"] and (c - x["weak"]["floor"]) * way >= 0 and ((l if call else h) - x["weak"]["tip"]) * way > 0      # a weak candle, room left: the other way
                    if ((c < o and c <= x["level"] + 1e-12) if call else (c > o and c >= x["level"] - 1e-12)) and not weak:
                        got.add(x["dir"])
                    continue
                if x["kind"] == "break":
                    if (c > o if call else c < o) and abs(c - o) >= x["min_body"] * (h - l) and x["size"] <= abs(c - o) and h - l <= x["max_range"]:
                        got.add(x["dir"])
                    continue
                if x["kind"] == "held":
                    d, (rh, rl) = (1 if call else -1), (x["ref"][2], x["ref"][3])
                    lo, hi = (l, h) if x["got"] is None else (min(x["got"][0], l), max(x["got"][1], h))
                    tail = min(o, c) - l if call else h - max(o, c)
                    if ((not x["counter"] or (c < o if call else c > o)) and min(hi, rh) - max(lo, rl) >= x["cover"] * (rh - rl) and tail >= x["wick"] * max(h - l, 1e-12)
                            and any(((lo if call else hi) - p) * d <= x["tol"] and (c - p) * d >= 0 for p in x["levels"])):
                        got.add(x["dir"])
                    continue
                if x["kind"] == "take":
                    if ((c > o if call else c < o) and (c > x["level"] if call else c < x["level"]) and abs(c - o) >= x["min_body"] * (h - l)
                            and abs(c - o) >= x["size"] and h - l <= x["max_range"]):
                        got.add(x["dir"])
                    continue
                if x["kind"] == "retest":
                    d, (rh, rl) = (1 if call else -1), (x["ref"][2], x["ref"][3])
                    lo, hi = (l, h) if x["got"] is None else (min(x["got"][0], l), max(x["got"][1], h))
                    if ((c - o) * d > 0 and (c - x["level"]) * d >= 0 and abs(c - o) >= x["min_body"] * (h - l) and abs(c - o) >= x["size"]
                            and (x["reach"] is None or (l <= x["reach"] if call else h >= x["reach"])) and min(hi, rh) - max(lo, rl) >= x["cover"] * max(rh - rl, 1e-12)):
                        got.add(x["dir"])
                    continue
                if x["kind"] == "fill":
                    took = (x["ref"][4] - c) * (1 if call else -1) / abs(x["ref"][4] - x["ref"][1])
                    if (c < o if call else c > o) and x["cover_min"] <= took <= x["cover_max"] and abs(c - o) >= x["min_body"] * (h - l):
                        got.add(x["dir"])
                    continue
                if x["level"] is None:
                    continue
                back = h - max(o, c) if call else min(o, c) - l
                past = (c > x["level"]) if call else (c < x["level"])
                _, _, rh, rl, _ = x["ref"]
                top, bottom = (max(h, x["got"][1]), min(l, x["got"][0])) if x["got"] else (h, l)
                covered = min(top, rh) - max(bottom, rl) >= x["cover"] * (rh - rl)
                rejected = x["first"] and abs(c - o) >= x["reject_body"] * (h - l) and abs(c - o) >= x["size"] and back <= x["max_wick"] * (h - l)
                if (c > o if call else c < o) and (covered or rejected or (past and abs(c - o) >= x["min_body"] * (h - l) and back <= x["max_wick"] * (h - l))):
                    got.add(x["dir"])
            want = "CALL" if f.call.iloc[i] else "PUT" if f.put.iloc[i] else None
            assert (got.pop() if len(got) == 1 else None) == want, (seed, i)


def test_a_strategy_judged_on_the_chart_gives_the_signal_the_preview_marks(tmp_path):
    from app.engine import Engine
    eng = Engine(tmp_path / "j.db")
    d = next(d for d in eng.strategies.values() if d["key"] == "structure-shift-zones")
    given = [[r["t"], r["o"], r["h"], r["l"], r["c"]] for r in rows_of(SETUP + [GREEN])]
    pad = [[given[0][0] - 60 * (i + 1), given[0][1], given[0][2], given[0][3], given[0][4]] for i in range(80)][::-1]          # a strategy needs some history to warm up on
    got = eng.judge_chart(d, "EURUSD_otc", 60, pad + given)
    assert got["supported"] and got["dir"] == "CALL" and got["t"] == given[-1][0], got
    before = eng.judge_chart(d, "EURUSD_otc", 60, pad + given[:-1])
    zone = next(x for x in before["watch"] if x["kind"] == "zone")
    assert before["near"] and zone["dir"] == "CALL" and zone["level"], before["watch"]
    ev = got["signal"]
    assert ev["chart"] and ev["direction"] == "CALL" and ev["strategy_id"] == d["id"] and ev["target_t"] == given[-1][0] + 60 and ev["mode"] == "paper"
    assert ev["trend"] in (-1, 0, 1) and ev["setup"], "the trend and the setup go with the signal, for the Bot page's analytics"
    assert ev["id"] == eng.judge_chart(d, "EURUSD_otc", 60, pad + given)["signal"]["id"], "asked twice, the same signal"
    assert not eng.signals and not eng.series, "nothing is recorded or stored"
    assert eng.judge_chart(d, "EURUSD_otc", 60, pad + given[:-2])["signal"] is None
    assert eng.judge_chart(d, "EURUSD_otc", 5, pad + given)["supported"] is False, "no 5 s signals"
    holed = pad + given[:-4] + given[-2:]
    assert eng.judge_chart(d, "EURUSD_otc", 60, holed)["signal"] is None, "a hole in the last candles pauses signals, as on the server"
    eng.close()


def test_the_preview_marks_the_candles_it_is_given(tmp_path):
    from app.engine import Engine
    eng = Engine(tmp_path / "p.db")
    cs = SETUP + [GREEN]
    given = [[r["t"], r["o"], r["h"], r["l"], r["c"]] for r in rows_of(cs)]
    got = eng.shift_marks(given, 60)
    assert got["have"] == len(cs)
    assert got["signals"][-1] == {"t": rows_of(cs)[-1]["t"], "dir": "CALL"}
    assert any(z["kind"] == "demand" and z["why"] is None for z in got["zones"])
    assert got["swings"] and got["breaks"]
    assert not eng.series, "nothing is stored"
    assert eng.shift_marks([], 60)["have"] == 0 and eng.shift_marks(given[:1], 60)["signals"] == []
    eng.close()


# ---- the pin bar at the end of a push whose wick is filled
def candle(o, c, high=None, low=None):
    return (o, max(o, c) + 0.03 if high is None else high, min(o, c) - 0.03 if low is None else low, c)


PIN = candle(14.0, 13.96, high=14.02, low=13.5)                                    # a red hammer: hardly any body, its wick under the low of the green candle before it
WAIT = [candle(13.9, 13.95, low=13.75), candle(13.95, 13.75, low=13.7)]            # the wick is not reached yet
FILL = candle(13.75, 13.45)                                                        # red, down to 13.42: under the pin bar's 13.5
PUSH = BASE + [PIN]


def test_a_pin_bar_that_ends_a_push_is_traded_once_its_wick_is_filled():
    cs = PUSH + WAIT + [FILL]
    pin, fill = len(BASE), len(cs) - 1
    got = shiftzones.analyse(frame(cs), wick_x=0)
    assert [(p["i"], p["dir"], p["state"], p["end"]) for p in got["pins"]] == [(pin, 1, "filled", fill)]
    assert [x["i"] for x in got["extra"] if x["why"] == "pin"] == [fill]
    assert not [s for s in signals(cs, **{}) if pin <= s[0] < fill], "nothing is bought while the wick is open"
    assert shiftzones.compute(frame(cs), wick_x=0).call.iloc[fill] == 1
    assert shiftzones.compute(frame(mirror(cs)), wick_x=0).put.iloc[fill] == 1                # down-trend: a green pin bar, filled by a green candle


def test_without_the_pin_rule_the_wick_is_not_waited_for():
    f = shiftzones.compute(frame(PUSH), pin_within=0, wick_x=0)
    assert f.call.iloc[len(BASE)] == 0, "the pin bar closes above the green candle's open: that candle is not filled yet"

def test_the_pin_rule_needs_a_red_fill_in_time_after_a_real_push():
    cs = PUSH + WAIT + [FILL]
    pins = lambda rows, **kw: [x["i"] for x in shiftzones.analyse(frame(rows), wick_x=0, **kw)["extra"] if x["why"] == "pin"]
    assert not pins(PUSH + WAIT + [candle(13.45, 13.75, low=13.4)]), "a green candle filled it"
    assert not pins(PUSH + WAIT + [candle(13.75, 13.55, low=13.5)]), "only touched: not filled"
    assert not pins(cs, pin_within=2), "too long ago"
    assert not pins(cs, pin_move=50), "no real push before it: not a clear trend"
    assert not pins(BASE + [candle(14.0, 13.6, low=13.5)] + WAIT + [FILL]), "a plain red candle is no pin bar"
    assert not [x for x in shiftzones.analyse(frame(RANGE + [candle(11.9, 11.86, high=11.92, low=11.4)]), wick_x=0)["pins"] if x["i"] == len(RANGE)], "sideways"


def test_the_meter_shows_the_open_wick_and_nothing_else_of_that_side():
    w = shiftzones.watch(frame(PUSH + WAIT), wick_x=0)
    assert [(x["kind"], x["dir"]) for x in w] == [("pin", "CALL")], w
    assert abs(w[0]["level"] - 13.5) < 1e-9 and w[0]["reach"] < 13.5 and w[0]["ref"][1:] == list(PIN) and w[0]["left"] == 7
    assert not [x for x in shiftzones.watch(frame(PUSH + WAIT + [FILL]), wick_x=0) if x["kind"] == "pin"], "filled: said once"


# ---- a pullback with its own structure: lower high, lower low
FALL = BASE + [candle(14.0, 13.6), candle(13.6, 13.2), candle(13.2, 13.55), candle(13.55, 13.3)]          # down from the top, a bounce (the lower high), down again
ONE = FALL + [candle(13.3, 12.9)]                                                                          # closes under the low at 13.17: a lower low
TWO = ONE + [candle(12.9, 13.2), candle(13.2, 13.0), candle(13.0, 12.6)]                                   # and one more
OVER = TWO + [candle(12.6, 12.95), candle(12.95, 13.4)]                                                    # two green candles, past the last lower high (13.23)


def why(cs, **params):
    return [(x["i"], x["why"], x["dir"]) for x in shiftzones.analyse(frame(cs), **params)["extra"] if x["i"] >= len(BASE)]


def test_each_low_broken_in_a_pullback_is_bought_and_two_green_candles_end_it():
    first, second, over = len(ONE) - 1, len(TWO) - 1, len(OVER) - 1
    assert why(OVER) == [x for x in why(OVER) if x[0] < first] + [(first, "lower", 1), (second, "lower", 1), (over, "turn", 1)]
    assert [s for s in signals(OVER, **{}) if s[0] >= first] == [(first, "CALL"), (second, "CALL"), (over, "CALL")]
    assert [s for s in signals(mirror(OVER), **{}) if s[0] >= first] == [(first, "PUT"), (second, "PUT"), (over, "PUT")]       # down-trend: higher highs
    assert not [x for x in why(OVER, pull=0) if x[1] in ("lower", "turn")]


def test_a_low_broken_into_the_lower_half_of_a_demand_zone_is_not_bought():
    z = demand_zone(BASE)
    mid = (z["lo"] + z["hi"]) / 2
    top_half, under = FALL + [candle(13.3, mid + 0.03)], FALL + [candle(13.3, mid - 0.03)]
    assert (len(FALL), "lower", 1) in why(top_half)
    assert not [x for x in why(under) if x[1] == "lower"]


def test_the_meter_lists_the_broken_low_and_the_end_of_the_pullback():
    w = next(x for x in shiftzones.watch(frame(FALL)) if x["kind"] == "lower")
    assert w["dir"] == "CALL" and w["level"] < 13.17 and w["level"] > 13.1
    inside = shiftzones.watch(frame(TWO + [candle(12.6, 12.95)]))
    assert {x["kind"] for x in inside} <= {"zone", "fill", "lower", "turn", "pin"}, inside
    t = next(x for x in inside if x["kind"] == "turn")
    assert t["prior"] and t["dir"] == "CALL" and 13.2 < t["level"] < 13.3


# ---- momentum from a live zone
RUNUP = SETUP + chart(11.2, 13.0, per=6)                          # back on the demand zone at 11, then hard up from it
WEAK, FIRM = candle(13.0, 12.85), candle(12.85, 13.2)


def test_a_weak_candle_against_a_run_off_a_live_zone_is_taken_back_and_bought():
    cs = RUNUP + [WEAK, FIRM]
    at = len(cs) - 1
    an = shiftzones.analyse(frame(cs))
    assert an["boxes"][at - 1], "the case that matters: price is still inside a sideways box"
    assert (at, "momentum", 1) in [(x["i"], x["why"], x["dir"]) for x in an["extra"]]
    assert (at - 1, 1) in an["surge"], "buyers are still in charge on the weak red candle"
    down = shiftzones.analyse(frame(mirror(cs)))
    assert (at, "momentum", -1) in [(x["i"], x["why"], x["dir"]) for x in down["extra"]]
    assert not [x for x in shiftzones.analyse(frame(cs), mom_look=0)["extra"] if x["why"] == "momentum"]
    w = next(x for x in shiftzones.watch(frame(cs[:-1])) if x["kind"] == "momentum")
    assert w["dir"] == "CALL" and abs(w["level"] - 13.0) < 1e-9, w
    top = next(x for x in shiftzones.watch(frame(cs[:-1])) if x["kind"] == "edge" and x["dir"] == "PUT")
    assert abs(top["flip"] - 13.0) < 1e-9, "the box top gives no PUT while the red candle holds above this"


def test_nothing_is_sold_from_a_weak_candle_against_a_run_off_demand():
    for seed in range(3):
        an = shiftzones.analyse(frame(walk(1500, seed)), wick_x=0)
        said = [(x["i"], x["dir"]) for x in an["extra"]] + [(i, 1 if z["kind"] == "demand" else -1) for z in an["zones"] for i in z["confirms"]]
        assert an["surge"] and not [(i, d) for i, d in said if (i, -d) in an["surge"]]


# ---- a reversal has to make a second higher high (lower low)
TURNING = (chart(16, 12, 13, 10, per=8) + [candle(10.0, 10.4), candle(10.4, 10.9)] + [candle(10.9, 10.4), candle(10.4, 10.0), candle(10.0, 9.6), candle(9.6, 9.3)]
           + [candle(9.3, 9.8), candle(9.8, 10.4), candle(10.4, 10.7)])                       # a down-trend, its last lower high at 10.9
FIRST = TURNING + [candle(10.7, 11.4), candle(11.4, 11.8)]                                    # broken: one higher high
BACKUP = FIRST + [candle(11.8, 11.5), candle(11.5, 11.2)]                                     # and the pullback from it


def test_a_break_is_only_a_new_trend_after_a_second_higher_high():
    proven = BACKUP + [candle(11.2, 11.6), candle(11.6, 12.1)]
    assert shiftzones.trend(frame(BACKUP)) == -1 and shiftzones.trend(frame(BACKUP), prove=0) == 1
    assert shiftzones.trend(frame(proven)) == 1 and shiftzones.trend(frame(mirror(proven))) == -1
    for cs in (proven, mirror(proven)):
        assert not [x for x in every(cs) if x[0] >= len(TURNING)], every(cs)          # nothing while it is on trial, nor from the candle that proves it
    assert shiftzones.watch(frame(BACKUP)) == [] and shiftzones.watch(frame(mirror(BACKUP))) == []


def test_a_break_that_fails_to_make_the_second_high_gives_the_old_side_again():
    failed = BACKUP + [candle(11.2, 11.55), candle(11.55, 11.25)]                     # a bounce that stops short of 11.83 and turns down
    again = failed + [candle(11.25, 11.6)]                                            # a green candle closes back past the red one's wick: a PUT in a down-trend
    assert shiftzones.trend(frame(failed)) == -1
    side = lambda cs: signals(cs, fill_run=shiftzones.DEFAULTS["fill_run"], mom_atr=1e9)   # (the running bounce counts as momentum, which would rightly hold this back)
    assert [x for x in side(again) if x[0] >= len(TURNING)] == [(len(again) - 1, "PUT")], side(again)
    assert [x for x in side(mirror(again)) if x[0] >= len(TURNING)] == [(len(again) - 1, "CALL")]
    assert shiftzones.trend(frame(failed + [candle(11.25, 12.1)])) == 1                # it can still be proven later


# ---- engulfed candles, a rejection at a zone, and strength as proof
def test_a_big_candle_that_takes_a_whole_one_back_marks_it_as_a_zone():
    up = chart(10, 12, 11, 14, per=8)
    green = candle(14.0, 14.3, 14.35, 13.95)
    big = candle(14.3, 13.2)                                                           # red, closing under the whole green candle
    cs = up + [green, big]
    z = [x for x in shiftzones.analyse(frame(cs))["zones"] if x["engulf"] and x["base"] == len(cs) - 2]
    assert [(x["kind"], round(x["lo"], 2), round(x["hi"], 2)) for x in z] == [("supply", 13.95, 14.35)], z
    d = [x for x in shiftzones.analyse(frame(mirror(cs)))["zones"] if x["engulf"] and x["base"] == len(cs) - 2]
    assert [x["kind"] for x in d] == ["demand"], d
    assert not [x for x in shiftzones.analyse(frame(cs), engulf_atr=0)["zones"] if x["engulf"]]
    short = up + [green, candle(14.3, 13.97)]                                          # does not close past its low
    assert not [x for x in shiftzones.analyse(frame(short))["zones"] if x["engulf"] and x["base"] == len(cs) - 2]


# a down-trend that left a supply zone behind, then a rally back to it
SELL = chart(16, 12, 13, 10, per=8)


def at_supply():
    """(the chart up to the engulfing candle, the supply zone it stands at)"""
    zone = next(z for z in shiftzones.analyse(frame(SELL))["zones"] if z["kind"] == "supply" and z["end"] is None)
    lo = zone["lo"]
    rally = chart(10, lo - 0.45, per=8)
    green = candle(lo - 0.45, lo + 0.15, lo + 0.2, lo - 0.48)                           # reaches into the zone
    red = candle(lo + 0.15, lo - 0.6)                                                   # and is taken back whole
    return SELL + rally + [green, red], zone


def test_a_green_candle_that_fails_after_an_engulfing_at_supply_is_a_put():
    cs, zone = at_supply()
    lo = zone["lo"]
    weak = cs + [candle(lo - 0.6, lo - 0.3)]                                            # up, but no higher high and the red one is not taken back
    at = len(weak) - 1
    said = [(x["i"], x["dir"]) for x in shiftzones.analyse(frame(weak))["extra"] if x["why"] == "rejected"]
    assert (at, -1) in said, said
    assert (at, "PUT") in every(weak) and (at, "CALL") not in every(weak)
    assert (at, "CALL") in every(mirror(weak))
    strong = cs + [candle(lo - 0.6, lo + 0.3)]                                          # the buyers take it all back: nothing of the kind
    assert not [x for x in shiftzones.analyse(frame(strong))["extra"] if x["why"] == "rejected" and x["i"] == at]
    assert not [x for x in shiftzones.analyse(frame(weak), rejected=0)["extra"] if x["why"] == "rejected"]
    w = next(x for x in shiftzones.watch(frame(cs)) if x["kind"] == "rejected")
    assert w["dir"] == "PUT" and abs(w["cap"] - (lo + 0.2)) < 1e-9 and abs(w["level"] - (lo + 0.15)) < 1e-9, w


def test_three_strong_candles_back_to_back_prove_a_break_without_a_second_high():
    two = TURNING + [candle(10.7, 11.4), candle(11.4, 11.8)]                             # the break and one more strong one
    three = two + [candle(11.8, 12.2)]
    assert shiftzones.trend(frame(two)) == -1 and shiftzones.trend(frame(three)) == 1
    assert shiftzones.trend(frame(mirror(three))) == -1
    assert shiftzones.trend(frame(three), prove_run=0) == -1
    small = two + [candle(11.8, 11.82)]                                                  # the third one is a nothing
    assert shiftzones.trend(frame(small)) == -1



# ---- the long wick: three bodies or more on one side, traded on the next candle
UP = chart(10, 12, 11, 14)                                                        # an up-trend, price at its top, no supply zone over it
TOP = UP[-1][3]                                                                   # the last close
GREEN_UPPER = candle(TOP, TOP + 0.1, high=TOP + 0.55, low=TOP - 0.02)
GREEN_LOWER = candle(TOP, TOP + 0.1, high=TOP + 0.12, low=TOP - 0.45)
RED_LOWER = candle(TOP, TOP - 0.1, high=TOP + 0.02, low=TOP - 0.55)
RED_UPPER = candle(TOP, TOP - 0.1, high=TOP + 0.45, low=TOP - 0.12)


def wicks(cs, **params):
    return [(x["i"], x["dir"]) for x in shiftzones.analyse(frame(cs), **params)["extra"] if x["why"] == "wick" and x["i"] == len(cs) - 1]


# upper = CALL, lower = PUT; against the trend (here: a lower wick in an up-trend) only a red, pullback candle counts
@pytest.mark.parametrize("last,way", [(GREEN_UPPER, 1), (RED_UPPER, 1), (RED_LOWER, -1), (GREEN_LOWER, 0)], ids=["green-upper", "red-upper", "red-lower", "green-lower"])
def test_the_side_of_a_long_wick_says_which_way(last, way):
    cs, at = UP + [last], len(UP)
    assert shiftzones.trend(frame(UP)) == 1
    assert wicks(cs) == ([(at, way)] if way else [])
    assert wicks(mirror(cs)) == ([(at, -way)] if way else []), "a down-trend is the mirror"
    assert not wicks(cs, wick_x=0), "switched off"
    if way:
        f = shiftzones.compute(frame(cs))
        assert (f.call if way > 0 else f.put).iloc[at] == 1 and (f.put if way > 0 else f.call).iloc[at] == 0, "it has the last word on its candle"


def test_a_long_wick_has_to_be_long_one_sided_and_on_a_candle_of_some_size():
    assert not wicks(UP + [candle(TOP, TOP + 0.2, high=TOP + 0.7, low=TOP - 0.02)]), "2.5 bodies only"
    assert not wicks(UP + [candle(TOP, TOP + 0.1, high=TOP + 0.55, low=TOP - 0.35)]), "a long wick on the other side too"
    assert not wicks(UP + [candle(TOP, TOP + 0.005, high=TOP + 0.05, low=TOP - 0.001)]), "a tiny candle"


def test_no_trade_on_a_long_wick_into_the_zone_under_it():
    hi = demand_zone(BASE)["hi"]
    down = SETUP[:-3]                                                             # on the way back to the zone
    last = down[-1][3]
    reaching = candle(last, last - 0.08, high=last + 0.01, low=hi - 0.02)
    assert shiftzones.trend(frame(down + [reaching])) == 1
    assert not wicks(down + [reaching]), "its wick is in the demand zone"


def test_a_long_wick_overrides_the_other_set_ups_the_opposite_way():
    hammer = FALL + [candle(13.3, 13.12, high=13.31, low=12.4)]                   # a red candle that breaks the last low: the pullback rule's CALL
    at = len(hammer) - 1
    assert (at, "lower", 1) in [(x["i"], x["why"], x["dir"]) for x in shiftzones.analyse(frame(hammer), wick_x=0)["extra"]]
    got = shiftzones.compute(frame(hammer))
    assert got.put.iloc[at] == 1 and got.call.iloc[at] == 0


def test_the_wick_details_for_the_running_candle_agree_with_what_the_closed_candle_does():
    def read(k, w):                                                               # the bot's own reading (core.js wickRead)
        o, h, l, c = k
        up, dn = h - max(o, c), min(o, c) - l
        long, short, side = (up, dn, 1) if up >= dn else (dn, up, -1)
        way, colour = w["trend"], (c > o) - (c < o)
        d = side if side == way or colour == -way else 0
        if long <= 0 or long < w["x"] * abs(c - o) or short > w["other"] * long or h - l < w["size"] or not d:
            return 0
        if w["held"] and d == way:
            return 0
        if w["turn"] is not None and (c < w["turn"] if way > 0 else c > w["turn"]):
            return 0
        walls = w["supply" if d > 0 else "demand"]
        ahead = [lo - c for lo, hi in walls if hi >= c] if d > 0 else [c - hi for lo, hi in walls if lo <= c]
        if d != way:
            ahead += [(p - c) * d for p in w["levels"] if (p - c) * d > 0]
        walled = any((h >= lo and c <= hi) if d > 0 else (l <= hi and c >= lo) for lo, hi in walls)
        return 0 if walled or any(gap < w["room"] for gap in ahead) else d

    said = agreed = 0
    for seed in range(4):
        cs = walk(1500, seed)
        for x in shiftzones.analyse(frame(cs))["extra"]:                           # (nothing looks ahead: the whole chart says what each candle did at its close)
            i = x["i"]
            if x["why"] != "wick" or i < 60:
                continue
            w = shiftzones.wick_watch(frame(cs[:i]))
            said += 1
            agreed += bool(w) and read(cs[i], w) == x["dir"]
    assert said > 30 and agreed >= 0.9 * said, (agreed, said)                     # (a swing or a trend turn seen only at the close can differ)
    assert shiftzones.wick_watch(frame(UP), wick_x=0) is None and shiftzones.wick_watch(frame(RANGE)) is None


# ---- the filled last candle: the trader's three marked charts (candles read off the pictures)
def flipped(cs):
    return [(200 - o, 200 - l, 200 - h, 200 - c) for o, h, l, c in cs]


def staircase(end, legs=5):
    """A rising market in front of a picture: eight candles up, five back and one up, ending at `end`."""
    out, p = [], end - legs * 0.64
    for _ in range(legs):
        for body in (0.14,) * 8 + (-0.11,) * 5 + (0.07,):
            o, c = p, p + body
            out.append((o, max(o, c) + 0.02, min(o, c) - 0.02, c))
            p = c
    return out


# chart 1: a strong last green candle (open and low 103.1); the first three red candles stop short of it, the fourth closes under it
STRONG_PIC = [(101.44, 101.65, 101.3, 101.53), (101.58, 101.62, 101.4, 101.61), (101.59, 101.78, 101.34, 101.6), (101.63, 102.08, 101.62, 101.83),
          (101.82, 102.01, 101.78, 101.99), (102.0, 103.22, 101.98, 103.09), (103.11, 103.77, 103.1, 103.74), (103.74, 103.75, 103.34, 103.6),
          (103.58, 103.8, 103.17, 103.33), (103.3, 103.33, 102.84, 103.14), (103.08, 103.19, 102.73, 102.75)]
# chart 2: the old higher high at 102.23, a rally, a shooting star and a small green candle inside it (buyers weak), then the fall back to the old high
WEAK_PIC = [(101.53, 101.91, 101.24, 101.88), (101.87, 102.23, 101.39, 101.4), (101.4, 101.79, 101.38, 101.78), (101.77, 101.8, 101.45, 101.58),
        (101.56, 101.58, 101.19, 101.3), (101.32, 101.97, 101.14, 101.88), (101.89, 102.67, 101.67, 102.64), (102.63, 103.27, 102.62, 103.07),
        (103.09, 103.53, 103.08, 103.35), (103.37, 103.89, 103.23, 103.48), (103.46, 103.8, 103.23, 103.68), (103.68, 103.71, 103.26, 103.58),
        (103.56, 103.59, 103.04, 103.07), (103.02, 103.15, 102.35, 102.37), (102.32, 102.43, 102.04, 102.16)]
CHART1, CHART2 = staircase(STRONG_PIC[0][0]) + STRONG_PIC, staircase(WEAK_PIC[0][0]) + WEAK_PIC
ONLY = {"wick_x": 0, "swing_run": 99, "swing_depth": 1e9}


def said(cs, **params):
    return [(x["i"], x["dir"], x["why"]) for x in shiftzones.analyse(frame(cs), **{**ONLY, **params})["extra"]]


def test_a_strong_last_candle_is_bought_only_once_a_red_one_closes_under_its_wick():
    n = len(CHART1)
    for cs, way in ((CHART1, 1), (flipped(CHART1), -1)):
        assert [x for x in said(cs) if x[0] >= n - 5] == [(n - 1, way, "fill")], said(cs)[-6:]      # three short of it say nothing, the fourth is the trade ...
        assert signals(cs, **ONLY)[-1] == (n - 1, "CALL" if way > 0 else "PUT")                     # ... even though two firm candles took the push back
        w = next(x for x in shiftzones.watch(frame(cs[:-1]), **ONLY) if x["kind"] == "open")
        assert abs(w["level"] - cs[n - 5][2 if way > 0 else 1]) < 1e-9 and w["weak"] is None, w      # the end of the last candle's wick


def test_a_weak_last_candle_is_sold_while_the_old_high_is_still_ahead_and_bought_there():
    n = len(CHART2)
    big, level = n - 3, n - 1
    for cs, way in ((CHART2, 1), (flipped(CHART2), -1)):
        got = [x for x in said(cs) if x[0] >= big]
        assert got == [(big, -way, "weak"), (level, way, "level")], got
        assert signals(cs, **ONLY)[-2:] == [(big, "PUT" if way > 0 else "CALL"), (level, "CALL" if way > 0 else "PUT")]
        w = {x["kind"]: x for x in shiftzones.watch(frame(cs[:big]), **ONLY)}
        assert w["weak"]["dir"] == ("PUT" if way > 0 else "CALL") and w["open"]["weak"] and abs(w["weak"]["old"] - cs[n - 14][1 if way > 0 else 2]) < 1e-9, w
        w = next(x for x in shiftzones.watch(frame(cs[:level]), **ONLY) if x["kind"] == "level")
        assert w["dir"] == ("CALL" if way > 0 else "PUT") and abs(w["level"] - cs[n - 14][1 if way > 0 else 2]) < 1e-9, w
    assert (big, 1, "fill") in said(CHART2, fill_weak=0)                                             # switched off: an ordinary filled candle


def test_a_weak_last_candle_with_no_room_left_to_the_old_high_is_the_usual_trade():
    n = len(CHART2)
    near = CHART2[:n - 3] + [(103.56, 103.59, 102.3, 102.33)]                                        # the red candle goes all the way at once
    assert said(near)[-1] == (len(near) - 1, 1, "fill") and said(flipped(near))[-1] == (len(near) - 1, -1, "fill"), said(near)[-3:]


def test_the_old_high_is_no_trade_when_price_falls_well_through_it():
    through = CHART2[:-1] + [(102.32, 102.43, 101.6, 101.65)]                                        # reaches the level and closes far under it
    assert not [x for x in said(through) if x[2] == "level"]


def test_a_down_trend_green_candle_closing_past_the_last_red_wick_is_a_put():
    pix = [(204, 98, 316, 315), (310, 309, 418, 404), (403, 403, 531, 515), (519, 517, 658, 646), (646, 597, 658, 642), (643, 477, 663, 494),
           (494, 466, 581, 466), (452, 403, 467, 431), (443, 398, 477, 447), (446, 441, 595, 555), (560, 541, 641, 636), (636, 560, 676, 567), (567, 517, 689, 534)]
    pic = [tuple(100 + (800 - y) / 100 for y in row) for row in pix]
    cs = [(210 - o, 210 - l, 210 - h, 210 - c) for o, h, l, c in staircase(210 - pic[0][0])] + pic
    assert said(cs)[-1] == (len(cs) - 1, -1, "fill"), said(cs)[-4:]
    assert not [x for x in said(cs) if x[0] == len(cs) - 2]                                          # the green one before it was still short


def test_a_takeover_already_in_charge_keeps_its_say_over_a_filled_candle():
    from test_takeover import at, frame as brl                   # buyers took over at 07:56; the 07:58 candle also closes past the last red candle's wick
    df = brl()
    an = shiftzones.analyse(df)
    assert (at("07:58"), 1) in an["surge"] and not shiftzones.compute(df).put.iloc[at("07:58")]
