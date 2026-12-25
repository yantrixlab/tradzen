// Tradzen Bot - the offscreen document of the Kokoro voice: it holds the worker that makes the sound (tts-worker.js) and plays it. background.js opens it when the voice is
// first needed. Each sentence is made once and kept, so the words said again and again ("Stake 50, 1 minute.") come at once.
(() => {
  'use strict';
  const KEEP = 150;                                               // sentences kept
  let worker = null, ids = 0, percent = null, err = '', ms = null, ctx = null, waiting = null, playing = false;
  const ready = new Set(), asked = new Set(), pending = new Map(), cache = new Map();

  const sentences = (t) => (String(t).match(/[^.!?]+(?:[.!?]+(?!\s)[^.!?]+)*[.!?]*/g) || []).map((s) => s.trim()).filter(Boolean);
  const status = (voice) => ({ state: ready.has(voice) ? 'ready' : err ? 'error' : 'loading', percent, err, ms });

  function fromWorker(e) {
    const m = e.data;
    if (m.type === 'progress') percent = m.percent;
    else if (m.type === 'ready') { ready.add(m.voice); asked.delete(m.voice); err = ''; }
    else if (m.type === 'audio') { ms = m.ms; const p = pending.get(m.id); if (p) { pending.delete(m.id); p.resolve({ samples: m.samples, rate: m.rate }); } }
    else if (m.type === 'error') {
      const p = pending.get(m.id);
      if (p) { pending.delete(m.id); p.reject(new Error(m.err)); } else { err = m.err; asked.delete(m.voice); }
    }
  }
  function start() {
    if (worker) return;
    worker = new Worker('tts-worker.js', { type: 'module' });
    worker.onmessage = fromWorker;
    worker.onerror = (e) => { err = (e && e.message) || 'the voice engine did not start'; asked.clear(); pending.forEach((p) => p.reject(new Error(err))); pending.clear(); worker = null; };
  }
  function load(voice) {
    start();
    if (ready.has(voice) || asked.has(voice)) return;
    err = ''; asked.add(voice); worker.postMessage({ type: 'load', voice });
  }

  function sound(text, voice) {
    const key = voice + '|' + text;
    if (cache.has(key)) return cache.get(key);
    start();
    const id = ++ids, made = new Promise((resolve, reject) => { pending.set(id, { resolve, reject }); worker.postMessage({ type: 'say', id, text, voice }); });
    cache.set(key, made);
    made.catch(() => cache.delete(key));
    if (cache.size > KEEP) cache.delete(cache.keys().next().value);
    return made;
  }
  async function play({ samples, rate }) {
    ctx = ctx || new AudioContext();
    if (ctx.state === 'suspended') await ctx.resume();
    const buffer = ctx.createBuffer(1, samples.length, rate);
    buffer.getChannelData(0).set(samples);
    const src = ctx.createBufferSource();
    src.buffer = buffer; src.connect(ctx.destination);
    await new Promise((done) => { src.onended = done; src.start(); setTimeout(done, (samples.length / rate) * 1000 + 1000); });
  }
  /** One message at a time; of those that arrive meanwhile only the newest is said (never a queue of old news). */
  async function pump() {
    if (playing) return;
    playing = true;
    while (waiting) {
      const job = waiting; waiting = null;
      const made = sentences(job.text).map((s) => sound(s, job.voice));      // all asked for now, so the next is ready when this one ends
      made.forEach((p) => p.catch(() => {}));
      try { for (const p of made) await play(await p); err = ''; } catch (e) { err = String((e && e.message) || e).slice(0, 200); }
    }
    playing = false;
  }

  chrome.runtime.onMessage.addListener((m, sender, reply) => {
    if (!m || m.to !== 'tts') return false;                      // (every message of the extension arrives here too)
    const voice = String(m.voice || '');
    if (!/^[a-z]{2}_[a-z]+$/.test(voice)) { reply({ ok: false, state: 'error', err: 'unknown voice' }); return false; }
    // a failed load is tried again when something is to be said or the voice is chosen, not by a question about its state: that would wipe the reason before it is read
    if (!ready.has(voice)) { if (m.cmd !== 'status' || !err) load(voice); }
    else if (m.cmd === 'say') { waiting = { text: String(m.text || '').slice(0, 900), voice }; pump(); }
    reply({ ok: ready.has(voice), ...status(voice) });
    return false;
  });
})();
