# Tradzen Bot (separate extension)

Takes the signals of **your own Tradzen strategies** on **your own Quotex tab**, on the **demo or the real account**, and shows **why** for every trade. It is a separate extension on purpose: the normal Tradzen extension stays read-only ("never trades, clicks or logs in"), and so do the user terms. Install this one yourself, from this folder (`chrome://extensions` -> Developer mode -> Load unpacked).

## Set up
1. Load the folder, click its icon, enter your Tradzen server address and (on a hosted server) your access token from *My account*. "Save and test" must say Connected.
2. Open Quotex. The **Tradzen Bot** panel appears (drag it by its header).
3. Choose **DEMO** or **REAL MONEY**. If the page is on the other account the panel offers a button that opens the right page (`/en/demo-trade` or `/en/trade`).
4. Settings tab -> **Page check**: every line must be green (account, pair, payout, stake box, time box, Buy, Sell). A red line can be fixed with a CSS selector under "Page selectors".
5. Press **Start**. A page load never starts the bot by itself.

## What it does with a signal
`signal -> decide -> select pair -> set stake -> set time -> read all of it back -> verify the account again -> press Buy/Sell -> wait for the broker's own order message`

* The **why** (bias explanation) is built only from what the signal carries: the factors that voted and their notes, how many agreed, the tier, and the strategy's **measured record with its 95% range against the break-even win rate** at the page's payout. It says plainly when a record is not proven. It never makes up a reason.
* Every skipped signal is logged with the reason too (Log tab).
* Expiry = until the signal's candle ends (what the strategy measured), or a fixed number of seconds.

## Safety (all enforced in `core.js`, covered by tests)
* **Account check, three ways:** the address and the page label must agree; the real account needs the label, not the address alone; after pressing, the broker's order message says which account it opened on, and a mismatch **stops the bot**.
* **Real money is locked** until you arm it: Page check green, page on the real account, type `LIVE`. It unlocks for a limited time (default 120 min), is wiped when the browser closes, and is relocked by the kill switch, by switching account, or by changing a live setting while running. A new browser session always starts on demo, stopped.
* **Proof gate** (per account): off / record above break-even / proven (low end of the 95% range above break-even) plus a minimum number of settled trades. Demo defaults to *off* (to test the mechanics); live defaults to *proven*.
* **Limits per account per day:** hard stake cap (amount and % of balance), max trades, stop after N losses in a row, daily loss stop, daily profit target, cooldown, one trade at a time, latest entry (seconds after the signal), min payout, tiers, OTC / real-market, allow / block lists, and it obeys the **Trading guard** and can follow **Money management** advice.
* **No martingale / stake doubling**, no option for it (your MTG1 study lost money at 77% accuracy).
* **Kill switch** (panel) and automatic stops: broker did not confirm an order within 8 s, order opened on the wrong account, 3 failed attempts in a row, page left the real account, arming ran out.
* Mode **Ask me for each trade** (live default) prepares the page and waits for you to press *Take trade*.

## Honest limits
* **No edge is promised.** Tradzen's own studies found no forward edge on OTC candles (about 50%); break-even at an 83-92% payout is 52-55%. The proof gate exists so the bot sits out strategies that have not shown more. A bot that trades every signal will lose money at a coin-flip win rate.
* **Not verified against the real Quotex page.** Quotex's markup is not documented; the page adapter finds controls by their text and position and is tested only on a fake page laid out like the video. First run on **demo** with Page check, and expect to adjust selectors. If a step cannot be confirmed on screen the bot does not trade.
* Keep the Quotex tab **in front**: Chrome slows background tabs, so signals can arrive too late (it skips late ones).
* Quotex's terms may forbid automated trading and can close accounts for it. That risk is yours.

## Tests
```
node test_core.js          # decisions, proof levels, limits, stake, explanation text, order parsing
node test_bot_hook.js      # the order observer: only order/balance fields leave, frames untouched
JSDOM_PATH=<folder containing node_modules/jsdom> node test_page.js   # page adapter on a fake Quotex page
JSDOM_PATH=<same> node test_flow.js                                     # whole bot on a fake page: trade, confirm, kill switch, live lock
```
(jsdom is only needed for the last two and is not a dependency of the project.)

## Choosing strategies
In the panel: **Settings → Strategies** lists the strategies you can follow (your own and the published ones you receive; it also learns a strategy the first time one of its signals arrives). Tick the ones this account may trade; a signal from any other strategy is skipped and logged as "Strategy not followed". Nothing ticked = every strategy that sends you signals. The choice is kept separately for the demo and the live account, and changing it on live stops a running bot, like every other live setting. The Bot page shows the record **per strategy** so you can compare them.

## The Bot page in the Tradzen admin
Every few seconds the bot reports to your Tradzen server (the same address and token as the signals): the trades it placed with the reason for each, the signals it looked at with why it took or skipped them, and its own state (running, account, stopped by the kill switch, balance). The admin's **Bot** page (My trading → Bot) shows it: status, record against break-even per account, result per day, skip reasons, and each trade and decision with its explanation. Nothing flows back: the page cannot start, stop or change the bot.
- Reports are stored per user, behind the `menu.bot` switch on the Features page. **Clear bot history** on the page forgets the server's copy; the extension keeps its own (last 200 decisions, last 1000 trades).
- If the server is unreachable the bot keeps trading by its own rules and sends the rows again later.
