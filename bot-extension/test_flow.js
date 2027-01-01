// End-to-end test of the real content script (core.js + page.js + content.js) on a fake Quotex page with a mocked chrome API.
//   JSDOM_PATH=<folder with node_modules/jsdom> node test_flow.js
const assert = require('assert');
const fs = require('fs');
const { build, JSDOM } = require('./test_fixture.js');
if (!JSDOM) { console.log('flow tests skipped (jsdom not installed; set JSDOM_PATH)'); process.exit(0); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const code = ['face.js', 'indicators-core.js', 'core.js', 'page.js', 'book.js', 'preview.js', 'content.js'].map((f) => fs.readFileSync(__dirname + '/' + f, 'utf8'));

const NOW = () => Date.now() / 1000;
const signal = (o = {}) => ({
  kind: 'signal', id: Math.floor(Math.random() * 1e6), symbol: 'USDDZD_otc', name: 'USD/DZD (OTC)', market: 'OTC', tf: 60, direction: 'CALL', tier: 'A', strength: 0.7, agree: 3, payout: 83,
  target_t: NOW() - 1, expire_t: NOW() + 59, strategy: 'Zone reversal', strategy_id: 7, bot: true, factors: [{ name: 'Demand zone', vote: 1, note: 'fresh demand zone touched' }],
  tier_stats: { n: 400, wins: 240, acc: 0.6, lo: 0.552, hi: 0.646 }, pair_stats: { n: 30, wins: 18, acc: 0.6, lo: 0.4, hi: 0.77 }, ...o,
});

/** a page with the bot loaded; `cfg` is what is in storage when the page loads */
// An assignment without let / const throws in Chrome ('use strict') but quietly makes a global inside jsdom: so no test below may leave a new global behind.
const pages = [];
const leaked = () => [...new Set(pages.flatMap(({ w, names }) => Object.getOwnPropertyNames(w).filter((n) => !names.has(n) && !/^(__|TZB_|speechSynthesis$|SpeechSynthesisUtterance$)/.test(n))))];

async function start({ cfg = {}, pageOpts = {}, stored = {} } = {}) {
  const { w, d, log, page } = build({ chartLabels: [], ...pageOpts });
  const mem = { cfg: cfg.__raw || { account: 'demo', demo: { mode: 'auto', proof: 'off', maxLate: 8 }, ...cfg }, ...JSON.parse(JSON.stringify(stored)) }, sent = [];
  const realST = w.setTimeout.bind(w);
  w.setTimeout = (f, ms, ...a) => realST(f, ms >= 8000 ? w.__confirmMs || 80 : ms, ...a);        // the 8 s "broker did not confirm" wait, shortened
  const watchers = [];
  w.chrome = {
    storage: { local: { get: (k, cb) => cb(JSON.parse(JSON.stringify(mem))), set: (o, cb) => { Object.assign(mem, JSON.parse(JSON.stringify(o))); cb && cb(); } }, onChanged: { addListener(f) { watchers.push(f); } } },
    runtime: { lastError: null, sendMessage: (m, cb) => { sent.push(m); const r = bg(m); cb && cb(r); } },
  };
  if (!cfg.__raw) for (const k of ['demo', 'live']) mem.cfg[k] = { strategies: ['7'], ...(mem.cfg[k] || {}) };       // the bot trades nothing until a strategy is ticked: these tests tick the one their signals come from
  const state = { armedUntil: 0, killed: null, reports: [], reportOk: true };
  const bg = (m) => {
    if (m.t === 'report') { if (state.reportOk) state.reports.push(m); return { ok: state.reportOk, err: state.reportOk ? '' : 'HTTP 500' }; }
    if (m.t === 'strategies') { state.lastStrategiesMsg = m; } if (m.t === 'strategies') return { ok: true, now: NOW(), activity: { 7: { last: NOW() - 100, n: 3 } }, probe: { 9: { n: 40, reason: 'no confluence', dir: 'SKIP', sym: 'EURUSD_otc', tf: 60, t: NOW() - 20 } }, chart: { tf: 60, symbol: 'USDDZD_otc', age: 4 }, list: [{ id: '7', name: 'Zone reversal', status: 'live', source: 'own' }, { id: '9', name: 'Scalper', status: 'live', source: 'library' }] };
    if (m.t === 'chart' && m.strategy && state.judge) return state.judge(m);
    if (m.t === 'poll') return { ok: true, err: '', skew: 0, armedUntil: state.armedUntil, killed: state.killed, events: [], seq: 1, ctx: null };
    if (m.t === 'kill') { state.killed = m.why; state.armedUntil = 0; return { ok: true }; }
    if (m.t === 'resume') { state.killed = null; return { ok: true }; }
    if (m.t === 'access') return state.access || { known: true, locked: '', live: true };
    if (m.t === 'arm') { state.armedUntil = Math.floor(NOW()) + m.minutes * 60; return { ok: true, armedUntil: state.armedUntil }; }
    if (m.t === 'disarm') { state.armedUntil = 0; return { ok: true }; }
    return null;
  };
  for (const c of code) w.eval(c);
  await sleep(60);
  pages.push({ w, names: new Set(Object.getOwnPropertyNames(w)) });
  /** what sync.js does when the account's settings come in: writes them to storage, and Chrome tells the page */
  const arrive = (values) => { const ch = {}; for (const [k, v] of Object.entries(values)) { mem[k] = v; ch[k] = { newValue: JSON.parse(JSON.stringify(v)) }; } watchers.forEach((f) => f(ch, 'local')); };
  return { w, d, log, page, bot: w.__tzb, mem, sent, state, arrive };
}
const openMsg = (ev, o = {}) => ({ kind: 'order', dir: 'in', n: 's_orders/open', d: { id: 555, asset: ev.symbol, amount: 1, command: 0, isDemo: 1, ...o } });
const closeMsg = (o = {}) => ({ kind: 'order', dir: 'in', n: 's_orders/close', d: { deals: [{ id: 555, amount: 1, profit: 1.83, ...o }] } });

(async () => {
  // ---- 0. the zone preview over the chart: the button lays it over the page, it sends the server the candles this tab holds, the choice is remembered, the ✕ closes it
  {
    const p = await start();
    const min = Math.floor(NOW() / 60) * 60, rows = [5, 4, 3, 2, 1].map((n) => [min - 60 * n, 1, 1.1, 1.2, 0.9, 20, min - 60 * n + 59]);
    p.w.TZB_BOOK.history('NZDCHF_otc', 60, rows, [[NOW(), 1.15]]);
    const shadow = () => p.d.getElementById('tzb-host').shadowRoot, btn = () => shadow().querySelector('[data-a="preview"]'), over = () => p.d.getElementById('tzb-preview');
    assert(btn() && /Show zones/.test(btn().textContent) && !over());
    btn().click(); await sleep(40);
    assert(over(), 'the overlay is on the page');
    const asked = p.sent.filter((m) => m.t === 'chart').at(-1);
    assert.deepStrictEqual([asked.symbol, asked.tf], ['NZDCHF_otc', 60]);
    const given = JSON.parse(JSON.stringify(asked.candles));              // a plain copy: the page runs in another realm
    assert.deepStrictEqual(given.map((c) => c[0]), rows.map((r) => r[0]), 'the finished candles, not the running one');
    assert.deepStrictEqual(given[0].slice(1), [1, 1.2, 0.9, 1.1], 'open, high, low, close');
    assert.strictEqual(p.mem.tzbPreview, true); assert(/Hide zones/.test(btn().textContent));
    assert(/NZDCHF OTC · 1 min/.test(over().shadowRoot.querySelector('.t').textContent), over().shadowRoot.querySelector('.t').textContent);
    assert.strictEqual(p.log.buy + p.log.sell, 0, 'looking never trades');
    over().shadowRoot.querySelector('.x').click(); await sleep(20);
    assert(!over() && p.mem.tzbPreview === false && /Show zones/.test(btn().textContent));
  }

  // ---- 0d. settings as a file: out as JSON, into another browser; nothing replaced without a yes, never under a running bot, and it can be undone
  {
    const giver = await start({ cfg: { demo: { mode: 'auto', proof: 'off', stake: 250, recovery: 'mtg', mtgSteps: 2, maxStake: 900, testing: true }, voice: 'off' } });
    let copied = '';
    Object.defineProperty(giver.w.navigator, 'clipboard', { configurable: true, value: { writeText: async (t) => { copied = t; } } });
    const panel = (p) => { const r = p.d.getElementById('tzb-host').shadowRoot; p.bot.S.ui.tab = 'set'; p.bot.render(true); return r.getElementById('c'); };
    panel(giver).querySelector('[data-a="copy"]').click(); await sleep(40);
    const file = JSON.parse(copied);
    assert.strictEqual(file.app, 'tradzen-bot'); assert.strictEqual(file.demo.stake, 250); assert.strictEqual(file.demo.testing, false); assert.strictEqual(file.panel.voice, 'off');
    assert.deepStrictEqual(file.strategies, { 7: 'Zone reversal' });
    for (const never of ['"enabled"', '"token"', 'ledger', '"account"', 'selectors']) assert(!copied.includes(never), never);
    assert(/Copied/.test(panel(giver).textContent));

    const p = await start({ cfg: { demo: { mode: 'auto', proof: 'off', stake: 5 } } }), asked = [];
    let yes = false; p.w.confirm = (t) => { asked.push(t); return yes; };
    const paste = async (text) => { const box = panel(p).querySelector('[data-paste]'); box.value = text; box.dispatchEvent(new p.w.Event('input', { bubbles: true })); box.dispatchEvent(new p.w.Event('change', { bubbles: true })); panel(p).querySelector('[data-a="import"]').click(); await sleep(60); };
    await paste('{"app":"other"}'); assert(/not a Tradzen Bot settings file/.test(panel(p).textContent) && !asked.length);
    await paste(copied);
    assert(asked.length === 1 && /DEMO: stake 250\.00, MTG up to step 2/.test(asked[0]), asked[0]);
    assert.strictEqual(p.bot.S.cfg.demo.stake, 5, 'nothing changes without a yes');
    yes = true; p.bot.S.cfg.enabled = true;
    await paste(copied); assert(/Stop the bot first/.test(panel(p).textContent) && p.bot.S.cfg.demo.stake === 5);
    p.bot.S.cfg.enabled = false;
    await paste(copied);
    assert.strictEqual(p.mem.cfg.demo.stake, 250); assert.strictEqual(p.mem.cfg.voice, 'off'); assert.strictEqual(p.mem.cfg.enabled, false);
    assert.strictEqual(p.mem.alerts, true); assert(/Imported/.test(panel(p).textContent));
    panel(p).querySelector('[data-a="undoimport"]').click(); await sleep(60);
    assert.strictEqual(p.mem.cfg.demo.stake, 5); assert(!panel(p).querySelector('[data-a="undoimport"]'));
    assert.strictEqual(p.log.buy + p.log.sell, 0);
  }

  // ---- 0c. the candle meter is there with the bot stopped, for a strategy without zones too: its own look at the chart, never a trade
  {
    const p = await start(), meter = () => { p.bot.paintMeter(); return p.d.getElementById('tzb-host').shadowRoot.querySelector('[data-meter]').textContent; };
    const min = Math.floor(NOW() / 60) * 60, rows = [5, 4, 3, 2, 1].map((n) => [min - 60 * n, 1, 1.1, 1.2, 0.9, 20, min - 60 * n + 59]);
    let asked = null, answer = { ok: true, look: true, judged: { supported: true, dir: 'SKIP', trend: null, watch: null, wick: null, signal: null, meter: { side: 'PUT', ready: true, pct: 100, why: '', note: 'Nearest lines: 1.2 above.', checks: [{ name: 'Trap at a line', ok: true }] } } };
    p.state.judge = (m) => { if (m.look) asked = JSON.parse(JSON.stringify(m)); return answer; };
    assert.strictEqual(p.bot.S.cfg.enabled, false);
    p.w.TZB_BOOK.history('NZDCHF_otc', 60, rows, [[NOW(), 1.15]]);
    Object.defineProperty(p.d, 'hidden', { configurable: true, get: () => false });
    p.bot.render(true); p.bot.S.lookAfter = 0; await p.bot.lookChart(); await sleep(20);
    assert(asked, 'the meter asks for itself');
    assert.strictEqual(asked.candles.at(-1)[0], min, 'with the running candle');
    assert(/PUT ready/.test(meter()) && /the bot is stopped/.test(meter()) && /Trap at a line/.test(meter()) && /Nearest lines/.test(meter()), meter());
    // a server without the meter says so
    answer = { ok: true, judged: { supported: true, dir: 'SKIP' } }; p.bot.S.look = null; p.bot.S.lookAfter = 0; await p.bot.lookChart();
    assert(/deploy the latest version/.test(meter()), meter());
    assert.strictEqual(p.log.buy + p.log.sell, 0, 'looking never trades');
  }

  // ---- 0a. settings kept with the account: asked for when the page loads, and what comes back is shown at once
  {
    const p = await start(), shadow = () => p.d.getElementById('tzb-host').shadowRoot, c = () => shadow().getElementById('c');
    assert(p.sent.some((m) => m.t === 'sync'), 'the page asks for the account\'s settings');
    assert.strictEqual(Object.keys(p.mem.ind).sort().join(), [...p.w.TZB_IND.LIST].map((d) => d.id).sort().join(), 'the indicator switches are kept with the settings');
    p.bot.S.ui.tab = 'set'; p.bot.render(true);
    assert(!/your account/.test(c().textContent), 'nothing is claimed before the first round');
    p.arrive({ syncState: { ok: false, err: 'HTTP 401' } }); assert(/Not saved to your account yet \(HTTP 401\)/.test(c().textContent));
    p.arrive({ syncState: { ok: true, err: '' } }); assert(/Saved to your account/.test(c().textContent));
    p.arrive({ cfg: { ...p.mem.cfg, voice: 'off', demo: { ...p.mem.cfg.demo, stake: 777 } }, ui: { ...(p.mem.ui || {}), motion: 'system' }, ind: { wicks: true } });
    assert.strictEqual(p.bot.S.cfg.demo.stake, 777); assert.strictEqual(p.bot.S.cfg.voice, 'off'); assert.strictEqual(p.bot.S.ui.motion, 'system');
    assert.strictEqual(c().querySelector('input[data-k="stake"]').value, '777');
    assert.strictEqual(p.w.TZB_IND.isOn('wicks'), true);
    p.w.TZB_IND.setOn('wicks', false);
  }

  // ---- 0b. the Indicators tab (where the Log tab was): lists every indicator, switches it for this page; the log is under Settings
  {
    const p = await start(), shadow = () => p.d.getElementById('tzb-host').shadowRoot, c = () => shadow().getElementById('c');
    assert.deepStrictEqual([...shadow().querySelectorAll('.tab')].map((b) => b.textContent), ['Bot', 'Pairs', 'Indicators', 'Settings']);
    shadow().querySelector('.tab[data-v="ind"]').click(); await sleep(20);
    assert.strictEqual(c().querySelectorAll('[data-a="ind"]').length, p.w.TZB_IND.LIST.length);
    c().querySelector('[data-v="wicks"]').click(); await sleep(20);
    assert.strictEqual(p.w.TZB_IND.isOn('wicks'), true); assert(/On/.test(c().querySelector('[data-v="wicks"]').textContent));
    c().querySelector('[data-v="wicks"]').click(); await sleep(20); assert.strictEqual(p.w.TZB_IND.isOn('wicks'), false);
    p.bot.S.ui.tab = 'log'; p.bot.render(true); assert.strictEqual(p.bot.S.ui.tab, 'bot', 'a saved Log tab opens the Bot tab');
    p.bot.S.ui.tab = 'set'; p.bot.render(true); assert(/Activity log/.test(c().textContent));
    assert.deepStrictEqual([...c().querySelectorAll('.grp > summary b')].map((b) => b.textContent), ['Trading', 'Auto stop', 'Stake & recovery', 'Pair switching', 'Signals & filters', 'Entry & timing', 'Daily limits', 'Voice & look', 'Tools', 'Backup & share']);
    // a pill sets the value the way a drop-down did, and is saved
    c().querySelector('[data-k="mode"] [data-v="confirm"]').click(); await sleep(30);
    assert.strictEqual(p.mem.cfg.demo.mode, 'confirm'); assert.strictEqual(c().querySelector('[data-k="mode"] .on').dataset.v, 'confirm');
    const won = c().querySelector('[data-k="winSwitch"]'); won.checked = true; won.dispatchEvent(new p.w.Event('change', { bubbles: true })); await sleep(30);
    assert.strictEqual(p.mem.cfg.demo.winSwitch, true); assert(c().querySelector('[data-k="winSwitchAt"]'), 'how many wins is asked once it is on');
  }

  // ---- 1. demo, automatic: signal -> pair switched, stake and time set, Buy pressed, broker confirms, result recorded
  let t = await start();
  assert.strictEqual(t.bot.S.cfg.enabled, false, 'a page load never starts trading by itself');
  await t.bot.setEnabled(true); assert.strictEqual(t.bot.S.cfg.enabled, true);
  const spoken = []; t.w.SpeechSynthesisUtterance = function (text) { this.text = text; }; t.w.speechSynthesis = { pending: false, speaking: false, cancel() {}, speak(u) { spoken.push(u.text); } };
  assert.strictEqual(t.bot.S.cfg.voice, 'trades', 'the voice explanation is on by default');
  let ev = signal();
  await t.bot.handleSignal(ev);
  assert.strictEqual(t.log.buy, 1, 'Buy pressed for a CALL'); assert.strictEqual(t.log.sell, 0);
  assert.strictEqual(t.page.pair().name, 'USD/DZD (OTC)', 'the pair was switched to the signal pair');
  assert.strictEqual(t.page.stakeNow(), 1); assert(t.page.timeNow() >= 55 && t.page.timeNow() <= 59, 'expiry = until the signal candle ends: ' + t.page.timeNow());
  assert.strictEqual(t.bot.S.ledger.length, 1); assert.strictEqual(t.bot.S.ledger[0].status, 'open');
  const dec = t.bot.S.decisions[t.bot.S.decisions.length - 1]; assert.strictEqual(dec.action, 'trade'); assert(/Bullish bias/.test(dec.explain) && /break even/.test(dec.explain), 'the explanation is stored with the trade');
  t.bot.onHook(openMsg(ev)); assert.strictEqual(t.bot.S.ledger[0].confirmed, true); assert.strictEqual(t.bot.S.ledger[0].id, '555'); assert.strictEqual(t.bot.S.killed, null);
  assert(spoken.length === 1 && /^Call, USD DZD\. Stake 1, \d+ seconds\.$/.test(spoken[0]), 'the key points are spoken when the trade is placed: ' + spoken[0]);
  t.bot.onHook(closeMsg()); const row = t.bot.S.ledger[0];
  assert.strictEqual(spoken[1], 'Win, plus 0.83. Today plus 0.83.', 'and the result');
  assert(t.bot.S.ledger[0].bal > 0, 'the balance before the trade is kept: a profit target in % counts from it');
  assert.strictEqual(row.status, 'win'); assert.strictEqual(row.net, 0.83);
  assert.strictEqual(t.mem.ledger.length, 1, 'the ledger is saved');
  await t.bot.handleSignal(ev); assert.strictEqual(t.log.buy, 1, 'the same signal is never traded twice');
  // the next signal while a trade is still open is refused
  ev = signal({ id: 2 }); await t.bot.handleSignal(ev); assert.strictEqual(t.log.buy, 2, 'after the result, the next signal trades');
  const ev2 = signal({ id: 3 }); await t.bot.handleSignal(ev2); assert.strictEqual(t.log.buy, 2, 'one trade at a time'); assert(/open/.test(t.bot.S.decisions.at(-1).why));
  assert(/still open on USD\/DZD \(OTC\) \(\d+ s to go\)/.test(t.bot.S.decisions.at(-1).why), t.bot.S.decisions.at(-1).why);      // which one, and how long
  { const live = t.bot.S.ledger.at(-1), end = live.expireAt; live.expireAt = NOW() - 30;                                               // its time is over, its result never came
    await t.bot.handleSignal(signal({ id: 4 })); assert(/ended (29|30|31) s ago, but Quotex has not sent its result/.test(t.bot.S.decisions.at(-1).why), t.bot.S.decisions.at(-1).why);
    live.expireAt = end; }

  // ---- 1b. the Bot page on the server hears about it: trade with its reason, the decisions, the bot's own state; a refused report is sent again
  t.state.reportOk = false; await t.bot.report(); assert.strictEqual(t.state.reports.length, 0); assert.strictEqual(t.bot.S.reportOk, false); assert(t.bot.S.reportErr, 'why it failed is kept for Diagnostics');
  t.state.reportOk = true; await t.bot.report();
  const rep = t.state.reports.at(-1); assert.strictEqual(t.bot.S.reportErr, '', 'cleared by the next good report'); assert(t.bot.S.reportAt > 0);
  assert(rep.trades.every((x) => x.sec > 0), 'the expiry goes with each trade'); assert('pair' in rep.status && 'trend' in rep.status && rep.status.step === 0, 'the state says what is watched right now');
  assert.strictEqual(rep.trades.length, 2, 'both trades went out after the server was back'); const won = rep.trades.find((x) => x.status === 'win');
  assert(won && won.net === 0.83 && won.account === 'demo' && won.side === 'CALL' && String(won.sig) === String(t.bot.S.ledger[0].sig) && won.why, 'the settled trade carries its result and the reason given');
  assert(rep.decisions.length >= 3 && rep.decisions.some((x) => x.action === 'trade' && /Bullish bias/.test(x.explain)), 'decisions go with their explanation');
  assert.deepStrictEqual([rep.status.account, rep.status.enabled, rep.status.mode, rep.status.killed, rep.status.armed], ['demo', true, 'auto', null, false]);
  await t.bot.report(); assert.strictEqual(t.state.reports.at(-1).trades.length, 0, 'only a heartbeat when nothing changed'); assert.strictEqual(t.state.reports.at(-1).decisions.length, 0);

  // ---- 1c. strategies: the list comes from the server (only those made available to the bot), only ticked ones trade, the choice is saved per account
  const root1 = () => t.w.document.getElementById('tzb-host').shadowRoot, pick = async (id) => { t.bot.S.ui.tab = 'set'; t.bot.render(true); const el = root1().querySelector('[data-strat]'); el.value = id; el.dispatchEvent(new t.w.Event('change', { bubbles: true })); await sleep(20); t.bot.S.ui.tab = 'bot'; t.bot.render(true); };
  await sleep(120); t.bot.S.killed = null; t.state.killed = null; t.bot.S.cfg.enabled = true; t.bot.S.busyExec = false; t.bot.S.awaiting = null; t.bot.S.pending = null;      // the unconfirmed trade of step 1 has stopped the bot by now: start clean
  await t.bot.loadStrategies(true); assert.deepStrictEqual(Object.keys(t.bot.S.known).sort(), ['7', '9']);
  t.bot.S.ui.tab = 'bot'; t.bot.S.settingsDirty = true; t.bot.render(true);
  t.bot.S.ui.tab = 'set'; t.bot.render(true);
  {                                                            // the profit target as an amount or as a %, and the voice choices
    const set = async (sel, value) => { const el = root1().querySelector(sel); el.value = value; el.dispatchEvent(new t.w.Event('change', { bubbles: true })); await sleep(20); };
    assert(root1().querySelector('[data-k="dailyTarget"]') && !root1().querySelector('[data-k="dailyTargetPct"]'));
    await set('[data-k="targetKind"]', 'percent'); await set('[data-k="dailyTargetPct"]', '5');
    assert.strictEqual(t.mem.cfg.demo.targetKind, 'percent'); assert.strictEqual(t.mem.cfg.demo.dailyTargetPct, 5);
    assert(/on today's starting balance of/.test(root1().textContent), 'what the % comes to is shown');
    await set('[data-g="voiceLength"]', 'full'); assert.strictEqual(t.mem.cfg.voiceLength, 'full'); await set('[data-g="voiceLength"]', 'short');
    assert(root1().querySelector('[data-g="voiceName"]'), 'the voice can be chosen');
    await set('[data-k="dailyTargetPct"]', '0'); await set('[data-k="targetKind"]', 'amount');
    // Kokoro: the words go to the extension; while it is not ready (no answer here) the browser's voice says them
    const before = spoken.length, asked = () => t.sent.filter((m) => m.t === 'tts');
    await set('[data-g="voiceName"]', 'kokoro:af_heart');
    assert.strictEqual(t.mem.cfg.voiceName, 'kokoro:af_heart'); assert(asked().some((m) => m.cmd === 'load' && m.voice === 'af_heart'), 'loaded ahead of the first trade');
    assert(/Kokoro/.test(root1().querySelector('[data-voiceline]').textContent));
    t.bot.voice.say('Win, plus 1.'); await sleep(20);
    assert(asked().some((m) => m.cmd === 'say' && m.text === 'Win, plus 1.')); assert.strictEqual(spoken[before], 'Win, plus 1.');
    await set('[data-g="voiceName"]', ''); assert(asked().some((m) => m.cmd === 'close'), 'its memory is given back');
    // Hindi: the browser's Hindi voice speaks it (Kokoro is left out, and kept as the English choice)
    await set('[data-g="voiceName"]', 'kokoro:af_heart');
    const hindi = { name: 'Google हिन्दी', lang: 'hi-IN', localService: false };
    t.w.speechSynthesis.getVoices = () => [hindi];
    await set('[data-g="voiceLang"]', 'hi');
    assert.strictEqual(t.mem.cfg.voiceLang, 'hi'); assert(root1().querySelector('[data-g="voiceNameHi"]') && !root1().querySelector('[data-g="voiceName"]'));
    const count = asked().filter((m) => m.cmd === 'say').length, n = spoken.length;
    t.bot.voice.sayKind('result', { status: 'win', net: 2, today: 2 }); await sleep(20);
    assert.strictEqual(spoken[n], 'जीत, 2 का मुनाफा। आज कुल 2 का मुनाफा।', 'spoken by the browser voice');
    assert.strictEqual(asked().filter((m) => m.cmd === 'say').length, count, 'not given to Kokoro');
    t.w.speechSynthesis.getVoices = () => [{ name: 'Google US English', lang: 'en-US', localService: false }];
    assert.strictEqual(t.bot.voice.lang(), 'en', 'no Hindi voice: English is spoken');
    await set('[data-g="voiceLang"]', 'en'); assert.strictEqual(t.mem.cfg.voiceName, 'kokoro:af_heart'); await set('[data-g="voiceName"]', '');
    delete t.w.speechSynthesis.getVoices;
  }
  assert.strictEqual(root1().querySelector('[data-strat]').tagName, 'SELECT', 'the strategy is chosen from a drop-down'); assert.strictEqual(root1().querySelectorAll('[data-strat] option').length, 3, 'one entry per available strategy, plus None');
  assert.strictEqual(root1().querySelector('[data-strat]').value, '7'); assert(!root1().querySelector('[data-sall]'), 'there is no all strategies switch');
  t.bot.S.ui.tab = 'bot'; t.bot.render(true); assert(!root1().querySelector('[data-strat]'), 'the Bot tab has no strategy list: it is chosen in Settings only');
  await pick(''); assert.strictEqual(JSON.stringify(t.mem.cfg.demo.strategies), '[]', 'saved');
  let buys = t.log.buy; await t.bot.handleSignal(signal({ id: 771 }));
  assert.strictEqual(t.log.buy, buys, 'nothing ticked: nothing traded'); assert.strictEqual(t.bot.S.decisions.at(-1).code, 'no-strategy');
  await pick('9'); assert.strictEqual(JSON.stringify(t.mem.cfg.demo.strategies), '["9"]');
  await pick('7'); assert.strictEqual(JSON.stringify(t.mem.cfg.demo.strategies), '["7"]', 'one at a time: choosing 7 replaces 9'); await pick('9');
  await pick(''); assert.strictEqual(JSON.stringify(t.mem.cfg.demo.strategies), '[]', 'None clears it'); await pick('9');
  await t.bot.handleSignal(signal({ id: 772 })); assert.strictEqual(t.log.buy, buys, 'a strategy that is not ticked is not traded'); assert.strictEqual(t.bot.S.decisions.at(-1).code, 'strategy'); assert.strictEqual(t.bot.S.decisions.at(-1).strategy, 'Zone reversal');
  await t.bot.handleSignal(signal({ id: 773, strategy_id: 9, strategy: 'Scalper', bot: false })); assert.strictEqual(t.bot.S.decisions.at(-1).code, 'strategy-not-bot', 'ticked but not made available to the bot by its owner');
  t.bot.S.busyExec = false; t.bot.S.pending = null;
  t.bot.S.ui.tab = 'bot'; t.bot.render(true); assert(/Chart timeframe: following 1 min/.test(root1().getElementById('c').textContent), root1().getElementById('c').textContent); assert(/Chart timeframe: following 1 min - from the server: this page's chart label could not be read \(no "15s" \/ "1m" label found\)/.test(root1().getElementById('c').textContent), 'says where the timeframe came from: ' + root1().getElementById('c').textContent.slice(0, 600));
  await pick('7'); t.bot.render(true);
  assert(/made 3 signals in the last 30 min/.test(root1().getElementById('c').textContent), root1().getElementById('c').textContent); assert(/Reached the bot: \d+ signal/.test(root1().getElementById('c').textContent));
  await pick('9'); t.bot.render(true);
  assert(/40 evaluations since the server started. Its answer: SKIP - no confluence/.test(root1().getElementById('c').textContent), 'what the strategy last answered is shown when it made no signals');
  t.bot.S.ui.tab = 'set'; t.bot.render(true);

  // the running candle: time left and progress, painted without redrawing the panel; the drop-down is left alone while it is in use
  t.bot.S.ui.tab = 'bot'; t.bot.render(true);
  { const c = root1().getElementById('c'); t.bot.paintLive();
    const left = c.querySelector('[data-live="cleft"]'), fill = c.querySelector('[data-live="cfill"]');
    assert(/^\d:\d\d$/.test(left.textContent), 'time left in the candle: ' + left.textContent); assert(/%$/.test(fill.style.width), 'progress bar: ' + fill.style.width);
    assert(/^\d:\d\d$/.test(root1().querySelector('[data-live="mini"]').textContent), 'the header shows it too');
    t.bot.S.ui.tab = 'set'; t.bot.render(true); const c2 = root1().getElementById('c'); const before = c2.querySelector('[data-strat]'); before.focus(); t.bot.S.status = { tone: 'idle', text: 'changed while the list is open' }; t.bot.render();
    assert.strictEqual(c2.querySelector('[data-strat]'), before, 'the strategy list is not redrawn while it has focus'); before.blur(); t.bot.S.ui.tab = 'bot'; t.bot.render(true); }

  { const keep = t.bot.S.ctx; t.bot.S.ctx = { ...keep, chart: { tf: 15, age: 2 } }; t.bot.render(true); const c = root1().getElementById('c');
    assert(/15 s candle/.test(c.textContent), 'a 15 second chart shows a 15 second candle: ' + c.textContent.slice(0, 200)); t.bot.paintLive(); assert(/^0:\d\d$/.test(c.querySelector('[data-live="cleft"]').textContent) && +c.querySelector('[data-live="cleft"]').textContent.slice(2) <= 15, 'time left is within the 15 s candle'); t.bot.S.ctx = keep; t.bot.render(true);
    // the page's own toolbar label wins over what the server saw (the Sniffer may be late or silent)
    const tfl = t.w.document.createElement('div'); tfl.setAttribute('data-r', '12,520,40,30'); tfl.innerHTML = '<span data-r="12,520,40,30">5m</span>'; t.w.document.body.appendChild(tfl);
    t.bot.S.ctx = { ...keep, chart: { tf: 15, age: 2 } }; await sleep(1100); t.bot.render(true);
    assert(/5 min candle/.test(root1().getElementById('c').textContent), 'the chart label on the page (5m) beats the server reading (15 s): ' + root1().getElementById('c').textContent.slice(0, 160));
    tfl.remove(); t.bot.S.ctx = keep; await sleep(1100); t.bot.render(true); }

  // ---- 1d. the timeframe follows the chart the trader has open
  t.bot.S.ctx = { ...t.bot.S.ctx, chart: { tf: 300, age: 3 } }; await t.bot.handleSignal(signal({ id: 781, strategy_id: 9, strategy: 'Scalper', tf: 60 }));
  assert.strictEqual(t.bot.S.decisions.at(-1).code, 'timeframe'); assert(/5 minute/.test(t.bot.S.decisions.at(-1).why), t.bot.S.decisions.at(-1).why);
  t.bot.S.ui.tab = 'set'; t.bot.render(true); const box = root1().querySelector('[data-k="followChart"]'); box.checked = false; box.dispatchEvent(new t.w.Event('change', { bubbles: true })); await sleep(20);
  assert.strictEqual(t.bot.S.cfg.demo.followChart, false); buys = t.log.buy; await t.bot.handleSignal(signal({ id: 782, strategy_id: 9, strategy: 'Scalper', tf: 60 })); assert.strictEqual(t.log.buy, buys + 1, 'following the chart is switched off: any timeframe trades');
  t.bot.S.ui.tab = 'bot';

  // ---- 2. the order opened on the OTHER account: the bot stops itself
  t = await start(); await t.bot.setEnabled(true); ev = signal();
  await t.bot.handleSignal(ev); t.bot.onHook(openMsg(ev, { isDemo: 0 }));
  assert.strictEqual(t.bot.S.cfg.enabled, false); assert(/REAL account while the bot was set to DEMO/.test(t.bot.S.killed), t.bot.S.killed); await sleep(30); assert.strictEqual(t.state.killed, t.bot.S.killed, 'the background worker is told too');
  await t.bot.setEnabled(true); assert.strictEqual(t.bot.S.cfg.enabled, false, 'cannot start while the kill switch is on');

  // ---- 3. the broker never confirms: stops
  t = await start(); await t.bot.setEnabled(true); ev = signal();
  await t.bot.handleSignal(ev); assert.strictEqual(t.log.buy, 1); await sleep(300);
  assert(/did not confirm/.test(t.bot.S.killed)); assert.strictEqual(t.bot.S.ledger[0].status, 'unconfirmed');

  // ---- 4. confirm mode: prepared, nothing pressed until you press Take trade
  t = await start({ cfg: { account: 'demo', demo: { mode: 'confirm', proof: 'off', maxLate: 30 } } }); await t.bot.setEnabled(true); ev = signal({ target_t: NOW() - 3 });
  await t.bot.handleSignal(ev);
  assert.strictEqual(t.log.buy, 0); assert(t.bot.S.awaiting, 'waiting for the user'); assert.strictEqual(t.page.pair().name, 'USD/DZD (OTC)');
  const btn = t.w.document.getElementById('tzb-host').shadowRoot.querySelector('[data-a="take"]'); assert(btn, 'a Take trade button is shown');
  btn.dispatchEvent(new t.w.MouseEvent('click', { bubbles: true })); await sleep(300);
  assert.strictEqual(t.log.buy, 1); assert.strictEqual(t.bot.S.awaiting, null);
  // ...and a signal nobody confirmed in time expires
  t = await start({ cfg: { account: 'demo', demo: { mode: 'confirm', proof: 'off', maxLate: 2 } } }); await t.bot.setEnabled(true);
  await t.bot.handleSignal(signal({ target_t: NOW() - 0.5 })); assert(t.bot.S.awaiting); await sleep(2700);
  assert.strictEqual(t.bot.S.awaiting, null); assert.strictEqual(t.log.buy, 0); assert(/did not press/.test(t.bot.S.decisions.at(-1).why));

  // ---- 5. refusals that must never press anything
  t = await start(); await t.bot.setEnabled(true);
  await t.bot.handleSignal(signal({ target_t: NOW() - 60, expire_t: NOW() + 1, id: 11 }));
  await t.bot.handleSignal(signal({ id: 12, direction: 'SKIP' }));
  assert.strictEqual(t.log.buy + t.log.sell, 0);
  t = await start({ cfg: { account: 'demo', demo: { mode: 'auto', proof: 'off', minPayout: 90 } } }); await t.bot.setEnabled(true);
  await t.bot.handleSignal(signal({ id: 13, payout: 99 })); assert.strictEqual(t.log.buy, 0, 'the payout ON THE PAGE (83%) is what counts, not the 99% in the signal'); assert(/Payout 83%/.test(t.bot.S.decisions.at(-1).why));
  t = await start({ cfg: { account: 'demo', demo: { proof: 'proven' } } }); await t.bot.setEnabled(true);
  await t.bot.handleSignal(signal({ id: 21, tier_stats: { n: 100, wins: 52, acc: 0.52, lo: 0.42, hi: 0.62 } }));
  assert.strictEqual(t.log.buy, 0); assert(/Not proven/.test(t.bot.S.decisions.at(-1).why) || /settled trades/.test(t.bot.S.decisions.at(-1).why));
  t = await start(); await t.bot.setEnabled(true); t.page.setStake; t.bot.S.cfg.demo.block = 'dzd';
  await t.bot.handleSignal(signal({ id: 31 })); assert.strictEqual(t.log.buy, 0); assert(/block list/.test(t.bot.S.decisions.at(-1).why));

  // ---- 6. a PUT presses Sell
  t = await start(); await t.bot.setEnabled(true); await t.bot.handleSignal(signal({ direction: 'PUT', factors: [{ name: 'RSI', vote: -1, note: 'overbought' }] }));
  assert.strictEqual(t.log.sell, 1); assert.strictEqual(t.log.buy, 0);

  // ---- 6b. "Test the buttons": one demo tap on request, never on the real account, never without the confirmation
  t = await start(); let asked = 0; t.w.confirm = (m) => { asked++; t.lastAsk = m; return false; };
  assert.strictEqual(await t.bot.testTap('CALL'), false); assert.strictEqual(asked, 1); assert.strictEqual(t.log.buy, 0, 'declined: nothing is pressed'); assert(/DEMO account/.test(t.lastAsk));
  t.w.confirm = () => true;
  assert.strictEqual(await t.bot.testTap('CALL'), true); assert.strictEqual(t.log.buy, 1, 'Buy pressed by the test'); assert.strictEqual(t.log.sell, 0);
  const te = t.bot.S.ledger.at(-1); assert.strictEqual(te.strategy, 'Manual button test'); assert.strictEqual(te.account, 'demo'); assert.strictEqual(te.side, 'CALL'); assert.strictEqual(te.test, true);
  assert.strictEqual(await t.bot.testTap('PUT'), false, 'one trade at a time: the first is still open'); assert.strictEqual(t.log.sell, 0);
  t.bot.S.ledger.forEach((x) => { x.status = 'win'; }); t.bot.S.pending = null;
  assert.strictEqual(await t.bot.testTap('PUT'), true); assert.strictEqual(t.log.sell, 1, 'Sell pressed by the test');
  await sleep(200); assert(/Quotex showed no new trade|pressed/.test(t.bot.S.status.text), t.bot.S.status.text);
  t = await start({ cfg: { account: 'live' }, pageOpts: { path: '/en/trade', label: 'LIVE ACCOUNT' } }); t.w.confirm = () => true;
  assert.strictEqual(await t.bot.testTap('CALL'), false); assert.strictEqual(t.log.buy, 0, 'never on the real account'); assert(/DEMO account only/.test(t.bot.S.status.text), t.bot.S.status.text);

  // ---- 6c. the look: a toast when a trade is placed (and it goes away by itself), the scan beam while scanning, the candle bar, the signal's delay
  t = await start(); await t.bot.setEnabled(true); t.bot.S.ui.tab = 'bot'; t.bot.render(true);
  { const r = t.w.document.getElementById('tzb-host').shadowRoot;
    assert(r.getElementById('beam').classList.contains('sweep'), 'starting the bot sweeps the beam over the chart'); assert(!/\.scan\{position/.test(r.querySelector('style').textContent), 'the beam does not share a class with another part'); { const b = r.getElementById('beam'); const css = r.querySelector('style').textContent; for (const cl of b.classList) { if (cl === 'beam' || cl === 'sweep') assert(!new RegExp('(^|[}\\s,])\\.' + cl + '\\{').test(css.replace(/\.beam\.sweep/g, '')) || cl === 'beam', 'a beam class that other panel parts also use: ' + cl); } assert(!/(^|[}\s,])\.sweep\{/.test(css), 'sweep is used by the beam only'); } assert.strictEqual(r.querySelector('.hero .act').textContent, 'Scanning'); assert(r.getElementById('w').classList.contains('scanning'));
    t.bot.paintLive(); assert(/%$/.test(r.querySelector('.hero [data-live="cfill"]').style.width), 'the candle bar is painted');
    const before = t.bot.S.rx.n; await t.bot.handleSignal(signal({ id: 901, t: NOW() - 0.5 })); assert.strictEqual(t.bot.S.rx.n, before + 1); assert(t.bot.S.rx.lag >= 0.4 && t.bot.S.rx.lag < 5, 'how long the signal took to reach the bot: ' + t.bot.S.rx.lag);
    assert.strictEqual(t.log.buy, 1, 'the trade was placed');
    const toastEl = r.querySelector('.toast'); assert(toastEl && /Call placed on Quotex demo/.test(toastEl.textContent) && /ends in \d+ sec/.test(toastEl.textContent), toastEl && toastEl.textContent);
    await sleep(5600); assert(!r.querySelector('.toast'), 'the toast dismisses itself');
    await sleep(3500); assert(!r.getElementById('beam').classList.contains('sweep'), 'the beam goes away by itself'); t.bot.playBeam(); assert(r.getElementById('beam').classList.contains('sweep'), 'and comes back for a new pair or chart'); t.bot.setEnabled(false); t.bot.render(true); }

  // ---- 6d. the card names the side of the last signal once, and the pair and stake once
  t = await start(); await t.bot.setEnabled(true); t.bot.S.ui.tab = 'bot';
  await t.page.selectPair('USD/DZD (OTC)', { add: false }); await sleep(1100);             // the pair these signals are for (the panel reads the page once a second)
  { const r = t.w.document.getElementById('tzb-host').shadowRoot;
    t.bot.S.current = { ev: signal({ id: 949, symbol: 'NZDCHF_otc', name: 'NZD/CHF (OTC)', direction: 'PUT', strength: 100 }), d: { action: 'skip', code: 'busy', why: 'x' }, at: NOW() }; t.bot.render(true);
    const sig = () => r.querySelector('.hero .sig').textContent, count = (word) => shown().split(word).length - 1;
    const shown = () => { const c = r.querySelector('.hero').cloneNode(true); c.querySelectorAll('details').forEach((d) => d.remove()); return c.textContent; };      // (what is in sight)
    assert(sig().includes('NZD/CHF (OTC)'), 'a signal on another pair names it, so it is not taken for the pair at the top: ' + sig());
    t.bot.S.current = { ev: signal({ id: 950, direction: 'CALL', strength: 62 }), d: { action: 'skip', code: 'payout', why: 'x' }, at: NOW() }; t.bot.render(true);
    assert(/▲ CALL/.test(sig()) && /strength 62/.test(sig()) && /SKIPPED/.test(sig()) && !sig().includes('USD/DZD'), sig());
    assert.strictEqual(count('USD/DZD (OTC)'), 1, 'the pair is named once: ' + shown());
    // an open trade: its side and stake once, one clock, and the signal behind it says neither again
    t.bot.S.current = { ev: signal({ id: 951, direction: 'PUT', strength: 40 }), d: { action: 'trade', why: '' }, at: NOW() };
    const held = t.bot.S.ledger;
    t.bot.S.ledger = [{ account: 'demo', status: 'open', side: 'PUT', stake: 100, symbol: 'USDDZD_otc', name: 'USD/DZD (OTC)', sig: 951, ts: NOW(), expireAt: NOW() + 30, confirmed: true }];
    t.bot.S.status = { tone: 'open', text: 'Trade open: PUT USD/DZD (OTC), 100.00', at: NOW() }; t.bot.render(true);
    assert.strictEqual(shown().split('PUT').length - 1, 1, shown()); assert.strictEqual(shown().split('USD/DZD').length - 1, 1, shown()); assert.strictEqual(shown().split('100.00').length - 1, 1, shown());
    assert.strictEqual(r.querySelectorAll('#c .clock').length, 1); assert(!r.querySelector('#c [data-live="cleft"]'), 'the trade has the clock');
    assert(/In trade/.test(shown()) && /strength 40/.test(shown()), shown());
    t.bot.S.ledger = held; }

  // ---- 6e. Diagnostics: which conditions held on the last candle, and the zones the server saw
  t = await start({ cfg: { account: 'demo', demo: { strategies: ['7'] } } }); t.bot.S.activityAt = Date.now() / 1000;
  t.bot.S.probe = { 7: { n: 62, reason: 'only 1 factor(s) agree (need 3)', dir: 'SKIP', sym: 'USDDZD_otc', tf: 15, t: NOW() - 20, candles: 300,
    facs: [{ k: 'trend', n: "Supertrend points the trade's way", v: 1 }, { k: 'fresh', n: 'This candle touches a zone for the first time', v: 0 }, { k: 'reject', n: 'The candle closed back out of the zone', v: -1 }],
    zones: { candle: { open: 264.2, high: 264.25, low: 264.19, close: 264.24 }, dz: { lo: 264.18, hi: 264.2, tests: 1, since: 2 }, sz: null, room_up: 3.2, room_dn: 99 } } };
  t.bot.S.ui.tab = 'bot'; t.bot.render(true);
  { const txt = t.w.document.getElementById('tzb-host').shadowRoot.getElementById('c').textContent;
    assert(/CALL side holds · Supertrend points the trade's way/.test(txt) && /neither side · This candle touches a zone/.test(txt) && /PUT side holds · The candle closed back out/.test(txt), txt.slice(0, 900));
    assert(/Demand zone 264\.18 to 264\.2, visit 1, touched 2 candle/.test(txt) && /Supply zone: none touched/.test(txt) && /3\.2 ATR/.test(txt) && /none known/.test(txt), 'zones are shown: ' + txt.slice(0, 1200)); }

  // ---- 6e2. the zone-pullback strategy: structure, the zone on the signal candle and on this candle, and whether its push was valid
  t = await start({ cfg: { account: 'demo', demo: { strategies: ['7'] } } }); t.bot.S.activityAt = Date.now() / 1000;
  t.bot.S.probe = { 7: { n: 30, reason: 'only 2 factor(s) agree (need 3)', dir: 'SKIP', sym: 'NZDJPY_otc', tf: 15, t: NOW() - 5, candles: 400, mine: true,
    facs: [{ k: 'trend', n: 'The price structure runs the trade\'s way', v: 1 }, { k: 'zone', n: 'The candle before was the signal candle', v: 1 }, { k: 'confirm', n: 'This candle confirms', v: 0 }],
    eng: { bias: 1, candle: { open: 87.04, high: 87.05, low: 87.03, close: 87.035 }, before: { open: 87.06, high: 87.07, low: 87.02, close: 87.03 },
      prev: { dz: { lo: 87.01, hi: 87.04, visit: 1, nth: 1, valid: true }, sz: null }, now: { dz: { lo: 87.01, hi: 87.04, visit: 1, nth: 2, valid: true }, sz: null } } } };
  t.bot.S.ui.tab = 'bot'; t.bot.render(true);
  { const txt = t.w.document.getElementById('tzb-host').shadowRoot.getElementById('c').textContent;
    assert(/Price structure: up-trend \(higher highs and higher lows\)/.test(txt), txt.slice(-900));
    assert(/The candle before \(the signal candle if this one confirms\).*Demand zone 87\.01 to 87\.04 - valid \(its push broke the last swing\), visit 1, candle 1 of the visit/.test(txt), txt.slice(-900));
    assert(/This candle: open 87\.04.*candle 2 of the visit.*no supply zone touched/.test(txt), txt.slice(-900));
    t.bot.S.probe[7].eng.prev.dz.valid = false; t.bot.render(true);
    assert(/not valid \(its push made no new high \/ low\)/.test(t.w.document.getElementById('tzb-host').shadowRoot.getElementById('c').textContent), 'an invalid zone is called out'); }

  // ---- 6e3. Diagnostics says what the server did with the chart's history
  t = await start({ cfg: { account: 'demo', demo: { strategies: ['7'] } } }); t.bot.S.activityAt = Date.now() / 1000; t.bot.S.hist = null; t.bot.S.ui.tab = 'bot'; t.bot.render(true);
  { const txt = () => t.w.document.getElementById('tzb-host').shadowRoot.getElementById('c').textContent;
    assert(/Chart history: nothing has arrived since the server started - press F5/.test(txt()), txt().slice(-700));
    t.bot.S.histSeen = { state: 'wait', at: NOW() - 30, items: 1 }; t.bot.render(true);
    assert(/the chart feed sent it.*but the server did not take it - it waits for the Quotex account on this tab to be the one linked/.test(txt()), txt().slice(-700));
    t.bot.S.histSeen = { state: 'on', at: NOW() - 30, items: 2 }; t.bot.render(true);
    assert(/the chart feed sent 2 history items.*none of them for this pair/.test(txt()), txt().slice(-700)); t.bot.S.histSeen = null; 
    // the bot's own price feed line (it works without the Sniffer)
    const feedLine = (f) => { t.bot.S.feed = f; t.bot.render(true); return (txt().match(/Own price feed:[^]*?(?=Signal feed:)/) || [''])[0]; };
    assert(/the old Tradzen extension is on this page too: remove it/.test(feedLine({ on: true, mode: 'own', ok: true, requests: 3, live: 'on', hold: [], contrib: 'on', rows: 5, rowsNew: 5, queued: 0, sniffer: true })));
    assert(/switched off/.test(feedLine({ on: false, mode: 'off' })));
    assert(/did not answer \(HTTP 401/.test(feedLine({ on: true, mode: 'own', ok: false, err: 'HTTP 401', requests: 2 })));
    assert(/nothing sent yet/.test(feedLine({ on: true, mode: 'own', ok: null, requests: 0 })));
    assert(/sending live prices of GBPJPY_otc; candles: 420 sent, 380 new, 2 waiting/.test(feedLine({ on: true, mode: 'own', ok: true, requests: 9, live: 'on', hold: ['GBPJPY_otc'], contrib: 'on', rows: 420, rowsNew: 380, queued: 2 })), feedLine({ on: true, mode: 'own', ok: true, requests: 9, live: 'on', hold: ['GBPJPY_otc'], contrib: 'on', rows: 420, rowsNew: 380, queued: 2 }));
    assert(/candles paused for your account/.test(feedLine({ on: true, mode: 'own', ok: true, requests: 9, live: 'on', hold: [], contrib: 'paused', rows: 0, rowsNew: 0, queued: 0 })));
    assert(/Quotex account: mismatch - this token is yantrixlab's; the Quotex account on this tab ends in 123, the one linked to it ends in 771/.test(feedLine({ on: true, mode: 'own', ok: true, requests: 2, live: 'wait', contrib: 'wait', hold: [], rows: 0, rowsNew: 0, queued: 2, link: 'mismatch', user: 'yantrixlab', tabHint: '123', linkHint: '771' })));
    t.bot.S.feed = null;
    t.bot.S.hist = { rows: 195, tf: 15, new: 190, to: NOW() - 130, at: NOW() - 20, result: 'seeded' }; t.bot.render(true);
    assert(/Chart history: 195 candles of 15 s received.*seeded/.test(txt()), txt().slice(-700)); }

  // ---- 6f. the server's answer is for another pair than the chart: the panel says so and shows no conditions
  { t.bot.S.ctx = { ...t.bot.S.ctx, chart: { tf: 15, symbol: 'NZDJPY_otc', age: 1 } };
    t.bot.S.probe = { 7: { n: 85, reason: 'warming up (51/60 candles)', dir: 'SKIP', sym: 'USDEGP_otc', tf: 300, t: NOW() - 18, mine: false, facs: [{ k: 'trend', n: 'T', v: 1 }] } }; t.bot.render(true);
    const txt = t.w.document.getElementById('tzb-host').shadowRoot.getElementById('c').textContent;
    assert(/has not judged the pair and timeframe on your chart yet \(NZDJPY_otc, 15 s\)/.test(txt) && !/CALL side holds/.test(txt), txt.slice(-700)); }

  // ---- 6g. the panel tells the server which pair and timeframe it has open (read off the page)
  t = await start({ cfg: { account: 'demo', demo: { strategies: ['7'] } } }); await t.bot.loadStrategies(true);
  { const m = t.state && t.state.lastStrategiesMsg; assert(m, 'the strategies call was seen'); assert.strictEqual(m.symbol, 'NZDCHF_otc', JSON.stringify(m)); assert(m.tf > 0, JSON.stringify(m)); }

  // ---- 7. account safety on the real-money side
  t = await start({ cfg: { account: 'live' } });          // page is on DEMO, bot on LIVE
  await t.bot.setEnabled(true); assert.strictEqual(t.bot.S.cfg.enabled, false, 'cannot start on the wrong account page');
  t = await start({ pageOpts: { path: '/en/trade', label: 'LIVE ACCOUNT' }, cfg: { account: 'live', live: { mode: 'auto', proof: 'off' } } });
  assert.strictEqual(t.bot.S.cfg.account, 'live'); await t.bot.setEnabled(true); assert.strictEqual(t.bot.S.cfg.enabled, true, 'page and bot agree on the real account');
  await t.bot.handleSignal(signal({ id: 41 })); assert.strictEqual(t.log.buy, 0, 'LOCKED: a real-account page and a live bot still cannot trade until armed');
  assert(/locked/i.test(t.bot.S.decisions.at(-1).why));
  t.state.armedUntil = Math.floor(NOW()) + 600; t.bot.S.armedUntil = t.state.armedUntil;
  await t.bot.handleSignal(signal({ id: 42 })); assert.strictEqual(t.log.buy, 1, 'armed: trades');
  assert.strictEqual(t.bot.S.ledger[0].account, 'live');
  t.bot.onHook(openMsg(signal({ id: 42 }), { isDemo: 1 }));
  assert(/DEMO account while the bot was set to LIVE/.test(t.bot.S.killed) && t.bot.S.cfg.enabled === false, 'a demo order while on live stops it too');
  await sleep(30); assert.strictEqual(t.state.armedUntil, 0, 'the kill switch also disarms');
  // arming ran out while running -> stops by itself
  t = await start({ pageOpts: { path: '/en/trade', label: 'LIVE ACCOUNT' }, cfg: { account: 'live', live: { mode: 'auto', proof: 'off' } } });
  t.state.armedUntil = Math.floor(NOW()) + 600; t.bot.S.armedUntil = t.state.armedUntil; await t.bot.setEnabled(true);
  t.bot.S.armedUntil = Math.floor(NOW()) - 5; t.bot.tick(); assert.strictEqual(t.bot.S.cfg.enabled, false, 'expired arm stops the bot');
  // switching account always stops and relocks
  t = await start(); await t.bot.setEnabled(true); await t.bot.chooseAccount('live');
  assert.strictEqual(t.bot.S.cfg.account, 'live'); assert.strictEqual(t.bot.S.cfg.enabled, false);
  assert(t.sent.some((m) => m.t === 'disarm'));

  // ---- 8. the panel itself renders the account and the reasons
  t = await start({ cfg: { account: 'demo', demo: { mode: 'auto', proof: 'off', minPayout: 90 } } }); await t.bot.setEnabled(true); await t.bot.handleSignal(signal({ id: 51 }));
  const html = t.w.document.getElementById('tzb-host').shadowRoot.getElementById('c').innerHTML;
  assert(!/REAL MONEY/.test(html) && !/data-a="acct"/.test(html), 'the account is chosen in Settings only, not on the Bot tab'); assert(/Not traded|Skipped/.test(html + t.bot.S.status.text), 'panel shows the reason for a skip');
  t.bot.S.ui.tab = 'set'; t.bot.render(true); assert(/Quotex real money/.test(t.w.document.getElementById('tzb-host').shadowRoot.getElementById('c').innerHTML), 'Settings has the account choice'); t.bot.S.ui.tab = 'bot'; t.bot.render(true);
  // ---- 9. MTG: after a loss the bot puts the recovery stake into the Investment box and places it on the next candle, at the pair's own payout
  const rig = async (demo, pageOpts) => {
    const p = await start({ cfg: { account: 'demo', demo: { mode: 'auto', proof: 'off', maxLate: 8, stake: 100, maxStake: 1000, strategies: ['7'], ...demo } }, pageOpts });
    const stake = p.d.getElementById('stake'), pay = p.d.querySelector('#pay span');
    p.payout = 0.89; pay.textContent = (20 * (1 + p.payout)).toFixed(2) + ' $';
    stake.addEventListener('change', () => { const v = parseFloat(stake.value); if (!Number.isNaN(v)) stake.value = Math.floor(v) + ' $'; });      // whole numbers only, as Quotex
    stake.addEventListener('input', () => { pay.textContent = (parseFloat(stake.value) * (1 + p.payout)).toFixed(2) + ' $'; });
    let id = 900;
    p.confirm = async (n) => {                                        // wait for the n-th press, then the broker's "order opened"
      for (let i = 0; i < 100 && p.log.buy + p.log.sell < n; i++) await sleep(5);
      assert.strictEqual(p.log.buy + p.log.sell, n, `press ${n}: ${p.bot.S.status.text}`);
      const entry = p.bot.S.ledger.at(-1);
      p.bot.onHook({ kind: 'order', dir: 'in', n: 's_orders/open', d: { id: ++id, asset: entry.symbol, amount: entry.stake, command: entry.side === 'PUT' ? 1 : 0, isDemo: 1 } });
      assert(entry.confirmed, 'confirmed'); return entry;
    };
    p.close = async (won) => { const e = p.bot.S.ledger.at(-1); p.bot.onHook(closeMsg({ id: Number(e.id), amount: e.stake, profit: won ? e.stake * (1 + p.payout) : 0 })); await sleep(30); };
    await p.bot.setEnabled(true);
    return p;
  };
  {
    const p = await rig({ recovery: 'mtg', mtgSteps: 2 });
    p.bot.handleSignal(signal({ id: 901 }));
    assert.strictEqual((await p.confirm(1)).stake, 100);
    await p.close(false);
    let e = await p.confirm(2);
    assert.deepStrictEqual([e.stake, e.step, e.owed, e.symbol, e.side], [113, 1, 100, 'USDDZD_otc', 'CALL'], 'same pair and side, the stake that wins 100 back at 89%');
    assert.strictEqual(p.page.stakeNow(), 113, 'the Investment box shows it');
    await p.close(false);
    e = await p.confirm(3);
    assert.deepStrictEqual([e.stake, e.step, e.owed], [240, 2, 213]);
    await p.close(false); await sleep(60);
    assert.strictEqual(p.log.buy, 3, '2 steps and no more');
    assert.strictEqual(p.page.stakeNow(), 100, 'the box goes back to the first stake');
    assert.strictEqual(p.bot.S.rx.n, 1, 'recovery trades are not counted as signals');
  }
  const until = async (done) => { for (let i = 0; i < 400 && !done(); i++) await sleep(10); };      // (the assert after it says what was wrong)
  const justClosed = () => Math.floor((NOW() + 0.5) / 60) * 60 - 60;          // the newest candle that has closed
  {                                                              // the result arrives before the next candle's first price: the repeat waits, and the losing candle counts
    const p = await rig({ recovery: 'mtg', mtgSteps: 2 });
    const end = Math.floor(NOW() / 60) * 60, row = (t, c) => ({ t, o: 10, h: 10.2, l: 9.7, c, ok: true });
    let heard = end - 0.4;                                       // the newest price is still inside the candle the trade ran on
    p.w.TZB_BOOK.clockNow = () => end + 0.1;
    p.w.TZB_BOOK.now = () => heard;
    p.w.TZB_BOOK.candles = () => [row(end - 120, 10.1), row(end - 60, 9.8)];
    const asked = () => p.sent.filter((m) => m.t === 'chart' && m.candles.some((c) => c[0] === end - 60));
    p.state.judge = () => ({ ok: true, judged: { supported: true, dir: 'SKIP', trend: heard > end ? -1 : 1, watch: [] } });      // with that red candle counted, the trend is down
    p.bot.handleSignal(signal({ id: 907 })); await p.confirm(1);
    const before = asked().length;
    await p.close(false); await sleep(120);
    assert.deepStrictEqual([p.log.buy, asked().length - before], [1, 0], 'nothing is decided before the candle counts as closed');
    heard = end + 0.2; await sleep(250);
    assert(asked().length > before, 'the trend is asked with the losing candle in it');
    assert.strictEqual(p.log.buy, 1, 'no CALL again: ' + p.bot.S.status.text);
    assert(/the trend is now down, so no CALL again/.test(p.bot.S.status.text), p.bot.S.status.text);
  }
  {                                                              // the losing candle never arrived (a gap): an older "up" is not trusted
    const p = await rig({ recovery: 'mtg', mtgSteps: 2 });
    p.w.TZB_BOOK.candles = () => [{ t: justClosed() - 120, o: 10, h: 10.2, l: 9.9, c: 10.1, ok: true }];
    p.w.TZB_BOOK.now = () => NOW();
    p.bot.S.judging = true;                                      // (the meter does not ask anything itself here)
    p.bot.S.judge = { ok: true, symbol: 'USDDZD_otc', tf: 60, t: justClosed() - 60, trend: 1, watch: [] };
    p.bot.handleSignal(signal({ id: 908 })); await p.confirm(1);
    await p.close(false); await sleep(150);
    for (let i = 0; i < 300 && !/so no CALL again/.test(p.bot.S.status.text); i++) await sleep(10);     // (a busy machine takes longer to say so)
    assert.strictEqual(p.log.buy, 1, 'not repeated unchecked: ' + p.bot.S.status.text);
    assert(/could not be checked on the last candle, so no CALL again/.test(p.bot.S.status.text), p.bot.S.status.text);
  }
  {                                                              // the trend has turned down since the CALL: the loss is not repeated as another CALL
    const p = await rig({ recovery: 'mtg', mtgSteps: 2 });
    let way = 1;
    p.w.TZB_BOOK.candles = () => [{ t: justClosed(), o: 10, h: 10.2, l: 9.9, c: 10.1, ok: true }];      // the chart this tab holds
    p.w.TZB_BOOK.now = () => NOW();
    p.state.judge = () => ({ ok: true, judged: { supported: true, dir: 'SKIP', trend: way, watch: [] } });
    p.bot.handleSignal(signal({ id: 905 })); await p.confirm(1);
    await p.close(false); await p.confirm(2);                      // still an up-trend: the CALL is repeated as before
    way = -1;
    const asked = p.sent.filter((m) => m.t === 'chart').length;
    await p.close(false); await sleep(120);
    assert(p.sent.filter((m) => m.t === 'chart').length > asked, 'the server was asked about the trend');
    assert.strictEqual(p.log.buy, 2, 'no third CALL against a down-trend');
    assert(/the trend is now down, so no CALL again/.test(p.bot.S.status.text), p.bot.S.status.text);
    assert.strictEqual(p.page.stakeNow(), 240, 'the run is kept: the next signal gets the recovery stake');
  }
  {                                                              // price is in a pullback: the strategy buys each new low, so the bot does not repeat on any candle
    const p = await rig({ recovery: 'mtg', mtgSteps: 2 });
    p.w.TZB_BOOK.candles = () => [{ t: justClosed(), o: 10, h: 10.2, l: 9.9, c: 10.1, ok: true }];
    p.w.TZB_BOOK.now = () => NOW();
    p.state.judge = () => ({ ok: true, judged: { supported: true, dir: 'SKIP', trend: 1, pullback: 1, watch: [] } });
    p.bot.handleSignal(signal({ id: 909 })); await p.confirm(1);
    await p.close(false); await until(() => /price is in a pullback/.test(p.bot.S.status.text));
    assert.strictEqual(p.log.buy, 1, 'no blind repeat in a pullback');
    assert(/price is in a pullback, so no CALL again/.test(p.bot.S.status.text), p.bot.S.status.text);
  }
  {                                                              // price is running up from a demand zone: a lost PUT is not repeated against it
    const p = await rig({ recovery: 'mtg', mtgSteps: 2 });
    p.w.TZB_BOOK.candles = () => [{ t: justClosed(), o: 10, h: 10.3, l: 9.9, c: 10.2, ok: true }];
    p.w.TZB_BOOK.now = () => NOW();
    p.state.judge = () => ({ ok: true, judged: { supported: true, dir: 'SKIP', trend: -1, momentum: 1, watch: [] } });
    p.bot.handleSignal(signal({ id: 912, direction: 'PUT' })); await p.confirm(1);
    await p.close(false); await until(() => /momentum is against it/.test(p.bot.S.status.text));
    assert.deepStrictEqual([p.log.buy, p.log.sell], [0, 1], 'no PUT again: ' + p.bot.S.status.text);
    assert(/momentum is against it, so no PUT again/.test(p.bot.S.status.text), p.bot.S.status.text);
  }
  {                                                              // price is running hard one way (Trap Trading reads no trend): a lost CALL is not repeated into the fall
    const p = await rig({ recovery: 'mtg', mtgSteps: 2 });
    p.w.TZB_BOOK.candles = () => [{ t: justClosed(), o: 10, h: 10.1, l: 9.6, c: 9.7, ok: true }];
    p.w.TZB_BOOK.now = () => NOW();
    p.state.judge = () => ({ ok: true, judged: { supported: true, dir: 'SKIP', trend: null, oneway: -1, watch: null } });
    p.bot.handleSignal(signal({ id: 913 })); await p.confirm(1);
    await p.close(false); await until(() => /price is running hard the other way/.test(p.bot.S.status.text));
    assert.strictEqual(p.log.buy, 1, 'no CALL again: ' + p.bot.S.status.text);
  }
  {                                                              // the market has gone sideways since the CALL: no blind repeat, only an edge signal
    const p = await rig({ recovery: 'mtg', mtgSteps: 2, trendOnly: false });        // (the search for a trending chart would write over the status read here)
    p.w.TZB_BOOK.candles = () => [{ t: justClosed(), o: 10, h: 10.2, l: 9.9, c: 10.1, ok: true }];
    p.w.TZB_BOOK.now = () => NOW();
    p.state.judge = () => ({ ok: true, judged: { supported: true, dir: 'SKIP', trend: 1, range: { top: 11, bottom: 10 }, watch: [] } });
    p.bot.handleSignal(signal({ id: 906 })); await p.confirm(1);
    await p.close(false); await until(() => /the market is sideways now/.test(p.bot.S.status.text));
    assert.strictEqual(p.log.buy, 1, 'no repeat in a sideways market');
    assert(/the market is sideways now, so no CALL again/.test(p.bot.S.status.text), p.bot.S.status.text);
  }
  // ---- late entry at the open price: a signal missed at the open waits for the price to come back, and only in the first half of its candle
  {
    const run = async (age, id) => {
      const p = await rig({ lateEntry: true, expiry: 'fixed', expirySec: 60 }), at = NOW() - age, o = { price: 10.2 };
      p.w.TZB_BOOK.candles = () => [{ t: at, o: 10, h: 10.3, l: 9.8, c: o.price, ok: true }];
      await p.page.selectPair('USD/DZD (OTC)', { add: false });             // the chart the bot is on
      await p.bot.handleSignal(signal({ id, target_t: at, t: at, expire_t: at + 60 }));
      return { p, o };
    };
    const { p, o } = await run(12, 960);
    await sleep(250);
    assert.strictEqual(p.log.buy, 0, 'a CALL is not bought above the open');
    assert(/waiting for the price to come back to the open/.test(p.bot.S.status.text), p.bot.S.status.text);
    o.price = 9.95;
    assert.strictEqual((await p.confirm(1)).symbol, 'USDDZD_otc', 'taken once the price is back under the open');
    const over = await run(40, 961); over.o.price = 9.9; await sleep(250);
    assert.strictEqual(over.p.log.buy, 0, 'past the first half of the candle: no trade');
    assert.strictEqual(over.p.bot.S.decisions.at(-1).code, 'late');
  }
  {                                                              // "Latest entry" longer than the wait window: a running candle is still not bought past its open
    const run = async (age, id, price, demo = {}) => {
      const p = await rig({ lateEntry: true, maxLate: 30, expiry: 'fixed', expirySec: 60, ...demo }), at = NOW() - age, o = { price };
      p.w.TZB_BOOK.candles = () => [{ t: at, o: 10, h: 10.3, l: 9.8, c: o.price, ok: true }];
      await p.page.selectPair('USD/DZD (OTC)', { add: false });
      await p.bot.handleSignal(signal({ id, target_t: at, t: at, expire_t: at + 60 }));
      await sleep(250);
      return { p, o };
    };
    const worse = await run(12, 962, 10.2);
    assert.strictEqual(worse.p.log.buy, 0, 'not bought above the open although 30 s are allowed: ' + worse.p.bot.S.status.text);
    assert(/waiting for the price to come back to the open/.test(worse.p.bot.S.status.text), worse.p.bot.S.status.text);
    worse.o.price = 10; await worse.p.confirm(1);
    assert(/at the open price or better/.test(worse.p.bot.S.decisions.at(-1).note), worse.p.bot.S.decisions.at(-1).note);
    assert.strictEqual((await run(12, 963, 9.9)).p.log.buy, 1, 'already better than the open: taken at once');
    assert.strictEqual((await run(1, 964, 10.2)).p.log.buy, 1, 'as the candle opens it is pressed at once');
    assert.strictEqual((await run(12, 965, 10.2, { lateEntry: false })).p.log.buy, 1, 'with the switch off, "Latest entry" alone decides');
    const gone = await run(28.5, 966, 10.2);
    await until(() => gone.p.bot.S.decisions.at(-1)?.code === 'no-open');
    assert.strictEqual(gone.p.log.buy, 0, 'it never came back: no trade');
  }
  // ---- 9b. recovery at the open: a losing trade gets its recovery trade made ready in its last seconds, and it is pressed as soon as the candle has closed against it
  const atOpen = async (demo, id) => {
    const p = await rig({ recovery: 'mtg', mtgSteps: 2, ...demo });
    const end = Math.floor(NOW() / 60) * 60 + 60, o = { end, clock: end - 30, price: 10, trend: 1 };
    p.bot.S.judging = true;                                     // (the meter does not ask anything itself here)
    const old = [4, 3, 2].map((n) => ({ t: end - 60 * n, o: 10, h: 10.2, l: 9.7, c: 10, ok: true }));
    p.w.TZB_BOOK.clockNow = () => o.clock;
    p.w.TZB_BOOK.now = () => o.clock;
    p.w.TZB_BOOK.candles = () => [...old, { t: end - 60, o: 10, h: 10.2, l: 9.7, c: o.price, ok: true }, ...(o.clock >= end ? [{ t: end, o: o.price, h: o.price, l: o.price, c: o.price, ok: false }] : [])];
    p.state.judge = () => ({ ok: true, judged: { supported: true, dir: 'SKIP', trend: o.trend, watch: [] } });
    p.asked = () => p.sent.filter((m) => m.t === 'chart').length;
    p.bot.handleSignal(signal({ id })); const first = await p.confirm(1);
    Object.assign(first, { expireAt: end, price: 10 });         // a CALL entered at 10, ending with this candle
    p.result = async (e, won) => { p.bot.onHook(closeMsg({ id: Number(e.id), amount: e.stake, profit: won ? e.stake * (1 + p.payout) : 0 })); await sleep(30); };
    return { p, o, first };
  };
  {
    const { p, o, first } = await atOpen({}, 920);
    o.clock = o.end - 3; o.price = 10.3; await sleep(250);
    assert.deepStrictEqual([p.asked(), p.page.stakeNow(), p.log.buy], [0, 100, 1], 'a winning trade: nothing is made ready');
    o.price = 9.8; await until(() => p.page.stakeNow() === 113); await sleep(150);
    assert.deepStrictEqual([p.page.stakeNow(), p.log.buy], [113, 1], 'losing: the box is filled ahead, nothing is pressed yet: ' + p.bot.S.status.text);
    const asked = p.asked(); assert.strictEqual(asked, 1, 'the trend was asked before the close');
    o.clock = o.end + 0.1;
    const next = await p.confirm(2);
    assert.deepStrictEqual([next.stake, next.step, next.owed, next.side, next.symbol], [113, 1, 100, 'CALL', 'USDDZD_otc']);
    assert.strictEqual(p.asked(), asked, 'nothing is asked at the open: only the press');
    assert.strictEqual(first.status, 'open', 'pressed before Quotex gave the result');
    assert(/before Quotex gave the result/.test(p.bot.S.decisions.at(-1).note), p.bot.S.decisions.at(-1).note);
    await p.result(first, false); await sleep(200);
    assert.strictEqual(p.log.buy, 2, 'its result does not place a second recovery trade');
    assert.deepStrictEqual([p.page.stakeNow(), p.bot.S.killed, p.bot.S.failures || 0], [113, null, 0]);
  }
  {                                                              // too near the entry price to call: wait for Quotex's result, then press at once
    const { p, o, first } = await atOpen({}, 921);
    o.clock = o.end - 3; o.price = 9.99; await until(() => p.page.stakeNow() === 113);
    o.clock = o.end + 0.1; await sleep(250);
    assert.strictEqual(p.log.buy, 1, 'not pressed on a close that could still be a draw or a win');
    const asked = p.asked();
    p.result(first, false); const next = await p.confirm(2);
    assert.deepStrictEqual([next.stake, next.step, p.asked()], [113, 1, asked], 'pressed with what was made ready');
  }
  {                                                              // pressed on the close, but Quotex counts the trade as won: the new trade is a fresh one
    const { p, o, first } = await atOpen({}, 922);
    o.clock = o.end - 3; o.price = 9.8; await until(() => p.page.stakeNow() === 113);
    o.clock = o.end + 0.1; const next = await p.confirm(2);
    await p.result(first, true); await sleep(100);
    assert.deepStrictEqual([next.step, next.owed, p.log.buy], [0, 0, 2]);
    assert(/counted the last trade as a win/.test(p.bot.S.status.text), p.bot.S.status.text);
  }
  {                                                              // the trend has turned: nothing is made ready, nothing is pressed
    const { p, o, first } = await atOpen({}, 923);
    o.trend = -1; o.clock = o.end - 3; o.price = 9.8; await until(() => p.asked() > 0); await sleep(100);
    o.clock = o.end + 0.1; await sleep(250);
    assert.deepStrictEqual([p.log.buy, p.page.stakeNow()], [1, 100]);
    await p.result(first, false); await until(() => /the trend is now down/.test(p.bot.S.status.text));
    assert.strictEqual(p.log.buy, 1, p.bot.S.status.text);
  }
  {                                                              // the run would leave the pair if this one loses: nothing is made ready on it
    const { p, o } = await atOpen({ mtgSwitch: true, mtgSwitchAt: 1 }, 925);
    o.clock = o.end - 3; o.price = 9.8; await sleep(250); o.clock = o.end + 0.1; await sleep(250);
    assert.deepStrictEqual([p.asked(), p.log.buy], [0, 1]);
  }
  {                                                              // switched off: the result is waited for, as before
    const { p, o } = await atOpen({ mtgAtOpen: false }, 924);
    o.clock = o.end - 3; o.price = 9.8; await sleep(250); o.clock = o.end + 0.1; await sleep(250);
    assert.deepStrictEqual([p.asked(), p.page.stakeNow(), p.log.buy], [0, 100, 1]);
  }
  // ---- 9c. change pair on a loss: the chart moves at once and the next recovery step waits for a signal on another pair
  const tabs = () => ({ chartLabels: ['1m'], openTabs: ['USD/DZD (OTC)', 'NZD/CHF (OTC)', 'GBP/JPY (OTC)'] });
  const onPair = async (demo) => { const p = await rig({ recovery: 'mtg', mtgSteps: 2, mtgSwitch: true, ...demo }, tabs()); p.d.getElementById('wide').remove(); return p; };
  const moved = async (p, from) => { await until(() => p.page.pair().name !== from && !p.bot.S.switching); await sleep(1100); };      // (the pair name is read once a second)
  {                                                              // after recovery step 1 is lost: one repeat on the pair, then away
    const p = await onPair({});
    p.bot.handleSignal(signal({ id: 931 })); await p.confirm(1); await p.close(false);
    const one = await p.confirm(2);
    assert.deepStrictEqual([one.stake, one.step, one.symbol], [113, 1, 'USDDZD_otc'], 'the first recovery trade stays on the pair');
    const from = p.page.pair().name;
    await p.close(false); await moved(p, from);
    assert.notStrictEqual(p.page.pair().name, from, p.bot.S.status.text);
    assert.strictEqual(p.log.buy, 2, 'nothing is repeated on the pair that lost');
    assert(/Lost on USD\/DZD \(OTC\)\. 213\.00 to win back: moving to /.test(p.bot.S.status.text), p.bot.S.status.text);
    assert.strictEqual(p.page.stakeNow(), 240, 'the next stake is shown');
    const name = p.page.pair().name, symbol = name.slice(0, 7).replace('/', '') + '_otc';
    p.bot.handleSignal(signal({ id: 932, symbol, name }));
    const two = await p.confirm(3);
    assert.deepStrictEqual([two.stake, two.step, two.symbol], [240, 2, symbol], 'step 2 goes on the new pair, on its signal');
  }
  {                                                              // "count on each chart", no step limit: every chart gets its trade and one step, then the next chart
    const p = await onPair({ mtgSteps: 0, stake: 2, trendOnly: false, testing: true });      // (as on demo testing: no day limits)
    const here = () => { const name = p.page.pair().name; return { name, symbol: name.slice(0, 7).replace('/', '') + '_otc' }; };
    const took = [];
    let n = 0;
    for (let chart = 0; chart < 3; chart++) {
      const pair = here();
      p.bot.handleSignal(signal({ id: 940 + chart, ...pair }));
      const first = await p.confirm(++n); await p.close(false);
      const second = await p.confirm(++n);                       // at once, on the same chart
      took.push([first.step, first.symbol === pair.symbol, second.step, second.symbol === pair.symbol]);
      await p.close(false); await moved(p, pair.name);
      assert.notStrictEqual(p.page.pair().name, pair.name, `chart ${chart + 1} is left after its two tries: ${p.bot.S.status.text}`);
      assert.strictEqual(p.log.buy, n, 'and nothing more is pressed on it');
    }
    assert.deepStrictEqual(took, [[0, true, 1, true], [2, true, 3, true], [4, true, 5, true]]);
  }
  {                                                              // switched off: once it has left, every further loss moves on
    const p = await onPair({ mtgSwitchEach: false, stake: 2, trendOnly: false });
    p.bot.handleSignal(signal({ id: 950 })); await p.confirm(1); await p.close(false); await p.confirm(2);
    let from = p.page.pair().name; await p.close(false); await moved(p, from);
    from = p.page.pair().name;
    p.bot.handleSignal(signal({ id: 951, name: from, symbol: from.slice(0, 7).replace('/', '') + '_otc' })); await p.confirm(3);
    p.bot.S.cfg.demo.mtgSteps = 5; await p.close(false); await moved(p, from);
    assert.deepStrictEqual([p.log.buy, p.page.pair().name !== from], [3, true], p.bot.S.status.text);
  }
  {                                                              // after the first loss: no repeat at all, and no late signal of the pair just left
    const p = await onPair({ mtgSwitchAt: 1 });
    p.bot.handleSignal(signal({ id: 933 })); const e = await p.confirm(1); e.expireAt = NOW();
    const from = p.page.pair().name;
    await p.close(false); await moved(p, from);
    assert.notStrictEqual(p.page.pair().name, from, p.bot.S.status.text);
    await p.bot.handleSignal(signal({ id: 934 })); await sleep(100);
    assert.strictEqual(p.log.buy, 1, p.bot.S.status.text);
    assert.strictEqual(p.bot.S.decisions.at(-1).code, 'moved');

    let t = NOW() + 60;                                          // the run waits: other pairs are gone through, though "switch pair if no setup" is off
    const here = p.page.pair().name;
    const quiet = async () => { t += 60; p.bot.S.judge = { ok: true, key: `${here.slice(0, 7).replace('/', '')}_otc|60|7`, at: Date.now(), t, dir: 'SKIP', near: false }; await p.bot.scanPairs(); await sleep(150); };
    await p.bot.scanPairs(); await quiet(); await quiet(); await quiet();
    await moved(p, here);
    assert.notStrictEqual(p.page.pair().name, here, p.bot.S.status.text);
    p.bot.S.ui.tab = 'set'; p.bot.render(true);
    const set = p.d.getElementById('tzb-host').shadowRoot.getElementById('c').textContent;
    assert(/Change pair on a loss/.test(set) && /Change after/.test(set) && /Switch after/.test(set), set.slice(0, 900));
  }
  {                                                              // no other pair to move to: it waits for a signal, and takes it where it is
    const p = await rig({ recovery: 'mtg', mtgSteps: 2, mtgSwitch: true, mtgSwitchAt: 1, allow: 'USD/DZD' });      // (every other tab is one it may not trade)
    p.bot.handleSignal(signal({ id: 935 })); await p.confirm(1); await p.close(false); await sleep(80);
    assert.strictEqual(p.log.buy, 1);
    assert(/no other pair tab to move to/.test(p.bot.S.status.text), p.bot.S.status.text);
    p.bot.handleSignal(signal({ id: 936 }));
    assert.strictEqual((await p.confirm(2)).step, 1);
  }
  {
    const p = await rig({ recovery: 'mtg', mtgSteps: 1, mtgWhen: 'signal' });
    p.bot.handleSignal(signal({ id: 911 })); await p.confirm(1); await p.close(false); await sleep(60);
    assert.strictEqual(p.log.buy, 1, 'it waits for a signal');
    assert.strictEqual(p.page.stakeNow(), 113, 'and already shows the next stake');
    const bot = p.d.getElementById('tzb-host').shadowRoot;
    p.bot.S.ui.tab = 'bot'; p.bot.render(true);
    assert(/MTG step 1 of 1: 100\.00 lost so far, next stake 113\.00 at 89%/.test(bot.getElementById('c').textContent), bot.getElementById('c').textContent.slice(0, 400));
    p.payout = 0.77; p.d.querySelector('#pay span').textContent = (113 * 1.77).toFixed(2) + ' $';
    p.bot.handleSignal(signal({ id: 912 }));
    const e = await p.confirm(2);
    assert.strictEqual(e.stake, 130, 'worked out again for the payout of the moment');
    await p.close(true); await sleep(40);
    assert.strictEqual(p.page.stakeNow(), 100);
    const net = p.bot.S.ledger.reduce((s, t) => s + t.net, 0); assert(net >= 0 && net < 0.77, 'the win gave back what was lost: ' + net);
    p.bot.S.ui.tab = 'set'; p.bot.render(true);
    const set = bot.getElementById('c').textContent;
    assert(/After a loss/.test(set) && /MTG 1/.test(set) && /All 2 lose: -/.test(set), set.slice(0, 600));
  }
  {
    const p = await rig({ recovery: 'fib', mtgSteps: 3, maxStake: 100 });
    p.bot.S.ui.tab = 'set'; p.bot.render(true);
    const root = p.d.getElementById('tzb-host').shadowRoot, fit = root.querySelector('[data-a="fitcap"]');
    assert(fit && /Raise the cap to 500/.test(fit.textContent), root.getElementById('c').textContent.slice(0, 600));
    fit.click(); await sleep(30);
    assert.strictEqual(p.bot.S.cfg.demo.maxStake, 500);
    p.bot.handleSignal(signal({ id: 921 })); await p.confirm(1); await p.close(false);
    assert.strictEqual((await p.confirm(2)).stake, 200);
    await p.close(true); await sleep(40);
    assert.strictEqual(p.page.stakeNow(), 100);
  }

  {
    const p = await rig({ recovery: 'mtg', mtgSteps: 1, maxTrades: 1 });       // the next-candle trade is stopped by a limit: the box still shows what comes next
    p.bot.handleSignal(signal({ id: 931 })); await p.confirm(1); await p.close(false); await sleep(60);
    assert.strictEqual(p.log.buy, 1); assert.strictEqual(p.page.stakeNow(), 113, p.bot.S.status.text);
  }

  {
    // no step limit: past step 3, and the first stake comes back only when everything has been won back; at the cap it waits and keeps the run
    const p = await rig({ recovery: 'mtg', mtgSteps: 0, stake: 10, maxStake: 1000, maxLosses: 0 });
    p.bot.handleSignal(signal({ id: 941 }));
    const stakes = [(await p.confirm(1)).stake]; await p.close(false);
    stakes.push((await p.confirm(2)).stake); await p.close(false); await sleep(80);           // one more at once, and it is lost too
    assert.strictEqual(p.log.buy, 2, 'no third trade by itself: the bigger stake waits for a signal');
    assert(/Waiting for a new signal/.test(p.bot.S.status.text), p.bot.S.status.text);
    assert.strictEqual(p.page.stakeNow(), 25, 'the Investment box already shows it');
    p.bot.handleSignal(signal({ id: 942, direction: 'PUT' }));                               // the new signal may point the other way
    stakes.push((await p.confirm(3)).stake); assert.strictEqual(p.log.sell, 1); await p.close(false);
    stakes.push((await p.confirm(4)).stake); await p.close(false); await sleep(80);
    assert.strictEqual(p.log.buy + p.log.sell, 4, 'and it waits again');
    p.bot.handleSignal(signal({ id: 943 }));
    stakes.push((await p.confirm(5)).stake);
    assert.deepStrictEqual(stakes, [10, 12, 25, 53, 113]);
    await p.close(true); await sleep(60);
    assert.strictEqual(p.log.buy + p.log.sell, 5); assert.strictEqual(p.page.stakeNow(), 10, 'won back: the first stake again');
    const q = await rig({ recovery: 'mtg', mtgSteps: 0, stake: 10, maxStake: 30, maxLosses: 0 });
    q.bot.handleSignal(signal({ id: 951 }));
    const past = [];
    for (let n = 1; n <= 6; n++) {
      past.push((await q.confirm(n)).stake); if (n === 4) assert.strictEqual(q.page.stakeNow(), 53, 'the Investment box follows, past the cap of 30'); await q.close(false);
      if (n % 2 === 0) { await sleep(80); q.bot.handleSignal(signal({ id: 951 + n })); }          // after the one trade at once, a new signal is needed
    }
    await sleep(80);
    assert.deepStrictEqual(past, [10, 12, 25, 53, 113, 240]);
    assert.strictEqual(q.log.buy, 6, 'the next needs 509, more than the balance of 493.60: not placed');
    assert(/more than your balance of 493\.60\. The run is kept/.test(q.bot.S.status.text), q.bot.S.status.text);
    q.bot.S.ui.tab = 'bot'; q.bot.render(true);
    assert(/step 6 \(no limit\): 453\.00 lost/.test(q.d.getElementById('tzb-host').shadowRoot.getElementById('c').textContent));
    q.bot.S.ui.tab = 'set'; q.bot.render(true);
    const set = q.d.getElementById('tzb-host').shadowRoot.getElementById('c').textContent;
    assert(/No limit can lose your whole balance/.test(set) && /does not hold back recovery stakes here\. At 70% payout your balance covers 4 recovery steps;/.test(set), set.slice(0, 900));
  }
  {
    // choosing "no limit" for real money has to be accepted
    const p = await start({ cfg: { account: 'live', live: { recovery: 'mtg', mtgSteps: 1 } }, pageOpts: { path: '/en/trade', label: 'LIVE ACCOUNT' } });
    let asked = '', answer = false; p.w.confirm = (m) => { asked = m; return answer; };
    const choose = async () => { p.bot.S.ui.tab = 'set'; p.bot.render(true); const el = p.d.getElementById('tzb-host').shadowRoot.querySelector('[data-k="mtgSteps"]'); el.value = '0'; el.dispatchEvent(new p.w.Event('change', { bubbles: true })); await sleep(30); };
    await choose();
    assert(/whole balance/.test(asked)); assert.strictEqual(p.bot.S.cfg.live.mtgSteps, 1, 'refused: unchanged');
    answer = true; await choose();
    assert.strictEqual(p.bot.S.cfg.live.mtgSteps, 0);
  }

  // ---- 11b. "after 1 candle": a candle that could be filled is no reason to stay; a set-up that has started is, for one candle only
  {
    const p = await start({ cfg: { account: 'demo', demo: { mode: 'auto', proof: 'off', autoSwitch: true, switchAfter: 1 } }, pageOpts: { chartLabels: ['15s'], openTabs: ['USD/DZD (OTC)', 'NZD/CHF (OTC)', 'GBP/JPY (OTC)'] } });
    p.d.getElementById('wide').remove();
    await p.bot.setEnabled(true); await p.bot.scanPairs();
    const now = () => p.page.pair().name;
    const symbol = () => `${now().slice(0, 7).replace('/', '')}_otc`;
    let t = NOW() + 1;
    const judged = (watch) => ({ ok: true, key: `${symbol()}|15|7`, symbol: symbol(), tf: 15, at: Date.now(), t, dir: 'SKIP', near: true, watch });
    const candleClosed = async (watch) => { t += 15; p.bot.S.judge = judged(watch); await p.bot.scanPairs(); };
    const scanned = async () => { for (let i = 0; i < 300 && p.bot.S.hunt; i++) { if (p.bot.S.hunt.name) p.bot.S.judge = judged([]); await p.bot.scanPairs(); await sleep(10); } assert(!p.bot.S.hunt, 'the scan ends: ' + p.bot.S.status.text); };
    const loose = [{ kind: 'cover', dir: 'CALL', level: 1 }, { kind: 'fill', dir: 'CALL', level: 1 }, { kind: 'zone', dir: 'CALL', lo: 1, hi: 2, level: null }];
    await candleClosed(loose);
    assert(p.bot.S.hunt, 'nothing has started: the tabs are scanned after one candle: ' + p.bot.S.status.text);
    await scanned();
    await sleep(1100); await p.bot.scanPairs();                                   // (the page's pair name is read once a second)
    const here = now(), waiting = [{ kind: 'zone', dir: 'CALL', lo: 1, hi: 2, level: 1.5 }];
    await candleClosed(waiting); assert(!p.bot.S.hunt && now() === here, 'a candle waits to be beaten: one more candle');
    await candleClosed(waiting);
    assert(p.bot.S.hunt, 'but no longer than that');
  }

  // ---- 11. no setup on this pair: EVERY other open tab is looked at and ranked, and the chart goes to the best one; not while price waits at a zone, not while a trade is open
  {
    const p = await start({ cfg: { account: 'demo', demo: { mode: 'auto', proof: 'off', autoSwitch: true, switchAfter: 2 } }, pageOpts: { chartLabels: ['15s'], openTabs: ['USD/DZD (OTC)', 'NZD/CHF (OTC)', 'GBP/JPY (OTC)'] } });
    p.d.getElementById('wide').remove();
    assert.deepStrictEqual(JSON.parse(JSON.stringify(p.page.tabs())).map((t) => t.name), ['USD/DZD (OTC)', 'NZD/CHF (OTC)', 'GBP/JPY (OTC)']);
    await p.bot.setEnabled(true); await p.bot.scanPairs();
    const now = () => p.page.pair().name;
    const symbol = () => `${now().slice(0, 7).replace('/', '')}_otc`;
    const judged = (t, o = {}) => ({ ok: true, key: `${symbol()}|15|7`, symbol: symbol(), tf: 15, at: Date.now(), t, dir: 'SKIP', near: false, trend: 0, ...o });
    let t = NOW() + 1;
    const candleClosed = async (o = {}) => { t += 15; p.bot.S.judge = judged(t, o); await p.bot.scanPairs(); await sleep(150); await p.bot.scanPairs(); };
    const until = async (ok, what) => { for (let i = 0; i < 300 && !ok(); i++) await sleep(10); assert(ok(), `${what}: on ${now()}, ${p.bot.S.status.text}`); };
    assert.strictEqual(now(), 'NZD/CHF (OTC)');
    await candleClosed(); assert.strictEqual(now(), 'NZD/CHF (OTC)', 'one quiet candle of two');
    await candleClosed({ near: true }); await candleClosed({ near: true });
    assert.strictEqual(now(), 'NZD/CHF (OTC)', 'a set-up has started: it waits, two candles at most');
    p.bot.S.ledger.push({ account: 'demo', status: 'open', expireAt: NOW() + 30, ts: NOW(), stake: 1 });
    await candleClosed(); assert.strictEqual(now(), 'NZD/CHF (OTC)', 'never while a trade is open');
    p.bot.S.ledger.pop();

    // the scan: every other tab is opened in turn and read; the one with the clear trend wins, and the chart goes back to it
    t += 15; p.bot.S.judge = judged(t); await p.bot.scanPairs();
    await until(() => now() === 'GBP/JPY (OTC)' && p.bot.S.hunt && p.bot.S.hunt.name === now(), 'the scan opens the next tab');
    assert(/No setup on NZD\/CHF \(OTC\): scanning your 2 other tabs/.test(p.bot.S.status.text), p.bot.S.status.text);
    p.bot.S.judge = judged(t, { trend: 1 }); await p.bot.scanPairs();
    await until(() => now() === 'USD/DZD (OTC)' && p.bot.S.hunt && p.bot.S.hunt.name === now(), 'then the one after it, with no candle to wait for');
    p.bot.S.judge = judged(t); await p.bot.scanPairs();
    await until(() => !p.bot.S.hunt && now() === 'GBP/JPY (OTC)', 'the scan ends on the best tab');
    assert(/Scanned 2 tabs\. Best: GBP\/JPY \(OTC\) \(score 20, up-trend\)/.test(p.bot.S.status.text), p.bot.S.status.text);
    assert.deepStrictEqual(Array.from(p.bot.S.shortlist, (r) => r.name), ['GBP/JPY (OTC)', 'USD/DZD (OTC)']);

    // a signal for another tab does not drag the chart away while the bot chooses the tab itself
    await p.bot.handleSignal(signal({ id: 1101, symbol: 'NZDCHF_otc', name: 'NZD/CHF (OTC)', tf: 15, target_t: NOW() - 1, expire_t: NOW() + 14 }));
    assert.strictEqual(now(), 'GBP/JPY (OTC)', 'it stays: ' + p.bot.S.status.text);
    assert(p.bot.S.decisions.some((x) => x.code === 'elsewhere'), 'and the log says why');

    // you pick a tab yourself in the middle of a scan: the scan stops there
    await candleClosed(); await candleClosed();
    await until(() => !!(p.bot.S.hunt && p.bot.S.hunt.name), 'another scan');
    await p.page.selectPair(p.bot.S.hunt.name === 'NZD/CHF (OTC)' ? 'USD/DZD (OTC)' : 'NZD/CHF (OTC)');
    const mine = now(); await p.bot.scanPairs();
    assert(!p.bot.S.hunt && now() === mine, 'left where you put it');
    p.bot.S.cfg.demo.autoSwitch = false; await candleClosed(); await candleClosed(); await candleClosed();
    assert.strictEqual(now(), mine, 'off: it stays');
    assert.strictEqual(p.log.buy + p.log.sell, 0, 'looking never trades');
    p.bot.S.ui.tab = 'set'; p.bot.render(true);
    assert(/Switch pair if no setup/.test(p.d.getElementById('tzb-host').shadowRoot.getElementById('c').textContent));
  }

  // ---- 11b. "Trending charts only", with pair switching off: a chart that goes sideways or turns its trend sends the bot through every tab for one that trends
  {
    const p = await start({ cfg: { account: 'demo', demo: { mode: 'auto', proof: 'off', switchAfter: 2 } }, pageOpts: { chartLabels: ['15s'], openTabs: ['USD/DZD (OTC)', 'NZD/CHF (OTC)', 'GBP/JPY (OTC)'] } });
    p.d.getElementById('wide').remove();
    await p.bot.setEnabled(true); await p.bot.scanPairs();
    const now = () => p.page.pair().name;
    const symbol = () => `${now().slice(0, 7).replace('/', '')}_otc`;
    const judged = (t, o = {}) => ({ ok: true, key: `${symbol()}|15|7`, symbol: symbol(), tf: 15, at: Date.now(), t, dir: 'SKIP', near: false, trend: 0, ...o });
    let t = NOW() + 1;
    const candleClosed = async (o = {}) => { t += 15; p.bot.S.judge = judged(t, o); await p.bot.scanPairs(); await sleep(150); await p.bot.scanPairs(); };
    const sideways = { range: { top: 2, bottom: 1 }, trend: 1 };
    const scanned = async (reads) => { for (let i = 0; i < 300 && p.bot.S.hunt; i++) { if (p.bot.S.hunt.name) p.bot.S.judge = judged(t, reads[now()] || sideways); await p.bot.scanPairs(); await sleep(10); } assert(!p.bot.S.hunt, p.bot.S.status.text); };
    await candleClosed({ trend: 1 }); await candleClosed({ trend: 1 }); await candleClosed({ trend: 1 });
    assert(!p.bot.S.hunt && now() === 'NZD/CHF (OTC)', 'a trending chart is waited on, however quiet');
    t += 15; p.bot.S.judge = judged(t, sideways); await p.bot.scanPairs();
    assert(p.bot.S.hunt && /NZD\/CHF \(OTC\) has gone sideways: scanning your 2 other tabs/.test(p.bot.S.status.text), p.bot.S.status.text);
    await scanned({ 'GBP/JPY (OTC)': { trend: -1 } });
    assert.strictEqual(now(), 'GBP/JPY (OTC)', 'the one that trends: ' + p.bot.S.status.text);
    await candleClosed({ trend: 1 }); assert(!p.bot.S.hunt, 'not again so soon');
    await candleClosed({ trend: -1 }); assert(p.bot.S.hunt && /The trend on GBP\/JPY \(OTC\) has turned/.test(p.bot.S.status.text), p.bot.S.status.text);
    await scanned({});
    assert.strictEqual(now(), 'GBP/JPY (OTC)', 'the others are all sideways: the one with a trend is this one');
    p.bot.S.cfg.demo.trendOnly = false; await candleClosed(sideways); await candleClosed(sideways); await candleClosed(sideways);
    assert(!p.bot.S.hunt && now() === 'GBP/JPY (OTC)', 'off: it stays');
    assert.strictEqual(p.log.buy + p.log.sell, 0, 'looking never trades');
  }

  // ---- 11d. a chart with too few candles is not called trendless: it says how few, is looked at once more in a scan, and asked about again when the candles arrive
  {
    const p = await start({ cfg: { account: 'demo', demo: { mode: 'auto', proof: 'off', trendOnly: false } }, pageOpts: { chartLabels: ['15s'], openTabs: ['USD/DZD (OTC)', 'NZD/CHF (OTC)', 'GBP/JPY (OTC)'] } });
    p.d.getElementById('wide').remove();
    await p.bot.setEnabled(true);
    const now = () => p.page.pair().name, here = now();
    const symbol = () => `${now().slice(0, 7).replace('/', '')}_otc`;
    const t = NOW() + 1;
    const judged = (o = {}) => ({ ok: true, key: `${symbol()}|15|7`, symbol: symbol(), tf: 15, at: Date.now(), t, dir: 'SKIP', near: false, trend: 1, have: 200, ...o });
    const el = () => p.d.getElementById('tzb-host').shadowRoot;
    const show = () => { p.bot.S.ui.tab = 'pairs'; p.bot.render(true); return el().getElementById('c'); };
    const thin = ['USD/DZD (OTC)', 'NZD/CHF (OTC)', 'GBP/JPY (OTC)'].find((n) => n !== here), visits = [];
    p.bot.S.judge = judged();
    show().querySelector('[data-a="scan"]').click(); await sleep(20);
    for (let i = 0; i < 400 && p.bot.S.hunt; i++) {
      const name = p.bot.S.hunt.name;
      if (name) { if (visits.at(-1) !== `${name}@${p.bot.S.hunt.since}`) visits.push(`${name}@${p.bot.S.hunt.since}`); p.bot.S.judge = judged({ at: p.bot.S.hunt.since, ...(name === thin ? { trend: 0, have: 9 } : {}) }); }      // (made for this visit: it must not answer the next one too)
      await p.bot.scanPairs(); await sleep(10);
    }
    assert(!p.bot.S.hunt, p.bot.S.status.text);
    await sleep(100);
    assert.strictEqual(visits.filter((v) => v.startsWith(thin)).length, 2, 'looked at once more at the end: ' + visits);
    const text = show().textContent;
    assert(/Only 9 candles/.test(text) && !/No clear trend/.test(text) && /3 of 3 read/.test(text), text);
    assert.strictEqual(p.log.buy + p.log.sell, 0, 'looking never trades');
  }
  {
    const p = await start();
    await p.bot.setEnabled(true);
    const closed = Math.floor(NOW()) - 1;                          // the newest candle closed a moment ago
    const give = (n) => { p.w.TZB_BOOK.now = () => NOW(); p.w.TZB_BOOK.candles = () => Array.from({ length: n }, (_, i) => ({ t: closed - 60 * (n - i), o: 1, h: 1.2, l: 0.9, c: 1.1, ok: true })); };
    let asked = 0;
    p.state.judge = () => { asked++; return { ok: true, judged: { supported: true, dir: 'SKIP', trend: 0, watch: [], wick: null, signal: null } }; };
    give(5); await p.bot.judgeChart(); await sleep(20);
    assert.deepStrictEqual([p.bot.S.judge.have, /\|short$/.test(p.bot.S.judgedStamp)], [5, true], p.bot.S.judgedStamp);
    const once = asked; await p.bot.judgeChart(); assert.strictEqual(asked, once, 'not asked again while nothing new has come');
    give(80); await p.bot.judgeChart(); await sleep(20);
    assert.deepStrictEqual([asked, p.bot.S.judge.have, /\|short$/.test(p.bot.S.judgedStamp)], [once + 1, 80, false], 'the older candles arrived: the same candle is asked about again');
    // a scan that has just opened a tab gives its older candles a moment before it reads it
    give(5); p.bot.S.judgedStamp = ''; p.w.TZB_BOOK.heard = () => NOW();
    p.bot.S.hunt = { name: p.page.pair().name, since: Date.now(), sinceS: NOW(), queue: [], results: [], total: 1, manual: true };
    await p.bot.judgeChart(); assert.strictEqual(asked, once + 1, 'waiting for the chart');
    p.bot.S.hunt.since = Date.now() - 3000; await p.bot.judgeChart(); assert.strictEqual(asked, once + 2, 'then read with what there is');
    p.bot.S.hunt = null;
    assert.strictEqual(p.log.buy + p.log.sell, 0);
  }

  // ---- 11e. if checking the chart ever crashes, the panel says so instead of "its prices did not arrive"
  {
    const p = await start(), said = [];
    p.w.console.error = (...a) => said.push(a.join(' '));
    p.w.TZB_BOOK.candles = () => { throw new Error('boom'); };
    await p.bot.setEnabled(true); await sleep(350);
    assert(/the bot hit an error \(boom\)/.test((p.bot.S.judge || {}).why), JSON.stringify(p.bot.S.judge));
    assert.strictEqual(said.filter((s) => /checking the chart failed/.test(s)).length, 1, 'said once, not ten times a second');
  }

  // ---- 11f. the Pairs tab has a search box on top and the pairs searched for lately; what was read is still there after a refresh
  {
    const tabs = { chartLabels: ['15s'], openTabs: ['USD/DZD (OTC)', 'NZD/CHF (OTC)', 'GBP/JPY (OTC)'] };
    const p = await start({ pageOpts: tabs });
    p.d.getElementById('wide').remove();
    const el = () => p.d.getElementById('tzb-host').shadowRoot;
    const show = () => { p.bot.S.ui.tab = 'pairs'; p.bot.render(true); };
    const rows = () => [...el().querySelectorAll('.pr .pn2 b')].map((x) => x.textContent);
    const box = () => el().querySelector('[data-find]');
    const type = (text) => { box().focus(); box().value = text; box().dispatchEvent(new p.w.Event('input', { bubbles: true })); };
    const press = (key) => box().dispatchEvent(new p.w.KeyboardEvent('keydown', { key, bubbles: true, composed: true }));
    show();
    assert(box() && rows().length === 3 && !el().querySelector('.recent'), 'a search box, every tab, nothing recent yet');
    let pageHeard = 0; p.d.addEventListener('keydown', () => pageHeard++);
    type('gbpj');
    assert.deepStrictEqual(rows(), ['GBP/JPY (OTC)']);
    assert(!el().querySelector('[data-a="scan"]'), 'just the matches while searching');
    assert.strictEqual(el().activeElement, box(), 'the box keeps the cursor');
    p.bot.render(); p.bot.render(true);
    assert.strictEqual(el().activeElement, box(), 'through a redraw too');
    assert.deepStrictEqual([box().value, rows()], ['gbpj', ['GBP/JPY (OTC)']]);
    type('zzz'); assert(/No open pair tab matches/.test(el().getElementById('c').textContent));
    press('Escape'); assert.deepStrictEqual([box().value, rows().length], ['', 3]);
    type('gbp'); press('Enter');
    for (let i = 0; i < 300 && p.page.pair().name !== 'GBP/JPY (OTC)'; i++) await sleep(10);
    await sleep(120);
    assert.strictEqual(p.page.pair().name, 'GBP/JPY (OTC)', 'Enter opens the first match');
    assert.strictEqual(pageHeard, 0, 'what is typed does not reach the page (its keyboard shortcuts)');
    show();
    assert.deepStrictEqual([box().value, rows().length], ['', 3], 'the search is done with');
    assert.deepStrictEqual([...el().querySelectorAll('.recent button')].map((x) => x.textContent), ['GBP/JPY OTC']);
    type('usd'); el().querySelector('.pr').click(); await sleep(400);
    show();
    assert.deepStrictEqual([...el().querySelectorAll('.recent button')].map((x) => x.textContent), ['USD/DZD OTC', 'GBP/JPY OTC'], 'the newest first');
    assert.deepStrictEqual(p.mem.ui.recentPairs, ['USD/DZD (OTC)', 'GBP/JPY (OTC)'], 'and kept');
    el().querySelector('.recent [data-v="GBP/JPY (OTC)"]').click();
    for (let i = 0; i < 300 && p.page.pair().name !== 'GBP/JPY (OTC)'; i++) await sleep(10);
    assert.strictEqual(p.page.pair().name, 'GBP/JPY (OTC)', 'a tap on a recent one opens it');
    assert.strictEqual(p.log.buy + p.log.sell, 0, 'looking never trades');
  }
  {
    const tabs = { chartLabels: ['15s'], openTabs: ['USD/DZD (OTC)', 'NZD/CHF (OTC)', 'GBP/JPY (OTC)'] };
    const p = await start({ cfg: { account: 'demo', demo: { mode: 'auto', proof: 'off', trendOnly: false } }, pageOpts: tabs });
    p.d.getElementById('wide').remove();
    await p.bot.setEnabled(true);
    const symbol = `${p.page.pair().name.slice(0, 7).replace('/', '')}_otc`;
    p.bot.S.judge = { ok: true, key: `${symbol}|15|7`, symbol, tf: 15, at: Date.now(), t: NOW() + 1, dir: 'SKIP', near: false, trend: -1, have: 200 };
    p.bot.S.ui.tab = 'pairs'; p.bot.render(true);
    p.d.getElementById('tzb-host').shadowRoot.querySelector('[data-a="scan"]').click();
    for (let i = 0; i < 300 && p.bot.S.hunt; i++) { if (p.bot.S.hunt.name) { const s = `${p.page.pair().name.slice(0, 7).replace('/', '')}_otc`; p.bot.S.judge = { ok: true, key: `${s}|15|7`, symbol: s, tf: 15, at: Date.now(), t: NOW() + 1, dir: 'SKIP', near: false, trend: 1, have: 200 }; } await p.bot.scanPairs(); await sleep(10); }
    await sleep(800);
    assert(p.mem.pairReads && Object.keys(p.mem.pairReads.reads).length === 3 && p.mem.pairReads.scannedAt > 0, JSON.stringify(p.mem.pairReads));
    // the page is loaded again, with what the browser kept
    const old = JSON.parse(JSON.stringify(p.mem.pairReads));
    const q = await start({ pageOpts: tabs, stored: { pairReads: old } });
    q.d.getElementById('wide').remove();
    q.bot.S.ui.tab = 'pairs'; q.bot.render(true);
    const text = () => q.d.getElementById('tzb-host').shadowRoot.getElementById('c').textContent;
    assert(/3 of 3 read/.test(text()) && /Uptrend/.test(text()), text());
    // a reading from long ago is not brought back
    for (const r of Object.values(old.reads)) r.at -= 7 * 3600;
    const z = await start({ pageOpts: tabs, stored: { pairReads: old } });
    z.d.getElementById('wide').remove(); z.bot.S.ui.tab = 'pairs'; z.bot.render(true);
    assert(/0 of 3 read/.test(z.d.getElementById('tzb-host').shadowRoot.getElementById('c').textContent));
  }

  // ---- 11c. the Pairs tab: "Scan all pairs now" reads every tab, lists them strongest trend first, and a row opens its chart; the top card says which way the market goes
  {
    const p = await start({ cfg: { account: 'demo', demo: { mode: 'auto', proof: 'off', trendOnly: false } }, pageOpts: { chartLabels: ['15s'], openTabs: ['USD/DZD (OTC)', 'NZD/CHF (OTC)', 'GBP/JPY (OTC)'] } });
    p.d.getElementById('wide').remove();
    await p.bot.setEnabled(true);
    const now = () => p.page.pair().name;
    const symbol = () => `${now().slice(0, 7).replace('/', '')}_otc`;
    const t = NOW() + 1;
    const judged = (o = {}) => ({ ok: true, key: `${symbol()}|15|7`, symbol: symbol(), tf: 15, at: Date.now(), t, dir: 'SKIP', near: false, trend: 0, ...o });
    const el = () => p.d.getElementById('tzb-host').shadowRoot;
    const show = (tab) => { p.bot.S.ui.tab = tab; p.bot.render(true); return el().getElementById('c'); };
    const names = () => [...show('pairs').querySelectorAll('.pr .pn2 b')].map((x) => x.textContent);
    assert.strictEqual(names().length, 3, 'every open tab is listed, before any scan');
    assert(/not read yet/.test(show('pairs').textContent));
    p.bot.S.judge = judged({ range: { top: 2, bottom: 1 }, trend: 1 });
    show('pairs').querySelector('[data-a="scan"]').click(); await sleep(20);
    assert(p.bot.S.hunt && p.bot.S.hunt.manual, p.bot.S.status.text);
    const reads = { 'GBP/JPY (OTC)': { trend: -1 }, 'USD/DZD (OTC)': { trend: 0 } };
    for (let i = 0; i < 300 && p.bot.S.hunt; i++) { if (p.bot.S.hunt.name) p.bot.S.judge = judged(reads[now()]); await p.bot.scanPairs(); await sleep(10); }
    assert(!p.bot.S.hunt, 'the scan you asked for runs to its end though both scan settings are off: ' + p.bot.S.status.text);
    await sleep(1100);
    assert.strictEqual(now(), 'GBP/JPY (OTC)', p.bot.S.status.text);
    assert.deepStrictEqual(names(), ['GBP/JPY (OTC)', 'USD/DZD (OTC)', 'NZD/CHF (OTC)'], 'the trend first, then no trend, then sideways');
    const text = show('pairs').textContent;
    assert(/Downtrend/.test(text) && /No clear trend/.test(text) && /Sideways/.test(text) && /3 of 3 read/.test(text), text);
    assert(/Downtrend/.test(show('bot').querySelector('.pc').textContent), 'the top card says it too');
    show('pairs').querySelector('[data-v="USD/DZD (OTC)"]').click();
    for (let i = 0; i < 300 && now() !== 'USD/DZD (OTC)'; i++) await sleep(10);
    await sleep(100);
    assert.strictEqual(now(), 'USD/DZD (OTC)', p.bot.S.status.text);
    assert.strictEqual(p.log.buy + p.log.sell, 0, 'looking never trades');
  }

  // ---- 12. "Scan all pairs now" with the bot stopped, and "Pause trades": the bot runs on and places nothing
  {
    const p = await start({ cfg: { account: 'demo', demo: { mode: 'auto', proof: 'off', maxLate: 8 } }, pageOpts: { chartLabels: ['15s'], openTabs: ['USD/DZD (OTC)', 'NZD/CHF (OTC)', 'GBP/JPY (OTC)'] } });
    p.d.getElementById('wide').remove();
    const now = () => p.page.pair().name;
    const symbol = () => `${now().slice(0, 7).replace('/', '')}_otc`;
    const t = NOW() + 1;
    const judged = (o = {}) => ({ ok: true, key: `${symbol()}|15|7`, symbol: symbol(), tf: 15, at: Date.now(), t, dir: 'SKIP', near: false, trend: 0, ...o });
    const el = () => p.d.getElementById('tzb-host').shadowRoot;
    const show = (tab) => { p.bot.S.ui.tab = tab; p.bot.render(true); return el().getElementById('c'); };
    const reads = { 'GBP/JPY (OTC)': { trend: -1 } };
    const run = async () => { for (let i = 0; i < 300 && p.bot.S.hunt; i++) { if (p.bot.S.hunt.name) p.bot.S.judge = judged(reads[now()]); await p.bot.scanPairs(); await sleep(10); } };
    assert.strictEqual(p.bot.S.cfg.enabled, false);
    assert(!show('pairs').querySelector('[data-a="scan"]').disabled, 'Start is not needed to scan');
    p.bot.S.judge = judged(); show('pairs').querySelector('[data-a="scan"]').click(); await sleep(20); await run(); await sleep(1100);
    assert.strictEqual(now(), 'GBP/JPY (OTC)', p.bot.S.status.text);
    assert(/3 of 3 read/.test(show('pairs').textContent), show('pairs').textContent);
    assert.strictEqual(p.bot.S.cfg.enabled, false, 'scanning starts nothing');
    assert.strictEqual(p.log.buy + p.log.sell, 0);
    // Stop and KILL end a scan under way
    p.bot.S.judge = judged(); show('pairs').querySelector('[data-a="scan"]').click(); await sleep(20); assert(p.bot.S.hunt);
    await p.bot.setEnabled(false); assert.strictEqual(p.bot.S.hunt, null);
    // paused: the bot runs, a signal is logged and not pressed; resumed, the next one is taken
    show('bot').querySelector('[data-a="trades"]').click(); await sleep(20);
    assert.strictEqual(p.bot.S.cfg.tradesPaused, true);
    await p.bot.setEnabled(true);
    assert(/trades paused/i.test(p.bot.S.status.text), p.bot.S.status.text);
    assert(/Trades paused/.test(show('bot').textContent) && /Resume trades/.test(show('bot').textContent));
    p.bot.S.judge = null;                  // (the scan's reading of this chart would stand in for the signal)
    await p.bot.handleSignal(signal({ id: 9901, symbol: symbol(), name: now(), tf: 15, target_t: NOW() - 1, expire_t: NOW() + 14 }));
    assert.strictEqual(p.log.buy + p.log.sell, 0, 'paused: nothing is pressed');
    assert.strictEqual(p.bot.S.decisions[p.bot.S.decisions.length - 1].code, 'trades-paused', JSON.stringify(p.bot.S.decisions.slice(-1)));
    show('bot').querySelector('[data-a="trades"]').click(); await sleep(20);
    assert.strictEqual(p.bot.S.cfg.tradesPaused, false); assert.strictEqual(p.bot.S.cfg.enabled, true, 'pausing never stops the bot');
    p.bot.S.judge = null;
    await p.bot.handleSignal(signal({ id: 9902, symbol: symbol(), name: now(), tf: 15, target_t: NOW() - 1.01, expire_t: NOW() + 14 }));
    assert.strictEqual(p.log.buy + p.log.sell, 1, p.bot.S.status.text);
  }

  // ---- 12b. "Stop scan" keeps the chart; "Continue scan" looks at what is left; a strategy that reads no trend (Trap Trading) still has every pair read
  {
    const p = await start({ cfg: { account: 'demo', demo: { mode: 'auto', proof: 'off', switchAfter: 2, autoSwitch: true } }, pageOpts: { chartLabels: ['15s'], openTabs: ['USD/DZD (OTC)', 'NZD/CHF (OTC)', 'GBP/JPY (OTC)'] } });
    p.d.getElementById('wide').remove();
    const now = () => p.page.pair().name;
    const symbol = () => `${now().slice(0, 7).replace('/', '')}_otc`;
    const t = NOW() + 1;
    const judged = () => ({ ok: true, key: `${symbol()}|15|7`, symbol: symbol(), tf: 15, at: Date.now(), t, dir: 'SKIP', near: false, trend: null });
    const el = () => p.d.getElementById('tzb-host').shadowRoot;
    const show = (tab) => { p.bot.S.ui.tab = tab; p.bot.render(true); return el().getElementById('c'); };
    const step = async () => { if (p.bot.S.hunt && p.bot.S.hunt.name) p.bot.S.judge = judged(); await p.bot.scanPairs(); await sleep(10); };
    const run = async () => { for (let i = 0; i < 300 && p.bot.S.hunt; i++) await step(); };
    const first = now();
    p.bot.S.judge = judged(); show('pairs').querySelector('[data-a="scan"]').click(); await sleep(20);
    for (let i = 0; i < 300 && !(p.bot.S.hunt && p.bot.S.hunt.name); i++) await step();
    const stoppedOn = now();
    assert(stoppedOn !== first, 'the scan has moved on to a second tab');
    show('pairs').querySelector('[data-a="scanstop"]').click(); await sleep(50);
    assert.strictEqual(p.bot.S.hunt, null); assert.strictEqual(now(), stoppedOn);
    assert(/CHART HELD/.test(show('pairs').textContent) && /Continue scan \(2 left\)/.test(show('pairs').textContent), show('pairs').textContent);
    assert(/CHART HELD/.test(show('bot').textContent));
    await p.bot.setEnabled(true);                                       // starting the bot does not take the chart away: nothing moves it now
    for (let i = 0; i < 20; i++) await step();
    assert.strictEqual(now(), stoppedOn); assert.strictEqual(p.bot.S.hunt, null);
    const looked = [];
    show('pairs').querySelector('[data-a="scanmore"]').click(); await sleep(20);
    for (let i = 0; i < 300 && p.bot.S.hunt; i++) { if (p.bot.S.hunt.name && !looked.includes(p.bot.S.hunt.name)) looked.push(p.bot.S.hunt.name); await step(); }
    assert.strictEqual(looked.length, 2, 'only the two that were left: ' + looked); assert(!looked.includes(first), looked.join());
    await sleep(1100);
    assert(/3 of 3 read/.test(show('pairs').textContent) && !/not read yet/.test(show('pairs').textContent), show('pairs').textContent);
    assert(!/CHART HELD/.test(show('pairs').textContent) && !/Continue scan/.test(show('pairs').textContent));
    // stopped again, then "Scan all again" starts from the beginning
    p.bot.S.judge = judged(); show('pairs').querySelector('[data-a="scan"]').click(); await sleep(20); await step();
    await p.bot.stopScan(); assert(/Scan all again/.test(show('pairs').textContent));
    p.bot.S.judge = judged(); show('pairs').querySelector('[data-a="scan"]').click(); await sleep(20);
    assert.strictEqual(p.bot.S.held, null);
    const again = new Set();
    for (let i = 0; i < 300 && p.bot.S.hunt; i++) { if (p.bot.S.hunt.name) again.add(p.bot.S.hunt.name); await step(); }
    assert.strictEqual(again.size, 2, 'every other tab once more, from the beginning: ' + [...again]);
    // the way out without scanning
    p.bot.S.held = { on: now() }; show('pairs').querySelector('[data-a="release"]').click(); await sleep(20); assert.strictEqual(p.bot.S.held, null);
    assert.strictEqual(p.log.buy + p.log.sell, 0, 'looking never trades');
  }

  // ---- 12c. Settings: one section open at a time, and it stays that way when the panel redraws
  {
    const p = await start({ cfg: { account: 'demo' } });
    const show = () => { p.bot.S.ui.tab = 'set'; p.bot.render(true); return p.d.getElementById('tzb-host').shadowRoot.getElementById('c'); };
    const open = () => [...show().querySelectorAll('details.grp')].filter((d) => d.open).map((d) => d.dataset.d).join();
    const tap = async (key) => { show().querySelector(`details.grp[data-d="${key}"] > summary`).click(); await sleep(20); };
    assert.strictEqual(open(), 's:trade');
    await tap('s:stake'); assert.strictEqual(open(), 's:stake');
    await tap('s:tools'); assert.strictEqual(open(), 's:tools');
    await tap('s:trade'); assert.strictEqual(open(), 's:trade');
    await tap('s:trade'); assert.strictEqual(open(), '', 'the open one can be shut');
  }

  // ---- 13. a pair that cannot be traded: its signal is skipped (the bot never stops for it) and its tab is closed
  {
    const three = ['USD/DZD (OTC)', 'NZD/CHF (OTC)', 'GBP/JPY (OTC)'];
    const rig13 = async (o = {}, demo = {}) => {
      const p = await start({ cfg: { account: 'demo', demo: { mode: 'auto', proof: 'off', maxLate: 8, ...demo } }, pageOpts: { chartLabels: ['1m'], openTabs: three, closes: 'class', ...o } });
      p.d.getElementById('wide').remove(); await p.bot.setEnabled(true); return p;
    };
    const names = (p) => p.page.tabs().map((t) => t.name).join(', ');
    const after = async (p, key) => { p.bot.S.tidy.since[key] = NOW() - 1000; await p.bot.tidyTabs(); };
    const silent = async (p) => { await p.bot.tidyTabs(); if (p.bot.S.tidy.screen) p.bot.S.tidy.screen.at = NOW() - 1000; await p.bot.tidyTabs(); };       // the chart has been on screen a long while
    const p = await rig13({ pays: { 'USD/DZD (OTC)': 65, 'GBP/JPY (OTC)': 88 } });
    const gone = (n) => p.bot.handleSignal(signal({ id: 8800 + n, symbol: 'EURAUD_otc', name: 'EUR/AUD (OTC)', target_t: NOW() - 1 - n / 100 }));
    await gone(0);
    assert(/Skipped EUR\/AUD \(OTC\): EUR\/AUD \(OTC\) is not open in a tab/.test(p.bot.S.status.text), p.bot.S.status.text);
    for (let n = 1; n < 4; n++) await gone(n);
    assert.strictEqual(p.bot.S.killed, null, 'four signals on a pair that is not open do not stop the bot'); assert.strictEqual(p.bot.S.cfg.enabled, true);
    assert(!/EUR\/AUD/.test(p.bot.S.status.text) && p.bot.S.current === null, 'told once: ' + p.bot.S.status.text); assert.strictEqual(p.log.buy + p.log.sell, 0);
    await p.bot.tidyTabs(); assert.strictEqual(names(p), three.join(', '), 'a low payout is given a few seconds to recover');
    p.bot.S.ledger.push({ account: 'demo', status: 'open', expireAt: NOW() + 30, ts: NOW(), stake: 1 });
    await after(p, 'low:USD/DZD (OTC)'); assert.strictEqual(names(p), three.join(', '), 'nothing is closed while a trade is open');
    p.bot.S.ledger.pop();
    await after(p, 'low:USD/DZD (OTC)'); assert.strictEqual(names(p), 'NZD/CHF (OTC), GBP/JPY (OTC)', p.bot.S.status.text);
    assert(/Closed the USD\/DZD \(OTC\) tab: its payout is 65%, under your lowest of 70%/.test(p.bot.S.status.text), p.bot.S.status.text);
    // the market of the pair on screen stops: no price for it while other prices arrive
    await silent(p); assert.strictEqual(names(p), 'NZD/CHF (OTC), GBP/JPY (OTC)', 'no price was ever heard on this page: that is the feed, not the pair');
    p.w.TZB_BOOK.tick('GBPJPY_otc', NOW(), 150);
    await silent(p); assert.strictEqual(names(p), 'GBP/JPY (OTC)', p.bot.S.status.text);
    assert(/no price has come/.test(p.bot.S.status.text), p.bot.S.status.text);
    // the last tab stays
    p.d.querySelector('.tab b').textContent = '40%'; await after(p, 'low:GBP/JPY (OTC)'); assert.strictEqual(names(p), 'GBP/JPY (OTC)');
    // after closing one for silence, another is closed only once some price has come since
    const q = await rig13();
    q.w.TZB_BOOK.tick('EURUSD_otc', NOW(), 1.1);
    await silent(q); assert.strictEqual(names(q), 'USD/DZD (OTC), GBP/JPY (OTC)', q.bot.S.status.text);
    await silent(q); assert.strictEqual(names(q), 'USD/DZD (OTC), GBP/JPY (OTC)', 'an outage does not close every tab');
    await sleep(20); q.w.TZB_BOOK.tick('EURUSD_otc', NOW(), 1.2);
    q.bot.S.tidy.last = 0; await q.bot.tidyTabs(); assert.strictEqual(names(q), 'USD/DZD (OTC), GBP/JPY (OTC)', 'after a sleep the silence is counted afresh');
    await silent(q); assert.strictEqual(names(q), 'GBP/JPY (OTC)', q.bot.S.status.text);
    // the page says the market is closed
    const r = await rig13();
    const note = r.d.createElement('div'); note.setAttribute('data-r', '400,300,200,30'); note.textContent = 'Market is closed'; r.d.body.appendChild(note);
    await after(r, 'shut:NZD/CHF (OTC)'); assert.strictEqual(names(r), 'USD/DZD (OTC), GBP/JPY (OTC)', r.bot.S.status.text);
    await after(r, 'shut:USD/DZD (OTC)'); assert.strictEqual(names(r), 'USD/DZD (OTC), GBP/JPY (OTC)', 'the same notice still on the page closes no second tab');
    // switched off, and a tab that will not close
    const off = await rig13({ pays: { 'USD/DZD (OTC)': 65 } }, { closeTabs: false });
    await after(off, 'low:USD/DZD (OTC)'); assert.strictEqual(names(off), three.join(', '));
    off.bot.S.ui.tab = 'set'; off.bot.render(true); assert(/Close untradeable tabs/.test(off.d.getElementById('tzb-host').shadowRoot.getElementById('c').textContent));
    const stuck = await rig13({ pays: { 'USD/DZD (OTC)': 65 }, closes: null });
    await after(stuck, 'low:USD/DZD (OTC)'); assert.strictEqual(names(stuck), three.join(', ')); assert(/could not close its tab/.test(stuck.bot.S.status.text), stuck.bot.S.status.text);
    assert.strictEqual(stuck.bot.S.killed, null);
  }

  // ---- 13b. Gold, Silver and the rest: their tabs are closed for a low payout too, and their prices are found under Quotex's own code
  {
    const p = await start({ cfg: { account: 'demo', demo: { mode: 'auto', proof: 'off', maxLate: 8, minPayout: 80 } }, pageOpts: { chartLabels: ['1m'], pairName: 'Gold (OTC)', closes: 'class', openTabs: ['Gold (OTC)', 'Silver (OTC)', 'USCrude (OTC)'], pays: { 'Gold (OTC)': 86, 'Silver (OTC)': 86, 'USCrude (OTC)': 74 } } });
    p.d.getElementById('wide').remove(); await p.bot.setEnabled(true);
    const names = () => p.page.tabs().map((t) => t.name).join(', ');
    const silent = async () => { await p.bot.tidyTabs(); if (p.bot.S.tidy.screen) p.bot.S.tidy.screen.at = NOW() - 1000; await p.bot.tidyTabs(); };
    await p.bot.tidyTabs(); p.bot.S.tidy.since['low:USCrude (OTC)'] = NOW() - 1000; await p.bot.tidyTabs();
    assert.strictEqual(names(), 'Gold (OTC), Silver (OTC)', p.bot.S.status.text);
    p.w.TZB_BOOK.tick('EURUSD_otc', NOW(), 1.1);
    await silent(); assert.strictEqual(names(), 'Gold (OTC), Silver (OTC)', 'its code is not known, so hearing nothing under "Gold" says nothing about its market');
    p.w.TZB_BOOK.names([['XAUUSD_otc', 'Gold (OTC)']]);
    p.w.TZB_BOOK.tick('XAUUSD_otc', NOW(), 2400);
    await silent(); assert.strictEqual(names(), 'Gold (OTC), Silver (OTC)', 'its price is arriving');
    p.bot.S.cfg.enabled = false;
  }

  // ---- 13c. a tab that is not on screen, listed by Quotex as closed
  {
    const p = await start({ cfg: { account: 'demo', demo: { mode: 'auto', proof: 'off', maxLate: 8 } }, pageOpts: { chartLabels: ['1m'], closes: 'class', openTabs: ['USD/DZD (OTC)', 'NZD/CHF (OTC)', 'GBP/JPY (OTC)'] } });
    p.d.getElementById('wide').remove(); await p.bot.setEnabled(true);
    p.w.TZB_BOOK.names([['GBPJPY_otc', 'GBP/JPY (OTC)', 'currency', 91, false], ['NZDCHF_otc', 'NZD/CHF (OTC)', 'currency', 85, true]]);
    await p.bot.tidyTabs(); assert.strictEqual(p.page.tabs().length, 3, 'given a few seconds');
    p.bot.S.tidy.since['gone:GBP/JPY (OTC)'] = NOW() - 1000; await p.bot.tidyTabs();
    assert.deepStrictEqual(JSON.parse(JSON.stringify(p.page.tabs())).map((t) => t.name), ['USD/DZD (OTC)', 'NZD/CHF (OTC)'], p.bot.S.status.text);
    assert(/lists it as closed/.test(p.bot.S.status.text), p.bot.S.status.text);
    assert.strictEqual(p.page.pair().name, 'NZD/CHF (OTC)', 'the chart on screen stays');
    p.bot.S.cfg.enabled = false;
  }

  // ---- 10. the chosen strategy is judged on this tab's own candles: what it finds there is traded, once, and the server's stream does not trade the same candle again
  {
    while (NOW() % 15 < 0.3 || NOW() % 15 > 4) await sleep(200);             // a 15 s candle that has only just closed
    const p = await start({ cfg: { account: 'demo', demo: { mode: 'auto', proof: 'off', maxLate: 8 } }, pageOpts: { chartLabels: ['15s'] } });
    const open = Math.floor(NOW() / 15) * 15, rows = [5, 4, 3, 2, 1].map((n) => [open - 15 * n, 1, 1.1, 1.2, 0.9, 5, open - 15 * n + 14]);
    const seen = [], sig = (m, o = {}) => { const t0 = m.candles.at(-1)[0]; return signal({ id: `c7-15-${t0}`, chart: true, symbol: m.symbol, name: 'NZD/CHF (OTC)', tf: m.tf, target_t: t0 + 15, expire_t: t0 + 30, ...o }); };
    p.state.judge = (m) => { seen.push(m); return { ok: true, judged: { supported: true, t: m.candles.at(-1)[0], dir: 'CALL', signal: sig(m) } }; };
    p.w.TZB_BOOK.history('NZDCHF_otc', 15, rows, [[NOW(), 1.15]]);
    await p.bot.judgeChart();
    assert.strictEqual(seen.length, 0, 'a stopped bot asks nothing');
    await p.bot.setEnabled(true);
    for (let i = 0; i < 200 && p.log.buy < 1; i++) await sleep(10);
    assert.strictEqual(p.log.buy, 1, 'the CALL found on the chart is bought: ' + p.bot.S.status.text);
    assert.deepStrictEqual([seen[0].symbol, seen[0].tf, seen[0].strategy, seen[0].candles.at(-1)[0]], ['NZDCHF_otc', 15, 7, open - 15]);
    p.bot.onHook(openMsg(sig(seen[0]))); p.bot.onHook(closeMsg());                 // (the broker's "order opened" is waited for only 80 ms here)
    assert.strictEqual(p.bot.S.killed, null);
    await sleep(700);
    assert.strictEqual(seen.length, 1, 'one question per candle');
    await p.bot.handleSignal(sig(seen[0], { id: 77001, chart: false }));
    await p.bot.handleSignal(sig(seen[0], { id: 77002, chart: false, direction: 'PUT', target_t: open + 15, expire_t: open + 30 }));
    assert.deepStrictEqual([p.log.buy, p.log.sell], [1, 0], "the server's own signal for this chart is not traded on top");
    p.bot.S.ui.tab = 'bot'; p.bot.render(true);
    assert(/Your chart, last candle checked/.test(p.d.getElementById('tzb-host').shadowRoot.getElementById('c').textContent));
    // a server that has not been updated: said so in the panel, and its stream is still traded
    const q = await start({ cfg: { account: 'demo', demo: { mode: 'auto', proof: 'off', maxLate: 8 } }, pageOpts: { chartLabels: ['15s'] } });
    q.state.judge = () => ({ ok: true });
    q.w.TZB_BOOK.history('NZDCHF_otc', 15, rows, [[NOW(), 1.15]]);
    await q.bot.setEnabled(true); await q.bot.judgeChart(); q.bot.S.ui.tab = 'bot'; q.bot.render(true);
    assert(/deploy the latest version/.test(q.d.getElementById('tzb-host').shadowRoot.getElementById('c').textContent));
    await q.bot.handleSignal(signal({ id: 77003, tf: 15, expire_t: NOW() + 14 }));
    assert.strictEqual(q.log.buy, 1, q.bot.S.status.text);
  }

  // ---- 11d. after a scan the next chart comes from the list, in the order chosen there: no new scan until the list is old or has nothing left that trends
  {
    const p = await start({ cfg: { account: 'demo', demo: { mode: 'auto', proof: 'off', autoSwitch: true, switchAfter: 1 } }, pageOpts: { chartLabels: ['15s'], openTabs: ['USD/DZD (OTC)', 'NZD/CHF (OTC)', 'GBP/JPY (OTC)'] } });
    p.d.getElementById('wide').remove();
    await p.bot.setEnabled(true); await p.bot.scanPairs();
    const now = () => p.page.pair().name;
    const symbol = () => `${now().slice(0, 7).replace('/', '')}_otc`;
    let t = NOW() + 1;
    const judged = (o = {}) => ({ ok: true, key: `${symbol()}|15|7`, symbol: symbol(), tf: 15, at: Date.now(), t, dir: 'SKIP', near: false, trend: 0, ...o });
    const reads = { 'USD/DZD (OTC)': { trend: 1 }, 'NZD/CHF (OTC)': { trend: -1 }, 'GBP/JPY (OTC)': { trend: 1 } };
    const seenOnly = () => judged({ ...reads[now()], t: 0 });                        // (read for the scan or the check, not a candle that closed while waiting there)
    const run = async () => { for (const end = Date.now() + 20000; Date.now() < end && p.bot.S.hunt;) { if (p.bot.S.hunt.name) p.bot.S.judge = seenOnly(); await p.bot.scanPairs(); await sleep(10); } assert(!p.bot.S.hunt, p.bot.S.status.text); await sleep(1100); };
    const quietCandle = async () => { await p.bot.scanPairs(); t += 15; p.bot.S.judge = judged(reads[now()]); await p.bot.scanPairs(); await sleep(20); };
    await quietCandle();
    assert(p.bot.S.hunt && !p.bot.S.hunt.check, 'nothing scanned yet: the first time the tabs are scanned: ' + p.bot.S.status.text);
    await run();
    // ("Scan all pairs now" reads the chart on screen as well, so all three are on the list)
    p.bot.S.judge = judged(reads[now()]); p.bot.S.ui.tab = 'pairs'; p.bot.render(true);
    p.d.getElementById('tzb-host').shadowRoot.querySelector('[data-a="scan"]').click(); await sleep(20);
    await run();
    const seen = [now()];
    for (let i = 0; i < 3; i++) {
      await quietCandle();
      assert(p.bot.S.hunt && p.bot.S.hunt.check && /next on your scanned list/.test(p.bot.S.status.text), 'no new scan: ' + p.bot.S.status.text);
      await run(); seen.push(now());
    }
    assert.deepStrictEqual([...new Set(seen.slice(0, 3))].sort(), ['GBP/JPY (OTC)', 'NZD/CHF (OTC)', 'USD/DZD (OTC)'], 'each has its turn: ' + seen.join(', '));
    assert(seen[3] !== seen[2], 'then round again: ' + seen.join(', '));
    // a chart that stopped trending since the scan is passed over as soon as it is read, and is not picked again
    for (const n of Object.keys(reads)) reads[n] = { range: { top: 2, bottom: 1 }, trend: 1 };
    await quietCandle();
    for (const end = Date.now() + 20000; Date.now() < end && p.bot.S.hunt && p.bot.S.hunt.check;) { if (p.bot.S.hunt.name) p.bot.S.judge = seenOnly(); await p.bot.scanPairs(); await sleep(10); }
    assert(p.bot.S.hunt && !p.bot.S.hunt.check && /scanning your/.test(p.bot.S.status.text), 'every chart has gone sideways: each is passed over, and with nothing left on the list the tabs are scanned: ' + p.bot.S.status.text);
    reads['USD/DZD (OTC)'] = { trend: 1 };
    await run();
    // an old list is not picked from
    p.bot.S.scannedAt -= 601;
    await quietCandle();
    assert(p.bot.S.hunt && !p.bot.S.hunt.check, 'older than ten minutes: scanned afresh: ' + p.bot.S.status.text);
    assert.strictEqual(p.log.buy + p.log.sell, 0, 'looking never trades');
    // the sort buttons order the list, and the order is kept
    await run();
    const el = () => p.d.getElementById('tzb-host').shadowRoot;
    const show = () => { p.bot.S.ui.tab = 'pairs'; p.bot.render(true); return el().getElementById('c'); };
    reads['NZD/CHF (OTC)'] = { trend: -1 };
    p.bot.S.judge = judged(reads[now()]); show().querySelector('[data-a="scan"]').click(); await sleep(20); await run();
    const trends = () => [...show().querySelectorAll('.pr .tr')].map((x) => x.textContent.replace(/\W/g, ''));
    assert.deepStrictEqual([...show().querySelectorAll('.sorts button')].map((b) => b.textContent), ['Strongest', 'Uptrend', 'Downtrend', 'Payout']);
    for (const [key, first] of [['down', 'Downtrend'], ['up', 'Uptrend']]) {
      show().querySelector(`.sorts [data-v="${key}"]`).click(); await sleep(30);
      assert.strictEqual(p.mem.cfg.pairSort, key);
      assert.strictEqual(trends()[0], first, key + ': ' + trends().join(','));
      assert(show().querySelector(`.sorts [data-v="${key}"]`).classList.contains('on'));
    }
  }

  // ---- 11e. after a loss too: with a scanned list the chart goes to the next on it, and the other tabs are not scanned again
  {
    const p = await start({ cfg: { account: 'demo', demo: { mode: 'auto', proof: 'off', autoSwitch: true } }, pageOpts: { chartLabels: ['15s'], openTabs: ['USD/DZD (OTC)', 'NZD/CHF (OTC)', 'GBP/JPY (OTC)'] } });
    p.d.getElementById('wide').remove();
    await p.bot.setEnabled(true);
    const now = () => p.page.pair().name;
    const symbol = () => `${now().slice(0, 7).replace('/', '')}_otc`;
    const judged = () => ({ ok: true, key: `${symbol()}|15|7`, symbol: symbol(), tf: 15, at: Date.now(), t: 0, dir: 'SKIP', near: false, trend: 1 });
    const run = async () => { for (const end = Date.now() + 20000; Date.now() < end && p.bot.S.hunt;) { if (p.bot.S.hunt.name) p.bot.S.judge = judged(); await p.bot.scanPairs(); await sleep(10); } assert(!p.bot.S.hunt, p.bot.S.status.text); await sleep(1100); };
    p.bot.S.judge = judged(); p.bot.S.ui.tab = 'pairs'; p.bot.render(true);
    p.d.getElementById('tzb-host').shadowRoot.querySelector('[data-a="scan"]').click(); await sleep(20);
    await run();
    const from = now();
    await p.bot.leavePair({ name: from, symbol: symbol() }, { step: 0 });
    assert(now() !== from && p.bot.S.hunt && p.bot.S.hunt.check, 'the next chart on the list, only that one read: ' + p.bot.S.status.text);
    assert(/^Lost on .*next on your scanned list/.test(p.bot.S.status.text), p.bot.S.status.text);
  }

  // ---- 12. the setup meter follows the running candle; "marginal entry" waits for a better price, then takes the trade anyway
  {
    const p = await start({ cfg: { account: 'demo', demo: { mode: 'auto', proof: 'off', waitPrice: true, waitSec: 1 } }, pageOpts: { chartLabels: ['15s'] } });
    await p.bot.setEnabled(true);
    const book = p.w.TZB_BOOK, sym = 'NZDCHF_otc', tf = 15, open = Math.floor(NOW() / tf) * tf;
    book.history(sym, tf, [[open - tf, 1.10, 1.02, 1.11, 1.00, 20, open - 1]], [[open + 0.01, 1.02], [open + 0.02, 1.08]]);
    const meter = () => { p.bot.render(true); p.bot.paintMeter(); return p.d.getElementById('tzb-host').shadowRoot.querySelector('[data-meter]').textContent; };
    const watch = [{ dir: 'CALL', lo: 1.0, hi: 1.03, level: 1.11, ref: [open - tf, 1.10, 1.11, 1.00, 1.02], left: 3, min_body: 0.4, max_wick: 0.45 }];
    p.bot.S.judge = { ok: true, key: `${sym}|15|7`, at: Date.now(), t: open, tf, symbol: sym, dir: 'SKIP', near: true, watch };
    let text = meter();
    assert(/CALL building/.test(text) && /more to close above 1\.11/.test(text) && /signal candle/.test(text) && /Not a chance of winning/.test(text), text);
    book.tick(sym, open + 0.5, 1.13); text = meter();
    assert(/CALL ready/.test(text) && /100%/.test(text) && /buys at the next open/.test(text), text);
    p.bot.S.judge = { ...p.bot.S.judge, dir: 'CALL' }; text = meter();
    assert(/CALL signal/.test(text) && /trade candle/.test(text), text);
    p.bot.S.judge = { ...p.bot.S.judge, dir: 'SKIP', trend: 1, watch: [{ kind: 'fill', what: 'swing', dir: 'CALL', level: 1.05, ref: [open - tf, 1.04, 1.16, 1.03, 1.14], left: 2, cover_min: 0.9, cover_max: 1.15, min_body: 0.5 }] };
    text = meter(); assert(/CALL (waiting|building)/.test(text) && /fills the last swing/.test(text) && /Trend up/.test(text) && /last swing/.test(text), text);
    p.bot.S.judge = { ...p.bot.S.judge, watch: [{ kind: 'retest', dir: 'PUT', level: 1.2, reach: 1.19, ref: [open - tf, 1.1, 1.15, 1.09, 1.14], got: null, left: 0, cover: 0.7, min_body: 0.4, size: 0.001 }] };
    text = meter(); assert(/PUT waiting/.test(text) && /old swing low/.test(text) && /Level reached/.test(text), text);
    p.bot.S.judge = { ...p.bot.S.judge, watch: [] }; text = meter(); assert(/Nothing can signal/.test(text) && /Trend up/.test(text), text);
    // a sideways market: the meter says so, with the two edges
    p.bot.S.judge = { ...p.bot.S.judge, range: { top: 1.2, bottom: 1.0 }, watch: [] }; text = meter();
    assert(/Sideways: price is between the edges/.test(text) && /Sideways between 1 and 1\.2/.test(text) && !/Trend up/.test(text), text);
    p.bot.S.judge = { ...p.bot.S.judge, watch: [{ kind: 'edge', dir: 'PUT', lo: 1.0, hi: 1.2, level: 1.2, reach: 1.18, room: 1.09, far: false, turned: true, size: 0.001, max_wick: 0.45, wick: 0.45, ref: [open - tf, 1.1, 1.15, 1.09, 1.14] }] };
    text = meter(); assert(/PUT (waiting|building)/.test(text) && /Needs to come up to 1\.18/.test(text) && /Top of the range/.test(text), text);
    p.bot.S.judge = { ...p.bot.S.judge, range: null };
    // the size of the wick is under the meter, and a candle the long-wick rule speaks for takes the meter over
    p.bot.S.judge = { ...p.bot.S.judge, range: null, trend: 1, watch: [], wick: { trend: 1, x: 3, other: 0.45, size: 0.001, room: 0.001, supply: [], demand: [], levels: [], turn: null } };
    text = meter(); assert(/Wick now:/.test(text), text);
    book.tick(sym, open + 1, 1.5); book.tick(sym, open + 1.5, 1.021);     // a high far over the open, then back to it: a long upper wick
    p.bot.S.judge = { ...p.bot.S.judge, wick: { ...p.bot.S.judge.wick, x: 0.1, other: 100 } };
    text = meter(); assert(/(CALL|PUT) ready: long wick/.test(text) && /Wick now: upper wick/.test(text) && /Not a chance of winning/.test(text), text);
    p.bot.S.judge = { ...p.bot.S.judge, wick: null }; text = meter(); assert(/Nothing can signal/.test(text) && /Wick now:/.test(text), text);
    // a strategy without zones: its factors are the rule, worked out by the server on the running candle
    const factors = { side: 'CALL', ready: false, pct: 50, why: 'only 1 factor(s) agree (need 2)', note: '', checks: [{ name: 'Band re-entry', ok: true }, { name: 'RSI exit', ok: false }] };
    p.bot.S.judge = { ...p.bot.S.judge, dir: 'SKIP', watch: null, meter: factors }; p.bot.S.look = null; text = meter();
    assert(/CALL building/.test(text) && /50%/.test(text) && /Only 1 factor/.test(text) && /✓ Band re-entry/.test(text) && /○ RSI exit/.test(text) && /Not a chance of winning/.test(text), text);
    p.bot.S.judge.meter = { ...factors, ready: true, pct: 100 }; text = meter(); assert(/CALL ready/.test(text) && /bot buys at the next open/.test(text), text);
    // it stays whatever the bot is doing: stopped, it says so
    const running = p.bot.S.cfg.enabled; p.bot.S.cfg.enabled = false; text = meter(); assert(/CALL ready/.test(text) && /the bot is stopped/.test(text), text); p.bot.S.cfg.enabled = running;
    assert.strictEqual(p.log.buy, 0, 'the meter never trades');

    // the wait: a tenth of the signal candle's range better than the open, else it is taken anyway
    const t0 = Math.floor(NOW()) - 1;
    const ask = (asset, side, later) => {
      book.tick(asset, t0 - 0.9, 1.0); book.tick(asset, t0 - 0.1, 1.1); book.tick(asset, t0 + 0.05, 1.1);
      if (later) later();
      return p.bot.betterPrice({ symbol: asset, name: asset, tf: 1, target_t: t0, expire_t: NOW() + 60 }, { d: { side } });
    };
    assert.strictEqual(await ask('AAA_otc', 'CALL', () => setTimeout(() => book.tick('AAA_otc', NOW(), 1.08), 200)), 'at a better price');
    assert.strictEqual(await ask('BBB_otc', 'PUT', () => setTimeout(() => book.tick('BBB_otc', NOW(), 1.12), 200)), 'at a better price');
    const began = Date.now();
    assert.strictEqual(await ask('CCC_otc', 'CALL', () => setTimeout(() => book.tick('CCC_otc', NOW(), 1.095), 200)), 'no better price came, taken as it was');
    assert(Date.now() - began < 2500, 'it does not wait past waitSec');
    assert.strictEqual(await ask('DDD_otc', 'CALL', () => setTimeout(() => p.bot.setEnabled(false), 200)), null, 'stopped while waiting: nothing to place');
    await sleep(50); await p.bot.setEnabled(true);

    const ev = signal({ tf: 15, target_t: NOW() - 1, expire_t: NOW() + 14 });
    await p.bot.handleSignal(ev);
    assert.strictEqual(p.log.buy, 1, p.bot.S.status.text);
    assert(/after the candle opened/.test(p.bot.S.decisions.at(-1).note), p.bot.S.decisions.at(-1).note);

    // another strategy's signal is logged, and leaves the main screen alone
    const before = p.bot.S.status.text, current = p.bot.S.current;
    await p.bot.handleSignal(signal({ strategy_id: 99, strategy: 'Other', symbol: 'EURUSD_otc', name: 'EUR/USD (OTC)' }));
    assert.strictEqual(p.bot.S.status.text, before); assert.strictEqual(p.bot.S.current, current);
    assert.strictEqual(p.bot.S.decisions.at(-1).code, 'strategy');
    p.bot.S.ui.tab = 'set'; p.bot.render(true);
    const set = p.d.getElementById('tzb-host').shadowRoot.getElementById('c').textContent;
    assert(/Marginal entry/.test(set) && /Wait at most/.test(set));
  }

  // ---- 13. a used-up day limit is said on the screen, not only in the log
  {
    const p = await start({ cfg: { account: 'demo', demo: { mode: 'auto', proof: 'off', maxLosses: 2 } } });
    await p.bot.setEnabled(true);
    for (const id of ['a', 'b']) p.bot.S.ledger.push({ id, account: 'demo', ts: NOW() - 10, stake: 1, status: 'loss', net: -1 });
    p.bot.S.ui.tab = 'bot'; p.bot.render(true);
    const text = p.d.getElementById('tzb-host').shadowRoot.getElementById('c').textContent;
    assert(/NOT TRADING: 2 losses in a row/.test(text) && /Paused/.test(text), text.slice(0, 600));
    const shadow = () => p.d.getElementById('tzb-host').shadowRoot;
    await p.bot.handleSignal(signal());
    assert.strictEqual(p.log.buy, 0, 'paused: nothing is placed');
    shadow().querySelector('[data-a="testing"]').click(); await sleep(40);
    assert.strictEqual(p.bot.S.cfg.demo.testing, true);
    assert(/Demo testing: day limits are off/.test(shadow().getElementById('c').textContent));
    await p.bot.handleSignal(signal());
    assert.strictEqual(p.log.buy, 1, p.bot.S.status.text);
  }

  // ---- 14. a signal that arrives while the last trade has a second left waits for its result instead of being dropped
  {
    const p = await rig({ recovery: 'mtg', mtgSteps: 0, stake: 10, maxStake: 1000, maxLosses: 0 });
    p.bot.handleSignal(signal({ id: 1401 }));
    await p.confirm(1); p.bot.S.ledger.at(-1).expireAt = NOW() + 1;
    const waiting = p.bot.handleSignal(signal({ id: 1402, symbol: 'NZDCHF_otc', name: 'NZD/CHF (OTC)' }));
    await sleep(150);
    assert.strictEqual(p.log.buy, 1, 'not while the trade is open'); assert(/waiting for the last trade/.test(p.bot.S.status.text), p.bot.S.status.text);
    await p.close(true); await waiting;
    assert.strictEqual(p.log.buy, 2, 'won: the waiting signal is taken: ' + p.bot.S.status.text);
    assert.strictEqual(p.bot.S.ledger.at(-1).symbol, 'NZDCHF_otc');
    await p.confirm(2); p.bot.S.ledger.at(-1).expireAt = NOW() + 1;
    const next = p.bot.handleSignal(signal({ id: 1403 }));
    await sleep(100); await p.close(false); await next; await sleep(80);
    assert.strictEqual(p.log.buy, 3, 'lost: one trade, the recovery at once');
    assert.strictEqual(p.bot.S.ledger.at(-1).symbol, 'NZDCHF_otc', 'the same pair as the lost one');
    assert(p.bot.S.decisions.some((d) => String(d.sig) === '1403' && d.code === 'busy'), 'and the new signal is in the log');
    // a trade the broker was never heard about does not block for ever
    const q = await rig({});
    q.bot.S.ledger.push({ id: 'x', account: 'demo', ts: NOW() - 300, expireAt: NOW() - 285, status: 'open', stake: 1, confirmed: false });
    q.bot.tick();
    assert.strictEqual(q.bot.S.ledger[0].status, 'unknown');
  }

  // ---- 14b. back to back: the next signal comes as the last trade ends, before Quotex has said how. The candle it ran on says it, and the trade goes in at once
  {
    const back = async (demo, price, id) => {
      const p = await rig({ stake: 10, maxStake: 1000, maxLosses: 0, ...demo });
      const end = Math.floor(NOW() / 60) * 60, o = { price };
      p.bot.S.judging = true;
      const old = [4, 3, 2].map((n) => ({ t: end - 60 * n, o: 10, h: 10.2, l: 9.7, c: 10, ok: true }));
      p.w.TZB_BOOK.clockNow = () => NOW();
      p.w.TZB_BOOK.now = () => NOW();
      p.w.TZB_BOOK.candles = () => [...old, { t: end - 60, o: 10, h: 10.3, l: 9.6, c: o.price, ok: true }, { t: end, o: o.price, h: o.price, l: o.price, c: o.price, ok: false }];
      p.bot.handleSignal(signal({ id })); const first = await p.confirm(1);
      // a CALL entered at 10, ended with the candle just closed (run later in a minute: it ended a second ago)
      Object.assign(first, { price: 10, expireAt: NOW() - end > 3 ? NOW() - 1 : end });
      p.result = async (e, won) => { p.bot.onHook(closeMsg({ id: Number(e.id), amount: e.stake, profit: won ? e.stake * (1 + p.payout) : 0 })); await sleep(30); };
      return { p, o, first };
    };
    // closed well above the entry: a win is read off the candle, and the next one does not wait
    let { p, first } = await back({ recovery: 'mtg', mtgSteps: 2 }, 10.4, 1451);
    await p.bot.handleSignal(signal({ id: 1452 }));
    assert.strictEqual(p.log.buy, 2, 'placed before the result: ' + p.bot.S.status.text);
    let second = await p.confirm(2);
    assert.deepStrictEqual([first.status, second.stake, second.step, first.assumed], ['open', 10, 0, 'win']);
    assert(p.bot.S.decisions.some((d) => /without waiting for the last result/.test(d.note || '')));
    await p.result(first, true);
    assert.deepStrictEqual([second.step, p.log.buy], [0, 2]);
    // ... and if Quotex counts it as a loss after all, the new trade carries the run
    ({ p, first } = await back({ recovery: 'mtg', mtgSteps: 2 }, 10.4, 1461));
    await p.bot.handleSignal(signal({ id: 1462 })); second = await p.confirm(2);
    await p.result(first, false);
    assert.deepStrictEqual([second.step, second.owed, p.log.buy], [1, 10, 2], p.bot.S.status.text);
    // recovery on the next signal: closed well below, so this trade is the recovery step, at its stake
    ({ p, first } = await back({ recovery: 'mtg', mtgSteps: 2, mtgWhen: 'signal' }, 9.6, 1471));
    await p.bot.handleSignal(signal({ id: 1472 }));
    second = await p.confirm(2);
    assert(second.step === 1 && second.stake > 10 && first.assumed === 'loss', JSON.stringify([second.step, second.stake]));
    // too near the entry to say, and the stake depends on it: the result is waited for
    ({ p, first } = await back({ recovery: 'mtg', mtgSteps: 2, mtgWhen: 'signal' }, 10.001, 1481));
    let waiting = p.bot.handleSignal(signal({ id: 1482 }));
    await sleep(250); assert.strictEqual(p.log.buy, 1, 'too near to call'); assert(/waiting for the last trade/.test(p.bot.S.status.text), p.bot.S.status.text);
    await p.result(first, true); await waiting;
    assert.strictEqual(p.log.buy, 2, p.bot.S.status.text);
    // too near, but the stake is the same either way: no reason to wait
    ({ p, first } = await back({ recovery: 'off' }, 10.001, 1491));
    await p.bot.handleSignal(signal({ id: 1492 }));
    assert.strictEqual(p.log.buy, 2, 'flat stake: ' + p.bot.S.status.text);
    // a loss that calls for the recovery trade at once: that one goes first, as before
    ({ p, first } = await back({ recovery: 'mtg', mtgSteps: 2, mtgWhen: 'next', mtgAtOpen: false }, 9.6, 1501));
    waiting = p.bot.handleSignal(signal({ id: 1502 }));
    await sleep(250); assert.strictEqual(p.log.buy, 1, 'the recovery comes first');
    await p.result(first, false); await waiting; await sleep(80);
    assert.strictEqual(p.log.buy, 2, p.bot.S.status.text);
    assert.strictEqual(p.bot.S.ledger.at(-1).step, 1);
  }

  // ---- 14b. "Auto stop": after a win, after losses (no recovery trade follows), on time; the Bot tab says why
  {
    const panel = (p, tab = 'bot') => { p.bot.S.ui.tab = tab; p.bot.render(true); return p.d.getElementById('tzb-host').shadowRoot.getElementById('c'); };
    let p = await rig({ recovery: 'mtg', mtgSteps: 2, stopWins: 1 });
    assert(/Auto stop: wins 0\/1/.test(panel(p).textContent), panel(p).textContent);
    p.bot.handleSignal(signal({ id: 1601 })); await p.confirm(1); await p.close(true); await sleep(60);
    assert.strictEqual(p.bot.S.cfg.enabled, false); assert(/AUTO STOPPED: 1 win reached/.test(panel(p).textContent), panel(p).textContent);
    await p.bot.setEnabled(true); assert(/wins 0\/1/.test(panel(p).textContent) && !/AUTO STOPPED/.test(panel(p).textContent), 'Start counts afresh');
    p = await rig({ recovery: 'mtg', mtgSteps: 2, stopLosses: 2 });
    p.bot.handleSignal(signal({ id: 1611 })); await p.confirm(1); await p.close(false);
    assert.strictEqual((await p.confirm(2)).step, 1); await p.close(false); await sleep(150);
    assert.deepStrictEqual([p.log.buy, p.bot.S.cfg.enabled], [2, false], 'the second loss stops it: no third trade. ' + p.bot.S.status.text);
    assert(/recovery run is still open/.test(panel(p).textContent), panel(p).textContent);
    await p.bot.handleSignal(signal({ id: 1612, target_t: NOW() - 2 })); assert.strictEqual(p.log.buy, 2, 'stopped: nothing more is pressed');
    // time: the clock of the run is what counts, and the trade that is open still finishes
    p = await rig({ stopMinutes: 15 });
    p.bot.handleSignal(signal({ id: 1621 })); const open = await p.confirm(1);
    p.bot.tick(); assert.strictEqual(p.bot.S.cfg.enabled, true);
    p.bot.S.run.since -= 900; p.bot.tick();
    assert.strictEqual(p.bot.S.cfg.enabled, false); assert(/15 minutes are up/.test(p.bot.S.status.text), p.bot.S.status.text); assert.strictEqual(open.status, 'open');
    await p.close(true); assert.strictEqual(open.status, 'win');
    // recovery at the open: when a loss would stop the bot, the next trade is not pressed ahead of the result
    const { p: q, o } = await atOpen({ stopLosses: 1 }, 1631);
    o.clock = o.end - 3; o.price = 9.8; await sleep(250); o.clock = o.end + 0.1; await sleep(250);
    assert.deepStrictEqual([q.log.buy, q.page.stakeNow()], [1, 100], q.bot.S.status.text);
    // the settings: one section of its own, and a button that clears it
    panel(q, 'set').querySelector('details.grp[data-d="s:auto"] > summary').click(); await sleep(20);
    assert(/Stop after wins/.test(panel(q, 'set').textContent) && /1 loss/.test(panel(q, 'set').querySelector('details[data-d="s:auto"] small').textContent));
    panel(q, 'set').querySelector('[data-a="stopclear"]').click(); await sleep(30);
    assert.strictEqual(q.bot.S.cfg.demo.stopLosses, 0); assert.strictEqual(q.mem.cfg.demo.stopLosses, 0);
  }

  // ---- 15. a run the balance cannot pay for: the meter says why the signal was not traded; while testing on demo the next signal starts again
  for (const testing of [false, true]) {
    const p = await rig({ recovery: 'mtg', mtgSteps: 0, mtgWhen: 'signal', stake: 100, maxStake: 300, maxLosses: 0, testing });
    p.bot.S.ledger.push({ id: 'old', sig: 'old', account: 'demo', ts: NOW() - 60, expireAt: NOW() - 45, status: 'loss', stake: 2000, net: -2000000, step: 4, owed: 0, base: 100, noLimit: true });
    const ev = signal({ id: 1501 });
    await p.bot.handleSignal(ev);
    if (!testing) {
      assert.strictEqual(p.log.buy, 0, p.bot.S.status.text);
      assert(/more than your balance/.test(p.bot.S.skip.why) && p.bot.S.skip.t === ev.target_t, JSON.stringify(p.bot.S.skip));
    } else {
      assert.strictEqual(p.log.buy, 1, 'taken: ' + p.bot.S.status.text);
      assert.deepStrictEqual([p.bot.S.ledger.at(-1).stake, p.bot.S.ledger.at(-1).step], [100, 0]);
    }
  }

  // ---- 16. Quotex takes at most 3000 in one trade: the bot does not stop, a no-limit run goes on at that figure and the rest stays owed
  for (const late of [false, true]) {
    const p = await rig({ recovery: 'mtg', mtgSteps: 0, mtgWhen: 'signal', stake: 500, maxStake: 1000, maxLosses: 0 });
    p.d.querySelector('#acc b').textContent = '$12,267.21';
    const box = p.d.getElementById('stake'), time = p.d.getElementById('time');
    const clamp = () => { if (parseFloat(box.value) > 3000) { box.value = '3000 $'; p.d.querySelector('#pay span').textContent = (3000 * (1 + p.payout)).toFixed(2) + ' $'; } };
    box.addEventListener('change', late ? () => setTimeout(clamp, 20) : clamp);        // at once, or a moment after it took the figure
    if (late) time.addEventListener('change', clamp);                        // (by the time the bot has set the time box, that moment has passed)
    p.bot.S.ledger.push({ id: 'old', sig: 'old', account: 'demo', ts: NOW() - 60, expireAt: NOW() - 45, status: 'loss', stake: 2075, net: -2075, step: 2, owed: 1600, base: 500, noLimit: true });
    await p.bot.handleSignal(signal({ id: 1601 }));
    const e = await p.confirm(1);
    assert.deepStrictEqual([e.stake, e.step, e.owed, p.bot.S.killed, p.bot.S.failures || 0], [3000, 3, 3675, null, 0], 'late=' + late + ' ' + p.bot.S.status.text);
    assert(/at most 3,?000/.test(JSON.stringify(p.bot.S.decisions.at(-1))), JSON.stringify(p.bot.S.decisions.at(-1)));
    await p.close(true);
    await p.bot.handleSignal(signal({ id: 1602 }));
    const next = await p.confirm(2);
    assert.deepStrictEqual([next.step, next.owed, next.stake], [3, 3675 - 2670, 1130], 'the rest, after winning 2670 back');
  }

  // ---- 17. "enter before the close": the trade goes in while the signal candle is still running
  {
    const p = await start({ cfg: { account: 'demo', demo: { mode: 'auto', proof: 'off', maxLate: 8, earlyEntry: true, earlySec: 1 } }, pageOpts: { chartLabels: ['15s'] } });
    await p.bot.setEnabled(true);
    const book = p.w.TZB_BOOK, sym = 'NZDCHF_otc', tf = 15, end = Math.floor(NOW() / tf) * tf + 2 * tf, open = end - tf;          // (Quotex's clock is whatever its ticks say)
    book.history(sym, tf, [[open - tf, 1.10, 1.02, 1.11, 1.00, 20, open - 1]], [[open + 0.01, 1.02], [open + 0.02, 1.05]]);
    const watch = [{ dir: 'CALL', lo: 1.0, hi: 1.03, level: 1.11, ref: [open - tf, 1.10, 1.11, 1.00, 1.02], left: 3, min_body: 0.4, max_wick: 0.45 }];
    const judged = { ok: true, key: `${sym}|15|7`, at: Date.now(), t: open, tf, symbol: sym, dir: 'SKIP', near: true, watch };
    p.bot.S.judging = true; p.bot.S.judge = judged;          // (the after-the-close check is held back: only the early one is looked at)
    const sig = signal({ id: `c7-15-${open}`, symbol: sym, name: 'NZD/CHF (OTC)', tf, target_t: end, expire_t: end + tf, chart: true });
    let asked = 0;
    p.state.judge = (m) => { asked++; assert.strictEqual(m.candles.at(-1)[0], open, 'the running candle goes with the question'); return { ok: true, judged: { supported: true, dir: 'CALL', signal: { ...sig }, watch: [] } }; };
    const step = async (before, price) => { book.tick(sym, end - before, price); await p.bot.earlyEntry(); };
    await step(6, 1.13); assert.deepStrictEqual([asked, p.log.buy], [0, 0], 'too early even to ask');
    await step(2.5, 1.05); assert.strictEqual(asked, 0, 'the candle does not meet the rule');
    await step(2.4, 1.13); assert.deepStrictEqual([asked, p.log.buy], [1, 0], 'asked, not yet pressed: ' + p.bot.S.status.text);
    await step(1.0, 1.13); assert.deepStrictEqual([asked, p.log.buy], [1, 1], 'pressed before the close: ' + p.bot.S.status.text);
    assert.strictEqual(p.page.timeNow(), 15, 'one whole candle long');
    assert(/before the signal candle closed/.test(JSON.stringify(p.bot.S.decisions.at(-1))), JSON.stringify(p.bot.S.decisions.at(-1)));
    await step(0.5, 1.14); await p.bot.handleSignal({ ...sig }); assert.strictEqual(p.log.buy, 1, 'the same candle is not traded again when it has closed');

    // the candle turns while the server is being asked: no trade
    const q = await start({ cfg: { account: 'demo', demo: { mode: 'auto', proof: 'off', maxLate: 8, earlyEntry: true, earlySec: 1 } }, pageOpts: { chartLabels: ['15s'] } });
    await q.bot.setEnabled(true);
    const b2 = q.w.TZB_BOOK;
    b2.history(sym, tf, [[open - tf, 1.10, 1.02, 1.11, 1.00, 20, open - 1]], [[open + 0.01, 1.02], [open + 0.02, 1.05]]);
    q.bot.S.judging = true; q.bot.S.judge = judged;
    q.state.judge = () => { b2.tick(sym, end - 0.8, 1.01); return { ok: true, judged: { supported: true, dir: 'CALL', signal: { ...sig }, watch: [] } }; };
    b2.tick(sym, end - 1.0, 1.13); await q.bot.earlyEntry();
    assert.strictEqual(q.log.buy, 0, q.bot.S.status.text); assert(/turned before it closed/.test(q.bot.S.status.text), q.bot.S.status.text); assert.strictEqual(q.bot.S.killed, null);

    // switched off: nothing is asked before the close
    const r = await start({ cfg: { account: 'demo', demo: { mode: 'auto', proof: 'off' } }, pageOpts: { chartLabels: ['15s'] } });
    await r.bot.setEnabled(true); r.bot.S.judging = true; r.bot.S.judge = judged; r.w.TZB_BOOK.tick(sym, open + 0.5, 1.02); r.w.TZB_BOOK.tick(sym, end - 1, 1.13);
    let n = 0; r.state.judge = () => { n++; return { ok: true }; }; await r.bot.earlyEntry(); assert.strictEqual(n, 0);
  }

  // ---- 18. Quotex asks "Do you confirm this trade?": Yes for the bot's own trade, No for one that differs
  for (const wrong of [false, true]) {
    const p = await rig({ stake: 100 });
    p.w.__confirmMs = 3000;          // (the box is answered and watched for first: 80 ms is not always enough for that)
    const answers = [];
    const ask = (side) => {
      const box = p.d.createElement('div'); box.id = 'ask'; box.setAttribute('data-r', '500,150,300,400');
      const stake = wrong ? 500 : parseFloat(p.d.getElementById('stake').value), time = p.d.getElementById('time').value;
      box.innerHTML = `<h3>Trade</h3><div><span>Asset:</span><span>${p.d.getElementById('pname').textContent}</span></div><div><span>Type:</span><span>${side}</span></div><div><span>Investment:</span><span>${stake.toFixed(2)} ₹</span></div>`
        + `<div><span>Your payout:</span><span>189.00 ₹</span></div><div><span>Open Price:</span><span>0.49306</span></div><div><span>Time:</span><span>${time}</span></div><p>Do you confirm this trade?</p><button class="y"><i></i><span>Yes, proceed</span></button><button class="n"><span>No, go back</span></button>`;
      p.d.body.appendChild(box);
      box.querySelector('.y').addEventListener('click', () => { answers.push('yes'); box.remove(); });
      box.querySelector('.n').addEventListener('click', () => { answers.push('no'); box.remove(); });
    };
    p.d.getElementById('buy').addEventListener('click', () => ask('Buy'));
    await p.bot.handleSignal(signal({ id: 1801 }));
    for (let i = 0; i < 40 && !answers.length; i++) await sleep(10);
    assert.deepStrictEqual(answers, [wrong ? 'no' : 'yes'], p.bot.S.status.text);
    if (wrong) { assert.strictEqual(p.bot.S.ledger.length, 0); assert(/different trade \(stake 500\)/.test(p.bot.S.status.text), p.bot.S.status.text); await sleep(150); assert.strictEqual(p.bot.S.killed, null); }
    else { await p.confirm(1); assert.strictEqual(p.bot.S.ledger.length, 1); }
  }

  // ---- clock mode: the box is left in clock mode and set to the time the candle closes; Quotex's confirm box may say that time back
  {
    const c = await start({ pageOpts: { clockTime: true } });
    const close = (Math.floor(NOW() / 60) + 1) * 60, off = -new Date().getTimezoneOffset();
    const hhmm = (t) => { const m = (((Math.floor(t / 60) + off) % 1440) + 1440) % 1440; return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };
    const t = c.d.getElementById('time'); t.value = hhmm(close + 60); let switched = 0; c.d.getElementById('swt').addEventListener('click', () => switched++);
    await c.bot.setEnabled(true); await c.bot.handleSignal(signal({ id: 901, target_t: close - 60, expire_t: close }));
    const late = NOW() - (close - 60) > 8;                                      // (the entry is refused as too late when the test runs late in a minute)
    if (!late) {
      assert.strictEqual(t.value, hhmm(close), JSON.stringify(c.bot.S.status)); assert.strictEqual(switched, 0, 'clock mode is kept');
      assert.strictEqual(c.log.buy, 1); assert.strictEqual(c.bot.S.ledger[0].expireAt, close, 'it ends with the candle');
    }
    const d = await start({ pageOpts: { clockTime: true } });                   // the same with an entry that is on time whatever the second is
    const at = NOW(), end = (Math.floor(at / 60) + 2) * 60; d.d.getElementById('time').value = hhmm(end + 60);
    const said = [];                                                             // Quotex asks to confirm, naming the clock time
    d.d.getElementById('buy').addEventListener('click', () => {
      const box = d.d.createElement('div'); box.setAttribute('data-r', '500,150,300,400');
      box.innerHTML = `<div><span>Asset:</span><span>${d.d.getElementById('pname').textContent}</span></div><div><span>Type:</span><span>Buy</span></div><div><span>Investment:</span><span>${parseFloat(d.d.getElementById('stake').value).toFixed(2)} $</span></div>`
        + `<div><span>Time:</span><span>${d.d.getElementById('time').value}</span></div><button class="y">Yes, proceed</button><button class="n">No, go back</button>`;
      d.d.body.appendChild(box);
      box.querySelector('.y').addEventListener('click', () => { said.push('yes'); box.remove(); }); box.querySelector('.n').addEventListener('click', () => { said.push('no'); box.remove(); });
    });
    await d.bot.setEnabled(true); await d.bot.handleSignal(signal({ id: 902, target_t: at - 1, expire_t: end, tf: 60 }));
    assert.strictEqual(d.log.buy, 1, JSON.stringify(d.bot.S.status)); assert.strictEqual(d.d.getElementById('time').value, hhmm(end)); assert.strictEqual(d.bot.S.ledger[0].expireAt, end);
    for (let i = 0; i < 40 && !said.length; i++) await sleep(10);
    assert.deepStrictEqual(said, ['yes'], d.bot.S.status.text);
    const e = await start({ pageOpts: { clockTime: true } });                   // "Test the buttons" keeps clock mode too: it ends on a full minute
    e.d.getElementById('time').value = hhmm(NOW() + 120); e.w.confirm = () => true;
    assert.strictEqual(await e.bot.testTap('CALL'), true, e.bot.S.status.text); assert.strictEqual(e.log.buy, 1);
    assert.strictEqual(e.bot.S.ledger[0].expireAt % 60, 0); assert(e.bot.S.ledger[0].expireAt - NOW() >= 29 && /^\d\d:\d\d$/.test(e.d.getElementById('time').value));
  }

  // ---- 14. the admin switches "Bot" off for the account while it runs: it stops, the window goes, nothing is pressed; on again, it comes back stopped
  {
    const p = await start({ cfg: { account: 'demo', demo: { mode: 'auto', proof: 'off', maxLate: 8, autoSwitch: true, switchAfter: 1 } }, pageOpts: { chartLabels: ['1m'], openTabs: ['USD/DZD (OTC)', 'NZD/CHF (OTC)'] } });
    p.d.getElementById('wide').remove();
    await p.bot.setEnabled(true);
    const host = () => p.d.getElementById('tzb-host');
    p.state.access = { known: false, locked: '' }; await p.bot.checkAccess();
    assert(p.bot.S.cfg.enabled && host().style.display !== 'none', 'a server that does not answer changes nothing');
    p.state.access = { known: true, locked: 'off' }; await p.bot.checkAccess();
    assert.deepStrictEqual([p.bot.S.cfg.enabled, host().style.display, p.mem.botLock], [false, 'none', 'off']);
    const pair = p.page.pair().name;
    await p.bot.setEnabled(true); await p.bot.handleSignal(signal({ id: 1401 })); await p.bot.testTap('CALL'); await p.bot.scanPairs(); await p.bot.tidyTabs(); await sleep(100);
    assert.deepStrictEqual([p.bot.S.cfg.enabled, p.log.buy + p.log.sell, p.page.pair().name, p.page.tabs().length, host().style.display], [false, 0, pair, 2, 'none'], p.bot.S.status.text);
    p.state.access = { known: true, locked: 'signin' }; await p.bot.checkAccess();
    assert(host().style.display !== 'none' && /Sign in again/.test(host().shadowRoot.getElementById('c').textContent), 'a refused token says so');
    assert.strictEqual(host().shadowRoot.getElementById('tabs').style.display, 'none');
    p.state.access = { known: true, locked: '', live: true }; await p.bot.checkAccess();
    assert(host().style.display !== 'none' && !p.bot.S.cfg.enabled, 'back, and stopped');
    assert(/Start/.test(host().shadowRoot.getElementById('c').textContent));
  }

  // ---- 16. real money is the admin's switch: off, the choice is locked and a bot set to real money goes back to demo; on, it can be chosen and still has to be armed
  {
    const p = await start({ cfg: { account: 'live', live: { mode: 'auto', proof: 'off' } }, pageOpts: { path: '/en/trade', label: 'LIVE ACCOUNT' } });
    p.w.confirm = () => true; p.w.prompt = () => 'LIVE';
    const panel = (tab) => { p.bot.S.ui.tab = tab; p.bot.render(true); return p.d.getElementById('tzb-host').shadowRoot.getElementById('c'); };
    const choice = () => panel('set').querySelector('[data-acct] [data-v="live"]');
    assert(p.bot.S.liveOk && !choice().disabled && p.bot.S.cfg.account === 'live');
    p.state.access = { known: false, locked: '' }; await p.bot.checkAccess();
    assert.strictEqual(p.bot.S.cfg.account, 'live', 'no answer changes nothing');
    await p.bot.setEnabled(true);
    p.state.access = { known: true, locked: '', live: false }; await p.bot.checkAccess();
    assert.deepStrictEqual([p.bot.S.cfg.account, p.bot.S.cfg.enabled, p.bot.S.armedUntil, p.mem.botLive], ['demo', false, 0, false], p.bot.S.status.text);
    assert(choice().disabled && choice().querySelector('.lk') && /Real money is locked/.test(panel('set').textContent));
    choice().click(); await sleep(30); await p.bot.chooseAccount('live');
    assert.strictEqual(p.bot.S.cfg.account, 'demo'); assert(/locked for your account/.test(p.bot.S.status.text), p.bot.S.status.text);
    p.bot.S.cfg.account = 'live'; await p.bot.setEnabled(true);                 // (set from outside the panel)
    assert.strictEqual(p.bot.S.cfg.enabled, false);
    await p.bot.checkAccess(); assert.strictEqual(p.bot.S.cfg.account, 'demo');
    p.state.access = { known: true, locked: '', live: true }; await p.bot.checkAccess();
    assert(!choice().disabled && p.bot.S.cfg.account === 'demo', 'unlocked, and not switched over by itself');
    choice().click(); await sleep(40);
    assert.deepStrictEqual([p.bot.S.cfg.account, p.bot.S.cfg.enabled, p.bot.S.armedUntil], ['live', false, 0]);
    assert.strictEqual(p.log.buy + p.log.sell, 0);
  }

  // ---- 17. a real-account page that shows no account label: once the page's connection has said "real", the bot knows it and can be armed
  {
    const p = await start({ cfg: { account: 'live', live: { mode: 'auto', proof: 'off' } }, pageOpts: { path: '/en/trade', label: 'Balance' } });
    p.w.confirm = () => true; p.w.prompt = () => 'LIVE';
    const text = () => { p.bot.S.ui.tab = 'bot'; p.bot.render(true); return p.d.getElementById('tzb-host').shadowRoot.getElementById('c').textContent; };
    assert(/Cannot tell which account/.test(text()) && /press F5/.test(text()), text());
    p.bot.onHook({ kind: 'account', n: 'authorization', d: { isDemo: 0 } }); await sleep(20);
    assert(/Arm real-money trading/.test(text()) && !/Cannot tell which account/.test(text()), text());
    assert.strictEqual(p.page.account().account, null, '(the fixture\'s own adapter has no connection)');
    p.bot.onHook({ kind: 'account', n: 'account/change', d: { isDemo: 1 } }); await sleep(20);
    assert(/Cannot tell which account/.test(text()) && /says demo/.test(text()), text());
    assert.strictEqual(p.log.buy + p.log.sell, 0);
  }

  // ---- 18. a signal on a pair that cannot be traded is told once, and goes by itself
  {
    const p = await start({ cfg: { account: 'demo', demo: { mode: 'auto', proof: 'off', minPayout: 70 } } }); await p.bot.setEnabled(true);
    const low = (id) => signal({ id, symbol: 'NZDUSD_otc', name: 'NZD/USD (OTC)', payout: 58, target_t: NOW() - 1 - (id - 1800) / 100 });
    const card = () => { p.bot.render(true); return p.w.document.getElementById('tzb-host').shadowRoot.getElementById('c').textContent; };
    await p.bot.handleSignal(low(1801));
    assert(/SKIPPED/.test(card()) && /NZD\/USD/.test(card()), card());
    p.bot.S.current.at -= 30; p.bot.S.status.at -= 30; p.bot.tick();
    assert(!/SKIPPED|NZD\/USD/.test(card()), 'gone by itself: ' + card());
    const logged = p.bot.S.decisions.length;
    await p.bot.handleSignal(low(1802));
    assert(!/SKIPPED|NZD\/USD/.test(card()), 'not told again: ' + card());
    assert.strictEqual(p.bot.S.decisions.length, logged + 1, 'the log still has it');
    assert.strictEqual(p.log.buy + p.log.sell, 0);
  }

  // ---- 19. the face on the card: each thing the bot does has its own eyes
  {
    const p = await start({ cfg: { account: 'demo', demo: { mode: 'auto', proof: 'off' } } });
    const mood = () => p.bot.moodNow();
    assert.strictEqual(mood(), 'sleep', 'stopped'); await p.bot.setEnabled(true); assert.strictEqual(mood(), 'scan');
    const trade = { account: 'demo', status: 'open', side: 'CALL', stake: 1, ts: NOW(), expireAt: NOW() + 40 };
    p.bot.S.ledger.push(trade); assert.strictEqual(mood(), 'watch');
    trade.step = 2; assert.strictEqual(mood(), 'fight'); trade.expireAt = NOW() + 5; assert.strictEqual(mood(), 'tense');
    Object.assign(trade, { status: 'loss', net: -1 }); p.bot.S.result = { ...trade, until: Date.now() + 12000 }; assert.strictEqual(mood(), 'sad');
    trade.status = p.bot.S.result.status = 'win'; assert.strictEqual(mood(), 'happy');
    p.bot.S.ledger.push({ ...trade }, { ...trade }); assert.strictEqual(mood(), 'party', 'three wins in a row');
    p.bot.render(true);
    const canvas = p.w.document.getElementById('tzb-host').shadowRoot.querySelector('[data-face] canvas.face');
    assert(canvas && canvas.dataset.mood === 'party', 'the face is on the card');
    p.bot.render(true); assert.strictEqual(p.w.document.getElementById('tzb-host').shadowRoot.querySelector('[data-face] canvas.face'), canvas, 'the same canvas goes back into the redrawn card');
  }

  assert.deepStrictEqual(leaked(), [], 'a variable used without being declared (this crashes in Chrome)');
  console.log('flow tests passed');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
