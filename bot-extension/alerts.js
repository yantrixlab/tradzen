// Tradzen Bot - alerts (background side). The server's signal / result / trading-guard / live-session events come back on the feed's requests (feed.js). They become cards on the
// Quotex page (notify.js), sounds (the offscreen document, so they play with the tab hidden) and desktop notifications, as the switches on the popup's Alerts tab say.
// Loaded by background.js (importScripts). Needs: chrome.storage, chrome.tabs, chrome.windows, chrome.notifications, chrome.offscreen.
const ALERT_DEFAULTS = { alerts: true, guard: true, sessions: true, sound: true, resultSound: true, volume: 0.7, tiers: 'AB', desktop: true, position: 'bottom-left' };
const ALERT_TF = { 15: '15 s', 30: '30 s', 60: '1 min', 300: '5 min', 900: '15 min' };
const alertSettings = async () => ({ ...ALERT_DEFAULTS, ...(await chrome.storage.local.get(null)) });

// ---- the one offscreen document an extension may have: the Kokoro voice and the alert sounds live in it together
let offscreenMaking = null;
const offscreenOpen = async () => (await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] })).length > 0;
async function ensureOffscreen() {
  if (await offscreenOpen()) return;
  if (!offscreenMaking) {
    offscreenMaking = chrome.offscreen.createDocument({ url: 'tts.html', reasons: ['WORKERS'], justification: 'Runs the voice in a worker and plays it and the alert sounds' })          // (not AUDIO_PLAYBACK: Chrome closes such a page after 30 s of silence, and the voice would have to load again)
      .then(() => new Promise((r) => setTimeout(r, 200)))           // the page's scripts register their listeners
      .finally(() => { offscreenMaking = null; });
  }
  await offscreenMaking;
}
async function playSound(kind, volume) {
  try {
    await ensureOffscreen();
    await chrome.runtime.sendMessage({ to: 'sound', kind, volume });
    return true;
  } catch (_) { return false; }                        // the page script plays it instead (needs an earlier click on the page)
}

function soundFor(ev) {
  if (ev.kind === 'headsup') return ev.sound === false ? null : (ev.sound || 'shead');                  // a strategy's early "get ready" before its signal
  if (ev.kind === 'session') return ev.sound === false ? null : (ev.sound || 'ginfo');            // live session: started / get ready / cancelled / ended
  if (ev.kind === 'guard') return ev.sound === false ? null : ({ success: 'gwin', info: 'ginfo', warn: 'gwarn', danger: 'gstop' }[ev.level] || 'gwarn');
  if (ev.kind === 'signal') return (ev.direction === 'CALL' ? 'call' : 'put') + (ev.tier === 'B' ? 'B' : '');
  return ev.status === 'win' ? 'win' : ev.status === 'loss' ? 'loss' : null;
}

// A pair that pays less than the bot's lowest payout cannot be traded: its signal card is shown once, briefly, and its next ones are not shown, sounded or notified until it has been quiet for half an hour.
const lowTold = new Map(), lowIds = new Set();
const LOW_AGAIN = 1800;
function lowPaying(ev, cfg, now) {
  const bot = cfg.cfg || {}, acct = bot[bot.account || 'demo'] || {};
  return ev.payout > 0 && acct.minPayout > 0 && ev.payout < acct.minPayout ? now - (lowTold.get(ev.symbol || ev.name) || -1e12) < LOW_AGAIN ? 'told' : 'first' : null;
}

async function alertsHandle(events, tabId, skew) {
  const cfg = await alertSettings(), now = Date.now() / 1000 + (skew || 0);
  if (cfg.botLock === 'off') return;                              // the admin switched "Bot" off for this account (content.js asks the server): no cards, sounds or notifications
  for (const ev of events) {
    if (ev.kind === 'guard' && cfg.guard === false) continue;
    if ((ev.kind === 'session' || ev.session_id != null) && cfg.sessions === false) continue;      // live-session alerts switched off in the popup
    if (ev.tier === 'B' && cfg.tiers === 'A') continue;
    const age = now - ev.t;
    if ((ev.kind === 'signal' && age > 20) || (ev.kind === 'result' && age > 90) || (ev.kind === 'guard' && age > 180) || (ev.kind === 'session' && age > 60) || (ev.kind === 'headsup' && age > 60)) continue;   // stale (the worker was asleep)
    if (ev.kind === 'result' && lowIds.has(ev.id)) continue;              // it was never tradeable: no result card either
    const low = ev.kind === 'signal' || ev.kind === 'headsup' ? lowPaying(ev, cfg, now) : null;
    if (low) {
      lowIds.add(ev.id); lowTold.set(ev.symbol || ev.name, now);
      if (low === 'told') continue;
    }
    await alertDeliver(low ? { ...ev, brief: true } : ev, tabId, cfg, skew);
  }
}

async function alertDeliver(ev, tabId, cfg, skew) {
  const sound = soundFor(ev);
  const wantSound = sound && cfg.sound && (ev.kind === 'signal' || ev.kind === 'guard' || ev.kind === 'session' || ev.kind === 'headsup' || cfg.resultSound);
  const playedHere = wantSound ? await playSound(sound, cfg.volume) : true;
  if (tabId != null) {
    chrome.tabs.sendMessage(tabId, { __qxsNotify: ev, settings: cfg, sound, playHere: wantSound && !playedHere, skew: skew == null ? null : skew }, { frameId: 0 }).catch(() => {});
  }
  if (cfg.desktop && (ev.kind === 'signal' || ev.kind === 'guard' || ev.kind === 'session' || ev.kind === 'headsup')) desktopNotify(ev, tabId);
}

const notifTabs = new Map();
/** A desktop notification, only when the Quotex tab is not the one you are looking at. Guard warnings and stops stay until dismissed. */
async function desktopNotify(ev, tabId) {
  try {
    if (tabId != null) {
      const tab = await chrome.tabs.get(tabId), win = await chrome.windows.get(tab.windowId);
      if (tab.active && win.focused) return;
    }
  } catch (_) { /* tab gone: notify anyway */ }
  const id = 'tzb-' + ev.kind + '-' + ev.id + '-' + Date.now();
  notifTabs.set(id, tabId);
  const n = { type: 'basic', iconUrl: 'icons/icon128.png', priority: 2 };
  if (ev.kind === 'signal') {
    n.title = `${ev.direction === 'CALL' ? '▲ BUY / CALL' : '▼ SELL / PUT'}  ·  ${ev.name}`;
    n.message = ev.session_id != null
      ? `Live session · ${ALERT_TF[ev.tf] || ev.tf + 's'}${ev.area ? ' · area ' + ev.area.lo + ' - ' + ev.area.hi : ''}\n${ev.entry_mode === 'current' ? 'Take it NOW (running candle)' : 'Enter at ' + new Date((ev.entry_t || ev.target_t) * 1000).toLocaleTimeString()}${ev.note ? ' · ' + ev.note : ''}`
      : `Tier ${ev.tier} · ${ALERT_TF[ev.tf] || ev.tf + 's'} · strength ${ev.strength}\nEnter now — expires ${new Date(ev.expire_t * 1000).toLocaleTimeString()}`;
  } else {
    n.title = `${{ success: '✓', info: 'ℹ', warn: '⚠', danger: '⛔' }[ev.level] || '⚠'} ${ev.title}`;
    n.message = ev.message;
    n.requireInteraction = ev.level === 'danger' || ev.level === 'warn';
  }
  chrome.notifications.create(id, n);
}
chrome.notifications.onClicked.addListener(async (id) => {
  const tabId = notifTabs.get(id);
  chrome.notifications.clear(id);
  if (tabId == null) return;
  try { const tab = await chrome.tabs.update(tabId, { active: true }); await chrome.windows.update(tab.windowId, { focused: true }); } catch (_) { /* closed */ }
});

/** "Send test alert" on the popup: a made-up CALL signal, then its WIN a few seconds later. */
async function alertTest(tabId) {
  const cfg = await alertSettings();
  const now = Date.now() / 1000, base = Math.floor(now / 60) * 60;
  const ev = { seq: 0, kind: 'signal', t: now, id: -1, symbol: 'AUDJPY_otc', name: 'AUD/JPY (OTC)', market: 'OTC', tf: 60, direction: 'CALL',
               tier: 'A', strength: 62, score: 62, agree: 3, status: 'pending', entry: 108.407, exit: null, basis_t: base, target_t: base + 60,
               expire_t: now + 45, payout: 86, breakeven: 1 / 1.86, price: 108.407, now, sentiment: 61,
               factors: [{ name: 'Bollinger Band Bounce', vote: 1, note: 'closed outside lower band' }, { name: 'Stochastic %K/%D Cross', vote: 1, note: '' },
                         { name: 'CCI Extreme + Reversal', vote: 0.6, note: '' }],
               strategy: 'Test alert (not a real signal)', also: [], tier_stats: { n: 0 }, pair_stats: { n: 0 } };
  await alertDeliver(ev, tabId, cfg, null);
  setTimeout(() => alertDeliver({ ...ev, kind: 'result', status: 'win', exit: 108.43, t: Date.now() / 1000 }, tabId, cfg, null), 7000);
}
