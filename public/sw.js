// Vemy service worker: makes the app installable, opens it fast and shows a friendly page when offline.
// - The app's own files (code, styles, fonts, icons) are kept on the device, so opening Vemy again does not
//   wait for the network for each of them. They are thrown away as soon as a new version is deployed
//   (public/version.json changes on every deploy), so the app is never a mix of old and new files.
// - It never caches API responses, Firestore, videos or anything from another site, so feeds, Hi5s and
//   uploads are always live.
const SHELL = 'vemy-shell-v3';
const STATIC = 'vemy-static';
const META = 'vemy-meta';
const OFFLINE_URL = '/offline.html';
const ASSET = /\.(?:js|css|woff2|png|svg|jpg|webp|webmanifest|bin)$/;

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(SHELL).then((c) => c.addAll([OFFLINE_URL, '/icons/aura-192.png'])).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => ![SHELL, STATIC, META].includes(k)).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

/** Compare the deployed version with the one the saved files belong to; on a change, drop the saved files. */
async function checkVersion() {
  try {
    const r = await fetch('/version.json', { cache: 'no-store' });
    if (!r.ok) return;
    const d = await r.json();
    const key = `${d.major}.${d.minor}.${d.build}.${d.builtAt || ''}`;
    const meta = await caches.open(META);
    const old = await meta.match('/__build');
    if (old && (await old.text()) === key) return;
    await caches.delete(STATIC);
    await meta.put('/__build', new Response(key));
  } catch { /* offline: keep what we have */ }
}

// ---- Followers / Circle / Only-me videos, played while they download ----
// Their pieces (vmedia/{id}/chunks/{i}, 900 KB each) can only be read by the post's audience, so the
// service worker does not read Firestore itself: it asks the page that is playing the video (which is
// signed in, and checked by firestore.rules) for one piece at a time, and hands them to the <video> as
// one ordinary file (with Range support, which Safari needs). Nothing here is ever put in a cache.
const PM_PATH = /^\/__pm\/([A-Za-z0-9_-]{1,128})\/video$/;

function askPage(client, msg, ms = 30_000) {
  return new Promise((resolve, reject) => {
    const ch = new MessageChannel();
    const t = setTimeout(() => { ch.port1.close(); reject(Object.assign(new Error('page did not answer'), { status: 504 })); }, ms);
    ch.port1.onmessage = (e) => {
      clearTimeout(t);
      ch.port1.close();
      if (e.data?.ok) resolve(e.data); else reject(Object.assign(new Error('refused'), { status: e.data?.status || 502 }));
    };
    client.postMessage(msg, [ch.port2]);
  });
}

async function pageFor(event) {
  const own = event.clientId ? await self.clients.get(event.clientId) : null;
  if (own) return own;
  const all = await self.clients.matchAll({ type: 'window' });
  return all.find((c) => c.focused) || all.find((c) => c.visibilityState === 'visible') || all[0] || null;
}

/** "bytes=a-b" -> [a, b]; null = whole file; false = cannot be served (416). */
function parseRange(h, total) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(h || '').trim());
  if (!m || (!m[1] && !m[2])) return null;
  let a; let b;
  if (!m[1]) { a = Math.max(0, total - Number(m[2])); b = total - 1; } else { a = Number(m[1]); b = m[2] ? Math.min(Number(m[2]), total - 1) : total - 1; }
  return a > b || a >= total ? false : [a, b];
}

async function privateMedia(event, id) {
  const fail = (status) => new Response(null, { status, headers: { 'Cache-Control': 'no-store' } });
  const client = await pageFor(event);
  if (!client) return fail(503);
  let head;
  try { head = await askPage(client, { type: 'vmedia', op: 'head', id }); } catch (e) { return fail(e.status === 404 ? 404 : 502); }
  const total = head.size; const C = head.chunk;
  const range = parseRange(event.request.headers.get('range'), total);
  if (range === false) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${total}`, 'Cache-Control': 'no-store' } });
  const [start, end] = range || [0, total - 1];
  const first = Math.floor(start / C); const last = Math.floor(end / C);
  const get = (k) => { const p = askPage(client, { type: 'vmedia', op: 'chunk', id, i: k }).then((r) => new Uint8Array(r.bytes)); p.catch(() => {}); return p; };
  let k = first;
  let next = get(k); // the next piece is always already on its way (one ahead of the player)
  const body = new ReadableStream({
    async pull(ctl) {
      try {
        const bytes = await next;
        const at = k++;
        next = k <= last ? get(k) : null;
        if (bytes.length !== Math.min(C, total - at * C)) throw new Error('unexpected piece size');
        ctl.enqueue(bytes.subarray(at === first ? start - at * C : 0, at === last ? end - at * C + 1 : bytes.length));
        if (!next) ctl.close();
      } catch (e) { next = null; ctl.error(e); }
    },
    cancel() { next = null; }, // the player seeked or stopped: fetch no more pieces
  }, { highWaterMark: 0 });
  const headers = { 'Content-Type': head.mime, 'Content-Length': String(end - start + 1), 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' };
  if (range) headers['Content-Range'] = `bytes ${start}-${end}/${total}`;
  return new Response(body, { status: range ? 206 : 200, headers });
}

self.addEventListener('message', (event) => {
  // the page checks that this version of the service worker can stream private videos
  if (event.data?.type === 'vmedia-ping') event.ports[0]?.postMessage({ ok: true, v: 1 });
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const pm = url.origin === self.location.origin && PM_PATH.exec(url.pathname);
  if (pm) { event.respondWith(privateMedia(event, pm[1])); return; }
  if (req.mode === 'navigate') {
    // the page itself always comes from the network (with the version check alongside it)
    event.respondWith(Promise.all([fetch(req), checkVersion()]).then(([res]) => res).catch(() => caches.match(OFFLINE_URL)));
    return;
  }
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/') || url.pathname === '/version.json' || url.pathname === '/sw.js') return;
  if (!ASSET.test(url.pathname) || req.headers.has('range')) return;
  event.respondWith((async () => {
    const cache = await caches.open(STATIC);
    const hit = await cache.match(req, { ignoreSearch: false });
    if (hit) return hit;
    const res = await fetch(req);
    if (res.ok && res.type === 'basic') cache.put(req, res.clone()).catch(() => {});
    return res;
  })());
});
