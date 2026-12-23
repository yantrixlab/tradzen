"""Structure-shift supply / demand zones: the trader's own drawing rule, worked out candle by candle (nothing looks into the future).

WHERE A ZONE IS DRAWN - only when the structure shifts, i.e. a candle CLOSES beyond the last swing high / low (`brk_atr` ATR beyond it):
  close above a swing high  -> DEMAND at the place the move started: the lowest low since that high formed ('origin'), and, if it is another candle,
                               the lowest low since the previous break the other way ('extreme': the bottom of the whole leg)
  close below a swing low   -> SUPPLY, mirrored
A zone runs from the origin candle's wick to the far end of the first candle of the new colour leaving it (between `min_zone_atr` and `max_zone_atr` ATR high).
So an OLD high or low becomes a zone only when a later break proves it, which may be long after it formed.
A SINGLE-CANDLE swing (below) that is broken draws one too, when it continues the structure: the higher low under a higher high ('single'), from the
pullback's low up to the high that was broken (supply: the lower high above a lower low).
A big candle in the middle of a move is NOT a zone: there is no swing there.

HOW IT IS TRADED - once per zone:
  price first has to LEAVE the zone (`leave_atr` ATR clear of it) and then come back to it
  CONFIRMATION = the first candle that touches the zone and closes in the zone's direction: demand - green or a hammer (CALL); supply - red or a shooting star (PUT).
                 The trade is the NEXT candle. Wrong-colour candles inside the zone just wait.
  the zone is finished by: its confirmation ('used'), a close beyond its far edge ('broken'), price leaving again without a confirmation ('missed'), or `max_age` candles ('expired')
There is deliberately NO trend filter: a demand zone is bought and a supply zone sold in an up-trend and in a down-trend alike, as the trader marks them.

SWINGS, two sizes:
  major   a candle whose high / low is the extreme of the `swing` candles on each side (known `swing` candles later)
  single  where the candle colour turns, even for one candle: the highest high of the run up to and including the first red candle (the lowest low, mirrored),
          known when that candle closes. A candle with a body under `turn_atr` ATR does not turn anything.

Fields (per candle): call / put = 1 on a confirmation candle; dz_lo, dz_hi (sz_lo, sz_hi) = the demand (supply) zone that candle confirmed, else NaN.
"""
from __future__ import annotations

from types import SimpleNamespace

import numpy as np
import pandas as pd

from . import indicators as ind

FIELDS = ["call", "put", "dz_lo", "dz_hi", "sz_lo", "sz_hi"]
DEFAULTS = {"swing": 3, "max_age": 200, "brk_atr": 0.05, "leave_atr": 0.4, "turn_atr": 0.15, "min_zone_atr": 0.8, "max_zone_atr": 2.5, "atr_n": 14}


def analyse(df: pd.DataFrame, swing: int = 3, max_age: int = 200, brk_atr: float = 0.05, leave_atr: float = 0.4,
            min_zone_atr: float = 0.8, max_zone_atr: float = 2.5, atr_n: int = 14, turn_atr: float = 0.15) -> dict:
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

    def add(kind: str, base: int, born: int, why: str, level: float | None = None) -> None:
        if (kind, base) in seen:
            return
        if kind == "supply":
            top = h[base]
            first = next((j for j in range(base, min(base + 4, born + 1)) if c[j] < o[j]), base)
            bot = min(l[base], l[first]) if level is None else min(l[base], level)
            bot = max(min(bot, top - min_zone_atr * a[born]), top - max_zone_atr * a[born])
        else:
            bot = l[base]
            first = next((j for j in range(base, min(base + 4, born + 1)) if c[j] > o[j]), base)
            top = max(h[base], h[first]) if level is None else max(h[base], level)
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

    found: dict[tuple[str, int], dict] = {}          # (kind, candle) -> the swing there, whichever way it was seen first

    def note(i: int, kind: str, single: bool) -> None:
        s = found.get((kind, i))
        if s is not None:
            s["single"] = s["single"] and single             # seen as a major swing as well: it counts as one
            return
        s = found[(kind, i)] = {"i": i, "kind": kind, "price": float(h[i] if kind == "high" else l[i]), "single": single}
        swings.append(s)
        (open_highs if kind == "high" else open_lows).append(s)

    way, run = 0, 0                                  # the colour of the running leg (+1 up, -1 down) and the candle it started on
    for i in range(n):
        j = i - k                                              # the candle that has just become confirmable as a swing
        if j >= k:
            if h[j] > h[j - k:j].max() and h[j] >= h[j + 1:i + 1].max():
                note(j, "high", False)
            if l[j] < l[j - k:j].min() and l[j] <= l[j + 1:i + 1].min():
                note(j, "low", False)
        turn = (1 if c[i] > o[i] else -1) if body[i] > 0 and body[i] >= turn_atr * a[i] else 0
        if turn and turn != way:                               # the colour turned: the leg before it has made its swing
            if way > 0:
                note(run + int(np.argmax(h[run:i + 1])), "high", True)
            elif way < 0:
                note(run + int(np.argmin(l[run:i + 1])), "low", True)
            way, run = turn, i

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
            latest = max(hit, key=lambda s: s["i"])
            breaks.append({"i": i, "from": latest["i"], "price": latest["price"], "dir": 1 if side == "demand" else -1})
            pick = (lambda lo_i: lo_i + int(np.argmin(l[lo_i:i + 1]))) if side == "demand" else (lambda lo_i: lo_i + int(np.argmax(h[lo_i:i + 1])))
            major = [s for s in hit if not s["single"]]
            if major:
                origin = pick(max(s["i"] for s in major))
                add(side, origin, i, "origin")
                other = "supply" if side == "demand" else "demand"
                start = max(last_origin[other], i - max_age, 0)
                add(side, pick(start), i, "extreme")
                last_origin[side] = origin
            single = [s for s in hit if s["single"]]
            if single:
                level = max(single, key=lambda s: s["i"])
                origin = pick(level["i"])
                kind = "low" if side == "demand" else "high"
                before = max((s for s in swings if s["kind"] == kind and s["i"] < level["i"]), key=lambda s: s["i"], default=None)
                # only where the structure carries on: a higher low under the new high, a lower high above the new low
                if before is not None and (l[origin] > before["price"] if side == "demand" else h[origin] < before["price"]):
                    add(side, origin, i, "single", level["price"])
    swings.sort(key=lambda s: s["i"])
    return {"zones": zones, "swings": swings, "breaks": breaks, "atr": a}


def near_zone(df: pd.DataFrame, within: float = 1.0) -> bool:
    """Is price at a zone on the last candle: a live zone it had left and is now back at (or within `within` ATR of), so a confirmation could come soon?"""
    if len(df) < 2:
        return False
    an = analyse(df)
    close, atr = float(df["close"].iloc[-1]), float(an["atr"][-1])
    for z in an["zones"]:
        if z["end"] is not None or not z["left"]:
            continue
        lo, hi = (z["lo"], z["hi"] + within * atr) if z["kind"] == "demand" else (z["lo"] - within * atr, z["hi"])
        if lo <= close <= hi:
            return True
    return False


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
