import { describe, expect, it } from 'vitest';
import { liveState, LiveUser, sortLive, todayLine } from './userWatch';

const user = (x: Partial<LiveUser>): LiveUser => ({
  id: 1, username: 'a', role: 'trader', active: true, bot_allowed: true, online: false, on_web: false, on_extension: false, last_seen: null, bot_open: false, trading: false,
  bot: { seen: null, online: false }, balances: null, today: null, ...x,
});

describe('the live view of users', () => {
  it('names what each one is doing', () => {
    expect(liveState(user({ trading: true, bot: { seen: 1, online: true, account: 'live' } })).label).toBe('TRADING · LIVE');
    expect(liveState(user({ trading: true, bot: { seen: 1, online: true, account: 'demo' } })).label).toBe('TRADING · DEMO');
    expect(liveState(user({ bot_open: true, online: true })).label).toBe('BOT OPEN');
    expect(liveState(user({ online: true })).label).toBe('ONLINE');
    expect(liveState(user({})).label).toBe('OFFLINE');
  });
  it('puts traders first and the longest gone last', () => {
    const list = [user({ username: 'old', last_seen: 10 }), user({ username: 'on', online: true }), user({ username: 'trades', trading: true }), user({ username: 'recent', last_seen: 99 }), user({ username: 'open', bot_open: true })];
    expect(sortLive(list).map((u) => u.username)).toEqual(['trades', 'open', 'on', 'recent', 'old']);
  });
  it('sums up today only when something was traded', () => {
    expect(todayLine(undefined)).toBeNull();
    const t = { trades: 3, finished: 2, wins: 1, losses: 1, open: 1, refunds: 0, unconfirmed: 0, staked: 2, net: -0.1, win_rate: 0.5, lo: 0, hi: 1, break_even: 0.53, verdict: 'unclear' as const };
    expect(todayLine(t)).toEqual({ text: '1W · 1L · 1 open', net: -0.1 });
    expect(todayLine({ ...t, trades: 0 })).toBeNull();
  });
});
