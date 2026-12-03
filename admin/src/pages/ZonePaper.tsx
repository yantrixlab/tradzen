import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import { ago, dateTime, pct } from '../format';
import { Badge, Card, Empty, ErrorBox, PageTitle, Spinner, Stat } from '../components/ui';

interface Block { decided: number; wins: number; losses: number; flat: number; pending: number; rate: number | null; low: number | null; high: number | null; avg_payout: number | null; break_even: number; units: number }
interface Trade { symbol: string; side: number; touch_ts: number; entry_ts: number | null; entry: number | null; exit: number | null; result: string; payout: number | null; payout_ok: number }
interface Survey { days: number; needed_days: number; pairs_ok: number; pairs_needed: number; share_needed: number; gate: string;
  pairs: { symbol: string; samples: number; share_good: number | null; share_open: number | null; avg_payout: number | null }[] }
interface ZonePaperStatus {
  enabled: boolean; started: number | null; verdict: string; min_payout: number; window_utc: [number, number]; counted: Block; all_trades: Block; not_counted: number;
  checkpoints: { trades: number; wins: number | null; kill_at: number; killed: boolean | null }[]; survey: Survey; by_pair: Record<string, Block>; by_hour: Record<string, Block>;
  recent: Trade[]; last_scan: { at?: number; candles?: number; candidates?: number; added?: number; settled?: number; skipped?: string }; error: string | null;
}

const VERDICT: Record<string, { tone: string; label: string; text: string }> = {
  collecting: { tone: 'mut', label: 'COLLECTING', text: 'Not enough settled trades yet to say anything. This is normal for the first weeks.' },
  'on track': { tone: 'warn', label: 'ON TRACK', text: 'Above every kill line so far. 300 trades can reject the idea but cannot prove it: only 600 settled trades with the range above break-even count as supported.' },
  supported: { tone: 'up', label: 'SUPPORTED', text: '600+ settled trades and the 95% range is above break-even at the real payout. It may become a paper lane; sending it to users is a separate decision.' },
  killed: { tone: 'down', label: 'KILLED', text: 'The win count fell to or below a pre-set kill line. The lead is dropped: shown as no lift.' },
  untradeable: { tone: 'down', label: 'UNTRADEABLE', text: 'In the 10-day survey the broker was not open and paying enough in the evening window on enough pairs. The rule cannot earn there.' },
};
const GATE: Record<string, { tone: string; label: string }> = { collecting: { tone: 'mut', label: 'SURVEY RUNNING' }, pass: { tone: 'up', label: 'SURVEY PASSED' }, fail: { tone: 'down', label: 'SURVEY FAILED' } };

export default function ZonePaper() {
  const q = useQuery({ queryKey: ['zonepaper'], queryFn: () => api<ZonePaperStatus>('/api/zonepaper'), refetchInterval: 20000 });
  if (q.isLoading) return <Spinner />;
  if (q.error || !q.data) return <ErrorBox error={q.error} />;
  const s = q.data;
  const v = VERDICT[s.verdict] ?? VERDICT.collecting;
  const g = GATE[s.survey.gate] ?? GATE.collecting;
  const c = s.counted;
  const hours = `${String(s.window_utc[0]).padStart(2, '0')}:00 to ${String(s.window_utc[1]).padStart(2, '0')}:00 UTC`;
  const IST = (h: number) => { const m = (h * 60 + 330) % 1440; return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };

  return (
    <>
      <PageTitle title="Evening-window paper test"
        sub={<>The zone rule on the broker's own candles, only when the price touches a zone between {hours} ({IST(s.window_utc[0])} to {IST(s.window_utc[1])} India time). Paper only: no order is placed and no alert is sent. Rules and kill lines were fixed in advance (PLAN-PAPER-TEST.md).</>}
        right={<><Badge tone={v.tone}>{v.label}</Badge><Badge tone={g.tone}>{g.label}</Badge>{!s.enabled && <Badge tone="warn">SWITCHED OFF (QXS_ZONEPAPER)</Badge>}</>} />
      {s.error && <div className="mb-4 rounded-lg border border-down/40 bg-down/10 p-3 text-sm text-down">Last error: {s.error}</div>}
      <p className="mb-4 text-sm text-mut">{v.text} Started {s.started ? dateTime(s.started) : '–'}; last scan {s.last_scan.at ? ago(s.last_scan.at) : 'not yet'}{s.last_scan.skipped ? ` (${s.last_scan.skipped})` : ''}.</p>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title={`Counted trades: broker open and paying ${s.min_payout}% or more at entry`}>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Stat label="Settled" value={c.decided} sub={`${c.wins} wins, ${c.losses} losses${c.flat ? `, ${c.flat} refunds` : ''}${c.pending ? `, ${c.pending} open` : ''}`} />
            <Stat label="Win rate" value={pct(c.rate)} sub={c.low !== null ? `95% range ${pct(c.low)} to ${pct(c.high)}` : 'no trades yet'} tone={c.rate === null ? undefined : c.rate >= c.break_even ? 'up' : 'down'} />
            <Stat label="Break-even" value={pct(c.break_even)} sub={c.avg_payout ? `at the average payout ${c.avg_payout.toFixed(0)}%` : `at ${s.min_payout}%`} />
            <Stat label="Profit (units)" value={c.units.toFixed(1)} sub="1 unit per trade, no martingale" tone={c.units >= 0 ? 'up' : 'down'} />
          </div>
          <div className="mt-3 text-sm text-mut">Not counted (broker closed, paying less, or found too late to know the payout): {s.not_counted} trade{s.not_counted === 1 ? '' : 's'}. Including them the record is {pct(s.all_trades.rate)} of {s.all_trades.decided}.</div>
          <table className="mt-3 w-full"><thead><tr>{['Checkpoint', 'Wins so far', 'Kill if at most', 'Status'].map((h) => <th key={h} className="th">{h}</th>)}</tr></thead>
            <tbody>{s.checkpoints.map((k) => (
              <tr key={k.trades}><td className="td">{k.trades} trades</td><td className="td">{k.wins ?? '–'}</td><td className="td">{k.kill_at} ({pct(k.kill_at / k.trades)})</td>
                <td className="td">{k.killed === null ? <Badge>not reached</Badge> : k.killed ? <Badge tone="down">KILLED</Badge> : <Badge tone="up">above the line</Badge>}</td></tr>))}</tbody></table>
        </Card>

        <Card title={`Stage 0 survey: is the broker open and paying ${s.min_payout}%+ in the window?`}
          right={<span className="text-xs text-mut">{s.survey.days} of {s.survey.needed_days} weekdays sampled</span>}>
          <div className="text-sm text-mut">A pair is usable when it was open, fresh and paying at least {s.min_payout}% for {pct(s.survey.share_needed, 0)} of the window's 5-minute checks. The test goes on only if at least {s.survey.pairs_needed} of 8 pairs are usable after {s.survey.needed_days} weekdays. Now: <b>{s.survey.pairs_ok}</b>.</div>
          <table className="mt-3 w-full"><thead><tr>{['Pair', 'Checks', 'Open', 'Open and paying', 'Avg payout'].map((h) => <th key={h} className="th">{h}</th>)}</tr></thead>
            <tbody>{s.survey.pairs.map((p) => (
              <tr key={p.symbol}><td className="td">{p.symbol}</td><td className="td">{p.samples}</td><td className="td">{pct(p.share_open, 0)}</td>
                <td className="td">{p.share_good === null ? '–' : <Badge tone={p.share_good >= s.survey.share_needed ? 'up' : 'down'}>{pct(p.share_good, 0)}</Badge>}</td>
                <td className="td">{p.avg_payout ? `${p.avg_payout.toFixed(0)}%` : '–'}</td></tr>))}</tbody></table>
        </Card>

        <Card title="By pair (counted trades)">
          <table className="w-full"><thead><tr>{['Pair', 'Settled', 'Wins', 'Win rate'].map((h) => <th key={h} className="th">{h}</th>)}</tr></thead>
            <tbody>{Object.entries(s.by_pair).map(([k, b]) => <tr key={k}><td className="td">{k}</td><td className="td">{b.decided}</td><td className="td">{b.wins}</td><td className="td">{pct(b.rate)}</td></tr>)}</tbody></table>
        </Card>
        <Card title="By hour of the touch (UTC, counted trades)">
          <table className="w-full"><thead><tr>{['Hour', 'India time', 'Settled', 'Wins', 'Win rate'].map((h) => <th key={h} className="th">{h}</th>)}</tr></thead>
            <tbody>{Object.entries(s.by_hour).map(([k, b]) => <tr key={k}><td className="td">{String(k).padStart(2, '0')}:00</td><td className="td">{IST(Number(k))}</td><td className="td">{b.decided}</td><td className="td">{b.wins}</td><td className="td">{pct(b.rate)}</td></tr>)}</tbody></table>
        </Card>
      </div>

      <Card title="Recent paper trades (newest first)" className="mt-4">
        {!s.recent.length ? <Empty>No trade yet. The window is {hours}; a trade appears when the price first touches a valid zone there.</Empty> : (
          <table className="w-full"><thead><tr>{['Touch', 'Pair', 'Side', 'Entry', 'Exit', 'Result', 'Payout', 'Counts'].map((h) => <th key={h} className="th">{h}</th>)}</tr></thead>
            <tbody>{s.recent.map((t) => (
              <tr key={`${t.symbol}-${t.touch_ts}-${t.side}-${t.entry}`}><td className="td">{dateTime(t.touch_ts)}</td><td className="td">{t.symbol}</td><td className="td">{t.side < 0 ? 'SELL' : 'BUY'}</td>
                <td className="td">{t.entry ?? '–'}</td><td className="td">{t.exit ?? '–'}</td>
                <td className="td"><Badge tone={t.result === 'win' ? 'up' : t.result === 'loss' ? 'down' : 'mut'}>{t.result.toUpperCase()}</Badge></td>
                <td className="td">{t.payout ? `${t.payout}%` : '–'}</td><td className="td">{t.payout_ok ? 'yes' : 'no'}</td></tr>))}</tbody></table>
        )}
      </Card>
    </>
  );
}
