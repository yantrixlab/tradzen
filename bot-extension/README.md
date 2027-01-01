# Tradzen Bot

The **one** Tradzen extension. It sends your chart data, orders and balance to your Tradzen server, shows signals and Trading guard warnings as cards with sound and desktop notifications, opens the live board in the side panel, and takes the signals of **your own Tradzen strategies** on **your own Quotex tab**, on the **demo or the real account**, showing **why** for every trade. The bot itself is off until you press Start. Install it from this folder (`chrome://extensions` -> Developer mode -> Load unpacked).

**If the old Tradzen (Sniffer) extension is still loaded in Chrome, remove it**, otherwise every alert plays twice.

## Set up
1. Load the folder and click its icon. On the **Connection** tab sign in with your Tradzen username and password (or paste an access token from *My account*). The Overview tab must say Connected.
2. Open Quotex. The **Tradzen Bot** panel appears (drag it by its header).
3. Choose **DEMO** or **REAL MONEY**. If the page is on the other account the panel offers a button that opens the right page (`/en/demo-trade` or `/en/trade`).
4. Settings tab -> **Page check**: every line must be green (account, pair, payout, stake box, time box, Buy, Sell). A red line can be fixed with a CSS selector under "Page selectors".
5. Press **Start**. A page load never starts the bot by itself.

## Alerts
The popup's **Alerts** tab: cards on the Quotex page, sounds, win / loss sounds, Trading guard and live session alerts, desktop notifications, which tiers, card position and volume. **Open live board** shows the session board in Chrome's side panel; **Send test alert** shows a made-up one.

## What it does with a signal
`signal -> decide -> select pair -> set stake -> set time -> read all of it back -> verify the account again -> press Buy/Sell -> wait for the broker's own order message`

* The **why** (bias explanation) is built only from what the signal carries: the factors that voted and their notes, how many agreed, the tier, and the strategy's **measured record with its 95% range against the break-even win rate** at the page's payout. It says plainly when a record is not proven. It never makes up a reason.
* Every skipped signal is logged with the reason too (Settings → Activity log).
* A skipped signal shows on the panel for 20 seconds, then goes by itself. A skip about the pair itself (low payout, switched off, no tab) is told once, not again until half an hour without one. An alert card for a pair paying less than your lowest payout is shown once, for 10 seconds, without repeating its sound.
* Expiry = until the signal's candle ends (what the strategy measured), or a fixed number of seconds.

## Safety (all enforced in `core.js`, covered by tests)
* **Account check, three ways:** the address and the page label must agree; the real account needs the label or, where the page shows none, what the page's own connection told Quotex (only the demo-or-real flag is read, never the session), not the address alone; after pressing, the broker's order message says which account it opened on, and a mismatch **stops the bot**.
* **Real money is locked** until you arm it: Page check green, page on the real account, type `LIVE`. It unlocks for a limited time (default 120 min), is wiped when the browser closes, and is relocked by the kill switch, by switching account, or by changing a live setting while running. A new browser session always starts on demo, stopped.
* **Proof gate** (per account): off / record above break-even / proven (low end of the 95% range above break-even) plus a minimum number of settled trades. Demo defaults to *off* (to test the mechanics); live defaults to *proven*.
* **Limits per account per day:** hard stake cap (amount and % of balance), max trades, stop after N losses in a row, daily loss stop, daily profit target (a fixed amount, or a % of the balance the day started with), cooldown, one trade at a time, latest entry (seconds after the signal), min payout, tiers, OTC / real-market, allow / block lists, and it obeys the **Trading guard** and can follow **Money management** advice.
* **Recovery after a loss** (MTG / Fibonacci) is off unless you switch it on, and every step stays inside the caps and daily limits above (see below).
* **Kill switch** (panel) and automatic stops: broker did not confirm an order within 8 s, order opened on the wrong account, 3 failed attempts in a row, page left the real account, arming ran out.
* Mode **Ask me for each trade** (live default) prepares the page and waits for you to press *Take trade*.

## Signals from your own chart
While the bot runs, each time a candle of the chart on screen closes it asks your server to judge the strategy you picked on **those** candles (the ones the preview draws). So a signal the preview marks is a signal the bot acts on. For that pair and timeframe this replaces the server's own signal stream, which is built from candles the server collects itself and can differ. Nothing from this check is stored or counted in the strategy's record. It works on 15 s, 30 s, 1, 5 and 15 minute charts, not for the AI or consensus strategies.

## The setup meter and the entry
A zone signals when a candle of its colour closes past the last candle of the other colour (strong body, small wick back), **or** when the wicks of one or more candles of its colour together cover 70% of that candle, however small their bodies. The candle to beat only has to **touch** the zone (a wick is enough), and the **first** candle that answers it signals on its own if it is firm (body half of its range or more, not tiny, little wick pointing back), without engulfing. If one of your day limits is used up (**Pause after losses**, daily loss, profit target, max trades), the panel says **NOT TRADING** and why. For testing, the **demo** account has **Keep trading past limits** (Settings, or the button on that notice): losses in a row, daily loss, profit target, trade count and the Trading guard no longer pause the bot. The real account has no such switch. While it is on, a **No limit** run whose next stake is more than the balance is given up and the next signal starts from the first stake (otherwise the bot waits and keeps the run).

**Sideways comes first:** when price has gone back and forth between a swing high and the low of the move away from it (10 candles or more, at least 2.5 ATR tall), that is a range. **A break out of it has to hold:** a close clear outside (0.6 ATR) ends the range only when a **strong candle** follows it and closes further out, or price stays outside for 8 candles; the breaking candle alone, however big, is not enough, and a close back inside first leaves the range standing. Inside it nothing is traded until one side shows its strength at an edge, always with a strong candle (body 60% of its range or more, and 0.7 ATR or more). **A break that failed**, at either edge (this candle or the one before poked through, and this one closes back inside): **CALL** at the bottom, **PUT** at the top. **The side the market came from** also needs no break: after a fall, a strong red candle off the top is a PUT, while the bottom gives a CALL only on a failed break; mirrored after a rise. Nothing is traded in the middle. The one exception is momentum off a live zone (below), while price closes inside the range. The preview draws the range as a cyan box marked SIDEWAYS. A range is only known once price has swung back inside it, so its first candles are still read by the trend rules below.

**Turning the trend:** a break against a running trend does not turn it at once. It needs a second higher high (lower low) after a pullback, **or** 3 strong candles back to back from the break on. Until then the new side is not traded, and the old side comes back once a bounce fails short of the first high.

**Engulfed candles are zones too:** a big candle that closes past the whole candle before it marks that candle's high to low, **supply** under a red one and **demand** under a green one. The preview draws these in their own colours: pink (ENGULF SUPPLY) and blue (ENGULF DEMAND). And at any zone: if a red candle engulfs a green one at supply and the next green one makes no higher high and does not take the red one back, that is a **PUT** (demand: **CALL**), with the trend only.

**Trend first, one side only:** the trend turns when a candle closes clearly past (by 0.6 of an average candle or more) the last pullback before the newest high (up-trend) or the last bounce before the newest low (down-trend), one candle being enough. A close that only just gets past the level turns nothing. A break that gets nowhere is taken back when price closes past the first bounce after it. In an up-trend the bot only buys, in a down-trend it only sells, and the candle that breaks the structure is never itself the trade. After a loss the bot does not repeat a side the trend has turned against. A bounce from a zone that one firm candle then takes back whole is traded the other way (PUT at demand, CALL at supply) when the trend allows that side. A firm candle that breaks a swing high and is then covered 70% by one or two candles that tap the old high and close back above it with a wick is a CALL (mirrored: PUT). Three more signals, all with the trend: a weak, mostly-wick bounce from a zone followed at once by a firm candle the other way; a pullback that covers 70% or more of the last candle the trend's way (wicks included, by one candle or several, however far past it goes); and a firm candle that completes the filling of a whole run of 3 or more (the run may hold one small pause), or that closes 90% of the way back over a fall (rise) at least 2 ATR deep from any swing high (low) of the last hour, however that move went. If the candle straight after such a fill closes the trend's way, that is one more signal, so one pullback can give two trades. A fourth, also with the trend: a swing low (high) that a close has gone through is a **level**; when price comes back to it, short of any zone, a firm red (green) candle that takes back 70% of the last green (red) one is the signal. The preview draws these levels as bright green lines.

**Pullback with its own structure:** in an up-trend, on the way down from the top, price makes a lower high and then closes under the latest swing low. Each low broken that way is a **CALL**. From the first one until the pullback ends, the other CALL setups are held back (zones and a whole swing taken back still count), and after a lost trade the bot waits for the next signal instead of repeating. The pullback ends with **two green candles**, the second closing above the last lower high (a CALL too), or with a new high. A candle that closes under the middle of a demand zone is not bought. Down-trend: each higher high is a **PUT**, mirrored.

**Last candle filled to its open:** in an up-trend, the first red candle to **close at or under the opening price of the last green candle** is the signal candle, and the next candle is a **CALL**. The close has to get there; a wick is not enough. Down-trend: the first green candle to close at or over the last red candle's open is a **PUT**. It is held back when the other side is running hard (see **Momentum** below). A range is only called sideways once price has come back most of the way (85%), so one deep pullback after a push does not silence it.

**Not into the sellers:** when buyers take over against a falling market, no CALL is given once the price reaches the supply zone at the **last lower high** without closing above it; the sellers are waiting there, so the down-trend speaks again. Mirrored at the last higher low for PUTs.

**Momentum from a live zone:** when the last swing low sits on a demand zone and price has run strongly up from it (4 ATR or more, still keeping two thirds), a weak red candle does not give a PUT, not at a supply zone and not at the top of a sideways range. The next firm green candle that takes that red one back is a **CALL**. After a lost trade the bot does not repeat against such a run. Supply zone and PUT: mirrored.

**Taking over at the end of a push:** price has fallen a long way and the fall ends in a big red candle; then two green candles, the second closing above the first one's high, take most of that red candle back. The buyers have it: no PUT is given (and the bot stops repeating one), and each further strong green candle that closes above the high before it is a **CALL**, even though the trend still reads down. It ends when price gives back a third of that run, or after 15 candles. Sellers taking over at a top give **PUT** the same way. Needs the server of the same version. Tested on 48,000 stored OTC candles these CALL / PUT signals won 47% (±6), so they are not a proven edge.

**Long wick (3× the body or more):** a candle with a long wick on one side and little or none on the other (the other wick at most 45% of the long one), at least half an average candle tall, is traded on the **very next candle**.

The side of the wick gives the direction: upper **CALL**, lower **PUT**.

| Trend | Signal candle | Trade |
|---|---|---|
| Up | long **upper** wick, any colour | CALL |
| Down | long **lower** wick, any colour | PUT |
| Up | **red** with a long lower wick (pullback) | PUT |
| Down | **green** with a long upper wick (pullback) | CALL |
| Up / Down | green with a lower wick in an up-trend, red with an upper wick in a down-trend | nothing |

A trade with the trend also waits while the other side has just taken over or is running off a zone. No trade into a zone of the other side (reached, or closed within half an average candle of it); a pullback trade also needs that room to the last swing high and low. Nothing inside a sideways market, on the candle that turns the trend, or while a reversal is on trial. Where this rule speaks it has the last word: other signals the opposite way on that candle are dropped. The meter shows the wick's size on the running candle and on the one before, and the preview writes it at the wick's tip (green from 3×, cyan from 2.5×, red from 2×). **A long wick is not an edge:** on 130,000 stored 1-minute OTC candles these signals won 49.3% of 2,748, and you need about 54% to break even at an 85% payout.

**Pin bar wick filled (now off: the long-wick rule replaces it; it returns if that rule is switched off):** in an up-trend, after a real push up, a **red pin bar / hammer** (tiny body, long lower wick) breaks the low of the green candle before it. The strategy then waits: within 10 candles, the first candle to go just under the pin bar's low has filled the wick, and if that candle is red (and the trend is still up) the next candle is a **CALL**. While the wick is open, and price has not closed above the push's high again, the other CALL set-ups are held back. Down-trend: a green pin bar with a long upper wick breaks the red candle's high; a green candle that fills it gives a **PUT**. The preview draws the wick's tip as a dotted cyan line (PIN WICK OPEN, then FILLED).

The Bot tab always shows the **candle meter** for the strategy you picked: the bot running or stopped, a trade open or not (it says when a signal would not be traded, and why). With **Structure Shift Zones** it shows the candle to beat, the running (signal) candle and the trade candle, the price to close past, and how much of the rule is met (colour, close past the level, body, wick). With **any other strategy** it shows each of the strategy's factors, ticked when the running candle meets it (Trap Trading also says the nearest lines, or which picture it sees), worked out by the server every 2 seconds. The percentage is **not a chance of winning**. Looking at the meter never trades. It needs the server of the same version.

The bot presses as soon as the signal candle has closed; the Log says how many seconds after the open it pressed. **Marginal entry** (Settings, off by default) waits up to the seconds you pick for a price a tenth of the signal candle better than the open (lower for CALL, higher for PUT) and takes the trade as it is when that does not come. A later entry ends a few seconds after the signal's candle. On a running candle, **Late entry at the open price** comes first: no press at a worse price than the open.

## Switching pairs when there is no setup
**Switched off by the admin:** the extension asks the server every 5 seconds whether your account may use the bot (the **Bot** feature). Switched off, the bot stops, its window disappears from Quotex, its signal alerts go quiet and nothing is pressed, switched or closed. Switched on again, it comes back stopped. An access token the server no longer accepts stops it the same way, with a note to sign in again.

**Pairs tab:** every pair tab open on Quotex, the strongest trend first (up or down), then charts with no clear trend, then sideways ones. A chart with fewer than 60 unbroken candles shows **Only N candles** instead of "No clear trend": too little to tell, and a scan looks at it once more. **Scan all pairs now** reads them all and ends on the best one; it works with the bot stopped too (nothing is traded then), and needs a strategy chosen under Settings. A tap on a row opens that chart. A search box stays at the top (Enter opens the first match), with the pairs you searched for lately under it. The readings are kept in the browser for 6 hours, each with its age, so a refresh does not empty the list; the bot still picks only from fresh ones. The top card of the Bot tab says which way the chart on screen is going.

**Trap Trading** is a second built-in strategy (choose it under Settings once its Bot switch is on), built from the trader's own videos: it trades the next candle against what most people would do at a line where price turned, and stays out of messy charts. It reads no trend, so **Trending charts only** does not steer the charts while it is chosen.

**No trade against a one-way run**: when price has moved 3 average candles or more one way over the last 10, mostly in a straight line, no CALL is taken in the fall and no PUT in the climb, and a lost trade is not repeated against it. In Structure Shift Zones this applies when its own trend points the same way (a sharp pullback against the trend is still traded), and the long-wick rule is left as it was.

**Stop scan** (while one runs) ends it and **holds the chart** on the pair you were looking at: the bot will not change it, after a lost run either, until you press **Let the bot switch charts again** or scan. **Continue scan** then looks only at the tabs not yet read; **Scan all again** starts over. A tab that could not be read is tried once more at the end of a scan, and says why if it still fails.

**Real money is the admin's switch.** The Quotex real-money account is greyed out with a lock until the admin switches it on for that user (Users page, **Real money**; or per plan on the Features page: *Bot: real-money trading*). Admin accounts always have it. Switched off while in use, the bot goes back to the demo account, stopped and disarmed (within a few seconds). It is still armed by hand. The lock is in the extension from version 0.50.0: older copies do not know it.

**Auto stop** (Settings) stops the bot by itself: after a time (15 min, 1 hour, any minutes) or at a clock time; after so many wins, losses or trades, in all or in a row; at a profit or loss for the run; or when the balance reaches a figure. Each is counted from the Start press, per account, and the Bot tab shows how far along the run is. A trade already open still finishes. **Finish a recovery run first** makes the time and trade limits wait for an MTG or Fibonacci run to end. **Daily limits** are separate: they pause trading and count the whole day.

**Pause trades** (Bot tab, under Start): the bot runs on, watching, scanning and moving between pairs, but places no trade; the log shows each one it held back. **Resume trades** lets it trade again. The choice is remembered until you change it.

Sort buttons at the top of the list: **Strongest** (that order), **Uptrend** or **Downtrend** (those first, the rest after), **Payout** (highest first). The choice is kept, and the bot takes its charts in the same order.

**The next chart comes from the list, not from a new scan.** When the bot has to leave a chart (a lost step, no set-up, sideways, a turned trend) it goes to the top chart on the list that has not had its turn since the last scan, then round again. It reads that one chart as it arrives; if it no longer trends (with **Trending charts only** on) it goes on to the next. All the tabs are scanned again only when the list has nothing left, or ten minutes after the last scan (15 candles, if that is longer).

Settings → **Trending charts only** (on by default). No trade is taken while the chart is sideways. As soon as the chart on screen goes sideways, or its trend turns (a break of structure), the bot moves to the next chart on the list; with no list yet (or a used-up or old one) it looks at every other pair tab you have open and waits on the one with the clearest trend (this one is ranked too). It does not scan again for **Switch after** candles.

Settings → **Rest after two wins** (on by default). After two wins in a row on one chart, that chart is sat out for the next 2 candles, so the next trade is taken on a new set-up.

Settings → **Switch pair if no setup** (off by default). After the number of candles you pick with no signal on the pair on screen, the bot moves to the next chart on the Pairs list; with no list to take from, it **scans every other pair tab you have open** on Quotex, one after another and without waiting for a candle, ranks each (how close your strategy's set-up is, whether there is a clear trend, how straight price has moved over 30 candles) and waits on the best one; the panel shows the three best. A signal met during the scan is taken at once. While this is on, a signal the server sends for a different pair does not pull the chart there. The tabs it looks at are the open ones (currency pairs, and Gold, USCrude, Bitcoin and the rest when marked OTC): pairs under your lowest payout, blocked or switched-off ones are passed over. Where a setup has really started (a candle at a zone waiting to be beaten, a pullback just filled, price at an old level, a range edge or an open pin bar wick) it stays up to two extra candles, never more than the number you picked: with 1 candle, one extra. It never switches while a trade is open. Only one pair is watched at a time, so a setup on another tab can be missed.

**Back-to-back set-ups are entered at the open.** A trade on a fast chart ends just as the next candle opens, and Quotex's result comes seconds later. A new signal does not wait for it: the bot reads how that trade ended from the candle it ran on and places the new one at once, then checks against Quotex's result when it arrives (and puts the recovery count right if they differ). It still waits when the price is too near the entry to call and the stake depends on it, when the loss calls for a recovery trade at once (that one goes first) or a change of pair, and in **Ask me each trade** mode. A trade with more than 5 seconds left to run still blocks a new one.

## Tabs that cannot be traded
The bot trades only pairs you have **open in a tab**. A signal for any other pair is skipped; it does not count as a failed attempt and never stops the bot.

Settings → **Close untradeable tabs** (on by default). While the bot runs it closes a pair tab when:
- its payout stays under your **Lowest payout** for 5 seconds;
- Quotex's own list of pairs says it is closed (checked for every tab, not only the one on screen);
- the chart on screen says its market is closed or the chart or asset is not available;
- no price has arrived for the chart on screen for 90 seconds (the market has stopped).

It never closes the last tab, and nothing while a trade is open or being placed. If a tab will not close, the status line says so and the bot carries on.

## Quotex's "Do you confirm this trade?" box

Some accounts ask for a confirmation after Buy / Sell. The bot presses **Yes, proceed** for the trade it has just pressed for, only when the box shows the same pair, side, stake and time; anything else it turns down with **No, go back**. A box you opened yourself is left to you, except one still on screen when the bot is about to press: that one is turned down.

## Entering before the close

Settings → **Enter before the close** (off by default, zone strategies only). Waiting for the signal candle to close costs a second or two of the trade candle. With this on, the bot places the trade **1, 2 or 3 seconds before** the close, once the running candle meets the rule and the server agrees it would signal if it closed as it stands. The trade lasts one candle, so it also ends that much before the trade candle does. The candle can still turn in the last moment; a trade already placed is not taken back. **Marginal entry** does not apply to these trades.

## Clock mode and timer mode

Quotex's time box can hold a duration (00:01:00) or the clock time the trade ends (05:34); "Switch time" goes between them. Settings -> **Time box**:
- **As Quotex shows it** (default): the bot leaves the box in the mode you chose.
- **Clock: ends with the candle**: the bot sets the time the candle closes, so the trade ends exactly with it.
- **Timer: a duration**: the bot sets the number of seconds; Quotex rounds it to a length it offers.

Trades shorter than a minute (15 s and 30 s charts) always use the timer. If the box cannot be set to the closing time, no trade is placed and the status says why.

## Quotex's own maximum per trade

Quotex turns a stake above its maximum into the maximum. When the bot sees that (checked twice), it remembers the figure until the page is reloaded and no longer stops with "failed attempts". A **No limit** run whose next stake is bigger is staked at the maximum: a win takes back part of the loss and the rest stays owed. A run with 1-3 steps starts again from the first stake instead.

## Recovery after a loss (MTG and Fibonacci)
Settings → **After a loss**, per account, off by default. Choose 1, 2 or 3 steps, or for MTG **No limit**.
* **MTG: win it back** - the next stake is what was lost divided by the payout of the pair being traded, rounded up to a whole number (Quotex's box takes no cents): after losing 100, 113 at 89% or 130 at 77%. **A win gives back** can also add the first stake's normal win.
* **Fibonacci** - 2x, 3x, 5x the first stake. It does **not** always win everything back; the panel shows the figures.
* **Recovery trade** - *Next candle*: at once, same pair and side. *Next signal*: waits for your strategy. Either way the bot puts the next stake into Quotex's Investment box.
* **Recovery at the open** (with *Next candle*, Fully automatic mode; on for demo, off for real money). Waiting for Quotex's result, asking the server about the trend and then filling the boxes put the recovery trade seconds into its candle. With this on, when a trade is losing or level in its last 6 seconds the bot asks the server and sets the stake and time ahead, and **presses as the next candle opens**, without waiting for the result, if the candle closed clearly against the trade (by a tenth of a usual candle). A closer finish waits for Quotex's result and presses then. The same limits and trend checks apply. Should Quotex still count the earlier trade as a win or a draw, the new trade is already placed at the recovery stake: the bot says so and corrects the run.
* With **No limit**, *Next candle* is used **once** per signal: signal trade lost → one more at once, same side → lost too → the bigger stake waits for a **new signal** (either direction, or another pair) → lost → one more at once → and so on until the loss is won back. The bot does not chase one side candle after candle.
* **No limit** keeps raising the stake until everything lost in the run is won back, also over to the next day; only then is the first stake used again (or press **Start over**). The **cap per trade does not hold back** these recovery stakes: your balance is the ceiling (past it the bot waits and keeps the run). **Pause after losses** and the daily loss limit still stop it. **This can lose the whole balance**: at a 77% payout the stakes after losing 100 are 130, 299, 688, 1,581, 3,634.
* With 1 to 3 steps, a step that needs more than your cap per trade or your balance is **not** cut down: the run is dropped and the first stake is used. The settings show what each step needs and offer to raise the cap.
* A win ends the run, a draw repeats the step, an unknown result ends it. **Start over** forgets the run; a new day does too.
* It changes the size of the bets, not the odds. One run that loses every step costs all its stakes: 100 / 113 / 240 / 509 is 962 at 89%, and 1,217 at 77%. Try it on demo first.
- **Late entry at the open price** (on for demo, off for real money; Settings → Entry & timing): a signal whose candle is already running is not chased. When it is more than 3 s into its candle, the bot enters only at the candle's open price or better (at or under it for a CALL, at or over it for a PUT); otherwise it waits for that price, up to half the candle (or **Latest entry** if that is longer), then enters; the trade ends with the candle (clock mode). Charts of 1 minute and longer.
- **Change pair on a win** (off by default; Settings → Pair switching → After a win): after 1, 2 or 3 wins in a row on one pair, the chart moves to another, as it does after a loss.
- **Change pair on a loss** (off by default): once the run has lost as much as you pick (the first trade, or up to recovery step 3), the chart moves at once to the next chart on the Pairs list (with no list yet: to your next open pair tab and, with Switch pair on, it goes on to scan the others and settle on the best). Nothing is repeated on the pair that lost; the next step waits for a signal, and the bot goes through your other tabs until one gives it. With no other tab to move to, it waits for a new signal where it is.
  - **Count on each chart** (on by default, with **Change after** set to the recovery step): every chart the run goes to gets its own trade and one recovery step, then the bot moves on. So it goes: chart A first trade and step 1, chart B step 2 and step 3, chart C step 4 and step 5. Off: after the first change, each further loss moves on at once. With **Trending charts only** on, the chart it moves to is the clearest trend among your open tabs.

## Honest limits
* **No edge is promised.** Tradzen's own studies found no forward edge on OTC candles (about 50%); break-even at an 83-92% payout is 52-55%. The proof gate exists so the bot sits out strategies that have not shown more. A bot that trades every signal will lose money at a coin-flip win rate.
* **Not verified against the real Quotex page.** Quotex's markup is not documented; the page adapter finds controls by their text and position and is tested only on a fake page laid out like the video. First run on **demo** with Page check, and expect to adjust selectors. If a step cannot be confirmed on screen the bot does not trade.
* Keep the Quotex tab **in front**: Chrome slows background tabs, so signals can arrive too late (it skips late ones).
* Quotex's terms may forbid automated trading and can close accounts for it. That risk is yours.

## Tests
```
node test_preview.js       # the zone preview: what it draws, where it sits
node test_book.js          # the candle book and what goes to the server
node test_tts.js            # the Kokoro voice: its queue, kept sentences and failures
node test_core.js          # decisions, proof levels, limits, stake, recovery steps, explanation text, order parsing
node test_bot_hook.js      # the order observer: only order/balance fields leave, frames untouched
node test_feed_hook.js     # the page tap: prices, history built from ticks, pair on screen, account number - nothing private
node test_feed.js          # the background feed: presence, wanted pairs, history once, orders held for the account, alerts polling, price-feed mode
node test_alerts.js        # which events become cards, sounds and notifications
node test_sync.js          # settings saved to the account: first connection, changes both ways, a running bot, another person
JSDOM_PATH=<folder containing node_modules/jsdom> node test_page.js   # page adapter on a fake Quotex page
JSDOM_PATH=<same> node test_popup.js   # the popup and the worker's messages
JSDOM_PATH=<same> node test_flow.js                                     # whole bot on a fake page: trade, confirm, kill switch, live lock
```
(jsdom is only needed for the last three and is not a dependency of the project.)

## Choosing the strategy
The bot follows **one strategy at a time**, and only when both are true:
1. **It is available to the bot.** On the Strategies page in the Tradzen admin each strategy has a **Bot** switch (its owner decides for an own strategy, staff for a shared one). Off by default.
2. **You picked it.** In the panel: the **Strategy drop-down at the top of the Bot tab** lists the strategies available to the bot that you receive (live first, then paper), as a single choice (picking one replaces the other; **None** = the bot trades nothing, which is also how a new install starts). The choice is kept separately for the demo and the live account, and changing it on live stops a running bot, like every other live setting.

**What the server sends.** The bot has its own signal feed (`/api/bot/signals`): every signal of every strategy that was made available to the bot, not grouped and not only the strongest, and including **paper** strategies (which send no alerts to users). The bot then ignores everything except the strategy you picked, and logs each skip with its reason. On the **real** account the bot refuses a paper strategy and a muted one (its recent signals are clearly below break-even); the demo account may use them.

The Bot tab shows whether prices are reaching the server. With no prices the server makes no signals at all. The Bot page shows the record **per strategy** so you can compare them. The list refreshes by itself every 30 seconds.

## The panel

**The robot's eyes** (on the Bot tab) show what the bot is doing: looking round and blinking while it scans, narrowed on a trade (brighter in the last 10 seconds, lime while recovering a loss), smiling after a win, stars after three wins in a row, red with a tear after a loss, half shut when paused and asleep when stopped. The face is drawn by `face.js` from the logo's head; it stops drawing when the panel is folded.
Compact on purpose (308 px wide). The **Bot** tab shows, top to bottom: account, the **pair detected on the page** with chips for trade length, stake, payout and mode, the bot state (Scanning, In trade, Stopped…), the strategy drop-down, a **candle tracker** ("Candle closes in": time left in the running candle of your chart's timeframe, 1/5/15 min, with a progress bar that turns lime in the last 5 seconds; the header repeats the countdown even when folded), an **open-trade tracker** while a trade runs (side, pair, stake, time left to expiry, progress bar, and whether the broker confirmed it), the last signal with its explanation, today's numbers (won/lost, win rate against what it needs, result; "Reset win rate" restarts the on-screen counter only, the daily limits still count the whole day), Start/KILL, and a folded **Diagnostics** section (feed, what the server saw). **Settings** are grouped in folding sections; the ones you open stay open. Counters tick without redrawing the panel, so an open drop-down or a field you are typing in is never reset. The chart's timeframe is read from the page itself (the "15s" / "5m" label in the toolbar left of the chart; while the period menu is open nothing is claimed), and only if that is not found from what the server last saw reported. Motion respects the system "reduce motion" setting.

## Real-time signals and the look
The strategies run on the **server**, never in the extension: the server sees every price, the extension only the page. To get a signal to the bot at once, the bot's request for signals is **held open by the server** (long poll, up to 15 s) and answered the moment a new signal exists, then the next one starts straight away; Diagnostics shows how long the last signal took to reach the bot. While the bot is scanning the panel border glows, and when the pair or the chart changes (or the bot starts) a cyan line sweeps over the chart twice, from its left edge to the trade panel, and goes away; when a trade is placed a pill slides in at the top ("Call placed on Quotex demo · 1.00, ends in 15 sec") and goes away by itself, and the result gets one too. The progress bars and the ring are painted from the clock on every animation frame, so they move continuously. If your system has animations switched off (Windows: Settings, Accessibility, Visual effects, Animation effects), Chrome tells pages to hold still; the panel ignores that by default, and Settings, Look and motion, can make it follow the system setting. The strategy is chosen in Settings only. The ring beside the pair shows the running candle (or a signal's strength) and restarts with a small pop when the pair changes.

## Fast charts (15 s and 30 s)
The server also builds 15 s and 30 s candles from its prices and judges the strategies made available to the bot on them, but only for the pair a user has open on a chart of that timeframe (so the cost stays small), and for the bot only: no alert, no heads-up. With **Follow my chart's timeframe** on and a 15 s chart, the bot takes 15 s signals and trades 15 s. Warm-up is 60 candles (15 min on a 15 s chart), but the chart's own history (about 200 candles) fills it at once when the page is reloaded (F5). The server checks only at candle close, so a 15 s chart is judged every 15 seconds, a 1 minute one every minute. 15 s candles of an OTC price are mostly noise; there is no measured edge, so keep it on the demo account.

## Testing the Buy / Sell buttons
Settings > **Test the Buy / Sell buttons** has **Tap Buy** and **Tap Sell**. After you confirm, the bot sets your demo stake and 15 seconds on the pair open on the page and presses the button once, then waits for Quotex to show the new trade (if none appears within 8 seconds it says so). It works on the **DEMO account only** (a real-money page is refused), takes no strategy, and cannot be started by the server: only your own click. The trade is a real demo trade, recorded in the Trades list as "Manual button test".

## Timeframe follows your chart
The server knows which timeframe your own Quotex chart is on (the bot reports the pair and timeframe it reads from the page; the server follows it). With **Follow my chart's timeframe** on (the default, in Settings → Strategies) the bot only trades signals for that timeframe, and a fixed expiry uses it too. Change the chart from 1 to 5 minutes and the bot follows within seconds; a 1 minute signal is then skipped with the reason "Signal is for another chart timeframe". If the chart's timeframe is not known yet, nothing is filtered and the Bot tab says "not known yet".

**Signals exist only for 1, 5 and 15 minute candles**, whatever candle size your chart shows. A chart on 15 seconds (or any other period) has no signals of its own, so the bot does not filter by it: the 1 minute signals still come and are traded as usual, and the Bot tab says so. The Bot tab also shows what the server itself made for your strategy in the last 30 minutes and how many signals reached the bot, so "nothing happens" can be told apart: the strategy has not fired, no prices reach the server, or the bot skipped what arrived (see Settings → Activity log).

## Voice explanation
On by default, and **short**: when the bot places a trade it says the side, pair, stake and time ("Call, EUR USD. Stake 50, 1 minute."), then the result with today's total ("Win, plus 41. Today plus 41."), and when the kill switch stops it. **Settings → Voice → How much it says → Full explanation** reads the whole reason instead, in the same words as the panel (the bias, the factors that voted, the strategy's measured record). **Settings → Voice** can also read out the signals of your strategy that it skipped, with the reason, or switch the voice off; **Test the voice** plays a sample. It uses the browser's own speech synthesis. **Settings → Voice → Voice** picks which voice; "Most natural" takes the most human-sounding English one the browser has (a Natural voice, else a Google one). A voice marked **online** is made by Google or Microsoft, so the words it speaks are sent to them; a voice on your computer sends nothing. **Kokoro** (the first four entries of the list) is an open-source voice that sounds more like a person and runs on your computer, so nothing you hear is sent anywhere. The first time you choose it, the extension downloads its model (92 MB) from Hugging Face; the engine itself is in `vendor/kokoro/` (see `NOTICE.md` there, including the licence note about eSpeak NG). A new sentence takes a few seconds to be made and a repeated one comes at once; while Kokoro is getting ready the browser's voice speaks instead. **Settings → Voice → Language** can be set to **हिन्दी (Hindi)**: trades, results, skips and stops are then spoken in Hindi by the browser's Hindi voice (Google Chrome has one, made online by Google). Kokoro as built here pronounces English only, and the panel's text stays in English. Chrome only speaks on a page you have clicked at least once since it loaded, so click anywhere on the Quotex page after reloading it.

## The trade time box
Quotex's time box has two modes: a duration (00:00:15) and a clock time (22:31, when the trade ends). The bot works in durations. If the box is in clock mode it presses **Switch time** first and checks that the box now shows a duration, and says so in the Log if it cannot. Before this, a box left in clock mode made every trade fail at the time step, before Buy or Sell was pressed.

## What it sends to your server
The server judges strategies on candles, and candles come from your Quotex tab. The bot does that itself now:
- `bot-hook.js` already watches the page's WebSocket for orders; it now also hands each decoded event to a second listener, `feed-hook.js` (one wrapper, one decode). That listener passes on **every live price**, the **chart history** (the aggregated candles *plus* the raw ticks of the last minutes, 15 s and 30 s charts included, so there is no hole between history and live), **which pair and timeframe is on screen**, and a **SHA-256 of the Quotex account number** (only to link the account, the same way the Sniffer does). Never a balance, an order, a session, a token or an e-mail.
- `book.js` is the **candle book**: it builds every candle of the charts the tab has shown from that history and those ticks. Each time a candle of the chart on screen ends, the newest finished ones go to the server as history, so a candle the live feed only saw part of is filled in instead of staying a hole. What Quotex's messages never brought (a tab left and opened again) is taken from the chart on screen (`indicators.js`), but only when it agrees with the candles the book saw whole; those stay in the browser.
- `feed-relay.js` (isolated world, document start) carries it to `feed.js` in the background worker, which sends it to `/ingest` with your own token, under the server's existing rules: one account holds each pair's live prices (a lease; the answer says which pairs to send, everything else is reduced to one tick a second), history only ever *adds* candles the server lacks and can be paused per account by the admin, and everything waits until the Quotex account on the tab is the one linked to your Tradzen account.
- **Speed:** history goes out the moment the chart opens (not at the next tick), a few items per request and the next ones straight after the answer; ticks go in batches about once a second, handed to the relay on a microtask instead of a timer (Chrome throttles timers in background tabs). Nothing old is queued: if the server is down, ticks are dropped, history is kept for ten minutes.
- **Your orders and balance** (a short whitelist of fields: no login, e-mail or session) go to your Trades page; they wait until the Quotex account is known and are never sent from a different one. Switches: popup -> Connection -> *Send my trades and balance* and *Send chart data*.
- **Price feed:** an admin can sign a browser in as the price feed; it then sends every price, the history, the payouts and the trader sentiment.
- Server side nothing new is needed: `/ingest` already accepts any extension token. After updating this extension, reload it in `chrome://extensions` and press F5 on the Quotex tab.

## The zone preview over the chart

**Show zones** (Bot tab) lays the bot's own chart over the Quotex chart: the same pair and timeframe, with the demand / supply zones, the signal candles (cyan boxes),
the swing zigzag and the structure breaks of **Structure Shift Zones**. The candles are the ones your tab received from Quotex (the candle book), redrawn several times a
second; the server is asked for the zones on them each time a candle ends, and stores nothing from that request. It follows a pair or timeframe change at once. It is a
separate drawing, not lines on Quotex's own candles (their scale and scroll position cannot be read). It needs that strategy to be offered to the bot (Strategies page).
If it says candles are missing, press F5 on the Quotex tab: Quotex sends the chart's history again. Close it with **✕ Quotex chart**. It never trades.

## Settings follow your account
Every setting you change (both accounts' settings, voice and look, pair sorting, page selectors, indicators, the popup's alert and data switches) is saved to your Tradzen account a moment later, and comes back on any browser or computer signed in to the same account. `sync.js` does it, through `/api/bot/settings`.
- The first time a browser connects, the account's saved settings win; an account with nothing saved yet takes this browser's.
- After that the latest change wins. Changes from another computer arrive within a minute, and never while the bot is running (they are taken once you press Stop).
- A different person signing in on the same browser gets their own settings, or the defaults: never the last person's.
- **Not saved:** whether the bot is running or trades are paused, which account (demo or live) is chosen, live arming, the kill switch, the panel's position, the trade history. A new browser still starts stopped, on demo.
- The Settings tab says **Saved to your account**, or why it is not yet.

## Backup and sharing (JSON)
**Settings, Backup & share** writes both accounts' settings, the voice and sorting choices, the alert switches, the motion setting and the indicators as a JSON file (**Download**) or to the clipboard (**Copy**), and reads one back (**Choose a file**, or paste and **Import**). Give the file to someone and their bot gets the same configuration; their account then keeps it like any other setting.
- **Never in the file:** token, password, server address, trades, whether anything is running, the demo / live choice, live arming, page selectors, your data-sharing switches. "Keep trading past limits" is not carried either.
- **Importing asks first**, showing both accounts' stake, recovery, cap per trade and mode, with a warning for MTG with no step limit on the real account. It works only while the bot is stopped, locks the real account again if its settings changed, and **Undo the last import** puts the old settings back.
- Every value goes through the same limits as one typed on the panel. A strategy is matched by its name; one the other person does not receive is left empty and they are told.

## What the token can reach
Your access token works only on the signal feed and the bot's own routes: `/api/bot/signals`, `/api/bot/setup` (strategies available to you, chart timeframe, guard and money-management advice), `/api/bot/report` and `/api/bot/settings` (the bot's own settings). It cannot read your strategies, trades or account settings, or change anything but the bot's own report and settings. The one other route it uses is `/ingest` (market data, as above), which every extension token may call; it takes market data only and returns nothing private.

## The Bot page in the Tradzen admin
Every few seconds the bot reports to your Tradzen server (the same address and token as the signals): the trades it placed with the reason for each, the signals it looked at with why it took or skipped them, and its own state (running, account, stopped by the kill switch, balance). The admin's **Bot** page (My trading → Bot) shows it: status with what is watched right now (pair, trend, recovery step), analytics over the trades (running profit and loss, streaks, stake sizes and recovery, pairs, days and hours, direction, trend, setup and entry speed), skip reasons, and each trade and decision with its explanation. The same analytics can be run over **all your Quotex trades**, your own clicks included. Nothing flows back: the page cannot start, stop or change the bot.
- From 0.32.0 each trade carries its expiry, the trend and the setup behind it; older trades have no trend or setup. Diagnostics in the panel says when the last report reached the server, or why reports are failing.
- Reports are stored per user, behind the `menu.bot` switch on the Features page. **Clear bot history** on the page forgets the server's copy; the extension keeps its own (last 200 decisions, last 1000 trades).
- If the server is unreachable the bot keeps trading by its own rules and sends the rows again later.

## Indicators

The **Indicators** tab, and the "Tradzen indicators" block in Quotex's own Indicators panel, switch these drawings on Quotex's chart. All start off. They place no trades and feed nothing to the bot.

- **Major Levels**: the key levels only, two a side at most, from the newest 300 candles. A turn counts when price then ran 3 average candles from it; a level scores more for each such turn, for turning price from above and below (`⇅`), for being the recent high or low and for being recent, and loses for each time price cut through it. Each is a soft band around its line; red `R` above the price, green `S` below. On stored OTC candles price turned back at these no more often than at a random price: they are for reading the chart, not a signal.
- **Supply & Demand Zones**: a swing candle price left by 2 average candle ranges within 6 candles. A close through it flips it to the other side once; a close back removes it. Up to 3 of each side, the nearest; "with trend" from the last two swing highs and lows.
- **Wick Ratio**: the longer wick in bodies, shaded one body per band, from 2x. **CALL** / **PUT** is written only on candles the strategy's long-wick rule traded (the table above, so the drawing and the bot agree); it appears once the running bot has read the chart. This is the opposite of the usual "rejection" reading and is not tested as an edge.

They read Quotex's chart object, which Quotex can change at any time; then the drawings stop showing.
