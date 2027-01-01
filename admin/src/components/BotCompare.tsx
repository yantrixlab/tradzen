import { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import { CompareData, CompareUser, matrix, mergeTrades, Row, strategyTogether, together } from '../lib/botCompare';
import { SETUP_NAME, SIDE_NAME, stepName, WEEKDAYS } from '../lib/botStats';
import { botState } from '../lib/bot';
import { TradeRow } from '../pages/Bot';
import { BOT_TABS, useBotFilters } from './botFilters';
import StrategyPanel from './StrategyPanel';
import { useMoneyFor } from './UsersLive';
import { Badge, Card, Empty, ErrorBox, PageTitle, Spinner, Tabs } from './ui';

const pc = (x: number | null | undefined) => (x === null || x === undefined ? '–' : `${(x * 100).toFixed(1)}%`);
const tone = (v: number) => (v > 0 ? 'text-up' : v < 0 ? 'text-down' : 'text-mut');
const dayName = (d: string) => `${WEEKDAYS[(new Date(`${d}T12:00:00`).getDay() + 6) % 7]} ${d.slice(5)}`;

function Table({ head, children }: { head: ReactNode[]; children: ReactNode }) {
  return (
    <div className="overflow-x-auto"><table className="w-full text-sm">
      <thead><tr>{head.map((h, i) => <th key={i} className="th whitespace-nowrap">{h}</th>)}</tr></thead>
      <tbody>{children}</tbody>
    </table></div>
  );
}

/** A pair / setup / hour ... against every account: each cell is that account's win rate and what it won and lost there. */
function Matrix({ title, rows, users, name = (k: string) => k, money }: { title: string; rows: Row[]; users: CompareUser[]; name?: (k: string) => string; money: ReturnType<typeof useMoneyFor> }) {
  return (
    <Card title={title} className="mb-4">
      {rows.length === 0 ? <Empty>No finished trade to compare here in this period.</Empty> : (
        <Table head={['', ...users.map((u) => u.username)]}>
          {rows.map((r) => (
            <tr key={r.key}>
              <td className="td font-medium">{name(r.key)}</td>
              {r.cells.map((g, i) => (
                <td key={users[i].id} className="td whitespace-nowrap tabular-nums">
                  {!g ? <span className="text-mut">–</span> : <>
                    <b>{pc(g.win_rate)}</b> <span className="note">{g.wins}W · {g.losses}L</span>
                    <div className={`text-xs ${tone(g.net)}`}>{money(users[i].balances.currency)(g.net, true)}</div>
                  </>}
                </td>
              ))}
            </tr>
          ))}
        </Table>
      )}
    </Card>
  );
}

/** For the admin: every account's bot performance side by side, under the same filters as one account's report. */
export default function BotCompare({ onOpen }: { onOpen: (id: number) => void }) {
  const money = useMoneyFor();
  const { source, acct, tab, setTab, period, controls, strategy, setStrategy, strategyQuery } = useBotFilters('botpage');
  const q = useQuery({
    queryKey: ['users-compare', source, acct, period.key, strategy], refetchInterval: 15000, placeholderData: (p: CompareData | undefined) => p,
    queryFn: () => api<CompareData>(`/api/users/compare?source=${source}&account=${acct}${period.query}${strategyQuery}&tz=${-new Date().getTimezoneOffset()}`),
  });
  const title = <PageTitle title="All accounts" sub="Every account's record side by side, as their own extensions reported it. You can only look; click an account to open everything it has." right={controls} />;
  if (q.isError && !q.data) return <>{title}<ErrorBox error={q.error} /></>;
  if (!q.data) return <>{title}<Spinner /></>;
  const users = [...q.data.users].sort((a, b) => (b.kpi?.entries ?? 0) - (a.kpi?.entries ?? 0) || a.username.localeCompare(b.username));
  const all = together(users), trades = mergeTrades(users);
  const show = (key: string) => tab === 'full' || tab === key;
  const who = (u: CompareUser) => <button type="button" className="font-semibold underline" onClick={() => onOpen(u.id)}>{u.username}</button>;

  return (
    <>
      {title}
      {source === 'bot' && <div className="mb-4"><StrategyPanel rows={strategyTogether(users.map((u) => u.by_strategy ?? []))} value={strategy} onChange={setStrategy} /></div>}
      <Tabs tabs={BOT_TABS.map(([key, label]) => ({ key, label: key === 'activity' ? 'Trades' : label }))} value={tab} onChange={setTab} />
      {users.length === 0 ? <Empty>No account has connected a bot yet.</Empty> : (
        <>
          {show('overview') && (
            <Card title="Performance" right={<span className="note">{period.label}</span>} className="mb-4">
              <Table head={['Account', 'Now', 'Trades', 'Won / lost', 'Win rate', 'Needed', 'Net', 'Staked', 'Signals taken']}>
                {users.map((u) => {
                  const k = u.kpi, m = money(u.balances.currency), st = botState(u.status);
                  return (
                    <tr key={u.id}>
                      <td className="td">{who(u)}</td>
                      <td className="td"><Badge tone={st.tone}>{st.label}</Badge></td>
                      <td className="td tabular-nums">{k?.entries ?? 0}</td>
                      <td className="td tabular-nums">{k ? `${k.wins} / ${k.losses}` : '–'}</td>
                      <td className={`td font-semibold tabular-nums ${k?.verdict === 'above' ? 'text-up' : k?.verdict === 'below' ? 'text-down' : ''}`}>{pc(k?.win_rate)}</td>
                      <td className="td tabular-nums text-mut">{pc(k?.break_even)}</td>
                      <td className={`td font-semibold tabular-nums ${tone(k?.net ?? 0)}`}>{k ? m(k.net, true) : '–'}</td>
                      <td className="td tabular-nums">{k ? m(k.staked) : '–'}</td>
                      <td className="td tabular-nums text-mut">{u.taken} of {u.looked_at}</td>
                    </tr>
                  );
                })}
                <tr className="border-t-2 border-line">
                  <td className="td font-semibold">All together</td><td className="td" />
                  <td className="td tabular-nums">{all.entries}</td><td className="td tabular-nums">{all.wins} / {all.losses}</td><td className="td font-semibold tabular-nums">{pc(all.win_rate)}</td>
                  <td className="td" /><td className="td note" colSpan={2}>money is not added up across accounts</td><td className="td tabular-nums text-mut">{all.taken} of {all.looked_at}</td>
                </tr>
              </Table>
              {acct === 'all' && <p className="note mt-2">Demo and real money are added together within each account; pick an account type to see one.</p>}
            </Card>
          )}
          {show('streaks') && (
            <Card title="Streaks" className="mb-4">
              <Table head={['Account', 'Longest winning run', 'Longest losing run', 'Running now', 'Largest fall from a high']}>
                {users.map((u) => (
                  <tr key={u.id}>
                    <td className="td">{who(u)}</td>
                    <td className="td tabular-nums text-up">{u.streaks?.win ?? '–'}</td>
                    <td className="td tabular-nums text-down">{u.streaks?.loss ?? '–'}</td>
                    <td className="td tabular-nums">{u.kpi?.current ? `${u.kpi.current.n} ${u.kpi.current.kind === 'win' ? 'won' : 'lost'}` : '–'}</td>
                    <td className="td tabular-nums">{u.kpi ? money(u.balances.currency)(u.kpi.max_drawdown) : '–'}</td>
                  </tr>
                ))}
              </Table>
            </Card>
          )}
          {show('stakes') && (
            <>
              <Card title="Stakes" className="mb-4">
                <Table head={['Account', 'Usual first stake', 'Per trade, on average', 'Won for each lost', 'Balance: demo', 'Balance: real']}>
                  {users.map((u) => {
                    const m = money(u.balances.currency);
                    return (
                      <tr key={u.id}>
                        <td className="td">{who(u)}</td>
                        <td className="td tabular-nums">{u.usual_stake ? m(u.usual_stake) : '–'}</td>
                        <td className={`td tabular-nums ${tone(u.kpi?.expectancy ?? 0)}`}>{u.kpi ? m(u.kpi.expectancy, true) : '–'}</td>
                        <td className="td tabular-nums">{u.kpi?.profit_factor ?? '–'}</td>
                        <td className="td tabular-nums">{m(u.balances.demo)}</td>
                        <td className="td tabular-nums">{m(u.balances.live)}</td>
                      </tr>
                    );
                  })}
                </Table>
              </Card>
              <Matrix title="By recovery (MTG) step" rows={matrix(users, (u) => u.steps, undefined, (a, b) => Number(a) - Number(b))} users={users} name={stepName} money={money} />
            </>
          )}
          {show('pairs') && <Matrix title="By pair" rows={matrix(users, (u) => u.pairs)} users={users} money={money} />}
          {show('time') && (
            <>
              <Matrix title="By day" rows={matrix(users, (u) => u.days, (g) => g.day, (a, b) => b.localeCompare(a))} users={users} name={dayName} money={money} />
              <Matrix title="By hour of the day" rows={matrix(users, (u) => u.hours, (g) => String(g.hour).padStart(2, '0'), (a, b) => a.localeCompare(b))} users={users} name={(h) => `${h}:00`} money={money} />
            </>
          )}
          {show('setups') && (
            <>
              <Matrix title="Which setup gave the signal" rows={matrix(users, (u) => u.setups)} users={users} name={(k) => SETUP_NAME[k] ?? k} money={money} />
              <Matrix title="Up or down" rows={matrix(users, (u) => u.sides)} users={users} name={(k) => SIDE_NAME[k] ?? k} money={money} />
              <Matrix title="With or against the trend" rows={matrix(users, (u) => u.trend)} users={users} money={money} />
              <Matrix title="By strategy" rows={matrix(users, (u) => u.strategies)} users={users} money={money} />
            </>
          )}
          {tab === 'activity' && (
            <Card title="Bot trades of all accounts" right={<span className="note">{trades.length ? `latest ${trades.length} · open one for the reason and its chart` : ''}</span>}>
              {trades.length === 0 ? <Empty>No bot trade in this period.</Empty>
                : <div>{trades.map((t) => <TradeRow key={`${t.uid}-${t.sig}`} t={t} money={money(users.find((u) => u.id === t.uid)!.balances.currency)} now={q.data.now} uid={t.uid} who={t.username} />)}</div>}
            </Card>
          )}
        </>
      )}
    </>
  );
}
