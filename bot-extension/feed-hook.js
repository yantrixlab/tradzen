/* Tradzen Bot - MAIN-world market-data tap (the bot's OWN price and chart-history capture, so it does not need the Tradzen Sniffer).
 *
 * It rides on the one WebSocket wrapper bot-hook.js already installs (a second wrapper would decode every frame twice): bot-hook.js hands each decoded event to the taps
 * registered in window.__tzbTaps, and this file is one of them. It only LISTENS. What it passes on is public market data - live prices, the candles of the chart that is open,
 * which pair/timeframe is on screen - and the Quotex account NUMBER, which goes no further than this extension's own relay and background worker (the worker turns it into a
 * SHA-256 and only that leaves the browser, exactly as the Tradzen Sniffer does, so the server can tell your Quotex account is the one linked to your Tradzen account).
 * Never a session, a token, an e-mail, a balance or an order. Nothing is sent TO Quotex from here.
 *
 * Speed: ticks arrive many times a second for every pair Quotex streams. Only the pairs the SERVER asked for (`want`, sent back by the background worker) are passed on in full;
 * every other pair is reduced to one tick a second - enough for the server to know the pair is open here. Batches are handed to the relay on a microtask, not a timer (Chrome
 * throttles timers in background tabs to once a minute, which would deliver prices in late bursts).
 *
 * When the Tradzen Sniffer is on the same page (it sets window.__qxsInstalled) the batches are marked `sniffer`, and the background worker leaves the feeding to it.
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
  let queued = false, ready = false, want = null;                  // want: null = the server has not said yet (everything of every pair passes), else a Set of pairs
  const seenAt = new Map();                                         // pair -> when its last one-a-second presence tick went out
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
    const now = Date.now(), keep = [];
    for (const t of ticks) {
      const sym = t[0];
      if (want === null || want.has(sym)) keep.push([sym, t[1], t[2], t[3] === undefined ? 0 : t[3]]);
      else if (now - (seenAt.get(sym) || 0) >= 1000) { seenAt.set(sym, now); keep.push([sym, t[1], t[2], 0]); }       // not asked for: one tick a second says "this pair is open here"
    }
    if (keep.length) push({ k: 't', d: keep });
    if (seenAt.size > 80) for (const [s, at] of seenAt) if (now - at > 60000) seenAt.delete(s);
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
    if (Array.isArray(arg.history) && arg.history.length) {
      const have = rows || [];
      const period = periodOf(arg, have);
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

  // ---------------------------------------------------------------- the tap
  const AUTH_EVENT_RE = /(authori|login|session|token|ssid)/i;
  function onEvent(dir, name, args) {
    if (AUTH_EVENT_RE.test(name)) return;
    if (dir === 'in') for (const arg of args) noteUid(name, arg);
    for (const arg of args) {
      const ticks = dir === 'in' ? extractTicks(arg) : [];
      if (ticks.length) ticksOut(ticks);
      else if (dir === 'in') history(arg);
      else if (name === 'instruments/update' && arg && typeof arg.asset === 'string') push({ k: 'sel', asset: arg.asset, period: arg.period });          // which pair / timeframe is on screen
    }
  }
  taps.push(onEvent);

  // the relay (isolated world) announces itself, and tells which pairs the server wants
  if (typeof root.addEventListener === 'function') {
    root.addEventListener('message', (e) => {
      if (e.source !== root || !e.data) return;
      if (e.data.__tzfReady) { ready = true; flush(); }
      else if (Array.isArray(e.data.__tzfWant)) want = new Set(e.data.__tzfWant.filter((s) => typeof s === 'string').slice(0, 60));
    });
  }
  push({ k: 'ev', e: 'hook-start' });                               // a new page load: the background forgets the account of this tab until it is seen again
  if (typeof root.postMessage === 'function') root.postMessage({ __tzfPing: 1 }, '*');           // in case the relay loaded first
  root.__tzf = { drain: () => feed.splice(0), _candlesFromTicks: candlesFromTicks, setReady: () => { ready = true; }, getWant: () => want };
})();
