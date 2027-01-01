// Tests for page.js against a fake Quotex-like page (header, pair tabs, a right-hand trade panel). Needs jsdom, which is not a dependency of the project:
//   JSDOM_PATH=<folder with node_modules/jsdom> node test_page.js      (skipped with a note when jsdom is not available)
const assert = require('assert');
let JSDOM;
try { ({ JSDOM } = require(process.env.JSDOM_PATH ? require('path').join(process.env.JSDOM_PATH, 'node_modules', 'jsdom') : 'jsdom')); } catch (_) { console.log('page tests skipped (jsdom not installed; set JSDOM_PATH)'); process.exit(0); }
const P = require('./page.js');
const { build } = require('./test_fixture.js');

(async () => {
  // ---- reading
  let { page, d, log } = build();
  assert.strictEqual(page.account().account, 'demo');
  assert.strictEqual(page.balance(), 493.6);
  assert.deepStrictEqual([page.pair().name, page.pair().payoutHeader], ['NZD/CHF (OTC)', 83]);
  assert.strictEqual(page.stakeNow(), 20); assert.strictEqual(page.timeNow(), 15);
  assert.strictEqual(page.payout(), 83, 'payout = 36.60 / 20 - 1');
  assert(page.selfTest().every((r) => r.ok), JSON.stringify(page.selfTest().filter((r) => !r.ok)));
  assert.strictEqual(page.button('CALL').id, 'buy'); assert.strictEqual(page.button('PUT').id, 'sell');

  // ---- the account: address and label must agree, the real account needs the label
  assert.strictEqual(build().page.chartSeconds(), 15, 'the chart period is read from the toolbar label'); assert.strictEqual(build().page.snapshot().tf, 15);
  assert.strictEqual(build({ chartLabels: ['5m'] }).page.chartSeconds(), 300); assert.strictEqual(build({ chartLabels: ['1h'] }).page.chartSeconds(), 3600);
  assert.deepStrictEqual(build({ chartLabels: ['5s', '10s', '15s', '1m'] }).page.chartLabels(), ['5s', '10s', '15s', '1m'], 'the labels seen are listed for the Diagnostics'); assert.deepStrictEqual(build({ chartLabels: [] }).page.chartLabels(), []);
  assert.strictEqual(build({ chartLabels: ['5s', '10s', '15s', '1m'] }).page.chartSeconds(), null, 'the open period menu lists many: nothing is claimed'); assert.strictEqual(build({ chartLabels: [] }).page.chartSeconds(), null);
  { const b = build({ chartLabels: [] }), el = b.w.document.createElement('div'); el.setAttribute('data-r', '12,520,60,30'); el.innerHTML = '<span data-r="12,520,40,30">15s<i data-r="40,520,20,30">x</i></span>'; b.w.document.body.appendChild(el); assert.strictEqual(b.page.chartSeconds(), 15, 'extra text inside the label element does not break the reading'); }
  assert.strictEqual(build({ path: '/en/trade', label: 'LIVE ACCOUNT' }).page.account().account, 'live');
  assert.strictEqual(build({ path: '/en/trade', label: 'REAL ACCOUNT' }).page.account().account, 'live');
  let a = build({ path: '/en/trade', label: 'DEMO ACCOUNT' }).page.account(); assert.strictEqual(a.account, null, 'address says real, label says demo: unknown, never trade'); assert(/says/.test(a.why));
  a = build({ path: '/en/demo-trade', label: 'LIVE ACCOUNT' }).page.account(); assert.strictEqual(a.account, null);
  a = build({ path: '/en/trade', label: 'Balance' }).page.account(); assert.strictEqual(a.account, null, 'real-money address without a label is not trusted as the real account');
  assert.strictEqual(build({ path: '/en/demo-trade', label: 'Balance' }).page.account().account, 'demo', 'a demo address alone is enough for demo');
  { // a real-account page without the label: the page's own connection may say so, never the address alone
    const on = (o, wire) => { const x = build(o); return P.create(x.d, x.w, {}, () => wire).account(); };
    assert.strictEqual(on({ path: '/en/trade', label: 'Balance' }, 'live').account, 'live');
    assert.strictEqual(on({ path: '/en/trade', label: 'Balance' }, 'demo').account, null);
    assert(/press F5/.test(on({ path: '/en/trade', label: 'Balance' }, null).why));
    assert.strictEqual(on({ path: '/en/trade', label: 'DEMO ACCOUNT' }, 'live').account, null, 'a label that disagrees still wins');
    assert.strictEqual(on({ path: '/en/cabinet', label: 'Balance' }, 'live').account, null);
    assert.strictEqual(on({ path: '/en/demo-trade', label: 'DEMO ACCOUNT' }, 'live').account, 'demo', 'demo is read as before');
  }
  assert.strictEqual(build({ path: '/en/demo-trade' }).page.otherAccountUrl('live'), 'https://quotex.com/en/trade');
  assert.strictEqual(build({ path: '/en/trade', label: 'LIVE ACCOUNT' }).page.otherAccountUrl('demo'), 'https://quotex.com/en/demo-trade');
  assert.strictEqual(build().page.otherAccountUrl('demo'), null);

  // a pair tab that sits in the right-hand part of a wide window is not the trade panel's pair
  assert.strictEqual(page.pair().name, 'NZD/CHF (OTC)', 'the pair shown in the trade panel, not a tab further left');

  // a long row of open tabs comes before the trade panel in the page: the panel's pair is still found, and so is every tab
  { const names = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').concat(['AA', 'BB', 'CC', 'DD', 'EE', 'FF', 'GG', 'HH', 'II', 'JJ', 'KK', 'LL', 'MM', 'NN', 'OO', 'PP', 'QQ', 'RR']).map((x) => `${(x + 'AA').slice(0, 3)}/USD (OTC)`);
    const many = build({ openTabs: names });
    for (const t of many.d.querySelectorAll('#tabs .tab')) { t.setAttribute('data-r', '200,95,110,30'); t.firstElementChild.setAttribute('data-r', '200,95,100,30'); }      // (scrolled: all left of the panel)
    assert.strictEqual(many.page.pair() && many.page.pair().name, 'NZD/CHF (OTC)', names.length + ' tabs open: the pair in the trade panel');
    assert.strictEqual(many.page.tabs().length, names.length, 'and all the tabs are listed'); }

  // ---- setting values, read back
  assert.deepStrictEqual(await page.setStake(5), { ok: true }); assert.strictEqual(page.stakeNow(), 5); assert.strictEqual(d.getElementById('stake').value, '5 $');
  assert.deepStrictEqual(await page.setSeconds(58), { ok: true, sec: 58 }); assert.strictEqual(d.getElementById('time').value, '00:00:58');
  assert.deepStrictEqual(await page.setSeconds(300), { ok: true, sec: 300 }); assert.strictEqual(d.getElementById('time').value, '00:05:00');
  // Quotex snaps the time box to the durations it offers (57 s becomes 1:00): close enough is accepted and the real value is reported, far off is a failure
  { const c = build(), t = c.d.getElementById('time'); t.addEventListener('change', (e) => { const v = e.target.value; if (v === '00:00:57') e.target.value = '00:01:00'; if (v === '00:00:20') e.target.value = '00:05:00'; });
    assert.deepStrictEqual(await c.page.setSeconds(57), { ok: true, sec: 60, snapped: true });
    const far = await c.page.setSeconds(20); assert.strictEqual(far.ok, false); assert(/shows 300 s instead of 20 s/.test(far.why), far.why); }
  // Quotex's time box in clock mode (22:31): the bot presses "Switch time" first, so it never writes a duration into a clock box
  { const c = build({ clockTime: true }), t = c.d.getElementById('time'); let pressed = 0;
    c.d.getElementById('swt').addEventListener('click', () => { pressed++; t.value = '00:00:15'; });
    assert.strictEqual(c.page.timeNow(), 22 * 60 + 31, 'a clock value is not mistaken for a duration of 15 seconds');
    assert.deepStrictEqual(await c.page.setSeconds(58), { ok: true, sec: 58 }); assert.strictEqual(pressed, 1); assert.strictEqual(t.value, '00:00:58');
    assert.deepStrictEqual(await c.page.setSeconds(30), { ok: true, sec: 30 }); assert.strictEqual(pressed, 1, 'already a duration: the switch is not pressed again');
    const stuck = build({ clockTime: true }); const r = await stuck.page.setSeconds(58); assert.strictEqual(r.ok, false); assert(/clock time/.test(r.why), r.why); }
  // clock mode: the box is set to the time the candle closes, in whatever time zone Quotex shows
  { const now = 1_800_000_000 + 2, until = 1_800_000_060, local = -new Date(now * 1000).getTimezoneOffset();
    const hhmm = (t, off) => { const m = (((Math.floor(t / 60) + off) % 1440) + 1440) % 1440; return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };
    for (const off of [local, local + 30, local - 90]) {
      const c = build({ clockTime: true }), t = c.d.getElementById('time'); t.value = hhmm(now + 120, off);
      assert.strictEqual(c.page.timeMode(), 'clock');
      assert.deepStrictEqual(await c.page.setClock(until, now), { ok: true, clock: hhmm(until, off) }); assert.strictEqual(t.value, hhmm(until, off));
    }
    // from a duration: "Switch time" is pressed, then the closing time goes in
    { const c = build(), t = c.d.getElementById('time'); c.d.getElementById('swt').addEventListener('click', () => { t.value = hhmm(now + 90, local); });
      assert.strictEqual(c.page.timeMode(), 'timer'); assert.deepStrictEqual(await c.page.setClock(until, now), { ok: true, clock: hhmm(until, local) }); }
    // a box that ignores typing is stepped with its own - and + buttons
    { const c = build({ clockTime: true }), t = c.d.getElementById('time'); let held = hhmm(now + 300, local);
      const move = (by) => { const [h, m] = held.split(':').map(Number), x = (h * 60 + m + by + 1440) % 1440; held = `${String(Math.floor(x / 60)).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`; t.value = held; };
      t.value = held; t.addEventListener('change', () => { t.value = held; });
      for (const [id, x, by] of [['less', 1060, -1], ['more', 1210, 1]]) { const b = c.d.createElement('button'); b.id = id; b.setAttribute('data-r', `${x},170,30,30`); b.addEventListener('click', () => move(by)); t.parentElement.insertBefore(b, t); }
      assert.deepStrictEqual(await c.page.setClock(until, now), { ok: true, clock: hhmm(until, local) }); }
    // a box that can be neither typed into nor stepped: the step FAILS
    { const c = build({ clockTime: true }), t = c.d.getElementById('time'), stuck = hhmm(now + 120, local); t.value = stuck; t.addEventListener('change', () => { t.value = stuck; });
      const r = await c.page.setClock(until, now); assert.strictEqual(r.ok, false); assert(/instead of/.test(r.why), r.why); }
    // the zone written on the page wins
    { const c = build({ clockTime: true }), label = c.d.createElement('div'); label.setAttribute('data-r', '10,700,120,20'); label.textContent = '12:00:00 UTC+3:00'; c.d.body.appendChild(label);
      assert.deepStrictEqual(await c.page.setClock(until, now), { ok: true, clock: hhmm(until, 180) }); }
  }

  d.getElementById('stake').addEventListener('change', (e) => { e.target.value = '1 $'; });          // a box that refuses the value: the step must FAIL, not pretend
  const bad = await page.setStake(7); assert.strictEqual(bad.ok, false); assert(/shows 1/.test(bad.why));

  // Quotex's ceiling: a larger figure turns into it. Told apart from a box that does not work
  { const c = build(), box = c.d.getElementById('stake'); box.addEventListener('change', () => { if (parseFloat(box.value) > 3000) box.value = '3000 $'; });
    const over = await c.page.setStake(4539); assert.strictEqual(over.ok, false); assert.strictEqual(over.max, 3000, over.why); assert(/at most 3000/.test(over.why), over.why);
    assert.deepStrictEqual(await c.page.setStake(3000), { ok: true });
    const stuck = build(), s = stuck.d.getElementById('stake'); s.addEventListener('change', () => { s.value = '3000 $'; });       // ignores whatever is typed
    const no = await stuck.page.setStake(4539); assert.strictEqual(no.ok, false); assert.strictEqual(no.max, undefined); assert(/shows 3000 instead of 4539/.test(no.why), no.why); }

  // ---- pressing the button
  page.press(page.button('CALL')); assert.strictEqual(log.buy, 1); assert.strictEqual(log.sell, 0);
  page.press(page.button('PUT')); assert.strictEqual(log.sell, 1);
  assert.strictEqual(build({ noSell: true }).page.button('PUT'), null);
  assert.strictEqual(build({ noSell: true }).page.selfTest().find((r) => r.id === 'sell').ok, false);

  // ---- choosing the pair
  ({ page, d } = build());
  assert.deepStrictEqual(await page.selectPair('NZD/CHF (OTC)'), { ok: true, how: 'already' });
  let r = await page.selectPair('USD/DZD (OTC)'); assert.deepStrictEqual([r.ok, r.how], [true, 'tab']); assert.strictEqual(page.pair().name, 'USD/DZD (OTC)');
  r = await page.selectPair('GBP/JPY (OTC)'); assert.deepStrictEqual([r.ok, r.how], [true, 'search']); assert.strictEqual(page.pair().name, 'GBP/JPY (OTC)');
  r = await page.selectPair('EUR/AUD (OTC)'); assert.strictEqual(r.ok, false); assert(/not in the search results/.test(r.why));
  assert(page.sameName('EUR/USD (OTC)', 'eurusd otc') && !page.sameName('EUR/USD (OTC)', 'EUR/USD') && page.sameName('EUR/USD', 'EURUSD'));

  // ---- only an open tab, when asked so: the asset picker is left alone
  { const c = build(); let plus = 0; c.d.getElementById('plus').addEventListener('click', () => plus++);
    const no = await c.page.selectPair('GBP/JPY (OTC)', { add: false }); assert.deepStrictEqual([no.ok, no.missing], [false, true]); assert(/not open in a tab/.test(no.why)); assert.strictEqual(plus, 0); }
  // ---- closing a pair's tab: a named button, one known only by its place on the tab's corner, and one drawn only on the selected tab
  for (const closes of ['class', 'corner', 'active']) {
    const c = build({ closes }); c.d.getElementById('wide').remove();
    const r2 = await c.page.closeTab('USD/DZD (OTC)'); assert.deepStrictEqual(r2, { ok: true }, closes + ': ' + r2.why);
    assert.deepStrictEqual(c.page.tabs().map((t) => t.name), ['NZD/CHF (OTC)'], closes);
  }
  { const c = build(); c.d.getElementById('wide').remove();
    const r2 = await c.page.closeTab('USD/DZD (OTC)'); assert.strictEqual(r2.ok, false); assert(/no close button/.test(r2.why), r2.why); assert.strictEqual(c.page.tabs().length, 2); }
  // the close button only on the selected tab: the chart goes back to what it showed
  { const c = build({ closes: 'active', openTabs: ['USD/DZD (OTC)', 'NZD/CHF (OTC)', 'GBP/JPY (OTC)'] }); c.d.getElementById('wide').remove();
    assert.deepStrictEqual(await c.page.closeTab('GBP/JPY (OTC)'), { ok: true }); assert.strictEqual(c.page.pair().name, 'NZD/CHF (OTC)'); }
  { const says = (text, box = '400,300,200,30') => { const c = build(), m = c.d.createElement('div'); m.setAttribute('data-r', box); m.textContent = text; c.d.body.appendChild(m); return c.page.marketClosed(); };
    assert(says('The chart is not available at the moment'));
    assert(says('This asset is currently unavailable for trading, please choose another one from the list'), 'a long sentence counts too');
    assert(says('Not available at the moment'));
    assert(!says('Not available at the moment', '400,20,200,30'), 'words with no subject outside the chart are about something else');
    assert(!says('Deposits are open')); }
  // ---- so many tabs that the row runs on under the trade panel: the chart's pair is still the panel's, and those tabs are still tabs
  { const c = build({ pairName: 'GBP/CAD (OTC)', openTabs: ['GBP/CAD (OTC)', 'Ethereum (OTC)', 'Avalanche (OTC)'], closes: 'class' }); c.d.getElementById('wide').remove();
    const hid = c.d.querySelectorAll('#tabs .tab')[2]; hid.setAttribute('data-r', '1150,95,110,30'); hid.firstElementChild.setAttribute('data-r', '1150,95,100,30');
    assert.strictEqual(c.page.pair().name, 'GBP/CAD (OTC)');
    assert.deepStrictEqual(c.page.tabs().map((t) => t.name), ['GBP/CAD (OTC)', 'Ethereum (OTC)', 'Avalanche (OTC)']);
    const to = await c.page.selectPair('Avalanche (OTC)', { add: false }); assert.deepStrictEqual([to.ok, to.how], [true, 'tab']); assert.strictEqual(c.page.pair().name, 'Avalanche (OTC)');
    assert.deepStrictEqual(await c.page.closeTab('Avalanche (OTC)'), { ok: true }); }
  // ---- tabs that are not currency pairs: listed, switched to and closed like any other
  { const mixed = ['Bitcoin Cash (OTC)', 'Bitcoin (OTC)', 'Gold (OTC)', 'USCrude (OTC)', 'NZD/CHF (OTC)'];
    const c = build({ openTabs: mixed, closes: 'class', pays: { 'Gold (OTC)': 86, 'USCrude (OTC)': 74 } }); c.d.getElementById('wide').remove();
    assert.deepStrictEqual(c.page.tabs().map((t) => [t.name, t.payout]), [['Bitcoin Cash (OTC)', null], ['Bitcoin (OTC)', null], ['Gold (OTC)', 86], ['USCrude (OTC)', 74], ['NZD/CHF (OTC)', null]]);
    const to = await c.page.selectPair('Bitcoin (OTC)', { add: false }); assert.deepStrictEqual([to.ok, to.how], [true, 'tab']); assert.strictEqual(c.page.pair().name, 'Bitcoin (OTC)', 'its own tab, not Bitcoin Cash');
    assert.deepStrictEqual(await c.page.closeTab('USCrude (OTC)'), { ok: true });
    assert.deepStrictEqual(c.page.tabs().map((t) => t.name), ['Bitcoin Cash (OTC)', 'Bitcoin (OTC)', 'Gold (OTC)', 'NZD/CHF (OTC)']); }
  // ---- "market is closed", as the page says it
  { const c = build(); assert.strictEqual(c.page.marketClosed(), false); const m = c.d.createElement('div'); m.setAttribute('data-r', '400,300,200,30'); m.textContent = 'This market is closed'; c.d.body.appendChild(m); assert.strictEqual(c.page.marketClosed(), true); }

  // ---- your own selector wins
  const x = build(); x.d.getElementById('buy').className = 'weird'; x.d.getElementById('buy').textContent = '↑';
  assert.strictEqual(x.page.button('CALL'), null, 'a button without the word Buy is not found by text...');
  assert.strictEqual(P.create(x.d, x.w, { buy: 'button.weird' }).button('CALL').id, 'buy', '...but a selector from the settings finds it');
  console.log('page tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
