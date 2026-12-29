import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import { dateTime } from '../format';
import { SETUP_NAME } from '../lib/botStats';
import { checks, layers, price, SOURCE_NOTE, TradeChartData } from '../lib/botTrade';
import { PriceChart } from './chart/PriceChart';
import { Badge, DirBadge, ErrorBox, Modal, Spinner } from './ui';

const TONE = { up: 'text-up', warn: 'text-warn', down: 'text-down', mut: 'text-fg/90' };

function Body({ d }: { d: TradeChartData }) {
  const g = layers(d), t = d.trade, a = d.analysis, rows = checks(d);
  const fact = (label: string, value: string, sub: string) => (
    <div className="rounded-lg border border-line bg-panel2 px-3 py-2">
      <div className="text-[10.5px] font-semibold uppercase tracking-wider text-mut">{label}</div>
      <div className="text-[15px] font-semibold tabular-nums">{value}</div>
      <div className="note leading-snug">{sub}</div>
    </div>
  );
  return (
    <div className="space-y-4">
      <div className="grid gap-2 sm:grid-cols-4">
        {fact('Entry price', price(d.entry.price), SOURCE_NOTE[d.entry.source])}
        {fact('End price', price(d.exit.price), d.exit.price === null ? 'not ended yet' : SOURCE_NOTE[d.exit.source])}
        {fact('Opened', dateTime(d.start_t), `${d.tf >= 60 ? `${d.tf / 60} min` : `${d.tf} s`} chart`)}
        {fact('Setup recorded', t.setup ? SETUP_NAME[t.setup] ?? t.setup : '–', t.setup ? 'as the bot reported it then' : 'not reported for this trade')}
      </div>
      {d.candles.length === 0 ? <p className="note">The server holds no candles for this pair around this time, so there is no chart to draw.</p>
        : <PriceChart candles={g.candles} tf={d.tf} markers={g.markers} bands={g.bands} areas={g.areas} zones={g.zones} swings={g.swings} breaks={g.breaks} height={380} compact initialCount={Math.min(g.candles.length, 45)} resetKey={t.sig} />}

      {a && !a.ok && <p className="note">{a.why}</p>}
      {a && a.ok && (
        <>
          <section>
            <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-mut">The set-up</h3>
            {a.setups.length === 0 ? <p className="note">Reading the server's candles again finds no set-up on the signal candle.</p> : (
              <ul className="space-y-1.5">
                {a.setups.map((s) => <li key={s.key + s.dir} className="rounded-lg border border-line bg-panel2/60 px-3 py-2 text-sm"><DirBadge dir={s.dir} /> <b className="ml-1">{SETUP_NAME[s.key] ?? s.key}</b><div className="mt-1 text-fg/90">{s.text}</div></li>)}
              </ul>
            )}
          </section>
          <section>
            <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-mut">Conditions on the signal candle</h3>
            <dl className="divide-y divide-line rounded-lg border border-line text-sm">
              {rows.map((r) => <div key={r.label} className="grid gap-x-3 px-3 py-2 sm:grid-cols-[13rem_1fr]"><dt className="text-mut">{r.label}</dt><dd className={TONE[r.tone]}>{r.value}</dd></div>)}
            </dl>
          </section>
          <p className="note">The chart and these conditions are read again now from the server's candles with today's rules. The bot judged the chart on the screen at the time, so small differences are possible.</p>
        </>
      )}
      {!a && <p className="note">{d.strategy.name || 'This strategy'} draws no zones, so the chart shows the candles, the signal candle and your entry.</p>}

      <section>
        <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-mut">What the bot said when it took it</h3>
        <pre className="whitespace-pre-wrap rounded-lg border border-line bg-panel2/60 p-2.5 font-sans text-[13px] leading-snug text-fg/90">{d.decision?.explain || d.trade.why || '–'}</pre>
      </section>
      {d.strategy.description && (
        <details className="text-sm"><summary className="cursor-pointer text-mut">The whole rule of {d.strategy.name}</summary><p className="mt-1.5 text-fg/90">{d.strategy.description}</p></details>
      )}
    </div>
  );
}

/** A "Show chart" button on a bot trade, and the window it opens. uid: another account's trade (admins only). */
export default function BotTradeChart({ sig, uid, title }: { sig: string; uid?: number; title: string }) {
  const [open, setOpen] = useState(false);
  const q = useQuery({
    queryKey: ['bot-trade-chart', uid ?? 'me', sig], enabled: open, staleTime: 30000,
    queryFn: () => api<TradeChartData>(`${uid ? `/api/users/${uid}/bot-trade` : '/api/bot/trade'}?sig=${encodeURIComponent(sig)}`),
  });
  const t = q.data?.trade;
  return (
    <>
      <button type="button" className="btn btn-sm" onClick={() => setOpen(true)}>Show chart</button>
      <Modal open={open} onClose={() => setOpen(false)} width={1100}
        title={<span className="flex flex-wrap items-center gap-2">{title}{t && <><DirBadge dir={t.side} /><Badge tone={t.status === 'win' ? 'up' : t.status === 'loss' ? 'down' : 'warn'}>{t.status.toUpperCase()}</Badge></>}</span>}>
        {q.isError && !q.data ? <ErrorBox error={q.error} /> : !q.data ? <Spinner /> : <Body d={q.data} />}
      </Modal>
    </>
  );
}
