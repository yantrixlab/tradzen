import { BotTotals } from '../lib/bot';
import { Badge, Card, Empty } from './ui';

export interface StrategyRow { strategy: string; finished: number; wins: number; losses: number; win_rate: number | null; break_even?: number | null; net?: number; verdict?: BotTotals['verdict'] }

const pc = (x: number | null | undefined) => (x === null || x === undefined ? '–' : `${(x * 100).toFixed(1)}%`);
const VERDICT = { above: ['up', 'Above break-even'], below: ['down', 'Below break-even'], unclear: ['mut', 'Too close to tell'] } as const;

/** The strategy filter of a bot report, with how each strategy has done in the period. Picking one counts only its trades in everything under it.
 *  money: given for one account only; without it (all accounts together) there is no money and no break-even, as accounts are never added up in money. */
export default function StrategyPanel({ rows, value, onChange, money }: { rows: StrategyRow[]; value: string; onChange: (v: string) => void; money?: (x: number | null | undefined, sign?: boolean) => string }) {
  const gone = value !== '' && !rows.some((r) => r.strategy === value);          // picked, but it has no trade in this period
  const head = ['Strategy', 'Finished', 'Won / lost', 'Win rate', ...(money ? ['Needed', 'Net', 'Verdict'] : [])];
  return (
    <Card title="Accuracy by strategy" right={
      <label className="flex items-center gap-2 text-sm font-semibold">Strategy
        <select className="input !w-auto max-w-[16rem] !py-1.5" value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">All strategies</option>
          {rows.map((r) => <option key={r.strategy} value={r.strategy}>{r.strategy} · {pc(r.win_rate)}</option>)}
          {gone && <option value={value}>{value} · no trades here</option>}
        </select>
      </label>}>
      {rows.length === 0 ? <Empty>The bot has no trade in this period.</Empty> : (
        <div className="overflow-x-auto max-md:overflow-visible"><table className="stack w-full text-sm">
          <thead><tr>{head.map((h) => <th key={h} className="th whitespace-nowrap">{h}</th>)}</tr></thead>
          <tbody>{rows.map((r) => {
            const verdict = r.verdict ? VERDICT[r.verdict] : null;
            return (
              <tr key={r.strategy} className={r.strategy === value ? 'bg-panel2' : ''}>
                <td className="td stack-head" data-label="Strategy">
                  <button type="button" className="text-left font-semibold underline" aria-pressed={r.strategy === value} onClick={() => onChange(r.strategy === value ? '' : r.strategy)}>{r.strategy}</button>
                </td>
                <td className="td tabular-nums" data-label="Finished">{r.finished}</td>
                <td className="td whitespace-nowrap tabular-nums" data-label="Won / lost">{r.wins} · {r.losses}</td>
                <td className="td font-semibold tabular-nums" data-label="Win rate">{pc(r.win_rate)}</td>
                {money && <>
                  <td className="td tabular-nums text-mut" data-label="Needed">{pc(r.break_even)}</td>
                  <td className={`td whitespace-nowrap font-semibold tabular-nums ${(r.net ?? 0) > 0 ? 'text-up' : (r.net ?? 0) < 0 ? 'text-down' : 'text-mut'}`} data-label="Net">{money(r.net, true)}</td>
                  <td className="td" data-label="Verdict">{verdict ? <Badge tone={verdict[0]}>{verdict[1]}</Badge> : '–'}</td>
                </>}
              </tr>);
          })}</tbody>
        </table></div>
      )}
    </Card>
  );
}
