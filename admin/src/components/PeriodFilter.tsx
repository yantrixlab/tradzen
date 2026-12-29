import { periodLabel, periodQuery, periodSpan, RANGES } from '../lib/bot';
import { usePref } from '../prefs';
import { Seg } from './settingsControls';

interface Picked { range: string; from: string; to: string }

/** The period of a report: a quick choice, or a From and To date and time on your own clock. Picking one clears the other. The choice is kept on your account under
 *  `save` (prefs.ts), so it is still there after a refresh. query: what to add to the request (&since=…&until=…); key: changes whenever the choice does. */
export function usePeriod(save: string, initial = 'week') {
  const [kept, setKept] = usePref<Picked>(save, { range: initial, from: '', to: '' });
  const range = RANGES.some(([k]) => k === kept?.range) ? kept.range : initial;
  const from = typeof kept?.from === 'string' ? kept.from : '', to = typeof kept?.to === 'string' ? kept.to : '';
  const custom = !!(from || to);
  const span = periodSpan(range, from, to);
  const field = (label: string, value: string, set: (v: string) => void, limit: { min?: string; max?: string }) => (
    <label className="flex items-center gap-1">{label}
      <input type="datetime-local" className="input !w-auto !py-1 text-xs" value={value} {...limit} onChange={(e) => set(e.target.value)} />
    </label>
  );
  const controls = (
    <>
      <Seg label="Period" value={custom ? '' : range} onChange={(k) => setKept({ range: k, from: '', to: '' })} options={RANGES} />
      <div role="group" aria-label="From and to, date and time" className="flex flex-wrap items-center gap-2 text-xs font-semibold text-mut">
        {field('From', from, (v) => setKept({ range, from: v, to }), { max: to || undefined })}
        {field('To', to, (v) => setKept({ range, from, to: v }), { min: from || undefined })}
        {custom && <button type="button" className="btn btn-sm" onClick={() => setKept({ range, from: '', to: '' })}>Clear</button>}
        {span.from !== null && span.to !== null && span.from >= span.to && <span role="alert" className="text-down">From is after To</span>}
      </div>
    </>
  );
  return { query: periodQuery(span), key: custom ? `${from}~${to}` : range, label: periodLabel(range, from, to), controls };
}
