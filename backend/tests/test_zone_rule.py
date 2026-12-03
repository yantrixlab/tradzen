"""Zone rule candidates (tools/zone_rule.py): the drawing on the demo sheet is found, BUY is the exact mirror of SELL, and nothing depends on candles after the decision.
Run from backend/:  .venv-ml\\Scripts\\python tests\\test_zone_rule.py"""
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "tools"))

import numpy as np  # noqa: E402
import pandas as pd  # noqa: E402

import zone_rule as zr  # noqa: E402

# the sell drawing from the demo sheet (open, close, high, low per 15-minute candle)
SELL = [(52, 46, 53, 45), (46, 42, 47, 41), (42, 40, 43, 36), (40, 47, 48, 39), (47, 55, 56, 46), (55, 62, 63, 54), (62, 70, 72, 61), (70, 60, 74, 58),
        (60, 52, 61, 50), (52, 46, 54, 44), (46, 32, 47, 30), (32, 28, 34, 26), (28, 38, 40, 27), (38, 48, 50, 37), (48, 56, 58, 47), (56, 63, 65, 55)]


def run_zones(rows):
    o, c, h, l = (np.array(x, float) for x in zip(*rows))
    return list(zr.zones(o, h, l, c, 2, 0, True, 0.2))


def main():
    z = run_zones(SELL)
    assert [(x["bottom"], x["top"], x["level"], x["bos"], x["high"]) for x in z] == [(62, 74, 36, 10, 7)], z

    # BUY = SELL on price turned upside down: the same zone, same candles
    mirrored = [(100 - op, 100 - cl, 100 - lo, 100 - hi) for op, cl, hi, lo in SELL]
    o, c, h, l = (np.array(x, float) for x in zip(*mirrored))
    zb = list(zr.zones(-o, -l, -h, -c, 2, 0, True, 0.2))
    assert [(x["bos"], x["high"]) for x in zb] == [(10, 7)]

    # no look-ahead: the zone is known only after the break candle, and cutting the data right there changes nothing
    assert z[0]["known"] >= z[0]["bos"]
    cut = run_zones(SELL[:z[0]["known"] + 1])
    assert [(x["bottom"], x["top"], x["bos"]) for x in cut] == [(62, 74, 10)]
    # the zone dies if price closes above its top first
    broken = list(SELL)
    broken[8] = (60, 76, 77, 59)
    assert all(x["high"] != 7 for x in run_zones(broken))

    # a random series gives candidates that never use the future: truncating after a trade's entry leaves the trade unchanged
    rng = np.random.default_rng(3)
    n = 15 * 700
    p = 1.1 + np.cumsum(rng.normal(0, 0.0003, n))
    o1 = np.r_[p[0], p[:-1]]
    d = pd.DataFrame({"ts": 1_700_000_100 // 900 * 900 + 60 * np.arange(n), "o": o1, "c": p, "h": np.maximum(o1, p) + abs(rng.normal(0, 0.0001, n)),
                      "l": np.minimum(o1, p) - abs(rng.normal(0, 0.0001, n)), "v": 1.0, "symbol": "EURUSD"})
    full = zr.candidates(d)
    assert len(full) > 20, len(full)
    cut_at = int(full.entry_ts.iloc[len(full) // 2])
    part = zr.candidates(d[d.ts <= cut_at + 5 * 60])
    key = ["symbol", "side", "touch_ts", "zone_near", "zone_far", "level", "entry", "exit5", "result"]
    early = full[full.entry_ts <= cut_at].reset_index(drop=True)
    kept = part[part.entry_ts <= cut_at].reset_index(drop=True)
    pd.testing.assert_frame_equal(early[key], kept[key])
    assert (full.known_ts <= full.touch_ts).all() and (full.bos_ts < full.known_ts).all()
    print("zone rule: ok")


if __name__ == "__main__":
    main()
