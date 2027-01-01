/* Tradzen Bot - ISOLATED-world relay for the market-data tap (feed-hook.js lives in the page, this lives in the extension and is the only way across).
 * page (feed-hook.js) -> window.postMessage({__tzf: 2, items}) -> here -> candle book (book.js) and background worker.
 * Here the prices are cut down for the server: the pairs it asked for (`want`, sent back by the background worker) go in full, every other pair at one tick a second, enough to
 * say the pair is open here. When a candle of the chart on screen has ended, the newest finished candles go along too, so the server has none missing.
 * Runs at document_start so it is listening before the first frame arrives. */
(() => {
  'use strict';
  if (window.__tzfRelay) return;
  window.__tzfRelay = true;
  const book = window.TZB_BOOK;
  let want = null, screen = null;                                 // want: null = the server has not said yet (everything passes)
  const seenAt = new Map(), periods = new Map();                  // pair -> its last one-a-second tick / the timeframe of its last history

  function thin(ticks) {
    const now = Date.now();
    const keep = ticks.filter((t) => {
      if (want === null || want.has(t[0])) return true;
      if (now - (seenAt.get(t[0]) || 0) < 1000) return false;
      seenAt.set(t[0], now);
      return true;
    });
    if (seenAt.size > 80) for (const [s, at] of seenAt) if (now - at > 60000) seenAt.delete(s);
    return keep;
  }

  /** One batch from the page: into the book, and what the server needs out of it. */
  function take(items) {
    const out = [];
    for (const i of items) {
      if (!i || typeof i !== 'object') continue;
      if (i.k === 't' && Array.isArray(i.d)) {
        if (book) for (const t of i.d) book.tick(t[0], t[1], t[2]);
        const keep = thin(i.d);
        if (keep.length) out.push({ k: 't', d: keep });
      } else if (i.k === 'hr') {
        if (book) { book.history(i.asset, i.period, i.rows, i.ticks); periods.set(i.asset, i.period); }        // stays here: the server gets finished candles only
      } else {
        if (i.k === 'sel' && typeof i.asset === 'string') screen = { asset: i.asset, tf: i.period };
        if (i.k === 'i' && book) book.names(i.list);                          // the codes behind the names the page shows
        out.push(i);
      }
    }
    if (book && screen) {
      const item = book.heal(screen.asset, screen.tf || periods.get(screen.asset));
      if (item) out.push(item);
    }
    return out;
  }

  /** The candles of the chart on screen (indicators.js). The chart may name its pair differently, so each name it could be is tried; the book takes only candles that agree. */
  function fill(d) {
    if (!book || !book.fill) return;
    const names = [d.asset, book.symbolOf(d.asset), screen && screen.asset];
    for (const a of new Set(names)) if (typeof a === 'string' && book.fill(a, d.tf, d.rows)) return;
  }

  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data) return;
    try {
      if (e.data.__tzc === 1) fill(e.data);
      else if (e.data.__tzf === 2 && Array.isArray(e.data.items)) {
        const items = take(e.data.items);
        if (items.length) chrome.runtime.sendMessage({ t: 'feed', items, sniffer: !!e.data.sniffer });
      } else if (e.data.__tzfPing) window.postMessage({ __tzfReady: 1 }, '*');
    } catch (_) { /* the extension was reloaded: this page needs a refresh */ }
  });
  try {
    chrome.runtime.onMessage.addListener((m) => {
      if (m && m.tzfWant === null) want = null;                  // this browser is the price feed: every price goes
      else if (m && Array.isArray(m.tzfWant)) want = new Set(m.tzfWant.filter((s) => typeof s === 'string').slice(0, 60));
    });
  } catch (_) { /* ignore */ }
  window.postMessage({ __tzfReady: 1 }, '*');
})();
