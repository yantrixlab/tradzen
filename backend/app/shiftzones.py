"""Structure-shift supply / demand zones: the trader's own drawing rule, worked out candle by candle (nothing looks into the future).

WHERE A ZONE IS DRAWN - only when the structure shifts, i.e. a candle CLOSES beyond the last swing high / low (`brk_atr` ATR beyond it):
  close above a swing high  -> DEMAND at the place the move started: the lowest low since that high formed ('origin'), and, if it is another candle,
                               the lowest low since the previous break the other way ('extreme': the bottom of the whole leg)
  close below a swing low   -> SUPPLY, mirrored
A zone runs from the origin candle's wick to the far end of the first candle of the new colour leaving it (between `min_zone_atr` and `max_zone_atr` ATR high).
So an OLD high or low becomes a zone only when a later break proves it, which may be long after it formed.
A SINGLE-CANDLE swing (below) that is broken draws one too, when it continues the structure: the higher low under a higher high ('single'), from the
pullback's low up to the high that was broken (supply: the lower high above a lower low).
A big candle in the middle of a move is NOT a zone by any of the rules above: there is no swing there.
AN ENGULFED CANDLE IS A ZONE ('engulf', drawn in its own colour): a big candle (body `engulf_atr` ATR or more) that closes beyond the whole candle of the other colour before
it, wicks included, marks that candle's high to low - SUPPLY under a red one, DEMAND under a green one. It is traded like any zone; the momentum and pullback rules below do
not count it. `engulf_atr` = 0 switches it off.
A BASE and a strong departure draws one too ('base': rally-base-rally, drop-base-rally and their mirrors): one to three small candles (body under `base_atr` ATR) and then a
candle of body `depart_atr` ATR or more that closes beyond all of them. The zone is the base.

HOW IT IS TRADED - as often as strength shows:
  price first has to LEAVE the zone (`leave_atr` ATR clear of it) and then come back to it
  the TOUCH CANDLE of the return is the last candle of the OPPOSITE colour that reaches into the zone, by its wick or its body - it need not close inside:
                 demand - a red one; supply - a green one
  CONFIRMATION = a candle of the zone's colour within `confirm_within` candles of it (demand - green, CALL; supply - red, PUT). The trade is the NEXT candle. It can be:
  A STRONG REJECTION: the FIRST candle of the zone's colour after the touch, with a body of `reject_body` of its range that is not small (`reject_atr` ATR) and no more
                 than `max_wick` of it as a wick pointing back. It does not have to close past anything.
  OR A CLOSE PAST: any of them that closes beyond the touch candle, wick included (above its HIGH for demand, below its LOW for supply).
  STRENGTH: a candle that closes past needs a body of at least `min_body` of its range and no more than `max_wick` of it as a wick pointing back.
  OR BY ITS WICKS: candles of the zone's colour, however small their bodies, whose ranges (wicks included) together cover `cover` of the signal candle confirm too -
                 one candle may do it, or two or three each taking back a part; the one that reaches `cover` is the confirmation.
  a zone gives a signal EVERY time this happens again; it is finished only by a close beyond its far edge ('broken') or `max_age` candles ('expired')

TREND FIRST - the trend is the last BREAK OF STRUCTURE, and the level to break is the LAST PULLBACK before the extreme, one candle being enough: in an up-trend the low of the
last pullback before the highest high (the first close under it turns the trend down); in a down-trend the high of the last bounce before the lowest low (the first close above it
turns the trend up, long before the top of the whole fall). THE OTHER SIDE COMING BACK: after a break that got nowhere
(price no further than FRESH ATR beyond the close that made it, no bounce of its own behind it), a close past the first bounce takes the break back: the old side has shown its
strength again. A pullback here is a swing of either size below: `swing` candles each side, or a single candle where the colour turns.
A close past the last MAJOR swing high / low (`trend_swing` candles each side) turns it too.
CLEARLY PAST: every one of these turns needs the close `turn_break` ATR beyond the level (0.6 of an average candle). A close that only just gets past a small bounce in a
flat stretch turns nothing.

A REVERSAL HAS TO PROVE ITSELF  a break against a trend that is running does not turn it at once. The new side has made one higher high (lower low); it needs a SECOND:
a pullback from that first high and then a close past it. Only then has the trend turned. Until then the old trend stands, so the new side is not traded at all, and the old
side is traded again only once the new one has shown it cannot do it: a bounce after the pullback that fails short of the first high (from then on PUTs while an up move is
on trial and failing). While the breaking move and its first pullback run, nothing is traded. A close back past where the move started ends the trial. A close out of a
sideways box against the trend goes on trial the same way. STRENGTH PROVES IT TOO: `prove_run` candles of the new colour back to back from the break on, each with a body of
`reject_atr` ATR or more, turn the trend without waiting for a pullback. `prove` = 0 switches the trial off (one break turns the trend), `prove_run` = 0 the strength rule.

REJECTED AT A ZONE  price is at a supply zone, a red candle closes beyond the whole green one before it, and the green candle that follows makes no higher high and does not
take that red one back: PUT. Mirrored at demand: CALL. With the trend only; a reversal on trial does not silence it.
`rejected` = 0 switches it off.

ONE SIDE ONLY: in an up-trend there are CALLs only, in a down-trend PUTs only, until a close breaks the structure the other way. The candle that does the breaking trades neither
way: the trade comes after it, when price comes back and the new side answers.

THE BOUNCE TAKEN BACK  the other side showing its strength at a zone: one to three candles of the zone's colour answer from it (at demand green ones), then ONE firm candle the
other way closes past the first one's open, so all they won is gone: PUT at demand, CALL at supply. The firm candle needs `break_body` of its range and `break_atr` ATR, and is no
bigger than `break_max_atr` ATR (exhaustion).

THE BREAKOUT THAT HELD  only with the trend. In an up-trend a firm green candle closes past a swing high (a single-candle one counts); one or two candles (the first red) then
cover `cover` of it, wicks included, tap the old high (within `retest_tol` ATR) and the last one closes back above it with a lower wick of `held_wick` of its range: CALL,
whatever its colour. Mirrored in a down-trend: PUT.

SIDEWAYS comes before all of the above. The market is sideways when a swing high (a low, mirrored; `trend_swing` candles each side) has stood `range_min` candles, the
other end of the move away from it has held `range_hold` candles, the two are `range_height` ATR or more apart, price has swung `range_back` of the way back, and it has gone
back and forth between them: its closes have travelled `range_chop` times the height (one straight leg there and one back are not sideways).
A BREAK OUT OF THE BOX HAS TO HOLD: a close outside (`turn_break` ATR clear of the edge) is not the end of it. The box ends, and the trend is the way it left, only when a STRONG candle of that colour follows
and closes further out (body `range_body` of its range and `range_strong` ATR or more), or it stays outside `range_wait` candles. The breaking candle alone, however big, is not enough.
A close back inside first means the break did not hold: the box stands.
Inside the box there is no trend side and none of the other setups count, and nothing is traded until one side has SHOWN ITS STRENGTH at an edge - always a strong candle:
  A BREAK THAT FAILED, at either edge: this candle or the one before went beyond the edge and this one is a strong candle closing back inside - at the bottom the sellers
  could not hold below it: CALL; at the top the buyers could not hold above it: PUT.
  THE SIDE THE MARKET CAME FROM (into the box from above: the sellers) also needs no break: a strong red candle off the top (`range_edge` of the box from it, after a green
  one or with its own long wick): PUT. The other side is given nothing without a failed break. Mirrored after a rise; when the box was not entered from either side, both
  count. The answering candle must close within `range_room` of its edge: in the middle nothing is traded. A poke is `reject_atr` ATR or more past the edge.

THE LONG WICK  a candle whose wick on ONE side is `wick_x` bodies or more, the wick on the other side no more than `wick_other` of it, `wick_size` ATR or more from end to end.
It is read at the close and traded on the very next candle. THE SIDE OF THE WICK GIVES THE DIRECTION: upper = CALL, lower = PUT.
  the wick the trend's way (up-trend: upper; down-trend: lower), on a candle of any colour: CALL in an up-trend, PUT in a down-trend
  a PULLBACK candle whose wick runs ahead of it (up-trend: red with a long LOWER wick, PUT; down-trend: green with a long UPPER wick, CALL): against the trend
  anything else (up-trend: a lower wick on a green candle; down-trend: an upper wick on a red one): nothing
A trade with the trend also waits while the other side has taken over or runs off a live zone (MOMENTUM, TAKEN OVER below).
Never into a zone of the other side: a candle that reached one gives nothing, nor one that closed within `wick_room` ATR of it. A trade against the trend also needs that room
to the last swing high and low. Not in a sideways box, not on the candle that turns the trend, not while a reversal is on trial. Where it speaks it has the last word: the other
set-ups' signals the opposite way on that candle are dropped. `wick_x` = 0 switches it off and brings back the wait for a pin bar's wick to be filled (below).

THE PIN BAR WHOSE WICK IS FILLED  only with `wick_x` = 0, and only in a clear trend (never sideways). In an up-trend the push reaches a high (`pin_move` ATR or more over the last `pin_look` candles) and the
very next candle is a RED pin bar / hammer (body no more than `pin_body` of its range, a lower wick of `pin_wick` of it or more, `pin_size` ATR or more from end to end) that
breaks the low of the green candle before it: the set-up stands. Price may run on first. The first candle, within `pin_within`, to go `pin_fill` ATR under the pin bar's low
has filled the wick: if it is red (and the trend is still up) that is a CALL. Said once. While the wick is open and price has not closed past the push's high again, the other
CALL set-ups are held back: price is expected down there first. Down-trend mirrored (green pin bar, upper wick, green fill candle): PUT. `pin_within` = 0 switches it off.

THE PULLBACK WITH ITS OWN STRUCTURE  in an up-trend, on the way down from the top (the highest high) price makes a lower high and then closes under its latest swing low (a
single candle turning is a swing): a LOWER LOW. That is a CALL, and so is every further low broken that way. From the first one until the pullback ends, the other CALL set-ups
that are not a zone's own are held back (they bought on candle after candle of the fall); only a whole swing taken back still counts. It ends with TWO green candles, the second closing above the last lower high (a CALL
too), or with a new high. A candle that closes under the middle of a demand zone is not bought: the zone is giving way. Down-trend mirrored. `pull` = 0 switches it off.

MOMENTUM FROM A LIVE ZONE comes before the sideways edges (inside a box it also comes before the trend's word, but only while price closes inside it; a clear trend still wins). The lowest low of the last `mom_look` candles sits on a demand zone that still
stands, price has run `mom_atr` ATR or more up from it and keeps two thirds of that run: buyers are in charge. A red candle that does not take the whole candle before it back
gives no PUT then (not at supply, not at the top of a range), and a firm green candle that takes back a smaller red one whole is a CALL, whatever the structure says.
Mirrored from a supply zone. `mom_look` = 0 switches it off.

TAKEN OVER AT THE END OF A PUSH  no zone and no break of structure needed. Price has fallen `grip_fall` ATR or more to the lowest low of `grip_look` candles, the push ending in a BIG red
candle (body `grip_big` ATR or more: the sellers have spent themselves), and straight off it come TWO green candles (bodies of `reject_atr` ATR), the second closing above the high of the first, that take `cover` of the last red candle back: the buyers have shown their
strength. Only against a running trend (with it, the other set-ups do the work) and never in a sideways box. From there on no PUT is given (and the bot stops repeating one), and every strong green candle that closes above the high before it is a CALL - also against the trend
and while a reversal is on trial. It ends when price gives back a third of the run, or after `mom_look` candles. NOT INTO THE LAST LOWER HIGH: a candle that reaches the supply zone
standing at the last swing high without closing above it is no takeover and no CALL, and ends the buyers' run (the sellers are waiting there, so the trend speaks again). Mirrored for
sellers at a top: PUT, not into the demand zone at the last swing low. `grip` = 0 switches it off.

FIVE MORE SETUPS, all only with the trend (the failed bounce also with no trend):
  THE FAILED BOUNCE at a zone, a candle of the zone's colour that is mostly a wick (`weak_wick` of its range thrown back) and straight after it a firm candle the other way (body
                 `break_body` of its range and `break_atr` ATR, but no bigger than `break_max_atr` ATR: a huge candle is exhaustion). At demand that is a PUT: the buyers were
                 weak and the sellers are strong. At supply a CALL. Taken unless the trend is the zone's own way.
  THE FILLED LAST CANDLE  the last candle of the trend's colour, however small (`fill_run` of them in a row, 1 by default), then candles the other way: the FIRST of them that
                 CLOSES AT OR BEYOND THE END OF ITS WICK (up-trend: its low; down-trend: its high) has filled it whole (a wick getting there is not enough). No upper limit on
                 how far past it closes, up to `swing_pull` candles after it. Said once. The trade is with the trend: CALL in an up-trend (a red candle closing at or under
                 the last green one's low), PUT in a down-trend. It has the last word over a takeover (TAKEN OVER above) that has not yet given a signal of its own; one that has keeps its say.
                 Inside a range that was only a pause (see SIDEWAYS) it speaks too.
                 A WEAK LAST CANDLE turns it round. Weak: it never left an earlier candle (up to `fill_look` back) that threw its own move away with a wick of `fill_wick` of
                 its range - in an up-trend a long upper wick, as a shooting star's. If the last major swing high under it (the old higher high) is still `wick_room` ATR or
                 more below the close that filled it, and no wick has reached it, the gap is still open: PUT, not CALL (down-trend mirrored: CALL). Without that room the fill
                 is the usual trade. `fill_weak` = 0 switches this off.
                 THE OLD HIGH: after such a PUT the other CALL set-ups that are not a zone's own stay quiet until price is there. The first candle to reach it ends the wait;
                 if it is red and does not close more than `fill_far` ATR beyond it, that is the CALL. A close past the weak candles' high, a turn of the trend or `fill_wait`
                 candles end the wait too.
  THE FILLED LAST SWING   `swing_run` or more candles of the trend's colour, then up to `swing_pull` the other way until one, a firm one (`swing_body` of its range), takes back
                 `fill_min` to `fill_max` of the WHOLE run. The trade is again with the run. The run may hold ONE pause: a candle the other colour that takes back no more
                 than the candle before it had won.
                 THE SAME, HOWEVER THE FALL WENT: every swing high (low, in an up-trend; a single-candle one counts) marks the top of the fall that left it. When the
                 fall is `swing_depth` ATR deep or more (closes), the first candle to close `fill_min` of the way back up has filled it: with the trend and firm
                 (`swing_body`), that is a PUT (CALL), even if pauses, or far more than `swing_pull` candles, lay between. No upper limit; once per swing; gone after
                 `swing_age` candles or a close beyond the top before the fall was that deep.
  THE FOLLOW-THROUGH      the candle straight after a filled candle / swing, if it is the trend's colour, however small: the same side again. So one fill can give two
                 trades, one on the fill and one on the answer to it.
  THE SWING LEVEL COME BACK TO   price need not get as far as a zone. In a down-trend a swing low that a close has gone under is a level: price leaves it, comes back UP to it
                 (within `retest_tol` ATR) and a red candle answers: firm (body `min_body` of its range and `reject_atr` ATR), closing back under the level, and with the
                 other red ones since the last green candle covering `cover` of that green one, wicks included. PUT. Mirrored at a broken swing high in an up-trend: CALL.
                 Only the first such answer; a close back through the level ends it, and so do `retest_age` candles.

SWINGS, two sizes:
  major   a candle whose high / low is the extreme of the `swing` candles on each side (known `swing` candles later)
  single  where the candle colour turns, even for one candle: the highest high of the run up to and including the first red candle (the lowest low, mirrored),
          known when that candle closes. A candle with a body under `turn_atr` ATR does not turn anything.

Fields (per candle): call / put = 1 on a signal candle (a candle that signals both ways is neither); dz_lo, dz_hi (sz_lo, sz_hi) = the demand (supply) zone that candle confirmed, else NaN.
"""
from __future__ import annotations

from bisect import bisect_left, insort
from types import SimpleNamespace

import numpy as np
import pandas as pd

from . import indicators as ind

FIELDS = ["call", "put", "dz_lo", "dz_hi", "sz_lo", "sz_hi"]
RANGE_LOOK = 80                             # candles: the oldest swing a new sideways box is built on
FRESH = 1.0                                 # ATR: a break that has carried price no further than this can still be taken back by the first bounce after it
# `against_body` / `against_atr` no longer do anything (there are no trades against the trend): strategies saved with them must still load
DEFAULTS = {"swing": 3, "max_age": 200, "brk_atr": 0.05, "leave_atr": 0.4, "turn_atr": 0.15, "confirm_within": 4, "min_body": 0.4, "max_wick": 0.45, "cover": 0.7, "reject_body": 0.5, "reject_atr": 0.25, "trend_swing": 5, "against_body": 0.6, "against_atr": 0.8, "weak_wick": 0.45, "break_body": 0.6, "break_atr": 0.5, "break_max_atr": 2.5, "fill_run": 1, "fill_min": 0.9, "fill_max": 1.15, "fill_body": 0.2, "swing_run": 3, "swing_pull": 5, "swing_body": 0.5, "retest_tol": 0.1, "retest_age": 100, "retest_gap": 2, "held_wick": 0.3, "swing_depth": 2.0, "swing_age": 60, "base_atr": 0.5, "depart_atr": 1.2, "min_zone_atr": 0.8, "max_zone_atr": 2.5, "atr_n": 14, "range_on": 1, "range_min": 10, "range_hold": 4, "range_height": 2.5, "range_back": 0.85, "range_chop": 2.5, "range_edge": 0.3, "range_room": 0.4, "range_body": 0.6, "range_strong": 0.7, "range_wait": 8, "turn_break": 0.6, "pin_body": 0.3, "pin_wick": 0.55, "pin_size": 0.5, "wick_x": 3.0, "wick_other": 0.45, "wick_size": 0.5, "wick_room": 0.5, "pin_within": 10, "pin_fill": 0.1, "pin_move": 3.0, "pin_look": 15, "pull": 1, "mom_atr": 4.0, "mom_look": 15, "grip": 1, "grip_look": 40, "grip_fall": 4.0, "grip_big": 1.5, "prove": 1, "prove_run": 3, "engulf_atr": 1.0, "rejected": 1, "fill_weak": 1, "fill_wick": 0.5, "fill_look": 3, "fill_far": 0.5, "fill_wait": 10}


def _atr(df: pd.DataFrame, n: int) -> np.ndarray:
    """ATR per candle, never empty or zero: the mean range so far until there are `n` candles."""
    spread = (df["high"] - df["low"]).to_numpy(float)
    a = ind.atr(df["high"], df["low"], df["close"], int(n)).to_numpy(float)
    a = np.where(np.isnan(a), np.cumsum(spread) / np.arange(1, len(spread) + 1), a)
    return np.where(a > 0, a, 1e-12)


def _before(at: list[int], end: int) -> int | None:
    """The latest of the candle positions `at` (sorted) that is before `end`."""
    j = bisect_left(at, end)
    return at[j - 1] if j else None


def _guard(at: list[int], end: int, since: int, fresh: bool) -> int | None:
    """The swing a close has to pass to turn the trend: the latest one before the extreme `end`. But while the new trend (made at candle `since`) has got nowhere yet (`fresh`: its
    extreme still within FRESH ATR of the close that made it, no bounce of its own behind it), the latest bounce since then counts: the other side showing its strength again
    takes the break back."""
    g = _before(at, end)
    return at[-1] if fresh and at and at[-1] > since and (g is None or g <= since) else g


def _strong(o, h, l, c, atr: float, i: int, d: int, cfg: dict) -> bool:
    """A candle that shows its side's strength: mostly body, and not a small one."""
    body = (c[i] - o[i]) * d
    return bool(body >= cfg["range_body"] * max(h[i] - l[i], 1e-12) - 1e-12 and body >= cfg["range_strong"] * atr)


def _boxes(o: np.ndarray, h: np.ndarray, l: np.ndarray, c: np.ndarray, a: np.ndarray, cfg: dict) -> tuple[list, np.ndarray]:
    """The sideways boxes. Per candle: (top, bottom, first candle, into) of the box as it stands AFTER that candle, or None; and +1 / -1 on the candle that proves a break out
    of one. `into` is the way price was going when it got into the box: -1 it fell in from above, +1 it rose in from below, 0 neither.
    Nothing looks ahead: a swing counts from the candle that confirms it."""
    n, k = len(c), max(1, int(cfg["trend_swing"]))
    boxes: list = [None] * n
    broke = np.zeros(n, dtype=int)
    if not cfg["range_on"]:
        return boxes, broke
    least, hold, back = int(cfg["range_min"]), int(cfg["range_hold"]), cfg["range_back"]
    open_: list[dict] = []        # swings nothing has gone beyond: `at` it, `other` = the far end of the move away from it (made at `q`), `came` = how far price got back since
    box, floor, trying = None, 0, None                     # trying: (way, close) of a close outside the box that has not proved itself yet, made at `since`

    def feed(x: dict, i: int) -> bool:
        d = x["way"]                                            # +1: a swing high (the box's top), -1: a swing low
        if (h[i] > x["edge"]) if d > 0 else (l[i] < x["edge"]):
            return False                                        # price went beyond the swing: it is no edge any more
        far, near = (l[i], h[i]) if d > 0 else (h[i], l[i])
        x["travel"] += abs(c[i] - c[i - 1])
        if (far - x["other"]) * d < 0:
            x.update(other=far, q=i, came=near)
        else:
            x["came"] = max(x["came"], near) if d > 0 else min(x["came"], near)
        return True

    for i in range(n):
        if box and trying:
            d, first, since = trying
            line = box[0] if d > 0 else box[1]
            if (c[i] - line) * d <= 0:                          # back inside: it did not hold
                trying = None
            elif (_strong(o, h, l, c, a[i - 1], i, d, cfg) and (c[i] - first) * d > 0) or i - since >= cfg["range_wait"]:
                broke[i] = d
                box, floor, trying = None, i, None
        if box and not trying:
            d = 1 if c[i] > box[0] + cfg["turn_break"] * a[i] else -1 if c[i] < box[1] - cfg["turn_break"] * a[i] else 0
            if d:
                trying = (d, c[i], i)
        open_ = [x for x in open_ if i - x["at"] <= RANGE_LOOK and feed(x, i)]
        j = i - k
        if j >= k:
            for d, peak in ((1, h[j] > h[j - k:j].max() and h[j] >= h[j + 1:i + 1].max()), (-1, l[j] < l[j - k:j].min() and l[j] <= l[j + 1:i + 1].min())):
                if peak:
                    x = {"at": j, "way": d, "edge": h[j] if d > 0 else l[j], "other": l[j] if d > 0 else h[j], "q": j, "came": h[j] if d > 0 else l[j], "travel": 0.0}
                    if all(feed(x, m) for m in range(j + 1, i + 1)):
                        open_.append(x)
        if box is None:
            for x in sorted(open_, key=lambda x: x["at"], reverse=True):
                d, tall = x["way"], (x["edge"] - x["other"]) * x["way"]
                if (x["at"] >= floor and i - x["at"] >= least and i - x["q"] >= hold and tall >= cfg["range_height"] * a[i]
                        and (x["came"] - x["other"]) * d >= back * tall and x["travel"] >= cfg["range_chop"] * tall):
                    top, bottom = (x["edge"], x["other"]) if d > 0 else (x["other"], x["edge"])
                    out = next((1 if c[m] > top else -1 for m in range(i, -1, -1) if c[m] > top or c[m] < bottom), 0)          # the last close outside it
                    box = (float(top), float(bottom), x["at"], -out)                                              # above it: price fell in (-1)
                    break
        boxes[i] = box
    return boxes, broke


def _edge(high: float, low: float, atr: float, box: tuple, d: int, cfg: dict) -> tuple[float, float, bool]:
    """What the candle after the one with this `high` / `low` has to do at the edge of side `d`: (the price its wick has to reach, the price it may close up to, free = no
    candle of the other colour or wick is needed first)."""
    top, bottom, into = box[0], box[1], box[3]
    line, far, tall = (bottom, top, top - bottom) if d > 0 else (top, bottom, top - bottom)
    beyond = line - d * cfg["reject_atr"] * atr                 # a real poke through the edge, not a touch of it
    room = line + d * cfg["range_room"] * tall                  # the answer must still close on this half: in the middle nothing is traded
    if (low < beyond) if d > 0 else (high > beyond):           # already through it: closing back inside is what fails the break
        return far, room, True
    if into in (d, 0):                                          # the side the market came from: strength at the edge will do
        return line + d * cfg["range_edge"] * tall, room, False
    return beyond, room, True                                   # the other side: only a break that fails


def _at_edges(o, h, l, c, a, i: int, box: tuple, cfg: dict) -> list[int]:
    """The ways candle `i` shows strength at an edge of the sideways box it opened in: +1 CALL at the bottom, -1 PUT at the top."""
    top, bottom = box[0], box[1]
    rng, out = max(h[i] - l[i], 1e-12), []
    for d in (1, -1):
        line = bottom if d > 0 else top
        reach, room, free = _edge(h[i - 1], l[i - 1], a[i - 1], box, d, cfg)
        reached = ((l[i] if d > 0 else h[i]) - reach) * d <= 0                            # the answering candle itself gets there
        strong = _strong(o, h, l, c, a[i - 1], i, d, cfg) and (h[i] - c[i] if d > 0 else c[i] - l[i]) <= cfg["max_wick"] * rng
        if not reached or not strong or not 0 <= (c[i] - line) * d <= (room - line) * d:
            continue
        turned = free or (c[i - 1] - o[i - 1]) * d <= 0                                     # straight after a candle of the other colour
        wick = (min(o[i], c[i]) - l[i] if d > 0 else h[i] - max(o[i], c[i])) >= cfg["weak_wick"] * rng
        if turned or wick:
            out.append(d)
    return out


def _trend(o: np.ndarray, h: np.ndarray, l: np.ndarray, c: np.ndarray, a: np.ndarray, k: int, s: int, turn_atr: float, state: dict | None = None, broke: np.ndarray | None = None, turn_break: float = 0.0,
           prove: int = 0, brk_atr: float = 0.0, testing: np.ndarray | None = None, prove_run: int = 0, prove_body: float = 0.0) -> np.ndarray:
    """Per candle: +1 up, -1 down, 0 not known yet. Nothing looks ahead. Two things turn it: a BREAK OF STRUCTURE (in a down-trend a close above the high of the last bounce
    before the lowest low; in an up-trend a close under the low of the last pullback before the highest high) and a close past the last MAJOR swing high / low (`k` candles each
    side). A bounce / pullback is a swing with `s` candles each side or a single candle where the colour turns (a body of `turn_atr` ATR or more).
    With `prove`, a turn against a running trend is first ON TRIAL: the trend stays until a candle closes past the first high (low) the new move made, after a pullback from it,
    or until `prove_run` candles of the new colour with bodies of `prove_body` ATR have run back to back from the break on.
    `testing`, when given, gets per candle the way on trial: +-1 while the old side is to be left alone, +-2 once the new move had failed (before this candle) to make its
    second high, else 0.
    `state`, when given, gets "flip": the price the NEXT candle would have to close beyond to turn the trend (None = no such level) and "quiet" (a trial that has not
    failed: the next candle gives no signal)."""
    out, way, end, since, hi, lo = np.zeros(len(c), dtype=int), 0, 0, 0, None, None
    highs: list[int] = []                                       # where the bounces topped and the pullbacks bottomed, in candle order
    lows: list[int] = []
    colour, run = 0, 0                                          # the colour of the running leg and the candle it started on
    trial: dict | None = None                                   # a reversal on trial: `way` it goes, `top` the first high (low) it made, `origin` where it started
    for i in range(len(c)):
        new = way                                               # FIRST the candle's close against the levels that stood when it opened (what `flip` says beforehand) ...
        clear = turn_break * a[max(i - 1, 0)]                               # a close only just past a level is not a break of it
        turn = (1 if c[i] > o[i] else -1) if c[i] != o[i] and abs(c[i] - o[i]) >= turn_atr * a[i] else 0
        if way and trial is None:
            guard = _guard(highs if way < 0 else lows, end, since, (h[end] - c[since] if way > 0 else c[since] - l[end]) <= FRESH * a[since])
            if guard is not None and (c[i] > h[guard] + clear if way < 0 else c[i] < l[guard] - clear):
                new = -way
        if hi is not None and c[i] > hi + clear:
            new, hi = 1, None
        if lo is not None and c[i] < lo - clear:
            new, lo = -1, None
        if broke is not None and broke[i]:                      # out of a sideways box: that is the way now
            new = int(broke[i])
        mark = 0                                                # what `testing` says of this candle: the trial as it stood when the candle opened
        if trial is not None:
            t = trial["way"]
            mark = t * (2 if trial["failed"] else 1)
            trial["run"] = trial["run"] + 1 if (c[i] - o[i]) * t > 0 and abs(c[i] - o[i]) >= prove_body * a[i] else 0
            if ((c[i] - trial["top"]) * t > brk_atr * a[i] and trial["turned"]) or (prove_run and trial["run"] >= prove_run):    # a second high (low), or sheer strength: proven
                new, trial = t, None
            else:
                new = way
                if (trial["origin"] - c[i]) * t > 0 or (broke is not None and broke[i] == way):      # back past where it started: the trial is over
                    trial = None
                else:
                    if not trial["turned"]:                                          # the first high is still being made
                        tip = h[i] if t > 0 else l[i]
                        trial["top"] = max(trial["top"], tip) if t > 0 else min(trial["top"], tip)
                        trial["turned"] = turn == -t
                    elif not trial["bounce"]:
                        trial["bounce"] = turn == t
                    elif turn == -t:
                        trial["failed"] = True                                       # a bounce fell short of that high: no second one
        elif prove and way and new != way:
            trial = {"way": new, "top": float(h[i] if new > 0 else l[i]), "origin": float(l[end] if new > 0 else h[end]), "turned": False, "bounce": False, "failed": False,
                     "run": int((c[i] - o[i]) * new > 0 and abs(c[i] - o[i]) >= prove_body * a[i])}
            new = way
            mark = trial["way"]
        if testing is not None and new == way:
            testing[i] = mark
        if new != way:
            way, end, since = new, i, i
        elif (way < 0 and l[i] < l[end]) or (way > 0 and h[i] > h[end]):
            end = i                                             # the lowest low of this down-trend / the highest high of this up-trend
        j = i - s                                               # ... THEN what this candle makes known
        if j >= s:
            if h[j] > h[j - s:j].max() and h[j] >= h[j + 1:i + 1].max():
                insort(highs, j)
            if l[j] < l[j - s:j].min() and l[j] <= l[j + 1:i + 1].min():
                insort(lows, j)
        if turn and turn != colour:
            if colour > 0:
                insort(highs, run + int(np.argmax(h[run:i + 1])))
            elif colour < 0:
                insort(lows, run + int(np.argmin(l[run:i + 1])))
            colour, run = turn, i
        j = i - k
        if j >= k:
            if h[j] > h[j - k:j].max() and h[j] >= h[j + 1:i + 1].max():
                hi = h[j]
            if l[j] < l[j - k:j].min() and l[j] <= l[j + 1:i + 1].min():
                lo = l[j]
        out[i] = way
    if state is not None:
        state["flip"], state["quiet"] = None, False
        if trial is not None:
            state["quiet"] = not trial["failed"]
            if trial["turned"]:
                state["flip"] = trial["top"] + trial["way"] * brk_atr * float(a[-1])
            if prove_run and trial["run"] == prove_run - 1:                   # one more strong candle proves it: that candle gives nothing either
                strong = float(c[-1]) + trial["way"] * prove_body * float(a[-1])
                state["flip"] = strong if state["flip"] is None else (min if trial["way"] > 0 else max)(strong, state["flip"])
        elif way:
            guard = _guard(highs if way < 0 else lows, end, since, (h[end] - c[since] if way > 0 else c[since] - l[end]) <= FRESH * a[since])
            found = [] if guard is None else [float(h[guard] if way < 0 else l[guard])]
            major = hi if way < 0 else lo
            found += [] if major is None else [float(major)]
            if found:
                state["flip"] = (min(found) if way < 0 else max(found)) - way * turn_break * float(a[-1])
    return out


def _ways(df: pd.DataFrame, cfg: dict, state: dict | None = None) -> np.ndarray:
    o, h, l, c = (df[x].to_numpy(float) for x in ("open", "high", "low", "close"))
    a = _atr(df, cfg["atr_n"])
    return _trend(o, h, l, c, a, max(1, int(cfg["trend_swing"])), max(1, int(cfg["swing"])), cfg["turn_atr"], state, _boxes(o, h, l, c, a, cfg)[1], cfg["turn_break"],
                  int(cfg["prove"]), cfg["brk_atr"], None, int(cfg["prove_run"]), cfg["reject_atr"])


def trend(df: pd.DataFrame, **params) -> int:
    """The trend as of the last candle of `df`: +1 up, -1 down, 0 not known yet."""
    return int(_ways(df, {**DEFAULTS, **params})[-1]) if len(df) else 0


def sideways(df: pd.DataFrame, **params) -> dict | None:
    """The sideways box the market is in as of the last candle of `df`: {"top", "bottom", "from" (its first candle's row)}, or None."""
    if not len(df):
        return None
    cfg = {**DEFAULTS, **params}
    o, h, l, c = (df[x].to_numpy(float) for x in ("open", "high", "low", "close"))
    box = _boxes(o, h, l, c, _atr(df, cfg["atr_n"]), cfg)[0][-1]
    return None if box is None else {"top": box[0], "bottom": box[1], "from": int(box[2])}


def _weak_bounce(o, h, l, c, j: int, z: dict, weak_wick: float) -> bool:
    """Is candle `j` a feeble answer from the zone: it reaches into it, closes the zone's way, but most of what it gained was thrown back as a wick?"""
    dem = z["kind"] == "demand"
    if not (l[j] <= z["hi"] and h[j] >= z["lo"]) or not (c[j] > o[j] if dem else c[j] < o[j]):
        return False
    tip = h[j] - max(o[j], c[j]) if dem else min(o[j], c[j]) - l[j]
    return bool(tip >= weak_wick * max(h[j] - l[j], 1e-12))


def _answer(o, h, l, c, i: int, z: dict, tol: float) -> int | None:
    """The zone's own side answering just before candle `i`: the first of up to three candles of the zone's colour in a row there, if they reached into the zone
    and did not go through it. None when candle i - 1 is not of that colour."""
    dem = z["kind"] == "demand"
    own, j = 1 if dem else -1, i
    while j > max(i - 3, 0) and (c[j - 1] - o[j - 1]) * own > 0:
        j -= 1
    if j == i:
        return None
    if dem:
        return j if z["lo"] - tol <= l[j:i].min() <= z["hi"] else None
    return j if z["lo"] <= h[j:i].max() <= z["hi"] + tol else None


def _pin_bar(o, h, l, c, a, p: int, d: int, body: float, wick: float, size: float, move: float, look: int, turn_atr: float, brk_atr: float) -> bool:
    """Is candle `p` the PIN BAR that ends a push of the trend `d`: the other colour, hardly any body, a long wick against the trend that breaks the far end of the trend
    candle before it - and that candle (or the pin bar) stands at the end of a real move?"""
    g = p - 1
    if g < 1 or (c[g] - o[g]) * d <= 0 or abs(c[g] - o[g]) < turn_atr * a[g] or (c[p] - o[p]) * d >= 0:
        return False
    rng = h[p] - l[p]
    tail = min(o[p], c[p]) - l[p] if d > 0 else h[p] - max(o[p], c[p])
    if rng < size * a[g] or abs(c[p] - o[p]) > body * rng or tail < wick * rng:
        return False
    if not (l[p] < l[g] - brk_atr * a[g] if d > 0 else h[p] > h[g] + brk_atr * a[g]):
        return False
    j = max(g - look, 0)
    at_end = max(h[g], h[p]) >= h[j:g + 1].max() if d > 0 else min(l[g], l[p]) <= l[j:g + 1].min()
    return bool(at_end and (c[g] - c[j]) * d >= move * a[g])


def _long_wick(o: float, h: float, l: float, c: float, atr: float, x: float, other: float, size: float) -> int:
    """+1: a long UPPER wick, -1: a long LOWER one, 0: neither. See THE LONG WICK above."""
    up, down = h - max(o, c), min(o, c) - l
    long, short, side = (up, down, 1) if up >= down else (down, up, -1)
    if long <= 0 or h - l < size * atr or long < x * abs(c - o) - 1e-12 or short > other * long + 1e-12:
        return 0
    return side


def _wick_way(o, h, l, c, a, i: int, way: int, x: float, other: float, size: float) -> int:
    """The side candle `i`'s long wick speaks for in the trend `way`: +1 CALL, -1 PUT, 0 nothing."""
    side = _long_wick(o[i], h[i], l[i], c[i], a[i - 1], x, other, size)
    return side if side == way or np.sign(c[i] - o[i]) == -way else 0          # against the trend: a pullback candle only


def _has_room(h: float, l: float, c: float, d: int, zones: list[dict], levels: list[float], room: float) -> bool:
    """Is there clear ground for a trade `d` after a candle that closed at `c`? Not reaching a zone of the other side without closing through it, and `room` (price) or
    more short of every such zone ahead and of every one of `levels` ahead."""
    walls = [(z["lo"], z["hi"]) for z in zones if z["kind"] == ("supply" if d > 0 else "demand")]
    if _walled(h, l, c, d, walls):
        return False
    ahead = [lo - c for lo, hi in walls if hi >= c] if d > 0 else [c - hi for lo, hi in walls if lo <= c]
    ahead += [(p - c) * d for p in levels if (p - c) * d > 0]
    return all(gap >= room for gap in ahead)


def _run(h, l, a, i: int, d: int, zones: list[dict], look: int, move: float) -> float | None:
    """Momentum from a live zone, as it stood when candle `i` opened: the price it has to close at (`d` +1 up from demand, -1 down from supply) for the run off the
    extreme of the last `look` candles to still count - `move` ATR from it and two thirds of the run kept. None when that extreme does not sit on a zone still standing."""
    s = max(i - look, 0)
    if look <= 0 or i - s < 2:
        return None
    j = s + int(np.argmin(l[s:i]) if d > 0 else np.argmax(h[s:i]))
    tip = float(l[j] if d > 0 else h[j])
    far = float(h[j:i].max() if d > 0 else l[j:i].min())
    kind, pad = "demand" if d > 0 else "supply", 0.1 * float(a[i - 1])
    if i - j < 2 or not any(z["kind"] == kind and z["born"] < i and z["from"] != "engulf" and (z["end"] is None or z["end"] >= i) and z["lo"] - pad <= tip <= z["hi"] + pad for z in zones):
        return None
    return tip + d * max(move * float(a[i - 1]), abs(far - tip) * 2 / 3)


def _grip(o, h, l, c, a, i: int, d: int, look: int, fall: float, cover: float, size: float, big: float) -> tuple[int, float] | None:
    """Could candle `i` complete a takeover at the end of a push (`d` +1: buyers, at the low of a fall; -1: sellers, at the high of a rise)? Only the candles before it are
    read: (the candle of that extreme, the price `i` has to close past), or None. See TAKEN OVER AT THE END OF A PUSH above."""
    if i < 3:
        return None
    s = max(i - look, 0)
    j = s + int(np.argmin(l[s:i]) if d > 0 else np.argmax(h[s:i]))
    if i - j > 4 or (c[i - 1] - o[i - 1]) * d <= 0 or abs(c[i - 1] - o[i - 1]) < size * a[i - 2]:
        return None
    if not any((c[x] - o[x]) * d < 0 and abs(c[x] - o[x]) >= big * a[x - 1] for x in range(max(j - 2, 1), j + 1)):     # the push ends in a big candle: it has spent itself
        return None
    if (h[s:j + 1].max() - l[j] if d > 0 else h[j] - l[s:j + 1].min()) < fall * a[j]:
        return None
    r = next((x for x in range(i - 2, max(j - 3, -1), -1) if (c[x] - o[x]) * d < 0), None)        # the last candle of the push
    if r is None:
        return None
    tall = cover * (h[r] - l[r])
    return j, float(max(h[i - 1], l[r] + tall) if d > 0 else min(l[i - 1], h[r] - tall))


def _walls(zones: list[dict], swings: list[dict], i: int, d: int, swing: int) -> list[list[float]]:
    """Where the other side waits for candle `i` (`d` +1: the sellers over buyers): the zone(s) standing at the last swing high (low) known when the candle opened."""
    kind, side = ("high", "supply") if d > 0 else ("low", "demand")
    last = max((x for x in swings if x["kind"] == kind and x["i"] < i - swing), key=lambda x: x["i"], default=None)
    return [] if last is None else [[float(z["lo"]), float(z["hi"])] for z in zones
                                    if z["kind"] == side and z["born"] < i and (z["end"] is None or z["end"] >= i) and z["lo"] <= last["price"] <= z["hi"]]


def _walled(h: float, l: float, c: float, d: int, walls) -> bool:
    """Has a candle run into the other side: reached one of its zones (`walls`: (lo, hi) pairs) without closing through it? `d` +1: buyers, the walls are supply."""
    return any((h >= lo and c <= hi) if d > 0 else (l <= hi and c >= lo) for lo, hi in walls)


def _keeps(h, l, j: int, i: int, d: int) -> float:
    """The close the run off the extreme at `j` (seen up to candle `i`) has to hold: two thirds of it."""
    tip = float(l[j] if d > 0 else h[j])
    far = float(h[j:i + 1].max() if d > 0 else l[j:i + 1].min())
    return tip + d * abs(far - tip) * 2 / 3


def _passed(o, h, l, c, g: int, way: int, swings: list[dict], age: int, body: float, size: float) -> list[float]:
    """The swing highs (`way` +1; lows for -1) that candle `g` itself closed past, from at or behind its open. [] unless `g` is a firm candle of that colour: a body of
    `body` of its range and at least `size` (price)."""
    grown = abs(c[g] - o[g])
    if (c[g] - o[g]) * way <= 0 or grown < body * (h[g] - l[g]) or grown < size:
        return []
    kind = "high" if way > 0 else "low"
    found = {x["price"] for x in swings if x["kind"] == kind and g - age <= x["i"] < g and (x["price"] - o[g]) * way >= 0 and (c[g] - x["price"]) * way > 0}
    return sorted(found, reverse=way > 0)


def _held(o, h, l, c, i: int, g: int, way: int, levels: list[float], tol: float, cover: float, wick: float) -> bool:
    """Has candle `i` made the pullback from candle `g` HOLD: the candles since `g` (the first of them the other colour) cover `cover` of it, wicks included, they
    reach one of `levels` (within `tol`), and candle `i` closes back on the right side of it with a rejection wick of `wick` of its range?"""
    if (c[g + 1] - o[g + 1]) * way >= 0:
        return False
    lo, hi = l[g + 1:i + 1].min(), h[g + 1:i + 1].max()
    if min(hi, h[g]) - max(lo, l[g]) < cover * (h[g] - l[g]):
        return False
    tail = min(o[i], c[i]) - l[i] if way > 0 else h[i] - max(o[i], c[i])
    if tail < wick * max(h[i] - l[i], 1e-12):
        return False
    reached = lo if way > 0 else hi
    return any((reached - p) * way <= tol and (c[i] - p) * way >= 0 for p in levels)


def _fills(o, c, atr, i: int, way: int, run: int, pull: int, body_atr: float) -> tuple[int, int] | None:
    """The set-up candle `i` could complete for a FILLED LAST CANDLE with the trend: (e, m) = the last candle of the trend's colour before `i` and how many candles
    (`i` the last) pull back from it."""
    if not way:
        return None
    m = 1
    while m <= pull and i - m >= 0 and (c[i - m] - o[i - m]) * way < 0:
        m += 1
    e = i - m
    if m > pull or e - run + 1 < 0 or not all((c[j] - o[j]) * way > 0 for j in range(e - run + 1, e + 1)) or abs(c[e] - o[e]) < body_atr * atr[e]:
        return None
    return e, m


def _weak_last(o, h, l, c, a, e: int, way: int, look: int, wick: float, size: float) -> int | None:
    """Is candle `e`, the last one of the trend's colour, weak: held inside an earlier candle (up to `look` back) that threw its move `way` away with a wick of `wick` of its
    range and `size` ATR or more? Every candle since that one has stayed inside it too. -> that candle's row, or None."""
    tol = 0.1 * a[e]
    for m in range(e - 1, max(e - look - 1, -1), -1):
        tail = h[m] - max(o[m], c[m]) if way > 0 else min(o[m], c[m]) - l[m]
        if tail >= wick * max(h[m] - l[m], 1e-12) and tail >= size * a[m] and all(h[j] <= h[m] + tol and l[j] >= l[m] - tol for j in range(m + 1, e + 1)):
            return m
    return None


def _old_level(swings: list[dict], way: int, e: int, line: float) -> float | None:
    """The old higher high (`way` +1; lower low for -1) under candle `e`: the latest major swing before it that the move has left behind (`line` is past it)."""
    kind = "high" if way > 0 else "low"
    s = max((x for x in swings if x["kind"] == kind and not x["single"] and x["i"] < e and (line - x["price"]) * way > 0), key=lambda x: x["i"], default=None)
    return None if s is None else float(s["price"])


def _covered(h, l, e: int, lo: float, hi: float) -> float:
    """How much of candle `e`, wicks included, the ground from `lo` to `hi` covers (1 = all of it)."""
    return float((min(hi, h[e]) - max(lo, l[e])) / max(h[e] - l[e], 1e-12))


def _legs(o, c, atr, i: int, way: int, run: int, pull: int, body_atr: float) -> list[tuple[int, int, int]]:
    """The set-ups candle `i` could complete for a FILLED LAST SWING with the trend: [(s, e, m)] = the run's first and last candle and how many candles (`i` the last)
    pull back. Up to two readings of the run: unbroken, and with ONE pause in it: a candle the other colour that takes back no more than the candle before it had won."""
    if not way:
        return []
    m = 1
    while m <= pull and i - m >= 0 and (c[i - m] - o[i - m]) * way < 0:
        m += 1
    e = i - m
    if m > pull or e < 0 or (c[e] - o[e]) * way <= 0:
        return []
    out = []
    for pauses in (0, 1):
        s, count, used = e, 0, 0
        while s >= 0:
            if (c[s] - o[s]) * way > 0:
                count += 1
            elif used < pauses and s >= 1 and (c[s - 1] - o[s - 1]) * way > 0 and (c[s] - o[s - 1]) * way >= -0.1 * atr[s]:
                used += 1
            else:
                break
            s -= 1
        s += 1
        if used == pauses and count >= run and (c[e] - o[s]) * way >= body_atr * atr[e]:
            out.append((s, e, m))
    return out


def _against(o, c, i: int, way: int, gap: int) -> int | None:
    """The last candle of the colour against `way` among the `gap` + 1 before candle `i`: the one a level's answer has to take back."""
    return next((j for j in range(i - 1, max(i - 2 - gap, -1), -1) if (c[j] - o[j]) * way < 0), None)


def analyse(df: pd.DataFrame, swing: int = 3, max_age: int = 200, brk_atr: float = 0.05, leave_atr: float = 0.4,
            min_zone_atr: float = 0.8, max_zone_atr: float = 2.5, atr_n: int = 14, turn_atr: float = 0.15, confirm_within: int = 4, min_body: float = 0.4,
            max_wick: float = 0.45, base_atr: float = 0.5, depart_atr: float = 1.2, cover: float = 0.7, reject_body: float = 0.5, reject_atr: float = 0.25,
            trend_swing: int = 5, weak_wick: float = 0.45, break_body: float = 0.6, break_atr: float = 0.5, break_max_atr: float = 2.5, fill_run: int = 1, fill_min: float = 0.9,
            fill_max: float = 1.15, fill_body: float = 0.2, swing_run: int = 3, swing_pull: int = 5, swing_body: float = 0.5,
            retest_tol: float = 0.1, retest_age: int = 100, retest_gap: int = 2,
            against_body: float = 0.6, against_atr: float = 0.8, held_wick: float = 0.3, swing_depth: float = 2.0, swing_age: int = 60,
            range_on: int = 1, range_min: int = 10, range_hold: int = 4, range_height: float = 2.5, range_back: float = 0.85, range_chop: float = 2.5, range_edge: float = 0.3, range_room: float = 0.4, turn_break: float = 0.6,
            range_body: float = 0.6, range_strong: float = 0.7, range_wait: int = 8,
            wick_x: float = 3.0, wick_other: float = 0.45, wick_size: float = 0.5, wick_room: float = 0.5,
            pin_body: float = 0.3, pin_wick: float = 0.55, pin_size: float = 0.5, pin_within: int = 10, pin_fill: float = 0.1, pin_move: float = 3.0, pin_look: int = 15, pull: int = 1, mom_atr: float = 4.0, mom_look: int = 15, prove: int = 1, prove_run: int = 3, engulf_atr: float = 1.0, rejected: int = 1, grip: int = 1, grip_look: int = 40, grip_fall: float = 4.0, grip_big: float = 1.5,
            fill_weak: int = 1, fill_wick: float = 0.5, fill_look: int = 3, fill_far: float = 0.5, fill_wait: int = 10) -> dict:
    """Everything the rule sees on `df`: {"zones": [...], "swings": [...], "breaks": [...], "atr": array}. Candle positions are row numbers."""
    o, h, l, c = (df[k].to_numpy(float) for k in ("open", "high", "low", "close"))
    n, k, max_age = len(c), max(1, int(swing)), int(max_age)
    a = _atr(df, atr_n)
    rng = np.maximum(h - l, 1e-12)
    body = np.abs(c - o)
    up_wick, dn_wick = h - np.maximum(o, c), np.minimum(o, c) - l

    box_cfg = {"trend_swing": trend_swing, "brk_atr": brk_atr, "reject_atr": reject_atr, "max_wick": max_wick, "weak_wick": weak_wick, "range_on": range_on,
               "range_min": range_min, "range_hold": range_hold, "range_height": range_height, "range_back": range_back, "range_chop": range_chop, "range_edge": range_edge, "range_room": range_room, "turn_break": turn_break,
               "range_body": range_body, "range_strong": range_strong, "range_wait": range_wait}
    boxes, broke = _boxes(o, h, l, c, a, box_cfg)
    testing = np.zeros(n, dtype=int)
    ways = _trend(o, h, l, c, a, max(1, int(trend_swing)), k, turn_atr, None, broke, turn_break, int(prove), brk_atr, testing, int(prove_run), reject_atr)
    extra: list[dict] = []                # signals that are not a zone's own: the failed bounce, the filled last candle
    levels: list[dict] = []               # swing highs (dir +1) and lows (dir -1) that a close may pass and price then come back to
    zones: list[dict] = []
    live: list[dict] = []
    swings: list[dict] = []
    breaks: list[dict] = []
    open_highs: list[dict] = []          # confirmed swing highs no close has passed yet
    open_lows: list[dict] = []
    seen: set[tuple[str, int, bool]] = set()   # a candle is the base of at most one zone of a kind (and one engulfed-candle zone)
    last_origin = {"demand": 0, "supply": 0}

    def add(kind: str, base: int, born: int, why: str, level: float | None = None, edges: tuple[float, float] | None = None) -> None:
        key = (kind, base, why == "engulf")
        if key in seen:
            return
        if edges is not None:
            bot, top = edges
            if why == "engulf":                               # the engulfed candle, high to low, exactly
                pass
            elif kind == "demand":
                top = min(max(top, bot + min_zone_atr * a[born]), bot + max_zone_atr * a[born])
            else:
                bot = max(min(bot, top - min_zone_atr * a[born]), top - max_zone_atr * a[born])
        elif kind == "supply":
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
            if z["kind"] == kind and (why == "engulf" or z["from"] != "engulf") and min(top, z["hi"]) - max(bot, z["lo"]) > 0.7 * min(top - bot, z["hi"] - z["lo"]):
                z["engulf"] = z["engulf"] or why == "engulf"
                return
        seen.add(key)
        after = slice(base + 1, born + 1)
        gone = l[after] > top + leave_atr * a[born] if kind == "demand" else h[after] < bot - leave_atr * a[born]
        z = {"kind": kind, "lo": float(bot), "hi": float(top), "base": int(base), "born": int(born), "from": why,
             "left": bool(gone.any()), "engulf": why == "engulf", "ref": None, "got": None, "end": None, "why": None, "confirms": [], "visits": 0}
        zones.append(z)
        live.append(z)

    def finish(z: dict, i: int, why: str) -> None:
        z["end"], z["why"] = i, why

    found: dict[tuple[str, int], dict] = {}          # (kind, candle) -> the swing there, whichever way it was seen first
    targets: list[dict] = []                         # the top of a fall (dir -1) or the bottom of a rise (dir +1) price may climb or drop back to
    fresh: list[dict] = []                           # marked on this candle: in play from the next one

    def mark(j: int, d: int, now: int) -> None:
        """The swing at `j`, known on candle `now`: where the move that leaves it started (bodies), and how far it has closed since."""
        high = max if d < 0 else min
        top = float(high(high(o[x], c[x]) for x in range(j, min(j + 2, now + 1))))
        seen = c[j:now + 1]
        if not any((x - top) * -d > 0 for x in seen):
            fresh.append({"i": j, "dir": d, "top": top, "end": float(min(seen) if d < 0 else max(seen))})

    def note(i: int, kind: str, single: bool, now: int) -> None:
        s = found.get((kind, i))
        if s is not None:
            s["single"] = s["single"] and single             # seen as a major swing as well: it counts as one
            return
        s = found[(kind, i)] = {"i": i, "kind": kind, "price": float(h[i] if kind == "high" else l[i]), "single": single}
        swings.append(s)
        (open_highs if kind == "high" else open_lows).append(s)
        mark(i, -1 if kind == "high" else 1, now)

    pins: list[dict] = []                            # the pin bars at the end of a push: waiting for their wick to be filled, filled, or gone
    open_pins: list[dict] = []
    held_back: set[tuple[int, int]] = set()          # (candle, way) where a pin bar's wick is still open: the other set-ups of that side stay quiet
    # the pullback from the end of the trend's push: `d` the trend, `top` the candle at its end, `low` the latest swing low since (not yet broken), `lh` the latest lower high,
    # `on` = a low has been broken and the pullback has not ended
    pb = {"d": 0, "top": 0, "low": None, "lh": None, "on": False}
    pulling: set[tuple[int, int]] = set()            # (candle, way) inside such a pullback
    surge: set[tuple[int, int]] = set()              # (candle, way) where momentum from a live zone runs that way
    grips: dict[int, int | None] = {1: None, -1: None}      # way -> the candle of the extreme where that side took over, while it still holds
    told: set[int] = set()                                  # the ways whose takeover, the one holding now, has given a signal
    filled: dict[int, int] = {}                      # candle -> the way of the filled candle / swing it completed
    wicks: dict[int, int] = {}                       # candle -> the side its long wick speaks for (THE LONG WICK)
    gap: dict | None = None                          # a weak last candle was filled: price is on its way to the old high (low) - {"i", "dir", "price", "top"}
    on_way: set[tuple[int, int]] = set()             # (candle, way) on that way: the other set-ups of that side that are not a zone's own stay quiet
    shown: dict[int, int] = {}                       # candle -> the way it engulfed the candle before it at a zone (+1 up from demand, -1 down from supply)
    way, run = 0, 0                                  # the colour of the running leg (+1 up, -1 down) and the candle it started on
    for i in range(n):
        j = i - k                                              # the candle that has just become confirmable as a swing
        if j >= k:
            if h[j] > h[j - k:j].max() and h[j] >= h[j + 1:i + 1].max():
                note(j, "high", False, i)
                levels.append({"dir": 1, "price": float(h[j]), "i": j, "broken": None, "left": False})
            if l[j] < l[j - k:j].min() and l[j] <= l[j + 1:i + 1].min():
                note(j, "low", False, i)
                levels.append({"dir": -1, "price": float(l[j]), "i": j, "broken": None, "left": False})
        d = int(ways[i]) if pull and not testing[i] else 0     # the pullback inside the trend (not read while a reversal is on trial)
        if d != pb["d"] or not d:
            pb = {"d": d, "top": i, "low": None, "lh": None, "on": False}
        else:
            if pb["on"] and pb["lh"] is not None and (c[i] - o[i]) * d > 0 and (c[i - 1] - o[i - 1]) * d > 0 and (c[i] - pb["lh"]) * d > 0:
                pb["on"] = False                               # two candles the trend's way, past the last lower high: the pullback is over
                extra.append({"i": i, "dir": d, "why": "turn"})
            end = h if d > 0 else l
            if (end[i] - end[pb["top"]]) * d > 0:
                pb.update(top=i, low=None, lh=None, on=False)
            elif pb["low"] is not None and pb["lh"] is not None and (pb["low"] - c[i]) * d > brk_atr * a[i]:
                pb.update(low=None, on=True)                   # a lower low; the next one needs a new swing
                through = any(z["kind"] == ("demand" if d > 0 else "supply") and z["born"] < i and z["from"] != "engulf" and (c[i] - (z["lo"] + z["hi"]) / 2) * d < 0
                              and (c[i - 1] - (z["lo"] if d > 0 else z["hi"])) * d >= 0 for z in live)
                if not through:
                    extra.append({"i": i, "dir": d, "why": "lower"})
            if pb["on"]:
                pulling.add((i, d))
        turn = (1 if c[i] > o[i] else -1) if body[i] > 0 and body[i] >= turn_atr * a[i] else 0
        if turn and turn != way:                               # the colour turned: the leg before it has made its swing
            if pb["d"] and way and run > pb["top"]:            # ... and, inside a pullback, its low or its lower high
                d = pb["d"]
                lows, highs = l[run:i + 1].min(), h[run:i + 1].max()
                if way == -d:
                    pb["low"] = float(lows if d > 0 else highs)
                elif ((highs if d > 0 else lows) - (h if d > 0 else l)[pb["top"]]) * d < 0:
                    pb["lh"] = float(highs if d > 0 else lows)
            if way > 0:
                note(run + int(np.argmax(h[run:i + 1])), "high", True, i)
            elif way < 0:
                note(run + int(np.argmin(l[run:i + 1])), "low", True, i)
            way, run = turn, i

        way_before = int(ways[i - 1]) if i else 0                    # the trend as it stood when this candle opened
        waiting = []
        for x in open_pins:                                          # has this candle come back to fill a pin bar's wick?
            d = x["dir"]
            if i - x["i"] > pin_within or ways[i] != d:
                x["state"] = "gone"                                  # too long ago, or the trend has turned
                continue
            if ((x["tip"] - l[i]) if d > 0 else (h[i] - x["tip"])) >= pin_fill * a[i - 1]:
                x["state"], x["end"] = "filled", i                   # said once, whatever colour did it
                if (c[i] - o[i]) * d < 0 and way_before == d:
                    extra.append({"i": i, "dir": d, "why": "pin"})
                continue
            x["holds"] = x["holds"] and (c[i] - x["top"]) * d <= 0   # a close past the end of the push: it has moved on, nothing is held back now
            if x["holds"]:
                held_back.add((i, d))
            waiting.append(x)
        open_pins = waiting
        if wick_x <= 0 and pin_within > 0 and way_before and ways[i] == way_before and boxes[i - 1] is None and _pin_bar(o, h, l, c, a, i, way_before, pin_body, pin_wick, pin_size, pin_move, int(pin_look), turn_atr, brk_atr):
            d = way_before
            x = {"i": i, "dir": d, "tip": float(l[i] if d > 0 else h[i]), "top": float(max(h[i - 1], h[i]) if d > 0 else min(l[i - 1], l[i])), "holds": True, "state": "waiting", "end": None}
            pins.append(x)
            open_pins.append(x)
            held_back.add((i, d))

        spoke = 0                                        # the side the filled last candle speaks for on this candle: a takeover the other way that has said nothing yet ends
        there = 0                                        # the side the old high speaks for on this candle: it ends a takeover the other way
        if gap is not None:                              # on the way to the old high (low) after a weak last candle
            d = gap["dir"]
            if i - gap["i"] > fill_wait or ways[i] != d or (c[i] - gap["top"]) * d > 0:
                gap = None
            elif ((l[i] if d > 0 else h[i]) - gap["price"]) * d <= retest_tol * a[i - 1]:        # there
                if (c[i] - o[i]) * d < 0 and (gap["price"] - c[i]) * d <= fill_far * a[i - 1]:
                    extra.append({"i": i, "dir": d, "why": "level"})
                    there = d
                gap = None
            else:
                on_way.add((i, d))

        got = _fills(o, c, a, i, way_before, max(1, int(fill_run)), max(1, int(swing_pull)), 0.0)
        if got and (c[i] - o[i]) * way_before < 0:
            e, m = got
            d = way_before
            line = l[e] if d > 0 else h[e]                                        # the far end of the wick of the last candle the trend's way
            if (c[i] - line) * d <= 1e-12 and all((c[j] - line) * d > 1e-12 for j in range(e + 1, i)):        # said once: the first close there
                weak = _weak_last(o, h, l, c, a, e, d, int(fill_look), fill_wick, reject_atr) if fill_weak else None
                old = None if weak is None else _old_level(swings, d, e, line)
                if old is not None and (c[i] - old) * d >= wick_room * a[i - 1] and ((l[i] if d > 0 else h[i]) - old) * d > retest_tol * a[i - 1]:
                    extra.append({"i": i, "dir": -d, "why": "weak"})              # weak, and room left to the old high: the other way
                    gap = {"i": i, "dir": d, "price": old, "top": float(h[weak] if d > 0 else l[weak])}
                    on_way.add((i, d))
                else:
                    extra.append({"i": i, "dir": d, "why": "fill"})
                    filled[i] = d
                    spoke = d

        for s0, e, m in _legs(o, c, a, i, way_before, max(2, int(swing_run)), max(1, int(swing_pull)), fill_body):
            if not ((c[i] - o[i]) * way_before < 0 and body[i] >= swing_body * rng[i]):
                break
            whole = (c[e] - o[s0]) * way_before
            took = (c[e] - c[i]) * way_before / whole
            earlier = (c[e] - c[i - 1]) * way_before / whole if m > 1 else 0.0
            if fill_min <= took <= fill_max and earlier < fill_min:
                extra.append({"i": i, "dir": way_before, "why": "swing"})
                filled[i] = way_before
                break

        keep, reached = [], set()
        for x in targets:                                          # a fall (rise) climbed back to where it started
            d = x["dir"]
            if i - x["i"] > swing_age:
                continue
            whole, back = (x["top"] - x["end"]) * -d, (c[i] - x["end"]) * -d
            if i - x["i"] >= 2 and whole >= swing_depth * a[i - 1] and back >= fill_min * whole:
                if d == way_before and (c[i] - o[i]) * d < 0 and body[i] >= swing_body * rng[i]:
                    reached.add(d)
                continue                                           # filled: said once
            if (c[i] - x["top"]) * -d > 0:
                continue                                           # past the top before the fall was worth the name
            x["end"] = float(min(x["end"], c[i]) if d < 0 else max(x["end"], c[i]))
            keep.append(x)
        targets = keep + fresh
        fresh.clear()
        for d in reached:
            if filled.get(i) != d or (i, d) in pulling:            # (in a pullback the filled candle is held back: the swing speaks for itself)
                extra.append({"i": i, "dir": d, "why": "swing"})
                filled[i] = d

        if way_before and filled.get(i - 1) == way_before and (c[i] - o[i]) * way_before > 0:
            extra.append({"i": i, "dir": way_before, "why": "follow"})        # the pullback was filled and the trend's side answers

        for m in (1, 2):                                             # the breakout candle covered again and the old level holding
            g, d = i - m, way_before
            if not d or g < 1:
                continue
            passed = _passed(o, h, l, c, g, d, swings, int(retest_age), reject_body, break_atr * a[g])
            if not passed or not _held(o, h, l, c, i, g, d, passed, retest_tol * a[i - 1], cover, held_wick):
                continue
            if m == 2 and _held(o, h, l, c, i - 1, g, d, passed, retest_tol * a[i - 2], cover, held_wick):
                continue                                             # the first pullback candle had already done it
            extra.append({"i": i, "dir": d, "why": "held"})

        still: list[dict] = []
        answered: set[int] = set()
        for x in levels:                                       # the broken swing levels price may come back to
            d, p = x["dir"], x["price"]
            if i - x["i"] > retest_age:
                continue
            if x["broken"] is None:
                if (c[i] - p) * d > brk_atr * a[i]:
                    x["broken"] = i
            elif (p - c[i]) * d > brk_atr * a[i]:
                continue                                       # closed back through it: it did not hold
            elif not x["left"]:
                x["left"] = bool(((l[i] if d > 0 else h[i]) - p) * d > leave_atr * a[i])
            elif (c[i] - o[i]) * d > 0 and (c[i] - p) * d >= 0 and body[i] >= min_body * rng[i] and body[i] >= reject_atr * a[i - 1]:
                g = _against(o, c, i, d, int(retest_gap))
                if g is not None:
                    reached = l[g:i + 1].min() if d > 0 else h[g:i + 1].max()
                    taken = min(h[g + 1:i + 1].max(), h[g]) - max(l[g + 1:i + 1].min(), l[g])
                    if (reached - p) * d <= retest_tol * a[i - 1] and taken >= cover * rng[g]:
                        answered.add(d)
                        continue                               # a level is answered once
            still.append(x)
        levels = still
        extra.extend({"i": i, "dir": d, "why": "retest"} for d in sorted(answered) if d == way_before)

        for z in live:                                         # 1) what this candle does to the zones already on the chart
            if z["born"] >= i:
                continue
            dem = z["kind"] == "demand"
            own = 1 if dem else -1
            if (z["born"] <= i - 2 and i - z["base"] <= max_age and way_before != own and _weak_bounce(o, h, l, c, i - 1, z, weak_wick)
                    and (c[i] - o[i]) * own < 0 and body[i] >= break_body * rng[i] and body[i] >= break_atr * a[i - 1] and rng[i] <= break_max_atr * a[i - 1]):
                extra.append({"i": i, "dir": -own, "why": "bounce", "lo": z["lo"], "hi": z["hi"]})
            if z["born"] <= i - 2 and i - z["base"] <= max_age and (c[i] - o[i]) * own < 0:
                j = _answer(o, h, l, c, i, z, 0.1 * a[i - 1])
                if j is not None and (c[i] - o[j]) * own < 0 and body[i] >= break_body * rng[i] and body[i] >= break_atr * a[i - 1] and rng[i] <= break_max_atr * a[i - 1]:
                    extra.append({"i": i, "dir": -own, "why": "taken", "lo": z["lo"], "hi": z["hi"]})
            beyond =c[i] < z["lo"] - brk_atr * a[i] if dem else c[i] > z["hi"] + brk_atr * a[i]
            if i - z["base"] > max_age:
                finish(z, i, "expired")
            elif beyond:
                finish(z, i, "broken")
            elif not z["left"]:
                z["left"] = bool(l[i] > z["hi"] + leave_atr * a[i] if dem else h[i] < z["lo"] - leave_atr * a[i])
            else:
                against = c[i] < o[i] if dem else c[i] > o[i]
                tapped = l[i] <= z["hi"] + 0.1 * a[i] if dem else h[i] >= z["lo"] - 0.1 * a[i]        # (a close past the far edge has broken it, above)
                r = z["ref"]
                if against and tapped:
                    z["ref"], z["got"] = i, None                    # the other side's candle reached into the zone: now strength has to show against it
                elif r is not None:
                    if i - r > confirm_within:
                        z["ref"] = None
                    elif c[i] > o[i] if dem else c[i] < o[i]:
                        past = c[i] > h[r] if dem else c[i] < l[r]
                        back = up_wick[i] if dem else dn_wick[i]
                        strong = past and body[i] >= min_body * rng[i] and back <= max_wick * rng[i]
                        firm_first = z["got"] is None and body[i] >= reject_body * rng[i] and body[i] >= reject_atr * a[i - 1] and back <= max_wick * rng[i]        # the first answer, and a firm one
                        z["got"] = (l[i], h[i]) if z["got"] is None else (min(z["got"][0], l[i]), max(z["got"][1], h[i]))        # ground taken back so far
                        covered = min(z["got"][1], h[r]) - max(z["got"][0], l[r]) >= cover * rng[r]      # most of the other side's candle, in one go or in several
                        if strong or covered or firm_first:                                     # none of them: no strength yet, keep waiting
                            z["confirms"].append(i)
                            z["visits"] += 1
                            z["ref"] = None
        live = [z for z in live if z["end"] is None]
        if rejected and i >= 2:
            d = shown.get(i - 1)                              # rejected: that engulfing stands - no new high (low), and it is not taken back
            if d and (c[i] - o[i]) * d < 0 and (c[i] - o[i - 1]) * d > 0 and (l[i] >= min(l[i - 2], l[i - 1]) if d > 0 else h[i] <= max(h[i - 2], h[i - 1])):
                if any(z["kind"] == ("demand" if d > 0 else "supply") and z["born"] < i - 2 and (c[i] >= z["lo"] - brk_atr * a[i] if d > 0 else c[i] <= z["hi"] + brk_atr * a[i]) for z in live):
                    extra.append({"i": i, "dir": d, "why": "rejected"})
            for d in (1, -1):                                 # a candle that takes the whole candle before it back at a zone
                kind = "demand" if d > 0 else "supply"
                if ((c[i - 1] - o[i - 1]) * d < 0 and (c[i] - o[i]) * d > 0 and body[i] >= reject_atr * a[i] and (c[i] > h[i - 1] if d > 0 else c[i] < l[i - 1])
                        and any(z["kind"] == kind and z["born"] < i - 1 and l[i - 1] <= z["hi"] + 0.1 * a[i] and h[i - 1] >= z["lo"] - 0.1 * a[i] for z in live)):
                    shown[i] = d
        for d in (1, -1):                                     # momentum from a zone that still stands
            need = _run(h, l, a, i, d, zones, int(mom_look), mom_atr)
            if need is None or (c[i] - need) * d < 0 or (c[i] - o[i - 1]) * d < 0:        # (the other side has taken the last candle back whole: it is not weak)
                continue
            surge.add((i, d))
            if ((c[i] - o[i]) * d > 0 and (c[i - 1] - o[i - 1]) * d < 0 and body[i] >= reject_body * rng[i] and body[i] >= reject_atr * a[i - 1] and body[i] > body[i - 1]
                    and not any(x["dir"] == d == ways[i - 1] and x["holds"] and i - x["i"] <= pin_within for x in open_pins)):      # (an open pin wick comes first)
                extra.append({"i": i, "dir": d, "why": "momentum"})   # the other side was weak: its candle is taken back whole

        for d in (1, -1):                                     # taken over at the end of a push
            if there == -d:                                    # the old high has been reached and held
                grips[d] = None
                continue
            if grips[d] is None:
                told.discard(d)
            if spoke == -d and d not in told:                  # the filled last candle has the word over a takeover that has said nothing yet
                grips[d] = None
                continue
            if grip and _walled(h[i], l[i], c[i], d, _walls(zones, swings, i, d, int(swing))):
                grips[d] = None                                # run into the last lower high (higher low): no takeover here
                continue
            got = _grip(o, h, l, c, a, i, d, int(grip_look), grip_fall, cover, reject_atr, grip_big) if grip and i and boxes[i - 1] is None and ways[i - 1] == -d else None     # only AGAINST the trend: with it, the other set-ups do the work
            if got is not None and (c[i] - o[i]) * d > 0 and (c[i] - got[1]) * d > 0 and body[i] >= reject_atr * a[i - 1]:
                grips[d], grips[-d] = got[0], None            # the second strong candle, past the first and most of the push's last: they have it
            j = grips[d]
            if j is None:
                continue
            if i - j > mom_look or (c[i] - _keeps(h, l, j, i - 1, d)) * d < 0:
                grips[d] = None
                continue
            if (c[i] - o[i - 1]) * d < 0:                     # the last candle has been taken back whole: not strong on this one
                continue
            surge.add((i, d))
            if (c[i] - o[i]) * d > 0 and (c[i] - (h[i - 1] if d > 0 else l[i - 1])) * d > 0 and body[i] >= min_body * rng[i] and body[i] >= reject_atr * a[i - 1]:
                extra.append({"i": i, "dir": d, "why": "grip"})       # higher highs, strong: with them
                told.add(d)

        if i and body[i] >= depart_atr * a[i]:                 # 2) a strong candle leaving a base
            up = c[i] > o[i]
            j = i - 1
            while j >= 0 and i - j <= 3 and body[j] <= base_atr * a[i]:
                j -= 1
            if j < i - 1:
                lows, highs = l[j + 1:i], h[j + 1:i]
                if (c[i] > highs.max() + brk_atr * a[i]) if up else (c[i] < lows.min() - brk_atr * a[i]):
                    k0 = j + 1 + int(np.argmin(lows) if up else np.argmax(highs))
                    edges = (min(float(lows.min()), float(l[i])), float(highs.max())) if up else (float(lows.min()), max(float(highs.max()), float(h[i])))
                    add("demand" if up else "supply", k0, i, "base", edges=edges)

        for side in ("demand", "supply"):                     # 3) does this candle shift the structure?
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

        if i and engulf_atr > 0 and body[i] >= engulf_atr * a[i] and body[i - 1] >= turn_atr * a[i - 1]:     # 4) a big candle that takes a whole one back: that one is a zone
            d = 1 if c[i] > o[i] else -1
            if (c[i - 1] - o[i - 1]) * d < 0 and (c[i] > h[i - 1] if d > 0 else c[i] < l[i - 1]):
                add("demand" if d > 0 else "supply", i - 1, i, "engulf", edges=(float(l[i - 1]), float(h[i - 1])))

        if wick_x > 0 and i and way_before and ways[i] == way_before and boxes[i - 1] is None and abs(testing[i]) != 1:     # 5) a long wick
            d = _wick_way(o, h, l, c, a, i, way_before, wick_x, wick_other, wick_size)
            if d:
                last = {s["kind"]: s["price"] for s in sorted(swings, key=lambda s: s["i"]) if not s["single"] and s["i"] < i}
                levels_at = [] if d == way_before else list(last.values())          # against the trend: the last swing high and low are in the way too
                if _has_room(h[i], l[i], c[i], d, [z for z in live if z["end"] is None and z["born"] < i], levels_at, wick_room * a[i - 1]):
                    wicks[i] = d
    def sided(i: int, d: int) -> bool:                           # ONE SIDE ONLY: the trend is not against `d` when candle `i` opens, nor when it closes
        return ways[i] != -d and (not i or ways[i - 1] != -d)

    boxed = lambda i: i > 0 and boxes[i - 1] is not None             # SIDEWAYS when candle `i` opened: only the box's edges are traded     # noqa: E731
    quiet = lambda i: abs(testing[i]) == 1 and (not boxed(i) or broke[i] != 0)      # a reversal on trial that has not failed: nothing (a sideways box keeps its edges)     # noqa: E731
    for z in zones:
        d = 1 if z["kind"] == "demand" else -1
        z["confirms"] = [i for i in z["confirms"] if not boxed(i) and not quiet(i) and sided(i, d) and (i, d) not in held_back and (i, -d) not in surge]
    within = lambda i: boxed(i) and boxes[i - 1][1] <= c[i] <= boxes[i - 1][0]      # still inside: a run off a zone may speak; a close outside has to prove itself first    # noqa: E731
    breaking = lambda x: x["why"] == "weak" and abs(testing[x["i"] - 1]) != 1        # the candle that starts the trial, and in its own direction     # noqa: E731
    extra = [x for x in extra if not (quiet(x["i"]) and x["why"] not in ("rejected", "grip") and not breaking(x) and not (x["why"] == "momentum" and within(x["i"]))) and (not boxed(x["i"]) or (x["why"] == "momentum" and within(x["i"]))) and (sided(x["i"], x["dir"]) or x["why"] in ("grip", "weak") or (x["why"] == "momentum" and within(x["i"]))) and (x["why"] == "pin" or (x["i"], x["dir"]) not in held_back)
             and (x["why"] in ("pin", "lower", "turn", "swing", "momentum", "rejected", "weak", "level") or (x["i"], x["dir"]) not in pulling) and (x["why"] == "level" or (x["i"], -x["dir"]) not in surge)
             and (x["why"] == "level" or (x["i"], x["dir"]) not in on_way)]
    wicks = {i: d for i, d in wicks.items() if not (d == ways[i] and (i, -d) in surge)}      # not with the trend while the other side has taken over
    for z in zones:                                                  # a long wick has the last word on its candle
        z["confirms"] = [i for i in z["confirms"] if wicks.get(i, 0) != (-1 if z["kind"] == "demand" else 1)]
    extra = [x for x in extra if wicks.get(x["i"], 0) != -x["dir"]]
    stood = {(x["i"], x["dir"]) for x in extra if x["why"] in ("fill", "swing")}       # a follow-through needs its filled candle to have signalled
    extra = [x for x in extra if x["why"] != "follow" or (x["i"] - 1, x["dir"]) in stood]
    extra += [{"i": i, "dir": d, "why": "edge"} for i in range(1, n) if boxed(i) for d in _at_edges(o, h, l, c, a, i, boxes[i - 1], box_cfg) if (i, -d) not in surge]
    extra += [{"i": i, "dir": d, "why": "wick"} for i, d in wicks.items()]
    swings.sort(key=lambda s: s["i"])
    return {"zones": zones, "swings": swings, "breaks": breaks, "atr": a, "extra": extra, "trend": ways, "levels": levels, "targets": targets, "boxes": boxes, "pins": pins, "pullback": pb, "surge": surge, "shown": shown, "grips": grips, "gap": gap, "told": {d for d in told if grips[d] is not None}}


def watch(df: pd.DataFrame, within: float = 1.0, **params) -> list[dict]:
    """What the candle running NOW (the one after the last of `df`) could confirm, and which zones price is beside. Nearest to price first.

    {dir, lo, hi, level, ref, left, min_body, max_wick, cover, got, first, reject_body, size}: with a `level`, the running candle gives the signal `dir` if it closes in the zone's colour and either closes
    past `level` (CALL above, PUT below) with a body of `min_body` of its range and no more than `max_wick` of it pointing back, or, together with the candles of the zone's
    colour since `ref` (`got` = [lowest, highest] they reached, None if none), covers `cover` of the `ref` candle; `ref` = [t, o, h, l, c] of the candle to be beaten and `left` = how many
    more candles may still do it after this one. `first` = no candle of the zone's colour has answered yet, so a body of `reject_body` of its range and at least `size` (price),
    with no more than `max_wick` pointing back, is enough by itself. level None = price is within `within` ATR of the zone and no candle of the other colour has reached it yet.

    In a SIDEWAYS box only kind 'edge' is listed, one for each edge (`far` = price is more than half of `within` ATR short of where it has to get to): `level` = the edge (`lo`, `hi` = the box), `reach` = where the running candle has to get to,
    `room` = the furthest it may close from the edge's side. It has to reach there, close the trade's way, and either the candle before was the other colour (`turned`) or it has a
    rejection wick of `wick` of its range; `size` and `max_wick` as for a zone.

    Only the trend's side is listed, and `flip` = a candle that closes beyond it turns the trend, so it gives none of these (above it for a PUT, below it for a CALL). Items with kind 'open', 'fill', 'follow', 'break', 'take', 'held' and 'retest' are the other setups.
    'momentum': the run off a live zone goes on: the running candle gives the signal if it closes the run's way past `level` with a body of `body` of its range, at least `size`
    and bigger than `beat` (the candle it takes back). The other side's set-ups carry that run as their `flip`.
    'lower': in a pullback, the running candle gives the signal if it closes against the trend past `level`, the latest swing low (high). 'turn': the pullback ends if the running
    candle is the second one the trend's way (`prior` = the one before was) and closes past `level`, the last lower high. Once a low has broken, only these and the zones are listed.
    'pin': a pin bar's wick is open (`level` = its tip, `ref` = the pin bar, `left` = candles after this one that may still do it): the running candle gives the signal if it gets to
    `reach` and closes against the trend. While the wick holds the side back, nothing else of that side is listed.
    'follow': the candle before filled a pullback; the running one gives the same side again if it closes the trend's colour.
    'weak': the last candle of the trend's colour (`ref`) is weak: the running one gives the signal AGAINST the trend if it closes the other colour at or past `level` (that
    candle's wick end), not beyond `floor` and without reaching `tip` (the old high, `old`, is still ahead). The 'open' item carries the same as `weak`: it gives way there.
    A takeover against the trend (its item, and its `hold` on the others) does not count for a candle that speaks at the old high (`yields_level`), nor, when it has given
    no signal yet, for one that speaks as the filled last candle (`yields`).
    'level': on the way to the old high (`level`) after such a signal: the running candle gives it if it closes against the trend, gets to `reach` and closes no further than
    `floor`. Until it gets there the other items of that side carry `after`: they speak only if the candle gets to `reach`, or
    closes past `past` (away from the old high: the wait is over).
    `unless_weak`: a candle that fills the weak last candle (against the trend, past `line`, not beyond `floor`, `tip` not reached) gives none of these.
    'rejected': the candle before engulfed one at a zone (`lo`, `hi`): the running one gives the signal if it closes the other colour, short of `level` (the engulfing candle's
    open) without going past `cap` (the pair's high for a PUT, its low for a CALL). `ref` = the engulfing candle.
    'open': the running candle fills the `ref` candle (the last one of the trend's colour) if it closes against the trend at or past `level`, the end of `ref`'s wick.
    'held': the running candle makes a pullback hold if the candles since `ref` (the breakout; `got` = what an earlier one reached) cover `cover` of it, reach one of `levels`
    (within `tol`), and it closes back past that level with a rejection wick of `wick` of its range; `counter` = it must also be the other colour than the trade.
    'take': the running candle takes a bounce back if it closes past `level` (the bounce's first open) with that body and no bigger than `max_range`; `ref` = the bounce as one candle. 'retest':`level` = the broken swing, `reach` = the price the candle still has to get to (None if it is
    there already), `ref` = the last candle of the other colour, `got` = the ground the candles since it have covered."""
    if not len(df):
        return []
    cfg = {**DEFAULTS, **params}
    an = analyse(df, **params)
    i = len(df)                                                       # the running candle
    close, atr = float(df["close"].iloc[-1]), float(an["atr"][-1])
    o, h, l, c = (df[k].to_numpy(float) for k in ("open", "high", "low", "close"))
    way = int(an["trend"][-1])
    candle = lambda j: [int(df["t"].iloc[j])] + [float(x[j]) for x in (o, h, l, c)]          # noqa: E731
    out = []
    bars = {}                                   # way -> the close at which a run off a live zone still holds: beyond it nothing of the other side is taken
    for d in (1, -1):
        need = _run(h, l, an["atr"], i, d, an["zones"], int(cfg["mom_look"]), cfg["mom_atr"])
        if need is not None:
            bars[d] = float(max(need, o[-1]) if d > 0 else min(need, o[-1]))
    pinned = [x for x in an["pins"] if x["state"] == "waiting" and x["holds"] and x["dir"] == way and i - x["i"] <= cfg["pin_within"]]
    mom = []
    for d, bar in bars.items():
        if (c[-1] - o[-1]) * d < 0 and not (pinned and d == way):      # the other side has just had a candle: take it back whole and the run goes on
            level = bar
            mom.append({"kind": "momentum", "dir": "CALL" if d > 0 else "PUT", "lo": None, "hi": None, "level": level, "ref": candle(i - 1), "left": 0, "body": cfg["reject_body"],
                        "size": float(cfg["reject_atr"] * atr), "beat": float(abs(c[-1] - o[-1])), "far": bool((level - close) * d > within * atr)})

    holds = dict(bars)                          # way -> past this close the other side still has no say
    took = []                                   # taken over at the end of a push: the next strong candle past the last one's high (low) is with them
    gripped = {}                                # way -> the same hold by a takeover: it lapses if the candle runs into the walls it must not reach
    silent: set[int] = set()                    # ways whose takeover has given no signal yet (or would only begin on the running candle)
    for d, j in (an["grips"].items() if cfg["grip"] and an["boxes"][-1] is None else ()):
        if j is not None and i - j <= cfg["mom_look"]:                  # they have it already: the next strong candle past the last one is with them
            need = _keeps(h, l, j, i - 1, d)
            if d not in an["told"]:
                silent.add(d)
            bar = float(max(need, o[-1]) if d > 0 else min(need, o[-1]))      # (a candle that takes the last one back whole is not strong for them)
            level = float(max(need, h[-1]) if d > 0 else min(need, l[-1]))
        else:                                                           # or the running candle is the second strong one, and takes over
            got = _grip(o, h, l, c, an["atr"], i, d, int(cfg["grip_look"]), cfg["grip_fall"], cfg["cover"], cfg["reject_atr"], cfg["grip_big"]) if int(an["trend"][-1]) == -d else None
            if got is None:
                continue
            level = got[1]
            bar = level                                                 # a candle that takes over gives nothing of the other side
            silent.add(d)
        walls = _walls(an["zones"], an["swings"], i, d, int(cfg["swing"]))
        gripped[d] = {"at": float(bar), "walls": walls}
        took.append({"kind": "momentum", "grip": True, "dir": "CALL" if d > 0 else "PUT", "lo": None, "hi": None, "level": level, "ref": candle(i - 1), "left": 0, "body": cfg["min_body"], "walls": walls,
                     "size": float(cfg["reject_atr"] * atr), "beat": 0.0, "far": bool((level - close) * d > within * atr)})

    filled = None                               # the filled last candle the running one could complete
    got = _fills(o, c, an["atr"], i, way, max(1, int(cfg["fill_run"])), max(1, int(cfg["swing_pull"])), 0.0)
    if got:
        e, m = got
        line = float(l[e] if way > 0 else h[e])                                             # the running candle has to close at or past this wick end
        if all((c[j] - line) * way > 1e-12 for j in range(e + 1, i)):                        # not already done by an earlier candle
            weak = old = None
            if cfg["fill_weak"] and _weak_last(o, h, l, c, an["atr"], e, way, int(cfg["fill_look"]), cfg["fill_wick"], cfg["reject_atr"]) is not None:
                old = _old_level(an["swings"], way, e, line)
                if old is not None and (line - (old + way * cfg["wick_room"] * atr)) * way >= 0:
                    weak = {"floor": float(old + way * cfg["wick_room"] * atr), "tip": float(old + way * cfg["retest_tol"] * atr)}
            filled = {"e": e, "m": m, "line": line, "weak": weak, "old": old}
    gap = an["gap"]                             # on the way to an old high after a weak last candle
    if gap is not None and not (way and gap["dir"] == way and i - gap["i"] <= cfg["fill_wait"]):
        gap = None
    wait = None if gap is None else {"reach": float(gap["price"] + way * cfg["retest_tol"] * atr), "floor": float(gap["price"] - way * cfg["fill_far"] * atr)}
    after = None if gap is None else {"reach": wait["reach"], "past": float(gap["top"])}        # the other set-ups: not before it is there, unless it walks away
    lift = {}                                   # a takeover against the trend gives way to the old high, and, if it has said nothing yet, to the filled last candle
    if filled and way and -way in silent:
        lift["yields"] = {"line": filled["line"], "weak": filled["weak"]}
    if wait:
        lift["yields_level"] = wait
    for x in took:
        if way and x["dir"] == ("PUT" if way > 0 else "CALL"):
            x.update(lift)
    if way and -way in gripped:
        gripped[-way].update(lift)                                                           # ... its own item, and its hold on the others

    def held(items: list[dict]) -> list[dict]:
        for x in items:
            d = 1 if x["dir"] == "CALL" else -1
            if -d in holds:
                x["flip"] = holds[-d] if x.get("flip") is None else (max if d > 0 else min)(x["flip"], holds[-d])
            if -d in gripped:
                x["hold"] = gripped[-d]
        return items
    box = an["boxes"][-1]
    if box:                                                           # SIDEWAYS: nothing but the two edges
        top, bottom, tall = box[0], box[1], box[0] - box[1]
        for d in (1, -1):
            line = bottom if d > 0 else top
            reach, room, free = _edge(h[-1], l[-1], atr, box, d, cfg)
            sweep = bool((reach - line) * d < 0)                    # only a break that fails counts here: price has to go through first
            out.append({"kind": "edge", "dir": "CALL" if d > 0 else "PUT", "lo": bottom, "hi": top, "level": line, "reach": float(reach), "room": float(room), "sweep": sweep,
                        "far": bool((close - (line if sweep else reach)) * d > within * atr / 2), "ref": candle(i - 1), "turned": bool(free or (c[-1] - o[-1]) * d <= 0), "left": 0,
                        "size": float(cfg["range_strong"] * atr), "body": cfg["range_body"], "max_wick": cfg["max_wick"], "wick": cfg["weak_wick"]})
        for w in mom:                                                       # a run off a zone speaks only while price is still inside
            w["inside"] = [float(bottom), float(top)]
        return sorted(held(out) + mom + took, key=lambda w: abs(close - w["level"]))
    d = an["shown"].get(i - 1)
    if cfg["rejected"] and d and i >= 3:
        kind = "demand" if d > 0 else "supply"
        held_by = [z for z in an["zones"] if z["kind"] == kind and z["end"] is None and z["born"] < i - 2]
        if held_by:
            z = min(held_by, key=lambda z: abs(close - (z["lo"] + z["hi"]) / 2))
            edge = z["lo"] - cfg["brk_atr"] * atr if d > 0 else z["hi"] + cfg["brk_atr"] * atr
            out.append({"kind": "rejected", "dir": "CALL" if d > 0 else "PUT", "lo": z["lo"], "hi": z["hi"], "level": float((max if d > 0 else min)(o[-1], edge)),
                        "cap": float(min(l[-2], l[-1]) if d > 0 else max(h[-2], h[-1])), "ref": candle(i - 1), "left": 0})
    if way and any(x["i"] == i - 1 and x["dir"] == way and x["why"] in ("fill", "swing") for x in an["extra"]):
        out.append({"kind": "follow", "dir": "CALL" if way > 0 else "PUT", "lo": None, "hi": None, "level": None, "ref": candle(i - 1), "left": 0})
    if filled:
        out.append({"kind": "open", "dir": "CALL" if way > 0 else "PUT", "lo": None, "hi": None, "level": filled["line"], "weak": filled["weak"], "ref": candle(filled["e"]), "left": int(cfg["swing_pull"]) - filled["m"]})
    for s0, e, m in _legs(o, c, an["atr"], i, way, max(2, int(cfg["swing_run"])), max(1, int(cfg["swing_pull"])), cfg["fill_body"]):
        whole = (c[e] - o[s0]) * way
        if not (m > 1 and (c[e] - c[i - 1]) * way / whole >= cfg["fill_min"]):          # not already done by an earlier candle
            out.append({"kind": "fill", "what": "swing", "dir": "CALL" if way > 0 else "PUT", "lo": None, "hi": None, "level": float(c[e] - way * cfg["fill_min"] * whole),
                        "ref": [int(df["t"].iloc[s0]), float(o[s0]), float(h[s0:e + 1].max()), float(l[s0:e + 1].min()), float(c[e])],           # the run as one candle
                        "left": int(cfg["swing_pull"]) - m, "cover_min": cfg["fill_min"], "cover_max": cfg["fill_max"], "min_body": cfg["swing_body"]})
    ready = []                                                        # falls (rises) deep enough for the running candle to fill
    for x in an["targets"]:
        d, whole = x["dir"], (x["top"] - x["end"]) * -x["dir"]
        if d == way and 2 <= i - x["i"] <= cfg["swing_age"] and whole >= cfg["swing_depth"] * atr:
            ready.append((-d * (x["end"] - d * cfg["fill_min"] * whole), whole, x))
    if ready:                                                         # the nearest one: a candle that reaches any of them reaches it
        _, whole, x = min(ready, key=lambda r: r[0])
        d, s0 = x["dir"], x["i"]
        out.append({"kind": "fill", "what": "swing", "dir": "CALL" if d > 0 else "PUT", "lo": None, "hi": None, "level": float(x["end"] - d * cfg["fill_min"] * whole),
                    "ref": [int(df["t"].iloc[s0]), x["top"], float(h[s0:i].max()), float(l[s0:i].min()), x["end"]],      # the fall as one candle
                    "left": 0, "cover_min": cfg["fill_min"], "cover_max": 99.0, "min_body": cfg["swing_body"]})
    for m in (1, 2):
        g = i - m
        if not way or g < 1:
            continue
        passed = _passed(o, h, l, c, g, way, an["swings"], int(cfg["retest_age"]), cfg["reject_body"], cfg["break_atr"] * an["atr"][g])
        tol = float(cfg["retest_tol"] * atr)
        if not passed or (m == 2 and ((c[g + 1] - o[g + 1]) * way >= 0 or _held(o, h, l, c, i - 1, g, way, passed, cfg["retest_tol"] * an["atr"][i - 2], cfg["cover"], cfg["held_wick"]))):
            continue
        near = min(passed, key=lambda p: abs(close - p))
        out.append({"kind": "held", "dir": "CALL" if way > 0 else "PUT", "lo": None, "hi": None, "level": float(near), "levels": [float(p) for p in passed], "tol": tol,
                    "ref": candle(g), "got": None if m == 1 else [float(l[i - 1]), float(h[i - 1])], "counter": m == 1, "left": 2 - m,
                    "cover": cfg["cover"], "wick": cfg["held_wick"]})
    for x in an["levels"]:
        d, p = x["dir"], x["price"]
        if d != way or not x["left"] or i - x["i"] > cfg["retest_age"]:
            continue
        g = _against(o, c, i, d, int(cfg["retest_gap"]))
        if g is None:
            continue
        reached = None if g is None else float(l[g:i].min() if d > 0 else h[g:i].max())
        reach = float(p + d * cfg["retest_tol"] * atr)                  # how far back the price has to have come
        there = (reached - reach) * d <= 0
        if not there and (reached - reach) * d > 2 * within * atr:
            continue                                                  # too far off for one candle to get there
        got = [float(l[g + 1:i].min()), float(h[g + 1:i].max())] if g + 1 < i else None
        out.append({"kind": "retest", "dir": "CALL" if d > 0 else "PUT", "lo": None, "hi": None, "level": float(p), "reach": None if there else reach, "ref": candle(g), "got": got,
                    "left": 0, "cover": cfg["cover"], "min_body": cfg["min_body"], "size": float(cfg["reject_atr"] * atr)})
    for z in an["zones"]:
        own = 1 if z["kind"] == "demand" else -1
        if (z["end"] is None and i >= 1 and z["born"] <= i - 2 and i - z["base"] <= cfg["max_age"] and way != own and _weak_bounce(o, h, l, c, i - 1, z, cfg["weak_wick"])):
            out.append({"kind": "break", "dir": "PUT" if own > 0 else "CALL", "lo": z["lo"], "hi": z["hi"], "level": None, "ref": candle(i - 1), "left": 0,
                        "min_body": cfg["break_body"], "size": float(cfg["break_atr"] * atr), "max_range": float(cfg["break_max_atr"] * atr)})
        j = _answer(o, h, l, c, i, z, 0.1 * atr) if z["end"] is None and z["born"] <= i - 2 and i - z["base"] <= cfg["max_age"] else None
        if j is not None:
            item = {"kind": "take", "dir": "PUT" if own > 0 else "CALL", "lo": z["lo"], "hi": z["hi"], "level": float(o[j]),
                    "ref": [int(df["t"].iloc[j]), float(o[j]), float(h[j:i].max()), float(l[j:i].min()), float(c[i - 1])],      # the bounce as one candle
                    "left": 0, "min_body": cfg["break_body"], "size": float(cfg["break_atr"] * atr), "max_range": float(cfg["break_max_atr"] * atr)}
            if not any(x["kind"] == "take" and x["dir"] == item["dir"] and x["level"] == item["level"] for x in out):
                out.append(item)                                           # zones lying on each other: said once
        if z["end"] is not None or not z["left"] or i - z["base"] > cfg["max_age"]:
            continue
        dem = z["kind"] == "demand"
        item = {"kind": "zone", "dir": "CALL" if dem else "PUT", "lo": z["lo"], "hi": z["hi"], "level": None, "ref": None, "left": 0, "min_body": cfg["min_body"], "max_wick": cfg["max_wick"], "cover": cfg["cover"], "got": None,
                "first": False, "reject_body": cfg["reject_body"], "size": float(cfg["reject_atr"] * atr)}
        r = z["ref"]
        if r is not None and i - r <= cfg["confirm_within"]:
            row = df.iloc[r]
            item.update(level=float(row["high"] if dem else row["low"]), ref=[int(row["t"])] + [float(row[k]) for k in ("open", "high", "low", "close")], left=int(cfg["confirm_within"] - (i - r)), got=None if z["got"] is None else [float(z["got"][0]), float(z["got"][1])], first=z["got"] is None)
        else:
            lo, hi = (z["lo"], z["hi"] + within * atr) if dem else (z["lo"] - within * atr, z["hi"])
            if not lo <= close <= hi:
                continue
        out.append(item)
    pb = an["pullback"]
    if way and pb["d"] == way:
        if pb["on"]:                                                  # inside the pullback: the other set-ups of this side are held back
            out = [x for x in out if x["kind"] in ("zone", "fill", "rejected")]
        side = "CALL" if way > 0 else "PUT"
        if pb["low"] is not None and pb["lh"] is not None:
            mids = [(z["lo"] + z["hi"]) / 2 for z in an["zones"] if z["end"] is None and z["from"] != "engulf" and z["kind"] == ("demand" if way > 0 else "supply") and (close - (z["lo"] if way > 0 else z["hi"])) * way >= 0]
            floor = float((max if way > 0 else min)(mids)) if mids else None            # closing past it, the zone is giving way: not bought
            out.append({"kind": "lower", "dir": side, "lo": None, "hi": None, "level": float(pb["low"] - way * cfg["brk_atr"] * atr), "floor": floor, "ref": candle(i - 1), "left": 0, "far": bool((close - pb["low"]) * way > within * atr)})
        if pb["on"] and pb["lh"] is not None:
            out.append({"kind": "turn", "dir": side, "lo": None, "hi": None, "level": pb["lh"], "ref": candle(i - 1), "left": 0, "prior": bool((c[-1] - o[-1]) * way > 0),
                        "far": bool((pb["lh"] - close) * way > within * atr)})
    open_pins = [x for x in an["pins"] if x["state"] == "waiting" and x["dir"] == way and i - x["i"] <= cfg["pin_within"]]
    if any(x["holds"] for x in open_pins):                            # the other set-ups of this side would not signal: do not show them
        out = []
    for x in open_pins:
        reach = float(x["tip"] - way * cfg["pin_fill"] * atr)
        out.append({"kind": "pin", "dir": "CALL" if way > 0 else "PUT", "lo": None, "hi": None, "level": x["tip"], "reach": reach, "ref": candle(x["i"]),
                    "far": bool((close - reach) * way > within * atr), "left": int(cfg["pin_within"]) - (i - x["i"])})
    if way:                                                           # ONE SIDE ONLY: the trend's side, and no signal from a candle that closes past `flip`
        state: dict = {}
        _ways(df, cfg, state)
        if state.get("quiet"):                                        # a reversal on trial that has not failed: only a rejection at a zone speaks
            return took + held([x for x in out if x["kind"] == "rejected" and x["dir"] == ("CALL" if way > 0 else "PUT")])
        flip = state.get("flip")
        breaks = next((x["level"] for x in out if x["kind"] == "lower"), None)      # a candle closing past it starts the pullback: the set-ups it holds back give none then
        early = breaks if flip is None else flip if breaks is None else (max if way > 0 else min)(flip, breaks)
        mom = held([{**x, "flip": flip} for x in mom if x["dir"] == ("CALL" if way > 0 else "PUT")])      # against the trend only inside a box
        out = held([{**x, "flip": None if x["kind"] == "rejected" and cfg["prove"] else early if x["kind"] not in ("zone", "fill", "lower", "turn", "pin", "rejected") else flip}
                    for x in out if x["dir"] == ("CALL" if way > 0 else "PUT")])
    if way:
        side = "CALL" if way > 0 else "PUT"
        if wait:                                                       # until price is at the old high, the other set-ups of this side wait with it
            for x in out + mom:
                if x["dir"] == side and x["kind"] != "zone":
                    x["after"] = after
            if not open_pins or not any(x["holds"] for x in open_pins):
                out.append({"kind": "level", "dir": side, "lo": None, "hi": None, "level": float(gap["price"]), **wait, "ref": candle(gap["i"]), "left": int(cfg["fill_wait"]) - (i - gap["i"]), "flip": state.get("flip")})
        if filled and filled["weak"]:                                  # a candle that fills the weak one gives no other set-up of the trend's side
            for x in out + mom:
                if x["dir"] == side and x["kind"] not in ("zone", "open", "level"):
                    x["unless_weak"] = {"line": filled["line"], **filled["weak"]}
        if filled and filled["weak"]:                                  # the one set-up against the trend
            out.append({"kind": "weak", "dir": "PUT" if way > 0 else "CALL", "lo": None, "hi": None, "level": filled["line"], "old": filled["old"], **filled["weak"], "ref": candle(filled["e"]), "left": int(cfg["swing_pull"]) - filled["m"]})
    idle = lambda w: w["kind"] == "zone" and w["level"] is None                 # nothing the running candle can do there yet   # noqa: E731
    at = lambda w: w["level"] if w["level"] is not None else close if w["kind"] != "zone" else w["hi"] if w["dir"] == "CALL" else w["lo"]          # noqa: E731
    out += mom
    out += [x for x in took if not any(y["kind"] == "momentum" and y["dir"] == x["dir"] for y in out)]
    out.sort(key=lambda w: (idle(w), abs(close - at(w))))
    return out


def wick_watch(df: pd.DataFrame, an: dict | None = None, **params) -> dict | None:
    """What THE LONG WICK needs from the candle running NOW (the one after the last of `df`), for whoever holds that candle: None when no wick can speak (switched off, no
    clear trend, a sideways box, a reversal on trial). `trend`, the three shape limits (`x`, `other`, `size` as a price), the zones standing (`supply`, `demand` as
    [lo, hi]), the last swing high and low (`levels`: in the way of a trade against the trend), `room` (price) and `turn`: a close beyond it turns the trend.
    `held` = the other side has taken over: no trade with the trend. `an` = analyse(df, **params), when the caller has it already."""
    cfg = {**DEFAULTS, **params}
    if len(df) < 2 or cfg["wick_x"] <= 0:
        return None
    an = analyse(df, **params) if an is None else an
    way = int(an["trend"][-1])
    if not way or an["boxes"][-1] is not None:
        return None
    state: dict = {}
    _ways(df, cfg, state)
    if state.get("quiet"):
        return None
    atr = float(an["atr"][-1])
    last = {s["kind"]: float(s["price"]) for s in sorted(an["swings"], key=lambda s: s["i"]) if not s["single"]}
    standing = lambda kind: [[z["lo"], z["hi"]] for z in an["zones"] if z["end"] is None and z["kind"] == kind]        # noqa: E731
    flip = state.get("flip")
    return {"trend": way, "x": float(cfg["wick_x"]), "other": float(cfg["wick_other"]), "size": float(cfg["wick_size"] * atr), "room": float(cfg["wick_room"] * atr),
            "held": (len(df) - 1, -way) in an["surge"],                                             # the other side has taken over: nothing with the trend
            "supply": standing("supply"), "demand": standing("demand"), "levels": list(last.values()), "turn": None if flip is None else float(flip)}


def near_zone(df: pd.DataFrame, within: float = 1.0, **params) -> bool:
    """Is price beside a zone or a sideways edge that could still signal (or has a candle waiting to be beaten)? Then this chart is worth waiting on."""
    return any(not w.get("far") for w in watch(df, within, **params))


def compute(df: pd.DataFrame, **params) -> SimpleNamespace:
    an = analyse(df, **params)
    n = len(df)
    out = {f: np.zeros(n) if f in ("call", "put") else np.full(n, np.nan) for f in FIELDS}
    for z in an["zones"]:
        side, p = ("call", "dz") if z["kind"] == "demand" else ("put", "sz")
        for i in z["confirms"]:
            out[side][i] = 1
            out[p + "_lo"][i], out[p + "_hi"][i] = z["lo"], z["hi"]
    for x in an["extra"]:
        side = "call" if x["dir"] > 0 else "put"
        out[side][x["i"]] = 1
        if "lo" in x:                                                # a failed bounce: the zone that gave way (demand for a PUT, supply for a CALL)
            p = "dz" if x["dir"] < 0 else "sz"
            out[p + "_lo"][x["i"]], out[p + "_hi"][x["i"]] = x["lo"], x["hi"]
    both = (out["call"] == 1) & (out["put"] == 1)             # strength both ways on one candle is indecision
    out["call"][both] = out["put"][both] = 0
    return SimpleNamespace(**{f: pd.Series(v, df.index) for f, v in out.items()})
