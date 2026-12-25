// Tradzen Bot - the Kokoro voice (open source, Apache 2.0) running on this computer. This worker turns a sentence into sound and tts.js plays it. The words never leave the
// computer: only the voice model (92 MB) and the voice itself are fetched from Hugging Face, once, and then kept in the browser's cache.
import { KokoroTTS, env } from './vendor/kokoro/kokoro.web.js';

env.wasmPaths = new URL('./vendor/kokoro/', import.meta.url).href;      // the engine that ships with the extension, never one from the internet
// The library warns when a download does not say its size. It then reads the file all the same, but Chrome lists every warning under the extension's "Errors".
const warn = console.warn.bind(console);
console.warn = (...a) => { if (!String(a[0]).startsWith('Unable to determine content-length')) warn(...a); };
const MODEL = 'onnx-community/Kokoro-82M-v1.0-ONNX';
let loading = null;
const warmed = new Set();

function model() {
  if (!loading) {
    loading = KokoroTTS.from_pretrained(MODEL, {
      dtype: 'q8', device: 'wasm',
      progress_callback: (p) => { if (p && p.status === 'progress' && /\.onnx$/.test(p.file || '')) postMessage({ type: 'progress', percent: Math.floor(p.progress) }); },
    }).catch((e) => { loading = null; throw e; });
  }
  return loading;
}

let chain = Promise.resolve();                                           // one sentence at a time, in the order asked
onmessage = (e) => {
  const m = e.data;
  chain = chain.then(async () => {
    try {
      const tts = await model();
      if (m.type === 'load') {
        if (!warmed.has(m.voice)) { await tts.generate('Ready.', { voice: m.voice }); warmed.add(m.voice); }      // fetches the voice and runs the engine once
        postMessage({ type: 'ready', voice: m.voice });
        return;
      }
      const t0 = performance.now(), a = await tts.generate(m.text, { voice: m.voice }), samples = new Float32Array(a.audio);      // a copy: the engine's own memory cannot be handed over
      warmed.add(m.voice);
      postMessage({ type: 'audio', id: m.id, samples, rate: a.sampling_rate, ms: Math.round(performance.now() - t0) }, [samples.buffer]);
    } catch (err) {
      postMessage({ type: 'error', id: m.id, voice: m.voice, err: String((err && err.message) || err).slice(0, 200) });
    }
  });
};
