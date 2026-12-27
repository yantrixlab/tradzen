// Tests for preview.js: what it draws (a recording canvas), where it puts itself, and how it counts missing candles.   node test_preview.js
const assert = require('assert');
const P = require('./preview.js');

function recorder() {
  const calls = [];
  const ctx = new Proxy({}, {
    get: (t, k) => (k in t ? t[k] : (...a) => { calls.push([k, a, { fill: t.fillStyle, stroke: t.strokeStyle }]); }),
    set: (t, k, v) => { t[k] = v; return true; },
  });
  return { ctx, calls, texts: () => calls.filter((c) => c[0] === 'fillText').map((c) => c[1][0]) };
}

const candle = (i, o, c) => ({ t: 1000 + 15 * i, o, h: Math.max(o, c) + 0.02, l: Math.min(o, c) - 0.02, c });
const candles = Array.from({ length: 60 }, (_, i) => candle(i, 10 + (i % 10) / 100, 10 + ((i + 1) % 10) / 100));
const data = {
  have: 60, candles, forming: candle(60, 10, 10.05),
  zones: [{ kind: 'demand', lo: 9.99, hi: 10.03, t0: candles[5].t, born: candles[9].t, t1: null, why: null },
    { kind: 'supply', lo: 10.07, hi: 10.1, t0: candles[10].t, born: candles[20].t, t1: candles[40].t, why: 'used' },
    { kind: 'supply', lo: 99, hi: 100, t0: candles[1].t, born: candles[2].t, t1: null, why: null }],          // far off the chart: not drawn
  signals: [{ t: candles[40].t, dir: 'PUT' }, { t: 5, dir: 'CALL' }],                                          // the second is older than what is shown
  swings: [{ t: candles[12].t, kind: 'high', price: 10.1 }, { t: candles[30].t, kind: 'low', price: 9.99 }],
  breaks: [{ t: candles[20].t, from: candles[12].t, price: 10.1, dir: 1 }],
};

// ---- the whole picture
let r = recorder();
assert.deepStrictEqual(P.draw(r.ctx, data, 1200, 600), { candles: 61, zones: 2, signals: 1 }, 'the running candle counts, the zone outside the prices does not');
assert(r.texts().includes('DEMAND') && r.texts().includes('SUPPLY') && r.texts().includes('▼ PUT') && !r.texts().includes('▲ CALL'), r.texts().join());
const yellow = r.calls.filter((c) => c[0] === 'strokeRect' && c[2].stroke === '#ffe600');
assert.strictEqual(yellow.length, 1, 'the signal candle is boxed in yellow');
assert(r.texts().includes(data.forming.c.toFixed(3)) || r.texts().some((t) => String(t).startsWith('10.05')), 'the last price is the running candle: ' + r.texts().join());

// ---- a zone marked by an engulfed candle has its own colour
r = recorder();
P.draw(r.ctx, { ...data, zones: [{ ...data.zones[0], engulf: true }, { kind: 'supply', lo: 10.07, hi: 10.1, t0: candles[10].t, born: candles[11].t, t1: null, why: null, engulf: true }] }, 1200, 600);
const edges = r.calls.filter((c) => c[0] === 'strokeRect').map((c) => c[2].stroke);
assert(edges.includes('#00d5ff') && edges.includes('#ff9500') && !edges.includes('#22ff55') && !edges.includes('#ff1f8f'), edges.join());

// ---- swing levels price may come back to are drawn as lines
r = recorder();
P.draw(r.ctx, { ...data, levels: [{ t: candles[30].t, price: 10.05, dir: -1 }, { t: candles[30].t, price: 99, dir: -1 }] }, 1200, 600);
assert.strictEqual(r.texts().filter((x) => x === 'LEVEL').length, 1, 'one line on the chart, the far one left out');

// ---- the sideways box price is in
r = recorder();
P.draw(r.ctx, { ...data, range: { top: 10.08, bottom: 10.01, t0: candles[30].t } }, 1200, 600);
assert(r.texts().includes('SIDEWAYS'), r.texts().join());
r = recorder();
P.draw(r.ctx, { ...data, range: null }, 1200, 600);
assert(!r.texts().includes('SIDEWAYS'));

// ---- a pin bar's wick, open and filled
r = recorder();
P.draw(r.ctx, { ...data, pins: [{ t: candles[30].t, t1: null, price: 10.05, dir: 1 }, { t: candles[20].t, t1: candles[25].t, price: 10.04, dir: -1 }, { t: candles[20].t, t1: null, price: 99, dir: 1 }] }, 1200, 600);
assert(r.texts().includes('PIN WICK OPEN') && r.texts().includes('FILLED'), r.texts().join());
assert.strictEqual(r.texts().filter((x) => x === 'PIN WICK OPEN').length, 1, 'the far one is left out');

// ---- a narrow chart shows the newest candles only
r = recorder();
const small = P.draw(r.ctx, data, 300, 300);
assert(small.candles < 61 && small.candles >= 10, JSON.stringify(small));

// ---- nothing to show yet
r = recorder();
assert.deepStrictEqual(P.draw(r.ctx, { candles: [] }, 800, 400), { candles: 0, zones: 0, signals: 0 });
assert(/Waiting for candles/.test(r.texts().join()));
assert.deepStrictEqual(P.draw(recorder().ctx, null, 800, 400).candles, 0);

// ---- the zigzag alternates: of two highs in a row the higher stays
assert.deepStrictEqual(P.zigzag([{ kind: 'high', price: 1 }, { kind: 'high', price: 2 }, { kind: 'low', price: 0.5 }, { kind: 'low', price: 0.7 }, { kind: 'high', price: 3 }]).map((s) => s.price), [2, 0.5, 3]);

// ---- where it sits: over the biggest canvas, below the pair tabs, left of the trade panel
const el = (left, top, width, height, extra = {}) => ({ getBoundingClientRect: () => ({ left, top, width, height, right: left + width, bottom: top + height }), getAttribute: () => null, ...extra });
const doc = { querySelectorAll: (s) => (s === 'canvas' ? [el(80, 60, 1400, 800), el(0, 0, 100, 40)] : [el(1500, 300, 150, 30, { value: '00:00:15' })]) };
assert.deepStrictEqual(P.chartRect(doc, { innerWidth: 1900, innerHeight: 900 }), { x: 80, y: 142, w: 1310, h: 718 });
assert.deepStrictEqual(P.chartRect({ querySelectorAll: () => [] }, { innerWidth: 1900, innerHeight: 900 }), { x: 96, y: 142, w: 1504, h: 718 }, 'no canvas found: a sensible default');

// ---- missing candles are counted, so the overlay can say so
assert.strictEqual(P.holes(candles, 15), 0);
assert.strictEqual(P.holes([...candles.slice(0, 10), ...candles.slice(13)], 15), 3);
assert.strictEqual(P.holes([], 15), 0);

// a long wick is measured at its tip: green from 3 bodies, red from 2; a short one says nothing
{
  const flat = Array.from({ length: 12 }, (_, i) => ({ t: 60 * i, o: 10, h: 10.11, l: 9.99, c: 10.1 }));
  flat.push({ t: 720, o: 10, h: 10.022, l: 9.9, c: 10.02 }, { t: 780, o: 10, h: 10.14, l: 9.998, c: 10.06 });         // lower wick 5 bodies, upper wick 1.3
  const w = recorder();
  P.draw(w.ctx, { candles: flat }, 800, 400);
  assert.deepStrictEqual(w.texts().filter((s) => s.endsWith('×')), ['5.0×']);
}

console.log('preview.js: all tests passed');
