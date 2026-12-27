// Followers / Circle / Only-me videos play while they download: the page reads one 900 KB piece at a time
// (GET /api/vmedia/:id/stream/...), and the service worker (public/sw.js) joins them into one file with
// Range support for the <video>. These tests run the real sw.js against the real routes + firestore.rules.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { world } from './harness.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const w = world();
let ana; let ben; let eve;
let id; let bytes;
const C = 900_000;

before(async () => {
  ana = await w.person('ana');
  ben = await w.person('ben');
  eve = await w.person('eve');
  assert.equal((await ben.call('POST', `/api/users/ana/follow`)).status < 300, true);
  bytes = new Uint8Array(2_500_000).map((_, i) => (i * 7) % 253); // 3 pieces: 900 000 + 900 000 + 700 000
  const r = await w.post(ana, 'for my followers', { privacy: 'followers', bytes });
  assert.equal(r.status, 201, r.error);
  id = r.video.id;
});

test('pieces can be read one at a time, only by the audience', async () => {
  const head = await ben.call('GET', `/api/vmedia/${id}/stream/head`);
  assert.equal(head.status, 200, head.error);
  assert.deepEqual({ mime: head.mime, size: head.size, chunks: head.chunks, chunk: head.chunk }, { mime: 'video/webm', size: bytes.length, chunks: 3, chunk: C });
  const parts = [];
  for (let i = 0; i < 3; i++) { const p = await ben.call('GET', `/api/vmedia/${id}/stream/${i}`); assert.equal(p.status, 200); parts.push(p.bytes); }
  assert.deepEqual(Buffer.concat(parts), Buffer.from(bytes), 'the pieces join into the original file');
  assert.equal((await ben.call('GET', `/api/vmedia/${id}/stream/3`)).status, 404);
  assert.equal((await ben.call('GET', `/api/vmedia/${id}/stream/1x`)).status, 404);
  // not following: nothing, not even the size
  assert.equal((await eve.call('GET', `/api/vmedia/${id}/stream/head`)).status, 404);
  assert.equal((await eve.call('GET', `/api/vmedia/${id}/stream/0`)).status, 404);
  assert.equal((await w.anon().call('GET', `/api/vmedia/${id}/stream/0`)).status, 404);
});

/** Load the real sw.js with a fake service-worker scope; `page` answers its questions like private-media.js does. */
function serviceWorker(person) {
  const listeners = {};
  const asked = [];
  const cacheUse = [];
  const client = {
    id: 'page1',
    postMessage(msg, [port]) {
      asked.push(msg.op === 'chunk' ? msg.i : msg.op);
      const url = msg.op === 'head' ? `/api/vmedia/${msg.id}/stream/head` : `/api/vmedia/${msg.id}/stream/${msg.i}`;
      person.call('GET', url).then((r) => {
        if (r.status !== 200) { port.postMessage({ ok: false, status: r.status }); return; }
        if (msg.op === 'head') { const { status: _s, ...h } = r; port.postMessage({ ok: true, ...h }); return; }
        const copy = r.bytes.slice();
        port.postMessage({ ok: true, bytes: copy.buffer }, [copy.buffer]);
      });
    },
  };
  const self = {
    location: new URL('http://127.0.0.1:5050/sw.js'),
    clients: { get: async (cid) => (cid === 'page1' ? client : null), matchAll: async () => [client], claim: async () => {} },
    addEventListener: (type, fn) => { listeners[type] = fn; },
    skipWaiting: () => {},
  };
  const caches = new Proxy({}, { get: (_t, k) => () => { cacheUse.push(k); return Promise.resolve({ match: async () => null, put: async () => {} }); } });
  new Function('self', 'caches', 'fetch', fs.readFileSync(path.join(ROOT, 'public/sw.js'), 'utf8'))(self, caches, () => { throw new Error('no network in this test'); });
  const get = async (url, headers = {}) => {
    let res = null;
    listeners.fetch({ request: new Request(`http://127.0.0.1:5050${url}`, { headers }), clientId: 'page1', respondWith: (p) => { res = p; } });
    return res;
  };
  return { get, asked, cacheUse, ping: () => new Promise((resolve) => { const ch = new MessageChannel(); ch.port1.onmessage = (e) => { ch.port1.close(); resolve(e.data); }; listeners.message({ data: { type: 'vmedia-ping' }, ports: [ch.port2] }); }) };
}

test('service worker: the whole file, any byte range, and playback needing only the first piece', async () => {
  const sw = serviceWorker(ben);
  assert.deepEqual(await sw.ping(), { ok: true, v: 1 });

  const all = await sw.get(`/__pm/${id}/video`);
  assert.equal(all.status, 200);
  assert.equal(all.headers.get('content-type'), 'video/webm');
  assert.equal(all.headers.get('content-length'), String(bytes.length));
  assert.equal(all.headers.get('accept-ranges'), 'bytes');
  assert.equal(all.headers.get('cache-control'), 'no-store');
  assert.deepEqual(new Uint8Array(await all.arrayBuffer()), bytes);

  // Safari's first probe
  const probe = await sw.get(`/__pm/${id}/video`, { range: 'bytes=0-1' });
  assert.equal(probe.status, 206);
  assert.equal(probe.headers.get('content-range'), `bytes 0-1/${bytes.length}`);
  assert.deepEqual(new Uint8Array(await probe.arrayBuffer()), bytes.subarray(0, 2));

  // across a piece boundary, open-ended, and from the end (a seek / the index of an older MP4)
  for (const [h, a, b] of [[`bytes=${C - 10}-${C + 20}`, C - 10, C + 20], [`bytes=${2 * C + 5}-`, 2 * C + 5, bytes.length - 1], ['bytes=-100', bytes.length - 100, bytes.length - 1], [`bytes=10-${10 * C}`, 10, bytes.length - 1]]) {
    const r = await sw.get(`/__pm/${id}/video`, { range: h });
    assert.equal(r.status, 206, h);
    assert.equal(r.headers.get('content-range'), `bytes ${a}-${b}/${bytes.length}`, h);
    assert.equal(r.headers.get('content-length'), String(b - a + 1), h);
    assert.deepEqual(new Uint8Array(await r.arrayBuffer()), bytes.subarray(a, b + 1), h);
  }
  assert.equal((await sw.get(`/__pm/${id}/video`, { range: `bytes=${bytes.length}-` })).status, 416);

  // Playback start: the player gets its first bytes after only piece 0 (piece 1 is on its way), not all 3.
  sw.asked.length = 0;
  const r = await sw.get(`/__pm/${id}/video`, { range: 'bytes=0-' });
  const reader = r.body.getReader();
  const first = await reader.read();
  assert.equal(first.value.length, C);
  assert.deepEqual(sw.asked, ['head', 0, 1], 'the first bytes arrived before pieces were read beyond the next one');
  await reader.cancel(); // the player seeked away
  await new Promise((res) => setTimeout(res, 50));
  assert.deepEqual(sw.asked, ['head', 0, 1], 'nothing more is fetched after the player stops reading');
  assert.deepEqual(sw.cacheUse, [], 'private media never touches the service worker cache');
});

test('service worker: someone outside the audience gets nothing', async () => {
  const sw = serviceWorker(eve);
  const r = await sw.get(`/__pm/${id}/video`);
  assert.equal(r.status, 404);
  assert.deepEqual(sw.asked, ['head'], 'no piece was even asked for');
});
