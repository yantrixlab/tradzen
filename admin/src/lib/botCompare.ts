/** Every account's record side by side on the Bot page (pure, unit-tested in botCompare.test.ts). The server side is backend/app/userwatch.py compare_row. */
import type { BotStatus, BotTrade } from './bot';
import type { Group, Keyed, Report } from './botStats';
import type { Balances } from './userWatch';

export interface CompareUser {
  id: number; username: string; role: string; status: BotStatus; balances: Balances;
  counts: Report['counts']; kpi: Report['kpi']; pairs: Report['pairs'] | null; setups: Keyed[] | null; sides: Keyed[] | null; hours: Report['hours'] | null; days: Report['days'] | null;
  trend: Keyed[] | null; steps: Keyed[] | null; strategies: Keyed[] | null; delay: Keyed[] | null;
  streaks: { win: number; loss: number } | null; usual_stake: number | null; looked_at: number; taken: number; trades: BotTrade[];
  by_strategy?: StrategyCount[];
}
export interface StrategyCount { strategy: string; finished: number; wins: number; losses: number }
export interface CompareData { now: number; source: 'bot' | 'quotex'; account: string; users: CompareUser[] }

export interface Row { key: string; entries: number; cells: (Group | null)[] }

/** One line per pair / setup / hour ..., one cell per account. The lines with the most trades come first, unless `order` says how to sort the keys. */
export function matrix(users: CompareUser[], pick: (u: CompareUser) => (Group & { key?: string })[] | null | undefined, keyOf: (g: any) => string = (g) => g.key, order?: (a: string, b: string) => number): Row[] {
  const rows = new Map<string, Row>();
  users.forEach((u, i) => {
    for (const g of pick(u) ?? []) {
      if (!g.entries) continue;
      const key = keyOf(g);
      const row = rows.get(key) ?? { key, entries: 0, cells: users.map(() => null) };
      row.cells[i] = g;
      row.entries += g.entries;
      rows.set(key, row);
    }
  });
  return [...rows.values()].sort(order ? (a, b) => order(a.key, b.key) : (a, b) => b.entries - a.entries || a.key.localeCompare(b.key));
}

/** The counts of all accounts added up. Money is left out on purpose: their accounts can be in different currencies. */
export function together(users: CompareUser[]): { entries: number; wins: number; losses: number; win_rate: number | null; looked_at: number; taken: number } {
  const t = users.reduce((a, u) => ({ entries: a.entries + (u.kpi?.entries ?? 0), wins: a.wins + (u.kpi?.wins ?? 0), losses: a.losses + (u.kpi?.losses ?? 0), looked_at: a.looked_at + u.looked_at, taken: a.taken + u.taken }),
    { entries: 0, wins: 0, losses: 0, looked_at: 0, taken: 0 });
  return { ...t, win_rate: t.wins + t.losses ? t.wins / (t.wins + t.losses) : null };
}

export type SharedTrade = BotTrade & { uid: number; username: string };
/** The newest trades of all accounts in one list. */
export const mergeTrades = (users: CompareUser[], max = 100): SharedTrade[] =>
  users.flatMap((u) => u.trades.map((t) => ({ ...t, uid: u.id, username: u.username }))).sort((a, b) => b.ts - a.ts).slice(0, max);

/** Each strategy's finished trades over all the accounts, the one with most first. Counts only: money of different accounts is never added up. */
export function strategyTogether(lists: StrategyCount[][]): (StrategyCount & { win_rate: number | null })[] {
  const all = new Map<string, StrategyCount>();
  for (const r of lists.flat()) {
    const g = all.get(r.strategy) ?? { strategy: r.strategy, finished: 0, wins: 0, losses: 0 };
    all.set(r.strategy, { strategy: r.strategy, finished: g.finished + r.finished, wins: g.wins + r.wins, losses: g.losses + r.losses });
  }
  return [...all.values()].map((g) => ({ ...g, win_rate: g.finished ? g.wins / g.finished : null })).sort((a, b) => b.finished - a.finished || a.strategy.localeCompare(b.strategy));
}
