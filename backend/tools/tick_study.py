"""Phase 0 of PLAN-AI-BOT.md: is there ANY structure in the broker's raw OTC ticks that one-minute candles hide?

  python tools/tick_study.py [--db data/ticks.db] [--payout 85] [--pairs A,B] [--out data/ai]

The battery is fixed before any data is looked at (do not add tests after seeing results; that is a new study):
  1. serial correlation of tick-to-tick changes, lags 1 to 3
  2. average tick change by second of the minute (60 buckets)
  3. "inside the minute" trades: at second s (10 20 30 40 50) look at the move since the minute opened, then FOLLOW it or FADE it, expiry 30 s or 60 s after entry
     (20 trades; win rate against the break-even of the payout, draws left out)
Each pair's ticks are split by time: the first 60 % is where a test may be flagged, the last 40 % must repeat it. A test is a FINDING only if, on the first part, its p-value beats
0.05 divided by the number of tests run in total (Bonferroni, all pairs), and on the last part it points the same way with p < 0.05. As a self-check the same battery runs on a shuffled
copy of every pair (tick changes permuted, timestamps kept): it must produce zero findings, or the tool is wrong.
"""
from __future__ import annotations

import argparse
import json
import math
import sqlite3
import sys
import zlib
from pathlib import Path

import numpy as np

SECS = (10, 20, 30, 40, 50)
EXPIRIES = (30, 60)
LAGS = (1, 2, 3)
SPLIT = 0.6
MAX_AGE = 5          # a price older than this many seconds is not used as an entry or exit
MIN_TRADES = 200     # fewer decided trades than this in a part: the test is reported but cannot be flagged
OUT = Path(__file__).resolve().parent.parent / "data" / "ai"


def norm_sf(z: float) -> float:
    return 0.5 * math.erfc(z / math.sqrt(2))


def second_grid(ts: np.ndarray, px: np.ndarray):
    """Last known price for every whole second from the first tick to the last, and how old it is. Returns (t0, price, age)."""
    sec = np.floor(ts).astype(np.int64)
    t0, t1 = int(sec[0]), int(sec[-1])
    g = np.arange(t0, t1 + 1)
    idx = np.searchsorted(sec, g, side="right") - 1
    return t0, px[idx], g - sec[idx]


def battery(ts: np.ndarray, px: np.ndarray, payout: float) -> dict[str, dict]:
    """Every test of the fixed battery on this slice of ticks. Each result: p (the p-value used), eff (effect; positive = the direction the test calls interesting), n."""
    out: dict[str, dict] = {}
    if len(ts) < 1000:
        return out
    d = np.diff(px)
    n = len(d)
    sd = d.std()
    if sd == 0:
        return out
    # 1. serial correlation of tick changes
    dc = d - d.mean()
    for k in LAGS:
        r = float((dc[:-k] * dc[k:]).sum() / (dc * dc).sum())
        z = r * math.sqrt(n)
        out[f"autocorr lag{k}"] = {"p": 2 * norm_sf(abs(z)), "eff": r, "n": n, "two_sided": True}
    # 2. average tick change by second of the minute
    sm = (np.floor(ts[1:]).astype(np.int64)) % 60
    for b in range(60):
        m = sm == b
        nb = int(m.sum())
        if nb < 50:
            continue
        mean = float(d[m].mean())
        z = mean / (sd / math.sqrt(nb))
        out[f"second {b:02d} drift"] = {"p": 2 * norm_sf(abs(z)), "eff": mean / sd, "n": nb, "two_sided": True}
    # 3. inside-the-minute trades
    t0, P, age = second_grid(ts, px)
    ok = age <= MAX_AGE
    first_min = (t0 // 60 + 1) * 60 - t0              # offset of the first full minute start
    ms = np.arange(first_min, len(P) - 61 - max(SECS) - 1, 60)
    be = 100.0 / (100.0 + payout)
    for s in SECS:
        for E in EXPIRIES:
            e, x = ms + s, ms + s + E
            m = ok[ms] & ok[e] & ok[x] & (x < len(P))
            sig = np.sign(P[e[m]] - P[ms[m]])
            res = np.sign(P[x[m]] - P[e[m]])
            keep = (sig != 0) & (res != 0)
            sig, res = sig[keep], res[keep]
            nt = len(sig)
            for mode, win in (("follow", int((sig == res).sum())), ("fade", int((sig != res).sum()))):
                rate = win / nt if nt else float("nan")
                z = (rate - be) / math.sqrt(be * (1 - be) / nt) if nt else 0.0
                out[f"{mode} @{s}s expiry {E}s"] = {"p": norm_sf(z), "eff": rate - be, "n": nt, "wins": win, "rate": rate, "two_sided": False}
    return out


def shuffled(ts: np.ndarray, px: np.ndarray, seed: int) -> np.ndarray:
    d = np.random.default_rng(seed).permutation(np.diff(px))
    return px[0] + np.r_[0.0, np.cumsum(d)]


def study(series: dict[str, tuple[np.ndarray, np.ndarray]], payout: float, seed: int = 0) -> dict:
    """series: pair -> (ts, px) sorted by time. Returns the findings and the control's findings (should be none)."""
    def run(label: str, get) -> tuple[list[dict], int, dict]:
        disc, hold = {}, {}
        for pair, (ts, px) in series.items():
            pxx = get(pair, ts, px)
            cut = ts[0] + (ts[-1] - ts[0]) * SPLIT
            i = int(np.searchsorted(ts, cut))
            disc[pair] = battery(ts[:i], pxx[:i], payout)
            hold[pair] = battery(ts[i:], pxx[i:], payout)
        k = sum(len(v) for v in disc.values())
        alpha = 0.05 / max(k, 1)
        finds = []
        for pair in disc:
            for name, a in disc[pair].items():
                b = hold[pair].get(name)
                if b is None or a["n"] < (MIN_TRADES if "@" in name else 0) or b["n"] < (MIN_TRADES if "@" in name else 0):
                    continue
                if a["p"] >= alpha:
                    continue
                sign = 1 if a["eff"] > 0 else -1
                hp = b["p"] if not b["two_sided"] else (b["p"] / 2 if b["eff"] * sign > 0 else 1 - b["p"] / 2)
                if not b["two_sided"] and sign < 0:
                    continue                                          # a trade test is only interesting above break-even
                if hp < 0.05 and b["eff"] * sign > 0:
                    finds.append({"pair": pair, "test": name, "discovery_p": a["p"], "discovery_eff": a["eff"], "holdout_p": hp, "holdout_eff": b["eff"], "n": a["n"], "n_holdout": b["n"]})
        return finds, k, disc

    finds, k, disc = run("real", lambda p, ts, px: px)
    ctrl, kc, _ = run("control", lambda p, ts, px: shuffled(ts, px, seed + zlib.crc32(p.encode()) % 1000))
    return {"tests": k, "alpha": 0.05 / max(k, 1), "findings": finds, "control_findings": ctrl, "_disc": disc}


def describe(ts: np.ndarray, px: np.ndarray) -> dict:
    dt = np.diff(ts)
    d = np.diff(px)
    gaps = int((dt > 10).sum())
    dec = max((len(f"{v:.8f}".rstrip("0").split(".")[1]) for v in px[:2000]), default=0)
    return {"ticks": len(ts), "days": round((ts[-1] - ts[0]) / 86400, 2), "ticks_per_min": round(len(ts) / max((ts[-1] - ts[0]) / 60, 1), 1),
            "interval_median_s": round(float(np.median(dt)), 3), "interval_cv": round(float(dt.std() / max(dt.mean(), 1e-9)), 2), "repeat_share": round(float((d == 0).mean()), 3),
            "decimals": dec, "gaps_over_10s": gaps}


def load(db: str, pairs: list[str] | None, min_ticks: int = 5000) -> dict[str, tuple[np.ndarray, np.ndarray]]:
    c = sqlite3.connect(f"file:{db}?mode=ro", uri=True)
    syms = pairs or [r[0] for r in c.execute("SELECT sym FROM ticks GROUP BY sym HAVING COUNT(*) >= ?", (min_ticks,))]
    out = {}
    for s in syms:
        rows = np.array(c.execute("SELECT ts, px FROM ticks WHERE sym=? ORDER BY ts", (s,)).fetchall(), dtype=float)
        if len(rows) >= min_ticks:
            out[s] = (rows[:, 0], rows[:, 1])
    return out


def report(series, res: dict, payout: float) -> str:
    be = 100 / (100 + payout)
    L = [f"# Tick-level OTC study\n", f"Pairs: {', '.join(series)}. Payout {payout:g}% (break-even {be:.1%}). Tests run: {res['tests']}; flag threshold p < {res['alpha']:.2e} on the first 60%, then p < 0.05 on the last 40%.\n",
         "## What the ticks look like\n", "| Pair | Ticks | Days | Ticks/min | Interval median s | Interval spread (CV) | Same price as before | Decimals | Gaps >10 s |", "|---|---|---|---|---|---|---|---|---|"]
    for p, (ts, px) in series.items():
        s = describe(ts, px)
        L.append(f"| {p} | {s['ticks']:,} | {s['days']} | {s['ticks_per_min']} | {s['interval_median_s']} | {s['interval_cv']} | {s['repeat_share']:.1%} | {s['decimals']} | {s['gaps_over_10s']} |")
    L.append("\n## Findings (passed both parts)\n")
    if res["findings"]:
        L += ["| Pair | Test | First-part p | Last-part p | First-part effect | Last-part effect | Trades/ticks (first, last) |", "|---|---|---|---|---|---|---|"]
        for f in res["findings"]:
            L.append(f"| {f['pair']} | {f['test']} | {f['discovery_p']:.2e} | {f['holdout_p']:.3f} | {f['discovery_eff']:+.4f} | {f['holdout_eff']:+.4f} | {f['n']:,}, {f['n_holdout']:,} |")
    else:
        L.append("None. No test beat the corrected threshold and repeated on the later part of the data.")
    L.append(f"\n## Self-check: the same battery on shuffled copies\n\n{len(res['control_findings'])} findings (must be 0; more means the tool or the threshold is wrong and nothing above can be trusted).")
    L.append("\n## Verdict\n")
    if res["control_findings"]:
        L.append("INVALID: the control produced findings.")
    elif res["findings"]:
        L.append("STRUCTURE FOUND in the list above. It is a lead, not a strategy: next is a fresh recording, same tests, then the paper stage of PLAN-AI-BOT.md. Do not trade it on this result alone.")
    else:
        L.append("NO STRUCTURE in these ticks that the battery can see. OTC stays untradeable for prediction (PLAN-AI-BOT.md phase 0 gate not passed).")
    return "\n".join(L) + "\n"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", default=str(Path(__file__).resolve().parent.parent / "data" / "ticks.db"))
    ap.add_argument("--payout", type=float, default=85.0)
    ap.add_argument("--pairs", default="")
    ap.add_argument("--out", default=str(OUT))
    a = ap.parse_args()
    if not Path(a.db).exists():
        print(f"no tick file at {a.db}: start the recorder first (TICK_REC_PAIRS), see app/tickrec.py")
        return 1
    series = load(a.db, [p for p in a.pairs.split(",") if p] or None)
    if not series:
        print("no pair has enough ticks yet (needs 5,000; two weeks of recording is the plan)")
        return 1
    res = study(series, a.payout)
    md = report(series, res, a.payout)
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    (out / "tick_study.md").write_text(md, encoding="utf-8")
    (out / "tick_study.json").write_text(json.dumps({k: v for k, v in res.items() if not k.startswith("_")}, indent=1), encoding="utf-8")
    print(md)
    return 0


if __name__ == "__main__":
    sys.exit(main())
