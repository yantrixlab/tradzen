// Tradzen Bot - the bot's OWN market-data feed (background side). The page tap (feed-hook.js) sees the live prices and the chart history Quotex sends to the tab; this file
// offers them to your Tradzen server. It also sends your own orders and balance, and brings back the alerts (alerts.js). It follows the server's rules and never goes round them:
//   - live prices: the SERVER decides which pairs it wants (one account holds each pair - a lease); this browser says which pairs it sees ("presence") and sends only those ticks;
//   - chart history: offered to the shared candle store, which only ever ADDS candles it does not have, and which the admin can pause for an account;
//   - the Quotex account number never leaves the browser: only a SHA-256 of it, so the server can tell the tab is on the Quotex account linked to your Tradzen account;
//     your orders and balance wait here until that account is known;
//   - if your token is the admin's price feed (chosen when signing in), every price, the candle history, the payouts and the trader sentiment are sent in full.
// Loaded by background.js (importScripts). Needs: chrome.storage, chrome.tabs, fetch, crypto.subtle.
const FEED_ACCT_SALT = 'tradzen-qx-v1:';                 // the same salt as the Sniffer: both turn the account number into the same hash
const FEED_SEEN_MS = 15000, FEED_PRESENCE_MS = 5000, FEED_SEND_MS = 20000, FEED_TICKS_MAX = 600, FEED_TICK_EVERY = 1000;
const FEED_HOLD_MAX = 300, FEED_HOLD_MS = 10 * 60 * 1000, FEED_POLL_EVERY = 1500, FEED_FULL_TICKS_MAX = 5000;
const FEED_HIST_MAX = 40, FEED_HIST_MS = 10 * 60 * 1000, FEED_HIST_PER_REQUEST = 4, FEED_SENT_MS = 60 * 60 * 1000, FEED_SENT_MAX = 200, FEED_QUEUE_MAX = 30;

const feedSt = {
  on: true,                                              // the user's switch (storage.local ownFeed; default on)
  sniffer: 0,                                            // when a batch last said the Sniffer is on the page
  feeder: null,                                          // the server said this token is the admin's price feed
  needsLink: null,                                       // null = not known yet; the server answers `qx` only when it ties accounts
  qx: null,                                              // last link state the server gave ({state, hint})
  user: null, tabHint: null,                             // the Tradzen user this token belongs to, and the last digits of the Quotex account this tab is on
  contrib: null, contribRetryAt: 0,                      // shared candles: state on | wait | paused | busy | off
  live: null, liveRetryAt: 0, liveSend: new Set(), liveSendAt: 0, liveHold: [],          // live prices: the same
  lastOk: null, lastErr: '', lastAt: 0, requests: 0, ticksSent: 0, rowsSent: 0, rowsNew: 0, histItems: 0,
  sendTrades: true,                                      // your own orders and balance (storage.local sendTrades; default on)
  want: [], rowsDup: 0, applied: 0, seq: null, skew: null, pollAt: 0, pageAt: 0, pageTab: null, instruments: 0, url: '',
};
const feedAcct = new Map();                              // tabId -> { h, hint }
const feedHist = new Map();                              // tabId -> [{ item, key, at }]
const feedSent = new Map();                              // histKey -> when the server answered for it
const feedSeen = new Map();                              // pair -> when a tick for it was last seen
const feedPriv = new Map();                              // tabId -> [{ item, at }]: your orders and balance, waiting for the account number
let feedExtra = [];                                      // payouts, sentiment, socket events: only the price feed sends them
let feedTicks = [], feedLastPresence = 0, feedLastTicks = 0, feedSel = new Map(), feedChain = Promise.resolve(), feedQueued = 0, feedLoaded = false, feedWantSent = '';
let feedTimer = null;

const feedHistKey = (i) => { const r = i.rows; return `${i.asset}|${r[0] && r[0][0]}|${r[r.length - 1] && r[r.length - 1][0]}|${r.length}`; };
const feedContribOff = () => feedSt.contrib === 'off' || feedSt.contrib === 'paused';
const feedLiveOff = () => feedSt.live === 'off' || feedSt.live === 'paused' || feedSt.live === 'wait';
const feedLiveWanted = (sym) => feedSt.liveSend.has(sym) && Date.now() - feedSt.liveSendAt < FEED_SEND_MS && !feedLiveOff() && Date.now() >= feedSt.liveRetryAt;

async function feedSha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function feedLoad() {
  if (feedLoaded) return;
  feedLoaded = true;
  const l = await chrome.storage.local.get(['ownFeed', 'sendTrades']);
  feedSt.on = l.ownFeed !== false;
  feedSt.sendTrades = l.sendTrades !== false;
  const s = await chrome.storage.session.get(['tzfSent', 'tzfAcct', 'tzfLink', 'tzfSeq', 'tzfFeeder']);
  if (typeof s.tzfSeq === 'number') feedSt.seq = s.tzfSeq;                  // the worker was restarted: what the server said last time still holds
  if (typeof s.tzfFeeder === 'boolean') feedSt.feeder = s.tzfFeeder;
  for (const [k, v] of Object.entries(s.tzfSent || {})) feedSent.set(k, v);
  for (const [k, v] of Object.entries(s.tzfAcct || {})) feedAcct.set(Number(k), v);
  if (typeof s.tzfLink === 'boolean') feedSt.needsLink = s.tzfLink;
}
function feedSave() {
  try {
    const queued = [...feedHist.values()].reduce((a, x) => a + x.length, 0);
    chrome.storage.session.set({
      tzfSent: Object.fromEntries(feedSent), tzfAcct: Object.fromEntries(feedAcct), tzfLink: feedSt.needsLink, tzfSeq: feedSt.seq, tzfFeeder: feedSt.feeder,
      tzfStatus: feedStatus(),
      // what the popup's Overview shows
      backend: { ok: feedSt.lastOk, err: feedSt.lastErr, url: feedSt.url, at: feedSt.lastAt }, qx: feedSt.qx, who: feedSt.who || null, feeder: feedSt.feeder === true,
      contrib: { state: feedSt.contrib, retryAt: feedSt.contribRetryAt, want: feedSt.want, totals: { new: feedSt.rowsNew, dup: feedSt.rowsDup }, queued },
      feed: { state: feedSt.live, retryAt: feedSt.liveRetryAt, hold: feedSt.liveHold, totals: { applied: feedSt.applied } },
    });
  } catch (_) { /* ignore */ }
}

/** What the panel's Diagnostics and the popup show about this feed. */
function feedStatus() {
  const q = [...feedHist.values()].reduce((a, x) => a + x.length, 0);
  return {
    on: feedSt.on, mode: !feedSt.on ? 'off' : feedSt.feeder === true ? 'feeder' : 'own', sniffer: Date.now() - feedSt.sniffer < 20000,
    ok: feedSt.lastOk, err: feedSt.lastErr, at: feedSt.lastAt, requests: feedSt.requests, link: feedSt.qx ? feedSt.qx.state : null, linkHint: feedSt.qx ? feedSt.qx.hint : null, user: feedSt.user, tabHint: feedSt.tabHint,
    contrib: feedSt.contrib, live: feedSt.live, hold: feedSt.liveHold, queued: q, ticks: feedSt.ticksSent, rows: feedSt.rowsSent, rowsNew: feedSt.rowsNew, items: feedSt.histItems,
    seen: [...feedSeen].filter(([, t]) => Date.now() - t < FEED_SEEN_MS).map(([s]) => s).slice(0, 12),
    sendTrades: feedSt.sendTrades, instruments: feedSt.instruments, pageAt: feedSt.pageAt, pageTab: feedSt.pageTab, held: [...feedPriv.values()].reduce((a, x) => a + x.length, 0),
  };
}

// ------------------------------------------------------------------ taking a batch from the page
/** One batch from the page tap: keep what the server can use, send it when something is due. */
async function feedIn(items, tabId, sniffer) {
  await feedLoad();
  if (sniffer) feedSt.sniffer = Date.now();
  if (!Array.isArray(items)) return;
  const now = Date.now(), full = feedSt.feeder === true;
  feedSt.pageAt = now; feedSt.pageTab = tabId;
  let urgent = false;
  for (const i of items) {
    if (!i || typeof i !== 'object') continue;
    if (i.k === 'o' || i.k === 'b') {
      if (!feedSt.sendTrades) continue;
      const q = feedPriv.get(tabId) || [];
      q.push({ item: i, at: now }); feedPriv.set(tabId, q.slice(-FEED_HOLD_MAX));
      if (feedPrivReady(tabId)) urgent = true;
    } else if (i.k === 'a') {
      if (i.u == null) feedAcct.delete(tabId);
      else feedAcct.set(tabId, { h: await feedSha256(FEED_ACCT_SALT + String(i.u)), hint: String(i.u).slice(-3) });
      urgent = true;
    } else if (i.k === 'ev' && i.e === 'hook-start') {
      feedAcct.delete(tabId); feedHist.delete(tabId); feedSel.delete(tabId); feedPriv.delete(tabId); feedWantSent = ''; urgent = true;         // a new page load: forget this tab's account until it is seen again
    } else if (i.k === 'i' || i.k === 's' || i.k === 'ev') {
      if (i.k === 'i' && Array.isArray(i.list)) feedSt.instruments = i.list.length;
      if (feedSt.feeder !== false && feedSt.on) { feedExtra.push(i); if (feedExtra.length > 200) feedExtra.shift(); }           // kept until the server has said who this is
    } else if (!feedSt.on) continue;                                                              // your switch: no market data at all
    else if (i.k === 't' && Array.isArray(i.d)) {
      for (const r of i.d) {
        if (!Array.isArray(r) || typeof r[0] !== 'string') continue;
        feedSeen.set(r[0], now);
        if (full || feedLiveWanted(r[0])) feedTicks.push(r);
      }
    } else if (i.k === 'h') {
      if ((!full && feedContribOff()) || typeof i.asset !== 'string' || !Array.isArray(i.rows) || i.rows.length < 2) continue;
      const key = feedHistKey(i);
      if (now - (feedSent.get(key) || 0) < FEED_SENT_MS) continue;                                // the server has this range already
      const q = feedHist.get(tabId) || [];
      if (!q.some((x) => x.key === key)) { q.push({ item: { k: 'h', asset: i.asset, rows: i.rows }, key, at: now }); feedHist.set(tabId, q.slice(-FEED_HIST_MAX)); urgent = true; }
    } else if (i.k === 'sel' && typeof i.asset === 'string') {
      feedSel.set(tabId, { k: 'sel', asset: i.asset, period: i.period }); urgent = true;            // the pair and timeframe on screen: the server follows the chart
    }
  }
  const most = full ? FEED_FULL_TICKS_MAX : FEED_TICKS_MAX;
  if (feedTicks.length > most) feedTicks = feedTicks.slice(-most);
  if (feedSeen.size > 60) for (const [s, t] of feedSeen) if (now - t > FEED_SEEN_MS) feedSeen.delete(s);
  if (urgent || feedDue()) feedGo(tabId);
  else if (!feedTimer && (feedTicks.length || feedSeen.size)) feedTimer = setTimeout(() => { feedTimer = null; feedGo(tabId); }, FEED_TICK_EVERY);      // a trailing batch, if no later message comes
}

const feedHistReady = (tabId) => { const q = feedHist.get(tabId); return !!(q && q.length) && (feedSt.feeder === true || (!feedContribOff() && Date.now() >= feedSt.contribRetryAt && (feedSt.needsLink === false || feedAcct.has(tabId)))); };
const feedPrivReady = (tabId) => { const q = feedPriv.get(tabId); return !!(q && q.length) && (feedSt.needsLink === false || feedAcct.has(tabId)); };
function feedDue() {
  const now = Date.now();
  if (now - feedSt.pollAt >= FEED_POLL_EVERY) return true;           // alerts ride on the answer: ask about every 1.5 s while the page is sending
  if (feedSt.feeder === true) return feedTicks.length > 0 || feedExtra.length > 0;
  if (feedSt.live === 'off' || feedSt.live === 'paused') return false;
  if (now < feedSt.liveRetryAt) return false;
  const seen = [...feedSeen.values()].some((t) => now - t < FEED_SEEN_MS);
  return (seen && now - feedLastPresence >= FEED_PRESENCE_MS) || (feedTicks.length > 0 && now - feedLastTicks >= FEED_TICK_EVERY);
}

function feedGo(tabId) {
  if (feedQueued > FEED_QUEUE_MAX) return;                // the server is down: drop instead of building a backlog (an old tick is useless)
  feedQueued++;
  feedChain = feedChain.then(() => feedSend(tabId)).catch(() => {}).finally(() => { feedQueued--; });
}

async function feedSend(tabId) {
  const c = await chrome.storage.local.get(['backendUrl', 'token']);
  const url = (c.backendUrl || (typeof DEFAULT_BACKEND === 'string' ? DEFAULT_BACKEND : 'http://127.0.0.1:8787')).replace(/\/$/, '');          // (background.js's address, set for a downloaded copy)
  const now = Date.now(), items = [];
  const acct = feedAcct.get(tabId) || null;
  const sel = feedSel.get(tabId); if (sel) { items.push(sel); feedSel.delete(tabId); }
  const full = feedSt.feeder === true;
  let priv = [];
  if (feedPrivReady(tabId)) { priv = (feedPriv.get(tabId) || []).filter((x) => now - x.at < FEED_HOLD_MS); feedPriv.delete(tabId); priv.forEach((x) => items.push(x.item)); }
  let sending = [];
  if (feedHistReady(tabId)) {                             // chart history: a few items per request, the server's answer says what was new
    const q = (feedHist.get(tabId) || []).filter((x) => now - x.at < FEED_HIST_MS), per = full ? q.length : FEED_HIST_PER_REQUEST;
    sending = q.slice(0, per);
    const left = q.slice(per);
    if (left.length) feedHist.set(tabId, left); else feedHist.delete(tabId);
    sending.forEach((x) => items.push(x.item));
  }
  if (full) {                                             // the price feed: everything, as it comes
    items.push(...feedExtra.splice(0));
    if (feedTicks.length) { items.push({ k: 't', d: feedTicks }); feedSt.ticksSent += feedTicks.length; feedTicks = []; }
  } else if (now >= feedSt.liveRetryAt && !(feedSt.live === 'off' || feedSt.live === 'paused')) {
    const syms = [...feedSeen].filter(([, t]) => now - t < FEED_SEEN_MS).map(([s]) => s).slice(0, 24);
    if (syms.length && (now - feedLastPresence >= FEED_PRESENCE_MS || feedSt.live === null)) { items.push({ k: 'tp', syms }); feedLastPresence = now; }
    if (feedTicks.length && now - feedLastTicks >= FEED_TICK_EVERY && feedSt.live === 'on') { items.push({ k: 't', d: feedTicks }); feedSt.ticksSent += feedTicks.length; feedTicks = []; feedLastTicks = now; }
  } else feedTicks = [];
  if (!items.length && now - feedSt.pollAt < FEED_POLL_EVERY) return;
  feedSt.pollAt = now; feedSt.url = url;
  const headers = { 'Content-Type': 'application/json', 'X-Requested-With': 'qxs-bot' };
  if (c.token) headers.Authorization = 'Bearer ' + c.token;
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 8000);
  let j = null, err = '';
  const t0 = Date.now();
  try {
    const r = await fetch(url + '/ingest', { method: 'POST', headers, signal: ctl.signal, cache: 'no-store', body: JSON.stringify({ items, after_seq: feedSt.seq, qx: acct || undefined }) });
    if (!r.ok) err = r.status === 401 ? 'HTTP 401: the access token is missing, wrong or revoked' : r.status === 429 ? 'HTTP 429: sending too fast, slowing down' : 'HTTP ' + r.status;
    else j = await r.json();
  } catch (e) { err = ctl.signal.aborted ? 'timeout after 8 s' : String((e && e.message) || e); } finally { clearTimeout(timer); }
  feedSt.requests++; feedSt.lastAt = Date.now(); feedSt.lastOk = !!j; feedSt.lastErr = err;
  if (!j) {
    if (sel && !feedSel.has(tabId)) feedSel.set(tabId, sel);
    if (priv.length) feedPriv.set(tabId, priv.concat(feedPriv.get(tabId) || []).slice(-FEED_HOLD_MAX));
    sending.forEach((e) => { const q = feedHist.get(tabId) || []; q.unshift(e); feedHist.set(tabId, q.slice(0, FEED_HIST_MAX)); });      // try again with the next request
    if (/429/.test(err)) feedSt.liveRetryAt = feedSt.contribRetryAt = Date.now() + 5000;
    feedSave(); return;
  }
  if (typeof j.seq === 'number') feedSt.seq = j.seq;
  if (typeof j.now === 'number') {                        // the server's clock against this computer's (middle of the round trip): countdowns are shown on the server's clock
    const s = j.now - (t0 + Date.now()) / 2000;
    feedSt.skew = feedSt.skew === null ? s : feedSt.skew * 0.7 + s * 0.3;
  }
  if (typeof j.feeder === 'boolean') feedSt.feeder = j.feeder;
  if (feedSt.feeder === false) feedExtra = [];
  feedSt.needsLink = !!j.qx; feedSt.qx = j.qx || null;
  feedSt.who = j.as || feedSt.who || null;
  feedSt.user = (j.as && j.as.username) || feedSt.user; feedSt.tabHint = acct ? acct.hint : null;
  if (j.qx && (j.qx.state === 'mismatch' || j.qx.state === 'taken')) feedPriv.delete(tabId);
  if (j.events && j.events.length && typeof alertsHandle === 'function') alertsHandle(j.events, tabId, feedSt.skew).catch(() => {});
  if (feedSt.feeder === true) { sending.forEach(feedMark); feedSave(); feedTell(tabId); return; }       // this token is the admin's own price feed: its own path takes the history
  feedAfterContrib(j, sending, tabId);
  feedAfterLive(j);
  feedSave();
  feedTell(tabId);
  if (feedHistReady(tabId) || feedPrivReady(tabId)) feedGo(tabId);                // more waiting (history, or orders held until the account was known): at once, not at the next tick
}

function feedMark(e) {
  feedSent.set(e.key, Date.now());
  if (feedSent.size > FEED_SENT_MAX) for (const k of [...feedSent.keys()].slice(0, feedSent.size - FEED_SENT_MAX)) feedSent.delete(k);
}
function feedAfterContrib(j, sending, tabId) {
  const c = j.contrib;
  if (!c) { if (sending.length) { feedSt.contrib = 'off'; feedHist.clear(); } return; }       // an older server ignores history from ordinary accounts
  feedSt.contrib = c.state;
  if (Array.isArray(c.want)) feedSt.want = c.want;
  if (c.state === 'busy') feedSt.contribRetryAt = Date.now() + Math.max(5, Math.min(c.retry_after || 30, 600)) * 1000;
  const res = c.results || [];
  sending.forEach((e, n) => {
    if (res[n]) { feedMark(e); feedSt.histItems++; feedSt.rowsSent += res[n].received || 0; feedSt.rowsNew += res[n].new || 0; feedSt.rowsDup += res[n].dup || 0; }
    else if (c.state === 'on' || c.state === 'busy' || c.state === 'wait') { const q = feedHist.get(tabId) || []; q.unshift(e); feedHist.set(tabId, q.slice(0, FEED_HIST_MAX)); }
  });
  if (feedContribOff()) feedHist.clear();
}
function feedAfterLive(j) {
  const f = j.feed;
  if (!f) { feedSt.live = 'off'; feedSt.liveSend = new Set(); feedTicks = []; return; }
  feedSt.live = f.state;
  feedSt.liveSend = new Set(Array.isArray(f.send) ? f.send : []);
  feedSt.liveSendAt = Date.now();
  feedSt.liveHold = Array.isArray(f.hold) ? f.hold : [];
  feedSt.applied += f.applied || 0;
  if (f.state === 'busy') feedSt.liveRetryAt = Date.now() + Math.max(2, Math.min(f.retry_after || 5, 120)) * 1000;
  if (feedLiveOff()) feedTicks = [];
}
/** Tell the page tap which pairs the server wants in full (all the others go through at one tick a second), only when that changed. */
function feedTell(tabId) {
  const want = feedSt.feeder === true ? null : feedLiveOff() ? [] : [...feedSt.liveSend];          // null: every price, this is the price feed
  const key = want === null ? '*' : want.slice().sort().join(',');
  if (key === feedWantSent) return;
  feedWantSent = key;
  try { chrome.tabs.sendMessage(tabId, { tzfWant: want }, { frameId: 0 }).catch(() => {}); } catch (_) { /* tab gone */ }
}
chrome.tabs.onRemoved.addListener((tabId) => { feedHist.delete(tabId); feedAcct.delete(tabId); feedSel.delete(tabId); feedPriv.delete(tabId); });

/** Signed in as someone else, or another server: nothing learned from the old one is kept. */
function feedReset() {
  feedHist.clear(); feedSent.clear(); feedPriv.clear(); feedExtra = []; feedTicks = []; feedWantSent = ''; feedLastPresence = 0;
  Object.assign(feedSt, { feeder: null, needsLink: null, qx: null, who: null, user: null, contrib: null, contribRetryAt: 0, live: null, liveRetryAt: 0, liveSend: new Set(), liveHold: [], want: [],
    lastOk: null, lastErr: '', seq: null, skew: null, pollAt: 0, rowsNew: 0, rowsDup: 0, applied: 0 });
  feedSave();
}
if (chrome.storage.onChanged) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.token || changes.backendUrl) feedReset();
    if (changes.ownFeed) feedSt.on = changes.ownFeed.newValue !== false;
    if (changes.sendTrades) { feedSt.sendTrades = changes.sendTrades.newValue !== false; if (!feedSt.sendTrades) feedPriv.clear(); }
  });
}
