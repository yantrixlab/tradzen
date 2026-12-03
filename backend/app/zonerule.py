"""The supply / demand zone rule as a list of candidate trades. The ONE copy of the rule: tools/zone_rule.py (the batch study) and app/zonepaper.py (the live paper test) both use it,
so what was measured on history and what the paper test runs are the same code (tests/test_zonepaper.py checks that live and batch give identical trades).

THE RULE (the looser version, the one that held on unseen history; the strict version is the same code with n=3)
  chart          15-minute candles built from 1-minute candles (a bucket needs at least 12 of its 15 minutes)
  swing          a candle higher (lower) than the k=2 candles on each side; it is only known 2 candles later - no hindsight
  zone (SELL)    a bearish engulfing at a swing high (the red candle is the one before the swing, the swing itself, or one of the 2 after):
                 the zone runs from the engulfed green candle's open up to the top of the pattern (its highs and the swing high)
  valid          a later candle CLOSES below the previous swing low (n=3 also needs 3 lower highs and 3 lower lows first)
  dead           a candle closes above the zone top before that
  trade          the first 1-minute touch of the zone after the zone is known; wait for that minute to close, ENTER at the next minute's open, 5-minute expiry
  BUY            the same code on price turned upside down
A zone waits at most 200 candles; zones never carry over a data gap.
Every candidate is returned with what was known, so a model can learn from it later. `outcome` columns use only prices after entry.
Pure numpy / pandas; reads nothing from disk.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

TF = 900
K, N_LOOSE, N_STRICT = 2, 0, 3
MAX_WAIT = 200           # structure candles a zone may wait for its first touch
EXPIRY_MIN = 5


def resample(g1: pd.DataFrame, tf: int) -> pd.DataFrame:
    if tf == 60:
        return g1[["ts", "o", "h", "l", "c"]].reset_index(drop=True)
    d = g1.assign(b=g1.ts // tf * tf)
    x = d.groupby("b").agg(o=("o", "first"), h=("h", "max"), l=("l", "min"), c=("c", "last"), n=("c", "size")).reset_index()
    return x[x.n >= tf // 60 * 0.8].rename(columns={"b": "ts"}).drop(columns="n").reset_index(drop=True)


# ----------------------------------------------------------------------------------------------- zones (bar by bar, no look-ahead)
def zones(o, h, l, c, k, n, engulf, tol):
    """Yield every valid SUPPLY zone in one unbroken stretch of candles (demand = the same on negated prices). Unchanged from the version that was measured."""
    piv = []                                    # alternating swings: [index, price, kind]
    pending = []
    done = set()
    for i in range(2 * k, len(c)):
        p = i - k
        new_high = None
        for kind, arr, better in (("H", h, np.greater), ("L", l, np.less)):
            left, right = arr[p - k:p], arr[p + 1:i + 1]
            if not (better(arr[p], left).all() and not better(right, arr[p]).any()):
                continue
            if piv and piv[-1][2] == kind:
                if not better(arr[p], piv[-1][1]):
                    continue
                piv[-1] = [p, arr[p], kind]
            else:
                piv.append([p, arr[p], kind])
            if kind == "H":
                new_high = len(piv) - 1
        if new_high is not None and new_high >= 1:
            highs = [x for x in piv[:new_high + 1] if x[2] == "H"]
            lows = [x for x in piv[:new_high] if x[2] == "L"]
            ok = len(highs) >= n + 1 and len(lows) >= max(n, 1)
            if ok and n:
                hv = [x[1] for x in highs[-(n + 1):]]
                lv = [x[1] for x in lows[-n:]]
                ok = all(a > b for a, b in zip(hv, hv[1:])) and all(a > b for a, b in zip(lv, lv[1:]))
            if ok:
                hp = highs[-1][0]
                zone = None
                for j in range(max(hp - 1, 1), min(hp + 3, i + 1)):
                    if engulf:
                        hit = c[j - 1] > o[j - 1] and c[j] < o[j] and o[j] >= c[j - 1] - tol and c[j] <= o[j - 1]
                        if hit:
                            zone = (o[j - 1], max(h[j - 1], h[j], h[hp]), j - 1)
                            break
                    elif j <= hp and c[j] > o[j]:
                        zone = (o[j], h[hp], j)
                if zone:
                    pending.append(dict(high=hp, low=lows[-1][0], level=lows[-1][1], bottom=zone[0], top=zone[1], z0=zone[2],
                                        n_highs=len(highs), n_lows=len(lows)))
        keep = []
        for z in pending:
            if z["high"] in done:
                continue
            start = max(z["high"] + 1, z["z0"] + 2)
            if "bos" not in z:
                for j in range(start, i + 1):
                    if c[j] > z["top"]:
                        z["dead"] = True
                        break
                    if c[j] < z["level"]:
                        z["bos"] = j
                        break
            if z.get("dead"):
                continue
            if "bos" in z:
                done.add(z["high"])
                if z["bos"] < i and h[z["bos"] + 1:i + 1].max() >= z["bottom"]:
                    continue                         # touched again before we could know the zone existed
                z["known"] = i
                yield z
                continue
            if i - z["high"] <= MAX_WAIT:
                keep.append(z)
        pending = keep


def first_touch(z, s_ts, tf, m):
    """The first 1-minute candle after the zone is known whose high reaches the zone's near edge. m = (ts, o, h, l, c) arrays of this pair (prices already turned for BUY)."""
    ts, o, h, l, c = m
    start = np.searchsorted(ts, s_ts[z["known"]] + tf)
    end = np.searchsorted(ts, s_ts[z["known"]] + MAX_WAIT * tf)
    hits = np.nonzero(h[start:end] >= z["bottom"])[0]
    if not len(hits):
        return None
    t = start + hits[0]
    if t == 0 or ts[t] - ts[start] > (t - start) * 60 + 600:
        return None                                  # data gap while waiting
    return int(t)


# ----------------------------------------------------------------------------------------------- candidates
def candidates(d1: pd.DataFrame, tf: int = TF, k: int = K, n: int = N_LOOSE, engulf: bool = True, pending: bool = False) -> pd.DataFrame:
    """One row per candidate trade. side: -1 SELL (supply), +1 BUY (demand). Timestamps are UTC seconds; prices are real prices.
    Known at decision time: touch_ts and every zone_* / swing_* / bos_* column. Outcome (after entry only): entry, exit5, move5, result.
    pending=True (live use): a trade whose entry candle exists but whose 5-minute exit candle does not yet is returned with result 'pending' (and its entry price)
    instead of 'nodata'; everything else is identical to the batch study."""
    rows = []
    for sym, g1 in d1.groupby("symbol"):
        pip = 0.01 if sym.endswith("JPY") else 0.0001
        bars = resample(g1, tf)
        base = tuple(g1[x].values for x in ("ts", "o", "h", "l", "c"))
        seg = (bars.ts.diff() > 5 * tf).cumsum()
        for _, s in bars.groupby(seg):
            if len(s) < 40:
                continue
            ts, o, h, l, c = (s[x].values for x in ("ts", "o", "h", "l", "c"))
            for side in (-1, 1):
                if side < 0:
                    so, sh, sl, sc, m = o, h, l, c, base
                else:
                    so, sh, sl, sc = -o, -l, -h, -c
                    m = (base[0], -base[1], -base[3], -base[2], -base[4])
                for z in zones(so, sh, sl, sc, k, n, engulf, 0.2 * pip):
                    t = first_touch(z, ts, tf, m)
                    if t is None:
                        continue
                    mts, mo, mh, ml, mc = base
                    entry_i, exit_i = t + 1, t + EXPIRY_MIN
                    ok = exit_i < len(mts) and mts[exit_i] - mts[t] == EXPIRY_MIN * 60
                    wait = bool(pending and not ok and exit_i >= len(mts) and entry_i < len(mts) and mts[entry_i] - mts[t] == 60)
                    have_entry = ok or wait
                    move = (mc[exit_i] - mo[entry_i]) * side if ok else np.nan
                    rows.append(dict(
                        symbol=sym, side=side, touch_ts=int(mts[t]), entry_ts=int(mts[entry_i]) if have_entry else np.nan,
                        known_ts=int(ts[z["known"]] + tf),                      # when the zone became known: the close of that 15-minute candle
                        swing_ts=int(ts[z["high"]]), engulf_ts=int(ts[z["z0"]]), bos_ts=int(ts[z["bos"]]), prev_swing_ts=int(ts[z["low"]]),
                        zone_near=abs(z["bottom"]), zone_far=abs(z["top"]), level=abs(z["level"]), touch_open=float(mo[t]),
                        entry=float(mo[entry_i]) if have_entry else np.nan, exit5=float(mc[exit_i]) if ok else np.nan, move5=float(move) if ok else np.nan,
                        result=("pending" if wait else "nodata" if not ok else "win" if move > 1e-9 else "loss" if move < -1e-9 else "flat"),
                        n_swing_highs=z["n_highs"], n_swing_lows=z["n_lows"]))
    out = pd.DataFrame(rows)
    return out.sort_values(["touch_ts", "symbol", "side"]).reset_index(drop=True) if len(out) else out


def win_rate(x: pd.DataFrame) -> tuple[int, int, float]:
    """(wins, decided trades, win rate). A flat result is a refund and, like a gap in the data, is not counted."""
    w, ls = int((x.result == "win").sum()), int((x.result == "loss").sum())
    return w, w + ls, (w / (w + ls) if w + ls else float("nan"))
