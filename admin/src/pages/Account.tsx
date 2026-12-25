import { FormEvent, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { ago } from '../format';
import { useMe } from '../hooks';
import { useExtension } from '../components/AccountBar';
import { Badge, Card, Empty, PageTitle } from '../components/ui';

interface Token { id: number; label: string; feeder: boolean; created: number; last_used: number | null }

/** Change the own password. With `forced` (a new or reset account) it is the only thing the person can do until it is done. */
export function PasswordForm({ forced = false }: { forced?: boolean }) {
  const qc = useQueryClient();
  const [old, setOld] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const save = useMutation({
    mutationFn: () => api('/api/auth/password', { body: { old, new: next } }),
    onSuccess: () => { setMsg({ ok: true, text: 'Password changed.' }); setOld(''); setNext(''); setAgain(''); qc.invalidateQueries({ queryKey: ['me'] }); },
    onError: (e: Error) => setMsg({ ok: false, text: e.message }),
  });
  const mismatch = again !== '' && again !== next;
  function submit(e: FormEvent) { e.preventDefault(); setMsg(null); if (!mismatch) save.mutate(); }
  return (
    <form onSubmit={submit} className="space-y-3">
      <div><label className="label" htmlFor="op">Current password</label><input id="op" type="password" autoComplete="current-password" className="input" value={old} onChange={(e) => setOld(e.target.value)} required /></div>
      <div><label className="label" htmlFor="np">New password</label><input id="np" type="password" autoComplete="new-password" className="input" value={next} onChange={(e) => setNext(e.target.value)} minLength={8} required /></div>
      <div><label className="label" htmlFor="rp">Repeat new password</label><input id="rp" type="password" autoComplete="new-password" className="input" value={again} onChange={(e) => setAgain(e.target.value)} required />
        {mismatch && <p className="mt-1 text-xs text-down">The two passwords differ.</p>}</div>
      {msg && <div role="status" className={`rounded-lg border px-3 py-2 text-sm ${msg.ok ? 'border-up/40 bg-up/10 text-up' : 'border-down/40 bg-down/10 text-down'}`}>{msg.text}</div>}
      <button className="btn btn-primary" disabled={save.isPending || !old || next.length < 8 || mismatch || !again}>{forced ? 'Choose my password' : 'Change password'}</button>
      <p className="note">At least 8 characters; nothing common like “password”.</p>
    </form>
  );
}

/** Link the Chrome extension to this account with a personal access token (shown once). */
function Tokens({ isAdmin }: { isAdmin: boolean }) {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['tokens'], queryFn: () => api<Token[]>('/api/tokens') });
  const [label, setLabel] = useState('my browser');
  const [feeder, setFeeder] = useState(false);
  const [fresh, setFresh] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const make = useMutation({
    mutationFn: () => api<{ secret: string }>('/api/tokens', { body: { label, feeder } }),
    onSuccess: (r) => { setFresh(r.secret); setCopied(false); qc.invalidateQueries({ queryKey: ['tokens'] }); },
  });
  const revoke = useMutation({ mutationFn: (id: number) => api(`/api/tokens/${id}`, { method: 'DELETE' }), onSuccess: () => qc.invalidateQueries({ queryKey: ['tokens'] }) });
  return (
    <Card title="Chrome extension">
      <p className="note mb-3">The easy way: open the extension popup, go to <b className="text-fg">Connection</b> and sign in with the same username and password as here (browsers that signed in this way show up below too). Or create an access token here and paste it into the popup. Revoke a browser to disconnect it.</p>
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-[180px] flex-1"><label className="label" htmlFor="tl">Name</label><input id="tl" className="input" value={label} maxLength={60} onChange={(e) => setLabel(e.target.value)} /></div>
        {isAdmin && <label className="flex items-center gap-2 pb-2 text-sm"><input type="checkbox" checked={feeder} onChange={(e) => setFeeder(e.target.checked)} />Price feed (the tab that streams Quotex prices)</label>}
        <button className="btn btn-primary" onClick={() => make.mutate()} disabled={make.isPending}>Create token</button>
      </div>
      {make.isError && <p className="mt-2 text-sm text-down">{(make.error as Error).message}</p>}
      {fresh && (
        <div className="mt-3 rounded-lg border border-warn/40 bg-warn/10 p-3">
          <div className="text-sm font-semibold text-warn">Copy it now: it is shown only once.</div>
          <div className="mt-2 flex items-center gap-2">
            <code className="min-w-0 flex-1 select-all break-all rounded bg-panel2 px-2 py-1.5 text-xs">{fresh}</code>
            <button className="btn btn-sm" onClick={() => { navigator.clipboard?.writeText(fresh).then(() => setCopied(true)).catch(() => undefined); }}>{copied ? 'Copied' : 'Copy'}</button>
          </div>
        </div>
      )}
      <div className="mt-4 overflow-x-auto">
        {!list.data?.length ? <Empty>No token yet.</Empty> : (
          <table className="w-full text-sm">
            <thead><tr>{['Name', 'Type', 'Created', 'Last used', ''].map((h) => <th key={h} className="th">{h}</th>)}</tr></thead>
            <tbody>{list.data.map((t) => (
              <tr key={t.id}>
                <td className="td font-medium">{t.label}</td>
                <td className="td">{t.feeder ? <Badge tone="acc">PRICE FEED</Badge> : <Badge>ALERTS</Badge>}</td>
                <td className="td text-mut">{ago(t.created)}</td><td className="td text-mut">{t.last_used ? ago(t.last_used) : 'never'}</td>
                <td className="td text-right"><button className="btn btn-sm btn-danger" onClick={() => { if (confirm(`Revoke “${t.label}”? The extension using it stops working.`)) revoke.mutate(t.id); }}>Revoke</button></td>
              </tr>))}</tbody>
          </table>
        )}
      </div>
    </Card>
  );
}

/** The Quotex account this Tradzen account is tied to: set automatically the first time the extension sees the account, changed only by an admin. */
function QuotexLink({ linked, hint, at, enforced }: { linked: boolean; hint: string | null | undefined; at: number | null | undefined; enforced: boolean }) {
  return (
    <Card title="Quotex account">
      {!enforced ? <p className="note">This server does not tie accounts together.</p> : linked ? (
        <div className="flex items-start gap-3">
          <Badge tone="up">LINKED</Badge>
          <div className="text-sm">
            <div>Quotex account ending in <b className="tabular-nums">···{hint || '?'}</b>{at ? <span className="text-mut"> · linked {ago(at)}</span> : null}</div>
            <p className="note mt-1">Your trades, balance and alerts follow this account only. If you log into another Quotex account in the browser, nothing is saved and no alerts are shown until you are back on this one. To use a different Quotex account, ask your admin to unlink this one.</p>
          </div>
        </div>
      ) : (
        <div className="flex items-start gap-3">
          <Badge tone="warn">NOT LINKED YET</Badge>
          <p className="note">The first time the extension sees your Quotex account (after you sign in there and open or place a trade), this Tradzen account is tied to it automatically. Only that account can then send trades and balance here.</p>
        </div>
      )}
    </Card>
  );
}

/** The candles this account's extension added to the shared candle store (everybody's backtests and signals use them). */
function SharedCandles() {
  const q = useQuery({ queryKey: ['contrib-mine'], queryFn: () => api<{ enabled: boolean; paused: { reason: string } | null; today: { new: number; dup: number; rejected: number }; week: { received: number; new: number; dup: number; conflict: number; rejected: number }; stored: number }>('/api/contrib/mine'), refetchInterval: 60000 });
  const d = q.data;
  const n = (x: number) => x.toLocaleString();
  return (
    <Card title="Shared candles">
      {!d ? <p className="note">…</p> : !d.enabled ? <p className="note">This server does not collect candles from extensions.</p> : (
        <div className="space-y-2 text-sm">
          <div className="flex items-center gap-2">{d.paused ? <Badge tone="down">PAUSED</Badge> : <Badge tone="up">SHARING</Badge>}<span className="note">{d.paused ? 'Your admin paused your candle contributions. Trades and alerts are not affected.' : 'Your extension adds the chart history your Quotex page loads to the one candle store everybody uses.'}</span></div>
          <div className="grid grid-cols-3 gap-2 text-center">
            <div className="rounded border border-line p-2"><div className="text-lg font-semibold tabular-nums">{n(d.today.new)}</div><div className="note">new today</div></div>
            <div className="rounded border border-line p-2"><div className="text-lg font-semibold tabular-nums">{n(d.week.new)}</div><div className="note">new in 7 days</div></div>
            <div className="rounded border border-line p-2"><div className="text-lg font-semibold tabular-nums">{n(d.stored)}</div><div className="note">stored from you</div></div>
          </div>
          <p className="note">Candles the server already has are never changed, so sending the same history again is harmless. Only candles from the Quotex account linked to this account are taken.</p>
        </div>
      )}
    </Card>
  );
}

/** Where users get the Chrome extension, and how to install it. */
function GetExtensionCard() {
  const { data } = useExtension();
  if (!data?.available) return null;
  return (
    <Card title="Get the Chrome extension">
      <div className="space-y-3 text-sm">
        <a href="/download/extension.zip" download className="btn btn-primary inline-block">⬇ Download the extension{data.version ? ` (v${data.version})` : ''}</a>
        <ol className="list-decimal space-y-1 pl-5">
          <li>Unzip the downloaded file to a folder you will keep.</li>
          <li>In Chrome open <code>chrome://extensions</code> and switch on <b>Developer mode</b>.</li>
          <li>Click <b>Load unpacked</b> and choose that folder.</li>
          <li>Click the Tradzen Bot icon, open <b>Connection</b> and sign in with your Tradzen username and password. Reload your Quotex tab.</li>
        </ol>
        <p className="note">It already points at this server. It sends your chart data, trades and balance, and shows alerts. Its trading bot is off until you press <b>Start</b> in the panel on your Quotex page. If you have the older Tradzen extension, remove it. To update, download it again, replace the folder's files and press reload on <code>chrome://extensions</code>.</p>
      </div>
    </Card>
  );
}

/** The live prices this account's extension streams (one account holds each pair; the price feed has priority). */
function LivePrices() {
  const q = useQuery({ queryKey: ['livefeed-mine'], queryFn: () => api<{ enabled: boolean; paused: { reason: string } | null; holding: { symbol: string; name: string }[]; today: { applied: number; bad: number }; week: { applied: number; bad: number; shadow_ok: number; shadow_bad: number } }>('/api/livefeed/mine'), refetchInterval: 15000 });
  const d = q.data;
  const n = (x: number) => x.toLocaleString();
  return (
    <Card title="Live prices">
      {!d ? <p className="note">…</p> : !d.enabled ? <p className="note">This server does not take live prices from extensions.</p> : (
        <div className="space-y-2 text-sm">
          <div className="flex items-center gap-2">{d.paused ? <Badge tone="down">PAUSED</Badge> : d.holding.length ? <Badge tone="up">STREAMING</Badge> : <Badge>READY</Badge>}<span className="note">{d.paused ? 'Your admin paused your live prices. Trades and alerts are not affected.' : d.holding.length ? `Your Quotex tab streams ${d.holding.map((h) => h.name).join(', ')} for everybody. Keep it open.` : 'If you open a pair that nobody else streams, your tab streams it for everybody.'}</span></div>
          <div className="grid grid-cols-3 gap-2 text-center">
            <div className="rounded border border-line p-2"><div className="text-lg font-semibold tabular-nums">{n(d.today.applied)}</div><div className="note">prices used today</div></div>
            <div className="rounded border border-line p-2"><div className="text-lg font-semibold tabular-nums">{n(d.week.applied)}</div><div className="note">used in 7 days</div></div>
            <div className="rounded border border-line p-2"><div className="text-lg font-semibold tabular-nums">{n(d.week.bad)}</div><div className="note">refused in 7 days</div></div>
          </div>
          <p className="note">One account streams each pair at a time and the admin's price feed always has priority. Only the Quotex account linked to this account is used. Prices are read from your own tab; nothing is ever clicked or traded.</p>
        </div>
      )}
    </Card>
  );
}

export default function Account() {
  const me = useMe().data;
  if (!me) return null;
  const u = me.user;
  return (
    <div>
      <PageTitle title="My account" sub={<>Signed in as <b className="text-fg">{u.username}</b> · role <b className="text-fg">{u.role}</b></>} />
      <div className="grid gap-4 lg:grid-cols-2">
        {me.auth_enabled ? <Card title="Password"><PasswordForm /></Card> : <Card title="Password"><p className="note">Sign-in is switched off on this local server, so there is no password to change.</p></Card>}
        {me.auth_enabled && <GetExtensionCard />}
        {me.auth_enabled ? <Tokens isAdmin={u.role === 'admin'} /> : <Card title="Chrome extension"><p className="note">On this local server the extension needs no token.</p></Card>}
        {me.auth_enabled && <QuotexLink linked={!!u.qx_linked} hint={u.qx_hint} at={u.qx_at} enforced={me.quotex_link !== false} />}
        {me.auth_enabled && <SharedCandles />}
        {me.auth_enabled && <LivePrices />}
      </div>
    </div>
  );
}
