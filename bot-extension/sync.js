// Tradzen Bot - your settings, kept with your account (background side). What you change on the panel or the popup is saved on your Tradzen server, and any browser or computer
// signed in to the same account gets it back. Loaded by background.js (importScripts). Needs: chrome.storage, and background.js's conn() and api().
// Never synced: whether the bot is running, paused trades, which account is chosen, live arming, the kill switch, the access token, the server address, the trade history.
const SYNC_GROUPS = ['demo', 'live', 'panel', 'alerts', 'feed', 'view'];
const SYNC_PANEL = ['armMinutes', 'voice', 'voiceLength', 'voiceName', 'voiceLang', 'voiceNameHi', 'pairSort', 'selectors'];          // inside storage's `cfg`, beside its demo and live
const SYNC_ALERTS = ['alerts', 'guard', 'sessions', 'sound', 'resultSound', 'volume', 'tiers', 'desktop', 'position'];
const SYNC_FEED = ['ownFeed', 'sendTrades'];
const SYNC_KEYS = ['cfg', 'ui', 'tzbPreview', 'cardDetailsOpen', 'ind', ...SYNC_ALERTS, ...SYNC_FEED];                              // a change to one of these may need saving

const pickKeys = (o, keys) => Object.fromEntries(keys.filter((k) => o && o[k] !== undefined).map((k) => [k, o[k]]));
/** The same settings give the same text, whatever order their names are in. */
const syncText = (v) => (v === undefined ? undefined : JSON.stringify(v, (_, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x)));

/** This browser's settings in the groups the account keeps. A group with nothing stored yet is left out. */
function syncGroups(l) {
  const cfg = l.cfg || {};
  const all = {
    demo: cfg.demo, live: cfg.live, panel: pickKeys(cfg, SYNC_PANEL), alerts: pickKeys(l, SYNC_ALERTS), feed: pickKeys(l, SYNC_FEED),
    view: pickKeys({ motion: l.ui && l.ui.motion, preview: l.tzbPreview, cardDetails: l.cardDetailsOpen, ind: l.ind }, ['motion', 'preview', 'cardDetails', 'ind']),
  };
  return Object.fromEntries(Object.entries(all).filter(([, v]) => v && Object.keys(v).length));
}

/** What to write into storage for the groups taken from the account (null: back to the defaults). Everything else in storage stays as it is. */
function syncWrites(l, take) {
  const set = {}, remove = [];
  const put = (key, v) => { if (v === undefined) remove.push(key); else set[key] = v; };
  if (['demo', 'live', 'panel'].some((g) => g in take)) {
    const cfg = { ...(l.cfg || {}) };
    for (const g of ['demo', 'live']) { if (!(g in take)) continue; if (take[g]) cfg[g] = take[g]; else delete cfg[g]; }
    if ('panel' in take) { for (const k of SYNC_PANEL) delete cfg[k]; Object.assign(cfg, pickKeys(take.panel, SYNC_PANEL)); }
    set.cfg = cfg;
  }
  if ('alerts' in take) for (const k of SYNC_ALERTS) put(k, (take.alerts || {})[k]);
  if ('feed' in take) for (const k of SYNC_FEED) put(k, (take.feed || {})[k]);
  if ('view' in take) {
    const v = take.view || {};
    if (l.ui || v.motion !== undefined) { const ui = { ...(l.ui || {}) }; if (v.motion === undefined) delete ui.motion; else ui.motion = v.motion; set.ui = ui; }
    put('tzbPreview', v.preview); put('cardDetailsOpen', v.cardDetails); put('ind', v.ind);
  }
  return { set, remove };
}

const syncNote = (ok, err) => chrome.storage.local.set({ syncState: { ok, at: Date.now(), err: err || '' } });

/** One round with the account. For each group: the account's copy wins the first time this browser connects, and whenever nothing was changed here since the last round; a change made here is sent. */
async function syncOnce() {
  const c = await conn(), j = await api('/api/bot/settings', c), remote = (j && j.settings) || {};
  const l = await chrome.storage.local.get(null);                        // read after the answer: a change made while it was on its way is not lost
  const was = l.sync || {}, same = was.url === c.url && was.user === j.user, base = same ? { ...was.base } : {};
  const stranger = was.url === c.url && was.user !== undefined && !same;          // someone else signed in here: the last person's settings do not become theirs
  const running = !!(l.cfg && l.cfg.enabled), local = syncGroups(l), take = {}, push = {};
  for (const g of SYNC_GROUPS) {
    const mine = syncText(local[g]), theirs = syncText(remote[g]);
    if (mine === theirs) { if (theirs !== undefined) base[g] = theirs; continue; }
    const theirsWins = theirs !== undefined ? mine === undefined || base[g] === undefined || mine === base[g] : stranger && base[g] === undefined;
    if (!theirsWins) { if (mine !== undefined) push[g] = local[g]; continue; }
    if (running && (g === 'demo' || g === 'live' || g === 'panel')) continue;          // a running bot's settings never change under it: taken once it is stopped
    take[g] = remote[g] === undefined ? null : remote[g];
    if (theirs === undefined) delete base[g]; else base[g] = theirs;
  }
  const save = () => chrome.storage.local.set({ sync: { url: c.url, user: j.user, base } });
  const w = syncWrites(l, take);
  await save();
  if (Object.keys(w.set).length) await chrome.storage.local.set(w.set);
  if (w.remove.length) await chrome.storage.local.remove(w.remove);
  if (Object.keys(push).length) {
    await api('/api/bot/settings', c, { body: { settings: push } });
    for (const g of Object.keys(push)) base[g] = syncText(push[g]);
    await save();
  }
  await syncNote(true);
}

let syncing = Promise.resolve();
/** Why a round failed, in words for the Settings tab. (A server without this feature yet refuses the token on the new address just as a wrong token is refused.) */
const syncWhy = (e) => { const t = String((e && e.message) || e); return /HTTP (401|404|405)/.test(t) ? 'sign in again, or the server needs the latest version' : t; };
/** One round at a time. A server that does not answer (or a sign-in that ran out) changes nothing here: the next round tries again. */
function syncNow() {
  syncing = syncing.then(syncOnce).catch((e) => syncNote(false, syncWhy(e))).catch(() => {});
  return syncing;
}

/** Only when something here differs from what the account was last told. */
async function syncIfChanged() {
  const l = await chrome.storage.local.get(null), base = (l.sync && l.sync.base) || {};
  if (Object.entries(syncGroups(l)).some(([g, v]) => syncText(v) !== base[g])) await syncNow();
}

let syncTimer = null, syncAll = false;
if (chrome.storage.onChanged) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    const signIn = !!(changes.token || changes.backendUrl);
    if (!signIn && !SYNC_KEYS.some((k) => changes[k])) return;
    syncAll = syncAll || signIn;
    clearTimeout(syncTimer);                                             // (a slider or a typed number writes many times: one round for them all)
    syncTimer = setTimeout(() => { const all = syncAll; syncAll = false; (all ? syncNow() : syncIfChanged()).catch(() => {}); }, 800);
  });
}
