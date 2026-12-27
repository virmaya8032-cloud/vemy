// Voice only: talk without showing your face. Record your voice (or choose a sound file), change it
// (30 voice changers: Chipmunk, Helium, Giant, Robot, Echo, Underwater ...), pick a background (25 scenes, or
// your own photo), and the phone makes a real MP4: a moving picture of your voice, with your (changed) voice.
// Everything happens on the phone; only the finished video is uploaded, from the normal upload screen.
import { store } from '../api.js';
import { html, el, $, $$, toast } from '../ui.js';
import { icons } from '../icons.js';
import { navigate } from '../router.js';
import { loginRequired, setPendingUpload } from './upload.js';
import { recordMic, decodeSound, trimSilence, applyVoice, VOICES } from '../components/voice-fx.js';
import { VOICE_BACKGROUNDS, drawVoice } from '../components/voice-looks.js';
import { makeVideo, canMakeVideo } from '../components/make-video.js';

export { VOICE_BACKGROUNDS, VOICE_LOOKS, drawVoice } from '../components/voice-looks.js';
const MAX = 60;

export async function voiceView({ query = {} } = {}) {
  if (!store.me) return loginRequired('Make a video with only your voice.');
  const audienceQ = query.audience ? `?audience=${encodeURIComponent(query.audience)}${query.circle ? `&circle=${encodeURIComponent(query.circle)}` : ''}` : '';
  const root = el(html`<div class="page narrow vo-page">
    <h1>Voice only</h1>
    <p class="muted">Talk without showing your face. Change your voice, pick a background, and Vemy makes the video.</p>
    <section class="vo-card">
      <h2>1. Your voice</h2>
      <div class="vo-rec">
        <button type="button" class="vo-mic" aria-label="Record">${icons.mic}</button>
        <div class="vo-rec-info"><strong class="vo-rec-state">Tap to record</strong><span class="muted small vo-rec-time">Up to 1 minute</span><div class="vo-meter"><i></i></div></div>
      </div>
      <label class="btn btn-sm vo-file">${icons.upload} Choose a sound file<input type="file" accept="audio/*,video/*" hidden></label>
    </section>
    <section class="vo-card">
      <h2>2. Change your voice</h2>
      <div class="vo-chips" role="radiogroup" aria-label="Voice">${VOICES.map((v, i) => html`<button type="button" class="vo-chip" role="radio" aria-checked="${i === 0}" data-v="${v.id}"><span aria-hidden="true">${v.emoji}</span> ${v.name}</button>`)}</div>
    </section>
    <section class="vo-card">
      <h2>3. Background</h2>
      <div class="vo-bgs" role="radiogroup" aria-label="Background">${VOICE_BACKGROUNDS.map((v, i) => html`<button type="button" class="vo-bg" role="radio" aria-checked="${i === 0}" data-l="${v.id}"><canvas width="72" height="128" aria-hidden="true"></canvas><span>${v.name}</span></button>`)}</div>
      <input type="file" class="vo-photo" accept="image/*" hidden>
      <div class="vo-preview"><canvas width="360" height="640" aria-label="Preview"></canvas></div>
      <div class="vo-playrow"><button type="button" class="btn btn-primary vo-play" disabled><span class="vo-play-ic">${icons.play}</span> <span class="vo-play-txt">Play preview</span></button></div>
    </section>
    <p class="form-error vo-err" role="alert" hidden></p>
    <div class="vo-busy" hidden><div class="progress"><div class="progress-bar"></div><span class="progress-label">0%</span></div><button type="button" class="btn btn-sm vo-cancel">Cancel</button></div>
    <div class="btn-row end"><a class="btn" href="/create">Back</a><button type="button" class="btn btn-primary vo-make" disabled>Make video</button></div>
  </div>`);

  const canvas = $('.vo-preview canvas', root); const pctx = canvas.getContext('2d');
  let raw = null; let voiced = null; let voice = 'normal'; let look = 'waves'; let photo = null; let mic = null; let micStart = 0; let raf = 0; let alive = true;
  let ac = null; let playing = null; let job = null;
  const name = store.me?.username ? `@${store.me.username}` : '';
  const err = (m) => { const e = $('.vo-err', root); e.textContent = m || ''; e.hidden = !m; };
  const paint = (t = 0) => drawVoice(pctx, canvas.width, canvas.height, { look, t, sound: voiced, name, photo, demo: !voiced });
  // a small moving picture of every background
  const thumbs = () => { for (const b of $$('.vo-bg', root)) { const c = $('canvas', b); drawVoice(c.getContext('2d'), c.width, c.height, { look: b.dataset.l, t: 1.2, name: '', photo, demo: true }); } };
  const ready = () => { $('.vo-make', root).disabled = !voiced; $('.vo-play', root).disabled = !voiced; paint(Math.min(1, voiced?.duration || 0)); };
  const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

  const useSound = async (blob) => {
    err('');
    $('.vo-rec-state', root).textContent = 'Getting it ready…';
    try {
      raw = trimSilence(await decodeSound(blob, MAX));
      voiced = await applyVoice(raw, voice);
      $('.vo-rec-state', root).textContent = `Recorded ${fmt(raw.duration)} · tap to record again`;
      $('.vo-rec-time', root).textContent = 'Play the preview below';
      ready();
    } catch (e) { err(`That sound couldn't be read (${e.message}).`); $('.vo-rec-state', root).textContent = 'Tap to record'; }
  };
  const setPlay = (on) => { $('.vo-play-ic', root).replaceChildren(el(on ? icons.pause : icons.play)); $('.vo-play-txt', root).textContent = on ? 'Stop' : 'Play preview'; };
  const stopPlay = () => { try { playing?.src.stop(); } catch { /* stopped */ } playing = null; setPlay(false); };

  // record
  $('.vo-mic', root).addEventListener('click', async () => {
    stopPlay();
    if (mic) {
      const m = mic; mic = null;
      root.classList.remove('recording');
      const blob = await m.stop();
      useSound(blob);
      return;
    }
    err('');
    try { mic = await recordMic(); } catch (e) { err(e.message); return; }
    micStart = performance.now();
    root.classList.add('recording');
    $('.vo-rec-state', root).textContent = 'Recording… tap to stop';
    const tick = () => {
      if (!mic || !alive) return;
      const s = (performance.now() - micStart) / 1000;
      $('.vo-rec-time', root).textContent = `${fmt(s)} / 1:00`;
      $('.vo-meter i', root).style.width = `${Math.round(mic.level() * 100)}%`;
      if (s >= MAX) { $('.vo-mic', root).click(); return; }
      requestAnimationFrame(tick);
    };
    tick();
  });
  $('.vo-file input', root).addEventListener('change', (e) => { const f = e.target.files?.[0]; if (f) useSound(f); e.target.value = ''; });

  // voice
  for (const b of $$('[data-v]', root)) b.addEventListener('click', async () => {
    voice = b.dataset.v;
    for (const x of $$('[data-v]', root)) x.setAttribute('aria-checked', String(x === b));
    if (!raw) return;
    stopPlay();
    voiced = await applyVoice(raw, voice);
    ready();
    $('.vo-play', root).click(); // hear it straight away
  });
  const pickLook = (id) => {
    look = id;
    for (const x of $$('[data-l]', root)) x.setAttribute('aria-checked', String(x.dataset.l === id));
    paint(Math.min(1, voiced?.duration || 0));
  };
  for (const b of $$('[data-l]', root)) b.addEventListener('click', () => {
    if (b.dataset.l === 'photo' && (!photo || look === 'photo')) { $('.vo-photo', root).click(); return; }
    pickLook(b.dataset.l);
  });
  $('.vo-photo', root).addEventListener('change', (e) => {
    const f = e.target.files?.[0]; e.target.value = '';
    if (!f) return;
    const img = new Image();
    img.onload = () => { photo = img; thumbs(); pickLook('photo'); };
    img.onerror = () => err("That picture can't be opened.");
    img.src = URL.createObjectURL(f);
  });

  // preview (sound + moving picture)
  $('.vo-play', root).addEventListener('click', () => {
    if (!voiced) return;
    if (playing) { stopPlay(); return; }
    ac ||= new (window.AudioContext || window.webkitAudioContext)();
    ac.resume();
    const src = ac.createBufferSource(); src.buffer = voiced; src.connect(ac.destination);
    const t0 = ac.currentTime + 0.05; src.start(t0);
    playing = { src, t0 };
    src.onended = () => { if (playing?.src === src) stopPlay(); };
    setPlay(true);
    const loop = () => { if (!playing || !alive) return; paint(Math.max(0, ac.currentTime - playing.t0)); raf = requestAnimationFrame(loop); };
    loop();
  });

  // make the video
  $('.vo-cancel', root).addEventListener('click', () => { if (job) job.cancelled = true; });
  $('.vo-make', root).addEventListener('click', async () => {
    if (!voiced) return;
    stopPlay();
    if (!canMakeVideo()) { err("This phone can't make the video here. Update iOS / Android, or use Safari or Chrome."); return; }
    const busy = $('.vo-busy', root); busy.hidden = false; $('.vo-make', root).disabled = true; err('');
    const bar = $('.progress-bar', busy); const label = $('.progress-label', busy);
    job = { cancelled: false };
    try {
      const r = await makeVideo({
        W: 720, H: 1280, duration: Math.min(MAX + 3, voiced.duration), sound: voiced, fps: 24, job,
        // waves and a name only: 500 kbps is plenty, and the file is ~5x smaller than camera quality
        // (a 60 s voice was ~19 MB - too big for a Circle - and is now ~4.5 MB, so it uploads and opens quickly)
        bitrate: 500_000, audioBitrate: 96_000,
        draw: (ctx, t) => drawVoice(ctx, 720, 1280, { look, t, sound: voiced, name, photo }),
        onProgress: (p) => { bar.style.width = `${Math.round(p * 100)}%`; label.textContent = `${Math.round(p * 100)}%`; },
      });
      if (!r) { if (!job.cancelled) err("This phone can't make the video here."); return; }
      setPendingUpload(new File([r.blob], `vemy-voice-${Date.now()}.mp4`, { type: 'video/mp4' }), { edited: true });
      navigate(`/upload${audienceQ}`);
    } catch (e) { err(`Couldn't make the video: ${e.message}`); } finally { busy.hidden = true; $('.vo-make', root).disabled = !voiced; job = null; }
  });

  paint(0);
  thumbs();
  // the preview moves gently until there is a voice to show
  const idle = () => { if (!alive) return; if (!voiced && !playing) paint(performance.now() / 1000); setTimeout(() => requestAnimationFrame(idle), 80); };
  idle();
  return {
    el: root,
    destroy() { alive = false; cancelAnimationFrame(raf); stopPlay(); mic?.cancel(); ac?.close().catch(() => {}); },
  };
}
