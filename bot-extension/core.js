/* Tradzen Bot - decision logic. Pure functions only: no DOM, no chrome.*, no network, so every rule here is covered by test_core.js.
 *
 * What it does: takes ONE Tradzen signal event plus what the page and the ledger say right now, and answers "trade or skip", with the reasons, the stake
 * and the expiry. It also writes the plain-language "why this trade" (the bias explanation) from the numbers the signal carries - it never invents a reason.
 *
 * What it does not do: predict anything. A bias is a reading of recent candles; the only evidence that a strategy works is its measured record, and that
 * record is shown next to every explanation together with the break-even win rate.
 *
 * Recovery after a loss (MTG or Fibonacci, 1 to 3 steps) is OFF unless the account's settings switch it on. It changes how much is staked, never the odds of a candle: a run that
 * loses every step loses all of its stakes. The hard cap per trade and the daily limits still apply to every step.
 */
(function (root) {
  'use strict';

  // ------------------------------------------------------------------ settings
  const PROOF = ['off', 'breakeven', 'proven'];                 // how good a strategy's measured record must be before the bot may trade it
  const MODES = ['confirm', 'auto'];                           // confirm = you press Take trade; auto = the bot presses it
  const STAKE_KINDS = ['fixed', 'percent', 'advice'];          // fixed amount, % of the balance, or what Tradzen's Money management page advises
  const RECOVERY = ['off', 'mtg', 'fib'];                      // after a loss: same stake / the stake that wins the loss back / the Fibonacci sequence
  const MTG_WHEN = ['next', 'signal'];                         // the recovery trade: at once, same pair and side (the next candle) / with the next signal
  const AIMS = ['loss', 'profit'];                             // MTG: a win gives back what was lost / the loss plus the first stake's normal win
  const TARGET_KINDS = ['amount', 'percent'];                 // the daily profit target: a fixed amount / a % of the balance the day started with
  const TIME_MODES = ['auto', 'clock', 'timer'];              // Quotex's time box: as it stands / the clock time the trade ends / a duration
  const FIB = [1, 2, 3, 5];                                    // Fibonacci: times the first stake, for the first trade and steps 1 to 3

  // "Auto stop", all off: run for N minutes, stop at a clock time, after wins / losses (in all or in a row) or trades, at a profit, a loss or a balance
  const NO_STOP = { stopMinutes: 0, stopAt: '', stopWins: 0, stopLosses: 0, stopWinRow: 0, stopLossRow: 0, stopTrades: 0, stopProfit: 0, stopLoss: 0, stopBalanceHigh: 0, stopBalanceLow: 0, stopFinish: false };

  const DEFAULT_ACCOUNT = {
    demo: { ...NO_STOP,
      mode: 'auto', stakeKind: 'fixed', stake: 1, stakePct: 1, maxStake: 10, maxStakePct: 100, recovery: 'off', mtgSteps: 1, mtgWhen: 'next', mtgAim: 'loss', mtgAtOpen: true, mtgSwitch: false, mtgSwitchAt: 2, mtgSwitchEach: true, winSwitch: false, winSwitchAt: 1, lateEntry: true,
      timeMode: 'auto', autoSwitch: false, switchAfter: 3, winRest: true, trendOnly: true, closeTabs: true, waitPrice: false, waitSec: 3, earlyEntry: false, earlySec: 1, testing: false, proof: 'off', minSample: 30, minPayout: 70, tiers: 'AB', otc: true, live: true, allow: '', block: '', strategies: [],
      maxTrades: 50, maxLosses: 5, dailyLoss: 0, targetKind: 'amount', dailyTarget: 0, dailyTargetPct: 0, cooldown: 0, maxLate: 8, followGuard: true, followChart: true, expiry: 'candle', expirySec: 60,
    },
    live: { ...NO_STOP,
      mode: 'confirm', stakeKind: 'fixed', stake: 1, stakePct: 1, maxStake: 2, maxStakePct: 2, recovery: 'off', mtgSteps: 1, mtgWhen: 'next', mtgAim: 'loss', mtgAtOpen: false, mtgSwitch: false, mtgSwitchAt: 2, mtgSwitchEach: true, winSwitch: false, winSwitchAt: 1, lateEntry: false,
      timeMode: 'auto', autoSwitch: false, switchAfter: 3, winRest: true, trendOnly: true, closeTabs: true, waitPrice: false, waitSec: 3, earlyEntry: false, earlySec: 1, testing: false, proof: 'proven', minSample: 100, minPayout: 80, tiers: 'A', otc: true, live: true, allow: '', block: '', strategies: [],
      maxTrades: 10, maxLosses: 2, dailyLoss: 5, targetKind: 'amount', dailyTarget: 0, dailyTargetPct: 0, cooldown: 60, maxLate: 6, followGuard: true, followChart: true, expiry: 'candle', expirySec: 60,
    },
  };
  const DEFAULT_GLOBAL = { enabled: false, account: 'demo', selectors: {}, armMinutes: 120, voice: 'trades', voiceLength: 'short', voiceName: '', voiceLang: 'en', voiceNameHi: '', pairSort: 'strength', tradesPaused: false };

  const num = (v, d, lo, hi) => { const n = typeof v === 'string' ? parseFloat(v) : v; return typeof n === 'number' && Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
  const oneOf = (v, list, d) => (list.includes(v) ? v : d);
  const bool = (v, d) => (typeof v === 'boolean' ? v : d);
  const text = (v, d) => (typeof v === 'string' ? v.slice(0, 400) : d);
  const keyList = (v, d) => (Array.isArray(v) ? [...new Set(v.filter((x) => (typeof x === 'string' || typeof x === 'number') && String(x).trim()).map((x) => String(x).trim().slice(0, 60)))].slice(0, 100) : d);
  /** The key of the strategy behind a signal: its id (names can change), else its name. */
  /** How the end of a trade is to be put into Quotex's time box. In clock mode the box holds the moment it ends (whole minutes), so it ends exactly with its candle. boxMode: what the box
   *  shows now; sec: the length decide() chose; now: the server's clock. out: { clock: false, why? } = set a duration, or { clock: true, until }. */
  function expiryPlan(a, ev, boxMode, sec, now) {
    // a late entry has to end with its candle, and Quotex's timer only takes set lengths: it always uses the clock
    if (!((ev.late && a.expiry === 'candle') || a.timeMode === 'clock' || (a.timeMode === 'auto' && boxMode === 'clock'))) return { clock: false };
    const tf = ev.tf || 60, close = ev.expire_t || (ev.target_t || Math.floor(now / tf) * tf) + tf;
    const len = a.expiry === 'candle' ? tf : sec, until = close - tf + len;
    if (len < 60 || until % 60 !== 0 || until <= now) return { clock: false, why: 'Clock mode ends on whole minutes and this trade does not, so the timer is used.' };
    return { clock: true, until };
  }

  const strategyKey = (ev) => (ev && ev.strategy_id !== undefined && ev.strategy_id !== null ? String(ev.strategy_id) : norm((ev && ev.strategy) || ''));

  // ------------------------------------------------------------------ late entry at the open price
  /** "Late entry at the open price": a signal missed at the open is only taken at the open price or better, and may wait for it through the first half of its candle (30 s of a
   *  1 minute one, less a second to press). */
  const lateWindow = (tf) => tf / 2 - 1;
  const AT_OPEN = 3;            // seconds into the candle in which a press still counts as "at the open"
  /** Has this signal missed its open, so that only the open price or better will do? (A recovery trade and an entry before the close are not asked.) */
  const missedOpen = (a, ev, now) => !!a.lateEntry && !ev.mtg && !ev.early && (ev.tf || 60) >= 60 && !!ev.target_t && now - ev.target_t > AT_OPEN;
  /** Seconds after the entry moment in which this signal may still be placed. `ev.late` marks one that is waiting for the open price. */
  const lateLimit = (a, ev) => (ev.late && a.lateEntry && (ev.tf || 60) >= 60 ? Math.max(a.maxLate, lateWindow(ev.tf || 60)) : a.maxLate);
  /** Is the running candle at its open or better: at or under it for a CALL, at or over it for a PUT? */
  const atOpen = (side, candle) => !!candle && (side === 'CALL' ? candle.c <= candle.o : candle.c >= candle.o);

  /** Every stored setting goes through here, so a bad or hand-edited value can never make the bot riskier than its limits say. */
  function normalizeAccount(raw, kind) {
    const d = DEFAULT_ACCOUNT[kind === 'live' ? 'live' : 'demo'], r = raw && typeof raw === 'object' ? raw : {};
    const out = {
      mode: oneOf(r.mode, MODES, d.mode), stakeKind: oneOf(r.stakeKind, STAKE_KINDS, d.stakeKind),
      stake: num(r.stake, d.stake, 0.01, 100000), stakePct: num(r.stakePct, d.stakePct, 0.01, 100), maxStake: num(r.maxStake, d.maxStake, 0.01, 100000), maxStakePct: num(r.maxStakePct, d.maxStakePct, 0.01, 100),
      recovery: oneOf(r.recovery, RECOVERY, d.recovery), mtgSteps: Math.round(num(r.mtgSteps, d.mtgSteps, 0, 3)),          // 0 = no limit (MTG only)
      mtgWhen: oneOf(r.mtgWhen, MTG_WHEN, d.mtgWhen), mtgAim: oneOf(r.mtgAim, AIMS, d.mtgAim), mtgAtOpen: bool(r.mtgAtOpen, d.mtgAtOpen),
      mtgSwitch: bool(r.mtgSwitch, d.mtgSwitch), mtgSwitchAt: Math.round(num(r.mtgSwitchAt, d.mtgSwitchAt, 1, 4)), mtgSwitchEach: bool(r.mtgSwitchEach, d.mtgSwitchEach),
      lateEntry: bool(r.lateEntry, d.lateEntry), winSwitch: bool(r.winSwitch, d.winSwitch), winSwitchAt: Math.round(num(r.winSwitchAt, d.winSwitchAt, 1, 3)),
      timeMode: oneOf(r.timeMode, TIME_MODES, d.timeMode), autoSwitch: bool(r.autoSwitch, d.autoSwitch), closeTabs: bool(r.closeTabs, d.closeTabs), switchAfter: Math.round(num(r.switchAfter, d.switchAfter, 1, 20)),
      winRest: bool(r.winRest, d.winRest), trendOnly: bool(r.trendOnly, d.trendOnly),
      waitPrice: bool(r.waitPrice, d.waitPrice), waitSec: Math.round(num(r.waitSec, d.waitSec, 1, 20)),
      earlyEntry: bool(r.earlyEntry, d.earlyEntry), earlySec: Math.round(num(r.earlySec, d.earlySec, 1, 3)),
      testing: kind !== 'live' && bool(r.testing, d.testing),                                   // "keep trading past the day limits": demo only, never real money
      proof: oneOf(r.proof, PROOF, d.proof), minSample: num(r.minSample, d.minSample, 1, 100000), minPayout: num(r.minPayout, d.minPayout, 0, 100),
      tiers: oneOf(r.tiers, ['A', 'AB'], d.tiers), otc: bool(r.otc, d.otc), live: bool(r.live, d.live), allow: text(r.allow, d.allow), block: text(r.block, d.block), strategies: keyList(r.strategies, d.strategies).slice(0, 1),
      maxTrades: Math.round(num(r.maxTrades, d.maxTrades, 0, 10000)), maxLosses: Math.round(num(r.maxLosses, d.maxLosses, 0, 1000)),
      dailyLoss: num(r.dailyLoss, d.dailyLoss, 0, 1e9), targetKind: oneOf(r.targetKind, TARGET_KINDS, d.targetKind), dailyTarget: num(r.dailyTarget, d.dailyTarget, 0, 1e9), dailyTargetPct: num(r.dailyTargetPct, d.dailyTargetPct, 0, 1000), cooldown: Math.round(num(r.cooldown, d.cooldown, 0, 86400)),
      maxLate: num(r.maxLate, d.maxLate, 1, 60), followGuard: bool(r.followGuard, d.followGuard), followChart: bool(r.followChart, d.followChart), expiry: oneOf(r.expiry, ['candle', 'fixed'], d.expiry), expirySec: Math.round(num(r.expirySec, d.expirySec, 5, 3600)),
      stopMinutes: Math.round(num(r.stopMinutes, d.stopMinutes, 0, 10080)), stopAt: clockText(r.stopAt), stopFinish: bool(r.stopFinish, d.stopFinish),
      stopWins: Math.round(num(r.stopWins, d.stopWins, 0, 10000)), stopLosses: Math.round(num(r.stopLosses, d.stopLosses, 0, 10000)), stopWinRow: Math.round(num(r.stopWinRow, d.stopWinRow, 0, 1000)),
      stopLossRow: Math.round(num(r.stopLossRow, d.stopLossRow, 0, 1000)), stopTrades: Math.round(num(r.stopTrades, d.stopTrades, 0, 10000)), stopProfit: num(r.stopProfit, d.stopProfit, 0, 1e9),
      stopLoss: num(r.stopLoss, d.stopLoss, 0, 1e9), stopBalanceHigh: num(r.stopBalanceHigh, d.stopBalanceHigh, 0, 1e12), stopBalanceLow: num(r.stopBalanceLow, d.stopBalanceLow, 0, 1e12),
    };
    if (out.mtgSteps === 0 && out.recovery === 'fib') out.mtgSteps = 3;                       // the Fibonacci sequence here ends at step 3
    if (out.maxStake < out.stake && out.stakeKind === 'fixed') out.maxStake = out.stake;      // a stake above its own cap would be silently cut: make the cap follow instead
    return out;
  }
  function normalizeConfig(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    return {
      enabled: bool(r.enabled, false), tradesPaused: bool(r.tradesPaused, false), account: oneOf(r.account, ['demo', 'live'], 'demo'), armMinutes: Math.round(num(r.armMinutes, DEFAULT_GLOBAL.armMinutes, 5, 480)), voice: oneOf(r.voice, ['off', 'trades', 'all'], DEFAULT_GLOBAL.voice),
      voiceLength: oneOf(r.voiceLength, ['short', 'full'], DEFAULT_GLOBAL.voiceLength), voiceName: text(r.voiceName, ''), voiceLang: oneOf(r.voiceLang, ['en', 'hi'], DEFAULT_GLOBAL.voiceLang), voiceNameHi: text(r.voiceNameHi, ''), pairSort: oneOf(r.pairSort, PAIR_SORTS.map((s) => s[0]), DEFAULT_GLOBAL.pairSort),
      selectors: r.selectors && typeof r.selectors === 'object' ? Object.fromEntries(Object.entries(r.selectors).filter(([k, v]) => typeof k === 'string' && typeof v === 'string').slice(0, 12).map(([k, v]) => [k, v.slice(0, 200)])) : {},
      demo: normalizeAccount(r.demo, 'demo'), live: normalizeAccount(r.live, 'live'),
    };
  }

  // ------------------------------------------------------------------ settings as a file: a backup, or to hand to someone else
  // Both accounts' settings, voice and sorting, the alert switches, the look and the indicators. Never who you are or what is running: no token, server address, trades,
  // demo / live choice, arming, page selectors or data-sharing switches. "Keep trading past limits" does not travel either: it would switch off someone else's day limits.
  const SHARE_PANEL = ['armMinutes', 'voice', 'voiceLength', 'voiceName', 'voiceLang', 'voiceNameHi', 'pairSort'];
  const onOff = (v) => (typeof v === 'boolean' ? v : undefined);
  const SHARE_ALERTS = {                                           // [what is stored when nothing was changed, what a value from a file may be]
    alerts: [true, onOff], guard: [true, onOff], sessions: [true, onOff], sound: [true, onOff], resultSound: [true, onOff], desktop: [true, onOff],
    tiers: ['AB', (v) => (['A', 'AB'].includes(v) ? v : undefined)], position: ['bottom-left', (v) => (['bottom-left', 'bottom-right', 'top-center', 'top-right'].includes(v) ? v : undefined)],
    volume: [0.7, (v) => (typeof v === 'number' && v >= 0 && v <= 1 ? v : undefined)],
  };
  const SHARE_ALERT_KEYS = Object.keys(SHARE_ALERTS);
  const shared = (raw, kind) => ({ ...normalizeAccount(raw, kind), testing: false });

  function exportSettings({ cfg, alerts, motion, ind, known } = {}) {
    const c = normalizeConfig(cfg), demo = shared(c.demo, 'demo'), live = shared(c.live, 'live'), strategies = {};
    for (const id of [...demo.strategies, ...live.strategies]) if (known && known[id]) strategies[id] = known[id].name;      // (by name too: numbers differ between servers)
    return {
      app: 'tradzen-bot', format: 1, demo, live, panel: Object.fromEntries(SHARE_PANEL.map((k) => [k, c[k]])),
      alerts: Object.fromEntries(SHARE_ALERT_KEYS.map((k) => [k, alerts && alerts[k] !== undefined ? alerts[k] : SHARE_ALERTS[k][0]])),
      view: { motion: motion === 'system' ? 'system' : 'full', indicators: { ...(ind || {}) } }, strategies,
    };
  }

  /** A settings file, checked: every value goes through the same limits as one typed on the panel. -> { ok: false, why } or { ok, demo?, live?, panel, alerts, view, notes }.
   *  `known`: the strategies available to this user, { id: { name } }. */
  function readSettings(text, known) {
    const bad = (why) => ({ ok: false, why }), obj = (v) => v && typeof v === 'object' && !Array.isArray(v);
    const s = String(text || '').trim();
    if (!s) return bad('Nothing to import: choose a file or paste the settings first.');
    if (s.length > 100000) return bad('That is far too large to be a settings file.');
    let f; try { f = JSON.parse(s); } catch (_) { return bad('That is not a complete JSON settings file.'); }
    if (!obj(f) || f.app !== 'tradzen-bot') return bad('That is not a Tradzen Bot settings file.');
    if (f.format !== 1) return bad('This file was made by a newer Tradzen Bot: update the extension first.');
    if (!obj(f.demo) && !obj(f.live)) return bad('The file holds no account settings.');
    const out = { ok: true, panel: {}, alerts: {}, view: {}, notes: [] }, mine = Object.entries(known || {}), names = obj(f.strategies) ? f.strategies : {};
    for (const kind of ['demo', 'live']) {
      if (!obj(f[kind])) continue;
      const a = shared(f[kind], kind), id = a.strategies[0], name = id === undefined ? undefined : names[id];
      if (id !== undefined && mine.length && !(known[id] && (!name || known[id].name === name))) {
        const same = name && mine.find(([, x]) => x.name === name);
        a.strategies = same ? [same[0]] : [];
        if (!same) out.notes.push(`${kind.toUpperCase()}: the strategy "${String(name || id).slice(0, 60)}" is not available to you. Pick one under Trading.`);
      }
      out[kind] = a;
    }
    if (obj(f.panel)) { const p = normalizeConfig(f.panel); for (const k of SHARE_PANEL) if (f.panel[k] !== undefined) out.panel[k] = p[k]; }
    if (obj(f.alerts)) for (const k of SHARE_ALERT_KEYS) { const v = SHARE_ALERTS[k][1](f.alerts[k]); if (v !== undefined) out.alerts[k] = v; }
    if (obj(f.view)) {
      if (f.view.motion === 'system' || f.view.motion === 'full') out.view.motion = f.view.motion;
      if (obj(f.view.indicators)) out.view.ind = Object.fromEntries(Object.entries(f.view.indicators).filter(([, v]) => typeof v === 'boolean'));
    }
    return out;
  }

  /** What an import would set, in the words to show before it is done: the money first. */
  function shareSummary(r) {
    const line = (kind) => {
      const a = r[kind]; if (!a) return '';
      const stake = a.stakeKind === 'fixed' ? `stake ${money(a.stake)}` : a.stakeKind === 'percent' ? `stake ${a.stakePct}% of balance` : 'stake from money management';
      const rec = a.recovery === 'off' ? 'no recovery' : noLimit(a) ? 'MTG with NO step limit' : `${recoveryName(a)} up to step ${a.mtgSteps}`;
      return `${kind.toUpperCase()}: ${stake}, ${rec}, most per trade ${money(a.maxStake)} (${a.maxStakePct}% of balance), ${a.mode === 'auto' ? 'trades by itself' : 'asks first'}`;
    };
    const risk = r.live && noLimit(r.live) ? '\n\nREAL MONEY: MTG with no step limit keeps raising the stake until the loss is won back. One losing run can take your whole balance.' : '';
    return [line('demo'), line('live')].filter(Boolean).join('\n') + risk;
  }

  // ------------------------------------------------------------------ small maths
  const pct = (x, dp = 1) => (x === null || x === undefined || Number.isNaN(x) ? '-' : (x * 100).toFixed(dp) + '%');
  const money = (x) => (Math.round(x * 100) / 100).toFixed(2);
  const breakEven = (payoutPct) => (payoutPct > 0 ? 1 / (1 + payoutPct / 100) : null);
  /** 95% Wilson range of a win rate - the honest "how sure are we" for a record of w wins in n trades. */
  function wilson(w, n, z = 1.96) {
    if (!n) return [0, 1];
    const p = w / n, z2 = z * z, den = 1 + z2 / n, c = p + z2 / (2 * n), m = z * Math.sqrt((p * (1 - p) + z2 / (4 * n)) / n);
    return [Math.max(0, (c - m) / den), Math.min(1, (c + m) / den)];
  }
  const frac = (v) => (typeof v === 'number' && Number.isFinite(v) ? (v > 1 ? v / 100 : v) : null);

  /** {n, acc, lo, hi} of a record the server sent ({n, wins, acc, lo, hi}); lo / hi are recomputed when missing. */
  function recordOf(st) {
    if (!st || !st.n) return { n: 0, acc: null, lo: null, hi: null };
    const acc = frac(st.acc) ?? (st.wins !== undefined ? st.wins / st.n : null);
    let lo = frac(st.lo), hi = frac(st.hi);
    if ((lo === null || hi === null) && acc !== null) [lo, hi] = wilson(Math.round(acc * st.n), st.n);
    return { n: st.n, acc, lo, hi };
  }

  /** What a record says about the strategy: the verdict the proof gate uses, in words. */
  function proofOf(rec, be) {
    if (!rec.n || rec.acc === null || be === null) return { level: 'none', text: 'No settled record yet, so nothing is known about this strategy.' };
    const rng = `${pct(rec.lo)} to ${pct(rec.hi)}`;
    if (rec.lo >= be) return { level: 'proven', text: `Measured ${pct(rec.acc)} over ${rec.n} settled trades (95% range ${rng}), above the ${pct(be)} break-even even at the low end.` };
    if (rec.hi < be) return { level: 'losing', text: `Measured ${pct(rec.acc)} over ${rec.n} settled trades (95% range ${rng}): below the ${pct(be)} break-even. Trading this loses money.` };
    if (rec.acc >= be) return { level: 'breakeven', text: `Measured ${pct(rec.acc)} over ${rec.n} settled trades, above the ${pct(be)} break-even, but the 95% range (${rng}) still includes break-even: not proven, could be luck.` };
    return { level: 'below', text: `Measured ${pct(rec.acc)} over ${rec.n} settled trades, under the ${pct(be)} break-even (95% range ${rng}).` };
  }

  // ------------------------------------------------------------------ what the bot says out loud
  /**
   * The words the voice speaks. kind: 'trade' (the bias explanation of a trade just placed), 'result' (win / loss), 'skip' (a signal of your strategy that was not traded), 'stop' (kill switch).
   * Built from the same explanation as the panel, so what you hear is what you can read. voice: 'off' | 'trades' (trades, results, stops) | 'all' (also the skipped signals of your strategy).
   */
  /** How an amount is said in a short message: 50, not "50.00". */
  const said = (x) => String(Math.round(Math.abs(x || 0) * 100) / 100);
  const spokenPair = (t) => String(t || '').replace(/\(OTC\)|_otc/gi, '').replace(/[\/_]/g, ' ').replace(/\s+/g, ' ').trim();
  const spokenTime = (sec) => (sec >= 60 && sec % 60 === 0 ? (sec / 60) + (sec === 60 ? ' minute' : ' minutes') : sec + ' seconds');
  const SHORT_SKIP = { late: 'too late', early: 'too early', expired: 'candle over', payout: 'low payout', busy: 'trade still open', 'max-trades': 'trade limit', 'max-losses': 'loss limit', 'daily-loss': 'loss limit', 'daily-target': 'target reached', guard: 'trading guard', rest: 'resting after two wins', sideways: 'sideways market', timeframe: 'other timeframe', tier: 'weak signal', 'stake-balance': 'low balance', 'no-balance': 'balance unknown' };
  /** The key points only, for the short voice. */
  function shortSpeech(kind, o) {
    const pair = spokenPair(o.name);
    if (kind === 'trade') return `${o.side === 'PUT' ? 'Put' : 'Call'}${pair ? ', ' + pair : ''}. Stake ${said(o.stake)}, ${spokenTime(o.sec)}.${o.step ? ' Step ' + o.step + '.' : ''}`;
    if (kind === 'result') {
      const today = typeof o.today === 'number' ? ` Today ${o.today < 0 ? 'minus' : 'plus'} ${said(o.today)}.` : '';
      return (o.status === 'win' ? `Win, plus ${said(o.net)}.` : o.status === 'loss' ? `Loss, minus ${said(o.net)}.` : 'Draw.') + today;
    }
    if (kind === 'skip') return `Skipped ${pair}${SHORT_SKIP[o.code] ? ', ' + SHORT_SKIP[o.code] : ''}.`;
    if (kind === 'stop') { const first = String(o.why || '').split(/(?<=[.!?])\s|: /)[0].slice(0, 90).replace(/[.!?]+$/, ''); return `Bot stopped. ${first}.`; }
    return '';
  }

  // the same messages in Hindi. Amounts stay as digits (the voice reads them in Hindi), pair names as traders say them.
  const HINDI_SKIP = { late: 'देर हो गई', early: 'अभी जल्दी है', expired: 'कैंडल खत्म हो गई', payout: 'पेआउट कम है', busy: 'पिछला ट्रेड चालू है', 'max-trades': 'आज के ट्रेड पूरे', 'max-losses': 'लगातार नुकसान की सीमा', 'daily-loss': 'आज की नुकसान सीमा', 'daily-target': 'आज का लक्ष्य पूरा', guard: 'ट्रेडिंग गार्ड ने रोका', rest: 'दो जीत के बाद थोड़ा इंतज़ार', sideways: 'बाज़ार साइडवेज़ है', timeframe: 'चार्ट का टाइमफ्रेम अलग है', tier: 'कमज़ोर संकेत', 'stake-balance': 'बैलेंस कम है', 'no-balance': 'बैलेंस पता नहीं' };
  const hindiTime = (sec) => (sec >= 60 && sec % 60 === 0 ? (sec / 60) + ' मिनट' : sec + ' सेकंड');
  const hindiGain = (x) => `${said(x)} ${x < 0 ? 'का नुकसान' : 'का मुनाफा'}`;
  function hindiSpeech(kind, o, length) {
    const pair = spokenPair(o.name), side = o.side === 'PUT' ? 'पुट, नीचे' : 'कॉल, ऊपर', step = o.step ? ` रिकवरी स्टेप ${o.step}।` : '';
    if (kind === 'trade') {
      const money_ = `रकम ${said(o.stake)}, ${hindiTime(o.sec)}।`;
      if (length === 'short') return `${side}।${pair ? ' ' + pair + '।' : ''} ${money_}${step}`;
      const ex = o.explain || {}, rec = ex.record || {}, pro = (ex.because || []).length, con = (ex.against || []).length, up = o.side !== 'PUT';
      return [`${side} का ट्रेड ले रहे हैं${pair ? ', ' + pair + ' पर' : ''}।`, `${up ? 'तेज़ी' : 'मंदी'} का संकेत है, यानी भाव शुरुआत से ${up ? 'ऊपर' : 'नीचे'} बंद होने की उम्मीद है।`,
        o.strategy ? `स्ट्रैटेजी है ${o.strategy}।` : '', pro || con ? `${pro} कारण पक्ष में हैं और ${con} खिलाफ।` : '',
        rec.n && typeof rec.acc === 'number' ? `पिछले ${rec.n} ट्रेड में ${Math.round(rec.acc * 100)} प्रतिशत सही रहे।` : 'अभी इसका कोई पक्का रिकॉर्ड नहीं है।',
        rec.n && ex.breakEven && rec.acc < ex.breakEven ? `बराबरी के लिए ${Math.ceil(ex.breakEven * 100)} प्रतिशत चाहिए, रिकॉर्ड उससे कम है।` : '',
        'यह सिर्फ़ अनुमान है, गारंटी नहीं।', step.trim(), money_].filter(Boolean).join(' ');
    }
    if (kind === 'result') {
      const today = typeof o.today === 'number' ? ` आज कुल ${hindiGain(o.today)}।` : '';
      return (o.status === 'win' ? `जीत, ${said(o.net)} का मुनाफा।` : o.status === 'loss' ? `हार, ${said(o.net)} का नुकसान।` : 'ट्रेड बराबर रहा।') + today;
    }
    if (kind === 'skip') return `${pair} छोड़ दिया${HINDI_SKIP[o.code] ? ', ' + HINDI_SKIP[o.code] : ''}।`;
    if (kind === 'stop') {
      const why = String(o.why || '');
      return 'बॉट रुक गया। ' + (/kill switch/i.test(why) ? 'आपने किल स्विच दबाया।' : /did not confirm/i.test(why) ? 'ब्रोकर ने ट्रेड कन्फर्म नहीं किया। कोटेक्स की ट्रेड लिस्ट देखें।' : /failed attempts/i.test(why) ? 'तीन बार ट्रेड नहीं लग पाया।' : 'कारण पैनल में देखें।');
    }
    return '';
  }

  /** Which of the browser's voices to use: the one picked, else the most human-sounding English one it has (a "Natural" voice, then a Google one). voices: speechSynthesis.getVoices(). */
  function rankVoices(voices, lang) {
    const score = (v) => (/natural|neural/i.test(v.name) ? 40 : /online/i.test(v.name) ? 30 : /^google/i.test(v.name) ? 20 : /zira|david|mark/i.test(v.name) ? 0 : 10)
      + (/female|aria|jenny|neerja|sonia/i.test(v.name) ? 3 : 0) + (/en[-_](IN|GB)/i.test(v.lang) ? 2 : /en[-_]US/i.test(v.lang) ? 1 : 0);
    const mine = lang === 'hi' ? /^hi([-_]|$)/i : /^en([-_]|$)/i;
    return (voices || []).filter((v) => mine.test(v.lang || '')).map((v, i) => ({ v, i, s: score(v) })).sort((a, b) => b.s - a.s || a.i - b.i).map((x) => x.v);
  }
  /** The voices of Kokoro (open source, runs on this computer) offered in Settings; voiceName "kokoro:<id>" picks one. */
  const KOKORO_VOICES = [['af_heart', 'Heart (woman, US)'], ['am_michael', 'Michael (man, US)'], ['bf_emma', 'Emma (woman, UK)'], ['bm_george', 'George (man, UK)']];
  const kokoroVoice = (name) => { const m = /^kokoro:(\w+)$/.exec(name || ''); return m && KOKORO_VOICES.some((v) => v[0] === m[1]) ? m[1] : null; };
  const pickVoice = (voices, wanted, lang) => { const list = rankVoices(voices, lang); return list.find((v) => wanted && v.name === wanted) || list[0] || null; };

  function speech(kind, o, length, lang) {
    if (lang === 'hi') return hindiSpeech(kind, o, length);
    if (length === 'short') return shortSpeech(kind, o);
    const clean = (t) => String(t == null ? '' : t).replace(/[▲▼]/g, '').replace(/\(OTC\)/g, 'OTC').replace(/\s+/g, ' ').trim();
    const cap = (t, n) => { t = clean(t); if (t.length <= n) return t; const cut = t.slice(0, n), at = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('; ')); return (at > n / 2 ? cut.slice(0, at) : cut.replace(/\s+\S*$/, '')) + '.'; };
    if (kind === 'trade') {
      const ex = o.explain, l = (ex && ex.lines) || [];
      return cap(['Taking a ' + o.side + ' trade.', l[0], l[1], l[2], ex && ex.proof && ex.proof.text, o.step ? 'Recovery step ' + o.step + '.' : '', 'Stake ' + money(o.stake) + ' for ' + o.sec + ' seconds.'].filter(Boolean).join(' '), 700);
    }
    if (kind === 'result') return o.status === 'win' ? 'Win. Plus ' + money(Math.abs(o.net || 0)) + ' on ' + clean(o.name) + '.' : o.status === 'loss' ? 'Loss. Minus ' + money(Math.abs(o.net || 0)) + ' on ' + clean(o.name) + '.' : 'The trade on ' + clean(o.name) + ' ended level.';
    if (kind === 'skip') return cap('Skipped ' + clean(o.name) + '. ' + o.why, 240);
    if (kind === 'stop') return cap('The bot stopped. ' + o.why, 240);
    return '';
  }

  // ------------------------------------------------------------------ the bias explanation
  /**
   * The plain-language reason behind a signal, built only from what the signal carries: the factors that voted, how many agreed, the tier and the strategy's record.
   * `payout` = the payout on the page right now (falls back to the one in the signal).
   */
  function explain(ev, payout) {
    const side = ev.direction === 'PUT' ? 'PUT' : 'CALL', up = side === 'CALL';
    const pay = payout || ev.payout || null, be = breakEven(pay);
    const factors = Array.isArray(ev.factors) ? ev.factors : [];
    const dirVote = (f) => (f.vote > 0 ? 'CALL' : 'PUT');
    const because = factors.filter((f) => dirVote(f) === side).map((f) => ({ name: f.name, note: f.note || '', vote: f.vote }));
    const against = factors.filter((f) => dirVote(f) !== side).map((f) => ({ name: f.name, note: f.note || '', vote: f.vote }));
    const rec = recordOf(ev.tier_stats), pair = recordOf(ev.pair_stats), proof = proofOf(rec, be);
    const lines = [];
    lines.push(`${up ? 'Bullish' : 'Bearish'} bias: ${ev.strategy || 'the strategy'} reads ${ev.name || ev.symbol} as more likely to finish ${up ? 'ABOVE' : 'BELOW'} where it opened (${side}).`);
    if (because.length) lines.push('Why: ' + because.map((f) => (f.note ? `${f.name} - ${f.note}` : f.name)).join('; ') + '.');
    else lines.push('Why: the strategy\'s rule fired; it listed no individual factors.');
    if (ev.agree) lines.push(`${ev.agree} factor${ev.agree === 1 ? ' agrees' : 's agree'}; ${against.length ? `${against.length} against (${against.map((f) => f.name).join(', ')})` : 'none against'}. Tier ${ev.tier || '?'}.`);
    lines.push(proof.text);
    if (pair.n >= 10) lines.push(`On this pair: ${pct(pair.acc)} over ${pair.n} settled trades.`);
    lines.push('A bias is a reading of recent candles, not a forecast. ' + (be ? `A win pays ${Math.round(pay)}% and a loss costs the whole stake, so the trade needs to win ${pct(be)} of the time just to break even.` : 'A loss costs the whole stake.'));
    return {
      side, bias: up ? 'Bullish' : 'Bearish', headline: lines[0], because, against, record: rec, pairRecord: pair, proof, breakEven: be, payout: pay,
      short: `${up ? '▲' : '▼'} ${side} - ${because.slice(0, 3).map((f) => f.name).join(' + ') || ev.strategy || 'rule fired'}`, lines, text: lines.join('\n'),
    };
  }

  // ------------------------------------------------------------------ time
  /** local calendar day of a time (seconds), as 'YYYY-MM-DD'; tzMin = minutes east of UTC (the browser's own offset by default). */
  function dayKey(ts, tzMin) {
    const off = tzMin === undefined ? -new Date(ts * 1000).getTimezoneOffset() : tzMin;
    return new Date((ts + off * 60) * 1000).toISOString().slice(0, 10);
  }

  // ------------------------------------------------------------------ the ledger of the bot's own trades
  /** today's numbers for one account kind ('demo' | 'live') from the bot's own trades ({id, ts, account, status, net, amount}). Open trades count as trades, not as results. */
  function todayStats(trades, account, now, tzMin) {
    const key = dayKey(now, tzMin), rows = trades.filter((t) => t.account === account && dayKey(t.ts, tzMin) === key).sort((a, b) => a.ts - b.ts);
    const done = rows.filter((t) => t.status === 'win' || t.status === 'loss' || t.status === 'draw');
    let streak = 0;
    for (let i = done.length - 1; i >= 0 && done[i].status === 'loss'; i--) streak++;
    const wins = done.filter((t) => t.status === 'win').length, losses = done.filter((t) => t.status === 'loss').length;
    return {
      trades: rows.length, open: rows.filter((t) => t.status === 'open').length, wins, losses, draws: done.length - wins - losses,
      net: Math.round(done.reduce((s, t) => s + (t.net || 0), 0) * 100) / 100, losingStreak: streak, winRate: wins + losses ? wins / (wins + losses) : null,
      lastOpenAt: rows.length ? rows[rows.length - 1].ts : null,
      startBalance: rows.length && rows[0].bal > 0 ? rows[0].bal : null,          // the balance before the day's first trade
      openStake: rows.filter((t) => t.status === 'open').reduce((s, t) => s + (t.stake || 0), 0),
      openTrade: rows.filter((t) => t.status === 'open').pop() || null,
    };
  }

  /** The balance the day started with: as it stood before the bot's first trade, else what the balance now says once today's results and open stakes are taken back out. */
  const dayStart = (today, balance) => (today && today.startBalance) || (balance > 0 ? Math.round((balance - ((today && today.net) || 0) + ((today && today.openStake) || 0)) * 100) / 100 : null);
  /** The daily profit target as an amount. 0 = no target; null = it is a % and no balance is known yet. */
  function targetOf(a, today, balance) {
    if (a.targetKind !== 'percent') return a.dailyTarget || 0;
    if (!a.dailyTargetPct) return 0;
    const start = dayStart(today, balance);
    return start > 0 ? Math.round(start * a.dailyTargetPct) / 100 : null;
  }
  const targetText = (a, target) => money(target) + (a.targetKind === 'percent' ? ` (${a.dailyTargetPct}% of the day's starting balance)` : '');

  // ------------------------------------------------------------------ recovery after a loss
  // Quotex's Investment box takes whole numbers only (typed 220.49, it shows 220), so every stake is a whole number
  const wholeUp = (x) => Math.ceil(x - 1e-6);                  // a recovery stake is rounded UP: a win must really cover what it has to win back
  const wholeDown = (x) => Math.floor(x + 1e-6);               // any other stake is rounded DOWN: never more than asked for
  const NO_LADDER = Object.freeze({ step: 0, owed: 0, base: null });
  const recoveryName = (a) => (a.recovery === 'fib' ? 'Fibonacci' : 'MTG');
  /** MTG with no step limit: the run goes on until everything lost has been won back. */
  const noLimit = (a) => a.recovery === 'mtg' && a.mtgSteps === 0;
  /** "Change pair on a loss": has the run lost enough to leave the pair? `lost` = trades of the run lost so far: 1 = the signal's trade, 2 = the first recovery trade too. */
  const leavesPair = (a, lost) => a.recovery !== 'off' && a.mtgSwitch && lost >= Math.min(a.mtgSwitchAt, noLimit(a) ? a.mtgSwitchAt : a.mtgSteps + 1);     // (never later than the run's last trade)
  /** "Change pair on a win": the wins in a row just taken on the chart of `e`. A loss there, or a trade on another chart, ends the row; a draw neither counts nor ends it. */
  function wonOn(trades, account, e) {
    const rows = (trades || []).filter((t) => t.account === account && !t.test && t.ts <= e.ts && ['win', 'loss', 'draw'].includes(t.status)).sort((x, y) => y.ts - x.ts);
    let won = 0;
    for (const t of rows) {
      if (t.symbol !== e.symbol || t.status === 'loss') break;
      if (t.status === 'win') won++;
    }
    return won;
  }
  const leavesOnWin = (a, won) => !!a.winSwitch && won >= a.winSwitchAt;
  /** "Count on each chart": the trades of the run lost in a row on the chart of `e`, up to and with `e`. A draw neither counts nor ends the row. */
  function lostOn(trades, account, e) {
    const rows = (trades || []).filter((t) => t.account === account && !t.test && t.step !== undefined && t.ts <= e.ts && ['win', 'loss', 'draw'].includes(t.status)).sort((x, y) => y.ts - x.ts);
    let lost = 0;
    for (const t of rows) {
      if (t.symbol !== e.symbol || t.status === 'win') break;
      if (t.status === 'loss') lost++;
      if (!t.step) break;                                  // the run began with this trade
    }
    return lost;
  }
  const SHOWN_STEPS = 6;                                       // how far the panel's table goes when there is no limit

  /**
   * Where the run of one account stands, read from the bot's own trades (so it survives a reload): { step, owed, base }. step 0 = nothing to recover.
   * Only today's trades count, and only those placed while recovery was on. `from` = the time of the user's last "Start over". A win ends the run, a draw repeats the step,
   * a loss moves one step on, and a loss on the last step ends it. A trade whose result is not known ends it too: the bot never stakes more on a guess.
   * With no step limit the run ends only when what was lost has been won back (or with "Start over"): it carries over to the next day, a win that gives back only part of it
   * leaves the rest to recover, and a trade whose result is not known changes nothing.
   */
  function ladderState(trades, account, a, now, from, tzMin) {
    if (!a || a.recovery === 'off') return NO_LADDER;
    const key = dayKey(now, tzMin), open = noLimit(a), known = ['win', 'loss', 'draw'];
    let last = null;
    for (const t of trades || []) {
      if (t.account !== account || t.test || t.status === 'open' || t.ts < (from || 0) || (open && !known.includes(t.status))) continue;
      if (dayKey(t.ts, tzMin) !== key && !(open && t.noLimit)) continue;              // only a run made with no limit outlives its day
      if (!last || t.ts >= last.ts) last = t;
    }
    if (!last || last.step === undefined) return NO_LADDER;
    if (open && last.status === 'win') {
      const rest = Math.round(((last.owed || 0) - (last.net || 0)) * 100) / 100;
      return last.step > 0 && rest > 0 ? { step: last.step, owed: rest, base: last.base || last.stake } : NO_LADDER;
    }
    if (!['loss', 'draw'].includes(last.status)) return NO_LADDER;
    if (last.status === 'draw') return { step: last.step, owed: last.owed || 0, base: last.base || last.stake };
    if (!open && last.step >= a.mtgSteps) return NO_LADDER;
    const lost = typeof last.net === 'number' && last.net < 0 ? -last.net : last.stake;
    return { step: last.step + 1, owed: Math.round(((last.owed || 0) + lost) * 100) / 100, base: last.base || last.stake };
  }

  /** The stake of one recovery step. MTG: exactly what wins `owed` back at this pair's payout. Fibonacci: the sequence times the first stake. Never under the broker's minimum of 1. */
  function recoveryStake(a, step, owed, base, payout) {
    if (a.recovery === 'fib') return Math.max(1, wholeDown(base * FIB[Math.min(step, FIB.length - 1)]));
    const p = payout / 100;
    return Math.max(1, wholeUp((owed + (a.mtgAim === 'profit' ? base * p : 0)) / p));
  }

  /** The whole run if every trade loses, at one payout: [{ step, stake, spent (all stakes so far), ifWin (the run's result if this one wins) }]. */
  function ladderPlan(a, base, payout) {
    const p = payout / 100, out = [];
    if (!(base > 0) || !(p > 0)) return out;
    let spent = 0;
    for (let step = 0; step <= (a.recovery === 'off' ? 0 : noLimit(a) ? SHOWN_STEPS : a.mtgSteps); step++) {
      const stake = step ? recoveryStake(a, step, spent, base, payout) : base, ifWin = Math.round((stake * p - spent) * 100) / 100;
      spent = Math.round((spent + stake) * 100) / 100;
      out.push({ step, stake, spent, ifWin });
    }
    return out;
  }

  // ------------------------------------------------------------------ which pair to look at next
  /** The pairs the bot may move to from `current`, among the open pair tabs [{ name, payout }]: what this account would trade, the one after `current` first. */
  function switchCandidates(a, tabs, current) {
    const list = tabs || [], at = list.findIndex((t) => norm(t.name) === norm(current));
    const has = (text, name) => names(text).some((n) => norm(name).includes(norm(n)));
    return [...list.slice(at + 1), ...list.slice(0, at + 1)].filter((t) => norm(t.name) !== norm(current)
      && a[/\(otc\)/i.test(t.name) ? 'otc' : 'live']
      && !(t.payout && t.payout < a.minPayout)
      && !has(a.block, t.name) && (!names(a.allow).length || has(a.allow, t.name)));
  }

  /** Has a set-up really started in the server's watch list, so that this pair is worth one more candle? A zone with a candle waiting to be beaten, a pullback just filled, a pin
   *  bar wick or a range edge the price is close to, a broken swing level the price is back at. A candle or run that COULD be filled, or price merely near a zone, is not: almost
   *  every chart has one of those, and waiting on them left the bot sitting on one pair. */
  const setupStarted = (watch) => (watch || []).some((w) => (!w.kind || w.kind === 'zone' ? w.level !== null && w.level !== undefined
    : w.kind === 'follow' || (w.kind === 'turn' && w.prior) || w.kind === 'rejected' || (w.kind === 'momentum' && !w.far) || ((w.kind === 'pin' || w.kind === 'edge') && !w.far) || (w.kind === 'retest' && (w.reach === null || w.reach === undefined))));

  /** How good a chart is to wait on: how close the strategy's set-up is, whether it has a clear trend, and how straight price has moved over the last 30 candles (0 = up and
   *  down to nowhere, 100 = one straight line). `judge` is the server's answer about that chart, `rows` its candles, the running one last. It ranks charts to look at; it is not
   *  a chance of winning. -> { score, strength, trend: 1 | -1 | 0, power: the straightness in the trend's favour, range: sideways } */
  function pairRead(judge, rows) {
    const j = judge || {}, list = (rows || []).slice(-31);
    let path = 0;
    for (let i = 1; i < list.length; i++) path += Math.abs(list[i].c - list[i - 1].c);
    const move = list.length > 1 ? list[list.length - 1].c - list[0].c : 0;
    const strength = path > 0 ? Math.round(Math.abs(move) / path * 100) : 0;
    const blind = !!j.ok && j.trend === null;           // the strategy reads no trend (Trap Trading): the last 30 candles say which way price has gone
    const trend = blind ? j.oneway || (strength >= 30 ? Math.sign(move) : 0) : !j.range && (j.trend === 1 || j.trend === -1) ? j.trend : 0;
    const setup = (list.length ? setupState(j.watch, list[list.length - 1]).score : 0) || 0;
    const against = trend && move && Math.sign(move) !== trend;          // price has been going the other way: that straightness counts half
    const score = Math.round(0.4 * (setupStarted(j.watch) ? setup : setup / 2) + 0.4 * (against ? strength / 2 : strength) + (trend && !blind ? 20 : 0));       // (nor is a trend a point in its favour there)
    const short = !trend && !j.range && j.have < ENOUGH;                     // too little to read is not the same as no trend
    return { score, strength, trend, power: against ? Math.round(strength / 2) : strength, range: !!j.range, ...(short ? { short: j.have } : {}) };
  }

  /** Fewer unbroken candles than this and a chart's trend cannot be told (the server does not read across a hole of more than 3 candles). */
  const ENOUGH = 60;
  function unbroken(rows, tf) {
    let n = rows.length ? 1 : 0;
    for (let i = rows.length - 1; i > 0; i--) {
      const missing = Math.round((rows[i].t - rows[i - 1].t) / tf) - 1;
      if (missing > 3) break;
      n += 1 + Math.max(0, missing);
    }
    return n;
  }

  /** Pairs in the order to look at them: a clear trend first, the strongest of those first; then no clear trend, then sideways, then the ones not read yet. With `byTrend`
   *  false ("Trending charts only" off) the scan's own score decides. `sort`, chosen on the Pairs tab: 'strength' (that order), 'up' / 'down' (those trends ahead of
   *  the rest), 'payout' (the highest payout first, the order above between equals). */
  function rankPairs(list, byTrend = true, sort = 'strength') {
    const group = (r) => (r.trend ? 0 : r.trend === undefined ? 3 : r.range ? 2 : 1);
    const side = (r) => ((sort === 'up' && r.trend !== 1) || (sort === 'down' && r.trend !== -1) ? 1 : 0);
    const strong = (x, y) => (byTrend ? group(x) - group(y) || (y.power || 0) - (x.power || 0) : 0) || (y.score || 0) - (x.score || 0) || (y.payout || 0) - (x.payout || 0);
    return [...(list || [])].sort((x, y) => (sort === 'payout' ? (y.payout || 0) - (x.payout || 0) : side(x) - side(y)) || strong(x, y));
  }
  const PAIR_SORTS = [['strength', 'Strongest'], ['up', 'Uptrend'], ['down', 'Downtrend'], ['payout', 'Payout']];

  const REST_WINS = 2, REST_CANDLES = 2;
  /** "Rest after two wins": two wins in a row on one chart, and it sits out the next two candles, so the trade after them is planned on a new set-up.
   *  -> the moment (server seconds) from which that chart may be entered again, 0 = no rest. */
  function restUntil(trades, account, ev) {
    const settled = (trades || []).filter((t) => t.account === account && !t.test && t.symbol === ev.symbol && (t.status === 'win' || t.status === 'loss' || t.status === 'draw')).sort((x, y) => x.ts - y.ts);
    let run = 0, from = 0;
    for (const t of settled) {
      run = t.status === 'win' ? run + 1 : t.status === 'draw' ? run : 0;
      from = 0;
      if (run >= REST_WINS) { run = 0; from = t.expireAt || t.ts; }
    }
    return from ? from + REST_CANDLES * (ev.tf || 60) : 0;
  }

  /** Is the chart no longer one to wait on: sideways now, or its trend has just turned (a break of structure)? `was` = the trend read there before. */
  const trendBroke = (judge, was) => (!judge ? '' : judge.range ? 'sideways' : (was === 1 || was === -1) && (judge.trend === 1 || judge.trend === -1) && judge.trend !== was ? 'turned' : '');

  // ------------------------------------------------------------------ the decision
  const SKIP = (code, why, extra) => ({ action: 'skip', code, why, ...extra });
  const names = (s) => String(s || '').split(/[,\s;]+/).map((x) => x.trim().toLowerCase()).filter(Boolean);
  /** The server makes signals on 15 s and 30 s candles (for the pair and chart the user has open) and on 1, 5 and 15 minute candles. A chart on any other period has no signals of its own, so nothing is filtered by it. */
  const SIGNAL_TFS = [15, 30, 60, 300, 900];
  const tfName = (s) => ({ 15: '15 second', 30: '30 second', 60: '1 minute', 300: '5 minute', 900: '15 minute' })[s] || (s + ' s');
  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

  /**
   * trade or skip for one signal.
   * in: { ev, cfg (the normalized global config), page: { account: 'demo'|'live'|null, payout, balance }, now (server seconds), seen: Set of signal ids already handled,
   *       today: todayStats(...), armedUntil (seconds, live only), guard: { state, headline } | null, advice: { stake, status, headline } | null, killed: string | null }
   * out: { action: 'trade', side, stake, expirySec, why: [...] } or { action: 'skip', code, why }
   * The first failing check wins; the order is "can it trade at all" -> "is this signal fresh and allowed" -> "is it good enough" -> "are the day's limits intact".
   */
  function decide(inp) {
    const { ev, cfg, page, now, seen, today, armedUntil, guard, advice, killed, chart } = inp;
    const kind = cfg.account, a = cfg[kind];
    if (!ev || ev.kind !== 'signal') return SKIP('not-signal', 'Not a signal.');
    if (killed) return SKIP('killed', `Kill switch is on (${killed}). Press Resume bot after checking why.`);
    if (!cfg.enabled) return SKIP('stopped', 'The bot is stopped (press Start).');
    if (!page || page.account === null || page.account === undefined) return SKIP('account-unknown', 'Cannot tell whether this Quotex page is on the demo or the real account, so it will not trade.');
    if (page.account !== kind) return SKIP('account-mismatch', `The bot is set to the ${kind.toUpperCase()} account but this Quotex page is on the ${page.account.toUpperCase()} account. Switch the page or the bot.`);
    if (kind === 'live' && !(armedUntil && armedUntil > now)) return SKIP('not-armed', 'Live trading is locked. Arm it in the panel first (it unlocks for a limited time only).');
    if (seen && seen.has(String(ev.id))) return SKIP('duplicate', 'Already handled this signal.');
    const age = now - (ev.target_t || ev.t || now);
    if (age > lateLimit(a, ev)) return SKIP('late', `Too late: the entry moment was ${Math.round(age)} s ago (limit ${a.maxLate} s), so the trade would not match what the strategy measured.`);
    if (age < -5) return SKIP('early', `The entry moment is ${Math.round(-age)} s away: trading now would be on the wrong candle.`);
    if (ev.expire_t && ev.expire_t - now < 5) return SKIP('expired', 'The candle this signal is about is already over.');
    if (ev.direction !== 'CALL' && ev.direction !== 'PUT') return SKIP('no-side', 'The signal says SKIP: no side to take.');
    if (ev.tier === 'B' && a.tiers === 'A') return SKIP('tier', 'A tier-B signal; this account is set to tier A only.');
    if (!a.strategies.length) return SKIP('no-strategy', 'No strategy is chosen for this account, so the bot trades nothing. Pick the one it should follow under Settings > Strategies.');
    if (!a.strategies.includes(strategyKey(ev))) return SKIP('strategy', `This signal comes from "${ev.strategy || 'an unknown strategy'}", which is not one of the strategies this account follows.`);
    if (ev.bot !== true) return SKIP('strategy-not-bot', `"${ev.strategy || 'This strategy'}" has not been made available to the bot by its owner (Strategies page > Bot switch), so it is not traded.`);
    if (kind === 'live' && ev.mode === 'paper') return SKIP('paper-live', `"${ev.strategy || 'This strategy'}" is a paper strategy (still being tested, not live), so the bot will not use it with real money. Use the demo account, or set it to live on the Strategies page once it has proven itself.`);
    if (kind === 'live' && ev.muted === true) return SKIP('muted-live', `"${ev.strategy || 'This strategy'}" is muted: its last settled signals are clearly below break-even, so the bot will not use it with real money.`);
    if (a.followChart && chart && SIGNAL_TFS.includes(chart.tf) && ev.tf && ev.tf !== chart.tf) return SKIP('timeframe', `This signal is for the ${tfName(ev.tf)} chart but your chart is on ${tfName(chart.tf)}. The bot follows the timeframe of your own chart.`);
    if (a.trendOnly && ev.trend === 0 && !ev.mtg) return SKIP('sideways', `${ev.name || ev.symbol} is moving sideways: with "Trending charts only" on, nothing is traded until it trends again.`);
    const market = ev.market === 'OTC' ? 'otc' : 'live';
    if (!a[market]) return SKIP('market', `${market === 'otc' ? 'OTC' : 'Real-market'} pairs are switched off for this account.`);
    const key = [ev.symbol, ev.name].map(norm), has = (list) => names(list).some((n) => key.some((k) => k.includes(norm(n))));
    if (names(a.block).length && has(a.block)) return SKIP('blocked', `${ev.name || ev.symbol} is on the block list.`);
    if (names(a.allow).length && !has(a.allow)) return SKIP('not-allowed', `${ev.name || ev.symbol} is not on the allow list.`);

    // The payout box on the page belongs to the pair that is open NOW. For a signal on another pair it says nothing: use the payout the server saw for that pair (the bot re-checks after it has switched the pair).
    const onThisPair = typeof page.pair !== 'string' || key.some((k) => k && k === norm(page.pair));
    const payout = (onThisPair && page.payout) || ev.payout || 0;
    if (!payout) return SKIP('no-payout', 'The payout of this pair is not known, so the break-even cannot be worked out.');
    if (payout < a.minPayout) return SKIP('payout', `Payout ${payout.toFixed(0)}% is under your minimum of ${a.minPayout}%: break-even would be ${pct(breakEven(payout))}.`);

    const ex = explain(ev, payout), be = ex.breakEven;
    const strictest = a.proof;
    if (strictest !== 'off') {
      const rec = ex.record, lvl = ex.proof.level;
      if (rec.n < a.minSample) return SKIP('proof-sample', `Only ${rec.n} settled trades behind this strategy (you require ${a.minSample}). ${ex.proof.text}`, { explain: ex });
      if (strictest === 'proven' && lvl !== 'proven') return SKIP('proof', `Not proven: ${ex.proof.text}`, { explain: ex });
      if (strictest === 'breakeven' && lvl !== 'proven' && lvl !== 'breakeven') return SKIP('proof', `Below break-even: ${ex.proof.text}`, { explain: ex });
    }

    // the day limits and the Trading guard: all passed over while testing on demo
    if (!a.testing && a.followGuard && guard && ['stop', 'target', 'cooldown', 'overtrading'].includes(guard.state)) return SKIP('guard', `Trading guard says ${guard.state}: ${guard.headline || ''}`.trim(), { explain: ex });
    const t = today || { trades: 0, open: 0, losses: 0, wins: 0, net: 0, losingStreak: 0, lastOpenAt: null };
    if (t.open > 0) return SKIP('busy', busyText(t.openTrade, now), { explain: ex });
    if (a.winRest && !ev.mtg && inp.rest && (ev.target_t || now) < inp.rest - 5) return SKIP('rest', `Two wins in a row on ${ev.name || ev.symbol}: this chart rests for ${REST_CANDLES} candles, then a new set-up is taken.`, { explain: ex });
    if (!a.testing && a.maxTrades && t.trades >= a.maxTrades) return SKIP('max-trades', `Daily limit of ${a.maxTrades} trades reached.`, { explain: ex });
    if (!a.testing && a.maxLosses && t.losingStreak >= a.maxLosses) return SKIP('max-losses', `${t.losingStreak} losses in a row (limit ${a.maxLosses}). The bot stays off for today; stop and review.`, { explain: ex });
    if (!a.testing && a.dailyLoss && -t.net >= a.dailyLoss) return SKIP('daily-loss', `Today's loss ${money(-t.net)} reached your limit of ${money(a.dailyLoss)}.`, { explain: ex });
    const target = targetOf(a, t, page.balance);
    if (!a.testing && target === null && t.net > 0) return SKIP('no-balance', 'The balance is not known, so your profit target in % cannot be checked.', { explain: ex });
    if (!a.testing && target && t.net >= target) return SKIP('daily-target', `Today's profit ${money(t.net)} reached your target of ${targetText(a, target)}. Keep the win.`, { explain: ex });
    if (a.cooldown && !ev.mtg && t.lastOpenAt && now - t.lastOpenAt < a.cooldown) return SKIP('cooldown', `Cooling down: ${Math.ceil(a.cooldown - (now - t.lastOpenAt))} s until the next trade is allowed.`, { explain: ex });

    // stake: what you chose, never above either cap, never below the broker's minimum of 1
    const bal = page.balance;
    let stake;
    if (a.stakeKind === 'percent') { if (!bal) return SKIP('no-balance', 'The balance is not known, so a percentage stake cannot be worked out.', { explain: ex }); stake = bal * a.stakePct / 100; }
    else if (a.stakeKind === 'advice') {
      if (!advice || advice.stake === null || advice.stake === undefined) return SKIP('no-advice', 'Money management has no stake advice yet (open its page once, and make sure the Tradzen extension has read your balance).', { explain: ex });
      if (advice.status === 'stop' || !advice.stake) return SKIP('advice-stop', `Money management says stop: ${advice.headline || ''}`.trim(), { explain: ex });
      stake = advice.stake;
    } else stake = a.stake;
    const top = page.maxStake > 0 ? page.maxStake : Infinity;          // what Quotex itself takes in one trade, as this tab has found it
    let cap = Math.min(a.maxStake, top);
    if (bal) cap = Math.min(cap, bal * a.maxStakePct / 100);
    stake = wholeDown(Math.min(stake, cap));
    // recovery: a step is staked in full or not at all - a cut stake would not win the loss back, so the run is dropped and the first stake is used again
    let step = 0, owed = 0, base = stake, note = '';
    const lad = inp.ladder;
    if (a.recovery !== 'off' && lad && lad.step > 0 && (noLimit(a) || lad.step <= a.mtgSteps)) {
      // with no step limit the stake follows what has to be won back: the cap per trade bounds the first stake only, and the balance is the one ceiling
      const need = recoveryStake(a, lad.step, lad.owed, lad.base || stake, payout), limit = !bal ? cap : noLimit(a) ? bal : Math.min(cap, bal);
      if (need <= limit + 1e-9 && need <= top) { stake = need; step = lad.step; owed = lad.owed; base = lad.base || base; }
      else if (noLimit(a) && need > top && top <= limit) {             // a run with no limit goes on at Quotex's ceiling: a win takes back part, the rest stays owed
        stake = wholeDown(top); step = lad.step; owed = lad.owed; base = lad.base || base;
        note = `Quotex takes at most ${money(top)} in one trade and ${recoveryName(a)} step ${lad.step} needs ${money(need)}: this one wins back part of the ${money(lad.owed)} lost, and the rest stays to be won.`;
      }
      else if (noLimit(a) && a.testing && !ev.mtg) note = `${recoveryName(a)} step ${lad.step} needs ${money(need)}, more than your balance of ${money(limit)}: the run (${money(lad.owed)} lost) is given up and starts again from the first stake.`;
      else if (noLimit(a)) return SKIP('recovery-cap', `MTG step ${lad.step} needs ${money(need)} to win back ${money(lad.owed)}, more than your ${bal ? 'balance' : 'cap'} of ${money(limit)}. ${a.testing ? 'The next signal starts again from the first stake.' : 'The run is kept: add funds, or press Start over.'}`, { explain: ex });
      else note = `${recoveryName(a)} step ${lad.step} needs ${money(need)}, more than your limit of ${money(limit)}, so this is a first stake again.`;
    }
    if (stake < 1) return SKIP('stake-small', `The stake would be ${money(stake)}, under the broker's minimum of 1 (cap ${money(cap)}). Raise the cap or the stake.`, { explain: ex });
    if (bal && stake > bal) return SKIP('stake-balance', 'The stake is larger than the balance.', { explain: ex });
    // (a stake may carry the day past the loss limit by itself: the limit stops the NEXT trade, and the stake cap is what bounds a single loss)

    const expirySec = a.expiry === 'fixed' ? (a.followChart && chart && SIGNAL_TFS.includes(chart.tf) ? chart.tf : a.expirySec) : ev.early ? (ev.tf || 60) : Math.max(5, Math.floor((ev.expire_t || now + (ev.tf || 60)) - now));
    const kindText = step ? `${recoveryName(a)} step ${step}${noLimit(a) ? ' (no limit)' : ' of ' + a.mtgSteps}, ${money(owed)} lost so far` : a.stakeKind === 'fixed' ? 'fixed' : a.stakeKind === 'percent' ? a.stakePct + '% of balance' : 'Money management advice';
    // last of all, so that the log names exactly the trades that pausing has held back
    if (cfg.tradesPaused) return { ...SKIP('trades-paused', 'Trades are paused: press Resume trades on the Bot tab.'), explain: ex };
    return { action: 'trade', side: ex.side, stake, expirySec, payout, step, owed, base, note, explain: ex, why: [`${ex.short}`, `Stake ${money(stake)} (${kindText}${step && noLimit(a) ? '' : ', cap ' + money(cap)}), expiry ${expirySec} s, payout ${payout.toFixed(0)}%.`, ...(note ? [note] : [])] };
  }

  // ------------------------------------------------------------------ orders seen on the page
  /** Why nothing new is taken: which trade is still counted as open, and whether it is running or only its result is missing. */
  function busyText(o, now) {
    if (!o || !o.expireAt) return 'A trade of the bot is still open; it takes one at a time.';
    const on = o.name || o.symbol || 'another pair', left = Math.round(o.expireAt - now);
    return left > 0 ? `A trade of the bot is still open on ${on} (${left} s to go); it takes one at a time.`
      : `The trade on ${on} ended ${-left} s ago, but Quotex has not sent its result yet. The bot waits up to 2 minutes for it.`;
  }
  const CLOSE_RE = /clos|settle|history/i;
  /** profit -> (net, 'win' | 'loss' | 'draw'), the same reading the Tradzen backend uses for the broker's `profit` field (whole return, net gain or net result). */
  function settle(amount, profit, openPrice, closePrice) {
    if (amount === null || amount === undefined || profit === null || profit === undefined) return { net: null, status: 'open' };
    let net;
    if (profit > amount * 1.0001) net = profit - amount;
    else if (Math.abs(profit - amount) <= 1e-9 * Math.max(1, amount)) return { net: 0, status: 'draw' };
    else if (profit > 0) net = profit;
    else if (profit === 0) { if (openPrice !== null && closePrice !== null && openPrice === closePrice) return { net: 0, status: 'draw' }; net = -amount; }
    else net = profit;
    net = Math.round(net * 10000) / 10000;
    return { net, status: net > 0 ? 'win' : net < 0 ? 'loss' : 'draw' };
  }
  const n = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(+v) ? +v : null);
  const tsOf = (v) => { const x = n(v); return x === null || x <= 0 ? null : x > 1e11 ? x / 1000 : x; };
  function sideOf(o) {
    const c = o.command !== undefined ? o.command : o.action !== undefined ? o.action : o.direction;
    if (typeof c === 'string') { const s = c.toLowerCase(); return ['call', 'buy', 'up', 'higher', '0'].includes(s) ? 'CALL' : ['put', 'sell', 'down', 'lower', '1'].includes(s) ? 'PUT' : null; }
    return c === 0 ? 'CALL' : c === 1 ? 'PUT' : null;
  }
  /** order events the hook forwarded -> [{id, asset, amount, side, demo, closed, status, net, openAt}] (one per deal inside the message). */
  function parseOrders(name, d) {
    const out = [];
    const deals = (x, inList) => {
      if (Array.isArray(x)) x.forEach((y) => deals(y, inList));
      else if (x && typeof x === 'object') {
        if (Array.isArray(x.deals)) x.deals.forEach((y) => deals(y, true));
        else if (x.id !== undefined || x.ticket !== undefined) one(x, inList);
      }
    };
    const one = (o, inList) => {
      const amount = n(o.amount), profit = n(o.profit), st = String(o.status || o.result || '').toLowerCase();
      const closeAt = tsOf(o.closeTimestamp) || tsOf(o.closeTime);
      const closed = CLOSE_RE.test(name) || inList || ['closed', 'win', 'loss', 'won', 'lost', 'draw'].includes(st) || (profit !== null && closeAt !== null && closeAt <= Date.now() / 1000 + 1 && !/open|creat|pending/i.test(name));
      const r = closed ? settle(amount, profit, n(o.openPrice), n(o.closePrice)) : { net: null, status: 'open' };
      let status = r.status;
      if (closed && status === 'open' && ['win', 'won', 'loss', 'lost', 'draw'].includes(st)) status = ({ won: 'win', lost: 'loss' })[st] || st;
      out.push({ id: String(o.id !== undefined ? o.id : o.ticket), asset: o.asset || null, amount, side: sideOf(o), demo: o.isDemo === undefined || o.isDemo === null ? null : !!o.isDemo, closed, status, net: r.net, price: n(o.openPrice), openAt: tsOf(o.openTimestamp) || tsOf(o.openTime) });
    };
    deals(d, false);
    return out;
  }

  // ---- what the Bot page on the Tradzen server gets: only what changed since the last report the server accepted
  const decisionKey = (d) => `${d.sig}|${d.code}|${Math.floor(d.ts)}`;
  const tradeMark = (t) => JSON.stringify([t.status, t.net, t.confirmed, t.closedAt, t.id]);
  /** sent = { trades: {sig: mark}, decisions: Set(key) }. Returns the rows to send (newest first, at most `max` of each) and commit(), which records them as sent once the server said yes. */
  function reportDelta(ledger, decisions, sent, max = 300) {
    const trades = (ledger || []).filter((t) => t && t.sig !== undefined && sent.trades[String(t.sig)] !== tradeMark(t)).sort((a, b) => (b.ts || 0) - (a.ts || 0)).slice(0, max);
    const decs = (decisions || []).filter((d) => d && !sent.decisions.has(decisionKey(d))).sort((a, b) => (b.ts || 0) - (a.ts || 0)).slice(0, max);
    return {
      trades, decisions: decs,
      commit() {
        for (const t of trades) sent.trades[String(t.sig)] = tradeMark(t);
        for (const d of decs) sent.decisions.add(decisionKey(d));
        const live = new Set((decisions || []).map(decisionKey));                  // the decision list is capped, so the memory of what was sent is too
        for (const k of [...sent.decisions]) if (!live.has(k)) sent.decisions.delete(k);
      },
    };
  }

  // ------------------------------------------------------------------ the candle that is running: how much of the rule it meets
  /** The set-ups that are not "a zone answered": kind 'held' (a breakout candle covered again while the old level holds), 'take' (a bounce from a zone taken back whole by one firm candle), 'break' (a weak bounce failed: a firm, not huge candle through the zone), 'follow' (the trend candle straight after a filled pullback), 'cover' (the last trend candle covered again by the pullback), 'fill'(the last candle, or the whole last
   *  swing, taken back by candles of the OTHER colour than the trade), 'retest' (a broken swing level come back to and answered) and 'edge' (a sideways market: the bottom of the box
   *  answered with a CALL, the top with a PUT). */
  function otherSetup(w, { o, h, l, c }) {
    const call = w.dir === 'CALL', rng = h - l, body = Math.abs(c - o), eps = 1e-9;
    if (w.kind === 'edge') {
      const colour = call ? c > o : c < o, reached = call ? l <= w.reach + eps : h >= w.reach - eps, tail = call ? Math.min(o, c) - l : h - Math.max(o, c), back = call ? h - Math.max(o, c) : Math.min(o, c) - l;
      const turn = w.turned || (rng > 0 && tail >= w.wick * rng - eps), big = body >= w.size - eps && body >= (w.body || 0) * rng - eps, clean = rng > 0 && back <= w.max_wick * rng + eps;
      const inside = call ? c >= w.level - eps && c <= w.room + eps : c <= w.level + eps && c >= w.room - eps, ready = colour && reached && turn && big && clean && inside;
      const score = ready ? 100 : colour && reached ? Math.min(95, 35 + 15 * [turn, big, clean, inside].filter(Boolean).length) : reached ? 25 : 10;
      return { stage: ready ? 'ready' : colour && reached ? 'building' : 'waiting', dir: w.dir, score, item: w, reached, turn, big, clean, inside,
        checks: [{ k: 'zone', label: `${call ? 'Bottom' : 'Top'} of the range`, ok: reached }, { k: 'colour', label: call ? 'Green candle' : 'Red candle', ok: colour },
          { k: 'turn', label: w.sweep ? 'Break that failed' : w.turned ? `After a ${call ? 'red' : 'green'} one` : 'Rejection wick', ok: w.sweep ? reached : colour && turn }, { k: 'body', label: 'Strong body', ok: colour && big },
          { k: 'wick', label: 'Small wick', ok: colour && clean }, { k: 'inside', label: 'Not in the middle', ok: colour && inside }] };
    }
    if (w.kind === 'retest') {
      const colour = call ? c > o : c < o, touched = w.reach === null || w.reach === undefined || (call ? l <= w.reach + eps : h >= w.reach - eps), held = call ? c >= w.level - eps : c <= w.level + eps;
      const got = w.got ? [Math.min(w.got[0], l), Math.max(w.got[1], h)] : [l, h], whole = Math.max(w.ref[2] - w.ref[3], 1e-12);
      const covers = Math.max(0, (Math.min(got[1], w.ref[2]) - Math.max(got[0], w.ref[3])) / whole), covered = covers >= w.cover - 1e-6;
      const strong = rng > 0 && body >= w.min_body * rng - eps && body >= w.size - eps, ready = colour && touched && held && covered && strong;
      const score = ready ? 100 : colour && touched ? Math.min(95, Math.round(35 + 35 * Math.min(1, covers / w.cover) + (strong ? 15 : 0) + (held ? 10 : 0))) : touched ? 25 : 10;
      return { stage: ready ? 'ready' : colour && touched ? 'building' : 'waiting', dir: w.dir, score, item: w, covers, touched, held, strong,
        checks: [{ k: 'zone', label: 'Level reached', ok: touched }, { k: 'colour', label: call ? 'Green candle' : 'Red candle', ok: colour },
          { k: 'cover', label: `Takes back ${Math.floor(covers * 100)}% of ${Math.round(w.cover * 100)}%`, ok: colour && covered }, { k: 'body', label: 'Strong body', ok: colour && strong }] };
    }
    if (w.kind === 'held') {
      const colour = !w.counter || (call ? c < o : c > o), lo = w.got ? Math.min(w.got[0], l) : l, hi = w.got ? Math.max(w.got[1], h) : h, whole = Math.max(w.ref[2] - w.ref[3], 1e-12);
      const covers = Math.max(0, (Math.min(hi, w.ref[2]) - Math.max(lo, w.ref[3])) / whole), covered = covers >= w.cover - 1e-6;
      const tail = call ? Math.min(o, c) - l : h - Math.max(o, c), wick = rng > 0 && tail >= w.wick * rng - eps;
      const reached = call ? lo : hi, tapped = (p) => (call ? reached <= p + w.tol + eps : reached >= p - w.tol - eps), kept = (p) => (call ? c >= p - eps : c <= p + eps);
      const touched = w.levels.some(tapped), held = w.levels.some((p) => tapped(p) && kept(p)), ready = colour && covered && wick && held;
      const score = ready ? 100 : colour ? Math.min(95, Math.round(20 + 40 * Math.min(1, covers / w.cover) + (held ? 20 : touched ? 10 : 0) + (wick ? 15 : 0))) : 10;
      return { stage: ready ? 'ready' : colour ? 'building' : 'waiting', dir: w.dir, score, item: w, covers, covered, touched, held, wick,
        checks: [...(w.counter ? [{ k: 'colour', label: call ? 'Red candle' : 'Green candle', ok: colour }] : []),
          { k: 'cover', label: `Covers ${Math.floor(covers * 100)}% of ${Math.round(w.cover * 100)}%`, ok: colour && covered },
          { k: 'zone', label: `Old ${call ? 'high' : 'low'} tapped and held`, ok: colour && held }, { k: 'wick', label: 'Rejection wick', ok: colour && wick }] };
    }
    if (w.kind === 'take') {
      const colour = call ? c > o : c < o, past = call ? c > w.level : c < w.level, big = rng > 0 && body >= w.min_body * rng - eps && body >= w.size - eps, calm = rng <= w.max_range + eps, ready = colour && past && big && calm;
      const from = w.ref[4], span = Math.abs(w.level - from), progress = past ? 1 : span > 0 ? Math.min(1, Math.max(0, (call ? c - from : from - c) / span)) : 0;
      const score = ready ? 100 : colour ? Math.min(95, Math.round(15 + 45 * progress + 35 * Math.min(1, w.size > 0 ? body / w.size : 1) - (calm ? 0 : 30))) : 10;
      return { stage: ready ? 'ready' : colour ? 'building' : 'waiting', dir: w.dir, score, item: w, past, big, calm,
        checks: [{ k: 'zone', label: `Bounce at ${call ? 'supply' : 'demand'}`, ok: true }, { k: 'colour', label: call ? 'Green candle' : 'Red candle', ok: colour },
          { k: 'beyond', label: 'Takes the bounce back', ok: colour && past }, { k: 'body', label: 'Strong body', ok: colour && big }, { k: 'calm', label: 'Not exhaustion', ok: colour && calm }] };
    }
    if (w.kind === 'pin') {
      const colour = call ? c < o : c > o, reached = call ? l <= w.reach + eps : h >= w.reach - eps, ready = colour && reached;
      const from = call ? Math.min(w.ref[1], w.ref[4]) : Math.max(w.ref[1], w.ref[4]), span = Math.abs(from - w.reach), covers = reached ? 1 : span > 0 ? Math.min(1, Math.max(0, (call ? from - l : h - from) / span)) : 0;
      const score = ready ? 100 : colour ? Math.min(95, Math.round(15 + 80 * covers)) : reached ? 25 : 10;
      return { stage: ready ? 'ready' : colour ? 'building' : 'waiting', dir: w.dir, score, item: w, covers, reached,
        checks: [{ k: 'zone', label: `Pin bar in the ${call ? 'up' : 'down'}-trend`, ok: true }, { k: 'colour', label: call ? 'Red candle' : 'Green candle', ok: colour },
          { k: 'cover', label: 'Fills the pin bar wick', ok: colour && reached }] };
    }
    if (w.kind === 'momentum') {
      const colour = call ? c > o : c < o, past = call ? c > w.level : c < w.level, big = rng > 0 && body >= w.body * rng - eps && body >= w.size - eps && body > w.beat;
      const wall = (w.walls || []).find(([lo, hi]) => (call ? h >= lo - eps && c <= hi + eps : l <= hi + eps && c >= lo - eps));          // run into the last lower high (higher low)
      const ready = colour && past && big && !wall && (!w.inside || (c >= w.inside[0] - eps && c <= w.inside[1] + eps));          // (in a sideways market: only while the close stays inside it)
      return { stage: ready ? 'ready' : colour && !wall ? 'building' : 'waiting', dir: w.dir, score: ready ? 100 : colour && !wall ? 40 + 25 * (past + big) : 10, item: w, past, big, wall: wall || null,
        checks: [{ k: 'zone', label: `Momentum from ${call ? 'demand' : 'supply'}`, ok: true }, { k: 'colour', label: call ? 'Green candle' : 'Red candle', ok: colour },
          { k: 'beyond', label: `Closes ${call ? 'above' : 'below'}`, ok: colour && past }, { k: 'body', label: 'Takes it back', ok: colour && big }] };
    }
    if (w.kind === 'lower') {
      const colour = call ? c < o : c > o, past = call ? c < w.level : c > w.level, held = typeof w.floor !== 'number' || (call ? c >= w.floor : c <= w.floor), ready = colour && past && held;
      return { stage: ready ? 'ready' : colour ? 'building' : 'waiting', dir: w.dir, score: ready ? 100 : colour ? 50 : 10, item: w, past,
        checks: [{ k: 'zone', label: `Pullback in the ${call ? 'up' : 'down'}-trend`, ok: true }, { k: 'colour', label: call ? 'Red candle' : 'Green candle', ok: colour },
          { k: 'cover', label: `Breaks the last ${call ? 'low' : 'high'}`, ok: colour && past }, { k: 'floor', label: 'Zone holds', ok: held }] };
    }
    if (w.kind === 'turn') {
      const colour = call ? c > o : c < o, past = call ? c > w.level : c < w.level, ready = colour && past && !!w.prior;
      return { stage: ready ? 'ready' : colour ? 'building' : 'waiting', dir: w.dir, score: ready ? 100 : colour ? (w.prior ? 70 : 40) : 10, item: w, past,
        checks: [{ k: 'zone', label: 'First candle', ok: !!w.prior }, { k: 'colour', label: call ? 'Second green' : 'Second red', ok: colour }, { k: 'beyond', label: `Closes ${call ? 'above' : 'below'}`, ok: colour && past }] };
    }
    if (w.kind === 'rejected') {                 // after an engulfing at a zone: the other colour, short of its open, no new high (low)
      const colour = call ? c < o : c > o, short_ = call ? c > w.level : c < w.level, held = call ? l >= w.cap - eps : h <= w.cap + eps, ready = colour && short_ && held;
      return { stage: ready ? 'ready' : colour ? 'building' : 'waiting', dir: w.dir, score: ready ? 100 : colour ? 40 + 25 * (short_ + held) : 10, item: w, short: short_, held,
        checks: [{ k: 'zone', label: `Engulfed at ${call ? 'demand' : 'supply'}`, ok: true }, { k: 'colour', label: call ? 'Red candle' : 'Green candle', ok: colour },
          { k: 'back', label: 'Not taken back', ok: colour && short_ }, { k: 'floor', label: `No new ${call ? 'low' : 'high'}`, ok: held }] };
    }
    if (w.kind === 'follow') {
      const colour = call ? c > o : c < o;
      return { stage: colour ? 'ready' : 'waiting', dir: w.dir, score: colour ? 100 : 10, item: w,
        checks: [{ k: 'zone', label: 'Pullback filled', ok: true }, { k: 'colour', label: call ? 'Green candle' : 'Red candle', ok: colour }] };
    }
    if (w.kind === 'open') {              // the first close at or past the OPEN of the last candle of the trend's colour (w.level) is the signal
      const colour = call ? c < o : c > o, reached = call ? c <= w.level + 1e-9 : c >= w.level - 1e-9, ready = colour && reached;
      const whole = Math.abs(w.ref[4] - w.level), took = whole > 0 ? Math.max(0, Math.min(1, (w.ref[4] - c) * (call ? 1 : -1) / whole)) : reached ? 1 : 0;
      const score = ready ? 100 : colour ? Math.min(95, Math.round(15 + 80 * took)) : 10;
      return { stage: ready ? 'ready' : colour ? 'building' : 'waiting', dir: w.dir, score, item: w, reached,
        checks: [{ k: 'zone', label: `${call ? 'Up' : 'Down'}-trend`, ok: true }, { k: 'colour', label: call ? 'Red candle' : 'Green candle', ok: colour },
          { k: 'open', label: `Closes ${call ? 'under the last green' : 'over the last red'} open`, ok: colour && reached }] };
    }
    if (w.kind === 'break') {
      const colour = call ? c > o : c < o, big = rng > 0 && body >= w.min_body * rng - eps && body >= w.size - eps, calm = rng <= w.max_range + eps, ready = colour && big && calm;
      const score = ready ? 100 : colour ? Math.min(95, Math.round(30 + 35 * Math.min(1, rng > 0 ? body / rng / w.min_body : 0) + 30 * Math.min(1, w.size > 0 ? body / w.size : 1) - (calm ? 0 : 30))) : 10;
      return { stage: ready ? 'ready' : colour ? 'building' : 'waiting', dir: w.dir, score, item: w, big, calm,
        checks: [{ k: 'zone', label: `Weak bounce at ${call ? 'supply' : 'demand'}`, ok: true }, { k: 'colour', label: call ? 'Green candle' : 'Red candle', ok: colour },
          { k: 'body', label: 'Strong body', ok: colour && big }, { k: 'calm', label: 'Not exhaustion', ok: colour && calm }] };
    }
    const from = w.ref[4], size = Math.abs(from - w.ref[1]), took = size > 0 ? (from - c) * (call ? 1 : -1) / size : 0;
    const colour = call ? c < o : c > o, far = took > w.cover_max + eps, filled = took >= w.cover_min - eps && !far, firm = rng > 0 ? body >= w.min_body * rng - eps : !w.min_body;
    const ready = colour && filled && firm;
    const score = ready ? 100 : far ? 5 : colour ? Math.min(95, Math.round(15 + 80 * Math.min(1, Math.max(0, took) / w.cover_min) - (filled && !firm ? 20 : 0))) : 10;
    const what = w.what === 'swing' ? 'the last swing' : w.what === 'two' ? 'the last two candles' : 'the last candle';
    return { stage: ready ? 'ready' : colour ? 'building' : 'waiting', dir: w.dir, score, item: w, covers: Math.max(0, took), far, filled, firm,
      checks: [{ k: 'zone', label: `${call ? 'Up' : 'Down'}-trend`, ok: true }, { k: 'colour', label: call ? 'Red candle' : 'Green candle', ok: colour },
        { k: 'cover', label: `Fills ${what}: ${Math.floor(Math.max(0, took) * 100)}% of ${Math.round(w.cover_min * 100)}%`, ok: colour && filled },
        ...(w.min_body ? [{ k: 'body', label: 'Strong body', ok: colour && firm }] : [])] };
  }

  const WICK_X = 3, WICK_OTHER = 0.45;
  /** The long wick of a candle: side 1 = upper, -1 = lower (0: there is no wick), `times` = how many bodies long it is, `clean` = the wick on the other side is small. */
  function wickShape({ o, h, l, c }, other = WICK_OTHER) {
    const up = h - Math.max(o, c), down = Math.min(o, c) - l, long = Math.max(up, down), short = Math.min(up, down), body = Math.abs(c - o);
    if (!(long > 0)) return { side: 0, times: 0, clean: false };
    return { side: up >= down ? 1 : -1, times: body > long / 100 ? long / body : 100, clean: short <= other * long + 1e-12 };
  }
  const timesText = (t) => (t >= 20 ? '20×+' : `${(Math.floor(t * 10 + 1e-6) / 10).toFixed(1)}×`);

  /** THE LONG WICK (shiftzones.py) read on the running candle. `info` is the server's `wick` for this candle: null when no wick can speak now (no clear trend, sideways, a
   *  reversal on trial, an older server). -> { side, times, text, ready, dir, why }: `ready` = closing like this, the candle gives `dir`; `why` = what is missing. */
  function wickRead(candle, info) {
    const w = info || null, shape = candle ? wickShape(candle, w ? w.other : WICK_OTHER) : { side: 0, times: 0, clean: false }, x = w ? w.x : WICK_X;
    const text = shape.side ? `${shape.side > 0 ? 'upper' : 'lower'} wick ${timesText(shape.times)} the body` : 'no wick';
    const no = (why) => ({ ...shape, text, ready: false, dir: null, why });
    if (!shape.side || shape.times < x - 1e-9) return no(`a signal needs ${x}× or more`);
    if (!shape.clean) return no('the wick on the other side is too long');
    if (!w) return no(info === undefined ? 'the server does not have the wick rule yet' : 'no wick signal now: no clear trend, or price is sideways');       // (an older server sends none)
    const { o, h, l, c } = candle, way = w.trend;
    if (h - l < w.size - 1e-12) return no('the candle is too small');
    if (typeof w.turn === 'number' && (way > 0 ? c < w.turn : c > w.turn)) return no('closing here turns the trend');
    const d = shape.side === way || Math.sign(c - o) === -way ? shape.side : 0;          // the wick's side is the direction; against the trend only a pullback candle
    if (!d) return no(`in ${way > 0 ? 'an up' : 'a down'}-trend ${way > 0 ? 'a lower' : 'an upper'} wick counts on a ${way > 0 ? 'red' : 'green'} candle only`);
    if (w.held && d === way) return no(`the ${way > 0 ? 'sellers' : 'buyers'} have taken over: no ${way > 0 ? 'CALL' : 'PUT'} for now`);
    const walls = (d > 0 ? w.supply : w.demand) || [];
    const walled = walls.some(([lo, hi]) => (d > 0 ? h >= lo && c <= hi : l <= hi && c >= lo));
    const ahead = d > 0 ? walls.filter(([, hi]) => hi >= c).map(([lo]) => lo - c) : walls.filter(([lo]) => lo <= c).map(([, hi]) => c - hi);
    if (d !== way) ahead.push(...(w.levels || []).map((p) => (p - c) * d).filter((gap) => gap > 0));          // against the trend: the last swing high and low too
    if (walled || ahead.some((gap) => gap < w.room - 1e-12)) return no(`no room: a ${d > 0 ? 'supply' : 'demand'} zone or swing is too close`);
    return { ...shape, text, ready: true, dir: d > 0 ? 'CALL' : 'PUT', why: '' };
  }

  /** watch: the server's list for this candle (shiftzones.watch); candle: { o, h, l, c } as it stands. The score says how much of the RULE is met, not how likely a win is.
   *  stage: 'ready' (closing like this gives the signal), 'building' (right colour), 'waiting', 'zone' (at a zone, nothing to beat yet), 'both' (ready both ways: none), 'none'. */
  function setupState(watch, candle) {
    const list = Array.isArray(watch) ? watch : [], out = [];
    for (const w of candle ? list : []) {
      if (typeof w.flip === 'number' && (w.dir === 'CALL' ? candle.c < w.flip : candle.c > w.flip)) continue;       // closing here turns the trend: this side is no longer traded
      if (w.hold && (w.dir === 'CALL' ? candle.c < w.hold.at : candle.c > w.hold.at)                                // the other side has taken over ...
        && !(w.hold.walls || []).some(([lo, hi]) => (w.dir === 'CALL' ? candle.l <= hi && candle.c >= lo : candle.h >= lo && candle.c <= hi))) continue;      // ... unless this candle runs into its walls
      if (w.kind === 'edge' && w.far && !(w.dir === 'CALL' ? candle.l <= w.reach : candle.h >= w.reach)) continue;       // sideways, price in the middle: nothing to wait for yet
      if (w.kind && w.kind !== 'zone') { out.push(otherSetup(w, candle)); continue; }
      if (w.level === null || w.level === undefined) continue;
      const call = w.dir === 'CALL', { o, h, l, c } = candle, rng = h - l, body = Math.abs(c - o), back = call ? h - Math.max(o, c) : Math.min(o, c) - l;
      const colour = call ? c > o : c < o, beyond = call ? c > w.level : c < w.level;
      const strong = rng > 0 && body >= w.min_body * rng, clean = rng > 0 && back <= w.max_wick * rng;
      const from = w.ref ? (call ? w.ref[3] : w.ref[2]) : o, span = Math.abs(w.level - from);
      const progress = beyond ? 1 : span > 0 ? Math.min(1, Math.max(0, (call ? c - from : from - c) / span)) : 0;
      // the second way in: a candle of the zone's colour, however small, whose wicks cover `cover` of the candle to beat
      // (the candles of the zone's colour since the candle to beat count together with this one: `got` is what they reached)
      const top = w.got ? Math.max(h, w.got[1]) : h, bottom = w.got ? Math.min(l, w.got[0]) : l;
      const size = w.ref ? w.ref[2] - w.ref[3] : 0, covers = w.cover > 0 && size > 0 ? Math.max(0, Math.min(top, w.ref[2]) - Math.max(bottom, w.ref[3])) / size : null;
      const covered = covers !== null && covers >= w.cover - 1e-9, solid = beyond && strong && clean;
      // the price the wick has to reach for that (none when this candle began too far along to cover enough)
      const edge = covers === null ? null : call ? Math.max(bottom, w.ref[3]) + w.cover * size : Math.min(top, w.ref[2]) - w.cover * size;
      const reach = edge !== null && (call ? edge <= w.ref[2] + 1e-9 : edge >= w.ref[3] - 1e-9) ? edge : null;
      // the first answer to the touch need not close past anything: a firm body that is not small, and little wick pointing back
      const first = !!w.first, big = rng > 0 && body >= w.reject_body * rng && body >= w.size - 1e-12, rejected = first && colour && big && clean;
      // (an older server still lists zones against the trend, which ask for a very strong candle on top of all that)
      const forceful = !w.against || (rng > 0 && body >= w.against.body * rng - 1e-9 && body >= w.against.size - 1e-9);
      const ready = colour && (solid || covered || rejected) && forceful;
      const byClose = progress * 55 + (colour ? 15 + (strong ? 15 : 0) + (clean ? 15 : 0) : 0);
      const byWick = colour && covers !== null ? 15 + 80 * Math.min(1, covers / w.cover) : 0;
      const byReject = first && colour && rng > 0 ? 15 + (clean ? 20 : 0) + 30 * Math.min(1, body / rng / w.reject_body) + 30 * Math.min(1, w.size > 0 ? body / w.size : 1) : 0;
      const score = ready ? 100 : Math.min(forceful ? 95 : 90, Math.round(Math.max(byClose, byWick, byReject)));
      const zoneName = call ? 'demand' : 'supply';
      out.push({ stage: ready ? 'ready' : colour ? 'building' : 'waiting', dir: w.dir, score, item: w, togo: beyond ? 0 : Math.abs(w.level - c),
        covers, covered, solid, reach, first, rejected, forceful,
        checks: (w.against ? [{ k: 'against', label: 'Very strong (against trend)', ok: colour && forceful }] : []).concat(first ? [{ k: 'zone', label: `Touched the ${zoneName} zone`, ok: true }, { k: 'colour', label: call ? 'Green candle' : 'Red candle', ok: colour },
          { k: 'body', label: 'Strong body', ok: colour && big }, { k: 'wick', label: 'Small wick', ok: colour && clean }] : [{ k: 'zone', label: (call ? 'Demand' : 'Supply') + ' zone', ok: true }, { k: 'colour', label: call ? 'Green candle' : 'Red candle', ok: colour },
          { k: 'beyond', label: call ? 'Closes above' : 'Closes below', ok: beyond }, { k: 'body', label: 'Strong body', ok: colour && strong }, { k: 'wick', label: 'Small wick', ok: colour && clean },
          ...(covers === null ? [] : [{ k: 'cover', label: `or wick covers ${Math.round(w.cover * 100)}%: now ${Math.floor(covers * 100)}%`, ok: colour && covered }])]) });
    }
    out.sort((a, b) => b.score - a.score);
    if (out.length) {
      const ready = new Set(out.filter((x) => x.stage === 'ready').map((x) => x.dir));
      return ready.size > 1 ? { ...out[0], stage: 'both' } : out[0];
    }
    const z = list.find((w) => (!w.kind || w.kind === 'zone') && (w.level === null || w.level === undefined));
    return z ? { stage: 'zone', dir: z.dir, score: null, item: z, checks: [] } : { stage: 'none', dir: null, score: null, item: null, checks: [] };
  }

  // ------------------------------------------------------------------ "Auto stop": the running bot stops on its own
  /** "9:30" or "21.05" as "09:30" and "21:05"; anything else is no time. */
  function clockText(v) {
    const m = /^\s*([01]?\d|2[0-3])\s*[:.]\s*([0-5]\d)\s*$/.exec(String(v === null || v === undefined ? '' : v));
    return m ? `${m[1].padStart(2, '0')}:${m[2]}` : '';
  }
  /** The first time after `since` that this computer's clock shows `hhmm`. */
  function clockAfter(hhmm, since) {
    const [h, m] = hhmm.split(':').map(Number), d = new Date(since * 1000);
    d.setHours(h, m, 0, 0);
    if (d.getTime() / 1000 <= since) d.setDate(d.getDate() + 1);
    return d.getTime() / 1000;
  }
  const many = (n, one, more) => `${n} ${n === 1 ? one : more || one + 's'}`;
  const minutesText = (m) => (m % 60 === 0 ? many(m / 60, 'hour') : many(m, 'minute'));
  const STOP_COUNTS = [                                         // the setting, the figure of the run it is held against, in words
    ['stopWins', 'wins', 'wins', (n) => many(n, 'win')], ['stopLosses', 'losses', 'losses', (n) => many(n, 'loss', 'losses')], ['stopWinRow', 'winRow', 'wins in a row', (n) => many(n, 'win') + ' in a row'],
    ['stopLossRow', 'lossRow', 'losses in a row', (n) => many(n, 'loss', 'losses') + ' in a row'], ['stopTrades', 'trades', 'trades', (n) => many(n, 'trade')],
  ];
  /** What a run has come to: the bot's own trades of that account, placed since Start and finished. */
  function runStats(trades, account, since) {
    const done = (trades || []).filter((t) => t.account === account && !t.test && t.ts >= since && ['win', 'loss', 'draw', 'unknown'].includes(t.status)).sort((a, b) => a.ts - b.ts);
    const row = (status) => { let n = 0; for (let i = done.length - 1; i >= 0 && done[i].status === status; i--) n++; return n; };
    return { trades: done.length, wins: done.filter((t) => t.status === 'win').length, losses: done.filter((t) => t.status === 'loss').length, winRow: row('win'), lossRow: row('loss'),
      net: Math.round(done.reduce((s, t) => s + (t.net || 0), 0) * 100) / 100 };
  }
  /** When a run that started at `since` ends by the clock: the sooner of "run for" and "stop at". Null when neither is set. */
  function stopDeadline(a, since) {
    const list = [];
    if (a.stopMinutes) list.push({ at: since + a.stopMinutes * 60, why: `${minutesText(a.stopMinutes)} ${a.stopMinutes === 1 || a.stopMinutes === 60 ? 'is' : 'are'} up.` });
    if (a.stopAt) list.push({ at: clockAfter(a.stopAt, since), why: `It is ${a.stopAt}, your stop time.` });
    return list.sort((x, y) => x.at - y.at)[0] || null;
  }
  /** Why the run is to stop now, or null. `recovering`: a lost stake is still being won back, which "finish a recovery run first" holds the time and trade limits for. */
  function autoStop(a, run, trades, now, { balance = null, recovering = false } = {}) {
    const st = runStats(trades, run.account, run.since);
    for (const [key, of, , words] of STOP_COUNTS) if (key !== 'stopTrades' && a[key] && st[of] >= a[key]) return `${words(a[key])} reached.`;
    if (a.stopProfit && st.net >= a.stopProfit) return `This run's profit reached +${money(st.net)}.`;
    if (a.stopLoss && -st.net >= a.stopLoss) return `This run's loss reached ${money(-st.net)}.`;
    if (typeof balance === 'number' && !(trades || []).some((t) => t.account === run.account && t.status === 'open')) {      // (an open stake is out of the balance: not counted then)
      if (a.stopBalanceHigh && balance >= a.stopBalanceHigh) return `The balance reached ${money(balance)}.`;
      if (a.stopBalanceLow && balance <= a.stopBalanceLow) return `The balance fell to ${money(balance)}.`;
    }
    if (a.stopFinish && recovering) return null;
    if (a.stopTrades && st.trades >= a.stopTrades) return `${many(a.stopTrades, 'trade')} done.`;
    const end = stopDeadline(a, run.since);
    return end && now >= end.at ? end.why : null;
  }
  /** The rules that are set, in a few words each. */
  const stopRules = (a) => [a.stopMinutes && minutesText(a.stopMinutes), a.stopAt && `at ${a.stopAt}`, ...STOP_COUNTS.filter(([key]) => a[key]).map(([key, , , words]) => words(a[key])),
    a.stopProfit && `profit ${money(a.stopProfit)}`, a.stopLoss && `loss ${money(a.stopLoss)}`, a.stopBalanceHigh && `balance up to ${money(a.stopBalanceHigh)}`, a.stopBalanceLow && `balance down to ${money(a.stopBalanceLow)}`].filter(Boolean);
  /** How far the run is along each counted rule. */
  const stopProgress = (a, st) => [...STOP_COUNTS.filter(([key]) => a[key]).map(([key, of, name]) => `${name} ${st[of]}/${a[key]}`),
    ...(a.stopProfit || a.stopLoss ? [`result ${st.net > 0 ? '+' : ''}${money(st.net)}`] : [])];

  /** Why the bot will place no trade for now, whatever the chart does: one of the day's limits is used up. Null when none is. */
  function pauseReason(a, today, balance) {
    const t = today || {};
    if (a.testing) return null;
    if (a.maxLosses && t.losingStreak >= a.maxLosses) return `${t.losingStreak} losses in a row, and "Pause after losses" is ${a.maxLosses}. No trades for the rest of today. Set it to 0 (Settings) to remove the pause.`;
    if (a.dailyLoss && -t.net >= a.dailyLoss) return `Today's loss ${money(-t.net)} reached your "Daily loss limit" of ${money(a.dailyLoss)}.`;
    const target = targetOf(a, t, balance);
    if (target && t.net >= target) return `Today's profit ${money(t.net)} reached your "Daily profit target" of ${targetText(a, target)}.`;
    if (a.maxTrades && t.trades >= a.maxTrades) return `Today's ${a.maxTrades} trades are used ("Max trades a day").`;
    return null;
  }

  const api = { exportSettings, readSettings, shareSummary, SHARE_ALERT_KEYS, NO_STOP, clockText, runStats, stopDeadline, autoStop, stopRules, stopProgress, restUntil, trendBroke, lateWindow, lateLimit, missedOpen, atOpen, lostOn, wonOn, leavesOnWin, rankPairs, PAIR_SORTS, KOKORO_VOICES, kokoroVoice, TARGET_KINDS, dayStart, targetOf, rankVoices, pickVoice, pauseReason, expiryPlan, setupState, wickShape, wickRead, timesText, setupStarted, switchCandidates, pairRead, ENOUGH, unbroken, noLimit, leavesPair, RECOVERY, FIB, ladderState, recoveryStake, ladderPlan, recoveryName, DEFAULT_ACCOUNT, DEFAULT_GLOBAL, PROOF, MODES, STAKE_KINDS, normalizeAccount, normalizeConfig, breakEven, wilson, recordOf, proofOf, explain, dayKey, todayStats, decide, settle, parseOrders, pct, money, norm, reportDelta, decisionKey, strategyKey, speech };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.TZB_CORE = api;
})(typeof window !== 'undefined' ? window : globalThis);
