import { usePref } from '../prefs';
import { usePeriod } from './PeriodFilter';
import { Seg } from './settingsControls';

export const BOT_TABS: [string, string][] = [['full', 'Full report'], ['overview', 'Overview'], ['streaks', 'Streaks'], ['stakes', 'Stakes & recovery'], ['pairs', 'Pairs'], ['time', 'Days & hours'], ['setups', 'Direction & setups'], ['activity', 'Trades & decisions']];
export type Source = 'bot' | 'quotex';
export type AccountPick = 'all' | 'demo' | 'live';

/** A stored choice, or the default when what is stored is not one of the choices any more. */
const oneOf = <T extends string>(v: unknown, all: readonly T[], def: T): T => (all.includes(v as T) ? (v as T) : def);

/** The filters and the open tab of a bot report, kept on your account under `keep` so a refresh leaves them as you set them. Your own bot, one account's report and the
 *  comparison of all accounts share them on the Bot page, so switching between those keeps the same view. */
export function useBotFilters(keep: string, liveLabel = 'Live') {
  const [rawSource, setSource] = usePref<Source>(`${keep}.source`, 'bot');
  const [rawAcct, setAcct] = usePref<AccountPick>(`${keep}.account`, 'all');
  const [rawTab, setTab] = usePref<string>(`${keep}.tab`, 'full');
  const source = oneOf(rawSource, ['bot', 'quotex'], 'bot');
  const acct = oneOf(rawAcct, ['all', 'demo', 'live'], 'all');
  const tab = oneOf(rawTab, BOT_TABS.map(([k]) => k), 'full');
  const period = usePeriod(`${keep}.period`);
  const [rawStrategy, setStrategy] = usePref<string>(`${keep}.strategy`, '');
  const strategy = source === 'bot' && typeof rawStrategy === 'string' ? rawStrategy : '';       // Quotex's own orders do not say which strategy they came from
  const strategyQuery = strategy ? `&strategy=${encodeURIComponent(strategy)}` : '';
  const controls = (
    <>
      <Seg label="Trades counted" value={source} onChange={setSource} options={[['bot', 'Bot trades'], ['quotex', 'All Quotex trades']]} />
      <Seg label="Account" value={acct} onChange={setAcct} options={[['all', 'All'], ['demo', 'Demo'], ['live', liveLabel]]} />
      {period.controls}
    </>
  );
  return { source, acct, tab, setTab, period, controls, strategy, setStrategy, strategyQuery };
}
