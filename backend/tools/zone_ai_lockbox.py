"""AI plan, phase 4: open the lock-box ONCE (zone-rule trades from 1 Sep 2026 on). The result is final for these models.

Fixed before this ran (nothing below may change after seeing the result):
  models   logistic regression and small LightGBM exactly as in zone_ai_cv.py, trained once on every trade that ended 3+ days before 1 Sep 2026
  AI pick  the top 30% of the lock-box trades by score (the same rule as the walk-forward blocks)
  rule     the evening window, 20:00 to 24:00 UTC, as the simple control
  ranges   whole days resampled; AI lines 97.5% (two models), the rest 95%
  status   PROVEN = AI-picked range above break-even AND lift range above 0 AND above random picks' 95th percentile AND beats the evening rule's win rate
           NO LIFT = lift at or below 0; otherwise NOT PROVEN
The script refuses to run a second time (lockbox_opened.txt).

  python tools/zone_ai_lockbox.py
"""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.metrics import roc_auc_score

sys.path.insert(0, str(Path(__file__).resolve().parent))
import zone_ai_cv as cv  # noqa: E402

MARK = cv.DATA / "lockbox_opened.txt"


def main():
    if MARK.exists():
        sys.exit(f"The lock-box was already opened ({MARK.read_text().strip()}). It is opened once. Nothing was run.")
    d = pd.read_csv(cv.DATA / "zone15_features.csv")
    d = d[d.result.isin(("win", "loss"))].copy()
    d["y"] = (d.result == "win").astype(int)
    d["day"] = d.touch_ts // 86400
    d["hour"] = (d.touch_ts % 86400) // 3600
    d = d.sort_values("touch_ts").reset_index(drop=True)
    tr = (d.touch_ts < cv.LOCKBOX_FROM - cv.GAP).values
    lock = (d.touch_ts >= cv.LOCKBOX_FROM).values
    t = d[lock].reset_index(drop=True)
    X = d[cv.FEATS]
    days = cv.Days(t)
    allm = np.ones(len(t), bool)
    y = t.y.values
    keep, auc = {}, {}
    for kind in ("logistic", "lightgbm"):
        s, _ = cv.fit_predict(kind, X[tr], d.y.values[tr], X[lock])
        keep[kind], auc[kind] = cv.top_share(s, cv.KEEP), roc_auc_score(y, s)
    evening = (t.hour >= 20).values
    rng = np.random.default_rng(3)
    rand = np.array([y[rng.choice(len(t), int(round(len(t) * cv.KEEP)), replace=False)].mean() for _ in range(1000)])
    head = "| Line | Trades | Wins | Win rate | Range | Profit per 100 (units) | Lift over all trades (pts, range) |\n|---|---|---|---|---|---|---|"
    out = ["# Lock-box result (phase 4): opened once\n",
           f"Trades: {len(t):,} decided trades from {pd.to_datetime(t.touch_ts.min(), unit='s'):%d %b %Y} to {pd.to_datetime(t.touch_ts.max(), unit='s'):%d %b %Y}. "
           f"Models trained on {int(tr.sum()):,} earlier trades. Payout {cv.PAYOUT:.0f}%, break-even {cv.BE:.1%}.\n", head, cv.row("All trades", t, allm, days)]
    for k in keep:
        out += [cv.row(f"AI picked: {k}", t, keep[k], days, 0.975, allm), cv.row(f"AI skipped: {k}", t, ~keep[k], days, 0.975, allm)]
    out += [f"| Random picks (1,000 draws) | {int(round(len(t) * cv.KEEP)):,} | - | mean {rand.mean():.1%} | 5th to 95th percentile {np.quantile(rand, .05):.1%} to {np.quantile(rand, .95):.1%} | - | - |",
            cv.row("Evening window 20-24 UTC", t, evening, days, 0.95, allm), "",
            f"AUC on these trades: logistic {auc['logistic']:.3f}, lightgbm {auc['lightgbm']:.3f}. AI picks inside the evening window: "
            + ", ".join(f"{k} {evening[keep[k]].mean():.0%}" for k in keep) + ".", "", "## Status (rule fixed before the run)\n"]
    eve_rate = y[evening].mean() if evening.any() else float("nan")
    for k in keep:
        p = y[keep[k]].mean()
        lo, hi = days.rate_range(keep[k], 0.975)
        la, lb = days.lift_range(keep[k], allm, 0.975)
        lift = p - y.mean()
        marks = (lo > cv.BE, la > 0, p > np.quantile(rand, .95), p > eve_rate)
        status = "PROVEN" if all(marks) else "NO LIFT" if lift <= 0 else "NOT PROVEN"
        out.append(f"- **{k}: {status}.** Picked {p:.1%} (range {lo:.1%} to {hi:.1%}), lift {lift * 100:+.1f} pts (range {la * 100:+.1f} to {lb * 100:+.1f}). "
                   f"Range above break-even {marks[0]}; lift range above 0 {marks[1]}; above random picks {marks[2]}; beats the evening window {marks[3]}.")
    text = "\n".join(out) + "\n"
    (cv.DATA / "zone15_lockbox.md").write_text(text, encoding="utf-8")
    MARK.write_text(f"opened {pd.Timestamp.now():%Y-%m-%d %H:%M}\n")
    print(text)


if __name__ == "__main__":
    main()
