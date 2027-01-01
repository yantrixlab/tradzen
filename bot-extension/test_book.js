// The candle book (book.js) and the relay that feeds it and the server (feed-relay.js).   node test_book.js
const assert = require('assert');
const vm = require('vm');
const fs = require('fs');
const { create } = require('./book.js');

const T0 = 1700000100;                                     // a multiple of 15, 60 and 300
const row = (t, o, c, tf = 15) => [t, o, c, Math.max(o, c) + 0.1, Math.min(o, c) - 0.1, 20, t + tf - 1];
const stream = (book, asset, from, to, price = (s) => 10 + (s % 10) / 100) => { for (let s = from; s <= to; s++) book.tick(asset, s + 0.2, price(s)); };
const times = (rows) => rows.map((c) => (c.t - T0));

// ---- every tick builds the candle it belongs to; no candle is missing while ticks run
let b = create();
stream(b, 'A_otc', T0, T0 + 74);
assert.deepStrictEqual(create().candles('A_otc', 15), [], 'nothing is known of a pair that sent nothing');
let got = b.candles('A_otc', 15);
assert.deepStrictEqual(times(got), [0, 15, 30, 45, 60], 'ticks seen before this timeframe was asked for are folded in');
assert(got.every((c) => c.ok));
assert.deepStrictEqual([got[0].o, got[0].c, got[0].h, got[0].l].map((x) => +x.toFixed(2)), [10, 10.04, 10.09, 10]);

// ---- history + its raw ticks + live ticks: one series without a hole, the running candle included
b = create();
const hist = [0, 15, 30, 45].map((s) => row(T0 + s, 1 + s / 100, 1.05 + s / 100));
const raw = []; for (let s = 50; s < 97; s++) raw.push([T0 + s + 0.5, 2 + (s % 5) / 10]);       // the last minutes as ticks, overlapping the finished candles
b.history('A_otc', 15, hist, raw);
stream(b, 'A_otc', T0 + 97, T0 + 112, () => 3);
got = b.candles('A_otc', 15);
assert.deepStrictEqual(times(got), [0, 15, 30, 45, 60, 75, 90, 105]);
assert(got.every((c) => c.ok), JSON.stringify(got));
assert.deepStrictEqual([got[1].o, got[1].c], [1.15, 1.2], 'a finished candle is Quotex\'s own');
assert.strictEqual(got[6].c, 3, 'the candle that spans history and live ticks takes the newest price');
assert.strictEqual(got[6].o, 2, 'and keeps the open of its first tick');

// ---- a candle seen from the middle, or with a hole in its ticks, is marked and never offered to the server
b = create();
b.history('B_otc', 60, [], []);
stream(b, 'B_otc', T0 + 40, T0 + 59);                                                          // starts mid-candle
stream(b, 'B_otc', T0 + 60, T0 + 119);
stream(b, 'B_otc', T0 + 120, T0 + 130); stream(b, 'B_otc', T0 + 170, T0 + 250);                  // a 40 s outage
got = b.candles('B_otc', 60);
assert.deepStrictEqual(got.map((c) => c.ok), [false, true, false, true, true]);
let heal = b.heal('B_otc', 60);
assert.deepStrictEqual(heal.rows.map((r) => r[0] - T0), [60, 180], 'only the candles seen from start to end');
stream(b, 'B_otc', T0 + 251, T0 + 310);
heal = b.heal('B_otc', 60);
assert.deepStrictEqual(heal.rows.map((r) => r[0] - T0), [60, 180, 240]);
assert.strictEqual(heal.k, 'h');
assert.strictEqual(b.heal('B_otc', 60), null, 'the same candles are offered once');
assert.strictEqual(b.heal('B_otc', 5), null, 'the server stores no 5 s candles');
// Quotex's own history of the same minutes repairs the marked ones
b.history('B_otc', 60, [row(T0, 9, 9.5, 60), row(T0 + 120, 9, 9.5, 60)], []);
got = b.candles('B_otc', 60);
assert(got.every((c) => c.ok), JSON.stringify(got.map((c) => c.ok)));
assert.strictEqual(got[0].o, 9, 'Quotex\'s open wins over the first tick we happened to see');

// ---- milliseconds, rubbish, and the size limit
b = create();
b.tick('C', (T0 + 1) * 1000, 5); b.tick('C', NaN, 5); b.tick('C', T0 + 2, -1); b.tick(null, T0, 1);
b.history('C', 15, [[1, 'x'], null], [[T0 + 3, 'y']]);
assert.deepStrictEqual(times(b.candles('C', 15)), [0]);
for (let i = 0; i < 1700; i++) b.history('C', 15, [row(T0 + 15 * i, 1, 1)], []);
assert.strictEqual(b.candles('C', 15, 5000).length, 1500);

// ---- the relay: everything goes into the book; the server gets the wanted pairs in full, others once a second, and the finished candles of the chart on screen
{
  const sent = [], listeners = [], wants = [];
  const win = { postMessage() {}, addEventListener: (t, f) => listeners.push(f) };
  win.window = win;
  const chrome = { runtime: { sendMessage: (m) => sent.push(m), onMessage: { addListener: (f) => wants.push(f) } } };
  const ctx = vm.createContext({ window: win, chrome, Date, Set, Map, Math, Number, Array });
  for (const f of ['book.js', 'feed-relay.js']) vm.runInContext(fs.readFileSync(__dirname + '/' + f, 'utf8'), ctx);
  const page = (items) => listeners.forEach((f) => f({ source: win, data: { __tzf: 2, items } }));
  const out = () => JSON.parse(JSON.stringify(sent.splice(0).flatMap((m) => m.items)));
  wants.forEach((f) => f({ tzfWant: ['A_otc'] }));
  page([{ k: 't', d: [0, 1, 2, 3, 8].flatMap((s) => [['A_otc', T0 + s, 1, 0], ['Z_otc', T0 + s, 2, 0]]) }]);
  let items = out();
  assert.strictEqual(items[0].d.filter((t) => t[0] === 'A_otc').length, 5, 'every tick of a wanted pair');
  assert.strictEqual(items[0].d.filter((t) => t[0] === 'Z_otc').length, 1, 'one tick of an unwanted pair');
  page([{ k: 'hr', asset: 'A_otc', period: 15, rows: [row(T0 - 30, 1, 1.1), row(T0 - 15, 1.1, 1.2)], ticks: [] }]);
  assert.deepStrictEqual(out(), [], 'the raw history stays in the browser');
  page([{ k: 'sel', asset: 'A_otc', period: 15 }]);
  items = out();
  assert.deepStrictEqual(items.map((i) => i.k), ['sel', 'h']);
  assert.deepStrictEqual(items[1].rows.map((r) => r[0] - T0), [-30, -15], 'the finished candles of the chart on screen');
  page([{ k: 't', d: Array.from({ length: 25 }, (_, s) => ['A_otc', T0 + 5 + s, 1.5, 0]) }]);
  items = out();
  assert.deepStrictEqual(items.find((i) => i.k === 'h').rows.map((r) => r[0] - T0), [-30, -15, 0], 'and again when the next candle has ended');
  assert.strictEqual(win.TZB_BOOK.candles('Z_otc', 15).length, 1, 'an unwanted pair is still built in full');
}

// ---- the names the page shows, as Quotex's codes
{ const n = create();
  n.names([[ 'XAUUSD_otc', 'Gold (OTC)', 'commodity', 86, true], ['BTCUSD_otc', 'Bitcoin (OTC)'], null, ['X']]);
  assert.deepStrictEqual([n.symbolOf('Gold (OTC)'), n.symbolOf('bitcoin otc'), n.symbolOf('Gold'), n.symbolOf('')], ['XAUUSD_otc', 'BTCUSD_otc', null, null]); }

// ---- a pair Quotex lists as closed
{ const n = create(), row = (c, name, open) => [c, name, 'currency', 90, open];
  n.names([row('A_otc', 'AAA/BBB (OTC)', false)]);
  assert.strictEqual(n.listedClosed('AAA/BBB (OTC)'), false, 'a list in which nothing is open was not understood');
  n.names([row('A_otc', 'AAA/BBB (OTC)', false), row('B_otc', 'Gold (OTC)', true)]);
  assert.deepStrictEqual([n.listedClosed('AAA/BBB (OTC)'), n.listedClosed('Gold (OTC)'), n.listedClosed('CCC/DDD')], [true, false, false]);
  n.tick('A_otc', Date.now() / 1000, 1.2);
  assert.strictEqual(n.listedClosed('AAA/BBB (OTC)'), false, 'its price has just arrived');
  n.names([row('A_otc', 'AAA/BBB (OTC)', true)]);
  assert.strictEqual(n.listedClosed('AAA/BBB (OTC)'), false, 'open again'); }

// ---- what Quotex never sent is taken from its chart on screen, and only when the two agree
const chartRow = (i, up = 0) => [T0 + 15 * i, 1 + i / 100 + up, 1.05 + i / 100 + up, 1.15 + i / 100 + up, 0.9 + i / 100 + up];      // [time, open, close, high, low]
const asSent = (i) => { const [t, o, c, h, l] = chartRow(i); return [t, o, c, h, l, 20, t + 14]; };
const holed = () => { const n = create(); n.history('F_otc', 15, [0, 1, 2, 3, 4].map(asSent), []); n.tick('F_otc', T0 + 15 * 20 + 7, 1.2); return n; };      // left the tab, came back mid-candle
const chart = (up) => Array.from({ length: 21 }, (_, i) => chartRow(i, i > 2 ? up || 0 : 0));
{ const n = holed();
  assert.strictEqual(n.candles('F_otc', 15).length, 6);
  assert.strictEqual(n.fill('F_otc', 15, chart()), true);
  const all = n.candles('F_otc', 15);
  assert.strictEqual(all.length, 21, 'the hole is gone');
  assert(all.slice(0, -1).every((c) => c.ok) && !all.at(-1).ok, 'the running candle is still the ticks\' own');
  assert.strictEqual(all.at(-1).c, 1.2);
  const offered = n.heal('F_otc', 15);
  assert(offered.rows.every((r) => r[0] < T0 + 15 * 5), 'what came from the chart is not offered to the server');
  n.history('F_otc', 15, [asSent(10)], []);
  assert(n.heal('F_otc', 15).rows.some((r) => r[0] === T0 + 150), 'once Quotex sends it, it is'); }
{ const n = holed();
  assert.strictEqual(n.fill('F_otc', 15, chart(0.5)), false, 'another chart, or another chart type');
  assert.strictEqual(n.fill('F_otc', 15, chart().slice(3)), false, 'too little in common to be sure');
  assert.strictEqual(n.fill('F_otc', 60, chart()), false, 'another timeframe');
  assert.strictEqual(n.fill('G_otc', 15, chart()), false, 'a pair nothing is known of');
  assert.strictEqual(n.candles('F_otc', 15).length, 6, 'and nothing changed'); }

// ---- the whole way: the chart object on the page (indicators.js) -> the relay -> the book
{
  const listeners = [], timers = [];
  const win = { addEventListener: (t, f) => t === 'message' && listeners.push(f), postMessage: (data) => listeners.forEach((f) => f({ source: win, data })) };
  win.window = win;
  const candles = Array.from({ length: 22 }, (_, i) => { const [time, o, c, h, l] = chartRow(i); return { time, enterValue: o, exitValue: c, maxValue: h, minValue: l }; });
  const plot = { assetSymbol: 'F_otc', pointsManager: { candles }, getXFromTime: () => 0 };
  const canvas = { isConnected: true, __reactFiber$x: { stateNode: { plot } } };
  const document = { body: {}, querySelector: () => null, querySelectorAll: (q) => (/canvas/.test(q) ? [canvas] : []), addEventListener() {} };
  const ctx = vm.createContext({ window: win, document, chrome: { runtime: { sendMessage() {}, onMessage: { addListener() {} } } }, localStorage: { getItem: () => null, setItem() {} },
    MutationObserver: class { observe() {} }, requestAnimationFrame() {}, setInterval: (f) => timers.push(f), Date, Set, Map, Math, Number, Array, Object });
  for (const f of ['book.js', 'feed-relay.js', 'indicators-core.js', 'indicators.js']) vm.runInContext(fs.readFileSync(__dirname + '/' + f, 'utf8'), ctx);
  win.TZB_BOOK.history('F_otc', 15, [0, 1, 2, 3, 4].map(asSent), []);
  win.TZB_BOOK.tick('F_otc', T0 + 15 * 21 + 7, 1.3);
  timers.forEach((f) => f());
  assert.strictEqual(win.TZB_BOOK.candles('F_otc', 15).length, 22, 'every candle the chart shows');
}

console.log('book.js: all tests passed');
