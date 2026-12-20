const $ = (id) => document.getElementById(id);
const say = (t, ok) => {
  $('msg').textContent = t; $('msg').className = ok === undefined ? '' : ok ? 'ok' : 'no';
  if (ok !== undefined) { $('st').className = 'st ' + (ok ? 'ok' : 'no'); $('stt').textContent = ok ? 'CONNECTED' : 'NOT CONNECTED'; }
};
const busy = (on) => { $('save').classList.toggle('busy', on); $('save').disabled = on; };
const ask = (m) => new Promise((r) => chrome.runtime.sendMessage(m, (x) => { void chrome.runtime.lastError; r(x); }));
try { $('ver').textContent = 'v' + chrome.runtime.getManifest().version; } catch (_) { /* keeps it blank */ }

(async () => {
  const c = await ask({ t: 'conn-get' });
  if (c) { $('url').value = c.url || ''; $('tok').value = c.token || ''; if (c.ok === true) say('Connected.', true); else if (c.ok === false) say(c.err, false); }
})();

$('save').addEventListener('click', async () => {
  const url = $('url').value.trim().replace(/\/$/, '') || 'http://127.0.0.1:8787';
  say('Checking…'); busy(true);
  try {
    const origin = new URL(url).origin;
    if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) {
      const ok = await chrome.permissions.request({ origins: [origin + '/*'] });
      if (!ok) { busy(false); return say('Permission to reach ' + origin + ' was not given.', false); }
    }
  } catch (_) { busy(false); return say('That is not a valid address.', false); }
  await ask({ t: 'conn-set', url, token: $('tok').value });
  const r = await ask({ t: 'conn-test' });
  busy(false);
  say(r && r.ok ? 'Connected. Open your Quotex tab.' : (r && r.err) || 'No answer.', !!(r && r.ok));
});
