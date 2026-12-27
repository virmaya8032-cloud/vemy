// Media of Followers / Circle / Only-me posts lives in Firestore (vmedia/{id}), protected by the same
// rules as the post. It is fetched through the app (never a public URL) and shown from a blob: URL.
import { api } from './api.js';

const cache = new Map(); // `${id}/${part}` -> Promise<objectURL|null>
const order = [];
const MAX = 12; // keep memory bounded: at most 12 private files held at once

export function privateMediaUrl(id, part = 'video') {
  const key = `${id}/${part}`;
  if (!cache.has(key)) {
    cache.set(key, api.get(`/api/vmedia/${encodeURIComponent(id)}/${part}`).then((r) => {
      if (!r.bytes) return null;
      return URL.createObjectURL(new Blob([r.bytes], { type: r.mime }));
    }).catch((e) => { cache.delete(key); throw e; }));
    order.push(key);
    while (order.length > MAX) {
      const old = order.shift();
      cache.get(old)?.then((u) => u && setTimeout(() => URL.revokeObjectURL(u), 60_000)).catch(() => {});
      cache.delete(old);
    }
  }
  return cache.get(key);
}

/** Forget the saved copies of a post's file (after the video was edited again). */
export function forgetPrivateMedia(id) {
  forgetPieces(id);
  for (const k of [...cache.keys()]) if (k.startsWith(`${id}/`)) { cache.get(k)?.then((u) => u && setTimeout(() => URL.revokeObjectURL(u), 60_000)).catch(() => {}); cache.delete(k); }
}

/** Fill <img data-pm-cover="id"> / <video data-pm-poster="id"> placeholders inside root. */
export function hydratePrivateMedia(root) {
  for (const img of root.querySelectorAll('img[data-pm-cover]')) {
    const id = img.dataset.pmCover;
    img.removeAttribute('data-pm-cover');
    privateMediaUrl(id, 'cover').then((u) => { if (u) img.src = u; else img.classList.add('pm-nocover'); }).catch(() => img.classList.add('pm-nocover'));
  }
  for (const v of root.querySelectorAll('video[data-pm-poster]')) {
    const id = v.dataset.pmPoster;
    v.removeAttribute('data-pm-poster');
    privateMediaUrl(id, 'cover').then((u) => { if (u && !v.poster) v.poster = u; }).catch(() => {});
  }
}

// ---- playing while downloading ----
// A Followers / Circle / Only-me video is 900 KB pieces in Firestore. Instead of waiting for every
// piece and making one blob, the <video> plays /__pm/{id}/video: the service worker (sw.js) turns the
// pieces into one stream and asks this page for each piece as the player needs it, so playback starts
// after the first piece or two. The pieces are read here, through the app, so firestore.rules still decide
// who can see them; they stay only in this page's memory (a few, bounded), never in a cache on disk.
// If the service worker is missing or too old, or the stream fails, the whole file is downloaded as before.
const heads = new Map(); // id -> Promise<head>
const pieces = new Map(); // `${id}/${i}` -> Promise<Uint8Array>
const pieceSizes = new Map();
let pieceBytes = 0;
const PIECE_BUDGET = 24 * 1024 * 1024;
const revision = new Map(); // id -> n (a new URL after the video was edited)

function headOf(id) {
  if (!heads.has(id)) heads.set(id, api.get(`/api/vmedia/${encodeURIComponent(id)}/stream/head`).catch((e) => { heads.delete(id); throw e; }));
  return heads.get(id);
}
function pieceOf(id, i) {
  const key = `${id}/${i}`;
  const had = pieces.get(key);
  if (had) { pieces.delete(key); pieces.set(key, had); return had; } // most recently used last
  const p = api.get(`/api/vmedia/${encodeURIComponent(id)}/stream/${i}`).then((r) => {
    if (pieces.get(key) === p) { pieceSizes.set(key, r.bytes.length); pieceBytes += r.bytes.length; }
    for (const [k] of pieces) { // keep at most ~24 MB of pieces
      if (pieceBytes <= PIECE_BUDGET || k === key) break;
      pieceBytes -= pieceSizes.get(k) || 0; pieceSizes.delete(k); pieces.delete(k);
    }
    return r.bytes;
  }).catch((e) => { if (pieces.get(key) === p) pieces.delete(key); throw e; });
  pieces.set(key, p);
  return p;
}
function forgetPieces(id) {
  heads.delete(id);
  for (const k of [...pieces.keys()]) if (k.startsWith(`${id}/`)) { pieceBytes -= pieceSizes.get(k) || 0; pieceSizes.delete(k); pieces.delete(k); }
  revision.set(id, (revision.get(id) || 0) + 1);
}

const sw = typeof navigator !== 'undefined' ? navigator.serviceWorker : null;
if (sw) {
  sw.addEventListener('message', (e) => {
    const m = e.data;
    const port = e.ports?.[0];
    if (m?.type !== 'vmedia' || !port || typeof m.id !== 'string') return;
    const job = m.op === 'head' ? headOf(m.id).then((h) => { pieceOf(m.id, 0).catch(() => {}); return h; }) : pieceOf(m.id, Number(m.i));
    job.then((r) => {
      if (m.op === 'head') { port.postMessage({ ok: true, ...r }); return; }
      const copy = r.slice(); // our copy stays for the next loop / seek; this one moves to the service worker
      port.postMessage({ ok: true, bytes: copy.buffer }, [copy.buffer]);
    }, (err) => port.postMessage({ ok: false, status: err?.status || 0 }));
  });
  sw.startMessages?.();
  sw.addEventListener('controllerchange', () => { streamOk = null; });
}

let streamOk = null; // Promise<boolean>: does the controlling service worker stream private videos?
function canStream() {
  if (!sw?.controller || typeof MessageChannel === 'undefined') return Promise.resolve(false);
  streamOk ??= new Promise((resolve) => {
    const ch = new MessageChannel();
    const t = setTimeout(() => { resolve(false); streamOk = null; }, 1500);
    ch.port1.onmessage = (e) => { clearTimeout(t); resolve(!!e.data?.ok && e.data.v >= 1); };
    sw.controller.postMessage({ type: 'vmedia-ping' }, [ch.port2]);
  });
  return streamOk;
}

/** The address a <video> can play while it downloads, or null when only the whole-file way works here. */
export async function privateStreamUrl(id) {
  if (!(await canStream())) return null;
  const r = revision.get(id);
  return `/__pm/${encodeURIComponent(id)}/video${r ? `?r=${r}` : ''}`;
}

/** Play private video `id` in `video`: streamed when possible, otherwise (or if the stream fails) the whole file. */
export async function setPrivateVideo(video, id) {
  const whole = async () => { const u = await privateMediaUrl(id, 'video'); if (u) video.src = u; };
  const s = await privateStreamUrl(id);
  if (!s) return whole();
  const full = new URL(s, location.href).href;
  // capture: runs before the player's own error handler, which would otherwise show "can't play"
  video.addEventListener('error', function back(e) {
    if (video.src !== full) return;
    video.removeEventListener('error', back, true);
    e.stopImmediatePropagation();
    const t = video.currentTime; const playing = !video.paused;
    whole().then(() => { if (t) video.currentTime = t; if (playing) video.play?.().catch(() => {}); })
      .catch(() => video.dispatchEvent(new Event('error')));
  }, true);
  video.src = s;
}
