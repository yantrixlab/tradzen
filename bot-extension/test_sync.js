// Your settings, kept with your account (sync.js): two browsers, one server. Run: node test_sync.js
const assert = require('assert'), fs = require('fs'), path = require('path'), vm = require('vm');
const code = fs.readFileSync(path.join(__dirname, 'sync.js'), 'utf8');
const copy = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

const server = { users: {}, down: false, posts: [] };

/** One browser: its own storage, signed in as `user`. */
function browser(user, stored = {}) {
  const data = copy(stored), me = { user, url: 'https://signals.example', data };
  const ctx = {
    console, setTimeout, clearTimeout,
    conn: async () => ({ url: me.url, token: 't' }),
    api: async (p, c, opt = {}) => {
      assert.strictEqual(p, '/api/bot/settings');
      if (server.down) throw new Error(server.down === true ? 'timeout after 6 s' : server.down);
      const have = (server.users[c.url + me.user] = server.users[c.url + me.user] || {});
      if (opt.body) { server.posts.push(copy(opt.body.settings)); Object.assign(have, copy(opt.body.settings)); return { ok: true }; }
      return { user: me.user, settings: copy(have) };
    },
    chrome: {
      storage: {
        local: {
          get: async () => copy(data),
          set: async (o) => Object.assign(data, copy(o)),
          remove: async (keys) => { for (const k of [].concat(keys)) delete data[k]; },
        },
      },
    },
  };
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  me.sync = () => vm.runInContext('syncNow()', ctx);
  me.changed = () => vm.runInContext('syncIfChanged()', ctx);
  me.saved = (g) => (server.users[me.url + me.user] || {})[g];
  return me;
}

const mine = { cfg: { enabled: false, account: 'demo', tradesPaused: false, armMinutes: 60, voice: 'off', pairSort: 'payout', demo: { stake: 500, recovery: 'mtg', mtgSteps: 1 }, live: { stake: 2 } },
  volume: 0.3, tiers: 'A', ownFeed: false, ui: { x: 5, y: 6, tab: 'set', motion: 'system' }, ind: { levels: true, zones: false }, token: 'secret', backendUrl: 'https://signals.example', ledger: [{ id: 1 }] };

(async () => {
  // the first browser: the account has nothing yet, so what is here is saved to it
  const a = browser(7, mine);
  await a.sync();
  assert.strictEqual(a.data.syncState.ok, true);
  assert.deepStrictEqual(a.saved('demo'), mine.cfg.demo);
  assert.deepStrictEqual(a.saved('panel'), { armMinutes: 60, voice: 'off', pairSort: 'payout' });
  assert.deepStrictEqual(a.saved('alerts'), { volume: 0.3, tiers: 'A' });
  assert.deepStrictEqual(a.saved('view'), { motion: 'system', ind: mine.ind });
  const sent = JSON.stringify(server.posts);
  for (const never of ['enabled', 'account', 'tradesPaused', 'secret', 'backendUrl', 'ledger', '"x"', '"tab"']) assert(!sent.includes(never), never + ' is never sent');
  // nothing changed: nothing is sent again
  const n = server.posts.length;
  await a.sync(); await a.changed();
  assert.strictEqual(server.posts.length, n);

  // a second browser with its own defaults connects: the account's settings win, and what is not a setting stays its own
  const b = browser(7, { cfg: { enabled: false, account: 'live', demo: { stake: 100 }, live: { stake: 1 } }, ui: { x: 99, tab: 'bot' }, tiers: 'AB' });
  await b.sync();
  assert.deepStrictEqual(b.data.cfg.demo, mine.cfg.demo);
  assert.strictEqual(b.data.cfg.voice, 'off');
  assert.strictEqual(b.data.cfg.account, 'live', 'the account chosen here stays');
  assert.strictEqual(b.data.tiers, 'A');
  assert.strictEqual(b.data.volume, 0.3);
  assert.strictEqual(b.data.ownFeed, false);
  assert.deepStrictEqual(b.data.ui, { x: 99, tab: 'bot', motion: 'system' });
  assert.deepStrictEqual(b.data.ind, mine.ind);
  assert.strictEqual(server.posts.length, n, 'taking settings sends nothing');

  // a change there reaches the first browser
  b.data.cfg.demo = { ...b.data.cfg.demo, stake: 750 };
  await b.changed();
  assert.strictEqual(b.saved('demo').stake, 750);
  await a.sync();
  assert.strictEqual(a.data.cfg.demo.stake, 750);

  // a running bot's settings are left alone until it is stopped
  a.data.cfg.enabled = true;
  b.data.cfg.demo = { ...b.data.cfg.demo, stake: 900 };
  await b.changed();
  await a.sync();
  assert.strictEqual(a.data.cfg.demo.stake, 750);
  a.data.cfg.enabled = false;
  await a.sync();
  assert.strictEqual(a.data.cfg.demo.stake, 900);

  // no server: nothing is lost, and the change goes when it answers again
  server.down = true;
  a.data.cfg.demo = { ...a.data.cfg.demo, stake: 40 };
  await a.changed();
  assert.strictEqual(a.data.syncState.ok, false);
  assert.strictEqual(a.data.cfg.demo.stake, 40);
  server.down = 'HTTP 401: the access token is missing';
  await a.sync();
  assert.strictEqual(a.data.syncState.err, 'sign in again, or the server needs the latest version');
  server.down = false;
  await a.sync();
  assert.strictEqual(a.saved('demo').stake, 40);
  assert.strictEqual(a.data.syncState.ok, true);

  // someone else signs in on this browser with nothing saved: the last person's settings do not become theirs
  a.user = 8;
  await a.sync();
  assert.strictEqual(a.data.cfg.demo, undefined);
  assert.strictEqual(a.data.cfg.live, undefined);
  assert.strictEqual(a.data.tiers, undefined);
  assert.strictEqual(a.data.ind, undefined);
  assert.deepStrictEqual(server.users[a.url + 8], {});
  assert.strictEqual(server.users[a.url + 7].demo.stake, 40, 'and the first person keeps theirs');
  // ...and the first person gets their own back
  a.user = 7;
  await a.sync();
  assert.strictEqual(a.data.cfg.demo.stake, 40);
  assert.strictEqual(a.data.tiers, 'A');

  // another server is not "someone else": what is here goes to it
  const c = browser(7, mine);
  await c.sync();
  c.url = 'https://other.example';
  c.data.cfg.demo = { stake: 11 };
  await c.sync();
  assert.strictEqual(c.data.cfg.demo.stake, 11);
  assert.strictEqual(c.saved('demo').stake, 11);

  console.log('sync tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
