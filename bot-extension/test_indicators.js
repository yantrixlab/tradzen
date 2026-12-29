// node bot-extension/test_indicators.js
const assert = require('assert');
const I = require('./indicators-core.js');

const K = (i, o, c, h, l) => ({ time: i * 60, enterValue: o, exitValue: c, maxValue: h, minValue: l });
const flat = (path) => path.map((p, i) => K(i, p, p, p + 0.5, p - 0.5));

// ---- levels: a price that swings between 10 and 20, three times
const path = [];
for (let n = 0; n < 3; n++) path.push(10, 12, 14, 16, 18, 20, 18, 16, 14, 12);
path.push(10, 12, 14, 16, 15, 14);    // the last one is still running
const swinging = flat(path);
const lv = I.levels(swinging).sort((a, b) => a.price - b.price);
assert.deepStrictEqual(lv.map((l) => [l.price, l.touches]), [[9.5, 3], [20.5, 3]]);
assert.deepStrictEqual(I.levels(swinging.slice(0, 5)), [], 'too few candles');

// ---- zones: down to a low, a strong move away, then (second case) a close back under it
const up = flat([20, 19, 18, 17, 16]);
up.push(K(5, 15, 14, 15.2, 13));                       // the base
[16, 19, 22, 23, 24, 24].forEach((p, n) => up.push(K(6 + n, p - 1, p, p + 0.5, p - 1.5)));
let z = I.zones(up).filter((x) => x.kind === 'demand');
assert.deepStrictEqual(z.map((x) => [x.lo, x.hi, x.flipped]), [[13, 15, false]]);
const broken = up.concat([K(12, 20, 12, 20, 11), K(13, 12, 12, 12.5, 11.5)]);
const flips = I.zones(broken).filter((x) => x.lo === 13);
assert.deepStrictEqual(flips.map((x) => [x.kind, x.flipped]), [['supply', true]], 'a broken demand zone turns into supply');
const back = broken.concat([K(14, 12, 25, 25, 12), K(15, 25, 25, 25.5, 24.5)]);
assert.strictEqual(I.zones(back).filter((x) => x.lo === 13).length, 0, 'closed back through: gone');

// ---- trend
const rise = [];
[10, 12, 14, 16, 14, 13, 12, 14, 16, 18, 20, 18, 17, 16, 18, 20, 22, 24, 22, 21].forEach((p) => rise.push(p));
assert.strictEqual(I.trendOf(flat(rise)), 1);
assert.strictEqual(I.trendOf(flat(rise.map((p) => 40 - p))), -1);
assert.strictEqual(I.trendOf(swinging), 0);

// ---- wicks: the ratio and its side; CALL / PUT are not decided here
assert.strictEqual(I.wickOf(K(0, 10, 11, 14, 10)).upper, true);
assert.strictEqual(I.wickOf(K(0, 11, 10, 11, 7)).upper, false);
assert.strictEqual(I.wickOf(K(0, 10, 11, 13.5, 10)).text, '2.5×');
assert.strictEqual(I.wickOf(K(0, 10, 11, 12.5, 10)), null, 'under 2x is not marked');
assert.strictEqual(I.wickOf(K(0, 10, 10, 13, 10)).text, '20×+', 'no body');
assert.strictEqual(I.wickOf(K(0, 10, 11, 14, 10), 20), null, 'a tiny candle is left out');

// ---- on / off
const mem = {};
globalThis.localStorage = { getItem: (k) => mem[k] || null, setItem: (k, v) => { mem[k] = v; } };
// ---- CALL / PUT are the server's: a candle is marked when its time and open are in the list for this candle length
assert.strictEqual(I.callsFor(60), null, 'nothing read yet');
I.setCalls(60, [[120, 64.545, 'PUT'], [180, 64.6, 'CALL']]);
assert.strictEqual(I.callsFor(300), null, 'another candle length');
const calls = I.callsFor(60);
assert.strictEqual(I.callOf(calls, K(2, 64.545, 64.55, 64.56, 64.5), 60), 'PUT');
assert.strictEqual(I.callOf(calls, K(3, 64.6, 64.55, 64.66, 64.5), 60), 'CALL');
assert.strictEqual(I.callOf(calls, K(2, 1.2345, 1.2, 1.3, 1.1), 60), null, 'another pair: the open does not match');
assert.strictEqual(I.callOf(calls, K(9, 64.545, 64.55, 64.56, 64.5), 60), null, 'another time');
assert.strictEqual(I.isOn('levels'), false);
I.setOn('levels', true);
assert.strictEqual(I.isOn('levels'), true);
// ---- the manifest: Chrome injects a file only once per run_at, so a file listed for both worlds needs two different ones (else the page side silently gets nothing)
const scripts = require('./manifest.json').content_scripts, seen = new Map();
for (const s of scripts) for (const f of s.js) {
  const key = f + ' @ ' + s.run_at, world = s.world || 'ISOLATED';
  assert.ok(!seen.has(key) || seen.get(key) === world, key + ' is listed for both worlds');
  seen.set(key, world);
}
console.log('indicators: all passed');
