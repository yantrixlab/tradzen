// A fake Quotex-like page (header with the account label, pair tabs, a right-hand trade panel) shared by test_page.js and test_flow.js.
let JSDOM;
try { ({ JSDOM } = require(process.env.JSDOM_PATH ? require('path').join(process.env.JSDOM_PATH, 'node_modules', 'jsdom') : 'jsdom')); } catch (_) { JSDOM = null; }
const P = require('./page.js');

function build({ path = '/en/demo-trade', label = 'DEMO ACCOUNT', pairName = 'NZD/CHF (OTC)', openTabs = ['USD/DZD (OTC)', 'NZD/CHF (OTC)'], noSell = false, clockTime = false, chartLabels = ['15s'], closes = null, pays = {} } = {}) {
  const html = `<body>
  <div id="hdr" data-r="0,0,1280,60"><span id="acc" data-r="900,10,160,40">${label}<b>$493.60</b></span><span id="logo" data-r="10,10,80,40">QUOTEX</span></div>
  <div id="tf" data-r="10,500,60,200">${chartLabels.map((l, i) => `<div class="tfl" data-r="12,${520 + i * 40},40,30"><span data-r="12,${520 + i * 40},40,30">${l}</span></div>`).join('')}</div>
  <div id="wide" data-r="900,95,110,30"><span data-r="900,95,110,30">AUD/JPY (OTC) 77%</span></div>
  <div id="tabs" data-r="150,90,800,40"><button id="plus" data-r="160,95,30,30">+</button>
    ${openTabs.map((t, i) => `<div class="tab" data-r="${200 + i * 120},95,110,30" data-pair="${t}"><span data-r="${200 + i * 120},95,100,30">${t}</span>${pays[t] ? `<b data-r="${200 + i * 120},112,30,12">${pays[t]}%</b>` : ''}</div>`).join('')}</div>
  <div id="panel" data-r="1040,60,240,700">
    <div id="ph" data-r="1050,100,200,30"><span id="pname" data-r="1050,100,120,24">${pairName}</span><span id="ppay" data-r="1180,100,40,24">83%</span></div>
    <label data-r="1050,150,100,20">Time</label><input id="time" data-r="1100,170,100,30" value="${clockTime ? '22:31' : '00:00:15'}"><a id="swt" data-r="1050,205,100,14">SWITCH TIME</a>
    <label data-r="1050,220,100,20">Investment</label><input id="stake" data-r="1100,240,100,30" value="20 $">
    <div id="pay" data-r="1050,290,180,20">Payout <span data-r="1150,290,60,20">36.60 $</span></div>
    <button id="buy" data-r="1050,330,180,50">Buy</button>${noSell ? '' : '<button id="sell" data-r="1050,400,180,50">Sell</button>'}
  </div>
  <div id="picker" data-r="0,0,0,0"><input id="search" placeholder="Search asset" data-r="0,0,0,0"></div></body>`;
  const dom = new JSDOM(html, { url: 'https://quotex.com' + path, pretendToBeVisual: true, runScripts: 'outside-only' });
  const w = dom.window, d = w.document;
  Object.defineProperty(w, 'innerWidth', { value: 1280 });
  w.Element.prototype.getBoundingClientRect = function () {
    let el = this;
    while (el && !(el.getAttribute && el.getAttribute('data-r'))) el = el.parentElement;
    const [x, y, wd, h] = el ? el.getAttribute('data-r').split(',').map(Number) : [0, 0, 0, 0];
    return { left: x, top: y, width: wd, height: h, right: x + wd, bottom: y + h, x, y };
  };
  const log = { buy: 0, sell: 0 };
  d.getElementById('buy').addEventListener('click', () => log.buy++);
  const sell = d.getElementById('sell'); if (sell) sell.addEventListener('click', () => log.sell++);
  // components that reformat what is typed, like the real boxes: "5" -> "5 $", "00:01:00" stays
  d.getElementById('stake').addEventListener('change', (e) => { const v = parseFloat(e.target.value); if (!Number.isNaN(v)) e.target.value = v + ' $'; });
  // a tab's close button, as `closes` says: 'class' (named), 'corner' (nothing but its place), 'active' (drawn only once the tab is selected)
  const addClose = (t) => {
    if (t.querySelector('[data-x]')) return;
    const x = Number(t.getAttribute('data-r').split(',')[0]), b = d.createElement('button');
    b.setAttribute('data-x', '1'); b.setAttribute('data-r', `${x + 98},90,16,16`); if (closes === 'class') b.className = 'tab-close';
    b.addEventListener('click', (e) => {
      e.stopPropagation(); const was = d.getElementById('pname').textContent === t.dataset.pair; t.remove();
      const next = d.querySelector('.tab'); if (was && next) d.getElementById('pname').textContent = next.dataset.pair;
    });
    t.appendChild(b);
  };
  d.querySelectorAll('.tab').forEach((t) => {
    const down = d.createElement('button'); down.className = 'chevron'; down.setAttribute('data-r', `${Number(t.getAttribute('data-r').split(',')[0]) + 90},106,14,14`); t.appendChild(down);   // (never to be taken for the close button)
    if (closes === 'class' || closes === 'corner') addClose(t);
    if (closes === 'active') t.addEventListener('click', () => addClose(t));
  });
  // tabs switch the pair; the picker opens with "+" and lists results
  d.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => { const [n, pay] = [t.dataset.pair, 83]; d.getElementById('pname').textContent = n; d.getElementById('ppay').textContent = pay + '%'; }));
  d.getElementById('plus').addEventListener('click', () => { d.getElementById('picker').setAttribute('data-r', '300,100,300,300'); d.getElementById('search').setAttribute('data-r', '310,110,280,30'); });
  d.getElementById('search').addEventListener('input', (e) => {
    const old = d.getElementById('results'); if (old) old.remove();
    const r = d.createElement('div'); r.id = 'results'; r.setAttribute('data-r', '300,150,300,200');
    if (/gbp/i.test(e.target.value)) { r.innerHTML = '<div class="res" data-r="310,160,280,30"><span data-r="310,160,200,30">GBP/JPY (OTC)</span><span data-r="520,160,50,30">91%</span></div>'; r.firstChild.addEventListener('click', () => { d.getElementById('pname').textContent = 'GBP/JPY (OTC)'; d.getElementById('ppay').textContent = '91%'; }); }
    d.getElementById('picker').appendChild(r);
  });
  return { w, d, log, page: P.create(d, w, {}) };
}

module.exports = { build, JSDOM };
