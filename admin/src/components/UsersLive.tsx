import { CSSProperties } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import { ago, dateTime } from '../format';
import { currencySymbol, formatMoney, HIDDEN_AMOUNT, useAmountsVisible } from '../hooks';
import { Balances, LiveCounts, liveState, LiveView, sortLive, todayLine } from '../lib/userWatch';
import { Badge, Card, ErrorBox, Spinner, Stat } from './ui';

/** Money in one user's own currency (their account need not be in yours), hidden when you have hidden amounts. */
export function useMoneyFor() {
  const [visible] = useAmountsVisible();
  return (c: Balances['currency'] | undefined) => (x: number | null | undefined, sign = false) =>
    (visible || x === null || x === undefined ? formatMoney(x, currencySymbol(c ?? undefined), sign, c?.code) : HIDDEN_AMOUNT);
}
const net = (v: number) => (v > 0 ? 'text-up' : v < 0 ? 'text-down' : 'text-mut');

/** Every user right now (admins only: the server refuses everyone else). Shared by the Users and the Bot page. */
export const useUsersLive = () => useQuery({ queryKey: ['users-live'], queryFn: () => api<LiveView>(`/api/users/live?tz=${-new Date().getTimezoneOffset()}`), refetchInterval: 5000, placeholderData: (p: LiveView | undefined) => p });

/** The four counts over all users. */
export function LiveCards({ counts: c }: { counts: LiveCounts }) {
  return (
    <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4" aria-live="polite">
      <Stat label="Online now" value={c.online} tone={c.online ? 'up' : undefined} sub={`of ${c.users} account${c.users === 1 ? '' : 's'}`} />
      <Stat label="Bot open" value={c.bot_open} sub="the panel is on their Quotex page" />
      <Stat label="Trading with the bot" value={c.trading} tone={c.trading ? 'warn' : undefined} sub={`${c.trading_live} real · ${c.trading_demo} demo`} />
      <Stat label="Bot trades today" value={c.trades_today} sub={`${c.wins_today} won · ${c.losses_today} lost`} />
    </div>
  );
}

/** Who is on right now: the counts, then every user with what they are doing, their balances and today's bot trades. */
export default function UsersLive({ onReport }: { onReport: (id: number) => void }) {
  const q = useUsersLive();
  const moneyFor = useMoneyFor();
  if (q.isError && !q.data) return <ErrorBox error={q.error} />;
  if (!q.data) return <Spinner />;
  const { counts: c, users, now } = q.data;
  return (
    <>
      <div className="mb-3"><LiveCards counts={c} /></div>
      <Card title="Live now" right={<span className="note">updates every 5 seconds</span>} className="mb-4 max-md:!border-0 max-md:!bg-transparent max-md:!p-0">
        <div className="overflow-x-auto max-md:overflow-visible">
          <table className="w-full stack text-sm">
            <thead><tr>{['User', 'Now', 'Pair', 'Real balance', 'Demo balance', 'Bot trades today', 'Last seen', ''].map((h) => <th key={h} className="th">{h}</th>)}</tr></thead>
            <tbody>{sortLive(users).map((u) => {
              const st = liveState(u), money = moneyFor(u.balances?.currency);
              const rows = (['live', 'demo'] as const).map((a) => ({ a, t: todayLine(u.today?.[a]) })).filter((r) => r.t);
              return (
                <tr key={u.id}>
                  <td className="td stack-head whitespace-nowrap"><span className="font-medium">{u.username}</span>{!u.active && <span className="ml-2"><Badge tone="down">OFF</Badge></span>}
                    {!u.bot_allowed && <span className="ml-2"><Badge tone="mut" title="The Bot feature is switched off for this account">BOT OFF</Badge></span>}</td>
                  <td className="td whitespace-nowrap" data-label="Now">
                    <span className="inline-flex items-center gap-1.5">
                      {u.trading && <span className="bot-dot" style={{ background: '#3ddc1f', '--ping': 'rgba(61,220,31,.6)' } as CSSProperties} aria-hidden="true" />}
                      <Badge tone={st.tone}>{st.label}</Badge>
                    </span>
                    {u.bot_open && u.bot.killed && <div className="note text-down">stopped: {u.bot.killed}</div>}</td>
                  <td className="td" data-label="Pair">{u.bot_open && u.bot.pair ? u.bot.pair : <span className="note">–</span>}</td>
                  <td className="td tabular-nums" data-label="Real balance" title={u.balances?.live_at ? `seen ${dateTime(u.balances.live_at)}` : ''}>{money(u.balances?.live)}</td>
                  <td className="td tabular-nums" data-label="Demo balance" title={u.balances?.demo_at ? `seen ${dateTime(u.balances.demo_at)}` : ''}>{money(u.balances?.demo)}</td>
                  <td className="td whitespace-nowrap" data-label="Bot trades today">{rows.length === 0 ? <span className="note">none</span> : rows.map(({ a, t }) => (
                    <div key={a}><span className="note">{a === 'live' ? 'Real' : 'Demo'} </span>{t!.text} <span className={`font-semibold tabular-nums ${net(t!.net)}`}>{money(t!.net, true)}</span></div>))}</td>
                  <td className="td whitespace-nowrap text-mut" data-label="Last seen">{u.online ? 'now' : u.last_seen ? ago(u.last_seen, now) : 'never'}</td>
                  <td className="td stack-full text-right"><button type="button" className="btn btn-sm" onClick={() => onReport(u.id)} aria-label={`Report of ${u.username}`}>Report</button></td>
                </tr>);
            })}</tbody>
          </table>
        </div>
      </Card>
    </>
  );
}
