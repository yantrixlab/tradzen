// Tradzen Bot - background worker. It does the things a page script cannot: talk to your Tradzen server (signals, trading guard, money-management advice), and keep the
// switches that must not survive a browser restart (live arming, the kill switch) in session storage, which Chrome wipes when the browser closes.
const DEFAULT_BACKEND = 'http://127.0.0.1:8787';
importScripts('alerts.js', 'feed.js', 'sync.js');  // on-page alerts and sounds; prices, chart history, your orders and balance; your settings, saved to your account
const SIGNAL_MAX_AGE = 120;                       // seconds: older signals are never handed to the page
let skew = 0, skewKnown = false, lastStatusCheck = 0, lastOk = null, lastErr = '';

const session = {
  get: (k) => chrome.storage.session.get(k),
  set: (o) => chrome.storage.session.set(o),
};

async function conn() {
  const c = await chrome.storage.local.get(['backendUrl', 'token']);
  return { url: (c.backendUrl || DEFAULT_BACKEND).replace(/\/$/, ''), token: c.token || '' };
}

async function api(path, c, opt = {}) {
  const headers = { 'X-Requested-With': 'qxs-bot' };
  if (c.token) headers.Authorization = 'Bearer ' + c.token;
  const ctl = new AbortController(), limit = opt.timeout || 6000, timer = setTimeout(() => ctl.abort(), limit), t0 = Date.now();
  try {
    if (opt.body !== undefined) headers['Content-Type'] = 'application/json';
    const r = await fetch(c.url + path, { headers, signal: ctl.signal, cache: 'no-store', ...(opt.body !== undefined ? { method: 'POST', body: JSON.stringify(opt.body) } : {}) });
    if (!r.ok) throw new Error(r.status === 401 ? 'HTTP 401: the access token is missing, wrong or revoked' : r.status === 403 ? 'HTTP 403: this token may not read signals' : 'HTTP ' + r.status);
    const d = r.headers.get('Date');
    if (d && !opt.held) {                          // (a held long poll says nothing about the clock: its round trip is the wait) the server's clock against this computer's, at the middle of the round trip (1 s resolution is enough for a 6-8 s entry window)
      const s = Date.parse(d) / 1000 - (t0 + Date.now()) / 2000;
      skew = skewKnown ? skew * 0.7 + s * 0.3 : s; skewKnown = true;
    }
    return await r.json();
  } catch (e) {
    throw new Error(ctl.signal.aborted ? 'timeout after ' + Math.round(limit / 1000) + ' s' : String((e && e.message) || e));
  } finally { clearTimeout(timer); }
}

/** Tell the server what the bot did (the Bot page in the Tradzen admin). Best effort: a failure just means the next report carries the same rows again. */
async function report(m) {
  const c = await conn(), headers = { 'Content-Type': 'application/json', 'X-Requested-With': 'qxs-bot' };
  if (c.token) headers.Authorization = 'Bearer ' + c.token;
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 8000);
  try {
    const r = await fetch(c.url + '/api/bot/report', { method: 'POST', headers, signal: ctl.signal, cache: 'no-store', body: JSON.stringify({ trades: m.trades || [], decisions: m.decisions || [], status: m.status || null }) });
    return { ok: r.ok, err: r.ok ? '' : 'HTTP ' + r.status };
  } catch (e) { return { ok: false, err: ctl.signal.aborted ? 'timeout' : String((e && e.message) || e) }; } finally { clearTimeout(timer); }
}

/** Everything the bot needs besides the signals, from ONE route its access token may call (a token reaches no other private page): the strategies made available to the bot for this
 *  user, the timeframe of the chart open on their Quotex tab, the Trading guard's state and the stake Money management advises. */
async function setup(account, c, page) {
  const tz = -new Date().getTimezoneOffset();
  const on = page && /^[A-Za-z0-9_]{3,24}$/.test(page.symbol || '') && Number.isFinite(+page.tf) && +page.tf > 0 ? '&symbol=' + page.symbol + '&tf=' + Math.round(+page.tf) : '';      // the pair and timeframe the panel reads off the page
  return api('/api/bot/setup?account=' + (account === 'live' ? 'live' : 'demo') + '&tz=' + tz + on, c);
}
async function strategies(m) {
  try {
    const j = await setup(m && m.account, await conn(), m);
    return { ok: true, feed: feedStatus(), now: j.now, activity: j.activity || {}, probe: j.probe || {}, hist: j.hist || null, histSeen: j.hist_seen || null, chart: j.chart && j.chart.tf ? { tf: j.chart.tf, symbol: j.chart.symbol, age: j.chart.age } : null, list: (j.strategies || []).map((s) => ({ id: String(s.id), name: String(s.name || s.id).slice(0, 80), status: String(s.status || ''), own: !!s.own })) };
  } catch (e) { return { ok: false, list: [], err: String((e && e.message) || e) }; }
}

/** The zone preview over the chart: the zones and signal candles on the candles this tab's chart holds (book.js). */
async function chartData(m) {
  if (!/^[A-Za-z0-9_]{3,24}$/.test(String(m.symbol || '')) || !(+m.tf > 0)) return { ok: false, why: 'the pair or the chart timeframe is unknown' };
  try {
    return await api('/api/bot/chart', await conn(), { timeout: 8000, body: { symbol: m.symbol, tf: Math.round(+m.tf), candles: Array.isArray(m.candles) ? m.candles.slice(-1000) : [], ...(Number.isInteger(m.strategy) ? { strategy: m.strategy, ...(m.look ? { look: true } : {}) } : {}) } });
  } catch (e) {
    const err = String((e && e.message) || e);
    return { ok: false, err: err === 'HTTP 404' || err === 'HTTP 405' ? 'your Tradzen server does not have the preview yet - deploy the latest version' : err };
  }
}

/** May this account use the bot at all (the admin's "Bot" switch), and with real money ("Bot: real-money trading")? The server's word, from /api/me. locked: '' = yes, 'off' = switched off for this account,
 *  'signin' = the access token is not accepted. known: false = no answer, so whatever was known stays. */
async function access() {
  try {
    const j = await api('/api/me', await conn(), { timeout: 5000 });
    const f = (j && j.features) || {};
    return { known: true, locked: f['menu.bot'] === false ? 'off' : '', live: f['cap.bot.real_money'] === true };         // (real money only on the server's clear yes)
  } catch (e) {
    return /HTTP 401/.test(String((e && e.message) || e)) ? { known: true, locked: 'signin', live: false } : { known: false, locked: '' };
  }
}

async function poll(m) {
  const st = await session.get(['armedUntil', 'killed']);
  const out = { ok: lastOk, err: lastErr, skew, armedUntil: st.armedUntil || 0, killed: st.killed || null, events: [], seq: m.after, ctx: null, feedAge: undefined };
  const now = Date.now();
  if (!m.enabled && now - lastStatusCheck < 15000) return out;           // stopped: just check that the server answers now and then
  lastStatusCheck = now;
  const c = await conn();
  try {
    // while the bot runs the server holds this request until a new signal exists (up to 15 s): the signal reaches the bot the moment it is made, not at the next poll
    const hold = !!m.enabled && m.after != null && !!m.hold;
    const j = await api('/api/bot/signals' + (m.after != null ? '?after=' + encodeURIComponent(m.after) + (hold ? '&wait=15' : '') : ''), c, hold ? { timeout: 22000, held: true } : {});
    if (hold && typeof j.now === 'number') { const s1 = j.now - Date.now() / 1000; skew = skewKnown ? skew * 0.7 + s1 * 0.3 : s1; skewKnown = true; }      // the server's own time at the moment it answered
    lastOk = true; lastErr = ''; out.ok = true; out.err = ''; out.skew = skew;
    if (typeof j.seq === 'number') out.seq = j.seq;
    out.feedAge = typeof j.feed_age === 'number' ? j.feed_age : null;
    if (!m.enabled) return out;
    const tsNow = Date.now() / 1000 + skew;
    out.events = (j.events || []).filter((e) => e && e.kind === 'signal' && tsNow - (e.t || 0) < SIGNAL_MAX_AGE);
    if (out.events.length) {
      const ctx = { guard: null, advice: null, chart: null };
      try {
        const j = await setup(m.account, c, m);
        if (m.wantGuard && j.guard) ctx.guard = { state: j.guard.state, headline: j.guard.headline };
        if (m.wantAdvice && j.advice) ctx.advice = { stake: j.advice.stake, status: j.advice.status, headline: j.advice.headline };
        if (j.chart && j.chart.tf) ctx.chart = { tf: j.chart.tf, symbol: j.chart.symbol, age: j.chart.age };
      } catch (_) { /* no context: the bot then treats guard / advice / chart as unknown, which it handles */ }
      out.ctx = ctx;
    }
  } catch (e) { lastOk = false; lastErr = e.message; out.ok = false; out.err = e.message; }
  return out;
}

/** The Kokoro voice runs in an offscreen document of the extension (tts.html), opened when it is first needed. cmd: 'say' | 'load' | 'status', or 'close' to free its memory. */
async function tts(m) {
  try {
    if (m.cmd === 'close') { if (await offscreenOpen()) await chrome.offscreen.closeDocument(); return { ok: true }; }
    await ensureOffscreen();
    return (await chrome.runtime.sendMessage({ to: 'tts', cmd: m.cmd, text: m.text, voice: m.voice })) || { ok: false, state: 'error', err: 'the voice did not answer' };
  } catch (e) { return { ok: false, state: 'error', err: String((e && e.message) || e) }; }
}

chrome.runtime.onMessage.addListener((m, sender, reply) => {
  if (m && m.__qxsOpenPanel) {              // "Join the session" on an alert: the live board beside this tab (called at once, while it still counts as your click)
    if (sender && sender.tab) Promise.resolve().then(() => chrome.sidePanel.open({ tabId: sender.tab.id })).catch(() => {});
    return false;
  }
  if (m && m.__qxsTest) { alertTest(m.tabId).catch(() => {}); return false; }
  (async () => {
    switch (m && m.t) {
      case 'feed':                                        // a batch from the page tap: sent on in the background
        if (sender && sender.tab) feedIn(m.items, sender.tab.id, !!m.sniffer).then(() => feedBadge(sender.tab.id)).catch(() => {});
        return reply({ ok: true });
      case 'feed-get': await feedLoad(); return reply(feedStatus());
      case 'feed-set': await chrome.storage.local.set({ ownFeed: !!m.on }); feedSt.on = !!m.on; return reply(feedStatus());
      case 'poll': return reply(await poll(m));
      case 'report': return reply(await report(m));
      case 'sync': await syncNow(); return reply({ ok: true });
      case 'strategies': return reply(await strategies(m));
      case 'chart': return reply(await chartData(m));
      case 'access': return reply(await access());
      case 'tts': return reply(await tts(m));
      case 'kill': await session.set({ killed: String(m.why || 'stopped').slice(0, 300), armedUntil: 0 }); return reply({ ok: true });
      case 'resume': await chrome.storage.session.remove('killed'); return reply({ ok: true });
      case 'arm': { const until = Math.floor(Date.now() / 1000) + Math.round(Math.min(480, Math.max(5, +m.minutes || 120)) * 60); await session.set({ armedUntil: until }); return reply({ ok: true, armedUntil: until }); }
      case 'disarm': await session.set({ armedUntil: 0 }); return reply({ ok: true });
      case 'conn-get': return reply({ ...(await conn()), ok: lastOk, err: lastErr });
      case 'conn-set': await chrome.storage.local.set({ backendUrl: String(m.url || '').trim().replace(/\/$/, ''), token: String(m.token || '').trim() }); lastStatusCheck = 0; return reply({ ok: true });
      case 'conn-test': {
        try { const c = await conn(), j = await api('/api/events', c); lastOk = true; lastErr = ''; return reply({ ok: true, seq: j.seq }); } catch (e) { lastOk = false; lastErr = e.message; return reply({ ok: false, err: e.message }); }
      }
      default: return reply(null);
    }
  })().catch((e) => reply({ ok: false, err: String((e && e.message) || e) }));
  return true;
});

/** The number on the toolbar icon: how many pairs are streaming prices on that tab. */
let badge = '';
function feedBadge(tabId) {
  const n = String(feedStatus().seen.length || '');
  if (tabId + ':' + n === badge || !chrome.action.setBadgeText) return;
  badge = tabId + ':' + n;
  chrome.action.setBadgeBackgroundColor({ color: '#16a34a', tabId });
  chrome.action.setBadgeText({ text: n, tabId });
}

// a new browser session always starts on the demo account, stopped, with live locked (the arming itself lives in session storage and is already gone)
chrome.runtime.onStartup.addListener(async () => {
  const { cfg } = await chrome.storage.local.get('cfg');
  if (cfg) await chrome.storage.local.set({ cfg: { ...cfg, account: 'demo', enabled: false } });
  await syncNow();
});
