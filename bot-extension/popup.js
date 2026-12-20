const $ = (id) => document.getElementById(id);
const say = (t, ok) => { $('msg').textContent = t; $('msg').className = ok === undefined ? '' : ok ? 'ok' : 'no'; };
const ask = (m) => new Promise((r) => chrome.runtime.sendMessage(m, (x) => { void chrome.runtime.lastError; r(x); }));
try { $('ver').textContent = 'v' + chrome.runtime.getManifest().version; } catch (_) { /* keeps it blank */ }

(async () => {
  const c = await ask({ t: 'conn-get' });
  if (c) { $('url').value = c.url || ''; $('tok').value = c.token || ''; if (c.ok === true) say('Connected.', true); else if (c.ok === false) say(c.err, false); }
})();

$('save').addEventListener('click', async () => {
  const url = $('url').value.trim().replace(/\/$/, '') || 'http://127.0.0.1:8787';
  say('Checking…');
  try {
    const origin = new URL(url).origin;
    if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) {
      const ok = await chrome.permissions.request({ origins: [origin + '/*'] });
      if (!ok) return say('Permission to reach ' + origin + ' was not given.', false);
    }
  } catch (_) { return say('That is not a valid address.', false); }
  await ask({ t: 'conn-set', url, token: $('tok').value });
  const r = await ask({ t: 'conn-test' });
  say(r && r.ok ? 'Connected. Open your Quotex tab.' : (r && r.err) || 'No answer.', !!(r && r.ok));
});
