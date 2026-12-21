/* Tradzen Bot - ISOLATED-world relay for the market-data tap (feed-hook.js lives in the page, this lives in the extension and is the only way across).
 * page (feed-hook.js) -> window.postMessage({__tzf: 2, items}) -> here -> background worker; and the background's "send me these pairs" -> page.
 * Runs at document_start so it is listening before the first frame arrives. */
(() => {
  'use strict';
  if (window.__tzfRelay) return;
  window.__tzfRelay = true;
  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data) return;
    try {
      if (e.data.__tzf === 2 && Array.isArray(e.data.items)) chrome.runtime.sendMessage({ t: 'feed', items: e.data.items, sniffer: !!e.data.sniffer });
      else if (e.data.__tzfPing) window.postMessage({ __tzfReady: 1 }, '*');
    } catch (_) { /* the extension was reloaded: this page needs a refresh */ }
  });
  try {
    chrome.runtime.onMessage.addListener((m) => {
      if (m && Array.isArray(m.tzfWant)) window.postMessage({ __tzfWant: m.tzfWant }, '*');
    });
  } catch (_) { /* ignore */ }
  window.postMessage({ __tzfReady: 1 }, '*');
})();
