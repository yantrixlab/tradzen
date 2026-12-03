"""AI plan, phase 1: the "All trades" line for the looser 15-minute zone rule - no AI yet.
Writes the candidate list to backend/data/ai/zone15_candidates.csv and the baseline table to backend/data/ai/zone15_baseline.md.
Lock-box = touches from 1 Sep 2026 on: nothing may be chosen with it (features, model, keep-share); it is opened once at the end of phase 4.

  python tools/zone_baseline.py [--payout 85] <folder of .bi5 files> [more folders]
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent))
import zone_rule as zr  # noqa: E402

OUT = Path(__file__).resolve().parent.parent / "data" / "ai"
LOCKBOX_FROM = pd.Timestamp("2026-09-01", tz="UTC").value // 10**9
RNG = np.random.default_rng(0)


def rng95(x: pd.DataFrame) -> tuple[float, float]:
    """95% range of the win rate, resampling whole days (trades on one day are not independent)."""
    d = x[x.result.isin(("win", "loss"))]
    if len(d) < 30:
        return float("nan"), float("nan")
    _, inv = np.unique(d.touch_ts.values // 86400, return_inverse=True)
    w, n = np.bincount(inv, (d.result == "win").astype(float)), np.bincount(inv)
    pick = np.random.default_rng(0).integers(0, len(w), (5000, len(w)))      # same seed every call: the same group always shows the same range
    p = w[pick].sum(1) / n[pick].sum(1)
    return float(np.quantile(p, .025)), float(np.quantile(p, .975))


def line(label: str, x: pd.DataFrame, be: float, payout: float) -> str:
    w, n, p = zr.win_rate(x)
    if not n:
        return f"| {label} | 0 | - | - | - | - |"
    lo, hi = rng95(x)
    profit = (w * payout / 100 - (n - w)) / n * 100
    rng = f"{lo:.1%} to {hi:.1%}" if lo == lo else "too few"
    return f"| {label} | {n:,} | {w:,} | {p:.1%} | {rng} | {profit:+.1f} |"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--payout", type=float, default=85.0)
    ap.add_argument("folders", nargs="+")
    a = ap.parse_args()
    be = 100 / (100 + a.payout)
    d, bad = zr.load_candles(*a.folders)
    c = zr.candidates(d)
    OUT.mkdir(parents=True, exist_ok=True)
    c.to_csv(OUT / "zone15_candidates.csv", index=False)
    day = pd.to_datetime(c.touch_ts, unit="s", utc=True)
    c["month"], c["lock"] = day.dt.strftime("%Y-%m"), c.touch_ts >= LOCKBOX_FROM
    head = "| Group | Decided trades | Wins | Win rate | 95% range | Profit per 100 trades (units, at the payout) |\n|---|---|---|---|---|---|"
    out = [f"# Looser 15-minute zone rule: baseline, no AI\n",
           f"Data: {len(d):,} one-minute candles, {d.symbol.nunique()} pairs, {pd.to_datetime(d.ts.min(), unit='s'):%d %b %Y} to {pd.to_datetime(d.ts.max(), unit='s'):%d %b %Y}, "
           f"{(d.ts // 86400).nunique()} days, unreadable files {bad}. Candidates {len(c):,}: wins {int((c.result == 'win').sum()):,}, "
           f"losses {int((c.result == 'loss').sum()):,}, flat (refund) {int((c.result == 'flat').sum())}, no data after entry {int((c.result == 'nodata').sum())}.",
           f"Entry at the next 1-minute open after the first touch, 5-minute expiry. Payout {a.payout:.0f}%, break-even win rate {be:.1%}. Lock-box = touches from 1 Sep 2026.\n", head,
           line("All", c, be, a.payout), line("Training period (before 1 Sep 2026)", c[~c.lock], be, a.payout), line("**Lock-box (1 Sep 2026 on)**", c[c.lock], be, a.payout)]
    out += ["\n## By month\n", head] + [line(m, g, be, a.payout) for m, g in c.groupby("month")]
    out += ["\n## By pair\n", head] + [line(s, g, be, a.payout) for s, g in c.groupby("symbol")]
    out += ["\n## By side\n", head, line("SELL (supply)", c[c.side < 0], be, a.payout), line("BUY (demand)", c[c.side > 0], be, a.payout)]
    hour = pd.to_datetime(c.touch_ts, unit="s", utc=True).dt.hour
    out += ["\n## By time of day (UTC)\n", head] + [line(f"{lo:02d}-{lo + 4:02d}", c[(hour >= lo) & (hour < lo + 4)], be, a.payout) for lo in range(0, 24, 4)]
    lock = c[c.lock]
    w, n, p = zr.win_rate(lock)
    lo, hi = rng95(lock)
    verdict = "STOP: the lock-box is below break-even" if p < be else "CONTINUE: the lock-box is at or above break-even" + (" (range clear of it)" if lo > be else " (range still reaches below it)")
    out += [f"\n## Phase 1 stop rule\nLock-box win rate {p:.1%} of {n:,}, 95% range {lo:.1%} to {hi:.1%}, break-even {be:.1%} -> **{verdict}**."]
    (OUT / "zone15_baseline.md").write_text("\n".join(out) + "\n", encoding="utf-8")
    print("\n".join(out))


if __name__ == "__main__":
    main()
