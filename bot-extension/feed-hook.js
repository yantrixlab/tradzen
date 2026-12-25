/* Tradzen Bot - MAIN-world market-data tap (the bot's OWN price and chart-history capture, so it does not need the Tradzen Sniffer).
 *
 * It rides on the one WebSocket wrapper bot-hook.js already installs (a second wrapper would decode every frame twice): bot-hook.js hands each decoded event to the taps
 * registered in window.__tzbTaps, and this file is one of them. It only LISTENS. What it passes on: public market data (live prices, the candles of the chart that is open,
 * which pair/timeframe is on screen, payouts, trader sentiment); YOUR OWN orders and balance, cut down to a short whitelist of fields, for your Trades page, Trading guard and
 * Money management; and the Quotex account NUMBER, which goes no further than this extension's own background worker (it turns it into a SHA-256 and only that leaves the
 * browser, so the server can tell your Quotex account is the one linked to your Tradzen account). Never a session, a token or an e-mail. Nothing is sent TO Quotex from here.
 *
 * EVERY tick and the raw history of each chart are handed to the relay: the candle book (book.js) builds the chart's candles from them, so none is missing. The relay is what
 * cuts the prices down before they go to the server. Batches are handed over on a microtask, not a timer (Chrome throttles timers in background tabs to once a minute, which would
 * deliver prices in late bursts).
 *
 * When the old Tradzen extension is still on the same page (it sets window.__qxsInstalled) the batches are marked `sniffer`, and the popup says to remove it.
 */
(() => {
  'use strict';
  const root = typeof window !== 'undefined' ? window : globalThis;
  if (root.__tzfHook) return;
  root.__tzfHook = true;
  const taps = (root.__tzbTaps = root.__tzbTaps || []);

  // ---------------------------------------------------------------- hand-over to the relay
  const feed = [];
  const FEED_MAX = 3000;
  let queued = false, ready = false;
  const push = (item) => {
    if (feed.length < FEED_MAX) feed.push(item);
    if (!queued) { queued = true; Promise.resolve().then(flush); }
  };
  function flush() {
    queued = false;
    if (ready && feed.length && typeof root.postMessage === 'function') {
      try { root.postMessage({ __tzf: 2, items: feed.splice(0), sniffer: !!root.__qxsInstalled }, '*'); } catch (_) { /* never break the page */ }
    }
  }

  // ---------------------------------------------------------------- live prices
  function extractTicks(p) {
    const out = [];
    const one = (r) => { if (Array.isArray(r) && r.length >= 3 && typeof r[0] === 'string' && typeof r[1] === 'number' && typeof r[2] === 'number') out.push(r); };
    if (Array.isArray(p)) { if (typeof p[0] === 'string') one(p); else p.forEach(one); }
    return out;
  }
  function ticksOut(ticks) {
    push({ k: 't', d: ticks.map((t) => [t[0], t[1], t[2], t[3] === undefined ? 0 : t[3]]) });
  }

  // ---------------------------------------------------------------- chart history
  // A history answer ({asset, period, candles, history}) holds server-aggregated candles, which trail real time by a few minutes, AND `history`: the raw [time, price] ticks of
  // those last minutes. The newest candles are built from the ticks (only the buckets NEWER than the last aggregated candle, only from ticks Quotex really sent - nothing is
  // invented), so there is no hole between the aggregated candles and the live ones. 15 s and 30 s charts too: their limits are scaled to the short candle.
  const TICK_START_SLACK = 3, TICK_OPEN_SLACK = 20, TICK_GAP = 45, TICK_MAX = 20000, PERIODS = [15, 30, 60, 300, 900];
  const openSlack = (period) => (period < 60 ? 6 : TICK_OPEN_SLACK), tickGap = (period) => (period < 60 ? 10 : TICK_GAP);
  function candlesFromTicks(raw, period, afterT) {
    if (!Array.isArray(raw) || raw.length < 2 || PERIODS.indexOf(period) < 0) return [];
    const pts = [];
    for (const e of raw.length > TICK_MAX ? raw.slice(-TICK_MAX) : raw) {
      let t, p;
      if (Array.isArray(e)) { t = e[0]; p = e[1]; } else if (e && typeof e === 'object') { t = e.time !== undefined ? e.time : e.ts; p = e.price; } else continue;
      if (typeof t !== 'number' || typeof p !== 'number' || !isFinite(t) || !isFinite(p)) continue;
      pts.push([t > 1e11 ? t / 1000 : t, p]);
    }
    pts.sort((a, b) => a[0] - b[0]);
    if (!pts.length) return [];
    const newest = pts[pts.length - 1][0];
    const groups = new Map();
    for (const pt of pts) {
      const b = Math.floor(pt[0] / period) * period;
      if (b <= afterT) continue;
      if (!groups.has(b)) groups.set(b, []);
      groups.get(b).push(pt);
    }
    const out = [], firstB = Math.floor(pts[0][0] / period) * period;
    for (const b of [...groups.keys()].sort((x, y) => x - y)) {
      const g = groups.get(b);
      if (g[0][0] - b > (b === firstB ? TICK_START_SLACK : openSlack(period))) continue;       // the batch starts mid-candle: its open is unknown
      let whole = true;
      for (let i = 1; i < g.length; i++) if (g[i][0] - g[i - 1][0] > tickGap(period)) { whole = false; break; }
      const last = g[g.length - 1][0];
      if (b + period <= newest && b + period - last > tickGap(period)) whole = false;           // a finished candle must have ticks up to its end
      if (!whole) continue;
      let hi = -Infinity, lo = Infinity;
      for (const pt of g) { if (pt[1] > hi) hi = pt[1]; if (pt[1] < lo) lo = pt[1]; }
      out.push([b, g[0][1], g[g.length - 1][1], hi, lo, g.length, last]);                      // time, open, close, high, low, ticks, lastTick
    }
    return out;
  }
  function periodOf(arg, rows) {
    if (typeof arg.period === 'number') return arg.period;
    const cnt = {};
    let best = 0, bestN = 0;
    for (let i = 1; i < rows.length; i++) { const d = Math.abs(rows[i][0] - rows[i - 1][0]); if (d > 0) { cnt[d] = (cnt[d] || 0) + 1; if (cnt[d] > bestN) { bestN = cnt[d]; best = d; } } }
    return best;
  }
  function history(arg) {
    if (!arg || typeof arg !== 'object' || Array.isArray(arg) || typeof arg.asset !== 'string') return;
    let rows = null;
    if (Array.isArray(arg.candles) && arg.candles.length && Array.isArray(arg.candles[0])) rows = arg.candles.map((r) => [r[0], r[1], r[2], r[3], r[4], r[5], r[6]]);          // time, open, close, high, low, ticks, lastTick
    else if (Array.isArray(arg.data) && arg.data.length && typeof arg.data[0] === 'object' && !Array.isArray(arg.data[0])) rows = arg.data.map((d) => [d.time, d.open, d.close, d.high, d.low, d.ticks, d.last_tick]);
    const period = periodOf(arg, rows || []);
    const raw = [];
    for (const e of Array.isArray(arg.history) ? arg.history.slice(-TICK_MAX) : []) {
      const t = Array.isArray(e) ? e[0] : e && (e.time !== undefined ? e.time : e.ts), p = Array.isArray(e) ? e[1] : e && e.price;
      if (typeof t === 'number' && typeof p === 'number') raw.push([t, p]);
    }
    if (period > 0 && (rows || raw.length)) push({ k: 'hr', asset: arg.asset, period, rows: rows || [], ticks: raw });      // for the candle book, exactly as Quotex sent it
    if (Array.isArray(arg.history) && arg.history.length) {
      const have = rows || [];
      // the aggregated list may end with a stub of the candle that is running: it must not hide the candles before it
      const whole = (r) => typeof r[0] === 'number' && !(typeof r[6] === 'number' && period > 0 && r[6] < r[0] + period - tickGap(period));
      const afterT = have.reduce((m, r) => (whole(r) && r[0] > m ? r[0] : m), -Infinity);
      const extra = candlesFromTicks(arg.history, period, afterT);
      if (extra.length) {
        const built = new Set(extra.map((r) => r[0]));
        rows = have.filter((r) => !built.has(r[0])).concat(extra);
      }
    }
    if (rows) push({ k: 'h', asset: arg.asset, rows });
  }

  // ---------------------------------------------------------------- which Quotex account this tab is logged into
  // The number is read ONLY from messages about the account's own orders / balance / settings (never from lists of other traders). It goes to the background worker, which
  // keeps a SHA-256 of it; the server ties that hash to your Tradzen account.
  const OWN_ACCOUNT_RE = /^(s_)?(orders|balance|settings|profile)(\/|$)/;
  const uid = { cur: null, cand: null, candN: 0 };
  function noteUid(name, arg) {
    if (!OWN_ACCOUNT_RE.test(name)) return;
    const found = [];
    const walk = (v, d) => {
      if (!v || d > 3) return;
      if (Array.isArray(v)) { v.slice(0, 30).forEach((x) => walk(x, d + 1)); return; }
      if (typeof v !== 'object') return;
      if ((typeof v.uid === 'number' || typeof v.uid === 'string') && /^\d{3,20}$/.test(String(v.uid))) found.push(String(v.uid));
      for (const k of Object.keys(v).slice(0, 40)) if (v[k] && typeof v[k] === 'object') walk(v[k], d + 1);
    };
    walk(arg, 0);
    for (const u of found) {
      if (u === uid.cur) { uid.cand = null; uid.candN = 0; continue; }
      if (u === uid.cand) uid.candN++; else { uid.cand = u; uid.candN = 1; }
      if (uid.cur === null || uid.candN >= 3) {                      // the first number is taken at once; a different one must repeat before the account counts as switched
        uid.cur = u; uid.cand = null; uid.candN = 0;
        push({ k: 'a', u });
      }
    }
  }

  // ---------------------------------------------------------------- your own orders and balance: a short whitelist of fields, never an id of you, an e-mail or a session
  const ORDER_RE = /order|deal|pending|ticket|trader\/history/i, BAL_RE = /balance/i;
  const ORDER_KEYS = new Set(['id', 'ticket', 'asset', 'amount', 'time', 'action', 'command', 'openTime', 'closeTime', 'openTimestamp', 'closeTimestamp',
    'openPrice', 'closePrice', 'profit', 'percentProfit', 'profitPercent', 'status', 'isDemo', 'requestId', 'optionType', 'deals', 'result', 'win',
    'expiration', 'closeReason', 'direction', 'type', 'currency', 'code', 'symbol', 'currencySymbol', 'accountBalance']);
  const BAL_KEYS = new Set(['liveBalance', 'demoBalance', 'balance', 'isDemo', 'currency', 'code', 'symbol', 'currencySymbol', 'iso']);
  function orderSafe(v, d = 0) {
    if (d > 4) return null;
    if (Array.isArray(v)) return v.slice(0, 60).map((x) => orderSafe(x, d + 1));
    if (v && typeof v === 'object') {
      const o = {};
      for (const k of Object.keys(v)) {
        if (!ORDER_KEYS.has(k)) continue;
        const x = v[k];
        o[k] = x && typeof x === 'object' ? orderSafe(x, d + 1) : typeof x === 'string' ? x.slice(0, 40) : x;
      }
      o.__keys = Object.keys(v).slice(0, 40);          // field NAMES only, so the server's parser can be corrected from what Quotex really sends
      return o;
    }
    return typeof v === 'string' ? v.slice(0, 40) : v;
  }
  function balSafe(v, d = 0) {
    if (d > 3) return null;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const o = {};
      for (const k of Object.keys(v)) if (BAL_KEYS.has(k)) o[k] = v[k] && typeof v[k] === 'object' ? balSafe(v[k], d + 1) : typeof v[k] === 'string' ? v[k].slice(0, 12) : v[k];
      o.__keys = Object.keys(v).slice(0, 40);
      return o;
    }
    return typeof v === 'number' ? v : null;
  }

  // ---------------------------------------------------------------- payouts and open pairs, trader sentiment (the server takes these from the price feed only)
  const looksLikeInstruments = (p) => Array.isArray(p) && p.length >= 3 && p.every((r) => Array.isArray(r) && r.length >= 10 && typeof r[1] === 'string' && typeof r[2] === 'string')
    && /^[A-Za-z0-9_/.\-]+$/.test(p[0][1]);
  const instrumentsOut = (rows) => push({ k: 'i', list: rows.map((r) => [r[1], String(r[2]).replace(/\n/g, ''), r[3], r[5], !!r[14]]) });          // symbol, name, category, payout, open
  const isSentiment = (name, p) => name === 'depth/change' && Array.isArray(p) && p.length > 0 && p.every((r) => Array.isArray(r) && typeof r[0] === 'string' && typeof r[1] === 'number');

  // ---------------------------------------------------------------- the tap
  const AUTH_EVENT_RE = /(authori|login|session|token|ssid)/i;
  const note = (e, d) => push({ k: 'ev', e, d, ts: Date.now() / 1000 });
  function onEvent(dir, name, args) {
    if (dir === 'sys') { note(name, args && args[0]); return; }                  // the socket opened / closed
    if (AUTH_EVENT_RE.test(name)) return;
    if (dir === 'in') for (const arg of args) noteUid(name, arg);
    for (const arg of args) {
      const ticks = dir === 'in' ? extractTicks(arg) : [];
      if (ticks.length) { ticksOut(ticks); continue; }
      if (ORDER_RE.test(name)) push({ k: 'o', n: name, dir, d: orderSafe(arg), ts: Date.now() / 1000 });
      if (BAL_RE.test(name)) push({ k: 'b', n: name, dir, d: balSafe(arg), ts: Date.now() / 1000 });
      if (dir === 'in') {
        if (looksLikeInstruments(arg)) instrumentsOut(arg);
        else if (isSentiment(name, arg)) push({ k: 's', d: arg.map((r) => [r[0], r[1]]) });
        else history(arg);
      } else if (name === 'instruments/update' && arg && typeof arg.asset === 'string') push({ k: 'sel', asset: arg.asset, period: arg.period });          // which pair / timeframe is on screen
    }
  }
  taps.push(onEvent);

  // the relay (isolated world) announces itself
  if (typeof root.addEventListener === 'function') {
    root.addEventListener('message', (e) => {
      if (e.source !== root || !e.data) return;
      if (e.data.__tzfReady) { ready = true; flush(); }
    });
  }
  // ---- the currency the Quotex page itself shows next to the balance (top bar). Balance messages carry no currency and orders can be old trades in an earlier one, so only the
  // page knows. Only the symbol is read (from a short text such as "₹1,397.03"), never a name or an id.
  const SYM = 'R\\$|Rs\\.?|RM|Rp|zł|Kč|[₹€£¥₽₺₦₴₸฿₫₱৳₪₩$]';
  const MONEY_BEFORE = new RegExp('^(' + SYM + ')\\s?-?\\d[\\d,.\\s]*$'), MONEY_AFTER = new RegExp('^-?\\d[\\d,.\\s]*\\s?(' + SYM + ')$');
  function currencyFromText(t) {
    if (typeof t !== 'string') return null;
    t = t.replace(/[\s\u00a0]+/g, ' ').trim();
    if (t.length < 2 || t.length > 24 || !/\d/.test(t)) return null;
    const m = MONEY_BEFORE.exec(t) || MONEY_AFTER.exec(t);
    return m ? m[1].replace(/\.$/, '') : null;
  }
  const pageCur = { sym: null, sent: 0 };
  function scanCurrency() {
    try {
      const d = root.document, body = d && d.body;
      if (!body || typeof d.createTreeWalker !== 'function') return;
      const w = d.createTreeWalker(body, 4 /* NodeFilter.SHOW_TEXT */);
      let n, seen = 0, found = null;
      while ((n = w.nextNode()) && seen < 4000) {
        seen++;
        const raw = n.nodeValue, el = n.parentElement;
        if (!raw || raw.length > 24 || !el) continue;
        let sym = currencyFromText(raw);
        if (!sym && el.textContent && el.textContent.length <= 24) sym = currencyFromText(el.textContent);          // the sign and the number in two elements
        if (!sym && el.parentElement && el.parentElement.textContent && el.parentElement.textContent.length <= 24) sym = currencyFromText(el.parentElement.textContent);
        if (!sym) continue;
        const r = el.getBoundingClientRect();
        if (r.height > 0 && r.top >= 0 && r.top < 110) { found = sym; break; }                                     // the balance sits in the top bar; amounts further down are single trades
      }
      const now = Date.now();
      if (found && (found !== pageCur.sym || now - pageCur.sent > 120000)) {
        pageCur.sym = found; pageCur.sent = now;
        push({ k: 'b', n: 'page:currency', dir: 'in', d: { currency: { symbol: found }, page: true }, ts: now / 1000 });
      }
    } catch (_) { /* a page that changes under us: try again next time */ }
  }
  if (root.document && root.top === root && typeof root.setInterval === 'function') root.setInterval(scanCurrency, 4000);
  const doc = root.document;
  if (doc && typeof doc.addEventListener === 'function') {          // explains feed pauses (tab hidden, or frozen by Chrome's Memory Saver)
    doc.addEventListener('visibilitychange', () => note('visibility', doc.visibilityState));
    for (const what of ['freeze', 'resume']) doc.addEventListener(what, () => note(what));
  }

  push({ k: 'ev', e: 'hook-start' });                               // a new page load: the background forgets the account of this tab until it is seen again
  if (typeof root.postMessage === 'function') root.postMessage({ __tzfPing: 1 }, '*');           // in case the relay loaded first
  root.__tzf = { drain: () => feed.splice(0), _candlesFromTicks: candlesFromTicks, _currencyFromText: currencyFromText, setReady: () => { ready = true; } };
})();
