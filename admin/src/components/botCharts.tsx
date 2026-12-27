/** The Bot page's charts. Plain SVG and HTML drawn to the card's width, so text keeps its size on a phone. Wins and gains are up and green, losses down and red:
 *  position and sign carry the meaning too, so colour is never the only cue. Every mark has a readout on hover and on keyboard focus. */
import { PointerEvent, ReactNode, useState } from 'react';
import { useBoxWidth } from '../lib/useBoxWidth';
import { short, ticks, WEEKDAYS } from '../lib/botStats';

const UP = '#22c55e', DOWN = '#ef4444', GRID = '#1e2747', ZERO = '#3a4470', MUT = '#8a93b2', PANEL = '#111830';

export const Legend = ({ items }: { items: [string, string][] }) => (
  <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-mut">
    {items.map(([c, l]) => <span key={l} className="inline-flex items-center gap-1.5"><i className="h-2.5 w-2.5 rounded-sm" style={{ background: c }} />{l}</span>)}
  </div>
);

function Tip({ x, w, children }: { x: number; w: number; children: ReactNode }) {
  const left = Math.min(Math.max(x, 80), w - 80);
  return <div className="pointer-events-none absolute top-0 z-10 -translate-x-1/2 whitespace-nowrap rounded-lg border border-line bg-panel2 px-2.5 py-1.5 text-xs shadow-xl" style={{ left }}>{children}</div>;
}

/** A value over time as one line, with the zero line, the lowest point and the end marked. */
export function Curve({ points, when, value, format = short, height = 260 }: { points: [number, number][]; when: (t: number) => string; value: (v: number) => string; format?: (v: number) => string; height?: number }) {
  const [box, W] = useBoxWidth(900);
  const [at, setAt] = useState<number | null>(null);
  if (points.length < 2) return <div className="note p-6 text-center">Two finished trades make the first line.</div>;
  const H = height, L = 48, R = 12, T = 18, B = 26;
  const ys = points.map((p) => p[1]), lo = Math.min(0, ...ys), hi = Math.max(0, ...ys), span = hi - lo || 1;
  const sx = (i: number) => L + (i / (points.length - 1)) * (W - L - R);                    // trade by trade: quiet days would squash a time axis flat
  const sy = (v: number) => T + (1 - (v - lo) / span) * (H - T - B);
  const path = points.map((p, i) => `${i ? 'L' : 'M'}${sx(i).toFixed(1)},${sy(p[1]).toFixed(1)}`).join('');
  const last = ys[ys.length - 1], col = last >= 0 ? UP : DOWN, low = ys.indexOf(Math.min(...ys));
  const move = (e: PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setAt(Math.max(0, Math.min(points.length - 1, Math.round(((e.clientX - r.left - L) / (W - L - R)) * (points.length - 1)))));
  };
  return (
    <div ref={box} className="relative">
      <svg width={W} height={H} className="max-w-full touch-pan-y" onPointerMove={move} onPointerLeave={() => setAt(null)} role="img" aria-label={`Running profit and loss, ending at ${value(last)}`}>
        {ticks(lo, hi).map((v) => (
          <g key={v}><line x1={L} x2={W - R} y1={sy(v)} y2={sy(v)} stroke={v === 0 ? ZERO : GRID} />
            <text x={L - 6} y={sy(v) + 4} fill={MUT} fontSize="11" textAnchor="end">{format(v)}</text></g>))}
        <path d={`${path}L${sx(points.length - 1)},${sy(0)}L${sx(0)},${sy(0)}Z`} fill={col} opacity="0.09" />
        <path d={path} fill="none" stroke={col} strokeWidth="2" strokeLinejoin="round" />
        {ys[low] < 0 && low < points.length - 1 && <circle cx={sx(low)} cy={sy(ys[low])} r="4" fill={DOWN} stroke={PANEL} strokeWidth="2" />}
        <circle cx={sx(points.length - 1)} cy={sy(last)} r="4" fill={col} stroke={PANEL} strokeWidth="2" />
        {at !== null && <g><line x1={sx(at)} x2={sx(at)} y1={T} y2={H - B} stroke={ZERO} /><circle cx={sx(at)} cy={sy(ys[at])} r="4" fill={col} stroke={PANEL} strokeWidth="2" /></g>}
        <text x={L} y={H - 8} fill={MUT} fontSize="11">{when(points[0][0])}</text>
        <text x={W - R} y={H - 8} fill={MUT} fontSize="11" textAnchor="end">{when(points[points.length - 1][0])}</text>
      </svg>
      {at !== null && <Tip x={sx(at)} w={W}><b className="tabular-nums">{value(ys[at])}</b><span className="ml-2 text-mut">{when(points[at][0])}</span></Tip>}
    </div>
  );
}

export interface Column { key: string | number; label: string; value: number; tip: ReactNode }

/** Columns above and below zero: results by hour, streaks in time order. */
export function Columns({ items, height = 190, format = short, every }: { items: Column[]; height?: number; format?: (v: number) => string; every?: number }) {
  const [box, W] = useBoxWidth(900);
  const [at, setAt] = useState<number | null>(null);
  if (!items.length) return <div className="note p-6 text-center">Nothing to show yet.</div>;
  const H = height, L = 48, R = 4, T = 10, B = every === 0 ? 10 : 22;
  const hi = Math.max(0, ...items.map((x) => x.value)), lo = Math.min(0, ...items.map((x) => x.value)), span = hi - lo || 1;
  const sy = (v: number) => T + (1 - (v - lo) / span) * (H - T - B);
  const slot = (W - L - R) / items.length, bar = Math.max(1, Math.min(34, slot - (slot > 6 ? 2 : 0.5)));
  const step = every ?? Math.max(1, Math.ceil(34 / slot));
  return (
    <div ref={box} className="relative">
      <svg width={W} height={H} className="max-w-full" onPointerLeave={() => setAt(null)}>
        {ticks(lo, hi).map((v) => (
          <g key={v}><line x1={L} x2={W - R} y1={sy(v)} y2={sy(v)} stroke={v === 0 ? ZERO : GRID} />
            <text x={L - 6} y={sy(v) + 4} fill={MUT} fontSize="11" textAnchor="end">{format(v)}</text></g>))}
        {items.map((x, i) => {
          const cx = L + slot * i + slot / 2, top = sy(Math.max(0, x.value)), h = Math.abs(sy(x.value) - sy(0));
          return (
            <g key={x.key} tabIndex={0} onPointerEnter={() => setAt(i)} onFocus={() => setAt(i)} onBlur={() => setAt(null)} className="outline-none">
              <rect x={L + slot * i} y={T} width={slot} height={H - T - B} fill={at === i ? '#ffffff' : 'transparent'} opacity={at === i ? 0.06 : 1} />
              {x.value !== 0 && <rect x={cx - bar / 2} y={top} width={bar} height={Math.max(1.5, h)} rx={Math.min(3, bar / 2)} fill={x.value > 0 ? UP : DOWN} />}
              {step > 0 && i % step === 0 && <text x={cx} y={H - 6} fill={MUT} fontSize="11" textAnchor="middle">{x.label}</text>}
            </g>
          );
        })}
      </svg>
      {at !== null && items[at] && <Tip x={L + slot * at + slot / 2} w={W}>{items[at].tip}</Tip>}
    </div>
  );
}

/** How many winning and losing streaks reached each length. */
export function StreakLengths({ rows, height = 200 }: { rows: { len: number; win: number; loss: number }[]; height?: number }) {
  const [box, W] = useBoxWidth(560);
  if (!rows.length) return <div className="note p-6 text-center">No streaks yet.</div>;
  const H = height, T = 18, B = 34, max = Math.max(1, ...rows.flatMap((r) => [r.win, r.loss])), slot = W / rows.length, bar = Math.max(2, Math.min(28, slot / 2 - 3));
  const sy = (v: number) => T + (1 - v / max) * (H - T - B);
  return (
    <div ref={box}>
      <svg width={W} height={H} className="max-w-full" role="img" aria-label="Streaks of each length">
        <line x1="0" x2={W} y1={sy(0)} y2={sy(0)} stroke={ZERO} />
        {rows.map((r, i) => {
          const cx = slot * i + slot / 2;
          return (
            <g key={r.len}>
              {([['win', UP, cx - bar - 1], ['loss', DOWN, cx + 1]] as const).map(([k, c, x]) => (
                <g key={k}>
                  <rect x={x} y={sy(r[k])} width={bar} height={sy(0) - sy(r[k])} rx={Math.min(3, bar / 2)} fill={c}><title>{`${r[k]} ${k === 'win' ? 'winning' : 'losing'} streaks of ${r.len}`}</title></rect>
                  {r[k] > 0 && slot > 34 && <text x={x + bar / 2} y={sy(r[k]) - 4} fill={MUT} fontSize="11" textAnchor="middle">{r[k]}</text>}
                </g>))}
              <text x={cx} y={H - 18} fill={MUT} fontSize="11" textAnchor="middle">{r.len}</text>
            </g>
          );
        })}
        <text x={W / 2} y={H - 3} fill={MUT} fontSize="11" textAnchor="middle">trades in a row</text>
      </svg>
    </div>
  );
}

/** Named amounts as bars from a middle zero line: the best at the top. */
export function NetBars({ rows, money }: { rows: { key: string; net: number; sub?: ReactNode }[]; money: (v: number, sign?: boolean) => string }) {
  const max = Math.max(1e-9, ...rows.map((r) => Math.abs(r.net)));
  return (
    <ul className="space-y-1">
      {rows.map((r) => (
        <li key={r.key} className="grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)_6rem] items-center gap-x-2 rounded-md px-1 py-1 text-sm hover:bg-panel2/70">
          <span className="truncate" title={r.key}>{r.key}{r.sub ? <span className="note"> {r.sub}</span> : null}</span>
          <span className="relative h-3.5" aria-hidden="true">
            <span className="absolute inset-y-0 left-1/2 w-px" style={{ background: ZERO }} />
            <span className="absolute inset-y-0 rounded-sm" style={{ background: r.net >= 0 ? UP : DOWN, width: `${(Math.abs(r.net) / max) * 50}%`, [r.net >= 0 ? 'left' : 'right']: '50%' }} />
          </span>
          <span className={`text-right font-semibold tabular-nums ${r.net > 0 ? 'text-up' : r.net < 0 ? 'text-down' : 'text-mut'}`}>{money(r.net, true)}</span>
        </li>))}
    </ul>
  );
}

/** Win rate as a bar, with a tick where break-even is. */
export function RateBar({ rate, need }: { rate: number | null; need: number | null }) {
  if (rate === null) return <span className="note">–</span>;
  return (
    <span className="flex items-center gap-2" title={need === null ? undefined : `break-even ${(need * 100).toFixed(1)}%`}>
      <span className="relative h-2 w-20 overflow-hidden rounded-full bg-panel2 sm:w-28" aria-hidden="true">
        <span className="absolute inset-y-0 left-0 rounded-full" style={{ width: `${rate * 100}%`, background: need !== null && rate >= need ? UP : '#8b5cf6' }} />
        {need !== null && <span className="absolute inset-y-0 w-0.5 bg-fg" style={{ left: `${need * 100}%` }} />}
      </span>
      <span className="tabular-nums">{(rate * 100).toFixed(0)}%</span>
    </span>
  );
}

/** Net result of each weekday and hour; the stronger the colour, the bigger the gain or loss. */
export function HeatMap({ cells, money }: { cells: { dow: number; hour: number; net: number; entries: number; wins: number; losses: number }[]; money: (v: number, sign?: boolean) => string }) {
  const [at, setAt] = useState<string | null>(null);
  const max = Math.max(1e-9, ...cells.map((c) => Math.abs(c.net)));
  const by = new Map(cells.map((c) => [`${c.dow}-${c.hour}`, c]));
  const read = (d: number, h: number) => {
    const c = by.get(`${d}-${h}`), when = `${WEEKDAYS[d]} ${String(h).padStart(2, '0')}:00`;
    return c ? `${when}: ${money(c.net, true)} from ${c.entries} trades, ${c.wins} won, ${c.losses} lost` : `${when}: no trades`;
  };
  return (
    <div>
      <div className="overflow-x-auto">
        <div className="grid min-w-[560px] grid-cols-[2.5rem_repeat(24,minmax(0,1fr))] gap-0.5 text-[10px] text-mut">
          <span />
          {Array.from({ length: 24 }, (_, h) => <span key={h} className="text-center">{h % 3 === 0 ? String(h).padStart(2, '0') : ''}</span>)}
          {WEEKDAYS.map((name, d) => [
            <span key={name} className="self-center">{name}</span>,
            ...Array.from({ length: 24 }, (_, h) => {
              const c = by.get(`${d}-${h}`), k = c ? Math.abs(c.net) / max : 0;
              return <button key={`${d}-${h}`} type="button" aria-label={read(d, h)} title={read(d, h)} onMouseEnter={() => setAt(read(d, h))} onFocus={() => setAt(read(d, h))}
                className="h-6 rounded-[3px] border border-transparent hover:border-fg/60" style={{ background: !c ? '#0d1328' : c.net >= 0 ? `rgba(34,197,94,${0.18 + 0.82 * k})` : `rgba(239,68,68,${0.18 + 0.82 * k})` }} />;
            }),
          ])}
        </div>
      </div>
      <p className="note mt-2" aria-live="polite">{at ?? 'Point at a square to read it. Green made money, red lost it.'}</p>
    </div>
  );
}
