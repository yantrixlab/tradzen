// Tradzen Bot - background worker. It does the things a page script cannot: talk to your Tradzen server (signals, trading guard, money-management advice), and keep the
// switches that must not survive a browser restart (live arming, the kill switch) in session storage, which Chrome wipes when the browser closes.
const DEFAULT_BACKEND = 'http://127.0.0.1:8787';
const SIGNAL_MAX_AGE = 120;                       // seconds: older signals are never handed to the page
let skew = 0, skewKnown = false, lastStatusCheck = 0, lastOk = null, lastErr = '';

const session = {
  get: (k) => chrome.storage.session.get(k),
  set: (o) => chrome.storage.session.set(o),
};

async function conn() {
  const c = await chrome.storage.local.get(['backendUrl', 'token']);
  return { url: (c.backendUrl || DEFAULT_BACKEND).replace(/\/$/, ''), token: c.token || '' };
}

async function api(path, c) {
  const headers = { 'X-Requested-With': 'qxs-bot' };
  if (c.token) headers.Authorization = 'Bearer ' + c.token;
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 6000), t0 = Date.now();
  try {
    const r = await fetch(c.url + path, { headers, signal: ctl.signal, cache: 'no-store' });
    if (!r.ok) throw new Error(r.status === 401 ? 'HTTP 401: the access token is missing, wrong or revoked' : r.status === 403 ? 'HTTP 403: this token may not read signals' : 'HTTP ' + r.status);
    const d = r.headers.get('Date');
    if (d) {                                       // the server's clock against this computer's, at the middle of the round trip (1 s resolution is enough for a 6-8 s entry window)
      const s = Date.parse(d) / 1000 - (t0 + Date.now()) / 2000;
      skew = skewKnown ? skew * 0.7 + s * 0.3 : s; skewKnown = true;
    }
    return await r.json();
  } catch (e) {
    throw new Error(ctl.signal.aborted ? 'timeout after 6 s' : String((e && e.message) || e));
  } finally { clearTimeout(timer); }
}

/** Tell the server what the bot did (the Bot page in the Tradzen admin). Best effort: a failure just means the next report carries the same rows again. */
async function report(m) {
  const c = await conn(), headers = { 'Content-Type': 'application/json', 'X-Requested-With': 'qxs-bot' };
  if (c.token) headers.Authorization = 'Bearer ' + c.token;
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 8000);
  try {
    const r = await fetch(c.url + '/api/bot/report', { method: 'POST', headers, signal: ctl.signal, cache: 'no-store', body: JSON.stringify({ trades: m.trades || [], decisions: m.decisions || [], status: m.status || null }) });
    return { ok: r.ok, err: r.ok ? '' : 'HTTP ' + r.status };
  } catch (e) { return { ok: false, err: ctl.signal.aborted ? 'timeout' : String((e && e.message) || e) }; } finally { clearTimeout(timer); }
}

/** The strategies this account can follow: its own and the published ones it receives. Either list failing just leaves the other. */
async function strategies() {
  const c = await conn(), out = new Map();
  for (const [path, source] of [['/api/strategies', 'own'], ['/api/library', 'library']]) {
    try {
      const j = await api(path, c);
      for (const s of Array.isArray(j) ? j : []) {
        if (!s || s.id === undefined || s.id === null || (source === 'library' && s.receiving === false)) continue;
        if (!out.has(String(s.id))) out.set(String(s.id), { id: String(s.id), name: String(s.name || s.key || s.id).slice(0, 80), status: String(s.status || ''), source });
      }
    } catch (_) { /* the other list may still work */ }
  }
  return { ok: out.size > 0, list: [...out.values()] };
}

async function poll(m) {
  const st = await session.get(['armedUntil', 'killed']);
  const out = { ok: lastOk, err: lastErr, skew, armedUntil: st.armedUntil || 0, killed: st.killed || null, events: [], seq: m.after, ctx: null };
  const now = Date.now();
  if (!m.enabled && now - lastStatusCheck < 15000) return out;           // stopped: just check that the server answers now and then
  lastStatusCheck = now;
  const c = await conn();
  try {
    const j = await api('/api/events' + (m.after != null ? '?after=' + encodeURIComponent(m.after) : ''), c);
    lastOk = true; lastErr = ''; out.ok = true; out.err = ''; out.skew = skew;
    if (typeof j.seq === 'number') out.seq = j.seq;
    if (!m.enabled) return out;
    const tsNow = Date.now() / 1000 + skew;
    out.events = (j.events || []).filter((e) => e && e.kind === 'signal' && tsNow - (e.t || 0) < SIGNAL_MAX_AGE);
    if (out.events.length && (m.wantGuard || m.wantAdvice)) {
      const tz = -new Date().getTimezoneOffset(), ctx = { guard: null, advice: null };
      if (m.wantGuard) { try { const g = await api('/api/guard?tz=' + tz, c); ctx.guard = { state: g.state, headline: g.headline }; } catch (_) { ctx.guard = null; } }
      if (m.wantAdvice) { try { const a = await api('/api/moneymgmt?tz=' + tz + '&account=' + (m.account === 'live' ? 'real' : 'demo'), c); ctx.advice = a.advice ? { stake: a.advice.stake, status: a.advice.status, headline: a.advice.headline } : null; } catch (_) { ctx.advice = null; } }
      out.ctx = ctx;
    }
  } catch (e) { lastOk = false; lastErr = e.message; out.ok = false; out.err = e.message; }
  return out;
}

chrome.runtime.onMessage.addListener((m, sender, reply) => {
  (async () => {
    switch (m && m.t) {
      case 'poll': return reply(await poll(m));
      case 'report': return reply(await report(m));
      case 'strategies': return reply(await strategies());
      case 'kill': await session.set({ killed: String(m.why || 'stopped').slice(0, 300), armedUntil: 0 }); return reply({ ok: true });
      case 'resume': await chrome.storage.session.remove('killed'); return reply({ ok: true });
      case 'arm': { const until = Math.floor(Date.now() / 1000) + Math.round(Math.min(480, Math.max(5, +m.minutes || 120)) * 60); await session.set({ armedUntil: until }); return reply({ ok: true, armedUntil: until }); }
      case 'disarm': await session.set({ armedUntil: 0 }); return reply({ ok: true });
      case 'conn-get': return reply({ ...(await conn()), ok: lastOk, err: lastErr });
      case 'conn-set': await chrome.storage.local.set({ backendUrl: String(m.url || '').trim().replace(/\/$/, ''), token: String(m.token || '').trim() }); lastStatusCheck = 0; return reply({ ok: true });
      case 'conn-test': {
        try { const c = await conn(), j = await api('/api/events', c); lastOk = true; lastErr = ''; return reply({ ok: true, seq: j.seq }); } catch (e) { lastOk = false; lastErr = e.message; return reply({ ok: false, err: e.message }); }
      }
      default: return reply(null);
    }
  })().catch((e) => reply({ ok: false, err: String((e && e.message) || e) }));
  return true;
});

// a new browser session always starts on the demo account, stopped, with live locked (the arming itself lives in session storage and is already gone)
chrome.runtime.onStartup.addListener(async () => {
  const { cfg } = await chrome.storage.local.get('cfg');
  if (cfg) await chrome.storage.local.set({ cfg: { ...cfg, account: 'demo', enabled: false } });
});
