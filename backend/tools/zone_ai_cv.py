"""AI plan, phase 3: does a model that scores each zone-rule trade pick better trades than taking all of them? Walk-forward, no lock-box.

Rules fixed BEFORE running (PLAN-AI.md sections 4-5):
  - only trades before 1 Sep 2026 (the lock-box is not read here: rows from that day on are dropped before anything is done)
  - folds: 2-month blocks from Jan 2025 on; each block is predicted by a model trained only on trades that ended 3+ days before the block
  - 2 models (logistic regression, small LightGBM), keep-share = top 30% of each block's scores, chosen before any result was seen
  - controls: shuffled labels (must give about the all-trades rate), 1,000 random picks of the same share, the best 4-hour window chosen on the training part
  - ranges: whole days resampled; model ranges are 97.5% (two models were tried)

  python tools/zone_ai_cv.py            writes backend/data/ai/zone15_ai_cv.md and zone15_oof_scores.csv
"""
from __future__ import annotations

import sys
import time
import warnings
from pathlib import Path

import lightgbm as lgb
import numpy as np
import pandas as pd
from sklearn.impute import SimpleImputer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import roc_auc_score
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

warnings.filterwarnings("ignore")
sys.path.insert(0, str(Path(__file__).resolve().parent))
import zone_features as zf  # noqa: E402

DATA = Path(__file__).resolve().parent.parent / "data" / "ai"
LOCKBOX_FROM = pd.Timestamp("2026-09-01", tz="UTC").value // 10**9
GAP = 3 * 86400
KEEP = 0.30
PAYOUT = 85.0
BE = 100 / (100 + PAYOUT)
B = 4000                                    # day-resampling draws
FEATS = [f for f in zf.FEATURES]


def load() -> pd.DataFrame:
    d = pd.read_csv(DATA / "zone15_features.csv")
    d = d[d.result.isin(("win", "loss")) & (d.touch_ts < LOCKBOX_FROM)].copy()      # the lock-box is gone from here on
    d["y"] = (d.result == "win").astype(int)
    d["day"] = d.touch_ts // 86400
    d["hour"] = (d.touch_ts % 86400) // 3600
    return d.sort_values("touch_ts").reset_index(drop=True)


def blocks():
    edges = list(pd.date_range("2025-01-01", "2026-09-01", freq="2MS", tz="UTC"))
    return [(int(a.timestamp()), int(b.timestamp())) for a, b in zip(edges, edges[1:])]


def fit_predict(kind: str, Xtr, ytr, Xte, seed=0):
    if kind == "logistic":
        pair = pd.get_dummies(Xtr["pair"].astype(int), prefix="p").reindex(columns=[f"p_{i}" for i in range(8)], fill_value=0)
        pair_te = pd.get_dummies(Xte["pair"].astype(int), prefix="p").reindex(columns=pair.columns, fill_value=0)
        a, b = pd.concat([Xtr.drop(columns="pair"), pair], axis=1), pd.concat([Xte.drop(columns="pair"), pair_te], axis=1)
        m = make_pipeline(SimpleImputer(strategy="median"), StandardScaler(), LogisticRegression(C=0.05, max_iter=500))
        return m.fit(a.values.astype(float), ytr).predict_proba(b.values.astype(float))[:, 1], None
    cat = list(range(8))
    A, Bm = Xtr.copy(), Xte.copy()
    A["pair"], Bm["pair"] = pd.Categorical(A["pair"].astype(int), categories=cat), pd.Categorical(Bm["pair"].astype(int), categories=cat)
    m = lgb.LGBMClassifier(n_estimators=250, learning_rate=0.03, num_leaves=8, min_child_samples=150, subsample=0.8, subsample_freq=1,
                           colsample_bytree=0.8, reg_lambda=5.0, random_state=seed, verbose=-1, n_jobs=4)
    m.fit(A, ytr)
    return m.predict_proba(Bm)[:, 1], dict(zip(FEATS, m.booster_.feature_importance("gain")))


def top_share(scores: np.ndarray, share: float) -> np.ndarray:
    k = int(round(len(scores) * share))
    keep = np.zeros(len(scores), bool)
    keep[np.argsort(-scores, kind="stable")[:k]] = True
    return keep


class Days:
    """Resample whole days (trades on one day are not independent). `rate` of a group and the difference between two groups on the same resampled days."""

    def __init__(self, d: pd.DataFrame):
        _, self.inv = np.unique(d.day.values, return_inverse=True)
        self.n_days = self.inv.max() + 1
        self.y = d.y.values.astype(float)
        self.pick = np.random.default_rng(0).integers(0, self.n_days, (B, self.n_days))

    def sums(self, mask):
        n = np.bincount(self.inv, mask.astype(float), self.n_days)
        w = np.bincount(self.inv, mask * self.y, self.n_days)
        return w, n

    def rate_range(self, mask, level=0.95):
        w, n = self.sums(mask)
        p = w[self.pick].sum(1) / np.maximum(n[self.pick].sum(1), 1)
        a = (1 - level) / 2
        return float(np.quantile(p, a)), float(np.quantile(p, 1 - a))

    def lift_range(self, mask, base, level=0.95):
        w, n = self.sums(mask)
        w0, n0 = self.sums(base)
        p = w[self.pick].sum(1) / np.maximum(n[self.pick].sum(1), 1) - w0[self.pick].sum(1) / np.maximum(n0[self.pick].sum(1), 1)
        a = (1 - level) / 2
        return float(np.quantile(p, a)), float(np.quantile(p, 1 - a))


def row(label, d, mask, days, level=0.95, base=None):
    n, w = int(mask.sum()), int(d.y.values[mask].sum())
    if not n:
        return f"| {label} | 0 | - | - | - | - | - |"
    p = w / n
    lo, hi = days.rate_range(mask, level)
    lift = ""
    if base is not None:
        a, b = days.lift_range(mask, base, level)
        lift = f"{(p - base_rate(d, base)) * 100:+.1f} pts ({a * 100:+.1f} to {b * 100:+.1f})"
    return f"| {label} | {n:,} | {w:,} | {p:.1%} | {lo:.1%} to {hi:.1%} | {(w * PAYOUT / 100 - (n - w)) / n * 100:+.1f} | {lift or '-'} |"


def base_rate(d, base):
    return d.y.values[base].mean()


def main():
    t0 = time.time()
    d = load()
    X = d[FEATS]
    folds = blocks()
    test = np.zeros(len(d), bool)
    oof = {"logistic": np.full(len(d), np.nan), "lightgbm": np.full(len(d), np.nan)}
    shuf = {f"{k}{s}": np.full(len(d), np.nan) for k in ("logistic", "lightgbm") for s in range(3)}
    simple = np.zeros(len(d), bool)
    keep = {k: np.zeros(len(d), bool) for k in list(oof) + list(shuf)}
    imp = {}
    rng = np.random.default_rng(1)
    for a, b in folds:
        tr = (d.touch_ts < a - GAP).values
        te = ((d.touch_ts >= a) & (d.touch_ts < b)).values
        if tr.sum() < 3000 or not te.sum():
            continue
        test |= te
        ytr = d.y.values[tr]
        for kind in oof:
            s, g = fit_predict(kind, X[tr], ytr, X[te])
            oof[kind][te] = s
            keep[kind][te] = top_share(s, KEEP)
            if g:
                imp = g
            for k in range(3):
                s2, _ = fit_predict(kind, X[tr], rng.permutation(ytr), X[te], seed=k + 1)
                shuf[f"{kind}{k}"][te] = s2
                keep[f"{kind}{k}"][te] = top_share(s2, KEEP)
        # simple rule: the best 4-hour window by UTC hour, chosen on the training part only
        h = d.hour.values
        best = max(range(0, 24, 4), key=lambda lo: d.y.values[tr & (h >= lo) & (h < lo + 4)].mean() if (tr & (h >= lo) & (h < lo + 4)).sum() > 200 else -1)
        simple |= te & (h >= best) & (h < best + 4)
        print(f"fold {pd.to_datetime(a, unit='s'):%Y-%m} done, train {tr.sum():,} test {te.sum():,}, {time.time() - t0:.0f}s", flush=True)

    dt = d[test].reset_index(drop=True)
    days = Days(dt)
    for k in keep:
        keep[k] = keep[k][test]
    simple = simple[test]
    allm = np.ones(len(dt), bool)
    out = ["# Zone rule + AI picker: walk-forward check (phase 3, lock-box not used)\n",
           f"Trades: {len(dt):,} decided trades, {pd.to_datetime(dt.touch_ts.min(), unit='s'):%d %b %Y} to {pd.to_datetime(dt.touch_ts.max(), unit='s'):%d %b %Y}, "
           f"{len(folds)} two-month blocks, each scored by a model trained only on earlier trades (3-day gap). Keep-share fixed at the top {KEEP:.0%} of each block. "
           f"Payout {PAYOUT:.0f}%, break-even {BE:.1%}. Model ranges are 97.5% (two models tried), others 95%; whole days resampled.\n"]
    head = "| Line | Trades | Wins | Win rate | Range | Profit per 100 (units) | Lift over all trades (pts, range) |\n|---|---|---|---|---|---|---|"
    out += [head, row("All trades", dt, allm, days)]
    for k in ("logistic", "lightgbm"):
        out += [row(f"AI picked: {k}", dt, keep[k], days, 0.975, allm), row(f"AI skipped: {k}", dt, ~keep[k], days, 0.975, allm)]
    # random picks of the same share, block by block
    blk = np.zeros(len(dt), int)
    for i, (a, b) in enumerate(folds):
        blk[(dt.touch_ts >= a) & (dt.touch_ts < b)] = i
    y = dt.y.values
    rand = np.empty(1000)
    gen = np.random.default_rng(2)
    for r in range(1000):
        m = np.zeros(len(dt), bool)
        for i in range(len(folds)):
            idx = np.nonzero(blk == i)[0]
            m[gen.choice(idx, int(round(len(idx) * KEEP)), replace=False)] = True
        rand[r] = y[m].mean()
    out += [f"| Random picks (1,000 draws of the same share) | {int(round(len(dt) * KEEP)):,} | - | mean {rand.mean():.1%} | 5th to 95th percentile {np.quantile(rand, .05):.1%} to {np.quantile(rand, .95):.1%} | - | - |",
            row("Simple rule: best 4-hour window chosen on the training part", dt, simple, days, 0.95, allm)]
    auc = {k: roc_auc_score(y, oof[k][test]) for k in oof}
    out += ["", f"Ranking quality (AUC, 0.5 = no skill): logistic {auc['logistic']:.3f}, lightgbm {auc['lightgbm']:.3f}.\n", "## Control: labels shuffled (must come out near the all-trades rate)\n", head]
    for k in shuf:
        out.append(row(f"Shuffled labels, {k[:-1]} run {int(k[-1]) + 1}: picked", dt, keep[k], days, 0.975, allm))
    out += ["\n## By block (AI picked vs all trades)\n", "| Block | All trades | win rate | logistic picked | lightgbm picked |\n|---|---|---|---|---|"]
    for i, (a, b) in enumerate(folds):
        m = blk == i
        if not m.sum():
            continue
        f = lambda k: f"{y[m & keep[k]].mean():.1%} of {int((m & keep[k]).sum())}"  # noqa: E731
        out.append(f"| {pd.to_datetime(a, unit='s'):%Y-%m} | {int(m.sum())} | {y[m].mean():.1%} | {f('logistic')} | {f('lightgbm')} |")
    out += ["\n## Does a higher score mean a higher win rate? (lightgbm, score deciles of every block pooled)\n", "| Score decile (10 = highest) | Trades | Mean score | Actual win rate |\n|---|---|---|---|"]
    sc = oof["lightgbm"][test]
    rank = pd.Series(sc).groupby(blk).rank(pct=True).values
    for dec in range(10):
        m = (rank > dec / 10) & (rank <= (dec + 1) / 10)
        out.append(f"| {dec + 1} | {int(m.sum())} | {sc[m].mean():.3f} | {y[m].mean():.1%} |")
    top = sorted(imp.items(), key=lambda kv: -kv[1])[:8]
    out += ["", "Most used features (lightgbm, last block, share of total gain): " + ", ".join(f"{k} {v / sum(imp.values()):.0%}" for k, v in top)]
    # preliminary verdict against the plan's stop sign
    sign = []
    for k in ("logistic", "lightgbm"):
        p = y[keep[k]].mean()
        lo, hi = days.rate_range(keep[k], 0.975)
        la, lb = days.lift_range(keep[k], allm, 0.975)
        ok = (lo > BE, la > 0, p > np.quantile(rand, .95))
        sign.append(f"- **{k}**: picked {p:.1%} (range {lo:.1%} to {hi:.1%}); range above break-even: {ok[0]}; lift range above 0: {ok[1]}; above random picks' 95th percentile: {ok[2]}.")
    out += ["\n## Phase 3 stop sign\n", *sign, "A model goes on to the lock-box only if it is above the random picks' 95th percentile (the plan's stop rule); PROVEN needs all three marks and the lock-box to agree."]
    (DATA / "zone15_ai_cv.md").write_text("\n".join(out) + "\n", encoding="utf-8")
    pd.DataFrame({"symbol": dt.symbol, "touch_ts": dt.touch_ts, "y": y, "logistic": oof["logistic"][test], "lightgbm": oof["lightgbm"][test]}).to_csv(DATA / "zone15_oof_scores.csv", index=False)
    print("\n".join(out))


if __name__ == "__main__":
    main()
