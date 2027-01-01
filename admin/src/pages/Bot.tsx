import { CSSProperties, ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { ago, dateTime } from '../format';
import { Link } from 'react-router-dom';
import { useMe, useMoney } from '../hooks';
import { LiveCards, useUsersLive } from '../components/UsersLive';
import { Badge, Card, DirBadge, Empty, ErrorBox, PageTitle, Spinner, Stat, Tabs } from '../components/ui';
import BotReport, { ReportTab } from '../components/BotReport';
import BotCompare from '../components/BotCompare';
import BotTradeChart from '../components/BotTradeChart';
import StrategyPanel from '../components/StrategyPanel';
import UserReport from '../components/UserReport';
import { BOT_TABS, useBotFilters } from '../components/botFilters';
import { usePref } from '../prefs';
import { Report } from '../lib/botStats';
import { botState, BotDecision, BotOverview, BotTrade, codeLabel, codeTone } from '../lib/bot';

/** A section that rises into place, one after another (i = its position); the styles are in index.css. */
const Rise = ({ i, className = '', children }: { i: number; className?: string; children: ReactNode }) => <div className={`bot-rise ${className}`} style={{ '--i': i } as CSSProperties}>{children}</div>;
const resultTone = (s: string) => (s === 'win' ? 'up' : s === 'loss' ? 'down' : s === 'open' ? 'acc' : s === 'refund' ? 'mut' : 'warn');
const acctBadge = (a: string) => <Badge tone={a === 'live' ? 'down' : 'warn'}>{a.toUpperCase()}</Badge>;

/** uid: the account the trade belongs to when it is not yours (admins); who: its name, shown when the list mixes accounts. */
export function TradeRow({ t, money, now, uid, who }: { t: BotTrade; money: (x: number | null | undefined, sign?: boolean) => string; now: number; uid?: number; who?: string }) {
  return (
    <details className="group border-t border-line first:border-t-0">
      <summary className="bot-row flex cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1 rounded-lg px-1 py-2.5 text-sm hover:bg-panel2/60">
        <span className="w-24 shrink-0 text-xs text-mut" title={dateTime(t.ts)}>{ago(t.ts, now)}</span>
        {acctBadge(t.account)}
        <span className="min-w-0 flex-1 truncate font-medium">{who ? <span className="text-mut">{who} · </span> : null}{t.name}{t.strategy ? <span className="note font-normal"> · {t.strategy}</span> : null}</span>
        <DirBadge dir={t.side} />
        <span className="tabular-nums text-mut">{money(t.stake)}</span>
        <Badge tone={resultTone(t.status)}>{t.status.toUpperCase()}</Badge>
        <span className={`w-20 text-right font-semibold tabular-nums ${(t.net ?? 0) > 0 ? 'text-up' : (t.net ?? 0) < 0 ? 'text-down' : 'text-mut'}`}>{t.net === null ? '–' : money(t.net, true)}</span>
        <span className="text-mut transition group-open:rotate-90" aria-hidden="true">›</span>
      </summary>
      <div className="bot-detail space-y-1 px-2 pb-3 pl-6 text-sm text-fg/90">
        <div><span className="text-mut">Why it was taken: </span>{t.why || '–'}</div>
        <div className="note">{t.strategy ? `Strategy ${t.strategy} · ` : ''}payout {t.payout ? `${t.payout}%` : '–'} · opened {dateTime(t.ts)}{t.closed ? ` · settled ${dateTime(t.closed)}` : ''}{t.confirmed ? '' : ' · the broker did not confirm this order'}</div>
        <div className="pt-1"><BotTradeChart sig={t.sig} uid={uid} title={t.name} /></div>
      </div>
    </details>
  );
}

export function DecisionRow({ d, now, uid }: { d: BotDecision; now: number; uid?: number }) {
  return (
    <details className="group border-t border-line first:border-t-0">
      <summary className="bot-row flex cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1 rounded-lg px-1 py-2.5 text-sm hover:bg-panel2/60">
        <span className="w-24 shrink-0 text-xs text-mut" title={dateTime(d.ts)}>{ago(d.ts, now)}</span>
        {acctBadge(d.account)}
        <span className="min-w-0 flex-1 truncate">{d.name || d.sig}{d.strategy ? <span className="note"> · {d.strategy}</span> : null}</span>
        {d.side && <DirBadge dir={d.side} />}
        <Badge tone={codeTone(d.code, d.action)}>{codeLabel(d.code)}</Badge>
        <span className="text-mut transition group-open:rotate-90" aria-hidden="true">›</span>
      </summary>
      <div className="bot-detail space-y-2 px-2 pb-3 pl-6 text-sm">
        <div><span className="text-mut">{d.action === 'trade' ? 'Decision: ' : 'Why not: '}</span>{d.why || '–'}{d.note ? <span className="note"> · {d.note}</span> : null}</div>
        {d.explain && <pre className="whitespace-pre-wrap rounded-lg border border-line bg-panel2/60 p-2.5 font-sans text-[13px] leading-snug text-fg/90">{d.explain}</pre>}
        {d.action === 'trade' && <BotTradeChart sig={d.sig} uid={uid} title={d.name || d.sig} />}
      </div>
    </details>
  );
}

/** For the admin: the four counts over all users, above their own bot's report. */
function EveryoneNow() {
  const q = useUsersLive();
  if (!q.data) return null;          // (a failure here must not take the Bot page with it)
  return (
    <section className="mb-5" aria-label="All users right now">
      <div className="mb-2 flex items-baseline justify-between gap-3">
        <h2 className="text-[11px] font-semibold uppercase tracking-wide text-mut">All users, right now</h2>
        <Link to="/users" className="note underline">See who ›</Link>
      </div>
      <LiveCards counts={q.data.counts} />
      <h2 className="mt-5 text-[11px] font-semibold uppercase tracking-wide text-mut">Your own bot</h2>
    </section>
  );
}

const trendName = (t: number) => (t > 0 ? '▲ Up' : t < 0 ? '▼ Down' : '↔ Not clear');

/** For the admin: whose record the page shows - their own bot, one account, or all accounts side by side. The choice is kept like the other filters. */
export default function Bot() {
  const me = useMe().data?.user;
  return me?.role === 'admin' ? <AdminBot myId={me.id} /> : <MyBot />;
}

function AdminBot({ myId }: { myId: number }) {
  const [who, setWho] = usePref<'me' | 'all' | number>('botpage.who', 'me');
  const users = useUsersLive().data?.users;
  const others = (users ?? []).filter((u) => u.id !== myId);
  const picked = typeof who === 'number' && users && !others.some((u) => u.id === who) ? 'me' : who;       // an account that was removed since
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
        <label className="flex items-center gap-2 font-semibold">Whose bot
          <select className="input !w-auto !py-1.5" value={String(picked)} onChange={(e) => setWho(e.target.value === 'me' || e.target.value === 'all' ? e.target.value : Number(e.target.value))}>
            <option value="me">My bot</option>
            <option value="all">All accounts (compare)</option>
            {others.map((u) => <option key={u.id} value={u.id}>{u.username}</option>)}
            {typeof picked === 'number' && !others.some((u) => u.id === picked) && <option value={picked}>Account {picked}</option>}
          </select>
        </label>
      </div>
      {picked === 'me' ? <MyBot /> : picked === 'all' ? <BotCompare onOpen={(id) => setWho(id === myId ? 'me' : id)} />
        : <UserReport key={picked} id={picked} keep="botpage" onBack={() => setWho('all')} />}
    </>
  );
}

function MyBot() {
  const qc = useQueryClient();
  const money = useMoney();
  const admin = useMe().data?.user.role === 'admin';
  const { source, acct, tab, setTab, period, controls, strategy, setStrategy, strategyQuery } = useBotFilters('botpage');
  const tz = -new Date().getTimezoneOffset();
  const q = useQuery({ queryKey: ['bot', acct, period.key, strategy], queryFn: () => api<BotOverview>(`/api/bot?account=${acct}${period.query}${strategyQuery}&tz=${tz}&limit=100`), refetchInterval: 4000, placeholderData: (p) => p });
  const report = useQuery({
    queryKey: ['bot-analytics', source, acct, period.key, strategy], queryFn: () => api<Report>(`/api/bot/analytics?source=${source}&account=${acct}${period.query}${strategyQuery}&tz=${tz}`),
    refetchInterval: 15000, placeholderData: (p) => p,
  });
  const clear = useMutation({ mutationFn: () => api('/api/bot/log', { method: 'DELETE' }), onSuccess: () => { qc.invalidateQueries({ queryKey: ['bot'] }); qc.invalidateQueries({ queryKey: ['bot-analytics'] }); } });
  const d = q.data;
  if (q.isError && !d) return <ErrorBox error={q.error} />;
  if (!d) return <Spinner />;
  const st = botState(d.status), now = d.now, never = d.status.seen === null;
  const maxSkip = Math.max(1, ...d.skips.map((r) => r.n));

  return (
    <>
      <PageTitle title="Bot" sub="How the bot and your trades are doing: results, streaks, stakes, pairs, hours, and every decision with its reason. This page only reads - the bot runs in your browser on the Quotex page."
        right={controls} />

      {admin && <EveryoneNow />}

      <section className={`bot-rise rounded-2xl border p-4 sm:p-5 ${st.tone === 'down' ? 'border-down/40 bg-down/5' : st.tone === 'up' ? 'border-up/30 bg-up/5' : 'border-line bg-panel'}`} aria-live="polite">
        <div className="flex flex-wrap items-center gap-2">
          {st.label.startsWith('RUNNING') && <span className="bot-dot" style={{ background: st.tone === 'down' ? '#ef4444' : '#3ddc1f', '--ping': st.tone === 'down' ? 'rgba(239,68,68,.6)' : 'rgba(61,220,31,.6)' } as CSSProperties} aria-hidden="true" />}
          <Badge tone={st.tone}>{st.label}</Badge>
          <span className="text-sm font-semibold">{st.detail}</span>
        </div>
        {!never && (
          <dl className="mt-3 grid grid-cols-2 gap-2 text-sm sm:grid-cols-5">
            <div><dt className="text-[11px] uppercase tracking-wide text-mut">Last report</dt><dd>{d.status.seen ? ago(d.status.seen, now) : '–'}</dd></div>
            <div><dt className="text-[11px] uppercase tracking-wide text-mut">Page is on</dt><dd>{d.status.page ? d.status.page.toUpperCase() : 'unknown'}</dd></div>
            <div><dt className="text-[11px] uppercase tracking-wide text-mut">Your chart</dt><dd>{d.status.chart ? ({ 60: '1 min', 300: '5 min', 900: '15 min' } as Record<number, string>)[d.status.chart] ?? `${d.status.chart} s` : 'unknown'}</dd></div>
            <div><dt className="text-[11px] uppercase tracking-wide text-mut">Balance</dt><dd className="tabular-nums">{money(d.status.balance)}</dd></div>
            <div><dt className="text-[11px] uppercase tracking-wide text-mut">Live trading</dt><dd>{d.status.account === 'live' ? (d.status.armed ? 'ARMED' : 'locked') : 'locked'}{d.status.version ? <span className="note"> · v{d.status.version}</span> : null}</dd></div>
          </dl>
        )}
        {!never && d.status.online && (d.status.pair || d.status.trend != null) && (
          <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-mut">Right now</span>
            {d.status.pair && <Badge tone="acc">{d.status.pair}</Badge>}
            {d.status.trend != null && <Badge tone={d.status.trend > 0 ? 'up' : d.status.trend < 0 ? 'down' : 'mut'}>Trend {trendName(d.status.trend)}</Badge>}
            {d.status.step ? <Badge tone="warn">Recovery step {d.status.step} · {money(d.status.owed)} to win back</Badge> : <Badge tone="mut">First stake next</Badge>}
          </div>
        )}
        {d.status.text && !never && <p className="note mt-2">Panel says: {d.status.text}</p>}
        {never && (
          <ol className="mt-3 list-decimal space-y-1 pl-5 text-sm text-fg/90">
            <li>In the project folder, open <code>bot-extension</code>. In Chrome go to <code>chrome://extensions</code>, switch on <b>Developer mode</b> and press <b>Load unpacked</b>, then pick that folder.</li>
            <li>Click the extension's icon, enter this server's address and your access token (My account → access tokens), and press Test.</li>
            <li>Open Quotex. The bot panel appears on the page, stopped, on the demo account. This page fills in as soon as it reports.</li>
          </ol>
        )}
      </section>

      {source === 'bot' && <Rise i={1} className="mt-5"><StrategyPanel rows={d.by_strategy} value={strategy} onChange={setStrategy} money={money} /></Rise>}

      <Rise i={1} className="mt-5">
        <Tabs tabs={BOT_TABS.map(([key, label]) => ({ key, label }))} value={tab} onChange={setTab} />
        {tab !== 'activity' && (report.isError && !report.data ? <ErrorBox error={report.error} /> : !report.data ? <Spinner />
          : <BotReport r={report.data} tab={tab as ReportTab} money={money} />)}
      </Rise>

      {tab === 'activity' && (
        <>
          <Card title="Signals it looked at" right={<span className="note">{period.label}</span>}>
            <div className="grid grid-cols-3 gap-2.5">
              <Stat label="Looked at" value={d.looked_at} />
              <Stat label="Taken" value={d.taken} tone={d.taken ? 'up' : undefined} />
              <Stat label="Skipped" value={d.looked_at - d.taken} />
            </div>
            {d.skips.length === 0 ? <p className="note mt-3">Nothing was skipped in this period.</p> : (
              <ul className="mt-3 space-y-1.5" aria-label="Why signals were skipped">
                {d.skips.slice(0, 8).map((s) => (
                  <li key={s.code} className="grid grid-cols-[minmax(0,1fr)_3rem] items-center gap-x-3 text-sm">
                    <span className="truncate" title={s.code}>{codeLabel(s.code)}</span><span className="text-right tabular-nums text-mut">{s.n}</span>
                    <span className="col-span-2 h-1.5 overflow-hidden rounded-full bg-panel2" aria-hidden="true"><span className="bot-bar block h-full rounded-full bg-acc/70" style={{ width: `${Math.round((s.n / maxSkip) * 100)}%` }} /></span>
                  </li>))}
              </ul>
            )}
          </Card>
          <Rise i={2} className="mt-4"><div className="grid gap-4 2xl:grid-cols-2">
            <Card title="Trades" right={<span className="note">{d.trades.length ? `latest ${d.trades.length} · open one for the reason` : ''}</span>}>
              {d.trades.length === 0 ? <Empty>The bot has not placed a trade in this period.</Empty> : <div>{d.trades.map((t) => <TradeRow key={t.sig} t={t} money={money} now={now} />)}</div>}
            </Card>
            <Card title="Decisions" right={<span className="note">{d.decisions.length ? `latest ${d.decisions.length} · open one for the explanation` : ''}</span>}>
              {d.decisions.length === 0 ? <Empty>Every signal the bot looks at is listed here, taken or not, with the reasoning.</Empty> : <div>{d.decisions.map((x) => <DecisionRow key={`${x.sig}|${x.code}|${x.ts}`} d={x} now={now} />)}</div>}
            </Card>
          </div></Rise>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <button type="button" className="btn btn-sm" disabled={clear.isPending || (d.all.trades === 0 && d.looked_at === 0)}
              onClick={() => { if (window.confirm('Forget the bot history kept on this server? The extension keeps its own copy, and your Quotex trades on My trades are not touched.')) clear.mutate(); }}>
              {clear.isPending ? 'Clearing…' : 'Clear bot history'}
            </button>
            {clear.isError && <span className="text-sm text-down">{(clear.error as Error).message}</span>}
          </div>
        </>
      )}

      <p className="note mt-4">A bias is not a forecast. At an 83-92% payout a trade needs to win about 52-55% of the time just to break even, and no signal has shown a lasting edge beyond luck on a record this size. Test on the demo account first; a real-account trade can lose its whole stake. Quotex's own terms may not allow automated trading - that risk is yours.</p>
    </>
  );
}
