// On-device check for nudity and sexual content before anything is uploaded (Community Guidelines).
// Uses the open-source NSFWJS model (MobileNetV2, about 5 MB, downloaded once and then kept by the browser),
// run on the phone with TensorFlow.js: the pictures never leave the device for this check.
// The model runs in a background worker (safety-worker.js) so the screen keeps working; if a phone can't run
// workers, it runs here instead.
// It is a first filter, not a guarantee: reports (auto-hide) and admins catch what it misses, including violence.

import { api } from '../api.js';

const BASE = '/vendor/nsfw';
/** Tell the admins an upload was stopped (who and what kind - never the picture itself). */
export function reportBlocked(kind) { api.post('/api/safety/blocked', { kind }).catch(() => {}); }
/** Tell the admins a post went up that the phone check was unsure about, so they can look at it. */
export function reportUnsure(videoId) { api.post('/api/safety/blocked', { kind: 'check', videoId }).catch(() => {}); }
let modelP = null;

function loadScript(src) {
  return new Promise((resolve, reject) => {
    if (window.nsfwjs) { resolve(); return; }
    const s = document.createElement('script');
    s.src = src;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('The safety check could not load.'));
    document.head.append(s);
  });
}

// ---- the background worker
let worker = null;
let workerBroken = false;
let seq = 0;
const waiting = new Map();
function getWorker() {
  if (worker || workerBroken || typeof Worker === 'undefined') return worker;
  try {
    worker = new Worker('/js/components/safety-worker.js');
    worker.onmessage = (e) => { const w = waiting.get(e.data.id); if (w) { waiting.delete(e.data.id); w(e.data); } };
    worker.onerror = () => { workerBroken = true; for (const w of waiting.values()) w({ error: 'worker' }); waiting.clear(); worker?.terminate(); worker = null; };
  } catch { workerBroken = true; worker = null; }
  return worker;
}
function ask(msg, transfer = [], ms = 60000) {
  const w = getWorker();
  if (!w) return Promise.resolve({ error: 'no worker' });
  const id = ++seq;
  return new Promise((resolve) => {
    waiting.set(id, resolve);
    setTimeout(() => { if (waiting.delete(id)) resolve({ error: 'timeout' }); }, ms);
    w.postMessage({ ...msg, id }, transfer);
  });
}

/** Free the model's memory once the post is sent (it is downloaded again from the browser's cache next time). */
export async function releaseSafetyModel() {
  worker?.terminate(); worker = null;
  for (const w of waiting.values()) w({ error: 'stopped' });
  waiting.clear();
  const p = modelP;
  modelP = null;
  try { const m = await p; m?.dispose?.(); m?.model?.dispose?.(); } catch { /* nothing to free */ }
}

/** Get the check ready early (e.g. when a file is chosen): loads the model in the background worker. */
export function warmSafety() { if (getWorker()) ask({ warm: true }); }

/** Load the model on this page (only when workers can't be used). */
export function loadSafetyModel() {
  if (!modelP) {
    modelP = (async () => {
      await loadScript(`${BASE}/nsfwjs.min.js`);
      return window.nsfwjs.load(`${BASE}/model.json`, { size: 224 });
    })();
    modelP.catch(() => { modelP = null; });
  }
  return modelP;
}

/**
 * Decide from the model's answers for several pictures (each: [{ className, probability }]).
 * The on-phone model makes mistakes with ordinary family pictures (bare arms and legs, skin tones, sofas,
 * low light), so it only STOPS an upload when it is almost certain on most of the pictures. Anything it is
 * unsure about is posted and sent to the admins to look at ("review"); reports catch the rest.
 * Swimwear ("Sexy") alone never counts.
 */
export function verdict(frames) {
  const p = (f, name) => f.find((x) => x.className === name)?.probability || 0;
  const n = frames.length;
  let sure = 0; let unsure = 0;
  for (const f of frames) {
    const porn = p(f, 'Porn'); const hentai = p(f, 'Hentai');
    if (porn >= 0.97 || hentai >= 0.98) sure++;
    if (porn + hentai >= 0.6) unsure++;
  }
  const blocked = n <= 2 ? sure === n && n > 0 : sure >= Math.ceil(n / 2);
  return { blocked, review: !blocked && unsure > 0, strong: sure, likely: unsure, checked: n };
}

const canvas224 = () => { const c = document.createElement('canvas'); c.width = 224; c.height = 224; return c; };
function drawFit(c, src, w, h) {
  const x = c.getContext('2d');
  x.fillStyle = '#000'; x.fillRect(0, 0, 224, 224);
  const s = Math.min(224 / w, 224 / h);
  x.drawImage(src, (224 - w * s) / 2, (224 - h * s) / 2, w * s, h * s);
  return c;
}

function seek(v, t) {
  return new Promise((resolve) => {
    const done = () => { v.removeEventListener('seeked', done); resolve(); };
    v.addEventListener('seeked', done);
    v.currentTime = t;
    setTimeout(done, 2500);
  });
}

async function frameList(fileOrBlob, count) {
  const url = URL.createObjectURL(fileOrBlob);
  const v = document.createElement('video');
  v.muted = true; v.playsInline = true; v.preload = 'auto'; v.src = url;
  try {
    await new Promise((res, rej) => { v.onloadeddata = res; v.onerror = () => rej(new Error('video')); setTimeout(res, 8000); });
    let d = v.duration;
    if (!Number.isFinite(d)) { await seek(v, 1e9); d = Number.isFinite(v.duration) ? v.duration : v.currentTime || 1; }
    const out = [];
    for (let i = 0; i < count; i++) {
      await seek(v, Math.min(d - 0.05, 0.2 + ((d - 0.2) * (i + 0.5)) / count));
      if (v.videoWidth) out.push(drawFit(canvas224(), v, v.videoWidth, v.videoHeight));
    }
    return out;
  } finally { v.removeAttribute('src'); v.load(); URL.revokeObjectURL(url); }
}

async function imageCanvas(blob) {
  const bmp = await createImageBitmap(blob);
  const c = drawFit(canvas224(), bmp, bmp.width, bmp.height);
  bmp.close?.();
  return c;
}

/**
 * Check a video (File/Blob) or pictures before upload. Resolves { blocked, ran }.
 * ran = false when the check could not run on this device (old browser, offline): the upload goes on and
 * reports and admins remain the safety net.
 */
export async function checkMedia({ video = null, images = [] } = {}) {
  const test = globalThis.__vemySafetyTest; // browser tests only: 'block' or 'pass'
  if (test === 'block') return { blocked: true, ran: true };
  if (test === 'pass') return { blocked: false, ran: true };
  let pics;
  try { pics = video ? await frameList(video, 6) : await Promise.all(images.map(imageCanvas)); } catch { return { blocked: false, ran: false }; }
  if (!pics.length) return { blocked: false, ran: false };
  // in the background worker when possible (the screen never freezes)
  const data = pics.map((c) => c.getContext('2d').getImageData(0, 0, 224, 224));
  const res = await ask({ frames: data }, data.map((d) => d.data.buffer));
  if (res.out) return { ...verdict(res.out), ran: true, where: 'worker' };
  let model;
  try { model = await loadSafetyModel(); } catch { return { blocked: false, ran: false }; }
  try {
    const frames = [];
    for (const c of pics) { frames.push(await model.classify(c, 5)); await new Promise((r) => setTimeout(r, 0)); }
    return { ...verdict(frames), ran: true, where: 'page' };
  } catch { return { blocked: false, ran: false }; }
}

export const BLOCKED_MESSAGE = "This can't be posted on Vemy: the safety check is very sure it shows nudity or sexual content, which our Community Guidelines don't allow. If this is a mistake, try a different part of the video, or post it as Only me and contact us.";
