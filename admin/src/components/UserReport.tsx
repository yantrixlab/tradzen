import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import { ago, dateTime } from '../format';
import { botState, codeLabel } from '../lib/bot';
import { UserReportData } from '../lib/userWatch';
import { DecisionRow, TradeRow } from '../pages/Bot';
import BotReport, { ReportTab } from './BotReport';
import StrategyPanel from './StrategyPanel';
import { BOT_TABS, useBotFilters } from './botFilters';
import { useMoneyFor } from './UsersLive';
import { Badge, Card, DirBadge, Empty, ErrorBox, PageTitle, ResultBadge, Spinner, Stat, Tabs } from './ui';

const net = (v: number) => (v > 0 ? 'text-up' : v < 0 ? 'text-down' : 'text-mut');

/** One user's trading record for the admin: balances, what their bot is doing, the same analysis their Bot page shows, and every trade. Read-only. */
export default function UserReport({ id, onBack, keep = 'userpage' }: { id: number; onBack: () => void; keep?: string }) {
  const moneyFor = useMoneyFor();
  const { source, acct, tab, setTab, period, controls, strategy, setStrategy, strategyQuery } = useBotFilters(keep, 'Real');
  const q = useQuery({
    queryKey: ['user-report', id, source, acct, period.key, strategy], refetchInterval: 10000, placeholderData: (p) => (p?.user.id === id ? p : undefined),
    queryFn: () => api<UserReportData>(`/api/users/${id}/report?source=${source}&account=${acct}${period.query}${strategyQuery}&tz=${-new Date().getTimezoneOffset()}`),
  });
  const back = <button type="button" className="btn btn-sm mb-3" onClick={onBack}>‹ All users</button>;
  if (q.isError && !q.data) return <>{back}<ErrorBox error={q.error} /></>;
  if (!q.data) return <>{back}<Spinner /></>;
  const d = q.data, o = d.overview, money = moneyFor(d.balances.currency), st = botState(o.status), now = d.now;
  // totals of what is counted: the bot's own record, or every order on the Quotex account
  const total = d.report.kpi;

  return (
    <>
      {back}
      <PageTitle title={d.user.username} sub="This user's trading record, as their own extension reported it. You can only look; nothing here changes their account."
        right={controls} />

      <div className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-line bg-panel p-3 text-sm" aria-live="polite">
        {!d.bot_allowed && <Badge tone="down">BOT SWITCHED OFF</Badge>}
        <Badge tone={st.tone}>{st.label}</Badge>
        <span>{st.detail}</span>
        {o.status.online && o.status.pair && <Badge tone="acc">{o.status.pair}</Badge>}
        {o.status.seen && <span className="note ml-auto">last report {ago(o.status.seen, now)}{o.status.version ? ` · v${o.status.version}` : ''}</span>}
      </div>

      <div className="mb-4 grid grid-cols-2 gap-2.5 lg:grid-cols-5">
        <Stat label="Real balance" value={money(d.balances.live)} sub={d.balances.live_at ? `seen ${ago(d.balances.live_at, now)}` : 'not seen yet'} />
        <Stat label="Demo balance" value={money(d.balances.demo)} sub={d.balances.demo_at ? `seen ${ago(d.balances.demo_at, now)}` : 'not seen yet'} />
        <Stat label={`Net · ${period.label}`} value={total ? <span className={net(total.net)}>{money(total.net, true)}</span> : '–'} sub={source === 'bot' ? 'bot trades' : 'all Quotex trades'} />
        <Stat label="Win rate" value={total?.win_rate != null ? `${(total.win_rate * 100).toFixed(1)}%` : '–'} sub={total ? `${total.wins} won · ${total.losses} lost` : 'no finished trade'} />
        <Stat label="Bot trades today" value={o.today.trades} sub={o.today.trades ? <>{o.today.wins}W · {o.today.losses}L · <span className={net(o.today.net)}>{money(o.today.net, true)}</span></> : 'none'} />
      </div>
      {acct === 'all' && total && <p className="note mb-3">Demo and real money are added together here; pick an account to see one.</p>}

      {source === 'bot' && <div className="mb-4"><StrategyPanel rows={o.by_strategy} value={strategy} onChange={setStrategy} money={money} /></div>}

      <Tabs tabs={BOT_TABS.map(([key, label]) => ({ key, label: key === 'activity' ? 'Trades' : label }))} value={tab} onChange={setTab} />
      {tab !== 'activity' && <BotReport r={d.report} tab={tab as ReportTab} money={money} />}

      {tab === 'activity' && source === 'bot' && (
        <div className="grid gap-4 2xl:grid-cols-2">
          <Card title="Bot trades" right={<span className="note">{o.trades.length ? `latest ${o.trades.length} · open one for the reason` : ''}</span>}>
            {o.trades.length === 0 ? <Empty>No bot trade in this period.</Empty> : <div>{o.trades.map((t) => <TradeRow key={t.sig} t={t} money={money} now={now} uid={id} />)}</div>}
          </Card>
          <Card title="Decisions" right={<span className="note">{o.looked_at ? `${o.taken} taken of ${o.looked_at} signals` : ''}</span>}>
            {o.decisions.length === 0 ? <Empty>No signal looked at in this period.</Empty> : (
              <>
                {o.skips.length > 0 && <p className="note mb-2">Skipped most for: {o.skips.slice(0, 3).map((s) => `${codeLabel(s.code)} (${s.n})`).join(' · ')}</p>}
                <div>{o.decisions.map((x) => <DecisionRow key={`${x.sig}|${x.code}|${x.ts}`} d={x} now={now} uid={id} />)}</div>
              </>
            )}
          </Card>
        </div>
      )}

      {tab === 'activity' && source === 'quotex' && d.quotex && (
        <Card title="Quotex trades" right={<span className="note">{d.quotex.total ? `latest ${d.quotex.rows.length} of ${d.quotex.total}` : ''}</span>}>
          {d.quotex.rows.length === 0 ? <Empty>No Quotex trade seen in this period.</Empty> : (
            <div className="overflow-x-auto max-md:overflow-visible"><table className="w-full stack text-sm">
              <thead><tr>{['Opened', 'Account', 'Pair', 'Direction', 'Stake', 'Payout', 'Result', 'Profit / loss'].map((h) => <th key={h} className="th">{h}</th>)}</tr></thead>
              <tbody>{d.quotex.rows.map((t) => (
                <tr key={t.id}>
                  <td className="td whitespace-nowrap text-mut" data-label="Opened">{t.t ? dateTime(t.t) : '–'}</td>
                  <td className="td" data-label="Account"><Badge tone={t.is_demo ? 'warn' : 'down'}>{t.is_demo ? 'DEMO' : 'REAL'}</Badge></td>
                  <td className="td stack-head" data-label="Pair">{t.name}</td>
                  <td className="td" data-label="Direction">{t.direction === 'CALL' || t.direction === 'PUT' ? <DirBadge dir={t.direction} /> : '–'}</td>
                  <td className="td tabular-nums" data-label="Stake">{money(t.amount)}</td>
                  <td className="td tabular-nums text-mut" data-label="Payout">{t.payout ? `${t.payout}%` : '–'}</td>
                  <td className="td" data-label="Result"><ResultBadge status={t.status} /></td>
                  <td className={`td font-semibold tabular-nums ${net(t.profit ?? 0)}`} data-label="Profit / loss">{money(t.profit, true)}</td>
                </tr>))}</tbody>
            </table></div>
          )}
        </Card>
      )}
    </>
  );
}
