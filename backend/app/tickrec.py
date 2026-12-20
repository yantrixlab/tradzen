"""Raw tick recorder for the tick-level study (PLAN-AI-BOT.md, phase 0). The app only ever kept candles; whether the broker's OTC price feed has structure below one minute
(cadence, repeats, digit or second-of-minute patterns) cannot be known without the ticks.

Off unless the environment variable TICK_REC_PAIRS lists symbols (comma separated, as the engine names them, e.g. "CADJPY_otc,USDBRL_otc"; "*" = every pair, which is heavy: about 5 MB
a day per pair). Ticks go to their own SQLite file (TICK_REC_DB, default backend/data/ticks.db), never into signals.db, and rows older than TICK_REC_DAYS (default 21) are deleted.
It only listens: a failure here is counted and never reaches the price feed.
"""
from __future__ import annotations

import os
import sqlite3
import threading
import time
from pathlib import Path

DEFAULT_DB = Path(__file__).resolve().parent.parent / "data" / "ticks.db"
BUFFER_MAX = 200_000                  # rows held in memory if the disk is slow; the oldest are dropped past this
FLUSH_EVERY = 5.0
PURGE_EVERY = 3600.0


class TickRecorder:
    def __init__(self, path: str | Path | None = None, pairs: str | None = None, keep_days: float | None = None) -> None:
        raw = os.environ.get("TICK_REC_PAIRS", "") if pairs is None else pairs
        self.all = raw.strip() == "*"
        self.pairs = frozenset(p.strip() for p in raw.split(",") if p.strip() and p.strip() != "*")
        self.enabled = self.all or bool(self.pairs)
        self.path = Path(path or os.environ.get("TICK_REC_DB") or DEFAULT_DB)
        self.keep = float(os.environ.get("TICK_REC_DAYS", 21)) if keep_days is None else keep_days
        self._buf: list[tuple[str, float, float, float]] = []
        self._lock = threading.Lock()
        self._conn: sqlite3.Connection | None = None
        self._flushed = self._purged = 0.0
        self.stats = {"recorded": 0, "dropped": 0, "errors": 0, "last_error": ""}

    def wants(self, sym: str) -> bool:
        return self.enabled and (self.all or sym in self.pairs)

    def add(self, sym: str, ts: float, price: float) -> None:
        """Called for every live price. Cheap: one list append."""
        if not self.wants(sym):
            return
        with self._lock:
            self._buf.append((sym, float(ts), float(price), time.time()))
            if len(self._buf) > BUFFER_MAX:
                cut = len(self._buf) - BUFFER_MAX
                del self._buf[:cut]
                self.stats["dropped"] += cut

    def _db(self) -> sqlite3.Connection:
        if self._conn is None:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            c = sqlite3.connect(str(self.path), check_same_thread=False)
            c.execute("PRAGMA journal_mode=WAL")
            c.execute("CREATE TABLE IF NOT EXISTS ticks (sym TEXT NOT NULL, ts REAL NOT NULL, px REAL NOT NULL, recv REAL NOT NULL)")
            c.execute("CREATE INDEX IF NOT EXISTS ix_ticks ON ticks(sym, ts)")
            c.commit()
            self._conn = c
        return self._conn

    def tick(self, now: float | None = None) -> None:
        """Call about once a second from the server's housekeeping loop: writes the buffer every few seconds, purges old rows once an hour."""
        if not self.enabled:
            return
        now = time.time() if now is None else now
        if now - self._flushed < FLUSH_EVERY:
            return
        self._flushed = now
        with self._lock:
            rows, self._buf = self._buf, []
        try:
            c = self._db()
            if rows:
                c.executemany("INSERT INTO ticks (sym, ts, px, recv) VALUES (?,?,?,?)", rows)
                self.stats["recorded"] += len(rows)
            if now - self._purged > PURGE_EVERY:
                self._purged = now
                c.execute("DELETE FROM ticks WHERE ts < ?", (now - self.keep * 86400,))
            c.commit()
        except Exception as e:                                       # noqa: BLE001  the price feed must never feel this
            self.stats["errors"] += 1
            self.stats["last_error"] = f"{type(e).__name__}: {e}"[:200]
            with self._lock:
                self._buf = (rows + self._buf)[-BUFFER_MAX:]          # keep them for the next try
            self._conn = None

    def status(self) -> dict:
        n = len(self._buf)
        return {"enabled": self.enabled, "pairs": "*" if self.all else sorted(self.pairs), "db": str(self.path), "buffered": n, **self.stats}

    def close(self) -> None:
        self.tick(time.time() + FLUSH_EVERY + 1)
        if self._conn is not None:
            self._conn.close()
            self._conn = None
