import { describe, expect, it } from 'vitest';
import { checks, entryCandle, layers, price, TradeChartData, upTo } from './botTrade';

const data = (over: Partial<TradeChartData> = {}): TradeChartData => ({
  trade: { sig: 'c1-60-600', side: 'PUT', status: 'win' } as TradeChartData['trade'], decision: null, strategy: { id: 1, name: 'Zones', description: '' },
  tf: 60, signal_t: 600, start_t: 659, end_t: 720, entry: { price: 64.55, source: 'broker' }, exit: { price: 64.5, source: 'broker' },
  candles: [[600, 64.5, 64.6, 64.4, 64.55], [660, 64.55, 64.56, 64.48, 64.5]],
  analysis: {
    ok: true, trend: -1, sideways: null, read: 'PUT', setups: [], swings: [{ t: 600, kind: 'low', price: 64.4, label: 'LL' }],
    candle: { colour: 'green', open: 64.5, high: 64.6, low: 64.4, close: 64.55, upper_x: 1, lower_x: null, body_share: 0.25, size: 1.2 },
    zones: [{ kind: 'supply', lo: 64.7, hi: 64.8, t0: 0, born: 60, from: 'origin', visits: 1, answered: true }],
    breaks: [{ t0: 0, t1: 300, price: 64.6, dir: 1 }, { t0: 300, t1: 600, price: 64.4, dir: -1 }],
    room: { supply_above: 64.7, demand_below: null, up: 2, down: null },
  }, ...over,
});

describe('a trade on its chart', () => {
  it('enters on the candle about to open when pressed just before it', () => {
    expect(entryCandle({ start_t: 659, tf: 60 })).toBe(660);
    expect(entryCandle({ start_t: 672, tf: 60 })).toBe(660);
  });

  it('marks the signal candle, the entry, the end and what the strategy drew', () => {
    const g = layers(data());
    expect(g.candles).toHaveLength(2);
    expect(g.markers).toMatchObject([{ t: 660, dir: -1, label: 'PUT' }]);
    expect(g.bands[0]).toMatchObject({ t0: 600, label: 'SIGNAL' });
    expect(g.areas[0]).toMatchObject({ lo: 64.5, hi: 64.55, label: '\u00a0\u00a0\u00a0\u00a0IN 64.55 → OUT 64.5' });
    expect(g.zones[0]).toMatchObject({ kind: 'supply', tests: 1, tag: 'origin · answered here' });
    expect(g.breaks.map((b) => b.type)).toEqual(['BOS', 'CHoCH']);
  });

  it('draws the candles alone for a strategy without zones, and no line without a price', () => {
    const g = layers(data({ analysis: null, entry: { price: null, source: 'candle' } }));
    expect([g.areas, g.zones, g.swings]).toEqual([[], [], []]);
    expect(checks(data({ analysis: null }))).toEqual([]);
  });

  it('replays the chart without showing what had not happened yet', () => {
    const d = data({ candles: [[540, 64.5, 64.6, 64.4, 64.5], [600, 64.5, 64.6, 64.4, 64.55], [660, 64.55, 64.56, 64.48, 64.5]] });
    const before = upTo(d, 1);
    expect(before.candles).toHaveLength(1);
    expect([before.markers, before.bands, before.areas, before.swings]).toEqual([[], [], [], []]);
    expect(before.zones).toMatchObject([{ tag: 'origin' }]);                 // born before this candle, not yet answered
    expect(before.breaks.map((b) => b.t1)).toEqual([300]);
    const signal = upTo(d, 2);
    expect(signal.bands).toHaveLength(1);
    expect(signal.areas).toEqual([]);                                        // not entered yet
    expect(upTo(d, 3)).toEqual(layers(d));
    const running = upTo(data({ end_t: 780, candles: [[600, 1, 1, 1, 1], [660, 1, 1, 1, 1], [720, 1, 1, 1, 1]] }), 2);
    expect(running.areas[0].label).toBe('\u00a0\u00a0\u00a0\u00a0IN 64.55');      // how it ended is not told before its last candle
  });

  it('writes the conditions, and says when reading again does not agree', () => {
    const rows = checks(data());
    expect(rows.map((r) => r.label)).toEqual(['Trend on the signal candle', 'Market', 'Signal candle', 'Zone answered', 'Room ahead', 'Read again today']);
    expect(rows[0]).toMatchObject({ tone: 'up', value: 'Down-trend: the PUT goes with it' });
    expect(rows[2].value).toContain('no body to compare');
    expect(rows[4].value).toBe('No demand zone below');
    expect(rows[5]).toMatchObject({ tone: 'up', value: 'Gives the same PUT' });
    const other = data();
    if (other.analysis?.ok) other.analysis.read = null;
    expect(checks(other)[5].tone).toBe('warn');
    expect(price(0.000123456789)).toBe('0.0001234568');
    expect(price(null)).toBe('–');
  });
});
