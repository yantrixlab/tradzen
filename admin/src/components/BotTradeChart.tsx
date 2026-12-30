import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import { dateTime } from '../format';
import { SETUP_NAME } from '../lib/botStats';
import { checks, price, REPLAY_FROM, SOURCE_NOTE, TradeChartData, upTo } from '../lib/botTrade';
import { PriceChart } from './chart/PriceChart';
import { Badge, DirBadge, ErrorBox, Modal, Spinner } from './ui';

const TONE = { up: 'text-up', warn: 'text-warn', down: 'text-down', mut: 'text-fg/90' };

const BEAT = 700;               // ms a candle stays the newest one in a replay, at 1×

/** Play the candles of the chart one by one. `at` = how many are shown; null = the whole chart. `from` = the candle picked on the chart to start at. */
function useReplay(total: number) {
  const [at, setAt] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [from, setFrom] = useState<number | null>(null);
  const finish = () => { setAt(null); setPlaying(false); };
  useEffect(() => {
    if (!playing || at === null) return;
    const id = setTimeout(() => { if (at + 1 >= total) finish(); else setAt(at + 1); }, BEAT / speed);
    return () => clearTimeout(id);
  }, [playing, at, speed, total]);                                   // eslint-disable-line react-hooks/exhaustive-deps
  const begin = () => Math.min(from ?? REPLAY_FROM, total);
  return {
    at, playing, speed, setSpeed,
    play: () => { if (at === null) setAt(begin()); setPlaying(true); },
    pause: () => setPlaying(false),
    restart: () => { setAt(begin()); setPlaying(true); },
    showAll: () => { finish(); setFrom(null); },
    /** One candle back or forward, paused there. */
    step: (by: number) => { const next = Math.max(1, (at ?? total) + by); setPlaying(false); setAt(next >= total ? null : next); },
    /** A candle clicked on the chart: the replay starts there (and goes on from there if it was playing). */
    pick: (i: number) => { const shown = i + 1; if (shown >= total) { finish(); setFrom(null); } else { setFrom(shown); setAt(shown); } },
  };
}

function Body({ d }: { d: TradeChartData }) {
  const total = d.candles.length, r = useReplay(total), places = Math.min(total, 45);
  const g = upTo(d, r.at ?? total), t = d.trade, a = d.analysis, rows = checks(d);
  const controls = (
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Replay">
      <button type="button" className="btn btn-sm" title="One candle back" onClick={() => r.step(-1)}>⏮ Back</button>
      <button type="button" className="btn btn-sm !bg-acc/25 text-[#c4b5fd]" onClick={r.playing ? r.pause : r.play}>{r.playing ? '⏸ Pause' : r.at === null ? '▶ Replay' : '▶ Play'}</button>
      <button type="button" className="btn btn-sm" title="One candle forward" disabled={r.at === null} onClick={() => r.step(1)}>Forward ⏭</button>
      {r.at !== null && <><button type="button" className="btn btn-sm" title="Play again from where the replay started" onClick={r.restart}>↺ Restart</button>
        <button type="button" className="btn btn-sm" title="Leave the replay and show every candle" onClick={r.showAll}>Show all</button></>}
      <select className="input !w-auto !py-1 text-xs" aria-label="Replay speed" value={r.speed} onChange={(e) => r.setSpeed(Number(e.target.value))}>
        {[0.5, 1, 2, 4].map((s) => <option key={s} value={s}>{s}×</option>)}
      </select>
      {r.at !== null && <span className="note tabular-nums">{r.at} / {total}</span>}
    </div>
  );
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
        : <PriceChart candles={g.candles} tf={d.tf} markers={g.markers} bands={g.bands} areas={g.areas} zones={g.zones} swings={g.swings} breaks={g.breaks} height={380} compact initialCount={places} slots={total} onPick={r.pick} resetKey={t.sig} toolbarLeft={controls}
            footer={<p className="note mt-1">Click any candle to replay from there.</p>} />}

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
