// The popup and the worker's message handling, with a fake chrome. Run: node test_popup.js (needs jsdom: set JSDOM_PATH)
const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
let JSDOM;
try { ({ JSDOM } = require(process.env.JSDOM_PATH ? require('path').join(process.env.JSDOM_PATH, 'node_modules', 'jsdom') : 'jsdom')); } catch (_) { console.log('popup tests skipped (jsdom not installed; set JSDOM_PATH)'); process.exit(0); }

const read = (f) => fs.readFileSync(__dirname + '/' + f, 'utf8');
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
function area(d) { return { d, get: async (k) => (k == null ? { ...d } : Object.fromEntries([].concat(k).filter((x) => x in d).map((x) => [x, d[x]]))), set: async (o) => { Object.assign(d, o); }, remove: async (k) => { [].concat(k).forEach((x) => delete d[x]); } }; }

(async () => {
  // ---- every file the manifest and the pages name is there
  const mf = JSON.parse(read('manifest.json'));
  const named = [mf.background.service_worker, mf.action.default_popup, mf.side_panel.default_path, ...Object.values(mf.icons), ...mf.content_scripts.flatMap((c) => c.js), 'tts.html'];
  for (const page of ['popup.html', 'sidepanel.html', 'tts.html']) for (const m of read(page).matchAll(/<script[^>]*src="([^"]+)"/g)) named.push(m[1]);
  for (const f of named) assert(fs.existsSync(__dirname + '/' + f), 'missing: ' + f);
  assert(/<iframe[^>]*credentialless/.test(read('sidepanel.html')), 'an isolated extension page can only frame the site this way');

  // ---- the popup: renders what the feed left in storage
  const dom = new JSDOM(read('popup.html').replace(/<script[^>]*><\/script>/g, ''), { runScripts: 'outside-only', url: 'https://ext.invalid/popup.html' });
  const w = dom.window, sent = [];
  const local = area({ backendUrl: 'https://signals.example.com', token: 'TKN' });
  const session = area({
    backend: { ok: true, err: '', url: 'https://signals.example.com', at: Date.now() }, qx: { state: 'ok', hint: '771' }, who: { username: 'demo-user', role: 'trader' }, feeder: false,
    contrib: { state: 'paused', totals: {} }, feed: { state: 'on', hold: ['USDCOP_otc'], totals: { applied: 5 } },
    tzfStatus: { pageTab: 7, pageAt: Date.now(), tabHint: '771', requests: 3, at: Date.now(), ok: true, mode: 'own', ticks: 4, rows: 0, rowsNew: 0, queued: 0, instruments: 0, held: 0, seen: ['USDCOP_otc'], sniffer: true },
  });
  w.chrome = {
    storage: { local, session, onChanged: { addListener() {} } }, tabs: { query: async () => [{ id: 7 }], sendMessage: async () => {}, create: async () => {} },
    runtime: { getManifest: () => mf, sendMessage: (m, cb) => { sent.push(m); if (cb) cb({ ok: true }); }, lastError: null },
    permissions: { request: async () => true }, windows: {}, sidePanel: { open: async () => {} },
  };
  w.setInterval = () => 0;
  w.eval(read('sound.js')); w.eval(read('popup.js'));
  await settle();
  const $ = (id) => w.document.getElementById(id), text = () => w.document.body.textContent;
  assert.strictEqual($('ver').textContent, 'v' + mf.version);
  assert.strictEqual($('status').textContent.trim(), 'live');
  assert(/demo-user · trader · signals\.example\.com/.test(text()) && /Quotex account ···771/.test(text()));
  assert(/Candle sharing is paused/.test($('banner').textContent) && /old Tradzen extension is still on your Quotex page/.test($('banner').textContent));
  assert(/Streaming 1 pair/.test(text()) && /USDCOP_otc/.test($('d-pairs').textContent) && /ordinary account/i.test($('d-feed').textContent));
  $('s-guard').checked = false; $('s-guard').onchange(); $('fwd').onchange({ target: { checked: false } });
  await settle();
  assert.deepStrictEqual([local.d.guard, local.d.sendTrades], [false, false]);
  $('t-alert').onclick(); assert.deepStrictEqual(JSON.parse(JSON.stringify(sent.pop())), { __qxsTest: true, tabId: 7 });

  // ---- the worker takes every message the pages send
  const listeners = [], opened = [];
  const chrome = {
    storage: { local: area({}), session: area({}), onChanged: { addListener() {} } },
    runtime: { onMessage: { addListener: (f) => listeners.push(f) }, onStartup: { addListener() {} }, getContexts: async () => [] },
    tabs: { onRemoved: { addListener() {} }, sendMessage: async () => {}, get: async () => ({}) }, windows: {}, notifications: { create() {}, onClicked: { addListener() {} } },
    action: { setBadgeText() {}, setBadgeBackgroundColor() {} }, sidePanel: { open: async (o) => { opened.push(o); } }, offscreen: {},
  };
  const ctx = vm.createContext({ chrome, setTimeout, clearTimeout, Date, Promise, Map, Set, Object, JSON, Array, Math, Number, String, Error, AbortController, TextEncoder, console });
  ctx.importScripts = (...files) => files.forEach((f) => vm.runInContext(read(f), ctx));
  vm.runInContext(read('background.js'), ctx);
  const ask = (m, sender = {}) => new Promise((res) => { if (listeners[0](m, sender, res) !== true) res(undefined); });
  assert.strictEqual(await ask({ __qxsOpenPanel: true }, { tab: { id: 9 } }), undefined); await settle();
  assert.deepStrictEqual(JSON.parse(JSON.stringify(opened)), [{ tabId: 9 }]);
  assert.strictEqual((await ask({ t: 'feed-get' })).sendTrades, true);
  console.log('popup tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
