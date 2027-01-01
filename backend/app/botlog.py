"""What the Tradzen Bot extension did, kept for the Bot page: every trade it placed (with the reason it gave) and every signal it looked at and why it took or skipped it.

The extension (bot-extension/) is the only writer, through POST /api/bot/report with the user's own token; the page only reads. Nothing here places, changes or
cancels a trade, and nothing the extension sends is trusted blindly: every field is whitelisted, typed and clamped before it is stored.

Two kinds of rows share one table: a `trade` is keyed by the signal it followed (so a later report of the same trade - confirmed, then settled - updates the row),
a `decision` by (signal, code, second) so the same report arriving twice is stored once.
"""
from __future__ import annotations

import json
import math
import sqlite3
import time
from datetime import datetime, timedelta, timezone

from . import control
from .stats_util import wilson

KEEP = {"trade": 5000, "decision": 3000}      # rows kept per kind; the oldest go first
ACCOUNTS = ("demo", "live")
TRADE_STATUS = ("open", "win", "loss", "refund", "unconfirmed", "unknown")
ONLINE_WITHIN = 90.0                          # seconds: the extension reports every 4 s while its Quotex tab is open (a tab in the background is slowed down by the browser)
MAX_BATCH = 400


def _s(v, n: int) -> str:
    return "" if v is None else str(v)[:n]


def _f(v, lo: float = -1e9, hi: float = 1e9):
    try:
        x = float(v)
    except (TypeError, ValueError):
        return None
    return None if not math.isfinite(x) else max(lo, min(hi, x))


def _int(v, lo: int, hi: int) -> int | None:
    x = _f(v, lo, hi)
    return None if x is None else int(x)


def _acct(v) -> str:
    return v if v in ACCOUNTS else "demo"


def clean_trade(t: dict, now: float) -> dict | None:
    """A trade row as stored, or None when it is not usable (no signal, no pair)."""
    if not isinstance(t, dict):
        return None
    sig, symbol = _s(t.get("sig"), 40), _s(t.get("symbol"), 40)
    side = t.get("side") if t.get("side") in ("CALL", "PUT") else None
    ts = _f(t.get("ts"), 0, now + 600)
    stake = _f(t.get("stake"), 0, 1e7)
    if not sig or not symbol or side is None or ts is None or stake is None or stake <= 0:
        return None
    status = "refund" if t.get("status") == "draw" else t.get("status") if t.get("status") in TRADE_STATUS else "unknown"     # the extension says draw
    return {"sig": sig, "ts": ts, "account": _acct(t.get("account")), "symbol": symbol, "name": _s(t.get("name") or symbol, 60), "side": side, "stake": stake,
            "payout": _f(t.get("payout"), 0, 1000), "status": status, "net": _f(t.get("net"), -1e7, 1e7), "strategy": _s(t.get("strategy"), 80),
            "why": _s(t.get("why"), 400), "closed": _f(t.get("closedAt"), 0, now + 600), "confirmed": bool(t.get("confirmed")),
            "step": _int(t.get("step"), 0, 99), "sec": _f(t.get("sec"), 1, 86400), "trend": _int(t.get("trend"), -1, 1), "setup": _s(t.get("setup"), 24) or None,
            "price": _f(t.get("price"), 0, 1e9) or None}                                     # the entry price the bot saw, for the trade's chart


def clean_decision(d: dict, now: float) -> dict | None:
    if not isinstance(d, dict):
        return None
    ts = _f(d.get("ts"), 0, now + 600)
    sig = _s(d.get("sig"), 40)
    if ts is None or not sig:
        return None
    return {"sig": sig, "ts": ts, "account": _acct(d.get("account")), "name": _s(d.get("name"), 60), "strategy": _s(d.get("strategy"), 80), "side": d.get("side") if d.get("side") in ("CALL", "PUT", "SKIP") else "",
            "action": d.get("action") if d.get("action") in ("trade", "skip") else "skip", "code": _s(d.get("code") or "trade", 40), "why": _s(d.get("why"), 400),
            "explain": _s(d.get("explain"), 1500), "note": _s(d.get("note"), 200)}


def clean_status(s: dict) -> dict:
    s = s if isinstance(s, dict) else {}
    return {"enabled": bool(s.get("enabled")), "account": _acct(s.get("account")), "mode": s.get("mode") if s.get("mode") in ("auto", "confirm") else "confirm",
            "killed": _s(s.get("killed"), 300) or None, "armed": bool(s.get("armed")), "version": _s(s.get("version"), 20), "text": _s(s.get("text"), 200),
            "page": _s(s.get("page"), 12), "chart": int(_f(s.get("chart"), 0, 86400) or 0) or None, "balance": _f(s.get("balance"), -1e9, 1e9),
            "pair": _s(s.get("pair"), 60) or None, "trend": _int(s.get("trend"), -1, 1), "step": _int(s.get("step"), 0, 99), "owed": _f(s.get("owed"), 0, 1e9)}


def break_even(payout_pct: float | None) -> float | None:
    """The win rate a trade needs to pay for itself: stake / (stake + win), as a fraction."""
    return None if not payout_pct or payout_pct <= 0 else 1.0 / (1.0 + payout_pct / 100.0)


# the strategy a row was reported with, as the per-strategy record names it (a row without one is "unknown")
STRATEGY_SQL = "COALESCE(NULLIF(json_extract(data, '$.strategy'), ''), 'unknown')"


class BotLog:
    def __init__(self, db: sqlite3.Connection) -> None:
        self.db = db

    # ------------------------------------------------------------------ writing
    def report(self, trades: list, decisions: list, status: dict | None, now: float | None = None) -> dict:
        now = time.time() if now is None else now
        tn = dn = 0
        with self.db:
            for t in (trades or [])[:MAX_BATCH]:
                c = clean_trade(t, now)
                if c:
                    self.db.execute("INSERT INTO bot_log (kind, key, ts, account, data) VALUES ('trade', ?, ?, ?, ?) "
                                    "ON CONFLICT(kind, key) DO UPDATE SET ts=excluded.ts, account=excluded.account, data=excluded.data", (c["sig"], c["ts"], c["account"], json.dumps(c)))
                    tn += 1
            for d in (decisions or [])[:MAX_BATCH]:
                c = clean_decision(d, now)
                if c:
                    self.db.execute("INSERT OR IGNORE INTO bot_log (kind, key, ts, account, data) VALUES ('decision', ?, ?, ?, ?)",
                                    (f"{c['sig']}|{c['code']}|{int(c['ts'])}", c["ts"], c["account"], json.dumps(c)))
                    dn += 1
            for kind, keep in KEEP.items():
                self.db.execute("DELETE FROM bot_log WHERE kind=? AND rowid NOT IN (SELECT rowid FROM bot_log WHERE kind=? ORDER BY ts DESC LIMIT ?)", (kind, kind, keep))
        if status is not None:
            control.set_setting(self.db, "bot_status", {**clean_status(status), "seen": now})
        return {"ok": True, "trades": tn, "decisions": dn}

    def clear(self) -> int:
        with self.db:
            n = self.db.execute("DELETE FROM bot_log").rowcount
        control.set_setting(self.db, "bot_status", None)
        return n

    # ------------------------------------------------------------------ reading
    def _rows(self, kind: str, account: str, since: float | None, limit: int, offset: int = 0, until: float | None = None, strategy: str = "", most: int = 1000) -> list[dict]:
        q, args = "SELECT data FROM bot_log WHERE kind=?", [kind]
        if strategy:
            q += " AND " + STRATEGY_SQL + "=?"; args.append(strategy)
        if account in ACCOUNTS:
            q += " AND account=?"; args.append(account)
        if since:
            q += " AND ts>=?"; args.append(since)
        if until:
            q += " AND ts<?"; args.append(until)
        q += " ORDER BY ts DESC LIMIT ? OFFSET ?"
        args += [max(1, min(limit, most)), max(0, offset)]
        return [json.loads(r[0]) for r in self.db.execute(q, args)]

    @staticmethod
    def totals(trades: list[dict]) -> dict:
        done = [t for t in trades if t["status"] in ("win", "loss")]
        wins = sum(1 for t in done if t["status"] == "win")
        staked = sum(t["stake"] for t in trades if t["status"] in ("win", "loss", "refund"))
        net = sum(t["net"] or 0.0 for t in trades if t["status"] in ("win", "loss", "refund"))
        pays = [t["payout"] for t in done if t.get("payout")]
        be = break_even(sum(pays) / len(pays)) if pays else None
        lo = hi = None
        if done:
            lo, hi = wilson(wins, len(done))
        verdict = None
        if be is not None and done:
            verdict = "above" if lo > be else "below" if hi < be else "unclear"       # the 95% range against break-even: only "above"/"below" is a finding
        return {"trades": len(trades), "finished": len(done), "wins": wins, "losses": len(done) - wins, "open": sum(1 for t in trades if t["status"] == "open"),
                "refunds": sum(1 for t in trades if t["status"] == "refund"), "unconfirmed": sum(1 for t in trades if t["status"] in ("unconfirmed", "unknown")),
                "staked": round(staked, 2), "net": round(net, 2), "win_rate": (wins / len(done)) if done else None, "lo": lo, "hi": hi, "break_even": be, "verdict": verdict}

    def by_strategy(self, account: str, since: float | None, until: float | None = None) -> list[dict]:
        """The totals of each strategy that has a trade in the period, the one with the most finished trades first."""
        strat: dict[str, list[dict]] = {}
        for t in self._rows("trade", account, since, KEEP["trade"], until=until, most=KEEP["trade"]):
            strat.setdefault(t.get("strategy") or "unknown", []).append(t)
        return sorted(({"strategy": k, **self.totals(v)} for k, v in strat.items()), key=lambda r: (-r["finished"], r["strategy"]))

    def by_account(self, since: float) -> dict:
        """The totals of the trades since `since`, on the demo and on the live account."""
        trades = self._rows("trade", "all", since, 1000)
        return {a: self.totals([t for t in trades if t["account"] == a]) for a in ACCOUNTS}

    def status(self, now: float | None = None) -> dict:
        now = time.time() if now is None else now
        s = control.get_setting(self.db, "bot_status", None)
        if not s:
            return {"seen": None, "online": False}
        return {**s, "online": now - (s.get("seen") or 0) < ONLINE_WITHIN, "age": round(now - (s.get("seen") or now), 1)}

    def overview(self, account: str = "all", tz_min: int = 0, days: float = 0, limit: int = 100, now: float | None = None,
                 since: float | None = None, until: float | None = None, strategy: str = "") -> dict:
        """The record of a period: since / until (epoch seconds, until excluded) when given, else the last `days` days (0 = everything). `today` is always the whole of today.
        strategy: count that strategy only; `by_strategy` still lists them all, so one can be picked."""
        now = time.time() if now is None else now
        since = since or (now - days * 86400 if days > 0 else None)
        trades = self._rows("trade", account, since, 1000, until=until, strategy=strategy)
        decisions = self._rows("decision", account, since, 1000, until=until, strategy=strategy)
        tz = timezone(timedelta(minutes=max(-840, min(840, tz_min))))
        day = lambda ts: datetime.fromtimestamp(ts, tz).strftime("%Y-%m-%d")      # noqa: E731
        today = day(now)
        per_day: dict[str, dict] = {}
        for t in trades:
            if t["status"] in ("win", "loss", "refund"):
                row = per_day.setdefault(day(t["ts"]), {"day": day(t["ts"]), "trades": 0, "wins": 0, "net": 0.0})
                row["trades"] += 1; row["wins"] += t["status"] == "win"; row["net"] = round(row["net"] + (t["net"] or 0.0), 2)
        skips: dict[str, int] = {}
        for d in decisions:
            if d["action"] == "skip":
                skips[d["code"]] = skips.get(d["code"], 0) + 1
        by_strategy = self.by_strategy(account, since, until)
        by_acct = {a: self.totals([t for t in trades if t["account"] == a]) for a in ACCOUNTS}
        return {"now": now, "status": self.status(now), "account": account, "days": days,
                "today": self.totals([t for t in self._rows("trade", account, datetime.fromtimestamp(now, tz).replace(hour=0, minute=0, second=0, microsecond=0).timestamp(), 1000, strategy=strategy) if day(t["ts"]) == today]),
                "all": self.totals(trades), "by_account": by_acct, "by_strategy": by_strategy, "per_day": sorted(per_day.values(), key=lambda r: r["day"])[-60:],
                "trades": trades[:limit], "decisions": decisions[:limit], "skips": sorted(({"code": k, "n": v} for k, v in skips.items()), key=lambda r: -r["n"]),
                "taken": sum(1 for d in decisions if d["action"] == "trade"), "looked_at": len(decisions)}
