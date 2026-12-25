// node test_tts.js - the offscreen document of the Kokoro voice (tts.js): a fake worker stands in for the model and a fake audio output for the speaker.
const assert = require('assert'), fs = require('fs'), path = require('path'), vm = require('vm');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const posted = [], played = [];
  let listener = null, worker = null;
  class Worker { constructor() { worker = this; } postMessage(m) { posted.push(m); } }
  class AudioContext {
    constructor() { this.state = 'running'; this.destination = {}; }
    createBuffer(c, n) { const data = new Float32Array(n); return { getChannelData: () => data }; }
    createBufferSource() { const src = { connect() {}, start: () => { played.push(src.buffer.getChannelData(0)[0]); setTimeout(() => src.onended(), 5); } }; return src; }
  }
  const chrome = { runtime: { onMessage: { addListener: (f) => { listener = f; } } } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, 'tts.js'), 'utf8'), { chrome, Worker, AudioContext, setTimeout, Float32Array, Set, Map, Math, String, Promise, Error });

  const ask = (cmd, text, voice = 'af_heart') => { let out = null; listener({ to: 'tts', cmd, text, voice }, {}, (r) => { out = r; }); return out; };
  const says = () => posted.filter((m) => m.type === 'say');
  const made = (m, n) => worker.onmessage({ data: { type: 'audio', id: m.id, samples: new Float32Array([n]), rate: 24000, ms: 5 } });

  assert.strictEqual(listener({ t: 'poll' }, {}, () => assert.fail('not for the voice')), false, 'other messages of the extension are left alone');
  assert.strictEqual(ask('say', 'x', '../evil').ok, false);

  // before the model is in: not ok (the panel then uses the browser's voice), and the model is asked for once
  assert.deepStrictEqual([ask('say', 'Call.').ok, ask('status').state], [false, 'loading']);
  assert.deepStrictEqual(posted.map((m) => m.type), ['load']);
  // a download that fails stays reported while only the state is asked about, and is tried again when there is something to say
  worker.onmessage({ data: { type: 'error', voice: 'af_heart', err: 'Failed to fetch' } });
  assert.deepStrictEqual([ask('status').state, ask('status').err, posted.length], ['error', 'Failed to fetch', 1]);
  ask('say', 'Call.'); assert.strictEqual(posted.length, 2); assert.strictEqual(ask('status').state, 'loading');
  worker.onmessage({ data: { type: 'progress', percent: 40 } });
  assert.strictEqual(ask('status').percent, 40);
  worker.onmessage({ data: { type: 'ready', voice: 'af_heart' } });
  assert.strictEqual(ask('status').state, 'ready');

  // one sentence at a time is made and played, in order
  assert.strictEqual(ask('say', 'Call, EUR USD. Stake 0.83, 1 minute.').ok, true);
  assert.deepStrictEqual(says().map((m) => m.text), ['Call, EUR USD.', 'Stake 0.83, 1 minute.'], 'a decimal point does not end a sentence');
  // while it speaks, only the newest of what arrives is said afterwards
  ask('say', 'Old news.'); ask('say', 'Win, plus 41.');
  made(says()[1], 2); made(says()[0], 1);
  await sleep(40);
  assert.deepStrictEqual(says().map((m) => m.text).slice(2), ['Win, plus 41.'], 'the older waiting message was dropped');
  made(says()[2], 3);
  await sleep(30);
  assert.deepStrictEqual(played, [1, 2, 3]);

  // a sentence said before is not made again
  ask('say', 'Call, EUR USD.');
  await sleep(30);
  assert.strictEqual(says().length, 3); assert.deepStrictEqual(played, [1, 2, 3, 1]);

  // a failure is reported, and the same words are tried again next time
  ask('say', 'Broken.');
  worker.onmessage({ data: { type: 'error', id: says()[3].id, err: 'boom' } });
  await sleep(20);
  assert.strictEqual(ask('status').err, 'boom');
  ask('say', 'Broken.'); assert.strictEqual(says().length, 5);
  console.log('tts tests passed');
})().catch((e) => { console.error(e); process.exit(1); });
