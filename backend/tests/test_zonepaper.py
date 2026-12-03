"""Evening-window paper test (app/zonepaper.py): live scanning gives the SAME trades as the batch study, only forward trades are recorded, settling uses the broker's candles,
the payout survey and the kill lines behave as written in PLAN-PAPER-TEST.md."""
import sys
import tempfile
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from app import zonepaper, zonerule  # noqa: E402
from app.db import open_db  # noqa: E402

DAY0 = 1_700_000_000 // 86400 * 86400 + 86400            # a midnight UTC


def make_engine(payout=85.0, is_open=True):
    conn = open_db(Path(tempfile.mkdtemp()) / "t.db")
    inst = {s: {"symbol": s, "payout": payout, "open": is_open} for s in zonepaper.PAIRS}
    for s in zonepaper.PAIRS:
        conn.execute("INSERT INTO instruments (symbol, name, market, category, payout, open, first_seen, last_seen) VALUES (?,?,?,?,?,?,?,?)", (s, s, "LIVE", "currency", payout, int(is_open), DAY0, DAY0 + 20 * 3600))
    conn.commit()
    return SimpleNamespace(db=conn, instruments=inst, series={})


def walk(days, seed=5, sym="EURUSD"):
    rng = np.random.default_rng(seed)
    n = days * 1440
    p = 1.1 + np.cumsum(rng.normal(0, 0.0003, n))
    o = np.r_[p[0], p[:-1]]
    h = np.maximum(o, p) + abs(rng.normal(0, 0.0001, n))
    l = np.minimum(o, p) - abs(rng.normal(0, 0.0001, n))
    return pd.DataFrame({"symbol": sym, "ts": DAY0 + 60 * np.arange(n), "o": o, "h": h, "l": l, "c": p, "v": 1.0})


def store(conn, d):
    conn.executemany("INSERT OR REPLACE INTO candles (symbol, tf, ts, o, h, l, c, ticks, source) VALUES (?,60,?,?,?,?,?,5,'tick')",
                     [(r.symbol, int(r.ts), r.o, r.h, r.l, r.c) for r in d.itertuples()])
    conn.commit()


def test_live_scan_finds_exactly_the_batch_trades():
    old, zonepaper.WINDOW = zonepaper.WINDOW, (0, 24)                      # every hour counts here, so the synthetic series gives enough trades
    try:
        return _live_equals_batch()
    finally:
        zonepaper.WINDOW = old


def _live_equals_batch():
    eng = make_engine()
    d = walk(20)
    store(eng.db, d)
    zp = zonepaper.ZonePaper(eng)
    start = DAY0 + 10 * 86400                                             # the first days only warm the lookback up
    zp.started(start)
    now = start
    end = DAY0 + 20 * 86400
    while now < end:
        zp.scan(now, force=True)
        now += 2 * 3600
    zp.scan(end, force=True)
    live = eng.db.execute("SELECT symbol, side, touch_ts, zone_near, entry, result FROM paper_zone_trades ORDER BY touch_ts, side").fetchall()
    batch = zonerule.candidates(d)
    batch = batch[(batch.touch_ts >= start) & batch.touch_ts.map(zonepaper.in_window) & batch.result.isin(("win", "loss", "flat")) & (batch.touch_ts < end - 600)]
    assert len(batch) >= 15, len(batch)
    got = {(s, sd, t, round(z, 9)): (round(e, 9), r) for s, sd, t, z, e, r in live if t < end - 600}
    want = {(c.symbol, int(c.side), int(c.touch_ts), round(c.zone_near, 9)): (round(c.entry, 9), c.result) for c in batch.itertuples()}
    assert got == want, (len(got), len(want), sorted(set(got) ^ set(want))[:5])


def test_trades_before_the_start_are_not_recorded_and_pending_ones_settle_later():
    eng = make_engine()
    d = walk(14)
    store(eng.db, d)
    zp = zonepaper.ZonePaper(eng)
    full = zonerule.candidates(d)
    inwin = full[full.touch_ts.map(zonepaper.in_window) & (full.touch_ts > DAY0 + 9 * 86400) & (full.result == "win")]
    assert len(inwin), "synthetic series gave no winning evening trade"
    t = inwin.iloc[0]
    zp.started(int(t.touch_ts) - 3600)
    # one minute after the entry minute: the trade is found but cannot be settled yet
    zp.scan(int(t.entry_ts) + 60 + 1, force=True)
    row = eng.db.execute("SELECT result, entry, payout_ok FROM paper_zone_trades WHERE touch_ts=? AND symbol=?", (int(t.touch_ts), t.symbol)).fetchone()
    assert row and row[0] == "pending" and abs(row[1] - t.entry) < 1e-12 and row[2] == 1, row
    zp.scan(int(t.touch_ts) + 7 * 60, force=True)
    row = eng.db.execute("SELECT result, exit FROM paper_zone_trades WHERE touch_ts=? AND symbol=?", (int(t.touch_ts), t.symbol)).fetchone()
    assert row[0] == "win" and abs(row[1] - t.exit5) < 1e-12, row
    assert eng.db.execute("SELECT COUNT(*) FROM paper_zone_trades WHERE touch_ts < ?", (int(t.touch_ts) - 3600,)).fetchone()[0] == 0


def test_payout_rules_decide_what_counts():
    assert zonepaper.usable(85, True) and zonepaper.usable(80, True)
    assert not zonepaper.usable(79.9, True) and not zonepaper.usable(85, False) and not zonepaper.usable(None, True)
    assert not zonepaper.usable(20, True)                                 # the closed-market placeholder
    eng = make_engine(payout=70.0)                                        # a broker paying 70 %: trades are kept but do not count
    d = walk(14)
    store(eng.db, d)
    zp = zonepaper.ZonePaper(eng)
    full = zonerule.candidates(d)
    t = full[full.touch_ts.map(zonepaper.in_window) & (full.touch_ts > DAY0 + 9 * 86400) & full.result.isin(("win", "loss"))].iloc[0]
    zp.started(int(t.touch_ts) - 3600)
    zp.scan(int(t.entry_ts) + 61, force=True)                           # found one minute after its entry: the payout shown then counts
    pays = eng.db.execute("SELECT payout, payout_ok FROM paper_zone_trades").fetchall()
    assert pays and all(p == 70.0 and ok == 0 for p, ok in pays)
    st = zp.stats()
    assert st["counted"]["decided"] == 0 and st["not_counted"] == len(pays)


def test_late_found_trade_has_no_payout_and_does_not_count():
    eng = make_engine()
    d = walk(14)
    store(eng.db, d)
    zp = zonepaper.ZonePaper(eng)
    full = zonerule.candidates(d)
    t = full[full.touch_ts.map(zonepaper.in_window) & (full.touch_ts > DAY0 + 9 * 86400) & full.result.isin(("win", "loss"))].iloc[0]
    zp.started(int(t.touch_ts) - 3600)
    zp.scan(int(t.touch_ts) + 3 * 3600, force=True)                                   # the server was away: found hours later
    pay, ok = eng.db.execute("SELECT payout, payout_ok FROM paper_zone_trades WHERE touch_ts=?", (int(t.touch_ts),)).fetchone()
    assert pay is None and ok == 0


def test_survey_gate_and_kill_lines():
    eng = make_engine()
    zp = zonepaper.ZonePaper(eng)
    # 10 weekdays (Monday = day number with (d+3)%7 == 0) of samples inside the window: 6 pairs good all the time, 2 pairs closed
    monday = next(d for d in range(DAY0 // 86400, DAY0 // 86400 + 7) if (d + 3) % 7 == 0)
    days = [d for k in range(14) for d in [monday + k] if (d + 3) % 7 < 5][:10]
    for d in days:
        for step in range(0, 4 * 3600, 300):
            ts = d * 86400 + 20 * 3600 + step
            for i, s in enumerate(zonepaper.PAIRS):
                good = i < 6
                eng.db.execute("INSERT INTO payout_log (ts, symbol, payout, open, seen) VALUES (?,?,?,?,?)", (ts, s, 85.0 if good else 20.0, int(good), ts - 10))
    sv = zp.survey()
    assert sv["days"] == 10 and sv["pairs_ok"] == 6 and sv["gate"] == "pass"
    eng.db.execute("DELETE FROM payout_log WHERE symbol IN ('EURUSD','GBPUSD','USDJPY')")
    assert zp.survey()["gate"] == "fail"                                  # only 3 usable pairs left
    # kill line: 100 counted trades with 48 wins is killed, 49 is not
    for wins, killed in ((48, True), (49, False)):
        eng2 = make_engine()
        zp2 = zonepaper.ZonePaper(eng2)
        eng2.db.execute("DELETE FROM payout_log")
        for i in range(100):
            eng2.db.execute("INSERT INTO paper_zone_trades (lane, symbol, side, touch_ts, zone_near, result, payout, payout_ok) VALUES ('evening15','EURUSD',-1,?,?,?,85,1)",
                            (DAY0 + i * 60, 1.0 + i, "win" if i < wins else "loss"))
        eng2.db.commit()
        v = zp2.stats()
        assert (v["verdict"] == "killed") is killed, (wins, v["verdict"])
        assert v["checkpoints"][0]["killed"] is killed


def test_tick_never_raises_and_samples_every_five_minutes():
    eng = make_engine()
    zp = zonepaper.ZonePaper(eng)
    zp.tick(DAY0 + 20 * 3600)
    assert eng.db.execute("SELECT COUNT(*) FROM payout_log").fetchone()[0] == len(zonepaper.PAIRS)
    zp.tick(DAY0 + 20 * 3600 + 30)                                        # same slot, too early
    assert eng.db.execute("SELECT COUNT(*) FROM payout_log").fetchone()[0] == len(zonepaper.PAIRS)
    zp.tick(DAY0 + 20 * 3600 + 301)
    assert eng.db.execute("SELECT COUNT(*) FROM payout_log").fetchone()[0] == 2 * len(zonepaper.PAIRS)
    eng.db.execute("DROP TABLE paper_zone_trades")                          # a broken table must not take the server down
    zp._scan_at = 0
    zp.tick(DAY0 + 20 * 3600 + 700)
    assert zp.last_error
