// feed.js (the bot's own feed to the server): what it asks for, what it sends, and that it respects the server's answers. Run: node test_feed.js
const vm = require('vm');
const fs = require('fs');
const crypto = require('crypto');
const assert = require('assert');

function store(init = {}) {
  const d = { ...init };
  return { d, get: async (k) => (k == null ? { ...d } : Object.fromEntries([].concat(k).filter((x) => x in d).map((x) => [x, d[x]]))), set: async (o) => { Object.assign(d, o); }, remove: async (k) => { [].concat(k).forEach((x) => delete d[x]); } };
}
function boot(answer, local = {}) {
  let clock = 1_800_000_000_000;
  const sent = [], told = [];
  const FakeDate = class extends Date { static now() { return clock; } };
  const chrome = {
    storage: { local: store({ backendUrl: 'http://127.0.0.1:8787', token: 'TKN', ...local }), session: store() },
    tabs: { onRemoved: { addListener() {} }, sendMessage: async (id, m) => { told.push([id, m]); } },
  };
  const fetch = async (url, init) => {
    const body = JSON.parse(init.body); sent.push({ url, body, headers: init.headers });
    const a = await answer(sent.length, body);
    if (a instanceof Error) throw a;
    return { ok: true, status: 200, json: async () => a };
  };
  const ctx = vm.createContext({ chrome, fetch, crypto: crypto.webcrypto, TextEncoder, Uint8Array, AbortController, setTimeout: () => 0, clearTimeout() {}, Date: FakeDate, Promise, Object, JSON, Array, Math, Number, Map, Set, String, Error, isFinite });
  vm.runInContext(fs.readFileSync(__dirname + '/feed.js', 'utf8'), ctx);
  const run = (code) => vm.runInContext(code, ctx);
  const idle = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r)); };
  return { sent, told, run, chrome, idle, tick: (ms) => { clock += ms; }, ctx, in: async (items, tab = 7, sniffer = false) => { await ctx.feedIn(items, tab, sniffer); await idle(); } };
}
const tk = (sym, n = 1) => ({ k: 't', d: Array.from({ length: n }, (_, i) => [sym, 1700000000 + i, 1.1, 0]) });
const hist = (asset, t0 = 1700000000, n = 20) => ({ k: 'h', asset, rows: Array.from({ length: n }, (_, i) => [t0 + i * 15, 1, 1, 1, 1, 5, t0 + i * 15 + 14]) });
const answerOn = (extra = {}) => (n, body) => ({
  ok: true, seq: 1, feeder: false, qx: { state: 'ok', hint: '771' },
  contrib: { state: 'on', results: (body.items.filter((i) => i.k === 'h')).map((i) => ({ received: i.rows.length, new: i.rows.length, dup: 0, conflict: 0, rejected: 0 })) },
  feed: { state: 'on', send: ['EURUSD_otc'], hold: [], applied: 0 }, ...extra,
});
const sha = (u) => crypto.createHash('sha256').update('tradzen-qx-v1:' + u).digest('hex');

(async () => {
  // 1. the Sniffer is on the page too: the bot does not stand down (a muted Sniffer would leave it blind) and says so
  let b = boot(answerOn());
  await b.in([{ k: 'a', u: '555111' }, tk('EURUSD_otc'), hist('EURUSD_otc')], 7, true);
  assert(b.sent.length >= 1 && b.sent.some((q) => q.body.items.some((i) => i.k === 'h')), 'it still sends');
  assert.strictEqual(b.run('feedStatus().mode'), 'own');
  assert.strictEqual(b.run('feedStatus().sniffer'), true);

  // 2. the own feed switched off in the settings: no market data at all (the request is still made, for the alerts)
  b = boot(answerOn(), { ownFeed: false });
  await b.in([tk('EURUSD_otc'), hist('EURUSD_otc'), { k: 'sel', asset: 'EURUSD_otc', period: 60 }]);
  assert.deepStrictEqual(b.sent.flatMap((q) => q.body.items), [], 'off means off');

  // 2b. a link problem names the Tradzen user and both account endings
  b = boot(answerOn({ qx: { state: 'mismatch', hint: '771' }, as: { username: 'yantrixlab', role: 'trader' } }));
  await b.in([{ k: 'a', u: '555123' }, tk('EURUSD_otc')]);
  assert.deepStrictEqual(JSON.parse(b.run('JSON.stringify([feedStatus().link, feedStatus().user, feedStatus().tabHint, feedStatus().linkHint])')), ['mismatch', 'yantrixlab', '123', '771']);

  // 3. own feed: first the presence, with the token and the account hash (never the account number); the server's answer decides the rest
  b = boot(answerOn());
  await b.in([{ k: 'a', u: '123456771' }, tk('EURUSD_otc'), tk('GBPJPY_otc')]);
  assert.strictEqual(b.sent.length, 1, 'one request');
  const r1 = b.sent[0];
  assert(r1.url.endsWith('/ingest') && r1.headers.Authorization === 'Bearer TKN');
  assert.deepStrictEqual(r1.body.qx, { h: sha('123456771'), hint: '771' }, 'only a hash of the account number');
  assert(!JSON.stringify(r1.body).includes('123456771'), 'the account number itself never leaves');
  assert.deepStrictEqual(r1.body.items.map((i) => i.k), ['tp'], 'presence first: which pairs are open here');
  assert.deepStrictEqual(r1.body.items[0].syms.sort(), ['EURUSD_otc', 'GBPJPY_otc']);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(b.told[0])), [7, { tzfWant: ['EURUSD_otc'] }], 'the page tap is told which pairs the server wants');

  // 4. then only the wanted pair's ticks go out, at most about once a second
  b.tick(1100);
  await b.in([tk('EURUSD_otc', 3), tk('GBPJPY_otc', 3)]);
  const r2 = b.sent[b.sent.length - 1];
  const sentTicks = r2.body.items.filter((i) => i.k === 't').flatMap((i) => i.d);
  assert.deepStrictEqual([...new Set(sentTicks.map((t) => t[0]))], ['EURUSD_otc'], 'only the pair the server asked for');
  assert.strictEqual(sentTicks.length, 3);
  const n = b.sent.length;
  await b.in([tk('EURUSD_otc', 2)]);
  assert.strictEqual(b.sent.length, n, 'a second batch inside the same second waits');
  b.tick(1100);
  await b.in([tk('EURUSD_otc', 2)]);
  assert.strictEqual(b.sent.length, n + 1);

  // 5. chart history goes at once, and is not sent twice once the server has it
  const h0 = b.sent.length;
  await b.in([hist('NZDJPY_otc')]);
  assert.strictEqual(b.sent.length, h0 + 1, 'history is not held back for the next tick');
  const hr = b.sent[b.sent.length - 1].body.items.find((i) => i.k === 'h');
  assert(hr && hr.asset === 'NZDJPY_otc' && hr.rows.length === 20);
  await b.in([hist('NZDJPY_otc')]);
  assert.strictEqual(b.sent.length, h0 + 1, 'the same range again is not sent');
  assert.strictEqual(b.run('feedStatus().rowsNew'), 20);

  // 6. the pair and timeframe on screen is sent at once
  await b.in([{ k: 'sel', asset: 'NZDJPY_otc', period: 15 }]);
  assert.deepStrictEqual(b.sent[b.sent.length - 1].body.items.find((i) => i.k === 'sel'), { k: 'sel', asset: 'NZDJPY_otc', period: 15 });

  // 7. a server that ties accounts: history waits until the Quotex account of the tab is known
  b = boot(answerOn());
  await b.in([tk('EURUSD_otc')]);                                          // learns needsLink = true
  await b.in([hist('EURUSD_otc')]);
  assert(!b.sent.some((q) => q.body.items.some((i) => i.k === 'h')), 'no history before the account is known');
  await b.in([{ k: 'a', u: '555111' }]);
  assert(b.sent.some((q) => q.body.items.some((i) => i.k === 'h')), 'it goes as soon as the account is known');

  // 8. the admin paused candle sharing: history is dropped and not offered again; live prices keep their own state
  b = boot(answerOn({ contrib: { state: 'paused', results: [] } }));
  await b.in([{ k: 'a', u: '555111' }, tk('EURUSD_otc'), hist('EURUSD_otc')]);
  const before = b.sent.length;
  await b.in([hist('GBPJPY_otc')]);
  assert.strictEqual(b.run('feedStatus().contrib'), 'paused');
  assert(!b.sent.slice(before).some((q) => q.body.items.some((i) => i.k === 'h')), 'paused: no history is offered');

  // 9. the server did not answer: the history is kept for the next request, and the status says so
  let fail = true;
  b = boot((n2, body) => (fail ? new Error('network down') : answerOn()(n2, body)));
  await b.in([{ k: 'a', u: '555111' }, tk('EURUSD_otc'), hist('EURUSD_otc')]);
  assert.strictEqual(b.run('feedStatus().ok'), false);
  assert(/network down/.test(b.run('feedStatus().err')));
  fail = false; b.tick(1100);
  await b.in([tk('EURUSD_otc')]);
  assert(b.sent.some((q) => q.body.items.some((i) => i.k === 'h')), 'the history waited and went out once the server answered');

  // 10. an older server that does not know live prices: the bot stops offering them
  b = boot((n2, body) => ({ ok: true, seq: 1, feeder: false, qx: { state: 'ok' }, contrib: { state: 'on', results: [] } }));
  await b.in([{ k: 'a', u: '555111' }, tk('EURUSD_otc')]);
  assert.strictEqual(b.run('feedStatus().live'), 'off');

  // 11. this token is the admin's own price feed: nothing of this is sent as an ordinary account
  b = boot((n2, body) => ({ ok: true, seq: 1, feeder: true }));
  await b.in([tk('EURUSD_otc')]);
  assert.strictEqual(b.run('feedStatus().mode'), 'feeder');
  // ... and from then on every price goes in full, with the payouts and the sentiment; the page is told to stop cutting prices down
  b.tick(1100);
  await b.in([tk('EURUSD_otc', 3), tk('GBPJPY_otc', 3), { k: 'i', list: [['EURUSD_otc', 'EUR/USD', 'currency', 86, true]] }, { k: 's', d: [['EURUSD_otc', 60]] }, hist('NZDJPY_otc')]);
  const all = b.sent.slice(1).flatMap((q) => q.body.items);
  assert.strictEqual(all.filter((i) => i.k === 't').flatMap((i) => i.d).length, 6, 'all six ticks');
  assert(['i', 's', 'h'].every((k) => all.some((i) => i.k === k)), JSON.stringify(all.map((i) => i.k)));
  assert(b.told.some(([, m]) => m.tzfWant === null), 'the page tap sends everything');

  // 12. your own orders and balance wait until the Quotex account of the tab is known, then go once
  const order = { k: 'o', n: 's_orders/open', dir: 'in', d: { id: 7 }, ts: 1 }, bal = { k: 'b', n: 's_balance/update', dir: 'in', d: { demoBalance: 5 }, ts: 1 };
  b = boot(answerOn());
  await b.in([order, bal]);
  assert.deepStrictEqual(b.sent.flatMap((q) => q.body.items), [], 'held: the server has not said whether it ties accounts');
  await b.in([{ k: 'a', u: '555111' }]);
  assert.deepStrictEqual(b.sent.flatMap((q) => q.body.items).map((i) => i.k), ['o', 'b']);
  // ... a failed request keeps them for the next one
  let down = true;
  b = boot((n2, body) => (down ? new Error('down') : answerOn()(n2, body)));
  await b.in([{ k: 'a', u: '555111' }, order]);
  down = false; b.tick(1600); await b.in([tk('EURUSD_otc')]);
  assert(b.sent[b.sent.length - 1].body.items.some((i) => i.k === 'o'), 'sent after the server came back');
  // ... and switched off in the popup they are not sent
  b = boot(answerOn(), { sendTrades: false });
  await b.in([{ k: 'a', u: '555111' }, order, bal]);
  assert(!b.sent.some((q) => q.body.items.some((i) => i.k === 'o' || i.k === 'b')));
  // ... nor to the wrong account
  b = boot(answerOn({ qx: { state: 'mismatch', hint: '771' } }));
  await b.in([order]);
  await b.in([{ k: 'ev', e: 'visibility' }]);
  b.tick(1600); await b.in([order]);
  assert(!b.sent.some((q) => q.body.items.some((i) => i.k === 'o')));

  // 13. alerts: the request asks after the last event seen, at least every 1.5 s, and hands new events on
  const got = [];
  b = boot(answerOn({ seq: 41, now: 1_800_000_000, events: [{ kind: 'signal', id: 1 }] }));
  b.ctx.alertsHandle = async (events, tab, skew) => { got.push([events.length, tab, Math.round(skew)]); };
  await b.in([tk('EURUSD_otc')]);
  assert.strictEqual(b.sent[0].body.after_seq, null);
  b.tick(1600); await b.in([]);
  assert.strictEqual(b.sent.length, 2, 'a quiet page is still asked for alerts');
  assert.strictEqual(b.sent[1].body.after_seq, 41);
  assert.deepStrictEqual(got[0].slice(0, 2), [1, 7]);
  assert.deepStrictEqual(JSON.parse(b.run('JSON.stringify([chrome.storage.session.d.who, chrome.storage.session.d.backend.ok])')), [null, true]);
  // signed in as someone else: nothing learned from the old sign-in is kept
  b.run('feedReset()');
  assert.deepStrictEqual(JSON.parse(b.run('JSON.stringify([feedSt.seq, feedSt.feeder, feedSt.needsLink, feedSt.contrib])')), [null, null, null, null]);
  console.log('feed tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
