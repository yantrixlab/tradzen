"""The supply / demand zone rule as a list of candidate trades (AI plan, phase 1). Read-only on candle files. The rule itself is app/zonerule.py (shared with the live paper test); this file only loads Dukascopy files and re-exports it.

THE RULE (the looser version, the one that held on unseen history; the strict version is the same code with n=3)
  chart          15-minute candles built from 1-minute candles (a bucket needs at least 12 of its 15 minutes)
  swing          a candle higher (lower) than the k=2 candles on each side; it is only known 2 candles later - no hindsight
  zone (SELL)    a bearish engulfing at a swing high (the red candle is the one before the swing, the swing itself, or one of the 2 after):
                 the zone runs from the engulfed green candle's open up to the top of the pattern (its highs and the swing high)
  valid          a later candle CLOSES below the previous swing low (n=3 also needs 3 lower highs and 3 lower lows first)
  dead           a candle closes above the zone top before that
  trade          the first 1-minute touch of the zone after the zone is known; wait for that minute to close, ENTER at the next minute's open, 5-minute expiry
  BUY            the same code on price turned upside down
A zone waits at most 200 candles; zones never carry over a data gap.
Every candidate is returned with what was known, so a model can learn from it later. `outcome` columns use only prices after entry.

  python tools/zone_rule.py <folder of .bi5 files> [more folders]     (prints the trade count and win rate)
"""
from __future__ import annotations

import lzma
import sys
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))   # backend/: the rule itself lives in app/zonerule.py
from app.zonerule import (EXPIRY_MIN, K, MAX_WAIT, N_LOOSE, N_STRICT, TF, candidates, first_touch, resample, win_rate, zones)  # noqa: E402,F401  (the one copy of the rule)

# ----------------------------------------------------------------------------------------------- data
def load_candles(*folders) -> tuple[pd.DataFrame, int]:
    """Dukascopy 1-minute BID candles (.bi5, LZMA, 24-byte big-endian rows). Unreadable files are skipped and counted. Columns: symbol, ts (UTC seconds), o, h, l, c, v."""
    rows, bad = [], 0
    for folder in folders:
        for f in sorted(Path(folder).glob("*.bi5")):
            pair, day = f.stem.split("_")
            try:
                raw = f.read_bytes()
                if not raw:
                    continue
                raw = lzma.decompress(raw)
            except (lzma.LZMAError, OSError):
                bad += 1
                continue
            a = np.frombuffer(raw[: len(raw) // 24 * 24], dtype=[("s", ">i4"), ("o", ">i4"), ("c", ">i4"), ("l", ">i4"), ("h", ">i4"), ("v", ">f4")])
            scale = 1e3 if pair.endswith("JPY") else 1e5
            d = pd.DataFrame({"ts": pd.Timestamp(day).value // 10**9 + a["s"].astype(np.int64), "o": a["o"] / scale, "h": a["h"] / scale,
                              "l": a["l"] / scale, "c": a["c"] / scale, "v": a["v"].astype(float)})
            d["symbol"] = pair
            rows.append(d[d.v > 0])
    if not rows:
        return pd.DataFrame(columns=["symbol", "ts", "o", "h", "l", "c", "v"]), bad
    return pd.concat(rows, ignore_index=True).sort_values(["symbol", "ts"]).drop_duplicates(["symbol", "ts"]).reset_index(drop=True), bad


if __name__ == "__main__":
    data, bad = load_candles(*sys.argv[1:])
    print(f"{len(data):,} one-minute candles, {data.symbol.nunique()} pairs, unreadable files {bad}")
    c = candidates(data)
    w, tot, p = win_rate(c)
    print(f"{len(c)} candidates, {w} wins of {tot} decided = {p:.1%}")
