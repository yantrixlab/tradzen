import { describe, expect, it } from 'vitest';
import { CompareUser, matrix, mergeTrades, together } from './botCompare';

const g = (key: string, wins: number, losses: number, net = 0) => ({ key, entries: wins + losses, wins, losses, draws: 0, win_rate: wins / (wins + losses), lo: 0, hi: 1, break_even: 0.54, verdict: 'unclear' as const, staked: 1, net });
const user = (id: number, over: Partial<CompareUser>) => ({ id, username: `u${id}`, pairs: null, kpi: null, looked_at: 0, taken: 0, trades: [], ...over }) as unknown as CompareUser;

describe('comparing accounts', () => {
  const a = user(1, { pairs: [g('EUR/USD', 2, 1), g('USD/INR', 1, 0)] as never, kpi: g('', 3, 1) as never, looked_at: 10, taken: 4, trades: [{ sig: 'a', ts: 5 }, { sig: 'b', ts: 1 }] as never });
  const b = user(2, { pairs: [g('USD/INR', 0, 4)] as never, kpi: g('', 0, 4) as never, looked_at: 5, taken: 4, trades: [{ sig: 'c', ts: 3 }] as never });

  it('lines each pair up across the accounts, the most traded first', () => {
    const rows = matrix([a, b], (u) => u.pairs);
    expect(rows.map((r) => [r.key, r.entries, r.cells.map((c) => c && c.wins)])).toEqual([['USD/INR', 5, [1, 0]], ['EUR/USD', 3, [2, null]]]);
    expect(matrix([a, b], (u) => u.pairs, undefined, (x, y) => x.localeCompare(y)).map((r) => r.key)).toEqual(['EUR/USD', 'USD/INR']);
    expect(matrix([user(3, {})], (u) => u.pairs)).toEqual([]);
  });

  it('adds up the counts but no money', () => {
    expect(together([a, b, user(3, {})])).toEqual({ entries: 8, wins: 3, losses: 5, win_rate: 3 / 8, looked_at: 15, taken: 8 });
    expect(together([]).win_rate).toBeNull();
  });

  it('lists the newest trades of everyone with whose they are', () => {
    expect(mergeTrades([a, b], 2).map((t) => [t.sig, t.username])).toEqual([['a', 'u1'], ['c', 'u2']]);
  });
});
