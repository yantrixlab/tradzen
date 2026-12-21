"""Zone Pullback + Confirmation (built-in `zone-pullback-confirm`) on hand-drawn charts that follow the trader's description:

  an up-trend, a small red pullback candle, a green push that ENGULFS it and breaks the last swing high (this makes the zone: the red candle's high-low range),
  price runs away and comes back, the FIRST red candle that closes INSIDE the zone is the signal candle, the NEXT candle must confirm (green or a hammer),
  and the signal is given on the close of that confirmation candle (the bot trades the candle after it).

Run from backend/:  .venv\\Scripts\\python -m pytest tests/test_zone_pullback_confirm.py -q
"""
import copy
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))

import pandas as pd  # noqa: E402

from app import engulf, evaluator  # noqa: E402
from app.builtins import BUILTINS  # noqa: E402
from app.spec import validate_spec  # noqa: E402

K = 40.0


def spec(**edits):
    raw = copy.deepcopy(next(b for b in BUILTINS if b["key"] == "zone-pullback-confirm")["spec"])
    raw["gates"]["min_candles"] = 30                                  # the hand-drawn charts are short
    for f in raw["factors"]:
        for side in ("call", "put"):
            for old, new in edits.items():
                f[side] = f[side].replace(old, new)
    return validate_spec(raw)["spec"]


SPEC = spec()


def cd(o, c, w=0.03):
    return (o, max(o, c) + w, min(o, c) - w, c)


def zigzag(points, per=6):
    cs, p = [], points[0]
    for q in points[1:]:
        step = (q - p) / per
        for _ in range(per):
            cs.append((p, max(p, p + step) + 0.02, min(p, p + step) - 0.02, p + step))
            p += step
    return cs


def rows_of(cs):
    return [{"t": 1_700_000_000 + 60 * i, "o": o, "h": h, "l": l, "c": c, "n": 10} for i, (o, h, l, c) in enumerate(cs)]


def frame(cs):
    return pd.DataFrame([{"t": r["t"], "open": r["o"], "high": r["h"], "low": r["l"], "close": r["c"], "n": 10} for r in rows_of(cs)])


def mirror(cs):
    return [(K - o, K - l, K - h, K - c) for o, h, l, c in cs]


def signals(sp, cs, last=8):
    """(index, direction) of the signals on the last `last` candles, judged candle by candle exactly as live trading sees them."""
    r = rows_of(cs)
    out = []
    for i in range(max(0, len(r) - last), len(r)):
        d = evaluator.evaluate(sp, evaluator.tail_for(sp, r[:i + 1]), {}, {"payout": 90.0}).direction
        if d != "SKIP":
            out.append((i, d))
    return out


UP = zigzag([10, 12, 11, 14, 12.5, 16, 14.5, 18])                  # higher highs and higher lows; the last candle's high is 18.02
RED = cd(18.0, 17.8)                                                # the pullback candle that gets engulfed: range 17.77 - 18.03 = the zone
GREEN = cd(17.82, 18.4)                                             # the push: engulfs the red candle and closes above the last swing high (18.02)
AWAY = [cd(18.4, 18.6), cd(18.6, 18.8), cd(18.8, 18.5), cd(18.5, 18.25), cd(18.25, 18.12)]      # runs away, then comes back to the zone's edge without touching it
SIGNAL = (18.12, 18.14, 17.95, 17.98)                               # the first red candle: dips into the zone and CLOSES INSIDE it
CONFIRM = (17.98, 18.30, 17.96, 18.25)                              # the next candle is green: the confirmation
SETUP = UP + [RED, GREEN] + AWAY
R = len(UP)                                                         # index of the red (engulfed) candle


def test_the_push_that_breaks_the_last_high_makes_a_valid_demand_zone():
    f = engulf.compute(frame(SETUP + [SIGNAL]))
    assert f.dz_valid.iloc[-1] == 1 and f.dz_visit.iloc[-1] == 1 and f.dz_nth.iloc[-1] == 1
    assert abs(f.dz_lo.iloc[-1] - RED[2]) < 1e-12 and abs(f.dz_hi.iloc[-1] - RED[1]) < 1e-12              # the red candle's full high-low range
    weak = UP + [cd(18.0, 17.6), cd(17.6, 17.3), cd(17.3, 17.1), cd(17.12, 17.4), cd(17.4, 17.6), cd(17.6, 17.75), cd(17.75, 17.55), cd(17.55, 17.4), cd(17.4, 17.36), (17.36, 17.38, 17.2, 17.25)]
    g = engulf.compute(frame(weak))
    assert g.dz_visit.iloc[-1] == 1 and g.dz_valid.iloc[-1] == 0                                          # engulfed too, but the push never made a new high


def test_the_signal_comes_on_the_confirmation_candle_not_on_the_signal_candle():
    assert signals(SPEC, SETUP + [SIGNAL]) == []                                                          # the red candle that closes inside the zone only arms it
    cs = SETUP + [SIGNAL, CONFIRM]
    assert signals(SPEC, cs) == [(len(cs) - 1, "CALL")]                                                    # one CALL, on the close of the confirmation candle


def test_a_hammer_confirms_too_even_when_it_is_red():
    hammer = (18.05, 18.06, 17.80, 17.99)                                                                  # red, a long lower wick, almost no upper wick
    cs = SETUP + [SIGNAL, hammer]
    assert evaluator.build_df(rows_of(cs)).iloc[-1]["close"] < hammer[0]
    assert signals(SPEC, cs) == [(len(cs) - 1, "CALL")]


def test_a_second_red_candle_is_not_a_confirmation_and_the_green_after_it_is_too_late():
    red2 = (17.98, 18.0, 17.85, 17.88)                                                                     # red again, no hammer: no signal
    assert signals(SPEC, SETUP + [SIGNAL, red2]) == []
    cs = SETUP + [SIGNAL, red2, (17.88, 18.3, 17.86, 18.25)]                                                # the signal candle has to be the one right before the confirmation
    assert signals(SPEC, cs) == []


def test_a_signal_candle_that_closes_through_the_zone_breaks_it():
    broke = (18.12, 18.14, 17.5, 17.55)                                                                    # closes well under the zone's bottom (17.77)
    assert signals(SPEC, SETUP + [broke, (17.55, 18.0, 17.5, 17.95)]) == []


def test_a_push_that_made_no_new_high_is_not_a_zone():
    weak = UP + [cd(18.0, 17.6), cd(17.6, 17.3), cd(17.3, 17.1), cd(17.12, 17.4), cd(17.4, 17.6), cd(17.6, 17.75), cd(17.75, 17.55), cd(17.55, 17.4), cd(17.4, 17.36),
                 (17.36, 17.38, 17.2, 17.25), (17.25, 17.6, 17.22, 17.55)]
    assert signals(SPEC, weak) == []
    assert [s for s in signals(spec(**{"eg.dz_valid[1] == 1 and ": ""}), weak) if s[1] == "CALL"], "without the 'valid' rule the same chart would have traded"


def test_the_zone_works_for_one_visit_only():
    cs = SETUP + [SIGNAL, CONFIRM, cd(18.25, 18.5), cd(18.5, 18.2), (18.2, 18.22, 17.95, 17.98), (17.98, 18.3, 17.96, 18.25)]
    assert signals(SPEC, cs[:-4], last=2) == [(len(SETUP) + 1, "CALL")]                                    # the first visit did give its one signal
    assert signals(SPEC, cs, last=4) == []                                                                 # the second visit finds the zone used up
    z = [r for r in engulf.lifecycle(frame(cs), brk_n=10, leg_n=3, max_age=80) if r["kind"] == "demand" and r["base"] == [R, R]][0]
    assert z["why"] == "used" and z["valid"]


def test_a_demand_zone_in_a_down_trend_is_not_bought():
    down = mirror(UP)                                                                                      # lower highs and lower lows, ending on the lowest candle (22.0)
    lvl = K - 18.0
    cs = down + [cd(lvl, lvl - 0.2), cd(lvl - 0.18, lvl + 0.6)] + [cd(lvl + 0.6, lvl + 0.8), cd(lvl + 0.8, lvl + 0.5), cd(lvl + 0.5, lvl + 0.25), cd(lvl + 0.25, lvl + 0.12),
                                                                    (lvl + 0.12, lvl + 0.14, lvl - 0.05, lvl - 0.02), (lvl - 0.02, lvl + 0.3, lvl - 0.04, lvl + 0.25)]
    loose = spec(**{"eg.dz_valid[1] == 1 and ": ""})                                                       # (take the 'valid' rule away so only the trend can say no)
    assert [s for s in signals(loose, cs) if s[1] == "CALL"] == []


def test_the_mirror_chart_is_a_supply_zone_and_gives_one_put_in_a_down_trend():
    cs = mirror(SETUP + [SIGNAL, CONFIRM])
    assert signals(SPEC, cs) == [(len(cs) - 1, "PUT")]
    g = engulf.compute(frame(mirror(SETUP + [SIGNAL])))
    assert g.sz_valid.iloc[-1] == 1 and g.sz_visit.iloc[-1] == 1


def test_the_probe_tells_the_trend_the_zone_and_whether_its_push_was_valid(tmp_path):
    from app.engine import Engine
    eng = Engine(tmp_path / "probe.db")
    d = next(x for x in eng.strategies.values() if x["key"] == "zone-pullback-confirm")
    eng.strategy_meta[d["id"]]["bot"] = True
    cs = SETUP + [SIGNAL, CONFIRM]
    rows = rows_of(cs)
    for r in rows:
        eng._series("EURUSD_otc", 60).put({k: r[k] for k in ("t", "o", "h", "l", "c", "n")})
    res = evaluator.evaluate(spec(), rows, {}, {})
    p = eng._probe_detail(d, res, rows, rows[-400:], {})
    e = p["eng"]
    assert e["bias"] == 1, e
    assert e["prev"]["dz"] and e["prev"]["dz"]["valid"] and e["prev"]["dz"]["visit"] == 1 and e["prev"]["dz"]["nth"] == 1, e      # the signal candle sat in a valid, fresh demand zone
    assert e["before"]["close"] == SIGNAL[3] and e["candle"]["close"] == CONFIRM[3]
    eng.close()


def test_a_strategy_in_the_library_with_a_valid_spec_and_a_bot_friendly_description():
    b = next(x for x in BUILTINS if x["key"] == "zone-pullback-confirm")
    assert validate_spec(b["spec"])["errors"] == [] and b["status"] == "paper"
    assert [f["id"] for f in b["spec"]["factors"]] == ["trend", "zone", "confirm"] and b["spec"]["gates"]["min_agree"] == 3
    assert evaluator.lookback(b["spec"]) >= 80 + 120 + 6 + 250                                              # long enough for the zone's life, the structure behind it and the ATR warm-up
