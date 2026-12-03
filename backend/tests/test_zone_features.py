"""Zone features (tools/zone_features.py): nothing known after the touch minute may change a trade's features, and BUY is the mirror of SELL.
Run from backend/:  .venv-ml\\Scripts\\python tests\\test_zone_features.py"""
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "tools"))

import numpy as np  # noqa: E402
import pandas as pd  # noqa: E402

import zone_features as zf  # noqa: E402
import zone_rule as zr  # noqa: E402


def series(seed, flip=False, n=15 * 1500):
    rng = np.random.default_rng(seed)
    p = 1.1 + np.cumsum(rng.normal(0, 0.0003, n))
    o1 = np.r_[p[0], p[:-1]]
    h = np.maximum(o1, p) + abs(rng.normal(0, 0.0001, n))
    l = np.minimum(o1, p) - abs(rng.normal(0, 0.0001, n))
    if flip:                                                       # price turned upside down around 2.2 (stays positive)
        o1, p, h, l = 2.2 - o1, 2.2 - p, 2.2 - l, 2.2 - h
    return pd.DataFrame({"ts": 1_700_000_100 // 900 * 900 + 60 * np.arange(n), "o": o1, "c": p, "h": h, "l": l, "v": 1.0, "symbol": "EURUSD"})


def main():
    d = series(3)
    cand = zr.candidates(d)
    X = zf.features(d, cand)
    assert len(X) == len(cand) > 50 and list(X.columns) == zf.FEATURES
    assert X.notna().mean().min() > 0.5, X.isna().mean()
    # cutting every candle after the touch minute changes nothing
    for r in np.linspace(5, len(cand) - 1, 12).astype(int):
        touch = int(cand.touch_ts.iloc[r])
        cut = zf.features(d[d.ts <= touch], cand.iloc[[r]])
        a, b = X.iloc[[r]].reset_index(drop=True), cut.reset_index(drop=True)
        pd.testing.assert_frame_equal(a.drop(columns=["prev_result", "since_prev_min"]), b.drop(columns=["prev_result", "since_prev_min"]), check_exact=False, rtol=1e-9)
    # upside-down prices: every trade comes back on the other side with the same numbers
    df = series(3, flip=True)
    cf = zr.candidates(df)
    Xf = zf.features(df, cf)
    m = cand.assign(i=range(len(cand))).merge(cf.assign(j=range(len(cf)), side=-cf.side), on=["touch_ts", "side"], suffixes=("", "_f"))
    m = m[np.isclose(m.zone_near + m.zone_near_f, 2.2) & np.isclose(m.zone_far + m.zone_far_f, 2.2)]    # the very same zone (two zones can be touched in one minute)
    assert len(m) > 0.9 * len(cand), (len(m), len(cand))
    cols = ["zone_h_atr", "swing_depth_atr", "bos_beyond_atr", "eng_red_atr", "move15_in", "touch_depth", "day_pos"]
    np.testing.assert_allclose(X.loc[m.i, cols].values, Xf.loc[m.j, cols].values, rtol=1e-6, atol=1e-9, equal_nan=True)
    # all feature values are finite numbers or NaN (no infinities)
    assert not np.isinf(X.values).any()
    # sizes are positive where they must be
    assert (X.zone_h_atr.dropna() > 0).all() and (X.touch_depth.dropna() >= 0).all()
    # previous result only uses trades that had finished: the first trade of the pair has none
    assert X.prev_result.iloc[0] == 0 and X.since_prev_min.iloc[0] == 1440
    print("zone features: ok")


if __name__ == "__main__":
    main()
