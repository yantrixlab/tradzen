/** One bot trade on its chart (pure, unit-tested in botTrade.test.ts): what goes on the chart and the conditions written beside it. The server side is backend/app/botchart.py. */
import type { ChartArea, ChartBand, ChartBreak, ChartCandle, ChartMarker, ChartSwing, ChartZone } from '../components/chart/types';
import type { BotTrade } from './bot';

export type PriceSource = 'broker' | 'bot' | 'candle';
export interface ZoneReading {
  ok: true; trap?: boolean; trend: number; sideways: { top: number; bottom: number; t0: number } | null; read: 'CALL' | 'PUT' | null;
  setups: { key: string; dir: 'CALL' | 'PUT'; text: string }[];
  candle: { colour: 'green' | 'red' | 'doji'; open: number; high: number; low: number; close: number; upper_x: number | null; lower_x: number | null; body_share: number; size: number | null };
  zones: { kind: 'demand' | 'supply'; lo: number; hi: number; t0: number; born: number; from: string; visits: number; answered: boolean }[];
  swings: { t: number; kind: 'high' | 'low'; price: number; label: string }[];
  breaks: { t0: number; t1: number; price: number; dir: 1 | -1 }[];
  room: { supply_above: number | null; demand_below: number | null; up: number | null; down: number | null };
}
export interface TradeChartData {
  trade: BotTrade; decision: { why: string; explain: string; note: string } | null; strategy: { id: number | null; name: string; description: string };
  tf: number; signal_t: number; start_t: number; end_t: number; entry: { price: number | null; source: PriceSource }; exit: { price: number | null; source: PriceSource };
  candles: [number, number, number, number, number][]; analysis: ZoneReading | { ok: false; why: string } | null;
}

export const SOURCE_NOTE: Record<PriceSource, string> = { broker: "Quotex's own record", bot: 'the price the bot saw at the press', candle: 'taken from the candle: approximate' };
export const price = (x: number | null | undefined): string => (x === null || x === undefined ? '–' : String(Number(x.toPrecision(7))));

/** The candle the trade was entered on: a press up to 3 s before the open belongs to the candle about to open. */
export const entryCandle = (d: Pick<TradeChartData, 'start_t' | 'tf'>): number => Math.floor((d.start_t + 3) / d.tf) * d.tf;

export function layers(d: TradeChartData): { candles: ChartCandle[]; markers: ChartMarker[]; bands: ChartBand[]; areas: ChartArea[]; zones: ChartZone[]; swings: ChartSwing[]; breaks: ChartBreak[] } {
  const candles = d.candles.map(([t, o, h, l, c]) => ({ t, o, h, l, c }));
  const t = d.trade, dir = t.side === 'CALL' ? 1 : -1, at = entryCandle(d);
  const colour = t.status === 'win' ? '#3ddc1f' : t.status === 'loss' ? '#ef4444' : '#c2f23a';
  const inPrice = d.entry.price, outPrice = d.exit.price;
  const markers: ChartMarker[] = [{ t: at, dir, label: t.side, tip: `The bot pressed ${t.side === 'CALL' ? 'Buy' : 'Sell'} here` }];
  const bands: ChartBand[] = [{ t0: d.signal_t, t1: d.signal_t, color: '#17a8ff', opacity: 0.24, label: 'SIGNAL' }];
  const areas: ChartArea[] = inPrice === null ? [] : [{
    t0: at, t1: at, open: true, front: true, color: colour, lo: Math.min(inPrice, outPrice ?? inPrice), hi: Math.max(inPrice, outPrice ?? inPrice),
    label: `\u00a0\u00a0\u00a0\u00a0IN ${price(inPrice)}${outPrice === null ? '' : ` → OUT ${price(outPrice)}`}`,      // short (the trade is near the right edge) and pushed clear of the arrow
  }];
  const a = d.analysis && d.analysis.ok ? d.analysis : null;
  const zones: ChartZone[] = (a?.zones ?? []).map((z, i) => ({
    id: `z${i}`, kind: z.kind, lo: z.lo, hi: z.hi, t0: z.t0, t1: d.signal_t, alive: true, broken: false, flip: false, move: 0, tests: z.visits, base: null, dep: null, touches: [],
    tag: z.answered ? `${z.from} · answered here` : z.from,
  }));
  const swings: ChartSwing[] = (a?.swings ?? []).map((s, i) => ({ id: `s${i}`, ...s }));
  const breaks: ChartBreak[] = (a?.breaks ?? []).map((b, i, all) => ({ ...b, type: i > 0 && all[i - 1].dir !== b.dir ? 'CHoCH' : 'BOS', strong: true }));
  return { candles, markers, bands, areas, zones, swings, breaks };
}

export const REPLAY_FROM = 10;                 // candles already there when a replay starts, so the price scale has something to stand on

/** The chart as it stood when only the first `shown` candles existed (replay): nothing that came later is drawn, and how the trade ended only once its last candle is in. */
export function upTo(d: TradeChartData, shown: number): ReturnType<typeof layers> {
  if (shown >= d.candles.length) return layers(d);
  const n = Math.max(1, shown), now = d.candles[n - 1][0], over = now >= Math.floor((d.end_t - 1) / d.tf) * d.tf;
  const g = layers(over ? d : { ...d, trade: { ...d.trade, status: 'open' }, exit: { ...d.exit, price: null } });
  const drawn = d.analysis && d.analysis.ok ? d.analysis.zones : [];
  return {
    candles: g.candles.slice(0, n), markers: g.markers.filter((m) => m.t <= now), bands: g.bands.filter((b) => b.t0 <= now), areas: g.areas.filter((a) => a.t0 <= now),
    zones: g.zones.flatMap((z, i) => (drawn[i].born > now ? [] : [now >= d.signal_t ? z : { ...z, tag: drawn[i].from }])),        // (not yet "answered" before the signal candle)
    swings: g.swings.filter((s) => s.t <= now), breaks: g.breaks.filter((b) => b.t1 <= now),
  };
}

export interface Check { label: string; value: string; tone: 'up' | 'warn' | 'down' | 'mut' }

/** The conditions on the signal candle, each in plain words. */
export function checks(d: TradeChartData): Check[] {
  const a = d.analysis;
  if (!a || !a.ok) return [];
  const side = d.trade.side, way = side === 'CALL' ? 1 : -1, c = a.candle;
  const x = (v: number | null) => (v === null ? 'no body to compare' : `${v}× the body`);
  const answered = a.zones.filter((z) => z.answered);
  const wall = side === 'CALL' ? { at: a.room.supply_above, far: a.room.up, name: 'supply', where: 'above' } : { at: a.room.demand_below, far: a.room.down, name: 'demand', where: 'below' };
  const rows: Check[] = [
    { label: 'Trend on the signal candle', value: a.trend === 0 ? 'Not clear' : `${a.trend > 0 ? 'Up' : 'Down'}-trend: ${a.trend === way ? `the ${side} goes with it` : `the ${side} goes against it (a pullback trade)`}`, tone: a.trend === way ? 'up' : 'warn' },
    { label: 'Market', value: a.sideways ? `Sideways box ${price(a.sideways.bottom)} – ${price(a.sideways.top)}` : 'Not sideways', tone: a.sideways ? 'warn' : 'up' },
    { label: 'Signal candle', value: `${c.colour === 'doji' ? 'No colour' : c.colour === 'green' ? 'Green' : 'Red'} · upper wick ${x(c.upper_x)} · lower wick ${x(c.lower_x)} · body ${Math.round(c.body_share * 100)}% of the candle${c.size === null ? '' : ` · ${c.size} average candles tall`}`, tone: 'mut' },
    { label: a.trap ? 'Line of the trap' : 'Zone answered', value: answered.length ? answered.map((z) => `${a.trap ? 'Line' : z.kind === 'demand' ? 'Demand' : 'Supply'} ${price(z.lo)} – ${price(z.hi)}`).join(' · ') : 'None on this candle', tone: answered.length ? 'up' : 'mut' },
    { label: 'Room ahead', value: wall.at === null ? `No ${wall.name} zone ${wall.where}` : `${wall.name} zone at ${price(wall.at)}, ${wall.far} average candles ${wall.where}`, tone: wall.far !== null && wall.far < 1 ? 'warn' : 'mut' },
    { label: 'Read again today', value: a.read === side ? `Gives the same ${side}` : a.read === null ? 'Finds no signal on this candle: the chart the bot saw, or the rules at that time, were different' : `Gives ${a.read}, the other way`, tone: a.read === side ? 'up' : 'warn' },
  ];
  return a.trap ? rows.slice(2) : rows;                 // (Trap Trading reads no trend and no sideways box: those two rows would mislead)
}
