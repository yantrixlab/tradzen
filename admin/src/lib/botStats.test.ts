import { describe, expect, it } from 'vitest';
import { bandName, insights, Report, short, stepName, ticks } from './botStats';

const money = (x: number, sign?: boolean) => `${sign && x > 0 ? '+' : ''}${x}`;
const group = { entries: 100, wins: 47, losses: 53, draws: 0, win_rate: 0.47, lo: 0.38, hi: 0.53, break_even: 0.54, verdict: 'below' as const, staked: 1000, net: -100 };
const report = (over: Partial<Report> = {}): Report => ({
  kpi: { ...group, profit_factor: 0.8, expectancy: -1, max_drawdown: 200, lowest: { t: 1, net: -200 }, from: 1, to: 2, best: null, current: null },
  stakes: { base: 100, bands: [], flat_net: -70, recovery: { losses: 0, bigger: 0, ratio: null } },
  after_losses: [{ k: 3, n: 46, wins: 21 }], streaks: { loss: { max: 2 }, longest_loss: [] }, pairs: [], trend: [], ...over,
} as unknown as Report);

describe('bot analytics wording', () => {
  it('says whether the record is below break-even and what one stake size would have done', () => {
    const got = insights(report(), money);
    expect(got.map((x) => x.title)).toEqual(['Below break-even', 'With one stake size', 'After three losses']);
    expect(got[1].text).toContain('-70');
  });
  it('points out a single trade that turns the total, and compares only groups with enough trades', () => {
    const r = report({ pairs: [{ ...group, key: 'A', net: 50, entries: 40, max_win: 1, max_loss: 1, max_stake: 1 }, { ...group, key: 'B', net: -90, entries: 10, max_win: 1, max_loss: 1, max_stake: 1 }] });
    r.kpi = { ...r.kpi!, net: 10, best: { net: 50, stake: 60, name: 'EUR/NZD', t: 1 } };
    const titles = insights(r, money).map((x) => x.title);
    expect(titles).toContain('One trade changed the total');
    expect(titles).not.toContain('Pairs');
    r.kpi = { ...r.kpi!, net: -159, best: { net: 83, stake: 98, name: 'EUR/NZD', t: 1 } };          // it turns nothing round, but it is half the result
    expect(insights(r, money).map((x) => x.title)).toContain('One trade changed the total');
    r.kpi = { ...r.kpi!, net: -159, best: { net: 9, stake: 10, name: 'EUR/NZD', t: 1 } };
    expect(insights(r, money).map((x) => x.title)).not.toContain('One trade changed the total');
  });
  it('words stake bands and steps, and makes round axis steps through zero', () => {
    expect([bandName(0, 100), bandName(100, 250), bandName(5000, null)]).toEqual(['Up to 100', '100 to 250', `Over ${(5000).toLocaleString()}`]);
    expect([stepName('0'), stepName('2')]).toEqual(['First stake', 'Recovery step 2']);
    expect(ticks(-27813, 0)).toEqual([-20000, -10000, 0]);
    expect(ticks(-1, 1)).toEqual([-1, -0.5, 0, 0.5, 1]);
    expect([short(-15955), short(120), short(0.5)]).toEqual(['-16k', '120', '0.5']);
  });
});
