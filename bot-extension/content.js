/* Tradzen Bot - the panel and the engine that run on the Quotex page.
 *
 * Flow: background fetches Tradzen's signals -> handleSignal() asks core.decide() -> if "trade": prepare() picks the pair, stake and time on the page and READS THEM BACK ->
 * fire() re-checks everything and presses Buy / Sell -> the broker's own order message (bot-hook.js) confirms the trade, says which account it opened on, and later its result.
 * Anything that does not check out stops the trade and says why; the kill switch stops everything. Nothing here writes to a server except through the background worker.
 */
(() => {
  'use strict';
  if (window.__tzbLoaded) return;
  window.__tzbLoaded = true;
  const C = window.TZB_CORE, PG = window.TZB_PAGE, PV = window.TZB_PREVIEW;

  const send = (m) => new Promise((res) => { try { chrome.runtime.sendMessage(m, (r) => { void chrome.runtime.lastError; res(r || null); }); } catch (_) { res(null); } });
  const store = { get: (k) => new Promise((r) => { try { chrome.storage.local.get(k, (v) => r(v || {})); } catch (_) { r({}); } }), set: (o) => new Promise((r) => { try { chrome.storage.local.set(o, () => r()); } catch (_) { r(); } }) };
  const esc = (s) => String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // ------------------------------------------------------------------ state
  const S = {
    cfg: C.normalizeConfig(null), ledger: [], decisions: [], ui: { x: 24, y: 150, min: false, tab: 'bot' },
    conn: { ok: null, err: '' }, skew: 0, armedUntil: 0, killed: null, bal: { live: null, demo: null }, early: {}, shot: null,
    locked: '', liveOk: false, wsAccount: null, told: {}, status: { tone: 'idle', text: 'Loading…' }, current: null, awaiting: null, pending: null, busyExec: false, result: null, check: null, ctx: { guard: null, advice: null, chart: null }, open: {}, feedAge: undefined, rx: { n: 0, mine: 0, last: 0 }, activity: {}, probe: {}, activityAt: 0,
    seen: new Set(), lastSeq: null, known: {}, knownAt: 0, tidy: { since: {}, failed: {}, mutedAt: 0, screen: null, last: 0, shutUsed: false },
  };
  const newPage = () => PG.create(document, window, S.cfg.selectors, () => S.wsAccount);     // (wsAccount: what the page told Quotex it is on)
  let page = newPage();
  const nowS = () => Date.now() / 1000 + S.skew;                    // the server's clock
  const acct = () => S.cfg[S.cfg.account];

  const saveCfg = () => store.set({ cfg: S.cfg });
  const saveLedger = () => { S.ledger = S.ledger.slice(-1000); return store.set({ ledger: S.ledger }); };
  const saveDecisions = () => { S.decisions = S.decisions.slice(-200); return store.set({ decisions: S.decisions }); };
  function setStatus(tone, text) { S.status = { tone, text, at: nowS() }; render(); }

  // ------------------------------------------------------------------ settings as a JSON file (core.js says what goes in it and checks what comes back)
  const sharePack = async () => C.exportSettings({ cfg: S.cfg, alerts: await store.get(C.SHARE_ALERT_KEYS), motion: S.ui.motion, ind: indNow(), known: S.known });
  function shareNote(ok, text) { S.shareNote = { ok, text }; S.settingsDirty = true; render(true); }
  async function exportFile() {
    const url = URL.createObjectURL(new Blob([JSON.stringify(await sharePack(), null, 2)], { type: 'application/json' })), a = document.createElement('a');
    a.href = url; a.download = `tradzen-bot-settings-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 10000);
    shareNote(true, 'Saved to your Downloads folder.');
  }
  async function exportCopy() {
    const text = JSON.stringify(await sharePack(), null, 2);
    try { await navigator.clipboard.writeText(text); shareNote(true, 'Copied. Paste it to whoever should have it.'); }
    catch (_) { S.paste = text; shareNote(false, 'The browser did not allow copying: select the text in the box and copy it.'); }
  }
  /** Puts checked settings in place. The bot is stopped (asked before), and a change to the real account's settings locks it again. */
  async function applyShared(r) {
    const was = JSON.stringify(S.cfg.live), next = { ...S.cfg, ...r.panel, enabled: false };
    for (const k of ['demo', 'live']) if (r[k]) next[k] = r[k];
    S.cfg = C.normalizeConfig(next); S.current = null;
    if (JSON.stringify(S.cfg.live) !== was) { S.armedUntil = 0; await send({ t: 'disarm' }); }
    await saveCfg();
    if (Object.keys(r.alerts).length) await store.set(r.alerts);
    if (r.view.motion) { S.ui.motion = r.view.motion; await store.set({ ui: S.ui }); }
    if (r.view.ind) { takeInd(r.view.ind); await store.set({ ind: indNow() }); }
    voice.warm();
  }
  async function importSettings(text) {
    if (S.cfg.enabled) return shareNote(false, 'Stop the bot first, then import.');
    const r = C.readSettings(text, S.known);
    if (!r.ok) return shareNote(false, r.why);
    if (!window.confirm(`Replace your bot settings with these?\n\n${C.shareSummary(r)}\n\nThe amounts are whoever made the file's: check them before you press Start.`)) return;
    await store.set({ importUndo: await sharePack() }); S.canUndo = true;
    await applyShared(r);
    S.paste = '';
    shareNote(true, ['Imported. Check the stake, then press Start.', ...r.notes].join(' '));
  }
  async function undoImport() {
    if (S.cfg.enabled) return shareNote(false, 'Stop the bot first, then undo.');
    const r = C.readSettings(JSON.stringify((await store.get(['importUndo'])).importUndo || null), S.known);
    S.canUndo = false; await store.set({ importUndo: null });
    if (!r.ok) return shareNote(false, 'There is nothing to go back to.');
    await applyShared(r);
    shareNote(true, 'Your settings from before the import are back.');
  }

  // ------------------------------------------------------------------ strategies: only the ones you tick, and only the ones their owner made available to the bot
  const saveKnown = () => store.set({ known: S.known });
  /** A signal whose strategy is available to the bot is added to the list, even if the server's list could not be read. Others are never listed: the bot cannot trade them. */
  function learn(ev) {
    if (ev.bot !== true) return;
    const k = C.strategyKey(ev);
    if (!k || (S.known[k] && S.known[k].name === (ev.strategy || S.known[k].name))) return;
    if (ev.strategy_id === undefined || ev.strategy_id === null) { if (Object.values(S.known).some((x) => C.strategyKey({ strategy: x.name }) === k)) return; }
    S.known[k] = { name: String(ev.strategy || k).slice(0, 80), status: (S.known[k] && S.known[k].status) || '' }; saveKnown(); S.settingsDirty = true;
  }
  /** The list (and the timeframe of your chart) from the server. The list is replaced, so a strategy withdrawn on the Strategies page disappears from here too. */
  async function loadStrategies(force) {
    if (!force && Date.now() - S.knownAt < 30000) return;
    S.knownAt = Date.now();
    const r = await send({ t: 'strategies', account: S.cfg.account, symbol: pageSymbol(), tf: chartNow() });
    if (!r) return;
    if (r.ok) { S.known = {}; for (const x of r.list) S.known[x.id] = { name: x.name, status: x.status }; saveKnown(); S.settingsDirty = true; S.listErr = ''; }
    else S.listErr = r.err || 'no answer';
    if (r.ok) { S.ctx = { ...S.ctx, chart: r.chart || null }; S.activity = r.activity || {}; S.probe = r.probe || {}; S.hist = r.hist || null; S.histSeen = r.histSeen || null; S.feed = r.feed || null; S.activityAt = nowS(); }
    render(true);
  }
  const followed = () => acct().strategies.map((k) => (S.known[k] && S.known[k].name) || k + ' (not available)');
  /** Is the server getting prices? Without prices it makes no signals at all, whatever the bot does. */
  const feedText = () => (S.feedAge === undefined ? 'checking…' : S.feedAge === null ? '<b class="tone-bad">the server has not received any prices yet, so it cannot make signals</b>' : S.feedAge > 90 ? `<b class="tone-bad">no prices reached the server for ${Math.round(S.feedAge / 60)} min, so no new signals until prices are sent again</b>` : 'prices are reaching the server');
  const ago = (t) => { const s = Math.max(0, Math.round(nowS() - t)); return s < 90 ? s + ' s ago' : Math.round(s / 60) + ' min ago'; };
  /** What the server itself made for the strategy you picked: tells "the strategy has not fired" apart from "the bot skipped it". */
  const serverSaw = () => {
    const k = acct().strategies[0];
    if (!k) return '';
    if (!S.activityAt) return 'Server: checking what your strategy made…';
    const x = S.activity[k], name = (S.known[k] && S.known[k].name) || 'your strategy';
    return (x && x.n ? `Server: ${esc(name)} made ${x.n} signal${x.n === 1 ? '' : 's'} in the last 30 min (last ${agoSpan(x.last)})` : `<b class="tone-ask">Server: ${esc(name)} has made no signal in the last 30 min, so there is nothing for the bot to do yet</b>` + probeText(k)) + probeDetail(S.probe[k]);
  };
  /** What the strategy itself answered the last time the server asked it: separates "conditions not met" from "no candles / still warming up". */
  const chartPair = () => { const c = S.ctx.chart; return (c && c.symbol) || snapshot(false).pair || 'unknown'; };
  /** What the server did with the last history this chart brought (it brings the candles back to the left of the chart when the page is opened or reloaded). */
  const histText = () => {
    const h = S.hist;
    if (!h) {
      const q = S.histSeen, why = { wait: 'it waits for the Quotex account on this tab to be the one linked to your Tradzen account', paused: 'sharing candles is paused for your account', busy: 'it was too busy and asked to try later', off: 'sharing candles is off for your account or the server' };
      if (q && q.state !== 'on') return `<b class="tone-ask">Chart history: the chart feed sent it ${agoSpan(q.at)} but the server did not take it - ${esc(why[q.state] || q.state)}</b>`;
      if (q) return `<b class="tone-ask">Chart history: the chart feed sent ${q.items} history item${q.items === 1 ? '' : 's'} ${agoSpan(q.at)}, none of them for this pair</b>`;
      return '<b class="tone-ask">Chart history: nothing has arrived since the server started - press F5 on this tab and keep it visible; check the own price feed line below (Settings: Chart data) and the access token</b>';
    }
    const ago = (t) => (t ? agoSpan(t) : '?');
    return `Chart history: ${h.rows} candle${h.rows === 1 ? '' : 's'}${h.tf ? ' of ' + tfLabel(h.tf) : ''} received ${ago(h.at)}${h.to ? ', the newest of them ' + agoSpan(h.to) : ''}: ${esc(h.result || '?')}${h.new === 0 ? ' (nothing new in it)' : ''}`;
  };
  /** The bot's own price and chart-history feed (the part that makes the bot work without the Tradzen Sniffer). */
  const ownFeedText = () => {
    const f = S.feed;
    if (!f) return '<span class="mut">Own price feed: not known yet</span>';
    if (!f.on) return '<b class="tone-ask">Own price feed: switched off (Settings: Chart data) - prices come only from the server</b>';
    if (f.mode === 'feeder') return 'Own price feed: this token is the admin price feed; the server takes everything from it';
    if (f.ok === false) return `<b class="tone-bad">Own price feed: the server did not answer (${esc(f.err || '?')})</b>`;
    if (!f.requests) return '<b class="tone-ask">Own price feed: nothing sent yet - waiting for prices from the chart (press F5 on this tab if it stays so)</b>';
    const why = { wait: 'waits for the Quotex account on this tab to be the linked one', paused: 'paused for your account', busy: 'the server is busy', off: 'off on the server' };
    const st = (n, v) => (v === 'on' || v == null ? '' : ` - ${n} ${why[v] || v}`);
    const who = (f.user ? ` - this token is ${esc(f.user)}'s` : '') + (f.tabHint ? `; the Quotex account on this tab ends in ${esc(f.tabHint)}` : '') + (f.linkHint ? `, the one linked to it ends in ${esc(f.linkHint)}` : '');
    const link = f.link && f.link !== 'ok' && f.link !== 'bound' ? ` - Quotex account: ${esc(f.link)}${f.link === 'mismatch' || f.link === 'taken' ? who : ''}` : '';
    const both = f.sniffer ? ' <b class="tone-ask">(the old Tradzen extension is on this page too: remove it, or alerts play twice)</b>' : '';
    return `Own price feed: sending ${f.live === 'on' ? (f.hold && f.hold.length ? 'live prices of ' + f.hold.map(esc).join(', ') : 'presence (the server holds the pair through another account)') : 'nothing live'}; candles: ${f.rows} sent, ${f.rowsNew} new${f.queued ? ', ' + f.queued + ' waiting' : ''}${st('prices', f.live)}${st('candles', f.contrib)}${link}${both}`;
  };
  const probeText = (k) => {
    const p = S.probe[k];
    return p ? `<div class="mut">The server last asked it ${agoSpan(p.t)} (${esc(p.sym)}, ${tfLabel(p.tf)}); ${p.n} evaluations since the server started. Its answer: ${esc(p.dir)}${p.reason ? ' - ' + esc(p.reason) : ''}</div>` : '<div class="mut">The server has not asked this strategy about any candle since it started: it has no finished 1, 5 or 15 minute candles for it to look at yet.</div>';
  };
  /** The conditions of the last answer, one line each (the server's "factors"), and the supply / demand zones it saw: to compare "no signal" with the chart. */
  const probeDetail = (p) => {
    if (p && p.mine === false) return `<div class="mut" style="margin-top:5px"><b class="tone-ask">The server has not judged the pair and timeframe on your chart yet (${esc(chartPair())}, ${chartNow() ? tfLabel(chartNow()) : '?'}).</b> What is shown above is for another pair, so there are no conditions to list.</div>`;
    if (!p || !Array.isArray(p.facs) || !p.facs.length) return '';
    const num = (v) => (typeof v === 'number' ? String(+v.toFixed(5)) : '–');
    const side = (v) => (v > 0 ? '<b class="up">▲ CALL side holds</b>' : v < 0 ? '<b class="dn">▼ PUT side holds</b>' : '<span class="mut">– neither side</span>');
    let h = `<div class="mut" style="margin-top:5px">The conditions on the last candle the server judged (${esc(p.sym)}, ${tfLabel(p.tf)}${p.candles ? ', ' + p.candles + ' candles known' : ''}):</div>` + p.facs.map((f) => `<div>${side(f.v)} · ${esc(f.n)}</div>`).join('');
    const z = p.zones;
    if (z) {
      const c = z.candle || {}, zone = (name, o) => (o ? `${name} zone ${num(o.lo)} to ${num(o.hi)}, visit ${num(o.tests)}, touched ${num(o.since)} candle(s) ago` : `${name} zone: none touched in the last 3 candles`);
      h += `<div class="mut">Candle: open ${num(c.open)}, high ${num(c.high)}, low ${num(c.low)}, close ${num(c.close)}</div><div class="mut">${zone('Demand', z.dz)}; ${zone('Supply', z.sz)}</div>`
        + `<div class="mut">Room to the next supply zone above: ${typeof z.room_up !== 'number' || z.room_up >= 99 ? 'none known' : z.room_up.toFixed(1) + ' ATR'}; to the next demand zone below: ${typeof z.room_dn !== 'number' || z.room_dn >= 99 ? 'none known' : z.room_dn.toFixed(1) + ' ATR'}</div>`;
    }
    const g = p.eng;
    if (g) {
      const zn = (name, o) => (o ? `${name} zone ${num(o.lo)} to ${num(o.hi)} - ${o.valid ? 'valid (its push broke the last swing)' : '<b class="tone-ask">not valid (its push made no new high / low)</b>'}, visit ${o.visit}, candle ${o.nth} of the visit` : `no ${name.toLowerCase()} zone touched`);
      const c = g.candle || {}, b = g.before;
      h += `<div class="mut">Price structure: ${g.bias === 1 ? '<b class="up">up-trend (higher highs and higher lows)</b>' : g.bias === -1 ? '<b class="dn">down-trend (lower highs and lower lows)</b>' : 'no clear trend'}</div>`
        + (b ? `<div class="mut">The candle before (the signal candle if this one confirms): open ${num(b.open)}, high ${num(b.high)}, low ${num(b.low)}, close ${num(b.close)} - ${zn('Demand', g.prev && g.prev.dz)}; ${zn('Supply', g.prev && g.prev.sz)}</div>` : '')
        + `<div class="mut">This candle: open ${num(c.open)}, high ${num(c.high)}, low ${num(c.low)}, close ${num(c.close)} - ${zn('Demand', g.now && g.now.dz)}; ${zn('Supply', g.now && g.now.sz)}</div>`;
    }
    return h;
  };
  const tfLabel = (s) => ({ 60: '1 min', 300: '5 min', 900: '15 min' })[s] || (s >= 3600 && s % 3600 === 0 ? s / 3600 + ' h' : s >= 60 && s % 60 === 0 ? s / 60 + ' min' : s ? s + ' s' : '');

  // ------------------------------------------------------------------ decisions
  let snapAt = 0, snapMemo = null;
  function snapshot(fresh = true) {
    if (!fresh && snapMemo && Date.now() - snapAt < 1000) return snapMemo;
    snapMemo = readSnapshot(); snapAt = Date.now(); return snapMemo;
  }
  function readSnapshot() { const s = page.snapshot(); const b = s.account === 'live' ? S.bal.live : s.account === 'demo' ? S.bal.demo : null; return { ...s, balance: s.balance ?? b }; }
  /** Where the recovery run of the chosen account stands (core.ladderState: from the bot's own trades, so a reload does not lose it). */
  const ladderNow = () => C.ladderState(S.ledger, S.cfg.account, acct(), nowS(), S.ui.ladderFrom);
  const todayNow = () => C.todayStats(S.ledger.filter((t) => t.status !== 'unknown'), S.cfg.account, nowS());
  const paused = () => C.pauseReason(acct(), todayNow(), snapshot(false).balance);
  // ------------------------------------------------------------------ "Auto stop"
  /** The run under way, counted from the Start press. Null while the bot is stopped. */
  function runNow() {
    if (!S.cfg.enabled) return null;
    if (!S.run || S.run.account !== S.cfg.account) S.run = { since: nowS(), account: S.cfg.account };
    return S.run;
  }
  const recoveringIn = (ledger) => acct().recovery !== 'off' && C.ladderState(ledger, S.cfg.account, acct(), nowS(), S.ui.ladderFrom).step > 0;
  /** Why the run is to stop, as the given trades stand. */
  function autoReason(ledger = S.ledger) {
    const run = runNow();
    if (!run) return null;
    const s = snapshot(false);
    return C.autoStop(acct(), run, ledger, nowS(), { balance: s.account === S.cfg.account ? s.balance : null, recovering: recoveringIn(ledger) });
  }
  /** Stops the bot when one of the rules is met. A trade already open still finishes. */
  function autoCheck() {
    const why = autoReason();
    if (!why) return false;
    const owed = recoveringIn(S.ledger);
    S.autoStopped = { why, owed };
    S.cfg.enabled = false; S.awaiting = null; S.lateWait = null; S.current = null; setAside(); S.scan = null; S.held = null; saveCfg();
    toast('draw', 'Bot stopped', why);
    setStatus('idle', `Auto stop: ${why}${owed ? ' The recovery run is still open: Start carries it on.' : ''}`);
    voice.sayKind('stop', { why });
    return true;
  }
  /** On the Bot tab: why it stopped, else what it is waiting for. */
  function autoHtml(a) {
    if (!S.cfg.enabled && S.autoStopped) return `<div class="banner warn">AUTO STOPPED: ${esc(S.autoStopped.why)}${S.autoStopped.owed ? ' The recovery run is still open: Start carries it on.' : ''}</div>`;
    const rules = C.stopRules(a), run = runNow();
    if (!rules.length) return '';
    if (!run) return `<div class="mut sm" style="margin-bottom:6px">Auto stop: ${esc(rules.join(' · '))}</div>`;
    const end = C.stopDeadline(a, run.since), parts = C.stopProgress(a, C.runStats(S.ledger, run.account, run.since));
    if (end) parts.unshift(end.at > nowS() ? 'time' : 'time is up, finishing the recovery run');
    return `<div class="mut sm" style="margin-bottom:6px">Auto stop: ${end && end.at > nowS() ? `<b class="mono" data-live="left" data-t1="${end.at}"></b> left${parts.length > 1 ? ' · ' : ''}${esc(parts.slice(1).join(' · '))}` : esc(parts.join(' · '))}</div>`;
  }
  /** Quotex's own ceiling on one trade, once this tab has run into it (kept until the page is reloaded). */
  const ceiling = () => (S.ceiling && S.ceiling.account === S.cfg.account ? S.ceiling.max : null);
  const learnCeiling = (max) => { S.ceiling = { account: S.cfg.account, max }; };
  /** `as` = decide as things will stand, not as they stand: { ledger (with a result that is not in yet), at (the moment the press is meant for) }. */
  function decideNow(ev, snap, useSeen = true, as = null) {
    const ledger = as ? as.ledger : S.ledger;
    const today = C.todayStats(ledger.filter((t) => t.status !== 'unknown'), S.cfg.account, nowS()), ladder = C.ladderState(ledger, S.cfg.account, acct(), nowS(), S.ui.ladderFrom);
    return C.decide({ ev, cfg: S.cfg, page: { account: snap.account, payout: snap.payout, balance: snap.balance, pair: snap.pair, maxStake: ceiling() }, now: (as && as.at) || (ev.early && window.TZB_BOOK.clockNow(ev.symbol)) || nowS(), seen: useSeen ? S.seen : null, today, armedUntil: S.armedUntil + S.skew, rest: C.restUntil(ledger, S.cfg.account, ev), guard: S.ctx.guard, advice: S.ctx.advice, killed: S.killed, ladder, chart: chartNow() ? { ...(S.ctx.chart || {}), tf: chartNow() } : S.ctx.chart });
  }
  function logDecision(ev, d, extra) {
    if (d.action !== 'trade' && d.code !== 'strategy' && ev.target_t) S.skip = { symbol: ev.symbol, t: ev.target_t, why: d.why };
    const ex = d.explain || C.explain(ev, ev.payout);
    S.decisions.push({ ts: nowS(), sig: ev.id, name: ev.name || ev.symbol, strategy: ev.strategy || '', side: ev.direction, action: d.action, code: d.code || 'trade', why: d.why, explain: ex.text, account: S.cfg.account, ...extra });
    saveDecisions();
  }

  const SKIP_SHOWN = 20, TOLD_AGAIN = 1800;          // seconds a skipped signal stays on the panel; a pair has to be quiet this long before the same skip is told again
  const PAIR_SKIPS = ['payout', 'no-payout', 'market', 'blocked', 'not-allowed', 'elsewhere'];
  function toldBefore(ev, code) {
    const key = `${ev.symbol}|${code}`, t = nowS(), again = t - (S.told[key] || -1e12) < TOLD_AGAIN;
    S.told[key] = t;
    return again;
  }

  async function handleSignal(ev) {
    if (S.locked) return;
    if (!ev || ev.kind !== 'signal' || (!ev.late && S.seen.has(String(ev.id)))) return;      // (ev.late: the one that was waiting for its price)
    if (autoCheck()) return;
    if (!ev.mtg && !ev.late) {                                                                   // one signal per candle: the server's own and the chart's answer are the same trade
      const twin = `${ev.symbol}|${ev.tf}|${ev.target_t}|${C.strategyKey(ev)}`;
      if (S.seen.has(twin) || (!ev.chart && chartCovers(ev))) { S.seen.add(String(ev.id)); return; }
      S.seen.add(twin);
    }
    if (!ev.mtg && !ev.late) { S.rx.n++; S.rx.last = nowS(); S.rx.lag = Math.max(0, nowS() - (ev.t || nowS())); if (acct().strategies.includes(C.strategyKey(ev))) S.rx.mine++; }        // (a recovery trade is the bot's own, not a signal that arrived)
    learn(ev);
    let as = ev.mtg || ev.late ? null : await lastTradeDone(ev);                              // (the books with the last trade's result read off its candle)
    if (!ev.mtg && S.left && S.left.symbol === ev.symbol && (ev.target_t || nowS()) <= S.left.until) {   // (the pair the run has just left: its signal for this moment is let go)
      S.seen.add(String(ev.id)); logDecision(ev, { action: 'skip', code: 'moved', why: 'Just lost on this pair: the bot is moving to another one.' }); return;
    }
    const snap = snapshot();
    const over = as && autoReason(as.ledger);            // (only read off the candle: nothing is placed, and Quotex's own result is what stops the bot)
    if (over) { S.seen.add(String(ev.id)); logDecision(ev, { action: 'skip', code: 'auto-stop', why: `Auto stop: ${over}` }); return; }
    if (S.busyExec || S.awaiting) { S.seen.add(String(ev.id)); logDecision(ev, { action: 'skip', code: 'busy', why: 'Still working on the previous signal.' }); return; }
    const d = decideNow(ev, snap, !ev.late, as);
    if (waitForOpen(ev, d, snap)) { S.seen.add(String(ev.id)); render(); return; }
    if (d.code === 'late' || d.code === 'expired' || d.code === 'duplicate') { S.seen.add(String(ev.id)); if (d.code !== 'duplicate') logDecision(ev, d); return; }
    S.seen.add(String(ev.id));
    // signals that could never be traded here go to the log only: another strategy's, and another timeframe's while this chart is judged on its own
    const aside = d.code === 'strategy' || (d.code === 'timeframe' && !ev.chart && !!(S.judge && S.judge.ok));
    const away = d.action === 'trade' && !ev.chart && !ev.mtg && (acct().autoSwitch || movedAway() || S.held) && ev.symbol && pageSymbol() && ev.symbol !== pageSymbol();
    const no = away ? { ...d, action: 'skip', code: 'elsewhere', why: S.held ? 'For another tab: the chart is held where you stopped the scan.' : 'For another tab: with pair switching on, the bot trades the chart its scan is on and does not jump after other pairs\' signals.' } : d.action !== 'trade' ? d : null;
    if (no) {
      // a skip about the pair itself (low payout, switched off, another tab) is told once: its next ones only go to the log
      const quiet = aside || (PAIR_SKIPS.includes(no.code) && toldBefore(ev, no.code));
      logDecision(ev, no);
      if (!quiet) {
        S.current = { ev, d: no, at: nowS() };
        if (!away) { setStatus('skip', `Skipped ${ev.name || ev.symbol}: ${no.why}`); if (acct().strategies.includes(C.strategyKey(ev))) voice.sayKind('skip', { name: ev.name || ev.symbol, why: no.why, code: no.code }); }
      }
      render(); return;
    }
    if (!aside) S.current = { ev, d, at: nowS() };
    setStatus('work', `${d.side} ${ev.name || ev.symbol}: preparing the page…`);
    S.busyExec = true;
    try {
      let plan = await prepare(ev, as);
      if (!plan.ok && ['pair', 'stake', 'time'].includes(plan.step) && nowS() - (ev.target_t || nowS()) < acct().maxLate - 1) { await sleep(150); plan = await prepare(ev, as); }     // not to miss the trade over one slow control
      if (as && as.trade.status !== 'open') {                                 // Quotex's result came in while the page was being set: it has the last word
        const same = as.trade.status === as.result;
        as = null;
        if (!same) plan = await prepare(ev);
      }
      if (!plan.ok) { fail(ev, plan); return; }
      if (ev.late ? !priceBack(ev) : offTheOpen(ev)) { armLate(ev); return; }   // the page took a while (or had to change pair) and the price is past the open: wait for it
      if (acct().mode === 'confirm') {
        const until = (ev.target_t || nowS()) + C.lateLimit(acct(), ev);
        S.awaiting = { ev, plan, until };
        S.busyExec = false;
        logDecision(ev, plan.d, { note: 'waiting for you to press Take trade' });
        setStatus('ask', `${plan.d.side} ${ev.name || ev.symbol} is ready. Press Take trade.`);
        return;
      }
      let how = '';
      if (ev.early) how = `${Math.max(0, ev.target_t - window.TZB_BOOK.clockNow(ev.symbol)).toFixed(1)} s before the signal candle closed`;
      else if (ev.late) how = `late, at the open price or better, ${Math.round(nowS() - ev.target_t)} s into the candle`;
      else if (acct().waitPrice && !ev.mtg) {
        how = await betterPrice(ev, plan);
        if (how === null) { logDecision(ev, plan.d, { note: 'not placed: the bot was stopped or paused while it waited for a better price' }); return; }
      }
      await fire(ev, plan, false, as ? [how, 'without waiting for the last result'].filter(Boolean).join(', ') : how);
      const next = as && S.ledger.find((t) => t.sig === ev.id);
      if (next) { Object.assign(as.trade, { followed: next.sig, assumed: as.result }); saveLedger(); if (as.trade.status !== 'open') followedResult(as.trade); }
    } catch (e) { fail(ev, { why: 'Unexpected error: ' + (e && e.message || e), step: 'error' }); }
    finally { S.busyExec = false; render(); }
  }

  /** "Marginal entry": the trade waits, at most `waitSec` seconds, for a price a tenth of the signal candle better than the open of the trade candle (lower for a CALL, higher for a
   *  PUT). When that does not come the trade is taken anyway: the position is not missed. Returns what happened (for the log), or null when the bot was stopped meanwhile. */
  async function betterPrice(ev, plan) {
    const a = acct(), book = window.TZB_BOOK, tf = ev.tf || 60, t0 = ev.target_t || nowS();
    const rows = book ? book.candles(ev.symbol, tf, 4) : [], sig = rows.find((r) => r.t === t0 - tf), trade = rows.find((r) => r.t === t0);
    if (!sig && !trade) return '';
    const up = plan.d.side === 'CALL', open = trade ? trade.o : sig.c, margin = sig ? (sig.h - sig.l) * 0.1 : 0, want = up ? open - margin : open + margin;
    const until = Math.min(nowS() + a.waitSec, t0 + a.maxLate - 1, (ev.expire_t || t0 + tf) - 5);
    setStatus('work', `${plan.d.side} ${ev.name || ev.symbol}: waiting up to ${Math.max(0, Math.round(until - nowS()))} s for a better price (${up ? 'at or below' : 'at or above'} ${+want.toFixed(5)})…`);
    while (nowS() < until) {
      if (!S.cfg.enabled || S.killed || S.cfg.tradesPaused) return null;
      const now = book.candles(ev.symbol, tf, 1)[0];
      if (now && now.t >= t0 && (up ? now.c <= want : now.c >= want)) return 'at a better price';
      await sleep(80);
    }
    return !S.cfg.enabled || S.killed || S.cfg.tradesPaused ? null : 'no better price came, taken as it was';
  }

  /** A trade on a fast chart ends just as the next candle opens, which is exactly when that candle's signal arrives, and Quotex's result comes seconds later. Waiting for it put
   *  the next trade well into its candle and lost the opening price. So the candle the last trade ran on is read here: when it says clearly how that trade ended (or the next
   *  trade would be the same either way), the new one is decided on that and placed at once, each set-up at its own open. The result is checked when it comes (followedResult).
   *  When the price is too near the entry to call, or a loss calls for its own move first, the result is waited for, as long as the entry is still in time.
   *  -> null, or { trade: the one ending, result: what it is taken to be, ledger: the books with that result in } */
  async function lastTradeDone(ev) {
    const ending = () => S.ledger.some((t) => t.account === S.cfg.account && t.status === 'open' && t.expireAt <= nowS() + 5 && t.expireAt > nowS() - 8);
    if (!ending() || !acct().strategies.includes(C.strategyKey(ev))) return null;
    const until = (ev.target_t || nowS()) + acct().maxLate - 1;
    let said = false;
    while (ending() && nowS() < until && S.cfg.enabled && !S.killed) {
      const view = callLast(ev);
      if (view) return view;
      if (!said) { said = true; setStatus('work', `${ev.direction} ${ev.name || ev.symbol}: waiting for the last trade's result…`); }
      await sleep(80);
    }
    return null;
  }
  function callLast(ev) {
    if (acct().mode !== 'auto' || S.busyExec || S.awaiting || S.pending || (S.shot && (S.shot.making || S.shot.firing))) return null;
    const open = S.ledger.filter((t) => t.account === S.cfg.account && t.status === 'open' && t.expireAt > nowS() - 8), e = open[0];
    if (open.length !== 1 || !e.confirmed || e.test || e.expireAt > nowS() + 5) return null;
    const read = readResult(e, ev.tf || 60);
    const views = (read ? [read] : ['win', 'loss']).map((result) => ({ trade: e, result,
      ledger: S.ledger.map((t) => (t === e ? { ...t, status: result, net: result === 'win' ? Math.round(t.stake * (t.payout || 0)) / 100 : -t.stake } : t)) }));
    if (views.some((v) => v.result === 'loss' && lossComesFirst(v))) return null;
    if (views.some((v) => v.result === 'win' && C.leavesOnWin(acct(), C.wonOn(v.ledger, S.cfg.account, v.trade)))) return null;      // (this win moves the bot to another chart)
    const snap = snapshot(), ds = views.map((v) => decideNow(ev, snap, false, v));
    return ds.every((d) => d.action === 'trade' && d.stake === ds[0].stake) ? views[0] : null;
  }
  /** How a trade that is ending stands on its own candle: 'win' / 'loss', or null when the price is too near the entry to say (nearer still counts with seconds left to run). */
  function readResult(e, tf) {
    const book = window.TZB_BOOK, rows = book && e.price > 0 && e.symbol === pageSymbol() ? book.candles(e.symbol, tf, 700) : [];
    if (!rows.length) return null;
    const end = Math.round(e.expireAt / tf) * tf, ran = rows.find((r) => r.t === end - tf), at = book.clockNow(e.symbol) || nowS();
    const closed = !!ran && e.expireAt <= end + 0.05 && book.now(e.symbol) >= end;       // a price of the next candle has arrived: this one is final
    const usual = rows.filter((r) => r.t < end - tf).slice(-20);
    if (!usual.length || (!closed && at - e.expireAt > 1.5)) return null;
    const margin = SHOT_SURE * (usual.reduce((s, r) => s + r.h - r.l, 0) / usual.length) * (1 + Math.max(0, e.expireAt - at));
    const ahead = (e.side === 'CALL' ? 1 : -1) * ((closed ? ran.c : rows[rows.length - 1].c) - e.price);
    return ahead > margin ? 'win' : ahead < -margin ? 'loss' : null;
  }
  /** Does a loss of this trade call for something of its own before any new signal: the recovery trade at once, or a move to another pair? */
  function lossComesFirst({ trade: e, ledger }) {
    const a = acct();
    if (a.recovery === 'off' || e.step === undefined) return false;
    if (C.leavesPair(a, lostFor(e, ledger))) return true;
    const last = S.ladderEv && String(S.ladderEv.sig) === String(e.sig) ? S.ladderEv.ev : null;
    return !!last && a.mtgWhen === 'next' && !(C.noLimit(a) && last.mtg) && C.ladderState(ledger, S.cfg.account, a, nowS(), S.ui.ladderFrom).step > 0;
  }

  /** pair -> fresh decision with the page's real payout -> stake -> time, each read back. Nothing is pressed here. */
  async function prepare(ev, as = null) {
    if (S.switching) await S.switching;                                          // a pair change under way finishes first
    const sel = await page.selectPair(ev.name || ev.symbol, { add: false });        // only a pair you have open: a tab you (or the bot) closed stays closed
    if (!sel.ok) return { ok: false, step: 'pair', why: sel.why };
    let d = decideNow(ev, snapshot(), false, as);
    if (d.action !== 'trade') return { ok: false, step: 'decision', why: d.why, d };
    let st = await page.setStake(d.stake);
    if (!st.ok && st.max) {                                                      // more than Quotex takes: decide again within that
      learnCeiling(st.max); d = decideNow(ev, snapshot(), false, as);
      if (d.action !== 'trade') return { ok: false, step: 'decision', why: d.why, d };
      st = await page.setStake(d.stake);
    }
    if (!st.ok) return { ok: false, step: 'stake', why: st.why };
    const tm = await setTime(ev, d);
    if (!tm.ok) return { ok: false, step: 'time', why: tm.why };
    return { ok: true, d, stake: d.stake, sec: tm.sec, clock: tm.clock, until: tm.until };
  }
  /** The time box: the clock time the trade ends (clock mode), else its length. */
  async function setTime(ev, d) {
    const a = acct(), how = C.expiryPlan(a, ev, page.timeMode(), d.expirySec, nowS());
    if (how.clock) {
      const r = await page.setClock(how.until, nowS());
      return r.ok ? { ok: true, clock: r.clock, until: how.until, sec: Math.max(1, Math.round(how.until - nowS())) } : r;
    }
    const r = await page.setSeconds(d.expirySec);
    return r.ok ? { ok: true, sec: r.sec || d.expirySec } : r;
  }

  function readiness(ev, plan) {
    const s = snapshot();
    if (s.account !== S.cfg.account) return `The page is on the ${(s.account || 'unknown').toUpperCase()} account, the bot is set to ${S.cfg.account.toUpperCase()}.`;
    if (!page.sameName(s.pair, ev.name || ev.symbol)) return `The chart shows ${s.pair || 'no pair'}, not ${ev.name}.`;
    if (s.stake === null || Math.abs(s.stake - plan.stake) > 0.005) return `The stake box shows ${s.stake}, expected ${plan.stake}.`;
    if (plan.clock) { if (page.timeText() !== plan.clock) return `The time box shows ${page.timeText()}, expected ${plan.clock}.`; }
    else if (s.seconds !== plan.sec) return `The time box shows ${s.seconds} s, expected ${plan.sec} s.`;
    return null;
  }

  // ------------------------------------------------------------------ voice
  /** Say it out loud: with Kokoro (open source, on this computer: background.js > tts.html) when it is chosen, else with one of the browser's voices (C.pickVoice: the one chosen
   *  in Settings, else the most human-sounding one). A browser voice marked "online" is made by Google or Microsoft, so the spoken words go to them. While Kokoro is not ready
   *  the browser's voice stands in. Chrome only lets a browser voice speak on a page you have clicked at least once since it loaded. */
  const voice = {
    /** The language spoken. Hindi needs a Hindi voice in the browser: without one (once the list is known) English is spoken, as an English voice cannot read Hindi. */
    lang() { if (S.cfg.voiceLang !== 'hi') return 'en'; const all = this.list(); return !all.length || C.rankVoices(all, 'hi').length ? 'hi' : 'en'; },
    kokoro() { return this.lang() === 'en' ? C.kokoroVoice(S.cfg.voiceName) : null; },                 // Kokoro, as built here, pronounces English only
    /** Ask the Kokoro voice: 'say' | 'load' | 'status'. Its answer (ready, or how far the download is) is kept for the line in Settings. */
    async ask(cmd, text) {
      const v = this.kokoro(); if (!v) return null;
      const r = (await send({ t: 'tts', cmd, voice: v, text })) || { ok: false, state: 'error', err: 'the extension did not answer: reload this page' };
      S.tts = { ...r, voice: v }; paintVoice();
      return r;
    },
    /** Load it ahead of the first trade when it is chosen; give its memory back when it is not. */
    warm() {
      if (this.kokoro() && S.cfg.voice !== 'off') { this.ask('load').catch(() => {}); return; }
      if (S.tts) { S.tts = null; send({ t: 'tts', cmd: 'close' }); }
    },
    list() { try { return (window.speechSynthesis && window.speechSynthesis.getVoices && window.speechSynthesis.getVoices()) || []; } catch (_) { return []; } },
    say(text, force) {
      if (!text || S.locked || (S.cfg.voice === 'off' && !force)) return false;
      if (this.kokoro()) { this.ask('say', text).then((r) => { if (!r || !r.ok) this.browserSay(text); }).catch(() => this.browserSay(text)); return true; }
      return this.browserSay(text);
    },
    browserSay(text) {
      if (!window.speechSynthesis) return false;
      try {
        const ss = window.speechSynthesis;
        if (ss.pending || ss.speaking) { if (ss.pending) ss.cancel(); }          // never a growing queue of old news
        const lang = this.lang(), v = C.pickVoice(this.list(), lang === 'hi' ? S.cfg.voiceNameHi : S.cfg.voiceName, lang);
        // an online voice goes silent part way through a long text, so it gets the sentences one at a time
        const parts = v && v.localService === false && text.length > 180 ? text.match(/[^.!?।]+(?:[.!?।]+(?!\s)[^.!?।]+)*[.!?।]*\s*/g) || [text] : [text];
        const speak = (words, chosen) => {
          const u = new window.SpeechSynthesisUtterance(words); u.lang = chosen ? chosen.lang : lang === 'hi' ? 'hi-IN' : 'en-US'; u.rate = 1; u.volume = 1;
          if (chosen) { u.voice = chosen; u.onerror = (e) => { if (!e || !['interrupted', 'canceled', 'not-allowed'].includes(e.error)) speak(words, null); }; }      // no connection: the computer's own voice says it
          ss.speak(u);
        };
        parts.forEach((p) => speak(p.trim(), v));
        return true;
      } catch (_) { return false; }
    },
    sayKind(kind, o) { if (kind === 'skip' && S.cfg.voice !== 'all') return; this.say(C.speech(kind, o, S.cfg.voiceLength, this.lang())); },
  };
  /** The line under the voice list, written into its own box so the panel is not rebuilt under your mouse while the model downloads. */
  function voiceLine() {
    const t = S.tts;
    if (S.cfg.voiceLang === 'hi') {
      return voice.lang() === 'hi' ? 'Hindi is spoken by your browser\'s Hindi voice (Kokoro here speaks English only). A voice marked "online" sends the words to its maker. The panel\'s text stays in English.'
        : '<b>No Hindi voice was found in this browser</b>, so English is spoken. Use Google Chrome, or add Hindi speech in Windows (Settings, Time and language, Speech).';
    }
    if (!voice.kokoro()) return 'A voice marked "online" sounds more human, and the words it speaks are sent to its maker (Google or Microsoft). Click anywhere on the Quotex page once after loading it, or Chrome stays silent.';
    const state = !t || t.voice !== voice.kokoro() ? 'starting…' : t.state === 'ready' ? 'ready' + (t.ms ? ` (last sentence made in ${(t.ms / 1000).toFixed(1)} s)` : '') : t.state === 'error' ? `not working: ${t.err}. Your browser's voice is used` : `getting ready${typeof t.percent === 'number' && t.percent < 100 ? ', downloading ' + t.percent + '%' : ''}. Your browser's voice is used until then`;
    return `Kokoro: <b>${esc(state)}</b>. It speaks on this computer, so the words are not sent anywhere. The first time it downloads 92 MB from Hugging Face.`;
  }
  let voiceHtml = '';
  function paintVoice() {
    const el = root && root.querySelector('[data-voiceline]'); if (!el) return;
    const h = voiceLine();
    if (h !== voiceHtml || !el.innerHTML) { voiceHtml = h; el.innerHTML = h; }
  }
  try { window.speechSynthesis.addEventListener('voiceschanged', () => { S.settingsDirty = true; render(); }); } catch (_) { /* the list is read again when Settings is drawn */ }

  async function fire(ev, plan, refresh, how) {
    if (refresh) {                                                   // after a confirm click: the clock moved, so re-decide and re-set the time
      const d = decideNow(ev, snapshot(), false);
      if (d.action !== 'trade') return fail(ev, { step: 'decision', why: d.why, d });
      plan.d = d; plan.stake = d.stake; plan.sec = d.expirySec;
      const a = await page.setStake(plan.stake);
      if (!a.ok && a.max) { learnCeiling(a.max); const again = await prepare(ev); if (!again.ok) return fail(ev, again); plan = again; }
      else {
        if (!a.ok) return fail(ev, { step: 'stake', why: a.why });
        const b = await setTime(ev, d); if (!b.ok) return fail(ev, { step: 'time', why: b.why });
        Object.assign(plan, { sec: b.sec, clock: b.clock, until: b.until });
      }
    }
    if (nowS() - (ev.target_t || nowS()) > C.lateLimit(acct(), ev)) return fail(ev, { step: 'late', why: `Too slow: more than ${Math.round(C.lateLimit(acct(), ev))} s passed since the entry moment.` });
    let bad = readiness(ev, plan);
    const shown = bad ? page.stakeNow() : null;
    if (shown !== null && shown < plan.stake) {                      // the box took the stake and lowered it a moment later: Quotex's ceiling?
      const max = await page.stakeCeiling(plan.stake, shown);
      if (max) { learnCeiling(max); const again = await prepare(ev); if (!again.ok) return fail(ev, again); plan = again; bad = readiness(ev, plan); }
    }
    if (bad) return fail(ev, { step: 'verify', why: bad });
    if (ev.early && !stillReady(ev)) return fail(ev, { step: 'decision', why: 'The signal candle turned before it closed: no trade.' });
    const side = plan.d.side, btn = page.button(side);
    if (!btn) return fail(ev, { step: 'button', why: `The ${side === 'CALL' ? 'Buy' : 'Sell'} button was not found.` });
    if (S.locked) return;                                                           // switched off while the page was being set
    if (S.cfg.tradesPaused) return fail(ev, { step: 'decision', why: 'You paused trades while it was being set up.' });
    autoCheck();
    if (S.autoStopped) return fail(ev, { step: 'decision', why: `Auto stop: ${S.autoStopped.why}` });
    if (S.cfg.account === 'live' && !S.liveOk) return fail(ev, { step: 'decision', why: LIVE_LOCKED });
    if (plan.clock) plan.sec = Math.max(1, Math.round(plan.until - nowS()));       // what is left of the candle at the press
    const entry = { id: 'p' + ev.id, ts: nowS(), account: S.cfg.account, symbol: ev.symbol, name: ev.name, side, stake: plan.stake, payout: plan.d.payout, status: 'open', net: null, sig: ev.id, strategy: ev.strategy, bal: snapshot(false).balance,
                    why: plan.d.explain.short + (plan.d.step ? ` · ${C.recoveryName(acct())} step ${plan.d.step}` : ''), expireAt: plan.until || nowS() + plan.sec, confirmed: false, price: priceNow(ev.symbol, ev.tf) };
    Object.assign(entry, { sec: Math.round(entry.expireAt - entry.ts), trend: ev.trend, setup: ev.setup });                          // (for the Bot page's analytics)
    if (acct().recovery !== 'off') { Object.assign(entry, { step: plan.d.step, owed: plan.d.owed, base: plan.d.base, noLimit: C.noLimit(acct()) }); S.ladderEv = { sig: ev.id, ev }; }
    S.ledger.push(entry); saveLedger();
    S.pending = { entry, at: Date.now() };
    closeOldConfirm();
    page.press(btn);
    answerConfirm(entry, plan).catch(() => {});
    placedToast(side, plan.stake, plan.sec, S.cfg.account);
    const after = ev.target_t && !ev.early ? Math.max(0, nowS() - ev.target_t) : null;          // how long after the trade candle opened: the figure to watch for late entries
    logDecision(ev, plan.d, { note: `pressed ${side === 'CALL' ? 'Buy' : 'Sell'} at ${plan.stake}${after === null || after > 120 ? '' : `, ${after.toFixed(1)} s after the candle opened`}${how ? ', ' + how : ''}${plan.clock ? `, ends at ${plan.clock}` : ''}` });
    voice.sayKind('trade', { side, name: ev.name || ev.symbol, strategy: ev.strategy, explain: plan.d.explain, stake: plan.stake, sec: plan.sec, step: plan.d.step });
    setStatus('work', `${side} ${ev.name} placed: waiting for the broker to confirm…`);
    setTimeout(() => {
      if (S.pending && S.pending.entry === entry && !entry.confirmed) {
        entry.status = 'unconfirmed'; S.pending = null; saveLedger();
        kill(`The broker did not confirm the ${side} on ${ev.name} within 8 s. Check Quotex's Trades list before resuming.`);
      }
    }, 8000);
  }

  /** A confirmation box left on the page belongs to an earlier press: it is turned down before the next one, never answered Yes. */
  function closeOldConfirm() { const old = page.tradeConfirm(); if (old) page.press(old.no); }
  /** Quotex can ask "Do you confirm this trade?" after Buy / Sell (on by default on some accounts), and the trade waits for Yes. Yes is pressed only for the trade the bot has
   *  just pressed for: the same pair, side, stake and time. Anything else is turned down and the bot says what differed. */
  async function answerConfirm(entry, plan) {
    const until = Date.now() + 3000;
    while (Date.now() < until && S.pending && S.pending.entry === entry && !entry.confirmed) {
      await sleep(30);                                   // (first: whoever pressed has to finish saying so)
      const box = page.tradeConfirm();
      if (box) {
        const differs = !page.sameName(box.asset, entry.name) ? `pair ${box.asset}` : box.side !== entry.side ? 'side' : !(Math.abs(box.amount - entry.stake) < 0.005) ? `stake ${box.amount}`
          : !sameTime(box, plan) ? `time ${plan.clock ? box.time : box.seconds + ' s'}` : null;
        if (!differs) { page.press(box.yes); return; }
        page.press(box.no);
        S.pending = null; S.ledger.splice(S.ledger.indexOf(entry), 1); saveLedger();
        setStatus('bad', `Not placed: Quotex asked to confirm a different trade (${differs}), so the bot pressed "No, go back".`); render(true);
        return;
      }
    }
  }

  /** The time on Quotex's confirm box against what was set: in clock mode it may be said as the clock time or as what is left of it. */
  const sameTime = (box, plan) => (!plan.clock ? box.seconds === plan.sec : box.time === plan.clock || (String(box.time).split(':').length === 3 && Math.abs(box.seconds - (plan.until - nowS())) <= 5));
  /** A trade that could not be placed. Three in a row mean the page is not what the bot expects, and it stops. A pair that cannot be put on the chart is only that pair's
   *  trouble: its signal is skipped, the bot goes on. */
  function fail(ev, p) {
    if (p.step !== 'pair') S.failures = (S.failures || 0) + 1;
    logDecision(ev, { action: 'skip', code: 'failed-' + (p.step || 'x'), why: p.why, explain: p.d && p.d.explain }, { note: 'not placed' });
    S.busyExec = false; S.awaiting = null;
    if (p.step === 'decision') { S.failures = 0; setStatus('skip', `Not placed: ${p.why}`); }
    else if (p.step === 'pair') {                                       // the pair has no tab: told once, then only logged
      const again = toldBefore(ev, 'no-tab');
      S.current = again ? null : { ev, d: { action: 'skip', code: 'failed-pair', why: p.why, explain: p.d && p.d.explain }, at: nowS() };
      setStatus(again ? 'idle' : 'skip', again ? 'Waiting for a signal…' : `Skipped ${ev.name || ev.symbol}: ${p.why}`);
    }
    else if (S.failures >= 3) kill(`3 failed attempts in a row (${p.why}). The page may have changed; run the Page check.`);
    else setStatus('bad', `Not placed (${p.step}): ${p.why}`);
    return false;
  }

  /** "Test the buttons": taps Buy or Sell once, on the DEMO account only, so you can see that the bot really presses them and that Quotex takes the trade. It goes through the same page
   *  steps as a real signal (stake box, time box, button, broker confirmation, result) but does not use a strategy and cannot be started by the server: only your own click on the panel. */
  async function testTap(side) {
    const a = S.cfg.demo, s = snapshot(), label = side === 'CALL' ? 'Buy' : 'Sell', bad = (t) => { setStatus('bad', 'Test tap: ' + t); render(true); return false; };
    if (S.locked) return bad('the bot is not available to this account.');
    if (S.busyExec || S.pending) return bad('another order is being placed right now.');
    if (S.ledger.some((t) => t.status === 'open' && t.expireAt > nowS() - 5)) return bad('a trade is still open. Wait until it has finished.');
    if (s.account !== 'demo') return bad('this works on the DEMO account only, and this page is on ' + (s.account ? s.account.toUpperCase() : 'an unknown account') + '.');
    if (!s.pair) return bad('no pair was found on the page.');
    const clock = a.timeMode === 'clock' || (a.timeMode === 'auto' && page.timeMode() === 'clock'), until = clock ? Math.ceil((nowS() + 30) / 60) * 60 : 0;
    const sec = clock ? Math.round(until - nowS()) : 15, stake = Math.max(1, Math.floor(Math.min(a.stake, a.maxStake, s.balance || 1e9) + 1e-6));
    if (!window.confirm(`Test tap: place ONE real trade on the DEMO account?\n\n${label.toUpperCase()} on ${s.pair}, stake ${C.money(stake)}, ${clock ? 'ending on the next full minute' : sec + ' seconds'}.\nIt uses demo money only.`)) return false;
    S.busyExec = true; setStatus('work', `Test tap: preparing ${label} on ${s.pair}…`); render(true);
    try {
      const st = await page.setStake(stake); if (!st.ok) return bad('could not set the stake: ' + st.why);
      const tm = clock ? await page.setClock(until, nowS()) : await page.setSeconds(sec); if (!tm.ok) return bad('could not set the time: ' + tm.why);
      const n = snapshot();
      if (n.account !== 'demo') return bad('the page is no longer on the DEMO account.');
      if (n.stake === null || Math.abs(n.stake - stake) > 0.005) return bad(`the stake box shows ${n.stake}, expected ${stake}.`);
      const btn = page.button(side); if (!btn) return bad(`the ${label} button was not found on the page.`);
      const symbol = symbolFor(s.pair);
      const entry = { id: 'p-test-' + Math.round(nowS()), ts: nowS(), account: 'demo', symbol, name: s.pair, side, stake, payout: n.payout || null, status: 'open', net: null, sig: 'test-' + Math.round(nowS()), strategy: 'Manual button test', bal: s.balance,
                      why: 'You pressed "Test the buttons".', expireAt: until || nowS() + (tm.sec || sec), confirmed: false, test: true };
      S.ledger.push(entry); saveLedger(); S.pending = { entry, at: Date.now() };
      closeOldConfirm();
      page.press(btn);
      answerConfirm(entry, { sec: tm.sec || sec, clock: tm.clock, until }).catch(() => {});
      placedToast(side, stake, tm.sec || sec, 'demo');
      setStatus('work', `Test tap: pressed ${label} on ${s.pair}. Waiting for Quotex to confirm…`);
      setTimeout(() => {
        if (S.pending && S.pending.entry === entry && !entry.confirmed) {
          entry.status = 'unconfirmed'; S.pending = null; saveLedger();
          setStatus('bad', `Test tap: ${label} was pressed but Quotex showed no new trade within 8 s. Look at Quotex's Trades list; the button press may not have registered.`); render(true);
        }
      }, 8000);
      return true;
    } catch (e) { return bad(String(e && e.message || e)); }
    finally { S.busyExec = false; render(true); }
  }

  // ------------------------------------------------------------------ orders seen on the page
  function onHook(m) {
    if (m.kind === 'account') { const v = m.d && m.d.isDemo; if (v === 0 || v === 1) { S.wsAccount = v ? 'demo' : 'live'; snapMemo = null; render(); } return; }
    if (m.kind === 'balance' && m.d && typeof m.d === 'object') {
      const d = m.d;
      if (typeof d.liveBalance === 'number') S.bal.live = d.liveBalance;
      if (typeof d.demoBalance === 'number') S.bal.demo = d.demoBalance;
      if (typeof d.balance === 'number' && d.isDemo !== undefined) S.bal[d.isDemo ? 'demo' : 'live'] = d.balance;
      return;
    }
    if (m.kind !== 'order' || m.dir !== 'in') return;
    for (const o of C.parseOrders(m.n, m.d)) {
      if (!o.closed) {
        const p = S.pending;
        if (p && !p.entry.confirmed && o.asset === p.entry.symbol && o.amount !== null && Math.abs(o.amount - p.entry.stake) < 0.005 && (!o.side || o.side === p.entry.side) && Date.now() - p.at < 20000) {
          p.entry.confirmed = true; p.entry.id = o.id; S.pending = null; S.failures = 0;
          if (o.price > 0) p.entry.price = o.price;                              // Quotex's own entry price, better than what this tab saw at the press
          if (o.demo !== null && o.demo !== (p.entry.account === 'demo')) { saveLedger(); kill(`A trade opened on the ${o.demo ? 'DEMO' : 'REAL'} account while the bot was set to ${p.entry.account.toUpperCase()}. Stopped.`); return; }
          saveLedger();
          setStatus('open', `Trade open: ${p.entry.side} ${p.entry.name}, ${C.money(p.entry.stake)}`);
        }
      } else {
        const e = S.ledger.find((t) => String(t.id) === o.id && (t.status === 'open' || t.status === 'unknown'));
        if (e && o.status !== 'open') {
          e.status = o.status; e.net = o.net; e.closedAt = nowS(); saveLedger();
          S.result = { ...e, until: Date.now() + 12000 };
          fx(o.status === 'win' ? 'win' : o.status === 'loss' ? 'bad' : '');
          toast(o.status === 'win' ? 'up' : o.status === 'loss' ? 'loss' : 'draw', o.status === 'win' ? 'Win ' + (o.net >= 0 ? '+' : '') + C.money(o.net || 0) : o.status === 'loss' ? 'Loss ' + C.money(o.net || 0) : 'Draw: stake returned', e.name || '', 4200);
          voice.sayKind('result', { status: o.status, net: o.net, name: e.name, today: todayNow().net });
          setStatus(o.status === 'win' ? 'win' : o.status === 'loss' ? 'bad' : 'idle', `${o.status.toUpperCase()} ${o.net >= 0 ? '+' : ''}${C.money(o.net || 0)} on ${e.name}`);
          autoCheck();                                                        // before anything follows this result
          afterSettle(e).catch(() => {});
        }
      }
    }
  }
  window.addEventListener('message', (e) => { if (e.source === window && e.data && e.data.__tzb === 1) { try { onHook(e.data); } catch (_) { /* ignore */ } } });

  // ------------------------------------------------------------------ your strategy on this tab's own chart
  /** The server's signal stream comes from candles the server built itself; these are the candles on screen (book.js). So the strategy you picked is also judged on them each time
   *  one closes: what the preview marks is what the bot acts on. For the pair and timeframe on screen that answer replaces the stream's. */
  async function judgeChart() {
    const key = acct().strategies[0], book = window.TZB_BOOK;
    const asked = !!(S.hunt && S.hunt.manual);                              // (a scan you asked for reads the charts with the bot stopped too)
    if (((!S.cfg.enabled || S.killed) && !asked) || !book || !/^\d+$/.test(key || '') || S.judging || Date.now() < (S.judgeRetry || 0)) return;
    const symbol = pageSymbol(), tf = chartNow();
    if (!symbol || !tf) return;
    const now = book.now(symbol), rows = book.candles(symbol, tf, 700).filter((c) => c.t + tf <= now), last = rows[rows.length - 1];
    if (!last || !last.ok) return;
    const have = C.unbroken(rows, tf), stamp = `${symbol}|${tf}|${key}|${last.t}${have < C.ENOUGH ? '|short' : ''}`, late = nowS() - (last.t + tf) > C.lateLimit(acct(), { tf, late: true }), visit = S.hunt && S.hunt.name ? S.hunt : null;
    if (stamp === S.judgedStamp || (late && !visit)) return;               // (an old candle could not be traded: it is only asked about to rank a tab the scan is looking at)
    if (visit && book.heard(symbol) * 1000 < visit.since - 1500) return;   // (wait for this tab's own prices: what the book holds from the last visit is stale)
    if (visit && have < C.ENOUGH && Date.now() - visit.since < CHART_WAIT) return;      // (and a moment for its older candles, from Quotex or from the chart itself)
    S.judging = true;
    const onScreen = page.pair().name;
    try {
      const res = await send({ t: 'chart', symbol, tf, strategy: +key, candles: rows.slice(-650).map((c) => [c.t, c.o, c.h, c.l, c.c]) });
      const j = res && res.ok ? res.judged : null;
      if (!j) {
        S.judge = { ok: false, why: !res ? 'the extension did not answer' : res.ok ? 'your Tradzen server cannot check your chart yet - deploy the latest version' : res.why || res.err || 'no answer' };
        S.judgeRetry = Date.now() + 700; return;
      }
      S.judgedStamp = stamp;
      if (!j.supported) { S.judge = { ok: false, why: 'this strategy or timeframe cannot be checked on the chart: only the server\'s own signals are used' }; return; }
      S.judge = { ok: true, key: `${symbol}|${tf}|${key}`, at: Date.now(), have, t: last.t + tf, tf, symbol, dir: j.dir, near: !!j.near, trend: j.trend, pullback: j.pullback, momentum: j.momentum, oneway: j.oneway || 0, range: j.range || null, watch: Array.isArray(j.watch) ? j.watch : null, wick: j.wick };
      S.noTrend = j.trend === null ? key : '';
      if (Array.isArray(j.wicks) && window.TZB_IND) window.TZB_IND.setCalls(tf, j.wicks);       // the CALL / PUT words of the Wick Ratio drawing
      if (onScreen && page.pair().name === onScreen && pageSymbol() === symbol) {          // (still the chart that was asked about)
        const tab = page.tabs().find((t) => page.sameName(t.name, onScreen));
        noteRead(onScreen, S.judge, rows.slice(-40), tf, tab && tab.payout);
      }
      if (j.signal && !late && S.cfg.enabled && !S.killed) await handleSignal(j.signal);
    } finally { S.judging = false; render(); }
  }
  /** A crash in the check above must be seen, not swallowed: without the check nothing is read or traded. */
  function judgeFailed(e) {
    const why = `the bot hit an error (${String((e && e.message) || e).slice(0, 100)})`;
    if (!S.judge || S.judge.why !== why) console.error('Tradzen Bot: checking the chart failed', e);
    S.judge = { ok: false, why }; S.judgeRetry = Date.now() + 700;
    setStatus('skip', `The chart could not be checked: ${why}.`);
    render();
  }

  // ------------------------------------------------------------------ the candle meter's own look at the chart
  /** What is known about the candle running on this chart: the bot's own judgement, else the meter's look. The one with the newest candle wins, then the one with zones. */
  function meterRead(symbol, tf, key) {
    const k = `${symbol}|${tf}|${key}`, mine = (x) => x && x.key === k, a = mine(S.judge) ? S.judge : null, b = mine(S.look) ? S.look : null;
    if (!a || !b) return a || b;
    if ((a.t || 0) !== (b.t || 0)) return (a.t || 0) > (b.t || 0) ? a : b;
    return a.watch ? a : b;
  }
  /** The meter is there for whatever strategy is picked, running or not. The bot judges only while it runs and only candles it could still trade, so for everything else the
   *  server is asked for the meter alone. Nothing answered here is ever traded. Zones: once a candle. Other strategies: every 2 s, as the running candle changes their answer. */
  async function lookChart() {
    const key = acct().strategies[0], book = window.TZB_BOOK;
    if (!book || !root || S.ui.min || S.ui.tab !== 'bot' || S.locked || S.looking || S.judging || document.hidden || !/^\d+$/.test(key || '') || Date.now() < (S.lookAfter || 0)) return;
    const symbol = pageSymbol(), tf = chartNow();
    if (!symbol || !tf) return;
    const now = book.now(symbol), rows = book.candles(symbol, tf, 700), closed = rows.filter((c) => c.t + tf <= now), last = closed[closed.length - 1];
    if (!last || !last.ok) return;
    const t = last.t + tf, have = meterRead(symbol, tf, key), running = rows.find((r) => r.t === t);
    if (!running || (have && have.t === t && have.watch)) return;
    if (S.cfg.enabled && !S.killed && now - t < 2) return;                       // (the candle has just closed: the bot's own question is on its way)
    const k = `${symbol}|${tf}|${key}`;
    S.looking = true; S.lookAfter = Date.now() + 2000;
    try {
      const res = await send({ t: 'chart', symbol, tf, strategy: +key, look: true, candles: [...closed.slice(-649), running].map((c) => [c.t, c.o, c.h, c.l, c.c]) });
      const j = res && res.ok && res.look ? res.judged : null;
      if (j && j.supported) S.look = { ok: true, key: k, symbol, tf, t, dir: j.dir, trend: j.trend, range: j.range || null, watch: Array.isArray(j.watch) ? j.watch : null, wick: j.wick, meter: j.meter || null };
      else {
        const why = j ? 'this strategy or timeframe cannot be checked on the chart' : !res ? 'the extension did not answer' : res.ok ? 'your Tradzen server does not have the candle meter yet - deploy the latest version' : res.why || res.err || 'no answer';
        S.look = { ok: false, key: k, symbol, tf, t, why }; S.lookAfter = Date.now() + 10000;
      }
    } finally { S.looking = false; }
  }

  // ------------------------------------------------------------------ late entry at the open price
  /** "Late entry at the open price". A signal whose candle is already running (the bot has just come to this chart, or the last result was slow) is not chased: unless the price
   *  is still at the candle's open or on the good side of it, it waits for the price to come back there, and is placed then. It never comes back in time: no trade. */
  const runningCandle = (ev) => (window.TZB_BOOK ? window.TZB_BOOK.candles(ev.symbol, ev.tf || 60, 2).find((r) => r.t === ev.target_t) : null);
  const priceBack = (ev) => C.atOpen(ev.direction, runningCandle(ev));
  const offTheOpen = (ev) => !!runningCandle(ev) && C.missedOpen(acct(), ev, nowS()) && !priceBack(ev);      // (no price for that candle: nothing to hold it against)
  const lateUntil = (ev) => ev.target_t + C.lateLimit(acct(), { ...ev, late: true });
  /** Must this signal wait for the open price? It does when it would be bought past the open at a worse price, or when waiting can put `d`, the answer for it, right. */
  function waitForOpen(ev, d, snap) {
    const a = acct(), tf = ev.tf || 60;
    if (ev.late || ev.mtg || ev.early || !a.lateEntry || tf < 60 || !ev.target_t || ev.symbol !== pageSymbol()) return false;
    if (nowS() >= lateUntil(ev) || !runningCandle(ev)) return false;
    const ending = S.ledger.some((t) => t.account === S.cfg.account && t.status === 'open' && t.expireAt <= nowS() + 5);
    if (!((d.action === 'trade' && offTheOpen(ev)) || d.code === 'late' || (d.code === 'busy' && ending))) return false;
    const then = decideNow({ ...ev, late: true }, snap, false);
    if (then.action !== 'trade' && then.code !== 'busy') return false;           // some other rule says no: that is the reason to log
    armLate(ev);
    return true;
  }
  function armLate(ev) {
    S.lateWait = { ev: { ...ev, late: true }, until: lateUntil(ev) };
    const c = runningCandle(ev);
    setStatus('work', `${ev.direction} ${ev.name || ev.symbol}: waiting for the price to come back to the open${c ? ' (' + price(c.o) + ')' : ''}…`);
  }
  async function lateEntry() {
    const w = S.lateWait;
    if (!w) return;
    const ev = w.ev, drop = (code, why) => { S.lateWait = null; logDecision(ev, { action: 'skip', code, why }); setStatus('skip', `Skipped ${ev.name || ev.symbol}: ${why}`); render(); };
    if (!S.cfg.enabled || S.killed || S.cfg.tradesPaused || !acct().lateEntry) { S.lateWait = null; return; }
    if (ev.symbol !== pageSymbol()) return drop('moved', 'The chart moved to another pair while it waited for the open price.');
    if (nowS() > w.until) return drop('no-open', `The price did not come back to the candle's open within ${Math.round(w.until - ev.target_t)} s, so no trade.`);
    if (S.busyExec || S.awaiting || S.pending || S.switching || !priceBack(ev)) return;
    const d = decideNow(ev, snapshot(), false);
    if (d.action !== 'trade') return d.code === 'busy' ? undefined : drop(d.code, d.why);
    S.lateWait = null;
    await handleSignal(ev);
  }

  // ------------------------------------------------------------------ entering before the close
  /** "Enter before the close": waiting for the signal candle to close, asking the server and then setting the page costs a second or two of the trade candle. With this on, the
   *  running candle is looked at while it still runs: when it meets the rule (worked out here, as the meter does), the server is asked what it would say if the candle closed as it
   *  stands, and `earlySec` before the close the trade is placed. The candle can still turn in that last moment: that is the price of being in at the open. */
  const EARLY_ASK = 2;                      // seconds before the press in which the server is asked: time for its answer
  async function earlyEntry() {
    const a = acct(), j = S.judge, book = window.TZB_BOOK, key = a.strategies[0], e = S.early;
    if (!a.earlyEntry || !S.cfg.enabled || S.killed || S.cfg.tradesPaused || e.busy || !j || !j.ok || !j.watch || !book || j.symbol !== pageSymbol() || j.tf !== chartNow()) return;
    const now = book.clockNow(j.symbol), end = j.t + j.tf, stamp = `${j.symbol}|${j.tf}|${key}|${j.t}`;
    if (!now || end - now <= 0.1 || end - now > a.earlySec + EARLY_ASK || e.done === stamp) return;
    const rows = book.candles(j.symbol, j.tf, 650), live = rows[rows.length - 1];
    if (!live || live.t !== j.t) return;
    const wick = C.wickRead(live, j.wick), s = wick.ready ? { stage: 'ready', dir: wick.dir } : C.setupState(j.watch, live);          // a long wick has the last word
    if (s.stage !== 'ready') return;
    e.busy = true;
    try {
      if (!(e.ask && e.ask.stamp === stamp && e.ask.dir === s.dir && e.ask.ev)) {
        if (e.ask && e.ask.stamp === stamp && Date.now() - e.ask.at < 600) return;
        const ask = e.ask = { stamp, dir: s.dir, at: Date.now(), ev: null };
        const res = await send({ t: 'chart', symbol: j.symbol, tf: j.tf, strategy: +key, candles: rows.map((c) => [c.t, c.o, c.h, c.l, c.c]) });
        const sig = res && res.ok && res.judged ? res.judged.signal : null;
        if (!sig || sig.direction !== s.dir || sig.target_t !== end) return;       // the server would not signal it (a data gap, too little history ...)
        ask.ev = sig;
      }
      const at = book.clockNow(j.symbol);
      if (!at || end - at > a.earlySec + 0.3) return;                              // not yet
      e.done = stamp;
      await handleSignal({ ...e.ask.ev, early: true, watch: j.watch, wick: j.wick });
    } finally { e.busy = false; }
  }
  /** Does the signal candle still meet the rule, as it stands now (or as it closed)? */
  function stillReady(ev) {
    const c = window.TZB_BOOK.candles(ev.symbol, ev.tf, 4).find((r) => r.t === ev.target_t - ev.tf);
    if (!c) return false;
    const wick = C.wickRead(c, ev.wick), s = wick.ready ? { stage: 'ready', dir: wick.dir } : C.setupState(ev.watch, c);
    return s.stage === 'ready' && s.dir === ev.direction;
  }
  const chartCovers = (ev) => !!(S.judge && S.judge.ok && S.judge.key === `${ev.symbol}|${ev.tf}|${C.strategyKey(ev)}` && Date.now() - S.judge.at < (ev.tf * 2 + 10) * 1000);
  const judgeText = () => {
    const j = S.judge;
    if (!S.cfg.enabled || !j) return '';
    if (!j.ok) return `<div class="tone-ask">Your chart: ${esc(j.why)}</div>`;
    return `<div>Your chart, last candle checked ${agoSpan(j.t)}: <b>${j.dir === 'CALL' || j.dir === 'PUT' ? j.dir + ' signal' : 'no setup'}</b></div>${j.oneway ? `<div class="tone-ask">Price is running hard ${j.oneway > 0 ? 'up' : 'down'}: no ${j.oneway > 0 ? 'PUT' : 'CALL'} until it eases.</div>` : ''}${switchText()}`;
  };
  const switchText = () => {
    const a = acct(), sc = S.scan, h = S.hunt;
    const idle = a.autoSwitch || movedAway();
    if (!(idle || trendRule())) return '';
    if (h && h.check) return `<div class="mut">Checking ${esc(h.name || '')}…</div>`;
    if (h) return `<div class="mut">Scanning your tabs: ${h.total - h.queue.length} of ${h.total}${h.name ? ' (' + esc(h.name) + ')' : ''}…</div>`;
    if (!sc && !S.shortlist) return '';
    if (sc && sc.alone) return '<div class="tone-ask">Pair switching: open more pair tabs on Quotex (with a payout of your lowest or more).</div>';
    const best = (S.shortlist || []).map((r) => `${esc(r.name)} <b>${r.score}</b>${r.trend > 0 ? ' ▲' : r.trend < 0 ? ' ▼' : ''}`).join(' · ');
    return (idle && sc ? `<div class="mut">Pair switching: ${sc.waiting ? 'a setup has started here, so it stays a little longer' : `${sc.quiet} of ${a.switchAfter} candles without a setup`}.</div>` : '')
      + (best ? `<div class="mut">Best tabs at the last scan: ${best}</div>` : '');
  };

  // ------------------------------------------------------------------ a lost run leaves its pair
  /** A run that left its pair and is still waiting to be won back: the other pairs are gone through until one gives a signal, as with "switch pair if no setup". */
  /** How many losses count towards leaving the chart of trade `e`: those on that chart ("count on each chart"), else all of the run's. */
  const lostFor = (e, trades = S.ledger) => (acct().mtgSwitchEach ? C.lostOn(trades, S.cfg.account, e) : e.step + 1);
  const movedAway = () => {
    const a = acct(), lad = ladderNow();
    if (!lad.step) return false;
    if (!a.mtgSwitchEach) return C.leavesPair(a, lad.step);
    const last = [...S.ledger].reverse().find((t) => t.account === S.cfg.account && !t.test && t.step !== undefined && ['win', 'loss', 'draw'].includes(t.status));
    return !!last && C.leavesPair(a, lostFor(last));
  };
  /** "Change pair on a loss": the chart goes to the next open pair tab at once. The next recovery step waits there for a signal; nothing is repeated on the pair that lost. */
  async function leavePair(e, lad, on = 'Lost') {
    const a = acct(), from = e.name || e.symbol, owed = lad.step ? ` ${C.money(lad.owed)} to win back:` : '';
    const bad = S.badTabs || (S.badTabs = {});
    if (S.held) { S.left = null; setStatus('idle', `${on} on ${from}.${owed} the chart is held, so the bot stays where it is.`); return; }
    const others = () => C.switchCandidates(a, page.tabs(), snapshot(false).pair).filter((t) => !page.sameName(t.name, from) && !(Date.now() - bad[t.name] < 600000));
    if (S.switching) await S.switching;
    if (await moveDownList(from, `${on} on ${from}.${owed}`)) return;           // (no new scan: the next chart comes from the list)
    const list = others();
    for (const next of list) {
      if (S.ledger.some((t) => t.status === 'open' && t.expireAt > nowS() - 5) || S.busyExec || S.awaiting || S.pending) return;
      setStatus('idle', `${on} on ${from}.${owed} moving to ${next.name} and waiting for a signal.`);
      S.switching = page.selectPair(next.name);
      let r;
      try { r = await S.switching; } finally { S.switching = null; S.scan = null; snapshot(); render(true); }
      if (r.ok) {
        if ((a.autoSwitch || trendRule()) && list.length > 1) { S.judgedStamp = ''; scanBegins(); S.hunt = { queue: list.filter((t) => t !== next && !(Date.now() - bad[t.name] < 600000)), total: list.length, results: [], name: next.name, tab: next, since: Date.now(), sinceS: nowS() }; }
        return;
      }
      bad[next.name] = Date.now();
    }
    S.left = null;                                                               // nowhere to go: the next signal is taken where it comes
    setStatus('skip', `${on} on ${from}.${owed} no other pair tab to move to, so the bot waits for a new signal. Open more pair tabs on Quotex.`);
  }

  // ------------------------------------------------------------------ nothing to trade here: look at another pair
  const keyOf = (name) => String(name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  /** What was last read on a pair's chart, for the Pairs tab and the trend tag. */
  function noteRead(name, judge, rows, tf, payout) {
    const read = { name, payout: payout || 0, ...C.pairRead(judge, rows) };
    if (name && judge && (judge.trend === 1 || judge.trend === -1 || judge.trend === 0 || judge.range || (judge.ok && judge.trend === null))) {
      (S.reads || (S.reads = {}))[keyOf(name)] = { ...read, tf, at: nowS(), by: acct().strategies[0] };
      if (S.unread) delete S.unread[keyOf(name)];
      keepReads();
    }
    return read;
  }
  const KEEP_READS = 6 * 3600;                // seconds a reading stays on the Pairs tab after it was made (its age is shown; the bot picks only from fresh ones)
  let keeping = null;
  /** The readings are kept in the browser, so a refresh or a restart does not empty the list. Written once for a burst of them. */
  function keepReads() {
    if (keeping) return;
    keeping = setTimeout(() => { keeping = null; store.set({ pairReads: { reads: S.reads, scannedAt: S.scannedAt, scanFrom: S.scanFrom, taken: S.taken } }); }, 500);
  }
  function takeReads(kept) {
    if (!kept || typeof kept !== 'object' || !kept.reads) return;
    S.reads = Object.fromEntries(Object.entries(kept.reads).filter(([, r]) => r && r.name && r.at > nowS() - KEEP_READS));
    S.scannedAt = +kept.scannedAt || 0; S.scanFrom = +kept.scanFrom || 0; S.taken = kept.taken || {};
  }
  const readOf = (name) => { const r = (S.reads || {})[keyOf(name)]; return r && r.tf === chartNow() && r.by === acct().strategies[0] ? r : null; };     // (another strategy's reading says nothing)
  const unreadOf = (name) => { const r = (S.unread || {})[keyOf(name)]; return r && r.tf === chartNow() ? r : null; };
  /** The strategy in use reads no trend (Trap Trading, say), learnt from its first answer. */
  const noTrendStrategy = () => !!(S.noTrend && S.noTrend === acct().strategies[0]) || !!(S.judge && S.judge.ok && S.judge.trend === null);
  // ------------------------------------------------------------------ stopping a scan, and going on with it
  /** Ends the scan under way but remembers what is left of it, for "Continue scan". */
  function setAside() {
    const h = S.hunt;
    S.hunt = null;
    if (!h || h.check) return;
    let queue = h.queue.concat(h.again || []);
    if (h.name && h.tab) {                                            // the tab being looked at: done if it has been read, else still to do
      const r = readOf(h.name);
      if (r && r.at >= h.sinceS) h.results.push(r); else queue = [h.tab, ...queue];
    }
    S.paused = queue.length ? { queue, results: h.results, total: h.total, by: acct().strategies[0], tf: chartNow(), from: S.scanFrom, at: nowS() } : null;
  }
  const pausedScan = () => { const p = S.paused; return p && p.tf === chartNow() && p.by === acct().strategies[0] && nowS() - p.at < listKeep(p.tf) ? p : null; };
  /** "Stop scan": the scan ends and the chart stays on the pair you were looking at, until you let it go or scan again. */
  async function stopScan() {
    if (!S.hunt || S.hunt.check) return;
    const on = snapshot(false).pair;
    setAside(); S.scan = null; S.held = { on };
    setStatus('idle', `Scan stopped. The chart stays on ${on}: the bot will not change it until you say so.`);
    render(true);
    if (!S.switching) return;
    try { await S.switching; } catch (e) { /* the switch that was under way failed: nothing to undo */ }
    if (S.switching || !S.held || page.sameName(snapshot().pair, on)) return;       // the next tab was already being opened: back to the one you stopped on
    S.switching = page.selectPair(on, { add: false });
    try { await S.switching; } finally { S.switching = null; S.judgedStamp = ''; snapshot(); render(true); }
  }
  /** "Continue scan": only the tabs the stopped scan had not looked at yet. */
  function scanMore() {
    const p = pausedScan(), tabs = page.tabs();
    if (S.locked || (S.hunt && !S.hunt.check)) return;
    if (!p) return scanNow();
    if (S.busyExec || S.awaiting || S.pending || S.ledger.some((t) => t.status === 'open' && t.expireAt > nowS() - 5)) return setStatus('idle', 'A trade is running: scan when it has finished.');
    const open = (name) => tabs.some((t) => page.sameName(t.name, name)), queue = p.queue.filter((t) => open(t.name)).map((t) => ({ ...t, again: false }));
    S.held = null; S.paused = null; S.scan = null;
    if (!queue.length) return scanNow();
    S.hunt = { queue, total: Math.max(p.total, queue.length), results: p.results.filter((r) => open(r.name)), name: null, since: 0, again: [], manual: true };
    S.scanFrom = p.from; S.scannedAt = nowS();
    setStatus('idle', `Continuing the scan: ${queue.length} tab${queue.length > 1 ? 's' : ''} left.`);
  }
  /** What holds the chart, with the way out of it; and the way to stop a scan under way. */
  const holdHtml = () => (S.hunt && !S.hunt.check ? '<button class="btn warn" data-a="scanstop" style="margin-bottom:6px" title="Ends the scan and keeps the chart where it is">■ Stop scan (stay on this chart)</button>'
    : S.held ? `<div class="banner warn">CHART HELD on ${esc(S.held.on || '')}: the bot will not change it.<button class="btn stop" style="margin-top:6px" data-a="release">Let the bot switch charts again</button></div>` : '');
  const trendTag = (r) => (!r ? '' : r.range ? '<span class="tr side">↔ Sideways</span>' : r.trend > 0 ? '<span class="tr up">▲ Uptrend</span>' : r.trend < 0 ? '<span class="tr dn">▼ Downtrend</span>' : r.short !== undefined ? `<span class="tr" title="Too few unbroken candles to tell the trend yet">Only ${r.short} candles</span>` : '<span class="tr">No clear trend</span>');
  // ------------------------------------------------------------------ the next chart comes from the scanned list, not from a new scan
  const LIST_KEEP = 600;                                      // seconds after a scan ends that its readings are picked from (15 candles if longer); then the tabs are read
  const listKeep = (tf) => Math.max(LIST_KEEP, 15 * tf);      // afresh. A chart is read again when it is gone to, so an old reading costs one look, not a trade
  const scanBegins = () => { S.scanFrom = S.scannedAt = nowS(); };
  /** The chart to go to from `from`: the top of the Pairs list (in the order chosen there) that has not had its turn since the last scan, then round again. With "Trending
   *  charts only" just the trending ones. null = the list has nothing to offer (never scanned, too old, nothing trending): the tabs have to be scanned. */
  function fromList(from) {
    const a = acct(), tf = chartNow(), now = nowS(), bad = S.badTabs || {}, taken = S.taken || (S.taken = {});
    if (!tf || !S.scannedAt || now - S.scannedAt > listKeep(tf)) return null;
    const list = C.switchCandidates(a, page.tabs(), from).filter((t) => !(Date.now() - bad[t.name] < 600000)).map((t) => {
      const r = readOf(t.name);
      return r && r.at >= S.scanFrom - 5 && (!trendRule() || r.trend) ? { ...r, name: t.name, payout: t.payout || r.payout } : null;
    }).filter(Boolean);
    const ranked = C.rankPairs(list, trendRule(), S.cfg.pairSort), turn = (r) => taken[keyOf(r.name)] || 0;
    return ranked.find((r) => !turn(r)) || ranked.reduce((first, r) => (turn(r) < turn(first) ? r : first), ranked[0]) || null;
  }
  /** Goes to the next chart on the list and has it read at once, so a chart that stopped trending since the scan is passed over. false = the list had nothing: scan. */
  async function moveDownList(from, why) {
    for (let next = fromList(from); next; next = fromList(from)) {
      if (S.busyExec || S.awaiting || S.pending || S.ledger.some((t) => t.status === 'open' && t.expireAt > nowS() - 5)) return true;       // (a trade: stay)
      setStatus('idle', `${why} moving to ${next.name}, next on your scanned list.`);
      S.taken[keyOf(from)] = S.taken[keyOf(from)] || 1;          // (the chart being left has had its turn)
      S.scan = null; S.hunt = null;
      S.switching = page.selectPair(next.name, { add: false });
      let r;
      try { r = await S.switching; } finally { S.switching = null; S.judgedStamp = ''; snapshot(); }
      if (r.ok) {
        S.taken[keyOf(next.name)] = Date.now();
        S.hunt = { check: true, queue: [], total: 0, results: [], name: next.name, since: Date.now() };
        render(true);
        return true;
      }
      (S.badTabs || (S.badTabs = {}))[next.name] = Date.now();
    }
    return false;
  }

  /** "Trending charts only" has nothing to go by for a strategy that reads no trend (Trap Trading, say): there it is left out of which chart is gone to. */
  const trendRule = () => acct().trendOnly && !noTrendStrategy();
  const NEAR_MAX = 2;                                         // the most extra candles spent on a pair where a set-up has started (never more than `switchAfter`)
  const LOOK_FOR = 4000;                                      // ms a tab is given to show its prices and be judged, while the tabs are scanned
  const CHART_WAIT = 2500;                                    // of those, ms spent waiting for enough candles before the chart is read with what there is
  /** When "switch pair" is on: after `switchAfter` candles with no setup on the pair on screen, EVERY other open pair tab is looked at, one after another, each ranked
   *  (core.pairRead), and the chart goes to the best one. A signal met on the way is taken at once. A pair where a set-up has started (core.setupStarted) is given a little
   *  longer. With "Trending charts only" on, the scan also runs as soon as the chart on screen goes sideways or its trend turns. Never while a trade is open or being placed. */
  async function scanPairs() {
    if (S.lateWait) return;
    const a = acct(), idle = a.autoSwitch || movedAway();
    if (S.held && !(S.hunt && S.hunt.manual)) { S.scan = null; S.hunt = null; return; }          // you stopped on this chart: only a scan you ask for moves it
    if (!(S.hunt && S.hunt.manual) && (!(idle || trendRule()) || !S.cfg.enabled || S.killed)) { S.scan = null; S.hunt = null; return; }      // (a scan you asked for runs whatever is switched off, the bot too)
    if (S.busyExec || S.awaiting || S.pending || S.ledger.some((t) => t.status === 'open' && t.expireAt > nowS() - 5)) { setAside(); return; }      // a trade: the scan ends where it is
    if (S.judging || S.switching) return;
    if (S.hunt) snapshot();                                    // (the scan must see the pair that is on screen now, not the one read a second ago)
    const symbol = pageSymbol(), tf = chartNow();
    if (!symbol || !tf) return;
    if (S.hunt) return huntStep(symbol, tf);
    if (trendRule() && await trendHunt(symbol, tf)) return;
    if (!S.scan || S.scan.symbol !== symbol || S.scan.tf !== tf) { S.scan = { symbol, tf, since: Date.now(), from: nowS(), quiet: 0, near: 0, last: null, alone: false }; return; }
    const sc = S.scan, j = S.judge;
    if (j && j.ok && j.key.startsWith(`${symbol}|${tf}|`) && j.t >= sc.from && j.t !== sc.last) {          // only candles that closed while on this pair
      sc.last = j.t;
      if (j.dir === 'CALL' || j.dir === 'PUT') { sc.quiet = 0; sc.near = 0; }
      else {
        sc.waiting = (j.watch ? C.setupStarted(j.watch) : !!j.near) && sc.near < Math.min(NEAR_MAX, a.switchAfter);
        if (sc.waiting) sc.near++; else sc.quiet++;
      }
    }
    const silent = sc.last === null && Date.now() - sc.since > (a.switchAfter + 4) * tf * 1000;          // this pair could not be checked at all (no candles for it)
    if (!idle || (sc.quiet < a.switchAfter && !silent)) return;
    const from = snapshot(false).pair;
    if (await moveDownList(from, silent ? `${from} cannot be checked:` : `No setup on ${from}:`)) return;
    if (!startHunt(from, silent ? `${from} cannot be checked` : `No setup on ${from}`)) { sc.alone = true; return; }
    return huntStep(symbol, tf);
  }

  /** Queues every other open pair tab to be looked at. `here` = what was read on the chart on screen, when it is to be ranked among them. */
  function startHunt(from, why, here = null) {
    const bad = S.badTabs || (S.badTabs = {});
    const queue = C.switchCandidates(acct(), page.tabs(), from).filter((t) => !(Date.now() - bad[t.name] < 600000));
    if (!queue.length) return false;
    setStatus('idle', `${why}: scanning your ${queue.length} other tab${queue.length > 1 ? 's' : ''}…`);
    S.hunt = { queue, total: queue.length, results: here ? [here] : [], name: null, since: 0, again: [] };
    S.scan = null; S.paused = null; scanBegins();
    return true;
  }

  /** "Trending charts only": a chart that has just gone sideways or turned its trend is not waited on: every tab is looked at for the strongest trend (this one too).
   *  Not again for `switchAfter` candles, so tabs that are all sideways are not flicked through every minute. */
  async function trendHunt(symbol, tf) {
    const j = S.judge, key = `${symbol}|${tf}`;
    if (!j || !j.ok || !j.key.startsWith(key + '|') || S.trendChecked === `${key}|${j.t}`) return false;
    S.trendChecked = `${key}|${j.t}`;
    const seen = S.trends || (S.trends = {}), broke = C.trendBroke(j, seen[key]);
    if (!j.range && j.trend) seen[key] = j.trend;
    if (!broke || (S.trendScanned && j.t - S.trendScanned < acct().switchAfter * tf)) return false;
    const from = snapshot(false).pair, tab = page.tabs().find((t) => page.sameName(t.name, from));
    const here = noteRead(from, j, window.TZB_BOOK.candles(symbol, tf, 40), tf, tab && tab.payout), next = fromList(from);
    if (next && here.trend && C.rankPairs([next, here], true, S.cfg.pairSort)[0] === here) { S.trendScanned = j.t; return false; }      // (turned, and still the best there is)
    if (next && await moveDownList(from, broke === 'sideways' ? `${from} has gone sideways:` : `The trend on ${from} has turned:`)) { S.trendScanned = j.t; return true; }
    if (!startHunt(from, broke === 'sideways' ? `${from} has gone sideways` : `The trend on ${from} has turned`, here)) return false;
    S.trendScanned = j.t;
    return true;
  }

  /** One step of the scan: rank the tab on screen once it has been judged, then open the next one; after the last, go to the best. */
  async function huntStep(symbol, tf) {
    const h = S.hunt, bad = S.badTabs || (S.badTabs = {}), book = window.TZB_BOOK, shown = snapshot(false).pair;
    if (h.name) {
      if (!page.sameName(shown, h.name)) {                                                // you picked another pair yourself: the scan stops there, and so does the chart
        if (h.check) { S.hunt = null; return; }
        setAside(); S.held = { on: shown }; setStatus('idle', `Scan stopped: you opened ${shown}. The chart stays there.`); render(true); return;
      }
      const j = S.judge;
      let read = null;
      if (j && j.ok && j.symbol === symbol && j.tf === tf && j.at >= h.since) {
        const tab = page.tabs().find((t) => page.sameName(t.name, h.name));
        read = noteRead(h.name, j, book ? book.candles(symbol, tf, 40) : [], tf, tab && tab.payout);
        if (read.short !== undefined && h.tab && !h.tab.again && !h.check) (h.again || (h.again = [])).push({ ...h.tab, again: true });      // (too few candles: look once more at the end)
        else h.results.push(read);
        if (!j.range && j.trend) (S.trends || (S.trends = {}))[`${symbol}|${tf}`] = j.trend;            // (what it reads now is nothing new when the chart comes back to it)
      } else if (Date.now() - h.since < LOOK_FOR) return;
      else if (!h.check) {                                              // nothing could be read on it in time: say why, and try once more at the end
        (S.unread || (S.unread = {}))[keyOf(h.name)] = { tf, why: j && !j.ok ? j.why : 'its prices did not arrive in time' };
        if (h.tab && !h.tab.again) (h.again || (h.again = [])).push({ ...h.tab, again: true });
      }
      const name = h.name; h.name = null;
      if (h.check) {                                                     // a chart picked from the list: does it still trend?
        S.hunt = null;
        if (read && trendRule() && !read.trend) {
          const why = `${name} ${read.range ? 'is sideways' : read.short !== undefined ? 'has too few candles to read' : 'has no clear trend'} now`;
          if (!(await moveDownList(name, `${why}:`))) startHunt(name, why, read);
        }
        return;
      }
    }
    if (!h.queue.length && h.again && h.again.length) h.queue = h.again.splice(0);
    const next = h.queue.shift();
    if (next) {
      S.switching = page.selectPair(next.name);
      let r;
      try { r = await S.switching; } finally { S.switching = null; snapshot(); }      // (read the page again: a pair read a second ago is the tab just left)
      if (r.ok) { h.name = next.name; h.tab = next; h.since = Date.now(); h.sinceS = nowS(); S.judgedStamp = ''; } else bad[next.name] = Date.now();
      render(true);
      return;
    }
    S.hunt = null;
    let ranked = C.rankPairs(h.results, trendRule(), S.cfg.pairSort);                      // (the order the Pairs tab shows)
    if (trendRule()) ranked = [...ranked.filter((r) => r.trend), ...ranked.filter((r) => !r.trend)];        // (sorted by payout too, the bot goes to a trending one)
    const best = ranked[0];
    S.scannedAt = nowS();                                                                          // (the list's time runs from the end of the scan: 48 tabs take minutes)
    S.taken = best ? { [keyOf(best.name)]: Date.now() } : {};                                          // (a new list: nothing on it has had its turn but the one gone to)
    S.shortlist = ranked.slice(0, 3);
    if (!best) { setStatus('idle', 'Scanned your tabs, but none of them could be checked. Waiting on this one.'); return; }
    const way = best.trend > 0 ? 'up-trend' : best.trend < 0 ? 'down-trend' : 'no clear trend';
    setStatus('idle', `Scanned ${ranked.length} tab${ranked.length > 1 ? 's' : ''}. Best: ${best.name} (score ${best.score}, ${way}): waiting there.`);
    if (!page.sameName(snapshot(false).pair, best.name)) {
      S.switching = page.selectPair(best.name);
      try { const r = await S.switching; if (!r.ok) bad[best.name] = Date.now(); } finally { S.switching = null; S.judgedStamp = ''; snapshot(); }
    }
    render(true);
  }

  // ------------------------------------------------------------------ a pair tab that cannot be traded is closed
  const LOW_FOR = 5, SHUT_FOR = 8, SILENT_FOR = 90;           // seconds it has to stay that way before its tab is closed
  /** While the bot runs: a tab whose payout is under your lowest or that Quotex lists as closed is closed, and so is the chart on screen when Quotex says its market is closed or no price has come for it for a
   *  long while. Never the last tab, never while a trade is open or being placed. */
  async function tidyTabs() {
    const a = acct(), T = S.tidy, book = window.TZB_BOOK;
    const now = nowS(), clock = Date.now() / 1000;
    if (clock - T.last > 70) T.screen = null;                     // the computer slept, or the bot was not looking: silence is counted afresh
    T.last = clock;
    if (!a.closeTabs || !S.cfg.enabled || S.killed) { T.since = {}; T.screen = null; return; }
    if (S.busyExec || S.awaiting || S.pending || S.switching || S.ledger.some((t) => t.status === 'open' && t.expireAt > now - 5)) { T.since = {}; return; }
    const s = snapshot(), tabs = page.tabs();
    if (s.account !== S.cfg.account || tabs.length < 2) { T.since = {}; return; }
    const seen = {};
    const held = (key, on, secs) => { if (!on) return false; seen[key] = T.since[key] || now; return now - seen[key] >= secs; };
    let bad = null;
    const found = (name, why, extra) => { if (!bad && !(now - T.failed[name] < 300)) bad = { name, why, ...extra }; };
    for (const t of tabs) {
      const low = a.minPayout >= 1 && t.payout !== null && t.payout < a.minPayout;
      if (held('low:' + t.name, low, LOW_FOR)) found(t.name, `its payout is ${t.payout}%, under your lowest of ${a.minPayout}%`);
      // Quotex's own list of pairs says which are open: a tab on screen or not
      if (held('gone:' + t.name, !!(book && book.listedClosed && book.listedClosed(t.name)), SHUT_FOR)) found(t.name, 'Quotex lists it as closed, so it has no chart at the moment');
    }
    const cur = tabs.find((t) => page.sameName(t.name, s.pair));
    if (cur) {
      // (after closing one for this, the notice has to go away before it counts again: words that stay on the page must not close tab after tab)
      const shut = page.marketClosed();
      if (!shut) T.shutUsed = false;
      if (held('shut:' + cur.name, shut && !T.shutUsed, SHUT_FOR)) found(cur.name, 'Quotex says its market is closed', { shut: true });
      // no price: only when prices have been arriving on this page, the computer is online, and (after closing one for this) some price has come since
      if (!T.screen || T.screen.name !== cur.name) T.screen = { name: cur.name, at: clock };
      const any = book ? book.heardAny() : 0;
      const sure = /^[a-z]{3}\s?\/\s?[a-z]{3}/i.test(cur.name) || !!listed(s.pair);          // without its code, "no price" would only mean the bot is listening for the wrong one
      if (sure && any > T.mutedAt && navigator.onLine !== false && clock - Math.max(T.screen.at, book.heard(pageSymbol())) >= SILENT_FOR) found(cur.name, `no price has come for it for ${SILENT_FOR} seconds (its market has stopped)`, { mute: any });
    }
    T.since = seen;
    if (!bad) return;
    setStatus('work', `Closing ${bad.name}: ${bad.why}…`);
    S.switching = page.closeTab(bad.name);
    try {
      const r = await S.switching;
      if (r.ok) {
        if (bad.mute) T.mutedAt = bad.mute;
        if (bad.shut) T.shutUsed = true;
        toast('draw', 'Closed ' + bad.name, bad.why);
        setStatus('skip', `Closed the ${bad.name} tab: ${bad.why}.`);
      } else {
        T.failed[bad.name] = now;
        setStatus('skip', `${bad.name}: ${bad.why}, but the bot could not close its tab (${r.why}). Close it yourself.`);
      }
    } finally { S.switching = null; S.scan = null; render(true); }
  }

  // ------------------------------------------------------------------ recovery after a loss
  /** The same signal, pair and side once more, as recovery step `lad.step`, entering at `at` and ending with the candle that closes at `end`. */
  function repeatOf(ev, lad, at, end) {
    const from = ev.baseId || ev.id;
    return { ...ev, early: false, watch: null, wick: null, baseId: from, id: `${from}-m${lad.step}-${Math.floor(at) % 100000}`, t: at, target_t: at, expire_t: end, mtg: lad.step };
  }
  /** The recovery trade of "next candle", placed now: for the candle running now (the one after, when this one is nearly over). */
  function reentry(ev, lad) {
    const now = nowS(), tf = ev.tf || 60;
    let end = (Math.floor(now / tf) + 1) * tf;
    if (end - now < Math.max(5, tf / 2)) end += tf;
    return repeatOf(ev, lad, now, end);
  }
  /** The end of the newest candle that has closed by Quotex's clock. The broker's result of a trade can arrive a moment BEFORE the first price of the next candle, while the
   *  candle the trade ran on still looks like it is running: wait briefly for that price, so the candle that lost the trade is counted. */
  async function lastClose(book, symbol, tf) {
    const end = Math.floor(((book.clockNow(symbol) || nowS()) + 0.5) / tf) * tf, until = Date.now() + 2500;
    while (book.now(symbol) && book.now(symbol) < end && Date.now() < until) await sleep(60);      // (a chart with no prices at all: nothing to wait for)
    return end;
  }
  /** Has the trend turned against the trade about to be repeated? The new word for it ('up' / 'down'), 'sideways' when the market is in a range now (only its edges are traded,
   *  and only on a signal), 'unchecked' when the newest closed candle could not be judged, or false. Asked of the server with every closed candle, the one just traded
   *  included; when it does not answer, the meter's answer counts only if it has that candle too. A strategy without a trend never says so. */
  async function trendTurned(ev) {
    const book = window.TZB_BOOK, key = acct().strategies[0];
    if (!book || !/^\d+$/.test(key || '') || !ev.symbol || ev.symbol !== pageSymbol()) return false;
    const tf = ev.tf || 60, end = await lastClose(book, ev.symbol, tf), rows = book.candles(ev.symbol, tf, 700).filter((c) => c.t + tf <= end);
    const got = rows.length > 0 && rows[rows.length - 1].t + tf === end;
    const res = got ? await send({ t: 'chart', symbol: ev.symbol, tf, strategy: +key, candles: rows.slice(-650).map((c) => [c.t, c.o, c.h, c.l, c.c]) }) : null;
    const held = S.judge && S.judge.ok && S.judge.symbol === ev.symbol && S.judge.tf === tf ? S.judge : null;
    const last = res && res.ok && res.judged ? res.judged : held && held.t >= end ? held : null;
    if (!last) return held && typeof held.trend === 'number' ? 'unchecked' : false;
    return turnedBy(ev, last);
  }
  /** What the server's answer about the chart says against repeating this side, or false. */
  function turnedBy(ev, last) {
    if (last.range) return 'sideways';
    if (last.oneway && (ev.direction === 'CALL') !== (last.oneway > 0)) return 'oneway';                // price is running hard the other way
    if (last.momentum && (ev.direction === 'CALL') !== (last.momentum > 0)) return 'momentum';       // price is running hard the other way from a live zone
    if (last.pullback && (ev.direction === 'CALL') === (last.pullback > 0)) return 'pullback';       // the strategy buys each new low there: not every candle
    const seen = last.trend;
    return (ev.direction === 'CALL' && seen < 0) ? 'down' : (ev.direction === 'PUT' && seen > 0) ? 'up' : false;
  }
  /** A trade of the run has its result: place the recovery trade at once ("next candle"), else put the stake the bot would use next into Quotex's Investment box.
   *  With no step limit "next candle" means ONCE: a lost signal trade is followed by one trade at once; when that one is lost too, the bigger stake waits for a new signal (which may
   *  point the other way, or be on another pair). So the bot never chases one side candle after candle. */
  async function afterSettle(e) {
    const q = S.shot && S.shot.sig === e.sig ? S.shot : null;
    if (q && q.firing) await q.firing;                                           // its recovery trade is being pressed this moment
    if (e.followed) return followedResult(e);
    if (e.status === 'win' && S.cfg.enabled && !S.killed && !e.test && e.account === S.cfg.account && C.leavesOnWin(acct(), C.wonOn(S.ledger, S.cfg.account, e))) {
      const run = ladderNow();                                                   // (a win that gave back only part of a run: what is owed goes with the bot)
      S.left = { symbol: e.symbol, until: (e.expireAt || nowS()) + 5 };
      await leavePair(e, run, 'Won');
      if (acct().recovery !== 'off' && e.step !== undefined) await showNextStake(run, e.base || e.stake, e.payout);
      return;
    }
    if (!S.cfg.enabled || S.killed || e.test || e.step === undefined || e.account !== S.cfg.account || acct().recovery === 'off') return;
    if (q && q.making && e.status === 'loss') await q.making;                     // the answer it asked for just before the close
    const lad = ladderNow();
    if (e.status === 'loss' && C.leavesPair(acct(), lostFor(e))) {                 // (the tries on this chart are used up)
      S.left = { symbol: e.symbol, until: (e.expireAt || nowS()) + 5 };
      await leavePair(e, lad);
      await showNextStake(lad, e.base || e.stake, e.payout);
      return;
    }
    const last = S.ladderEv && String(S.ladderEv.sig) === String(e.sig) ? S.ladderEv.ev : null;
    const again = last && (!C.noLimit(acct()) || (last.mtg ? e.status === 'draw' : e.status === 'loss'));      // (a draw of the one trade at once lost nothing: it is taken again)
    if (again && e.status === 'loss' && acct().mtgAtOpen && acct().mtgWhen === 'next' && shotReady(q) && lad.step === q.plan.d.step && await fireShot(q, 'made ready before the last candle closed')) return;
    const turned = lad.step && acct().mtgWhen === 'next' && again ? await trendTurned(last) : false;
    if (turned && S.ledger.some((t) => t.status === 'open')) return;               // a new signal was taken while the trend was being asked: it carries the stake
    if (turned) setStatus('idle', `${C.recoveryName(acct())} step ${lad.step}: ${turned === 'sideways' ? 'the market is sideways now' : turned === 'unchecked' ? 'the trend could not be checked on the last candle' : turned === 'pullback' ? 'price is in a pullback' : turned === 'momentum' ? 'momentum is against it' : turned === 'oneway' ? 'price is running hard the other way' : `the trend is now ${turned}`}, so no ${last.direction} again. Waiting for a new signal.`);
    else if (lad.step && acct().mtgWhen === 'next' && again && nowS() - (e.expireAt || 0) < 30) {
      await handleSignal(reentry(S.ladderEv.ev, lad));
      if (S.ledger.some((t) => t.status === 'open')) return;                        // placed. If a limit or the page stopped it, the box still has to show what comes next
    } else if (lad.step && C.noLimit(acct())) setStatus('idle', `${C.recoveryName(acct())} step ${lad.step}: ${C.money(lad.owed)} to win back. Waiting for a new signal before the next trade.`);
    await showNextStake(lad, e.base || e.stake, e.payout);
  }

  // ------------------------------------------------------------------ the recovery trade at the open
  /** "Recovery at the open". Waiting for Quotex's result, then asking the server about the trend and only then filling the boxes put the recovery trade seconds into its candle.
   *  So while a trade that is losing (or level) is in its last seconds, the server is asked and the stake and time are set: at the open only the button is left. It is pressed as
   *  soon as the candle has closed clearly against the trade, without waiting for Quotex's result; when the close is too near the entry price to call, it waits for that result
   *  and presses then. The same rules decide it as for any recovery trade: the steps, the day's limits, the trend. */
  const SHOT_READY = 6;            // seconds before the trade ends in which it is made ready
  const SHOT_SURE = 0.1;           // "clearly against": by this part of a usual candle
  const priceNow = (symbol, tf) => { const rows = window.TZB_BOOK && symbol ? window.TZB_BOOK.candles(symbol, tf || 60, 1) : []; return rows.length ? rows[rows.length - 1].c : null; };
  const shotReady = (q) => !!(q && !q.done && q.plan && q.turned === false);
  /** The ledger as it will read once this trade is in as lost. */
  const asLost = (e) => S.ledger.map((t) => (t === e ? { ...t, status: 'loss', net: -t.stake } : t));

  async function recoveryAtOpen() {
    const a = acct(), book = window.TZB_BOOK, from = S.ladderEv;
    if (!from || !book || !a.mtgAtOpen || a.recovery === 'off' || a.mtgWhen !== 'next' || a.mode !== 'auto' || !S.cfg.enabled || S.killed || S.cfg.tradesPaused) return;
    const e = S.ledger.find((t) => t.status === 'open' && t.account === S.cfg.account && !t.test && t.confirmed && t.step !== undefined && String(t.sig) === String(from.sig));
    if (!e || (C.noLimit(a) && from.ev.mtg) || e.symbol !== pageSymbol()) return;       // (with no step limit: once at once, then a new signal)
    if (C.leavesPair(a, lostFor(e, asLost(e)))) return;                                 // (if this one loses, the run leaves the pair: nothing to make ready here)
    if (autoReason(asLost(e))) return;                                                  // (if this one loses, the bot stops: no recovery trade ahead of the result)
    const tf = from.ev.tf || 60, end = Math.round(e.expireAt / tf) * tf, now = book.clockNow(e.symbol);
    if (!now || Math.abs(e.expireAt - end) > 1.5 || end - now > SHOT_READY || now - end > 3) return;           // a trade that ends inside a candle has no open to hit
    const q = S.shot && S.shot.sig === e.sig ? S.shot : (S.shot = { sig: e.sig, entry: e, end });
    if (q.done) return;
    const rows = book.candles(e.symbol, tf, 700), ran = rows.find((r) => r.t === end - tf);
    if (!ran) return;
    const closed = now >= Math.max(end, e.expireAt) && book.now(e.symbol) >= end;       // a price of the next candle has arrived, so this one is final
    const price = closed && e.expireAt <= end + 0.05 ? ran.c : rows[rows.length - 1].c;
    const usual = rows.filter((r) => r.t < ran.t).slice(-20), margin = SHOT_SURE * (usual.reduce((s, r) => s + r.h - r.l, 0) / (usual.length || 1));
    const against = e.price > 0 ? (e.side === 'CALL' ? e.price - price : price - e.price) : null;
    if (closed && shotReady(q) && against !== null && against > margin) { await fireShot(q, 'pressed at the open, before Quotex gave the result'); return; }
    if ((against === null || against >= -margin) && !q.making) { q.making = readyShot(q, from.ev, rows, now).finally(() => { q.making = null; }); }
  }
  /** Ask the server about the chart with the running candle as it stands, and set the boxes for the trade to come. Asked once, and once more in the last two seconds. */
  async function readyShot(q, last, rows, now) {
    if (q.off || (q.askedAt && !(q.end - now < 2 && Date.now() - q.askedAt > 2000))) return;
    const e = q.entry, lad = C.ladderState(asLost(e), S.cfg.account, acct(), nowS(), S.ui.ladderFrom), tf = last.tf || 60, key = acct().strategies[0];
    if (!lad.step) return;                                                       // this was the last step
    q.askedAt = Date.now();
    q.ev = q.ev || repeatOf(last, lad, q.end, q.end + tf);
    let turned = false;
    if (/^\d+$/.test(key || '')) {
      const res = await send({ t: 'chart', symbol: e.symbol, tf, strategy: +key, candles: rows.slice(-650).map((c) => [c.t, c.o, c.h, c.l, c.c]) });
      if (!res || !res.ok || !res.judged) return;                                 // no answer: the result is waited for, and the trend asked then
      turned = turnedBy(q.ev, res.judged);
    }
    q.turned = turned;
    if (turned || q.plan || q.done || S.busyExec || S.awaiting || S.pending || e.status !== 'open') return;
    S.busyExec = true;
    try {
      const plan = await prepare(q.ev, { ledger: asLost(e), at: q.end + 0.5 });
      if (plan.ok) q.plan = plan; else q.off = true;                             // (a limit or the page stands in the way: said when the result is in)
    } finally { S.busyExec = false; render(); }
  }
  /** Press the recovery trade that was made ready. True when it was pressed. */
  function fireShot(q, how) {
    if (q.done || S.busyExec || S.pending || S.awaiting || !S.cfg.enabled || S.killed || S.cfg.tradesPaused) return Promise.resolve(false);
    q.done = true; S.busyExec = true;
    q.firing = (async () => {
      try {
        let plan = q.plan;
        if (readiness(q.ev, plan)) plan = await prepare(q.ev, { ledger: asLost(q.entry), at: q.end + 0.5 });       // a box was changed meanwhile
        if (!plan.ok) return false;
        const clock = () => window.TZB_BOOK.clockNow(q.entry.symbol) || nowS(), stop = Date.now() + 2000;
        while (clock() < q.end && Date.now() < stop) await sleep(30);             // the result came a moment before the open: press on the open
        S.seen.add(String(q.ev.id)); learn(q.ev); S.current = { ev: q.ev, d: plan.d, at: nowS() };
        await fire(q.ev, plan, false, how);
        const next = S.ledger.find((t) => t.sig === q.ev.id);
        if (next) { q.entry.followed = next.id; saveLedger(); }
        return !!next;
      } catch (err) { fail(q.ev, { why: 'Unexpected error: ' + (err && err.message || err), step: 'error' }); return false; }
      finally { S.busyExec = false; q.firing = null; render(); }
    })();
    return q.firing;
  }
  /** The result of a trade whose follower was already pressed: a recovery at the open (taken to be lost) or the next signal's trade (e.assumed). Should Quotex count it
   *  otherwise, the books are put right, so the run owes what it really owes: a win leaves nothing to recover, a loss adds the step, a draw leaves it where it was. */
  function followedResult(e) {
    const said = e.assumed || 'loss';
    const next = S.ledger.find((t) => t !== e && (t.id === e.followed || t.sig === e.followed)) || S.ledger.find((t) => t.ts >= e.ts && t !== e && t.symbol === e.symbol && t.step !== undefined);
    if (e.status === said || !next || next.status !== 'open' || next.step === undefined) return;
    const cents = (x) => Math.max(0, Math.round(x * 100) / 100);
    if (e.status === 'win') Object.assign(next, { step: 0, owed: 0 });
    else if (e.status === 'loss') { const more = C.noLimit(acct()) || e.step < acct().mtgSteps; Object.assign(next, { step: more ? e.step + 1 : 0, owed: more ? cents((e.owed || 0) + e.stake) : 0, base: e.base || e.stake }); }
    else if (said === 'loss') Object.assign(next, { step: Math.max(0, next.step - 1), owed: cents(next.owed - e.stake) });
    else Object.assign(next, { step: e.step || 0, owed: e.owed || 0, base: e.base || next.base });
    saveLedger();
    setStatus('skip', `Quotex counted the last trade as a ${e.status}: the next trade was already placed at the open.`);
  }
  /** The Investment box shows what comes next: the recovery stake for the payout of the pair on screen, or the first stake again. The stake is worked out again when a trade is placed. */
  async function showNextStake(lad, base, fallbackPayout) {
    if (S.busyExec || S.awaiting || S.pending) return;
    const a = acct(), s = snapshot();
    if (s.account !== S.cfg.account) return;
    const payout = s.payout >= 1 && s.payout <= 100 ? s.payout : fallbackPayout, limit = C.noLimit(a) && s.balance ? s.balance : Math.min(a.maxStake, s.balance ? s.balance * a.maxStakePct / 100 : Infinity);
    const top = ceiling() || Infinity;
    let stake = Math.min(base, top);
    if (lad.step && payout) { let need = C.recoveryStake(a, lad.step, lad.owed, lad.base || base, payout); if (C.noLimit(a)) need = Math.min(need, top); if (need <= Math.min(limit, s.balance || Infinity) + 1e-9) stake = need; else if (C.noLimit(a) && !a.testing) return; }
    if (stake >= 1) await page.setStake(stake);
  }
  /** The first stake as the settings give it now (null when it cannot be known yet). */
  function firstStake(a, snap) {
    const v = a.stakeKind === 'fixed' ? a.stake : a.stakeKind === 'percent' ? (snap.balance ? snap.balance * a.stakePct / 100 : null) : (S.ctx.advice && S.ctx.advice.stake) || null;
    if (!v) return null;
    return Math.floor(Math.min(v, a.maxStake, snap.balance ? snap.balance * a.maxStakePct / 100 : Infinity) + 1e-6);
  }
  /** What the run needs when the payout is the lowest this account accepts: the biggest single stake and everything staked if every trade loses. */
  function worstRun(a, snap) {
    const base = firstStake(a, snap), low = a.minPayout >= 1 ? a.minPayout : 70, plan = base ? C.ladderPlan(a, base, low) : [];
    return plan.length ? { base, low, plan, biggest: Math.max(...plan.map((r) => r.stake)), total: plan[plan.length - 1].spent } : null;
  }

  // ------------------------------------------------------------------ switches
  async function kill(why) {
    S.cfg.enabled = false; S.killed = why; S.awaiting = null; S.armedUntil = 0; S.busyExec = false; S.hunt = null; S.scan = null; S.held = null; S.paused = null;
    await saveCfg(); await send({ t: 'kill', why });
    fx('bad'); setStatus('bad', 'STOPPED: ' + why);
    voice.sayKind('stop', { why });
  }
  // ------------------------------------------------------------------ the admin's "Bot" switch
  const ACCESS_EVERY = 5000;                                  // how often the server is asked whether this account may still use the bot
  async function checkAccess() {
    const r = await send({ t: 'access' });
    if (!r || !r.known) return;
    if (r.locked !== S.locked) await applyLock(r.locked);
    await applyLive(!r.locked && r.live === true);
  }
  // ------------------------------------------------------------------ the admin's "real-money trading" switch
  const LIVE_LOCKED = 'Real-money trading is locked for your account: your admin has to switch it on.';
  /** Without it the bot is on the demo account only: one set to real money is put back on demo, stopped and disarmed. */
  async function applyLive(ok) {
    const changed = ok !== S.liveOk, stray = !ok && S.cfg.account === 'live';
    if (!changed && !stray) return;
    S.liveOk = ok; store.set({ botLive: ok });
    if (stray) { await chooseAccount('demo'); setStatus('bad', LIVE_LOCKED + ' The bot is back on the demo account, stopped.'); }
    else if (!S.cfg.enabled && ok) setStatus('idle', 'Real-money trading is switched on for your account. Choose it in Settings; it still has to be armed.');
    S.settingsDirty = true; render(true);
  }
  /** Switched off for this account ('off'): the bot stops, the window goes and nothing is pressed, switched or closed any more. A refused sign-in ('signin') does the same but leaves
   *  the window up to say so. Switched on again, it comes back stopped: you press Start. */
  async function applyLock(locked) {
    S.locked = locked; store.set({ botLock: locked });
    if (!locked) { lastHtml = ''; setStatus('idle', 'The bot is available again. Press Start when you are ready.'); return render(true); }
    S.cfg.enabled = false; S.armedUntil = 0; S.awaiting = null; S.shot = null; S.hunt = null; S.scan = null; S.current = null; S.judge = null;
    if (previewOn()) preview.set(false);
    await saveCfg(); await send({ t: 'disarm' });
    setStatus('bad', locked === 'off' ? 'The bot is switched off for your account.' : 'Sign in again in the Tradzen Bot popup: your access token is not accepted.');
    render(true);
  }

  async function setEnabled(on) {
    if (on && S.locked) return;
    if (on && S.cfg.account === 'live' && !S.liveOk) return setStatus('bad', LIVE_LOCKED);
    if (on) {
      S.told = {};
      if (S.killed) return setStatus('bad', 'Press "Resume" first, after checking why the bot was stopped.');
      const s = snapshot();
      if (s.account !== S.cfg.account) return setStatus('bad', `Cannot start: this page is on the ${(s.account || 'unknown').toUpperCase()} account but the bot is set to ${S.cfg.account.toUpperCase()}.`);
    }
    if (on) { if (!S.cfg.enabled) S.run = { since: nowS(), account: S.cfg.account }; S.autoStopped = null; }
    S.cfg.enabled = on; if (on) { playBeam(); S.judgedStamp = ''; } else { setAside(); S.scan = null; S.held = null; } await saveCfg();
    setStatus('idle', !on ? 'Stopped.' : S.cfg.tradesPaused ? `Running on the ${S.cfg.account.toUpperCase()} account with trades paused: it watches and scans, and places nothing.` : `Running on the ${S.cfg.account.toUpperCase()} account. Waiting for a signal…`);
  }
  /** "Pause trades" / "Resume trades": the bot runs on (it watches, scans and moves between pairs); only the placing of trades is held. What was being made ready is dropped. */
  async function setTradesPaused(on) {
    S.cfg.tradesPaused = on;
    if (on) {
      if (S.awaiting) logDecision(S.awaiting.ev, { action: 'skip', code: 'trades-paused', why: 'You paused trades.' });
      S.awaiting = null; S.lateWait = null; S.shot = null;
    }
    S.current = null; await saveCfg();
    setStatus('idle', on ? 'Trades paused: no trade is placed until you press Resume trades.' : S.cfg.enabled ? 'Trades resumed. Waiting for a signal…' : 'Trades resumed. Press Start bot to begin.');
  }
  async function chooseAccount(kind) {
    if (kind === S.cfg.account) return;
    if (kind === 'live' && !S.liveOk) return setStatus('bad', LIVE_LOCKED);
    S.cfg.account = kind; S.cfg.enabled = false; S.armedUntil = 0; S.autoStopped = null; await saveCfg(); await send({ t: 'disarm' });      // switching accounts always stops the bot and re-locks live
    S.settingsDirty = true; setStatus('idle', `Set to the ${kind.toUpperCase()} account. Stopped: press Start when the page is on it too.`);
  }
  async function arm() {
    const test = page.selfTest(), bad = test.filter((r) => ['account', 'pair', 'payout', 'stake', 'time', 'buy', 'sell'].includes(r.id) && !r.ok);
    S.check = test;
    if (S.cfg.account !== 'live') return;
    if (!S.liveOk) return setStatus('bad', LIVE_LOCKED);
    if (snapshot().account !== 'live') return setStatus('bad', 'The page must be on the real account before live trading can be armed.');
    if (bad.length) return setStatus('bad', 'Page check failed (' + bad.map((r) => r.label).join(', ') + '). Fix it before arming live.');
    const a = S.cfg.live, minutes = S.cfg.armMinutes;
    const w = a.recovery === 'off' ? null : worstRun(a, snapshot());
    const run = a.recovery === 'off' ? '' : C.noLimit(a) ? 'MTG recovery is ON with NO STEP LIMIT: the cap per trade does not hold back recovery stakes, and one losing run can take your whole balance.\n' : `${C.recoveryName(a)} recovery is ON, ${a.mtgSteps} step(s)${w ? `: if every trade of a run loses at ${w.low}% payout you lose ${C.money(w.total)}` : ''}.\n`;
    const typed = window.prompt(`REAL MONEY.\n\nThe bot will place trades on your REAL account for ${minutes} minutes (or until you stop it / restart the browser).\nStake ${a.stakeKind === 'fixed' ? C.money(a.stake) : a.stakeKind}, hard cap ${C.money(a.maxStake)} per trade, stop after ${a.maxLosses} losses in a row or a loss of ${C.money(a.dailyLoss)} today.\n${run}Mode: ${a.mode === 'auto' ? 'AUTOMATIC (no confirmation per trade)' : 'you confirm each trade'}.\n\nType LIVE to arm.`);
    if (typed !== 'LIVE') return setStatus('idle', 'Live was not armed.');
    const r = await send({ t: 'arm', minutes });
    S.armedUntil = (r && r.armedUntil) || 0;
    setStatus('idle', `Live armed for ${minutes} minutes. Press Start.`);
  }

  // ------------------------------------------------------------------ the loop
  async function poll() {
    const r = await send({ t: 'poll', enabled: S.cfg.enabled, account: S.cfg.account, wantAdvice: acct().stakeKind === 'advice', wantGuard: acct().followGuard, after: S.lastSeq, hold: true, symbol: pageSymbol(), tf: chartNow() });
    if (!r) return;
    S.conn = { ok: r.ok, err: r.err || '' };
    if (typeof r.skew === 'number') S.skew = r.skew;
    S.armedUntil = r.armedUntil || 0; S.killed = r.killed || null;
    if (typeof r.seq === 'number') S.lastSeq = r.seq;
    if (r.ctx) S.ctx = r.ctx;
    if (r.feedAge !== undefined) S.feedAge = r.feedAge;
    for (const ev of r.events || []) { try { await handleSignal(ev); } catch (e) { /* one bad signal must not stop the loop */ } }
    render();
  }
  // Tell the Tradzen server what the bot did, for the Bot page: changed trades, new decisions and a heartbeat with the bot's own state. Read-only for the server: it only records this.
  const sent = { trades: {}, decisions: new Set() };
  let reporting = false;
  async function report() {
    if (reporting || S.locked) return;
    reporting = true;
    try {
      const delta = C.reportDelta(S.ledger, S.decisions, sent);
      const a = S.cfg.account, s = snapshot(false);
      let version = ''; try { version = chrome.runtime.getManifest().version; } catch (_) { /* ignore */ }
      const status = { enabled: S.cfg.enabled, account: a, mode: acct().mode, killed: S.killed, armed: S.armedUntil + S.skew > nowS(), version, text: S.status.text, page: s.account || '', chart: chartNow(), balance: S.bal[a === 'live' ? 'live' : 'demo'] };
      const lad = ladderNow(), seen = S.judge && S.judge.ok && S.judge.symbol === pageSymbol() ? S.judge : null;                    // "right now" on the Bot page
      Object.assign(status, { pair: s.pair || '', trend: seen ? (seen.range ? 0 : seen.trend) : null, step: acct().recovery === 'off' ? 0 : lad.step, owed: acct().recovery === 'off' ? 0 : lad.owed });
      const r = await send({ t: 'report', trades: delta.trades, decisions: delta.decisions, status });
      S.reportOk = !!(r && r.ok);
      if (S.reportOk) { delta.commit(); S.reportAt = nowS(); S.reportErr = ''; } else S.reportErr = (r && r.err) || 'the extension did not answer';
    } catch (e) { S.reportOk = false; S.reportErr = String((e && e.message) || e); } finally { reporting = false; }
  }
  /** Diagnostics: whether the Bot page on the server is hearing from this tab, and if not, why. */
  const reportText = () => (S.reportErr ? `Bot page: <b class="tone-ask">reports are failing (${esc(S.reportErr)})</b>${S.reportAt ? ', last one sent ' + agoSpan(S.reportAt) : ''}`
    : `Bot page: ${S.reportAt ? 'last report sent ' + agoSpan(S.reportAt) : 'no report sent yet'}`);
  function tick() {                                                  // once a second: confirm window, lost trades, page drift, result banner
    const t = nowS();
    if (S.awaiting && t > S.awaiting.until) { const ev = S.awaiting.ev; S.awaiting = null; logDecision(ev, { action: 'skip', code: 'unconfirmed-by-user', why: 'You did not press Take trade in time.' }); setStatus('skip', 'Not taken: the entry moment passed.'); }
    for (const e of S.ledger) if (e.status === 'open' && t > (e.expireAt || 0) + 120) { e.status = 'unknown'; saveLedger(); }
    autoCheck();
    // a skipped signal is news for a moment: then it goes by itself (left up, "a trade is still open" reads as if it still were)
    if (S.status.tone === 'skip' && t - (S.status.at || t) > SKIP_SHOWN) setStatus('idle', S.cfg.enabled ? 'Waiting for a signal…' : 'Stopped.');
    if (S.current && S.current.d.action === 'skip' && t - S.current.at > SKIP_SHOWN) S.current = null;
    if (S.cfg.enabled && S.cfg.account === 'live' && !(S.armedUntil + S.skew > t)) { S.cfg.enabled = false; saveCfg(); setStatus('bad', 'Live arming ran out: the bot stopped. Arm again to continue.'); }
    if (S.cfg.enabled && S.cfg.account === 'live' && !S.busyExec) { const a = snapshot(false).account; if (a !== 'live') kill('The page is no longer on the real account.'); }
    if (S.result && Date.now() > S.result.until) { S.result = null; if (S.status.tone === 'win' || S.status.tone === 'bad' && !S.killed) setStatus('idle', S.cfg.enabled ? 'Waiting for a signal…' : 'Stopped.'); }
    if (!S.ui.min && Date.now() - S.knownAt > 30000) loadStrategies(false).catch(() => {});
    render();
  }

  // ------------------------------------------------------------------ the panel
  const CSS = `
  :host{all:initial;color-scheme:dark}
  *{box-sizing:border-box;font-family:Inter,"Segoe UI Variable","Segoe UI",system-ui,sans-serif;-webkit-font-smoothing:antialiased}
  :host{--bg:#070b11;--s1:rgba(255,255,255,.035);--s2:rgba(255,255,255,.07);--line:rgba(255,255,255,.08);--tx:#e8ebf2;--mut:#8a94a8;--acc:#17a8ff;--up:#3ddc1f;--dn:#ff5c64;--am:#c2f23a;--ease:cubic-bezier(.2,.8,.2,1)}
  @keyframes tzb-swap{from{opacity:0;transform:translateY(5px)}to{opacity:1;transform:none}}
  @keyframes tzb-rise{from{opacity:0;transform:translateY(7px)}to{opacity:1;transform:none}}
  @keyframes tzb-ping{0%{box-shadow:0 0 0 0 var(--c)}80%,100%{box-shadow:0 0 0 6px transparent}}
  @keyframes tzb-glow{0%,100%{box-shadow:0 0 0 1px rgba(255,92,100,.35),0 14px 44px rgba(0,0,0,.6),0 0 0 0 rgba(255,92,100,.0)}50%{box-shadow:0 0 0 1px rgba(255,92,100,.55),0 14px 44px rgba(0,0,0,.6),0 0 26px 2px rgba(255,92,100,.22)}}
  @keyframes tzb-sheen{from{background-position:-120% 0}to{background-position:220% 0}}
  @keyframes tzb-beat{0%,100%{opacity:1}50%{opacity:.45}}
  .w{position:fixed;z-index:2147483000;width:308px;max-height:90vh;display:flex;flex-direction:column;overflow:hidden;color:var(--tx);font-size:12px;line-height:1.38;
    background:linear-gradient(180deg,rgba(11,22,34,.97),rgba(5,9,14,.98));backdrop-filter:blur(14px);border:1px solid var(--line);border-radius:16px;
    box-shadow:0 14px 44px rgba(0,0,0,.6),inset 0 1px 0 rgba(255,255,255,.06);transition:border-color .3s,box-shadow .3s}
  .w.live{border-color:rgba(255,92,100,.55);animation:tzb-glow 3.2s ease-in-out infinite}
  .fx{position:absolute;inset:0;border-radius:inherit;pointer-events:none;z-index:5}
  .h{display:flex;align-items:center;gap:7px;padding:8px 10px;cursor:grab;user-select:none;flex:none;border-bottom:1px solid var(--line)}
  .h:active{cursor:grabbing}.h b{font-size:12.5px;font-weight:700;letter-spacing:-.01em}
  .logo{width:24px;height:24px;flex:none;border-radius:6px}.h em{font-style:normal;color:var(--up)}
  .chip{padding:2px 7px;border-radius:999px;font-size:9px;font-weight:800;letter-spacing:.08em;transition:background .3s,color .3s,border-color .3s}
  .demo{background:rgba(194,242,58,.12);color:var(--am);border:1px solid rgba(194,242,58,.35)}.livec{background:rgba(255,92,100,.14);color:var(--dn);border:1px solid rgba(255,92,100,.45)}
  .dot{width:7px;height:7px;border-radius:50%;background:#4a5366;transition:background .3s;--c:transparent}
  .dot.run{background:var(--up);--c:rgba(61,220,31,.55);animation:tzb-ping 1.8s ease-out infinite}.dot.live{background:var(--dn);--c:rgba(255,92,100,.6);animation:tzb-ping 1.2s ease-out infinite}.dot.bad{background:var(--dn)}
  .mini{font-variant-numeric:tabular-nums;font-size:10.5px;font-weight:700;color:var(--mut);padding:1px 6px;border-radius:6px;background:var(--s1)}
  .sp{flex:1}.ib{all:unset;cursor:pointer;display:grid;place-items:center;width:22px;height:22px;border-radius:7px;color:var(--mut);transition:background .2s,color .2s,transform .3s var(--ease)}
  .ib:hover{background:var(--s2);color:#fff}.w.min #min{transform:rotate(-90deg)}
  .fold{display:grid;grid-template-rows:1fr;flex:1;min-height:0;transition:grid-template-rows .38s var(--ease)}.w.min .fold{grid-template-rows:0fr}
  .inner{min-height:0;overflow:auto;scrollbar-width:thin;scrollbar-color:#2c3446 transparent}.w.min .inner{overflow:hidden}
  .tabs{position:relative;display:flex;margin:8px 10px 0;padding:2px;background:var(--s1);border:1px solid var(--line);border-radius:10px}
  .tab{all:unset;position:relative;z-index:1;flex:1;text-align:center;cursor:pointer;padding:4px 0;border-radius:8px;color:var(--mut);font-weight:650;font-size:11.5px;transition:color .25s}
  .tab:hover{color:#cfd5e3}.tab.on{color:#fff}
  .ind{position:absolute;top:2px;bottom:2px;left:2px;width:calc((100% - 4px)/4);border-radius:8px;background:var(--s2);box-shadow:inset 0 0 0 1px rgba(255,255,255,.07),0 2px 8px rgba(0,0,0,.3);transition:transform .35s var(--ease)}
  #c.swap .stg{animation:tzb-rise .32s var(--ease) both;animation-delay:calc(var(--i,0)*28ms)}
  .b{padding:8px 10px 10px}
  .card{background:var(--s1);border:1px solid var(--line);border-radius:11px;padding:8px 9px;margin-bottom:7px;transition:border-color .3s,background .3s}
  .seg{display:flex;padding:2px;gap:2px;background:var(--s1);border:1px solid var(--line);border-radius:10px}
  .seg button{all:unset;box-sizing:border-box;flex:1;text-align:center;padding:5px 0;border-radius:8px;cursor:pointer;font-weight:750;font-size:11px;letter-spacing:.04em;color:var(--mut);transition:background .25s,color .25s,transform .15s}
  .seg button:hover{color:#fff}.seg button:active{transform:scale(.97)}
  .seg button.on.d{background:rgba(194,242,58,.15);color:var(--am);box-shadow:inset 0 0 0 1px rgba(194,242,58,.35)}.seg button.on.l{background:rgba(255,92,100,.16);color:var(--dn);box-shadow:inset 0 0 0 1px rgba(255,92,100,.45)}
  .acc{margin:5px 1px 7px;font-size:11px}
  .big{font-size:12.5px;font-weight:700;line-height:1.32;letter-spacing:-.01em}.mut{color:var(--mut)}.sm{font-size:11px}.row{display:flex;gap:8px;align-items:center;justify-content:space-between}
  .tone-win{color:var(--up)}.tone-bad{color:var(--dn)}.tone-ask{color:var(--am)}.tone-open{color:#6aa8ff}.tone-skip{color:#b4bccd}.tone-work{color:#8fdcff}
  .btn,.tab,.seg button,.ib{box-sizing:border-box}
  .btn{all:unset;box-sizing:border-box;cursor:pointer;text-align:center;padding:8px;border-radius:10px;font-weight:700;display:block;width:100%;letter-spacing:.01em;
    transition:transform .15s var(--ease),filter .2s,box-shadow .25s,background .25s}
  .btn:hover{filter:brightness(1.12);transform:translateY(-1px)}.btn:active{transform:translateY(0) scale(.98)}.btn:focus-visible,.tab:focus-visible,.ib:focus-visible{outline:2px solid var(--acc);outline-offset:2px}
  .go{background:linear-gradient(180deg,#2fae16,#1f7f0c);color:#fff;box-shadow:0 5px 14px rgba(47,174,22,.28)}.stop{background:var(--s2);color:#fff;box-shadow:inset 0 0 0 1px var(--line)}
  .dang{background:linear-gradient(180deg,#e5484d,#bd2a31);color:#fff;box-shadow:0 5px 14px rgba(229,72,77,.28)}.warn{background:linear-gradient(180deg,#3f7d0c,#2f5f08);color:#fff}
  .btn:disabled,.btn.off{opacity:.4;cursor:not-allowed;filter:none;transform:none}
  .grid{display:grid;grid-template-columns:repeat(4,1fr);gap:5px;text-align:center}.grid div{padding:5px 2px;border-radius:9px;background:var(--s1);font-size:9.5px;color:var(--mut);text-transform:uppercase;letter-spacing:.04em}
  .grid div b{display:block;margin-top:1px;font-size:13px;font-weight:750;letter-spacing:-.02em;font-variant-numeric:tabular-nums;color:var(--tx);text-transform:none}
  .grid div b.tone-win{color:var(--up)}.grid div b.tone-bad{color:var(--dn)}
  .why{white-space:pre-wrap;line-height:1.48;color:#cdd3e1;max-height:190px;overflow:auto;scrollbar-width:thin;scrollbar-color:#2c3446 transparent;margin-top:5px}
  .side{font-weight:800;font-size:13px;letter-spacing:-.01em}.up{color:var(--up)}.dn{color:var(--dn)}
  .tr{display:inline-block;padding:1px 7px;border-radius:999px;font-size:10px;font-weight:750;white-space:nowrap;background:var(--s2);color:#b4bccd}
  span.tr.up{background:rgba(61,220,31,.15);color:var(--up)}span.tr.dn{background:rgba(255,92,100,.15);color:var(--dn)}span.tr.side{background:rgba(194,242,58,.14);color:var(--am)}
  .sorts{display:flex;gap:4px;margin-bottom:4px}.sorts button{all:unset;box-sizing:border-box;flex:1;text-align:center;cursor:pointer;font-size:10.5px;font-weight:700;padding:5px 2px;border-radius:8px;border:1px solid var(--line);background:var(--s1);color:var(--mut)}
  .sorts button.on{background:#0a74d9;border-color:var(--acc);color:#fff}.sorts button:focus-visible{outline:2px solid var(--acc);outline-offset:2px}
  .findbar{position:sticky;top:0;z-index:3;background:var(--bg);padding:2px 0 6px;margin-bottom:2px}.findbar input{width:100%;box-sizing:border-box;padding:7px 9px;font-size:12px}
  .recent{display:flex;gap:4px;overflow-x:auto;scrollbar-width:none;margin-top:6px}.recent::-webkit-scrollbar{display:none}
  .recent button{all:unset;box-sizing:border-box;flex:none;cursor:pointer;font-size:10.5px;font-weight:700;padding:4px 9px;border-radius:999px;border:1px solid var(--line);background:var(--s1);color:#cdd3e1;white-space:nowrap}
  .recent button.up{color:var(--up);border-color:rgba(61,220,31,.35)}.recent button.dn{color:var(--dn);border-color:rgba(255,92,100,.35)}.recent button:hover{background:var(--s2)}.recent button:focus-visible{outline:2px solid var(--acc);outline-offset:1px}
  .pr{all:unset;box-sizing:border-box;display:flex;align-items:center;gap:8px;width:100%;cursor:pointer;background:var(--s1);border:1px solid var(--line);border-radius:10px;padding:6px 8px;margin-bottom:5px;transition:background .2s,border-color .2s}
  .pr:hover{background:var(--s2)}.pr:focus-visible{outline:2px solid var(--acc);outline-offset:2px}.pr.on{border-color:var(--acc)}.pr.off{opacity:.55}
  .pr .pn2{flex:1;min-width:0}.pr .pn2 b{display:block;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.pr .pn2 small{display:block;color:var(--mut);font-size:10px}
  .pr .tv{display:flex;flex-direction:column;align-items:flex-end;gap:3px}.pr .bar2{width:62px;height:3px;border-radius:2px;background:rgba(255,255,255,.09);overflow:hidden}.pr .bar2 i{display:block;height:100%;background:currentColor}
  .tag{padding:1px 7px;border-radius:999px;font-size:9.5px;font-weight:800;letter-spacing:.06em}.tag.t{background:rgba(61,220,31,.14);color:var(--up)}.tag.s{background:var(--s2);color:#b4bccd}
  label{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:3px 0}label span{color:#b3bccd;flex:1;font-size:11.5px}
  input,select,textarea{background:rgba(0,0,0,.28);color:var(--tx);border:1px solid var(--line);border-radius:8px;padding:4px 7px;width:104px;font-size:11.5px;transition:border-color .2s,box-shadow .2s,background .2s}
  select{appearance:none;-webkit-appearance:none;cursor:pointer;padding-right:22px;background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='10' height='6' fill='none' stroke='%238a94a8' stroke-width='1.6' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M1 1l4 4 4-4'/%3E%3C/svg%3E");background-repeat:no-repeat;background-position:right 8px center}
  label select{width:138px;text-overflow:ellipsis}
  select:hover,input:hover{border-color:rgba(255,255,255,.18)}
  input:focus,select:focus,textarea:focus{outline:none;border-color:var(--acc);box-shadow:0 0 0 3px rgba(23,168,255,.2)}textarea{width:100%}
  input[type=checkbox]{appearance:none;-webkit-appearance:none;width:28px;height:16px;padding:0;border:0;border-radius:99px;background:#2a3142;position:relative;cursor:pointer;flex:none;transition:background .25s}
  input[type=checkbox]::after{content:"";position:absolute;top:2px;left:2px;width:12px;height:12px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.4);transition:transform .25s var(--ease)}
  input[type=checkbox]:checked{background:var(--acc)}input[type=checkbox]:checked::after{transform:translateX(12px)}
  .strat{width:100%;padding:7px 26px 7px 9px;font-size:12px;font-weight:650;border-radius:10px;background-color:rgba(255,255,255,.05)}
  .cap{display:block;margin:0 0 3px 2px;font-size:9.5px;font-weight:750;letter-spacing:.09em;color:var(--mut);text-transform:uppercase}
  .pick{margin-bottom:7px}.pick .hint{margin:4px 2px 0;color:var(--am);font-size:11px}
  .mono{font-variant-numeric:tabular-nums;font-weight:750;font-size:13px;letter-spacing:-.01em}
  .bar{position:relative;height:5px;margin-top:5px;border-radius:99px;background:rgba(255,255,255,.07);overflow:hidden}
  .bar i{display:block;height:100%;width:0;border-radius:inherit;background:linear-gradient(90deg,#0a74d9,var(--acc));transition:background .4s;position:relative}
  .bar i::after{content:"";position:absolute;inset:0;background:linear-gradient(100deg,transparent 30%,rgba(255,255,255,.38) 50%,transparent 70%);background-size:60% 100%;background-repeat:no-repeat;animation:tzb-sheen 2.4s linear infinite}
  .bar i.hot{background:linear-gradient(90deg,#8fc91a,var(--am))}.bar i.hot::after{animation-duration:1s}
  .bar.tt i{background:linear-gradient(90deg,#1f7f0c,var(--up))}.bar.tt.d i{background:linear-gradient(90deg,#c43a41,var(--dn))}
  h4{margin:11px 0 3px;font-size:9.5px;font-weight:750;letter-spacing:.09em;color:var(--mut);text-transform:uppercase}.ok{color:var(--up)}.no{color:var(--dn)}
  .log .it{border-top:1px solid var(--line);padding:6px 0}.log .it:first-child{border-top:0}.log small{color:var(--mut);display:block;margin-top:1px;font-size:11px}
  .banner{padding:7px 9px;border-radius:10px;margin-bottom:7px;font-weight:600;font-size:11.5px;animation:tzb-swap .3s var(--ease)}
  .banner.bad{background:rgba(255,92,100,.1);color:#ffb7bb;border:1px solid rgba(255,92,100,.35)}.banner.warn{background:rgba(194,242,58,.09);color:#e2fa96;border:1px solid rgba(194,242,58,.3)}
  details{margin:0}details>summary{list-style:none;cursor:pointer;color:var(--mut);display:flex;align-items:center;gap:6px;padding:3px 0;transition:color .2s;font-size:11.5px;user-select:none}
  details>summary::-webkit-details-marker{display:none}details>summary::before{content:"";width:5px;height:5px;border-right:1.6px solid currentColor;border-bottom:1.6px solid currentColor;transform:rotate(-45deg);transition:transform .25s var(--ease);flex:none;margin:0 2px}
  details[open]>summary::before{transform:rotate(45deg)}details>summary:hover{color:#fff}
  details.sec{border-top:1px solid var(--line);margin-top:2px}details.sec>summary{font-size:10px;font-weight:750;letter-spacing:.09em;text-transform:uppercase;padding:7px 0 4px}details.sec>div{padding-bottom:5px}
  .diag{font-size:11px;line-height:1.5}.diag div{padding:1px 0}.pill{display:inline-block;width:6px;height:6px;border-radius:50%;background:#4a5366;margin-right:1px}.pill.g{background:var(--up)}.pill.r{background:var(--dn)}.pill.a{background:var(--am);animation:tzb-beat 1.4s ease-in-out infinite}
  .hero{padding:11px 12px}.pn{min-width:0;font-size:15px;font-weight:750;letter-spacing:-.015em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .pay{flex:none;font-size:12px;font-weight:800;color:var(--up);font-variant-numeric:tabular-nums}.pay.low{color:var(--am)}
  .meta{margin-top:3px;font-size:11px;line-height:1.6;color:var(--mut)}.meta .tr{margin-right:6px}.meta i,.sig .row i{font-style:normal;white-space:nowrap}
  .now{margin-top:9px;padding-top:9px;border-top:1px solid var(--line)}
  .faced{display:flex;align-items:center;gap:11px}.botface{flex:none;width:100px;height:92px;margin:-4px 0 -4px -5px}.botface canvas{display:block}.fw{flex:1;min-width:0}.botface+.fw>.row{flex-direction:column;align-items:flex-start;gap:3px}
  .act{font-size:17px;font-weight:800;letter-spacing:-.015em}.act .amt{margin-left:7px;font-size:14px;font-weight:700;color:var(--tx);font-variant-numeric:tabular-nums}
  .act.st{color:#b4bccd}.act.scan{color:#a5e4ff}.act.bad{color:var(--dn)}.act.ask{color:var(--am)}.act.open{color:#6aa8ff}.act.work{color:#8fdcff}
  .tm{display:flex;align-items:baseline;gap:7px;flex:none}.tm small{font-size:10.5px;color:var(--mut)}.clock{font-size:17px;font-weight:750;letter-spacing:-.01em;font-variant-numeric:tabular-nums}
  .msg{margin-top:6px;font-size:11px;line-height:1.4;color:var(--mut)}.res{margin-top:6px;font-size:13px;font-weight:800}
  .sig{margin-top:8px;padding-top:7px;border-top:1px solid var(--line)}.sig b{font-weight:800}
  details.more{margin-top:5px}
  .flag{margin:0 2px 6px;font-size:10.5px;font-weight:650;color:var(--am)}
  .ctl{gap:6px;margin-bottom:6px}.ctl .kill{width:auto;flex:none;padding:8px 13px}
  .btn.ghost{padding:6px;font-size:11.5px;font-weight:650;color:#c3cbda;box-shadow:inset 0 0 0 1px var(--line)}.btn.ghost.on{color:var(--am);box-shadow:inset 0 0 0 1px rgba(194,242,58,.45)}
  .w:not(.min) .mini{display:none}
  .watch{margin-top:6px;font-size:11px;color:var(--mut)}.watch b{color:#cdd3e1;font-weight:650}
  .lt{display:grid;grid-template-columns:1fr auto auto;gap:2px 14px;margin:4px 0;font-variant-numeric:tabular-nums;text-align:right}.lt span:nth-child(3n+1){text-align:left}
  .grid.g3{grid-template-columns:repeat(3,1fr)}.grid em{display:block;font-style:normal;font-size:9.5px;color:var(--mut);text-transform:none;letter-spacing:0;margin-top:1px}
  .note{margin-top:6px;font-size:11px;color:#cfe98a}
  .meter:empty{display:none}
  .mt{--k:#17a8ff;position:relative;overflow:hidden;border-color:color-mix(in srgb,var(--k) 35%,transparent);background:linear-gradient(160deg,color-mix(in srgb,var(--k) 10%,transparent),rgba(255,255,255,.02) 55%)}
  .mt.up{--k:#3ddc1f}.mt.dn{--k:#ff5c64}.mt.none,.mt.wait{--k:#5c667c}
  .mt.ready,.mt.trade{box-shadow:0 0 0 1px color-mix(in srgb,var(--k) 55%,transparent),0 0 22px color-mix(in srgb,var(--k) 28%,transparent)}
  .mt-h{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:5px}.mt-t{font-size:9.5px;font-weight:800;letter-spacing:.09em;text-transform:uppercase;color:var(--mut)}
  .mt-c{font-size:10.5px;color:var(--mut);font-variant-numeric:tabular-nums}.mt-c b{color:var(--tx);font-size:12px}
  .mt-top{display:flex;gap:10px;align-items:center}.mt-n{min-width:58px;font-variant-numeric:tabular-nums;color:var(--k);letter-spacing:-.04em}.mt-n b{font-size:30px;font-weight:850;line-height:1}.mt-n small{font-size:12px;font-weight:700}
  .mt-s{flex:1;min-width:0}.mt-s b{display:block;font-size:13.5px;font-weight:800;letter-spacing:-.01em}.mt-s span{display:block;font-size:11px;color:#b3bccd;line-height:1.35}
  .mt-bar{height:6px;margin:7px 0 2px;border-radius:99px;background:rgba(255,255,255,.07);overflow:hidden}.mt-bar i{display:block;height:100%;border-radius:99px;background:linear-gradient(90deg,color-mix(in srgb,var(--k) 55%,transparent),var(--k));transition:width .2s linear}
  .mt-pic{display:block;width:100%;height:auto;margin:6px 0 4px}.mt-pic text{fill:#8a94a8;font-size:9px;text-anchor:middle}.mt-pic text.sg{fill:#37e6ff;font-weight:700}.mt-pic text.ar{font-size:15px}
  .mt.ready .mt-sig,.mt.trade .mt-sig{animation:tzb-beat .9s ease-in-out infinite}
  .mt-ch{display:flex;flex-wrap:wrap;gap:4px}.mt-ch span{padding:2px 7px;border-radius:999px;font-size:10px;font-weight:650;color:var(--mut);background:var(--s1);border:1px solid var(--line);font-variant-numeric:tabular-nums}
  .mt-ch span.ok{color:var(--tx);border-color:color-mix(in srgb,var(--k) 55%,transparent);background:color-mix(in srgb,var(--k) 16%,transparent)}
  .mt-f{margin-top:5px;font-size:10px;color:var(--mut);line-height:1.35}
  .mt-w{margin-top:6px;padding-top:5px;border-top:1px solid rgba(255,255,255,.08);font-size:11px;color:var(--mut);line-height:1.4}.mt-w b{color:#cdd3e1;font-weight:650}.mt-w.ok b{color:var(--up)}
  .foot{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-top:6px}.foot .dg{flex:none}
  .lnk{all:unset;cursor:pointer;color:var(--mut);font-size:11px;text-decoration:underline;text-underline-offset:2px;transition:color .2s}.lnk:hover{color:#fff}
  .dg{position:relative}.dg>summary{margin:0}.dg[open]{flex-basis:100%}.foot:has(.dg[open]){flex-wrap:wrap}.dg .diag{margin-top:4px}
  .grp{margin:0 0 6px;border:1px solid var(--line);border-radius:12px;background:var(--s1);overflow:hidden;transition:border-color .2s}.grp[open]{border-color:rgba(23,168,255,.4)}
  .grp>summary{padding:8px 10px;gap:9px}.grp>summary::before{order:3;margin-left:auto;margin-right:2px}
  .grp>summary i{flex:none;width:26px;height:26px;border-radius:8px;display:grid;place-content:center;font-style:normal;font-size:13px;background:rgba(23,168,255,.16);color:#a5e4ff}
  .grp>summary span{min-width:0;display:block}.grp>summary b{display:block;color:var(--tx);font-size:12px;font-weight:700}.grp>summary small{display:block;font-size:10px;color:var(--mut);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .grp>div{padding:2px 10px 10px;border-top:1px solid var(--line)}
  .grp h5{margin:10px 0 2px;font-size:9.5px;font-weight:750;letter-spacing:.09em;text-transform:uppercase;color:#17a8ff}
  .fr:has(>input[type=checkbox]){grid-template-columns:minmax(0,1fr) auto}.fr.col{grid-template-columns:minmax(0,1fr);gap:5px}.fr select.wide,.btn.wide{width:100%;margin-top:6px}
  .pick{display:flex;flex-wrap:wrap;gap:4px}
  .pick button{all:unset;box-sizing:border-box;flex:1 1 auto;min-width:44px;text-align:center;cursor:pointer;padding:5px 9px;border-radius:8px;font-size:11px;font-weight:650;line-height:1.25;color:#aab3c5;background:rgba(255,255,255,.04);border:1px solid var(--line);transition:background .2s,color .2s,border-color .2s,transform .15s}
  .pick button:hover{color:#fff;border-color:rgba(23,168,255,.55)}.pick button:active{transform:scale(.97)}.pick button:focus-visible{outline:2px solid var(--acc);outline-offset:1px}
  .pick button.on{color:#fff;background:rgba(23,168,255,.24);border-color:var(--acc)}
  .pick{padding-top:3px}.pick button:disabled,.pick button:disabled:hover{position:relative;cursor:not-allowed;color:#5c6477;background:rgba(255,255,255,.02);border-color:var(--line);transform:none}.pick .lk{position:absolute;top:-7px;right:8px;font-style:normal;font-size:12px}
  .fr{display:grid;grid-template-columns:minmax(0,1fr) 124px;align-items:center;gap:8px;padding:5px 0;border-top:1px solid var(--line)}.fr:first-child{border-top:0}
  .fr>span{color:#c3cbda;font-size:11.5px;font-weight:600;line-height:1.25}.fr>span small{display:block;color:var(--mut);font-weight:500;font-size:10px}
  .fr select,.fr input:not([type=checkbox]){width:100%}.fr input[type=checkbox]{justify-self:end}
  .pn.fresh{animation:tzb-swap .45s var(--ease)}
  .w.scanning:not(.live){border-color:rgba(23,212,255,.5);animation:tzb-glint 3s ease-in-out infinite}
  @keyframes tzb-glint{0%,100%{box-shadow:0 14px 44px rgba(0,0,0,.6),0 0 0 0 rgba(23,212,255,0)}50%{box-shadow:0 14px 44px rgba(0,0,0,.6),0 0 22px 1px rgba(23,212,255,.22)}}
  .beam{position:fixed;left:96px;right:300px;top:118px;bottom:40px;z-index:2146999990;pointer-events:none;overflow:hidden;opacity:0}
  .beam.sweep{opacity:1}
  .beam i{position:absolute;left:0;right:0;top:0;height:2px;opacity:0;background:linear-gradient(90deg,rgba(23,212,255,0),rgba(23,212,255,.9) 12%,rgba(191,243,255,1) 50%,rgba(23,212,255,.9) 88%,rgba(23,212,255,0));box-shadow:0 0 14px 2px rgba(23,212,255,.55),0 0 40px 8px rgba(23,212,255,.18)}
  .beam.sweep i{animation:tzb-scan 1.5s cubic-bezier(.45,.05,.55,.95) 2 both}
  @keyframes tzb-scan{0%{top:0;opacity:0}12%{opacity:1}88%{opacity:1}100%{top:calc(100% - 2px);opacity:0}}
  .toasts{position:fixed;left:50%;top:84px;transform:translateX(-50%);z-index:2147483600;pointer-events:none;display:flex;flex-direction:column;align-items:center;gap:8px}
  .toast{display:flex;align-items:center;gap:12px;padding:10px 20px 10px 10px;min-width:260px;border-radius:999px;color:#fff;background:linear-gradient(180deg,rgba(13,24,36,.97),rgba(6,11,17,.98));border:1px solid rgba(255,255,255,.12);box-shadow:0 14px 40px rgba(0,0,0,.55),0 0 0 1px rgba(0,0,0,.4);animation:tzb-in .5s var(--ease) both}
  .toast.out{animation:tzb-out .45s ease-in both}
  .toast .ti{flex:none;display:grid;place-items:center;width:34px;height:34px;border-radius:50%;font-size:17px;font-weight:800;background:var(--up);color:#06231a;box-shadow:0 0 0 0 rgba(61,220,31,.5);animation:tzb-ripple 1.6s ease-out .3s 2}
  .toast.dn .ti{background:var(--dn);color:#2b0a0c;box-shadow:0 0 0 0 rgba(255,92,100,.5)}.toast.draw .ti{background:#8a94a8;color:#10131a}
  .toast b{white-space:nowrap;display:block;font-size:14px;font-weight:750;letter-spacing:-.01em}.toast small{display:block;margin-top:1px;font-size:11.5px;color:#9aa4b8}
  @keyframes tzb-in{from{opacity:0;transform:translateY(-18px) scale(.94)}to{opacity:1;transform:none}}
  @keyframes tzb-out{to{opacity:0;transform:translateY(-12px) scale(.96)}}
  @keyframes tzb-ripple{0%{box-shadow:0 0 0 0 rgba(61,220,31,.55)}100%{box-shadow:0 0 0 14px rgba(61,220,31,0)}}
  .toast.dn .ti{animation-name:tzb-rippled}@keyframes tzb-rippled{0%{box-shadow:0 0 0 0 rgba(255,92,100,.55)}100%{box-shadow:0 0 0 14px rgba(255,92,100,0)}}
  @media (prefers-reduced-motion:reduce){:host(.sys) *,:host(.sys) *::before,:host(.sys) *::after{animation-duration:.001s!important;animation-iteration-count:1!important;transition-duration:.001s!important}:host(.sys) .scan i{animation:none}}
  `;

  const TABS = [['bot', 'Bot'], ['pairs', 'Pairs'], ['ind', 'Indicators'], ['set', 'Settings']];
  let host, root, bodyEl;
  function mount() {
    if (host) return;
    host = document.createElement('div'); host.id = 'tzb-host';
    root = host.attachShadow({ mode: 'open' });
    const tabsHtml = TABS.map(([id, t]) => `<button class="tab" data-a="tab" data-v="${id}">${t}</button>`).join('');
    root.innerHTML = `<style>${CSS}</style><div class="w" id="w"><div class="h" id="h"><canvas class="logo" aria-hidden="true"></canvas><b>Trad<em>z</em>en Bot</b><span class="chip" id="chip"></span><span class="dot" id="dot"></span><span class="sp"></span><span class="mini" data-live="mini" title="Time left in the current candle"></span><button class="ib" id="min" title="Minimise" aria-label="Minimise">▾</button></div><div class="fold"><div class="inner"><div class="tabs" id="tabs">${tabsHtml}<i class="ind" id="ind"></i></div><div id="c"></div></div></div><div class="fx" id="fx"></div></div><div class="beam" id="beam"><i></i></div><div class="toasts" id="toasts"></div>`;
    document.documentElement.appendChild(host);
    if (window.TZB_MARK) window.TZB_MARK(root.querySelector('canvas.logo'));
    const w = root.getElementById('w'), h = root.getElementById('h');
    try { w.animate([{ opacity: 0, transform: 'translateY(12px) scale(.97)' }, { opacity: 1, transform: 'none' }], { duration: 450, easing: 'cubic-bezier(.2,.8,.2,1)' }); } catch (_) { /* no animation support: it just appears */ }
    w.style.left = S.ui.x + 'px'; w.style.top = S.ui.y + 'px';
    let drag = null;
    h.addEventListener('mousedown', (e) => { if (e.target.closest('button')) return; drag = { dx: e.clientX - w.offsetLeft, dy: e.clientY - w.offsetTop }; e.preventDefault(); });
    window.addEventListener('mousemove', (e) => { if (drag) { S.ui.x = Math.max(0, Math.min(innerWidth - 80, e.clientX - drag.dx)); S.ui.y = Math.max(0, Math.min(innerHeight - 40, e.clientY - drag.dy)); w.style.left = S.ui.x + 'px'; w.style.top = S.ui.y + 'px'; } });
    window.addEventListener('mouseup', () => { if (drag) { drag = null; store.set({ ui: S.ui }); } });
    root.getElementById('min').addEventListener('click', () => { S.ui.min = !S.ui.min; store.set({ ui: S.ui }); render(true); });
    bodyEl = root.getElementById('c');
    bodyEl.addEventListener('click', onClick);
    root.getElementById('tabs').addEventListener('click', onClick);
    bodyEl.addEventListener('change', onChange);
    bodyEl.addEventListener('input', (e) => { if (e.target.dataset && e.target.dataset.paste !== undefined) S.paste = e.target.value; });
    bodyEl.addEventListener('input', (e) => { if (e.target.dataset && e.target.dataset.find !== undefined) { S.pairQuery = e.target.value; paintPairList(); } });
    for (const kind of ['keydown', 'keypress', 'keyup']) bodyEl.addEventListener(kind, (e) => {
      if (!e.target.dataset || e.target.dataset.find === undefined) return;
      e.stopPropagation();                                                      // (Quotex's own keyboard shortcuts must not act on what is typed here)
      if (kind !== 'keydown') return;
      if (e.key === 'Enter') { const first = bodyEl.querySelector('[data-plist] [data-a="pick"]'); if (first && keyOf(S.pairQuery)) first.click(); }
      if (e.key === 'Escape') { S.pairQuery = ''; e.target.value = ''; paintPairList(); }
    });
    bodyEl.addEventListener('toggle', (e) => { const d = e.target; if (d && d.dataset && d.dataset.d) { S.open[d.dataset.d] = d.open; const ks = Object.keys(S.open); if (ks.length > 300) delete S.open[ks[0]]; } }, true);   // a section you opened stays open when the panel redraws
    bodyEl.addEventListener('click', (e) => {                        // Settings: one section open at a time (on your tap: a redraw also says "toggle")
      const head = e.target.closest('details.grp > summary'), d = head && head.parentElement;
      if (!d || d.open) return;                                      // (d.open: this tap shuts it)
      const others = [...bodyEl.querySelectorAll('details.grp[open]')];
      others.forEach((o) => { o.open = false; S.open[o.dataset.d] = false; });
      S.open[d.dataset.d] = true;
      if (others.length && head.scrollIntoView) setTimeout(() => head.scrollIntoView({ block: 'nearest' }), 0);     // (the one above has folded: this heading stays in sight)
    });
  }

  // Sections of the settings: a heading starts a section; the first one is open, the others fold away.
  const FIELDS = [
    ['h', 'How it trades'], ['mode', 'Mode', 'sel', [['confirm', 'Ask me for each trade'], ['auto', 'Fully automatic']]],
    ['stakeKind', 'Stake', 'sel', [['fixed', 'Fixed amount'], ['percent', '% of balance'], ['advice', 'Money management advice']]],
    ['stake', 'Fixed stake', 'num'], ['stakePct', 'Stake % of balance', 'num'], ['maxStake', 'Hard cap per trade', 'num'], ['maxStakePct', 'Cap % of balance', 'num'],
    ['expiry', 'Expiry', 'sel', [['candle', 'Until the signal candle ends'], ['fixed', 'Fixed seconds']]], ['expirySec', 'Fixed expiry (s)', 'num'], ['maxLate', 'Latest entry (s after signal)', 'num'],
    ['h', 'Which signals'], ['proof', 'Proof needed', 'sel', [['off', 'None (testing only)'], ['breakeven', 'Record above break-even'], ['proven', 'Proven (low end above break-even)']]],
    ['minSample', 'Min settled trades', 'num'], ['minPayout', 'Min payout %', 'num'], ['tiers', 'Tiers', 'sel', [['A', 'A only'], ['AB', 'A and B']]], ['otc', 'OTC pairs', 'bool'], ['live', 'Real-market pairs', 'bool'],
    ['allow', 'Only these pairs (comma list)', 'text'], ['block', 'Never these pairs', 'text'],
    ['h', 'Limits (per day, per account)'], ['maxTrades', 'Max trades (0 = off)', 'num'], ['maxLosses', 'Stop after losses in a row', 'num'], ['dailyLoss', 'Stop at loss of', 'num'], ['dailyTarget', 'Stop at profit of', 'num'],
    ['cooldown', 'Seconds between trades', 'num'], ['followGuard', 'Obey the Trading guard', 'bool'],
  ];

  const isOpen = (key, dflt) => (key in S.open ? !!S.open[key] : dflt);
  const det = (key, title, inner, dflt, cls = '') => `<details class="${cls}" data-d="${esc(key)}" ${isOpen(key, dflt) ? 'open' : ''}><summary>${title}</summary><div>${inner}</div></details>`;
  /** a time that keeps counting without redrawing the panel: painted every second by paintLive() */
  const agoSpan = (t) => `<span data-ago="${+t || 0}"></span>`;
  /** what the chart is on: read from the page (exact and live), else what the server saw the Sniffer report; null when neither is known */
  /** A name on the page as Quotex's code ("NZD/JPY (OTC)" is NZDJPY_otc, "Gold (OTC)" is XAUUSD_otc): from Quotex's own list, else spelled from the name (right for currency pairs). */
  const listed = (p) => (window.TZB_BOOK && window.TZB_BOOK.symbolOf ? window.TZB_BOOK.symbolOf(p) : null);
  const symbolFor = (p) => listed(p) || String(p).replace(/\s*\(OTC\)\s*/i, '').replace(/[^A-Za-z0-9]/g, '') + (/\(OTC\)/i.test(p) ? '_otc' : '');
  /** The pair on the page as the server names it. */
  const pageSymbol = () => { const p = snapshot(false).pair; return p ? symbolFor(p) : null; };
  const chartNow = () => { const p = snapshot(false).tf; if (p) return p; const c = S.ctx.chart; return c && c.tf ? c.tf : null; };
  const candleTf = () => { const t = chartNow(); return t >= 5 && t <= 86400 ? t : 60; };           // the candle really on the chart (15 s, 1 min, ...); 1 min until the chart is known
  const mmss = (s) => { s = Math.max(0, Math.ceil(s)); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };

  /** Today's numbers for this account (the "reset" below only restarts the counter on screen: the daily limits still count the whole day). */
  function statsHtml() {
    const from = S.ui.statsFrom || 0, led = from ? S.ledger.filter((x) => x.ts >= from) : S.ledger;
    const t = C.todayStats(led, S.cfg.account, nowS()), p = S.current && S.current.d && S.current.d.payout, snap = snapshot(false), be = C.breakEven(p || snap.payout || (S.current && S.current.ev && S.current.ev.payout) || 85), n = t.wins + t.losses;
    const net = (t.net > 0 ? '+' : '') + C.money(t.net);
    return `<div class="card stats stg" style="--i:3"><div class="grid g3"><div>Won / lost<b>${t.wins} / ${t.losses}</b></div><div>Win rate<b>${t.winRate === null ? '-' : C.pct(t.winRate, 1)}</b><em>need ${C.pct(be, 1)}</em></div><div>Result<b class="${t.net > 0 ? 'tone-win' : t.net < 0 ? 'tone-bad' : ''}">${net}</b></div></div>${n < 100 ? `<div class="note">Too early to judge: ${n} of 100 trades.</div>` : ''}</div>`;
  }

  /** The run in figures, at the payout of the pair on screen: each trade's stake, what the run makes if that one wins, and what stops it from going through. */
  function recoveryHtml(a) {
    const snap = snapshot(false), base = firstStake(a, snap);
    if (!base) return '<div class="card sm mut">The first stake is not known yet, so the recovery stakes cannot be worked out.</div>';
    const pay = snap.payout >= 1 && snap.payout <= 100 ? snap.payout : (a.minPayout >= 1 ? a.minPayout : 70), plan = C.ladderPlan(a, base, pay), name = C.recoveryName(a);
    const signed = (v) => (v > 0 ? `<b class="tone-win">+${C.money(v)}</b>` : v < 0 ? `<b class="tone-bad">${C.money(v)}</b>` : '<b class="mut">0.00</b>');
    let h = `<div class="card sm"><div class="mut">At ${Math.round(pay)}% payout${snap.pair ? ' (' + esc(snap.pair) + ')' : ''}:</div><div class="lt"><span class="mut">Trade</span><span class="mut">Stake</span><span class="mut">If it wins</span>`
      + plan.map((r) => `<span>${r.step ? name + ' ' + r.step : 'First'}</span><span>${C.money(r.stake)}</span><span>${signed(r.ifWin)}</span>`).join('')
      + `</div><div class="tone-bad">All ${plan.length} lose: -${C.money(plan[plan.length - 1].spent)}${C.noLimit(a) ? ', and it goes on' : ''}</div></div>`;
    const w = worstRun(a, snap), warn = [], endless = C.noLimit(a);
    if (w && endless) {
      // how many recovery steps the balance really covers, at the lowest payout this account takes (the cap per trade does not apply to them)
      let fit = 0;
      for (const r of w.plan.slice(1)) { if (snap.balance && r.spent > snap.balance) break; fit = r.step; }
      warn.push(`<b>No limit can lose your whole balance.</b> "Hard cap per trade" does not hold back recovery stakes here. At ${w.low}% payout your balance covers ${fit === w.plan.length - 1 ? 'at least ' + fit : fit} recovery step${fit === 1 ? '' : 's'}; then the bot waits and keeps the run.`);
      if (a.maxLosses) warn.push(`"Pause after losses" is ${a.maxLosses}: the run pauses there for the day. Set 0 for no pause.`);
      if (a.dailyLoss) warn.push(`Your daily loss limit (${C.money(a.dailyLoss)}) also pauses the run.`);
    } else if (w) {
      if (w.biggest > a.maxStake || (snap.balance && w.biggest > snap.balance * a.maxStakePct / 100)) warn.push(`At your lowest payout (${w.low}%) a step needs ${C.money(w.biggest)}, above your cap per trade: that step will not be taken.<button class="btn warn" style="margin-top:5px" data-a="fitcap">Raise the cap to ${Math.ceil(w.biggest)}</button>`);
      if (a.maxLosses && a.maxLosses <= a.mtgSteps) warn.push(`"Pause after losses" is ${a.maxLosses}, so the run stops before step ${a.maxLosses}.`);
      if (a.dailyLoss && w.total > a.dailyLoss) warn.push(`A full losing run (${C.money(w.total)}) is more than your daily loss limit.`);
      if (snap.balance && w.total > snap.balance) warn.push(`Your balance (${C.money(snap.balance)}) does not cover a full losing run (${C.money(w.total)}).`);
      if (a.recovery === 'fib' && plan.some((r) => r.ifWin < 0)) warn.push('Fibonacci does not win everything back: see the red figures.');
    }
    return h + warn.map((t) => `<div class="banner warn">${t}</div>`).join('');
  }

  /** The strategy drop-down (only strategies made available to the bot on the Strategies page; live first, then paper). One at a time, or None. */
  function stratSelect(a, cls = 'strat') {
    const order = { live: 0, paper: 1 };
    const list = Object.entries(S.known).map(([id, v]) => ({ id, name: v.name, status: v.status })).sort((x, y) => (order[x.status] ?? 2) - (order[y.status] ?? 2) || x.name.localeCompare(y.name));
    const gone = a.strategies.filter((k) => !S.known[k]);
    const opt = (x) => `<option value="${esc(x.id)}" ${a.strategies.includes(x.id) ? 'selected' : ''}>${esc(x.name)}${x.status ? ' · ' + esc(x.status) : ''}</option>`;
    const grp = (label, items) => (items.length ? `<optgroup label="${label}">${items.map(opt).join('')}</optgroup>` : '');
    return { list, html: `<select class="${cls}" data-strat aria-label="Strategy the bot follows"><option value="" ${a.strategies.length ? '' : 'selected'}>None: trades nothing</option>${grp('Live', list.filter((x) => x.status === 'live'))}${grp('Paper (demo only)', list.filter((x) => x.status === 'paper'))}${grp('Other', list.filter((x) => x.status !== 'live' && x.status !== 'paper'))}${gone.map((k) => `<option value="${esc(k)}" selected>${esc(k)} · no longer available</option>`).join('')}</select>` };
  }
  /** The one card about now: the pair, what a trade on it would use, what the bot is doing with it, one clock and the last signal. Each fact is said once. */
  function heroHtml(a, snap) {
    const tf = candleTf(), state = stateOf(), open = [...S.ledger].reverse().find((t) => t.status === 'open' && t.expireAt);
    const sname = a.strategies[0] && S.known[a.strategies[0]] ? S.known[a.strategies[0]].name : null;
    const pay = snap.payout >= 1 && snap.payout <= 100 ? Math.round(snap.payout) : null, lowPay = pay !== null && pay < a.minPayout;
    const stake = a.stakeKind === 'fixed' ? C.money(a.stake) : a.stakeKind === 'percent' ? a.stakePct + '%' : 'by advice';
    // a trade or a signal is named only when it is about another pair than the one at the top
    const elsewhere = (sym, name) => (sym && snap.pair ? sym !== symbolFor(snap.pair) : !!name && name !== snap.pair);
    const bits = [sname ? esc(sname) : '', a.mode === 'auto' ? 'Auto' : 'Ask me', open ? '' : 'stake ' + stake,
      a.recovery === 'off' ? '' : C.recoveryName(a) + ' ' + (C.noLimit(a) ? '∞' : a.mtgSteps), a.expiry === 'candle' ? '' : a.expirySec + ' s expiry',
      snap.balance !== null ? `<span title="Balance on this page">bal ${C.money(snap.balance)}</span>` : ''].filter(Boolean).map((x) => `<i>${x}</i>`).join(' · ');
    let h = `<div class="card hero pc stg" style="--i:1"><div class="row"><div class="pn ${S.pairFresh ? 'fresh' : ''}" title="The pair open on this page">${snap.pair ? esc(snap.pair) : '<span class="mut">No pair detected</span>'}</div><span class="pay ${lowPay ? 'low' : ''}" title="${lowPay ? 'Below your lowest payout: signals on this pair are skipped' : 'Payout'}">${pay ? '+' + pay + '%' : 'payout –'}</span></div>
      <div class="meta">${snap.pair ? trendTag(freshRead(snap.pair)) : ''}${bits}</div>`;
    // ---- now: the robot's face, then the open trade and its own clock, else what the bot is doing and the candle's clock
    const faced = `<div class="faced">${window.TZB_FACE ? '<span class="botface" data-face></span>' : ''}<div class="fw">`;
    if (open) {
      const up = open.side === 'CALL';
      h += `<div class="now">${faced}<div class="row"><span class="act ${up ? 'up' : 'dn'}">${up ? '▲' : '▼'} ${esc(open.side)}<span class="amt">${C.money(open.stake)}</span></span><span class="tm"><small>${state[0]}</small><span class="clock" data-live="left" data-t1="${open.expireAt}"></span></span></div>${elsewhere(open.symbol, open.name) ? `<div class="msg">on ${esc(open.name || open.symbol)}</div>` : ''}<div class="bar tt ${up ? '' : 'd'}"><i data-live="fill" data-t0="${open.ts}" data-t1="${open.expireAt}"></i></div></div></div>`;
    } else h += `<div class="now">${faced}<div class="row"><span class="act st ${state[1]}">${state[0]}</span><span class="tm"><small>${tfLabel(tf)} candle</small><span class="clock" data-live="cleft"></span></span></div><div class="bar"><i data-live="cfill"></i></div></div></div>`;
    // ---- the status words, unless the card already says them
    const cur = S.current, ex = cur && (cur.d.explain || C.explain(cur.ev, cur.ev.payout)), said = S.status.text || '', tone = S.status.tone;
    const again = /^(Waiting for a signal…|Stopped\.)$/.test(said) || (open && (tone === 'open' || tone === 'work')) || (cur && cur.d.action !== 'trade' && cur.d.why && said.endsWith(cur.d.why)) || (S.result && (tone === 'win' || tone === 'bad') && said.startsWith(S.result.status.toUpperCase()));
    if (open && !open.confirmed) h += '<div class="msg">Placed: waiting for the broker to confirm.</div>';
    if (said && !again) h += `<div class="msg">${esc(said)}</div>`;
    if (S.result) h += `<div class="res tone-${S.result.status === 'win' ? 'win' : 'bad'}">${S.result.status.toUpperCase()} ${S.result.net >= 0 ? '+' : ''}${C.money(S.result.net || 0)}${S.result.name && S.result.name !== snap.pair ? ' · ' + esc(S.result.name) : ''}</div>`;
    h += '</div>';
    // ---- the last signal. The one behind the open trade is that trade: its side and pair are not said again
    if (cur) {
      const up = ex.side === 'CALL', taken = cur.d.action === 'trade', ofTrade = !!(open && taken && String(open.sig) === String(cur.ev.id));
      const who = [ofTrade ? '' : `<b class="${up ? 'up' : 'dn'}">${up ? '▲ CALL' : '▼ PUT'}</b>${elsewhere(cur.ev.symbol, cur.ev.name) ? ' ' + esc(cur.ev.name || cur.ev.symbol) : ''}`,
        cur.ev.strategy && cur.ev.strategy !== sname ? esc(cur.ev.strategy) : '', 'tier ' + esc(cur.ev.tier || '?'), cur.ev.strength ? 'strength ' + Math.round(+cur.ev.strength) : '', agoSpan(cur.at)].filter(Boolean).map((x) => `<i>${x}</i>`).join(' · ');
      h += `<div class="sig"><div class="row"><span class="mut sm">${who}</span>${ofTrade ? '' : `<span class="tag ${taken ? 't' : 's'}">${taken ? 'TRADE' : 'SKIPPED'}</span>`}</div>${taken ? '' : `<div class="sm tone-ask">${esc(cur.d.why)}</div>`}</div>`;
    }
    // ---- the long words are folded away until asked for; what stops the bot from reading the chart (or from watching anything) stays in sight
    const why = cur ? `<div class="why">${esc(ex.text)}</div>` : '';
    let check = '';
    if (!sname) h += '<div class="watch">No strategy picked, so nothing is watched. <button class="lnk" data-a="tab" data-v="set">Choose one in Settings</button></div>';
    else {
      const blind = S.cfg.enabled && S.judge && !S.judge.ok;
      if (blind) h += `<div class="watch">${judgeText()}</div>`;
      check = `<div class="watch">${S.rx.n} signal${S.rx.n === 1 ? '' : 's'} so far${S.rx.n ? ` (${S.rx.mine} yours)` : ''}.${blind ? '' : judgeText()}${open && open.confirmed ? '<div>Open trade: the broker confirmed it.</div>' : ''}</div>`;
    }
    if (why || check) h += det('strip', 'Details', why + check, false, 'more');
    return h + '</div>';
  }

  function diagHtml(a) {
    const ct = chartNow(), pageTf = snapshot(false).tf, tfSrc = pageTf ? ' - read from the chart on this page' : ct ? ' - from the server: this page\'s chart label could not be read' + (() => { let l = []; try { l = page.chartLabels(); } catch (_) { /* none */ } return l.length ? ' (labels seen: ' + esc(l.join(', ')) + ')' : ' (no "15s" / "1m" label found)'; })() : '', chartTxt = ct ? ([15, 30, 60, 300, 900].includes(ct) ? (a.followChart ? 'following ' : 'seen ') + tfLabel(ct) : tfLabel(ct) + ' (the server makes signals for 15 s, 30 s, 1, 5 and 15 minute candles only, so the chart is not used to filter)') : 'not known yet (reload this Quotex tab)';
    const feedOk = S.feedAge !== undefined && S.feedAge !== null && S.feedAge <= 90;
    const k = a.strategies[0], x = k && S.activity[k];
    const dot = !S.activityAt && S.feedAge === undefined ? 'a' : !feedOk ? 'r' : (k && !(x && x.n)) ? 'a' : 'g';
    const strat = a.strategies.length ? esc(followed().join(', ')) : '<b class="tone-ask">none picked: the bot will not trade</b>';
    return `<details class="dg" data-d="diag" ${isOpen('diag', false) ? 'open' : ''}><summary><span class="pill ${dot}"></span> Diagnostics</summary><div class="diag card">
      <div>Strategy: ${strat}</div><div>Chart timeframe: ${chartTxt}${tfSrc}</div><div>${histText()}</div><div>${reportText()}</div><div>${ownFeedText()}</div><div>Signal feed: ${feedText()}</div><div>${serverSaw() || 'Server: no strategy picked'}</div>
      <div>Reached the bot: ${S.rx.n} signal${S.rx.n === 1 ? '' : 's'}${S.rx.n ? ' (last ' + agoSpan(S.rx.last) + (typeof S.rx.lag === 'number' ? ', ' + S.rx.lag.toFixed(1) + ' s after the server made it' : '') + '), of your strategy: ' + S.rx.mine : ''}</div></div></details>`;
  }

  /** what the bot is doing, in one or two words */
  function stateOf() {
    const open = S.ledger.some((t) => t.status === 'open' && t.expireAt && t.expireAt > nowS() - 5);
    if (S.killed) return ['Stopped', 'bad']; if (!S.cfg.enabled) return ['Stopped', 'idle'];
    if (S.awaiting) return ['Your move', 'ask']; if (S.busyExec) return ['Placing…', 'work']; if (open) return ['In trade', 'open'];
    if (S.ledger.some((t) => t.status === 'open' && t.account === S.cfg.account)) return ['Awaiting result', 'open'];      // over by the clock, not yet by Quotex: nothing new is taken
    if (paused()) return ['Paused', 'bad'];
    if (S.cfg.tradesPaused) return ['Trades paused', 'ask'];
    return acct().strategies.length ? ['Scanning', 'scan'] : ['No strategy', 'ask'];
  }

  function botHtml() {
    const kind = S.cfg.account, a = acct(), snap = snapshot(false), live = kind === 'live', armed = S.armedUntil + S.skew > nowS();
    let h = '';
    if (S.killed) h += `<div class="banner bad">STOPPED: ${esc(S.killed)}<button class="btn warn" style="margin-top:6px" data-a="resume">I have checked it: Resume bot</button></div>`;
    if (!S.conn.ok && S.conn.ok !== null) h += `<div class="banner warn">Cannot reach Tradzen: ${esc(S.conn.err || 'no answer')}. Open the extension popup to set the address and token.</div>`;
    const why = !S.killed && paused();
    if (why) h += `<div class="banner bad">NOT TRADING: ${esc(why)}${live ? '' : '<button class="btn warn" style="margin-top:6px" data-a="testing">Keep trading (demo testing)</button>'}</div>`;
    else if (a.testing) h += '<div class="flag">Demo testing: day limits are off</div>';
    h += holdHtml();
    if (document.hidden) h += '<div class="banner warn">This tab is in the background. The bot may be late; keep Quotex in front.</div>';
    const pa = snap.account;
    if (pa !== kind) {
      h += `<div class="acc no stg" style="--i:1">${pa ? `✗ This page is on the ${pa.toUpperCase()} account` : '✗ Cannot tell which account this page is on'}</div>${!pa && snap.accountWhy ? `<div class="mut sm" style="margin:-3px 0 7px">${esc(snap.accountWhy)}</div>` : ''}`;
      const u = page.otherAccountUrl(kind); if (u) h += `<button class="btn stop" style="margin-bottom:7px" data-a="goto" data-v="${esc(u)}">Open the ${kind.toUpperCase()} account page</button>`;
    }
    h += heroHtml(a, snap);
    h += '<div class="meter" data-meter></div>';
    const lad = ladderNow();
    if (lad.step) {
      const at = (snap.payout >= 1 && snap.payout <= 100 ? Math.round(snap.payout) : 0) || a.minPayout || 70;
      const want = C.recoveryStake(a, lad.step, lad.owed, lad.base, at), next = C.noLimit(a) && ceiling() ? Math.min(want, ceiling()) : want, short = C.noLimit(a) && snap.balance !== null && next > snap.balance;
      h += `<div class="banner ${short ? 'bad' : 'warn'}">${C.recoveryName(a)} step ${lad.step}${C.noLimit(a) ? ' (no limit)' : ' of ' + a.mtgSteps}: ${C.money(lad.owed)} lost so far, next stake ${C.money(next)} at ${at}%.${next < want ? ' That is the most Quotex takes in one trade, so a win takes back part of it.' : ''}${short ? (a.testing ? ' That is more than your balance, so the next signal starts again from the first stake.' : ' That is more than your balance: no trade until you press Start over or add funds.') : ''} <button class="lnk" data-a="ladderreset">Start over</button></div>`;
    }
    if (S.awaiting) {
      const p = S.awaiting.plan;
      h += `<button class="btn go" data-a="take">Take trade ${p.d.side} · ${C.money(p.stake)}${p.d.step ? ' (' + C.recoveryName(a) + ' ' + p.d.step + ')' : ''} · ${p.sec}s  (<span data-cd="${S.awaiting.until}"></span>s left)</button><button class="btn stop" style="margin:5px 0 7px" data-a="drop">Skip this one</button>`;
    }
    h += statsHtml();
    if (live) {
      h += armed ? `<div class="banner warn">REAL MONEY armed until ${new Date((S.armedUntil) * 1000).toLocaleTimeString()}. <button class="ib" data-a="disarm">Disarm</button></div>` : '<button class="btn warn" data-a="arm" style="margin-bottom:6px" title="Real money is not armed yet: arm it to allow trades">Arm real-money trading…</button>';
    }
    h += autoHtml(a);
    h += `<div class="row ctl stg" style="--i:4"><button class="btn ${S.cfg.enabled ? 'stop' : 'go'}" data-a="toggle" ${live && !armed && !S.cfg.enabled ? 'disabled' : ''}>${S.cfg.enabled ? 'Stop bot' : 'Start bot'}</button><button class="btn dang kill" data-a="kill" title="Stops everything immediately">KILL</button></div>`;
    h += `<div class="row ctl"><button class="btn ghost ${S.cfg.tradesPaused ? 'on' : ''}" data-a="trades" aria-pressed="${!!S.cfg.tradesPaused}" title="${S.cfg.tradesPaused ? 'Let the bot place trades again' : 'Keep watching and scanning, place no trade'}">${S.cfg.tradesPaused ? '▶ Resume trades' : '⏸ Pause trades'}</button>${PV ? `<button class="btn ghost" data-a="preview" title="Our chart with demand / supply zones and signal candles, laid over the Quotex chart">${previewOn() ? 'Hide zones' : 'Show zones'}</button>` : ''}</div>`;
    h += `<div class="foot"><button class="lnk" data-a="resetstats" title="Restarts the counter on screen. The daily limits still count the whole day.">Reset win rate</button>${diagHtml(a)}</div>`;
    return h;
  }

  /** Every pair tab open on Quotex, the strongest trend first. A row moves the chart there. */
  const freshRead = (name) => { const r = readOf(name); return r && nowS() - r.at < listKeep(r.tf) ? r : null; };          // (the top card never shows an old trend as now's)
  /** The Pairs tab: the search box and the pairs you searched for lately stay at the top; the list under them is redrawn as you type. */
  function pairsHtml() {
    const tabs = page.tabs(), recent = (S.ui.recentPairs || []).map((name) => tabs.find((t) => page.sameName(t.name, name))).filter(Boolean);
    const chips = recent.map((t) => {
      const r = readOf(t.name), way = !r || !r.trend ? '' : r.trend > 0 ? 'up' : 'dn';
      return `<button data-a="pick" data-recent data-v="${esc(t.name)}" class="${way}">${esc(t.name.replace(/[()]/g, ''))}${way ? (way === 'up' ? ' ▲' : ' ▼') : ''}</button>`;
    }).join('');
    return (tabs.length ? `<div class="findbar"><input type="search" data-find placeholder="Search pairs…" aria-label="Search pairs" autocomplete="off" spellcheck="false" value="${esc(S.pairQuery || '')}">`
      + (chips ? `<div class="recent" role="group" aria-label="Recently searched">${chips}</div>` : '') + '</div>' : '') + `<div data-plist>${pairListHtml()}</div>`;
  }
  /** Only the list under the search box, so typing is never interrupted. */
  function paintPairList() {
    const box = bodyEl.querySelector('[data-plist]'), html = pairListHtml();
    if (!box || html === listHtml) return;
    listHtml = html; box.innerHTML = html; lastHtml = '';                     // (the next whole redraw must not take the panel for unchanged)
    paintLive();
  }
  function rememberPair(name) {
    S.ui.recentPairs = [name, ...(S.ui.recentPairs || []).filter((x) => !page.sameName(x, name))].slice(0, 8);
    store.set({ ui: S.ui });
  }

  function pairListHtml() {
    const find = keyOf(S.pairQuery);
    const a = acct(), tabs = page.tabs(), here = snapshot(false).pair, traded = new Set(C.switchCandidates(a, tabs, '').map((t) => t.name)), h0 = S.hunt && !S.hunt.check ? S.hunt : null, sort = S.cfg.pairSort;
    const rows = tabs.map((t) => {
      const r = readOf(t.name), why = traded.has(t.name) ? '' : t.payout && t.payout < a.minPayout ? `payout under ${a.minPayout}%` : 'left out by your settings';
      return { ...(r || {}), name: t.name, payout: t.payout || 0, why, read: !!r, unread: r ? null : unreadOf(t.name) };
    });
    const byTrend = !noTrendStrategy(), ranked = [...C.rankPairs(rows.filter((r) => !r.why), byTrend, sort), ...C.rankPairs(rows.filter((r) => r.why), byTrend, sort)];
    const status = h0 ? `Scanning ${h0.total - h0.queue.length} of ${h0.total}${h0.name ? ' (' + esc(h0.name) + ')' : ''}…` : `${rows.filter((r) => r.read).length} of ${rows.length} read. Tap a pair to open it.`;
    const left = h0 ? null : pausedScan();
    const row = (r) => {
      const on = page.sameName(r.name, here), col = r.trend > 0 ? 'up' : r.trend < 0 ? 'dn' : '';
      const sub = [r.payout ? r.payout + '%' : '', r.why || (r.read ? 'read ' + agoSpan(r.at) : r.unread ? 'could not be read: ' + esc(r.unread.why) : 'not read yet'), on ? 'on screen' : ''].filter(Boolean).join(' · ');
      return `<button class="pr ${on ? 'on' : ''} ${r.why ? 'off' : ''}" data-a="pick" data-v="${esc(r.name)}"><span class="pn2"><b>${esc(r.name)}</b><small>${sub}</small></span>`
        + (r.read ? `<span class="tv">${trendTag(r)}<span class="bar2 ${col}" title="Strength ${r.power}%"><i style="width:${r.power}%"></i></span></span>` : '') + '</button>';
    };
    if (find) {                                                                  // searching: just what matches, right under the box
      const found = ranked.filter((r) => keyOf(r.name).includes(find));
      return holdHtml() + (found.length ? found.map(row).join('') : `<div class="card mut">No open pair tab matches “${esc(S.pairQuery)}”.</div>`);
    }
    let h = holdHtml() + (h0 ? '' : (left ? `<button class="btn go" data-a="scanmore" style="margin-bottom:6px">Continue scan (${left.queue.length} left)</button>` : '')
      + `<button class="btn stop" data-a="scan" style="margin-bottom:6px">${left ? 'Scan all again' : 'Scan all pairs now'}</button>`) + `<div class="mut sm" style="margin-bottom:6px">${status}</div>`;
    if (!tabs.length) return h + '<div class="card mut">No pair tabs found on this page. Open some pairs on Quotex.</div>';
    h += `<div class="sorts" role="group" aria-label="Sort the list">${C.PAIR_SORTS.map(([k, l]) => `<button data-a="sort" data-v="${k}" class="${sort === k ? 'on' : ''}" aria-pressed="${sort === k}">${l}</button>`).join('')}</div>`
      + `<div class="mut sm" style="margin-bottom:6px">The bot takes its next ${trendRule() ? 'trending ' : ''}chart from this list, top first.</div>`;
    h += ranked.map(row).join('');
    return h + '<div class="mut sm">The bar is how straight price has moved over the last 30 candles. It ranks charts; it is not a chance of winning.</div>';
  }
  /** "Scan all pairs now": the same look at every tab that the bot makes by itself, and it ends on the best one. */
  function scanNow() {
    if (S.locked || (S.hunt && !S.hunt.check)) return;
    S.hunt = null; S.held = null; S.paused = null;
    if (!/^\d+$/.test(acct().strategies[0] || '')) return setStatus('idle', 'Choose a strategy under Settings first: the scan reads each chart with it.');
    if (S.busyExec || S.awaiting || S.pending || S.ledger.some((t) => t.status === 'open' && t.expireAt > nowS() - 5)) return setStatus('idle', 'A trade is running: scan when it has finished.');
    const from = snapshot().pair, symbol = pageSymbol(), tf = chartNow(), j = S.judge;
    if (!from || !symbol || !tf) return setStatus('idle', 'No chart is detected on this page yet.');
    const tab = page.tabs().find((t) => page.sameName(t.name, from));
    const here = j && j.ok && j.symbol === symbol && j.tf === tf ? noteRead(from, j, window.TZB_BOOK.candles(symbol, tf, 40), tf, tab && tab.payout) : null;
    if (!startHunt(from, 'Scan', here)) return setStatus('idle', 'No other pair tab to scan. Open more pairs on Quotex.');
    S.hunt.manual = true; S.trendScanned = Math.floor(nowS() / tf) * tf;
  }
  /** A pair chosen in the list: the chart goes there, and the bot waits there as it would on any chart. */
  async function pickPair(name) {
    if (S.busyExec || S.awaiting || S.pending || S.switching) return setStatus('idle', 'The bot is busy with the page: try again in a moment.');
    setAside(); S.scan = null; if (S.held) S.held = { on: name };
    S.switching = page.selectPair(name, { add: false });
    let r;
    try { r = await S.switching; } finally { S.switching = null; S.judgedStamp = ''; snapshot(); }
    const tf = chartNow();
    if (tf) S.trendScanned = Math.floor(nowS() / tf) * tf;                  // (your pick is not scanned away from at once)
    setStatus('idle', r.ok ? `Opened ${name}.` : `Could not open ${name}: ${r.why}`);
  }
  /** The chart indicators (indicators-core.js): switched here or in Quotex's own Indicators panel, drawn by indicators.js. */
  function indicatorsHtml() {
    const I = window.TZB_IND;
    if (!I) return '<div class="mut">Reload this tab to load the indicators.</div>';
    return `<div class="log">${I.LIST.map((d) => { const on = I.isOn(d.id); return `<div class="it"><div class="row"><b>${esc(d.name)}</b><button class="btn" data-a="ind" data-v="${d.id}" aria-pressed="${on}">${on ? 'On ✓' : 'Off'}</button></div><small>${esc(d.about)}</small></div>`; }).join('')}</div>
      <div class="mut sm">Drawn on your Quotex chart. The same switches are in Quotex's Indicators panel. They do not place trades, and no edge is proven for any of them.</div>`;
  }
  const activityHtml = () => `<details data-d="set:activity" ${isOpen('set:activity', false) ? 'open' : ''}><summary>Activity log</summary>${logHtml()}</details>`;
  function logHtml() {
    const rows = [...S.decisions].reverse().slice(0, 40);
    if (!rows.length) return '<div class="mut">No signals handled yet.</div>';
    const trades = [...S.ledger].reverse().slice(0, 25);
    return `<div class="log">${rows.map((r, i) => `<div class="it stg" style="--i:${Math.min(i, 8)}"><div class="row"><span><b class="${r.action === 'trade' ? 'tone-win' : 'tone-skip'}">${r.action === 'trade' ? 'TRADE' : 'SKIP'}</b> <span class="${r.side === 'CALL' ? 'up' : 'dn'}">${r.side === 'CALL' ? '▲' : '▼'}</span> ${esc(r.name)}</span><span class="mut sm">${new Date(r.ts * 1000).toLocaleTimeString()}</span></div><small>${esc(r.account)} · ${esc(r.action === 'trade' ? (r.note || '') : r.why)}</small><details data-d="log:${esc(r.sig)}:${esc(r.ts)}" ${isOpen('log:' + r.sig + ':' + r.ts, false) ? 'open' : ''}><summary>why</summary><div class="why">${esc(r.explain)}</div></details></div>`).join('')}</div>
      <h4>Trades</h4><div class="log">${trades.map((t) => `<div class="it"><div class="row"><span>${esc(t.side)} ${esc(t.name)} · ${C.money(t.stake)}</span><b class="${t.status === 'win' ? 'tone-win' : t.status === 'loss' ? 'tone-bad' : ''}">${esc(t.status)}${t.net !== null && t.net !== undefined ? ' ' + (t.net >= 0 ? '+' : '') + C.money(t.net) : ''}</b></div><small>${new Date(t.ts * 1000).toLocaleString()} · ${esc(t.strategy || '')}${t.why ? ' · ' + esc(t.why) : ''}</small></div>`).join('') || '<div class="mut">No trades yet.</div>'}</div>`;
  }

  /** Under the target box: what a % comes to today, and whether the target is being applied at all. */
  function targetHint(a) {
    const off = a.testing ? 'not applied while "Keep trading past limits" is on' : '0 = off';
    if (a.targetKind !== 'percent' || !a.dailyTargetPct) return off;
    const t = todayNow(), balance = snapshot(false).balance, target = C.targetOf(a, t, balance);
    return (target === null ? 'worked out once the balance is read' : `= ${C.money(target)} on today's starting balance of ${C.money(C.dayStart(t, balance))}`) + (a.testing ? '; ' + off : '');
  }
  function voiceSelect() {
    const hi = S.cfg.voiceLang === 'hi', list = C.rankVoices(voice.list(), hi ? 'hi' : 'en'), wanted = hi ? S.cfg.voiceNameHi : S.cfg.voiceName, auto = list[0];
    const label = (v) => esc(v.name.replace(/^Microsoft /, '').replace(/ - English.*$/, '')) + (v.localService === false ? ' · online' : '');
    const opt = (value, text) => `<option value="${esc(value)}" ${value === wanted ? 'selected' : ''}>${text}</option>`;
    if (hi) return `<select data-g="voiceNameHi">${opt('', 'Most natural' + (auto ? ': ' + label(auto) : ''))}${list.map((v) => opt(v.name, label(v))).join('')}</select>`;
    return `<select data-g="voiceName"><optgroup label="Kokoro: human-like, on this computer">${C.KOKORO_VOICES.map(([id, name]) => opt('kokoro:' + id, 'Kokoro ' + name)).join('')}</optgroup>`
      + `<optgroup label="Your browser's voices">${opt('', 'Most natural' + (auto ? ': ' + label(auto) : ''))}${list.map((v) => opt(v.name, label(v))).join('')}</optgroup></select>`;
  }

  function settingsHtml() {
    const kind = S.cfg.account, a = S.cfg[kind];
    const fr = (label, ctl, sub) => `<div class="fr"><span>${label}${sub ? `<small>${sub}</small>` : ''}</span>${ctl}</div>`;
    // a choice shown as pills: the box holds the value and sends the same "change" a drop-down would (onClick, 'opt')
    // (a third part of a choice says why it is locked: greyed, with a lock, and it cannot be picked)
    const pick = (label, attr, opts, v, sub) => `<div class="fr col"><span>${label}${sub ? `<small>${sub}</small>` : ''}</span><div class="pick" role="radiogroup" aria-label="${esc(label)}" ${attr}>${opts.map(([val, t, lock]) => { const on = String(val) === String(v); return `<button type="button" role="radio" aria-checked="${on}" class="${on ? 'on' : ''}" data-a="opt" data-v="${val}"${lock ? ` disabled title="${esc(lock)}"` : ''}>${lock ? '<i class="lk" aria-hidden="true">🔒</i>' : ''}${t}</button>`; }).join('')}</div></div>`;
    const sel = (label, k, opts, v, sub) => pick(label, `data-k="${k}"`, opts, v, sub);
    const num = (k, v) => `<input data-k="${k}" inputmode="decimal" value="${esc(v)}">`;
    const chk = (k, v) => `<input type="checkbox" data-k="${k}" ${v ? 'checked' : ''}>`;
    const txt = (k, v) => `<input data-k="${k}" value="${esc(v)}">`;
    const sub = (title) => `<h5>${title}</h5>`;
    /** one group of settings: an icon, its name, and what it is set to now, readable while it is closed */
    const group = (key, icon, title, now, inner, dflt) => `<details class="grp" data-d="${key}" ${isOpen(key, dflt) ? 'open' : ''}><summary><i>${icon}</i><span><b>${title}</b><small>${now}</small></span></summary><div>${inner}</div></details>`;
    const times = [[1, '1'], [2, '2'], [3, '3']];
    const name = a.recovery === 'off' ? '' : C.recoveryName(a);

    // ---- trading
    let trade = pick('Trade on', 'data-acct', [['demo', 'Quotex demo'], ['live', 'Quotex real money', S.liveOk ? '' : LIVE_LOCKED]], kind)
      + (S.liveOk ? '' : '<div class="mut sm" style="margin:-3px 0 7px">🔒 Real money is locked. Ask your admin to switch it on for your account.</div>')
      + `<div class="fr col"><span>Strategy<small>one at a time</small></span>${stratSelect(a, '').html}</div>`
      + sel('Mode', 'mode', [['confirm', 'Ask me each trade'], ['auto', 'Fully automatic']], a.mode)
      + `<button class="btn stop wide" data-a="strategies">Refresh the strategy list</button>`;

    // ---- stake and recovery
    let stake = sel('Stake type', 'stakeKind', [['fixed', 'Fixed amount'], ['percent', '% of balance'], ['advice', 'Money mgmt advice']], a.stakeKind);
    if (a.stakeKind === 'fixed') stake += fr('Stake', num('stake', a.stake)); else if (a.stakeKind === 'percent') stake += fr('Stake (% of balance)', num('stakePct', a.stakePct));
    stake += fr('Hard cap per trade', num('maxStake', a.maxStake)) + fr('Cap % of balance', num('maxStakePct', a.maxStakePct));
    stake += sub('After a loss') + sel('Recovery', 'recovery', [['off', 'Same stake'], ['mtg', 'MTG: win it back'], ['fib', 'Fibonacci']], a.recovery);
    if (a.recovery !== 'off') {
      stake += sel('Recovery steps', 'mtgSteps', [...times, ...(a.recovery === 'mtg' ? [[0, 'No limit']] : [])], a.mtgSteps, a.mtgSteps === 0 ? 'until the loss is won back' : '');
      const once = C.noLimit(a);
      stake += sel('Recovery trade', 'mtgWhen', [['next', once ? 'Once at once, then signal' : 'Next candle'], ['signal', 'Next signal']], a.mtgWhen,
        a.mtgWhen !== 'next' ? 'waits for a signal' : once ? 'one more at once; if that loses, waits for a new signal' : 'same pair and side, at once');
      if (a.mtgWhen === 'next') stake += fr('Recovery at the open', chk('mtgAtOpen', a.mtgAtOpen), a.mode !== 'auto' ? 'needs the Fully automatic mode' : a.mtgAtOpen ? 'made ready as a losing trade ends, pressed as the next candle opens' : 'off: waits for Quotex\'s result first');
      if (a.recovery === 'mtg') stake += sel('A win gives back', 'mtgAim', [['loss', 'Only the loss'], ['profit', 'Loss + profit']], a.mtgAim);
      stake += recoveryHtml(a);
    }

    // ---- pair switching
    let pairs = sub('When to move') + fr('Change pair on a win', chk('winSwitch', a.winSwitch), a.winSwitch ? 'the chart moves to another pair' : 'off: stays on the winning pair');
    if (a.winSwitch) pairs += sel('Wins in a row', 'winSwitchAt', [[1, '1 win'], [2, '2 wins'], [3, '3 wins']], a.winSwitchAt, 'on the same pair');
    if (a.recovery !== 'off') {
      pairs += fr('Change pair on a loss', chk('mtgSwitch', a.mtgSwitch), a.mtgSwitch ? 'the chart moves at once; the next step waits for a signal on another pair' : 'off: the run stays on its pair');
      if (a.mtgSwitch) {
        const last = C.noLimit(a) ? 4 : a.mtgSteps + 1;                // lost trades a run can have on one chart
        pairs += sel('Change after', 'mtgSwitchAt', [[1, 'First loss'], ...[2, 3, 4].filter((n) => n <= last).map((n) => [n, `${name} step ${n - 1} lost`])], Math.min(a.mtgSwitchAt, last));
        if (a.mtgSwitchAt > 1) pairs += fr('Count on each chart', chk('mtgSwitchEach', a.mtgSwitchEach), a.mtgSwitchEach ? 'every chart is counted on its own' : 'off: after the first change, each loss moves on');
      }
    } else pairs += '<div class="mut sm">Switching after a loss appears here once a recovery is chosen under Stake &amp; recovery.</div>';
    pairs += fr('Switch pair if no setup', chk('autoSwitch', a.autoSwitch), 'scans every open tab, waits on the best one');
    if (a.autoSwitch || (a.recovery !== 'off' && a.mtgSwitch)) pairs += sel('Switch after', 'switchAfter', [[1, '1'], [2, '2'], [3, '3'], [5, '5'], [10, '10']], a.switchAfter, 'candles without a setup');
    pairs += sub('Which charts') + fr('Trending charts only', chk('trendOnly', a.trendOnly), 'no trade while sideways; scans for a trend when this one turns')
      + fr('Rest after two wins', chk('winRest', a.winRest), 'that chart sits out 2 candles')
      + fr('Close untradeable tabs', chk('closeTabs', a.closeTabs), 'payout under your lowest, or market closed');

    // ---- signals and filters
    const signals = sel('Signals', 'tiers', [['A', 'Best only (A)'], ['AB', 'A and B: more']], a.tiers)
      + fr('Lowest payout (%)', num('minPayout', a.minPayout))
      + fr(`Follow my chart's timeframe`, chk('followChart', a.followChart), `now: ${chartNow() ? tfLabel(chartNow()) : 'unknown'}`)
      + '<div class="mut sm">Only signals for the timeframe your own Quotex chart is on are traded (15 s, 30 s, 1, 5 and 15 minute signals exist; a 15 s or 30 s chart gets its own fast signals for the pair that is open).</div>'
      + sub('Proof') + sel('Proof needed', 'proof', [['off', 'None (testing)'], ['breakeven', 'Above break-even'], ['proven', 'Proven']], a.proof) + fr('Min settled trades', num('minSample', a.minSample))
      + sub('Pairs') + fr('OTC pairs', chk('otc', a.otc)) + fr('Real-market pairs', chk('live', a.live)) + fr('Only these pairs', txt('allow', a.allow), 'comma list') + fr('Never these pairs', txt('block', a.block));

    // ---- entry and timing
    const lens = [5, 10, 15, 30, 45, 60, 120, 180, 300]; if (a.expiry === 'fixed' && !lens.includes(a.expirySec)) lens.push(a.expirySec); lens.sort((x, y) => x - y);
    let entry = pick('Trade length', 'data-len', [['candle', 'Candle end'], ...lens.map((s) => [s, s < 60 ? s + ' sec' : s % 60 ? s + ' s' : s / 60 + ' min'])], a.expiry === 'candle' ? 'candle' : a.expirySec)
      + sel('Time box', 'timeMode', [['auto', 'As Quotex shows it'], ['clock', 'Clock'], ['timer', 'Timer']], a.timeMode, 'clock ends with the candle; under 1 minute is always a timer')
      + fr('Enter before the close', chk('earlyEntry', a.earlyEntry), a.earlyEntry ? 'the trade goes in as the signal candle is closing (zone strategies)' : 'off: waits for the candle to close');
    if (a.earlyEntry) entry += sel('How early', 'earlySec', [[1, '1 second'], [2, '2 seconds'], [3, '3 seconds']], a.earlySec, 'the candle can still turn in that moment');
    entry += fr('Marginal entry', chk('waitPrice', a.waitPrice), a.waitPrice ? 'waits for a better price, then takes it anyway' : 'off: enters as the candle opens');
    if (a.waitPrice) entry += sel('Wait at most', 'waitSec', [[2, '2 s'], [3, '3 s'], [5, '5 s'], [8, '8 s']], a.waitSec, 'for a price better than the open');
    entry += fr('Late entry at the open price', chk('lateEntry', a.lateEntry), a.lateEntry ? 'on a running candle it enters only at the open price or better, waiting up to half the candle for it (1 min charts and longer)' : 'off: enters at any price until "Latest entry", later signals are skipped');
    entry += fr('Latest entry (s)', num('maxLate', a.maxLate), 'after the signal') + fr('Seconds between trades', num('cooldown', a.cooldown));

    // ---- daily limits
    let limits = fr('Max trades a day', num('maxTrades', a.maxTrades), '0 = off') + fr('Pause after losses', num('maxLosses', a.maxLosses), 'in a row, 0 = off') + fr('Daily loss limit', num('dailyLoss', a.dailyLoss), '0 = off')
      + sel('Profit target type', 'targetKind', [['amount', 'Fixed amount'], ['percent', '% of balance']], a.targetKind)
      + fr(a.targetKind === 'percent' ? 'Daily profit target (%)' : 'Daily profit target', a.targetKind === 'percent' ? num('dailyTargetPct', a.dailyTargetPct) : num('dailyTarget', a.dailyTarget), targetHint(a))
      + fr('Obey the Trading guard', chk('followGuard', a.followGuard));
    if (kind === 'demo') limits += fr('Keep trading past limits', chk('testing', a.testing), a.testing ? 'on: losses, daily limits, trade count and Trading guard do not pause the bot' : 'for testing on demo');
    limits += sub('Real money') + fr('Stay armed (minutes)', `<input data-g="armMinutes" value="${S.cfg.armMinutes}">`);

    // ---- auto stop
    let auto = '<div class="mut sm">The bot stops itself when any one of these happens. All are counted from the moment you press Start; 0 or empty means off. A trade already open still finishes.</div>'
      + sub('By time') + sel('Run for', 'stopMinutes', [[0, 'No limit'], [15, '15 min'], [30, '30 min'], [60, '1 hour'], [120, '2 hours']], a.stopMinutes)
      + fr('Or any minutes', num('stopMinutes', a.stopMinutes)) + fr('Stop at clock time', `<input data-k="stopAt" placeholder="HH:MM" value="${esc(a.stopAt)}">`, '24-hour, e.g. 21:30')
      + sub('By wins and losses') + fr('Stop after wins', num('stopWins', a.stopWins), 'in all') + fr('Stop after losses', num('stopLosses', a.stopLosses), 'in all')
      + fr('Wins in a row', num('stopWinRow', a.stopWinRow)) + fr('Losses in a row', num('stopLossRow', a.stopLossRow)) + fr('Stop after trades', num('stopTrades', a.stopTrades), 'recovery trades count too')
      + sub('By money') + fr('Profit reaches', num('stopProfit', a.stopProfit), 'won in this run') + fr('Loss reaches', num('stopLoss', a.stopLoss), 'lost in this run')
      + fr('Balance rises to', num('stopBalanceHigh', a.stopBalanceHigh)) + fr('Balance falls to', num('stopBalanceLow', a.stopBalanceLow))
      + sub('How it stops') + fr('Finish a recovery run first', chk('stopFinish', a.stopFinish), a.stopFinish ? 'the time and trade limits wait until the run is won back or its steps are used up' : 'off: stops at once');
    if (a.maxLosses && a.stopLossRow > a.maxLosses && !(a.testing && kind === 'demo')) auto += `<div class="banner warn">Daily limits pause trading at ${a.maxLosses} losses in a row, before your ${a.stopLossRow}. Raise "Pause after losses" or set it to 0.</div>`;
    auto += '<button class="btn stop wide" data-a="stopclear">Clear all auto stop rules</button>';

    // ---- voice and look
    const look = pick('Voice explanation', 'data-g="voice"', [['trades', 'Trades and stops'], ['all', 'Also skips'], ['off', 'Off']], S.cfg.voice)
      + pick('Language', 'data-g="voiceLang"', [['en', 'English'], ['hi', 'हिन्दी (Hindi)']], S.cfg.voiceLang)
      + pick('How much it says', 'data-g="voiceLength"', [['short', 'Short'], ['full', 'Full explanation']], S.cfg.voiceLength)
      + `<div class="fr col"><span>Voice</span>${voiceSelect()}</div><div class="mut sm" data-voiceline>${voiceLine()}</div><button class="btn stop wide" data-a="voice">Test the voice</button>`
      + sub('Motion') + pick('Animations', 'data-ui="motion"', [['full', 'Always on'], ['system', 'Follow system']], S.ui.motion === 'system' ? 'system' : 'full', 'progress, scan line, pills')
      + '<div class="mut sm">If Windows has "Show animations" switched off, Chrome tells pages to hold still: with "Follow system" the panel then stops its decorative motion (the progress bars keep moving).</div>';

    // ---- tools
    const own = !(S.feed && S.feed.on === false);
    const tools = sub('Test the Buy / Sell buttons') + `<div class="mut sm">Taps the button once so you can watch the bot press it and Quotex take the trade. <b>DEMO account only</b>: stake ${C.money(Math.max(1, Math.min(S.cfg.demo.stake, S.cfg.demo.maxStake)))} (your demo stake), 15 seconds, on the pair open on this page. You are asked to confirm first.</div><div class="row" style="gap:6px;margin-top:6px"><button class="btn go" data-a="tap" data-v="CALL">Tap Buy</button><button class="btn dang" data-a="tap" data-v="PUT">Tap Sell</button></div>`
      + sub('Page check') + `<button class="btn stop wide" data-a="check">Check this page now</button>${S.check ? `<div style="margin-top:6px">${S.check.map((r) => `<div class="${r.ok ? 'ok' : 'no'}">${r.ok ? '✓' : '✗'} ${esc(r.label)} <span class="mut">${esc(r.detail || '')}</span></div>`).join('')}</div>` : ''}`
      + sub('Chart data (own feed)') + `<div class="mut sm">The bot reads the prices and the candle history your Quotex tab already receives and offers them to your Tradzen server, so it needs no other extension. No login or password is sent. Your own orders and balance go separately, for your Trades page (switch: the extension popup).</div><button class="btn stop wide" data-a="ownfeed" data-v="${own ? 'off' : 'on'}">${own ? 'Switch the own feed off' : 'Switch the own feed on'}</button>`
      + sub('Page selectors') + `<div class="mut sm">Only if a control is not found: a CSS selector per control; leave empty to find it by its text.</div>${['buy', 'sell', 'stake', 'time', 'pair'].map((k) => fr(k, `<input data-s="${k}" value="${esc(S.cfg.selectors[k] || '')}">`)).join('')}`
      + sub('Reset') + `<button class="btn stop wide" data-a="reset">Reset this account's settings to defaults</button>`;

    // ---- backup and share
    const share = `<div class="mut sm" style="margin-top:8px">Both accounts' settings as a JSON file, to keep or to give to someone. No password, token or trade history is in it.</div>`
      + `<div class="row" style="gap:6px;margin-top:6px"><button class="btn stop" data-a="export">Download</button><button class="btn stop" data-a="copy">Copy</button></div>`
      + sub('Import') + `<button class="btn stop wide" data-a="pickfile">Choose a file…</button><input type="file" accept=".json,application/json" data-file hidden>`
      + `<textarea data-paste rows="3" spellcheck="false" placeholder="…or paste settings here" style="margin-top:6px">${esc(S.paste || '')}</textarea><button class="btn stop wide" data-a="import">Import pasted settings</button>`
      + (S.shareNote ? `<div class="sm ${S.shareNote.ok ? 'ok' : 'tone-ask'}" style="margin-top:6px">${esc(S.shareNote.text)}</div>` : '')
      + (S.canUndo ? '<button class="btn stop wide" data-a="undoimport">Undo the last import</button>' : '');

    const stakeNow = a.stakeKind === 'fixed' ? C.money(a.stake) : a.stakeKind === 'percent' ? a.stakePct + '% of balance' : 'advice';
    const moves = [a.winSwitch && 'after a win', a.recovery !== 'off' && a.mtgSwitch && 'after a loss', a.autoSwitch && 'no setup'].filter(Boolean);
    const strategy = a.strategies.length ? ((S.known[a.strategies[0]] || {}).name || a.strategies[0]) : 'no strategy';
    return `<div class="mut sm" style="margin-bottom:6px">Settings for the <b>${kind.toUpperCase()}</b> account (the other one has its own). Live defaults are strict on purpose.${syncLine()}</div><div class="stg" style="--i:0">`
      + group('s:trade', '▶', 'Trading', `${a.mode === 'auto' ? 'Automatic' : 'Asks first'} · ${esc(strategy)}`, trade, true)
      + group('s:auto', '■', 'Auto stop', C.stopRules(a).join(' · ') || 'off', auto, false)
      + group('s:stake', '₹', 'Stake &amp; recovery', `${stakeNow} · ${a.recovery === 'off' ? 'no recovery' : name}`, stake, false)
      + group('s:pairs', '⇄', 'Pair switching', moves.length ? moves.join(', ') : 'stays on the pair', pairs, false)
      + group('s:signals', '◎', 'Signals &amp; filters', `payout ${a.minPayout}%+ · tiers ${a.tiers}`, signals, false)
      + group('s:entry', '◷', 'Entry &amp; timing', a.expiry === 'candle' ? 'ends with the candle' : a.expirySec + ' s trades', entry, false)
      + group('s:limits', '⛨', 'Daily limits', a.testing && kind === 'demo' ? 'off for testing' : `loss ${a.dailyLoss ? C.money(a.dailyLoss) : 'off'} · pause ${a.maxLosses || 'off'}`, limits, false)
      + group('s:look', '♪', 'Voice &amp; look', S.cfg.voice === 'off' ? 'voice off' : 'voice on', look, false)
      + group('s:tools', '⚒', 'Tools', 'test, check, feed, reset', tools, false)
      + group('s:share', '⇅', 'Backup &amp; share', 'export or import settings', share, false)
      + '</div>';
  }

  // ------------------------------------------------------------------ the setup meter: the running candle against the rule
  let meterHtml = '';
  /** Written into its own box five times a second, so the panel is not rebuilt under your mouse. It is there for every strategy, whether the bot is running or not. */
  function paintMeter() {
    if (!root || S.ui.min) return;
    const el = root.querySelector('[data-meter]'); if (!el) return;
    const h = meterNow();
    if (h !== meterHtml) { meterHtml = h; el.innerHTML = h; }
  }
  /** Why a signal now would not be traded, '' = it would. */
  const idleWhy = () => (S.killed || !S.cfg.enabled ? 'stopped' : S.ledger.some((t) => t.status === 'open' && t.expireAt > nowS()) ? 'in a trade' : paused() ? 'paused' : S.cfg.tradesPaused ? 'holding its trades' : '');
  const waiting = (line, title = 'Candle meter') => card('', 'wait', title, line);
  /** The meter. For zones: with the size of the wick under it, on the candle running now and on the one before (a candle the long-wick rule speaks for takes the meter over). */
  function meterNow() {
    const key = acct().strategies[0], book = window.TZB_BOOK, symbol = pageSymbol(), tf = chartNow();
    if (!key) return '';                                                        // (the panel already says no strategy is picked)
    if (!book || !symbol || !tf) return waiting('Waiting for the chart: its pair and timeframe are not read yet.');
    const j = meterRead(symbol, tf, key);
    if (!j) return waiting(/^\d+$/.test(key) ? 'Reading this chart… If this stays, press F5 on this Quotex tab.' : 'Reading the strategy list…');
    if (!j.ok) return waiting(j.why || 'This chart cannot be checked.');
    if (book.now(symbol) >= j.t + j.tf) return waiting('Checking the candle that just closed…');
    const rows = book.candles(symbol, tf, 6), live = rows.find((r) => r.t === j.t), closed = rows.find((r) => r.t === j.t - j.tf);
    if (!live) return waiting('Waiting for the first price of this candle…');
    if (j.dir === 'CALL' || j.dir === 'PUT') return tradeCard(j, live, closed);
    if (!j.watch) return j.meter ? factorCard(j.meter, live, closed) : waiting('Reading this candle…');
    const html = setupMeter(j, live);
    const now = C.wickRead(live, j.wick), was = closed && C.wickShape(closed);
    const line = `<div class="mt-w${now.ready ? ' ok' : ''}">Wick now: <b>${esc(now.text)}</b>${now.ready ? '' : ` · ${esc(now.why)}`}${was && was.side ? `<br>Candle before: ${was.side > 0 ? 'upper' : 'lower'} wick ${C.timesText(was.times)}` : ''}</div>`;
    return html.replace(/<\/div>$/, () => line + '</div>');
  }
  /** The candle before this one was the signal: this one is the trade. */
  function tradeCard(j, live, closed) {
    const up = j.dir === 'CALL', taken = S.ledger.some((t) => t.status === 'open' && t.symbol === j.symbol && t.ts >= j.t - 3), idle = taken ? '' : idleWhy();
    const why = taken ? '' : idle ? `the bot is ${idle}.` : S.skip && S.skip.symbol === j.symbol && S.skip.t === j.t ? S.skip.why : '';
    return card(up ? 'up' : 'dn', 'trade', `${up ? '▲ CALL' : '▼ PUT'} signal${why ? ': not traded' : ''}`, why ? 'Not traded: ' + why : 'The signal candle has closed. This is the trade candle.',
      picture({ dir: j.dir, signal: closed, trade: live }), 100);
  }
  /** A strategy without zones: its factors are the rule, and the server says how many of them the running candle meets. */
  function factorCard(m, live, closed) {
    const up = m.side === 'CALL', idle = idleWhy();
    const title = m.side ? `${up ? '▲ CALL' : '▼ PUT'} ${m.ready ? 'ready' : 'building'}` : 'Nothing can signal yet';
    const line = !m.ready ? (m.why ? m.why.charAt(0).toUpperCase() + m.why.slice(1) + '.' : 'Watching this candle.')
      : idle ? `Ready, but the bot is ${idle} and will not trade it.` : `If it closes like this, the bot ${up ? 'buys' : 'sells'} at the next open.`;
    const chips = `<div class="mt-ch">${(m.checks || []).map((c) => `<span class="${c.ok ? 'ok' : ''}">${c.ok ? '✓' : '○'} ${esc(c.name)}</span>`).join('')}</div>`;
    return card(m.side ? (up ? 'up' : 'dn') : '', m.ready ? 'ready' : m.side ? 'building' : 'none', title, line,
      picture({ dir: m.side, beat: closed, beatName: 'last', signal: live }) + chips + (m.note ? `<div class="mt-f">${esc(m.note)}</div>` : '')
      + '<div class="mt-f">How much of your rule this candle meets now. Not a chance of winning.</div>', m.pct);
  }
  function setupMeter(j, live) {
    const idle = idleWhy(), stop = idle ? `Ready, but the bot is ${idle} and will not trade it.` : '';
    const wick = C.wickRead(live, j.wick);
    if (wick.ready) {                                                        // the long wick has the last word on this candle
      const call = wick.dir === 'CALL';
      return card(call ? 'up' : 'dn', 'ready', `${call ? '▲ CALL' : '▼ PUT'} ready: long wick`, stop || `If it closes like this, the bot ${call ? 'buys' : 'sells'} at the next open.`,
        picture({ dir: wick.dir, signal: live }) + `<div class="mt-f">How much of your rule this candle meets now. Not a chance of winning.</div>`, 100);
    }
    const s = C.setupState(j.watch, live), up = s.dir === 'CALL', w = s.item;
    const trend = j.range ? `Sideways between ${price(j.range.bottom)} and ${price(j.range.top)}: it trades only when one side shows its strength at an edge (a strong candle, or a break that fails), nothing in the middle.`
      : j.trend > 0 ? 'Trend up: it only buys, until price breaks the structure downward.' : j.trend < 0 ? 'Trend down: it only sells, until price breaks the structure upward.' : '';
    if (s.stage === 'none') return card('', 'none', j.range ? 'Sideways: price is between the edges' : 'Nothing can signal', `${trend} Watching the next candle.`.trim());
    if (s.stage === 'zone') return card(up ? 'up' : 'dn', 'zone', `At a ${up ? 'demand' : 'supply'} zone`, `Waiting for a ${up ? 'red' : 'green'} candle to touch ${price(w.lo)} – ${price(w.hi)}.`);
    if (w.kind && w.kind !== 'zone') return otherCard(j, s, live, stop, trend);
    const level = price(w.level), word = up ? 'above' : 'below';
    const title = s.stage === 'both' ? 'Both sides at once: no signal' : `${up ? '▲ CALL' : '▼ PUT'} ${s.stage === 'ready' ? 'ready' : s.stage === 'building' ? 'building' : 'waiting'}`;
    const byWick = s.reach !== null && s.reach !== undefined && !s.covered ? ` Or the wick reaches ${price(s.reach)}.` : '';
    const need = s.stage === 'ready' ? (stop || `${s.solid || s.rejected ? 'If it closes like this' : `Its wick covers ${Math.floor(s.covers * 100)}%. If it closes ${up ? 'green' : 'red'}`}, the bot ${up ? 'buys' : 'sells'} at the next open.`)
      : s.stage === 'both' ? 'Strength both ways is indecision.'
      : s.first ? (s.stage === 'waiting' ? `Needs a strong ${up ? 'green' : 'red'} candle.` : !s.checks.find((c) => c.k === 'wick').ok ? 'The wick pointing back is too long.' : 'The body is still too small.')
      : s.stage === 'waiting' ? `Needs a ${up ? 'green' : 'red'} candle that closes ${word} ${level}.${byWick}`
      : s.togo > 0 ? `${price(s.togo)} more to close ${word} ${level}.${byWick}` : (!s.checks.find((c) => c.k === 'body').ok ? 'Past the level, but the body is still small.' : 'Past the level, but the wick is too long.') + byWick;
    const chips = `<div class="mt-ch">${s.checks.map((c) => `<span class="${c.ok ? 'ok' : ''}">${c.ok ? '✓' : '○'} ${esc(c.label)}${c.k === 'beyond' ? ' ' + level : ''}</span>`).join('')}</div>`;
    return card(up ? 'up' : 'dn', s.stage, title, need, picture({ dir: s.dir, beat: w.ref && { o: w.ref[1], h: w.ref[2], l: w.ref[3], c: w.ref[4] }, beatName: s.first ? 'touched' : 'to beat', signal: live, zone: w, level: s.first ? null : w.level }) + chips +
      `<div class="mt-f">How much of your rule this candle meets now. Not a chance of winning.${w.left ? ` ${w.left} more candle${w.left === 1 ? '' : 's'} after this one may still do it.` : ''}</div>`, s.score);
  }
  /** The meter for a pin bar's wick waiting to be filled, a filled pullback being followed through, a breakout being covered again, a bounce about to be taken back or to fail, a candle / swing about to be filled, or a swing level come back to. */
  function otherCard(j, s, live, stop, trend) {
    const w = s.item, up = s.dir === 'CALL', brk = w.kind === 'break', retest = w.kind === 'retest', take = w.kind === 'take', kept = w.kind === 'held', pin = w.kind === 'pin', lower = w.kind === 'lower', momentum = w.kind === 'momentum', turn = w.kind === 'turn', rejected = w.kind === 'rejected', follow = w.kind === 'follow', filled = w.kind === 'open', what = w.what === 'swing' ? 'swing' : w.what === 'two' ? 'two candles' : 'candle';
    const title = s.stage === 'both' ? 'Both sides at once: no signal' : `${up ? '▲ CALL' : '▼ PUT'} ${s.stage === 'ready' ? 'ready' : s.stage === 'building' ? 'building' : 'waiting'}`;
    const colour = up ? 'green' : 'red', swing = up ? 'swing high' : 'swing low';
    if (w.kind === 'edge') {
      const end = up ? 'bottom' : 'top', line = s.stage === 'both' ? 'Strength both ways is indecision.'
        : s.stage === 'ready' ? (stop || `Price is turning at the ${end} of the range. If it closes like this, the bot ${up ? 'buys' : 'sells'} at the next open.`)
        : !s.reached ? (w.sweep ? `Needs a break that fails: price ${up ? 'below' : 'above'} ${price(w.reach)}, then a strong ${colour} candle closing back inside.` : `Needs to come ${up ? 'down' : 'up'} to ${price(w.reach)} first, then a strong ${colour} candle.`) : !s.inside && (up ? live.c > w.room : live.c < w.room) ? `Already too far from the ${end}: the middle is not traded.`
          : `At the ${end} of the range: needs a strong ${colour} candle.`;
      return card(up ? 'up' : 'dn', s.stage, title, line,
        picture({ dir: s.dir, beat: { o: w.ref[1], h: w.ref[2], l: w.ref[3], c: w.ref[4] }, beatName: 'last', signal: live, zone: null, level: w.reach }) + `<div class="mt-ch">${s.checks.map((c) => `<span class="${c.ok ? 'ok' : ''}">${c.ok ? '✓' : '○'} ${esc(c.label)}</span>`).join('')}</div>`
        + `<div class="mt-f">How much of your rule this candle meets now. Not a chance of winning. ${esc(trend)}</div>`, s.score);
    }
    const need = s.stage === 'both' ? 'Strength both ways is indecision.'
      : s.stage === 'ready' ? (stop || `${rejected ? (up ? 'Buyers' : 'Sellers') + ' took the zone and ' + (up ? 'sellers' : 'buyers') + ' could not answer' : momentum ? (up ? 'Buyers' : 'Sellers') + ' are still in charge' : lower ? 'A new ' + (up ? 'lower low' : 'higher high') + ' in the pullback' : turn ? 'The pullback is over' : pin ? 'The pin bar wick is filled' : kept ?'The old ' + swing + ' held' : take ? (up ? 'Buyers' : 'Sellers') + ' took the whole bounce back' : brk ? 'The weak bounce is failing' : follow ? (up ? 'Buyers' : 'Sellers') + ' answered the filled pullback' : filled ? `The last ${up ? 'green' : 'red'} candle is filled to its open` : retest ? 'The old ' + swing + ' held' : `The last ${what} ${w.what === 'two' ? 'are' : 'is'} filled`}. If it closes like this, the bot ${up ? 'buys' : 'sells'} at the next open.`)
      : rejected ? `${up ? 'A green candle engulfed one at demand' : 'A red candle engulfed one at supply'}: a ${up ? 'red' : 'green'} one that stays ${up ? 'above' : 'below'} ${price(w.level)} without a new ${up ? 'low' : 'high'} ${up ? 'buys' : 'sells'}.`
      : s.wall ? `Price is in the ${up ? 'sellers\' zone at the last lower high' : 'buyers\' zone at the last higher low'}: no ${s.dir} unless it closes ${up ? 'above' : 'below'} ${price(s.wall[up ? 1 : 0])}.`
      : momentum && w.grip ? `${up ? 'Buyers' : 'Sellers'} are taking over after the ${up ? 'fall' : 'rise'}: a firm ${colour} candle closing ${up ? 'above' : 'below'} ${price(w.level)} goes with them.`
      : momentum ? `Price is running ${up ? 'up from a demand' : 'down from a supply'} zone: a firm ${colour} candle closing ${up ? 'above' : 'below'} ${price(w.level)} takes the ${up ? 'red' : 'green'} one back.`
      : lower ? `Pullback: a ${up ? 'red' : 'green'} candle closing ${up ? 'under' : 'over'} ${price(w.level)} ${up ? 'buys' : 'sells'}.`
      : turn ? `Two ${colour} candles, closing ${up ? 'above' : 'below'} ${price(w.level)}, end the pullback.`
      : pin ? `The pin bar wick is still open: a ${up ? 'red' : 'green'} candle reaching ${price(w.reach)} fills it.`
      : retest ? (s.touched ?`At the old ${swing} ${price(w.level)}: needs a firm ${colour} candle that takes back ${Math.round(w.cover * 100)}% of the last ${up ? 'red' : 'green'} one.`
        : `Needs to come back ${up ? 'down' : 'up'} to the old ${swing} ${price(w.level)}, then a firm ${colour} candle.`)
      : kept ? `${w.counter ? 'A ' + (up ? 'red' : 'green') + ' candle' : 'This candle'} has to cover ${Math.round(w.cover * 100)}% of the breakout, tap ${price(w.level)} and close back ${up ? 'above' : 'below'} it with a wick.`
      : take ? `Price bounced from ${up ? 'supply' : 'demand'}. A firm ${colour} candle closing ${up ? 'above' : 'below'} ${price(w.level)} takes it all back.`
      : brk ? `The bounce from${up ? 'supply' : 'demand'} was weak. Needs a firm ${up ? 'green' : 'red'} candle now.`
      : follow ? `The pullback is filled. A ${colour} candle now ${up ? 'buys' : 'sells'} once more.`
      : filled ? `${up ? 'Up' : 'Down'}-trend: a ${up ? 'red' : 'green'} candle closing at or ${up ? 'under' : 'over'} ${price(w.level)}, where the last ${colour} one opened, ${up ? 'buys' : 'sells'}.`
      : s.far ? `Gone too far past the last ${what}: no longer a pullback.`
      : `${up ? 'Up' : 'Down'}-trend: a ${up ? 'red' : 'green'} candle reaching ${price(w.level)} fills the last ${what}.`;
    const chips = `<div class="mt-ch">${s.checks.map((c) => `<span class="${c.ok ? 'ok' : ''}">${c.ok ? '✓' : '○'} ${esc(c.label)}</span>`).join('')}</div>`;
    return card(up ? 'up' : 'dn', s.stage, title, need,
      picture({ dir: s.dir, beat: { o: w.ref[1], h: w.ref[2], l: w.ref[3], c: w.ref[4] }, beatName: rejected ? 'engulfing' : momentum || lower || turn ? 'last' : pin ? 'pin bar' : kept ? 'breakout' : follow ? 'fill' : filled ? `last ${up ? 'green' : 'red'}` : brk ? 'weak bounce' : take ? 'bounce' : retest ? `last ${up ? 'red' : 'green'}` : 'last ' + what, signal: live, zone: brk || take || rejected ? w : null, level: brk || follow ? null : w.level }) + chips +
      `<div class="mt-f">How much of your rule this candle meets now. Not a chance of winning. ${esc(trend)}</div>`, s.score);
  }
  const price = (v) => +(+v).toFixed(v >= 100 ? 3 : 5);
  function card(side, stage, title, line, extra = '', score = null) {
    return `<div class="card mt ${side} ${stage}">
      <div class="mt-top">${score === null ? '' : `<div class="mt-n"><b>${score}</b><small>%</small></div>`}<div class="mt-s"><b>${esc(title)}</b>${line ? `<span>${esc(line)}</span>` : ''}</div></div>
      ${score === null ? '' : `<div class="mt-bar"><i style="width:${score}%"></i></div>`}${extra}</div>`;
  }
  /** Three places, left to right: the candle to beat, the SIGNAL candle (boxed in cyan, as on the chart preview) and the candle the trade is taken on. */
  function picture({ dir, beat, beatName = 'to beat', signal, trade, zone, level }) {
    const all = [beat, signal, trade].filter(Boolean);
    if (!all.length) return '';
    let lo = Math.min(...all.map((c) => c.l), ...(zone ? [zone.lo] : []), ...(level ? [level] : [])), hi = Math.max(...all.map((c) => c.h), ...(zone ? [zone.hi] : []), ...(level ? [level] : []));
    const pad = (hi - lo) * 0.08 || 1e-6; lo -= pad; hi += pad;
    const y = (v) => (6 + (hi - v) / (hi - lo) * 70).toFixed(1), up = dir === 'CALL';
    const candle = (c, x) => { const col = c.c >= c.o ? '#3ddc1f' : '#ff5c64'; return `<line x1="${x}" x2="${x}" y1="${y(c.h)}" y2="${y(c.l)}" stroke="${col}" stroke-width="1.5"/><rect x="${x - 9}" width="18" y="${y(Math.max(c.o, c.c))}" height="${Math.max(1, y(Math.min(c.o, c.c)) - y(Math.max(c.o, c.c))).toFixed(1)}" rx="1.5" fill="${col}"/>`; };
    let s = '<svg class="mt-pic" viewBox="0 0 260 96" role="img" aria-label="The candle to beat, the signal candle and the trade candle">';
    if (zone) s += `<rect x="4" width="252" y="${y(zone.hi)}" height="${Math.max(1, y(zone.lo) - y(zone.hi)).toFixed(1)}" fill="${up ? 'rgba(61,220,31,.13)' : 'rgba(255,92,100,.13)'}" stroke="${up ? 'rgba(61,220,31,.45)' : 'rgba(255,92,100,.45)'}" stroke-width=".75"/>`;
    if (level) s += `<line x1="28" x2="256" y1="${y(level)}" y2="${y(level)}" stroke="#c2f23a" stroke-width="1" stroke-dasharray="4 3"/>`;
    if (beat) s += candle(beat, 46) + `<text x="46" y="92">${beatName}</text>`;
    if (signal) {
      const x = beat ? 120 : 70;
      s += `<rect class="mt-sig" x="${x - 14}" width="28" y="${(+y(signal.h) - 4).toFixed(1)}" height="${(y(signal.l) - y(signal.h) + 8).toFixed(1)}" rx="3" fill="none" stroke="#37e6ff" stroke-width="1.5"/>` + candle(signal, x) + `<text x="${x}" y="92" class="sg">signal candle</text>`;
    }
    const tx = beat ? 200 : 170;
    if (trade) s += candle(trade, tx) + `<text x="${tx}" y="92">trade candle</text>`;
    else s += `<rect x="${tx - 11}" width="22" y="22" height="40" rx="3" fill="none" stroke="#8a94a8" stroke-dasharray="3 3"/><text x="${tx}" y="47" class="ar" fill="${!dir ? '#8a94a8' : up ? '#3ddc1f' : '#ff5c64'}">${!dir ? '?' : up ? '▲' : '▼'}</text><text x="${tx}" y="92">trade</text>`;
    return s + '</svg>';
  }

  /** A pill that slides in at the top of the page ("Call placed on Quotex demo"), replaces any earlier one and dismisses itself. */
  function toast(kind, title, sub, ms = 4800) {
    if (!root) return;
    const box = root.getElementById('toasts'); if (!box) return;
    box.querySelectorAll('.toast').forEach((t) => { t.classList.add('out'); setTimeout(() => t.remove(), 450); });
    const el = document.createElement('div'); el.className = 'toast ' + (kind === 'dn' || kind === 'loss' ? 'dn' : kind === 'draw' ? 'draw' : '');
    el.innerHTML = `<span class="ti">${kind === 'dn' ? '↓' : kind === 'draw' ? '=' : '↑'}</span><span><b>${esc(title)}</b><small>${esc(sub)}</small></span>`;
    box.appendChild(el);
    setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 450); }, ms);
  }
  const placedToast = (side, stake, sec, account) => toast(side === 'CALL' ? 'up' : 'dn', `${side === 'CALL' ? 'Call' : 'Put'} placed on Quotex ${account === 'live' ? 'REAL' : 'demo'}`, `${C.money(stake)}, ends in ${sec} sec`);

  /** A short flash on the panel for a result (win: green ripple, loss: a small shake). Web Animations, so it never restarts the panel's own CSS animations. */
  function fx(kind) {
    if (!root || S.ui.min) return;
    try {
      if (kind === 'win') root.getElementById('fx').animate([{ boxShadow: 'inset 0 0 0 2px rgba(61,220,31,.9), inset 0 0 40px rgba(61,220,31,.35)' }, { boxShadow: 'inset 0 0 0 2px rgba(61,220,31,0), inset 0 0 0 rgba(61,220,31,0)' }], { duration: 1100, easing: 'ease-out' });
      else root.getElementById('w').animate([{ transform: 'none' }, { transform: 'translateX(-6px)' }, { transform: 'translateX(6px)' }, { transform: 'translateX(-3px)' }, { transform: 'none' }], { duration: 420, easing: 'ease-in-out' });
    } catch (_) { /* no animation support */ }
  }

  /** The progress bars, painted from the clock on every animation frame, so they move continuously instead of stepping once a second (and do not rely on CSS transitions,
   *  which a "reduce motion" system setting switches off). */
  function paintBars() {
    if (!root || S.ui.min) return;
    const n = nowS(), tf = candleTf(), into = n % tf, rem = tf - into;
    for (const el of root.querySelectorAll('[data-live="cfill"],[data-live="fill"]')) {
      const k = el.dataset.live;
      if (k === 'cfill') { el.style.width = ((into / tf) * 100).toFixed(2) + '%'; el.classList.toggle('hot', rem <= 5); }
      else el.style.width = Math.max(0, Math.min(100, ((n - +el.dataset.t0) / Math.max(1, +el.dataset.t1 - +el.dataset.t0)) * 100)).toFixed(2) + '%';
    }
  }
  /** Everything that counts with the clock is painted here, once a second, without redrawing the panel (so an open drop-down or a field you are typing in is left alone). */
  // ------------------------------------------------------------------ the robot's face: its eyes show what the bot is doing
  let face = null;
  const winsInARow = () => {
    let n = 0;
    for (let i = S.ledger.length - 1; i >= 0; i--) { const x = S.ledger[i]; if (x.account !== S.cfg.account || x.test || x.status === 'open') continue; if (x.status !== 'win') break; n++; }
    return n;
  };
  /** How the robot on the card feels. A result is shown for a moment even if the next trade is already on, and longer if nothing else is going on. */
  function moodNow() {
    if (S.killed) return 'sleep';
    const t = nowS(), open = S.ledger.find((x) => x.status === 'open' && x.account === S.cfg.account && x.expireAt > t - 5);
    const res = S.result && S.result.account === S.cfg.account && (S.result.status === 'win' || S.result.status === 'loss') ? S.result : null;
    if (res && (!open || res.until - Date.now() > 8000)) return res.status === 'loss' ? 'sad' : winsInARow() >= 3 ? 'party' : 'happy';
    if (open) return open.expireAt - t <= 10 ? 'tense' : open.step > 0 ? 'fight' : 'watch';
    if (!S.cfg.enabled) return 'sleep';
    if (S.awaiting) return 'alert';
    if (S.busyExec) return 'watch';
    if (paused() || S.cfg.tradesPaused) return 'rest';
    if (S.hunt || S.switching) return 'search';
    return ladderNow().step > 0 ? 'fight' : 'scan';
  }
  /** The face is one canvas that is moved into the card each time the card is drawn again, so it goes on animating. */
  function paintFace() {
    const slot = root && root.querySelector('[data-face]');
    if (!slot || !window.TZB_FACE) return;
    if (!face) face = window.TZB_FACE.create(document, { width: 100, calm: () => S.ui.motion === 'system' });
    if (face.el.parentNode !== slot) slot.appendChild(face.el);
    face.set(moodNow());
  }

  function paintLive() {
    paintFace();
    if (!root) return;
    const n = nowS(), tf = candleTf(), into = n % tf, rem = tf - into;
    root.querySelectorAll('[data-live]').forEach((el) => {
      const k = el.dataset.live;
      if (k === 'cleft' || k === 'mini') el.textContent = mmss(rem);
      else if (k === 'left') el.textContent = mmss(+el.dataset.t1 - n);
    });
    root.querySelectorAll('[data-ago]').forEach((el) => { el.textContent = +el.dataset.ago ? ago(+el.dataset.ago) : ''; });
    root.querySelectorAll('[data-cd]').forEach((el) => { el.textContent = Math.max(0, Math.ceil(+el.dataset.cd - n)); });
    paintBars();
  }

  /** One cyan sweep over the chart, twice, then gone: shown when the pair or the chart changes (and when the bot starts). It is fitted to the chart: the page's biggest canvas, running on to the right as far as the trade panel. */
  function playBeam() {
    const el = root && root.getElementById('beam'); if (!el) return;
    const W = window.innerWidth || 1280, H = window.innerHeight || 800;
    let l = 96, t = 118, r = W - 300, b = H - 40;
    try {
      let best = null; for (const c of document.querySelectorAll('canvas')) { const q = c.getBoundingClientRect(); if (q.width > 300 && q.height > 200 && (!best || q.width * q.height > best.width * best.height)) best = q; }
      const box = [...document.querySelectorAll('input')].find((x) => /^\d{1,2}:\d{2}(:\d{2})?$/.test(String(x.value || '').trim()) && x.getBoundingClientRect().width > 0);
      const edge = box ? box.getBoundingClientRect().left - 110 : r;
      if (best) { l = best.left; t = best.top; b = best.bottom; r = Math.min(edge, W - 8); }
    } catch (_) { /* the defaults above are used */ }
    el.style.left = Math.max(0, l) + 'px'; el.style.top = Math.max(0, t) + 'px'; el.style.right = Math.max(0, W - r) + 'px'; el.style.bottom = Math.max(0, H - b) + 'px';
    el.classList.remove('sweep'); void el.offsetWidth; el.classList.add('sweep');
    clearTimeout(beamTimer); beamTimer = setTimeout(() => el.classList.remove('sweep'), 3300);
  }
  /** The zone preview over the Quotex chart: our own chart with the zones and signal candles (preview.js). */
  let preview = null;
  function showPreview(on) {
    if (!PV || (on && S.locked)) return;
    if (!preview) preview = PV.create(document, window, send, () => { store.set({ tzbPreview: false }); render(true); }, window.TZB_BOOK);
    preview.update(pageSymbol(), chartNow());
    preview.set(on);
  }
  const previewOn = () => !!preview && preview.isOn();

  // ------------------------------------------------------------------ settings kept with your account (sync.js in the background sends and fetches them)
  // The indicator switches live in the page's own storage (indicators.js draws from them), so a copy is kept beside the other settings.
  const indNow = () => { const I = window.TZB_IND; return I ? Object.fromEntries(I.LIST.map((d) => [d.id, !!I.isOn(d.id)])) : null; };
  function mirrorInd() { const now = indNow(), t = JSON.stringify(now); if (now && t !== S.indSeen) { S.indSeen = t; store.set({ ind: now }); } }      // (switched on the panel, or from Quotex's own indicator list)
  function takeInd(v) {
    const I = window.TZB_IND; if (!I) return;
    let changed = false;
    for (const d of I.LIST) { const on = !!(v && v[d.id]); if (!!I.isOn(d.id) !== on) { I.setOn(d.id, on); changed = true; } }
    S.indSeen = JSON.stringify(indNow()); if (changed) render(true);
  }
  const syncLine = () => (!S.sync ? '' : S.sync.ok ? ' Saved to your account.' : ' <b>Not saved to your account yet</b> (' + esc(String(S.sync.err || 'no answer').slice(0, 80)) + ').');
  /** What came back from the account (or another tab) is shown at once. */
  function onStored(ch, area) {
    if (area !== 'local') return;
    if (ch.cfg && !S.busyExec) { const nv = C.normalizeConfig(ch.cfg.newValue); if (JSON.stringify(nv) !== JSON.stringify(S.cfg)) { S.cfg = nv; page = newPage(); S.settingsDirty = true; render(true); } }
    if (ch.ui) { const m = (ch.ui.newValue || {}).motion; if (m !== S.ui.motion) { S.ui.motion = m; S.settingsDirty = true; render(true); } }
    if (ch.tzbPreview && !!ch.tzbPreview.newValue !== previewOn()) { showPreview(!!ch.tzbPreview.newValue); render(true); }
    if (ch.ind) takeInd(ch.ind.newValue);
    if (ch.syncState) { const was = syncLine(); S.sync = ch.syncState.newValue || null; if (syncLine() !== was) { S.settingsDirty = true; render(true); } }
  }
  let lastTab = null, lastHtml = '', listHtml = '', lastPair = null, lastTf = null, beamTimer = 0;
  function render(force) {
    if (!host) mount();
    const w = root.getElementById('w'), chip = root.getElementById('chip'), live = S.cfg.account === 'live';
    w.classList.toggle('live', live);
    w.classList.toggle('min', !!S.ui.min); host.classList.toggle('sys', S.ui.motion === 'system');
    host.style.display = S.locked === 'off' ? 'none' : '';                         // switched off by the admin: no window at all
    root.getElementById('tabs').style.display = S.locked ? 'none' : '';
    try { localStorage.setItem('tzb.ind.locked', S.locked ? '1' : '0'); } catch (_) { /* storage blocked */ }     // indicators.js hides with the bot
    if (S.locked) { lastHtml = ''; bodyEl.innerHTML = '<div class="b"><div class="banner bad">Sign in again in the Tradzen Bot popup: your access token is not accepted.</div></div>'; return; }
    const scanning = stateOf()[1] === 'scan'; w.classList.toggle('scanning', scanning);
    { const pr = snapshot(false).pair || null, tfk = chartNow() || 0;
      if (lastPair !== null && pr !== lastPair) { S.pairFresh = true; setTimeout(() => { S.pairFresh = false; }, 700); }
      if ((lastPair !== null && pr !== lastPair) || (lastTf !== null && tfk !== lastTf)) { playBeam(); loadStrategies(true); }       // a new pair or a new chart: one sweep, twice, over the chart
      lastPair = pr; lastTf = tfk; }
    if (previewOn()) preview.update(pageSymbol(), chartNow());                  // another pair or timeframe: the preview follows at once
    chip.className = 'chip ' + (live ? 'livec' : 'demo'); chip.textContent = live ? 'REAL' : 'DEMO';
    root.getElementById('dot').className = 'dot ' + (S.killed ? 'bad' : S.cfg.enabled ? (live ? 'live' : 'run') : 'idle');
    root.getElementById('min').textContent = '▾';
    if (S.ui.tab === 'log') S.ui.tab = 'bot';                  // (saved by a version that had a Log tab)
    const tab = S.ui.tab, idx = Math.max(0, TABS.findIndex(([id]) => id === tab));
    root.getElementById('ind').style.transform = `translateX(${idx * 100}%)`;
    root.querySelectorAll('.tab').forEach((b) => b.classList.toggle('on', b.dataset.v === tab));
    if (S.ui.min) { paintLive(); return; }                           // folded away by CSS; the content is refreshed when it is opened again
    const ae = root.activeElement, keep = ae && bodyEl.contains(ae) && /^(SELECT|INPUT|TEXTAREA)$/.test(ae.tagName);
    const typing = keep && ae.dataset.find !== undefined ? [ae.selectionStart, ae.selectionEnd] : null;
    if (keep && !force && !S.settingsDirty) { if (typing) paintPairList(); paintLive(); return; } // never rebuild while a drop-down is open or a field is being edited
    const html = `<div class="b">${tab === 'bot' ? botHtml() : tab === 'pairs' ? pairsHtml() : tab === 'ind' ? indicatorsHtml() : settingsHtml() + activityHtml()}</div>`;
    if (html === lastHtml && !force) { paintLive(); return; }         // nothing changed: do not rebuild (it would close the sections you opened)
    const swap = lastTab !== tab;
    lastHtml = html; bodyEl.innerHTML = html; listHtml = '';
    if (typing) { const box = bodyEl.querySelector('[data-find]'); if (box) { box.focus({ preventScroll: true }); try { box.setSelectionRange(...typing); } catch (_) { /* ignore */ } } }
    if (swap) { bodyEl.classList.remove('swap'); void bodyEl.offsetWidth; bodyEl.classList.add('swap'); setTimeout(() => bodyEl.classList.remove('swap'), 900); }
    S.settingsDirty = false; lastTab = tab;
    meterHtml = ''; paintMeter();
    paintLive();
  }

  async function onClick(e) {
    const el = e.target.closest('[data-a]'); if (!el || el.disabled || S.locked) return;
    const a = el.dataset.a, v = el.dataset.v;
    if (a === 'opt') { const box = el.parentElement; box.value = v; box.dispatchEvent(new Event('change', { bubbles: true })); }
    else if (a === 'tab') { S.ui.tab = v; store.set({ ui: S.ui }); render(true); if (v === 'set') loadStrategies(false); }
    else if (a === 'ind') { const I = window.TZB_IND; if (I) I.setOn(v, !I.isOn(v)); mirrorInd(); render(true); }
    else if (a === 'acct') { await chooseAccount(v); render(true); }
    else if (a === 'scan') { scanNow(); render(true); }
    else if (a === 'scanmore') { scanMore(); render(true); }
    else if (a === 'scanstop') await stopScan();
    else if (a === 'release') { S.held = null; S.scan = null; setStatus('idle', 'The bot may change charts again.'); render(true); }
    else if (a === 'sort') { S.cfg.pairSort = v; await saveCfg(); render(true); }
    else if (a === 'pick') {
      if (S.pairQuery || el.dataset.recent !== undefined) { rememberPair(v); S.pairQuery = ''; }
      await pickPair(v); render(true);
    }
    else if (a === 'goto') { location.href = v; }
    else if (a === 'toggle') await setEnabled(!S.cfg.enabled);
    else if (a === 'trades') { await setTradesPaused(!S.cfg.tradesPaused); render(true); }
    else if (a === 'kill') await kill('You pressed the kill switch.');
    else if (a === 'resume') { S.killed = null; await send({ t: 'resume' }); setStatus('idle', 'Resumed. Press Start when you are ready.'); }
    else if (a === 'arm') await arm();
    else if (a === 'disarm') { await send({ t: 'disarm' }); S.armedUntil = 0; S.cfg.enabled = false; await saveCfg(); setStatus('idle', 'Live disarmed.'); }
    else if (a === 'testing') {
      if (S.cfg.account !== 'demo') return;
      S.cfg.demo = C.normalizeAccount({ ...S.cfg.demo, testing: true }, 'demo'); await saveCfg(); S.current = null;
      setStatus('idle', S.cfg.enabled ? 'Day limits are off for demo testing. Waiting for a signal…' : 'Day limits are off for demo testing. Press Start.'); render(true);
    }
    else if (a === 'take') { const aw = S.awaiting; if (!aw) return; S.awaiting = null; S.busyExec = true; setStatus('work', 'Placing…'); try { await fire(aw.ev, aw.plan, true); } finally { S.busyExec = false; render(); } }
    else if (a === 'drop') { if (S.awaiting) logDecision(S.awaiting.ev, { action: 'skip', code: 'user-skip', why: 'You skipped it.' }); S.awaiting = null; setStatus('skip', 'Skipped.'); }
    else if (a === 'voice') {
      const short = S.cfg.voiceLength === 'short';
      const sample = voice.lang() === 'hi' ? (short ? C.speech('trade', { side: 'CALL', name: 'EUR/USD', stake: 50, sec: 60 }, 'short', 'hi') : 'आवाज़ चालू है। बॉट हर ट्रेड और उसका नतीजा बताएगा।')
        : short ? 'Call, EUR USD. Stake 50, 1 minute.' : 'Voice is on. The bot will explain every trade it takes, and its result.';
      if (voice.kokoro()) { const r = await voice.ask('say', sample); if (!r || !r.ok) setStatus('idle', r && r.state === 'error' ? 'Kokoro did not start: ' + r.err : 'Kokoro is still getting ready. Press "Test the voice" again in a moment.'); }
      else if (!voice.say(sample, true)) setStatus('bad', 'This browser did not start the voice. Click on the Quotex page once and try again.');
    }
    else if (a === 'tap') await testTap(v === 'PUT' ? 'PUT' : 'CALL');
    else if (a === 'resetstats') { S.ui.statsFrom = Math.floor(nowS()); store.set({ ui: S.ui }); render(true); }
    else if (a === 'export') await exportFile();
    else if (a === 'copy') await exportCopy();
    else if (a === 'pickfile') { const f = bodyEl.querySelector('[data-file]'); if (f) f.click(); }
    else if (a === 'import') await importSettings(S.paste);
    else if (a === 'undoimport') await undoImport();
    else if (a === 'strategies') { await loadStrategies(true); S.settingsDirty = true; render(true); }
    else if (a === 'preview') { const on = !previewOn(); showPreview(on); store.set({ tzbPreview: on }); render(true); }
    else if (a === 'ownfeed') { S.feed = (await send({ t: 'feed-set', on: v === 'on' })) || S.feed; S.settingsDirty = true; render(true); }
    else if (a === 'check') { S.check = page.selfTest(); S.settingsDirty = true; render(true); }
    else if (a === 'ladderreset') {
      const lad = ladderNow(); S.ui.ladderFrom = nowS(); S.ladderEv = null; store.set({ ui: S.ui });
      if (lad.step && S.cfg.enabled) await showNextStake({ step: 0 }, lad.base);
      setStatus('idle', 'Recovery started over: the next trade uses the first stake.'); render(true);
    }
    else if (a === 'stopclear') {
      const kind = S.cfg.account;
      S.cfg[kind] = C.normalizeAccount({ ...S.cfg[kind], ...C.NO_STOP }, kind);
      if (kind === 'live' && S.cfg.enabled) { S.cfg.enabled = false; setStatus('idle', 'Live settings changed: the bot stopped. Press Start to continue.'); }
      await saveCfg(); S.settingsDirty = true; render(true);
    }
    else if (a === 'fitcap') {
      const kind = S.cfg.account, s = snapshot(), w = worstRun(S.cfg[kind], s);
      if (!w) return;
      const cap = Math.ceil(w.biggest), pc = s.balance ? Math.min(100, Math.ceil((cap / s.balance) * 100)) : 0;
      if (kind === 'live' && !window.confirm(`REAL account: allow up to ${cap} on ONE trade? A full losing run stakes ${C.money(w.total)}.`)) return;
      S.cfg[kind] = C.normalizeAccount({ ...S.cfg[kind], maxStake: Math.max(cap, S.cfg[kind].maxStake), maxStakePct: Math.max(pc, S.cfg[kind].maxStakePct) }, kind);
      if (kind === 'live' && S.cfg.enabled) { S.cfg.enabled = false; setStatus('idle', 'Live settings changed: the bot stopped. Press Start to continue.'); }
      await saveCfg(); S.settingsDirty = true; render(true);
    }
    else if (a === 'reset') { S.cfg[S.cfg.account] = C.normalizeAccount(null, S.cfg.account); S.cfg.enabled = false; await saveCfg(); S.settingsDirty = true; render(true); }
  }
  async function onChange(e) {
    const el = e.target, k = el.dataset.k, g = el.dataset.g, s = el.dataset.s;
    if (el.dataset.paste !== undefined) { S.paste = el.value; return; }              // (no redraw: it would take the tap on "Import" with it)
    if (el.dataset.file !== undefined) {
      const file = el.files && el.files[0]; el.value = '';                           // (so the same file can be chosen again)
      if (file && file.size > 100000) shareNote(false, 'That is far too large to be a settings file.');
      else if (file) await importSettings(await file.text());
      return;
    }
    if (el.dataset.ui) { S.ui[el.dataset.ui] = el.value; store.set({ ui: S.ui }); render(true); return; }
    if (k) {
      const kind = S.cfg.account, raw = { ...S.cfg[kind] }; raw[k] = el.type === 'checkbox' ? el.checked : el.value; const was = S.cfg[kind], next = C.normalizeAccount(raw, kind);
      if (kind === 'live' && C.noLimit(next) && !C.noLimit(was)) {
        if (!window.confirm('REAL MONEY: MTG with no step limit keeps raising the stake until the loss is won back, past your cap per trade. One losing run can take your whole balance, and it cannot be undone.\n\nUse it on the real account?')) { S.settingsDirty = true; render(true); return; }
        S.armedUntil = 0; await send({ t: 'disarm' });                                  // arming again shows the warning again
      }
      S.cfg[kind] = next; if (kind === 'live' && S.cfg.enabled && JSON.stringify(was) !== JSON.stringify(S.cfg.live)) { S.cfg.enabled = false; setStatus('idle', 'Live settings changed: the bot stopped. Press Start to continue.'); } }
    else if (el.dataset.acct !== undefined) { await chooseAccount(el.value); }
    else if (el.dataset.len !== undefined) {
      const kind = S.cfg.account, was = S.cfg[kind], raw = { ...was };
      if (el.value === 'candle') raw.expiry = 'candle'; else { raw.expiry = 'fixed'; raw.expirySec = +el.value; }
      S.cfg[kind] = C.normalizeAccount(raw, kind);
      if (kind === 'live' && S.cfg.enabled && JSON.stringify(was) !== JSON.stringify(S.cfg.live)) { S.cfg.enabled = false; setStatus('idle', 'Live settings changed: the bot stopped. Press Start to continue.'); }
    }
    else if (el.dataset.strat !== undefined) {
      const kind = S.cfg.account, was = S.cfg[kind];
      const list = el.value ? [el.value] : [];                                          // one strategy at a time: the drop-down holds one value, empty = none
      S.cfg[kind] = C.normalizeAccount({ ...was, strategies: list }, kind);
      if (kind === 'live' && S.cfg.enabled && JSON.stringify(was) !== JSON.stringify(S.cfg.live)) { S.cfg.enabled = false; setStatus('idle', 'Live settings changed: the bot stopped. Press Start to continue.'); }
    }
    else if (g) { S.cfg = C.normalizeConfig({ ...S.cfg, [g]: el.value }); }
    else if (s) { S.cfg.selectors = { ...S.cfg.selectors, [s]: el.value.trim() }; page = newPage(); }
    await saveCfg(); if (g === 'voice' || g === 'voiceName' || g === 'voiceLang') voice.warm(); S.settingsDirty = true; render(true);
  }

  // ------------------------------------------------------------------ start
  async function init() {
    const v = await store.get(['cfg', 'ledger', 'decisions', 'ui', 'known', 'tzbPreview', 'botLock', 'botLive', 'ind', 'syncState', 'importUndo', 'pairReads']);
    S.canUndo = !!v.importUndo;
    S.locked = v.botLock === 'off' || v.botLock === 'signin' ? v.botLock : '';       // (a reload does not bring a switched-off bot back)
    S.liveOk = v.botLive === true;
    S.known = v.known && typeof v.known === 'object' ? v.known : {};
    S.cfg = C.normalizeConfig(v.cfg); S.ledger = Array.isArray(v.ledger) ? v.ledger : []; S.decisions = Array.isArray(v.decisions) ? v.decisions : []; S.ui = { ...S.ui, ...(v.ui || {}) };
    if (S.cfg.enabled) { S.cfg.enabled = false; await saveCfg(); }                   // a page load never resumes trading by itself: you press Start
    takeReads(v.pairReads);
    page = newPage();
    window.postMessage({ __tzbAsk: 'account' }, '*');                           // (the page may have connected before this panel started)
    setStatus('idle', 'Stopped. Choose the account, check the page, then press Start.');
    S.sync = v.syncState || null;
    if (v.ind) takeInd(v.ind); else mirrorInd();
    try { chrome.storage.onChanged.addListener(onStored); } catch (_) { /* ignore */ }
    send({ t: 'sync' });                                                        // the settings saved on your account, and again every minute for a change made on another computer
    setInterval(() => { send({ t: 'sync' }); }, 60000);
    loadStrategies(true).catch(() => {});
    voice.warm();
    checkAccess().catch(() => {});
    setInterval(() => { checkAccess().catch(() => {}); }, ACCESS_EVERY);
    setInterval(() => { if (voice.kokoro() && S.cfg.voice !== 'off' && (!S.tts || S.tts.state !== 'ready' || S.ui.tab === 'set')) voice.ask('status').catch(() => {}); }, 2000);
    if (v.tzbPreview) showPreview(true);                                        // left open last time
    const frame = () => { try { paintBars(); } catch (_) { /* a frame must never stop the next one */ } requestAnimationFrame(frame); }; requestAnimationFrame(frame);
    (async () => { for (;;) { const t0 = Date.now(); try { await poll(); } catch (_) { /* keep going */ } await new Promise((r) => setTimeout(r, S.cfg.enabled ? Math.max(40, 400 - (Date.now() - t0)) : 1500)); } })();      // one poll after another: while the bot runs the server holds each one until a signal exists
    setInterval(tick, 1000);
    setInterval(mirrorInd, 2000);
    setInterval(() => { judgeChart().catch(judgeFailed).then(scanPairs).catch(() => {}); }, 100);      // often: the trade has to go in as the candle opens
    setInterval(() => { earlyEntry().catch(() => {}); }, 100);
    setInterval(() => { lateEntry().catch(() => {}); }, 100);
    setInterval(() => { recoveryAtOpen().catch(() => {}); }, 100);
    setInterval(() => { tidyTabs().catch(() => {}); }, 1000);
    setInterval(() => { try { paintMeter(); } catch (_) { /* the next one */ } }, 200);
    setInterval(() => { lookChart().catch(() => {}); }, 500);
    setInterval(() => { report().catch(() => {}); }, 4000);
    window.__tzb = { lookChart, moodNow, stopScan, scanMore, leavePair, checkAccess, earlyEntry, lateEntry, recoveryAtOpen, scanPairs, tidyTabs, paintMeter, betterPrice, judgeChart, playBeam, toast, testTap, paintLive, voice, S, decideNow, handleSignal, onHook, poll, tick, report, render, loadStrategies, kill, setEnabled, setTradesPaused, chooseAccount, fire, prepare };      // for the tests and for debugging in the console
    render(true);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
