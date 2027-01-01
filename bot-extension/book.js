/* Tradzen Bot - the candle book: every candle of the charts this tab has shown, built here from what Quotex itself sends.
 *
 * Quotex gives a tab (1) the history of the chart it opens - finished candles plus the raw [time, price] ticks of the last minutes - and (2) every live tick after that.
 * The book folds both together, so it holds what the chart on screen holds, including the candle that was running while the page loaded. The preview is drawn from it, and
 * finished candles are offered to the server (which drops a candle it only saw part of), so no hole stays behind.
 *
 * Runs in the isolated world at document_start, next to feed-relay.js. Nothing is invented: a candle exists only if Quotex sent it or a tick inside it.
 * window.TZB_BOOK = one book; window.TZB_BOOK_NEW() = a fresh one (tests).
 */
(() => {
  'use strict';
  const GAP = 20;                       // seconds without a tick: the candle around it is incomplete (the server's own rule)
  const HEAL_AFTER = 6;                 // seconds after a candle ended before it is offered to the server (it takes only candles that ended 5 s ago)
  const HEAL_ROWS = 8;                  // how many of the newest finished candles are offered each time one ends
  const SERVER_TFS = [15, 30, 60, 300, 900];
  const MAX_ROWS = 1500, MAX_SERIES = 80, TICK_KEEP = 900;     // (80 charts: people keep dozens of pair tabs open, and a dropped chart starts again from nothing)
  const openSlack = (tf) => (tf < 60 ? 6 : 20);
  const secs = (t) => (t > 1e11 ? t / 1000 : t);

  function create() {
    const series = new Map();            // "asset|tf" -> { asset, tf, m: Map(open time -> candle), used }
    const recent = new Map();            // asset -> its latest ticks, for a timeframe opened afterwards
    const clock = new Map();             // asset -> time of its newest tick (Quotex's clock)
    const healed = new Map();            // "asset|tf" -> open time of the newest candle offered to the server
    const ahead = new Map();             // asset -> [[when heard (our clock), Quotex's clock minus ours]] of its latest ticks
    let uses = 0;

    function get(asset, tf, make) {
      const key = asset + '|' + tf;
      let s = series.get(key);
      if (!s && make) {
        s = { asset, tf, m: new Map(), used: 0 };
        series.set(key, s);
        for (const [ts, p] of recent.get(asset) || []) fold(s, ts, p);
        if (series.size > MAX_SERIES) {
          const old = [...series].sort((a, b) => a[1].used - b[1].used)[0];
          if (old && old[1] !== s) series.delete(old[0]);
        }
      }
      if (s) s.used = ++uses;
      return s || null;
    }

    function trim(s) {
      if (s.m.size <= MAX_ROWS) return;
      for (const t of [...s.m.keys()].sort((a, b) => a - b).slice(0, s.m.size - MAX_ROWS)) s.m.delete(t);
    }

    /** One tick into the candle it belongs to. */
    function fold(s, ts, price) {
      const t = Math.floor(ts / s.tf) * s.tf;
      const c = s.m.get(t);
      if (!c) { s.m.set(t, { t, o: price, h: price, l: price, c: price, first: ts, last: ts, n: 1, gap: false, whole: false }); trim(s); return; }
      if (ts - c.last > GAP) c.gap = true;
      if (price > c.h) c.h = price;
      if (price < c.l) c.l = price;
      if (ts >= c.last) { c.c = price; c.last = ts; }
      if (!c.whole && ts < c.first) { c.o = price; c.first = ts; }
      c.n++;
    }

    function tick(asset, ts, price) {
      if (typeof asset !== 'string' || !Number.isFinite(ts) || !Number.isFinite(price) || price <= 0) return;
      ts = secs(ts);
      if (ts > (clock.get(asset) || 0)) clock.set(asset, ts);
      const heard = Date.now() / 1000;
      let w = ahead.get(asset);
      if (!w) ahead.set(asset, w = []);
      w.push([heard, ts - heard]);
      if (w.length > 40) w.shift();
      let q = recent.get(asset);
      if (!q) recent.set(asset, q = []);
      q.push([ts, price]);
      if (q.length > TICK_KEEP * 2) q.splice(0, q.length - TICK_KEEP);
      for (const s of series.values()) if (s.asset === asset) fold(s, ts, price);
    }

    /** A chart's history answer. rows: [time, open, close, high, low, ticks, lastTick] (Quotex's order); ticks: the raw [time, price] of the last minutes. */
    function history(asset, tf, rows, ticks) {
      if (typeof asset !== 'string' || !(tf >= 1) || tf > 86400) return;
      const s = get(asset, tf, true);
      for (const r of Array.isArray(rows) ? rows : []) {
        if (!Array.isArray(r) || ![r[0], r[1], r[2], r[3], r[4]].every(Number.isFinite)) continue;
        const t = Math.floor(secs(r[0]) / tf) * tf, o = r[1], close = r[2], h = r[3], l = r[4];
        const last = Number.isFinite(r[6]) ? secs(r[6]) : t + tf - 1, whole = last >= t + tf - (tf < 60 ? 10 : 45);
        const c = s.m.get(t);
        if (!c) s.m.set(t, { t, o, h, l, c: close, first: t, last, n: Number.isFinite(r[5]) ? r[5] : 0, gap: false, whole });
        else {
          c.o = o; c.first = t; c.h = Math.max(c.h, h); c.l = Math.min(c.l, l);
          if (last >= c.last) { c.c = close; c.last = last; }
          if (whole) c.whole = true;
          c.chart = false;                                                  // (Quotex's own message has it now)
        }
        if (last > (clock.get(asset) || 0)) clock.set(asset, last);
      }
      for (const e of Array.isArray(ticks) ? ticks : []) {
        if (!Array.isArray(e) || !Number.isFinite(e[0]) || !Number.isFinite(e[1])) continue;
        const ts = secs(e[0]);
        fold(s, ts, e[1]);
        if (ts > (clock.get(asset) || 0)) clock.set(asset, ts);
      }
      trim(s);
    }

    /** The finished candles Quotex's own chart holds (rows: [time, open, close, high, low]), for what the messages never brought: a missing candle is added and one seen only
     *  in part is completed. Taken only when they agree with the candles this book saw whole, so another chart, timeframe or chart type changes nothing. -> taken or not */
    function fill(asset, tf, rows) {
      if (typeof asset !== 'string' || !(tf >= 1) || tf > 86400 || !Array.isArray(rows)) return false;
      const s = get(asset, tf, recent.has(asset)), now = clock.get(asset) || 0;
      if (!s) return false;
      const list = rows.filter((r) => Array.isArray(r) && [r[0], r[1], r[2], r[3], r[4]].every(Number.isFinite) && r[1] > 0)
        .map((r) => ({ t: Math.floor(secs(r[0]) / tf) * tf, o: r[1], c: r[2], h: r[3], l: r[4] })).filter((r) => r.t + tf <= now);
      const usual = list.reduce((sum, r) => sum + (r.h - r.l), 0) / (list.length || 1);
      let both = 0, same = 0;
      for (const r of list) {
        const c = s.m.get(r.t);
        if (!c || c.chart || !complete(c, tf, now)) continue;
        both++;
        if (Math.abs(r.c - c.c) <= usual * 0.1 && Math.abs(r.h - c.h) <= usual * 0.25 && Math.abs(r.l - c.l) <= usual * 0.25) same++;
      }
      if (both < 3 || same < both * 0.8) return false;
      for (const r of list) {
        const c = s.m.get(r.t);
        if (!c) s.m.set(r.t, { t: r.t, o: r.o, h: r.h, l: r.l, c: r.c, first: r.t, last: r.t + tf - 1, n: 0, gap: false, whole: true, chart: true });
        else if (!complete(c, tf, now)) Object.assign(c, { o: r.o, h: r.h, l: r.l, c: r.c, first: r.t, last: r.t + tf - 1, whole: true, chart: true });
      }
      trim(s);
      return true;
    }

    /** Is this candle the whole story: Quotex's own finished candle, or one whose ticks were seen from its start to its end without a hole. */
    function complete(c, tf, now) {
      if (c.whole) return true;
      if (c.gap || c.first - c.t > openSlack(tf)) return false;
      return now < c.t + tf || c.t + tf - c.last <= GAP;
    }

    /** The newest `n` candles, oldest first: { t, o, h, l, c, ok }. */
    function candles(asset, tf, n = 700) {
      if (!asset || !(tf >= 1)) return [];
      const s = get(asset, tf, recent.has(asset));
      if (!s) return [];
      const now = clock.get(asset) || 0;
      return [...s.m.keys()].sort((a, b) => a - b).slice(-n).map((t) => { const c = s.m.get(t); return { t, o: c.o, h: c.h, l: c.l, c: c.c, ok: complete(c, tf, now) }; });
    }

    /** When a candle of the chart on screen has just ended: the newest finished, complete candles as a history item for the server, else null. */
    function heal(asset, tf) {
      if (!asset || SERVER_TFS.indexOf(tf) < 0) return null;
      const s = get(asset, tf, recent.has(asset)), now = clock.get(asset) || 0;
      if (!s) return null;
      const done = [...s.m.keys()].sort((a, b) => a - b).map((t) => s.m.get(t)).filter((c) => c.t + tf + HEAL_AFTER <= now && !c.chart && complete(c, tf, now)).slice(-HEAL_ROWS);      // (the server gets only what Quotex sent)
      const key = asset + '|' + tf;
      if (done.length < 2 || done[done.length - 1].t <= (healed.get(key) || 0)) return null;
      healed.set(key, done[done.length - 1].t);
      return { k: 'h', asset, rows: done.map((c) => [c.t, c.o, c.c, c.h, c.l, c.n, c.last]) };
    }

    /** Quotex's time right now, to a fraction of a second: our clock corrected by the quickest of the latest ticks. 0 when this asset has not been heard from for a few seconds. */
    function clockNow(asset) {
      const w = ahead.get(asset), now = Date.now() / 1000;
      if (!w || now - w[w.length - 1][0] > 4) return 0;
      return now + Math.max(...w.filter((x) => now - x[0] < 20).map((x) => x[1]));
    }

    // Quotex's own list of what it offers: the page shows "Gold (OTC)", the prices come under XAUUSD_otc
    const codes = new Map(), shut = new Set(), plain = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    let someOpen = false;                                                // (a list with everything shut is one that was not understood)
    const names = (list) => {
      for (const r of Array.isArray(list) ? list : []) {
        if (!Array.isArray(r) || typeof r[0] !== 'string' || !plain(r[1])) continue;
        codes.set(plain(r[1]), r[0]);
        if (r[4] === false) shut.add(plain(r[1])); else { shut.delete(plain(r[1])); if (r[4] === true) someOpen = true; }          // [symbol, name, category, payout, open]
      }
    };
    const symbolOf = (name) => codes.get(plain(name)) || null;
    /** Does Quotex's list say this pair cannot be traded now? Never while its price has just been arriving. */
    const listedClosed = (name) => someOpen && shut.has(plain(name)) && Date.now() / 1000 - heard(symbolOf(name)) > 15;

    /** When (our clock, seconds) the newest live price of this asset, or of any asset, arrived. 0 = none yet. */
    const heard = (asset) => { const w = ahead.get(asset); return w ? w[w.length - 1][0] : 0; };
    const heardAny = () => Math.max(0, ...[...ahead.values()].map((w) => w[w.length - 1][0]));

    return { tick, history, fill, candles, heal, clockNow, heard, heardAny, names, symbolOf, listedClosed, now: (asset) => clock.get(asset) || 0 };
  }

  const root = typeof window !== 'undefined' ? window : globalThis;
  root.TZB_BOOK_NEW = create;
  if (!root.TZB_BOOK) root.TZB_BOOK = create();
  if (typeof module !== 'undefined' && module.exports) module.exports = { create };
})();
