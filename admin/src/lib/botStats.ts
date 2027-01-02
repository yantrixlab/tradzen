/** The Bot page's analytics: the shape backend/app/botstats.py answers with, and the pure helpers that word and draw it (unit-tested in botStats.test.ts). */

export interface Group {
  entries: number; wins: number; losses: number; draws: number; win_rate: number | null; lo: number | null; hi: number | null; break_even: number | null;
  verdict: 'above' | 'below' | 'unclear' | null; staked: number; net: number;
}
export type Keyed = Group & { key: string };
export interface StreakSide { max: number; min: number; avg: number; median: number; count: number }
export interface Streak { len: number; from: number; to: number; pairs: string[]; first_stake: number; max_stake: number; net: number }
export interface Streaks {
  win: StreakSide; loss: StreakSide; histogram: { len: number; win: number; loss: number }[]; series: [number, number][]; longest_win: Streak[]; longest_loss: Streak[];
  loss_costs: { len: number; count: number; total: number; min: number; avg: number; max: number; max_stake: number }[];
  loss_runs?: [number, number, number][];          // every losing run: its length, what it lost, when it began
}
export interface ClickRun { kind: 'win' | 'loss'; len: number; entries: number; from: number; to: number; stake_min: number; stake_max: number; net: number }
export interface Spread { max: number; min: number; avg: number; median: number }
export interface Report {
  source: 'bot' | 'quotex'; now: number; counts: { clicks: number; entries: number; open: number; unconfirmed: number };
  kpi: null | (Group & {
    profit_factor: number | null; expectancy: number; max_drawdown: number; lowest: { t: number; net: number } | null; from: number; to: number;
    best: { net: number; stake: number; name: string; t: number } | null; current: { kind: 'win' | 'loss'; n: number } | null;
  });
  equity: [number, number][]; streaks: Streaks; raw_streaks: Streaks | null; raw_runs?: ClickRun[]; after_losses: { k: number; n: number; wins: number }[];
  stakes: { base: number; bands: (Group & { from: number; to: number | null })[]; flat_net: number; recovery: { losses: number; bigger: number; ratio: number | null } };
  pairs: (Keyed & { max_win: number; max_loss: number; max_stake: number })[];
  days: (Group & { day: string; clicks: number; max_win: number; max_loss: number })[];
  hours: (Group & { hour: number })[]; cells: (Group & { dow: number; hour: number })[];
  sides: Keyed[]; expiry: Keyed[]; delay: Keyed[]; trend: Keyed[]; setups: Keyed[]; steps: Keyed[]; strategies: Keyed[];
  values: { stake: Spread | null; win: Spread | null; loss: Spread | null; payout: Spread | null };
}

export const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
export const SIDE_NAME: Record<string, string> = { CALL: 'Up (CALL)', PUT: 'Down (PUT)' };
export const SETUP_NAME: Record<string, string> = {
  zone: 'Zone answered', turn: 'Turn at a level', lower: 'Lower high / low broken', pin: 'Pin bar filled', fill: 'Candle or swing filled', swing: 'Swing level answered',
  follow: 'Trend answers a fill', held: 'Level held', retest: 'Level retested', bounce: 'Bounce failed', taken: 'Bounce taken back', rejected: 'Rejected at a zone',
  momentum: 'Momentum off a zone', grip: 'Buyers / sellers took over', edge: 'Edge of a sideways box', wick: 'Long wick (3× the body)', broke: 'Broke a weak candle at a turn',
  line: 'Turned to follow the average line',
  'trap-creep': 'Trap: break, then a better price', 'trap-reclaim': 'Trap: line taken back', 'trap-tried': 'Trap: line broken at last', 'trap-retest': 'Trap: retest',
  'trap-surge': 'Trap: with a strong push', 'trap-weak': 'Trap: through a level after a weak bounce', 'trap-bounce': 'Trap: rejection at a line, with the trend', 'trap-follow': 'Trap: continuation after a pull-back',
  'trap-push': 'Trap: second push at a line', 'trap-big': 'Trap: big candle at a line', 'trap-reject': 'Trap: thrown back off a line',
  'trap-doji': 'Trap: doji on a line', 'trap-short': 'Trap: turned back short of a line', 'trap-turnback': 'Trap: reversal offered after a long move',
};
export const stepName = (key: string): string => (key === '0' ? 'First stake' : `Recovery step ${key}`);

/** 100 to 250, up to 100, over 5,000: the words of a stake band. */
export function bandName(from: number, to: number | null): string {
  const n = (x: number) => x.toLocaleString(undefined, { maximumFractionDigits: 2 });
  if (from <= 0) return `Up to ${n(to ?? 0)}`;
  return to === null ? `Over ${n(from)}` : `${n(from)} to ${n(to)}`;
}

/** A sample too small to say anything: the page marks it rather than ranking it. */
export const FEW = 30;

const pc = (x: number | null) => (x === null ? '–' : `${(x * 100).toFixed(1)}%`);

export interface Insight { tone: 'up' | 'down' | 'warn' | 'mut'; title: string; text: string }

/** What stands out in a report, in plain sentences. Only things the numbers support: a group needs FEW trades before it is compared. money() formats an amount. */
export function insights(r: Report, money: (x: number, sign?: boolean) => string): Insight[] {
  const k = r.kpi, out: Insight[] = [];
  if (!k) return out;
  if (k.win_rate !== null && k.break_even !== null) {
    out.push(k.verdict === 'above' ? { tone: 'up', title: 'Above break-even', text: `${pc(k.win_rate)} won against ${pc(k.break_even)} needed, and the whole 95% range (${pc(k.lo)} to ${pc(k.hi)}) is above it.` }
      : k.verdict === 'below' ? { tone: 'down', title: 'Below break-even', text: `${pc(k.win_rate)} won against ${pc(k.break_even)} needed. The whole 95% range (${pc(k.lo)} to ${pc(k.hi)}) is below it, so this loses over time.` }
        : { tone: 'warn', title: 'Not yet decided', text: `${pc(k.win_rate)} won against ${pc(k.break_even)} needed. The 95% range (${pc(k.lo)} to ${pc(k.hi)}) covers break-even, so it could be luck either way.` });
  }
  if (r.stakes.base > 0) {
    const flat = r.stakes.flat_net;
    out.push({ tone: flat >= 0 ? 'up' : 'down', title: 'With one stake size', text: `Had every trade been ${money(r.stakes.base)}, the same results would total ${money(flat, true)} (actual ${money(k.net, true)}).` });
  }
  if (k.best && (k.net - k.best.net < 0 !== k.net < 0 || k.best.net >= Math.abs(k.net) / 4)) out.push({ tone: 'warn', title: 'One trade changed the total', text: `The largest win, ${money(k.best.net)} on a ${money(k.best.stake)} stake (${k.best.name}), moves the result a lot: without it the net would be ${money(k.net - k.best.net, true)}.` });
  const three = r.after_losses.find((x) => x.k === 3);
  if (three && three.n >= FEW && k.win_rate !== null) out.push({ tone: 'mut', title: 'After three losses', text: `The next trade won ${three.wins} of ${three.n} (${pc(three.wins / three.n)}), against ${pc(k.win_rate)} overall. A losing run does not make a win due.` });
  if (r.streaks.loss.max >= 4) {
    const worst = [...r.streaks.longest_loss].sort((a, b) => a.net - b.net)[0];
    out.push({ tone: 'down', title: 'Costliest losing run', text: `${worst.len} losses in a row on ${worst.pairs.join(', ')} lost ${money(-worst.net)}, with stakes up to ${money(worst.max_stake)}.` });
  }
  const rated = r.pairs.filter((p) => p.entries >= FEW);
  if (rated.length > 1) {
    const best = rated[0], worst = rated[rated.length - 1];
    out.push({ tone: 'mut', title: 'Pairs', text: `Best: ${best.key} ${money(best.net, true)} (${pc(best.win_rate)} of ${best.entries}). Weakest: ${worst.key} ${money(worst.net, true)} (${pc(worst.win_rate)} of ${worst.entries}). Pairs under ${FEW} trades are left out.` });
  }
  const [a, b] = [r.trend.find((g) => g.key === 'With the trend'), r.trend.find((g) => g.key === 'Against the trend')];
  if (a && b && a.entries >= FEW && b.entries >= FEW) out.push({ tone: 'mut', title: 'Trend', text: `With the trend ${pc(a.win_rate)} won (${a.entries} trades), against it ${pc(b.win_rate)} (${b.entries}).` });
  return out;
}

/** Round steps for a value axis from lo to hi (zero is always on it when the range crosses it). */
export function ticks(lo: number, hi: number, want = 4): number[] {
  if (!(hi > lo)) return [lo];
  const rough = (hi - lo) / want, mag = 10 ** Math.floor(Math.log10(rough)), step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= rough) ?? 10 * mag;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) out.push(Math.round(v / step) * step || 0);
  return out;
}

/** 12,500 -> 12.5k: what fits on an axis. */
export const short = (v: number): string => (Math.abs(v) >= 1000 ? `${+(v / 1000).toFixed(1)}k` : `${+v.toFixed(Math.abs(v) < 10 ? 2 : 0)}`);
