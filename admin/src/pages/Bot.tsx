import { CSSProperties, ReactNode, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { ago, dateTime, pct } from '../format';
import { useMoney } from '../hooks';
import { Badge, Card, DirBadge, Empty, ErrorBox, PageTitle, Spinner, Stat } from '../components/ui';
import { Seg } from '../components/settingsControls';
import { barWidth, botState, BotDecision, BotOverview, BotTotals, BotTrade, codeLabel, codeTone, RANGES, rangeDays, verdictText } from '../lib/bot';

/** A section that rises into place, one after another (i = its position); the styles are in index.css. */
const Rise = ({ i, className = '', children }: { i: number; className?: string; children: ReactNode }) => <div className={`bot-rise ${className}`} style={{ '--i': i } as CSSProperties}>{children}</div>;
const resultTone = (s: string) => (s === 'win' ? 'up' : s === 'loss' ? 'down' : s === 'open' ? 'acc' : s === 'refund' ? 'mut' : 'warn');
const acctBadge = (a: string) => <Badge tone={a === 'live' ? 'down' : 'warn'}>{a.toUpperCase()}</Badge>;

function Record({ title, t, money, sub }: { title: string; t: BotTotals; money: (x: number | null | undefined, sign?: boolean) => string; sub?: string }) {
  const tone = t.verdict === 'above' ? 'up' : t.verdict === 'below' ? 'down' : undefined;
  return (
    <Card title={title} right={sub ? <span className="note">{sub}</span> : null}>
      <div className="grid grid-cols-2 gap-2.5">
        <Stat label="Trades" value={t.trades} sub={`${t.open ? `${t.open} open · ` : ''}${t.finished} finished`} />
        <Stat label="Won / lost" value={`${t.wins} / ${t.losses}`} sub={t.unconfirmed ? `${t.unconfirmed} not confirmed` : t.refunds ? `${t.refunds} refunded` : undefined} />
        <Stat label="Win rate" value={pct(t.win_rate, 0)} sub={t.break_even === null ? undefined : `needs ${pct(t.break_even)}`} tone={tone} />
        <Stat label="Net" value={money(t.net, true)} sub={`${money(t.staked)} staked`} tone={t.net > 0 ? 'up' : t.net < 0 ? 'down' : undefined} />
      </div>
      <p className="note mt-3">{verdictText(t)}</p>
    </Card>
  );
}

function TradeRow({ t, money, now }: { t: BotTrade; money: (x: number | null | undefined, sign?: boolean) => string; now: number }) {
  return (
    <details className="group border-t border-line first:border-t-0">
      <summary className="bot-row flex cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1 rounded-lg px-1 py-2.5 text-sm hover:bg-panel2/60">
        <span className="w-24 shrink-0 text-xs text-mut" title={dateTime(t.ts)}>{ago(t.ts, now)}</span>
        {acctBadge(t.account)}
        <span className="min-w-0 flex-1 truncate font-medium">{t.name}{t.strategy ? <span className="note font-normal"> · {t.strategy}</span> : null}</span>
        <DirBadge dir={t.side} />
        <span className="tabular-nums text-mut">{money(t.stake)}</span>
        <Badge tone={resultTone(t.status)}>{t.status.toUpperCase()}</Badge>
        <span className={`w-20 text-right font-semibold tabular-nums ${(t.net ?? 0) > 0 ? 'text-up' : (t.net ?? 0) < 0 ? 'text-down' : 'text-mut'}`}>{t.net === null ? '–' : money(t.net, true)}</span>
        <span className="text-mut transition group-open:rotate-90" aria-hidden="true">›</span>
      </summary>
      <div className="bot-detail space-y-1 px-2 pb-3 pl-6 text-sm text-fg/90">
        <div><span className="text-mut">Why it was taken: </span>{t.why || '–'}</div>
        <div className="note">{t.strategy ? `Strategy ${t.strategy} · ` : ''}payout {t.payout ? `${t.payout}%` : '–'} · opened {dateTime(t.ts)}{t.closed ? ` · settled ${dateTime(t.closed)}` : ''}{t.confirmed ? '' : ' · the broker did not confirm this order'}</div>
      </div>
    </details>
  );
}

function DecisionRow({ d, now }: { d: BotDecision; now: number }) {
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
      </div>
    </details>
  );
}

export default function Bot() {
  const qc = useQueryClient();
  const money = useMoney();
  const [acct, setAcct] = useState<'all' | 'demo' | 'live'>('all');
  const [range, setRange] = useState('week');
  const tz = -new Date().getTimezoneOffset();
  const q = useQuery({ queryKey: ['bot', acct, range], queryFn: () => api<BotOverview>(`/api/bot?account=${acct}&days=${rangeDays(range)}&tz=${tz}&limit=100`), refetchInterval: 4000, placeholderData: (p) => p });
  const clear = useMutation({ mutationFn: () => api('/api/bot/log', { method: 'DELETE' }), onSuccess: () => qc.invalidateQueries({ queryKey: ['bot'] }) });
  const d = q.data;
  if (q.isError && !d) return <ErrorBox error={q.error} />;
  if (!d) return <Spinner />;
  const st = botState(d.status), now = d.now, never = d.status.seen === null;
  const maxDay = Math.max(0, ...d.per_day.map((r) => Math.abs(r.net)));
  const maxSkip = Math.max(1, ...d.skips.map((r) => r.n));

  return (
    <>
      <PageTitle title="Bot" sub="What the Tradzen Bot extension did: every trade with the reason it gave, every signal it skipped and why, and its record against break-even. This page only shows it - the bot runs in your browser on the Quotex page."
        right={<>
          <Seg label="Account" value={acct} onChange={setAcct} options={[['all', 'All'], ['demo', 'Demo'], ['live', 'Live']]} />
          <Seg label="Period" value={range} onChange={setRange} options={RANGES.map(([k, l]) => [k, l] as [string, string])} />
        </>} />

      <section className={`bot-rise rounded-2xl border p-4 sm:p-5 ${st.tone === 'down' ? 'border-down/40 bg-down/5' : st.tone === 'up' ? 'border-up/30 bg-up/5' : 'border-line bg-panel'}`} aria-live="polite">
        <div className="flex flex-wrap items-center gap-2">
          {st.label.startsWith('RUNNING') && <span className="bot-dot" style={{ background: st.tone === 'down' ? '#ef4444' : '#22c55e', '--ping': st.tone === 'down' ? 'rgba(239,68,68,.6)' : 'rgba(34,197,94,.6)' } as CSSProperties} aria-hidden="true" />}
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
        {d.status.text && !never && <p className="note mt-2">Panel says: {d.status.text}</p>}
        {never && (
          <ol className="mt-3 list-decimal space-y-1 pl-5 text-sm text-fg/90">
            <li>In the project folder, open <code>bot-extension</code>. In Chrome go to <code>chrome://extensions</code>, switch on <b>Developer mode</b> and press <b>Load unpacked</b>, then pick that folder.</li>
            <li>Click the extension's icon, enter this server's address and your access token (My account → access tokens), and press Test.</li>
            <li>Open Quotex. The bot panel appears on the page, stopped, on the demo account. This page fills in as soon as it reports.</li>
          </ol>
        )}
      </section>

      <Rise i={1} className="mt-4"><div className="grid gap-4 lg:grid-cols-2">
        <Record title={acct === 'all' ? 'Record' : `Record · ${acct}`} t={d.all} money={money} sub={RANGES.find(([k]) => k === range)?.[1]} />
        <Card title="Signals it looked at" right={<span className="note">{RANGES.find(([k]) => k === range)?.[1]}</span>}>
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
      </div></Rise>

      {acct === 'all' && (d.by_account.demo.trades > 0 || d.by_account.live.trades > 0) && (
        <Rise i={2} className="mt-4"><div className="grid gap-4 lg:grid-cols-2">
          <Record title="Demo account" t={d.by_account.demo} money={money} />
          <Record title="Live account" t={d.by_account.live} money={money} />
        </div></Rise>
      )}

      {d.by_strategy.length > 0 && (
        <Rise i={3} className="mt-4">
          <Card title="By strategy" right={<span className="note">which strategies the bot traded, and how each did</span>}>
            <ul className="divide-y divide-line">
              {d.by_strategy.map((x) => (
                <li key={x.strategy} className="bot-row grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 py-2.5 text-sm sm:grid-cols-[minmax(0,1fr)_5rem_6rem_6rem_6.5rem]">
                  <span className="min-w-0 truncate font-medium" title={x.strategy}>{x.strategy}</span>
                  <span className="text-right tabular-nums text-mut">{x.finished} done</span>
                  <span className="text-right tabular-nums">{x.wins}/{x.losses} · {pct(x.win_rate, 0)}</span>
                  <span className="hidden text-right sm:block"><Badge tone={x.verdict === 'above' ? 'up' : x.verdict === 'below' ? 'down' : 'mut'} title={verdictText(x)}>{x.verdict === 'above' ? 'ABOVE B/E' : x.verdict === 'below' ? 'BELOW B/E' : 'UNCLEAR'}</Badge></span>
                  <span className={`text-right font-semibold tabular-nums ${x.net > 0 ? 'text-up' : x.net < 0 ? 'text-down' : ''}`}>{money(x.net, true)}</span>
                </li>))}
            </ul>
            <p className="note mt-2">Make a strategy available to the bot with its Bot switch on the Strategies page, then tick it in the bot panel on the Quotex page (Settings → Strategies, separately for the demo and the live account). The bot trades only what is both. Judge a strategy only after a few hundred finished trades.</p>
          </Card>
        </Rise>
      )}

      <Rise i={4} className="mt-4"><Card title="Result per day" right={<span className="note">finished trades only</span>}>
        {d.per_day.length === 0 ? <Empty>Days with finished trades appear here.</Empty> : (
          <ul className="space-y-1.5">
            {[...d.per_day].reverse().slice(0, 14).map((r) => (
              <li key={r.day} className="grid grid-cols-[6rem_minmax(0,1fr)_5.5rem_6rem] items-center gap-x-3 text-sm">
                <span className="text-mut">{r.day}</span>
                <span className="h-2.5 overflow-hidden rounded-full bg-panel2" aria-hidden="true"><span className={`bot-bar block h-full rounded-full ${r.net >= 0 ? 'bg-up' : 'bg-down'}`} style={{ width: `${barWidth(r.net, maxDay)}%` }} /></span>
                <span className="text-right text-xs text-mut">{r.wins}/{r.trades} won</span>
                <span className={`text-right font-semibold tabular-nums ${r.net > 0 ? 'text-up' : r.net < 0 ? 'text-down' : ''}`}>{money(r.net, true)}</span>
              </li>))}
          </ul>
        )}
      </Card></Rise>

      <Rise i={5} className="mt-4"><div className="grid gap-4 xl:grid-cols-2">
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
      <p className="note mt-4">A bias is not a forecast. At an 83-92% payout a trade needs to win about 52-55% of the time just to break even, and no signal has shown a lasting edge beyond luck on a record this size. Test on the demo account first; a real-account trade can lose its whole stake. Quotex's own terms may not allow automated trading - that risk is yours.</p>
    </>
  );
}
