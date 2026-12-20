# Plan: a validation-gated AI signal engine

Written 2026-12-05. This is the plan for "an AI bot that predicts from market structure and candles". It is built around one fact: **everything measured so far says the broker's OTC candles have no forward edge**, so the first job of the bot is to find out whether any edge exists and to switch itself off when it does not. No accuracy number is promised anywhere in this plan.

## 1. What the history says (do not re-derive)
| Test | Result |
|---|---|
| Chart structure reading, ~49k OTC candles | 47% next candle, ~50% ten candles later |
| 12,833 settled signals, 1,694 OTC rules | candle 1 won 50.0%; no rule held on unseen data; model on last 10 candles AUC 0.499 |
| LightGBM trade-picker on the zone rule (lock-box Sep-Nov 2026) | picked 54.4-55.9%, AUC 0.50, inside random picks: NOT PROVEN |
| User's own zone method, unseen real-market data | 52.7% of 237 (the earlier 63% was luck) |
| Looser 15m zone rule, 25,656 trades, Jan 2024-Nov 2026 | 54.0%, break-even 54.1% |
| Only open lead: touches 20-24 UTC | 57-60% on three separate periods, caveat Dukascopy bid prices |

Break-even win rate = 100 / (100 + payout): 51.6% at 94%, 54.1% at 85%, 56.5% at 77%. A coin flip loses on every pair.

## 2. Which AI, and what it costs
| Part | Tool | Cost | Role |
|---|---|---|---|
| Predictor | logistic regression / LightGBM trained locally (already in `tools/zone_ai_cv.py`) | 0 | the only thing allowed to score a trade |
| Explainer (optional) | Claude Haiku 5.5 | about 1-5 USD a month | writes the plain-language "why" on an alert card; never decides, never sees the outcome |
| Data | Dukascopy (have 760 days), broker feed (needs the PyQuotex spike, only the user can run it) | 0 | |

A language model reading candles is the same chart reading that scored ~50%; it is not used as a predictor. Deep nets / fine-tuning on candles: skipped (nothing to learn, they overfit).

## 3. Architecture
```
feed -> candidates (rules) -> features -> small model -> GATE -> alert / paper / (live later)
                                                         |
                                       proof status, drift monitor, risk guard, ledger
```
The GATE is the product: a strategy reaches users only with status SUPPORTED, and falls back automatically when its rolling win rate drops under break-even.

## 4. Phases and gates (a failed gate ends that branch; nothing is "tuned" until it passes)
**Phase 0: tick-level OTC study (about 3 weeks).** All earlier OTC tests used 1-minute candles; the app never stored raw ticks, so this is the one place structure could still hide (a generated price feed can have cadence, repeats, digit or second-of-minute patterns that candles hide). Steps: (a) `app/tickrec.py` records raw ticks of chosen pairs to its own file `data/ticks.db` (off unless `TICK_REC_PAIRS` is set; about 25 MB a day for 5 pairs); (b) `tools/tick_study.py` runs a fixed battery with a shuffled control and a Bonferroni-corrected threshold; (c) record 14+ days, run once. **Gate:** any test whose corrected 95% range clears break-even at the pair's payout AND is still true on the last 40% of the days it was not chosen on. Otherwise OTC is declared untradeable and the lead moves to real-market pairs only.

**Phase 1: real-market paper test (the existing `PLAN-PAPER-TEST.md`).** Deploy what is built (payout survey, evening-window paper trades). Kill lines 48/100, 101/200, 156/300, 321/600. SUPPORTED only at 600 settled trades with payout >= 80%.

**Phase 2: model inside a proven rule only.** Train the trade-picker on the candidates of a rule that passed Phase 0 or 1. Walk-forward, lock-box opened once. Gate: beats the 95th percentile of random picks and the shuffled control.

**Phase 3: shadow mode, 4 weeks.** Live predictions logged, hidden from users; live win rate must sit inside the backtest's range.

**Phase 4: hardening.** Drift monitor with automatic disable; stake cap, daily loss stop, no martingale (MTG1 lost 257 units at 77% accuracy); ledger of every signal and outcome; the admin card shows proof status. Auto-execution on the broker is a separate decision (ban risk; credentials are never handled by Claude).

## 5. Likely outcome
Most likely Phases 0-1 find nothing, and the product is a tool that honestly says "no trade". If the evening window (57% of 224, not clear) is real, the machinery above turns it into a measured, monitored strategy.

## 6. Status
- 2026-12-05 Phase 0 code written (recorder, study tool, tests). Nothing deployed. Recording needs the user to choose pairs and set `TICK_REC_PAIRS` on the server that receives the feed.
- Built and tested 2026-12-05 (not deployed, not committed): `backend/app/tickrec.py` (hooked in `engine.on_tick`, flushed from the housekeeping loop in `main.py`, status at `GET /api/tickrec`), `backend/tools/tick_study.py`, `backend/tests/test_tick_study.py` (7 tests; planted serial correlation and in-minute momentum are found; 30 random-walk seeds gave 0 findings and 0 control findings). No real ticks exist yet, so no study result exists.
- To start phase 0: on the server that receives the feed set `TICK_REC_PAIRS=CADJPY_otc,USDBRL_otc,...` (5 pairs is about 25 MB a day), restart, check `/api/tickrec`, record at least 14 days, then run `python tools/tick_study.py --payout 85` once. Do not rerun with different tests; a new battery is a new study.
