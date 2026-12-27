// Shared tools for Memories and Story Points: record a short video / voice note on the device, pick and
// shrink photos, keep drafts on this device (IndexedDB) until they are uploaded, load protected files
// through the app, and render several clips/photos into ONE real video file (canvas + MediaRecorder),
// with an honest playlist fallback when the browser can't render.
import { api } from '../api.js';
import { html, el, $, modal, toast, fmtTime } from '../ui.js';
import { icons } from '../icons.js';

const pick = (prefs) => (typeof MediaRecorder === 'undefined' ? null : prefs.find((t) => MediaRecorder.isTypeSupported?.(t)) || null);
export const videoType = () => pick(['video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus', 'video/webm', 'video/mp4;codecs=avc1,mp4a', 'video/mp4']);
export const audioType = () => pick(['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4']);
export const canRender = () => typeof HTMLCanvasElement !== 'undefined' && 'captureStream' in HTMLCanvasElement.prototype && !!videoType();

/**
 * Show a camera stream in a <video>. iPhones (Safari) only draw a live camera when the element is
 * muted + inline as *properties* and play() is called; otherwise the preview stays blank while recording.
 */
export async function showStream(video, stream, { mirror = false } = {}) {
  video.muted = true; video.defaultMuted = true;
  video.playsInline = true; video.autoplay = true;
  video.setAttribute('playsinline', ''); video.setAttribute('webkit-playsinline', ''); video.setAttribute('muted', '');
  video.srcObject = stream;
  video.classList.toggle('mirror', mirror);
  try { await video.play(); } catch { /* starts on the next tap */ }
}

/** Ask for the camera, trying simpler settings when a phone refuses the preferred size. */
export async function openCamera(facing, audio = true) {
  const tries = [
    { video: { facingMode: { ideal: facing }, width: { ideal: 720 }, height: { ideal: 1280 } }, audio },
    { video: { facingMode: facing }, audio },
    { video: true, audio },
  ];
  if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error('This browser cannot open the camera. Update iOS / Android, or open Vemy in Safari or Chrome.'), { name: 'NotSupportedError' });
  let last;
  for (const c of tries) {
    try { return await navigator.mediaDevices.getUserMedia(c); } catch (e) {
      last = e;
      if (e?.name === 'NotAllowedError' || e?.name === 'SecurityError') break; // refused: asking again won't help
    }
  }
  // Camera allowed but the microphone refused (or busy): open the camera without sound rather than nothing
  if (audio) {
    for (const c of [{ video: { facingMode: { ideal: facing } }, audio: false }, { video: true, audio: false }]) {
      try { const s = await navigator.mediaDevices.getUserMedia(c); s.noMic = true; return s; } catch (e) { last = e; }
    }
  }
  throw last;
}

/**
 * iPhones sometimes open the camera (green dot on) but do not play its picture, e.g. in Low Power Mode or
 * in a Home Screen app. If no picture moves within 1.5 s, show a "Tap to start the camera" button over
 * `host`: one tap lets iOS play it. Resolves true once frames move, false if they never do.
 */
export function ensureLive(video, host) {
  const live = () => video.readyState >= 2 && video.videoWidth > 0 && !video.paused;
  return new Promise((resolve) => {
    let shown = null;
    const done = (ok) => { clearTimeout(t1); shown?.remove(); resolve(ok); };
    const t1 = setTimeout(() => {
      if (live()) { done(true); return; }
      shown = document.createElement('button');
      shown.type = 'button'; shown.className = 'cam-tap';
      shown.textContent = 'Tap to start the camera';
      shown.addEventListener('click', async () => {
        try { await video.play(); } catch { /* try once more below */ }
        setTimeout(() => done(live()), 1200);
      });
      host.append(shown);
    }, 1500);
    video.addEventListener('playing', () => { if (video.videoWidth > 0) done(true); }, { once: true });
  });
}

/** iPhone / iPad (also iPads that say they are a Mac). */
export const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

/**
 * Open the phone's own camera app to record (front camera first; its switch button flips to the back one).
 * Must be called straight from a tap, before any await. Resolves the recorded File, or null.
 * Used on iPhones, where the camera picture inside a web app does not always show.
 */
export function nativeCapture({ accept = 'video/*', facing = 'user' } = {}) {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file'; input.accept = accept; input.setAttribute('capture', facing); input.hidden = true;
    let settled = false;
    const done = (f) => { if (settled) return; settled = true; input.remove(); resolve(f || null); };
    input.addEventListener('change', () => done(input.files?.[0]));
    input.addEventListener('cancel', () => done(null));
    document.body.append(input);
    input.click();
  });
}

/** A plain-words reason why the camera did not open, for the person to act on. */
export function cameraError(e) {
  const n = e?.name || '';
  if (n === 'NotAllowedError' || n === 'SecurityError') return 'Camera access is off for Vemy. iPhone: Settings > Apps > Safari > Camera > Allow (and the same for Microphone), then close and reopen Vemy. Android: tap the lock next to the address > Permissions > Camera > Allow.';
  if (n === 'NotFoundError' || n === 'OverconstrainedError') return 'No camera was found on this device.';
  if (n === 'NotReadableError' || n === 'AbortError') return 'The camera is busy in another app. Close the other app (or the other Vemy tab) and try again.';
  if (n === 'NotSupportedError') return e.message;
  return `The camera could not be opened (${n || 'unknown'}: ${e?.message || 'no details'}).`;
}

/** Record a short clip with the camera (front/back switch) or a voice note. Resolves a Blob or null. */
export function recordMedia({ kind = 'video', maxSeconds = 60, title, overlay = null, audio = true } = {}) {
  // iPhone: straight to the phone's camera app (front/back switch there)
  if (kind === 'video' && isIOS()) return nativeCapture({ accept: 'video/*', facing: 'user' });
  return new Promise((resolve) => {
    const type = kind === 'video' ? videoType() : audioType();
    if (!type || !navigator.mediaDevices?.getUserMedia) {
      toast(`This browser can't record ${kind === 'video' ? 'video' : 'audio'}. Choose a file instead.`, 'error');
      resolve(null); return;
    }
    const box = el(html`<div class="rec-box">
      ${kind === 'video' ? html`<div class="rec-stage"><video class="rec-preview" playsinline muted autoplay></video>${overlay ? html`<img class="rec-overlay" src="${overlay}" alt="">` : ''}</div>
        ${overlay ? html`<label class="check small"><input type="checkbox" class="rec-ov" checked> Show the last frame as a guide</label>` : ''}
        ${audio ? '' : html`<p class="small muted">Silent recording: no sound is recorded.</p>`}` : html`<div class="rec-mic" aria-hidden="true">${icons.mic}</div>`}
      <p class="rec-time" role="timer" aria-live="off">00:00 / ${fmtTime(maxSeconds)}</p>
      <p class="form-error rec-err" role="alert" hidden></p>
      <div class="btn-row">
        ${kind === 'video' ? html`<button type="button" class="btn rec-flip" aria-label="Switch camera">${icons.flip} Switch camera</button>` : ''}
        <button type="button" class="btn btn-primary rec-go">● Record</button>
      </div>
    </div>`);
    let stream = null; let rec = null; let parts = []; let facing = 'user'; let timer = null; let started = 0; let done = false;
    let opening = null; let wantStart = false; // a Record tap before the mic/camera is ready starts as soon as it is
    const m = modal(box, { title: title || (kind === 'video' ? 'Record a video' : 'Record a voice note'), onClose: () => { stop(false); if (!done) resolve(null); } });
    const err = (t) => { const e = $('.rec-err', box); e.textContent = t; e.hidden = !t; };
    function open() { opening = openNow().finally(() => { opening = null; if (wantStart && stream) { wantStart = false; $('.rec-go', box).click(); } }); return opening; }
    async function openNow() {
      stream?.getTracks().forEach((t) => t.stop());
      stream = null;
      try {
        stream = kind === 'video' ? await openCamera(facing, audio) : await navigator.mediaDevices.getUserMedia({ audio: true });
        err(stream.noMic ? 'Microphone is off - recording without sound.' : '');
        if (kind === 'video') {
          await showStream($('.rec-preview', box), stream, { mirror: facing === 'user' });
          ensureLive($('.rec-preview', box), $('.rec-stage', box)).then((ok) => { if (!ok) err("The camera picture won't show on this phone. Choose a file instead (your phone camera can record one)."); });
        }
      } catch (e) {
        err(kind === 'video' ? `${cameraError(e)} You can also choose a file instead.` : 'Microphone access is off for Vemy. Allow it in the phone settings, then try again.');
      }
    }
    function stop(keep) {
      clearInterval(timer);
      if (rec && rec.state !== 'inactive') { rec.onstop = keep ? finish : null; rec.stop(); }
      if (!keep) stream?.getTracks().forEach((t) => t.stop());
    }
    function finish() {
      stream?.getTracks().forEach((t) => t.stop());
      done = true;
      const blob = new Blob(parts, { type: String(rec?.mimeType || type).split(';')[0] || 'video/mp4' });
      // the recorded length, so callers needn't open the file again to find it (WebM from MediaRecorder has none)
      if (started) blob.seconds = Math.min(maxSeconds, (performance.now() - started) / 1000);
      m.close();
      resolve(blob.size ? blob : null);
    }
    $('.rec-flip', box)?.addEventListener('click', () => { facing = facing === 'user' ? 'environment' : 'user'; open(); });
    $('.rec-ov', box)?.addEventListener('change', (e) => { $('.rec-overlay', box).hidden = !e.target.checked; });
    $('.rec-go', box).addEventListener('click', (e) => {
      if (!stream) { if (opening) { wantStart = true; e.currentTarget.textContent = 'Starting…'; } return; }
      if (rec && rec.state === 'recording') { stop(true); return; }
      parts = [];
      const mt = kind === 'video' && !audio ? (pick(['video/webm;codecs=vp8', 'video/webm', 'video/mp4']) || type) : type;
      rec = new MediaRecorder(stream, { mimeType: mt, videoBitsPerSecond: 900_000, audioBitsPerSecond: kind === 'audio' ? 32_000 : 64_000 }); // speech is clear at 32 kbps Opus: half the size to send and to load
      rec.ondataavailable = (ev) => { if (ev.data.size) parts.push(ev.data); };
      rec.start(500);
      started = performance.now();
      e.currentTarget.textContent = '■ Stop';
      $('.rec-flip', box)?.setAttribute('disabled', '');
      timer = setInterval(() => {
        const s = (performance.now() - started) / 1000;
        $('.rec-time', box).textContent = `${fmtTime(s)} / ${fmtTime(maxSeconds)}`;
        if (s >= maxSeconds) stop(true);
      }, 250);
    });
    open();
  });
}

/** Ask for a file. */
export function chooseFile(accept) {
  return new Promise((resolve) => {
    const i = document.createElement('input');
    i.type = 'file'; i.accept = accept;
    i.addEventListener('change', () => resolve(i.files[0] || null), { once: true });
    i.click();
  });
}

/** Shrink a photo (JPEG, longest side 1600 px) before uploading - originals are never uploaded. */
export async function shrinkPhoto(file, maxSide = 1600, quality = 0.82) {
  const bmp = await createImageBitmap(file);
  const s = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * s); c.height = Math.round(bmp.height * s);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close?.();
  return new Promise((r) => c.toBlob(r, 'image/jpeg', quality));
}

/** Duration of a media blob in seconds (handles MediaRecorder WebM without a duration header). */
export function mediaDuration(blob) {
  return new Promise((resolve) => {
    const v = document.createElement(blob.type.startsWith('audio') ? 'audio' : 'video');
    const url = URL.createObjectURL(blob);
    const done = (d) => { URL.revokeObjectURL(url); resolve(Number.isFinite(d) ? d : 0); };
    v.preload = 'metadata'; v.muted = true;
    v.onloadedmetadata = () => {
      if (v.duration === Infinity) { v.currentTime = 1e9; v.ontimeupdate = () => { v.ontimeupdate = null; done(v.duration); }; } else done(v.duration);
    };
    v.onerror = () => done(0);
    setTimeout(() => done(v.duration), 8000);
    v.src = url;
  });
}

// ---------------- drafts kept on this device until uploaded ----------------
function idb() {
  return new Promise((resolve, reject) => {
    try {
      const r = indexedDB.open('vemy-drafts', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('drafts');
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    } catch (e) { reject(e); }
  });
}
/** Unsent clips and answers kept on this device: how many and how big. */
export async function draftStats() {
  try {
    const all = await tx('readonly', (st) => st.getAll());
    return { count: all.length, bytes: all.reduce((n, d) => n + (d?.blob?.size || d?.file?.size || d?.size || 0), 0) };
  } catch { return { count: 0, bytes: 0 }; }
}
export async function clearAllDrafts() { await tx('readwrite', (st) => st.clear()); }
async function tx(mode, fn) {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const t = db.transaction('drafts', mode);
    const out = fn(t.objectStore('drafts'));
    t.oncomplete = () => { db.close(); resolve(out?.result); };
    t.onerror = () => { db.close(); reject(t.error); };
  });
}
export const saveDraft = (key, value) => tx('readwrite', (s) => s.put({ ...value, savedAt: Date.now() }, key)).catch(() => {});
export const loadDraft = (key) => tx('readonly', (s) => s.get(key)).catch(() => null);
export const clearDraft = (key) => tx('readwrite', (s) => s.delete(key)).catch(() => {});
/** Every draft whose key starts with prefix: [{ key, value }]. */
export async function listDrafts(prefix) {
  const range = IDBKeyRange.bound(prefix, `${prefix}￿`);
  const db = await idb();
  return new Promise((resolve, reject) => {
    const st = db.transaction('drafts', 'readonly').objectStore('drafts');
    const kr = st.getAllKeys(range); const vr = st.getAll(range);
    vr.onsuccess = () => { db.close(); resolve(kr.result.map((key, i) => ({ key: String(key), value: vr.result[i] }))); };
    vr.onerror = () => { db.close(); reject(vr.error); };
  });
}

// ---------------- protected files ----------------
const fileCache = new Map();
export function protectedUrl(path) {
  if (!fileCache.has(path)) {
    fileCache.set(path, api.get(path).then((r) => (r.bytes ? URL.createObjectURL(new Blob([r.bytes], { type: r.mime })) : null))
      .catch((e) => { fileCache.delete(path); throw e; }));
  }
  return fileCache.get(path);
}
export const memoryFile = (pid, cid) => protectedUrl(`/api/memories/${encodeURIComponent(pid)}/contribs/${encodeURIComponent(cid)}/media`);

/** Upload a Blob as a contribution with progress, cancel and retry; the Blob stays in drafts until it succeeds. */
export async function uploadContribution(pid, blob, meta, { onProgress, signal, draftKey } = {}) {
  const id = meta.id || (meta.kind === 'base' || meta.kind === 'topic' ? undefined : Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => 'abcdefghijklmnopqrstuvwxyz0123456789'[b % 36]).join(''));
  if (draftKey) await saveDraft(draftKey, { blob, meta: { ...meta, id } });
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const r = await api('POST', `/api/memories/${encodeURIComponent(pid)}/contribs`, { ...meta, id, bytes, mime: blob.type, onProgress, signal });
  if (draftKey) await clearDraft(draftKey);
  return r;
}

// ---------------- one combined video from clips and photos ----------------
const ASPECT = { '9:16': [720, 1280], '1:1': [960, 960], '16:9': [1280, 720] };
/**
 * items: [{ kind: 'photo'|'video', url, seconds?, caption? }] (urls are blob: URLs of files the viewer may see).
 * Plays each item into a canvas in real time and records it. Returns { promise, cancel }.
 */
export function renderSequence(items, { aspect = '9:16', photoSeconds = 3, onProgress, audio = true, maxClipSeconds = 60, watermark = null } = {}) {
  if (!canRender()) return { promise: Promise.reject(Object.assign(new Error('This browser cannot make a video file.'), { unsupported: true })), cancel() {} };
  const [W, H] = ASPECT[aspect] || ASPECT['9:16'];
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  const stream = canvas.captureStream(30);
  // Sound only when there are clips (a silent, suspended audio track can stall the recorder).
  const hasClips = audio && items.some((it) => it.kind === 'video');
  const actx = new AudioContext();
  const dest = actx.createMediaStreamDestination();
  if (hasClips) { actx.resume().catch(() => {}); dest.stream.getAudioTracks().forEach((t) => stream.addTrack(t)); }
  let cancelled = false;
  const type = videoType();
  const fit = (w, h) => { const s = Math.min(W / w, H / h); return [(W - w * s) / 2, (H - h * s) / 2, w * s, h * s]; };
  const caption = (t) => {
    if (!t) return;
    const size = Math.round(W / 22);
    ctx.font = `700 ${size}px Nunito, system-ui, sans-serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
    ctx.lineWidth = size / 6; ctx.strokeStyle = 'rgba(15,32,96,.8)'; ctx.fillStyle = '#FFC48A';
    ctx.strokeText(t.slice(0, 60), W / 2, H * 0.93); ctx.fillText(t.slice(0, 60), W / 2, H * 0.93);
  };
  // Vemy logo in the corner (downloads): the round logo, the two-colour name and the creator's @name
  let mark = null;
  const stamp = () => {
    if (!mark) return;
    const s = Math.round(Math.min(W, H) * 0.11); const pad = Math.round(s * 0.35);
    const x = W - pad - s; const y = H - pad - s;
    ctx.save();
    ctx.globalAlpha = 0.92;
    ctx.beginPath(); ctx.arc(x + s / 2, y + s / 2, s / 2 + 3, 0, Math.PI * 2); ctx.fillStyle = '#F07E26'; ctx.fill();
    ctx.drawImage(mark.img, x, y, s, s);
    const fs = Math.round(s * 0.42);
    ctx.font = `900 ${fs}px Nunito, system-ui, sans-serif`; ctx.textAlign = 'right'; ctx.textBaseline = 'alphabetic';
    ctx.lineWidth = fs / 5; ctx.strokeStyle = 'rgba(8,18,60,.75)'; ctx.lineJoin = 'round';
    const ty = y + s * 0.52; const tx = x - s * 0.18;
    const rest = 'emy'; const restW = ctx.measureText(rest).width;
    ctx.strokeText('V' + rest, tx, ty); ctx.fillStyle = '#A9BFFF'; ctx.fillText(rest, tx, ty); ctx.fillStyle = '#F07E26'; ctx.fillText('V', tx - restW, ty);
    if (mark.handle) { const hs = Math.round(fs * 0.62); ctx.font = `800 ${hs}px Nunito, system-ui, sans-serif`; ctx.lineWidth = hs / 5; ctx.strokeText(mark.handle, tx, ty + hs * 1.25); ctx.fillStyle = '#FFC48A'; ctx.fillText(mark.handle, tx, ty + hs * 1.25); }
    ctx.restore();
  };
  const promise = (async () => {
    if (watermark) {
      const img = await new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => rej(new Error('The Vemy logo could not be loaded.')); im.src = watermark.logo; });
      mark = { img, handle: watermark.handle || '' };
    }
    const durations = [];
    for (const it of items) durations.push(it.kind === 'photo' ? (it.seconds || photoSeconds) : Math.min(maxClipSeconds, it.seconds || 10));
    const total = durations.reduce((a, b) => a + b, 0);
    const rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 1_200_000 });
    const parts = [];
    rec.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
    const stopped = new Promise((r) => { rec.onstop = r; });
    ctx.fillStyle = '#0F2060'; ctx.fillRect(0, 0, W, H);
    rec.start(500);
    let elapsed = 0;
    for (let i = 0; i < items.length && !cancelled; i++) {
      const it = items[i];
      if (it.kind === 'photo') {
        // (an <img> rather than fetch(): the page's CSP allows blob: images, not blob: fetches)
        const img = await new Promise((r, j) => { const im = new Image(); im.onload = () => r(im); im.onerror = () => j(new Error('A photo could not be read.')); im.src = it.url; });
        const start = performance.now();
        await new Promise((resolve) => {
          const step = () => {
            const t = (performance.now() - start) / 1000;
            ctx.fillStyle = '#0F2060'; ctx.fillRect(0, 0, W, H);
            const z = 1 + 0.06 * Math.min(1, t / durations[i]);
            const [x, y, w, h] = fit(img.width, img.height);
            ctx.drawImage(img, x - (w * (z - 1)) / 2, y - (h * (z - 1)) / 2, w * z, h * z);
            caption(it.caption);
            stamp();
            onProgress?.((elapsed + Math.min(t, durations[i])) / total);
            if (t >= durations[i] || cancelled) resolve(); else setTimeout(step, 1000 / 30);
          };
          step();
        });
      } else {
        const v = document.createElement('video');
        v.src = it.url; v.playsInline = true; v.crossOrigin = 'anonymous';
        await new Promise((r, j) => { v.onloadeddata = r; v.onerror = () => j(new Error('A clip could not be read.')); });
        const src = actx.createMediaElementSource(v);
        if (hasClips) src.connect(dest); else v.muted = true;
        await v.play();
        const start = performance.now();
        await new Promise((resolve) => {
          const step = () => {
            const t = (performance.now() - start) / 1000;
            ctx.fillStyle = '#0F2060'; ctx.fillRect(0, 0, W, H);
            const [x, y, w, h] = fit(v.videoWidth || W, v.videoHeight || H);
            ctx.drawImage(v, x, y, w, h);
            caption(it.caption);
            stamp();
            onProgress?.((elapsed + Math.min(t, durations[i])) / total);
            if (v.ended || t >= durations[i] || cancelled) { v.pause(); src.disconnect(); resolve(); } else setTimeout(step, 1000 / 30);
          };
          step();
        });
      }
      elapsed += durations[i];
    }
    rec.stop();
    await stopped;
    stream.getTracks().forEach((t) => t.stop());
    actx.close().catch(() => {});
    if (cancelled) throw Object.assign(new Error('Cancelled.'), { cancelled: true });
    const blob = new Blob(parts, { type: type.split(';')[0] });
    if (!blob.size) throw new Error('The browser produced an empty file.');
    onProgress?.(1);
    return { blob, type: blob.type, width: W, height: H };
  })();
  promise.catch(() => { stream.getTracks().forEach((t) => t.stop()); actx.close().catch(() => {}); });
  return { promise, cancel() { cancelled = true; } };
}

/**
 * Make a phone video smaller before uploading: same picture and sound, at most 720x1280 (or 1280x720),
 * about 2.5 Mbit/s. Runs on this device in real time (an 8-second clip takes about 8 seconds), which is
 * much quicker than sending a 1080p/4K original over mobile data. Resolves to a File, or to null when it
 * isn't worth it or this browser can't do it (the original is then uploaded unchanged).
 * meta: { duration, width, height } from probe().
 */
export function compressVideo(file, meta, { onProgress, maxSeconds = 90, force = false, bitrate = 1_800_000 } = {}) {
  const longSide = Math.max(meta.width || 0, meta.height || 0);
  const rate = file.size / Math.max(1, meta.duration || 1); // bytes per second
  // 720p at 1.8 Mbps looks the same on a phone and uploads in about a third of the time of a phone's 1080p file
  const worth = force || longSide > 1300 || rate > 320_000;
  if (!worth || !(meta.duration > 0) || meta.duration > maxSeconds || typeof VideoEncoder === 'undefined') return { promise: Promise.resolve(null), cancel() {} };
  const portrait = (meta.height || 1) >= (meta.width || 1);
  const [MW, MH] = portrait ? [720, 1280] : [1280, 720];
  const s = Math.min(1, MW / (meta.width || MW), MH / (meta.height || MH));
  const W = Math.max(2, Math.round(((meta.width || MW) * s) / 2) * 2);
  const H = Math.max(2, Math.round(((meta.height || MH) * s) / 2) * 2);
  let conv = null; let cancelled = false;
  // On the phone's own decoder and encoder (WebCodecs, via mediabunny): picture AND sound are converted
  // straight from the file. (The old way played the video and recorded it; on iPhones that could stall
  // or lose the sound.) Any problem: null, and the original is uploaded unchanged.
  const promise = (async () => {
    try {
      const MB = await import('/vendor/mediabunny/mediabunny.min.mjs');
      const input = new MB.Input({ source: new MB.BlobSource(file), formats: MB.ALL_FORMATS });
      const hasAudio = !!(await input.getPrimaryAudioTrack().catch(() => null));
      const output = new MB.Output({ format: new MB.Mp4OutputFormat({ fastStart: 'in-memory' }), target: new MB.BufferTarget() });
      const vcodec = (await MB.canEncodeVideo('avc', { width: W, height: H }).catch(() => false)) ? 'avc' : 'vp9';
      const acodec = (await MB.canEncodeAudio('aac').catch(() => false)) ? 'aac' : 'opus';
      conv = await MB.Conversion.init({
        input, output,
        video: { width: W, height: H, fit: 'contain', codec: vcodec, bitrate, forceTranscode: true },
        audio: { codec: acodec, bitrate: 128_000, numberOfChannels: 2, sampleRate: 48000 },
        showWarnings: false,
      });
      if (!conv.isValid || cancelled) return null;
      // never upload a copy that lost the sound
      if (hasAudio && conv.discardedTracks?.some((t) => t.track?.type === 'audio')) return null;
      conv.onProgress = (p) => onProgress?.(Math.min(0.99, p));
      await conv.execute();
      if (cancelled) throw Object.assign(new Error('Cancelled.'), { cancelled: true });
      const blob = new Blob([output.target.buffer], { type: 'video/mp4' });
      if (blob.size < 10_000 || (!force && blob.size > file.size * 0.85)) return null;
      onProgress?.(1);
      return Object.assign(new File([blob], 'video.mp4', { type: 'video/mp4' }), { width: W, height: H });
    } catch (e) {
      if (e?.cancelled) throw e;
      return null;
    }
  })();
  return { promise, cancel() { cancelled = true; conv?.cancel?.().catch?.(() => {}); } };
}

/** Play several files one after another in a <video>/<img> stage - the labelled fallback when rendering is not possible. */
export function playlistPlayer(items) {
  const stage = el(html`<div class="playlist"><p class="small muted">Playlist (not a single video file) · <span class="pl-n"></span></p>
    <div class="pl-stage"></div><div class="btn-row"><button type="button" class="btn btn-sm pl-prev">‹ Previous</button><button type="button" class="btn btn-sm pl-next">Next ›</button></div></div>`);
  let i = 0;
  let timer = null;
  const show = async () => {
    clearTimeout(timer);
    const it = items[i];
    $('.pl-n', stage).textContent = `${i + 1} of ${items.length}${it.caption ? ` · ${it.caption}` : ''}`;
    const box = $('.pl-stage', stage);
    if (it.kind === 'photo') {
      box.replaceChildren(el(html`<img src="${it.url}" alt="${it.caption || `Item ${i + 1}`}">`));
      timer = setTimeout(() => { if (i < items.length - 1) { i++; show(); } }, (it.seconds || 3) * 1000);
    } else {
      const v = el(html`<video src="${it.url}" controls playsinline autoplay></video>`);
      v.addEventListener('ended', () => { if (i < items.length - 1) { i++; show(); } });
      box.replaceChildren(v);
    }
  };
  $('.pl-prev', stage).addEventListener('click', () => { if (i > 0) { i--; show(); } });
  $('.pl-next', stage).addEventListener('click', () => { if (i < items.length - 1) { i++; show(); } });
  if (items.length) show();
  return stage;
}

/** Download an .ics file so the device's own calendar can remind the person (works offline, nothing is sent anywhere). */
export function downloadReminder({ title, at, url }) {
  const d = new Date(at);
  const fmt = (x) => x.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const ics = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Vemy//Future self//EN', 'BEGIN:VEVENT',
    `UID:${Date.now()}@vemy`, `DTSTAMP:${fmt(new Date())}`, `DTSTART:${fmt(d)}`, `DTEND:${fmt(new Date(d.getTime() + 15 * 60_000))}`,
    `SUMMARY:Vemy: ${String(title).replace(/[\r\n,;]/g, ' ')}`, `DESCRIPTION:Answer your question again\\, then watch your earlier answer: ${url}`,
    'BEGIN:VALARM', 'TRIGGER:PT0M', 'ACTION:DISPLAY', 'DESCRIPTION:Vemy reminder', 'END:VALARM', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([ics], { type: 'text/calendar' }));
  a.download = 'vemy-reminder.ics';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

/** Grab the last frame of a video (as a data: image) to use as a positioning guide. */
export function lastFrame(url) {
  return new Promise((resolve) => {
    const v = document.createElement('video');
    v.muted = true; v.playsInline = true; v.preload = 'auto';
    const grab = () => {
      try {
        const c = document.createElement('canvas');
        c.width = v.videoWidth; c.height = v.videoHeight;
        c.getContext('2d').drawImage(v, 0, 0);
        resolve(c.toDataURL('image/jpeg', 0.7));
      } catch { resolve(null); }
    };
    v.onloadedmetadata = () => {
      const seek = (t) => { v.currentTime = t; };
      v.onseeked = () => { if (v.duration === Infinity || !Number.isFinite(v.duration)) return; v.onseeked = grab; seek(Math.max(0, v.duration - 0.15)); };
      if (v.duration === Infinity) seek(1e9); else { v.onseeked = grab; seek(Math.max(0, v.duration - 0.15)); }
    };
    v.onerror = () => resolve(null);
    setTimeout(() => resolve(null), 8000);
    v.src = url;
  });
}

/** Width, height and length of a video file (0s when the browser can't read it). */
export function videoMeta(blob) {
  return new Promise((resolve) => {
    const v = document.createElement('video');
    const url = URL.createObjectURL(blob);
    let settled = false;
    const done = (m) => { if (settled) return; settled = true; URL.revokeObjectURL(url); resolve(m); };
    v.preload = 'metadata'; v.muted = true; v.playsInline = true;
    v.onloadedmetadata = async () => {
      let d = v.duration;
      if (d === Infinity) d = await mediaDuration(blob);
      done({ width: v.videoWidth || 0, height: v.videoHeight || 0, duration: Number.isFinite(d) ? d : 0 });
    };
    v.onerror = () => done({ width: 0, height: 0, duration: 0 });
    setTimeout(() => done({ width: v.videoWidth || 0, height: v.videoHeight || 0, duration: Number.isFinite(v.duration) ? v.duration : 0 }), 8000);
    v.src = url;
  });
}

/**
 * Any video from a phone, ready to send: no format to choose.
 * - iPhone videos (.MOV, "video/quicktime", or no type at all) are the same MP4 family: they are labelled MP4.
 * - Files bigger than `maxBytes` (or very large phone videos) are made smaller on this device first.
 * Resolves { file, duration, width, height } or throws a friendly Error.
 */
export async function prepareVideo(input, { maxBytes = Infinity, maxSeconds = 180, onProgress } = {}) {
  if (!input) return null;
  const base = String(input.type || '').split(';')[0].toLowerCase();
  const name = String(input.name || '');
  const looksVideo = base.startsWith('video/') || (!base && /\.(mov|mp4|m4v|webm|3gp|qt)$/i.test(name));
  if (!looksVideo) throw new Error('Choose a video file.');
  let file = input;
  if (base !== 'video/mp4' && base !== 'video/webm') {
    // MOV / M4V / 3GP / unknown: the same container family as MP4, which phones and browsers play
    file = new File([input], (name.replace(/\.[^.]+$/, '') || 'video') + '.mp4', { type: 'video/mp4' });
  } else if (!(input instanceof File)) {
    file = new File([input], `video.${base === 'video/mp4' ? 'mp4' : 'webm'}`, { type: base });
  }
  const meta = await videoMeta(file);
  if (!meta.duration) {
    // the browser couldn't read it: still send MP4-family files as they are (the phone that made them can play them)
    if (file.size > maxBytes) throw new Error(`This video is too big (${(file.size / 1048576).toFixed(1)} MB) and this browser can't make it smaller. Record it in the app instead.`);
    return { file, duration: 0, width: 0, height: 0 };
  }
  if (meta.duration > maxSeconds + 1) throw new Error(`Up to ${maxSeconds} seconds, please.`);
  const tooBig = file.size > maxBytes;
  if (tooBig || Math.max(meta.width, meta.height) > 1300) {
    // bitrate that fits the limit (with room for sound), at most 2.5 Mbps
    const fit = Number.isFinite(maxBytes) ? Math.floor(((maxBytes * 0.85 * 8) / Math.max(1, meta.duration)) - 128_000) : 2_500_000;
    const bitrate = Math.max(300_000, Math.min(2_500_000, fit));
    const smaller = await compressVideo(file, meta, { onProgress, maxSeconds: Math.max(maxSeconds, meta.duration + 1), force: tooBig, bitrate }).promise.catch(() => null);
    if (smaller) {
      if (smaller.size > maxBytes) throw new Error(`Even made smaller this video is ${(smaller.size / 1048576).toFixed(1)} MB (limit ${(maxBytes / 1048576).toFixed(0)} MB). Use a shorter clip.`);
      return { file: smaller, duration: meta.duration, width: smaller.width || meta.width, height: smaller.height || meta.height };
    }
    if (tooBig) throw new Error(`This video is ${(file.size / 1048576).toFixed(1)} MB (limit ${(maxBytes / 1048576).toFixed(0)} MB) and couldn't be made smaller on this device. Use a shorter clip, or record it in the app.`);
  }
  return { file, ...meta };
}
