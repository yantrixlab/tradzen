"""Built-in strategy library: widely used indicator techniques expressed as specs (see spec.py). They ship in *paper* mode - signals are
recorded and settled like any other, but no alerts fire until you promote a strategy to *live*. None is presumed profitable; the
dashboard measures all of them the same way.
"""
from __future__ import annotations

DEFAULT_KEY = "confluence-5"
ALL_TFS = [60, 300, 900]


def _single(indicators: list[dict], call: str | None, put: str | None, name: str, min_candles: int = 60, filters: list | None = None) -> dict:
    return {"engine": "spec/1", "kind": "factors", "timeframes": ALL_TFS, "indicators": indicators,
            "factors": [{"id": "signal", "name": name, "weight": 100, "kind": "expr", "call": call, "put": put}],
            "gates": {"min_candles": min_candles, "min_agree": 1}, "filters": filters or [], "expiry_candles": 1}

def _cover_reversal() -> dict:
    """Hammer / shooting star -> a weak level -> a run toward it -> a decisive candle back. The weak high (a star's high) / weak low (a hammer's low) and everything price does
    on its way back to it is tracked by the `weak` indicator (weaklevels.py: wk.hi_* / wk.lo_*); the colour of the setup candle does not matter. A signal needs ALL three factors on the
    candle that just closed (min_agree 3); [1] = the candle before it (the last candle of the run). Distances are in ATR, so it needs no per-pair number.
      1. SETUP  a pin bar armed a weak level (star: long UPPER wick of at least 2x the body and little wick below; hammer: the mirror) and a run has followed it.
      2. RUN    price ran toward the level since the star (a green candle for a star, a red one for a hammer), whether it stopped short, wicked into the level or broke through it.
                Flat / tiny-bodied candles (dojis) among the run candles are ignored.
      3. TRIGGER the FIRST time the colour changes (wk.hi_ret / lo_ret == 1: the first real red candle after the green run for a star, the first real green after the red run for a hammer): it has a
                real body (at least 30 % of its range, so a flat candle never triggers) and closes beyond the previous candle's close. That candle is the signal, one candle earlier
                than waiting for a second confirming candle; the setup is spent after it.
    Early alert (`heads_up`): one candle or more before the signal, when the setup is armed and price runs toward the level (within 1 ATR) or has broken it with 2+ closes."""
    ind = [{"id": "a", "type": "atr", "n": 14}, {"id": "wk", "type": "weak"}]
    star = {"setup": "wk.hi_lvl > 0 and wk.hi_run >= 2",
            "run": "wk.hi_ran == 1",
            "trig": "wk.hi_ret == 1 and red and -body >= 0.3 * range and close < close[1]"}
    ham = {"setup": "wk.lo_lvl > 0 and wk.lo_run >= 2",
           "run": "wk.lo_ran == 1",
           "trig": "wk.lo_ret == 1 and green and body >= 0.3 * range and close > close[1]"}
    return {"engine": "spec/1", "kind": "factors", "timeframes": ALL_TFS, "indicators": ind,
            "factors": [
                {"id": "setup", "name": "Shooting star at a top / hammer at a bottom left a weak level", "weight": 34, "kind": "expr", "call": ham["setup"], "put": star["setup"]},
                {"id": "run", "name": "Price ran toward the level (stopped short, or broke it and kept closing beyond)", "weight": 33, "kind": "expr",
                 "call": ham["run"], "put": star["run"]},
                {"id": "trigger", "name": "First candle back the other way, with a real body, closing past the previous close", "weight": 33, "kind": "expr",
                 "call": ham["trig"], "put": star["trig"]}],
            "gates": {"min_candles": 60, "min_agree": 3}, "filters": [], "expiry_candles": 1,
            "heads_up": {
                "title": "weak level ahead",
                "call": "wk.lo_lvl > 0 and wk.lo_run >= 1 and ((red and ((wk.lo_closes == 0 and wk.lo_dist <= 1) or wk.lo_closes >= 2)))",
                "put": "wk.hi_lvl > 0 and wk.hi_run >= 1 and ((green and ((wk.hi_closes == 0 and wk.hi_dist <= 1) or wk.hi_closes >= 2)))",
                "level": {"call": "wk.lo_lvl", "put": "wk.hi_lvl"},
                "text": {
                    "put": "A shooting star formed a weak high at {wk.hi_lvl} ({wk.hi_run} candles ago). Price is {wk.hi_dist} ATR under it (negative = above it) and has closed above it {wk.hi_closes} time(s) in a row. "
                           "If the next candle turns red with a real body and closes lower than this one, the PUT signal follows.",
                    "call": "A hammer formed a weak low at {wk.lo_lvl} ({wk.lo_run} candles ago). Price is {wk.lo_dist} ATR over it (negative = below it) and has closed below it {wk.lo_closes} time(s) in a row. "
                            "If the next candle turns green with a real body and closes higher than this one, the CALL signal follows."}}}


def _supertrend_sr() -> dict:
    """Supertrend(10, 3) + support / resistance. A trend-continuation bounce: ALL three must agree on the candle that just closed (min_agree 3).
      1. TREND   Supertrend points the trade's way (up for a CALL, down for a PUT).
      2. LEVEL   price touched a support (a demand zone) / resistance (a supply zone) on this candle or the one before. Zones are the tracked supply / demand bands (zones.py):
                 a tight base followed by a strong departure, followed through their visits, breaks and role flips, so a broken support becomes resistance.
      3. BOUNCE  the candle that just closed rejected the level: a real-bodied candle (at least 30 % of its range) in the trade's colour that closed back above the support's top
                 (below the resistance's bottom), with at least 1 ATR of room before the next zone the other way.
    Sizes are in ATR, so it fits any pair and timeframe. None of this is presumed profitable: it ships in paper mode to be measured like the others."""
    ind = [{"id": "st", "type": "supertrend", "n": 10, "mult": 3.0}, {"id": "zn", "type": "zones"}]
    return {"engine": "spec/1", "kind": "factors", "timeframes": ALL_TFS, "indicators": ind,
            "factors": [
                {"id": "trend", "name": "Supertrend points the trade's way", "weight": 34, "kind": "expr", "call": "st.dir == 1", "put": "st.dir == -1"},
                {"id": "level", "name": "Price touched a support (demand zone) / resistance (supply zone)", "weight": 33, "kind": "expr",
                 "call": "zn.dz_lo > 0 and zn.dz_since <= 1", "put": "zn.sz_lo > 0 and zn.sz_since <= 1"},
                {"id": "bounce", "name": "A decisive candle rejected the level, with room to run", "weight": 33, "kind": "expr",
                 "call": "green and close > zn.dz_hi and body >= 0.3 * range and zn.room_up >= 1",
                 "put": "red and close < zn.sz_lo and -body >= 0.3 * range and zn.room_dn >= 1"}],
            "gates": {"min_candles": 60, "min_agree": 3}, "filters": [], "expiry_candles": 1}


def _trend_zone_rejection() -> dict:
    """Trade WITH the trend from a fresh zone: demand zones in an up-trend, supply zones in a down-trend, never the other way. ALL THREE must agree on the candle that just closed
    (min_agree 3), and that candle is the SIGNAL candle; the bot then trades the NEXT candle.
      1. TREND   Supertrend(10, 3) is up (CALL) or down (PUT): the green line under price / the red line over it.
      2. FRESH   this candle is touching a zone of the trade's kind (demand for a CALL, supply for a PUT) on its FIRST visit: a zone price has already come back to once is spent.
      3. REJECT  the candle's range went into the zone and it closed back out of it in the trend's direction: a green candle closing above the demand zone's top (a red one closing
                 below the supply zone's bottom). Nothing else: no size or room filter, as the rule says.
    Zones are the tracked supply / demand bands (zones.py). None of this is presumed profitable: it ships in paper mode to be measured like the others."""
    ind = [{"id": "st", "type": "supertrend", "n": 10, "mult": 3.0}, {"id": "zn", "type": "zones"}]
    return {"engine": "spec/1", "kind": "factors", "timeframes": ALL_TFS, "indicators": ind,
            "factors": [
                {"id": "trend", "name": "Supertrend points the trade's way", "weight": 34, "kind": "expr", "call": "st.dir == 1", "put": "st.dir == -1"},
                {"id": "fresh", "name": "This candle touches a zone for the first time (demand for a CALL, supply for a PUT)", "weight": 33, "kind": "expr",
                 "call": "zn.dz_lo > 0 and zn.dz_since == 0 and zn.dz_tests <= 1", "put": "zn.sz_lo > 0 and zn.sz_since == 0 and zn.sz_tests <= 1"},
                {"id": "reject", "name": "The candle went into the zone and closed back out in the trend's direction", "weight": 33, "kind": "expr",
                 "call": "green and low <= zn.dz_hi and close > zn.dz_hi", "put": "red and high >= zn.sz_lo and close < zn.sz_lo"}],
            "gates": {"min_candles": 60, "min_agree": 3}, "filters": [], "expiry_candles": 1}


def _zone_pullback_confirm() -> dict:
    """Trade a pullback into a zone WITH the market structure, one candle after the confirmation. ALL THREE must agree on the candle that just closed (min_agree 3): that
    candle is the CONFIRMATION candle, and the bot trades the NEXT candle.
      1. TREND    the price structure (structure.py): an up-trend = higher highs and higher lows, a down-trend = lower highs and lower lows. A CALL needs an up-trend and uses demand
                  zones only, a PUT needs a down-trend and uses supply zones only. The trend flips by itself the moment the last higher low (lower high) breaks.
      2. ZONE     the candle BEFORE this one was the SIGNAL candle: the first red candle (green for a PUT) that CLOSED INSIDE a valid zone, on the zone's first visit.
                  - zone: a red candle that a green candle (or a run of up to 3) engulfed, marked from its high to its low (a green candle engulfed by red = supply). See engulf.py.
                  - valid: the push that engulfed it broke the last swing high - it closed above the highest high of the 10 candles before the engulfed one, on the engulfing
                    candle or within 3 candles after it (below the lowest low for supply). A push that made no new high is not a zone.
                  - first visit only: a zone price has already come back to once is spent (engulf.py `visits`). A zone dies when a candle closes 0.3 ATR beyond its far edge
                    or 80 candles after it formed.
      3. CONFIRM  this candle is green (red for a PUT) OR a hammer (a shooting star for a PUT), and did not close below the zone (above it for supply).
    Sizes are in ATR, so it fits any pair and timeframe. None of this is presumed profitable: it ships in paper mode to be measured like the others."""
    ind = [{"id": "ms", "type": "structure", "swing": 3, "max_age": 120},
           {"id": "eg", "type": "engulf", "swing": 3, "trend_age": 120, "max_age": 80, "min_body": 0.5, "max_run": 3, "visits": 1, "brk_atr": 0.3, "brk_n": 10, "leg_n": 3}]
    call_zone = ("eg.dz_visit[1] == 1 and eg.dz_valid[1] == 1 and (eg.dz_nth[1] == 1 or (eg.dz_nth[1] == 2 and close[2] > eg.dz_hi[1])) "
                 "and red[1] and close[1] >= eg.dz_lo[1] and close[1] <= eg.dz_hi[1]")
    put_zone = ("eg.sz_visit[1] == 1 and eg.sz_valid[1] == 1 and (eg.sz_nth[1] == 1 or (eg.sz_nth[1] == 2 and close[2] < eg.sz_lo[1])) "
                "and green[1] and close[1] >= eg.sz_lo[1] and close[1] <= eg.sz_hi[1]")
    return {"engine": "spec/1", "kind": "factors", "timeframes": ALL_TFS, "indicators": ind,
            "factors": [
                {"id": "trend", "name": "The price structure runs the trade's way (higher highs and lows for a CALL, lower for a PUT)", "weight": 34, "kind": "expr",
                 "call": "ms.bias == 1", "put": "ms.bias == -1"},
                {"id": "zone", "name": "The candle before was the signal candle: the first one to close inside a valid, fresh zone", "weight": 33, "kind": "expr",
                 "call": call_zone, "put": put_zone},
                {"id": "confirm", "name": "This candle confirms: the trend's colour or a hammer / shooting star, still holding the zone", "weight": 33, "kind": "expr",
                 "call": "(green or hammer) and close >= eg.dz_lo[1]", "put": "(red or star) and close <= eg.sz_hi[1]"}],
            "gates": {"min_candles": 60, "min_agree": 3}, "filters": [], "expiry_candles": 1}


def _structure_shift_zones() -> dict:
    """The trader's own drawing rule (shiftzones.py). A zone is drawn where a move that shifted the structure started, or where a strong candle left a small base. Price leaves and
    comes back; CONFIRMATION = after the last opposite candle that TOUCHED the zone, a firm first candle of the zone's colour, or later one that closes beyond it, or candles that cover 70% of it with their wicks; the bot trades the NEXT candle. A zone
    signals every time that happens until a close goes through it. A SIDEWAYS market comes first: inside its box only a strong answer or a failed break at an edge is traded. Otherwise trades go only with the structure: CALL after it breaks upward, PUT after it breaks downward, never the other side until it breaks again. A bounce from a zone that one firm candle takes back whole is traded the other way when the structure allows it. A breakout covered again that holds above the old level, a failed bounce and the first close at or past the open of the last
    candle are signals with the trend, and so is a trend candle straight after such a fill. A candle with a wick three bodies long or more on one side is traded on the very next candle: upper wick
    CALL, lower wick PUT, with the trend whatever the colour, against it only on a pullback candle with room to the next zone. In a pullback with its own lower high and lower low, each low broken is traded with the trend until two trend candles end it. A strong run off a live zone
    is not traded against on a weak candle, and the next firm candle that takes that one back is a signal."""
    return _single([{"id": "zn", "type": "shift"}], "zn.call == 1", "zn.put == 1", "With the trend: a zone or swing level answered, a bounce that failed or was taken back, or a candle / swing filled", min_candles=30)


def _trap_trading() -> dict:
    """The trader's rule from their video (traptrade.py): at a line where price turned, the obvious picture is the trap, and the next candle is traded the other way."""
    return _single([{"id": "tp", "type": "trap"}], "tp.call == 1", "tp.put == 1", "The obvious picture at a line, traded the other way", min_candles=60)


BUILTINS: list[dict] = [
    {"key": DEFAULT_KEY, "name": "Confluence 5-Factor", "status": "live", "tags": ["confluence", "reversal"],
     "description": "Bollinger bounce (30), RSI divergence (25), Stochastic cross (20), CCI reversal (15) and candlestick pattern (10) vote; "
                    "2+ factors agree = tier B, 3+ and strength 40+ = tier A.",
     "spec": {"engine": "spec/1", "kind": "factors", "timeframes": ALL_TFS, "indicators": [],
              "factors": [
                  {"id": "bollinger", "name": "Bollinger Band Bounce", "weight": 30, "kind": "fn", "fn": "bollinger_bounce", "params": {"n": 20, "k": 2.0}},
                  {"id": "rsi_divergence", "name": "RSI Divergence", "weight": 25, "kind": "fn", "fn": "rsi_divergence", "params": {"n_rsi": 14, "lookback": 45}},
                  {"id": "stochastic", "name": "Stochastic %K/%D Cross", "weight": 20, "kind": "fn", "fn": "stochastic_cross", "params": {}},
                  {"id": "cci", "name": "CCI Extreme + Reversal", "weight": 15, "kind": "fn", "fn": "cci_reversal", "params": {"n": 20}},
                  {"id": "candlestick", "name": "Candlestick Pattern", "weight": 10, "kind": "fn", "fn": "candlestick", "params": {}}],
              "gates": {"min_candles": 60, "min_agree": 2, "max_opposing_weight": 25, "min_strength": 30, "tier_a": {"agree": 3, "strength": 40}},
              "filters": [], "expiry_candles": 1}},

    {"key": "bollinger-reversion", "name": "Bollinger Reversion", "status": "paper", "tags": ["reversal", "bands"],
     "description": "Price closed outside the 20/2 Bollinger band and the next candle closes back inside: mean-reversion entry.",
     "spec": _single([{"id": "bb", "type": "bollinger", "n": 20, "k": 2.0}],
                     "close[1] < bb.lower[1] and close >= bb.lower", "close[1] > bb.upper[1] and close <= bb.upper", "Band re-entry")},

    {"key": "rsi-extremes", "name": "RSI Extremes", "status": "paper", "tags": ["reversal", "oscillator"],
     "description": "RSI(14) leaves oversold (crosses up through 30) = CALL, leaves overbought (crosses down through 70) = PUT.",
     "spec": _single([{"id": "rsi14", "type": "rsi", "n": 14}], "cross_above(rsi14, 30)", "cross_below(rsi14, 70)", "RSI exit from extreme")},

    {"key": "rsi2-connors", "name": "RSI(2) Pullback (Connors)", "status": "paper", "tags": ["pullback", "trend"],
     "description": "Buy a very short-term dip (RSI(2) < 10) above the 200-SMA, sell a spike (RSI(2) > 90) below it. Needs 210 candles.",
     "spec": _single([{"id": "rsi2", "type": "rsi", "n": 2}, {"id": "sma200", "type": "sma", "n": 200}],
                     "rsi2 < 10 and close > sma200", "rsi2 > 90 and close < sma200", "RSI(2) pullback", min_candles=210)},

    {"key": "stochastic-reversal", "name": "Stochastic Reversal", "status": "paper", "tags": ["reversal", "oscillator"],
     "description": "%K crosses %D inside the oversold (<25) or overbought (>75) zone of Stochastic(14,3,3).",
     "spec": _single([{"id": "st", "type": "stoch", "k": 14, "smooth": 3, "d": 3}],
                     "cross_above(st.k, st.d) and st.k < 25", "cross_below(st.k, st.d) and st.k > 75", "Stochastic zone cross")},

    {"key": "macd-cross", "name": "MACD Histogram Cross", "status": "paper", "tags": ["trend", "momentum"],
     "description": "MACD(12,26,9) histogram flips sign: momentum turns up (CALL) or down (PUT).",
     "spec": _single([{"id": "macd", "type": "macd", "fast": 12, "slow": 26, "signal": 9}],
                     "cross_above(macd.hist, 0)", "cross_below(macd.hist, 0)", "MACD histogram flip")},

    {"key": "ema-cross-trend", "name": "EMA 9/21 Cross + Trend", "status": "paper", "tags": ["trend"],
     "description": "EMA 9 crosses EMA 21 in the direction of the EMA 50 slope.",
     "spec": _single([{"id": "ema9", "type": "ema", "n": 9}, {"id": "ema21", "type": "ema", "n": 21}, {"id": "ema50", "type": "ema", "n": 50}],
                     "cross_above(ema9, ema21) and ema50 > ema50[3]", "cross_below(ema9, ema21) and ema50 < ema50[3]", "EMA cross with slope filter")},

    {"key": "supertrend-flip", "name": "Supertrend Flip", "status": "paper", "tags": ["trend"],
     "description": "Supertrend(10, 3) changes direction.",
     "spec": _single([{"id": "st", "type": "supertrend", "n": 10, "mult": 3.0}],
                     "st.dir == 1 and st.dir[1] == -1", "st.dir == -1 and st.dir[1] == 1", "Supertrend flip")},

    {"key": "psar-ema", "name": "Parabolic SAR + EMA200", "status": "paper", "tags": ["trend"],
     "description": "Parabolic SAR flips in the direction of the 200-EMA. Needs 210 candles.",
     "spec": _single([{"id": "sar", "type": "psar", "step": 0.02, "maximum": 0.2}, {"id": "ema200", "type": "ema", "n": 200}],
                     "sar.dir == 1 and sar.dir[1] == -1 and close > ema200", "sar.dir == -1 and sar.dir[1] == 1 and close < ema200",
                     "SAR flip with trend", min_candles=210)},

    {"key": "adx-di-trend", "name": "ADX / DI Trend", "status": "paper", "tags": ["trend"],
     "description": "ADX above 25 (a real trend) and the +DI/-DI lines cross in the trend's direction.",
     "spec": _single([{"id": "adx14", "type": "adx", "n": 14}],
                     "adx14.adx > 25 and cross_above(adx14.pdi, adx14.mdi)", "adx14.adx > 25 and cross_above(adx14.mdi, adx14.pdi)", "DI cross in a trend")},

    {"key": "heikin-ashi-trend", "name": "Heikin-Ashi Continuation", "status": "paper", "tags": ["trend", "price action"],
     "description": "Two consecutive Heikin-Ashi candles of the same colour, the latest with no opposite wick (strong trend candle).",
     "spec": _single([{"id": "ha", "type": "heikin"}], "ha.green and ha.green[1] and ha.nolow", "ha.red and ha.red[1] and ha.nohigh", "Heikin-Ashi trend candle")},

    {"key": "engulfing-pinbar-sr", "name": "Engulfing / Pin Bar at Support-Resistance", "status": "paper", "tags": ["price action", "reversal"],
     "description": "Bullish engulfing or hammer near the 20-candle low (CALL), bearish engulfing or shooting star near the 20-candle high (PUT).",
     "spec": _single([{"id": "atr14", "type": "atr", "n": 14}],
                     "(bull_engulf or hammer) and low <= lowest(low, 20)[1] + 0.3 * atr14",
                     "(bear_engulf or star) and high >= highest(high, 20)[1] - 0.3 * atr14", "Reversal candle at level")},

    {"key": "donchian-breakout", "name": "Donchian Range Breakout", "status": "paper", "tags": ["breakout"],
     "description": "Close beyond the previous 20-candle high/low while volatility is not dead (ATR ratio >= 0.8).",
     "spec": _single([{"id": "don", "type": "donchian", "n": 20}], "close > don.upper[1]", "close < don.lower[1]", "20-candle breakout",
                     filters=[{"type": "atr_ratio_min", "value": 0.8}])},

    {"key": "bb-squeeze-breakout", "name": "Bollinger Squeeze Breakout", "status": "paper", "tags": ["breakout", "volatility"],
     "description": "Band width was in its lowest 20 % of the last 100 candles, then price closes outside a band.",
     "spec": _single([{"id": "bb", "type": "bollinger", "n": 20, "k": 2.0}],
                     "bb.pctile[1] <= 20 and close > bb.upper", "bb.pctile[1] <= 20 and close < bb.lower", "Squeeze breakout", min_candles=130)},

    {"key": "trend-pullback", "name": "Trend Pullback (3 confirmations)", "status": "paper", "tags": ["trend", "pullback"],
     "description": "EMA21 vs EMA50 gives the trend, RSI shows a pullback (below/above 50) and Stochastic turns back with the trend.",
     "spec": _single([{"id": "ema21", "type": "ema", "n": 21}, {"id": "ema50", "type": "ema", "n": 50}, {"id": "rsi14", "type": "rsi", "n": 14},
                      {"id": "st", "type": "stoch", "k": 14, "smooth": 3, "d": 3}],
                     "ema21 > ema50 and rsi14 < 50 and cross_above(st.k, st.d) and st.k < 50",
                     "ema21 < ema50 and rsi14 > 50 and cross_below(st.k, st.d) and st.k > 50", "Pullback turn")},

    {"key": "candle-streak-reversal", "name": "Candle Streak Reversal (hypothesis)", "status": "paper", "tags": ["hypothesis", "otc"],
     "description": "After 4 or more candles of the same colour bet on the opposite colour. A popular OTC idea - included to be tested, not assumed.",
     "spec": _single([], "streak <= -4", "streak >= 4", "Streak of 4+", filters=[])},

    {"key": "ai-momentum", "name": "AI MOMENTUM (auto - builds its own rule)", "status": "paper", "tags": ["ai", "momentum"],
     "description": "No preset rules. On every closed 1-minute candle the AI finds where the current momentum started, applies the rule it learned from history for that kind of "
                    "situation (tested on unseen candles) and signals follow / fade. Its signals are produced by app/momentum_ai.py - the placeholder rule below never fires. "
                    "Grade C = its own test found no edge: this is recorded to MEASURE it, not as a recommendation.",
     "spec": {**_single([], "0 > 1", "0 > 1", "AI-built rule (see app/momentum_ai.py)"), "timeframes": [60]}},

    {"key": "cover-reversal", "name": "Hammer / Star Cover Reversal", "status": "paper", "tags": ["price action", "reversal"],
     "description": "A shooting star (long upper wick, any colour) leaves a weak high; price runs up toward it - stopping short of it, or breaking it and closing above it again and again - "
                    "and then a decisive red candle closes back = PUT on that close. The mirror with a hammer (long lower wick) and its weak low = CALL. Before the signal, a 'get ready' alert "
                    "names the pair, the expected direction and the level as soon as price runs toward the level. Sizes are in ATR, so it fits any pair and timeframe.",
     "spec": _cover_reversal()},

    {"key": "supertrend-sr", "name": "Supertrend + Support/Resistance", "status": "paper", "tags": ["trend", "price action", "support resistance"],
     "description": "A trend-continuation bounce. Supertrend(10, 3) gives the direction; price must touch a support (demand zone) in an up-trend or a resistance (supply zone) in a down-trend, "
                    "and the candle that just closed must reject it: a decisive candle in the trade's colour closing back off the level, with at least 1 ATR of room. "
                    "All three must agree. Sizes are in ATR, so it fits any pair and timeframe. Ships in paper mode to be measured, not assumed to work.",
     "spec": _supertrend_sr()},

    {"key": "trend-zone-rejection", "name": "Trend Zone Rejection (Demand/Supply)", "status": "paper", "tags": ["trend", "price action", "support resistance"],
     "description": "Trade with the trend from a fresh zone. Supertrend(10, 3) gives the direction: in an up-trend only demand zones count, in a down-trend only supply zones. The signal candle "
                    "touches a zone on its first visit, goes into it and closes back out in the trend's direction (green above the demand zone, red below the supply zone); the bot trades the "
                    "next candle. A zone that was already visited once is not traded again. Ships in paper mode to be measured, not assumed to work."
     ,"spec": _trend_zone_rejection()},

    {"key": "zone-pullback-confirm", "name": "Zone Pullback + Confirmation (Demand/Supply)", "status": "paper", "tags": ["trend", "price action", "support resistance"],
     "description": "Trade the pullback into a zone with the price structure. A demand zone is a red candle that a green push engulfed (a supply zone: a green candle engulfed by red); the push "
                    "must have broken the last swing high (low). In an up-trend (higher highs and lows) only demand zones count, in a down-trend only supply zones. The signal candle is the first "
                    "red (green) candle to close inside the zone on its first visit; the NEXT candle must confirm - green (red) or a hammer (shooting star) - and the bot trades the candle after that. "
                    "A zone dies when a candle closes through it, after one visit, or 80 candles after it formed. Ships in paper mode to be measured, not assumed to work.",
     "spec": _zone_pullback_confirm()},

    {"key": "structure-shift-zones", "name": "Structure Shift Zones (Demand/Supply)", "status": "paper", "tags": ["price action", "support resistance"],
     "description": "Demand and supply zones are marked where a move that broke the structure started (the old swing high or low, down to a single-candle pullback). Price has to leave the zone and "
                    "come back. When the market is SIDEWAYS (price going back and forth between a swing high and low) nothing is traded until one side shows strength at an edge with a strong candle: a break that fails and closes back inside (CALL at the bottom, PUT at the top), or, for the side the market came from, a strong candle off its own edge. A break out counts only when a strong candle follows it. Nothing in the middle. Otherwise, CALL: a red candle reaches into a demand zone (a wick is enough, it need not close inside) and a strong green candle answers it. PUT: a green candle reaches into a "
                    "supply zone and a strong red candle answers it. The first strong answer is enough without engulfing; later candles count when they close past the touching candle, or when "
                    "wicks, alone or together, cover 70% of it. The bot trades the candle after it, and a zone signals again each time this repeats until price closes through it. It trades one side only: CALL while the structure is up, PUT while it is down. The structure turns when a candle closes past the last pullback before the newest high (the last bounce before the newest low), one candle being enough; that breaking candle is not traded itself. A WEAK LAST CANDLE, BROKEN, has the last word: when a sharp move ends in a small candle and the next candles close past its wick the other way (below the low of the last weak green one at a top, above the high of the last weak red one at a bottom), the trade goes with the break, even against the structure tag and even where another set-up said the opposite (not inside a sideways box). A turn against a running trend also has to prove itself with a second higher high (lower low) after a pullback: until then the new side is not traded, and the old side comes back once a bounce fails short of the first high (low). Three strong candles back to back prove a break on their own. A candle that engulfs the one before it with a big body marks that candle's high to low as a zone of its own colour; at any zone, an engulfing candle followed by one that makes no new high (low) is traded the engulfing way. Also with the trend: a weak, mostly-wick bounce from a zone followed at once by a strong candle the other way goes through the zone; a pullback that covers 70% or more of the last candle the trend's way, wicks included, however far past it goes, is bought (or sold) back the trend's way; so is a strong candle that completes the filling of a whole run of 3 or more (one small pause inside the run is allowed), or that closes back up to the top of the last fall (down to the bottom of the last rise), however many candles it took; if the very next candle after such a fill closes the trend's way, that is one more trade; and a broken swing low or high that price comes back to counts even short of any zone, when a firm candle takes back 70% of the last one the other way. LONG WICK: a candle with a wick at least three times its body on one side and little on the other is traded on the very next candle, and the side of the wick gives the direction (upper CALL, lower PUT). With the trend the candle's colour does not matter: an upper wick in an up-trend is a CALL, a lower wick in a down-trend a PUT, unless the other side has just taken over. Against the trend only a pullback candle counts, with clear room to the next zone and swing: a red one with a lower wick in an up-trend (PUT), a green one with an upper wick in a down-trend (CALL). Nothing into a zone, inside a sideways market or on the candle that turns the trend. Where the wick rule speaks it overrides the other set-ups on that candle. Ships in paper mode to be measured, not assumed to work.",
     "spec": _structure_shift_zones()},

    {"key": "trap-trading", "name": "Trap Trading", "status": "paper", "tags": ["price action", "reversal"],
     "description": "Trade against what most people would do, from the trader's own videos. LINES: a zone where price turned and then moved well away (from the turning candle's body to the end of its wick). At a line, "
                    "six pictures that beginners take are each traded the OTHER way on the next candle. BREAK AND A BETTER PRICE: a strong candle closes through the line and a small "
                    "candle comes back, still beyond it: against the break. TAKEN BACK: a line just broken is taken straight back by a strong candle: with the first break. BROKEN "
                    "AT LAST: a line that had turned price away is finally broken by a strong candle: against the break. RETEST: price comes back to a broken line and holds: against "
                    "the break. SECOND PUSH: price pushes again at a line that had turned it away and looks ready to break: away from the line. BIG CANDLE: a big candle at a line "
                    "that does not close through it: against that candle. LONG WICK off a line: through the line. DOJI on a line: through the line. TURN SHORT of a line: a small candle turns back "
                    "just before it: on to the line. REVERSAL OFFERED: after a long fall (climb) a hammer or engulfing candle: with the fall (climb). THE MARKET'S STRUCTURE comes first: while it is up there is no PUT, while it is down no CALL. WITH it: a line that throws price back with a long wick (this takes the place of "
                    "trading through such a wick), and a pull-back of one to three candles answered by an engulfing candle or a long wick. A WEAK BOUNCE gives the level away: when price falls back to a low after a bounce that stopped below the earlier high, a CALL there is turned into a PUT (and upside down). A STRONG PUSH decides the side: a trade that would go against price having run 2 average candles or more from the last 12 candles' low or high is turned round and taken with the push. STAY OUT: two pictures that point "
                    "different ways; any trade against price running hard one way (3 average candles or more over the last 10, nearly in a straight line); a messy chart of long wicks "
                    "or gaps. MEASURED on 135,000 stored one-minute OTC candles: 50.1 wins in 100 over 26,296 signals, the same as any candle, and under what a payout needs to break "
                    "even. Ships in paper mode to be watched, not assumed to work.",
     "spec": _trap_trading()},

    {"key": "macd-sma8", "name": "MACD Cross + SMA 8", "status": "paper", "tags": ["trend", "momentum"],
     "description": "MACD(12, 26, 9) with the 8-candle simple moving average as the trend filter. CALL: the MACD line (green) crosses above its signal line (red) and the candle that just closed "
                    "is above the SMA 8 (up-trend). PUT: the MACD line crosses below the signal line and the candle closed below the SMA 8 (down-trend). A cross against the SMA 8 is ignored.",
     "spec": _single([{"id": "macd", "type": "macd", "fast": 12, "slow": 26, "signal": 9}, {"id": "sma8", "type": "sma", "n": 8}],
                     "cross_above(macd.line, macd.signal) and close > sma8", "cross_below(macd.line, macd.signal) and close < sma8", "MACD cross with the SMA 8 trend", min_candles=60)},

    {"key": "consensus-3", "name": "Consensus (3 strategies agree)", "status": "paper", "tags": ["meta"],
     "description": "Signals only when at least 3 active strategies point the same way on the same candle and none disagree.",
     "spec": {"engine": "spec/1", "kind": "meta", "timeframes": ALL_TFS, "consensus": {"members": "all_active", "min_agree": 3}}},
]
