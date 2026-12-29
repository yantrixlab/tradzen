/* Tradzen Bot - the chart indicators: what they are, whether each is on, and their arithmetic. Pure but for the on / off switches (the page's localStorage).
 * Loaded in both worlds: content.js lists them in the Indicators tab, indicators.js draws them on Quotex's chart. window.TZB_IND = { LIST, isOn, setOn, levels, zones, trendOf, wickOf }
 * A candle is Quotex's own: { time, enterValue, exitValue, maxValue, minValue }. */
(function (root) {
  'use strict';
  const LIST = [
    { id: 'levels', name: 'Major Levels', about: 'Support and resistance: prices the chart has turned at two times or more.' },
    { id: 'zones', name: 'Supply & Demand Zones', about: 'Areas price left in a strong move, and broken zones that changed sides, with the trend.' },
    { id: 'wicks', name: 'Wick Ratio', about: 'How many bodies long each long wick is. CALL / PUT where the bot’s wick rule trades it.' },
  ];
  const KEY = 'tzb.ind.';
  const read = (k) => { try { return root.localStorage.getItem(KEY + k) === '1'; } catch (_) { return false; } };
  const write = (k, v) => { try { root.localStorage.setItem(KEY + k, v ? '1' : '0'); } catch (_) { /* storage blocked: stays off */ } };
  const isOn = (id) => read(id), setOn = (id, v) => write(id, v);
  const average = (c) => c.reduce((s, k) => s + (k.maxValue - k.minValue), 0) / c.length;

  /** Swing highs and lows: candles that beat `span` candles on each side. Of two equal extremes the first counts, so a flat top is one swing. */
  function swingsOf(c, span) {
    const out = [];
    for (let i = span; i < c.length - span; i++) {
      let high = true, low = true;
      for (let j = i - span; j <= i + span; j++) {
        if (j === i) continue;
        if (j < i ? c[j].maxValue >= c[i].maxValue : c[j].maxValue > c[i].maxValue) high = false;
        if (j < i ? c[j].minValue <= c[i].minValue : c[j].minValue < c[i].minValue) low = false;
      }
      if (high) out.push({ i, high: true, price: c[i].maxValue, time: c[i].time });
      if (low) out.push({ i, high: false, price: c[i].minValue, time: c[i].time });
    }
    return out;
  }

  // ---------------------------------------------------------------- Major Levels
  /** `candles` oldest first, the running one last (it is left out). -> [{ price, touches, from, last }], strongest first. */
  function levels(candles, { span = 4, width = 0.8, most = 6 } = {}) {
    const c = (candles || []).slice(0, -1);
    if (c.length < span * 2 + 1) return [];
    const tol = width * average(c);
    const swings = swingsOf(c, span).sort((a, b) => a.price - b.price);
    const groups = [];
    for (const s of swings) {
      const g = groups[groups.length - 1];
      if (g && s.price - g[0].price <= tol) g.push(s); else groups.push([s]);      // measured from the group's lowest, so a group cannot creep
    }
    return groups.filter((g) => g.length > 1)
      .map((g) => ({ price: g.reduce((s, x) => s + x.price, 0) / g.length, touches: g.length, from: Math.min(...g.map((x) => x.time)), last: Math.max(...g.map((x) => x.time)) }))
      .sort((a, b) => b.touches - a.touches || b.last - a.last)
      .slice(0, most);
  }

  // ---------------------------------------------------------------- Supply & Demand
  /** 1 up, -1 down, 0 sideways: the last two swing highs and the last two swing lows both have to step the same way. */
  function trendOf(candles, span = 3) {
    const s = swingsOf((candles || []).slice(0, -1), span);
    const two = (high) => s.filter((x) => x.high === high).slice(-2);
    const h = two(true), l = two(false);
    if (h.length < 2 || l.length < 2) return 0;
    if (h[1].price > h[0].price && l[1].price > l[0].price) return 1;
    if (h[1].price < h[0].price && l[1].price < l[0].price) return -1;
    return 0;
  }

  /** A zone is the swing candle price left strongly: from its wick's tip to its body, when a close within `within` candles is `push` average ranges past the candle.
   *  A close through the far side breaks it: it then counts once for the other side (`flipped`), and a close back through drops it.
   *  -> [{ kind: 'demand' | 'supply', lo, hi, from, flipped, visits }], the `most` nearest the price on each side. */
  function zones(candles, { span = 3, within = 6, push = 2, most = 3 } = {}) {
    const c = (candles || []).slice(0, -1);
    if (c.length < span * 2 + 1) return [];
    const avg = average(c), found = [];
    for (const s of swingsOf(c, span)) {
      const k = c[s.i], demand = !s.high;
      const lo = demand ? k.minValue : Math.max(Math.min(k.enterValue, k.exitValue), k.maxValue - avg * 1.5);
      const hi = demand ? Math.min(Math.max(k.enterValue, k.exitValue), k.minValue + avg * 1.5) : k.maxValue;
      let left = -1;
      for (let j = s.i + 1; j <= s.i + within && j < c.length; j++) {
        if (demand ? c[j].exitValue >= k.maxValue + push * avg : c[j].exitValue <= k.minValue - push * avg) { left = j; break; }
      }
      if (left < 0) continue;
      let kind = demand ? 'demand' : 'supply', flipped = false, dead = false, visits = 0, inside = false;
      for (let j = left + 1; j < c.length; j++) {
        const broke = kind === 'demand' ? c[j].exitValue < lo : c[j].exitValue > hi;
        if (broke) {
          if (flipped) { dead = true; break; }
          kind = kind === 'demand' ? 'supply' : 'demand'; flipped = true; visits = 0; inside = true;
          continue;
        }
        const touch = c[j].minValue <= hi && c[j].maxValue >= lo;
        if (touch && !inside) visits++;
        inside = touch;
      }
      if (!dead) found.push({ kind, lo, hi, from: k.time, flipped, visits });
    }
    // the newest of overlapping zones of one kind stands for them; then the nearest to the price on each side
    const price = c[c.length - 1].exitValue, kept = [];
    for (const z of found.sort((a, b) => b.from - a.from)) if (!kept.some((o) => o.kind === z.kind && z.lo <= o.hi && z.hi >= o.lo)) kept.push(z);
    const gap = (z) => (price > z.hi ? price - z.hi : price < z.lo ? z.lo - price : 0);
    return ['demand', 'supply'].flatMap((kind) => kept.filter((z) => z.kind === kind).sort((a, b) => gap(a) - gap(b)).slice(0, most));
  }

  // ---------------------------------------------------------------- Wick Ratio
  const WICK_SHOW = 2, WICK_SIGNAL = 3;
  /** The longer wick of one candle in bodies, or null under WICK_SHOW. A candle with almost no body counts as 20+. Whether it is traded is not decided here: see callOf. */
  function wickOf(k, usual = 0) {
    const top = Math.max(k.enterValue, k.exitValue), bot = Math.min(k.enterValue, k.exitValue), up = k.maxValue - top, down = bot - k.minValue;
    const long = Math.max(up, down);
    if (!(long > 0) || k.maxValue - k.minValue < usual / 2) return null;           // a tiny candle says nothing
    const body = top - bot, times = body > long / 20 ? long / body : 20, upper = up >= down;
    if (times < WICK_SHOW - 1e-9) return null;
    return { upper, times, top, bot, body, text: times >= 20 ? '20×+' : `${(Math.floor(times * 10 + 1e-6) / 10).toFixed(1)}×` };
  }

  // CALL / PUT on the chart are the bot's own: the server says which candles the strategy's wick rule traded (the trend, the zones and the room are all its to judge),
  // content.js keeps the answer here and the drawing reads it. `calls` = [[candle time, its open, 'CALL' | 'PUT']], `tf` = their candle length in seconds.
  const CALLS = KEY + 'calls';
  const setCalls = (tf, calls) => { try { root.localStorage.setItem(CALLS, JSON.stringify({ tf, calls })); } catch (_) { /* storage blocked: ratios only */ } };
  function callsFor(tf) {
    try { const x = JSON.parse(root.localStorage.getItem(CALLS)); return x && x.tf === tf && Array.isArray(x.calls) ? x.calls : null; } catch (_) { return null; }
  }
  /** 'CALL' | 'PUT' | null for one candle of the chart. The open has to match too, so another pair's list marks nothing. */
  function callOf(calls, k, tf) {
    let best = null;
    for (const [t, o, dir] of calls || []) {
      const off = Math.abs(k.time - t);
      if (off <= tf && Math.abs(k.enterValue - o) <= Math.abs(o) * 1e-6 && (!best || off < best.off)) best = { off, dir };
    }
    return best ? best.dir : null;
  }

  const api = { LIST, isOn, setOn, levels, zones, trendOf, wickOf, average, WICK_SIGNAL, setCalls, callsFor, callOf };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TZB_IND = api;
})(typeof window !== 'undefined' ? window : globalThis);
