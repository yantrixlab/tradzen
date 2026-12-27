import { useState } from 'react';
import { periodLabel, periodQuery, periodSpan, RANGES } from '../lib/bot';
import { Seg } from './settingsControls';

/** The period of a report: a quick choice, or a From and To date and time on your own clock. Picking one clears the other.
 *  query: what to add to the request (&since=…&until=…); key: changes whenever the choice does. */
export function usePeriod(initial = 'week') {
  const [range, setRange] = useState(initial);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const custom = !!(from || to);
  const span = periodSpan(range, from, to);
  const clear = () => { setFrom(''); setTo(''); };
  const field = (label: string, value: string, set: (v: string) => void, limit: { min?: string; max?: string }) => (
    <label className="flex items-center gap-1">{label}
      <input type="datetime-local" className="input !w-auto !py-1 text-xs" value={value} {...limit} onChange={(e) => set(e.target.value)} />
    </label>
  );
  const controls = (
    <>
      <Seg label="Period" value={custom ? '' : range} onChange={(k) => { setRange(k); clear(); }} options={RANGES} />
      <div role="group" aria-label="From and to, date and time" className="flex flex-wrap items-center gap-2 text-xs font-semibold text-mut">
        {field('From', from, setFrom, { max: to || undefined })}
        {field('To', to, setTo, { min: from || undefined })}
        {custom && <button type="button" className="btn btn-sm" onClick={clear}>Clear</button>}
        {span.from !== null && span.to !== null && span.from >= span.to && <span role="alert" className="text-down">From is after To</span>}
      </div>
    </>
  );
  return { query: periodQuery(span), key: custom ? `${from}~${to}` : range, label: periodLabel(range, from, to), controls };
}
