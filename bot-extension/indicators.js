/* Tradzen Bot - the indicators on Quotex's own chart, and their entries in Quotex's own Indicators panel.
 *
 * Runs in the page (MAIN world). Quotex draws the chart with WebGL, but the chart object hangs on the canvas's React component: it holds the candles and turns a price
 * or a time into a pixel. We only READ it, and draw on a see-through canvas of our own laid over the chart. Nothing is sent anywhere and no trade button is touched.
 * Quotex can change these internals at any time; then the drawings stop showing and nothing else happens. */
(function () {
  'use strict';
  const I = window.TZB_IND;
  if (!I || window.__tzbIndicators) return;
  window.__tzbIndicators = true;

  const RED = '#ff5c7a', GREEN = '#4be82f', YELLOW = '#c2f23a', GREY = '#8a94a8';
  const AXIS = 62;                                   // px at the chart's right edge taken by Quotex's price labels
  const locked = () => { try { return localStorage.getItem('tzb.ind.locked') === '1'; } catch (_) { return false; } };       // the bot is switched off for this user
  const active = () => (locked() ? [] : I.LIST.filter((d) => I.isOn(d.id)).map((d) => d.id));
  let plot = null, plotCanvas = null, overlay = null, stamp = '', found = { levels: [], zones: [], trend: 0, usual: 0 };

  // ---------------------------------------------------------------- Quotex's chart
  function findPlot() {
    if (plot && plotCanvas.isConnected && !plot.destroyed) return true;
    plot = null;
    for (const cv of document.querySelectorAll('canvas.plot, .chart-container canvas')) {
      const key = Object.keys(cv).find((k) => k.startsWith('__reactFiber'));
      for (let f = key && cv[key], i = 0; f && i < 20; f = f.return, i++) {
        const p = f.stateNode && f.stateNode.plot;
        if (p && p.pointsManager && typeof p.getXFromTime === 'function') { plot = p; plotCanvas = cv; return true; }
      }
    }
    return false;
  }

  function draw() {
    const on = active();
    if (!on.length || !findPlot()) { if (overlay) overlay.remove(); return; }
    const main = (plot.elements || []).find((e) => typeof e.drawCandle === 'function' && typeof e.getYFromValue === 'function');
    const candles = plot.pointsManager.candles;
    if (!main || !candles || candles.length < 3 || !(main.maxVal > main.minVal)) return;

    const closed = candles[candles.length - 2];
    const now = `${plot.assetSymbol}|${candles.length}|${candles[0].time}|${closed.time}`;
    if (now !== stamp) {
      stamp = now;
      found = { levels: I.levels(candles), zones: I.zones(candles), trend: I.trendOf(candles), usual: I.average(candles.slice(0, -1)) };
    }

    if (!overlay) {
      overlay = document.createElement('canvas');
      overlay.id = 'tzb-indicators';
      overlay.style.cssText = 'position:absolute;pointer-events:none';
    }
    if (overlay.previousSibling !== plotCanvas) plotCanvas.after(overlay);        // beside Quotex's canvas, so its menus and popups stay above the drawings
    const w = plotCanvas.clientWidth, h = plotCanvas.clientHeight, ratio = window.devicePixelRatio || 1;
    Object.assign(overlay.style, { left: plotCanvas.offsetLeft + 'px', top: plotCanvas.offsetTop + 'px', width: w + 'px', height: h + 'px' });
    if (overlay.width !== Math.round(w * ratio) || overlay.height !== Math.round(h * ratio)) { overlay.width = Math.round(w * ratio); overlay.height = Math.round(h * ratio); }

    const ctx = overlay.getContext('2d');
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const bottom = main.height || h, right = w - AXIS;
    ctx.save();
    ctx.beginPath(); ctx.rect(0, 0, right, bottom); ctx.clip();                   // never over the price axis or the panels under the chart
    const view = { ctx, candles, right, bottom, digits: plot.currentDigit, price: candles[candles.length - 1].exitValue, y: (p) => main.getYFromValue(p), x: (t) => plot.getXFromTime(t) };
    const notes = [];
    if (on.includes('zones')) notes.push(drawZones(view));
    if (on.includes('levels')) notes.push(drawLevels(view));
    if (on.includes('wicks')) notes.push(drawWicks(view));
    ctx.font = '600 11px Roboto, system-ui, sans-serif';
    ctx.textBaseline = 'bottom';
    notes.forEach((note, i) => {                                                  // bottom right: Quotex's toolbar covers the left
      const wide = ctx.measureText(note).width, x = right - wide - 4, y = bottom - 6 - 14 * i;
      ctx.fillStyle = 'rgba(28,31,45,.85)'; ctx.fillRect(x - 4, y - 13, wide + 8, 14);       // so a line behind does not strike the words out
      ctx.fillStyle = GREY; ctx.fillText(note, x, y);
    });
    ctx.restore();
  }

  const label = (ctx, text, x, y) => ctx.fillText(text, x - ctx.measureText(text).width, y);

  function drawZones({ ctx, right, bottom, price, y, x }) {
    ctx.font = '600 10px Roboto, system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    let shown = 0;
    for (const z of found.zones) {
      const y0 = y(z.hi), y1 = y(z.lo);
      if (y1 < 0 || y0 > bottom) continue;
      const x0 = Math.max(0, Math.min(right - 90, x(z.from) || 0)), col = z.kind === 'demand' ? GREEN : RED;
      ctx.fillStyle = col; ctx.globalAlpha = 0.13; ctx.fillRect(x0, y0, right - x0, y1 - y0);
      ctx.globalAlpha = 0.6; ctx.strokeStyle = col; ctx.lineWidth = 1; ctx.strokeRect(x0, y0, right - x0, y1 - y0);
      ctx.globalAlpha = 1;
      const withTrend = found.trend === (z.kind === 'demand' ? 1 : -1);
      const text = `${z.kind.toUpperCase()}${z.flipped ? ' (flipped)' : ''}${withTrend ? ' · with trend' : ''}${z.visits ? ` · tested ${z.visits}×` : ' · fresh'}`;
      ctx.fillText(text, x0 + 6, (y0 + y1) / 2);
      shown++;
    }
    const trend = found.trend > 0 ? 'up-trend' : found.trend < 0 ? 'down-trend' : 'sideways';
    const off = found.zones.length - shown;
    return `Zones: ${shown} shown${off ? `, ${off} off screen` : ''} · ${trend}`;
  }

  function drawLevels({ ctx, right, bottom, digits, price, y, x }) {
    ctx.font = '600 11px Roboto, system-ui, sans-serif';
    ctx.textBaseline = 'bottom';
    let shown = 0;
    for (const level of found.levels) {
      const at = y(level.price);
      if (!(at > 14 && at < bottom)) continue;
      const x0 = Math.max(0, Math.min(right - 120, x(level.from) || 0)), side = level.price > price ? 'R' : 'S';
      ctx.strokeStyle = ctx.fillStyle = side === 'R' ? RED : GREEN;
      // a level is an area, not one price: a see-through band a quarter of a usual candle each way, 4 to 10 px
      const half = Math.max(4, Math.min(10, Math.abs(y(level.price - found.usual / 4) - at)));
      ctx.globalAlpha = 0.14; ctx.fillRect(x0, at - half, right - x0, half * 2);
      ctx.globalAlpha = 0.35; ctx.fillRect(x0, at - half, right - x0, 1); ctx.fillRect(x0, at + half - 1, right - x0, 1);
      ctx.globalAlpha = 1;
      ctx.lineWidth = Math.min(3, level.touches);
      ctx.beginPath(); ctx.moveTo(x0, at); ctx.lineTo(right, at); ctx.stroke();
      label(ctx, `${side} ${level.price.toFixed(digits)} ×${level.touches}${level.both ? ' ⇅' : ''}`, right - 4, at - half - 1);
      shown++;
    }
    const off = found.levels.length - shown;
    return found.levels.length ? `Levels: ${shown} shown${off ? `, ${off} off screen` : ''}` : 'Levels: no strong level right now';
  }

  /** Bands of one body each, from the body out to the wick's tip, fading; the ratio at the tip, and CALL / PUT under or over it where the bot's wick rule traded the candle. */
  function drawWicks({ ctx, candles, right, y, x }) {
    const last = candles.length - 1, step = Math.abs(x(candles[last].time) - x(candles[last - 1].time)), wide = Math.max(3, step * 0.8);
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'center';
    const tf = candles[last].time - candles[last - 1].time, calls = I.callsFor(tf);
    let signals = 0;
    for (let i = 0; i <= last; i++) {
      const cx = x(candles[i].time);
      if (!(cx > -wide && cx < right)) continue;
      const m = I.wickOf(candles[i], found.usual);
      if (!m) continue;
      const tip = m.upper ? candles[i].maxValue : candles[i].minValue, from = m.upper ? m.top : m.bot, way = m.upper ? 1 : -1;
      const bands = Math.min(20, Math.ceil(m.times)), size = m.body || Math.abs(tip - from) / bands;
      ctx.fillStyle = '#fff';
      for (let n = 0; n < bands; n++) {
        const a = from + way * size * n, b = way > 0 ? Math.min(tip, a + size) : Math.max(tip, a - size);
        ctx.globalAlpha = Math.max(0.1, 0.4 - n * 0.08);
        ctx.fillRect(cx - wide / 2, Math.min(y(a), y(b)), wide, Math.max(1, Math.abs(y(a) - y(b)) - 1));
      }
      ctx.globalAlpha = 1;
      const tone = m.times >= I.WICK_SIGNAL ? GREEN : m.times >= 2.5 ? YELLOW : RED, out = m.upper ? -1 : 1;
      if (step < 14) continue;                                                     // zoomed out too far for words
      ctx.font = '700 10px Roboto, system-ui, sans-serif';
      ctx.fillStyle = tone;
      ctx.fillText(m.text, cx, y(tip) + out * 9);
      const call = i < last ? I.callOf(calls, candles[i], tf) : null;
      if (call) {
        ctx.fillStyle = call === 'CALL' ? GREEN : RED;
        ctx.fillText(call === 'CALL' ? '▲ CALL' : '▼ PUT', cx, y(tip) + out * 21);
        signals++;
      }
    }
    ctx.textAlign = 'start';
    return calls ? `Wicks: ${signals} signal${signals === 1 ? '' : 's'} on screen` : 'Wicks: CALL / PUT show once the bot has read this chart';
  }

  // ---------------------------------------------------------------- the chart's candles, for the bot's own candle book
  let sent = '', sentAt = 0;
  /** What the chart holds, finished candles only: the book takes from it what Quotex's messages did not bring (a tab left and opened again leaves a hole). */
  function share() {
    if (locked() || !findPlot()) return;
    const all = plot.pointsManager.candles;
    if (!all || all.length < 5 || typeof plot.assetSymbol !== 'string') return;
    const steps = {};
    for (let i = Math.max(1, all.length - 30); i < all.length; i++) { const d = Math.round(all[i].time - all[i - 1].time); if (d > 0) steps[d] = (steps[d] || 0) + 1; }
    const tf = +Object.keys(steps).sort((a, b) => steps[b] - steps[a])[0];
    const key = `${plot.assetSymbol}|${tf}|${all.length}|${all[0].time}|${all[all.length - 2].time}`;
    if (!tf || (key === sent && Date.now() - sentAt < 5000)) return;
    sent = key; sentAt = Date.now();
    window.postMessage({ __tzc: 1, asset: plot.assetSymbol, tf, rows: all.slice(-701, -1).map((k) => [k.time, k.enterValue, k.exitValue, k.maxValue, k.minValue]) }, '*');
  }
  setInterval(() => { try { share(); } catch (_) { plot = null; } }, 500);          // never break the page

  // ---------------------------------------------------------------- the entries in Quotex's Indicators panel
  const mine = () => document.querySelector('[data-tzb-indicators]');
  let painted = '';
  function paintPanel() {
    const box = mine();
    if (!box) return;
    for (const li of box.querySelectorAll('li')) {
      const d = I.LIST.find((x) => x.id === li.dataset.id), on = I.isOn(d.id);
      li.textContent = (on ? '● ' : '○ ') + d.name;
      li.style.color = on ? GREEN : '';
      li.setAttribute('aria-pressed', String(on));
    }
  }

  /** Put our block above "Trend indicators", built like Quotex's own blocks so it takes their look. */
  function addToPanel() {
    if (mine() || locked()) return;
    const title = Array.from(document.querySelectorAll('p')).find((p) => /^trend indicators$/i.test(p.textContent.trim()));
    const block = title && title.parentElement, list = block && block.querySelector('ul'), sample = list && list.querySelector('li');
    if (!sample) return;
    const make = (tag, like, text) => { const el = document.createElement(tag); el.className = like.className; if (text) el.textContent = text; return el; };
    const box = make('div', block), ul = make('ul', list);
    box.setAttribute('data-tzb-indicators', '1');
    for (const d of I.LIST) {
      const li = make('li', sample, d.name);
      li.dataset.id = d.id;
      li.title = d.about;
      li.tabIndex = 0;
      li.setAttribute('role', 'button');
      const flip = () => { I.setOn(d.id, !I.isOn(d.id)); paintPanel(); };
      li.addEventListener('click', flip);
      li.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); flip(); } });
      ul.append(li);
    }
    box.append(make('p', title, 'Tradzen indicators'), ul);
    block.before(box);
    paintPanel();
  }

  // "Delete all" removes ours too, like any other indicator
  document.addEventListener('click', (e) => {
    const b = e.target.closest && e.target.closest('button');
    if (b && /^delete all$/i.test(b.textContent.trim())) I.LIST.forEach((d) => I.setOn(d.id, false));
  }, true);

  let queued = false;
  new MutationObserver(() => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; addToPanel(); });
  }).observe(document.body, { childList: true, subtree: true });
  addToPanel();

  // every frame, so the drawings follow scrolling and zooming
  (function frame() {
    try {
      const state = active().join();
      if (state !== painted) { painted = state; paintPanel(); }                  // switched in the bot's Indicators tab
      draw();
    } catch (_) { if (overlay) overlay.remove(); plot = null; }                   // never break the page
    requestAnimationFrame(frame);
  })();
})();
