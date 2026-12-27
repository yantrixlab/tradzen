import { describe, expect, it } from 'vitest';
import { barWidth, botState, BotTotals, codeLabel, codeTone, periodLabel, periodQuery, periodSpan, verdictText } from './bot';

const T = (o: Partial<BotTotals> = {}): BotTotals => ({ trades: 0, finished: 0, wins: 0, losses: 0, open: 0, refunds: 0, unconfirmed: 0, staked: 0, net: 0, win_rate: null, lo: null, hi: null, break_even: null, verdict: null, ...o });

describe('codeLabel / codeTone', () => {
  it('words the known reasons, shows a newer one as it is and explains a failed placement', () => {
    expect(codeLabel('payout')).toBe('Payout too low');
    expect(codeLabel('max-losses')).toBe('Losing streak limit');
    expect(codeLabel('some-new-code')).toBe('some new code');
    expect(codeLabel('failed-stake')).toBe('Could not place it (stake)');
  });
  it('taken is green, a safety stop a warning, a failed placement red, the rest plain', () => {
    expect(codeTone('trade', 'trade')).toBe('up');
    expect(codeTone('daily-loss', 'skip')).toBe('warn');
    expect(codeTone('failed-pair', 'skip')).toBe('down');
    expect(codeTone('late', 'skip')).toBe('mut');
  });
});

describe('verdictText', () => {
  it('says nothing can be judged without finished trades', () => {
    expect(verdictText(undefined)).toMatch(/nothing to judge/);
    expect(verdictText(T())).toMatch(/nothing to judge/);
  });
  it('only calls a record above or below break-even when the whole range is', () => {
    const base = { finished: 400, win_rate: 0.6, lo: 0.552, hi: 0.646, break_even: 0.5405 };
    expect(verdictText(T({ ...base, verdict: 'above' }))).toMatch(/whole range is above break-even/);
    expect(verdictText(T({ ...base, win_rate: 0.45, lo: 0.4, hi: 0.5, verdict: 'below' }))).toMatch(/loses money over time/);
    const small = verdictText(T({ finished: 10, win_rate: 0.7, lo: 0.4, hi: 0.89, break_even: 0.541, verdict: 'unclear' }));
    expect(small).toMatch(/too few trades to tell/); expect(small).toMatch(/Break-even at this payout is 54\.1%/);
  });
});

describe('botState', () => {
  it('tells never connected, offline, stopped by a safety stop, idle and running apart', () => {
    expect(botState(undefined).label).toBe('NEVER CONNECTED');
    expect(botState({ seen: null, online: false }).label).toBe('NEVER CONNECTED');
    expect(botState({ seen: 1, online: false }).label).toBe('OFFLINE');
    expect(botState({ seen: 1, online: true, killed: 'wrong account' })).toMatchObject({ tone: 'down', label: 'STOPPED', detail: 'wrong account' });
    expect(botState({ seen: 1, online: true, enabled: false, account: 'demo' }).label).toBe('IDLE');
    expect(botState({ seen: 1, online: true, enabled: true, account: 'demo', mode: 'auto' })).toMatchObject({ tone: 'up', label: 'RUNNING · DEMO' });
  });
  it('running on the real account is never shown as calm green', () => {
    expect(botState({ seen: 1, online: true, enabled: true, account: 'live', mode: 'confirm' })).toMatchObject({ tone: 'down', label: 'RUNNING · LIVE', detail: 'It asks you before each trade.' });
  });
});

describe('ranges and bars', () => {
  it('turns a quick choice into calendar times, today from midnight', () => {
    const now = new Date(2026, 11, 27, 15, 30), at = (d: number, h = 0, m = 0) => new Date(2026, 11, d, h, m).getTime() / 1000;
    expect([periodSpan('today', '', '', now).from, periodSpan('week', '', '', now).from, periodSpan('all', '', '', now).from]).toEqual([at(27), at(21), null]);
    expect(periodQuery(periodSpan('today', '', '', now))).toBe(`&since=${at(27)}`);
    expect(periodQuery(periodSpan('all', '', '', now))).toBe('');
  });
  it('takes a From and To picked by hand over the quick choice, the whole last minute included', () => {
    const at = (h: number, m: number) => new Date(2026, 11, 27, h, m).getTime() / 1000;
    expect(periodSpan('today', '2026-12-27T07:00', '2026-12-27T09:30')).toEqual({ from: at(7, 0), to: at(9, 31) });
    expect(periodSpan('today', '', '2026-12-27T09:30')).toEqual({ from: null, to: at(9, 31) });
    expect(periodSpan('week', '2026-12-27T07:00', '')).toEqual({ from: at(7, 0), to: null });
    expect([periodLabel('month', '', ''), periodLabel('month', '2026-12-27T07:00', '').endsWith('– now')]).toEqual(['30 days', true]);
  });
  it('sizes a bar against the biggest day and survives an all-zero list', () => {
    expect(barWidth(-5, 10)).toBe(50); expect(barWidth(10, 10)).toBe(100); expect(barWidth(30, 10)).toBe(100); expect(barWidth(0, 0)).toBe(0);
  });
});
