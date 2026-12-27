// Vemy video editor: a timeline of clips (videos and photos) with split, trim, speed, volume, reorder and
// transitions; filters, adjustments and effects; text and stickers that can be dragged, pinched or turned
// and shown for part of the video; added music, voiceover and sound effects.
// Everything runs on the device: the finished video is made by drawing each frame on a <canvas> and recording
// it (with the mixed sound) with MediaRecorder.
import { html, el, $, $$, toast, fmtTime } from '../ui.js';
import { icons } from '../icons.js';
import { pickRecorderType } from '../views/live.js';
import {
  FILTERS, ADJUST, EFFECTS, TEXT_COLORS, STICKERS, STICKER_GROUPS, WORD_STICKERS, FONTS, TEXT_ANIMS, TRANSITIONS, PIP_SHAPES, PIP_BORDERS,
  drawFrame, drawCover, srcSize, even, seek, loadVideo, overlay, pickMusic, releaseDrawing,
} from './studio.js';
import { releaseGL } from './colour.js';
import { SFX, sfxBuffer } from './sfx.js';
import { makeVideo, canMakeVideo, loadMediabunny, decodeFileAudio } from './make-video.js';
import { VOICES, applyVoice } from './voice-fx.js';

const MAX_SECONDS = 180;
const EDITOR_BUILD = 'editor 17'; // shown in the help text when making a video gets stuck (to know which version a phone runs)
const SPEEDS = [0.3, 0.5, 1, 1.5, 2, 3];
const RATIOS = [['orig', 'Original'], ['9:16', '9:16'], ['1:1', '1:1'], ['4:5', '4:5'], ['16:9', '16:9']];
const CANVAS_BG = [['blur', 'Blur'], ['#000000', 'Black'], ['#0F2060', 'Navy'], ['#FFFFFF', 'White'], ['#F07E26', 'Orange'], ['#FFC48A', 'Peach']];

/**
 * Picture-in-picture videos follow the main timeline: each plays (or is moved) to its own moment.
 * Used while previewing and while recording the finished video in real time.
 */
function syncPips(items, t, playing, silent) {
  for (const it of items) {
    if (it.kind !== 'pip') continue;
    if (!it.isVideo) { it.frame = it.el; continue; }
    const v = it.el;
    const a = it.start ?? 0; const b = it.end ?? Infinity;
    const want = Math.min((it.offset || 0) + Math.max(0, t - a), Math.max(0, (v.duration || 0) - 0.05));
    const on = t >= a && t <= b;
    v.muted = silent || !((it.volume ?? 1) > 0);
    try { v.volume = Math.min(1, it.volume ?? 1); } catch { /* iPhone: fixed volume */ }
    if (on && playing) {
      if (Math.abs(v.currentTime - want) > 0.3) v.currentTime = want;
      if (v.paused && want < (v.duration || 0) - 0.1) v.play().catch(() => {});
    } else {
      if (!v.paused) v.pause();
      if (on && Math.abs(v.currentTime - want) > 0.05 && !v.seeking) v.currentTime = want;
    }
    it.frame = v.readyState >= 2 ? v : null;
  }
}
let segSeq = 0;

// ---------------------------------------------------------------- timeline
/**
 * Clips (videos and photos) played back to back, with music, voiceover and sound effects.
 * The videos and the music play their own sound (never routed through Web Audio: on iPhone a video connected to
 * Web Audio stutters or stops). Voiceover and sound effects play through Web Audio. For the finished video the
 * whole sound is mixed in advance (mixAudio) and the videos play muted while the pictures are recorded.
 */
export class Timeline {
  constructor(ac) {
    this.ac = ac;
    this.segs = [];
    this.items = []; // voiceover and sound effects: { at, buffer, volume }
    this.live = [];
    this.music = null;
    this.musicEl = null;
    this.idx = 0;
    this.playing = false;
    this.advancing = false;
    this.mirror = false;
    this.W = 720; this.H = 1280;
    this.snap = document.createElement('canvas');
    this.snapFor = -1;
    this.mix = ac.createGain();
    this.speakers = ac.createGain();
    this.recDest = ac.createMediaStreamDestination();
    this.mix.connect(this.speakers).connect(ac.destination);
    this.orig = 1; // original sound of the clips (0..1)
    this.musicVol = 0.8;
    this.silent = false; // while the finished video is made: everything plays muted, the sound is pre-mixed
    this.onEnd = null;
  }

  makeVideo(v, start, end, file = null) {
    v.playsInline = true;
    v.setAttribute('playsinline', '');
    // iPhone pauses a muted video that is not on screen: keep the clips in the page, under the preview
    if (this.host && !v.isConnected) this.host.append(v);
    if (file) v._file = file;
    return { id: ++segSeq, type: 'video', el: v, start, end, srcDur: v.duration, speed: 1, volume: 1, zoom: 1, trans: null, thumb: '' };
  }
  applyVolume(s = this.current) {
    if (!s || s.type !== 'video') return;
    const vol = Math.max(0, (s.volume ?? 1) * this.orig);
    s.el.muted = this.silent || vol === 0;
    try { s.el.volume = Math.min(1, vol); } catch { /* iPhone: fixed volume */ }
  }
  setMusicVolume(v) { this.musicVol = v; if (this.musicEl) { this.musicEl.volume = Math.min(1, v); this.musicEl.muted = this.silent || v === 0; } }
  makePhoto(img, dur = 3) { return { id: ++segSeq, type: 'photo', el: img, start: 0, end: dur, srcDur: 10, speed: 1, volume: 0, zoom: 1, trans: null, pt: 0, thumb: '' }; }

  async setMusic(music) {
    this.musicEl?.pause();
    this.music = music;
    if (!music) { this.musicEl = null; return; }
    const a = new Audio();
    a.loop = true;
    a.volume = Math.min(1, this.musicVol);
    a.preload = 'auto';
    a.src = music.url;
    await new Promise((r) => { a.onloadedmetadata = r; a.onerror = r; setTimeout(r, 4000); });
    if (!music.duration && Number.isFinite(a.duration)) music.duration = a.duration;
    this.musicEl = a;
  }

  len(s) { return (s.end - s.start) / s.speed; }
  get duration() { return this.segs.reduce((n, s) => n + this.len(s), 0); }
  get current() { return this.segs[this.idx]; }
  startOf(i) { let t = 0; for (let k = 0; k < i; k++) t += this.len(this.segs[k]); return t; }
  pos(s) { return s.type === 'video' ? s.el.currentTime : s.pt; }

  time() {
    const c = this.current;
    if (!c) return 0;
    return this.startOf(this.idx) + Math.max(0, this.pos(c) - c.start) / c.speed;
  }

  locate(t) {
    let rest = t;
    for (let i = 0; i < this.segs.length; i++) {
      const s = this.segs[i]; const L = this.len(s);
      if (rest < L || i === this.segs.length - 1) return { i, local: s.start + Math.min(rest, L) * s.speed };
      rest -= L;
    }
    return { i: 0, local: 0 };
  }

  /** Remember the last picture of clip i (for the transition into clip i + 1). */
  capture(i) {
    const s = this.segs[i];
    const c = this.snap;
    if (c.width !== this.W || c.height !== this.H) { c.width = this.W; c.height = this.H; }
    const x = c.getContext('2d');
    x.fillStyle = '#0F2060'; x.fillRect(0, 0, this.W, this.H);
    drawCover(x, s.el, 0, 0, this.W, this.H, { mirror: this.mirror });
    this.snapFor = i;
  }

  async seekTo(t) {
    this.stopItems();
    const { i, local } = this.locate(Math.max(0, Math.min(t, this.duration - 0.04)));
    for (const s of this.segs) if (s.type === 'video') s.el.pause();
    this.idx = i;
    const s = this.current;
    // inside a transition: get the previous clip's last picture first
    if (i > 0 && s.trans && s.trans.type !== 'none' && (local - s.start) / s.speed < s.trans.dur) {
      const p = this.segs[i - 1];
      if (p.type === 'video') await seek(p.el, Math.max(p.start, p.end - 0.04));
      this.capture(i - 1);
    }
    if (s.type === 'video') await seek(s.el, local); else s.pt = local;
    if (this.musicEl && this.music) {
      const md = this.musicEl.duration || 0;
      const mt = (this.music.start || 0) + t;
      this.musicEl.currentTime = md ? mt % md : mt;
    }
  }

  startCurrent() {
    const s = this.current;
    if (s.type === 'video') {
      s.el.playbackRate = s.speed;
      this.applyVolume(s);
      // the phone refused (no tap yet): show the play button instead of a frozen "playing" screen
      s.el.play().catch((e) => { this.lastError = `${e?.name}: ${e?.message}`.slice(0, 120); if (e?.name === 'NotAllowedError' && this.playing && this.current === s) { this.pause(); this.onBlocked?.(); } });
    } else { s.t0 = performance.now(); s.pt0 = s.pt; }
  }

  /**
   * Phones (iPhone above all) only let a video with sound play, and the sound engine start, from a tap.
   * Call this synchronously inside a tap: it starts the sound engine and lets every clip and the music play later
   * (when the editor moves from clip to clip, or while the video is being created).
   */
  unlock() {
    if (this.closed) return; // the editor was closed by this same tap
    this.ac.resume().catch(() => { /* not allowed yet */ });
    const els = [...new Set(this.segs.filter((s) => s.type === 'video').map((s) => s.el))];
    if (this.musicEl) els.push(this.musicEl);
    for (const it of this.edit?.texts || []) if (it.kind === 'pip' && it.isVideo) els.push(it.el);
    for (const v of els) {
      if (v._unlocked) continue;
      const cur = (this.current?.el === v || v === this.musicEl) && this.playing;
      if (cur) continue; // already playing from this tap
      const was = v.muted;
      v.muted = true; // silent while it starts
      const back = () => { v.muted = was; };
      try {
        const pr = v.play();
        if (pr?.then) pr.then(() => { v._unlocked = true; const now = (this.current?.el === v || v === this.musicEl) && this.playing; if (!now) v.pause(); back(); if (now) this.applyVolume(); }).catch(back);
      } catch { back(); }
    }
  }

  async play(from = null) {
    if (this.closed) return;
    await this.ac.resume().catch(() => { /* closed or not allowed yet */ });
    if (from !== null) await this.seekTo(from);
    if (this.closed) return; // closed while it was getting ready
    this.playing = true;
    this.startCurrent();
    if (!this.silent) this.musicEl?.play().catch(() => {});
    this.scheduleItems(this.time());
  }

  pause() {
    this.playing = false;
    for (const s of this.segs) if (s.type === 'video') s.el.pause();
    for (const it of this.edit?.texts || []) if (it.kind === 'pip' && it.isVideo) it.el.pause();
    this.musicEl?.pause();
    this.stopItems();
  }

  scheduleItems(t) {
    this.stopItems();
    if (this.silent) return; // in the pre-mixed sound
    for (const it of this.items) {
      if (!it.buffer || it.at + it.buffer.duration <= t) continue;
      const src = this.ac.createBufferSource();
      src.buffer = it.buffer;
      const g = this.ac.createGain(); g.gain.value = it.volume ?? 1;
      src.connect(g).connect(this.mix);
      src.start(this.ac.currentTime + Math.max(0, it.at - t), Math.max(0, t - it.at));
      this.live.push(src);
    }
  }
  stopItems() { for (const s of this.live) { try { s.stop(); } catch { /* already stopped */ } } this.live = []; }

  /** Call every frame while playing: moves photo clips on, goes to the next clip and reports the end. */
  async tick() {
    if (!this.playing || this.advancing) return;
    const s = this.current;
    if (s.type === 'photo') s.pt = s.pt0 + (performance.now() - s.t0) / 1000;
    const done = s.type === 'video' ? (s.el.currentTime >= s.end - 0.03 || s.el.ended) : s.pt >= s.end;
    if (!done) return;
    if (this.idx + 1 < this.segs.length) {
      this.advancing = true;
      this.capture(this.idx);
      if (s.type === 'video') s.el.pause();
      this.idx++;
      const n = this.current;
      if (n.type === 'video') await seek(n.el, n.start); else n.pt = n.start;
      this.advancing = false;
      if (this.playing) this.startCurrent();
    } else {
      this.pause();
      this.onEnd?.();
    }
  }

  /** What to draw now: the picture, the time, and the transition (if inside one). */
  frameInfo() {
    const s = this.current;
    const t = this.time();
    const lt = Math.max(0, this.pos(s) - s.start) / s.speed;
    const trans = this.idx > 0 && s.trans && s.trans.type !== 'none' && lt < s.trans.dur && this.snapFor === this.idx - 1
      ? { type: s.trans.type, p: lt / s.trans.dur, snap: this.snap } : null;
    return { src: s.el, t, trans, kb: (s.type === 'photo' ? 1 + 0.08 * Math.min(1, lt / Math.max(0.1, this.len(s))) : 1) * (s.zoom || 1) };
  }

  dispose() {
    this.closed = true;
    this.pause();
    for (const v of new Set(this.segs.filter((s) => s.type === 'video').map((s) => s.el))) { v.removeAttribute('src'); v.load(); }
    if (this.musicEl) { this.musicEl.removeAttribute('src'); this.musicEl.load(); }
    for (const it of this.edit?.texts || []) if (it.kind === 'pip' && it.isVideo) { it.el.pause(); it.el.removeAttribute('src'); it.el.load(); }
  }
}

function thumbOf(s) {
  const c = document.createElement('canvas'); c.width = 54; c.height = 96;
  const x = c.getContext('2d'); x.fillStyle = '#0F2060'; x.fillRect(0, 0, 54, 96);
  drawCover(x, s.el, 0, 0, 54, 96);
  try { return c.toDataURL('image/jpeg', 0.7); } catch { return ''; }
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("This picture can't be opened."));
    img.src = url;
  });
}

// ---------------------------------------------------------------- editor (laid out like KwaiCut / CapCut)
// Preview on top; under it a timeline that scrolls under a fixed centre line (scrolling = moving through the
// video), with the clips as a film strip and text, stickers and sounds as bars that can be dragged and stretched;
// a toolbar at the bottom that changes with what is selected, and sheets for filters, text style and so on.
// (positions are set through element.style: the page's security policy blocks style="" attributes)
const place = (node, css) => { Object.assign(node.style, css); return node; };
const TOOL = (id, icon, label) => html`<button type="button" class="ke-tool" data-tool="${id}">${icon}<span>${label}</span></button>`;
const BACK = html`<button type="button" class="ke-tool ke-back" data-tool="back" aria-label="Back">${icons.back || '‹'}<span>Back</span></button>`;

/**
 * clips: [{ url, file? }] played back to back. Resolves { file, duration, width, height, soundId, soundTitle, edited, sources } or null.
 */
export function openEditor({ clips, music = null, mode = 'video', ratio = 'orig', transition = null }) {
  // mode 'photos': the same editor for a photo post; each photo is one clip, and "Next" gives back the edited
  // pictures (filters, text, stickers, PiP ... as they look on that photo) instead of a video.
  const photoMode = mode === 'photos';
  return new Promise((resolve) => {
    const ov = overlay('studio-edit', photoMode ? 'Edit photos' : 'Edit video');
    ov.root.append(el(html`<div class="ke">
      <header class="st-head"><button class="btn st-back">${icons.close} Cancel</button><h2>${photoMode ? 'Edit photos' : 'Edit'}</h2><button class="btn btn-primary st-done">${photoMode ? 'Done' : 'Next'}</button></header>
      <div class="ke-stage st-stage">
        <div class="ke-media" aria-hidden="true"></div>
        <canvas class="st-canvas" aria-label="Preview. Drag text and stickers to move them, pinch or use the corner handle to resize and turn them, tap text again to change it."></canvas>
        <div class="st-loading"><div class="spinner" aria-label="Loading"></div></div>
      </div>
      <div class="ke-bar">
        <span class="st-time">00:00 / 00:00</span>
        <button type="button" class="icon-btn st-play" aria-label="Play">${icons.play}</button>
        <span class="ke-zoom"><button type="button" class="icon-btn ke-zout" aria-label="Zoom out">−</button><button type="button" class="icon-btn ke-zin" aria-label="Zoom in">+</button></span>
      </div>
      <div class="ke-tl">
        <div class="ke-scroll" aria-label="Timeline: scroll to move through the video">
          <div class="ke-inner"><div class="ke-content">
            <div class="ke-ruler"></div>
            <div class="ke-track ke-clips"></div>
            <div class="ke-track ke-over"></div>
            <div class="ke-track ke-audio"></div>
          </div></div>
        </div>
        <div class="ke-head" aria-hidden="true"></div>
      </div>
      <div class="ke-tools" role="toolbar" aria-label="Tools"></div>
      <input type="file" class="sr-only pip-file" accept="video/*,image/*" aria-label="Choose a video or photo for picture in picture">
      <section class="ke-sheet" hidden>
        <header class="ke-sheet-h"><strong class="ke-sheet-t"></strong><button type="button" class="icon-btn ke-ok" aria-label="Done">✓</button></header>
        <div class="ke-sheet-b">
          <div class="ke-p" data-p="filters">
            <label class="field st-strength"><span>Strength <small class="muted f-k-l">100%</small></span><input type="range" class="f-k" min="0" max="100" value="100" aria-label="Filter strength"></label>
            <div class="st-thumbs f-list"></div></div>
          <div class="ke-p" data-p="adjust"><div class="st-adjust">${ADJUST.map((a) => html`<label class="field st-adj"><span>${a.name} <small class="muted adj-v" data-for="${a.id}">0</small></span><input type="range" min="${['blur', 'vignette', 'grain'].includes(a.id) ? 0 : -100}" max="100" step="1" value="0" data-adj="${a.id}"></label>`)}</div>
            <button type="button" class="btn btn-sm adj-reset">Reset</button></div>
          <div class="ke-p" data-p="effects"><div class="st-thumbs e-list"></div></div>
          <div class="ke-p" data-p="text">
            <textarea class="t-text" rows="2" maxlength="120" placeholder="Type your text" aria-label="Text"></textarea>
            <span class="field-label">Colour</span>
            <div class="t-colors" role="radiogroup" aria-label="Text colour">${TEXT_COLORS.map((c) => html`<button type="button" class="t-color" role="radio" data-color="${c}" aria-label="Colour ${c}"></button>`)}
              <label class="t-custom" title="Any colour"><input type="color" class="t-pick" value="#FFC48A" aria-label="Any colour"><span aria-hidden="true">+</span></label></div>
            <span class="field-label">Style</span>
            <div class="chips t-styles" role="radiogroup" aria-label="Text style">${[['outline', 'Outline'], ['box', 'Background'], ['neon', 'Neon'], ['plain', 'Shadow']].map(([id, n]) => html`<button type="button" class="chip" role="radio" data-style="${id}">${n}</button>`)}</div>
            <span class="field-label">Font</span>
            <div class="chips t-fonts" role="radiogroup" aria-label="Font">${FONTS.map((f) => html`<button type="button" class="chip" role="radio" data-font="${f.id}">${f.name}</button>`)}</div>
          </div>
          <div class="ke-p" data-p="anim"><div class="chips t-anims" role="radiogroup" aria-label="Animation">${TEXT_ANIMS.map((a) => html`<button type="button" class="chip" role="radio" data-anim="${a.id}">${a.name}</button>`)}</div></div>
          <div class="ke-p" data-p="stickers">
            <div class="chips s-tabs" role="tablist" aria-label="Sticker groups">${STICKER_GROUPS.map((g, i) => html`<button type="button" class="chip" role="tab" data-sg="${g.id}" aria-selected="${i === 0}">${g.name}</button>`)}<button type="button" class="chip" role="tab" data-sg="words" aria-selected="false">Words</button></div>
            ${STICKER_GROUPS.map((g, i) => html`<div class="s-grid" role="list" data-sgp="${g.id}" ${i ? 'hidden' : ''}>${g.items.map((e) => html`<button type="button" class="s-pick" data-sticker="${e}" aria-label="Add sticker ${e}">${e}</button>`)}</div>`)}
            <div class="s-words" data-sgp="words" hidden>${WORD_STICKERS.map((w, i) => html`<button type="button" class="s-word sw-${w.style}" data-word="${i}">${w.text}</button>`)}</div></div>
          <div class="ke-p" data-p="pip">
            <span class="field-label">Shape</span>
            <div class="chips pip-shapes" role="radiogroup" aria-label="Shape">${PIP_SHAPES.map((x) => html`<button type="button" class="chip" role="radio" data-pshape="${x.id}">${x.name}</button>`)}</div>
            <span class="field-label">Border</span>
            <div class="chips pip-borders" role="radiogroup" aria-label="Border">${PIP_BORDERS.map((x) => html`<button type="button" class="chip" role="radio" data-pborder="${x.id}">${x.name}</button>`)}</div>
            <label class="field"><span>See-through <small class="muted pip-op-l">0%</small></span><input type="range" class="pip-op" min="0" max="80" value="0"></label>
            <label class="field pip-vol-f"><span>Sound <small class="muted pip-vol-l">100%</small></span><input type="range" class="pip-vol" min="0" max="150" value="100"></label>
            <button type="button" class="btn btn-sm pip-full">Fill the whole screen</button>
          </div>
          <div class="ke-p" data-p="canvas">
            <span class="field-label">Size</span>
            <div class="chips cv-ratio" role="radiogroup" aria-label="Video size">${RATIOS.map(([id, n]) => html`<button type="button" class="chip" role="radio" data-ratio="${id}">${n}</button>`)}</div>
            <span class="field-label">Picture</span>
            <div class="chips cv-fit" role="radiogroup" aria-label="Picture"><button type="button" class="chip" role="radio" data-fit="fill">Fill (crop)</button><button type="button" class="chip" role="radio" data-fit="fit">Fit (whole picture)</button></div>
            <span class="field-label cv-bg-l">Background</span>
            <div class="chips cv-bg" role="radiogroup" aria-label="Background">${CANVAS_BG.map(([id, n]) => html`<button type="button" class="chip" role="radio" data-bg="${id}">${n}</button>`)}</div>
          </div>
          <div class="ke-p" data-p="fade">
            <label class="field"><span>Fade in <small class="muted fd-in-l">Off</small></span><input type="range" class="fd-in" min="0" max="3" step="0.25" value="0"></label>
            <label class="field"><span>Fade out <small class="muted fd-out-l">Off</small></span><input type="range" class="fd-out" min="0" max="3" step="0.25" value="0"></label>
            <p class="muted small">The picture and the sound fade from and to dark at the start and the end.</p>
          </div>
          <div class="ke-p" data-p="zoom"><label class="field"><span>Zoom <small class="muted zm-l">100%</small></span><input type="range" class="zm" min="100" max="250" step="5" value="100"></label></div>
          <div class="ke-p" data-p="voicefx"><p class="muted small">Change how this voiceover sounds.</p><div class="vfx-grid">${VOICES.map((x) => html`<button type="button" class="vfx" data-vfx="${x.id}" aria-pressed="false"><span aria-hidden="true">${x.emoji}</span>${x.name}</button>`)}</div></div>
          <div class="ke-p" data-p="audio">
            <div class="m-current"></div>
            <div class="btn-row"><button type="button" class="btn btn-primary m-pick">${icons.music} Choose music</button><button type="button" class="btn m-remove" hidden>Remove</button></div>
            <button type="button" class="btn au-rec">${icons.mic} <span>Record voiceover</span></button>
            <p class="muted small">The video plays from the centre line while you speak. Tap again to stop. Headphones keep the video's sound out of your voice.</p>
            <span class="field-label">Sound effects <small class="muted">added at the centre line · Vemy originals, free to use</small></span>
            <div class="chips sfx-list">${SFX.map((x) => html`<button type="button" class="chip" data-sfx="${x.id}">${x.name}</button>`)}</div>
          </div>
          <div class="ke-p" data-p="levels">
            <label class="field"><span>Original sound <small class="muted v-orig-l">100%</small></span><input type="range" class="v-orig" min="0" max="100" value="100"></label>
            <label class="field m-vol-f"><span>Music <small class="muted v-music-l">80%</small></span><input type="range" class="v-music" min="0" max="100" value="80"></label>
            <label class="field m-start-f"><span>Music starts from <small class="muted m-start-l">00:00</small></span><input type="range" class="m-start" min="0" max="60" step="0.5" value="0"></label>
          </div>
          <div class="ke-p" data-p="speed"><div class="chips sp-list" role="radiogroup" aria-label="Speed">${SPEEDS.map((n) => html`<button type="button" class="chip" role="radio" data-speed="${n}">${n}x</button>`)}</div></div>
          <div class="ke-p" data-p="volume"><label class="field"><span>Volume <small class="muted vol-l">100%</small></span><input type="range" class="vol" min="0" max="150" value="100"></label></div>
          <div class="ke-p" data-p="photo"><label class="field"><span>Show photo for <small class="muted ph-d-l">3s</small></span><input type="range" class="ph-d" min="1" max="10" step="0.5" value="3"></label></div>
          <div class="ke-p" data-p="trans">
            <div class="chips cl-tr-list" role="radiogroup" aria-label="Transition">${TRANSITIONS.map((x) => html`<button type="button" class="chip" role="radio" data-tr="${x.id}">${x.name}</button>`)}</div>
            <label class="field"><span>Length <small class="muted cl-trd-l">0.5s</small></span><input type="range" class="cl-trd" min="0.2" max="1.5" step="0.1" value="0.5"></label>
            <button type="button" class="btn btn-sm cl-tr-all">Use for all clips</button>
          </div>
        </div>
      </section>
      <div class="st-export" hidden><div class="st-export-box"><h2>Creating your video...</h2><div class="progress"><div class="progress-bar"></div><span class="progress-label">0%</span></div>
        <p class="muted small">Keep this screen open. It takes about as long as the video.</p>
        <button type="button" class="btn btn-primary st-export-go" hidden>Tap to continue</button><button class="btn st-export-cancel">Cancel</button>
        <pre class="st-diag" hidden></pre></div></div>
    </div>`));
    const r = ov.root;
    const canvas = $('.st-canvas', r);
    const ctx = canvas.getContext('2d');
    const ac = new AudioContext();
    const tl = new Timeline(ac);
    tl.host = $('.ke-media', r);
    const edit = { filter: 'none', effect: 'none', texts: [], mirror: false, adjust: {}, strength: 1, ratio, fit: false, bg: 'blur', fadeIn: 0, fadeOut: 0 };
    tl.edit = edit;
    let sel = null; // { type: 'clip', i } | { type: 'item', it } | { type: 'audio', it } | { type: 'music' }
    let boxes = [];
    let raf = 0;
    let W = 720; // size of the finished video
    let H = 1280;
    let PW = 720; // size of the preview (smaller: much less work for the phone)
    let PH = 1280;
    // Draw the preview only when something changes: playing, a finger on the screen, a new position.
    let lastPoke = 0;
    let lastSig = '';
    let animT0 = performance.now(); // paused preview: animations of text and stickers loop from here
    const poke = () => { lastPoke = performance.now(); };
    let closed = false;
    let exporting = null;
    let touched = false;
    let cur = music ? { ...music } : null;
    let itemSeq = 0;
    let pps = 56; // timeline pixels per second
    const sources = clips.map((c) => c.file).filter(Boolean);
    const selectedItem = () => (sel?.type === 'item' ? sel.it : null);

    // ---- preview
    const stage = $('.ke-stage', r);
    function fit() {
      const b = stage.getBoundingClientRect();
      const sc = Math.min((b.width - 16) / W, (b.height - 12) / H);
      if (!(sc > 0)) return;
      canvas.style.width = `${Math.floor(W * sc)}px`; canvas.style.height = `${Math.floor(H * sc)}px`;
      // the playing clips sit exactly behind the preview (on screen for the phone, but covered)
      requestAnimationFrame(() => {
        const c = canvas.getBoundingClientRect(); const s0 = stage.getBoundingClientRect();
        Object.assign(tl.host.style, { inset: 'auto', left: `${c.left - s0.left}px`, top: `${c.top - s0.top}px`, width: `${c.width}px`, height: `${c.height}px` });
      });
    }
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => { fit(); layoutTimeline(); poke(); }) : null;
    for (const ev of ['pointerdown', 'pointermove', 'input', 'click', 'wheel', 'keydown', 'change']) r.addEventListener(ev, poke, { capture: true, passive: true });
    ro?.observe(stage);
    function resize() {
      const [sw, sh] = srcSize(tl.segs[0].el);
      const scale = Math.min(1, 1280 / Math.max(sw, sh));
      W = even(sw * scale); H = even(sh * scale);
      const RS = { '9:16': [720, 1280], '1:1': [1080, 1080], '4:5': [1024, 1280], '16:9': [1280, 720] };
      if (RS[edit.ratio]) [W, H] = RS[edit.ratio];
      const ps = Math.min(1, 720 / Math.max(W, H));
      PW = even(W * ps); PH = even(H * ps);
      canvas.width = PW; canvas.height = PH;
      tl.W = PW; tl.H = PH;
      fit();
    }
    const k = () => PW / (canvas.getBoundingClientRect().width || PW); // canvas pixels per screen pixel
    function selGeom() {
      const it = selectedItem();
      const b = it && boxes.find((x) => x.id === it.id);
      if (!b) return null;
      const pad = 10 * k(); const hw = b.pw / 2 + pad; const hh = b.ph / 2 + pad;
      const c = Math.cos(b.rot); const s = Math.sin(b.rot);
      const pt = (x, y) => [b.cx + x * c - y * s, b.cy + x * s + y * c];
      return { b, hw, hh, handle: pt(hw, hh), del: pt(-hw, -hh) };
    }
    function drawSelection() {
      const g = selGeom();
      if (!g) return;
      const kk = k();
      ctx.save();
      ctx.translate(g.b.cx, g.b.cy); ctx.rotate(g.b.rot);
      ctx.strokeStyle = 'rgba(240,126,38,.95)'; ctx.setLineDash([8 * kk, 6 * kk]); ctx.lineWidth = 2 * kk;
      ctx.strokeRect(-g.hw, -g.hh, g.hw * 2, g.hh * 2);
      ctx.restore();
      const dot = ([x, y], fill, glyph, ink) => {
        ctx.save(); ctx.fillStyle = fill; ctx.beginPath(); ctx.arc(x, y, 13 * kk, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = ink; ctx.font = `800 ${15 * kk}px system-ui, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(glyph, x, y + kk); ctx.restore();
      };
      dot(g.handle, '#F07E26', '⤡', '#0F2060');
      dot(g.del, '#0F2060', '×', '#FFC48A');
    }
    function frame() {
      raf = requestAnimationFrame(frame);
      if (exporting || !tl.segs.length) return;
      tl.tick();
      const f = tl.frameInfo();
      const sig = `${f.t.toFixed(3)}|${tl.idx}|${edit.texts.some((x) => x.kind === 'pip' && x.isVideo && x.el.seeking) ? 's' : ''}`;
      // paused: animated text and stickers on screen still move (their animation loops), so you can see it while editing
      const animOn = !tl.playing && edit.texts.some((x) => x.anim && x.anim !== 'none' && (x.start == null || f.t >= x.start) && (x.end == null || f.t <= x.end));
      if (!tl.playing && !animOn && sig === lastSig && performance.now() - lastPoke > 700) return; // nothing new to show
      lastSig = sig;
      syncPips(edit.texts, f.t, tl.playing, tl.silent);
      const animLt = animOn ? ((performance.now() - animT0) / 1000) % 2.4 : null;
      boxes = drawFrame(ctx, PW, PH, f.src, f.t, { ...edit, trans: f.trans, kb: f.kb, duration: tl.duration, animLt });
      drawSelection();
      $('.st-time', r).textContent = `${fmtTime(f.t)} / ${fmtTime(tl.duration)}`;
      if (!userScroll && !dragging) follow(f.t);
    }
    const setPlayIcon = () => {
      const b = $('.st-play', r);
      b.replaceChildren(el(tl.playing ? icons.pause : icons.play));
      b.setAttribute('aria-label', tl.playing ? 'Pause' : 'Play');
    };
    const pauseAll = () => { tl.pause(); setPlayIcon(); };
    tl.onBlocked = () => { if (!exporting) setPlayIcon(); };
    tl.onEnd = async () => { if (voice) { await stopVoice(); return; } await tl.play(0); setPlayIcon(); }; // loop the preview
    // the first tap anywhere in the editor lets the clips play with sound (phones)
    r.addEventListener('pointerdown', () => tl.unlock(), { capture: true, passive: true });
    $('.st-play', r).addEventListener('click', async () => {
      tl.unlock();
      if (tl.playing) tl.pause(); else { if (tl.time() >= tl.duration - 0.1) await tl.seekTo(0); await tl.play(); }
      setPlayIcon();
    });

    // ---- timeline: scrolling under the centre line moves through the video
    const scroller = $('.ke-scroll', r);
    const inner = $('.ke-inner', r);
    const content = $('.ke-content', r);
    let userScroll = false;
    let dragging = false;
    let lastLeft = -1;
    let seeking = false;
    let wantSeek = null;
    function layoutTimeline() {
      const pad = Math.round(scroller.clientWidth / 2);
      inner.style.padding = `0 ${pad}px`;
    }
    function follow(t) {
      const x = Math.round(t * pps);
      if (Math.abs(scroller.scrollLeft - x) < 1) return;
      lastLeft = x;
      scroller.scrollLeft = x;
    }
    async function seekLatest() {
      if (seeking) return;
      seeking = true;
      while (wantSeek !== null) { const t = wantSeek; wantSeek = null; await tl.seekTo(t); }
      seeking = false;
    }
    let scrollIdle = 0;
    scroller.addEventListener('scroll', () => {
      if (Math.abs(scroller.scrollLeft - lastLeft) < 2) return; // moved by the app, not the finger
      userScroll = true;
      if (tl.playing) pauseAll();
      wantSeek = Math.max(0, Math.min(tl.duration, scroller.scrollLeft / pps));
      seekLatest();
      clearTimeout(scrollIdle);
      scrollIdle = setTimeout(() => { userScroll = false; lastLeft = scroller.scrollLeft; }, 180);
    }, { passive: true });
    const zoom = (f) => {
      const t = tl.time();
      pps = Math.max(16, Math.min(220, pps * f));
      drawTimeline();
      follow(t);
    };
    $('.ke-zin', r).addEventListener('click', () => zoom(1.5));
    $('.ke-zout', r).addEventListener('click', () => zoom(1 / 1.5));

    /** Drag inside the timeline (handles, bars). onMove gets the change in seconds. A tap (no move) calls onTap. */
    function dragger(node, { onStart, onMove, onEnd, onTap }) {
      node.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
        const x0 = e.clientX; let moved = false;
        const st = onStart?.();
        const pid = e.pointerId;
        const move = (ev) => {
          if (ev.pointerId !== pid) return;
          const dx = ev.clientX - x0;
          if (!moved && Math.abs(dx) < 6) return;
          if (!moved && node.classList.contains('ke-bar-item') && !node.classList.contains('on')) return;
          if (!moved) { moved = true; dragging = true; if (tl.playing) pauseAll(); }
          ev.preventDefault();
          onMove?.(dx / pps, st);
        };
        // listen on the window: the bar is redrawn while it is dragged
        const up = (ev) => {
          if (ev.pointerId !== pid) return;
          window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up);
          dragging = false;
          if (moved) onEnd?.(st); else if (ev.type === 'pointerup') onTap?.(); // a scroll of the timeline is not a tap
        };
        window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up);
      });
    }
    const dur = () => tl.duration || 0.1;
    const spanOf = (it) => [it.start ?? 0, Math.min(it.end ?? dur(), dur())];
    function lanes(list, span) {
      const ends = [];
      return list.map((it) => {
        const [a, b] = span(it);
        let lane = ends.findIndex((e) => e <= a + 0.01);
        if (lane < 0) { lane = ends.length; ends.push(b); } else ends[lane] = b;
        return [it, lane];
      });
    }
    function drawTimeline() {
      if (!tl.segs.length) return;
      const D = dur();
      content.style.width = `${Math.ceil(D * pps)}px`;
      // ruler
      const step = pps >= 80 ? 1 : pps >= 36 ? 2 : 5;
      const ticks = [];
      for (let s = 0; s <= D + 0.001; s += step) ticks.push(place(el(html`<span class="ke-tick">${fmtTime(s)}</span>`), { left: `${Math.round(s * pps)}px` }));
      $('.ke-ruler', r).replaceChildren(...ticks);
      // clips
      const track = $('.ke-clips', r);
      const nodes = [];
      tl.segs.forEach((s, i) => {
        const x = tl.startOf(i) * pps; const w = Math.max(4, tl.len(s) * pps);
        const on = sel?.type === 'clip' && sel.i === i;
        const c = place(el(html`<div class="ke-clip ${on ? 'on' : ''}" data-i="${i}" role="button" tabindex="0" aria-label="Clip ${i + 1}, ${tl.len(s).toFixed(1)} seconds"><span class="ke-d">${s.type === 'photo' ? '▣ ' : ''}${s.speed !== 1 ? `${s.speed}x · ` : ''}${tl.len(s).toFixed(1)}s</span></div>`),
          { left: `${x}px`, width: `${w}px`, backgroundImage: s.thumb ? `url(${s.thumb})` : '' });
        dragger(c, { onTap: () => select({ type: 'clip', i }) });
        if (on) {
          for (const side of ['l', 'r']) {
            const hd = el(html`<span class="ke-h ${side}" aria-label="${side === 'l' ? 'Trim start' : 'Trim end'}"></span>`);
            dragger(hd, {
              onStart: () => ({ start: s.start, end: s.end }),
              onMove: (d, st) => {
                if (s.type === 'photo') s.end = Math.max(0.5, Math.min(10, st.end + (side === 'r' ? d : -d)));
                else if (side === 'l') s.start = Math.max(0, Math.min(s.end - 0.3 * s.speed, st.start + d * s.speed));
                else s.end = Math.min(s.srcDur, Math.max(s.start + 0.3 * s.speed, st.end + d * s.speed));
                touched = true;
                drawTimeline();
                if (s.type === 'video') { tl.idx = i; seek(s.el, side === 'l' ? s.start : Math.max(s.start, s.end - 0.05)); }
              },
              onEnd: async () => { renderAll(); await tl.seekTo(tl.startOf(i) + (side === 'l' ? 0 : tl.len(s) - 0.05)); },
            });
            c.append(hd);
          }
        }
        nodes.push(c);
        if (i > 0) {
          const t = s.trans?.type && s.trans.type !== 'none' ? TRANSITIONS.find((x) => x.id === s.trans.type).name : '';
          const tb = place(el(html`<button type="button" class="ke-tr cl-tr ${t ? 'on' : ''}" aria-label="Transition between clip ${i} and ${i + 1}${t ? `: ${t}` : ''}">${t ? '⧉' : '+'}</button>`), { left: `${x - 13}px` });
          tb.addEventListener('click', (e) => { e.stopPropagation(); openTrans(i); });
          nodes.push(tb);
        }
      });
      const add = place(el(html`<label class="ke-add" title="Add videos or photos"><input type="file" accept="${photoMode ? 'image/*' : 'video/*,image/*'}" multiple class="sr-only">${icons.plus}</label>`), { left: `${D * pps + 10}px` });
      $('input', add).addEventListener('change', (e) => { const files = [...e.target.files]; e.target.value = ''; addFiles(files); });
      nodes.push(add);
      track.replaceChildren(...nodes);
      // text and stickers
      const over = $('.ke-over', r);
      const items = lanes([...edit.texts].sort((a, b) => spanOf(a)[0] - spanOf(b)[0]), spanOf);
      const oNodes = items.map(([it, lane]) => bar(it, lane, spanOf(it), it.kind === 'sticker' ? it.text : it.kind === 'pip' ? `▣  PiP ${it.isVideo ? 'video' : 'photo'}` : `T  ${it.text || '…'}`, 'item'));
      if (!oNodes.length) {
        const b = el(html`<button type="button" class="ke-hint">+ Add text</button>`);
        b.addEventListener('click', (e) => { e.stopPropagation(); addText(); });
        oNodes.push(b);
      }
      over.style.height = `${Math.max(1, ...items.map(([, l]) => l + 1)) * 28 + 4}px`;
      over.replaceChildren(...oNodes);
      // sounds
      const au = $('.ke-audio', r);
      const aNodes = [];
      let laneBase = 0;
      if (cur) { aNodes.push(bar({ id: 'music' }, 0, [0, D], `♪  ${cur.title}`, 'music')); laneBase = 1; }
      const span = (it) => [it.at, it.at + Math.max(0.4, it.buffer.duration)];
      for (const [it, lane] of lanes([...tl.items].sort((a, b) => a.at - b.at), span)) aNodes.push(bar(it, lane + laneBase, span(it), `${it.kind === 'voice' ? '🎙' : '✨'} ${it.name}`, 'audio'));
      if (!aNodes.length) {
        const b = el(html`<button type="button" class="ke-hint">+ Add music or sound</button>`);
        b.addEventListener('click', (e) => { e.stopPropagation(); openSheet('audio'); });
        aNodes.push(b);
      }
      const used = Math.max(1, laneBase + Math.max(0, ...lanes([...tl.items].sort((a, b) => a.at - b.at), span).map(([, l]) => l + 1)));
      au.style.height = `${used * 28 + 4}px`;
      au.replaceChildren(...aNodes);
    }
    /** A bar on the text/sticker track or the sound track: tap to select, drag to move, stretch the ends. */
    function bar(it, lane, [a, b], label, kind) {
      const on = (kind === 'item' && sel?.type === 'item' && sel.it === it) || (kind === 'audio' && sel?.type === 'audio' && sel.it === it) || (kind === 'music' && sel?.type === 'music');
      const node = place(el(html`<div class="ke-bar-item k-${kind} ${it.kind === 'sticker' ? 'k-sticker' : ''} ${it.kind === 'pip' ? 'k-pip' : ''} ${on ? 'on' : ''}" role="button" tabindex="0" data-kind="${kind === 'item' ? (it.kind === 'sticker' || it.kind === 'pip' ? it.kind : 'text') : kind}"><span>${label}</span></div>`),
        { left: `${a * pps}px`, width: `${Math.max(18, (b - a) * pps)}px`, top: `${lane * 28 + 2}px` });
      const pick = () => select(kind === 'item' ? { type: 'item', it } : kind === 'audio' ? { type: 'audio', it } : { type: 'music' });
      if (kind === 'music') { dragger(node, { onTap: pick }); return node; }
      dragger(node, {
        onStart: () => (kind === 'item' ? spanOf(it) : [it.at]),
        onMove: (d, st) => {
          if (!on) return; // select it first, then drag it (otherwise the finger scrolls the timeline)
          if (kind === 'item') { const len = st[1] - st[0]; const s0 = Math.max(0, Math.min(dur() - len, st[0] + d)); it.start = s0; it.end = s0 + len; } else it.at = Math.max(0, Math.min(dur() - 0.1, st[0] + d));
          drawTimeline();
        },
        onEnd: () => { normalise(it); renderAll(); if (tl.playing) tl.scheduleItems(tl.time()); },
        onTap: pick,
      });
      if (on && kind === 'item') {
        for (const side of ['l', 'r']) {
          const hd = el(html`<span class="ke-h ${side}" aria-label="${side === 'l' ? 'Show from' : 'Show until'}"></span>`);
          dragger(hd, {
            onStart: () => spanOf(it),
            onMove: (d, st) => {
              if (side === 'l') { it.start = Math.max(0, Math.min(st[1] - 0.3, st[0] + d)); it.end = st[1]; } else { it.start = st[0]; it.end = Math.min(dur(), Math.max(st[0] + 0.3, st[1] + d)); }
              drawTimeline();
              wantSeek = side === 'l' ? it.start : Math.max(0, it.end - 0.05); seekLatest();
            },
            onEnd: () => { normalise(it); renderAll(); },
          });
          node.append(hd);
        }
      }
      return node;
    }
    const normalise = (it) => {
      if (it.start != null && it.start <= 0.05 && it.end != null && it.end >= dur() - 0.05) { it.start = null; it.end = null; }
    };
    content.addEventListener('pointerup', (e) => { if (e.target === content || e.target.classList.contains('ke-track')) select(null); });

    // ---- selection and toolbar
    function select(s) {
      sel = s;
      if (s?.type === 'clip') pauseAll();
      renderAll();
    }
    function renderAll() { drawTimeline(); renderTools(); }
    function renderTools() {
      const bar0 = $('.ke-tools', r);
      let tools;
      if (!sel) {
        tools = [TOOL('edit', icons.scissors, 'Edit'), TOOL('audio', icons.music, 'Audio'), TOOL('text', icons.text, 'Text'), TOOL('stickers', icons.smile, 'Stickers'),
          TOOL('pip', icons.pip, 'PiP'), TOOL('effects', icons.wand, 'Effects'), TOOL('filters', icons.palette, 'Filters'), TOOL('adjust', icons.sliders, 'Adjust'),
          TOOL('canvas', icons.canvas, 'Canvas'), TOOL('fade', icons.fade, 'Fade'), TOOL('voiceover', icons.mic, 'Voiceover'), TOOL('flip', icons.flip, 'Flip')];
      } else if (sel.type === 'clip') {
        const s = tl.segs[sel.i];
        tools = [BACK, TOOL('split', icons.scissors, 'Split'), s?.type === 'photo' ? TOOL('photo', icons.clock, 'Duration') : TOOL('speed', icons.speed, 'Speed'),
          ...(s?.type === 'video' ? [TOOL('volume', icons.volume, 'Volume'), TOOL('freeze', icons.freeze, 'Freeze')] : []), TOOL('zoom', icons.zoom, 'Zoom'), TOOL('dup', icons.plusSmall, 'Duplicate'), TOOL('left', '◀', 'Move'), TOOL('right', '▶', 'Move'), TOOL('del', icons.trash, 'Delete')];
      } else if (sel.type === 'item') {
        tools = sel.it.kind === 'pip'
          ? [BACK, TOOL('pipstyle', icons.shape, 'Style'), TOOL('anim', icons.wand, 'Animation'), TOOL('pipfront', icons.layers, 'To front'), TOOL('idel', icons.trash, 'Delete')]
          : sel.it.kind === 'sticker'
          ? [BACK, TOOL('anim', icons.wand, 'Animation'), TOOL('idup', icons.plusSmall, 'Duplicate'), TOOL('idel', icons.trash, 'Delete')]
          : [BACK, TOOL('tedit', icons.edit, 'Edit'), TOOL('tstyle', icons.palette, 'Style'), TOOL('anim', icons.wand, 'Animation'), TOOL('idup', icons.plusSmall, 'Duplicate'), TOOL('idel', icons.trash, 'Delete')];
      } else if (sel.type === 'audio') {
        tools = [BACK, ...(sel.it.kind === 'voice' ? [TOOL('vfx', icons.voicefx, 'Voice effect')] : []), TOOL('avol', icons.volume, 'Volume'), TOOL('adel', icons.trash, 'Delete')];
      } else {
        tools = [BACK, TOOL('mreplace', icons.music, 'Replace'), TOOL('levels', icons.volume, 'Volume'), TOOL('mremove', icons.trash, 'Remove')];
      }
      let nodes = tools.map((t) => el(t));
      if (photoMode) {
        const NOT = ['audio', 'fade', 'voiceover', 'split', 'speed', 'photo', 'volume', 'freeze', 'dup'];
        nodes = nodes.filter((n) => !NOT.includes(n.dataset.tool));
        if (!sel) nodes = [el(TOOL('edit', icons.photos, 'Photo')), ...nodes.filter((n) => n.dataset.tool !== 'edit')];
      }
      bar0.replaceChildren(...nodes);
      bar0.dataset.mode = sel?.type || 'main';
    }
    $('.ke-tools', r).addEventListener('click', async (e) => {
      const b = e.target.closest('[data-tool]');
      if (!b) return;
      const t = b.dataset.tool;
      const s = sel?.type === 'clip' ? tl.segs[sel.i] : null;
      if (t === 'back') select(null);
      else if (t === 'edit') select({ type: 'clip', i: tl.idx });
      else if (t === 'audio') openSheet('audio');
      else if (t === 'text') addText();
      else if (['stickers', 'effects', 'filters', 'adjust'].includes(t)) openSheet(t);
      else if (t === 'pip') { pauseAll(); $('.pip-file', r).accept = photoMode ? 'image/*' : 'video/*,image/*'; $('.pip-file', r).click(); }
      else if (t === 'canvas' || t === 'fade') openSheet(t);
      else if (t === 'voiceover') { openSheet('audio'); $('.au-rec', r).scrollIntoView({ block: 'nearest' }); }
      else if (t === 'zoom' && s) openSheet('zoom');
      else if (t === 'freeze' && s) await freeze();
      else if (t === 'pipstyle') openSheet('pip');
      else if (t === 'pipfront' && sel?.type === 'item') { edit.texts = [...edit.texts.filter((x) => x !== sel.it), sel.it]; toast('Moved to the front'); }
      else if (t === 'vfx' && sel?.type === 'audio') openSheet('voicefx');
      else if (t === 'flip') { edit.mirror = !edit.mirror; tl.mirror = edit.mirror; toast(edit.mirror ? 'Flipped' : 'Flip off'); }
      else if (t === 'split') await split();
      else if (t === 'speed' && s) openSheet('speed');
      else if (t === 'photo' && s) openSheet('photo');
      else if (t === 'volume' && s) openSheet('volume');
      else if (t === 'dup' && s) { pauseAll(); tl.segs.splice(sel.i + 1, 0, { ...s, id: ++segSeq, trans: null }); sel = { type: 'clip', i: sel.i + 1 }; await afterClipChange(); }
      else if ((t === 'left' || t === 'right') && s) {
        const j = sel.i + (t === 'left' ? -1 : 1);
        if (j < 0 || j >= tl.segs.length) return;
        pauseAll();
        [tl.segs[sel.i], tl.segs[j]] = [tl.segs[j], tl.segs[sel.i]];
        sel = { type: 'clip', i: j };
        await afterClipChange();
      } else if (t === 'del' && s) {
        if (tl.segs.length < 2) { toast('A video needs at least one clip.', 'error'); return; }
        pauseAll();
        tl.segs.splice(sel.i, 1);
        if (tl.segs[0]) tl.segs[0].trans = null;
        sel = null;
        await afterClipChange();
      } else if (t === 'tedit') openSheet('text', { focus: true });
      else if (t === 'tstyle') openSheet('text');
      else if (t === 'anim') openSheet('anim');
      else if (t === 'idup' && sel?.type === 'item') {
        const c = { ...sel.it, id: ++itemSeq, x: Math.min(0.9, sel.it.x + 0.05), y: Math.min(0.9, sel.it.y + 0.05) };
        edit.texts.push(c); select({ type: 'item', it: c });
      } else if (t === 'idel') removeSelected();
      else if (t === 'avol') openSheet('volume');
      else if (t === 'adel' && sel?.type === 'audio') { tl.items = tl.items.filter((x) => x !== sel.it); if (tl.playing) tl.scheduleItems(tl.time()); select(null); }
      else if (t === 'mreplace') await chooseMusic();
      else if (t === 'levels') openSheet('levels');
      else if (t === 'mremove') { await applyMusic(null); select(null); }
    });

    // ---- sheets
    const TITLES = { filters: 'Filters', adjust: 'Adjust', effects: 'Effects', text: 'Text', anim: 'Animation', stickers: 'Stickers', audio: 'Audio',
      levels: 'Volume', speed: 'Speed', volume: 'Volume', photo: 'Photo length', trans: 'Transition', pip: 'Picture in picture', canvas: 'Canvas', fade: 'Fade',
      zoom: 'Zoom', voicefx: 'Voice effect' };
    let sheet = null;
    function openSheet(name, { focus = false } = {}) {
      sheet = name;
      $('.ke-sheet', r).hidden = false;
      $('.ke-sheet-t', r).textContent = TITLES[name];
      for (const p of $$('.ke-p', r)) p.hidden = p.dataset.p !== name;
      syncSheet();
      if (name === 'filters' || name === 'effects') paintThumbs();
      if (focus) { const ta = $('.t-text', r); ta.focus(); ta.select(); }
    }
    function closeSheet() {
      if (sheet === 'text') { const it = selectedItem(); if (it && it.kind !== 'sticker' && !String(it.text).trim()) { removeSelected(); } }
      sheet = null;
      $('.ke-sheet', r).hidden = true;
      renderAll();
    }
    $('.ke-ok', r).addEventListener('click', closeSheet);
    const mark = (sl, attr, val) => { for (const c of $$(sl, r)) c.setAttribute('aria-checked', String(c.getAttribute(attr) === val)); };
    function syncSheet() {
      const it = selectedItem();
      const s = sel?.type === 'clip' ? tl.segs[sel.i] : null;
      if (sheet === 'text' && it) {
        const ta = $('.t-text', r);
        if (document.activeElement !== ta) ta.value = it.text;
        mark('.t-color', 'data-color', it.color); mark('.t-styles [data-style]', 'data-style', it.style); mark('.t-fonts [data-font]', 'data-font', it.font || 'bold');
        $('.t-pick', r).value = /^#[0-9a-f]{6}$/i.test(it.color) ? it.color : '#FFC48A';
      }
      if (sheet === 'anim' && it) {
        mark('.t-anims [data-anim]', 'data-anim', it.anim || 'none');
        const ty = $('.t-anims [data-anim=type]', r); if (ty) ty.hidden = it.kind === 'sticker';
      }
      if (sheet === 'speed' && s) mark('[data-speed]', 'data-speed', String(s.speed));
      if (sheet === 'volume') {
        const v = sel?.type === 'audio' ? sel.it.volume ?? 1 : s ? s.volume : 1;
        $('.vol', r).value = String(Math.round(v * 100)); $('.vol-l', r).textContent = `${Math.round(v * 100)}%`;
      }
      if (sheet === 'photo' && s) { $('.ph-d', r).value = String(s.end - s.start); $('.ph-d-l', r).textContent = `${(s.end - s.start).toFixed(1)}s`; }
      if (sheet === 'pip' && it?.kind === 'pip') {
        mark('[data-pshape]', 'data-pshape', it.shape); mark('[data-pborder]', 'data-pborder', it.border || 'none');
        const op = Math.round((1 - (it.opacity ?? 1)) * 100); $('.pip-op', r).value = String(op); $('.pip-op-l', r).textContent = `${op}%`;
        $('.pip-vol-f', r).hidden = !it.isVideo; $('.pip-vol', r).value = String(Math.round((it.volume ?? 1) * 100)); $('.pip-vol-l', r).textContent = `${Math.round((it.volume ?? 1) * 100)}%`;
      }
      if (sheet === 'canvas') {
        mark('[data-ratio]', 'data-ratio', edit.ratio); mark('[data-fit]', 'data-fit', edit.fit ? 'fit' : 'fill'); mark('[data-bg]', 'data-bg', edit.bg);
        $('.cv-bg', r).hidden = !edit.fit; $('.cv-bg-l', r).hidden = !edit.fit;
      }
      if (sheet === 'fade') {
        $('.fd-in', r).value = String(edit.fadeIn); $('.fd-out', r).value = String(edit.fadeOut);
        $('.fd-in-l', r).textContent = edit.fadeIn ? `${edit.fadeIn}s` : 'Off'; $('.fd-out-l', r).textContent = edit.fadeOut ? `${edit.fadeOut}s` : 'Off';
      }
      if (sheet === 'zoom' && s) { const z = Math.round((s.zoom || 1) * 100); $('.zm', r).value = String(z); $('.zm-l', r).textContent = `${z}%`; }
      if (sheet === 'voicefx' && sel?.type === 'audio') for (const b of $$('[data-vfx]', r)) b.setAttribute('aria-pressed', String(b.dataset.vfx === (sel.it.fx || 'normal')));
      if (sheet === 'levels') { $('.m-vol-f', r).hidden = !cur; $('.m-start-f', r).hidden = !cur || !cur.duration || cur.duration < 3; }
    }

    // ---- clips
    async function afterClipChange() {
      touched = true;
      if (sel?.type === 'clip') sel.i = Math.max(0, Math.min(sel.i, tl.segs.length - 1));
      renderAll();
      await tl.seekTo(sel?.type === 'clip' ? tl.startOf(sel.i) : Math.min(tl.time(), dur() - 0.05));
    }
    async function addFiles(files) {
      if (!files.length) return;
      pauseAll();
      $('.st-loading', r).hidden = false;
      let at = (sel?.type === 'clip' ? sel.i : tl.idx) + 1;
      for (const f of files) {
        try {
          const url = URL.createObjectURL(f);
          const isImg = (f.type || '').startsWith('image/') || /\.(jpe?g|png|webp|heic|gif)$/i.test(f.name || '');
          let s;
          if (isImg) { s = tl.makePhoto(await loadImage(url), 3); } else {
            const v = await loadVideo(url);
            s = tl.makeVideo(v, 0, v.duration, f);
            await seek(v, 0.05);
          }
          s.thumb = thumbOf(s);
          tl.segs.splice(at, 0, s);
          sources.push(f);
          sel = { type: 'clip', i: at }; at++;
        } catch (ex) { toast(`${f.name}: ${ex.message}`, 'error'); }
      }
      $('.st-loading', r).hidden = true;
      await afterClipChange();
    }
    async function split() {
      pauseAll();
      const i = tl.idx; const s = tl.current; const local = tl.pos(s);
      if (local - s.start < 0.2 || s.end - local < 0.2) { toast('Move the centre line to where you want to split the clip.', 'error'); return; }
      const b = { ...s, id: ++segSeq, start: s.type === 'photo' ? 0 : local, end: s.type === 'photo' ? s.end - local : s.end, trans: null };
      s.end = local;
      b.thumb = s.type === 'video' ? thumbOf(s) : s.thumb;
      tl.segs.splice(i + 1, 0, b);
      sel = { type: 'clip', i: i + 1 };
      await afterClipChange();
      toast('Clip split', 'success');
    }
    for (const b of $$('[data-speed]', r)) {
      b.addEventListener('click', () => {
        const s = sel?.type === 'clip' ? tl.segs[sel.i] : null; if (!s) return;
        s.speed = Number(b.dataset.speed); touched = true;
        if (tl.playing && tl.current === s) s.el.playbackRate = s.speed;
        syncSheet(); drawTimeline();
      });
    }
    $('.vol', r).addEventListener('input', (e) => {
      const v = Number(e.target.value) / 100;
      $('.vol-l', r).textContent = `${e.target.value}%`;
      if (sel?.type === 'audio') { sel.it.volume = v; return; }
      const s = sel?.type === 'clip' ? tl.segs[sel.i] : null; if (!s) return;
      s.volume = Math.min(1.5, v); touched = true;
      if (tl.current?.el === s.el) tl.applyVolume(s);
    });
    $('.ph-d', r).addEventListener('input', (e) => {
      const s = sel?.type === 'clip' ? tl.segs[sel.i] : null; if (!s) return;
      s.end = s.start + Number(e.target.value); touched = true;
      $('.ph-d-l', r).textContent = `${Number(e.target.value).toFixed(1)}s`;
      drawTimeline();
    });
    // transitions
    let transAt = 0;
    function openTrans(i) {
      transAt = i;
      sel = null; renderTools();
      openSheet('trans');
      const s = tl.segs[i];
      $('.ke-sheet-t', r).textContent = `Transition · clip ${i} → ${i + 1}`;
      mark('[data-tr]', 'data-tr', s.trans?.type || 'none');
      $('.cl-trd', r).value = String(s.trans?.dur || 0.5); $('.cl-trd-l', r).textContent = `${s.trans?.dur || 0.5}s`;
    }
    for (const b of $$('[data-tr]', r)) {
      b.addEventListener('click', async () => {
        const s = tl.segs[transAt]; if (!s) return;
        s.trans = { type: b.dataset.tr, dur: Number($('.cl-trd', r).value) }; touched = true;
        mark('[data-tr]', 'data-tr', b.dataset.tr);
        drawTimeline();
        await tl.play(Math.max(0, tl.startOf(transAt) - 0.8)); setPlayIcon(); // show it
      });
    }
    $('.cl-trd', r).addEventListener('input', (e) => {
      const s = tl.segs[transAt]; $('.cl-trd-l', r).textContent = `${e.target.value}s`;
      if (s?.trans) s.trans.dur = Number(e.target.value);
    });
    $('.cl-tr-all', r).addEventListener('click', () => {
      const t = tl.segs[transAt]?.trans;
      tl.segs.forEach((s, i) => { if (i > 0) s.trans = t ? { ...t } : null; });
      drawTimeline(); toast('Transition used between all clips', 'success');
    });

    // ---- filters & effects (with live thumbnails of the current picture)
    function thumbs(list, key, box) {
      box.replaceChildren(...list.map((it) => {
        const b = el(html`<button type="button" class="st-thumb" data-id="${it.id}" aria-pressed="${edit[key] === it.id}"><canvas width="72" height="128"></canvas><span>${it.name}</span></button>`);
        b.addEventListener('click', () => {
          edit[key] = it.id;
          for (const x of $$('.st-thumb', box)) x.setAttribute('aria-pressed', String(x === b));
        });
        return b;
      }));
    }
    // the small pictures are painted only when their sheet is open, a few per frame (so the screen never stalls)
    let thumbJob = 0;
    function paintThumbs() {
      const src = tl.current?.el;
      if (sheet !== 'filters' && sheet !== 'effects') return;
      if (!src || (src.readyState !== undefined && src.readyState < 2)) { setTimeout(() => { if (!closed) paintThumbs(); }, 400); return; }
      const job = ++thumbJob;
      const list = sheet === 'filters'
        ? $$('.f-list canvas', r).map((c) => () => drawFrame(c.getContext('2d'), 72, 128, src, 0, { filter: c.parentElement.dataset.id, effect: 'none', texts: [] }))
        : $$('.e-list canvas', r).map((c) => () => drawFrame(c.getContext('2d'), 72, 128, src, 1.3, { filter: edit.filter, effect: c.parentElement.dataset.id, texts: [], strength: edit.strength }));
      const step = () => {
        if (job !== thumbJob || closed) return;
        for (let i = 0; i < 4 && list.length; i++) list.shift()();
        if (list.length) requestAnimationFrame(step);
      };
      step();
    }
    thumbs(FILTERS, 'filter', $('.f-list', r));
    thumbs(EFFECTS, 'effect', $('.e-list', r));
    $('.f-k', r).addEventListener('input', (e) => { edit.strength = Number(e.target.value) / 100; $('.f-k-l', r).textContent = `${e.target.value}%`; });
    for (const inp of $$('[data-adj]', r)) {
      inp.addEventListener('input', () => {
        edit.adjust[inp.dataset.adj] = Number(inp.value);
        $(`.adj-v[data-for="${inp.dataset.adj}"]`, r).textContent = inp.value > 0 ? `+${inp.value}` : inp.value;
      });
    }
    $('.adj-reset', r).addEventListener('click', () => {
      edit.adjust = {};
      for (const inp of $$('[data-adj]', r)) { inp.value = '0'; $(`.adj-v[data-for="${inp.dataset.adj}"]`, r).textContent = '0'; }
    });

    // ---- text and stickers: added at the centre line for 3 seconds, like KwaiCut
    function windowAt() {
      const D = dur(); const len = Math.min(3, D);
      const a = Math.max(0, Math.min(tl.time(), D - len));
      const b = a + len;
      return a <= 0.05 && b >= D - 0.05 ? [null, null] : [a, b];
    }
    function addText() {
      pauseAll();
      const [start, end] = windowAt();
      const n = edit.texts.filter((t) => t.kind !== 'sticker').length;
      const it = { id: ++itemSeq, text: '', color: '#FFFFFF', size: 56, style: 'outline', font: 'bold', anim: 'none', rot: 0, x: 0.5, y: 0.3 + (n % 4) * 0.1, start, end };
      edit.texts.push(it);
      sel = { type: 'item', it };
      renderAll();
      openSheet('text', { focus: true });
    }
    function removeSelected() {
      if (sel?.type !== 'item') return;
      edit.texts = edit.texts.filter((t) => t !== sel.it);
      if (sel.it.kind === 'pip' && sel.it.isVideo) sel.it.el.pause();
      sel = null;
      if (sheet === 'text' || sheet === 'anim') { sheet = null; $('.ke-sheet', r).hidden = true; }
      renderAll();
    }
    $('.t-text', r).addEventListener('input', (e) => { const it = selectedItem(); if (it && it.kind !== 'sticker') { it.text = e.target.value; drawTimeline(); } });
    for (const c of $$('.t-color', r)) {
      c.style.background = c.dataset.color;
      c.addEventListener('click', () => { const it = selectedItem(); if (it) { it.color = c.dataset.color; syncSheet(); } });
    }
    $('.t-pick', r).addEventListener('input', (e) => { const it = selectedItem(); if (it) { it.color = e.target.value.toUpperCase(); syncSheet(); } });
    const pick = (sl, prop) => { for (const c of $$(sl, r)) c.addEventListener('click', () => { const it = selectedItem(); if (it) { it[prop] = c.getAttribute(`data-${prop}`); syncSheet(); } }); };
    pick('.t-styles [data-style]', 'style');
    pick('.t-fonts [data-font]', 'font');
    pick('.t-anims [data-anim]', 'anim');
    for (const c of $$('.t-anims [data-anim]', r)) c.addEventListener('click', () => { animT0 = performance.now(); }); // show the new animation from its start
    for (const b of $$('.s-pick', r)) {
      b.addEventListener('click', () => {
        pauseAll();
        const [start, end] = windowAt();
        const n = edit.texts.filter((t) => t.kind === 'sticker').length;
        const it = { id: ++itemSeq, kind: 'sticker', text: b.dataset.sticker, size: 120, anim: 'bounce', rot: 0, x: 0.3 + (n % 3) * 0.2, y: 0.45 + (Math.floor(n / 3) % 3) * 0.1, start, end };
        edit.texts.push(it);
        sel = { type: 'item', it };
        closeSheet();
      });
    }

    // sticker groups and word stickers (a word sticker is a styled text that can still be changed)
    for (const tab of $$('[data-sg]', r)) {
      tab.addEventListener('click', () => {
        for (const x of $$('[data-sg]', r)) x.setAttribute('aria-selected', String(x === tab));
        for (const g of $$('[data-sgp]', r)) g.hidden = g.dataset.sgp !== tab.dataset.sg;
      });
    }
    for (const b of $$('[data-word]', r)) {
      const w0 = WORD_STICKERS[Number(b.dataset.word)];
      if (w0.style === 'box') { b.style.background = w0.color; } else b.style.color = w0.color;
      b.addEventListener('click', () => {
        pauseAll();
        const w = WORD_STICKERS[Number(b.dataset.word)];
        const [start, end] = windowAt();
        const it = { id: ++itemSeq, text: w.text, color: w.color, size: 64, style: w.style, font: w.font, anim: w.anim || 'pop', rot: w.rot || 0, x: 0.5, y: 0.4, start, end };
        edit.texts.push(it);
        sel = { type: 'item', it };
        closeSheet();
      });
    }

    // ---- picture in picture: a second video or photo on top, moved and sized with the fingers
    $('.pip-file', r).addEventListener('change', async (e) => {
      const f = e.target.files?.[0]; e.target.value = '';
      if (!f) return;
      $('.st-loading', r).hidden = false;
      try {
        const url = URL.createObjectURL(f);
        const isImg = (f.type || '').startsWith('image/') || /\.(jpe?g|png|webp|heic|gif)$/i.test(f.name || '');
        let elx; let ar;
        if (isImg) { elx = await loadImage(url); ar = (elx.naturalHeight || elx.height) / (elx.naturalWidth || elx.width || 1); } else {
          elx = await loadVideo(url);
          elx.playsInline = true; elx.setAttribute('playsinline', ''); elx._file = f;
          if (!elx.isConnected) tl.host.append(elx);
          await seek(elx, 0.05);
          elx.addEventListener('seeked', poke);
          ar = (elx.videoHeight || 16) / (elx.videoWidth || 9);
        }
        const D = dur();
        const a = Math.max(0, Math.min(tl.time(), D - 0.5));
        const len = isImg ? Math.min(5, D - a) : Math.min(elx.duration || 5, D - a);
        let start = a; let end = a + len;
        if (start <= 0.05 && end >= D - 0.05) { start = null; end = null; }
        const it = { id: ++itemSeq, kind: 'pip', el: elx, isVideo: !isImg, file: f, frame: isImg ? elx : null, ar: Math.min(2.4, Math.max(0.4, ar)), size: 300, x: 0.66, y: 0.3, rot: 0, anim: 'none', shape: 'round', border: '#FFFFFF', opacity: 1, volume: isImg ? 0 : 1, offset: 0, start, end };
        edit.texts.push(it);
        touched = true;
        sel = { type: 'item', it };
        renderAll();
        tl.unlock();
        toast('Picture in picture added. Drag it, pinch or use the corner to size it.', 'success');
      } catch (ex) { toast(ex.message || "This file can't be opened.", 'error'); }
      $('.st-loading', r).hidden = true;
    });
    const pipSel = () => { const it = selectedItem(); return it?.kind === 'pip' ? it : null; };
    for (const b of $$('[data-pshape]', r)) b.addEventListener('click', () => { const it = pipSel(); if (it) { it.shape = b.dataset.pshape; syncSheet(); } });
    for (const b of $$('[data-pborder]', r)) b.addEventListener('click', () => { const it = pipSel(); if (it) { it.border = b.dataset.pborder; syncSheet(); } });
    $('.pip-op', r).addEventListener('input', (e) => { const it = pipSel(); if (it) { it.opacity = 1 - Number(e.target.value) / 100; $('.pip-op-l', r).textContent = `${e.target.value}%`; } });
    $('.pip-vol', r).addEventListener('input', (e) => { const it = pipSel(); if (it) { it.volume = Number(e.target.value) / 100; $('.pip-vol-l', r).textContent = `${e.target.value}%`; } });
    $('.pip-full', r).addEventListener('click', () => {
      const it = pipSel(); if (!it) return;
      it.x = 0.5; it.y = 0.5; it.rot = 0; it.shape = 'rect'; it.border = 'none';
      it.size = Math.ceil(720 * Math.max(1, (H / W) / it.ar));
      syncSheet();
    });

    // ---- canvas (video size, fit or fill, background), fade, zoom
    for (const b of $$('[data-ratio]', r)) {
      b.addEventListener('click', () => { edit.ratio = b.dataset.ratio; touched = true; resize(); syncSheet(); poke(); });
    }
    for (const b of $$('[data-fit]', r)) b.addEventListener('click', () => { edit.fit = b.dataset.fit === 'fit'; touched = true; syncSheet(); });
    for (const b of $$('[data-bg]', r)) b.addEventListener('click', () => { edit.bg = b.dataset.bg; syncSheet(); });
    $('.fd-in', r).addEventListener('input', (e) => { edit.fadeIn = Number(e.target.value); touched = true; syncSheet(); });
    $('.fd-out', r).addEventListener('input', (e) => { edit.fadeOut = Number(e.target.value); touched = true; syncSheet(); });
    $('.zm', r).addEventListener('input', (e) => {
      const s = sel?.type === 'clip' ? tl.segs[sel.i] : null; if (!s) return;
      s.zoom = Number(e.target.value) / 100; touched = true; $('.zm-l', r).textContent = `${e.target.value}%`;
    });
    /** Freeze frame: the picture at the centre line stays still for 3 seconds. */
    async function freeze() {
      pauseAll();
      const i = tl.idx; const s = tl.current;
      if (s.type !== 'video') return;
      const c = document.createElement('canvas');
      const [sw, sh] = srcSize(s.el); c.width = sw; c.height = sh;
      c.getContext('2d').drawImage(s.el, 0, 0, sw, sh);
      const local = tl.pos(s);
      let at = i + 1;
      if (local - s.start > 0.2 && s.end - local > 0.2) {
        const b = { ...s, id: ++segSeq, start: local, end: s.end, trans: null };
        s.end = local;
        b.thumb = s.thumb;
        tl.segs.splice(i + 1, 0, b);
      } else if (local - s.start <= 0.2) at = i;
      const still = tl.makePhoto(c, 3);
      still.zoom = s.zoom || 1; still.freeze = true;
      still.thumb = thumbOf(still);
      tl.segs.splice(at, 0, still);
      sel = { type: 'clip', i: at };
      await afterClipChange();
      toast('Freeze frame added (3 seconds)', 'success');
    }
    // ---- voice effects for a voiceover
    for (const b of $$('[data-vfx]', r)) {
      b.addEventListener('click', async () => {
        if (sel?.type !== 'audio' || sel.it.kind !== 'voice') return;
        const it = sel.it;
        it.orig ||= it.buffer;
        b.disabled = true;
        try {
          it.buffer = await applyVoice(it.orig, b.dataset.vfx);
          it.fx = b.dataset.vfx;
          it.name = `Voiceover · ${VOICES.find((x) => x.id === it.fx)?.name || ''}`;
          touched = true; syncSheet(); drawTimeline();
          await ac.resume(); const src = ac.createBufferSource(); src.buffer = it.buffer; src.connect(tl.speakers); src.start(); setTimeout(() => { try { src.stop(); } catch { /* ended */ } }, 2500);
        } catch (ex) { toast(ex.message, 'error'); } finally { b.disabled = false; }
      });
    }

    // ---- touch on the preview: drag, pinch, corner handle (size and turn), tap again to change text
    const pts = new Map();
    let g = null;
    const toPx = (e) => { const b = canvas.getBoundingClientRect(); return [((e.clientX - b.left) / b.width) * PW, ((e.clientY - b.top) / b.height) * PH]; };
    const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
    const ang = (a, b) => Math.atan2(b[1] - a[1], b[0] - a[0]);
    const clampSize = (it, v) => Math.round(Math.min(it.kind === 'pip' ? 2200 : it.kind === 'sticker' ? 700 : 320, Math.max(it.kind === 'pip' ? 80 : it.kind === 'sticker' ? 30 : 14, v)));
    function hit(x, y) {
      const pad = 12 * k();
      for (const b of [...boxes].reverse()) {
        const dx = x - b.cx; const dy = y - b.cy; const c = Math.cos(b.rot); const s = Math.sin(b.rot);
        const lx = dx * c + dy * s; const ly = -dx * s + dy * c;
        if (Math.abs(lx) <= b.pw / 2 + pad && Math.abs(ly) <= b.ph / 2 + pad) return b;
      }
      return null;
    }
    canvas.addEventListener('pointerdown', (e) => {
      const p = toPx(e);
      pts.set(e.pointerId, p);
      try { canvas.setPointerCapture?.(e.pointerId); } catch { /* pointer already gone */ }
      const it0 = selectedItem();
      if (pts.size === 2 && it0) {
        const [a, b] = [...pts.values()];
        g = { mode: 'pinch', d0: dist(a, b) || 1, a0: ang(a, b), size0: it0.size, rot0: it0.rot || 0 };
        return;
      }
      if (pts.size > 1) return;
      const geo = selGeom();
      const near = 26 * k();
      if (geo && dist(p, geo.handle) < near) {
        const c = [geo.b.cx, geo.b.cy];
        g = { mode: 'handle', c, d0: dist(p, c) || 1, a0: ang(c, p), size0: it0.size, rot0: it0.rot || 0 };
        return;
      }
      const b = hit(p[0], p[1]);
      if (geo && (!b || b.id !== geo.b.id) && dist(p, geo.del) < 18 * k()) { removeSelected(); g = null; return; }
      if (!b) { if (sel?.type === 'item') select(null); g = null; return; }
      const it = edit.texts.find((t) => t.id === b.id);
      const was = sel?.type === 'item' && sel.it === it;
      if (!was) select({ type: 'item', it });
      g = { mode: 'drag', it, ox: p[0] / PW - it.x, oy: p[1] / PH - it.y, s: p, moved: false, was };
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!pts.has(e.pointerId)) return;
      const p = toPx(e);
      pts.set(e.pointerId, p);
      const it = selectedItem();
      if (!g) return;
      if (g.mode === 'pinch' && pts.size >= 2 && it) {
        const [a, b] = [...pts.values()];
        it.size = clampSize(it, g.size0 * (dist(a, b) / g.d0));
        it.rot = g.rot0 + (ang(a, b) - g.a0);
      } else if (g.mode === 'handle' && it) {
        it.size = clampSize(it, g.size0 * (dist(p, g.c) / g.d0));
        it.rot = g.rot0 + (ang(g.c, p) - g.a0);
      } else if (g.mode === 'drag') {
        if (dist(p, g.s) > 6 * k()) g.moved = true;
        g.it.x = Math.min(0.98, Math.max(0.02, p[0] / PW - g.ox));
        g.it.y = Math.min(0.98, Math.max(0.02, p[1] / PH - g.oy));
      }
    });
    const up = (e) => {
      pts.delete(e.pointerId);
      if (g?.mode === 'drag' && !g.moved && g.was && pts.size === 0 && g.it.kind === 'pip') openSheet('pip');
      else if (g?.mode === 'drag' && !g.moved && g.was && pts.size === 0 && g.it.kind !== 'sticker') openSheet('text', { focus: true });
      if (g && g.mode !== 'drag') {
        const it = selectedItem();
        if (it && Math.abs(((it.rot % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) < 0.06) it.rot = 0; // snap back to straight
      }
      if (pts.size === 0 || g?.mode === 'pinch') g = null;
      const it = selectedItem();
      canvas.dataset.sel = it ? `${it.size}|${(it.rot || 0).toFixed(2)}` : ''; // size and turn of the selected item (also read by tests)
    };
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('pointercancel', up);
    canvas.addEventListener('wheel', (e) => {
      const it = selectedItem();
      if (!it) return;
      e.preventDefault();
      it.size = clampSize(it, it.size * Math.exp(-e.deltaY * 0.0015));
    }, { passive: false });
    canvas.addEventListener('dblclick', (e) => { const p = toPx(e); const b = hit(p[0], p[1]); if (b) { const it = edit.texts.find((t) => t.id === b.id); select({ type: 'item', it }); if (it.kind === 'pip') openSheet('pip'); else if (it.kind !== 'sticker') openSheet('text', { focus: true }); } });

    // ---- audio: music, voiceover, sound effects
    const origVol = $('.v-orig', r);
    const musicVol = $('.v-music', r);
    const mStart = $('.m-start', r);
    origVol.addEventListener('input', () => { tl.orig = origVol.value / 100; tl.applyVolume(); $('.v-orig-l', r).textContent = `${origVol.value}%`; });
    musicVol.addEventListener('input', () => { tl.setMusicVolume(musicVol.value / 100); $('.v-music-l', r).textContent = `${musicVol.value}%`; });
    mStart.addEventListener('change', async () => {
      if (!cur) return;
      cur.start = Number(mStart.value);
      $('.m-start-l', r).textContent = fmtTime(cur.start);
      const was = tl.playing; tl.pause();
      await tl.seekTo(tl.time());
      if (was) await tl.play();
      setPlayIcon();
    });
    async function applyMusic(m) {
      cur = m;
      await tl.setMusic(cur);
      tl.setMusicVolume(musicVol.value / 100);
      $('.m-current', r).replaceChildren(el(cur ? html`<p class="m-now">${icons.music}<strong>${cur.title}</strong></p>` : html`<p class="muted small">No music yet. Pick free music, a Vemy Beat, a sound from another video, or your own audio file.</p>`));
      $('.m-remove', r).hidden = !cur;
      if (cur?.duration) mStart.max = String(Math.max(0, Math.floor(cur.duration - 1)));
      mStart.value = String(cur?.start || 0);
      if (tl.segs.length) { await tl.seekTo(tl.time()); drawTimeline(); }
    }
    async function chooseMusic() {
      const was = tl.playing; pauseAll();
      const m = await pickMusic();
      if (m) { await applyMusic(m); touched = true; }
      if (was) { await tl.play(); setPlayIcon(); }
    }
    $('.m-pick', r).addEventListener('click', chooseMusic);
    $('.m-remove', r).addEventListener('click', () => applyMusic(null));
    for (const b of $$('[data-sfx]', r)) {
      b.addEventListener('click', async () => {
        try {
          const fx = SFX.find((x) => x.id === b.dataset.sfx);
          const buffer = await sfxBuffer(fx.id);
          tl.items.push({ id: ++itemSeq, kind: 'sfx', name: fx.name, at: tl.time(), buffer, volume: 1 });
          touched = true;
          drawTimeline();
          if (tl.playing) tl.scheduleItems(tl.time());
          else { await ac.resume(); const s = ac.createBufferSource(); s.buffer = buffer; s.connect(tl.speakers); s.start(); }
          toast(`${fx.name} added`, 'success');
        } catch (ex) { toast(ex.message, 'error'); }
      });
    }
    let voice = null;
    async function stopVoice() {
      if (!voice) return;
      const v = voice; voice = null;
      const stopped = new Promise((res) => { v.mr.onstop = res; });
      try { v.mr.stop(); } catch { /* already stopped */ }
      await stopped;
      v.stream.getTracks().forEach((t) => t.stop());
      pauseAll();
      const btn = $('.au-rec', r); btn.classList.remove('on'); $('span', btn).textContent = 'Record voiceover';
      try {
        const blob = new Blob(v.chunks, { type: v.type.split(';')[0] });
        const buffer = await ac.decodeAudioData(await blob.arrayBuffer());
        const n = tl.items.filter((x) => x.kind === 'voice').length + 1;
        tl.items.push({ id: ++itemSeq, kind: 'voice', name: `Voiceover ${n}`, at: v.at, buffer, volume: 1 });
        touched = true;
        drawTimeline();
        toast('Voiceover added', 'success');
      } catch { toast("The voiceover couldn't be used. Try again.", 'error'); }
    }
    $('.au-rec', r).addEventListener('click', async () => {
      if (voice) { await stopVoice(); return; }
      const type = pickRecorderType(['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm', 'audio/ogg;codecs=opus']);
      if (!type || !navigator.mediaDevices?.getUserMedia) { toast("Voice recording isn't supported in this browser.", 'error'); return; }
      let stream;
      try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); } catch {
        toast('Allow the microphone for Vemy to record a voiceover.', 'error'); return;
      }
      const mr = new MediaRecorder(stream, { mimeType: type });
      const chunks = [];
      mr.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
      if (tl.time() >= tl.duration - 0.3) await tl.seekTo(0);
      voice = { mr, stream, chunks, type, at: tl.time() };
      mr.start(250);
      await tl.play(); setPlayIcon();
      const btn = $('.au-rec', r); btn.classList.add('on'); $('span', btn).textContent = 'Stop recording';
    });

    /** Photo mode: each photo as it looks in the middle of its own time on the timeline, full size, as JPEG. */
    async function renderStills() {
      const RS = { '9:16': [1080, 1920], '1:1': [1080, 1080], '4:5': [1080, 1350], '16:9': [1920, 1080] };
      const out = [];
      for (let i = 0; i < tl.segs.length; i++) {
        const s = tl.segs[i];
        let [w, h] = RS[edit.ratio] || [];
        if (!w) { const [sw, sh] = srcSize(s.el); const k = Math.min(1, 1440 / Math.max(sw, sh)); w = even(sw * k); h = even(sh * k); }
        const c = document.createElement('canvas'); c.width = w; c.height = h;
        const t = tl.startOf(i) + tl.len(s) / 2;
        for (const it of edit.texts) if (it.kind === 'pip') it.frame = it.el;
        drawFrame(c.getContext('2d'), w, h, s.el, t, { ...edit, kb: s.zoom || 1, trans: null, duration: 0 });
        out.push(await new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('picture'))), 'image/jpeg', 0.9)));
      }
      return out;
    }

    // ---- finish
    const unchanged = () => !touched && tl.segs.length === 1 && clips.length === 1 && clips[0].file && edit.filter === 'none' && edit.effect === 'none'
      && !edit.texts.length && !cur && !edit.mirror && !Object.values(edit.adjust).some(Boolean) && !tl.items.length
      && tl.segs[0].speed === 1 && tl.segs[0].volume === 1 && tl.segs[0].start < 0.05 && tl.segs[0].end > tl.segs[0].srcDur - 0.05 && Number(origVol.value) === 100;
    function finish(val) {
      if (closed) return;
      closed = true;
      cancelAnimationFrame(raf);
      ro?.disconnect();
      if (voice) { try { voice.mr.stop(); } catch { /* */ } voice.stream.getTracks().forEach((t) => t.stop()); }
      tl.dispose();
      ac.close();
      releaseGL();
      releaseDrawing();
      document.removeEventListener('keydown', onKey, true);
      ov.close();
      resolve(val);
    }
    // Cancel after changes: ask first, so edits aren't thrown away by a stray tap ("Next" keeps them in Drafts)
    let changed = false;
    r.addEventListener('pointerup', (e) => { if (!e.target.closest('.st-back, .st-play, .ke-zoom, .ke-scroll, .st-done')) changed = true; }, true);
    const cancel = () => {
      if (changed && !confirm('Leave without your edits? Tap Cancel here, then Next, to keep this video in Drafts.')) return;
      finish(null);
    };
    const onKey = (e) => { if (e.key === 'Escape' && !exporting) { e.stopPropagation(); if (sheet) closeSheet(); else cancel(); } };
    document.addEventListener('keydown', onKey, true);
    $('.st-back', r).addEventListener('click', cancel);
    $('.st-done', r).addEventListener('click', async () => {
      tl.unlock(); // inside the tap, before anything waits (iPhone)
      if (voice) await stopVoice();
      if (sheet) closeSheet();
      pauseAll();
      if (tl.duration > MAX_SECONDS + 0.5) { toast('Videos can be up to 3 minutes. Trim or remove a clip first.', 'error'); return; }
      if (photoMode) {
        if (!touched && !edit.texts.length && edit.filter === 'none' && edit.effect === 'none' && !edit.mirror && !Object.values(edit.adjust).some(Boolean)) { finish({ photos: null, edited: false }); return; }
        $('.st-loading', r).hidden = false;
        try { finish({ photos: await renderStills(), edited: true }); } catch (ex) { $('.st-loading', r).hidden = true; toast(`Could not save the photos: ${ex.message}`, 'error'); }
        return;
      }
      const sound = cur ? { soundId: cur.soundId || null, soundTitle: cur.title } : { soundId: null, soundTitle: '' };
      if (unchanged()) {
        finish({ file: clips[0].file, duration: tl.duration, width: W, height: H, edited: false, sources, ...sound });
        return;
      }
      sel = null;
      const box = $('.st-export', r);
      box.hidden = false;
      const barEl = $('.progress-bar', r);
      const label = $('.progress-label', r);
      exporting = { cancelled: false };
      $('.st-export-cancel', r).onclick = () => { exporting.cancelled = true; };
      // if the phone holds the video still, a tap gets it going again
      const go = $('.st-export-go', r);
      go.hidden = true;
      exporting.onStall = (stuck, info) => {
        go.hidden = !stuck;
        const d = $('.st-diag', r);
        d.hidden = !stuck;
        if (stuck && info) d.textContent = `If this stays at 0%, send a screenshot of this box:\n${info}`;
      };
      go.onclick = () => { tl.unlock(); if (tl.playing) tl.startCurrent(); else tl.play(); go.hidden = true; };
      try {
        const onProgress = (p) => { barEl.style.width = `${Math.round(p * 100)}%`; label.textContent = `${Math.round(p * 100)}%`; };
        let blob = null; let fast = false;
        try { blob = await renderFrames(tl, { W, H, edit, job: exporting, onProgress }); fast = !!blob; } catch (e) { tl.lastError = `frames: ${e?.name}: ${e?.message}`.slice(0, 120); blob = null; }
        if (!fast && !exporting.cancelled) blob = await renderTimeline(tl, { W, H, edit, job: exporting, onProgress });
        if (!blob) { box.hidden = true; exporting = null; return; }
        const ext = blob.type.includes('mp4') ? 'mp4' : 'webm';
        const file = new File([blob], `vemy-${Date.now()}.${ext}`, { type: blob.type.includes('mp4') ? 'video/mp4' : 'video/webm' });
        finish({ file, duration: tl.duration, width: W, height: H, edited: true, sources, exportInfo: fast ? tl.lastExport : `${EDITOR_BUILD} recorded ${blob.type}`, ...sound });
      } catch (ex) {
        tl.silent = false; tl.applyVolume(); tl.setMusicVolume(tl.musicVol);
        toast(`Could not create the video: ${ex.message}`, 'error');
        box.hidden = true;
        exporting = null;
      }
    });

    // ---- load clips
    (async () => {
      try {
        for (const c of clips) {
          let s;
          if (c.kind === 'photo') {
            s = tl.makePhoto(await loadImage(c.url), c.dur || 3);
            s.file = c.file || null;
          } else {
            const v = await loadVideo(c.url);
            s = tl.makeVideo(v, c.start ?? 0, Math.min(c.end ?? v.duration, v.duration), c.file || null);
            await seek(v, Math.max(0.05, s.start));
          }
          if (transition && transition !== 'none' && tl.segs.length) s.trans = { type: transition, dur: 0.6 };
          s.thumb = thumbOf(s);
          tl.segs.push(s);
        }
        if (photoMode) $('.ke-audio', r).hidden = true;
        resize();
        layoutTimeline();
        await applyMusic(cur);
        renderAll();
        $('.st-loading', r).hidden = true;
        await tl.seekTo(0);
        frame();
        await tl.play(0);
        setPlayIcon();
      } catch (ex) {
        toast(ex.message, 'error');
        finish(null);
      }
    })();
  });
}

/**
 * The whole sound of the finished video, mixed in advance (much lighter than playing it live): each clip's own
 * sound (from its file), the music, voiceovers and sound effects. Returns an AudioBuffer, or null if there is none.
 */
export async function mixAudio(tl, total) {
  const rate = 48000;
  const Off = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  const off = new Off(2, Math.max(1, Math.ceil((total + 0.25) * rate)), rate);
  const decoded = new Map();
  const decode = (key, get) => {
    if (!decoded.has(key)) decoded.set(key, (async () => { try { return await off.decodeAudioData(await get()); } catch { return null; } })());
    return decoded.get(key);
  };
  const decodeOnce = (key, get) => {
    if (!decoded.has(key)) decoded.set(key, get().catch(() => null));
    return decoded.get(key);
  };
  let any = false;
  let t = 0;
  // everything goes through one master volume, so Fade in / Fade out also fade the sound
  const master = off.createGain(); master.connect(off.destination);
  const ed = tl.edit || {};
  if (ed.fadeIn > 0) { master.gain.setValueAtTime(0, 0); master.gain.linearRampToValueAtTime(1, Math.min(total, ed.fadeIn)); }
  if (ed.fadeOut > 0 && total > ed.fadeOut) { master.gain.setValueAtTime(1, Math.max(ed.fadeIn || 0, total - ed.fadeOut)); master.gain.linearRampToValueAtTime(0, total); }
  for (const s of tl.segs) {
    const len = tl.len(s);
    const vol = (s.volume ?? 1) * tl.orig;
    if (s.type === 'video' && s.el._file && vol > 0) {
      const buf = await decodeOnce(s.el, () => decodeFileAudio(s.el._file, off));
      if (buf) {
        const n = off.createBufferSource(); n.buffer = buf; n.playbackRate.value = s.speed;
        const g = off.createGain(); g.gain.value = vol;
        n.connect(g).connect(master);
        n.start(t, Math.min(s.start, buf.duration), Math.max(0.01, s.end - s.start));
        any = true;
      }
    }
    t += len;
  }
  if (tl.music && tl.musicVol > 0) {
    const m = tl.music;
    const buf = await decode('music', () => (m.blob ? m.blob.arrayBuffer() : fetch(m.url).then((r) => r.arrayBuffer())));
    if (buf) {
      const n = off.createBufferSource(); n.buffer = buf; n.loop = true;
      const g = off.createGain(); g.gain.value = tl.musicVol;
      n.connect(g).connect(master);
      n.start(0, (m.start || 0) % Math.max(0.1, buf.duration));
      any = true;
    }
  }
  // the sound of picture-in-picture videos, from their own moment
  for (const it of ed.texts || []) {
    if (it.kind !== 'pip' || !it.isVideo || !it.file || !((it.volume ?? 1) > 0)) continue;
    const buf = await decodeOnce(it.el, () => decodeFileAudio(it.file, off));
    if (!buf) continue;
    const a = it.start ?? 0; const b = Math.min(total, it.end ?? total);
    const off0 = Math.min(it.offset || 0, buf.duration);
    if (b - a <= 0.01 || off0 >= buf.duration) continue;
    const n = off.createBufferSource(); n.buffer = buf;
    const g = off.createGain(); g.gain.value = it.volume ?? 1;
    n.connect(g).connect(master);
    n.start(a, off0, Math.min(b - a, buf.duration - off0));
    any = true;
  }
  for (const it of tl.items) {
    if (!it.buffer || it.at >= total) continue;
    const n = off.createBufferSource(); n.buffer = it.buffer;
    const g = off.createGain(); g.gain.value = it.volume ?? 1;
    n.connect(g).connect(master);
    n.start(it.at);
    any = true;
  }
  if (!any) return null;
  const done = new Promise((res) => { off.oncomplete = (e) => res(e.renderedBuffer); });
  const r = off.startRendering();
  return r?.then ? r : done;
}

// ---------------------------------------------------------------- frame by frame (no playback needed)
const FPS = 30;
/** Move a clip to an exact time and wait until that picture is ready (no playing involved). */
function seekExact(v, t) {
  return new Promise((resolve) => {
    if (Math.abs(v.currentTime - t) < 0.002 && !v.seeking) { resolve(); return; }
    let timer = 0;
    const done = () => { clearTimeout(timer); v.removeEventListener('seeked', done); resolve(); };
    v.addEventListener('seeked', done);
    timer = setTimeout(done, 3000);
    v.currentTime = t;
  });
}

/**
 * Read a clip's pictures in order straight from its file (WebCodecs decoder via mediabunny): far faster than
 * moving the video element frame by frame. Returns null when this phone can't decode that file (then the
 * video element is moved instead).
 */
async function frameReader(s, W, H) {
  const file = s.el._file;
  if (!file || typeof VideoDecoder === 'undefined') return null;
  try {
    const { Input, BlobSource, ALL_FORMATS, CanvasSink } = await loadMediabunny();
    const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
    const track = await input.getPrimaryVideoTrack();
    if (!track || !(await track.canDecode())) { input.dispose?.(); return null; }
    const dw = track.displayWidth; const dh = track.displayHeight;
    const scale = Math.min(1, Math.max(W / dw, H / dh));
    const sink = new CanvasSink(track, { width: Math.max(2, Math.round(dw * scale)), height: Math.max(2, Math.round(dh * scale)), fit: 'fill', poolSize: 4 });
    const first = await track.getFirstTimestamp().catch(() => 0);
    const it = sink.canvases(first + s.start, first + s.end + 0.1);
    let cur = null; let next = null; let done = false;
    // a picture that takes over 8 s means the phone's decoder is stuck: give up on it (the caller moves the
    // video element instead), so making the video never hangs
    const pull = async () => {
      if (done) return null;
      let timer = 0;
      const stuck = new Promise((_, no) => { timer = setTimeout(() => no(new Error('decoder stuck')), 8000); });
      try {
        const r = await Promise.race([it.next(), stuck]);
        if (r.done) { done = true; return null; }
        return r.value;
      } finally { clearTimeout(timer); }
    };
    const reader = {
      dead: false,
      async at(local) {
        if (reader.dead) return null;
        try {
          const want = first + local;
          if (!cur) cur = await pull();
          if (!next) next = await pull();
          while (next && next.timestamp <= want + 0.0005) { cur = next; next = await pull(); }
          return cur?.canvas || null;
        } catch { reader.dead = true; return null; }
      },
      async close() { try { await Promise.race([it.return?.(), new Promise((ok) => setTimeout(ok, 2000))]); } catch { /* done */ } input.dispose?.(); },
    };
    return reader;
  } catch { return null; }
}

/**
 * Make the finished video picture by picture: each clip is moved to the exact time of every frame, drawn, and
 * encoded on the phone (WebCodecs), with the pre-mixed sound, into an MP4. Nothing has to "play", so the phone's
 * playback rules (iPhone pauses muted videos it thinks are not shown, Low Power Mode, etc.) can't hold it at 0%.
 * Returns null when this phone has no video encoder (the caller then records while playing instead).
 */
export async function renderFrames(tl, { W, H, edit, job = {}, onProgress }) {
  if (!canMakeVideo()) return null;
  const total = tl.duration;
  const sound = await mixAudio(tl, total).catch(() => null);
  tl.pause();
  let at = -1; let reader = null; let lastPic = null;
  const snapFrom = (pic) => {
    const c = tl.snap;
    if (c.width !== tl.W || c.height !== tl.H) { c.width = tl.W; c.height = tl.H; }
    const x = c.getContext('2d');
    x.fillStyle = '#0F2060'; x.fillRect(0, 0, tl.W, tl.H);
    if (pic) drawCover(x, pic, 0, 0, tl.W, tl.H, { mirror: tl.mirror });
  };
  // picture-in-picture videos: each read from its own file in step with the main video
  const pips = (edit.texts || []).filter((x) => x.kind === 'pip');
  const pipReaders = new Map();
  const pipFrame = async (it, t) => {
    if (!it.isVideo) return it.el;
    const a = it.start ?? 0; const b = it.end ?? total;
    if (t < a || t > b) return null;
    const local = Math.min((it.offset || 0) + (t - a), Math.max(0, (it.el.duration || 0) - 0.04));
    if (!pipReaders.has(it)) pipReaders.set(it, await frameReader({ el: { _file: it.file }, start: it.offset || 0, end: (it.offset || 0) + (b - a) }, Math.ceil(W * 0.8), Math.ceil(H * 0.8)));
    const rd = pipReaders.get(it);
    const pic = rd ? await rd.at(local) : null;
    if (pic) return pic;
    await seekExact(it.el, local);
    return it.el;
  };
  const closePips = async () => { for (const rd of pipReaders.values()) await rd?.close(); pipReaders.clear(); };
  const reset = async () => { await reader?.close(); reader = null; at = -1; lastPic = null; await closePips(); };
  const draw = async (ctx, t) => {
    const { i, local } = tl.locate(Math.min(t, total - 0.001));
    const s = tl.segs[i];
    if (i !== at) {
      // a new clip: keep the previous clip's last picture for the transition
      if (at >= 0) { snapFrom(lastPic); tl.snapFor = at; }
      await reader?.close();
      reader = null;
      at = i;
      tl.idx = i;
      if (s.type === 'video') reader = await frameReader(s, ctx.canvas.width, ctx.canvas.height);
    }
    let pic;
    if (s.type === 'photo') { s.pt = local; pic = s.el; } else if (reader) pic = await reader.at(local);
    if (!pic && s.type === 'video') { await seekExact(s.el, Math.min(local, (s.srcDur || s.end) - 0.02)); pic = s.el; }
    lastPic = pic;
    const lt = Math.max(0, local - s.start) / s.speed;
    const trans = i > 0 && s.trans && s.trans.type !== 'none' && lt < s.trans.dur && tl.snapFor === i - 1
      ? { type: s.trans.type, p: lt / s.trans.dur, snap: tl.snap } : null;
    const kb = (s.type === 'photo' ? 1 + 0.08 * Math.min(1, lt / Math.max(0.1, tl.len(s))) : 1) * (s.zoom || 1);
    for (const it of pips) it.frame = await pipFrame(it, t);
    drawFrame(ctx, ctx.canvas.width, ctx.canvas.height, pic, t, { ...edit, trans, kb, duration: total });
  };
  try {
    const r = await makeVideo({ W, H, duration: total, draw, sound, fps: FPS, onProgress, job, reset });
    if (!r) { if (job.cancelled) return null; return null; }
    tl.lastExport = `${EDITOR_BUILD} ${r.info}`;
    return r.blob;
  } catch (e) {
    tl.lastExport = `${EDITOR_BUILD} ${e.info || e.message}`;
    throw e;
  } finally { await reader?.close(); await closePips(); }
}

/**
 * Make the finished video. The pictures are drawn while the clips play (muted) and recorded with MediaRecorder;
 * the sound is the pre-mixed track, started when the pictures start moving.
 */
export async function renderTimeline(tl, { W, H, edit, job = {}, onProgress }) {
  const type = pickRecorderType(['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4;codecs=avc1,mp4a', 'video/mp4']);
  if (!type) throw new Error('Video recording is not supported in this browser.');
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  const total0 = tl.duration;
  const sound = await mixAudio(tl, total0).catch(() => null);
  tl.silent = true;
  tl.musicEl?.pause();
  for (const s of tl.segs) tl.applyVolume(s);
  await tl.seekTo(0);
  let f = tl.frameInfo();
  syncPips(edit.texts || [], 0, false, true);
  drawFrame(ctx, W, H, f.src, 0, { ...edit, trans: f.trans, kb: f.kb, duration: total0 });
  const stream = new MediaStream([...canvas.captureStream(30).getVideoTracks(), ...tl.recDest.stream.getAudioTracks()]);
  const rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 2_200_000, audioBitsPerSecond: 128_000 });
  const chunks = [];
  rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  const prevEnd = tl.onEnd;
  const finished = new Promise((resolve) => { tl.onEnd = resolve; });
  let soundNode = null;
  const startSound = (at) => {
    if (!sound || soundNode) return;
    try { soundNode = tl.ac.createBufferSource(); soundNode.buffer = sound; soundNode.connect(tl.recDest); soundNode.start(0, Math.max(0, at)); } catch { /* no sound */ }
  };
  rec.start(500);
  await tl.play();
  let raf = 0;
  const total = tl.duration;
  let lastT = -1; let movedAt = performance.now(); let nudged = 0;
  // what the phone says about the clip, the sound and the recorder (shown only if making the video gets stuck)
  const diag = () => {
    const s = tl.current; const v = s?.el;
    const vi = s?.type === 'video' ? `t=${v.currentTime.toFixed(2)} paused=${v.paused} ready=${v.readyState} net=${v.networkState} err=${v.error?.code || 0} muted=${v.muted} inPage=${v.isConnected} ${v.videoWidth}x${v.videoHeight}` : 'photo';
    return [`${EDITOR_BUILD} · ${navigator.userAgent.match(/OS [\d_]+|Android [\d.]+|Chrome\/[\d]+|Version\/[\d.]+/g)?.join(' ') || ''}`,
      `clip ${tl.idx + 1}/${tl.segs.length}: ${vi}`, `sound=${tl.ac.state} mix=${sound ? sound.duration.toFixed(1) : 'none'} rec=${rec.state} ${type} codecs=${typeof VideoEncoder !== 'undefined' ? 'V' : '-'}${typeof AudioEncoder !== 'undefined' ? 'A' : '-'}`,
      `last error: ${tl.lastError || '-'}`].join('\n');
  };
  await new Promise((resolve) => {
    const loop = () => {
      if (job.cancelled) { resolve(); return; }
      tl.tick();
      f = tl.frameInfo();
      syncPips(edit.texts || [], f.t, tl.playing, true);
      drawFrame(ctx, W, H, f.src, f.t, { ...edit, trans: f.trans, kb: f.kb, duration: total });
      onProgress?.(Math.min(1, f.t / total));
      // watchdog: the video should move on; if it doesn't, start it again, then ask for a tap
      const now = performance.now();
      if (f.t > lastT + 0.01) { if (lastT < 0 || !soundNode) startSound(f.t); lastT = f.t; movedAt = now; nudged = 0; job.onStall?.(false); } else if (now - movedAt > 1200 && !tl.advancing) {
        if (nudged < 3 && now - movedAt > 1200 * (nudged + 1)) { nudged++; if (tl.playing) tl.startCurrent(); else tl.play(); }
        if (now - movedAt > 3500) job.onStall?.(true, diag());
      }
      raf = requestAnimationFrame(loop);
    };
    loop();
    finished.then(resolve);
  });
  cancelAnimationFrame(raf);
  tl.pause();
  try { soundNode?.stop(); } catch { /* ended */ }
  const stopped = new Promise((resolve) => { rec.onstop = resolve; });
  rec.stop();
  await stopped;
  tl.silent = false;
  for (const s of tl.segs) tl.applyVolume(s);
  tl.setMusicVolume(tl.musicVol);
  tl.onEnd = prevEnd;
  if (job.cancelled) return null;
  onProgress?.(1);
  return new Blob(chunks, { type: type.split(';')[0] });
}
