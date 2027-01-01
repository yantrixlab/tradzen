// Offline tests for core.js (the bot's decision logic). Run: node test_core.js
const assert = require('assert');
const C = require('./core.js');

const NOW = 1_800_000_000;
const sig = (o = {}) => ({
  kind: 'signal', id: 1, symbol: 'EURUSD_otc', name: 'EUR/USD (OTC)', market: 'OTC', tf: 60, direction: 'CALL', tier: 'A', strength: 0.7, score: 0.6, agree: 3,
  target_t: NOW - 2, expire_t: NOW + 58, payout: 85, breakeven: 1 / 1.85, strategy: 'Zone reversal', strategy_id: 7, bot: true,
  factors: [{ name: 'Demand zone', vote: 1, note: 'price touched a fresh demand zone' }, { name: 'RSI', vote: 0.8, note: 'RSI 27, oversold' }, { name: 'Trend', vote: -0.5, note: 'down-trend on 5 min' }],
  tier_stats: { n: 400, wins: 240, losses: 160, acc: 0.6, lo: 0.552, hi: 0.646 }, pair_stats: { n: 40, wins: 24, losses: 16, acc: 0.6, lo: 0.45, hi: 0.73 }, ...o,
});
const cfgOf = (kind, over = {}, global = {}) => C.normalizeConfig({ enabled: true, account: kind, [kind]: { strategies: ['7'], ...over }, ...global });
const run = (o = {}) => C.decide({
  ev: sig(), cfg: cfgOf('demo'), page: { account: 'demo', payout: 85, balance: 1000 }, now: NOW, seen: new Set(), today: C.todayStats([], 'demo', NOW, 0),
  armedUntil: null, guard: null, advice: null, killed: null, ...o,
});

// ---- the happy path and its explanation
let d = run();
assert.strictEqual(d.action, 'trade'); assert.strictEqual(d.side, 'CALL'); assert.strictEqual(d.stake, 1);
assert.strictEqual(d.expirySec, 58, 'expiry follows the candle the signal measured, not a fixed number');
const ex = d.explain;
assert(/Bullish bias/.test(ex.headline) && /ABOVE/.test(ex.headline));
assert(ex.because.length === 2 && ex.against.length === 1 && ex.against[0].name === 'Trend', 'factors split into for / against the side');
assert(/Demand zone - price touched/.test(ex.text) && /1 against \(Trend\)/.test(ex.text));
assert(/not a forecast/.test(ex.text) && /54\.1%/.test(ex.text), 'every explanation states the break-even and that a bias is not a forecast');
assert.strictEqual(ex.proof.level, 'proven');
assert(/PUT/.test(C.explain(sig({ direction: 'PUT', factors: [{ name: 'RSI', vote: -1, note: 'overbought' }] }), 85).headline) && /Bearish/.test(C.explain(sig({ direction: 'PUT' }), 85).bias));

// ---- proof levels
const be = C.breakEven(85);
assert.strictEqual(C.proofOf(C.recordOf({ n: 400, acc: 0.6, lo: 0.552, hi: 0.646 }), be).level, 'proven');
assert.strictEqual(C.proofOf(C.recordOf({ n: 100, acc: 0.56, lo: 0.46, hi: 0.65 }), be).level, 'breakeven');
assert.strictEqual(C.proofOf(C.recordOf({ n: 100, acc: 0.50, lo: 0.40, hi: 0.60 }), be).level, 'below');
assert.strictEqual(C.proofOf(C.recordOf({ n: 3000, acc: 0.50, lo: 0.48, hi: 0.52 }), be).level, 'losing');
assert.strictEqual(C.proofOf(C.recordOf(null), be).level, 'none');
const r = C.recordOf({ n: 100, wins: 55 }); assert(r.lo > 0.44 && r.lo < 0.46 && r.hi > 0.64 && r.hi < 0.65, 'range recomputed when the server sends none');
assert.strictEqual(C.recordOf({ n: 10, acc: 60, lo: 30, hi: 90 }).acc, 0.6, 'percent values are read as fractions');

// ---- the proof gate: demo may be off, live is strict by default
const weak = sig({ tier_stats: { n: 100, wins: 56, losses: 44, acc: 0.56, lo: 0.46, hi: 0.65 } });
assert.strictEqual(run({ ev: weak }).action, 'trade', 'demo defaults to proof off: it is for testing the mechanics');
assert.strictEqual(run({ ev: weak, cfg: cfgOf('demo', { proof: 'proven' }) }).code, 'proof');
assert.strictEqual(run({ ev: weak, cfg: cfgOf('demo', { proof: 'breakeven' }) }).action, 'trade');
assert.strictEqual(run({ ev: sig({ tier_stats: { n: 100, wins: 50, losses: 50, acc: 0.5, lo: 0.4, hi: 0.6 } }), cfg: cfgOf('demo', { proof: 'breakeven' }) }).code, 'proof');
assert.strictEqual(run({ ev: sig({ tier_stats: { n: 20, wins: 18, losses: 2, acc: 0.9, lo: 0.7, hi: 0.97 } }), cfg: cfgOf('demo', { proof: 'proven', minSample: 100 }) }).code, 'proof-sample', 'a great record over few trades is not enough');
assert.strictEqual(run({ ev: weak, cfg: cfgOf('live'), page: { account: 'live', payout: 85, balance: 1000 }, armedUntil: NOW + 600 }).code, 'proof', 'live defaults to proven only');

// ---- account safety
assert.strictEqual(run({ page: { account: null, payout: 85, balance: 1000 } }).code, 'account-unknown');
assert.strictEqual(run({ page: { account: 'live', payout: 85, balance: 1000 } }).code, 'account-mismatch', 'bot set to demo, page on live: never trade');
assert.strictEqual(run({ cfg: cfgOf('live'), page: { account: 'demo', payout: 85, balance: 1000 } }).code, 'account-mismatch');
const liveOk = { cfg: cfgOf('live', { proof: 'off' }), page: { account: 'live', payout: 85, balance: 1000 } };
assert.strictEqual(run({ ...liveOk }).code, 'not-armed', 'live is locked until armed');
assert.strictEqual(run({ ...liveOk, armedUntil: NOW - 1 }).code, 'not-armed', 'an arm that ran out locks again');
assert.strictEqual(run({ ...liveOk, armedUntil: NOW + 60 }).action, 'trade');
assert.strictEqual(run({ ...liveOk, armedUntil: NOW + 60, killed: 'manual' }).code, 'killed');
assert.strictEqual(run({ cfg: C.normalizeConfig({ enabled: false }) }).code, 'stopped');
// trades paused: a signal that would be traded is held back; one that would be skipped anyway still says why
assert.strictEqual(run().action, 'trade'); assert.strictEqual(run({ cfg: cfgOf('demo', {}, { tradesPaused: true }) }).code, 'trades-paused');
assert.strictEqual(run({ cfg: cfgOf('demo', { minPayout: 99 }, { tradesPaused: true }) }).code, 'payout');
assert.strictEqual(C.normalizeConfig(null).tradesPaused, false);

// ---- signal checks
assert.strictEqual(run({ seen: new Set(['1']) }).code, 'duplicate');
assert.strictEqual(run({ ev: sig({ target_t: NOW - 30 }) }).code, 'late');
assert.strictEqual(run({ ev: sig({ target_t: NOW - 30, expire_t: NOW + 30 }), cfg: cfgOf('demo', { maxLate: 60 }) }).action, 'trade');
assert.strictEqual(run({ ev: sig({ expire_t: NOW + 3 }) }).code, 'expired');
assert.strictEqual(run({ ev: sig({ target_t: NOW + 30, expire_t: NOW + 90 }) }).code, 'early', 'never trade before the candle the signal is about');
assert.strictEqual(run({ ev: sig({ direction: 'SKIP' }) }).code, 'no-side');
assert.strictEqual(run({ ev: sig({ kind: 'result' }) }).code, 'not-signal');
assert.strictEqual(run({ ev: sig({ tier: 'B' }), cfg: cfgOf('demo', { tiers: 'A' }) }).code, 'tier');
assert.strictEqual(run({ cfg: cfgOf('demo', { otc: false }) }).code, 'market');
assert.strictEqual(run({ ev: sig({ market: 'LIVE' }), cfg: cfgOf('demo', { live: false }) }).code, 'market');
assert.strictEqual(run({ cfg: cfgOf('demo', { block: 'eurusd' }) }).code, 'blocked');
assert.strictEqual(run({ cfg: cfgOf('demo', { allow: 'GBP/JPY, usd/inr' }) }).code, 'not-allowed');
assert.strictEqual(run({ cfg: cfgOf('demo', { allow: 'EUR/USD' }) }).action, 'trade');
assert.strictEqual(run({ page: { account: 'demo', payout: 60, balance: 1000 } }).code, 'payout', 'the page payout, not the old one in the signal, decides');
assert.strictEqual(run({ page: { account: 'demo', payout: 0, balance: 1000 }, ev: sig({ payout: null }) }).code, 'no-payout');

// ---- day limits
const T = (status, net, ts = NOW - 100, account = 'demo') => ({ id: Math.random(), ts, account, status, net, amount: 1 });
const today = (rows) => C.todayStats(rows, 'demo', NOW, 0);
assert.strictEqual(run({ today: today([T('open', null)]) }).code, 'busy');
assert.strictEqual(run({ today: today([T('loss', -1), T('loss', -1)]), cfg: cfgOf('demo', { maxLosses: 2 }) }).code, 'max-losses');
assert.strictEqual(run({ today: today([T('loss', -1), T('win', 0.85), T('loss', -1)]), cfg: cfgOf('demo', { maxLosses: 2 }) }).action, 'trade', 'a win resets the losing streak');
assert.strictEqual(run({ today: today([T('win', 5), T('win', 5)]), cfg: cfgOf('demo', { maxTrades: 2 }) }).code, 'max-trades');
assert.strictEqual(run({ today: today([T('loss', -3), T('win', 1), T('loss', -2)]), cfg: cfgOf('demo', { dailyLoss: 4 }) }).code, 'daily-loss');
assert.strictEqual(run({ today: today([T('win', 10)]), cfg: cfgOf('demo', { dailyTarget: 10 }) }).code, 'daily-target');
assert.strictEqual(run({ today: today([T('win', 1, NOW - 20)]), cfg: cfgOf('demo', { cooldown: 60 }) }).code, 'cooldown');
assert.strictEqual(run({ today: today([T('win', 1, NOW - 90)]), cfg: cfgOf('demo', { cooldown: 60 }) }).action, 'trade');
const t2 = C.todayStats([T('win', 1), T('loss', -1, NOW - 100, 'live'), T('win', 1, NOW - 3 * 86400)], 'demo', NOW, 0);
assert.strictEqual(t2.trades, 1, 'only today and only this account counts');
assert.strictEqual(C.dayKey(NOW, 0), new Date(NOW * 1000).toISOString().slice(0, 10));
assert.notStrictEqual(C.dayKey(1_799_971_200 + 20 * 3600, 0), C.dayKey(1_799_971_200 + 20 * 3600, 330), 'India (UTC+5:30) is already on the next day at 20:00 UTC');

// ---- guard and money management
assert.strictEqual(run({ guard: { state: 'stop', headline: 'Daily loss limit reached' } }).code, 'guard');
assert.strictEqual(run({ guard: { state: 'ok' } }).action, 'trade');
assert.strictEqual(run({ guard: { state: 'target' }, cfg: cfgOf('demo', { followGuard: false }) }).action, 'trade', 'the guard can be set aside');

// ---- stake
assert.strictEqual(run({ cfg: cfgOf('demo', { stake: 50, maxStake: 10 }) }).stake, 50, 'a fixed stake above the cap raises the cap with it (cap follows the stake)');
assert.strictEqual(run({ cfg: cfgOf('demo', { stakeKind: 'percent', stakePct: 5, maxStake: 100, maxStakePct: 100 }) }).stake, 50);
assert.strictEqual(run({ cfg: cfgOf('demo', { stakeKind: 'percent', stakePct: 5, maxStake: 30 }) }).stake, 30, 'the amount cap wins over the percentage');
assert.strictEqual(run({ cfg: cfgOf('demo', { stakeKind: 'percent', stakePct: 50, maxStake: 1000, maxStakePct: 2 }) }).stake, 20, 'the percent-of-balance cap wins too');
assert.strictEqual(run({ cfg: cfgOf('demo', { stakeKind: 'percent', stakePct: 5 }), page: { account: 'demo', payout: 85, balance: null } }).code, 'no-balance');
assert.strictEqual(run({ cfg: cfgOf('demo', { stakeKind: 'percent', stakePct: 0.01, maxStake: 5 }), page: { account: 'demo', payout: 85, balance: 100 } }).code, 'stake-small');
assert.strictEqual(run({ cfg: cfgOf('demo', { stakeKind: 'advice' }), advice: { stake: 7.5, status: 'go' } }).stake, 7, 'Quotex takes whole numbers only: a stake is rounded down');
assert.strictEqual(run({ cfg: cfgOf('demo', { stakeKind: 'advice' }), advice: { stake: 0, status: 'stop', headline: 'Target reached' } }).code, 'advice-stop');
assert.strictEqual(run({ cfg: cfgOf('demo', { stakeKind: 'advice' }), advice: null }).code, 'no-advice');
assert.strictEqual(run({ cfg: cfgOf('demo', { stake: 5000, maxStake: 5000, maxStakePct: 100 }), page: { account: 'demo', payout: 85, balance: 100 } }).stake, 100, 'balance-based cap');
assert.strictEqual(run({ cfg: cfgOf('demo', { expiry: 'fixed', expirySec: 15 }) }).expirySec, 15);

// ---- settings can never be made unsafe by a bad stored value
const bad = C.normalizeConfig({ enabled: 'yes', account: 'bank', demo: { stake: -5, maxStake: 'abc', proof: 'whatever', mode: 'turbo', maxLate: 9999, tiers: 'Z' }, live: { stake: 1e12 } });
assert.strictEqual(bad.enabled, false); assert.strictEqual(bad.account, 'demo');
assert.strictEqual(bad.demo.stake, 0.01); assert.strictEqual(bad.demo.maxStake, 10); assert.strictEqual(bad.demo.proof, 'off'); assert.strictEqual(bad.demo.mode, 'auto'); assert.strictEqual(bad.demo.maxLate, 60); assert.strictEqual(bad.demo.tiers, 'AB');
assert.strictEqual(bad.live.mode, 'confirm', 'live defaults to confirm-each-trade'); assert.strictEqual(bad.live.proof, 'proven'); assert(bad.live.stake <= 100000);
assert.deepStrictEqual(C.normalizeConfig(null).live.dailyLoss, 5);
assert.deepStrictEqual(C.normalizeConfig(C.normalizeConfig({ account: 'live' })), C.normalizeConfig({ account: 'live' }), 'normalizing twice changes nothing');

// ---- reading the broker's order messages
assert.deepStrictEqual(C.settle(10, 18.5, null, null), { net: 8.5, status: 'win' }, 'whole return');
assert.deepStrictEqual(C.settle(10, 8.5, null, null), { net: 8.5, status: 'win' }, 'net gain');
assert.deepStrictEqual(C.settle(10, 10, null, null), { net: 0, status: 'draw' });
assert.deepStrictEqual(C.settle(10, 0, 1.1, 1.0), { net: -10, status: 'loss' });
assert.deepStrictEqual(C.settle(10, 0, 1.1, 1.1), { net: 0, status: 'draw' });
assert.deepStrictEqual(C.settle(10, -10, null, null), { net: -10, status: 'loss' });
assert.deepStrictEqual(C.settle(null, 5, null, null), { net: null, status: 'open' });
let o = C.parseOrders('s_orders/open', { id: 77, asset: 'EURUSD_otc', amount: 5, command: 0, isDemo: 1, openTimestamp: NOW });
assert.strictEqual(o.length, 1); assert.deepStrictEqual([o[0].id, o[0].side, o[0].demo, o[0].closed, o[0].status], ['77', 'CALL', true, false, 'open']);
o = C.parseOrders('orders/closed/list', [{ id: 5, asset: 'A', amount: 2, profit: 3.7, isDemo: 0, command: 1 }]);
assert.deepStrictEqual([o[0].closed, o[0].status, o[0].net, o[0].demo, o[0].side], [true, 'win', 1.7, false, 'PUT']);
o = C.parseOrders('s_orders/close', { deals: [{ id: 9, amount: 1, profit: 0, openPrice: 1, closePrice: 2 }, { id: 10, amount: 1, profit: 1.85 }] });
assert.deepStrictEqual(o.map((x) => x.status), ['loss', 'win']);
assert.deepStrictEqual(C.parseOrders('balance/update', { liveBalance: 5 }), []);

// ---- the report to the Bot page: only what changed is sent, and only what the server accepted counts as sent
{
  const sent = { trades: {}, decisions: new Set() };
  const led = [{ sig: 1, id: 'p1', ts: 10, status: 'open', net: null, confirmed: false }, { sig: 2, id: 'p2', ts: 20, status: 'win', net: 8.5, confirmed: true }];
  const decs = [{ sig: 1, ts: 10.4, code: 'trade' }, { sig: 3, ts: 30.9, code: 'payout' }];
  let r = C.reportDelta(led, decs, sent);
  assert.deepStrictEqual(r.trades.map((t) => t.sig), [2, 1], 'newest first'); assert.strictEqual(r.decisions.length, 2);
  assert.strictEqual(C.reportDelta(led, decs, sent).trades.length, 2, 'not committed (the server said no): everything is offered again');
  r.commit();
  r = C.reportDelta(led, decs, sent);
  assert.strictEqual(r.trades.length, 0); assert.strictEqual(r.decisions.length, 0, 'nothing new, nothing sent');
  led[0].status = 'loss'; led[0].net = -1; led[0].confirmed = true; led[0].id = '123';
  r = C.reportDelta(led, decs, sent);
  assert.deepStrictEqual(r.trades.map((t) => t.sig), [1], 'a settled trade is sent again, the unchanged one is not');
  r.commit();
  decs.splice(0, 1); C.reportDelta(led, decs, sent).commit();
  assert.strictEqual(sent.decisions.size, 1, 'the memory of sent decisions follows the capped list');
  const many = Array.from({ length: 500 }, (_, i) => ({ sig: i, ts: i, status: 'win', net: 1 }));
  assert.strictEqual(C.reportDelta(many, [], { trades: {}, decisions: new Set() }).trades.length, 300, 'a batch is capped');
}

// ---- choosing strategies: only what is ticked AND made available to the bot by its owner is traded
{
  const withStrat = (list) => cfgOf('demo', { strategies: list });
  assert.deepStrictEqual(C.normalizeAccount({ strategies: [3, '4', ' ', null, '4'] }, 'demo').strategies, ['3'], 'ids are cleaned, and only one strategy is followed at a time');
  { // "Auto stop"
    const off = C.normalizeAccount(null, 'demo'), set = (o) => C.normalizeAccount(o, 'demo');
    assert.deepStrictEqual(C.stopRules(off), []); assert.strictEqual(off.stopMinutes, 0);
    assert.strictEqual(set({ stopAt: '9.05' }).stopAt, '09:05'); assert.strictEqual(set({ stopAt: '25:00' }).stopAt, '');
    assert.deepStrictEqual(C.stopRules(set({ stopMinutes: '60', stopWins: 1, stopLossRow: '2' })), ['1 hour', '1 win', '2 losses in a row']);
    const run = { since: 1000, account: 'demo' }, t = (ts, status, net = 0) => ({ account: 'demo', ts, status, net });
    const led = [t(900, 'loss', -9), t(1001, 'loss', -10), t(1002, 'win', 8), t(1003, 'loss', -10), t(1004, 'loss', -10), { ...t(1005, 'win', 5), account: 'live' }];
    assert.deepStrictEqual(C.runStats(led, 'demo', 1000), { trades: 4, wins: 1, losses: 3, winRow: 0, lossRow: 2, net: -22 }, 'what ran before Start is not counted');
    const why = (o, more, now = 1100) => C.autoStop(set(o), run, led, now, more);
    assert.strictEqual(why({}), null);
    assert.strictEqual(why({ stopWins: 1 }), '1 win reached.'); assert.strictEqual(why({ stopWins: 2 }), null);
    assert.strictEqual(why({ stopLosses: 3 }), '3 losses reached.'); assert.strictEqual(why({ stopLosses: 4 }), null);
    assert.strictEqual(why({ stopLossRow: 2 }), '2 losses in a row reached.'); assert.strictEqual(why({ stopWinRow: 1 }), null);
    assert.strictEqual(why({ stopTrades: 4 }), '4 trades done.'); assert.strictEqual(why({ stopLoss: 22 }), "This run's loss reached 22.00."); assert.strictEqual(why({ stopProfit: 1 }), null);
    assert.strictEqual(why({ stopBalanceHigh: 500 }, { balance: 500 }), 'The balance reached 500.00.'); assert.strictEqual(why({ stopBalanceLow: 100 }, { balance: 90 }), 'The balance fell to 90.00.'); assert.strictEqual(why({ stopBalanceLow: 100 }), null, 'no balance known');
    assert.strictEqual(why({ stopMinutes: 15 }, {}, 1000 + 899), null); assert.strictEqual(why({ stopMinutes: 15 }, {}, 1000 + 900), '15 minutes are up.');
    assert.strictEqual(why({ stopMinutes: 15, stopFinish: true }, { recovering: true }, 5000), null, 'a recovery run is finished first'); assert.strictEqual(why({ stopLosses: 1, stopFinish: true }, { recovering: true }), '1 loss reached.', 'a loss limit never waits');
    const end = C.stopDeadline(set({ stopAt: '10:30' }), run.since), d = new Date(end.at * 1000);
    assert(d.getHours() === 10 && d.getMinutes() === 30 && end.at > run.since && end.at - run.since <= 86400);
    assert.strictEqual(why({ stopAt: '10:30' }, {}, end.at), 'It is 10:30, your stop time.');
  }
  assert.deepStrictEqual(C.normalizeAccount({ strategies: 'zone' }, 'demo').strategies, [], 'a wrong type falls back to none ticked');
  assert.deepStrictEqual(C.normalizeAccount(C.normalizeAccount({ strategies: ['9'] }, 'live'), 'live').strategies, ['9'], 'normalizing twice changes nothing');
  assert.strictEqual(C.strategyKey({ strategy_id: 7, strategy: 'Zone' }), '7'); assert.strictEqual(C.strategyKey({ strategy: 'Zone X' }), 'zonex');
  assert.deepStrictEqual(C.normalizeConfig(null).demo.strategies, []); assert.deepStrictEqual(C.normalizeConfig(null).live.strategies, [], 'a fresh install trades nothing until a strategy is ticked');
  let r = run({ ev: sig(), cfg: withStrat([]) });
  assert.strictEqual(r.code, 'no-strategy', 'nothing ticked = nothing traded'); assert(/Pick the one/.test(r.why));
  r = run({ ev: sig({ mode: 'paper' }), cfg: cfgOf('live', {}, {}), page: { account: 'live', payout: 85, balance: 1000 }, armedUntil: NOW + 600 }); assert.strictEqual(r.code, 'paper-live', 'a paper strategy never trades real money'); assert(/paper strategy/.test(r.why));
  assert.strictEqual(run({ ev: sig({ mode: 'paper' }) }).action, 'trade', 'but it may trade the demo account');
  r = run({ ev: sig({ muted: true }), cfg: cfgOf('live', {}, {}), page: { account: 'live', payout: 85, balance: 1000 }, armedUntil: NOW + 600 }); assert.strictEqual(r.code, 'muted-live'); assert.strictEqual(run({ ev: sig({ muted: true }) }).action, 'trade');
  assert.strictEqual(run({ ev: sig(), cfg: withStrat(['7', '8']) }).action, 'trade');
  r = run({ ev: sig({ strategy_id: 9, strategy: 'Scalper' }), cfg: withStrat(['7']) });
  assert.strictEqual(r.code, 'strategy'); assert(/Scalper/.test(r.why), r.why);
  r = run({ ev: sig({ bot: false }), cfg: withStrat(['7']) });
  assert.strictEqual(r.code, 'strategy-not-bot', 'ticked, but the owner has not made it available to the bot'); assert(/Bot switch/.test(r.why));
  assert.strictEqual(run({ ev: sig({ bot: undefined }), cfg: withStrat(['7']) }).code, 'strategy-not-bot', 'an older server that does not say is treated as not available');
  assert.strictEqual(run({ ev: sig({ strategy_id: undefined }), cfg: withStrat(['zonereversal']) }).action, 'trade', 'a signal without an id is matched by name');
}

// ---- the timeframe follows the trader's own chart
{
  const onChart = (tf, over = {}) => run({ ev: sig({ tf: 60 }), chart: tf === null ? null : { tf, age: 5 }, ...over });
  assert.strictEqual(onChart(60).action, 'trade', 'a 1 minute signal on a 1 minute chart trades');
  let r = onChart(300); assert.strictEqual(r.code, 'timeframe'); assert(/1 minute chart.*5 minute/.test(r.why), r.why);
  assert.strictEqual(onChart(15).code, 'timeframe', 'a 15 second chart has 15 second signals of its own: a 1 minute signal is not for it');
  assert.strictEqual(run({ ev: sig({ tf: 15 }), chart: { tf: 15, age: 5 } }).action, 'trade', 'a 15 second signal on a 15 second chart trades');
  assert.strictEqual(run({ ev: sig({ tf: 30 }), cfg: cfgOf('demo', { expiry: 'fixed', expirySec: 60 }), chart: { tf: 30, age: 5 } }).expirySec, 30, 'and a 30 second chart makes the trade 30 seconds');
  assert.strictEqual(onChart(10).action, 'trade', 'a chart on a period with no signals of its own filters nothing');
  assert.strictEqual(run({ ev: sig({ tf: 300 }), cfg: cfgOf('demo', { expiry: 'fixed', expirySec: 45 }), chart: { tf: 10, age: 5 } }).expirySec, 45, 'and does not set the expiry either');
  assert.strictEqual(onChart(null).action, 'trade', 'the chart timeframe is unknown: nothing to compare with, so no filter');
  assert.strictEqual(run({ ev: sig({ tf: 60 }), cfg: cfgOf('demo', { followChart: false }), chart: { tf: 300, age: 5 } }).action, 'trade', 'switched off: any timeframe');
  const fixed = run({ ev: sig({ tf: 300 }), cfg: cfgOf('demo', { expiry: 'fixed', expirySec: 60 }), chart: { tf: 300, age: 5 } });
  assert.strictEqual(fixed.expirySec, 300, 'a fixed expiry follows the chart timeframe');
  assert.strictEqual(run({ ev: sig({ tf: 300 }), cfg: cfgOf('demo', { expiry: 'fixed', expirySec: 60, followChart: false }), chart: { tf: 300, age: 5 } }).expirySec, 60);
}

// ---- the profit target as a % of the balance the day started with
{
  const pctCfg = (more) => cfgOf('demo', { targetKind: 'percent', dailyTargetPct: 5, dailyTarget: 1, ...more });
  const won = today([{ ...T('win', 10), bal: 200 }]);
  assert.strictEqual(won.startBalance, 200);
  assert.strictEqual(C.targetOf(pctCfg().demo, won, 210), 10, '5% of the 200 the day began with, not of the balance now');
  assert.strictEqual(run({ today: won, cfg: pctCfg() }).code, 'daily-target', 'reached');
  assert.strictEqual(run({ today: today([{ ...T('win', 9), bal: 200 }]), cfg: pctCfg() }).action, 'trade', 'not yet (the fixed amount 1 is not used)');
  assert.strictEqual(C.dayStart(today([T('win', 10)]), 210), 200, 'without a kept balance it is worked back from the balance now');
  assert.strictEqual(C.dayStart(today([]), 500), 500);
  assert.strictEqual(C.targetOf(pctCfg().demo, today([]), null), null, 'no balance known');
  assert.strictEqual(C.targetOf(pctCfg({ dailyTargetPct: 0 }).demo, won, 210), 0, '0 = off');
  assert(/target.*10\.00 \(5% of/.test(C.pauseReason(pctCfg().demo, won, 210)));
  assert.strictEqual(C.pauseReason(pctCfg({ testing: true }).demo, won, 210), null, 'not while "keep trading past limits" is on');
  assert.strictEqual(C.normalizeConfig(null).demo.targetKind, 'amount');
}

// ---- the short voice, and which voice is used
{
  assert.strictEqual(C.normalizeConfig(null).voiceLength, 'short');
  assert.strictEqual(C.speech('trade', { side: 'PUT', name: 'EUR/USD (OTC)', stake: 50, sec: 60, step: 2 }, 'short'), 'Put, EUR USD. Stake 50, 1 minute. Step 2.');
  assert.strictEqual(C.speech('result', { status: 'loss', net: -50, today: -9.5 }, 'short'), 'Loss, minus 50. Today minus 9.5.');
  assert.strictEqual(C.speech('skip', { name: 'USD/NGN (OTC)', why: 'long words', code: 'payout' }, 'short'), 'Skipped USD NGN, low payout.');
  assert.strictEqual(C.speech('stop', { why: '3 failed attempts in a row (x). The page may have changed.' }, 'short'), 'Bot stopped. 3 failed attempts in a row (x).');
  const V = (name, lang, localService = true) => ({ name, lang, localService });
  const david = V('Microsoft David - English (United States)', 'en-US'), google = V('Google UK English Female', 'en-GB', false), natural = V('Microsoft Aria Online (Natural) - English (United States)', 'en-US', false), hindi = V('Google Hindi', 'hi-IN', false);
  assert.strictEqual(C.pickVoice([david, google, hindi], ''), google);
  assert.strictEqual(C.pickVoice([david, google, natural], ''), natural);
  assert.strictEqual(C.pickVoice([david, google], david.name), david, 'the chosen voice wins');
  assert.strictEqual(C.pickVoice([david], 'gone'), david);
  assert.strictEqual(C.pickVoice([hindi], ''), null);
}

// ---- the Kokoro voice
{
  assert.strictEqual(C.kokoroVoice('kokoro:af_heart'), 'af_heart');
  assert.strictEqual(C.kokoroVoice('kokoro:nobody'), null);
  assert.strictEqual(C.kokoroVoice('Google UK English Female'), null);
  assert.strictEqual(C.kokoroVoice(''), null);
  const V = { name: 'Google US English', lang: 'en-US', localService: false };
  assert.strictEqual(C.pickVoice([V], 'kokoro:af_heart'), V, 'the browser voice that stands in while Kokoro is not ready');
}

// ---- the voice in Hindi
{
  assert.strictEqual(C.normalizeConfig(null).voiceLang, 'en'); assert.strictEqual(C.normalizeConfig({ voiceLang: 'hi' }).voiceLang, 'hi'); assert.strictEqual(C.normalizeConfig({ voiceLang: 'xx' }).voiceLang, 'en');
  assert.strictEqual(C.speech('trade', { side: 'PUT', name: 'EUR/USD (OTC)', stake: 50, sec: 60, step: 2 }, 'short', 'hi'), 'पुट, नीचे। EUR USD। रकम 50, 1 मिनट। रिकवरी स्टेप 2।');
  assert.strictEqual(C.speech('result', { status: 'win', net: 41, today: -9 }, 'short', 'hi'), 'जीत, 41 का मुनाफा। आज कुल 9 का नुकसान।');
  assert.strictEqual(C.speech('skip', { name: 'USD/NGN (OTC)', code: 'payout' }, 'short', 'hi'), 'USD NGN छोड़ दिया, पेआउट कम है।');
  assert(/किल स्विच/.test(C.speech('stop', { why: 'You pressed the kill switch.' }, 'short', 'hi')));
  const d = run(), full = C.speech('trade', { side: d.side, name: 'EUR/USD', strategy: 'Zones', explain: d.explain, stake: 1, sec: 60 }, 'full', 'hi');
  assert(/कॉल, ऊपर का ट्रेड/.test(full) && /तेज़ी का संकेत/.test(full) && /Zones/.test(full) && /गारंटी नहीं/.test(full) && /रकम 1, 1 मिनट।$/.test(full), full);
  const V = (name, lang) => ({ name, lang, localService: false }), all = [V('Google US English', 'en-US'), V('Google हिन्दी', 'hi-IN')];
  assert.strictEqual(C.pickVoice(all, '', 'hi'), all[1]); assert.strictEqual(C.pickVoice(all, 'Google US English', 'hi'), all[1], 'an English voice never reads Hindi');
  assert.strictEqual(C.pickVoice(all, ''), all[0]); assert.strictEqual(C.pickVoice([all[0]], '', 'hi'), null);
}

// ---- what the voice says
{
  assert.strictEqual(C.normalizeConfig(null).voice, 'trades', 'on by default'); assert.strictEqual(C.normalizeConfig({ voice: 'off' }).voice, 'off'); assert.strictEqual(C.normalizeConfig({ voice: 'loud' }).voice, 'trades');
  const d = run(); const t = C.speech('trade', { side: d.side, explain: d.explain, stake: d.stake, sec: d.expirySec });
  assert(/^Taking a CALL trade\. Bullish bias/.test(t) && !/[▲▼]/.test(t) && t.length <= 705, t);
  assert.strictEqual(C.speech('result', { status: 'win', net: 0.83, name: 'EUR/USD (OTC)' }), 'Win. Plus 0.83 on EUR/USD OTC.');
  assert.strictEqual(C.speech('result', { status: 'loss', net: -1, name: 'X' }), 'Loss. Minus 1.00 on X.');
  assert(/^Skipped X\. Too late/.test(C.speech('skip', { name: 'X', why: 'Too late: ' + 'x'.repeat(400) })) && C.speech('skip', { name: 'X', why: 'y '.repeat(300) }).length <= 245);
  assert.strictEqual(C.speech('stop', { why: 'Kill switch.' }), 'The bot stopped. Kill switch.'); assert.strictEqual(C.speech('nope', {}), '');
}

// ---- the payout of the page counts only for the pair that is open on the page
{
  const on = (pair, payout) => run({ ev: sig({ payout: 85 }), page: { account: 'demo', payout, balance: 1000, pair } });
  assert.strictEqual(on('Zone Pair (OTC)', 40).action, 'trade', "the page shows another pair's low payout: the signal pair's own payout (85) is used, and re-checked after the switch");
  const same = on('EUR/USD (OTC)', 40); assert.strictEqual(same.code, 'payout', 'the page is on the signal pair: its payout counts'); assert(/Payout 40%/.test(same.why), same.why);
  assert.strictEqual(on(undefined, 40).code, 'payout', 'no pair name given: the old behaviour');
}

// ---- recovery after a loss: off unless chosen, 1 to 3 steps
{
  const off = C.normalizeAccount(null, 'demo');
  assert.deepStrictEqual([off.recovery, off.mtgSteps, off.mtgWhen, off.mtgAim], ['off', 1, 'next', 'loss']);
  assert.strictEqual(C.normalizeAccount({ recovery: 'mtg', mtgSteps: '9' }, 'demo').mtgSteps, 3);
  assert.strictEqual(C.normalizeAccount({ recovery: 'anything' }, 'live').recovery, 'off');
  {                                                                // the trade that blocks is named: running, or over with no result yet
    const day = C.todayStats([{ account: 'demo', status: 'open', ts: 1000, expireAt: 1060, name: 'NZD/JPY (OTC)', stake: 1 }], 'demo', 1010);
    assert.strictEqual(day.openTrade.name, 'NZD/JPY (OTC)');
  }
  {                                                                // change pair on a loss: off unless ticked, after the first or the second lost trade of a run
    assert.deepStrictEqual([off.mtgSwitch, off.mtgSwitchAt], [false, 2]);
    assert.strictEqual(C.normalizeAccount({ mtgSwitchAt: '7' }, 'demo').mtgSwitchAt, 4);
    const second = C.normalizeAccount({ recovery: 'mtg', mtgSwitch: true }, 'demo'), first = C.normalizeAccount({ recovery: 'fib', mtgSwitch: true, mtgSwitchAt: '1' }, 'demo');
    assert.deepStrictEqual([0, 1, 2, 3].map((n) => C.leavesPair(second, n)), [false, false, true, true]);
    assert.deepStrictEqual([0, 1].map((n) => C.leavesPair(first, n)), [false, true]);
    assert.strictEqual(C.leavesPair(C.normalizeAccount({ mtgSwitch: true }, 'demo'), 3), false, 'no recovery, no switching');
    const third = C.normalizeAccount({ recovery: 'mtg', mtgSteps: 3, mtgSwitch: true, mtgSwitchAt: 3 }, 'demo'), short = C.normalizeAccount({ recovery: 'mtg', mtgSteps: 1, mtgSwitch: true, mtgSwitchAt: 4 }, 'demo');
    assert.deepStrictEqual([2, 3].map((n) => C.leavesPair(third, n)), [false, true]);
    assert.strictEqual(C.leavesPair(short, 2), true, 'never later than the last trade of the run');
    // "change pair on a win": wins in a row on one chart; a loss or another chart ends the row, a draw does not
    const row = (ts, symbol, status) => ({ account: 'demo', ts, symbol, status }), book = [row(1, 'A', 'loss'), row(2, 'A', 'win'), row(3, 'A', 'draw'), row(4, 'A', 'win')];
    assert.strictEqual(C.wonOn(book, 'demo', book[3]), 2);
    assert.strictEqual(C.wonOn([...book, row(5, 'B', 'win'), row(6, 'A', 'win')], 'demo', row(6, 'A', 'win')), 1, 'a trade elsewhere ends the row');
    const two = C.normalizeAccount({ winSwitch: true, winSwitchAt: 2 }, 'demo');
    assert.deepStrictEqual([1, 2].map((n) => C.leavesOnWin(two, n)), [false, true]);
    assert.strictEqual(C.leavesOnWin(C.normalizeAccount({}, 'demo'), 5), false, 'off by default');
    // late entry at the open price: half the candle, only once the price is back, and it ends with the candle
    const late = C.normalizeAccount({}, 'demo'), live = C.normalizeAccount({}, 'live');
    assert.deepStrictEqual([late.lateEntry, live.lateEntry], [true, false]);
    assert.deepStrictEqual([C.lateLimit(late, { tf: 60 }), C.lateLimit(late, { tf: 60, late: true }), C.lateLimit(late, { tf: 15, late: true }), C.lateLimit(live, { tf: 60, late: true })], [8, 29, 8, 6]);
    const missed = (a, ev, age) => C.missedOpen(a, { tf: 60, target_t: 1000, ...ev }, 1000 + age);
    assert.deepStrictEqual([missed(late, {}, 2), missed(late, {}, 4), missed(live, {}, 4), missed(late, { tf: 15 }, 4), missed(late, { mtg: true }, 4), missed(late, { early: true }, 4)], [false, true, false, false, false, false]);
    assert.deepStrictEqual([C.atOpen('CALL', { o: 10, c: 10 }), C.atOpen('CALL', { o: 10, c: 10.1 }), C.atOpen('PUT', { o: 10, c: 10.1 }), C.atOpen('PUT', { o: 10, c: 9.9 })], [true, false, true, false]);
    assert.deepStrictEqual(C.expiryPlan(late, { tf: 60, late: true, target_t: 600, expire_t: 660 }, 'timer', 60, 612), { clock: true, until: 660 });
  }
  const mtg = C.normalizeAccount({ recovery: 'mtg', mtgSteps: 3 }, 'demo');

  // MTG: every step's win gives back exactly what was lost, at 89% and at 77%
  for (const pay of [89, 77]) {
    const plan = C.ladderPlan(mtg, 100, pay);
    assert.strictEqual(plan.length, 4);
    for (const r of plan.slice(1)) assert(Number.isInteger(r.stake) && r.ifWin >= 0 && r.ifWin < pay / 100, `a win at step ${r.step} leaves ${r.ifWin} at ${pay}% on a stake of ${r.stake}`);
  }
  assert.deepStrictEqual(C.ladderPlan(mtg, 100, 89).map((r) => r.stake), [100, 113, 240, 509]);
  assert.strictEqual(C.ladderPlan(mtg, 100, 77)[1].stake, 130);
  const gain = C.ladderPlan({ ...mtg, mtgAim: 'profit' }, 100, 89);
  assert(gain.slice(1).every((r) => r.ifWin >= 89 && r.ifWin < 89.89), 'loss + the first stake\'s normal win');
  // Fibonacci: the sequence, which does not win everything back
  const fib = C.ladderPlan({ ...mtg, recovery: 'fib' }, 100, 89);
  assert.deepStrictEqual(fib.map((r) => r.stake), [100, 200, 300, 500]);
  assert(fib[1].ifWin > 0 && fib[3].ifWin < 0);
  assert.strictEqual(C.ladderPlan(off, 100, 89).length, 1);

  // where the run stands, from the bot's own trades
  const tr = (i, status, step, owed, stake, o = {}) => ({ account: 'demo', ts: NOW + i, status, step, owed, stake, base: 100, net: status === 'loss' ? -stake : status === 'win' ? stake * 0.89 : 0, ...o });
  const at = (trades, a = mtg, from) => C.ladderState(trades, 'demo', a, NOW + 100, from, 0);
  const l1 = tr(1, 'loss', 0, 0, 100), l2 = tr(2, 'loss', 1, 100, 113), l3 = tr(3, 'loss', 2, 213, 240), l4 = tr(4, 'loss', 3, 453, 509);
  assert.deepStrictEqual(at([l1]), { step: 1, owed: 100, base: 100 });
  assert.deepStrictEqual(at([l1, l2]), { step: 2, owed: 213, base: 100 });
  assert.strictEqual(at([l1, l2, l3]).step, 3);
  assert.strictEqual(at([l1, l2, l3, l4]).step, 0, 'the last step lost: the run is over');
  assert.strictEqual(at([l1, l2], C.normalizeAccount({ recovery: 'mtg', mtgSteps: 1 }, 'demo')).step, 0);
  assert.strictEqual(at([l1, tr(2, 'win', 1, 100, 113)]).step, 0);
  assert.deepStrictEqual(at([l1, tr(2, 'draw', 1, 100, 113)]), { step: 1, owed: 100, base: 100 }, 'a draw repeats the step');
  assert.strictEqual(at([l1, tr(2, 'unknown', 1, 100, 113)]).step, 0, 'an unknown result never raises the stake');
  assert.strictEqual(at([l1, tr(2, 'win', undefined, undefined, 15, { test: true })]).step, 1, 'button tests are not part of a run');
  assert.strictEqual(at([tr(1, 'loss', undefined, undefined, 100)]).step, 0, 'a trade placed with recovery off starts nothing');
  assert.strictEqual(at([l1], off).step, 0);
  assert.strictEqual(at([l1], mtg, NOW + 50).step, 0, 'Start over');
  assert.strictEqual(C.ladderState([l1], 'demo', mtg, NOW + 2 * 86400, 0, 0).step, 0, 'a new day starts clean');
  assert.strictEqual(C.ladderState([l1], 'live', mtg, NOW + 100, 0, 0).step, 0, 'each account has its own run');

  // the decision
  const c = cfgOf('demo', { recovery: 'mtg', mtgSteps: 2, stake: 100, maxStake: 1000, cooldown: 600 }), ladder = { step: 1, owed: 100, base: 100 };
  const go = (pay, o = {}) => run({ cfg: c, ladder, page: { account: 'demo', payout: pay, balance: 1000 }, ...o });
  assert.deepStrictEqual([go(89).stake, go(89).step, go(89).owed], [113, 1, 100]);
  assert.strictEqual(go(77).stake, 130, 'the pair that pays less needs more');
  assert.strictEqual(run({ cfg: c }).stake, 100);
  assert(/MTG step 1 of 2, 100\.00 lost/.test(go(89).why.join(' ')));
  const capped = run({ cfg: cfgOf('demo', { recovery: 'mtg', stake: 100, maxStake: 100 }), ladder, page: { account: 'demo', payout: 89, balance: 1000 } });
  assert.deepStrictEqual([capped.stake, capped.step], [100, 0], 'a step over the cap is not cut down: the first stake is used');
  assert(/needs 113\.00, more than your limit of 100\.00/.test(capped.note), capped.note);
  const open = [{ account: 'demo', ts: NOW - 30, status: 'loss', net: -100, stake: 100 }];
  assert.strictEqual(go(89, { today: C.todayStats(open, 'demo', NOW, 0) }).code, 'cooldown');
  assert.strictEqual(go(89, { today: C.todayStats(open, 'demo', NOW, 0), ev: sig({ mtg: 1 }) }).action, 'trade', 'the next-candle recovery does not wait out the cooldown');
}

// ---- MTG with no step limit, and which pair to look at next
{
  const no = C.normalizeAccount({ recovery: 'mtg', mtgSteps: '0', stake: 10, maxStake: 1000 }, 'demo');
  assert.strictEqual(no.mtgSteps, 0); assert(C.noLimit(no));
  assert.strictEqual(C.normalizeAccount({ recovery: 'fib', mtgSteps: 0 }, 'demo').mtgSteps, 3, 'Fibonacci keeps a last step');
  assert.strictEqual(C.ladderPlan(no, 100, 89).length, 7, 'the table shows six steps');
  const tr = (i, status, step, owed, stake, net, o = {}) => ({ account: 'demo', ts: NOW + i, status, step, owed, stake, base: 10, net, noLimit: true, ...o });
  const at = (trades, when = NOW + 100, a = no) => C.ladderState(trades, 'demo', a, when, 0, 0);
  const lost = [tr(1, 'loss', 0, 0, 10, -10), tr(2, 'loss', 1, 10, 12, -12), tr(3, 'loss', 2, 22, 25, -25), tr(4, 'loss', 3, 47, 53, -53)];
  assert.deepStrictEqual(at(lost), { step: 4, owed: 100, base: 10 }, 'past step 3');
  assert.strictEqual(at(lost, NOW + 3 * 86400).step, 4, 'not forgotten the next day');
  assert.strictEqual(at([tr(1, 'loss', 0, 0, 10, -10, { noLimit: false })], NOW + 86400).step, 0, "a limited run's loss is not carried over");
  assert.strictEqual(at([...lost, tr(5, 'unknown', 4, 100, 113, 0)]).step, 4, 'an unknown result changes nothing');
  assert.strictEqual(at([...lost, tr(5, 'win', 4, 100, 113, 100.57)]).step, 0, 'won back: the first stake again');
  assert.deepStrictEqual(at([...lost, tr(5, 'win', 4, 100, 50, 44.5)]), { step: 4, owed: 55.5, base: 10 }, 'a win that gives back only part leaves the rest');
  const cfg = cfgOf('demo', { recovery: 'mtg', mtgSteps: 0, stake: 100, maxStake: 300 });
  const past = run_(cfg, { step: 3, owed: 453, base: 100 });
  assert.deepStrictEqual([past.action, past.stake, past.step], ['trade', 509, 3], 'the cap per trade does not hold back a no-limit recovery stake');
  assert(!/cap 300/.test(past.why.join(' ')), past.why.join(' '));
  const over = run({ cfg, ladder: { step: 3, owed: 453, base: 100 }, page: { account: 'demo', payout: 89, balance: 500 } });
  assert.deepStrictEqual([over.action, over.code], ['skip', 'recovery-cap'], 'over the balance: it waits, the stake does not go back to the first');
  assert(/needs 509\.00 to win back 453\.00, more than your balance of 500\.00/.test(over.why), over.why);
  assert(/step 1 \(no limit\), 100\.00 lost/.test(run_(cfg, { step: 1, owed: 100, base: 100 }).why.join(' ')));
  function run_(c, ladder) { return run({ cfg: c, ladder, page: { account: 'demo', payout: 89, balance: 100000 } }); }

  const a = C.normalizeAccount({ minPayout: 70, block: 'gbp' }, 'demo'), tabs = [{ name: 'AUD/JPY (OTC)', payout: 93 }, { name: 'USD/DZD (OTC)', payout: 77 }, { name: 'NZD/CHF (OTC)', payout: 40 }, { name: 'GBP/JPY (OTC)', payout: 93 }, { name: 'EUR/USD', payout: null }];
  assert.deepStrictEqual(C.switchCandidates(a, tabs, 'USD/DZD (OTC)').map((t) => t.name), ['EUR/USD', 'AUD/JPY (OTC)'], 'the one after the current first; low payout and blocked passed over');
  assert.deepStrictEqual(C.switchCandidates({ ...a, live: false }, tabs, 'AUD/JPY (OTC)').map((t) => t.name), ['USD/DZD (OTC)']);
  // ranking the charts a scan looked at: a straight move in a clear trend beats price going nowhere
  const bars = (closes) => closes.map((c, i) => ({ t: i * 60, o: c, h: c + 0.5, l: c - 0.5, c }));
  const straight = C.pairRead({ trend: 1, watch: [] }, bars([1, 2, 3, 4, 5])), choppy = C.pairRead({ trend: 1, watch: [] }, bars([3, 4, 3, 4, 3]));
  assert.deepStrictEqual(straight, { score: 60, strength: 100, trend: 1, power: 100, range: false });
  assert.deepStrictEqual(choppy, { score: 20, strength: 0, trend: 1, power: 0, range: false });
  assert.strictEqual(C.pairRead({ trend: -1, watch: [] }, bars([1, 2, 3, 4, 5])).score, 40, 'moving against its trend: the straightness counts half');
  assert.strictEqual(C.pairRead({ trend: 1, range: { top: 5, bottom: 1 } }, bars([1, 2, 3, 4, 5])).trend, 0, 'sideways is no trend');
  assert.deepStrictEqual(C.pairRead(null, []), { score: 0, strength: 0, trend: 0, power: 0, range: false });
  // too little to read is not "no trend"
  assert.strictEqual(C.pairRead({ trend: 0, have: 9 }, bars([3, 4, 3])).short, 9);
  for (const j of [{ trend: 0, have: C.ENOUGH }, { trend: 1, have: 9 }, { range: { top: 2 }, have: 9 }, { trend: 0 }]) assert.strictEqual(C.pairRead(j, bars([3, 4, 3])).short, undefined, JSON.stringify(j));
  const gaps = (times) => times.map((i) => ({ t: 60 * i }));
  assert.deepStrictEqual([[], [1], [1, 2, 3], [1, 2, 6, 7], [1, 2, 7, 8]].map((x) => C.unbroken(gaps(x), 60)), [0, 1, 3, 7, 2], 'up to 3 missing candles are read across, as the server does');
}

// the running candle against the rule
{
  const zone = (o = {}) => ({ dir: 'CALL', lo: 9.9, hi: 10.1, level: 10.2, ref: [0, 10.15, 10.2, 10.0, 10.02], left: 2, min_body: 0.4, max_wick: 0.45, ...o });
  const st = (w, o, h, l, c) => C.setupState(w, { o, h, l, c });
  const ready = st([zone()], 10.02, 10.26, 10.0, 10.25);
  assert.deepStrictEqual([ready.stage, ready.dir, ready.score, ready.togo], ['ready', 'CALL', 100, 0]);
  const building = st([zone()], 10.02, 10.13, 10.0, 10.12);
  assert.deepStrictEqual([building.stage, +building.togo.toFixed(2)], ['building', 0.08]);
  assert(building.score > 50 && building.score < 96, String(building.score));
  assert.strictEqual(st([zone()], 10.1, 10.11, 10.0, 10.02).stage, 'waiting', 'a red candle');
  const wick = st([zone()], 10.02, 10.6, 10.0, 10.25);
  assert.deepStrictEqual([wick.stage, wick.checks.find((c) => c.k === 'wick').ok], ['building', false], 'a long wick back is no signal');
  assert(wick.score <= 95);
  const put = st([zone({ dir: 'PUT', level: 9.8, ref: [0, 9.85, 10.0, 9.8, 9.98] })], 9.98, 10.0, 9.74, 9.75);
  assert.deepStrictEqual([put.stage, put.dir], ['ready', 'PUT']);
  assert.strictEqual(st([zone(), zone({ dir: 'PUT', level: 10.3, ref: [0, 10.3, 10.4, 10.3, 10.35] })], 10.02, 10.26, 10.0, 10.25).stage, 'building' === 'x' ? '' : 'ready', 'only one way holds');
  assert.strictEqual(st([zone({ level: null, ref: null })], 10, 10.1, 9.9, 10).stage, 'zone');
  assert.strictEqual(st([], 10, 10.1, 9.9, 10).stage, 'none');
  assert.strictEqual(C.setupState([zone()], null).stage, 'none', 'no running candle yet');
  // a sideways market: CALL off the bottom of the range, PUT off the top, nothing in the middle
  { const edge = (over) => ({ kind: 'edge', dir: 'CALL', lo: 10, hi: 11, level: 10, reach: 10.3, room: 10.55, far: false, turned: true, size: 0.05, max_wick: 0.45, wick: 0.45, ref: [0, 10.3, 10.32, 10.1, 10.15], ...over });
    const s = st([edge()], 10.15, 10.36, 10.12, 10.35);
    assert.deepStrictEqual([s.stage, s.dir, s.score], ['ready', 'CALL', 100]);
    assert.strictEqual(st([edge()], 10.15, 10.72, 10.12, 10.7).stage, 'building', 'it closed past the middle: too late for this edge');
    assert.strictEqual(st([edge()], 10.15, 10.16, 10.05, 10.08).stage, 'waiting', 'a red candle at the bottom is no answer yet');
    assert.strictEqual(st([edge()], 10.45, 10.6, 10.42, 10.55).stage, 'waiting', 'it never got down to the bottom part');
    assert.strictEqual(st([edge({ turned: false })], 10.15, 10.36, 10.12, 10.35).stage, 'building', 'no red candle before and no wick');
    assert.strictEqual(st([edge({ turned: false })], 10.25, 10.36, 10.02, 10.35).stage, 'ready', 'its own long wick off the bottom is the turn');
    const put = st([edge({ dir: 'PUT', level: 11, reach: 10.7, room: 10.45 })], 10.85, 10.88, 10.62, 10.65);
    assert.deepStrictEqual([put.stage, put.dir], ['ready', 'PUT']);
    assert.strictEqual(st([edge({ far: true })], 10.5, 10.6, 10.45, 10.55).stage, 'none', 'price in the middle: nothing to wait for');
    assert.strictEqual(st([edge({ far: true })], 10.5, 10.52, 10.2, 10.25).stage, 'waiting', '... until the running candle gets there');
    assert.strictEqual(st([edge({ body: 0.6 })], 10.15, 10.55, 10.02, 10.3).stage, 'building', 'firm is not enough: the body has to be most of the candle');
    const failed = edge({ sweep: true, reach: 9.9 });
    assert.strictEqual(st([failed], 10.05, 10.36, 10.02, 10.35).stage, 'waiting', 'a break that fails is wanted: it never went below');
    assert.strictEqual(st([failed], 10.05, 10.36, 9.85, 10.35).stage, 'ready', 'below the bottom and straight back in'); }
  { const w = zone(), up = w.dir === 'CALL';      // a close past `flip` turns the trend: that side is no longer offered
    const bar = { o: 10, h: 10.3, l: 9.9, c: 10.2 };
    assert.strictEqual(C.setupState([{ ...w, flip: up ? 10.25 : 10.15 }], bar).stage, 'none', 'the candle is past the turning price');
    assert.notStrictEqual(C.setupState([{ ...w, flip: up ? -1e9 : 1e9 }], bar).stage, 'none', 'short of it, as before'); }
  assert.deepStrictEqual([C.normalizeAccount({}, 'demo').waitPrice, C.normalizeAccount({ waitSec: 99 }, 'demo').waitSec, C.normalizeAccount({}, 'live').waitSec], [false, 20, 3]);
}

// the second way in: a small candle whose wicks cover most of the candle to beat
{
  const w = { dir: 'CALL', lo: 9.9, hi: 10.1, level: 10.2, ref: [0, 10.18, 10.2, 10.0, 10.02], left: 2, min_body: 0.4, max_wick: 0.45, cover: 0.7 };
  const small = C.setupState([w], { o: 10.02, h: 10.17, l: 10.01, c: 10.05 });
  assert.deepStrictEqual([small.stage, small.score, small.covered, small.solid], ['ready', 100, true, false]);
  const half = C.setupState([w], { o: 10.02, h: 10.1, l: 10.01, c: 10.05 });
  assert.deepStrictEqual([half.stage, Math.floor(half.covers * 100), +half.reach.toFixed(3)], ['building', 45, 10.15]);
  assert(/or wick covers 70%: now 45%/.test(half.checks.at(-1).label), half.checks.at(-1).label);
  const second = C.setupState([{ ...w, got: [10.0, 10.12] }], { o: 10.09, h: 10.15, l: 10.08, c: 10.1 });
  assert.deepStrictEqual([second.stage, Math.floor(second.covers * 100)], ['ready', 75], 'the candle before it counts too');
  assert.strictEqual(C.setupState([w], { o: 10.1, h: 10.19, l: 10.0, c: 10.02 }).stage, 'waiting', 'covered, but the candle is red');
  assert.strictEqual(C.setupState([{ ...w, cover: undefined }], { o: 10.02, h: 10.17, l: 10.01, c: 10.05 }).stage, 'building', 'an older server: no second way in');
  const t = { losingStreak: 5, net: -100, trades: 9 };
  assert(/5 losses in a row/.test(C.pauseReason({ maxLosses: 5 }, t)));
  assert.strictEqual(C.pauseReason({ maxLosses: 0, dailyLoss: 0, dailyTarget: 0, maxTrades: 0 }, t), null);
  assert(/Daily loss limit/.test(C.pauseReason({ maxLosses: 0, dailyLoss: 50 }, t)));
}

// the last green candle filled to its open: only a close there counts, a wick does not
{
  const w = { kind: 'open', dir: 'CALL', level: 10.0, ref: [0, 10.0, 10.22, 9.98, 10.2], left: 4 };
  const at = (o, h, l, c) => C.setupState([w], { o, h, l, c });
  assert.deepStrictEqual([at(10.2, 10.21, 9.99, 10.0).stage, at(10.2, 10.21, 9.9, 9.95).score], ['ready', 100]);
  assert.deepStrictEqual([at(10.2, 10.21, 9.95, 10.1).stage, at(10.1, 10.2, 9.9, 10.15).stage], ['building', 'waiting'], 'only its wick got there; a green candle');
  const put = { ...w, dir: 'PUT', level: 10.2, ref: [0, 10.2, 10.22, 9.98, 10.0] };
  assert.strictEqual(C.setupState([put], { o: 10.0, h: 10.21, l: 9.99, c: 10.2 }).stage, 'ready');
}

// the first answer to a touch: a firm candle is enough, it need not close past anything
{
  const w = { dir: 'PUT', lo: 10.3, hi: 10.5, level: 10.0, ref: [0, 10.1, 10.32, 10.0, 10.25], left: 3, min_body: 0.4, max_wick: 0.45, cover: 0.7, got: null, first: true, reject_body: 0.5, size: 0.05 };
  const at = (o, h, l, c) => C.setupState([w], { o, h, l, c });
  const firm = at(10.25, 10.26, 10.14, 10.15);
  assert.deepStrictEqual([firm.stage, firm.score, firm.rejected, firm.solid], ['ready', 100, true, false]);
  assert.deepStrictEqual(firm.checks.map((c) => c.k), ['zone', 'colour', 'body', 'wick']);
  assert.deepStrictEqual([at(10.25, 10.26, 10.21, 10.22).stage, at(10.25, 10.4, 10.14, 10.15).stage, at(10.25, 10.3, 10.2, 10.28).stage], ['building', 'building', 'waiting'], 'small, long wick, wrong colour');
  assert.strictEqual(C.setupState([{ ...w, first: false, got: [10.2, 10.26] }], { o: 10.25, h: 10.26, l: 10.14, c: 10.15 }).stage, 'building', 'not the first answer any more');
}

// the weak bounce that fails, and the filled candle / swing
{
  const brk = { kind: 'break', dir: 'PUT', lo: 10, hi: 10.2, level: null, ref: [0, 10.1, 10.4, 10.05, 10.15], left: 0, min_body: 0.6, size: 0.08, max_range: 0.5 };
  const at = (w, o, h, l, c) => C.setupState([w], { o, h, l, c });
  assert.deepStrictEqual([at(brk, 10.15, 10.16, 10.0, 10.01).stage, at(brk, 10.15, 10.16, 10.0, 10.01).dir], ['ready', 'PUT']);
  assert.deepStrictEqual([at(brk, 10.15, 10.16, 10.09, 10.1).stage, at(brk, 10.15, 10.16, 9.5, 9.55).stage, at(brk, 10.0, 10.2, 9.99, 10.15).stage], ['building', 'building', 'waiting'], 'small, exhaustion, wrong colour');
  const fill = { kind: 'fill', what: 'candle', dir: 'CALL', lo: null, hi: null, level: 10.02, ref: [0, 10.0, 10.21, 9.99, 10.2], left: 1, cover_min: 0.9, cover_max: 1.15, min_body: 0 };
  const done = at(fill, 10.2, 10.21, 10.0, 10.01);
  assert.deepStrictEqual([done.stage, done.dir, done.score, Math.round(done.covers * 100)], ['ready', 'CALL', 100, 95], 'a red candle, and the trade is a CALL');
  assert.deepStrictEqual([at(fill, 10.2, 10.21, 10.09, 10.1).stage, at(fill, 10.2, 10.21, 9.9, 9.92).stage, at(fill, 10.2, 10.3, 10.2, 10.29).stage], ['building', 'building', 'waiting']);
  assert(at(fill, 10.2, 10.21, 9.9, 9.92).far, 'taken back far more than the candle: not a pullback');
  assert.strictEqual(at({ ...fill, what: 'swing', min_body: 0.5 }, 10.04, 10.21, 9.8, 10.01).stage, 'building', 'a swing needs a firm candle');
}

// a breakout candle covered again while the old high holds
{
  const w = { kind: 'held', dir: 'CALL', lo: null, hi: null, level: 10.0, levels: [10.0], tol: 0.02, ref: [0, 9.9, 10.42, 9.88, 10.4], got: null, counter: true, left: 1, cover: 0.7, wick: 0.3 };
  const at = (o, h, l, c, x = w) => C.setupState([x], { o, h, l, c });
  assert.deepStrictEqual([at(10.4, 10.41, 9.99, 10.2).stage, at(10.4, 10.41, 9.99, 10.2).dir, at(10.4, 10.41, 9.99, 10.2).score], ['ready', 'CALL', 100]);
  assert.strictEqual(at(10.4, 10.41, 10.2, 10.3).stage, 'building', 'too little covered, the old high not tapped');
  assert.strictEqual(at(10.4, 10.41, 9.99, 10.0).stage, 'building', 'no rejection wick');
  assert.strictEqual(at(10.2, 10.45, 9.99, 10.4).stage, 'waiting', 'the first pullback candle has to be the other colour');
  assert.strictEqual(at(10.2, 10.3, 10.0, 10.25, { ...w, counter: false, got: [9.99, 10.4] }).stage, 'ready', 'a second one may be either');
}

// the firm candle straight after a filled pullback
{
  const w = { kind: 'follow', dir: 'PUT', lo: null, hi: null, level: null, ref: [0, 10.0, 10.21, 9.99, 10.2], left: 0 };
  const at = (o, h, l, c) => C.setupState([w], { o, h, l, c });
  assert.deepStrictEqual([at(10.2, 10.21, 10.05, 10.06).stage, at(10.2, 10.21, 10.05, 10.06).dir, at(10.2, 10.21, 10.05, 10.06).score], ['ready', 'PUT', 100]);
  assert.deepStrictEqual([at(10.2, 10.26, 10.14, 10.19).stage, at(10.1, 10.21, 10.09, 10.2).stage], ['ready', 'waiting'], 'any red candle does; a green one does not');
  assert.strictEqual(at(10.2, 10.21, 10.05, 10.06).checks[0].label, 'Pullback filled');
}

// a bounce from a zone taken back whole
{
  const w = { kind: 'take', dir: 'PUT', lo: 10, hi: 10.2, level: 10.1, ref: [0, 10.1, 10.25, 10.05, 10.22], left: 0, min_body: 0.6, size: 0.1, max_range: 0.5 };
  const at = (o, h, l, c) => C.setupState([w], { o, h, l, c });
  assert.deepStrictEqual([at(10.22, 10.23, 10.04, 10.05).stage, at(10.22, 10.23, 10.04, 10.05).dir, at(10.22, 10.23, 10.04, 10.05).score], ['ready', 'PUT', 100]);
  assert.deepStrictEqual([at(10.22, 10.23, 10.11, 10.12).stage, at(10.22, 10.23, 9.5, 9.55).stage, at(10.1, 10.24, 10.09, 10.23).stage], ['building', 'building', 'waiting'], 'not all of it, exhaustion, wrong colour');
  assert(at(10.22, 10.23, 10.11, 10.12).checks.some((c) => c.k === 'beyond' && !c.ok));
}

// a zone against the trend asks for a very strong candle
{
  const w = { kind: 'zone', dir: 'PUT', lo: 10, hi: 10.3, level: 9.9, ref: [0, 9.95, 10.2, 9.9, 10.15], left: 3, min_body: 0.4, max_wick: 0.45, cover: 0.7, got: null, first: true, reject_body: 0.5, size: 0.05, against: { body: 0.6, size: 0.2 } };
  const at = (o, c, x = w) => C.setupState([x], { o, h: Math.max(o, c) + 0.01, l: Math.min(o, c) - 0.01, c });
  assert.strictEqual(at(10.15, 9.9).stage, 'ready', 'a big red candle');
  const small = at(10.15, 10.05);
  assert.deepStrictEqual([small.stage, small.forceful], ['building', false], 'a firm but smaller one is not enough against the trend');
  assert.strictEqual(at(10.15, 10.05, { ...w, against: null }).stage, 'ready', 'and is enough with it');
  assert(small.checks.some((c) => c.k === 'against' && !c.ok));
}

// a broken swing low come back to
{
  const w = { kind: 'retest', dir: 'PUT', lo: null, hi: null, level: 10.0, reach: 9.99, ref: [0, 9.8, 9.97, 9.78, 9.95], got: null, left: 0, cover: 0.7, min_body: 0.4, size: 0.04 };
  const at = (o, h, l, c, x = w) => C.setupState([x], { o, h, l, c });
  assert.deepStrictEqual([at(9.95, 9.995, 9.8, 9.82).stage, at(9.95, 9.995, 9.8, 9.82).dir, at(9.95, 9.995, 9.8, 9.82).score], ['ready', 'PUT', 100]);
  assert.strictEqual(at(9.95, 9.97, 9.8, 9.82).stage, 'waiting', 'short of the level');
  assert.strictEqual(at(9.95, 9.995, 9.9, 9.91).stage, 'building', 'takes back too little');
  assert.strictEqual(at(9.95, 10.06, 9.8, 10.02).stage, 'waiting', 'a green candle');
  assert.strictEqual(at(10.05, 10.06, 9.8, 10.01).stage, 'building', 'red, but it closed through the level');
  assert.strictEqual(at(9.95, 9.96, 9.8, 9.82, { ...w, reach: null }).stage, 'ready', 'the level was reached by an earlier candle');
}

// clock mode: the trade ends exactly with its candle
{
  const a = (o) => C.normalizeAccount(o, 'demo'), open = 1_800_000_000, ev = { tf: 60, target_t: open, expire_t: open + 60 };
  assert.strictEqual(a({}).timeMode, 'auto'); assert.strictEqual(a({ timeMode: 'nonsense' }).timeMode, 'auto');
  assert.deepStrictEqual(C.expiryPlan(a({}), ev, 'clock', 58, open + 2), { clock: true, until: open + 60 }, 'auto follows the box');
  assert.deepStrictEqual(C.expiryPlan(a({}), ev, 'timer', 58, open + 2), { clock: false });
  assert.deepStrictEqual(C.expiryPlan(a({ timeMode: 'clock' }), ev, 'timer', 58, open + 2), { clock: true, until: open + 60 });
  assert.deepStrictEqual(C.expiryPlan(a({ timeMode: 'timer' }), ev, 'clock', 58, open + 2), { clock: false });
  assert.strictEqual(C.expiryPlan(a({}), { ...ev, tf: 15, expire_t: open + 15 }, 'clock', 13, open + 2).clock, false, 'a 15 s candle has no clock time');
  assert.strictEqual(C.expiryPlan(a({}), { tf: 300, target_t: open, expire_t: open + 300 }, 'clock', 298, open + 2).until, open + 300);
  assert.strictEqual(C.expiryPlan(a({ expiry: 'fixed', expirySec: 120 }), ev, 'clock', 120, open + 2).until, open + 120, 'a fixed length counts from the candle open');
  assert.strictEqual(C.expiryPlan(a({}), { tf: 60, target_t: open + 60, expire_t: open + 120 }, 'clock', 60, open + 59).until, open + 120, 'entered early: the NEXT candle closes it');
}

// entering before the close: the setting, and a trade one whole candle long
{
  assert.deepStrictEqual([C.normalizeAccount({}, 'demo').earlyEntry, C.normalizeAccount({}, 'demo').earlySec, C.normalizeAccount({ earlySec: 9 }, 'demo').earlySec], [false, 1, 3]);
}

// demo testing: the day limits do not pause the bot; the real account has no such switch
{
  assert.strictEqual(C.normalizeAccount({ testing: true }, 'demo').testing, true);
  assert.strictEqual(C.normalizeAccount({ testing: true }, 'live').testing, false);
  assert.strictEqual(C.pauseReason({ testing: true, maxLosses: 5, dailyLoss: 1, maxTrades: 1 }, { losingStreak: 9, net: -500, trades: 80 }), null);
}

// a no-limit run the balance cannot pay for: waits, or while testing on demo starts again
{
  const run = (testing, mtg) => C.decide({ ev: { kind: 'signal', id: 1, symbol: 'CADCHF_otc', name: 'CAD/CHF (OTC)', market: 'OTC', direction: 'PUT', tf: 15, target_t: 1000, expire_t: 1015, strategy_id: 7, bot: true, factors: [], tier: 'A', payout: 92, mtg },
    cfg: C.normalizeConfig({ enabled: true, demo: { mode: 'auto', recovery: 'mtg', mtgSteps: 0, mtgAim: 'profit', stake: 100, maxStake: 300, strategies: ['7'], testing } }),
    page: { account: 'demo', payout: 92, balance: 3922.74 }, now: 1000, seen: new Set(), today: C.todayStats([], 'demo', 1000, 0), ladder: { step: 5, owed: 3563, base: 100 } });
  assert.deepStrictEqual([run(false).action, run(false).code], ['skip', 'recovery-cap']);
  const again = run(true);
  assert.deepStrictEqual([again.action, again.stake, again.step, again.owed], ['trade', 100, 0, 0]);
  assert(/given up and starts again/.test(again.why.join(' ')), again.why.join(' '));
  assert.strictEqual(run(true, 5).action, 'skip', 'not as the trade at once: the fresh start waits for a signal');
}

// ---- a pin bar's wick waiting to be filled: the other colour than the trade has to get under it
{
  const w = { kind: 'pin', dir: 'CALL', level: 13.5, reach: 13.46, ref: [0, 14, 14.02, 13.5, 13.96], left: 5 };
  const at = (x, o, h, l, c) => C.setupState([x], { o, h, l, c });
  assert.strictEqual(at(w, 13.75, 13.77, 13.4, 13.45).stage, 'ready');
  assert.strictEqual(at(w, 13.75, 13.77, 13.6, 13.65).stage, 'building', 'red, but not down there yet');
  assert.strictEqual(at(w, 13.45, 13.8, 13.4, 13.75).stage, 'waiting', 'green: it does not count');
  const d = { kind: 'pin', dir: 'PUT', level: 26.5, reach: 26.54, ref: [0, 26, 26.5, 25.98, 26.04], left: 5 };
  assert.strictEqual(at(d, 26.25, 26.6, 26.23, 26.55).stage, 'ready');
  assert.strictEqual(at(d, 26.25, 26.4, 26.23, 26.35).stage, 'building');
}

// ---- a pullback: one more low broken, or two candles that end it
{
  const at = (w, o, h, l, c) => C.setupState([w], { o, h, l, c }).stage;
  const low = { kind: 'lower', dir: 'CALL', level: 13.1, floor: 11.2, ref: [0, 13.3, 13.4, 13.2, 13.25] };
  assert.strictEqual(at(low, 13.25, 13.3, 12.9, 13.0), 'ready');
  assert.strictEqual(at(low, 13.25, 13.3, 13.15, 13.2), 'building', 'red, not under the low yet');
  assert.strictEqual(at(low, 13.0, 13.3, 12.9, 13.2), 'waiting', 'green');
  assert.strictEqual(at(low, 13.25, 13.3, 11.0, 11.1), 'building', 'through the zone: not bought');
  const turn = { kind: 'turn', dir: 'CALL', level: 13.23, prior: true, ref: [0, 12.6, 13.0, 12.55, 12.95] };
  assert.strictEqual(at(turn, 12.95, 13.45, 12.9, 13.4), 'ready');
  assert.strictEqual(at({ ...turn, prior: false }, 12.95, 13.45, 12.9, 13.4), 'building', 'only one green candle so far');
  assert(C.setupStarted([turn]) && !C.setupStarted([low]));
}

// ---- rejected at a zone: after the engulfing candle, one the other way that makes no new high and does not take it back
{
  const w = { kind: 'rejected', dir: 'PUT', lo: 12, hi: 12.4, level: 12.15, cap: 12.2, ref: [0, 12.15, 12.16, 11.4, 11.45] };
  const st = (o, h, l, c) => C.setupState([w], { o, h, l, c });
  assert.strictEqual(st(11.45, 11.9, 11.4, 11.8).stage, 'ready');
  assert.strictEqual(st(11.45, 12.3, 11.4, 11.8).stage, 'building', 'a new high: the buyers are not finished');
  assert.strictEqual(st(11.45, 12.2, 11.4, 12.18).stage, 'building', 'the red candle is taken back');
  assert.strictEqual(st(11.45, 11.5, 11.0, 11.1).stage, 'waiting');
  assert(C.setupStarted([w]), 'worth one more candle');
}

// ---- momentum from a live zone: the weak candle against it is taken back whole
{
  const at = (w, o, h, l, c) => C.setupState([w], { o, h, l, c }).stage;
  const m = { kind: 'momentum', dir: 'CALL', level: 13.0, body: 0.6, size: 0.05, beat: 0.15, ref: [0, 13.0, 13.03, 12.82, 12.85] };
  assert.strictEqual(at(m, 12.85, 13.23, 12.82, 13.2), 'ready');
  assert.strictEqual(at(m, 12.85, 13.0, 12.82, 12.95), 'building', 'green, has not taken the red one back');
  assert.strictEqual(at(m, 12.85, 12.9, 12.6, 12.7), 'waiting', 'red');
  const under = { ...m, walls: [[13.1, 13.4]] };                             // the sellers' zone at the last lower high
  assert.strictEqual(at(under, 12.85, 13.23, 12.82, 13.2), 'waiting', 'it ran into the sellers');
  assert.strictEqual(at(under, 12.85, 13.5, 12.82, 13.45), 'ready', 'closed above their zone');
  assert.strictEqual(at({ ...m, walls: [[13.3, 13.4]] }, 12.85, 13.23, 12.82, 13.2), 'ready', 'their zone is not reached');
  assert(C.setupStarted([m]) && !C.setupStarted([{ ...m, far: true }]));
}

// ---- is a pair worth one more candle?
{
  const st = C.setupStarted;
  assert(!st(null) && !st([]));
  assert(!st([{ kind: 'cover', level: 1 }, { kind: 'fill', level: 1 }, { kind: 'held', level: 1 }, { kind: 'zone', level: null }]), 'what almost every chart has');
  assert(st([{ kind: 'zone', level: 1 }]) && st([{ kind: 'follow' }]) && st([{ kind: 'pin', far: false }]) && st([{ kind: 'edge', far: false }]) && st([{ kind: 'retest', reach: null }]));
  assert(!st([{ kind: 'pin', far: true }, { kind: 'edge', far: true }, { kind: 'retest', reach: 1.2 }]), 'still a way to go');
}

// ---- rest after two wins on one chart, and trending charts only
{
  const ev = sig({ target_t: NOW }), sym = ev.symbol;
  const t = (status, end, symbol = sym) => ({ account: 'demo', symbol, status, ts: end - 60, expireAt: end });
  const until = (rows) => C.restUntil(rows, 'demo', { symbol: sym, tf: 60 });
  assert.strictEqual(until([t('win', NOW - 120), t('win', NOW)]), NOW + 120, 'two wins: the next two candles are sat out');
  assert.strictEqual(until([t('win', NOW)]), 0);
  assert.strictEqual(until([t('win', NOW - 120), t('loss', NOW)]), 0);
  assert.strictEqual(until([t('win', NOW - 120), t('win', NOW, 'other')]), 0, 'the same chart only');
  assert.strictEqual(until([t('win', NOW - 240), t('win', NOW - 120), t('win', NOW)]), 0, 'the count starts again after a rest');
  assert.strictEqual(run({ ev, rest: NOW + 120 }).code, 'rest');
  assert.strictEqual(run({ ev, rest: NOW }).action, 'trade', 'two candles later it is taken');
  assert.strictEqual(run({ ev, rest: NOW + 120, cfg: cfgOf('demo', { winRest: false }) }).action, 'trade');
  assert.strictEqual(run({ ev: sig({ target_t: NOW, trend: 0 }) }).code, 'sideways');
  assert.strictEqual(run({ ev: sig({ target_t: NOW, trend: 0 }), cfg: cfgOf('demo', { trendOnly: false }) }).action, 'trade');
  assert.strictEqual(run({ ev: sig({ target_t: NOW, trend: -1 }) }).action, 'trade');
  assert.deepStrictEqual([C.trendBroke({ range: { top: 1 }, trend: 1 }, 1), C.trendBroke({ trend: -1 }, 1), C.trendBroke({ trend: 1 }, 1), C.trendBroke({ trend: 1 }, undefined), C.trendBroke({ trend: null }, 1)],
    ['sideways', 'turned', '', '', '']);
}

// ---- "count on each chart": the losses that move the bot on are those on the chart it is on
{
  const t = (ts, symbol, status, step) => ({ account: 'demo', ts, symbol, status, step });
  const run = [t(1, 'A', 'loss', 0), t(2, 'A', 'loss', 1), t(3, 'B', 'loss', 2), t(4, 'B', 'loss', 3)];
  assert.deepStrictEqual(run.map((e) => C.lostOn(run, 'demo', e)), [1, 2, 1, 2]);
  assert.strictEqual(C.lostOn([...run.slice(0, 3), t(4, 'B', 'draw', 3)], 'demo', t(4, 'B', 'draw', 3)), 1, 'a draw does not count');
  assert.strictEqual(C.lostOn([t(1, 'A', 'loss', 1), t(2, 'A', 'win', 2), t(3, 'A', 'loss', 0)], 'demo', t(3, 'A', 'loss', 0)), 1, 'a new run counts from its first trade');
}

// ---- the order of the pairs: strongest trend first, then no trend, sideways, not read
{
  const r = (name, trend, power, o = {}) => ({ name, trend, power, score: 0, ...o });
  const list = [{ name: 'unread' }, r('side', 0, 90, { range: true }), r('weak', -1, 20), r('none', 0, 50), r('strong', 1, 70)];
  assert.deepStrictEqual(C.rankPairs(list).map((x) => x.name), ['strong', 'weak', 'none', 'side', 'unread']);
  assert.strictEqual(C.rankPairs([r('a', 1, 80), r('b', 0, 0, { score: 60 })], false)[0].name, 'b', 'with "trending charts only" off the scan score decides');
}

// the order chosen on the Pairs tab
{
  const list = [{ name: 'dn', trend: -1, power: 90, payout: 70 }, { name: 'up', trend: 1, power: 40, payout: 92 }, { name: 'side', trend: 0, range: true, power: 99, payout: 95 }, { name: 'new', payout: 80 }];
  const by = (sort) => C.rankPairs(list, true, sort).map((r) => r.name);
  assert.deepStrictEqual(by('strength'), ['dn', 'up', 'side', 'new']);
  assert.deepStrictEqual(by('up'), ['up', 'dn', 'side', 'new']);
  assert.deepStrictEqual(by('down'), ['dn', 'up', 'side', 'new']);
  assert.deepStrictEqual(by('payout'), ['side', 'up', 'new', 'dn']);
  assert.deepStrictEqual([C.normalizeConfig({}).pairSort, C.normalizeConfig({ pairSort: 'payout' }).pairSort, C.normalizeConfig({ pairSort: 'x' }).pairSort], ['strength', 'payout', 'strength']);
}

// the long wick on the running candle, read the way shiftzones.py reads it
{
  const up = { trend: 1, x: 3, other: 0.45, size: 0.2, room: 0.1, supply: [], demand: [], levels: [], turn: null };
  const down = { ...up, trend: -1 };
  const greenUpper = { o: 10, h: 10.55, l: 9.98, c: 10.1 }, greenLower = { o: 10, h: 10.12, l: 9.55, c: 10.1 };
  const redLower = { o: 10, h: 10.02, l: 9.45, c: 9.9 }, redUpper = { o: 10, h: 10.45, l: 9.88, c: 9.9 };
  const dirs = (info) => [greenUpper, greenLower, redLower, redUpper].map((k) => C.wickRead(k, info).dir);
  assert.deepStrictEqual(dirs(up), ['CALL', null, 'PUT', 'CALL']);       // upper = CALL; a lower wick in an up-trend only on a red candle
  assert.deepStrictEqual(dirs(down), ['CALL', 'PUT', 'PUT', null]);      // lower = PUT; an upper wick in a down-trend only on a green candle
  assert.strictEqual(C.wickRead(redLower, up).text, 'lower wick 4.5× the body');
  assert.strictEqual(C.wickRead({ o: 10, h: 10.7, l: 9.98, c: 10.2 }, up).ready, false);                     // 2.5 bodies
  assert.strictEqual(C.wickRead({ o: 10, h: 10.55, l: 9.65, c: 10.1 }, up).why, 'the wick on the other side is too long');
  assert.strictEqual(C.wickRead(greenUpper, { ...up, size: 1 }).why, 'the candle is too small');
  assert.strictEqual(C.wickRead(greenUpper, null).ready, false);                                            // no trend or sideways
  assert.strictEqual(C.wickRead(greenUpper, undefined).why, 'the server does not have the wick rule yet');
  assert.strictEqual(C.wickRead(greenUpper, null).text, 'upper wick 4.5× the body');                        // ... the size is still shown
  assert.strictEqual(C.wickRead(greenUpper, { ...up, supply: [[10.4, 10.6]] }).ready, false);               // reaches the zone without closing through
  assert.strictEqual(C.wickRead(greenUpper, { ...up, supply: [[10.6, 10.8]] }).ready, true);                // clear room to it
  assert.strictEqual(C.wickRead(redLower, { ...up, demand: [[9.6, 9.85]] }).ready, false);                  // a pullback PUT into demand
  assert.strictEqual(C.wickRead(redLower, { ...up, levels: [9.85] }).ready, false);                         // ... or just over the last swing
  assert.strictEqual(C.wickRead(redLower, { ...up, levels: [9.7] }).dir, 'PUT');                            // a gap to it: taken
  assert.strictEqual(C.wickRead(redLower, { ...up, turn: 9.95 }).why, 'closing here turns the trend');
  assert.strictEqual(C.wickRead(greenUpper, { ...up, held: true }).why, 'the sellers have taken over: no CALL for now');
  assert.strictEqual(C.wickRead(redLower, { ...up, held: true }).dir, 'PUT');                              // a pullback trade is not held back
  assert.strictEqual(C.timesText(100), '20×+');
}

// ---- settings as a file
{
  const known = { 12: { name: 'Zones' }, 4: { name: 'Trap Trading' } };
  const out = C.exportSettings({ cfg: { demo: { stake: 40, strategies: ['7'], testing: true }, live: { recovery: 'mtg', mtgSteps: 0 }, selectors: { buy: '#x' }, enabled: true }, known: { 7: { name: 'Zones' } }, ind: { wicks: true }, alerts: { volume: 0.2 } });
  assert.strictEqual(out.demo.testing, false);
  assert.strictEqual(out.alerts.volume, 0.2); assert.strictEqual(out.alerts.tiers, 'AB');
  assert(!JSON.stringify(out).includes('#x') && !('enabled' in out) && !('enabled' in out.panel));
  const r = C.readSettings(JSON.stringify(out), known);
  assert(r.ok && r.demo.stake === 40, r.why);
  assert.deepStrictEqual(r.demo.strategies, ['12'], 'the same strategy under its number on this server');
  assert.deepStrictEqual(r.view, { motion: 'full', ind: { wicks: true } });
  assert(/NO step limit/.test(C.shareSummary(r)) && /REAL MONEY/.test(C.shareSummary(r)));
  const gone = C.readSettings(JSON.stringify(out), { 4: { name: 'Trap Trading' } });
  assert.deepStrictEqual(gone.demo.strategies, []); assert(/not available to you/.test(gone.notes[0]), gone.notes[0]);
  // a hand-edited file cannot set what the panel could not
  const odd = C.readSettings(JSON.stringify({ app: 'tradzen-bot', format: 1, demo: { stake: -5, mtgSteps: 99, mode: 'wild', testing: true }, alerts: { volume: 9, tiers: 'Z', sound: 'yes' }, panel: { armMinutes: 99999 } }), {});
  assert(odd.ok && odd.demo.stake === 0.01 && odd.demo.mtgSteps === 3 && odd.demo.mode === 'auto' && odd.demo.testing === false && odd.panel.armMinutes === 480, JSON.stringify(odd));
  assert.deepStrictEqual(odd.alerts, {});
  for (const bad of ['', 'x', '[]', '{"app":"tradzen-bot","format":2,"demo":{}}', '{"app":"tradzen-bot","format":1}']) assert.strictEqual(C.readSettings(bad, {}).ok, false, bad);
}

console.log('core tests passed');
