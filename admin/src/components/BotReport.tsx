/** The analytics tabs of the Bot page: what backend/app/botstats.py counted, drawn. */
import { ReactNode } from 'react';
import { Card, Empty, Stat } from './ui';
import { Columns, Curve, HeatMap, Legend, LossDots, NetBars, RateBar, RateColumns, StreakLengths } from './botCharts';
import { dateTime, pct } from '../format';
import { useAmountsVisible } from '../hooks';
import { bandName, FEW, insights, Keyed, Report, SETUP_NAME, short, SIDE_NAME, stepName, Streak, Streaks } from '../lib/botStats';

type Money = (x: number | null | undefined, sign?: boolean) => string;
export type ReportTab = 'full' | 'overview' | 'streaks' | 'stakes' | 'pairs' | 'time' | 'setups';

const shortDay = (t: number) => new Date(t * 1000).toLocaleDateString([], { day: 'numeric', month: 'short' });
const netClass = (v: number) => (v > 0 ? 'text-up' : v < 0 ? 'text-down' : 'text-mut');
const Net = ({ v, money }: { v: number; money: Money }) => <span className={`font-semibold tabular-nums ${netClass(v)}`}>{money(v, true)}</span>;

/** The numbers on a money axis, blanked while amounts are hidden. */
function useAxis() {
  const [visible] = useAmountsVisible();
  return (v: number) => (visible || v === 0 ? short(v) : '••');
}

/** A table that scrolls sideways on a phone rather than squeezing its columns. */
function Table({ head, rows, left = 1 }: { head: ReactNode[]; rows: ReactNode[][]; left?: number }) {
  if (!rows.length) return <Empty>Nothing to show yet.</Empty>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full whitespace-nowrap text-sm">
        <thead><tr>{head.map((h, i) => <th key={i} className={`th ${i < left ? '' : 'text-right'}`}>{h}</th>)}</tr></thead>
        <tbody>{rows.map((r, j) => <tr key={j} className="transition hover:bg-panel2/60">{r.map((c, i) => <td key={i} className={`td tabular-nums ${i < left ? '' : 'text-right'}`}>{c}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

/** One way of splitting the trades (direction, expiry, setup ...), with each part's win rate against break-even. */
function Split({ title, note, rows, name, money, missing }: { title: string; note?: string; rows: Keyed[]; name?: (k: string) => string; money: Money; missing?: string }) {
  return (
    <Card title={title} right={note ? <span className="note">{note}</span> : null}>
      {!rows.length ? <Empty>{missing ?? 'No trades to split yet.'}</Empty> : (
        <Table head={['', 'Trades', 'Won / lost', 'Win rate', 'Staked', 'Net']} rows={rows.map((g) => [
          <span>{name ? name(g.key) : g.key}{g.entries < FEW && <span className="note" title={`Under ${FEW} trades: too few to judge`}> · few</span>}</span>,
          g.entries, `${g.wins} / ${g.losses}`, <span className="inline-flex justify-end"><RateBar rate={g.win_rate} need={g.break_even} /></span>, money(g.staked), <Net v={g.net} money={money} />,
        ])} />
      )}
    </Card>
  );
}

function Overview({ r, money }: { r: Report; money: Money }) {
  const k = r.kpi!, axis = useAxis();
  const notes = insights(r, (x, s) => money(x, s));
  const calls = r.sides.find((x) => x.key === 'CALL'), puts = r.sides.find((x) => x.key === 'PUT');
  const total = (calls?.entries ?? 0) + (puts?.entries ?? 0);
  const worst = r.streaks.longest_loss[0], best = r.streaks.longest_win[0];
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-2.5 md:grid-cols-4">
        <Stat label="Net result" value={money(k.net, true)} sub={`${money(k.staked)} staked`} tone={k.net > 0 ? 'up' : k.net < 0 ? 'down' : undefined} />
        <Stat label="Win rate" value={pct(k.win_rate)} sub={k.break_even === null ? undefined : `needs ${pct(k.break_even)} to break even`} tone={k.verdict === 'above' ? 'up' : k.verdict === 'below' ? 'down' : undefined} />
        <Stat label="Trades" value={r.counts.entries} sub={r.counts.clicks > r.counts.entries ? `from ${r.counts.clicks} clicks` : `${k.wins} won · ${k.losses} lost${k.draws ? ` · ${k.draws} refunded` : ''}`} />
        <Stat label="Current run" value={k.current ? `${k.current.n} ${k.current.kind === 'win' ? 'won' : 'lost'}` : '–'} tone={k.current?.kind === 'win' ? 'up' : k.current ? 'down' : undefined} sub="in a row" />
        <Stat label="Longest losing run" value={`${r.streaks.loss.max} in a row`} tone={r.streaks.loss.max ? 'down' : undefined} sub={worst ? `${dateTime(worst.from)} · lost ${money(-worst.net)}` : 'none yet'} />
        <Stat label="Longest winning run" value={`${r.streaks.win.max} in a row`} tone={r.streaks.win.max ? 'up' : undefined} sub={best ? `${dateTime(best.from)} · made ${money(best.net)}` : 'none yet'} />
        <Stat label="Deepest fall" value={money(k.max_drawdown)} sub="from a high of the curve" />
        <Stat label="Profit factor" value={k.profit_factor ?? '–'} sub={`${money(k.expectancy, true)} a trade · under 1 loses`} />
      </div>
      <Card title="Running profit and loss" right={<span className="note">trade by trade{k.lowest && k.lowest.net < 0 ? ` · lowest ${money(k.lowest.net)} at ${dateTime(k.lowest.t)}` : ''}</span>}>
        <Curve points={r.equity} when={dateTime} day={shortDay} value={(v) => money(v, true)} format={axis} />
        {r.counts.clicks > r.counts.entries && <p className="note mt-2"><b>How trades are counted.</b> {r.counts.clicks} clicks were made, many of them the same trade clicked again within seconds. Clicks on one pair and direction, opened before the first had closed, count here as one trade: {r.counts.entries} in all.</p>}
      </Card>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="What stands out">
          {!notes.length ? <Empty>Findings appear with more trades.</Empty> : (
            <ul className="space-y-2.5">
              {notes.map((n) => (
                <li key={n.title} className="flex gap-2.5 text-sm">
                  <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${n.tone === 'up' ? 'bg-up' : n.tone === 'down' ? 'bg-down' : n.tone === 'warn' ? 'bg-warn' : 'bg-acc'}`} aria-hidden="true" />
                  <span><b>{n.title}.</b> <span className="text-fg/85">{n.text}</span></span>
                </li>))}
            </ul>
          )}
        </Card>
        <Card title="Which direction" right={<span className="note">{total} trades</span>}>
          {total === 0 ? <Empty>No direction recorded yet.</Empty> : (
            <>
              <div className="flex h-3 gap-0.5 overflow-hidden rounded-full" aria-hidden="true">
                <span className="bg-up" style={{ width: `${((calls?.entries ?? 0) / total) * 100}%` }} />
                <span className="bg-down" style={{ width: `${((puts?.entries ?? 0) / total) * 100}%` }} />
              </div>
              <div className="mt-3 grid grid-cols-2 gap-2.5">
                {([['▲ Up (CALL)', calls, 'text-up'], ['▼ Down (PUT)', puts, 'text-down']] as const).map(([label, g, tone]) => (
                  <div key={label} className="rounded-lg border border-line bg-panel2 p-3">
                    <div className={`text-xs font-bold ${tone}`}>{label}</div>
                    <div className="mt-1 text-2xl font-bold tabular-nums">{g?.entries ?? 0}</div>
                    <div className="note">{g ? `${pct(g.win_rate, 0)} won` : 'none'}</div>
                    {g && <div className="mt-1 text-sm"><Net v={g.net} money={money} /></div>}
                  </div>))}
              </div>
            </>
          )}
        </Card>
      </div>
    </div>
  );
}

function StreakTable({ rows, money }: { rows: Streak[]; money: Money }) {
  return <Table head={['Length', 'From', 'To', 'Pairs', 'First stake', 'Largest stake', 'Net']} left={4} rows={rows.map((s) => [
    <b>{s.len}</b>, dateTime(s.from), dateTime(s.to), <span className="note">{s.pairs.join(', ')}</span>, money(s.first_stake), money(s.max_stake), <Net v={s.net} money={money} />,
  ])} />;
}

function Series({ s, unit }: { s: Streaks; unit: string }) {
  const top = s.series.findIndex(([, n]) => n === s.win.max), low = s.series.findIndex(([, n]) => n === -s.loss.max);
  return <Columns height={240} sparse format={(v) => String(Math.abs(v))} items={s.series.map(([t, n], i) => ({
    key: i, label: i === 0 || shortDay(t) !== shortDay(s.series[i - 1][0]) ? shortDay(t) : '', value: n,
    mark: i === top ? `Most won in a row: ${n} (${shortDay(t)})` : i === low ? `Most lost in a row: ${-n} (${shortDay(t)})` : undefined, tip: <><b>{Math.abs(n)} {n > 0 ? 'won' : 'lost'}</b> <span className="text-mut">{unit} in a row from {dateTime(t)}</span></>,
  }))} />;
}

function StreaksTab({ r, money }: { r: Report; money: Money }) {
  const s = r.streaks, overall = r.kpi!.win_rate, axis = useAxis();
  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Winning and losing streaks">
          <Table head={['', 'Winning', 'Losing']} rows={([['Longest', 'max'], ['Shortest', 'min'], ['Average length', 'avg'], ['Typical (median)', 'median'], ['Number of streaks', 'count']] as const)
            .map(([label, key]) => [label, <span className="text-up">{s.win[key]}</span>, <span className="text-down">{s.loss[key]}</span>])} />
        </Card>
        <Card title="How many streaks of each length" right={<Legend items={[['#3ddc1f', 'Winning'], ['#ef4444', 'Losing']]} />}>
          <StreakLengths rows={s.histogram} />
        </Card>
      </div>
      <Card title="Every streak in time order" right={<span className="note">wins up, losses down</span>}><Series s={s} unit="trades" /></Card>
      <div className="grid gap-4 2xl:grid-cols-2">
        <Card title="What the next trade did after losses in a row" right={<span className="note">overall {pct(overall, 0)}</span>}>
          <RateColumns rows={r.after_losses} overall={overall} />
          <p className="note mt-2">A column near the dashed line means the losses before it changed nothing: a losing run does not make a win due. Faded columns have under {FEW} trades, too few to judge.</p>
        </Card>
        <Card title="What each losing run cost" right={<span className="note">one dot for each run</span>}>
          <LossDots runs={s.loss_runs ?? []} money={(v) => money(v)} when={dateTime} format={axis} />
        </Card>
      </div>
      <Card title="How far losing runs went, and what they cost">
        <Table head={['Losses in a row', 'Runs', 'Total lost', 'Smallest', 'Average', 'Worst', 'Largest stake']} rows={s.loss_costs.map((c) => [c.len, c.count, money(c.total), money(c.min), money(c.avg), money(c.max), money(c.max_stake)])} />
      </Card>
      <Card title="Longest losing streaks"><StreakTable rows={s.longest_loss} money={money} /></Card>
      <Card title="Longest winning streaks"><StreakTable rows={s.longest_win} money={money} /></Card>
      {r.raw_streaks && (
        <Card title="Click by click" right={<span className="note">{r.counts.clicks} clicks · longest {r.raw_streaks.win.max} won, {r.raw_streaks.loss.max} lost</span>}>
          <Series s={r.raw_streaks} unit="clicks" />
          <p className="note mt-2">The same trade clicked several times counts once everywhere else on this page. Here every click counts.</p>
          <div className="mt-4 grid gap-4 2xl:grid-cols-[minmax(0,2fr)_minmax(0,5fr)]">
            <Table head={['Clicks', 'Winning', 'Losing']} rows={([['Longest', 'max'], ['Shortest', 'min'], ['Average length', 'avg'], ['Typical (median)', 'median'], ['Number of runs', 'count']] as const)
              .map(([label, key]) => [label, <span className="text-up">{r.raw_streaks!.win[key]}</span>, <span className="text-down">{r.raw_streaks!.loss[key]}</span>])} />
            <Table head={['Longest runs', 'Clicks', 'Separate trades', 'From', 'To', 'Stake per click', 'Net']} rows={(r.raw_runs ?? []).map((x) => [
              <span className={x.kind === 'win' ? 'text-up' : 'text-down'}>{x.kind === 'win' ? 'Won' : 'Lost'}</span>, <b>{x.len}</b>, x.entries, dateTime(x.from), dateTime(x.to),
              x.stake_min === x.stake_max ? money(x.stake_min) : `${money(x.stake_min)} to ${money(x.stake_max)}`, <Net v={x.net} money={money} />,
            ])} />
          </div>
        </Card>
      )}
    </div>
  );
}

function StakesTab({ r, money }: { r: Report; money: Money }) {
  const st = r.stakes, v = r.values;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-2.5 md:grid-cols-4">
        <Stat label="Usual first stake" value={money(st.base)} />
        <Stat label="Raised after a loss" value={`${st.recovery.bigger} of ${st.recovery.losses}`} sub="losses followed by a bigger stake" />
        <Stat label="Typical raise" value={st.recovery.ratio === null ? '–' : `× ${st.recovery.ratio}`} sub="of the stake just lost" />
        <Stat label="Same stake every time" value={money(st.flat_net, true)} tone={st.flat_net > 0 ? 'up' : st.flat_net < 0 ? 'down' : undefined} sub={`actual ${money(r.kpi!.net, true)}`} />
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Net result by stake size">
          <NetBars money={money} rows={st.bands.map((b) => ({ key: bandName(b.from, b.to), net: b.net, sub: `${b.entries}` }))} />
        </Card>
        <Card title="Stake, win, loss and payout" right={<span className="note">per click</span>}>
          <Table head={['', 'Largest', 'Smallest', 'Average', 'Median']} rows={([['Stake', v.stake], ['Profit on a win', v.win], ['Loss on a loss', v.loss], ['Payout offered', v.payout]] as const)
            .map(([label, x], i) => [label, ...(x ? [x.max, x.min, x.avg, x.median].map((n) => (i === 3 ? `${n}%` : money(n))) : ['–', '–', '–', '–'])])} />
        </Card>
      </div>
      <Card title="Detail by stake size">
        <Table head={['Stake per trade', 'Trades', 'Won', 'Lost', 'Refunded', 'Win rate', 'Staked', 'Net']} rows={st.bands.map((b) => [
          bandName(b.from, b.to), b.entries, b.wins, b.losses, b.draws, pct(b.win_rate, 0), money(b.staked), <Net v={b.net} money={money} />,
        ])} />
      </Card>
      {r.steps.length > 0 && <Split title="By recovery (MTG) step" note="the first stake and each raise after it" rows={r.steps} name={stepName} money={money} />}
    </div>
  );
}

function PairsTab({ r, money }: { r: Report; money: Money }) {
  return (
    <div className="grid gap-4 2xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <Card title="Net result by pair"><NetBars money={money} rows={r.pairs.map((p) => ({ key: p.key, net: p.net }))} /></Card>
      <Card title="Streaks and win rate" right={<span className="note">streaks counted within each pair</span>}>
        <Table head={['Pair', 'Trades', 'Win rate', 'Longest won', 'Longest lost', 'Largest stake', 'Net']} rows={r.pairs.map((p) => [
          <span>{p.key}{p.entries < FEW && <span className="note"> · few</span>}</span>, p.entries, <span className="inline-flex justify-end"><RateBar rate={p.win_rate} need={p.break_even} /></span>,
          p.max_win, p.max_loss, money(p.max_stake), <Net v={p.net} money={money} />,
        ])} />
      </Card>
    </div>
  );
}

function TimeTab({ r, money }: { r: Report; money: Money }) {
  const axis = useAxis();
  const day = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString([], { day: 'numeric', month: 'short' });
  return (
    <div className="space-y-4">
      <Card title="Net result by day">
        <Columns height={220} format={axis} values={axis} items={r.days.map((d) => ({ key: d.day, label: day(d.day), value: d.net, sub: `${d.entries}`, tip: <><b>{money(d.net, true)}</b> <span className="text-mut">{day(d.day)} · {d.entries} trades · {pct(d.win_rate, 0)} won</span></> }))} />
        <div className="mt-3">
          <Table head={['Day', 'Clicks', 'Trades', 'Win rate', 'Longest won', 'Longest lost', 'Staked', 'Net']} rows={[...r.days].reverse().map((d) => [
            day(d.day), d.clicks, d.entries, pct(d.win_rate, 0), d.max_win, d.max_loss, money(d.staked), <Net v={d.net} money={money} />,
          ])} />
        </div>
      </Card>
      <Card title="Net result by hour of day" right={<span className="note">your own clock · trades in each hour below</span>}>
        <Columns height={240} format={axis} values={axis} items={r.hours.map((h) => ({ key: h.hour, label: String(h.hour).padStart(2, '0'), value: h.net, sub: h.entries ? String(h.entries) : '', tip: <><b>{money(h.net, true)}</b> <span className="text-mut">{String(h.hour).padStart(2, '0')}:00 · {h.entries} trades · {pct(h.win_rate, 0)} won</span></> }))} />
      </Card>
      <Card title="Day of the week and hour"><HeatMap cells={r.cells} money={money} /></Card>
    </div>
  );
}

function SetupsTab({ r, money }: { r: Report; money: Money }) {
  const bot = r.source === 'bot';
  return (
    <div className="grid gap-4 2xl:grid-cols-2">
      <Split title="Direction" rows={r.sides} name={(k) => SIDE_NAME[k] ?? k} money={money} />
      <Split title="Expiry" note="from the order to its result" rows={r.expiry} money={money} />
      {bot && <Split title="Market trend at entry" note="as the strategy read it" rows={r.trend} money={money} missing="Recorded from extension 0.32.0 on: reload the extension, and it fills as the bot trades." />}
      {bot && <Split title="Which setup gave the signal" rows={r.setups} name={(k) => SETUP_NAME[k] ?? k} money={money} missing="Recorded from extension 0.32.0 on: reload the extension, and it fills as the bot trades." />}
      {bot && <Split title="How fast the trade went in" note="seconds from the open of the trade candle" rows={r.delay} money={money} />}
      {bot && <Split title="Strategy" rows={r.strategies} money={money} />}
    </div>
  );
}

/** Every section one below another, the way a printed report reads. */
function FullReport({ r, money }: { r: Report; money: Money }) {
  const parts = [['Summary', Overview], ['Winning and losing streaks', StreaksTab], ['Stake size and recovery after losses', StakesTab], ['Results by currency pair', PairsTab], ['Results by day and hour', TimeTab], ['Direction, expiry and setups', SetupsTab]] as const;
  return (
    <div className="space-y-8">
      {parts.map(([title, Part]) => (
        <section key={title} aria-label={title}>
          <h2 className="mb-3 border-b border-line pb-2 text-lg font-bold">{title}</h2>
          <Part r={r} money={money} />
        </section>))}
    </div>
  );
}

export default function BotReport({ r, tab, money }: { r: Report; tab: ReportTab; money: Money }) {
  if (!r.kpi) return <Card><Empty>{r.source === 'bot' ? 'The bot has no finished trade in this period.' : 'No finished Quotex trade in this period. The extension records them while your Quotex tab is open.'}</Empty></Card>;
  const Tab = { full: FullReport, overview: Overview, streaks: StreaksTab, stakes: StakesTab, pairs: PairsTab, time: TimeTab, setups: SetupsTab }[tab];
  return <div key={tab} className="bot-rise"><Tab r={r} money={money} /></div>;
}
