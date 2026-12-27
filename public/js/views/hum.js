// Hum to Beat: hum (or sing "la la") a tune; the phone finds the notes and the key, puts the tune in time,
// picks chords that fit it, and plays a whole song around it (drums, bass, chords, the tune on an instrument),
// with your own voice tuned to the right notes and moved onto the beat. Then make a video of it, or save it to
// your sounds. All made on the phone; the music is Vemy's own (free to use).
import { api, store } from '../api.js';
import { html, el, $, $$, toast } from '../ui.js';
import { icons } from '../icons.js';
import { navigate } from '../router.js';
import { loginRequired, setPendingUpload } from './upload.js';
import { recordMic, decodeSound, trimSilence, humToNotes, toWav, levelAt } from '../components/voice-fx.js';
import { INSTRUMENTS, renderSong, keyName } from '../components/song.js';
import { BEATS } from '../components/beats.js';
import { makeVideo, canMakeVideo } from '../components/make-video.js';
import { uploadToCloudinary } from '../backend/cloudinary.js';

export { INSTRUMENTS, fitNotes } from '../components/song.js';
const MAX_HUM = 20;

/** Draw one picture of a Hum to Beat video: notes flowing past a line, the beat pulsing. */
export function drawHum(ctx, W, H, { t = 0, notes = [], beat, tune = null, title = 'My tune', name = '', chords = [], key = '' }) {
  const u = W / 720;
  const g = ctx.createLinearGradient(0, 0, W, H); g.addColorStop(0, '#0F2060'); g.addColorStop(1, '#1B3478');
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  const spb = 60 / (beat?.bpm || 100); const ph = (t % spb) / spb; const pulse = Math.exp(-ph * 6);
  const lvl = tune ? levelAt(tune, t) : 0;
  // beat rings
  ctx.strokeStyle = `rgba(240,126,38,${0.12 + pulse * 0.3})`; ctx.lineWidth = 6 * u;
  for (let i = 0; i < 3; i++) { ctx.beginPath(); ctx.arc(W / 2, H * 0.48, (150 + i * 90 + pulse * 30) * u, 0, 7); ctx.stroke(); }
  // notes: time runs right to left; the line is at 30% of the width
  const lineX = W * 0.3; const pxs = 260 * u; // pixels per second
  const lo = Math.min(...notes.map((n) => n.midi), 60) - 2; const hi = Math.max(...notes.map((n) => n.midi), 72) + 2;
  const top = H * 0.24; const bottom = H * 0.72; const y = (m) => bottom - ((m - lo) / Math.max(1, hi - lo)) * (bottom - top);
  for (const n of notes) {
    const x = lineX + (n.t - t) * pxs; const w = Math.max(14 * u, n.dur * pxs - 6 * u);
    if (x > W || x + w < 0) continue;
    const on = t >= n.t && t < n.t + n.dur;
    ctx.fillStyle = on ? '#FFB86A' : x + w < lineX ? 'rgba(157,181,255,.45)' : '#F07E26';
    if (on) { ctx.shadowColor = '#FFB86A'; ctx.shadowBlur = 30 * u; }
    ctx.beginPath();
    const h = 22 * u;
    if (ctx.roundRect) ctx.roundRect(x, y(n.midi) - h / 2, w, h, h / 2); else ctx.rect(x, y(n.midi) - h / 2, w, h);
    ctx.fill(); ctx.shadowBlur = 0;
  }
  ctx.strokeStyle = '#FFC48A'; ctx.lineWidth = 4 * u; ctx.beginPath(); ctx.moveTo(lineX, top - 30 * u); ctx.lineTo(lineX, bottom + 30 * u); ctx.stroke();
  ctx.fillStyle = '#FFC48A'; ctx.beginPath(); ctx.arc(lineX, top - 30 * u, (10 + lvl * 14) * u, 0, 7); ctx.fill();
  // words
  ctx.textAlign = 'center';
  ctx.font = `900 ${58 * u}px Nunito, system-ui, sans-serif`; ctx.fillStyle = '#FFC48A'; ctx.fillText(title, W / 2, H * 0.12);
  ctx.font = `800 ${28 * u}px Nunito, system-ui, sans-serif`; ctx.fillStyle = '#9DB5FF';
  ctx.fillText(`🎵 Hummed${name ? ` by ${name}` : ''} · ${beat?.name || ''}`, W / 2, H * 0.12 + 50 * u);
  ctx.fillText('Made with Hum to Beat on Vemy', W / 2, H - 70 * u);
  // the chords as they go by (now, big; next, small)
  const ci = chords.findIndex((c) => t >= c.t && t < c.t + c.dur);
  if (ci >= 0) {
    ctx.font = `900 ${64 * u}px Nunito, system-ui, sans-serif`; ctx.fillStyle = '#FFC48A'; ctx.fillText(chords[ci].name, W / 2, H * 0.84);
    if (chords[ci + 1]) { ctx.font = `800 ${30 * u}px Nunito, system-ui, sans-serif`; ctx.fillStyle = 'rgba(157,181,255,.8)'; ctx.fillText(`next ${chords[ci + 1].name}`, W / 2, H * 0.84 + 44 * u); }
  }
  if (key) { ctx.font = `800 ${24 * u}px Nunito, system-ui, sans-serif`; ctx.fillStyle = '#9DB5FF'; ctx.fillText(`Key of ${key}`, W / 2, H * 0.12 + 88 * u); }
}

export async function humView({ query = {} } = {}) {
  if (!store.me) return loginRequired('Hum a tune and turn it into your own song.');
  const audienceQ = query.audience ? `?audience=${encodeURIComponent(query.audience)}${query.circle ? `&circle=${encodeURIComponent(query.circle)}` : ''}` : '';
  let beat = BEATS.find((b) => b.id === 'sunny') || BEATS[0];
  let inst = 'piano'; let keepHum = true;
  const root = el(html`<div class="page narrow vo-page hum-page">
    <h1>Hum to Beat</h1>
    <p class="muted">Hum or sing a little - Vemy turns it into a real song: it finds your key, writes chords that fit your tune, adds drums, bass and an instrument, and tunes your voice so it sits right on the beat.</p>
    <section class="vo-card">
      <h2>1. Choose a style</h2>
      <div class="vo-chips hum-beats" role="radiogroup" aria-label="Beat">${BEATS.map((b) => html`<button type="button" class="vo-chip" role="radio" aria-checked="${b.id === beat.id}" data-b="${b.id}">${b.name}</button>`)}</div>
    </section>
    <section class="vo-card">
      <h2>2. Hum your tune</h2>
      <div class="vo-rec">
        <button type="button" class="vo-mic" aria-label="Record">${icons.mic}</button>
        <div class="vo-rec-info"><strong class="vo-rec-state">Tap and hum</strong><span class="muted small vo-rec-time">Up to 20 seconds. Clear notes work best.</span><div class="vo-meter"><i></i></div></div>
      </div>
    </section>
    <section class="vo-card">
      <h2>3. Instrument</h2>
      <div class="vo-chips" role="radiogroup" aria-label="Instrument">${INSTRUMENTS.map((x) => html`<button type="button" class="vo-chip" role="radio" aria-checked="${x.id === inst}" data-i="${x.id}"><span aria-hidden="true">${x.emoji}</span> ${x.name}</button>`)}</div>
      <label class="check-row hum-keep"><input type="checkbox" checked> Sing it with my voice (tuned to the music)</label>
      <label class="field"><span>Name of your tune</span><input class="hum-title" maxlength="60" value="My tune"></label>
      <div class="vo-preview"><canvas width="360" height="640" aria-label="Preview"></canvas></div>
      <div class="vo-playrow"><button type="button" class="btn btn-primary vo-play" disabled><span class="vo-play-ic">${icons.play}</span> <span class="vo-play-txt">Play your song</span></button></div>
      <p class="muted small hum-notes" aria-live="polite"></p>
    </section>
    <p class="form-error vo-err" role="alert" hidden></p>
    <div class="vo-busy" hidden><div class="progress"><div class="progress-bar"></div><span class="progress-label">0%</span></div><button type="button" class="btn btn-sm vo-cancel">Cancel</button></div>
    <div class="btn-row end"><button type="button" class="btn hum-save" disabled>Save to my sounds</button><button type="button" class="btn btn-primary vo-make" disabled>Make video</button></div>
  </div>`);

  const canvas = $('.vo-preview canvas', root); const pctx = canvas.getContext('2d');
  let hum = null; let notes = []; let tune = null; let chords = []; let key = ''; let mic = null; let micStart = 0; let alive = true; let raf = 0; let ac = null; let playing = null; let job = null;
  const name = store.me?.username ? `@${store.me.username}` : '';
  const title = () => $('.hum-title', root).value.trim() || 'My tune';
  const err = (m) => { const e = $('.vo-err', root); e.textContent = m || ''; e.hidden = !m; };
  const paint = (t = 0) => drawHum(pctx, canvas.width, canvas.height, { t, notes, beat, tune, title: title(), name, chords, key });
  const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  const setPlay = (on) => { $('.vo-play-ic', root).replaceChildren(el(on ? icons.pause : icons.play)); $('.vo-play-txt', root).textContent = on ? 'Stop' : 'Play your song'; };
  const stopPlay = () => { try { playing?.src.stop(); } catch { /* stopped */ } playing = null; setPlay(false); };
  const enable = (on) => { for (const s of ['.vo-make', '.hum-save', '.vo-play']) $(s, root).disabled = !on; };

  const rebuild = async ({ play = false } = {}) => {
    if (!hum) return;
    stopPlay();
    const raw = humToNotes(hum);
    if (raw.length < 2) {
      tune = null; notes = []; chords = []; enable(false); paint(0);
      err("We couldn't hear clear notes. Hum a little louder, one note at a time (like \"mmm\" or \"la\"), away from other sounds.");
      return;
    }
    err('');
    $('.hum-notes', root).textContent = 'Writing your song…';
    const song = await renderSong({ raw, hum, beat, inst, keepVoice: keepHum });
    tune = song.buffer; notes = song.notes; chords = song.chords; key = keyName(song.key);
    const uniq = [...new Set(song.chords.map((c) => c.name))];
    $('.hum-notes', root).textContent = `${raw.length} notes · key of ${key} · chords ${uniq.join(' ')} · ${beat.name}, ${beat.bpm} BPM`;
    enable(true);
    paint((60 / beat.bpm) * 4);
    if (play) $('.vo-play', root).click();
  };

  for (const b of $$('[data-b]', root)) b.addEventListener('click', () => { beat = BEATS.find((x) => x.id === b.dataset.b); for (const x of $$('[data-b]', root)) x.setAttribute('aria-checked', String(x === b)); rebuild({ play: true }); });
  for (const b of $$('[data-i]', root)) b.addEventListener('click', () => { inst = b.dataset.i; for (const x of $$('[data-i]', root)) x.setAttribute('aria-checked', String(x === b)); rebuild({ play: true }); });
  $('.hum-keep input', root).addEventListener('change', (e) => { keepHum = e.target.checked; rebuild(); });
  $('.hum-title', root).addEventListener('input', () => paint(0));

  $('.vo-mic', root).addEventListener('click', async () => {
    stopPlay();
    if (mic) {
      const m = mic; mic = null; root.classList.remove('recording');
      $('.vo-rec-state', root).textContent = 'Finding your notes…';
      try { hum = trimSilence(await decodeSound(await m.stop(), MAX_HUM)); } catch (e) { err(`That recording couldn't be read (${e.message}).`); return; }
      $('.vo-rec-state', root).textContent = `Hummed ${fmt(hum.duration)} · tap to hum again`;
      $('.vo-rec-time', root).textContent = 'Play the preview below';
      await rebuild({ play: true });
      return;
    }
    err('');
    try { mic = await recordMic(); } catch (e) { err(e.message); return; }
    micStart = performance.now(); root.classList.add('recording');
    $('.vo-rec-state', root).textContent = 'Listening… tap to stop';
    const tick = () => {
      if (!mic || !alive) return;
      const s = (performance.now() - micStart) / 1000;
      $('.vo-rec-time', root).textContent = `${fmt(s)} / 0:20`;
      $('.vo-meter i', root).style.width = `${Math.round(mic.level() * 100)}%`;
      if (s >= MAX_HUM) { $('.vo-mic', root).click(); return; }
      requestAnimationFrame(tick);
    };
    tick();
  });

  $('.vo-play', root).addEventListener('click', () => {
    if (!tune) return;
    if (playing) { stopPlay(); return; }
    ac ||= new (window.AudioContext || window.webkitAudioContext)();
    ac.resume();
    const src = ac.createBufferSource(); src.buffer = tune; src.connect(ac.destination);
    const t0 = ac.currentTime + 0.05; src.start(t0); playing = { src, t0 };
    src.onended = () => { if (playing?.src === src) stopPlay(); };
    setPlay(true);
    const loop = () => { if (!playing || !alive) return; paint(Math.max(0, ac.currentTime - playing.t0)); raf = requestAnimationFrame(loop); };
    loop();
  });

  const busy = $('.vo-busy', root); const bar = $('.progress-bar', busy); const label = $('.progress-label', busy);
  const progress = (p) => { bar.style.width = `${Math.round(p * 100)}%`; label.textContent = `${Math.round(p * 100)}%`; };
  $('.vo-cancel', root).addEventListener('click', () => { if (job) job.cancelled = true; });

  $('.vo-make', root).addEventListener('click', async () => {
    if (!tune) return;
    stopPlay();
    if (!canMakeVideo()) { err("This phone can't make the video here. Update iOS / Android, or use Safari or Chrome."); return; }
    busy.hidden = false; enable(false); err(''); job = { cancelled: false };
    const n = notes; const tt = title(); const ch = chords; const k = key;
    try {
      const r = await makeVideo({ W: 720, H: 1280, duration: tune.duration, sound: tune, fps: 24, job, onProgress: progress, bitrate: 600_000, // simple graphics: small file, quick upload
        draw: (ctx, t) => drawHum(ctx, 720, 1280, { t, notes: n, beat, tune, title: tt, name, chords: ch, key: k }) });
      if (!r) { if (!job.cancelled) err("This phone can't make the video here."); return; }
      setPendingUpload(new File([r.blob], `vemy-hum-${Date.now()}.mp4`, { type: 'video/mp4' }), { edited: true });
      navigate(`/upload${audienceQ}`);
    } catch (e) { err(`Couldn't make the video: ${e.message}`); } finally { busy.hidden = true; enable(!!tune); job = null; }
  });

  $('.hum-save', root).addEventListener('click', async () => {
    if (!tune) return;
    stopPlay();
    busy.hidden = false; enable(false); err('');
    try {
      const file = new File([toWav(tune)], `${title().replace(/[^\w -]+/g, '').slice(0, 40) || 'my-tune'}.wav`, { type: 'audio/wav' });
      const up = await uploadToCloudinary('sounds', store.uid, file, progress);
      await api.post('/api/sounds/upload', { publicId: up.public_id, duration: up.duration || tune.duration, title: title(), artist: store.me?.displayName || '', license: 'own', agree: true, moods: [] });
      toast('Saved to your sounds. Find it under Sounds when you add music to a video.', 'success');
    } catch (e) { err(`Couldn't save the sound: ${e.message}`); } finally { busy.hidden = true; enable(!!tune); }
  });

  paint(0);
  return { el: root, destroy() { alive = false; cancelAnimationFrame(raf); stopPlay(); mic?.cancel(); ac?.close().catch(() => {}); } };
}
