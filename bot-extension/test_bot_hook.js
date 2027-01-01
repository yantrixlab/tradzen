// bot-hook.js: forwards only order and balance fields, never auth data, and never touches the frames. Run: node test_bot_hook.js
const vm = require('vm');
const fs = require('fs');
const assert = require('assert');

class MockWS {
  constructor(url) { this.url = url; this.l = {}; this.sent = []; }
  addEventListener(t, f) { (this.l[t] = this.l[t] || []).push(f); }
  send(d) { this.sent.push(d); }
  emit(t, ev) { (this.l[t] || []).forEach((f) => f(ev)); }
}
const posted = [];
const win = { WebSocket: MockWS, postMessage: (m) => posted.push(m) };
win.window = win;
const ctx = vm.createContext({ window: win, globalThis: win, TextDecoder, Uint8Array, ArrayBuffer, Blob, console, Date });
vm.runInContext(fs.readFileSync(__dirname + '/bot-hook.js', 'utf8'), ctx);

const ws = new win.WebSocket('wss://ws2.qxbroker.com/socket.io/?token=SECRET');
assert(ws instanceof MockWS, 'still an instance of the native socket');
const text = (s) => ws.emit('message', { data: s });
const bin = (o) => ws.emit('message', { data: Uint8Array.from([0x04, ...new TextEncoder().encode(JSON.stringify(o))]) });
const wait = () => new Promise((r) => setTimeout(r, 10));

(async () => {
  // an order opened (text frame) with a field that must not pass (a name), a session event, and a price stream that is not ours
  text('42["s_orders/open",{"id":77,"asset":"EURUSD_otc","amount":5,"command":0,"isDemo":1,"email":"me@example.com","nickname":"x"}]');
  text('42["s_authorization",{"session":"SECRETSECRET"}]');
  text('451-["quotes/stream",{"_placeholder":true,"num":0}]'); bin([['EURUSD_otc', 1700000000.5, 1.08, 0]]);
  // a balance and a closed order arriving as a binary event
  text('451-["s_balance/update",{"_placeholder":true,"num":0}]'); bin({ liveBalance: 100.5, demoBalance: 9000, email: 'me@example.com', uid: 123456 });
  text('451-["s_orders/close",{"_placeholder":true,"num":0}]'); bin({ deals: [{ id: 77, amount: 5, profit: 9.25, isDemo: 1, openTimestamp: 1700000000, token: 'abc' }] });
  await wait();
  const kinds = posted.map((p) => p.kind + ':' + p.n);
  assert.deepStrictEqual(kinds, ['order:s_orders/open', 'balance:s_balance/update', 'order:s_orders/close'], kinds.join(','));
  const open = posted[0].d; assert.deepStrictEqual(Object.keys(open).sort(), ['amount', 'asset', 'command', 'id', 'isDemo']);
  assert.deepStrictEqual(Object.keys(posted[1].d).sort(), ['demoBalance', 'liveBalance']);
  assert.deepStrictEqual(Object.keys(posted[2].d.deals[0]).sort(), ['amount', 'id', 'isDemo', 'openTimestamp', 'profit']);
  assert(!JSON.stringify(posted).match(/SECRET|me@example|nickname|123456|token/), 'no personal or auth data leaves the hook');
  // sending is passed through unchanged
  ws.send('42["whatever",{}]'); assert.deepStrictEqual(ws.sent, ['42["whatever",{}]']);
  // housekeeping frames are ignored
  text('2'); text('0{"sid":"x"}');
  // which account the page says it is on: the one number, never the session beside it
  const before = posted.length;
  ws.send('42["authorization",{"session":"SECRETSESSION","isDemo":0,"tournamentId":0}]');
  ws.send('42["account/change",{"demo":1,"tournamentId":0}]');
  ws.send('42["authorization",{"session":"SECRETSESSION"}]');
  await wait();
  assert.deepStrictEqual(JSON.parse(JSON.stringify(posted.slice(before).map((p) => [p.kind, p.n, p.d]))), [['account', 'authorization', { isDemo: 0 }], ['account', 'account/change', { isDemo: 1 }]]);
  assert(!JSON.stringify(posted).includes('SECRET'), 'the session stays in the page');
  console.log('bot-hook tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
