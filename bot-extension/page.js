/* Tradzen Bot - the Quotex page, as a person sees it. DOM only: read what is on screen, set the pair / stake / time, press Buy or Sell.
 *
 * Quotex's markup is not documented and changes, so nothing here depends on a class name. Controls are found by what they SAY (Buy, Sell, "DEMO ACCOUNT", a pair name,
 * a payout) and WHERE they are (the trade panel is the right-hand column). You can override any finder with a CSS selector in the panel (settings -> "Page selectors").
 * Every value is READ BACK after it is set; if the page does not show what was asked for, the step fails and no trade is placed. selfTest() reports what could be
 * found without clicking anything, and live trading cannot be armed until it is green.
 */
(function (root) {
  'use strict';

  const SIDE_WORDS = { CALL: ['buy', 'up', 'call', 'higher'], PUT: ['sell', 'down', 'put', 'lower'] };
  const PAIRS_MAX = 400;                 // places naming a pair that a page may hold before the one looked for (open tabs, lists, the trade history)
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

  function create(doc, win, selectors, connection) {
    const sel = selectors || {};
    const txt = (el) => (el && el.textContent ? el.textContent.replace(/[\s\u00a0]+/g, ' ').trim() : '');
    const rect = (el) => el.getBoundingClientRect();
    const visible = (el) => { const r = rect(el); return r.width > 0 && r.height > 0; };
    /** The trade panel is the right-hand column. A fixed share of the window is only a start: on a wide window the row of pair tabs ("Polkadot (OTC) 92%", "AUD/JPY (OTC) 77%") reaches into
     *  that share and was mistaken for the panel's pair. The panel really begins where its time box does, so that is used when the box can be found. */
    const panelLeft = () => {
      const base = (win.innerWidth || 1280) * 0.62;
      const box = all('input').find((el) => /^\d{1,2}:\d{2}(:\d{2})?$/.test(String(el.value || '').trim()) && visible(el));
      return box ? Math.max(base, rect(box).left - 110) : base;   // the box sits between a - and a + button, inside the card: the Buy / Sell buttons start ~70 px further left than the box itself
    };
    const inPanel = (el) => rect(el).left >= panelLeft();
    const all = (q) => Array.from(doc.querySelectorAll(q));
    const custom = (key) => { if (!sel[key]) return null; try { return all(sel[key]).find(visible) || null; } catch (_) { return null; } };
    /** elements whose OWN text passes `test`: a walk over text nodes, which costs no layout (measuring every element of a busy page every second would stutter the chart).
     *  `max` is how many are collected BEFORE the caller looks at where they are, so a search for pair names needs room for MANY: every open tab is one, and the tabs come first. */
    function leaves(test, max = 60, longest = 60) {
      const out = [], body = doc.body;
      if (!body) return out;
      const w = doc.createTreeWalker(body, 4 /* SHOW_TEXT */);
      let n, seen = 0;
      while ((n = w.nextNode()) && seen++ < 30000) {
        const t = (n.nodeValue || '').replace(/[\s\u00a0]+/g, ' ').trim();
        if (!t || t.length > longest || !test(t)) continue;
        const el = n.parentElement;
        if (el && !out.includes(el)) { out.push(el); if (out.length >= max) break; }
      }
      return out;
    }
    /** the short text of an element or, failing a match, of its parent / grandparent (a label and its value are often siblings) */
    function around(el, re, len = 60) {
      for (let e = el, i = 0; e && i < 3; e = e.parentElement, i++) { const t = txt(e); if (t.length <= len && re.test(t)) return t; }
      return null;
    }
    const waitFor = async (fn, ms = 3000, step = 100) => { const end = Date.now() + ms; for (;;) { const v = fn(); if (v) return v; if (Date.now() > end) return null; await sleep(step); } };

    // ---------------------------------------------------------------- which account
    /** 'demo' | 'live' | null. The address and the label in the header must agree. The real account is never taken from the address alone: it needs the label, or, where the
     *  page shows none, what the page's own connection told Quotex (`connection`: 'demo' | 'live' | null, from bot-hook.js). */
    const ACC_RE = /\b(demo|live|real)\s*account\b/i;
    const accLabels = () => leaves((t) => ACC_RE.test(t), 6).filter((el) => rect(el).top < 100 && visible(el));
    function account() {
      const path = (win.location && win.location.pathname) || '';
      const url = /\/demo-trade/i.test(path) ? 'demo' : /\/trade(\/|$)/i.test(path) ? 'live' : null;
      const els = accLabels();
      const label = els.length ? (/demo/i.test(ACC_RE.exec(txt(els[0]))[1]) ? 'demo' : 'live') : null;
      if (url && label && url !== label) return { account: null, url, label, why: 'The address says ' + url + ' but the page label says ' + label + '.' };
      if (label) return { account: label, url, label };
      if (url === 'demo') return { account: 'demo', url, label };
      const wire = connection ? connection() || null : null;
      if (url === 'live' && wire === 'live') return { account: 'live', url, label };
      return { account: null, url, label, why: url === 'live' ? `The page is on the real-money address but shows no account label, and its connection to Quotex ${wire ? 'says demo' : 'has not said which account it is (press F5 on this page)'}, so it is not treated as the real account.` : 'No account label found.' };
    }

    /** The balance shown in the header next to the account label, or null. */
    function balance() {
      for (const el of accLabels()) {
        const t = around(el, /\d[\d,]*\.\d{2}/, 60), m = t && /(-?\d[\d,]*\.\d{2})/.exec(t);
        if (m) return parseFloat(m[1].replace(/,/g, ''));
      }
      return null;
    }

    // ---------------------------------------------------------------- pair and payout
    const NAMED = /[A-Za-z]{3}\s?\/\s?[A-Za-z]{3}|\(OTC\)/i;          // a currency pair, or anything else Quotex marks "(OTC)" (Gold, USCrude, Bitcoin ...)
    /** Is this name one of the row of pair tabs? There, a strip no taller than a tab names another pair too; the trade panel's header names only its own. Position cannot tell:
     *  with many tabs open the row runs on to the right, out of sight UNDER the trade panel. */
    function inTabRow(el) {
      for (let e = el.parentElement; e && e !== doc.body && rect(e).height <= 120; e = e.parentElement) {
        const w = doc.createTreeWalker(e, 4 /* SHOW_TEXT */), seen = new Set();
        let n;
        while (seen.size < 2 && (n = w.nextNode())) if (NAMED.test(n.nodeValue || '')) seen.add(norm(n.nodeValue.replace(/\d+\s?%/, '')));
        if (seen.size > 1) return true;
      }
      return false;
    }
    /** In the trade panel's column AND not a tab that has run on underneath it. */
    const panelName = (el) => inPanel(el) && !inTabRow(el);
    const PAIR_FULL = /^([A-Za-z]{3}\s?\/\s?[A-Za-z]{3}|[A-Za-z][A-Za-z0-9 .&'\-]{1,24})\s*\(OTC\)(?:\s*\+?(\d{2,3})\s?%)?$|^([A-Za-z]{3}\s?\/\s?[A-Za-z]{3})(?:\s*\+?(\d{2,3})\s?%)?$/;
    function pair() {
      const c = custom('pair');
      if (c) return { name: txt(c), payoutHeader: null, via: 'selector' };
      let left = null;                                                  // (the panel's edge is worked out once, not for every name)
      for (const el of leaves((t) => /[A-Za-z]{3}\s?\/\s?[A-Za-z]{3}|\(OTC\)/i.test(t), PAIRS_MAX)) {
        if (!visible(el) || rect(el).top > 260 || rect(el).left < (left === null ? (left = panelLeft()) : left) || inTabRow(el)) continue;
        const t = around(el, PAIR_FULL, 40), m = t && PAIR_FULL.exec(t);
        if (!m) continue;
        const name = (m[1] ? m[1] + ' (OTC)' : m[3]).replace(/\s+/g, ' ');
        const near = m[2] || m[4] || ((txt(el.parentElement).match(/\b(\d{2,3})\s?%/) || [])[1]);
        return { name, payoutHeader: near ? +near : null };
      }
      return null;
    }

    const NAMES = /[A-Za-z]{3}\s?\/\s?[A-Za-z]{3}(\s*\(OTC\))?|\(OTC\)/gi;           // one match per name, so two tabs' text can be told from one
    /** The pair a label stands for, as "EUR/USD (OTC)" / "Gold (OTC)", or null. */
    function nameAt(el) {
      const t = around(el, PAIR_FULL, 40) || txt(el), m = /([A-Za-z]{3}\s?\/\s?[A-Za-z]{3})(\s*\(OTC\))?/.exec(t);
      if (m) return m[1].replace(/\s/g, '') + (m[2] ? ' (OTC)' : '');
      const f = PAIR_FULL.exec(t);
      return f && f[1] ? f[1].trim() + ' (OTC)' : null;
    }

    // ---------------------------------------------------------------- inputs
    const isTime = (v) => /^\d{1,2}:\d{2}(:\d{2})?$/.test(String(v || '').trim());
    function inputs() {
      const list = all('input').filter((el) => visible(el) && inPanel(el) && el.type !== 'checkbox' && el.type !== 'radio');
      const time = custom('time') || list.find((el) => isTime(el.value)) || null;
      const stake = custom('stake') || list.find((el) => el !== time && /^\s*[\d.,]+\s*[^\d\s]{0,3}\s*$/.test(el.value || '')) || null;
      return { time, stake };
    }
    const numberOf = (v) => { const m = /[\d.,]+/.exec(String(v || '').replace(/\s/g, '')); return m ? parseFloat(m[0].replace(/,/g, '')) : null; };
    const secondsOf = (v) => { const p = String(v || '').trim().split(':').map(Number); if (p.some((x) => !Number.isFinite(x)) || p.length < 2) return null; return p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p[0] * 60 + p[1]; };
    const stakeNow = () => { const i = inputs().stake; return i ? numberOf(i.value) : null; };
    const timeNow = () => { const i = inputs().time; return i ? secondsOf(i.value) : null; };

    /** Payout percentage from "Payout 36.60 $" against the stake in the box (that is what the broker will really pay), else the % next to the pair name. */
    function payout() {
      const st = stakeNow();
      for (const el of leaves((t) => /^payout/i.test(t), 4)) {
        if (!visible(el) || !inPanel(el)) continue;
        const t = around(el, /payout\s*[\d.,]+/i, 40), m = t && /payout\s*([\d.,]+)/i.exec(t);
        if (m && st) { const amt = parseFloat(m[1].replace(/,/g, '')); if (amt > st) return Math.round((amt / st - 1) * 1000) / 10; }
      }
      const p = pair();
      return p && p.payoutHeader ? p.payoutHeader : null;
    }

    function setValue(el, value) {
      el.focus && el.focus();
      const desc = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value');
      if (desc && desc.set) desc.set.call(el, value); else el.value = value;
      el.dispatchEvent(new win.Event('input', { bubbles: true }));
      el.dispatchEvent(new win.Event('change', { bubbles: true }));
      el.blur && el.blur();
    }
    async function setStake(x) {
      const i = inputs().stake;
      if (!i) return { ok: false, why: 'The stake box was not found.' };
      setValue(i, String(x));
      const ok = await waitFor(() => Math.abs((stakeNow() ?? -1) - x) < 0.005, 1500);
      if (ok) return { ok: true };
      const shown = stakeNow(), max = await stakeCeiling(x, shown);
      return max ? { ok: false, max, why: `Quotex takes at most ${max} in one trade (asked for ${x}).` } : { ok: false, why: `The stake box shows ${shown} instead of ${x}.` };
    }
    /** Quotex has a ceiling of its own on one trade: the box turns a larger figure into it, at once or a moment later. Confirmed, not guessed: the box must take a smaller figure, and
     *  then turn the larger one into the same figure again. null when that is not what happens (a box that simply does not work stays a failure). */
    async function stakeCeiling(x, shown) {
      const i = inputs().stake;
      if (!i || shown === null || !(shown >= 2 && shown < x)) return null;
      setValue(i, String(shown - 1));
      if (!await waitFor(() => stakeNow() === shown - 1, 600, 50)) return null;
      setValue(i, String(x));
      return await waitFor(() => stakeNow() === shown, 1500, 50) ? shown : null;
    }
    /** Quotex's time box has two modes: a duration (00:00:15) and a clock time of day (22:31, the moment the trade ends). A value with only two parts is the clock mode; the "Switch time"
     *  link under the box goes from one to the other. setSeconds works in the first, setClock in the second. */
    const switchTime = () => leaves((t) => /^switch\s*time$/i.test(t.trim()), 4).find((el) => visible(el) && inPanel(el)) || null;
    async function ensureDuration() {
      const i = inputs().time;
      if (!i || (i.value.match(/:/g) || []).length !== 1) return { ok: true };
      const sw = switchTime();
      if (!sw) return { ok: true, clock: true };                       // no such control: maybe a mm:ss box, try it as one
      press(sw.closest('button,[role="button"],a') || sw);
      const done = await waitFor(() => (((inputs().time || {}).value || '').match(/:/g) || []).length === 2, 1500);
      return done ? { ok: true, switched: true } : { ok: false, why: 'The time box shows a clock time (' + i.value + '), and pressing "Switch time" did not change it to a duration. Switch it to a duration (00:00:15) by hand.' };
    }
    async function setSeconds(sec) {
      const sw = await ensureDuration();
      if (!sw.ok) return sw;
      const i = inputs().time;
      if (!i) return { ok: false, why: 'The time box was not found (is it set to a duration and not a clock time?).' };
      const three = (i.value.match(/:/g) || []).length === 2, h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60, p = (v) => String(v).padStart(2, '0');
      setValue(i, three ? `${p(h)}:${p(m)}:${p(s)}` : `${p(h * 60 + m)}:${p(s)}`);
      const near = (v) => v !== null && Math.abs(v - sec) <= Math.max(5, sec * 0.12);
      let ok = await waitFor(() => timeNow() === sec, 250, 50);
      if (!ok && !near(timeNow())) ok = await waitFor(() => timeNow() === sec, 1250);       // (a box already on a close duration of its own will not move: no time to lose)
      if (ok) return { ok: true, sec };
      // Quotex only offers certain durations (5, 10, 15, 30 s, 1 min ...) and snaps the box to one of them: 57 s becomes 1:00. Take what the box shows when it is close to what was asked for
      // (the trade then ends a few seconds after the signal's candle instead of exactly at it); a box that ends up far from it is still a failure.
      const got = timeNow();
      if (near(got)) return { ok: true, sec: got, snapped: true };
      return { ok: false, why: `The time box shows ${got} s instead of ${sec} s.` };
    }

    // ---------------------------------------------------------------- clock mode: the box holds the moment the trade ends
    const timeMode = () => { const i = inputs().time; return i && (i.value.match(/:/g) || []).length === 1 && switchTime() ? 'clock' : 'timer'; };
    const timeText = () => { const i = inputs().time; return i ? String(i.value).trim() : null; };
    const DAY = 1440, wrap = (m) => ((m % DAY) + DAY) % DAY, two = (v) => String(v).padStart(2, '0');
    const nearest = (m) => (wrap(m) > DAY / 2 ? wrap(m) - DAY : wrap(m));
    let zone = null;                                   // minutes east of UTC of the clock times Quotex shows, once known
    /** A "UTC+5:30" written on the page, if there is one. */
    function zoneLabel() {
      const re = /\bUTC\s?([+\-\u2212])\s?(\d{1,2})(?::?([0-5]\d))?\b/i;
      const el = leaves((t) => re.test(t), 3).find(visible), m = el && re.exec(txt(el));
      return m ? (m[1] === '+' ? 1 : -1) * (Number(m[2]) * 60 + Number(m[3] || 0)) : null;
    }
    /** From the box itself: it offers a moment a few minutes ahead at most, in a zone a whole number of quarter hours from the browser's. null when what it shows cannot be read that way. */
    function zoneFromBox(now) {
      const shown = secondsOf(timeText());             // for "05:34" that is the minute of the day
      if (shown === null) return null;
      const local = -new Date(now * 1000).getTimezoneOffset(), ahead = nearest(shown - Math.floor(now / 60) - local), shift = 15 * Math.floor(ahead / 15);
      return ahead - shift <= 5 ? local + shift : null;
    }
    /** The - and + buttons on either side of the time box. */
    function stepButtons(box) {
      const r = rect(box), cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      const near = all('button,[role="button"]').concat(leaves((t) => /^[+\-\u2212\u2013]$/.test(t), 30).map((el) => el.closest('button,[role="button"]') || el))
        .filter((el) => el !== box && !el.contains(box) && visible(el));
      const side = (sign) => {
        const found = near.map((el) => { const b = rect(el); return { el, dx: (b.left + b.width / 2 - cx) * sign, dy: Math.abs(b.top + b.height / 2 - cy) }; })
          .filter((x) => x.dx > 0 && x.dx <= 200 && x.dy <= Math.max(20, r.height / 2 + 5)).sort((a, b) => a.dx - b.dx)[0];
        return found ? found.el : null;
      };
      return { minus: side(-1), plus: side(1) };
    }
    async function nudge(btn) { const was = timeText(); press(btn); return !!await waitFor(() => timeText() !== was, 300, 20); }
    async function ensureClock() {
      if (!inputs().time) return { ok: false, why: 'The time box was not found.' };
      if (timeMode() === 'clock') return { ok: true };
      const sw = switchTime();
      if (!sw) return { ok: false, why: 'No "Switch time" link was found, so the time box cannot be put in clock mode.' };
      press(sw.closest('button,[role="button"],a') || sw);
      return await waitFor(() => timeMode() === 'clock', 1500) ? { ok: true } : { ok: false, why: 'Pressing "Switch time" did not put the time box in clock mode.' };
    }
    /** Set the box to the clock time of `until` (seconds since 1970). `now` is the server's clock. */
    async function setClock(until, now) {
      const sw = await ensureClock();
      if (!sw.ok) return sw;
      let off = zoneLabel();
      if (off === null) off = zone !== null ? zone : zoneFromBox(now);
      if (off === null) {                              // the box holds a moment far from now: take it down to the earliest it offers, and read that
        const { minus } = stepButtons(inputs().time);
        for (let n = 0; minus && n < 30; n++) if (!await nudge(minus)) break;
        off = zoneFromBox(now);
      }
      if (off === null) return { ok: false, why: `The time box shows ${timeText()}: the bot cannot tell which time zone that is, so it cannot set the candle's closing time.` };
      zone = off;
      const minute = wrap(Math.floor(until / 60) + off), want = `${two(Math.floor(minute / 60))}:${two(minute % 60)}`, done = { ok: true, clock: want };
      if (timeText() === want) return done;
      setValue(inputs().time, want);
      if (await waitFor(() => timeText() === want, 250, 30)) return done;
      for (let n = 0; n < 40 && timeText() !== want; n++) {        // a box that does not take typing: step it with its own buttons
        const at = secondsOf(timeText()), buttons = stepButtons(inputs().time), btn = at === null ? null : nearest(minute - at) > 0 ? buttons.plus : buttons.minus;
        if (!btn || !await nudge(btn)) break;
      }
      return timeText() === want ? done : { ok: false, why: `The time box shows ${timeText()} instead of ${want} (the candle's closing time).` };
    }

    // ---------------------------------------------------------------- the buttons
    function button(side) {
      const c = custom(side === 'CALL' ? 'buy' : 'sell');
      if (c) return c;
      const words = SIDE_WORDS[side];
      const W = win.innerWidth || 1280;
      let found = leaves((t) => words.includes(t.toLowerCase()), 40).filter((el) => visible(el) && inPanel(el));
      // not found by the panel's edge (a layout this code has not seen): any exact Buy / Sell word in the right-hand half, below the row of pair tabs
      if (!found.length) found = leaves((t) => words.includes(t.toLowerCase()), 40).filter((el) => visible(el) && rect(el).left >= W * 0.5 && rect(el).top > 220);
      if (!found.length) return null;
      const area = (el) => { const r = rect(el); return r.width * r.height; };
      const btn = found.map((el) => el.closest('button,[role="button"],a') || el);
      return btn.sort((a, b) => area(b) - area(a))[0];
    }
    function press(el) {
      for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) {
        const Ev = type.startsWith('pointer') && win.PointerEvent ? win.PointerEvent : win.MouseEvent;
        el.dispatchEvent(new Ev(type, { bubbles: true, cancelable: true, view: win, button: 0 }));
      }
    }

    // ---------------------------------------------------------------- Quotex's "Do you confirm this trade?" box
    /** The box Quotex puts up, on some accounts, after Buy / Sell: what it says the trade is, and its two buttons. null when there is none on screen. */
    function tradeConfirm() {
      const find = (re) => leaves((t) => re.test(t), 3).find(visible) || null;
      const yes = find(/^yes,?\s*proceed$/i), no = find(/^no,?\s*go back$/i);
      if (!yes || !no) return null;
      for (let e = yes.parentElement; e && e !== doc.body; e = e.parentElement) {
        const t = txt(e);
        if (!/asset:/i.test(t) || !/investment:/i.test(t)) continue;
        const m = (re) => { const x = re.exec(t); return x ? x[1].trim() : null; }, type = m(/type:\s*(buy|sell|up|down|call|put)/i), time = m(/time:\s*(\d{1,2}:\d{2}(?::\d{2})?)/i);
        return { time, asset: m(/asset:\s*(.+?)\s*type:/i), side: type ? (SIDE_WORDS.CALL.includes(type.toLowerCase()) ? 'CALL' : 'PUT') : null, amount: numberOf(m(/investment:\s*[^\d]{0,4}(\d[\d.,\s]*)/i)),
                 seconds: time ? secondsOf(time) : null, yes: yes.closest('button,[role="button"]') || yes, no: no.closest('button,[role="button"]') || no };
      }
      return null;
    }

    // ---------------------------------------------------------------- choosing the pair
    /** The pairs open as tabs above the chart, left to right: [{ name, payout }]. */
    function tabs() {
      const out = [];
      for (const el of leaves((t) => NAMED.test(t), PAIRS_MAX)) {
        if (!visible(el) || rect(el).top >= 220 || panelName(el)) continue;
        const name = nameAt(el);
        if (!name || out.some((x) => x.name === name)) continue;
        const pay = /\b(\d{2,3})\s?%/.exec(around(el, /\d\s?%/, 40) || '');
        out.push({ name, payout: pay ? +pay[1] : null });
      }
      return out;
    }
    const sameName = (a, b) => { const x = norm(a), y = norm(b); return !!x && !!y && (x === y || x.replace('otc', '') === y.replace('otc', '') && (x.includes('otc') === y.includes('otc'))); };
    /** make `name` (e.g. 'EUR/USD (OTC)') the pair on the chart: an open pair tab first, else the asset search. With `add: false` only a pair already open in a tab is taken. */
    async function selectPair(name, { add = true } = {}) {
      const isNow = () => { const p = pair(); return p && sameName(p.name, name); };
      if (isNow()) return { ok: true, how: 'already' };
      const want = norm(name);
      const other = (el) => (sameName(nameAt(el), name) ? 0 : 1);          // "Bitcoin" is also in "Bitcoin Cash": its own tab first
      const tab = leaves((t) => norm(t).includes(want.replace(/otc$/, '')), 10).filter((el) => visible(el) && rect(el).top < 220 && !panelName(el)).sort((a, b) => other(a) - other(b) || txt(a).length - txt(b).length)[0];
      if (tab) {
        press(tab.closest('button,[role="button"],a,[class*="tab" i]') || tab);
        if (await waitFor(isNow, 7000, 80)) return { ok: true, how: 'tab' };          // Quotex loads the new pair's history first: it can take several seconds
      }
      if (!add) return { ok: false, missing: !tab, why: tab ? `The chart did not switch to ${name} within 7 s of pressing its tab.` : `${name} is not open in a tab.` };
      const plus = leaves((t) => t === '+', 6).find((el) => visible(el) && rect(el).top < 220 && rect(el).left < 400);
      const shown = (pair() || {}).name || 'unknown';
      if (!plus) return { ok: false, why: tab ? `The chart did not switch to ${name} within 7 s of pressing its tab (the page shows ${shown}).` : `${name} is not open in a tab and the "+" asset picker was not found (the page shows ${shown}).` };
      press(plus);
      const box = await waitFor(() => all('input').find((el) => visible(el) && /search|asset|find/i.test((el.placeholder || '') + (el.getAttribute('aria-label') || ''))) || null, 2000);
      if (!box) return { ok: false, why: 'The asset picker opened without a search box.' };
      setValue(box, name.replace(/\s*\(OTC\)/i, ''));
      await sleep(700);
      const hit = leaves((t) => sameName(t.replace(/\s*\d{2,3}\s?%.*$/, ''), name), 10).filter(visible)[0];
      if (!hit) return { ok: false, why: `${name} was not in the search results.` };
      press(hit.closest('button,[role="button"],li,a') || hit);
      return (await waitFor(isNow, 3000)) ? { ok: true, how: 'search' } : { ok: false, why: `The chart did not switch to ${name}.` };
    }

    // ---------------------------------------------------------------- closing a pair tab
    /** The tab of `name` above the chart: the largest box around its label that is still about this one pair. */
    function tabOf(name) {
      for (const el of leaves((t) => NAMED.test(t), PAIRS_MAX)) {
        if (!visible(el) || rect(el).top >= 220 || panelName(el)) continue;
        const found = nameAt(el);
        if (!found || !sameName(found, name)) continue;
        let box = el;
        for (let e = el.parentElement; e && e !== doc.body; e = e.parentElement) {
          if ((txt(e).match(NAMES) || []).length > 1 || rect(e).width > 340 || rect(e).height > 110) break;
          box = e;
        }
        return box;
      }
      return null;
    }
    /** The tab's own close button: what is named so (or says x), else a small control sitting on the tab's top right corner. Only ever looked for inside that one tab. */
    function closeButton(box) {
      const inside = Array.from(box.querySelectorAll('*'));
      const named = (e) => ['class', 'aria-label', 'title', 'data-testid', 'data-test'].some((k) => /close(?!d)|remove|delete/i.test(e.getAttribute(k) || ''));
      const found = inside.find((e) => named(e) || /^[x\u00d7\u2715\u2716\u2a2f]$/i.test(txt(e)));
      if (found) return found;
      const b = rect(box);
      return inside.find((e) => {
        if (!/^(button|svg)$/i.test(e.tagName) && e.getAttribute('role') !== 'button') return false;
        const r = rect(e);
        return r.width > 0 && r.width <= 34 && r.height <= 34 && r.left + r.width / 2 >= b.left + b.width - 30 && r.top + r.height / 2 <= b.top + 16;
      }) || null;
    }
    /** Close the tab of `name`. A close button may be drawn only under the mouse, or only on the tab that is selected: both are tried. Read back: the tab has to be gone. */
    async function closeTab(name) {
      const gone = () => !tabs().some((t) => sameName(t.name, name));
      const lookIn = async (box, ms) => {
        for (const type of ['pointerover', 'mouseover']) box.dispatchEvent(new win.MouseEvent(type, { bubbles: true, view: win }));
        return waitFor(() => closeButton(box), ms, 50);
      };
      let box = tabOf(name);
      if (!box) return { ok: true, how: 'gone' };
      const was = (pair() || {}).name;
      const back = async () => { if (was && !sameName(was, name) && !sameName((pair() || {}).name, was)) await selectPair(was, { add: false }); };     // the chart goes back to what it showed
      let x = await lookIn(box, 300);
      if (!x && (await selectPair(name, { add: false })).ok && (box = tabOf(name))) x = await lookIn(box, 700);
      if (!x) { await back(); return { ok: false, why: 'no close button was found on its tab' }; }
      press(x);
      const closed = await waitFor(gone, 2500, 80);
      await back();
      return closed ? { ok: true } : { ok: false, why: 'pressing its close button did not close it' };
    }
    /** Does the page say that what is on the chart cannot be traded ("Market is closed", "Asset is not available")? */
    const CLOSED_RE = /\b(chart|market|asset|pair|instrument|trading)\b[^.!?]{0,40}\b(closed|unavailable|not available|suspended)\b/i;
    const LATER_RE = /\b(not available|unavailable|closed)\b[^.!?]{0,20}\b(at the moment|right now|for now)\b|\b(currently|temporarily)\s+(not available|unavailable|closed)\b/i;      // says no subject: only over the chart
    const overChart = (el) => { const r = rect(el); return r.top >= 140 && r.left >= 60 && !inPanel(el); };
    const marketClosed = () => leaves((t) => CLOSED_RE.test(t) || LATER_RE.test(t), 6, 160).some((el) => visible(el) && (CLOSED_RE.test(txt(el)) || overChart(el)));

    /** The timeframe of the chart as the page shows it: the one short label like "15s" or "5m" in the toolbar left of the chart. Read from the page itself, so it needs neither the Sniffer nor
     *  the server. While the period menu is open the whole list shows (several labels), and then nothing is claimed. Seconds, or null. */
    function chartSeconds() { try { return chartSeconds0(); } catch (_) { return null; } }
    /** The period labels the page shows near the chart toolbar ("15s", "1m"), as written: for the Diagnostics, when chartSeconds cannot decide between them. */
    function chartLabels() { const seen = []; try { chartSeconds0(seen); } catch (_) { /* none */ } return seen; }
    function chartSeconds0(seen) {
      const W = win.innerWidth || 1280, found = new Set();
      const RE = /^(\d{1,2})\s?([smhd])$/i;
      for (const el of leaves((t) => RE.test(t), 8)) {
        if (!visible(el)) continue;
        const r = rect(el); if (r.left > Math.min(300, W * 0.2) || r.top < 90) continue;
        // the element's own text nodes (its textContent may hold more than the label); a page change must never throw here
        for (const n of Array.from(el.childNodes)) {
          const m = n.nodeType === 3 ? RE.exec((n.nodeValue || '').replace(/[\s\u00a0]+/g, ' ').trim()) : null;
          if (m) { found.add(+m[1] * { s: 1, m: 60, h: 3600, d: 86400 }[m[2].toLowerCase()]); if (seen) seen.push(m[0].replace(/\s/g, '')); }
        }
      }
      return found.size === 1 ? [...found][0] : null;
    }

    // ---------------------------------------------------------------- everything at once
    function snapshot() {
      const acc = account(), p = pair();
      return { account: acc.account, accountWhy: acc.why || null, balance: balance(), pair: p ? p.name : null, payout: payout(), stake: stakeNow(), seconds: timeNow(), tf: chartSeconds() };
    }

    /** what can be found right now, without clicking anything: the "Page check" in the panel */
    function selfTest() {
      const acc = account(), p = pair(), i = inputs(), buy = button('CALL'), sell = button('PUT'), po = payout();
      const row = (id, label, ok, detail) => ({ id, label, ok: !!ok, detail });
      return [
        row('account', 'Account (demo or real)', acc.account, acc.account ? `${acc.account.toUpperCase()}${acc.url ? ' (address ' + acc.url + ')' : ''}` : acc.why),
        row('balance', 'Balance', balance() !== null, balance() !== null ? String(balance()) : 'not found (not needed to trade, but needed for % stakes)'),
        row('pair', 'Current pair', p, p ? p.name : 'not found'),
        row('payout', 'Payout', po, po ? po + '%' : 'not found'),
        row('stake', 'Stake box', i.stake, i.stake ? 'shows ' + i.stake.value : 'not found'),
        row('time', 'Time box', i.time, i.time ? 'shows ' + i.time.value : 'not found (needs a duration like 00:01:00, not a clock time)'),
        row('buy', 'Buy button', buy, buy ? 'found' : 'not found'),
        row('sell', 'Sell button', sell, sell ? 'found' : 'not found'),
      ];
    }

    /** the address of the same page on the other account */
    function otherAccountUrl(kind) {
      const l = win.location, path = l.pathname;
      const to = kind === 'demo' ? path.replace(/\/trade(\/|$)/, '/demo-trade$1') : path.replace(/\/demo-trade(\/|$)/, '/trade$1');
      return to === path ? null : l.origin + to + l.search;
    }

    return { chartSeconds, chartLabels, account, balance, pair, payout, inputs, stakeNow, timeNow, timeMode, timeText, setStake, stakeCeiling, setSeconds, setClock, button, press, tradeConfirm, selectPair, tabs, closeTab, marketClosed, snapshot, selfTest, otherAccountUrl, sameName };
  }

  const api = { create, norm };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.TZB_PAGE = api;
})(typeof window !== 'undefined' ? window : globalThis);
