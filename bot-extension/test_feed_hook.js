// feed-hook.js (the bot's own market-data tap): prices, chart history built from the raw ticks, the pair on screen and the account number - and nothing private.
// Run: node test_feed_hook.js
const vm = require('vm');
const fs = require('fs');
const assert = require('assert');

class MockWS {
  constructor(url) { this.url = url; this.l = {}; this.sent = []; }
  addEventListener(t, f) { (this.l[t] = this.l[t] || []).push(f); }
  send(d) { this.sent.push(d); }
  emit(t, ev) { (this.l[t] = this.l[t] || []).forEach((f) => f(ev)); }
}
function boot(extra = {}) {
  const posted = [], listeners = [];
  const win = { WebSocket: MockWS, postMessage: (m) => posted.push(m), addEventListener: (t, f) => listeners.push([t, f]), ...extra };
  win.window = win;
  const ctx = vm.createContext({ window: win, globalThis: win, TextDecoder, TextEncoder, Uint8Array, ArrayBuffer, Blob, console, Date, Promise, Set, Map, JSON, Math, Array, Object, Number, isFinite });
  vm.runInContext(fs.readFileSync(__dirname + '/bot-hook.js', 'utf8'), ctx);
  vm.runInContext(fs.readFileSync(__dirname + '/feed-hook.js', 'utf8'), ctx);
  const ws = new win.WebSocket('wss://ws2.qxbroker.com/socket.io/?token=SECRET');
  const text = (s) => ws.emit('message', { data: s });
  const bin = (name, o) => { text(`451-["${name}",{"_placeholder":true,"num":0}]`); ws.emit('message', { data: Uint8Array.from([0x04, ...new TextEncoder().encode(JSON.stringify(o))]) }); };
  const message = (data) => listeners.filter(([t]) => t === 'message').forEach(([, f]) => f({ source: win, data }));
  const items = () => JSON.parse(JSON.stringify(posted.filter((p) => p.__tzf === 2).flatMap((p) => p.items)));      // plain copies: the page runs in another realm
  const wait = () => new Promise((r) => setTimeout(r, 10));
  return { win, ws, text, bin, message, items, posted, wait };
}

(async () => {
  // before the relay is ready nothing leaves the page; once it announces itself everything held goes out
  let h = boot();
  h.bin('quotes/stream', [['EURUSD_otc', 1700000000.5, 1.08, 0]]);
  await h.wait();
  assert.strictEqual(h.posted.filter((p) => p.__tzf === 2).length, 0, 'held until the relay is ready');
  h.message({ __tzfReady: 1 });
  const first = h.items();
  assert(first.some((i) => i.k === 'ev' && i.e === 'hook-start'), 'a page load marker goes first');
  assert(first.some((i) => i.k === 't' && i.d[0][0] === 'EURUSD_otc'), 'the held price goes out');
  assert(h.posted.some((p) => p.__tzfPing), 'the tap pings the relay in case it loaded first');

  // prices: the tap hands over every tick of every pair (the relay cuts them down for the server, see test_book.js)
  h = boot(); h.message({ __tzfReady: 1 }); h.posted.length = 0;
  for (let n = 0; n < 5; n++) h.bin('quotes/stream', [['EURUSD_otc', 1700000000 + n, 1.08 + n / 1000, 1], ['GBPJPY_otc', 1700000000 + n, 190 + n, 0]]);
  await h.wait();
  const ticks = h.items().filter((i) => i.k === 't').flatMap((i) => i.d);
  assert.strictEqual(ticks.filter((t) => t[0] === 'EURUSD_otc').length, 5);
  assert.strictEqual(ticks.filter((t) => t[0] === 'GBPJPY_otc').length, 5);
  assert.deepStrictEqual(ticks[0], ['EURUSD_otc', 1700000000, 1.08, 1], 'a tick is [pair, time, price, direction]');

  // the pair and timeframe on screen
  h.ws.send('42["instruments/update",{"asset":"NZDJPY_otc","period":15}]');
  await h.wait();
  assert.deepStrictEqual(h.items().find((i) => i.k === 'sel'), { k: 'sel', asset: 'NZDJPY_otc', period: 15 });

  // chart history: aggregated candles + the raw ticks of the last minutes -> the newest candles are built, 15 s included
  const T0 = 1700000010;                                   // a multiple of 15
  const candles = [0, 15, 30, 45].map((o, n) => [T0 + o, 1 + n, 1.1 + n, 1.2 + n, 0.9 + n, 10, T0 + o + 14]);
  const hist = []; for (let s = 60; s < 105; s++) hist.push([T0 + s, 5 + (s % 7) / 10]);
  h.bin('history/list', { asset: 'NZDJPY_otc', period: 15, candles, history: hist });
  await h.wait();
  const row = h.items().find((i) => i.k === 'h');
  assert(row && row.asset === 'NZDJPY_otc', 'a history item for the pair');
  assert.deepStrictEqual(row.rows.map((r) => r[0]), [0, 15, 30, 45, 60, 75, 90].map((o) => T0 + o), 'aggregated candles + three built from ticks, no hole between them');
  assert.strictEqual(row.rows[4][5], 15, 'a built candle counts its ticks');
  const raw = h.items().find((i) => i.k === 'hr');
  assert.deepStrictEqual([raw.asset, raw.period, raw.rows.length, raw.ticks.length], ['NZDJPY_otc', 15, 4, 45], 'the candle book gets the history exactly as Quotex sent it');
  // the same answer for a 1-minute chart whose ticks start mid-candle: that first candle is NOT invented
  h.posted.length = 0;
  const min0 = 1700000040;                                  // a multiple of 60
  const hist2 = []; for (let s = 30; s < 200; s++) hist2.push([min0 + s, 2 + s / 1000]);
  h.bin('history/list', { asset: 'EURUSD_otc', period: 60, candles: [[min0 - 60, 1, 1, 1, 1, 5, min0 - 1], [min0 - 120, 1, 1, 1, 1, 5, min0 - 61]], history: hist2 });
  await h.wait();
  const row2 = h.items().find((i) => i.k === 'h');
  assert.deepStrictEqual(row2.rows.map((r) => r[0]).filter((t) => t >= min0), [min0 + 60, min0 + 120, min0 + 180], 'the candle that starts without its first ticks is skipped; the next ones (the running one too) are built');

  // the account number: taken from the account's own messages only, and only after it repeated when it changes; nothing else about it
  h.posted.length = 0;
  h.bin('s_balance/update', { liveBalance: 100.5, demoBalance: 9000, uid: 123456, email: 'me@example.com' });
  h.bin('s_orders/open', { id: 77, asset: 'EURUSD_otc', amount: 5, uid: 123456 });
  h.bin('traders/top', [{ uid: 999999, name: 'someone else' }]);
  h.bin('s_balance/update', { demoBalance: 9000, uid: 777777 });                       // a different number once: not taken yet
  await h.wait();
  const acc = h.items().filter((i) => i.k === 'a');
  assert.deepStrictEqual(acc, [{ k: 'a', u: '123456' }], 'the first number is taken at once, a different one needs to repeat');
  // your own orders and balance: the whitelisted fields only; never a login, an e-mail, a name or the account number inside them
  h.text('42["s_authorization",{"session":"SECRETSECRET"}]');
  await h.wait();
  const all = JSON.stringify(h.items());
  assert(!/SECRET|me@example|someone else/.test(all), 'no session, name or e-mail leaves the tap: ' + all.slice(0, 200));
  const bal = h.items().find((i) => i.k === 'b');
  assert.deepStrictEqual([bal.n, bal.dir, bal.d.liveBalance, bal.d.demoBalance, 'uid' in bal.d, 'email' in bal.d], ['s_balance/update', 'in', 100.5, 9000, false, false]);
  const order = h.items().find((i) => i.k === 'o');
  assert.deepStrictEqual([order.n, order.d.id, order.d.asset, order.d.amount, 'uid' in order.d], ['s_orders/open', 77, 'EURUSD_otc', 5, false]);

  // payouts, trader sentiment and the socket opening / closing (the server takes these from the price feed only)
  h.posted.length = 0;
  const inst = (id, sym) => [id, sym, sym.slice(0, 6), 'currency', 0, 86, 0, 0, 0, 0, 0, 0, 0, 0, true];
  h.bin('instruments/list', [inst(1, 'EURUSD_otc'), inst(2, 'GBPJPY_otc'), inst(3, 'NZDJPY')]);
  h.bin('depth/change', [['EURUSD_otc', 61]]);
  h.ws.emit('close', { code: 1006 });
  await h.wait();
  const list = h.items().find((i) => i.k === 'i').list;
  assert.deepStrictEqual(list[0], ['EURUSD_otc', 'EURUSD', 'currency', 86, true]); assert.strictEqual(list.length, 3);
  assert.deepStrictEqual(h.items().find((i) => i.k === 's').d, [['EURUSD_otc', 61]]);
  assert(h.items().some((i) => i.k === 'ev' && i.e === 'ws-close' && i.d === 1006));
  assert.deepStrictEqual([h.win.__tzf._currencyFromText('₹1,397.03'), h.win.__tzf._currencyFromText('$ 25'), h.win.__tzf._currencyFromText('EUR/USD')], ['₹', '$', null]);

  // outgoing frames are passed through untouched
  h.ws.sent.length = 0; h.ws.send('42["whatever",{}]'); assert.deepStrictEqual(h.ws.sent.slice(), ['42["whatever",{}]']);

  // marked as coming with the Sniffer when it is on the page
  h = boot({ __qxsInstalled: true }); h.message({ __tzfReady: 1 }); h.bin('quotes/stream', [['EURUSD_otc', 1, 1.1, 0]]); await h.wait();
  assert(h.posted.filter((p) => p.__tzf === 2).every((p) => p.sniffer === true), 'batches say the Sniffer is here');
  console.log('feed-hook tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
