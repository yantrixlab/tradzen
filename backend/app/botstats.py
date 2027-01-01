"""The Bot page's analytics: streaks, stakes, pairs, days, hours, direction and timing over finished trades. Pure reading; nothing here trades or changes a record.

Two sources share one shape. "bot": what the extension reported (botlog.py), one trade per signal. "quotex": every order seen on the user's Quotex account
(broker_trades.py), where the same trade is often clicked several times: clicks on one pair and direction, opened before the first had closed, are joined into
one entry. Streaks, pairs and days count entries; `raw` keeps the click-by-click streaks.
"""
from __future__ import annotations

import json
import re
import statistics
import time
from collections import Counter
from datetime import datetime, timedelta, timezone

from .botlog import STRATEGY_SQL, break_even
from .stats_util import wilson

MAX_ROWS = 5000
DONE = ("win", "loss", "draw")
STAKE_STEPS = (1, 2.5, 6, 13, 30, 50)         # stake bands as multiples of the usual first stake: with a first stake of 100 that is 100, 250, 600, 1300, 3000, 5000
CHART_SIG = re.compile(r"^c\d+-(\d+)-(\d+)$")   # the signal id of a chart signal: strategy, timeframe, open time of the signal candle
STEP_IN_WHY = re.compile(r"\bstep (\d+)\b")


def _num(v):
    return float(v) if isinstance(v, (int, float)) and not isinstance(v, bool) else None


def pretty(symbol: str) -> str:
    """EURNZD_otc -> EUR/NZD (OTC): for a pair the price feed has never named."""
    base = symbol.replace("_otc", "")
    return f"{base[:3]}/{base[3:]}" + (" (OTC)" if symbol.endswith("_otc") else "") if len(base) == 6 and base.isalpha() else symbol


# ------------------------------------------------------------------ rows
def bot_rows(db, account: str = "all", since: float | None = None, until: float | None = None, strategy: str = "") -> tuple[list[dict], dict]:
    q, args = "SELECT data FROM bot_log WHERE kind='trade'", []
    if strategy:
        q += " AND " + STRATEGY_SQL + "=?"; args.append(strategy)
    if account in ("demo", "live"):
        q += " AND account=?"; args.append(account)
    if since:
        q += " AND ts>=?"; args.append(since)
    if until:
        q += " AND ts<?"; args.append(until)
    q += " ORDER BY ts DESC LIMIT ?"; args.append(MAX_ROWS)
    rows, other = [], Counter()
    for (data,) in db.execute(q, args):
        t = json.loads(data)
        status = "draw" if t["status"] == "refund" else t["status"]
        if status not in DONE:
            other["open" if status == "open" else "unconfirmed"] += 1
            continue
        sig = CHART_SIG.match(str(t.get("sig") or ""))
        delay = None
        if sig:
            tf, opened = int(sig.group(1)), int(sig.group(2))
            d = t["ts"] - (opened + tf)                       # seconds from the open of the trade candle to the press
            delay = round(d, 1) if -tf / 2 < d < tf * 2 else None
        step = t.get("step")
        if step is None:
            m = STEP_IN_WHY.search(t.get("why") or "")
            step = int(m.group(1)) if m else 0
        sec = t.get("sec")
        if sec is None and t.get("closed"):
            sec = t["closed"] - t["ts"]
        rows.append({"ts": t["ts"], "closed": t.get("closed"), "symbol": t["symbol"], "name": t.get("name") or t["symbol"], "side": t.get("side"), "stake": t["stake"],
                     "payout": t.get("payout"), "status": status, "net": t.get("net") or 0.0, "strategy": t.get("strategy") or "unknown", "step": int(step),
                     "sec": sec, "delay": delay, "trend": t.get("trend"), "setup": t.get("setup") or None, "clicks": 1})
    return rows, {"open": other["open"], "unconfirmed": other["unconfirmed"]}


def quotex_rows(db, account: str = "all", since: float | None = None, names: dict[str, str] | None = None, until: float | None = None) -> tuple[list[dict], dict]:
    where, args = ["hidden = 0"], []
    if account == "live":
        where.append("COALESCE(is_demo, 0) = 0")
    elif account == "demo":
        where.append("is_demo = 1")
    if since:
        where.append("COALESCE(open_t, first_seen) >= ?"); args.append(since)
    if until:
        where.append("COALESCE(open_t, first_seen) < ?"); args.append(until)
    names = names or {}
    rows, other = [], Counter()
    for symbol, side, amount, ts, close_t, payout, profit, status in db.execute(
            "SELECT symbol, direction, amount, COALESCE(open_t, first_seen), close_t, payout, profit, status FROM broker_trades "
            f"WHERE {' AND '.join(where)} ORDER BY COALESCE(open_t, first_seen) DESC LIMIT {MAX_ROWS}", args):
        if status not in DONE:
            other["open" if status == "open" else "unconfirmed"] += 1
            continue
        amount = _num(amount)
        if not amount or ts is None:
            continue
        rows.append({"ts": ts, "closed": close_t, "symbol": symbol or "?", "name": names.get(symbol) if names.get(symbol, symbol) != symbol else pretty(symbol or "?"), "side": side if side in ("CALL", "PUT") else None,
                     "stake": amount, "payout": _num(payout), "status": status, "net": _num(profit) or 0.0, "strategy": None, "step": None,
                     "sec": close_t - ts if close_t else None, "delay": None, "trend": None, "setup": None, "clicks": 1})
    return rows, {"open": other["open"], "unconfirmed": other["unconfirmed"]}


def join_clicks(rows: list[dict]) -> list[dict]:
    """Clicks on one pair and direction, opened before the first of them had closed, are one trade clicked several times."""
    out: list[dict] = []
    live: dict[tuple, dict] = {}
    for r in sorted(rows, key=lambda r: r["ts"]):
        key = (r["symbol"], r["side"])
        e = live.get(key)
        if e is not None and e["closed"] and r["ts"] < e["closed"]:
            paid = e["stake"] + r["stake"]
            if r["payout"] is not None:
                e["payout"] = r["payout"] if e["payout"] is None else (e["payout"] * e["stake"] + r["payout"] * r["stake"]) / paid
            e["stake"], e["net"], e["clicks"] = paid, e["net"] + r["net"], e["clicks"] + 1
            e["status"] = "win" if e["net"] > 1e-9 else "loss" if e["net"] < -1e-9 else "draw"
        else:
            e = live[key] = dict(r)
            out.append(e)
        r["entry"] = id(e)                       # which entry this click went into
    return out


# ------------------------------------------------------------------ sums
def group(rows: list[dict]) -> dict:
    wins = sum(1 for r in rows if r["status"] == "win")
    losses = sum(1 for r in rows if r["status"] == "loss")
    decided = wins + losses
    pays = [r["payout"] for r in rows if r["payout"] and r["status"] != "draw"]
    be = break_even(sum(pays) / len(pays)) if pays else None
    lo = hi = verdict = None
    if decided:
        lo, hi = wilson(wins, decided)
        if be is not None:
            verdict = "above" if lo > be else "below" if hi < be else "unclear"
    return {"entries": len(rows), "wins": wins, "losses": losses, "draws": len(rows) - decided, "win_rate": wins / decided if decided else None, "lo": lo, "hi": hi,
            "break_even": be, "verdict": verdict, "staked": round(sum(r["stake"] for r in rows), 2), "net": round(sum(r["net"] for r in rows), 2)}


def runs(rows: list[dict]) -> list[dict]:
    """Winning and losing streaks in time order. A draw is a refund: it neither adds to a streak nor breaks one."""
    out: list[dict] = []
    for r in rows:
        if r["status"] == "draw":
            continue
        if not out or out[-1]["kind"] != r["status"]:
            out.append({"kind": r["status"], "rows": []})
        out[-1]["rows"].append(r)
    return out


def _max_run(streaks: list[dict], kind: str) -> int:
    return max((len(s["rows"]) for s in streaks if s["kind"] == kind), default=0)


def _describe(s: dict) -> dict:
    rows = s["rows"]
    return {"len": len(rows), "from": rows[0]["ts"], "to": rows[-1]["ts"], "pairs": list(dict.fromkeys(r["name"] for r in rows))[:4],
            "first_stake": round(rows[0]["stake"], 2), "max_stake": round(max(r["stake"] for r in rows), 2), "net": round(sum(r["net"] for r in rows), 2)}


def streak_report(rows: list[dict]) -> dict:
    all_runs = runs(rows)
    out: dict = {"histogram": [], "series": [[s["rows"][0]["ts"], len(s["rows"]) if s["kind"] == "win" else -len(s["rows"])] for s in all_runs][-400:]}
    for kind in ("win", "loss"):
        lens = [len(s["rows"]) for s in all_runs if s["kind"] == kind]
        out[kind] = {"max": max(lens, default=0), "min": min(lens, default=0), "avg": round(sum(lens) / len(lens), 2) if lens else 0,
                     "median": statistics.median(lens) if lens else 0, "count": len(lens)}
        longest = sorted((s for s in all_runs if s["kind"] == kind), key=lambda s: (-len(s["rows"]), s["rows"][0]["ts"]))[:8]
        out[f"longest_{kind}"] = [_describe(s) for s in longest]
    for n in range(1, max(out["win"]["max"], out["loss"]["max"]) + 1):
        out["histogram"].append({"len": n, **{k: sum(1 for s in all_runs if s["kind"] == k and len(s["rows"]) == n) for k in ("win", "loss")}})
    costs = []
    for n in range(1, out["loss"]["max"] + 1):
        same = [s for s in all_runs if s["kind"] == "loss" and len(s["rows"]) == n]
        if same:
            lost = [-sum(r["net"] for r in s["rows"]) for s in same]
            costs.append({"len": n, "count": len(same), "total": round(sum(lost), 2), "min": round(min(lost), 2), "avg": round(sum(lost) / len(lost), 2),
                          "max": round(max(lost), 2), "max_stake": round(max(r["stake"] for s in same for r in s["rows"]), 2)})
    out["loss_costs"] = costs
    out["loss_runs"] = [[len(s["rows"]), round(-sum(r["net"] for r in s["rows"]), 2), s["rows"][0]["ts"]] for s in all_runs if s["kind"] == "loss"][-400:]
    return out


def click_runs(rows: list[dict], each: int = 4) -> list[dict]:
    """The longest click-by-click runs of each kind, with how many separate entries they really were."""
    all_runs, out = runs(rows), []
    for kind in ("win", "loss"):
        for s in sorted((s for s in all_runs if s["kind"] == kind), key=lambda s: (-len(s["rows"]), s["rows"][0]["ts"]))[:each]:
            stakes = [r["stake"] for r in s["rows"]]
            out.append({"kind": kind, "len": len(s["rows"]), "entries": len({r["entry"] for r in s["rows"]}), "from": s["rows"][0]["ts"], "to": s["rows"][-1]["ts"],
                        "stake_min": round(min(stakes), 2), "stake_max": round(max(stakes), 2), "net": round(sum(r["net"] for r in s["rows"]), 2)})
    return out


def after_losses(rows: list[dict], upto: int = 6) -> list[dict]:
    """How the trade that followed exactly k losses in a row did."""
    tally = {k: [0, 0] for k in range(1, upto + 1)}
    run = 0
    for r in rows:
        if r["status"] == "draw":
            continue
        if run in tally:
            tally[run][0] += 1
            tally[run][1] += r["status"] == "win"
        run = run + 1 if r["status"] == "loss" else 0
    return [{"k": k, "n": n, "wins": w} for k, (n, w) in tally.items() if n]


def usual_stake(rows: list[dict]) -> float:
    """The stake a run starts from: the most common one among trades that are not a recovery step."""
    first = [round(r["stake"], 2) for r in rows if not r["step"]] or [round(r["stake"], 2) for r in rows]
    top = Counter(first).most_common(1)
    return top[0][0] if top and top[0][1] > 1 else (statistics.median(first) if first else 0.0)


def stake_report(rows: list[dict]) -> dict:
    base = usual_stake(rows)
    bands = []
    if base > 0:
        edges = [round(base * k, 2) for k in STAKE_STEPS]
        for lo, hi in zip([0.0, *edges], [*edges, None]):
            inside = [r for r in rows if r["stake"] > lo and (hi is None or r["stake"] <= hi)]
            if inside:
                bands.append({"from": lo, "to": hi, **group(inside)})
    after = [(a, b) for a, b in zip(rows, rows[1:]) if a["status"] == "loss"]
    ratios = [b["stake"] / a["stake"] for a, b in after if b["stake"] > a["stake"] * 1.001]
    flat = sum(base * (r["payout"] or 0) / 100 if r["status"] == "win" else -base for r in rows if r["status"] != "draw")
    return {"base": base, "bands": bands, "flat_net": round(flat, 2),
            "recovery": {"losses": len(after), "bigger": len(ratios), "ratio": round(statistics.median(ratios), 2) if ratios else None}}


def _spread(values: list[float]) -> dict | None:
    if not values:
        return None
    return {"max": round(max(values), 2), "min": round(min(values), 2), "avg": round(sum(values) / len(values), 2), "median": round(statistics.median(values), 2)}


def curve(rows: list[dict], points: int = 500) -> tuple[list[list[float]], float, dict | None]:
    """Running profit and loss, the deepest fall from a high, and the lowest point. Long histories are thinned, keeping every bucket's highest and lowest."""
    total = peak = drop = 0.0
    out, low = [], None
    for r in rows:
        total += r["net"]
        peak = max(peak, total)
        drop = max(drop, peak - total)
        out.append([r["ts"], round(total, 2)])
        if low is None or total < low["net"]:
            low = {"t": r["ts"], "net": round(total, 2)}
    if len(out) > points:
        size = len(out) / (points / 2)
        thin, i = [], 0.0
        while int(i) < len(out):
            part = out[int(i):int(i + size)] or out[int(i):int(i) + 1]
            thin += sorted({id(p): p for p in (min(part, key=lambda p: p[1]), max(part, key=lambda p: p[1]))}.values(), key=lambda p: p[0])
            i += size
        if thin[-1] is not out[-1]:
            thin.append(out[-1])
        out = thin
    return out, round(drop, 2), low


def _by(rows: list[dict], key, order: list[str] | None = None) -> list[dict]:
    found: dict[str, list[dict]] = {}
    for r in rows:
        k = key(r)
        if k is not None:
            found.setdefault(k, []).append(r)
    names = [k for k in order if k in found] if order else sorted(found, key=lambda k: -len(found[k]))
    return [{"key": k, **group(found[k])} for k in names]


DELAYS = ["Before the close", "0-2 s after the open", "3-5 s after", "6-15 s after", "Later than 15 s"]
EXPIRIES = ["Up to 30 seconds", "About 1 minute", "Longer"]
TRENDS = ["With the trend", "Against the trend", "No clear trend"]


def _delay(r):
    d = r["delay"]
    return None if d is None else DELAYS[0] if d < 0 else DELAYS[1] if d <= 2.5 else DELAYS[2] if d <= 5.5 else DELAYS[3] if d <= 15 else DELAYS[4]


def _expiry(r):
    s = r["sec"]
    return None if not s or s <= 0 else EXPIRIES[0] if s <= 35 else EXPIRIES[1] if s <= 90 else EXPIRIES[2]


def _trend(r):
    t = r["trend"]
    if t is None or r["side"] is None:
        return None
    return TRENDS[2] if t == 0 else TRENDS[0] if (t > 0) == (r["side"] == "CALL") else TRENDS[1]


def build(rows: list[dict], other: dict, tz_min: int = 0, now: float | None = None) -> dict:
    """rows: finished trades, any order. The whole report."""
    now = time.time() if now is None else now
    tz = timezone(timedelta(minutes=max(-840, min(840, tz_min))))
    raw = sorted(rows, key=lambda r: r["ts"])
    entries = join_clicks(raw) if any(r["strategy"] is None for r in raw) else raw
    out: dict = {"now": now, "counts": {"clicks": len(raw), "entries": len(entries), "open": other.get("open", 0), "unconfirmed": other.get("unconfirmed", 0)}}
    if not entries:
        return {**out, "kpi": None}

    when = lambda r: datetime.fromtimestamp(r["ts"], tz)          # noqa: E731
    all_runs = runs(entries)
    equity, drawdown, low = curve(entries)
    won = sum(r["net"] for r in entries if r["net"] > 0)
    lost = -sum(r["net"] for r in entries if r["net"] < 0)
    total = group(entries)
    best = max(entries, key=lambda r: r["net"])
    out["kpi"] = {**total, "profit_factor": round(won / lost, 2) if lost else None, "expectancy": round(total["net"] / len(entries), 2),
                  "max_drawdown": drawdown, "lowest": low, "from": entries[0]["ts"], "to": entries[-1]["ts"],
                  "best": {"net": round(best["net"], 2), "stake": round(best["stake"], 2), "name": best["name"], "t": best["ts"]} if best["net"] > 0 else None,
                  "current": {"kind": all_runs[-1]["kind"], "n": len(all_runs[-1]["rows"])} if all_runs else None}
    out["equity"] = equity
    out["streaks"] = streak_report(entries)
    out["raw_streaks"] = streak_report(raw) if len(raw) > len(entries) else None
    out["raw_runs"] = click_runs(raw) if len(raw) > len(entries) else []
    out["after_losses"] = after_losses(entries)
    out["stakes"] = stake_report(entries)

    pairs = []
    for p in _by(entries, lambda r: r["name"]):
        mine = [r for r in entries if r["name"] == p["key"]]
        streaks = runs(mine)
        pairs.append({**p, "max_win": _max_run(streaks, "win"), "max_loss": _max_run(streaks, "loss"), "max_stake": round(max(r["stake"] for r in mine), 2)})
    out["pairs"] = sorted(pairs, key=lambda p: -p["net"])

    clicks_on = Counter(when(r).strftime("%Y-%m-%d") for r in raw)
    days: dict[str, list[dict]] = {}
    for r in entries:
        days.setdefault(when(r).strftime("%Y-%m-%d"), []).append(r)
    out["days"] = [{"day": d, "clicks": clicks_on[d], **group(v), "max_win": _max_run(runs(v), "win"), "max_loss": _max_run(runs(v), "loss")} for d, v in sorted(days.items())][-60:]

    cells: dict[tuple[int, int], list[dict]] = {}
    for r in entries:
        cells.setdefault((when(r).weekday(), when(r).hour), []).append(r)
    out["cells"] = [{"dow": d, "hour": h, **group(v)} for (d, h), v in sorted(cells.items())]
    out["hours"] = [{"hour": h, **group([r for r in entries if when(r).hour == h])} for h in range(24)]

    out["sides"] = _by(entries, lambda r: r["side"], ["CALL", "PUT"])
    out["expiry"] = _by(entries, _expiry, EXPIRIES)
    out["delay"] = _by(entries, _delay, DELAYS)
    out["trend"] = _by(entries, _trend, TRENDS)
    out["setups"] = _by(entries, lambda r: r["setup"])
    out["steps"] = _by(entries, lambda r: None if r["step"] is None else str(r["step"]), [str(i) for i in range(30)])
    out["strategies"] = _by(entries, lambda r: r["strategy"])
    out["values"] = {"stake": _spread([r["stake"] for r in raw]), "win": _spread([r["net"] for r in raw if r["net"] > 0]),
                     "loss": _spread([-r["net"] for r in raw if r["net"] < 0]), "payout": _spread([r["payout"] for r in raw if r["payout"]])}
    return out
