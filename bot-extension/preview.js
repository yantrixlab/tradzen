/* Tradzen Bot - the zone preview that lies over the Quotex chart.
 *
 * It is our OWN chart of the same pair and timeframe, drawn over Quotex's one: the candles the tab itself received (book.js) with the demand / supply zones, the signal candles (yellow
 * boxes), the swing zigzag and the structure breaks of "Structure Shift Zones". It is not painted onto Quotex's candles: their scale and scroll position cannot be read, so
 * lines drawn there would sit at the wrong price. It only reads; it never touches the Buy / Sell buttons, and the pair tabs above the chart stay free.
 *
 * window.TZB_PREVIEW = { chartRect, draw, create }
 */
(() => {
  'use strict';
  const EVERY = 300;               // ms between redraws; a new pair or timeframe redraws at once
  const TOP_CLEAR = 142;           // px from the top of the window left free for Quotex's header and pair tabs
  const COL = { bg: '#0f1424', grid: 'rgba(255,255,255,.06)', text: '#8a94a8', up: '#22c55e', dn: '#ef4444', demand: '#22ff55', supply: '#ff1f8f', engulfDemand: '#00d5ff', engulfSupply: '#ff9500', label: '#ffe600', mark: '#ffe600', level: '#39ff14', line: '#ffffff', price: '#3b9dff' };

  /** Where Quotex's chart is: the page's biggest canvas, running on to the right as far as the trade panel, below the pair tabs. */
  function chartRect(doc, win) {
    const W = win.innerWidth || 1280, H = win.innerHeight || 800;
    let l = 96, t = TOP_CLEAR, r = W - 300, b = H - 40;
    try {
      let best = null;
      for (const c of doc.querySelectorAll('canvas')) {
        if (c.getAttribute('data-tzb')) continue;                       // our own
        const q = c.getBoundingClientRect();
        if (q.width > 300 && q.height > 200 && (!best || q.width * q.height > best.width * best.height)) best = q;
      }
      const box = [...doc.querySelectorAll('input')].find((x) => /^\d{1,2}:\d{2}(:\d{2})?$/.test(String(x.value || '').trim()) && x.getBoundingClientRect().width > 0);
      const edge = box ? box.getBoundingClientRect().left - 110 : r;
      if (best) { l = best.left; t = Math.max(best.top, TOP_CLEAR); b = best.bottom; r = Math.min(edge, W - 8); }
    } catch (_) { /* the defaults above are used */ }
    const x = Math.max(0, l), y = Math.max(0, t);
    return { x, y, w: Math.max(320, Math.min(W, r) - x), h: Math.max(220, Math.min(H, b) - y) };
  }

  const core = () => (typeof window !== 'undefined' && window.TZB_CORE) || (typeof require === 'function' ? require('./core.js') : null);
  /** The candles with a long wick, and how many bodies long it is: green from 3 bodies (the rule's line), yellow from 2.5, red from 2. A tiny candle is left out. */
  function wickMarks(view) {
    const C = core();
    if (!C || !view.length) return [];
    const usual = view.reduce((s, c) => s + c.h - c.l, 0) / view.length;
    return view.map((c, i) => ({ i, ...C.wickShape(c) })).filter((m) => m.clean && m.times >= 2 && view[m.i].h - view[m.i].l >= usual / 2)
      .map((m) => ({ i: m.i, side: m.side, text: C.timesText(m.times), tone: m.times >= 3 ? 'up' : m.times >= 2.5 ? 'mark' : 'dn' }));
  }

  const decimals = (span) => Math.max(2, Math.min(6, 2 - Math.floor(Math.log10(span || 1))));

  /** The zigzag as a trader draws it: high, low, high, low - of two highs in a row the higher one stays, of two lows the lower one. */
  function zigzag(swings) {
    const out = [];
    for (const s of swings) {
      const last = out[out.length - 1];
      if (!last || last.kind !== s.kind) out.push(s);
      else if (s.kind === 'high' ? s.price > last.price : s.price < last.price) out[out.length - 1] = s;
    }
    return out;
  }

  /** Draw one answer of /api/bot/chart. Returns what was drawn: { candles, zones, signals }. */
  function draw(ctx, data, w, h) {
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = COL.bg; ctx.fillRect(0, 0, w, h);
    const all = (data && data.candles) || [];
    const rows = data && data.forming && (!all.length || data.forming.t > all[all.length - 1].t) ? all.concat([data.forming]) : all;
    const pad = { l: 8, r: 64, t: 30, b: 18 };
    ctx.font = '11px Inter, "Segoe UI", system-ui, sans-serif'; ctx.textBaseline = 'middle';
    if (rows.length < 2) {
      ctx.fillStyle = COL.text; ctx.fillText('Waiting for candles of this pair from the server…', 16, h / 2);
      return { candles: 0, zones: 0, signals: 0 };
    }
    const slot = Math.max(5, Math.min(18, (w - pad.l - pad.r) / Math.min(rows.length + 3, 110)));
    const fit = Math.max(10, Math.floor((w - pad.l - pad.r) / slot) - 3);
    const view = rows.slice(-fit), n = view.length;
    let lo = Math.min(...view.map((c) => c.l)), hi = Math.max(...view.map((c) => c.h));
    const room = (hi - lo) * 0.08 || Math.abs(hi) * 1e-4 || 1e-4; lo -= room; hi += room;
    const X = (i) => pad.l + slot * (i + 0.5), Y = (p) => pad.t + (hi - p) / (hi - lo) * (h - pad.t - pad.b);
    const clampY = (p) => Math.max(pad.t, Math.min(h - pad.b, Y(p)));
    const at = new Map(view.map((c, i) => [c.t, i]));
    const first = view[0].t;
    const index = (t) => (at.has(t) ? at.get(t) : t < first ? 0 : n - 1);
    const dp = decimals(hi - lo), right = w - pad.r;

    ctx.lineWidth = 1; ctx.strokeStyle = COL.grid; ctx.fillStyle = COL.text;
    for (let k = 0; k <= 5; k++) {
      const p = lo + (hi - lo) * k / 5, y = Y(p);
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(right, y); ctx.stroke();
      ctx.fillText(p.toFixed(dp), right + 6, y);
    }

    // zones first, candles over them
    let zones = 0;
    for (const z of data.zones || []) {
      if ((z.t1 !== null && z.t1 < first) || z.lo > hi || z.hi < lo) continue;
      const x0 = X(index(z.t0)) - slot / 2, x1 = z.t1 === null ? right : X(index(z.t1)) + slot / 2;
      const y0 = clampY(z.hi), y1 = clampY(z.lo), col = z.kind === 'demand' ? (z.engulf ? COL.engulfDemand : COL.demand) : (z.engulf ? COL.engulfSupply : COL.supply);     // an engulfed candle: its own colour
      const open = z.t1 === null, traded = z.why === 'used';
      ctx.globalAlpha = open ? 0.13 : traded ? 0.08 : 0.03; ctx.fillStyle = col; ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
      ctx.globalAlpha = open || traded ? 0.95 : 0.35; ctx.strokeStyle = col; ctx.lineWidth = 1.5;
      ctx.setLineDash(open || traded ? [] : [3, 4]); ctx.strokeRect(x0, y0, x1 - x0, y1 - y0); ctx.setLineDash([]);
      if ((open || traded) && x1 - x0 > 48 && y1 - y0 > 9) { ctx.fillStyle = COL.label; ctx.fillText((z.engulf ? 'ENGULF ' : '') + (z.kind === 'demand' ? 'DEMAND' : 'SUPPLY'), x0 + 6, (y0 + y1) / 2); }
      ctx.globalAlpha = 1; zones++;
    }

    // the sideways box price is in now: only its two edges are traded
    const box = data.range;
    if (box && box.bottom < hi && box.top > lo) {
      const x0 = X(index(box.t0)) - slot / 2, y0 = clampY(box.top), y1 = clampY(box.bottom);
      ctx.globalAlpha = 0.95; ctx.strokeStyle = COL.mark; ctx.lineWidth = 1.5; ctx.strokeRect(x0, y0, right - x0, y1 - y0);
      ctx.fillStyle = COL.mark; ctx.fillText('SIDEWAYS', x0 + 6, y0 + 9); ctx.globalAlpha = 1;
    }

    // where the structure shifted, and the zigzag of swings
    ctx.strokeStyle = COL.line; ctx.lineWidth = 1; ctx.globalAlpha = 0.45; ctx.setLineDash([5, 4]);
    for (const b of data.breaks || []) {
      if (b.t < first) continue;
      ctx.beginPath(); ctx.moveTo(X(index(b.from)), Y(b.price)); ctx.lineTo(X(index(b.t)), Y(b.price)); ctx.stroke();
    }
    ctx.setLineDash([]); ctx.globalAlpha = 0.9; ctx.strokeStyle = COL.level; ctx.lineWidth = 1.5;
    for (const v of data.levels || []) {                    // broken swing highs / lows price may come back to
      if (v.price > hi || v.price < lo) continue;
      const y = Y(v.price);
      ctx.beginPath(); ctx.moveTo(X(index(v.t)), y); ctx.lineTo(right, y); ctx.stroke();
      ctx.fillStyle = COL.level; ctx.fillText('LEVEL', right - 44, y - 8);
    }
    ctx.strokeStyle = COL.mark; ctx.setLineDash([2, 3]);
    for (const p of data.pins || []) {                      // the tip of a pin bar's wick: open until a candle fills it
      if (p.price > hi || p.price < lo || (p.t1 !== null && p.t1 < first)) continue;
      const x0 = X(index(p.t)), x1 = p.t1 === null ? right : X(index(p.t1)), y = Y(p.price);
      ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(x1, y); ctx.stroke();
      ctx.fillStyle = COL.mark; ctx.fillText(p.t1 === null ? 'PIN WICK OPEN' : 'FILLED', x0 + 4, p.dir > 0 ? y + 9 : y - 9);
    }
    ctx.setLineDash([]);
    ctx.strokeStyle = COL.line; ctx.lineWidth = 1; ctx.globalAlpha = 0.7;
    const zz = zigzag((data.swings || []).filter((s) => s.t >= first));
    if (zz.length > 1) { ctx.beginPath(); zz.forEach((s, i) => (i ? ctx.lineTo(X(index(s.t)), Y(s.price)) : ctx.moveTo(X(index(s.t)), Y(s.price)))); ctx.stroke(); }
    ctx.globalAlpha = 1;

    const bw = Math.max(2, Math.floor(slot * 0.68));
    view.forEach((c, i) => {
      const col = c.c >= c.o ? COL.up : COL.dn, x = X(i);
      ctx.strokeStyle = col; ctx.fillStyle = col; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x, Y(c.h)); ctx.lineTo(x, Y(c.l)); ctx.stroke();
      ctx.fillRect(x - bw / 2, Y(Math.max(c.o, c.c)), bw, Math.max(1, Y(Math.min(c.o, c.c)) - Y(Math.max(c.o, c.c))));
    });

    // how long the wick is, in bodies, at the tip of each long one (clear of the CALL / PUT word on a signal candle)
    const called = new Set((data.signals || []).map((s) => `${s.t}${s.dir}`));
    ctx.font = '10px Inter, "Segoe UI", system-ui, sans-serif';
    for (const m of wickMarks(view)) {
      const c = view[m.i], upper = m.side > 0, extra = called.has(`${c.t}${upper ? 'PUT' : 'CALL'}`) ? 13 : 0;
      ctx.fillStyle = COL[m.tone]; ctx.fillText(m.text, X(m.i) - 12, upper ? Y(c.h) - 9 - extra : Y(c.l) + 9 + extra);
    }
    ctx.font = '11px Inter, "Segoe UI", system-ui, sans-serif';

    // the signal candles, boxed in yellow the way the trader marks them
    let signals = 0;
    for (const s of data.signals || []) {
      if (!at.has(s.t)) continue;
      const i = at.get(s.t), c = view[i], x = X(i) - slot / 2 - 2, y = Y(c.h) - 4, ht = Y(c.l) - Y(c.h) + 8, call = s.dir === 'CALL';
      ctx.strokeStyle = COL.mark; ctx.lineWidth = 2; ctx.strokeRect(x, y, slot + 4, ht);
      ctx.fillStyle = call ? COL.up : COL.dn; ctx.font = 'bold 11px Inter, "Segoe UI", system-ui, sans-serif';
      ctx.fillText(call ? '▲ CALL' : '▼ PUT', x - 8, call ? y + ht + 10 : y - 9);
      ctx.font = '11px Inter, "Segoe UI", system-ui, sans-serif'; signals++;
    }

    const last = view[n - 1].c, ly = Y(last);
    ctx.strokeStyle = COL.price; ctx.setLineDash([4, 4]); ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(0, ly); ctx.lineTo(right, ly); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = COL.price; ctx.fillRect(right + 1, ly - 9, pad.r - 2, 18); ctx.fillStyle = '#fff'; ctx.fillText(last.toFixed(dp), right + 6, ly);
    return { candles: n, zones, signals };
  }

  const tfText = (s) => (s >= 60 && s % 60 === 0 ? s / 60 + ' min' : s + ' s');

  /** How many candles are missing between the first and the last of a list. */
  function holes(rows, tf) {
    let n = 0;
    for (let i = 1; i < rows.length; i++) n += Math.max(0, Math.round((rows[i].t - rows[i - 1].t) / tf) - 1);
    return n;
  }

  /** The overlay on a page. The candles come from the tab's own candle book (book.js), so they are what Quotex's chart holds and move with every tick; the server is asked
   *  for the zones on them each time a candle ends. send(message) -> the background's answer. onClose() is called when the ✕ is pressed. */
  function create(doc, win, send, onClose, book) {
    let host = null, canvas = null, title = null, note = null, on = false, symbol = null, tf = null, why = '', busy = false, timer = 0;
    let marks = null, marked = '', retryAt = 0, data = null;

    function mount() {
      host = doc.createElement('div'); host.id = 'tzb-preview';
      const root = host.attachShadow({ mode: 'open' });
      root.innerHTML = '<style>:host{all:initial}.p{position:fixed;z-index:2147482000;overflow:hidden;border:1px solid rgba(139,123,255,.55);border-radius:10px;background:#0f1424;font:12px Inter,"Segoe UI",system-ui,sans-serif;color:#e8ebf2}'
        + 'canvas{display:block;width:100%;height:100%}.bar{position:absolute;left:10px;right:8px;top:5px;display:flex;gap:10px;align-items:center;pointer-events:none;white-space:nowrap}'
        + '.t{font-weight:600}.n{color:#f5b942;overflow:hidden;text-overflow:ellipsis}.x{margin-left:auto;pointer-events:auto;cursor:pointer;border:0;border-radius:6px;background:rgba(255,255,255,.1);color:#fff;padding:2px 9px;font:inherit}</style>'
        + '<div class="p"><canvas data-tzb="1"></canvas><div class="bar"><span class="t"></span><span class="n"></span><button class="x" title="Close the preview">✕ Quotex chart</button></div></div>';
      canvas = root.querySelector('canvas'); title = root.querySelector('.t'); note = root.querySelector('.n');
      root.querySelector('.x').addEventListener('click', () => { set(false); if (onClose) onClose(); });
      doc.documentElement.appendChild(host);
    }

    /** The candles as they are now: the finished ones and the running one. */
    function read() {
      const rows = symbol && tf && book ? book.candles(symbol, tf, 700) : [];
      const now = rows.length ? book.now(symbol) : 0;
      const closed = rows.filter((c) => c.t + tf <= now), forming = rows.find((c) => c.t + tf > now) || null;
      return { closed, forming };
    }

    function paint() {
      if (!on || !host) return;
      const box = canvas.parentNode, r = chartRect(doc, win), ratio = win.devicePixelRatio || 1;
      box.style.left = r.x + 'px'; box.style.top = r.y + 'px'; box.style.width = r.w + 'px'; box.style.height = r.h + 'px';
      const { closed, forming } = read(), missing = tf ? holes(closed.slice(-110), tf) : 0;
      data = { ...(marks || {}), candles: closed, forming };
      title.textContent = `${symbol ? symbol.replace(/_otc$/i, ' OTC') : 'pair unknown'} · ${tf ? tfText(tf) : 'timeframe unknown'} · Structure Shift Zones`;
      note.textContent = !symbol || !tf ? 'the pair or the chart timeframe cannot be read from the page yet'
        : !closed.length && !forming ? 'no candles from this chart yet - press F5 on this tab'
          : why || (missing ? `${missing} candle${missing === 1 ? '' : 's'} missing from what Quotex sent - press F5 on this tab` : closed.length < 30 ? `only ${closed.length} candles known - signals need 30` : '');
      const ctx = canvas.getContext && canvas.getContext('2d');
      if (!ctx) return;
      const cw = Math.round(r.w * ratio), ch = Math.round(r.h * ratio);
      if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      draw(ctx, data, r.w, r.h);
    }

    /** Ask for the zones when the finished candles changed (a candle ended, or history arrived). */
    async function analyse() {
      if (!on || busy || Date.now() < retryAt) return;
      const { closed } = read();
      if (closed.length < 2) return;
      const want = symbol + '|' + tf, stamp = `${want}|${closed.length}|${closed[0].t}|${closed[closed.length - 1].t}|${closed[closed.length - 1].c}`;
      if (stamp === marked) return;
      busy = true;
      try {
        const res = await send({ t: 'chart', symbol, tf, candles: closed.slice(-650).map((c) => [c.t, c.o, c.h, c.l, c.c]) });
        if (!on || want !== symbol + '|' + tf) return;                  // the pair changed while the answer was on its way
        if (!res) why = 'the extension did not answer - reload this tab';
        else if (!res.ok) why = res.why || res.err || 'no answer from the server';
        else { marks = { zones: res.zones, signals: res.signals, swings: res.swings, breaks: res.breaks, levels: res.levels, pins: res.pins, range: res.range }; marked = stamp; why = ''; }
        if (why) retryAt = Date.now() + 3000;
        paint();
      } finally { busy = false; }
    }

    const refresh = () => { paint(); return analyse(); };

    /** What is on the Quotex page now; a change is shown at once, not at the next turn. */
    function update(sym, t) {
      if (sym === symbol && t === tf) return;
      symbol = sym; tf = t; marks = null; marked = ''; why = ''; retryAt = 0;
      if (on) refresh();
    }

    function set(value) {
      const next = !!value;
      if (next === on) return;
      on = next;
      if (on) {
        mount(); refresh();
        timer = win.setInterval(() => { if (!doc.hidden) refresh(); }, EVERY);
      } else {
        win.clearInterval(timer); timer = 0; marks = null; marked = ''; why = ''; retryAt = 0;
        if (host) host.remove(); host = null;
      }
    }

    return { set, update, isOn: () => on, refresh };
  }

  const api = { chartRect, draw, create, zigzag, holes };
  if (typeof window !== 'undefined') window.TZB_PREVIEW = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
