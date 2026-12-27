// Masks: a selfie video with a mask that follows your face (100 masks drawn by Vemy). The face is found on
// the phone (MediaPipe Face Mesh, self-hosted); nothing about it leaves the device.
// Two ways in:
//  - Camera: the front camera shows here with the mask on; Record makes the clip (what you see is what you get).
//  - "Use a video": pick or film a clip with the phone's camera app; the mask is put on picture by picture
//    and a new MP4 is made on the phone (works even when a phone won't show its camera inside a web app).
// The clip then goes on to the normal upload screen (where it can be edited, checked and posted).
import { store } from '../api.js';
import { html, el, $, $$, toast } from '../ui.js';
import { icons } from '../icons.js';
import { navigate } from '../router.js';
import { loginRequired, setPendingUpload } from './upload.js';
import { pickRecorderType } from './live.js';
import { openCamera, showStream, ensureLive, cameraError } from '../components/media-tools.js';
import { MASKS, MASK_GROUPS, maskById, thumbUrl, maskPicture, drawMask } from '../components/masks.js';
import { loadFaceTracker, releaseFaceTracker, poseOnCanvas, smoothPose } from '../components/face-track.js';
import { makeVideo, canMakeVideo, loadMediabunny, decodeFileAudio } from '../components/make-video.js';

const W = 720; const H = 1280; const MAX_SECONDS = 60;
const LAST = 'vemy.mask';

export async function masksView({ query = {} } = {}) {
  if (!store.me) return loginRequired('Make a selfie video with a mask that follows your face.');
  const audienceQ = query.audience ? `?audience=${encodeURIComponent(query.audience)}${query.circle ? `&circle=${encodeURIComponent(query.circle)}` : ''}` : '';
  let mask = (() => { try { return maskById(localStorage.getItem(LAST)); } catch { return null; } })() || MASKS[0];
  let group = mask.group;

  const root = el(html`<div class="mk-page" role="dialog" aria-label="Masks">
    <div class="mk-stage">
      <video class="mk-cam" muted playsinline autoplay aria-hidden="true"></video>
      <canvas class="mk-canvas" width="${W}" height="${H}" aria-label="Camera with mask"></canvas>
      <p class="mk-status" role="status">Opening the camera…</p>
    </div>
    <div class="mk-top">
      <button type="button" class="mk-pill mk-close" aria-label="Close">${icons.close}</button>
      <span class="mk-pill mk-name"></span>
      <span class="mk-pill mk-time">0:00 / 1:00</span>
    </div>
    <div class="mk-side">
      <button type="button" class="mk-round mk-flip" aria-label="Switch camera">${icons.flip}</button>
      <button type="button" class="mk-round mk-timer" aria-label="3-second timer" aria-pressed="false">${icons.timer}</button>
      <button type="button" class="mk-round mk-all" aria-label="All masks">${icons.smile}</button>
      <button type="button" class="mk-round mk-file" aria-label="Use a video from your phone">${icons.upload}</button>
    </div>
    <div class="mk-bottom">
      <p class="mk-hint">Open your mouth on a full mask · Tap a mask to change</p>
      <div class="mk-groups" role="tablist">${MASK_GROUPS.map((g) => html`<button type="button" class="mk-chip" role="tab" data-g="${g.id}">${g.emoji} ${g.name}</button>`)}</div>
      <div class="mk-tray" role="listbox" aria-label="Masks"></div>
      <div class="mk-recrow"><button type="button" class="mk-rec" aria-label="Record"><i></i></button></div>
    </div>
    <div class="mk-sheet" hidden>
      <div class="mk-sheet-head"><h2>Masks</h2><button type="button" class="mk-pill mk-sheet-close" aria-label="Close">${icons.close}</button></div>
      <div class="mk-sheet-body">${MASK_GROUPS.map((g) => html`<section><h3>${g.emoji} ${g.name} <span class="muted small">${MASKS.filter((m) => m.group === g.id).length}</span></h3>
        <div class="mk-grid">${MASKS.filter((m) => m.group === g.id).map((m) => html`<button type="button" class="mk-item" data-id="${m.id}" aria-label="${m.name}"><img src="${thumbUrl(m)}" alt="" loading="lazy"><small>${m.name}</small></button>`)}</div></section>`)}</div>
    </div>
    <div class="mk-busy" hidden><div class="mk-busy-box"><h2>Putting on the mask…</h2><div class="progress"><div class="progress-bar"></div><span class="progress-label">0%</span></div><p class="muted small">Keep this screen open.</p><button type="button" class="btn mk-busy-cancel">Cancel</button></div></div>
  </div>`);

  const canvas = $('.mk-canvas', root); const ctx = canvas.getContext('2d');
  const video = $('.mk-cam', root);
  const status = $('.mk-status', root);
  let stream = null; let facing = 'user'; let pose = null; let tracker = null; let tracking = false; let alive = true;
  let raf = 0; let rec = null; let chunks = []; let recStart = 0; let timer = false; let timeline = null; let recFacing = 'user';

  // ---- masks
  const fillTray = () => {
    const tray = $('.mk-tray', root);
    tray.replaceChildren(...MASKS.filter((m) => m.group === group).map((m) => el(html`<button type="button" class="mk-item ${m.id === mask.id ? 'on' : ''}" role="option" aria-selected="${m.id === mask.id}" data-id="${m.id}" aria-label="${m.name}"><img src="${thumbUrl(m)}" alt=""></button>`)));
    for (const c of $$('.mk-chip', root)) c.setAttribute('aria-selected', String(c.dataset.g === group));
    tray.querySelector('.on')?.scrollIntoView?.({ inline: 'center', block: 'nearest' });
  };
  const choose = (m) => {
    mask = m; group = m.group;
    try { localStorage.setItem(LAST, m.id); } catch { /* private mode */ }
    maskPicture(m);
    $('.mk-name', root).textContent = `${MASK_GROUPS.find((g) => g.id === m.group).emoji} ${m.name}`;
    fillTray();
  };
  root.addEventListener('click', (e) => {
    const it = e.target.closest('.mk-item');
    if (it) { choose(maskById(it.dataset.id)); $('.mk-sheet', root).hidden = true; return; }
    const ch = e.target.closest('.mk-chip');
    if (ch) { group = ch.dataset.g; fillTray(); }
  });
  $('.mk-all', root).addEventListener('click', () => { $('.mk-sheet', root).hidden = false; });
  $('.mk-sheet-close', root).addEventListener('click', () => { $('.mk-sheet', root).hidden = true; });
  choose(mask);

  // ---- face finder (loads in the background; until then the mask waits in the middle)
  loadFaceTracker().then((t) => { tracker = t; if (alive) track(); }).catch(() => {
    if (alive) toast("The face finder couldn't start on this phone: the mask stays in the middle.", 'error');
  });
  const track = async () => {
    if (!alive || !tracker || tracking) return;
    if (video.readyState >= 2 && video.videoWidth) {
      tracking = true;
      const at = performance.now();
      const p = await tracker.find(video).catch(() => null);
      tracking = false;
      if (rec && timeline) timeline.push({ t: (at - recStart) / 1000, p, mask: mask.id });
      const next = poseOnCanvas(p, video.videoWidth, video.videoHeight, W, H, facing === 'user');
      pose = next ? smoothPose(pose, next) : null;
      root.dataset.face = pose ? 'found' : 'none';
    }
    if (alive) setTimeout(track, 0);
  };

  // ---- camera
  const draw = () => {
    if (!alive) return;
    raf = requestAnimationFrame(draw);
    ctx.fillStyle = '#0F2060'; ctx.fillRect(0, 0, W, H);
    if (video.readyState >= 2 && video.videoWidth) {
      const s = Math.max(W / video.videoWidth, H / video.videoHeight);
      const dw = video.videoWidth * s; const dh = video.videoHeight * s;
      ctx.save();
      if (facing === 'user') { ctx.translate(W, 0); ctx.scale(-1, 1); }
      ctx.drawImage(video, (W - dw) / 2, (H - dh) / 2, dw, dh);
      ctx.restore();
    }
    drawMask(ctx, mask, pose, W, H);
    if (rec) {
      const secs = (performance.now() - recStart) / 1000;
      $('.mk-time', root).textContent = `${fmt(secs)} / 1:00`;
      if (secs >= MAX_SECONDS) stopRecording();
    }
  };
  const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  const startCamera = async () => {
    stream?.getTracks().forEach((t) => t.stop());
    status.hidden = false; status.textContent = 'Opening the camera…';
    try {
      stream = await openCamera(facing, true);
      await showStream(video, stream);
      status.hidden = true;
      ensureLive(video, $('.mk-stage', root)).then((ok) => { if (!ok && alive) { status.hidden = false; status.textContent = "The camera picture didn't start. Tap \"Use a video\" to film with your phone's camera app instead."; } });
      if (stream.noMic) toast('The microphone is off for Vemy: the video will have no sound.', 'info');
    } catch (e) {
      status.hidden = false;
      status.textContent = `${cameraError(e)} You can still tap "Use a video" to film with your phone's camera app.`;
    }
  };
  $('.mk-flip', root).addEventListener('click', () => { if (rec) return; facing = facing === 'user' ? 'environment' : 'user'; pose = null; startCamera(); });
  $('.mk-timer', root).addEventListener('click', (e) => { timer = !timer; e.currentTarget.setAttribute('aria-pressed', String(timer)); });
  $('.mk-close', root).addEventListener('click', () => { if (rec) { rec.onstop = null; rec.stop(); rec = null; } navigate(`/create${query.circle ? `?circle=${encodeURIComponent(query.circle)}` : ''}`); });

  // ---- record: the plain camera (+ microphone) and where the face was; the mask is then put on picture by
  // picture into a new MP4 (recording the drawn screen gives empty pictures on some iPhones)
  const recBtn = $('.mk-rec', root);
  const startRecording = async () => {
    const type = pickRecorderType(['video/mp4;codecs=avc1,mp4a', 'video/mp4;codecs=avc1', 'video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus', 'video/webm', 'video/mp4']);
    if (!type || !stream) { toast('This browser can’t record here. Tap "Use a video" instead.', 'error'); return; }
    if (timer) {
      for (let n = 3; n > 0; n--) { status.hidden = false; status.textContent = String(n); await new Promise((r) => setTimeout(r, 1000)); if (!alive) return; }
      status.hidden = true;
    }
    chunks = []; timeline = []; recFacing = facing;
    rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 4_000_000, audioBitsPerSecond: 128_000 });
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    rec.onstop = () => maskRecording(new Blob(chunks, { type: type.split(';')[0] }), timeline, recFacing === 'user');
    rec.onstart = () => { recStart = performance.now(); };
    recStart = performance.now();
    rec.start(500);
    recBtn.classList.add('on'); recBtn.setAttribute('aria-label', 'Stop');
    root.classList.add('recording');
  };
  const stopRecording = () => {
    if (!rec) return;
    const r = rec; rec = null;
    recBtn.classList.remove('on'); recBtn.setAttribute('aria-label', 'Record');
    root.classList.remove('recording');
    if ((performance.now() - recStart) < 800) { r.onstop = null; r.stop(); toast('Hold on a little longer: tap Record, then tap again to stop.', 'info'); return; }
    r.stop();
  };
  recBtn.addEventListener('click', () => { if (rec) stopRecording(); else startRecording(); });

  const finish = (blob) => {
    if (!alive || !blob.size) return;
    const ext = blob.type.includes('mp4') ? 'mp4' : 'webm';
    setPendingUpload(new File([blob], `vemy-mask-${Date.now()}.${ext}`, { type: blob.type.includes('mp4') ? 'video/mp4' : 'video/webm' }), { edited: true });
    navigate(`/upload${audienceQ}`);
  };

  // ---- "Use a video": the mask is put on a clip from the phone, picture by picture
  $('.mk-file', root).addEventListener('click', () => {
    if (rec) return;
    const input = document.createElement('input');
    input.type = 'file'; input.accept = 'video/*'; input.hidden = true;
    input.addEventListener('change', () => { const f = input.files?.[0]; input.remove(); if (f) maskFile(f); });
    document.body.append(input);
    input.click();
  });
  const busy = $('.mk-busy', root);
  let job = null;
  $('.mk-busy-cancel', root).addEventListener('click', () => { if (job) job.cancelled = true; });
  const maskRecording = (blob, tl, mirror) => maskFile(blob, { timeline: tl, mirror });
  const maskFile = async (file, { timeline: tl = null, mirror = false } = {}) => {
    if (!canMakeVideo()) { toast("This phone can't make the video here. Update iOS / Android, or use Safari or Chrome.", 'error'); return; }
    busy.hidden = false;
    job = { cancelled: false };
    const bar = $('.progress-bar', busy); const label = $('.progress-label', busy);
    const onProgress = (p) => { bar.style.width = `${Math.round(p * 100)}%`; label.textContent = `${Math.round(p * 100)}%`; };
    onProgress(0);
    try {
      const blob = await maskVideoFile(file, mask, { job, onProgress, timeline: tl, mirror, tracker: tl ? null : await loadFaceTracker().catch(() => null) });
      if (blob) finish(blob);
    } catch (e) {
      toast(`Couldn't put the mask on this video: ${e.message}`, 'error');
    } finally { busy.hidden = true; job = null; }
  };

  return {
    el: root,
    mounted() { document.body.classList.add('mk-open'); draw(); startCamera(); },
    destroy() {
      alive = false;
      cancelAnimationFrame(raf);
      if (rec) { rec.onstop = null; try { rec.stop(); } catch { /* stopped */ } }
      stream?.getTracks().forEach((t) => t.stop());
      document.body.classList.remove('mk-open');
      releaseFaceTracker();
    },
  };
}

/**
 * Put mask m on a video file: read its pictures in order (mediabunny), find the face in each, draw the mask,
 * and make a new MP4 with the clip's own sound. Max 60 s.
 */
export async function maskVideoFile(file, m, { job = {}, onProgress, tracker = null, timeline = null, mirror = false } = {}) {
  const src = await openFrames(file);
  const duration = Math.min(MAX_SECONDS, src.duration);
  if (!(duration > 0.3)) { src.close(); throw new Error('the video is too short'); }
  // the clip's own sound, as a stereo 48 kHz buffer
  let sound = null;
  try {
    const Off = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    const dec = await decodeFileAudio(file, new Off(2, 48000, 48000));
    if (!dec) throw new Error('no sound');
    const off = new Off(2, Math.ceil(duration * 48000), 48000);
    const n = off.createBufferSource(); n.buffer = dec; n.connect(off.destination); n.start(0);
    sound = await off.startRendering();
  } catch { sound = null; }
  let pose = null; let lastFound = -1;
  const reset = async () => { await src.reset(); pose = null; lastFound = -1; };
  // the face along the recording (from the camera screen): the nearest two moments, blended
  const poseAt = (t) => {
    if (!timeline?.length) return null;
    let i = timeline.findIndex((x) => x.t > t);
    if (i < 0) i = timeline.length;
    const a = timeline[i - 1]; const b = timeline[i];
    if (!a) return b?.p ? { p: b.p, mask: b.mask } : null;
    if (!b || !b.p || !a.p) return a.p ? { p: a.p, mask: a.mask } : null;
    if (b.t - a.t > 0.6) return { p: t - a.t < b.t - t ? a.p : b.p, mask: a.mask };
    return { p: smoothPose(a.p, b.p, (t - a.t) / Math.max(1e-3, b.t - a.t)), mask: a.mask };
  };
  const draw = async (ctx, t, k) => {
    const pic = await src.at(t);
    ctx.fillStyle = '#0F2060'; ctx.fillRect(0, 0, W, H);
    if (!pic) return;
    const pw = pic.videoWidth || pic.width; const ph = pic.videoHeight || pic.height;
    const s = Math.max(W / pw, H / ph);
    ctx.save();
    if (mirror) { ctx.translate(W, 0); ctx.scale(-1, 1); }
    ctx.drawImage(pic, (W - pw * s) / 2, (H - ph * s) / 2, pw * s, ph * s);
    ctx.restore();
    if (timeline) {
      const at = poseAt(t);
      drawMask(ctx, (at && maskById(at.mask)) || m, at ? poseOnCanvas(at.p, pw, ph, W, H, mirror) : null, W, H);
      return;
    }
    // find the face on every third picture (the mask eases between them)
    if (tracker && (k % 3 === 0 || lastFound < 0)) {
      const p = await tracker.find(pic).catch(() => null);
      const onCanvas = poseOnCanvas(p, pw, ph, W, H, false);
      if (onCanvas) { pose = smoothPose(pose, onCanvas, 0.7); lastFound = k; } else if (k - lastFound > 8) pose = null;
    }
    drawMask(ctx, m, pose, W, H);
  };
  await maskPicture(m).ready;
  if (timeline) await Promise.all([...new Set(timeline.map((x) => x.mask))].map((id) => maskPicture(maskById(id) || m).ready));
  try {
    const r = await makeVideo({ W, H, duration, draw, sound, fps: 30, onProgress, job, reset });
    return r?.blob || null;
  } finally { src.close(); }
}

/**
 * The pictures of a video file in order. Uses the phone's decoder through mediabunny (fast); if it can't read
 * the file, a hidden <video> is moved to each time instead (slower, but works for any file the phone plays).
 */
async function openFrames(file) {
  try {
    const MB = await loadMediabunny();
    const input = new MB.Input({ source: new MB.BlobSource(file), formats: MB.ALL_FORMATS });
    const track = await input.getPrimaryVideoTrack();
    if (track && await track.canDecode()) {
      const first = await track.getFirstTimestamp().catch(() => 0);
      const duration = (await input.computeDuration()) - first;
      const iw = track.displayWidth; const ih = track.displayHeight;
      const sc = Math.min(1, (720 / Math.max(iw, ih)) * 1.4);
      const sink = new MB.CanvasSink(track, { width: Math.round(iw * sc) & ~1, height: Math.round(ih * sc) & ~1, fit: 'fill', poolSize: 3 });
      let it = null; let cur = null; let next = null; let done = false;
      const pull = async () => { if (done) return null; const r = await it.next(); if (r.done) { done = true; return null; } return r.value; };
      return {
        duration,
        async reset() { try { await it?.return?.(); } catch { /* done */ } it = sink.canvases(first, first + duration + 0.1); cur = null; next = null; done = false; },
        async at(t) {
          if (!it) await this.reset();
          const want = first + t;
          if (!cur) cur = await pull();
          if (!next) next = await pull();
          while (next && next.timestamp <= want + 0.0005) { cur = next; next = await pull(); }
          return cur?.canvas || null;
        },
        close() { try { it?.return?.(); } catch { /* done */ } input.dispose?.(); },
      };
    }
    input.dispose?.();
  } catch { /* use the player instead */ }
  const url = URL.createObjectURL(file);
  const v = document.createElement('video');
  v.muted = true; v.playsInline = true; v.setAttribute('playsinline', ''); v.preload = 'auto';
  v.className = 'mk-hidden-video'; document.body.append(v); // iPhone: in the page
  v.src = url;
  await new Promise((res, rej) => { v.onloadeddata = res; v.onerror = () => rej(new Error("this phone can't read that video")); setTimeout(res, 8000); });
  let d = v.duration;
  if (!Number.isFinite(d)) { await seekTo(v, 1e9); d = Number.isFinite(v.duration) ? v.duration : v.currentTime; }
  return {
    duration: d || 0,
    async reset() { await seekTo(v, 0); },
    async at(t) { await seekTo(v, Math.min(t, Math.max(0, (d || 0) - 0.03))); return v.videoWidth ? v : null; },
    close() { v.removeAttribute('src'); v.load(); v.remove(); URL.revokeObjectURL(url); },
  };
}
function seekTo(v, t) {
  return new Promise((resolve) => {
    if (Math.abs(v.currentTime - t) < 0.002 && !v.seeking) { resolve(); return; }
    let timer = 0;
    const done = () => { clearTimeout(timer); v.removeEventListener('seeked', done); resolve(); };
    v.addEventListener('seeked', done);
    timer = setTimeout(done, 3000);
    v.currentTime = t;
  });
}
