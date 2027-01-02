"""Trap Trading: the trader's own rule from their video, worked out candle by candle (nothing looks into the future).

THE IDEA - at a line, the chart often shows an OBVIOUS picture (a break, a retest, a push at the line, a big candle). Beginners take it. The trade here is the OTHER way,
on the next candle.

THE LINES - a zone where price turned: a high (low) with `swing` candles lower (higher) on each side that price then left by `away` ATR or more. The zone runs from the
turning candle's body to the end of its wick. A turn inside a line already there is that same line. A line is kept for `keep` candles; above price or below it, it is the same
line. Only a few lines stand at a time, as on the trader's own chart.

THE PICTURES (the trader's three videos), each read on the close of the signal candle (`why`):
  creep    a strong candle closed through a line, then a small candle of the other colour, still beyond it, offers the break a better price -> against the break.
  reclaim  a line broken in the last `reclaim` candles is taken straight back by a strong candle: it looks like the other side has won -> with the first break.
  tried    a line that had already turned price away is at last closed through by a strong candle -> against the break.
  retest   price comes back to a broken line and holds on the far side with a candle of the break's colour -> against the break.
  push     a line that turned price away is pushed at again, by a candle of the push's colour that has not closed through: it looks about to break -> away from the line.
(`retest` speaks once for each break, `push` once for each time the line has turned price away.)
  big      a big candle at a line that does not close through it -> against the candle.
  reject   a candle throws price back off a line with a long wick: the line looks like it holds -> through the line.
  doji     a candle with hardly a body sits on a line: its wick looks like it will be filled -> through the line.
  short    a strong candle heads for a line and a small one turns back before touching it: the turn looks early -> on to the line.
  turnback after a fall (climb) of some length a hammer or an engulfing candle offers the reversal -> with the fall (climb). Needs no line.
When two pictures on one candle point different ways there is no trade.

THE MARKET'S STRUCTURE comes first (`structure`; the trend is read the way shiftzones.py reads it). While it is up no PUT is given, while it is down no CALL, whatever the picture
says. And two set-ups trade WITH it:
  bounce    a line throws price back with a long wick, the way the market is going -> with the rejection. (It takes the place of `reject`, which traded through the line.)
  follow    the pull-back of one to three candles is answered by an engulfing candle, or by one with a long wick against the pull-back -> with the trend.
A STRONG PUSH decides the side (`surge`): a trade that would go against price having run `surge_atr` average candles from the newest `surge_n` candles' low (high) is turned
round and taken WITH the push, whatever the picture or the structure says: selling at a line that price is racing into is what the beginner does. It makes no set-up of its own: only one the
strategy saw is turned (one the one-way rule below would have dropped included). Thrown about both ways that far, there is no trade. (The trader's rule; on the stored candles the turned trades win as often as the rest.)
A WEAK BOUNCE gives the level away (`weak`): price falls back to a swing low after a bounce (of `weak_room` average candles or more) that stopped below the high before the
fall, so buyers wait there and the sellers take them: a CALL within `weak_reach` average candles above that low, on a down candle, is turned into a PUT. Upside down for a
PUT at a swing high after a weak dip. A strong push still decides first. (The trader's rule; on the stored candles the turned trades win 53.4 in 100, about 1 signal in 30. That is a lean, not a proven edge.)
Nor is there a trade AGAINST A ONE-WAY RUN (indicators.one_way): while price is falling hard no CALL, while it
is climbing hard no PUT, whatever the picture. And none at all on a MESSY chart (long wicks or gaps on candle after candle): the trader changes the chart there.

MEASURED (135,000 stored one-minute OTC candles): 50.1 wins in 100 over 26,296 signals, about as often as any candle does. Neither the structure rules (50.2 over 20,843 before
them) nor the push rule, the weak-bounce rule nor the "stay out" rules change that in any way that counts. It is a paper strategy for watching, not a proven edge."""
from __future__ import annotations

from types import SimpleNamespace

import numpy as np
import pandas as pd

from . import indicators as ind
from . import shiftzones

FIELDS = ["call", "put", "res", "sup"]
DEFAULTS = {"swing": 8, "away": 3.0, "keep": 120, "atr_n": 14, "brk_atr": 0.05, "strong": 0.8, "big": 1.2, "small": 0.6, "tol": 0.15,
            "reclaim": 3, "retest": 15, "gap": 2, "oneway_n": 10, "oneway_atr": 3.0, "oneway_er": 0.45,
            "wick": 0.5, "doji": 0.15, "near": 1.0, "trend_n": 20, "trend_atr": 3.0, "messy_wick": 0.65, "messy_gap": 0.3,
            "structure": 1, "bounce": 1, "follow": 1, "pull": 3, "answer_body": 0.6, "answer_wick": 0.45, "surge_n": 12, "surge_atr": 2.0,
            "weak": 1, "weak_span": 3, "weak_before": 60, "weak_room": 2.0, "weak_reach": 2.0}
PICTURES = ("weak", "surge", "bounce", "follow", "creep", "reclaim", "tried", "retest", "reject", "doji", "short", "push", "big", "turnback")

WHY = {
    "weak": "Price came back to a level after a weak bounce off it: buyers (sellers) are waiting there and the other side is the stronger. The trade goes through the level.",
    "surge": "Price is pushing hard one way, into the other side of the set-up. The trade goes with the push, not against it.",
    "bounce": "A line threw price back with a long wick, the way the market is already going. The trade follows the rejection.",
    "follow": "The pull-back was answered by a strong candle the trend's way. The trade continues the trend.",
    "creep": "A strong candle broke the line and a small candle came back, offering the break a better price. The trap trade goes against the break.",
    "reclaim": "A broken line was taken straight back by a strong candle, so the other side looks like the winner. The trap trade goes with the first break.",
    "tried": "A line that had turned price away was finally broken by a strong candle. The trap trade goes against the break.",
    "retest": "Price came back to the broken line and held: the picture beginners buy (or sell). The trap trade goes against the break.",
    "push": "Price pushed again at a line that had turned it away and looks ready to break it. The trap trade goes away from the line.",
    "big": "A big candle at a line that did not close through it. The trap trade goes against that candle.",
    "reject": "A long wick threw price back off the line, so the line looks like it holds. The trap trade goes through the line.",
    "doji": "A candle with hardly a body sat on the line, as if its wick will be filled. The trap trade goes through the line.",
    "short": "A small candle turned back just before price reached the line. The trap trade goes on to the line.",
    "turnback": "After a long move a hammer or an engulfing candle offered the reversal. The trap trade goes with the move.",
}


def analyse(df: pd.DataFrame, **params) -> dict:
    """{"signals": [{"i", "dir", "why", "price"}], "lines": [...], "atr": array, "oneway": array, "trend": array, "surge": array}. `dir` is +1 for CALL, -1 for PUT."""
    p = {**DEFAULTS, **params}
    o, h, l, c = (df[k].to_numpy(float) for k in ("open", "high", "low", "close"))
    n, k = len(c), int(p["swing"])
    spread = h - l
    atr = ind.atr(df["high"], df["low"], df["close"], int(p["atr_n"])).to_numpy(float)
    if n:
        atr = np.where(np.isnan(atr), np.cumsum(spread) / np.arange(1, n + 1), atr)
    share = np.where(spread > 0, 1 - np.abs(c - o) / np.where(spread > 0, spread, 1), 1.0)      # how much of each candle is wick
    gaps = np.r_[0.0, np.abs(o[1:] - c[:-1])] if n else np.zeros(0)
    lines: list[dict] = []          # {"lo", "hi", "born", "from" (the turning candle), "turned" [candles it turned price away on], "broke" (candle), "way"}
    done: list[dict] = []           # lines that have aged out, for the chart of an older candle
    signals: list[dict] = []
    res, sup = np.full(n, np.nan), np.full(n, np.nan)
    oneway = ind.one_way(c, atr, p["oneway_n"], p["oneway_atr"], p["oneway_er"])
    trend = shiftzones._ways(df, shiftzones.DEFAULTS) if p["structure"] and n else np.zeros(n, dtype=int)

    surge = np.zeros(n, dtype=int)                              # +1: price is pushing hard up, -1: hard down

    def draw(lo: float, hi: float, born: int, turn: int) -> None:
        if not any(z["lo"] <= hi and z["hi"] >= lo for z in lines):
            lines.append({"lo": lo, "hi": hi, "born": born, "from": turn, "turned": [], "broke": None, "way": 0, "retested": None, "pushed": None})

    span = int(p["weak_span"])
    last_low = last_high = None                                 # the newest small swings: a swing is known `span` candles after it
    for i in range(n):
        A = atr[i]
        s = i - span
        if s >= span:
            if l[s] <= l[s - span:i + 1].min():
                last_low = s
            if h[s] >= h[s - span:i + 1].max():
                last_high = s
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

        rng, lower, upper = spread[i], min(o[i], c[i]) - l[i], h[i] - max(o[i], c[i])
        before = body_1 = c[i - 1] - o[i - 1]
        firm_1 = abs(body_1) >= p["strong"] * atr[i - 1]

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
            touch_under, touch_over = below and h[i] >= lo - p["tol"] * A, above and l[i] <= hi + p["tol"] * A
            if rng >= p["strong"] * A:                                                  # thrown back off the line by a long wick
                if touch_over and lower >= p["wick"] * rng and not p["bounce"]:
                    see("reject", -1, hi)
                if touch_under and upper >= p["wick"] * rng and not p["bounce"]:
                    see("reject", 1, lo)
            if rng >= 0.5 * A and abs(body) <= p["doji"] * rng:
                if touch_over:
                    see("doji", -1, hi)
                if touch_under:
                    see("doji", 1, lo)
            if firm_1 and body * before < 0 and abs(body) < p["small"] * abs(before):       # turned back just short of the line
                if before < 0 and above and p["tol"] * A < l[i] - hi <= p["near"] * A:
                    see("short", -1, hi)
                if before > 0 and below and p["tol"] * A < lo - h[i] <= p["near"] * A:
                    see("short", 1, lo)
            if (below and h[i] >= lo) or (above and l[i] <= hi):
                if not z["turned"] or i - z["turned"][-1] > 1:            # candles side by side at the line are one visit
                    z["turned"].append(i)
        m = int(p["trend_n"])
        if i > m:                                                   # the reversal a long move offers: a hammer / shooting star, or an engulfing candle
            move = c[i - 1] - c[i - 1 - m]
            if abs(move) >= p["trend_atr"] * atr[i - 1 - m]:
                d = 1 if move > 0 else -1
                tail = upper if d > 0 else lower                     # the wick that points the way the move was going
                hammer = rng >= p["strong"] * A and tail >= 0.55 * rng and abs(body) <= 0.35 * rng and (l[i] <= l[i - 3:i].min() if d < 0 else h[i] >= h[i - 3:i].max())
                engulf = body * d < 0 and before * d > 0 and abs(body) >= p["strong"] * A and (c[i] - o[i - 1]) * -d > 0
                if hammer or engulf:
                    see("turnback", d, np.nan)
        t = int(trend[i])
        if t:
            tail = lower if t > 0 else upper                        # the wick on the side the pull-back came from
            if p["bounce"]:
                line = sup[i - 1] if t > 0 else res[i - 1]             # the nearest line behind price, as it stood before this candle
                tip = l[i] if t > 0 else h[i]
                if line == line and (tip - line) * t <= p["tol"] * A and (c[i] - line) * t > 0 and tail >= p["wick"] * rng and rng >= p["strong"] * A:
                    see("bounce", t, float(line))
            if p["follow"] and body * t > 0:
                pulled = 0
                while pulled <= p["pull"] and i - 1 - pulled > 0 and (c[i - 1 - pulled] - o[i - 1 - pulled]) * t < 0:
                    pulled += 1
                if 1 <= pulled <= p["pull"]:
                    engulfs = (c[i] - o[i - 1]) * t > 0 and abs(body) >= p["answer_body"] * A
                    thrown = tail >= p["answer_wick"] * rng and rng >= p["strong"] * A
                    if engulfs or thrown:
                        see("follow", t, np.nan)
        sides = {way for ways in found.values() for way in ways}
        if t:
            sides &= {t}                                              # never against the market's structure
        first = max(0, i - int(p["surge_n"]) + 1)
        up, down = (c[i] - l[first:i + 1].min()) / A, (h[first:i + 1].max() - c[i]) / A
        turned = None                                               # the picture a strong push has turned round: (name, the side it pointed)
        if len(sides) == 1:
            way = next(iter(sides))
            if (up if way < 0 else down) >= p["surge_atr"]:                       # the trade would go against the push
                if (down if way < 0 else up) >= p["surge_atr"]:
                    sides = set()                                                 # thrown about both ways
                else:
                    turned = (next(w for w in PICTURES if way in found.get(w, {})), way)
                    sides = {-way}
        surge[i] = 1 if up >= p["surge_atr"] and up > down else -1 if down >= p["surge_atr"] and down > up else 0
        weak = None                                                 # a level given away by a weak bounce: (the side through it, its price)
        if p["weak"] and len(sides) == 1:
            before_n, room, reach = int(p["weak_before"]), p["weak_room"] * A, p["weak_reach"] * A
            gave = []
            if last_low is not None and i - last_low > span and c[i] < o[i]:
                j = last_low
                bounce = h[j + 1:i + 1].max()
                if bounce < h[max(0, j - before_n):j + 1].max() - 0.5 * A and bounce - l[j] >= room and 0 <= c[i] - l[j] <= reach:
                    gave.append((-1, float(l[j])))
            if last_high is not None and i - last_high > span and c[i] > o[i]:
                j = last_high
                dip = l[j + 1:i + 1].min()
                if dip > l[max(0, j - before_n):j + 1].min() + 0.5 * A and h[j] - dip >= room and 0 <= h[j] - c[i] <= reach:
                    gave.append((1, float(h[j])))
            if len(gave) == 1 and -gave[0][0] in sides and surge[i] != -gave[0][0]:       # only turns a set-up round, never against a strong push
                weak = gave[0]
                sides = {weak[0]}
        messy = i >= 10 and (share[i - 9:i + 1].mean() >= p["messy_wick"] or gaps[i - 9:i + 1].mean() >= p["messy_gap"] * A)
        if messy:
            sides = set()
        if len(sides) == 1 and -oneway[i] not in sides:           # never against a one-way run
            way = sides.pop()
            if weak:
                why, price = "weak", weak[1]
            elif turned:
                why, price = "surge", found[turned[0]][turned[1]]
            else:
                why = next(w for w in PICTURES if way in found.get(w, {}))
                price = found[why][way]
            signals.append({"i": i, "dir": way, "why": why, "price": price})
        over = [z["lo"] for z in lines if z["lo"] > c[i]]
        under = [z["hi"] for z in lines if z["hi"] < c[i]]
        res[i], sup[i] = (min(over) if over else np.nan), (max(under) if under else np.nan)
    return {"signals": signals, "lines": done + lines, "atr": atr, "res": res, "sup": sup, "oneway": oneway, "trend": trend, "surge": surge}


def compute(df: pd.DataFrame, **params) -> SimpleNamespace:
    an = analyse(df, **params)
    call, put = np.zeros(len(df)), np.zeros(len(df))
    for s in an["signals"]:
        (call if s["dir"] > 0 else put)[s["i"]] = 1
    return SimpleNamespace(**{f: pd.Series(v, index=df.index) for f, v in (("call", call), ("put", put), ("res", an["res"]), ("sup", an["sup"]))})
