# Plan: AI that picks the better trades of each strategy, and shows how much it helped

Written 2026-12-02. Nothing below is built yet except where it says "exists". Request: improve the strategies with AI, download and train on history where needed, take only high-quality trades, and show next to every strategy how much the AI improved it.

## 1. Where we stand (measured, not hoped)
| Strategy / part | Result so far | Source |
|---|---|---|
| Zone rule, looser (engulfing at a swing + any break, 15-min zones, enter next 1-min open, 5-min expiry) | **55.6% of 4,189** (Dec 2025-Aug 2026), **55.3% of 1,040** (Sep-Nov 2026). Break-even 54.1% at 85% payout. Unproven, thin | `confirm_15m.py`, real market, Dukascopy prices |
| Zone rule, your strict version (3 lower highs + 3 lower lows) | 52.7% of 237 on older data: **fail** | same |
| Setup A (fade a big 5-min candle) | 61.6% of 336, not proven | manual test plan PDF |
| Built-in strategies, AI advisor, Risk advisor, Edge Lab, AI Momentum | about 50% on stored **OTC** candles; "no proven skill" | README, `ai.py`, `risk.py`, `edgelab.py` |
| Many stacked filters | looked like 80%+ on old data, fell to about 60% on new data, and a coin-flip control fell the same way | filter study |

Two lessons shape everything below: (1) OTC candles show no edge to learn from; the only edge that repeated is on **real-market** prices. (2) Searching many filters makes luck look like skill, so the AI must be judged on data it never saw, against controls.

## 2. What already exists (reuse, do not rebuild)
`ai.py` + `minigbm.py` (walk-forward, shuffled-label control), `risk.py` (learns where a strategy loses, tags RISKY, builds a filtered paper copy), `clinic.py`, `edgelab.py`, `battery.py` (fixed test battery and ledger of ideas tried), champion / challenger upgrades, `tools/ml_bakeoff.py` with LightGBM in `backend/.venv-ml`, `zones.py`, `engulf.py`, `structure.py`. Admin pages: AI, Strategies, StrategyDetail, Clinic, EdgeLab.

**What is missing:** (a) real-market history to train on, (b) the zone rule as a strategy inside the app, (c) a model that scores each *trade* of a strategy with strategy-specific context, (d) one fair "AI lift" number per strategy on the pages.

## 3. The idea: AI as a trade picker, not a predictor
The AI does **not** guess the next candle. Each strategy produces candidate trades. For every past candidate we know whether it won. A model learns, from the situation at entry, how likely each candidate is to win. We then take only the top share, and measure that share against all candidates on unseen data.

Features at entry (only what was known then): zone height and age in ATR, how far the break closed beyond the level, engulfing body size, how many candles since the break, how fast and straight price approached the zone (last 5-15 minutes), how deep the touch candle went in, volatility percentile, 1-hour and 4-hour trend and position in the day's range, hour / weekday / near-rollover flag, pair, result of the previous trade on that pair. About 30 columns. Same pipeline for Setup A and for the app's own strategies (their backtest trades already carry context columns).

## 4. How "AI improvement" is measured, per strategy
Always on the **unseen** period only, with the keep-share fixed before looking.

| Line | Meaning |
|---|---|
| All trades | the strategy on its own |
| AI picked | candidates the AI scored in its top share |
| AI skipped | the rest (should do worse; if not, the model learned nothing) |
| Random picks | same share chosen at random, 1,000 draws (the luck yardstick) |
| Simple rule | the best single filter (such as an hour window) chosen on the training part; the AI must beat this too |

Each line shows wins / trades, win rate with a 95% range (whole days resampled), profit per 100 trades at the payout, and share kept. **AI lift = AI picked minus All trades**, with its range. Status shown on the page:
- **PROVEN**: AI-picked range stays above break-even, lift range above 0, beats random picks' 95th percentile, and the lock-box agrees (below);
- **NOT PROVEN**: better but not clear of luck;
- **NO LIFT**: same or worse. Shown honestly; a strategy can sit at NO LIFT forever.

Live side by side: from the day the score exists, every candidate is recorded with its score (**shadow mode**); both groups settle like any signal, so the page also shows the *live* "all vs AI picked" record. Existing champion / challenger rules apply: nothing is promoted on backtest numbers alone.

## 5. Guard rails (what stopped fake results before)
1. Time-ordered folds only (train on earlier months, 3-day gap, predict the next month). Never a random split.
2. **Lock-box:** the newest 3 months (Sep-Nov 2026 now) are not touched while choosing features, model or keep-share. Opened once at the end; if they disagree, the result is "not proven", whatever the earlier folds said.
3. Shuffled-label control must score about 50%. If it does not, the pipeline is broken and nothing is published.
4. Small search: 2 models (logistic regression, LightGBM), a short list of keep-shares, all counted in the existing ledger so the 95% range widens with every try.
5. No threshold chosen on the test data. Probabilities calibrated, so "62%" means about 62%.
6. The test that the candidate generator in the app and the batch code give **identical** trades on stored candles, so live matches what was measured.

## 6. Data to download (each download asked for separately, with file count, size and source)
Source stays Dukascopy 1-minute BID candles for the same 8 pairs (EURUSD GBPUSD USDJPY AUDUSD USDCAD EURJPY GBPJPY EURGBP). About 11 KB a file; the server is slow and flaky (about 6-7 files a minute last time), so downloads run in the background, resumable, over several nights.

| Step | Files | Size | Time at last speed | Why |
|---|---|---|---|---|
| D1: fill the 462 missing weekdays of Dec 2025-Aug 2026 | about 460 | about 5 MB | about 1 hour | the zone rule loses context on gaps |
| D2: Jan 2024-Nov 2025 | about 4,100 | about 45 MB | 10-11 hours | roughly 15,000 more trades to learn from |
| D3 (only if D2 shows lift): 8 more pairs, same period | about 8,000 | about 90 MB | 20+ hours | more variety |
| D4: the broker's **own** real-market candles, collected by the app's feed on weekdays | none | free | ongoing | the broker's prices differ from Dukascopy; this is the real test |

Total candidates expected after D2: about 20,000 for the looser zone rule. That is enough to detect a lift of about 3 points on the kept third, **not** a 1-point lift. OTC history cannot be downloaded from anywhere; only what the app collects counts, so retest OTC once prod has 3 months stored.

## 7. Phases, with a stop sign at each
| # | Work | Output | Stop if |
|---|---|---|---|
| 1 | Candidate generator for the looser zone rule (batch, from `zone_study.py`), baseline table, no AI | the "All trades" line, per month and per pair | baseline below break-even on the lock-box |
| 2 | Downloads D1, D2 (approval first) | candle store of about 2.8 years | download blocked or data unreadable |
| 3 | Features, logistic + LightGBM, time-ordered folds, controls | lift table per fold, kept share curve | AI picked is not above random picks |
| 4 | Lock-box opened once | the verdict: PROVEN / NOT PROVEN / NO LIFT | any of the 3 statuses is final for this model |
| 5 | In the app: `zonerule.py` strategy (paper), export the chosen model (the live app has no LightGBM; use `minigbm` if it scores close, else export trees to numpy), score every candidate, shadow log | "AI score" on signals, candidates recorded | the identical-trades test fails |
| 6 | Pages: **AI lift** card on Strategies and StrategyDetail (the table in section 4, backtest and live), a column in the strategy list, RISKY-style tag "AI: top / skipped" on signals | one place to see AI gain per strategy | none |
| 7 | Repeat phases 3-4 for Setup A, then the built-in strategies (on real-market data only) | a lift line for each | NO LIFT is a valid, shown result |
| 8 | Weekly retrain, ledger entry, live shadow record, broker real-market check (D4) once 300+ settled | trust built on live numbers | live record below break-even |

Rough effort: phase 1 one day, phase 3-4 two days, phase 5-6 three days, plus download time. Live proof needs weeks of settled trades.

## 8. What to expect, honestly
- A good result is something like 55.6% rising to 58-60% on about a third of the trades. At 85% payout 59% earns about 9% of stake per trade. It still loses 4 in 10. It is not a 90% method and will not be shown as one.
- If the strategy has no edge, picking its best situations rarely creates one (the Risk advisor already found this on 34,263 Confluence trades). Expect NO LIFT for the weak strategies; the page will say so.
- The AI only helps users if it holds on the broker's own prices. Until D4 and live shadow agree, it stays paper-only and is not sent to users as a signal.
- Payouts differ (70-92%); break-even moves with them (58.8% at 70%, 52.1% at 92%). The lift card uses each pair's real payout.

## 9. Decisions needed (my recommendation first)
1. Start with phase 1 now (no download, no code in the app): yes.
2. Strategies in order: looser zone rule, then Setup A, then the built-ins.
3. Approve D1 and D2 when phase 1 shows the baseline holds on the lock-box (I will ask with exact numbers then).
4. Keep-share: fix at the top 30% before testing (lets the lift be measured cleanly), unless you prefer a different share.
5. Lanes (section 10): manual first, then auto that can only turn a lane on as **paper**; going live stays your click.

## 10. Timeframe lanes: fast 1-minute trades and slower trades, assigned manually or automatically (added 2026-12-02 from your request)
**What the app does today.** Each strategy has a manual list of timeframes (1m, 5m, 15m: checkboxes in the Strategy builder). A trade always expires after ONE candle of its own timeframe (`expiry_candles` other than 1 is rejected in `spec.py`). There is no 30m or 1h, no automatic choice, and the chart that finds the setup is the same chart that sets the entry. The zone rule needs them to differ (15-minute structure, 1-minute entry, 5-minute expiry).

**What we measured.** Longer is not automatically more accurate. Zone rule: 1-minute chart about 51%, 15-minute chart about 55%; expiry of 5 versus 15 minutes made little difference (55.6% versus 54.8%). So accuracy is measured per lane, never assumed.

**Lane** = structure timeframe + entry timeframe + expiry. Examples: zone rule on 15m, enter on 1m, 5-minute expiry (tested); Setup A on 5m with 5-minute expiry; 30m and 1h structure as new candidates to test.

| Part | Manual | Auto |
|---|---|---|
| Which lanes a strategy runs | A **Lanes** panel on the strategy: tick lanes; each lane is Off, **Paper** (recorded and settled by itself, no alert) or **Live alerts** | Each night every lane of every strategy is tested on the newest unseen data with the same battery and ledger. A lane switches on as **Paper** only when it is PROVEN or PROMISING with enough trades |
| Switching off | your click | live record below break-even after 300 settled trades (the existing champion / challenger rule) |
| Going to Live alerts | your click | never automatic |

Every lane shows its own record (backtest, live, and the AI lift of section 4) beside its toggle. Signals carry a lane label ("15m zone, 5 min") and a tier: "High accuracy" only for a PROVEN lane with an AI-picked trade; everything else says Paper. Never "sure shot".

"Automated paper trades" already exists as recorded, auto-settled signals. The app is read-only and does not place orders on the broker.

**To build:** lane fields in the spec (structure, entry, expiry) and expiry longer than one candle; the engine and backtest settle at entry plus expiry; 30m and 1h candles built from 1m (5m and 15m already are); the Lanes panel; the nightly lane test (reuses `battery.py`); a test that live and batch give identical trades. Lane fields land with phase 5 (the zone rule needs them anyway), the panel with phase 6, the nightly test with phase 8. About 3-4 extra days.

## 11. Progress log
**2026-12-03, downloads D1 + D2 done** (6,080 files, Jan 2024 to 27 Nov 2026, `backend/data/dukascopy`). Full-history baseline of the looser 15-minute zone rule: 54.0% of 25,656 (break-even 54.1%); never-seen Jan 2024 to Nov 2025 53.4%; lock-box (Sep to Nov 2026, 2,230 trades after the gap fill) 53.8%. The phase 1 stop rule tripped; continued on the user's go-ahead because a picker is meant for a break-even rule.

**2026-12-03, phase 3 done** (`tools/zone_ai_cv.py`, `data/ai/zone15_ai_cv.md`, ledger in `data/ai/ledger.csv`). Walk-forward, 10 two-month blocks Jan 2025 to Aug 2026, 14,653 trades, lock-box not read:
- All trades 54.5%; AI picked (top 30%) logistic 56.7%, LightGBM 56.6% (lift +2.2 / +2.1 pts, 97.5% range +0.6 to +3.9 / +3.7); above random picks' 95th percentile (55.5%); AI skipped 53.6%.
- Shuffled-label control 54.1% to 55.4% (lift range includes 0 in all six runs). AUC only 0.517 / 0.521.
- **Simple rule beats it per trade:** the 20-24 UTC window alone is 59.0% of 1,561 (about 11% of trades). Much of the AI lift is that window (about 20-25% of AI picks sit in it). Outside the window: logistic picks 55.8% of 3,296 vs 53.4% not picked; LightGBM 54.8% vs 53.7% (weak).
- Status for now: **NOT PROVEN**, since the plan also requires beating the simple rule. Phase 4 (open the lock-box once) not run yet.

**2026-12-03, phase 4 done: lock-box opened once** (`tools/zone_ai_lockbox.py`, `data/ai/zone15_lockbox.md`; the script refuses to run again). Sep to Nov 2026, 2,230 trades, models trained on 23,396 earlier ones:
- All trades 53.8%; AI picked logistic 54.4% (lift +0.6, range -3.6 to +4.9), LightGBM 55.9% (lift +2.1, range -2.0 to +6.0); both inside the random-picks range; AUC 0.500 / 0.499 (no ranking skill on these months).
- Evening window 20-24 UTC: 57.1% of 224 (range 51.8% to 62.3%): same direction as before, too few trades to be clear.
- **Final status for these models on the zone rule: NOT PROVEN** (the walk-forward gain of about 2 points did not repeat). Phase 5 (putting the model in the app) is not justified for the zone-rule model. Open item: the evening window as a paper-only lead, to be tested on the broker's own candles (D4) and live shadow.
