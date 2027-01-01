/* Tradzen Bot - the chart indicators: what they are, whether each is on, and their arithmetic. Pure but for the on / off switches (the page's localStorage).
 * Loaded in both worlds: content.js lists them in the Indicators tab, indicators.js draws them on Quotex's chart. window.TZB_IND = { LIST, isOn, setOn, levels, zones, trendOf, wickOf }
 * A candle is Quotex's own: { time, enterValue, exitValue, maxValue, minValue }. */
(function (root) {
  'use strict';
  const LIST = [
    { id: 'levels', name: 'Major Levels', about: 'Key support and resistance only, two a side at most: prices the chart turned at and then ran far from.' },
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
  /** Only the key levels. `candles` oldest first, the running one last (it is left out); the newest `window` are read.
   *  A turn counts when price then closed `away` average candles from it within `within` candles. Turns within `width` of each other are one level. It scores more for each such turn and
   *  the further price ran, for turning price from above AND from below, for being the high or the low of the newest `recent` candles, and for being recent; it loses for every time price has cut through it. Of those scoring `least` or more, the best
   *  `sides` above and below the price are kept, `apart` from each other. -> [{ price, touches, both, from, last, score }], strongest first. */
  function levels(candles, { span = 5, width = 1, away = 3, within = 15, sides = 2, apart = 3, flip = 2, cross = 2, fresh = 0.5, least = 4, window = 300, edge = 2, recent = 120 } = {}) {
    const c = (candles || []).slice(0, -1).slice(-window), n = c.length;
    if (n < span * 2 + 1) return [];
    const avg = average(c);
    if (!(avg > 0)) return [];
    const turns = [];
    for (const s of swingsOf(c, span)) {
      const after = c.slice(s.i + 1, s.i + 1 + within).map((k) => k.exitValue);
      const move = s.high ? s.price - Math.min(...after) : Math.max(...after) - s.price;
      if (move >= away * avg) turns.push({ ...s, ran: move / avg });
    }
    turns.sort((a, b) => a.price - b.price);
    const newest = c.slice(-recent), top = Math.max(...newest.map((k) => k.maxValue)), floor = Math.min(...newest.map((k) => k.minValue));
    const groups = [];
    for (const t of turns) {
      const g = groups[groups.length - 1];
      if (g && t.price - g[0].price <= width * avg) g.push(t); else groups.push([t]);      // measured from the group's lowest, so a group cannot creep
    }
    const found = [];
    for (const g of groups) {
      const price = g.reduce((s, x) => s + x.price * x.ran, 0) / g.reduce((s, x) => s + x.ran, 0);
      const first = Math.min(...g.map((x) => x.i)), last = Math.max(...g.map((x) => x.i)), both = g.some((x) => x.high) && g.some((x) => !x.high);
      let score = g.reduce((s, x) => s + Math.min(x.ran, 8), 0) / away * 2 + (both ? flip : 0), side = 0;
      if (g.some((x) => x.price === (x.high ? top : floor))) score += edge;               // the edge of the range everyone is looking at
      for (let i = first; i < n; i++) {
        const gap = c[i].exitValue - price;
        if (Math.abs(gap) <= 0.5 * avg) continue;
        if (side && Math.sign(gap) !== side) score -= cross;
        side = Math.sign(gap);
      }
      score *= 1 - fresh * (n - 1 - last) / n;
      if (score >= least) found.push({ price, touches: g.length, both, from: c[first].time, last: c[last].time, score });
    }
    found.sort((a, b) => b.score - a.score);
    const now = c[n - 1].exitValue;
    return [true, false].flatMap((above) => {
      const kept = [];
      for (const z of found) if (kept.length < sides && (z.price > now) === above && !kept.some((k) => Math.abs(z.price - k.price) < apart * avg)) kept.push(z);
      return kept;
    }).sort((a, b) => b.score - a.score);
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
