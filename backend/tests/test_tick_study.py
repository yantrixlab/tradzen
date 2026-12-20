"""Tick recorder (app/tickrec.py) and the phase-0 study (tools/tick_study.py, PLAN-AI-BOT.md): the recorder is off by default, writes and purges, never raises into the feed;
the study finds planted structure, finds nothing in a random walk, and its shuffled control stays empty."""
import sqlite3
import sys
import tempfile
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "tools"))
from app.tickrec import TickRecorder  # noqa: E402
import tick_study as ts_  # noqa: E402

T0 = 1_700_000_040        # a minute boundary


def tmp_db():
    return Path(tempfile.mkdtemp()) / "ticks.db"


def test_recorder_is_off_without_pairs_and_writes_nothing():
    p = tmp_db()
    r = TickRecorder(path=p, pairs="")
    r.add("X_otc", T0, 1.0)
    r.tick(T0 + 100)
    assert not r.enabled and not p.exists()


def test_recorder_records_only_chosen_pairs_and_purges_old_rows():
    p = tmp_db()
    r = TickRecorder(path=p, pairs="A_otc, B_otc", keep_days=1)
    now = T0 + 10 * 86400
    r.add("A_otc", now - 5, 1.5)
    r.add("C_otc", now - 5, 9.9)                                 # not chosen
    r.add("B_otc", now - 3 * 86400, 2.5)                         # older than keep_days
    r.tick(now)
    rows = sqlite3.connect(p).execute("SELECT sym, px FROM ticks ORDER BY sym").fetchall()
    assert rows == [("A_otc", 1.5)], rows
    assert r.status()["recorded"] == 2 and r.status()["errors"] == 0


def test_recorder_failure_never_raises_and_keeps_rows():
    r = TickRecorder(path=Path(tempfile.mkdtemp()) / "no" / "x" / "ticks.db", pairs="A_otc")
    r.add("A_otc", T0, 1.0)
    r.path = Path("Z:/definitely/not/here/ticks.db") if sys.platform == "win32" else Path("/proc/nope/ticks.db")
    r.tick(T0 + 10)
    assert r.stats["errors"] == 1 and r._buf


def walk(n, seed, phi=0.0, momentum=0.0):
    """One tick a second at .5 past the second. phi: AR(1) of the changes. momentum: in the second half of a minute the drift follows the first half's move."""
    rng = np.random.default_rng(seed)
    e = rng.normal(0, 1, n)
    d = np.zeros(n)
    for i in range(1, n):
        d[i] = phi * d[i - 1] + e[i]
    if momentum:
        for m in range(0, n - 60, 60):
            first = d[m:m + 30].sum()
            d[m + 30:m + 60] += momentum * np.sign(first)
    ts = T0 + 0.5 + np.arange(n)
    return ts, 100 + np.cumsum(d) * 0.001


def test_random_walk_gives_no_findings_and_control_is_empty():
    res = ts_.study({"RW": walk(150_000, 1)}, 85.0)
    assert res["findings"] == [] and res["control_findings"] == [], (res["findings"], res["control_findings"])


def test_planted_serial_correlation_is_found():
    res = ts_.study({"AR": walk(150_000, 2, phi=0.1)}, 85.0)
    assert any(f["test"] == "autocorr lag1" for f in res["findings"]), res["findings"]
    assert res["control_findings"] == []


def test_planted_in_minute_momentum_is_found_as_follow_trade():
    res = ts_.study({"MOM": walk(150_000, 3, momentum=0.3)}, 85.0)
    names = {f["test"] for f in res["findings"]}
    assert "follow @30s expiry 30s" in names, names
    assert not any(n.startswith("fade") for n in names)
    assert res["control_findings"] == []


def test_report_and_describe_run():
    s = {"RW": walk(20_000, 4)}
    res = ts_.study(s, 85.0)
    md = ts_.report(s, res, 85.0)
    assert "NO STRUCTURE" in md and "RW" in md
    assert ts_.describe(*s["RW"])["ticks_per_min"] == 60.0


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
    print("all tick tests passed")
