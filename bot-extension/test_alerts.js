// alerts.js: which events become cards, sounds and desktop notifications. Run: node test_alerts.js
const vm = require('vm');
const fs = require('fs');
const assert = require('assert');

function boot(local = {}, { front = false, docs = false } = {}) {
  const cards = [], sounds = [], notes = [], made = [];
  let open = docs;
  const chrome = {
    storage: { local: { get: async () => ({ ...local }) } },
    runtime: { getContexts: async () => (open ? [{}] : []), sendMessage: async (m) => { sounds.push(m); } },
    offscreen: { createDocument: async (o) => { made.push(o); open = true; } },
    tabs: { sendMessage: async (id, m, o) => { cards.push([id, m, o]); }, get: async () => ({ active: front, windowId: 1 }), update: async () => ({}) },
    windows: { get: async () => ({ focused: front }), update: async () => {} },
    notifications: { create: (id, n) => notes.push(n), clear() {}, onClicked: { addListener() {} } },
  };
  const ctx = vm.createContext({ chrome, Date, Promise, Map, Math, Object, setTimeout: (f) => { f(); return 0; } });
  vm.runInContext(fs.readFileSync(__dirname + '/alerts.js', 'utf8'), ctx);
  const run = ctx.alertsHandle;
  ctx.alertsHandle = async (...a) => { await run(...a); await new Promise((r) => setImmediate(r)); };          // (the desktop notification is not waited for)
  return { ctx, cards, sounds, notes, made };
}
const now = () => Date.now() / 1000;
const signal = (x = {}) => ({ kind: 'signal', id: 1, t: now(), name: 'EUR/USD (OTC)', direction: 'CALL', tier: 'A', tf: 60, strength: 70, expire_t: now() + 50, ...x });

(async () => {
  let b = boot();
  await b.ctx.alertsHandle([signal()], 7, 0);
  assert.strictEqual(b.cards.length, 1); assert.deepStrictEqual([b.cards[0][0], b.cards[0][1].sound, b.cards[0][1].playHere, b.cards[0][2].frameId], [7, 'call', false, 0]);
  assert.strictEqual(b.sounds.length, 1); assert.deepStrictEqual([b.sounds[0].to, b.sounds[0].kind, b.sounds[0].volume], ['sound', 'call', 0.7]);
  assert.deepStrictEqual(Array.from(b.made[0].reasons), ['WORKERS'], 'one offscreen page for the voice and the sounds');
  assert.strictEqual(b.notes.length, 1); assert(/BUY \/ CALL/.test(b.notes[0].title));
  // looking at the tab already: no desktop notification
  b = boot({}, { front: true }); await b.ctx.alertsHandle([signal({ direction: 'PUT', tier: 'B' })], 7, 0);
  assert.strictEqual(b.notes.length, 0); assert.strictEqual(b.sounds[0].kind, 'putB');
  // switches: tier A only, guard off, sessions off, sound off; a stale signal
  b = boot({ tiers: 'A', guard: false, sessions: false });
  await b.ctx.alertsHandle([signal({ tier: 'B' }), { kind: 'guard', t: now(), level: 'warn' }, signal({ session_id: 3 }), signal({ t: now() - 60 })], 7, 0);
  assert.strictEqual(b.cards.length, 0);
  // a pair under the bot's lowest payout: one brief card, then quiet; its result shows nothing
  b = boot({ cfg: { account: 'demo', demo: { minPayout: 70 } } }, { front: true });
  await b.ctx.alertsHandle([signal({ id: 5, symbol: 'NZDUSD_otc', payout: 58 })], 7, 0);
  await b.ctx.alertsHandle([signal({ id: 6, symbol: 'NZDUSD_otc', payout: 58 }), { kind: 'result', id: 5, t: now(), status: 'win' }, { kind: 'result', id: 6, t: now(), status: 'loss' }], 7, 0);
  assert.deepStrictEqual([b.cards.length, b.sounds.length, b.cards[0][1].__qxsNotify.brief], [1, 1, true]);
  await b.ctx.alertsHandle([signal({ id: 7, symbol: 'EURUSD_otc', payout: 90 })], 7, 0);
  assert.deepStrictEqual([b.cards.length, b.cards[1][1].__qxsNotify.brief], [2, undefined], 'a pair that pays enough is shown as before');
  b = boot({ sound: false }); await b.ctx.alertsHandle([signal()], 7, 0); assert.deepStrictEqual([b.cards.length, b.sounds.length], [1, 0]);
  // a guard stop stays on screen; a result only sounds when asked to
  b = boot(); await b.ctx.alertsHandle([{ kind: 'guard', id: 2, t: now(), level: 'danger', title: 'Stop', message: 'Loss limit reached' }], 7, 0);
  assert.strictEqual(b.sounds[0].kind, 'gstop'); assert.strictEqual(b.notes[0].requireInteraction, true);
  b = boot({ resultSound: false }); await b.ctx.alertsHandle([signal({ kind: 'result', status: 'win' })], 7, 0); assert.strictEqual(b.sounds.length, 0); assert.strictEqual(b.cards.length, 1);
  // the admin switched "Bot" off for the account: nothing at all
  b = boot({ botLock: 'off' }); await b.ctx.alertsHandle([signal()], 7, 0); assert.deepStrictEqual([b.cards.length, b.sounds.length, b.notes.length], [0, 0, 0]);
  console.log('alerts tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
