/** The Users page's live view (pure, unit-tested in userWatch.test.ts). The server side is backend/app/userwatch.py. */
import type { BotOverview, BotStatus, BotTotals } from './bot';
import type { Report } from './botStats';

export interface Balances { live: number | null; demo: number | null; live_at: number | null; demo_at: number | null; currency: { code: string | null; symbol: string | null } | null }
export interface LiveUser {
  id: number; username: string; role: string; active: boolean; bot_allowed: boolean; online: boolean; on_web: boolean; on_extension: boolean; last_seen: number | null;
  bot_open: boolean; trading: boolean; bot: BotStatus; balances: Balances | null; today: Record<'demo' | 'live', BotTotals> | null;
}
export interface LiveCounts { users: number; online: number; bot_open: number; trading: number; trading_live: number; trading_demo: number; trades_today: number; wins_today: number; losses_today: number }
export interface LiveView { now: number; counts: LiveCounts; users: LiveUser[] }

export interface QuotexTrade { id: string; t: number; symbol: string; name: string; direction: string | null; amount: number | null; payout: number | null; profit: number | null; status: string; is_demo: number | null }
export interface UserReportData {
  now: number; user: { id: number; username: string; role: string; active: boolean }; bot_allowed: boolean; balances: Balances; overview: BotOverview; report: Report;
  quotex: { total: number; rows: QuotexTrade[] } | null;
}

/** What a user is doing right now, the most interesting first. */
export function liveState(u: LiveUser): { rank: number; tone: 'down' | 'warn' | 'acc' | 'up' | 'mut'; label: string } {
  if (u.trading) return u.bot.account === 'live' ? { rank: 0, tone: 'down', label: 'TRADING · LIVE' } : { rank: 1, tone: 'warn', label: 'TRADING · DEMO' };
  if (u.bot_open) return { rank: 2, tone: 'acc', label: 'BOT OPEN' };
  if (u.online) return { rank: 3, tone: 'up', label: 'ONLINE' };
  return { rank: 4, tone: 'mut', label: 'OFFLINE' };
}

/** Traders first, then whoever has the bot open, then who is online, then the rest by when they were last here. */
export const sortLive = (users: LiveUser[]): LiveUser[] => [...users].sort((a, b) => liveState(a).rank - liveState(b).rank || (b.last_seen ?? 0) - (a.last_seen ?? 0) || a.username.localeCompare(b.username));

/** Today's bot trades of one account; null when there were none. */
export function todayLine(t: BotTotals | undefined): { text: string; net: number } | null {
  return t && t.trades ? { text: `${t.wins}W · ${t.losses}L${t.open ? ` · ${t.open} open` : ''}`, net: t.net } : null;
}
