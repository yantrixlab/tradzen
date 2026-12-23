"""Structure Shift Zones (app/shiftzones.py, built-in `structure-shift-zones`) on hand-drawn charts that follow the trader's marked chart:
a move breaks the last swing high (the structure shifts) -> the place it started is a DEMAND zone -> price leaves, comes back -> the first green candle there is the
confirmation (CALL; the bot trades the next one). Supply is the mirror. Each zone is used once; no trend filter.

Run from backend/:  .venv\\Scripts\\python -m pytest tests/test_shiftzones.py -q
"""
import random
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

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


def signals(cs):
    f = shiftzones.compute(frame(cs))
    return [(i, "CALL" if f.call.iloc[i] else "PUT") for i in range(len(cs)) if f.call.iloc[i] or f.put.iloc[i]]


# a high at 12, a low at 11, then a rally that closes above 12 (the shift: demand at the low), away to 14, and back down to the zone
BASE = chart(10, 12, 11, 14)
BACK = chart(14, 11.2, per=14)
GREEN = (11.2, 11.75, 11.17, 11.7)
SETUP = BASE + BACK


def demand_zone(cs):
    return next(z for z in shiftzones.analyse(frame(cs))["zones"] if z["kind"] == "demand" and abs(z["lo"] - 10.97) < 0.05)


def test_the_break_of_the_last_high_draws_demand_where_that_move_started():
    before = shiftzones.analyse(frame(chart(10, 12, 11, 11.9)))
    assert not any(abs(z["lo"] - 10.97) < 0.05 for z in before["zones"])            # 12 is not passed yet: no shift, no zone
    z = demand_zone(BASE)
    assert z["born"] > z["base"] and z["lo"] < z["hi"] < 12


def test_the_first_green_candle_back_in_the_zone_is_the_call():
    assert signals(SETUP) == []                                                     # red candles inside the zone only wait
    cs = SETUP + [GREEN]
    assert signals(cs) == [(len(cs) - 1, "CALL")]
    assert demand_zone(cs)["confirm"] == len(cs) - 1
    res = evaluator.evaluate({**SPEC, "gates": {**SPEC["gates"], "min_candles": 20}}, rows_of(cs), {}, {})
    assert res.direction == "CALL"


def test_supply_is_the_mirror():
    cs = mirror(SETUP + [GREEN])
    assert signals(cs) == [(len(cs) - 1, "PUT")]


def test_a_zone_is_used_once():
    cs = SETUP + [GREEN] + chart(11.7, 13, per=6) + chart(13, 11.3, per=8) + [(11.3, 11.85, 11.27, 11.8)]
    assert [d for d in signals(cs) if d[0] >= len(SETUP)] == [(len(SETUP), "CALL")]
    assert demand_zone(cs)["why"] == "used"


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
    # price leaves, comes back to it, and the first green candle there is the CALL
    back = PULLBACK + chart(12.5, 13.2, per=3) + chart(13.2, 11.9, per=6) + [candle(11.9, 12.2)]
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


def test_nothing_looks_into_the_future_and_live_agrees_with_the_backtest():
    cs = walk(1500, 7)
    full = signals(cs)
    assert len(full) > 20 and {d for _, d in full} == {"CALL", "PUT"}
    lb = evaluator.lookback(SPEC)
    assert lb == 2 * 200 + 250
    rows = rows_of(cs)
    checks = [i for i, _ in full if i >= lb][:25] + list(range(900, 1500, 37))
    for i in checks:
        live = evaluator.evaluate(SPEC, evaluator.tail_for(SPEC, rows[:i + 1]), {}, {}).direction
        want = next((d for j, d in full if j == i), "SKIP")
        assert live == want, (i, live, want)


def test_the_built_in_is_a_valid_paper_strategy():
    assert spec_mod.validate_spec(B["spec"])["errors"] == [] and B["status"] == "paper"


def test_near_a_zone_is_said_only_when_price_is_back_at_it():
    assert not shiftzones.near_zone(frame(BASE))                                    # price has just left the zone and is far above it
    assert shiftzones.near_zone(frame(SETUP))                                       # it is back, waiting for its green candle
    assert shiftzones.near_zone(frame(mirror(SETUP)))                               # (supply: the same)
    assert not shiftzones.near_zone(frame(SETUP + [GREEN] + chart(11.7, 13, per=6)))   # used, and price is gone


def test_a_strategy_judged_on_the_chart_gives_the_signal_the_preview_marks(tmp_path):
    from app.engine import Engine
    eng = Engine(tmp_path / "j.db")
    d = next(d for d in eng.strategies.values() if d["key"] == "structure-shift-zones")
    given = [[r["t"], r["o"], r["h"], r["l"], r["c"]] for r in rows_of(SETUP + [GREEN])]
    pad = [[given[0][0] - 60 * (i + 1), given[0][1], given[0][2], given[0][3], given[0][4]] for i in range(80)][::-1]          # a strategy needs some history to warm up on
    got = eng.judge_chart(d, "EURUSD_otc", 60, pad + given)
    assert got["supported"] and got["dir"] == "CALL" and got["t"] == given[-1][0], got
    ev = got["signal"]
    assert ev["chart"] and ev["direction"] == "CALL" and ev["strategy_id"] == d["id"] and ev["target_t"] == given[-1][0] + 60 and ev["mode"] == "paper"
    assert ev["id"] == eng.judge_chart(d, "EURUSD_otc", 60, pad + given)["signal"]["id"], "asked twice, the same signal"
    assert not eng.signals and not eng.series, "nothing is recorded or stored"
    assert eng.judge_chart(d, "EURUSD_otc", 60, pad + given[:-1])["signal"] is None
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
    assert got["signals"] == [{"t": rows_of(cs)[-1]["t"], "dir": "CALL"}]
    assert any(z["kind"] == "demand" and z["why"] == "used" for z in got["zones"])
    assert got["swings"] and got["breaks"]
    assert not eng.series, "nothing is stored"
    assert eng.shift_marks([], 60)["have"] == 0 and eng.shift_marks(given[:1], 60)["signals"] == []
    eng.close()
