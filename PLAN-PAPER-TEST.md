# Plan: paper test of the evening window on the broker's own candles

Written 2026-12-03. Nothing here is built. Nothing is sent to users. This is the only lead that survived (see PLAN-AI.md section 11).

## 1. What is being tested (fixed now; no change after the first trade)
**The rule:** the looser 15-minute zone rule exactly as in `backend/tools/zone_rule.py` (engulfing at a swing, k=2, any break, first 1-minute touch, enter at the next 1-minute open, 5-minute expiry), **only when the touch happens 20:00 to 23:59 UTC** (1:30 to 5:30 AM India time), on the 8 pairs EURUSD GBPUSD USDJPY AUDUSD USDCAD EURJPY GBPJPY EURGBP, weekdays. No martingale, 1 unit per trade, overlapping trades allowed (paper).

**What we claim from the history (Dukascopy prices, 2024 to Nov 2026):** about 59% win rate in that window (58.5% of 1,620 on Jan 2024 to Nov 2025, 60.1% of 937 on Dec 2025 to Nov 2026, 57.1% of 224 on Sep to Nov 2026), against about 54% in the other hours.

**What is not known, and what the test is for:** (1) do the broker's own prices give the same trades and the same win rate; (2) is the broker open and paying enough at those hours; (3) does it hold on days nobody has seen yet.

## 2. Two facts that can kill it before any trade
1. **Payout.** Break-even is 54.1% at 85%, 55.6% at 80%, 57.1% at 75%, 58.8% at 70%, 83% at 20%. The local database shows the 8 live pairs at 20 to 30% payout with the market closed (a weekend snapshot, so it proves nothing about weeknights). If the broker pays under 75% in the evening window, a 59% rule earns nothing. **A trade only counts for the verdict when the broker's payout at entry is 80% or more.** All other trades are still recorded and shown separately.
2. **Hours and liquidity.** 21:00 to 22:00 UTC is the daily rollover; Friday closes about 22:00 UTC (Fridays hold only 169 of 2,557 historical evening trades against about 600 on other weekdays). The broker may close or cut payout then.

## 3. Stages and stop signs
| Stage | Work | Time | Stop if |
|---|---|---|---|
| 0. Survey | Log, every 5 minutes, each of the 8 live pairs: open or closed, payout. Make sure the feed stores their 1-minute candles all weekday (it needs about 3 days of history to form zones). Reuse `feed_stats` / `instruments`; add one small table `payout_log`. | 10 trading days | fewer than 4 pairs are open with payout 80% or more for at least 60% of the 20:00 to 24:00 UTC minutes: stop, the lead is untradeable at this broker |
| 1. Shadow tester | `app/zonerule.py` made from `tools/zone_rule.py` (same code, new test that live and batch give identical trades on stored candles), evening filter, table `paper_zone_trades` (pair, side, zone, touch time, entry price, payout, result), settled from the broker's 1-minute candles. Read-only: no orders, no alerts. | 2 to 3 days | identical-trades test fails |
| 2. Agreement check | Run the same rule on Dukascopy and on the broker candles for the same days. Report: share of trades found on both, win rate on each. | after the first 20 trading days | the broker's candles find under half of the Dukascopy trades (the rule is not stable on the broker's prices; stop) |
| 3. Run | Collect settled trades. One admin card: counts, win rate, range, profit at the real payout, by pair and hour, payout-eligible versus all. | about 73 trades a month on all 8 pairs, fewer if payout or hours cut some: 300 trades takes about 4 months, 600 about 8 | the kill line below |

## 4. Kill line and verdict (pre-registered, settled trades with payout 80% or more)
Checkpoints use the chance of seeing this few wins if the true rate were 57% (the history) at under 5%:
| Settled trades | Kill if wins at most | Win rate | Break-even to reach (80% payout, 55.6%) |
|---|---|---|---|
| 100 | 48 | 48.0% | 56 wins |
| 200 | 101 | 50.5% | 112 wins |
| 300 | 156 | 52.0% | 167 wins |
| 600 | 321 | 53.5% | 334 wins |

- **Kill:** at or below the line at any checkpoint: the lead is dropped and shown as NO LIFT.
- **Honest limit:** even a real 57% rule reaches break-even at 300 trades only 70% of the time, and a rule that is really 54% still gets there 30% of the time. So 300 trades can **reject** the idea, it cannot **prove** it. The verdict is **SUPPORTED** only at 600 settled trades with a 95% range above break-even. Before that the best word is "on track" or "killed".
- **No tuning while it runs:** hours, pairs, rule, expiry and the 80% payout line stay fixed. A different idea is a new test with its own kill line.

## 5. What it needs from you
- Nothing for stages 0 to 2 except approval to build them. They touch only new files plus a small read-only logger; no change to existing strategies or what users see.
- A production deploy for the payout log and the shadow tester (the local database has almost no broker real-market candles: a few hundred candles from 11 to 13 Nov, so the test must run on the production feed).
- Optionally, you can hand-test the same window yourself at those hours with the demo sheet (`reports/zone-rule-demo-sheet-2026-11-28.pdf`), logging the payout shown. It counts as extra evidence, not as the verdict.

## 6. If it works
SUPPORTED at 600 trades would make the evening window a **paper lane** (lane panel in PLAN-AI.md section 10), shown with its live record. Sending it to users as a signal remains a separate decision, with the same wording as everything else here: not sure-shot, loses about 4 trades in 10.

## 7. Status (2026-12-03)
**Built and tested, not deployed:** stages 0 and 1.
- `backend/app/zonerule.py`: the one copy of the rule (the history study `tools/zone_rule.py` now imports it; same 26,504 trades and 13,846 wins as before).
- `backend/app/zonepaper.py` + migration 24 (`payout_log`, `paper_zone_trades`): payout survey every 5 minutes, evening-window scan once a minute (only in the window and while trades are open), forward-only, settled from the broker's candles, kill lines and survey gate as in sections 3 and 4. Switch off with `QXS_ZONEPAPER=off`.
- `GET /api/zonepaper` (admin only) and the admin page **Paper test** (menu, feature flag `menu.zonepaper`).
- `backend/tests/test_zonepaper.py`: live scanning gives exactly the batch study's trades (same pair, side, touch, zone, entry, result); trades before the start are not recorded; pending trades settle later; payout under 80%, closed market or late discovery do not count; survey gate; kill lines (48 of 100 killed, 49 not); a broken table never takes the server down.

**To start the clock:** deploy to production. The test starts itself the first minute the server runs it (`zonepaper_start`). The server needs the broker's live pairs: the server-side feed worker follows every open pair by default (`app/feedworker.py`), but if it is not running on production, live-pair candles are only stored while someone has a Quotex tab open on them, and the test will see no trades. Check on the **Paper test** page after the first weeknight: "Checks" per pair should be filling in the survey table, and "last scan" should say how many candles it read.

**Not built yet:** stage 2, the agreement check against Dukascopy (needs 20 trading days of broker candles first).
