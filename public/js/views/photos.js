// Create → Photos to Video. Everything happens on this device: photos are decoded and drawn on a
// canvas, and the canvas (plus an optional Vemy Beats track, synthesised in the browser) is recorded
// with MediaRecorder into a real video file. Photos are never uploaded - only the finished video,
// and only if the person chooses to post it.
import { store } from '../api.js';
import { html, el, $, toast, fmtTime } from '../ui.js';
import { icons } from '../icons.js';
import { navigate } from '../router.js';
import { loginRequired, setPendingUpload } from './upload.js';
import { pickRecorderType } from './live.js';
import { BEATS, beatUrl } from '../components/beats.js';
import { openEditor } from '../components/editor.js';

export const P2V = {
  maxPhotos: 20,
  maxPhotoBytes: 25 * 1024 * 1024,
  maxSeconds: 60,
  targetBytes: 9 * 1024 * 1024, // fits the 10 MB limit for Followers / Circle / Only-me posts
  fps: 30,
};
const ASPECTS = { '9:16': [720, 1280], '1:1': [960, 960], '16:9': [1280, 720] };
const TRANSITION_S = 0.6;

/** What this browser can do: export needs canvas.captureStream + MediaRecorder with a video format. */
export function p2vSupport() {
  const canvasOk = typeof HTMLCanvasElement !== 'undefined' && 'captureStream' in HTMLCanvasElement.prototype;
  const type = pickRecorderType(['video/mp4;codecs=avc1,mp4a', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4']);
  return { ok: canvasOk && !!type, type, canvasOk, recorder: typeof MediaRecorder !== 'undefined' };
}

/** Draw one frame at time t (seconds) of the slideshow onto ctx. */
function drawFrame(ctx, W, H, photos, opts, t) {
  const per = opts.perPhoto;
  const i = Math.min(photos.length - 1, Math.floor(t / per));
  const local = t - i * per;
  ctx.fillStyle = '#0F2060';
  ctx.fillRect(0, 0, W, H);
  const drawPhoto = (p, lt, alpha, dx = 0) => {
    if (!p) return;
    const zoom = opts.zoom ? 1 + 0.08 * Math.min(1, Math.max(0, lt / per)) : 1;
    // cover-fit, then gentle zoom
    const s = Math.max(W / p.bmp.width, H / p.bmp.height) * zoom;
    const w = p.bmp.width * s;
    const h = p.bmp.height * s;
    ctx.globalAlpha = alpha;
    ctx.drawImage(p.bmp, (W - w) / 2 + dx, (H - h) / 2, w, h);
    ctx.globalAlpha = 1;
  };
  const tr = opts.transition;
  const inTrans = i < photos.length - 1 && tr !== 'none' && local > per - TRANSITION_S;
  if (inTrans) {
    const k = (local - (per - TRANSITION_S)) / TRANSITION_S;
    if (tr === 'fade') { drawPhoto(photos[i], local, 1); drawPhoto(photos[i + 1], 0, k); }
    else { drawPhoto(photos[i], local, 1, -k * W); drawPhoto(photos[i + 1], 0, 1, (1 - k) * W); }
  } else drawPhoto(photos[i], local, 1);
  if (opts.text) {
    const size = Math.round(W / 16);
    ctx.font = `800 ${size}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    const lines = wrap(ctx, opts.text, W * 0.86).slice(0, 3);
    const y0 = H * 0.9 - (lines.length - 1) * size * 1.2;
    lines.forEach((ln, n) => {
      const y = y0 + n * size * 1.2;
      ctx.lineWidth = Math.max(4, size / 7);
      ctx.strokeStyle = 'rgba(8,18,60,.75)';
      ctx.strokeText(ln, W / 2, y);
      ctx.fillStyle = '#FFC48A';
      ctx.fillText(ln, W / 2, y);
    });
  }
}
function wrap(ctx, text, max) {
  const out = [];
  let line = '';
  for (const word of String(text).split(/\s+/)) {
    const test = line ? `${line} ${word}` : word;
    if (ctx.measureText(test).width > max && line) { out.push(line); line = word; } else line = test;
  }
  if (line) out.push(line);
  return out;
}

/**
 * Record the slideshow into a video Blob in real time.
 * Returns { promise, cancel() }; onProgress(fraction) is called while recording.
 */
export function exportSlideshow(photos, opts, { onProgress } = {}) {
  const sup = p2vSupport();
  if (!sup.ok) return { promise: Promise.reject(new Error('This browser cannot export video. Try a recent Chrome, Edge, Firefox or Safari.')), cancel() {} };
  const [W, H] = ASPECTS[opts.aspect] || ASPECTS['9:16'];
  const total = photos.length * opts.perPhoto;
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  drawFrame(ctx, W, H, photos, opts, 0);
  const stream = canvas.captureStream(P2V.fps);
  let audioEl = null;
  let actx = null;
  let cancelled = false;
  let timer = null;
  let recorder = null;
  const cleanup = () => {
    clearInterval(timer);
    stream.getTracks().forEach((t) => t.stop());
    audioEl?.pause();
    actx?.close().catch(() => {});
  };
  const promise = (async () => {
    if (opts.beat) {
      const url = await beatUrl(opts.beat, Math.ceil(total) + 2);
      audioEl = new Audio(url);
      actx = new AudioContext();
      const src = actx.createMediaElementSource(audioEl);
      const dest = actx.createMediaStreamDestination();
      const gain = actx.createGain();
      gain.gain.value = 0.8;
      src.connect(gain).connect(dest);
      dest.stream.getAudioTracks().forEach((t) => stream.addTrack(t));
    }
    const bits = Math.max(400_000, Math.min(2_500_000, Math.floor((P2V.targetBytes * 8) / Math.max(1, total)) - 96_000));
    recorder = new MediaRecorder(stream, { mimeType: sup.type, videoBitsPerSecond: bits, audioBitsPerSecond: 96_000 });
    const parts = [];
    recorder.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
    const stopped = new Promise((r) => { recorder.onstop = r; });
    recorder.start(500);
    if (audioEl) { audioEl.currentTime = 0; await audioEl.play().catch(() => {}); }
    const start = performance.now();
    await new Promise((resolve) => {
      timer = setInterval(() => {
        const t = (performance.now() - start) / 1000;
        if (cancelled || t >= total) { resolve(); return; }
        drawFrame(ctx, W, H, photos, opts, t);
        onProgress?.(t / total);
      }, 1000 / P2V.fps);
    });
    recorder.stop();
    await stopped;
    cleanup();
    if (cancelled) throw Object.assign(new Error('Export cancelled.'), { cancelled: true });
    const type = sup.type.split(';')[0];
    const blob = new Blob(parts, { type });
    if (!blob.size) throw new Error('The browser produced an empty file. Please try again.');
    onProgress?.(1);
    return { blob, type, duration: total, width: W, height: H };
  })().catch((e) => { cleanup(); throw e; });
  return { promise, cancel() { cancelled = true; } };
}

export async function photosView({ query = {} } = {}) {
  if (!store.me) return loginRequired('Turn your photos into a video.');
  const sup = p2vSupport();
  const audienceQ = query.circle ? `?audience=circle&circle=${encodeURIComponent(query.circle)}` : '';
  const root = el(html`<div class="page p2v-page">
    <h1>Photos to Video</h1>
    <p class="muted">Pick 1–${P2V.maxPhotos} photos. The video is made on this device; your photos are not uploaded.</p>
    ${sup.ok ? '' : html`<p class="form-error" role="alert">This browser can't export video files (it needs MediaRecorder and canvas recording). You can still arrange a preview, but to export use a recent Chrome, Edge, Firefox or Safari.</p>`}
    <div class="p2v-grid">
      <section class="p2v-panel">
        <label class="drop p2v-drop" tabindex="0">
          <input type="file" accept="image/jpeg,image/png,image/webp,image/gif" multiple class="sr-only">
          <span class="drop-ic">${icons.photos}</span><strong>Add photos</strong><span class="muted small">JPEG, PNG, WebP · up to ${P2V.maxPhotos}</span>
        </label>
        <ol class="p2v-list" aria-label="Photos in order"></ol>
      </section>
      <section class="p2v-panel">
        <canvas class="p2v-canvas" aria-label="Live preview"></canvas>
        <p class="muted small p2v-note">Live preview (not a file yet). <span class="p2v-len"></span></p>
        <div class="btn-row"><button type="button" class="btn p2v-play">${icons.play16} Play preview</button></div>
      </section>
      <form class="form p2v-panel p2v-form">
        <div class="field-row">
          <label class="field"><span>Shape</span><select name="aspect"><option value="9:16">Vertical 9:16</option><option value="1:1">Square 1:1</option><option value="16:9">Wide 16:9</option></select></label>
          <label class="field"><span>Each photo</span><select name="per"><option value="1.5">1.5 s</option><option value="2">2 s</option><option value="3" selected>3 s</option><option value="4">4 s</option><option value="5">5 s</option></select></label>
        </div>
        <div class="field-row">
          <label class="field"><span>Transition</span><select name="transition"><option value="fade">Fade</option><option value="slide">Slide</option><option value="none">None</option></select></label>
          <label class="field"><span>Music</span><select name="beat"><option value="">No music</option>${BEATS.map((b) => html`<option value="${b.id}">Vemy Beats - ${b.name}</option>`)}</select></label>
        </div>
        <label class="check"><input type="checkbox" name="zoom" checked> Gentle zoom</label>
        <label class="field"><span>Text <small class="muted">optional</small></span><input name="text" maxlength="80" placeholder="e.g. Hari Raya 2026"></label>
        <p class="muted small">Music: only Vemy Beats, original tracks made in your browser - free to use.</p>
        <div class="progress" hidden><div class="progress-bar"></div><span class="progress-label">0%</span></div>
        <p class="form-error" role="alert" hidden></p>
        <div class="btn-row end"><button type="button" class="btn p2v-cancel" hidden>Cancel</button><button class="btn p2v-export" ${sup.ok ? '' : 'disabled'}>Quick export</button><button type="button" class="btn btn-primary p2v-editor" disabled>${icons.wand} Open in editor</button></div>
        <p class="muted small">The editor is the same as for videos: text, stickers, PiP, filters, effects, music, voiceover and more.</p>
      </form>
    </div>
    <section class="p2v-result" hidden aria-live="polite">
      <h2>Your video is ready</h2>
      <video controls playsinline class="p2v-out"></video>
      <p class="p2v-meta muted small"></p>
      <div class="btn-row"><a class="btn p2v-dl" download>Download</a><button class="btn p2v-again">Change and export again</button><button class="btn btn-primary p2v-post">Continue to post</button></div>
    </section>
  </div>`);

  const photos = []; // { name, bmp, url }
  const listEl = $('.p2v-list', root);
  const form = $('.p2v-form', root);
  const canvas = $('.p2v-canvas', root);
  const ctx = canvas.getContext('2d');
  const errEl = $('.form-error', form);
  const showError = (m) => { errEl.textContent = m; errEl.hidden = !m; };
  const opts = () => ({
    aspect: form.aspect.value, perPhoto: Number(form.per.value), transition: form.transition.value,
    zoom: form.zoom.checked, text: form.text.value.trim(), beat: form.beat.value || null,
  });
  const totalSecs = () => photos.length * Number(form.per.value);

  function sizeCanvas() {
    const [W, H] = ASPECTS[form.aspect.value];
    const scale = 360 / Math.max(W, H);
    canvas.width = Math.round(W * scale); canvas.height = Math.round(H * scale);
  }
  function drawStill(t = 0) {
    sizeCanvas();
    if (!photos.length) { ctx.fillStyle = '#0F2060'; ctx.fillRect(0, 0, canvas.width, canvas.height); return; }
    drawFrame(ctx, canvas.width, canvas.height, photos, opts(), t);
  }
  function renderList() {
    listEl.replaceChildren(...photos.map((p, i) => {
      const li = el(html`<li class="p2v-item"><img src="${p.url}" alt="Photo ${i + 1}"><span class="small">${i + 1}</span>
        <span class="btn-row"><button type="button" class="icon-btn up" aria-label="Move photo ${i + 1} earlier" ${i === 0 ? 'disabled' : ''}>↑</button>
        <button type="button" class="icon-btn down" aria-label="Move photo ${i + 1} later" ${i === photos.length - 1 ? 'disabled' : ''}>↓</button>
        <button type="button" class="icon-btn rm" aria-label="Remove photo ${i + 1}">✕</button></span></li>`);
      $('.up', li).addEventListener('click', () => { [photos[i - 1], photos[i]] = [photos[i], photos[i - 1]]; renderList(); });
      $('.down', li).addEventListener('click', () => { [photos[i + 1], photos[i]] = [photos[i], photos[i + 1]]; renderList(); });
      $('.rm', li).addEventListener('click', () => { const [p] = photos.splice(i, 1); URL.revokeObjectURL(p.url); p.bmp.close?.(); renderList(); });
      return li;
    }));
    const secs = totalSecs();
    $('.p2v-len', root).textContent = photos.length ? `${photos.length} photo${photos.length === 1 ? '' : 's'} · ${fmtTime(secs)}` : 'Add photos to start.';
    $('.p2v-export', root).disabled = !sup.ok || !photos.length;
    $('.p2v-editor', root).disabled = !photos.length;
    if (secs > P2V.maxSeconds) showError(`Videos made from photos can be up to ${P2V.maxSeconds} seconds. Remove photos or shorten the time per photo.`);
    else showError('');
    drawStill();
  }
  async function addFiles(files) {
    for (const f of files) {
      if (photos.length >= P2V.maxPhotos) { toast(`Up to ${P2V.maxPhotos} photos`, 'error'); break; }
      if (!/^image\/(jpeg|png|webp|gif)$/.test(f.type)) { toast(`${f.name}: not a supported photo`, 'error'); continue; }
      if (f.size > P2V.maxPhotoBytes) { toast(`${f.name}: larger than 25 MB`, 'error'); continue; }
      try {
        // Decode at a size good enough for 720p output to keep memory low.
        const full = await createImageBitmap(f);
        const s = Math.min(1, 1600 / Math.max(full.width, full.height));
        const bmp = s < 1 ? await createImageBitmap(full, { resizeWidth: Math.round(full.width * s), resizeHeight: Math.round(full.height * s), resizeQuality: 'high' }) : full;
        if (bmp !== full) full.close?.();
        photos.push({ name: f.name, bmp, url: URL.createObjectURL(f) });
      } catch { toast(`${f.name}: this photo could not be opened`, 'error'); }
    }
    renderList();
  }
  const input = $('input[type=file]', root);
  input.addEventListener('change', () => { addFiles([...input.files]); input.value = ''; });
  const drop = $('.p2v-drop', root);
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); addFiles([...e.dataTransfer.files]); });
  for (const n of ['aspect', 'per', 'transition', 'zoom', 'text']) form[n].addEventListener('input', () => renderList());

  // interactive preview (canvas animation only - clearly not the exported file)
  let raf = 0;
  $('.p2v-play', root).addEventListener('click', () => {
    if (!photos.length) return;
    cancelAnimationFrame(raf);
    const start = performance.now();
    const step = () => {
      const t = (performance.now() - start) / 1000;
      if (t >= totalSecs()) { drawStill(0); return; }
      drawFrame(ctx, canvas.width, canvas.height, photos, opts(), t);
      raf = requestAnimationFrame(step);
    };
    sizeCanvas();
    step();
  });

  // export
  let job = null;
  let result = null;
  const prog = $('.progress', form);
  const bar = $('.progress-bar', form);
  const label = $('.progress-label', form);
  const cancelBtn = $('.p2v-cancel', form);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!photos.length) return showError('Add at least one photo.');
    if (totalSecs() > P2V.maxSeconds) return showError(`Up to ${P2V.maxSeconds} seconds.`);
    showError('');
    cancelAnimationFrame(raf);
    prog.hidden = false; cancelBtn.hidden = false;
    $('.p2v-export', root).disabled = true;
    label.textContent = 'Recording 0% (this takes as long as the video)';
    job = exportSlideshow(photos, opts(), {
      onProgress: (p) => { bar.style.width = `${Math.round(p * 100)}%`; label.textContent = `Recording ${Math.round(p * 100)}%`; },
    });
    try {
      result = await job.promise;
      const out = $('.p2v-out', root);
      if (out.src) URL.revokeObjectURL(out.src);
      out.src = URL.createObjectURL(result.blob);
      const ext = result.type === 'video/mp4' ? 'mp4' : 'webm';
      $('.p2v-dl', root).href = out.src;
      $('.p2v-dl', root).download = `vemy-photos-${Date.now()}.${ext}`;
      $('.p2v-meta', root).textContent = `Exported video file · ${ext.toUpperCase()} · ${(result.blob.size / 1048576).toFixed(1)} MB · ${fmtTime(result.duration)} · ${result.width}×${result.height}`;
      $('.p2v-result', root).hidden = false;
      $('.p2v-result', root).scrollIntoView({ behavior: 'smooth', block: 'start' });
      toast('Video exported', 'success');
    } catch (ex) {
      if (!ex.cancelled) showError(`${ex.message} You can try again.`); else toast('Export cancelled');
    } finally {
      job = null; prog.hidden = true; cancelBtn.hidden = true; bar.style.width = '0%';
      $('.p2v-export', root).disabled = !photos.length;
    }
  });
  cancelBtn.addEventListener('click', () => job?.cancel());
  // the full video editor, with the photos as clips (and the chosen shape, time per photo, transition and beat)
  $('.p2v-editor', root).addEventListener('click', async () => {
    if (!photos.length) return;
    if (totalSecs() > P2V.maxSeconds) return showError(`Up to ${P2V.maxSeconds} seconds.`);
    cancelAnimationFrame(raf);
    const o = opts();
    let music = null;
    if (o.beat) {
      const b = BEATS.find((x) => x.id === o.beat);
      try { music = { url: await beatUrl(o.beat, Math.ceil(totalSecs()) + 2), title: `Vemy Beats - ${b.name}`, soundId: null, start: 0 }; } catch { music = null; }
    }
    const res = await openEditor({ clips: photos.map((p) => ({ kind: 'photo', url: p.url, dur: o.perPhoto })), music, ratio: o.aspect, transition: o.transition });
    if (!res?.file) return;
    setPendingUpload(res.file, { edited: true });
    navigate(`/upload${audienceQ || '?audience=public'}`);
  });
  $('.p2v-again', root).addEventListener('click', () => { $('.p2v-result', root).hidden = true; form.scrollIntoView({ behavior: 'smooth' }); });
  $('.p2v-post', root).addEventListener('click', () => {
    if (!result) return;
    const ext = result.type === 'video/mp4' ? 'mp4' : 'webm';
    setPendingUpload(new File([result.blob], `photos-${Date.now()}.${ext}`, { type: result.type }));
    navigate(`/upload${audienceQ || '?audience=public'}`);
  });
  renderList();
  return {
    el: root,
    destroy() { cancelAnimationFrame(raf); job?.cancel(); photos.forEach((p) => { URL.revokeObjectURL(p.url); p.bmp.close?.(); }); },
  };
}
