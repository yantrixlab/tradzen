"""AI plan, phase 3 (first part): what was known at the moment of each zone-rule trade, as a row of numbers a model can learn from.
Only information up to the close of the touch minute is used (the trade enters at the next minute's open). Nothing here looks at the outcome.

All distances are turned so that SELL and BUY look the same: "up" always means toward the zone (a BUY is a SELL on upside-down prices).
Sizes are in units of the pair's 15-minute ATR (14, Wilder) at the last closed 15-minute candle, so pairs are comparable.

  python tools/zone_features.py <folders>        writes backend/data/ai/zone15_features.csv (same row order as zone15_candidates.csv)
"""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
import zone_rule as zr  # noqa: E402

OUT = Path(__file__).resolve().parent.parent / "data" / "ai"
TF = zr.TF
FEATURES = ["side", "pair", "zone_h_atr", "zone_age_bars", "swing_age_bars", "swing_to_bos_bars", "swing_depth_atr", "bos_beyond_atr",
            "eng_red_atr", "eng_green_atr", "n_swing_highs", "n_swing_lows", "move5_in", "move15_in", "move60_in", "move240_in",
            "straight15", "touch_depth", "touch_range_atr", "touch_open_vs_near", "vol_ratio", "day_pos", "hour_sin", "hour_cos", "weekday",
            "near_rollover", "prev_result", "since_prev_min"]
PAIRS = list(("EURUSD", "GBPUSD", "USDJPY", "AUDUSD", "USDCAD", "EURJPY", "GBPJPY", "EURGBP"))
ROLLOVER_HOURS = (21, 22)          # UTC: thin liquidity around the daily rollover


def _atr15(bars: pd.DataFrame) -> pd.Series:
    pc = bars.c.shift()
    tr = pd.concat([bars.h - bars.l, (bars.h - pc).abs(), (bars.l - pc).abs()], axis=1).max(axis=1)
    return tr.ewm(alpha=1 / 14, adjust=False, min_periods=14).mean()


def _last_at(ts: np.ndarray, x: int, slack: int = 120) -> int:
    """Index of the last 1-minute candle at or before x, or -1 if there is none within `slack` seconds (a data gap)."""
    i = int(np.searchsorted(ts, x, side="right")) - 1
    return i if i >= 0 and ts[i] >= x - slack else -1


def features(d1: pd.DataFrame, cand: pd.DataFrame) -> pd.DataFrame:
    """One row per candidate, same order and index as `cand`. d1 = the 1-minute candles (symbol, ts, o, h, l, c, v)."""
    cols = {k: np.full(len(cand), np.nan) for k in FEATURES}
    for sym, g1 in d1.groupby("symbol"):
        idx = np.nonzero(cand.symbol.values == sym)[0]
        if not len(idx):
            continue
        g1 = g1.sort_values("ts")
        mts, mo, mh, ml, mc = (g1[x].values for x in ("ts", "o", "h", "l", "c"))
        bars = zr.resample(g1, TF)
        bts = bars.ts.values
        atr = _atr15(bars).values
        pos = {int(t): i for i, t in enumerate(bts)}
        rng = pd.Series(mh - ml)
        vol30, vol1d = rng.rolling(30, min_periods=20).mean().values, rng.rolling(1440, min_periods=300).mean().values
        prev_touch, prev_res = [], []                                    # earlier trades of this pair, in touch order, for "result of the previous trade"
        for r in idx:
            c = cand.iloc[r]
            f = 1.0 if c.side < 0 else -1.0                                      # SELL: prices as they are; BUY: upside down
            touch = int(c.touch_ts)
            t = int(np.searchsorted(mts, touch))
            if t >= len(mts) or mts[t] != touch:
                continue
            a_i = int(np.searchsorted(bts, touch - TF, side="right")) - 1       # last 15-minute candle that had closed by the touch
            a = atr[a_i] if a_i >= 0 else np.nan
            if not a or a != a:
                continue
            near, far, level = f * c.zone_near, f * c.zone_far, f * c.level
            # zone: oriented so the zone sits above price (near = bottom edge, far = top edge)
            out = {"side": float(c.side), "pair": float(PAIRS.index(sym)) if sym in PAIRS else np.nan, "zone_h_atr": abs(far - near) / a,
                   "zone_age_bars": (touch - c.known_ts) / TF, "swing_age_bars": (touch - c.swing_ts) / TF, "swing_to_bos_bars": (c.bos_ts - c.swing_ts) / TF,
                   "n_swing_highs": float(c.n_swing_highs), "n_swing_lows": float(c.n_swing_lows)}
            sw, er, bs = pos.get(int(c.swing_ts)), pos.get(int(c.engulf_ts) + TF), pos.get(int(c.bos_ts))
            eg = pos.get(int(c.engulf_ts))
            top = lambda i: (bars.h.values[i] if f > 0 else -bars.l.values[i])      # oriented high of 15-minute candle i
            if sw is not None:
                out["swing_depth_atr"] = (top(sw) - level) / a
            if bs is not None:
                out["bos_beyond_atr"] = (level - f * bars.c.values[bs]) / a
            if er is not None:
                out["eng_red_atr"] = f * (bars.o.values[er] - bars.c.values[er]) / a
            if eg is not None:
                out["eng_green_atr"] = f * (bars.c.values[eg] - bars.o.values[eg]) / a
            # approach: how price travelled into the zone, up to the close of the touch minute
            now = f * mc[t]
            for m in (5, 15, 60, 240):
                j = _last_at(mts, touch + 60 - m * 60)
                if j >= 0:
                    out[f"move{m}_in"] = (now - f * mc[j]) / a
            j = _last_at(mts, touch + 60 - 15 * 60)
            if j >= 0 and t - j >= 5:
                steps = np.abs(np.diff(mc[j:t + 1])).sum()
                out["straight15"] = abs(mc[t] - mc[j]) / steps if steps > 0 else np.nan
            hi_t, lo_t = (mh[t], ml[t]) if f > 0 else (-ml[t], -mh[t])
            out["touch_depth"] = min(max((hi_t - near) / max(abs(far - near), 1e-12), 0.0), 3.0)
            out["touch_range_atr"] = (hi_t - lo_t) / a
            out["touch_open_vs_near"] = (f * mo[t] - near) / a
            if vol1d[t] > 0:
                out["vol_ratio"] = vol30[t] / vol1d[t]
            day0 = int(np.searchsorted(mts, touch // 86400 * 86400))
            day_hi, day_lo = mh[day0:t + 1].max(), ml[day0:t + 1].min()
            if day_hi > day_lo:
                out["day_pos"] = (mo[t] - day_lo) / (day_hi - day_lo) if f > 0 else (day_hi - mo[t]) / (day_hi - day_lo)
            hr = (touch % 86400) / 3600
            out["hour_sin"], out["hour_cos"] = np.sin(2 * np.pi * hr / 24), np.cos(2 * np.pi * hr / 24)
            out["weekday"] = float((touch // 86400 + 3) % 7)            # Monday = 0
            out["near_rollover"] = float(int(hr) in ROLLOVER_HOURS)
            # the previous trade of this pair that had finished (5-minute expiry + the entry minute) before this touch
            done = [k for k, tt in enumerate(prev_touch) if tt + 6 * 60 <= touch]
            out["prev_result"] = float(prev_res[done[-1]]) if done else 0.0
            out["since_prev_min"] = min((touch - prev_touch[done[-1]]) / 60, 1440.0) if done else 1440.0
            prev_touch.append(touch)
            prev_res.append({"win": 1, "loss": -1}.get(c.result, 0))          # NOTE: only used for LATER trades once this one has finished
            for k, v in out.items():
                cols[k][r] = v
    return pd.DataFrame(cols, index=cand.index)


if __name__ == "__main__":
    data, bad = zr.load_candles(*sys.argv[1:])
    cand = zr.candidates(data)
    X = features(data, cand)
    OUT.mkdir(parents=True, exist_ok=True)
    pd.concat([cand[["symbol", "touch_ts", "result", "move5"]], X.drop(columns=["side"]).assign(side=cand.side)], axis=1).to_csv(OUT / "zone15_features.csv", index=False)
    print(f"{len(X):,} rows, {len(FEATURES)} features; share missing per column:")
    print(X.isna().mean().round(3).to_string())
