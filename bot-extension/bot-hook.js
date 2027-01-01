/* Tradzen Bot - MAIN-world order observer.
 *
 * It only LISTENS: it wraps window.WebSocket so the order and balance messages the Quotex page already sends and receives are also handed to the bot's panel
 * (through window.postMessage). It never changes, delays or injects a frame and never places anything itself - trades are placed by the panel clicking the page's
 * own Buy / Sell buttons, exactly as you would. What it passes on is a short whitelist (order fields, balances); no session, token, e-mail or id of you.
 *
 * It also reads ONE number from what the page tells Quotex when it connects or you switch accounts: demo or real (isDemo). The session sent beside it is never copied.
 *
 * Why it exists: after the bot clicks, the broker's own order message is the proof that the trade really opened (and on which account: demo or real) and, later,
 * how it ended. If an order ever opens on a different account than the bot is set to, the panel raises the kill switch.
 */
(() => {
  'use strict';
  const root = typeof window !== 'undefined' ? window : globalThis;
  if (root.__tzbHook) return;
  root.__tzbHook = true;
  const NativeWS = root.WebSocket;
  if (!NativeWS) return;

  const ORDER_RE = /order|deal|pending|ticket|trader\/history/i, BAL_RE = /balance/i, AUTH_RE = /(authori|login|session|token|ssid)/i;
  const ORDER_KEYS = new Set(['id', 'ticket', 'asset', 'amount', 'time', 'action', 'command', 'openTime', 'closeTime', 'openTimestamp', 'closeTimestamp', 'openPrice', 'closePrice',
    'profit', 'percentProfit', 'profitPercent', 'status', 'isDemo', 'requestId', 'optionType', 'deals', 'result', 'win', 'direction', 'type', 'currency']);
  const BAL_KEYS = new Set(['liveBalance', 'demoBalance', 'balance', 'isDemo', 'currency']);

  function pick(v, keys, d = 0) {
    if (d > 4) return null;
    if (Array.isArray(v)) return v.slice(0, 60).map((x) => pick(x, keys, d + 1));
    if (v && typeof v === 'object') {
      const o = {};
      for (const k of Object.keys(v)) if (keys.has(k)) { const x = v[k]; o[k] = x && typeof x === 'object' ? pick(x, keys, d + 1) : typeof x === 'string' ? x.slice(0, 40) : x; }
      return o;
    }
    return typeof v === 'number' || typeof v === 'boolean' ? v : typeof v === 'string' ? v.slice(0, 40) : null;
  }
  const post = (kind, name, dir, d) => { try { root.postMessage({ __tzb: 1, kind, n: name, dir, d, ts: Date.now() / 1000 }, '*'); } catch (_) { /* never break the page */ } };

  // taps: other scripts of this extension that want the decoded events (feed-hook.js: prices and chart history). One wrapper, one decode, however many listen.
  const taps = (root.__tzbTaps = root.__tzbTaps || []);
  // Which account the page tells Quotex it is on ("authorization" as it connects, "account/change" when switched): that number only.
  const ACCOUNT_KEYS = { authorization: 'isDemo', 'account/change': 'demo' };
  let account = null;
  function noteAccount(name, arg) {
    const v = arg && typeof arg === 'object' ? arg[ACCOUNT_KEYS[name]] : null;
    if (v !== 0 && v !== 1 && v !== true && v !== false) return;
    account = v ? 1 : 0;
    post('account', name, 'out', { isDemo: account });
  }
  // (the panel starts after the page has connected: it asks, and the last word is said again)
  if (typeof root.addEventListener === 'function') root.addEventListener('message', (e) => { if (e.source === root && e.data && e.data.__tzbAsk === 'account' && account !== null) post('account', 'asked', 'out', { isDemo: account }); });

  function handleEvent(dir, name, args) {
    if (dir === 'out' && Object.prototype.hasOwnProperty.call(ACCOUNT_KEYS, name)) noteAccount(name, args[0]);
    if (AUTH_RE.test(name)) return;
    for (const tap of taps) { try { tap(dir, name, args); } catch (_) { /* a tap must never break the page or the others */ } }
    for (const arg of args) {
      if (ORDER_RE.test(name)) post('order', name, dir, pick(arg, ORDER_KEYS));
      else if (BAL_RE.test(name) && dir === 'in') post('balance', name, dir, pick(arg, BAL_KEYS));
    }
  }

  // socket.io over engine.io: text frames "42[name, payload]", binary events "45<n>-[name, {_placeholder}]" followed by a frame "<0x04><json>"
  function parseSio(text) {
    const eio = text[0];
    if (eio !== '4') return { kind: 'other' };
    const sio = text[1];
    let i = 2, att = 0;
    const am = /^(\d+)-/.exec(text.slice(i));
    if (am) { att = +am[1]; i += am[0].length; }
    const rest = text.slice(i), start = rest.search(/[[{]/);
    let data = null;
    if (start >= 0) { try { data = JSON.parse(rest.slice(start)); } catch (_) { /* not json */ } }
    return { kind: 'msg', sio, att, data };
  }
  function onText(sock, text, dir) {
    const p = parseSio(text);
    if (p.kind !== 'msg') return;
    if (p.sio === '2' && Array.isArray(p.data)) handleEvent(dir, String(p.data[0]), p.data.slice(1));
    else if (p.sio === '5' && Array.isArray(p.data)) sock['pending' + dir] = { name: String(p.data[0]), left: p.att || 1 };
  }
  function onBinary(sock, bytes, dir) {
    let off = 0;
    while (off < bytes.length && bytes[off] < 0x20) off++;
    let text = '';
    try { text = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(off)); } catch (_) { return; }
    const pend = sock['pending' + dir], t = text.trimStart();
    let payload;
    if (t[0] === '[' || t[0] === '{') { try { payload = JSON.parse(t); } catch (_) { /* not json */ } }
    if (payload === undefined) { if (/^\d[\d-]*[[{]/.test(t)) onText(sock, t, dir); return; }
    const name = pend ? pend.name : '[binary]';
    if (pend && --pend.left <= 0) sock['pending' + dir] = null;
    handleEvent(dir, name, [payload]);
  }
  async function onFrame(sock, data, dir) {
    try {
      if (typeof data === 'string') return onText(sock, data, dir);
      let bytes = null;
      if (data instanceof ArrayBuffer) bytes = new Uint8Array(data);
      else if (ArrayBuffer.isView(data)) bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      else if (typeof Blob !== 'undefined' && data instanceof Blob) bytes = new Uint8Array(await data.arrayBuffer());
      if (bytes) onBinary(sock, bytes, dir);
    } catch (_) { /* never break the page */ }
  }

  class PatchedWebSocket extends NativeWS {
    constructor(...args) {
      super(...args);
      try {
        const sock = { pendingin: null, pendingout: null };
        for (const what of ['open', 'close', 'error']) this.addEventListener(what, (e) => { for (const tap of taps) { try { tap('sys', 'ws-' + what, [e && e.code]); } catch (_) { /* a tap must never break the page */ } } });
        this.addEventListener('message', (e) => onFrame(sock, e.data, 'in'));
        const origSend = this.send;
        this.send = function (d) { try { onFrame(sock, d, 'out'); } catch (_) { /* never break the page */ } return origSend.apply(this, arguments); };
      } catch (_) { /* never break the page */ }
    }
  }
  root.WebSocket = PatchedWebSocket;
})();
