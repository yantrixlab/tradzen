"""Trap Trading: the trader's own rule from their video, worked out candle by candle (nothing looks into the future).

THE IDEA - at a line, the chart often shows an OBVIOUS picture (a break, a retest, a push at the line, a big candle). Beginners take it. The trade here is the OTHER way,
on the next candle.

THE LINES - a zone where price turned: a high (low) with `swing` candles lower (higher) on each side that price then left by `away` ATR or more. The zone runs from the
turning candle's body to the end of its wick. A turn inside a line already there is that same line. A line is kept for `keep` candles; above price or below it, it is the same
line. Only a few lines stand at a time, as on the trader's own chart.

THE PICTURES, each read on the close of the signal candle (`why`):
  creep    a strong candle closed through a line, then a small candle of the other colour, still beyond it, offers the break a better price -> against the break.
  reclaim  a line broken in the last `reclaim` candles is taken straight back by a strong candle: it looks like the other side has won -> with the first break.
  tried    a line that had already turned price away is at last closed through by a strong candle -> against the break.
  retest   price comes back to a broken line and holds on the far side with a candle of the break's colour -> against the break.
  push     a line that turned price away is pushed at again, by a candle of the push's colour that has not closed through: it looks about to break -> away from the line.
(`retest` speaks once for each break, `push` once for each time the line has turned price away.)
  big      a big candle at a line that does not close through it -> against the candle.
When two pictures on one candle point different ways there is no trade.

MEASURED (135,000 stored one-minute OTC candles): these pictures win about as often as any candle does, near 50 in 100. It is a paper strategy for watching, not a proven edge."""
from __future__ import annotations

from types import SimpleNamespace

import numpy as np
import pandas as pd

from . import indicators as ind

FIELDS = ["call", "put", "res", "sup"]
DEFAULTS = {"swing": 8, "away": 3.0, "keep": 120, "atr_n": 14, "brk_atr": 0.05, "strong": 0.8, "big": 1.2, "small": 0.6, "tol": 0.15,
            "reclaim": 3, "retest": 15, "gap": 2}
PICTURES = ("creep", "reclaim", "tried", "retest", "push", "big")

WHY = {
    "creep": "A strong candle broke the line and a small candle came back, offering the break a better price. The trap trade goes against the break.",
    "reclaim": "A broken line was taken straight back by a strong candle, so the other side looks like the winner. The trap trade goes with the first break.",
    "tried": "A line that had turned price away was finally broken by a strong candle. The trap trade goes against the break.",
    "retest": "Price came back to the broken line and held: the picture beginners buy (or sell). The trap trade goes against the break.",
    "push": "Price pushed again at a line that had turned it away and looks ready to break it. The trap trade goes away from the line.",
    "big": "A big candle at a line that did not close through it. The trap trade goes against that candle.",
}


def analyse(df: pd.DataFrame, **params) -> dict:
    """{"signals": [{"i", "dir", "why", "price"}], "lines": [...], "atr": array}. `dir` is +1 for CALL, -1 for PUT."""
    p = {**DEFAULTS, **params}
    o, h, l, c = (df[k].to_numpy(float) for k in ("open", "high", "low", "close"))
    n, k = len(c), int(p["swing"])
    spread = h - l
    atr = ind.atr(df["high"], df["low"], df["close"], int(p["atr_n"])).to_numpy(float)
    if n:
        atr = np.where(np.isnan(atr), np.cumsum(spread) / np.arange(1, n + 1), atr)
    lines: list[dict] = []          # {"lo", "hi", "born", "from" (the turning candle), "turned" [candles it turned price away on], "broke" (candle), "way"}
    done: list[dict] = []           # lines that have aged out, for the chart of an older candle
    signals: list[dict] = []
    res, sup = np.full(n, np.nan), np.full(n, np.nan)

    def draw(lo: float, hi: float, born: int, turn: int) -> None:
        if not any(z["lo"] <= hi and z["hi"] >= lo for z in lines):
            lines.append({"lo": lo, "hi": hi, "born": born, "from": turn, "turned": [], "broke": None, "way": 0, "retested": None, "pushed": None})

    for i in range(n):
        A = atr[i]
        j = i - k
        if j >= k and A > 0:
            if h[j] == h[j - k:i + 1].max() and h[j] - l[j + 1:i + 1].min() >= p["away"] * A:
                draw(float(max(o[j], c[j])), float(h[j]), i, j)
            if l[j] == l[j - k:i + 1].min() and h[j + 1:i + 1].max() - l[j] >= p["away"] * A:
                draw(float(l[j]), float(min(o[j], c[j])), i, j)
        while lines and i - lines[0]["born"] > p["keep"]:
            done.append(lines.pop(0))
        if i == 0 or not A > 0:
            continue
        body = c[i] - o[i]
        strong, big = abs(body) >= p["strong"] * A, abs(body) >= p["big"] * A
        found: dict[str, dict[int, float]] = {}                  # picture -> the trap side(s) it gives -> the line's price

        def see(why: str, way: int, price: float) -> None:
            found.setdefault(why, {})[way] = price

        for z in lines:
            lo, hi = z["lo"], z["hi"]
            if z["born"] >= i:
                continue
            broke, way = z["broke"], z["way"]
            edge = hi if way > 0 else lo
            # a strong candle that closed through on the candle before, and a small one of the other colour now, still beyond
            if broke == i - 1 and body * way < 0 and abs(body) < p["small"] * abs(c[i - 1] - o[i - 1]) and abs(c[i - 1] - o[i - 1]) >= p["strong"] * atr[i - 1] and (c[i] - edge) * way > 0:
                see("creep", -way, edge)
            up = c[i - 1] <= hi and c[i] > hi + p["brk_atr"] * A and body > 0
            down = c[i - 1] >= lo and c[i] < lo - p["brk_atr"] * A and body < 0
            if up or down:
                d = 1 if up else -1
                if strong:
                    if broke is not None and way != d and i - broke <= p["reclaim"]:
                        see("reclaim", -d, hi if up else lo)
                    elif z["turned"] and i - z["turned"][-1] >= p["gap"]:
                        see("tried", -d, hi if up else lo)
                z["broke"], z["way"] = i, d
                continue
            if broke is not None and z["retested"] != broke and 2 <= i - broke <= p["retest"] and body * way > 0:
                if way > 0 and l[i] <= hi + p["tol"] * A and c[i] > hi:
                    see("retest", -1, hi)
                    z["retested"] = broke
                if way < 0 and h[i] >= lo - p["tol"] * A and c[i] < lo:
                    see("retest", 1, lo)
                    z["retested"] = broke
            below, above = c[i - 1] < lo and c[i] < lo, c[i - 1] > hi and c[i] > hi       # price stayed on one side of the line
            tried = bool(z["turned"]) and i - z["turned"][-1] >= p["gap"]
            fresh = tried and z["pushed"] != z["turned"][-1]
            if fresh and below and body > 0 and h[i] >= lo - p["tol"] * A:
                see("push", -1, lo)
                z["pushed"] = z["turned"][-1]
            if fresh and above and body < 0 and l[i] <= hi + p["tol"] * A:
                see("push", 1, hi)
                z["pushed"] = z["turned"][-1]
            if big and h[i] >= lo and l[i] <= hi and not (body > 0 and c[i] > hi) and not (body < 0 and c[i] < lo):
                see("big", -1 if body > 0 else 1, lo if body > 0 else hi)
            if (below and h[i] >= lo) or (above and l[i] <= hi):
                if not z["turned"] or i - z["turned"][-1] > 1:            # candles side by side at the line are one visit
                    z["turned"].append(i)
        sides = {way for ways in found.values() for way in ways}
        if len(sides) == 1:
            way = sides.pop()
            why = next(w for w in PICTURES if w in found)
            signals.append({"i": i, "dir": way, "why": why, "price": found[why][way]})
        over = [z["lo"] for z in lines if z["lo"] > c[i]]
        under = [z["hi"] for z in lines if z["hi"] < c[i]]
        res[i], sup[i] = (min(over) if over else np.nan), (max(under) if under else np.nan)
    return {"signals": signals, "lines": done + lines, "atr": atr, "res": res, "sup": sup}


def compute(df: pd.DataFrame, **params) -> SimpleNamespace:
    an = analyse(df, **params)
    call, put = np.zeros(len(df)), np.zeros(len(df))
    for s in an["signals"]:
        (call if s["dir"] > 0 else put)[s["i"]] = 1
    return SimpleNamespace(**{f: pd.Series(v, index=df.index) for f, v in (("call", call), ("put", put), ("res", an["res"]), ("sup", an["sup"]))})
