"""Structure-shift supply / demand zones: the trader's own drawing rule, worked out candle by candle (nothing looks into the future).

WHERE A ZONE IS DRAWN - only when the structure shifts, i.e. a candle CLOSES beyond the last swing high / low (`brk_atr` ATR beyond it):
  close above a swing high  -> DEMAND at the place the move started: the lowest low since that high formed ('origin'), and, if it is another candle,
                               the lowest low since the previous break the other way ('extreme': the bottom of the whole leg)
  close below a swing low   -> SUPPLY, mirrored
  a big candle in that move (body >= `impulse_atr` ATR, the trade's colour) leaves a zone too ('impulse': its own high to low)
A zone runs from the origin candle's wick to the far end of the first candle of the new colour leaving it (between `min_zone_atr` and `max_zone_atr` ATR high).
So an OLD high or low becomes a zone only when a later break proves it, which may be long after it formed.

HOW IT IS TRADED - once per zone:
  price first has to LEAVE the zone (`leave_atr` ATR clear of it) and then come back to it
  CONFIRMATION = the first candle that touches the zone and closes in the zone's direction: demand - green or a hammer (CALL); supply - red or a shooting star (PUT).
                 The trade is the NEXT candle. Wrong-colour candles inside the zone just wait.
  the zone is finished by: its confirmation ('used'), a close beyond its far edge ('broken'), price leaving again without a confirmation ('missed'), or `max_age` candles ('expired')
There is deliberately NO trend filter: a demand zone is bought and a supply zone sold in an up-trend and in a down-trend alike, as the trader marks them.

SWING = a candle whose high / low is the extreme of the `swing` candles on each side (known `swing` candles later).

Fields (per candle): call / put = 1 on a confirmation candle; dz_lo, dz_hi (sz_lo, sz_hi) = the demand (supply) zone that candle confirmed, else NaN.
"""
from __future__ import annotations

from types import SimpleNamespace

import numpy as np
import pandas as pd

from . import indicators as ind

FIELDS = ["call", "put", "dz_lo", "dz_hi", "sz_lo", "sz_hi"]
DEFAULTS = {"swing": 3, "max_age": 200, "brk_atr": 0.05, "leave_atr": 0.4, "impulse_atr": 1.2, "min_zone_atr": 0.8, "max_zone_atr": 2.5, "atr_n": 14}


def analyse(df: pd.DataFrame, swing: int = 3, max_age: int = 200, brk_atr: float = 0.05, leave_atr: float = 0.4,
            impulse_atr: float = 1.2, min_zone_atr: float = 0.8, max_zone_atr: float = 2.5, atr_n: int = 14) -> dict:
    """Everything the rule sees on `df`: {"zones": [...], "swings": [...], "breaks": [...], "atr": array}. Candle positions are row numbers."""
    o, h, l, c = (df[k].to_numpy(float) for k in ("open", "high", "low", "close"))
    n, k, max_age = len(c), max(1, int(swing)), int(max_age)
    a = ind.atr(df["high"], df["low"], df["close"], int(atr_n)).to_numpy(float)
    mean_range = np.cumsum(h - l) / np.arange(1, n + 1) if n else h
    a = np.where(np.isnan(a), mean_range, a)
    a = np.where(a > 0, a, 1e-12)
    rng = np.maximum(h - l, 1e-12)
    body = np.abs(c - o)
    up_wick, dn_wick = h - np.maximum(o, c), np.minimum(o, c) - l
    hammer = (dn_wick >= 2 * body) & (up_wick <= 0.25 * rng) & (body > 0)
    star = (up_wick >= 2 * body) & (dn_wick <= 0.25 * rng) & (body > 0)

    zones: list[dict] = []
    live: list[dict] = []
    swings: list[dict] = []
    breaks: list[dict] = []
    open_highs: list[dict] = []          # confirmed swing highs no close has passed yet
    open_lows: list[dict] = []
    seen: set[tuple[str, int]] = set()   # a candle is the base of at most one zone of a kind
    last_origin = {"demand": 0, "supply": 0}

    def add(kind: str, base: int, born: int, why: str) -> None:
        if (kind, base) in seen:
            return
        if kind == "supply":
            top = h[base]
            first = next((j for j in range(base, min(base + 4, born + 1)) if c[j] < o[j]), base)
            bot = l[base] if why == "impulse" else min(l[base], l[first])
            bot = max(min(bot, top - min_zone_atr * a[born]), top - max_zone_atr * a[born])
        else:
            bot = l[base]
            first = next((j for j in range(base, min(base + 4, born + 1)) if c[j] > o[j]), base)
            top = h[base] if why == "impulse" else max(h[base], h[first])
            top = min(max(top, bot + min_zone_atr * a[born]), bot + max_zone_atr * a[born])
        if top <= bot:
            return
        for z in live:                                        # the same place already marked: keep the older zone
            if z["kind"] == kind and min(top, z["hi"]) - max(bot, z["lo"]) > 0.7 * min(top - bot, z["hi"] - z["lo"]):
                return
        seen.add((kind, base))
        after = slice(base + 1, born + 1)
        gone = l[after] > top + leave_atr * a[born] if kind == "demand" else h[after] < bot - leave_atr * a[born]
        z = {"kind": kind, "lo": float(bot), "hi": float(top), "base": int(base), "born": int(born), "from": why,
             "left": bool(gone.any()), "visit": False, "end": None, "why": None, "confirm": None}
        zones.append(z)
        live.append(z)

    def finish(z: dict, i: int, why: str) -> None:
        z["end"], z["why"] = i, why

    for i in range(n):
        j = i - k                                              # the candle that has just become confirmable as a swing
        if j >= k:
            if h[j] > h[j - k:j].max() and h[j] >= h[j + 1:i + 1].max():
                s = {"i": j, "kind": "high", "price": float(h[j])}
                swings.append(s)
                open_highs.append(s)
            if l[j] < l[j - k:j].min() and l[j] <= l[j + 1:i + 1].min():
                s = {"i": j, "kind": "low", "price": float(l[j])}
                swings.append(s)
                open_lows.append(s)

        for z in live:                                         # 1) what this candle does to the zones already on the chart
            if z["born"] >= i:
                continue
            dem = z["kind"] == "demand"
            beyond = c[i] < z["lo"] - brk_atr * a[i] if dem else c[i] > z["hi"] + brk_atr * a[i]
            clear = l[i] > z["hi"] + leave_atr * a[i] if dem else h[i] < z["lo"] - leave_atr * a[i]
            touch = l[i] <= z["hi"] if dem else h[i] >= z["lo"]
            if i - z["base"] > max_age:
                finish(z, i, "expired")
            elif beyond:
                finish(z, i, "broken")
            elif not z["left"]:
                z["left"] = bool(clear)
            elif touch:
                z["visit"] = True
                ok = (c[i] > o[i] or hammer[i]) and c[i] >= z["lo"] if dem else (c[i] < o[i] or star[i]) and c[i] <= z["hi"]
                if ok:
                    z["confirm"] = i
                    finish(z, i, "used")
            elif z["visit"] and clear:
                finish(z, i, "missed")
        live = [z for z in live if z["end"] is None]

        for side in ("demand", "supply"):                     # 2) does this candle shift the structure?
            pool = open_highs if side == "demand" else open_lows
            pool[:] = [s for s in pool if i - s["i"] <= max_age]
            hit = [s for s in pool if (c[i] > s["price"] + brk_atr * a[i] if side == "demand" else c[i] < s["price"] - brk_atr * a[i])]
            if not hit:
                continue
            for s in hit:
                pool.remove(s)
            level = max(hit, key=lambda s: s["i"])
            breaks.append({"i": i, "from": level["i"], "price": level["price"], "dir": 1 if side == "demand" else -1})
            pick = (lambda lo_i: lo_i + int(np.argmin(l[lo_i:i + 1]))) if side == "demand" else (lambda lo_i: lo_i + int(np.argmax(h[lo_i:i + 1])))
            origin = pick(level["i"])
            add(side, origin, i, "origin")
            other = "supply" if side == "demand" else "demand"
            start = max(last_origin[other], i - max_age, 0)
            add(side, pick(start), i, "extreme")
            for j in range(origin, i + 1):
                if (c[j] > o[j] if side == "demand" else c[j] < o[j]) and body[j] >= impulse_atr * a[j]:
                    add(side, j, i, "impulse")
            last_origin[side] = origin
    return {"zones": zones, "swings": swings, "breaks": breaks, "atr": a}


def compute(df: pd.DataFrame, **params) -> SimpleNamespace:
    an = analyse(df, **params)
    n = len(df)
    out = {f: np.zeros(n) if f in ("call", "put") else np.full(n, np.nan) for f in FIELDS}
    for z in an["zones"]:
        i = z["confirm"]
        if i is None:
            continue
        side, p = ("call", "dz") if z["kind"] == "demand" else ("put", "sz")
        out[side][i] = 1
        out[p + "_lo"][i], out[p + "_hi"][i] = z["lo"], z["hi"]
    return SimpleNamespace(**{f: pd.Series(v, df.index) for f, v in out.items()})
