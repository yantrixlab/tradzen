"""Evening-window paper test of the zone rule on the BROKER's own candles (PLAN-PAPER-TEST.md). Read-only: it places no order and sends no alert; nothing a user sees changes.

What it does
  stage 0   every 5 minutes it writes down whether each of the 8 live pairs is open and what it pays (payout_log). Whether the broker is open and pays enough in the evening
            window is the first fact that can end the test.
  stage 1   during the window (touch between 20:00 and 24:00 UTC, plus the minutes a trade needs to settle) it runs the zone rule (app/zonerule.py, the same code as the history study)
            over the last 7 days of the broker's 1-minute candles, and records every trade it finds from the moment the test started (forward only: nothing is back-filled).
            Each trade is settled from the broker's candles: SELL wins if the candle that closes 5 minutes after the entry minute opens lower than the entry price (BUY the mirror).
  verdict   only trades with the broker open and paying >= MIN_PAYOUT at entry count (payout_ok); the rest are kept and shown apart. Kill lines are fixed in PLAN-PAPER-TEST.md.

Everything here is fixed in advance: window, pairs, rule, expiry, payout line. Changing one is a new test.
"""
from __future__ import annotations

import os
import threading
import time

import pandas as pd

from . import control, zonerule
from .stats_util import wilson

LANE = "evening15"
PAIRS = ("EURUSD", "GBPUSD", "USDJPY", "AUDUSD", "USDCAD", "EURJPY", "GBPJPY", "EURGBP")
WINDOW = (20, 24)                    # UTC hours of the touch
MIN_PAYOUT = 80.0
PLACEHOLDER_BELOW = 50.0             # a closed live market shows a placeholder payout of 20 %: that says nothing about the pair (see marketdata.payout_ok)
LOOKBACK = 7 * 86400                 # candles the rule is run over (the first days only warm the swings up)
SAMPLE_EVERY = 300
SCAN_EVERY = 60
STALE = 15 * 60                      # an instrument row not refreshed for this long says nothing about "now"
LATE = 5 * 60                        # a trade found more than this after its entry has no trustworthy payout
KILL_LINES = {100: 48, 200: 101, 300: 156, 600: 321}      # wins at or below which the lead is dropped (true 57 % would give this few wins <5 % of the time)
SURVEY_DAYS, SURVEY_PAIRS, SURVEY_SHARE = 10, 4, 0.60


def in_window(ts: float) -> bool:
    return WINDOW[0] <= (int(ts) % 86400) // 3600 < WINDOW[1]


def usable(payout, is_open) -> bool:
    """The broker is open for this pair and shows a real payout of at least MIN_PAYOUT."""
    return bool(is_open) and payout is not None and PLACEHOLDER_BELOW <= float(payout) and float(payout) >= MIN_PAYOUT


class ZonePaper:
    def __init__(self, engine) -> None:
        self.engine = engine
        self.db = engine.db
        self.enabled = os.getenv("QXS_ZONEPAPER", "on").lower() not in ("off", "0", "false", "no")
        self._sample_at = 0.0
        self._scan_at = 0.0
        self._lock = threading.Lock()
        self.last_error: str | None = None
        self.last_scan: dict = {}

    # ------------------------------------------------------------------ the test's clock
    def started(self, now: float | None = None) -> float:
        """When the test began (set once, the first time it runs). Trades before it are never recorded."""
        t = control.get_setting(self.db, "zonepaper_start")
        if t is None:
            t = float(now if now is not None else time.time())
            control.set_setting(self.db, "zonepaper_start", t)
        return float(t)

    # ------------------------------------------------------------------ stage 0: payout / open survey
    def sample(self, now: float | None = None) -> int:
        now = time.time() if now is None else now
        slot = int(now // SAMPLE_EVERY * SAMPLE_EVERY)
        rows = self.db.execute(f"SELECT symbol, payout, open, last_seen FROM instruments WHERE symbol IN ({','.join('?' * len(PAIRS))})", PAIRS).fetchall()
        n = 0
        for sym, payout, is_open, seen in rows:
            self.db.execute("INSERT OR IGNORE INTO payout_log (ts, symbol, payout, open, seen) VALUES (?,?,?,?,?)", (slot, sym, payout, int(bool(is_open)), seen))
            n += 1
        if n and slot % 86400 < SAMPLE_EVERY:                             # once a day: keep four months
            self.db.execute("DELETE FROM payout_log WHERE ts < ?", (slot - 120 * 86400,))
        self.db.commit()
        return n

    # ------------------------------------------------------------------ stage 1: the paper trades
    def frame(self, now: float) -> pd.DataFrame:
        """The broker's closed 1-minute candles of the 8 pairs for the last LOOKBACK seconds: the database plus what is still in memory."""
        since = int(now) - LOOKBACK
        out = []
        for sym in PAIRS:
            rows = {ts: (o, h, l, c) for ts, o, h, l, c in self.db.execute(
                "SELECT ts, o, h, l, c FROM candles WHERE symbol=? AND tf=60 AND ts>=? ORDER BY ts", (sym, since)) if None not in (o, h, l, c)}
            ser = self.engine.series.get((sym, 60))
            if ser is not None:
                for t, r in ser.rows.items():
                    if t >= since and not r.get("syn"):
                        rows[int(t)] = (r["o"], r["h"], r["l"], r["c"])
            rows = {t: v for t, v in rows.items() if t + 60 <= now}       # closed candles only
            if rows:
                ts = sorted(rows)
                a = [rows[t] for t in ts]
                out.append(pd.DataFrame({"symbol": sym, "ts": ts, "o": [x[0] for x in a], "h": [x[1] for x in a], "l": [x[2] for x in a], "c": [x[3] for x in a], "v": 1.0}))
        return pd.concat(out, ignore_index=True) if out else pd.DataFrame(columns=["symbol", "ts", "o", "h", "l", "c", "v"])

    def record(self, cand: pd.DataFrame, now: float) -> dict:
        """Store new trades and settle the pending ones (pure function of the candidate list + the instruments the broker last sent)."""
        start = self.started(now)
        added = settled = 0
        for _, c in cand.iterrows():
            if c.touch_ts < start or not in_window(c.touch_ts):
                continue
            key = (LANE, c.symbol, int(c.side), int(c.touch_ts), float(c.zone_near))
            row = self.db.execute("SELECT id, result FROM paper_zone_trades WHERE lane=? AND symbol=? AND side=? AND touch_ts=? AND zone_near=?", key).fetchone()
            if row is None:
                if c.entry_ts != c.entry_ts:
                    continue                                              # entry minute not there yet (or a gap): not a trade we could have taken
                inst = self.engine.instruments.get(c.symbol) or {}
                late = now - float(c.entry_ts) > LATE
                payout = None if late else inst.get("payout")
                ok = (not late) and usable(payout, inst.get("open"))
                self.db.execute(
                    "INSERT INTO paper_zone_trades (lane, symbol, side, touch_ts, zone_near, zone_far, level, entry_ts, entry, exit, move, result, payout, payout_ok, created, settled_at) "
                    "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                    (*key, float(c.zone_far), float(c.level), int(c.entry_ts), float(c.entry), None if c.exit5 != c.exit5 else float(c.exit5),
                     None if c.move5 != c.move5 else float(c.move5), "pending" if c.result == "pending" else c.result, payout, int(ok), now,
                     now if c.result in ("win", "loss", "flat") else None))
                added += 1
                settled += c.result in ("win", "loss", "flat")
            elif row[1] == "pending" and c.result != "pending":
                self.db.execute("UPDATE paper_zone_trades SET exit=?, move=?, result=?, settled_at=? WHERE id=?",
                                (None if c.exit5 != c.exit5 else float(c.exit5), None if c.move5 != c.move5 else float(c.move5), c.result, now, row[0]))
                settled += c.result in ("win", "loss", "flat")
        self.db.commit()
        return {"added": added, "settled": settled}

    def scan(self, now: float | None = None, force: bool = False) -> dict:
        now = time.time() if now is None else now
        pending = self.db.execute("SELECT COUNT(*) FROM paper_zone_trades WHERE lane=? AND result='pending'", (LANE,)).fetchone()[0]
        if not force and not (in_window(now) or in_window(now - 600) or pending):
            return {"skipped": "outside the window"}
        d = self.frame(now)
        if d.empty:
            return {"skipped": "no broker candles"}
        cand = zonerule.candidates(d, pending=True)
        out = self.record(cand, now) if len(cand) else {"added": 0, "settled": 0}
        self.last_scan = {"at": now, "candles": int(len(d)), "candidates": int(len(cand)), **out}
        return self.last_scan

    def tick(self, now: float | None = None) -> None:
        """Called once a minute by the server's scheduler. Never raises."""
        if not self.enabled:
            return
        now = time.time() if now is None else now
        try:
            with self._lock:
                self.started(now)
                if now - self._sample_at >= SAMPLE_EVERY:
                    self._sample_at = now
                    self.sample(now)
                if now - self._scan_at >= SCAN_EVERY:
                    self._scan_at = now
                    self.scan(now)
            self.last_error = None
        except Exception as e:                    # noqa: BLE001 - a side study must never disturb the server
            self.last_error = f"{type(e).__name__}: {e}"[:300]

    # ------------------------------------------------------------------ what the page shows
    def survey(self) -> dict:
        """Stage 0: share of the window's sampled minutes in which each pair was open, fresh and paying >= MIN_PAYOUT (weekdays only)."""
        rows = self.db.execute(f"SELECT ts, symbol, payout, open, seen FROM payout_log WHERE symbol IN ({','.join('?' * len(PAIRS))})", PAIRS).fetchall()
        per: dict[str, dict] = {s: {"samples": 0, "good": 0, "open": 0, "fresh": 0, "payouts": []} for s in PAIRS}
        days: set[int] = set()
        for ts, sym, payout, is_open, seen in rows:
            if not in_window(ts) or ((ts // 86400) + 3) % 7 > 4:
                continue                                                   # only the window, Monday to Friday
            p = per[sym]
            p["samples"] += 1
            fresh = seen is not None and ts - seen <= STALE
            p["fresh"] += fresh
            p["open"] += bool(is_open) and fresh
            good = fresh and usable(payout, is_open)
            p["good"] += good
            if good:
                p["payouts"].append(float(payout))
            days.add(ts // 86400)
        pairs = []
        for s in PAIRS:
            p = per[s]
            pairs.append({"symbol": s, "samples": p["samples"], "share_good": p["good"] / p["samples"] if p["samples"] else None,
                          "share_open": p["open"] / p["samples"] if p["samples"] else None,
                          "avg_payout": sum(p["payouts"]) / len(p["payouts"]) if p["payouts"] else None})
        ok_pairs = sum(1 for x in pairs if x["share_good"] is not None and x["share_good"] >= SURVEY_SHARE)
        done = len(days) >= SURVEY_DAYS
        return {"days": len(days), "needed_days": SURVEY_DAYS, "pairs": pairs, "pairs_ok": ok_pairs, "pairs_needed": SURVEY_PAIRS, "share_needed": SURVEY_SHARE,
                "gate": ("collecting" if not done else "pass" if ok_pairs >= SURVEY_PAIRS else "fail")}

    def stats(self) -> dict:
        rows = self.db.execute("SELECT symbol, side, touch_ts, entry_ts, entry, exit, result, payout, payout_ok, created FROM paper_zone_trades WHERE lane=? ORDER BY touch_ts, id", (LANE,)).fetchall()
        cols = ("symbol", "side", "touch_ts", "entry_ts", "entry", "exit", "result", "payout", "payout_ok", "created")
        trades = [dict(zip(cols, r)) for r in rows]

        def block(sel: list[dict]) -> dict:
            wins = sum(t["result"] == "win" for t in sel)
            losses = sum(t["result"] == "loss" for t in sel)
            n = wins + losses
            pays = [t["payout"] for t in sel if t["payout"] and t["result"] in ("win", "loss")]
            avg = sum(pays) / len(pays) if pays else MIN_PAYOUT
            lo, hi = wilson(wins, n) if n else (None, None)
            units = (wins * avg / 100 - losses) if n else 0.0
            return {"decided": n, "wins": wins, "losses": losses, "flat": sum(t["result"] == "flat" for t in sel), "pending": sum(t["result"] == "pending" for t in sel),
                    "rate": wins / n if n else None, "low": lo, "high": hi, "avg_payout": avg if pays else None, "break_even": 1 / (1 + avg / 100), "units": units}

        counted = [t for t in trades if t["payout_ok"]]
        main = block(counted)
        decided = [t for t in counted if t["result"] in ("win", "loss")]
        checkpoints = []
        for size, kill in KILL_LINES.items():
            if len(decided) >= size:
                w = sum(t["result"] == "win" for t in decided[:size])
                checkpoints.append({"trades": size, "wins": w, "kill_at": kill, "killed": w <= kill})
            else:
                checkpoints.append({"trades": size, "wins": None, "kill_at": kill, "killed": None})
        survey = self.survey()
        if any(c["killed"] for c in checkpoints):
            verdict = "killed"
        elif survey["gate"] == "fail":
            verdict = "untradeable"
        elif main["decided"] >= 600 and main["low"] is not None and main["low"] > main["break_even"]:
            verdict = "supported"
        elif main["decided"] >= 100:
            verdict = "on track"
        else:
            verdict = "collecting"
        by_pair = {s: block([t for t in counted if t["symbol"] == s]) for s in PAIRS}
        by_hour = {h: block([t for t in counted if (t["touch_ts"] % 86400) // 3600 == h]) for h in range(WINDOW[0], WINDOW[1])}
        return {"enabled": self.enabled, "started": control.get_setting(self.db, "zonepaper_start"), "verdict": verdict, "min_payout": MIN_PAYOUT, "window_utc": list(WINDOW),
                "counted": main, "all_trades": block(trades), "not_counted": len(trades) - len(counted), "checkpoints": checkpoints, "survey": survey,
                "by_pair": by_pair, "by_hour": by_hour, "recent": list(reversed(trades))[:60], "last_scan": self.last_scan, "error": self.last_error}
