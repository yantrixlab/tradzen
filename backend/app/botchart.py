"""One bot trade on its chart, for the Bot page: the candles around it, where it was entered and where it ended, and what the strategy sees on the candle that gave the
signal. Read-only.

The candles are the server's own (shared history plus what is still in memory). The bot judged the chart on the user's screen at the time, and the zone strategy is read
here again with today's rules, so the page says both what the bot recorded then and what the re-reading finds now."""
from __future__ import annotations

import json
import re

from . import evaluator, shiftzones, traptrade
from .candles import Series

SIG = re.compile(r"^c(\d+)-(\d+)-(\d+)$")        # a signal judged on the user's own chart: strategy, timeframe, open time of the signal candle
BEFORE, AFTER = 70, 10                           # candles shown ahead of the signal candle and after the trade's end

# The words for each set-up of Structure Shift Zones (the keys are shiftzones' `why`, plus "zone"); what each needs is written out in shiftzones.py.
WHY = {
    "zone": "Price came back to a demand / supply zone and a candle of the zone's colour confirmed it: a strong rejection, a close past the touch candle, or covering it with wicks.",
    "turn": "A turn at a level.",
    "lower": "A lower high (higher low) was broken.",
    "pin": "A pin bar's wick was filled: the trend's side took the whole wick back.",
    "fill": "The last candle, or the whole last swing, was taken back by candles of the other colour.",
    "swing": "A broken swing level was answered by a candle of the trend's colour.",
    "follow": "The pullback was filled and the trend's side answered with the next candle.",
    "held": "A breakout held: the breakout candle was covered again while the old level held.",
    "retest": "A broken swing level was come back to and answered.",
    "bounce": "A weak bounce from a zone failed: one firm candle closed through it.",
    "taken": "A bounce from a zone was taken back whole by one firm candle.",
    "rejected": "Rejected at a zone: after an engulfing candle there, the other side made no new high (low) and did not take it back.",
    "momentum": "Momentum: price ran off a live zone and a weak candle of the other side was taken back whole.",
    "grip": "Buyers (sellers) took over: strong candles with higher highs (lower lows) at the end of a push.",
    "edge": "A sideways box: a strong candle showed strength at one edge.",
    "broke": "A sharp move ended in a poor candle, and this one closed past its far end (below its low at a top, above its high at a bottom), so the trade goes with the break.",
    "line": "A set-up pointed against where price is going (price on one side of the 9-candle average, which slopes that way), so it is turned round and given with the move.",
    "wick": "A long wick: 3x the body or more on one side with little on the other. Upper = CALL, lower = PUT; against the trend only on a pullback candle.",
}


def trade_of(db, sig: str) -> dict | None:
    r = db.execute("SELECT data FROM bot_log WHERE kind='trade' AND key=?", (sig,)).fetchone()
    return json.loads(r[0]) if r else None


def decision_of(db, sig: str) -> dict | None:
    """The decision that placed the trade, with the bot's full explanation (the trade row keeps one short line)."""
    for (data,) in db.execute("SELECT data FROM bot_log WHERE kind='decision' AND key>=? AND key<? ORDER BY ts DESC", (sig + "|", sig + "}")):
        d = json.loads(data)
        if d.get("action") == "trade":
            return {"why": d.get("why"), "explain": d.get("explain"), "note": d.get("note")}
    return None


def signal_of(engine, trade: dict) -> tuple[int, int, int | None]:
    """(timeframe, open time of the signal candle, strategy id) of the signal a trade followed."""
    sig = str(trade.get("sig") or "")
    by_name = next((i for i, n in engine.names.items() if n == trade.get("strategy")), None)
    m = SIG.match(sig)
    if m:
        return int(m.group(2)), int(m.group(3)), int(m.group(1))
    if sig.isdigit():                                                                        # a signal of the server's own feed
        r = engine.db.execute("SELECT tf, basis_t, strategy_id, symbol FROM signals WHERE id=?", (int(sig),)).fetchone()
        if r and r[3] == trade.get("symbol"):
            return int(r[0]), int(r[1]), r[2]
    tf = int(trade.get("tf") or 60)
    return tf, int((trade["ts"] + 3) // tf * tf) - tf, by_name                              # +3 s: an entry just before the open belongs to the candle about to open


def candles_of(engine, symbol: str, tf: int, first: int, last: int) -> list[list[float]]:
    """[t, o, h, l, c] from `first` to `last` (open times), oldest first: stored history, then what is still in memory, then the candle being built."""
    found = {int(r[0]): list(r) for r in engine.db.execute("SELECT ts, o, h, l, c FROM candles WHERE symbol=? AND tf=? AND ts BETWEEN ? AND ? ORDER BY ts", (symbol, tf, first, last))}
    held = engine.series.get((symbol, tf))
    for t, r in (held.rows.items() if held else ()):
        if first <= t <= last:
            found[int(t)] = [int(t), r["o"], r["h"], r["l"], r["c"]]
    now = engine.open.get((symbol, tf))
    if now and first <= now["t"] <= last:
        found.setdefault(int(now["t"]), [int(now["t"]), now["o"], now["h"], now["l"], now["c"]])
    return [found[t] for t in sorted(found)]


def broker_match(db, trade: dict) -> dict | None:
    """The broker's own record of the same order (same pair and side, opened within 10 s of the press): its entry and exit prices are the exact ones."""
    demo = "is_demo = 1" if trade.get("account") == "demo" else "COALESCE(is_demo, 0) = 0"
    rows = db.execute(f"SELECT open_price, close_price, open_t, close_t, amount FROM broker_trades WHERE symbol=? AND direction=? AND open_t BETWEEN ? AND ? AND {demo}",
                      (trade["symbol"], trade["side"], trade["ts"] - 10, trade["ts"] + 10)).fetchall()
    if not rows:
        return None
    r = min(rows, key=lambda r: (abs((r[4] or 0) - trade["stake"]) > 0.005, abs(r[2] - trade["ts"])))
    return {"open_price": r[0], "close_price": r[1], "open_t": r[2], "close_t": r[3]}


def _at(candles: list[list[float]], t: float, tf: int) -> list[float] | None:
    return next((c for c in reversed(candles) if c[0] <= t < c[0] + tf), None)


def _facts(o: float, h: float, l: float, c: float, atr: float) -> dict:
    body, up, down = abs(c - o), h - max(o, c), min(o, c) - l
    bodies = lambda w: None if body <= 0 else round(w / body, 1)                             # noqa: E731
    return {"colour": "green" if c > o else "red" if c < o else "doji", "open": o, "high": h, "low": l, "close": c,
            "upper_x": bodies(up), "lower_x": bodies(down), "body_share": round(body / (h - l), 2) if h > l else 0.0, "size": round((h - l) / atr, 2) if atr > 0 else None}


def read_trap(rows: list[dict], df) -> dict:
    """Trap Trading on the signal candle (the last of `rows`), in the shape of the zone reading: its lines are the zones, its trend the structure it trades with."""
    an = traptrade.analyse(df)
    i = len(rows) - 1
    o, h, l, c = (float(df[k].iloc[i]) for k in ("open", "high", "low", "close"))
    atr = float(an["atr"][i])
    found = [x for x in an["signals"] if x["i"] == i]
    standing = [z for z in an["lines"] if z["born"] <= i and i - z["born"] <= traptrade.DEFAULTS["keep"]]
    above = min((z["lo"] for z in standing if z["lo"] > c), default=None)
    below = max((z["hi"] for z in standing if z["hi"] < c), default=None)
    zones = [{"kind": "supply" if z["lo"] > c else "demand", "lo": z["lo"], "hi": z["hi"], "t0": rows[z["from"]]["t"], "born": rows[z["born"]]["t"], "from": "line",
              "visits": len(z["turned"]), "answered": any(z["lo"] <= x["price"] <= z["hi"] for x in found)} for z in standing]
    return {
        "ok": True, "trap": True, "trend": int(an["trend"][i]), "sideways": None,
        "read": None if not found else "CALL" if found[0]["dir"] > 0 else "PUT",
        "setups": [{"key": f"trap-{x['why']}", "dir": "CALL" if x["dir"] > 0 else "PUT", "text": traptrade.WHY[x["why"]]} for x in found],
        "candle": _facts(o, h, l, c, atr), "zones": zones, "swings": [], "breaks": [],
        "room": {"supply_above": above, "demand_below": below,
                 "up": None if above is None or atr <= 0 else round((above - c) / atr, 1), "down": None if below is None or atr <= 0 else round((c - below) / atr, 1)},
    }


def read_zones(engine, strategy_id: int | None, symbol: str, tf: int, basis: int) -> dict | None:
    """What the strategy sees on the signal candle: Structure Shift Zones' zones, or Trap Trading's lines. None for a strategy that is built on neither."""
    d = engine.strategies.get(strategy_id) or (engine.repo.get(strategy_id) if strategy_id else None)
    spec = (d or {}).get("spec") or {}
    kind = next((it.get("type") for it in spec.get("indicators", []) if it.get("type") in ("shift", "trap")), None)
    if kind is None:
        return None
    look = evaluator.lookback(spec)
    series = Series()
    for t, o, h, l, c in candles_of(engine, symbol, tf, basis - (look + 60) * tf, basis):
        series.put({"t": int(t), "o": o, "h": h, "l": l, "c": c, "n": 1})
    rows = series.bridged_tail(tf)[0][-look:]
    if len(rows) < 30 or rows[-1]["t"] != basis:
        return {"ok": False, "why": "The server does not hold enough candles up to the signal candle to read the strategy again."}
    df = evaluator.build_df(rows)
    if kind == "trap":
        return read_trap(rows, df)
    an = shiftzones.analyse(df)
    i = len(rows) - 1
    t = lambda k: rows[k]["t"]                                                               # noqa: E731
    o, h, l, c = (float(df[k].iloc[i]) for k in ("open", "high", "low", "close"))
    atr = float(an["atr"][i])
    found = [(x["why"], x["dir"]) for x in an["extra"] if x["i"] == i]
    found += [("zone", 1 if z["kind"] == "demand" else -1) for z in an["zones"] if i in z["confirms"]]
    sides = {d_ for _, d_ in found}
    standing = [z for z in an["zones"] if z["base"] <= i and (z["end"] is None or z["end"] >= i)]
    first = max(0, i - BEFORE)
    labelled, last = [], {}
    for s in an["swings"]:
        before = last.get(s["kind"])
        label = "" if before is None else ("HH" if s["price"] > before else "LH") if s["kind"] == "high" else ("HL" if s["price"] > before else "LL")
        last[s["kind"]] = s["price"]
        if s["i"] >= first:
            labelled.append({"t": t(s["i"]), "kind": s["kind"], "price": s["price"], "label": label})
    above = min((z["lo"] for z in standing if z["kind"] == "supply" and z["lo"] > c), default=None)
    below = max((z["hi"] for z in standing if z["kind"] == "demand" and z["hi"] < c), default=None)
    box = an["boxes"][i]
    return {
        "ok": True,
        "trend": int(an["trend"][i]),
        "sideways": None if box is None else {"top": box[0], "bottom": box[1], "t0": t(box[2])},
        "read": None if len(sides) != 1 else "CALL" if sides == {1} else "PUT",
        "setups": [{"key": k, "dir": "CALL" if d_ > 0 else "PUT", "text": WHY.get(k, k)} for k, d_ in dict.fromkeys(found)],
        "candle": _facts(o, h, l, c, atr),
        "zones": [{"kind": z["kind"], "lo": z["lo"], "hi": z["hi"], "t0": t(z["base"]), "born": t(z["born"]), "from": z["from"], "visits": z["visits"], "answered": i in z["confirms"]} for z in standing],
        "swings": labelled,
        "breaks": [{"t0": t(b["from"]), "t1": t(b["i"]), "price": b["price"], "dir": b["dir"]} for b in an["breaks"] if first <= b["i"] <= i],
        "room": {"supply_above": above, "demand_below": below,
                 "up": None if above is None or atr <= 0 else round((above - c) / atr, 1), "down": None if below is None or atr <= 0 else round((c - below) / atr, 1)},
    }


def build(engine, db, sig: str) -> dict | None:
    """Everything the chart of one bot trade shows; None when this account has no such trade. `db`: that account's own database."""
    trade = trade_of(db, sig)
    if not trade:
        return None
    tf, basis, sid = signal_of(engine, trade)
    broker = broker_match(db, trade)
    end = (broker or {}).get("close_t") or trade.get("closed") or (trade["ts"] + trade["sec"] if trade.get("sec") else basis + 2 * tf)
    candles = candles_of(engine, trade["symbol"], tf, basis - BEFORE * tf, int(end // tf * tf) + AFTER * tf)

    start = (broker or {}).get("open_t") or trade["ts"]
    inside = _at(candles, start + 3, tf)
    if broker and broker["open_price"]:
        entry = {"price": broker["open_price"], "source": "broker"}
    elif trade.get("price"):
        entry = {"price": trade["price"], "source": "bot"}
    else:                                                                                   # an older trade: the nearest the candles can say
        entry = {"price": None if not inside else inside[1] if start + 3 - inside[0] < tf / 2 else inside[4], "source": "candle"}
    last = _at(candles, end - 0.5, tf)
    if broker and broker["close_price"]:
        exit_ = {"price": broker["close_price"], "source": "broker"}
    else:
        exit_ = {"price": last[4] if last and trade["status"] in ("win", "loss", "refund") else None, "source": "candle"}

    d = engine.repo.get(sid) if sid else None
    return {"trade": trade, "decision": decision_of(db, sig), "strategy": {"id": sid, "name": trade.get("strategy") or (d or {}).get("name") or "", "description": (d or {}).get("description") or ""},
            "tf": tf, "signal_t": basis, "start_t": start, "end_t": end, "entry": entry, "exit": exit_, "candles": candles,
            "analysis": read_zones(engine, sid, trade["symbol"], tf, basis)}
