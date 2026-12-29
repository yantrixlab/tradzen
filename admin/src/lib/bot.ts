/** The Bot page's data and wording (pure, unit-tested in bot.test.ts). The server side is backend/app/botlog.py; the writer is the bot-extension. */
import { rangeOf, RangeSpan } from './dateRanges';

export type BotAccount = 'demo' | 'live';
export interface BotTotals {
  trades: number; finished: number; wins: number; losses: number; open: number; refunds: number; unconfirmed: number; staked: number; net: number;
  win_rate: number | null; lo: number | null; hi: number | null; break_even: number | null; verdict: 'above' | 'below' | 'unclear' | null;
}
export interface BotTrade {
  sig: string; ts: number; account: BotAccount; symbol: string; name: string; side: 'CALL' | 'PUT'; stake: number; payout: number | null; status: string; net: number | null;
  strategy: string; why: string; closed: number | null; confirmed: boolean; setup?: string | null; step?: number | null;
}
export interface BotDecision { sig: string; strategy?: string; ts: number; account: BotAccount; name: string; side: string; action: 'trade' | 'skip'; code: string; why: string; explain: string; note: string }
export interface BotStatus {
  seen: number | null; online: boolean; age?: number; enabled?: boolean; account?: BotAccount; mode?: 'auto' | 'confirm'; killed?: string | null; armed?: boolean; version?: string; text?: string;
  page?: string; balance?: number | null; chart?: number | null;
  pair?: string | null; trend?: number | null; step?: number | null; owed?: number | null;
}
export interface BotOverview {
  now: number; status: BotStatus; account: string; days: number; today: BotTotals; all: BotTotals; by_account: Record<BotAccount, BotTotals>; by_strategy: (BotTotals & { strategy: string })[];
  per_day: { day: string; trades: number; wins: number; net: number }[]; trades: BotTrade[]; decisions: BotDecision[]; skips: { code: string; n: number }[]; taken: number; looked_at: number;
}

/** What each reason code of a skipped signal means, in the words the page shows. Unknown codes (a newer extension) are shown as they are. */
export const CODE_LABELS: Record<string, string> = {
  trade: 'Taken', busy: 'Still busy with the last signal', duplicate: 'Seen already', late: 'Too late to enter', early: 'Not yet time', expired: 'Signal ran out', stopped: 'Bot was stopped', killed: 'Stopped by the kill switch',
  'not-signal': 'Not a trade signal', 'no-side': 'Signal had no side (SKIP)', tier: 'Signal tier not allowed', market: 'Market type not allowed', 'not-allowed': 'Pair not on your list', blocked: 'Pair on your block list',
  payout: 'Payout too low', 'no-strategy': 'No strategy picked', 'paper-live': 'Paper strategy, not for real money', 'muted-live': 'Muted strategy, not for real money', 'strategy-not-bot': 'Strategy not made available to the bot', timeframe: 'Signal is for another chart timeframe', 'no-payout': 'Payout not readable', proof: 'Record not good enough', 'proof-sample': 'Too few settled trades to judge', guard: 'Trading guard said stop',
  'max-trades': 'Daily trade limit', 'max-losses': 'Losing streak limit', 'daily-loss': 'Daily loss limit', 'daily-target': 'Daily profit target reached', cooldown: 'Cooling down after the last trade',
  'account-mismatch': 'Page on the wrong account', 'account-unknown': 'Account not recognised', 'not-armed': 'Live not armed', 'no-balance': 'Balance not known', 'no-advice': 'No money-management advice',
  'advice-stop': 'Money management said stop', 'stake-balance': 'Stake bigger than the balance allows', 'stake-small': 'Stake below the minimum',
  strategy: 'Strategy not followed by this account', 'unconfirmed-by-user': 'You did not press Take trade', 'user-skip': 'You skipped it',
};
export function codeLabel(code: string): string {
  if (CODE_LABELS[code]) return CODE_LABELS[code];
  if (code.startsWith('failed-')) return `Could not place it (${code.slice(7) || 'page'})`;
  return code.replace(/-/g, ' ');
}

/** Tone of a reason: taken is good, a safety stop is a warning, everything else is plain information. */
export function codeTone(code: string, action: string): 'up' | 'warn' | 'down' | 'mut' {
  if (action === 'trade') return 'up';
  if (code.startsWith('failed-')) return 'down';
  return ['killed', 'guard', 'daily-loss', 'max-losses', 'account-mismatch', 'not-armed', 'advice-stop'].includes(code) ? 'warn' : 'mut';
}

export const RANGES: [string, string][] = [['today', 'Today'], ['week', '7 days'], ['month', '30 days'], ['all', 'All']];
const PRESET: Record<string, string> = { today: 'today', week: '7d', month: '30d', all: 'all' };       // the same calendar ranges as My trades (today = since midnight)
/** A `datetime-local` value (the viewer's own clock) in epoch seconds; null when empty or not a date. */
export const fromLocal = (s: string): number | null => { const t = s ? new Date(s).getTime() : NaN; return Number.isFinite(t) ? Math.floor(t / 1000) : null; };
/** What the report is asked for: the From / To picked by hand (either may be left empty; the whole To minute counts), else the quick choice. */
export function periodSpan(range: string, from: string, to: string, now: Date = new Date()): RangeSpan {
  if (!from && !to) return rangeOf(PRESET[range] ?? 'all', now);
  const end = fromLocal(to);
  return { from: fromLocal(from), to: end === null ? null : end + 60 };
}
export const periodQuery = (s: RangeSpan): string => (s.from ? `&since=${s.from}` : '') + (s.to ? `&until=${s.to}` : '');
const shortTime = (s: string) => new Date(s).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
export const periodLabel = (range: string, from: string, to: string): string =>
  (from || to ? `${from ? shortTime(from) : 'start'} – ${to ? shortTime(to) : 'now'}` : RANGES.find(([k]) => k === range)?.[1] ?? '');

/** One honest sentence about a record: a win rate is only a finding when its whole 95% range is on one side of break-even. */
export function verdictText(t: BotTotals | undefined): string {
  if (!t || !t.finished) return 'No finished trades yet, so there is nothing to judge.';
  const pc = (x: number | null) => (x === null ? '–' : `${(x * 100).toFixed(1)}%`);
  const need = t.break_even === null ? '' : ` Break-even at this payout is ${pc(t.break_even)}.`;
  const range = t.lo !== null && t.hi !== null ? ` (95% range ${pc(t.lo)} to ${pc(t.hi)})` : '';
  if (t.verdict === 'above') return `Won ${pc(t.win_rate)} of ${t.finished}${range}: the whole range is above break-even.${need}`;
  if (t.verdict === 'below') return `Won ${pc(t.win_rate)} of ${t.finished}${range}: the whole range is below break-even, so this loses money over time.${need}`;
  return `Won ${pc(t.win_rate)} of ${t.finished}${range}: too few trades to tell if that beats break-even.${need} A small sample can look good or bad by luck.`;
}

/** What the bot is doing, from its last report. */
export function botState(s: BotStatus | undefined): { tone: 'up' | 'warn' | 'down' | 'mut'; label: string; detail: string } {
  if (!s || s.seen === null) return { tone: 'mut', label: 'NEVER CONNECTED', detail: 'The bot extension has not reported yet.' };
  if (!s.online) return { tone: 'mut', label: 'OFFLINE', detail: 'No report from the extension lately. Open Quotex in the browser that has it.' };
  const acct = (s.account ?? 'demo').toUpperCase();
  if (s.killed) return { tone: 'down', label: 'STOPPED', detail: s.killed };
  if (!s.enabled) return { tone: 'warn', label: 'IDLE', detail: `Connected, set to the ${acct} account, not running.` };
  return { tone: s.account === 'live' ? 'down' : 'up', label: `RUNNING · ${acct}`, detail: s.mode === 'auto' ? 'Automatic: it places trades without asking.' : 'It asks you before each trade.' };
}

/** The bar width of a day's result against the biggest absolute day, 0..100. */
export const barWidth = (net: number, max: number): number => (max > 0 ? Math.min(100, Math.round((Math.abs(net) / max) * 100)) : 0);
