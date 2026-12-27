// Hum to Beat, the song maker: from the notes someone hummed it finds the key, puts the tune in time, picks
// chords that fit the tune bar by bar, and plays a full arrangement (drums, bass, chords, the tune on an
// instrument) around it. The person's own voice is tuned to the right notes and moved onto the beat, so the
// voice and the music match. Everything is made on the phone with Web Audio (rendered offline).
import { RATE, normalise, timeStretch, pitchShift } from './voice-fx.js';
import { kick, snare, hat, tone, noiseBuffer } from './beats.js';

const Off = () => window.OfflineAudioContext || window.webkitOfflineAudioContext;
const hz = (m) => 440 * 2 ** ((m - 69) / 12);
export const NOTE_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const pcOf = (m) => ((Math.round(m) % 12) + 12) % 12;

export const INSTRUMENTS = [
  { id: 'piano', name: 'Piano', emoji: '🎹' },
  { id: 'guitar', name: 'Guitar', emoji: '🎸' },
  { id: 'flute', name: 'Flute', emoji: '🪈' },
  { id: 'strings', name: 'Strings', emoji: '🎻' },
  { id: 'synth', name: 'Synth', emoji: '🎛️' },
  { id: 'marimba', name: 'Marimba', emoji: '🪘' },
  { id: 'whistle', name: 'Whistle', emoji: '😗' },
  { id: 'musicbox', name: 'Music box', emoji: '🎶' },
];

// ---------------------------------------------------------------- key, time and chords
const MAJ = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MIN = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];
/** The key of a tune (Krumhansl-Schmuckler): { tonic: 0..11, minor }. */
export function findKey(notes) {
  const h = new Array(12).fill(0);
  for (const n of notes) h[pcOf(n.midi)] += Math.max(0.05, n.dur);
  if (!h.some(Boolean)) return { tonic: 0, minor: false };
  const corr = (prof, k) => {
    const mx = h.reduce((a, b) => a + b, 0) / 12; const mp = prof.reduce((a, b) => a + b, 0) / 12;
    let s = 0; let sx = 0; let sp = 0;
    for (let i = 0; i < 12; i++) { const x = h[(i + k) % 12] - mx; const p = prof[i] - mp; s += x * p; sx += x * x; sp += p * p; }
    return s / Math.sqrt(sx * sp || 1);
  };
  let best = { tonic: 0, minor: false, r: -2 };
  for (let k = 0; k < 12; k++) for (const minor of [false, true]) { const r = corr(minor ? MIN : MAJ, k); if (r > best.r) best = { tonic: k, minor, r }; }
  return { tonic: best.tonic, minor: best.minor };
}
export const keyName = (key) => `${NOTE_NAMES[key.tonic]} ${key.minor ? 'minor' : 'major'}`;
const scaleOf = (key) => (key.minor ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11]).map((x) => (x + key.tonic) % 12);

/**
 * Put hummed notes in time (eighth notes of the beat) and in tune (the key of the tune; or the beat's key if
 * given), in a comfortable range for the instrument. Returns [{ t, dur, midi, vmidi, rawT, rawDur, pitch }],
 * starting after one bar. vmidi is the right note in the singer's own range (to tune the voice).
 */
export function fitNotes(notes, beat, key = null) {
  if (!notes.length) return [];
  key ||= findKey(notes);
  const step = 60 / beat.bpm / 2; const bar = (60 / beat.bpm) * 4;
  const scale = scaleOf(key);
  const snap = (m) => { const r = Math.round(m); let best = r; let bd = 99; for (let d = -2; d <= 2; d++) if (scale.includes(pcOf(r + d)) && Math.abs(r + d - m) < bd) { bd = Math.abs(r + d - m); best = r + d; } return best; };
  const sorted = notes.map((n) => n.midi).sort((a, b) => a - b); const mid = sorted[Math.floor(sorted.length / 2)];
  const shift = Math.round((76 - mid) / 12) * 12; // the instrument plays around E5
  const t0 = notes[0].t;
  const out = [];
  for (const n of notes) {
    const t = bar + Math.round((n.t - t0) / step) * step;
    const dur = Math.max(step, Math.round(n.dur / step) * step);
    const vmidi = snap(n.pitch ?? n.midi);
    const last = out.at(-1);
    if (last && t <= last.t) { if (n.dur > last.rawDur) Object.assign(last, { midi: vmidi + shift, vmidi, rawT: n.t, rawDur: n.dur, pitch: n.pitch ?? n.midi }); continue; }
    if (last && last.t + last.dur > t) last.dur = t - last.t;
    out.push({ t, dur, midi: vmidi + shift, vmidi, rawT: n.t, rawDur: n.dur, pitch: n.pitch ?? n.midi });
  }
  return out;
}

/** The chords of the key: [{ root (pitch class), q: 'maj'|'min', degree }]. */
function diatonic(key) {
  const m = key.minor
    ? [[0, 'min', 'i'], [3, 'maj', 'III'], [5, 'min', 'iv'], [7, 'maj', 'V'], [8, 'maj', 'VI'], [10, 'maj', 'VII']]
    : [[0, 'maj', 'I'], [2, 'min', 'ii'], [4, 'min', 'iii'], [5, 'maj', 'IV'], [7, 'maj', 'V'], [9, 'min', 'vi']];
  return m.map(([d, q, degree]) => ({ root: (key.tonic + d) % 12, q, degree }));
}
const chordPcs = (c) => [c.root, (c.root + (c.q === 'min' ? 3 : 4)) % 12, (c.root + 7) % 12];
export const chordName = (c) => `${NOTE_NAMES[c.root]}${c.q === 'min' ? 'm' : ''}`;

/** One chord per bar that fits the notes of that bar (and moves like real songs do). */
export function pickChords(notes, key, bars, barLen, start) {
  const cs = diatonic(key); const out = [];
  const fallback = key.minor ? [0, 4, 1, 3] : [0, 4, 5, 3]; // i-VI-III-VII ... / I-V-vi-IV
  for (let b = 0; b < bars; b++) {
    const a = start + b * barLen; const e = a + barLen;
    const inBar = notes.filter((n) => n.t < e && n.t + n.dur > a);
    let best = null; let bs = -Infinity;
    cs.forEach((c, i) => {
      const pcs = chordPcs(c);
      let s = 0;
      for (const n of inBar) {
        const w = Math.min(e, n.t + n.dur) - Math.max(a, n.t);
        const strong = Math.abs(((n.t - a) / (barLen / 4)) % 1) < 0.01 ? 1.5 : 1;
        s += (pcs.includes(pcOf(n.midi)) ? 2 : -0.6) * w * strong;
      }
      if (!inBar.length) s = i === fallback[b % 4] ? 1 : 0;
      if (b === 0 && i === 0) s += 0.5; // start at home
      if (bars >= 4 && b === bars - 1 && i === 0) s += 0.4; // and end there
      const prev = out.at(-1);
      if (prev && prev === c) s -= 0.9 * (out.length > 1 && out.at(-2) === c ? 2 : 1) * Math.max(0.4, barLen / 2); // keep moving, like real songs
      if (prev && i === 4 && prev.degree === 'IV') s += 0.2; // IV -> V
      if (prev && i === 0 && prev.degree === 'V') s += 0.3; // V -> I
      if (s > bs) { bs = s; best = c; }
    });
    out.push(best);
  }
  return out;
}

// ---------------------------------------------------------------- instruments
function pluck(ctx, f, dur) {
  // Karplus-Strong string
  const len = Math.ceil((dur + 0.9) * ctx.sampleRate); const b = ctx.createBuffer(1, len, ctx.sampleRate); const d = b.getChannelData(0);
  const p = Math.max(2, Math.round(ctx.sampleRate / f)); const ring = new Float32Array(p);
  for (let i = 0; i < p; i++) ring[i] = Math.random() * 2 - 1;
  let idx = 0;
  for (let i = 0; i < len; i++) { const a = ring[idx]; const nx = ring[(idx + 1) % p]; ring[idx] = 0.996 * 0.5 * (a + nx); d[i] = a * 0.5; idx = (idx + 1) % p; }
  return b;
}
/** Play notes on an instrument into `bus`. */
export function playNotes(ctx, bus, notes, inst, level = 1) {
  for (const n of notes) {
    const f = hz(n.midi); const t = n.t; const end = t + n.dur;
    const g = ctx.createGain(); g.connect(bus); g.gain.setValueAtTime(0, t);
    const L = level * (n.vel ?? 1);
    if (inst === 'guitar') {
      const s = ctx.createBufferSource(); s.buffer = pluck(ctx, f, n.dur);
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 3200;
      s.connect(lp).connect(g); g.gain.linearRampToValueAtTime(0.9 * L, t + 0.005); g.gain.setTargetAtTime(0, end + 0.15, 0.25); s.start(t); continue;
    }
    const oscs = [];
    const add = (type, mult, lv, detune = 0) => { const o = ctx.createOscillator(); o.type = type; o.frequency.value = f * mult; o.detune.value = detune; const og = ctx.createGain(); og.gain.value = lv; o.connect(og).connect(g); oscs.push(o); return o; };
    let tail = 1.6;
    if (inst === 'piano') {
      add('triangle', 1, 0.6); add('sine', 2, 0.22); add('sine', 3, 0.06);
      g.gain.linearRampToValueAtTime(0.75 * L, t + 0.006); g.gain.exponentialRampToValueAtTime(0.25 * L + 1e-4, t + 0.35); g.gain.setTargetAtTime(0.0001, Math.max(t + 0.36, end), 0.18);
    } else if (inst === 'flute' || inst === 'whistle') {
      const o = add('sine', inst === 'whistle' ? 2 : 1, 0.75); add('sine', inst === 'whistle' ? 4 : 2, 0.06);
      const lfo = ctx.createOscillator(); lfo.frequency.value = 5.2; const lg = ctx.createGain(); lg.gain.value = f * 0.006; lfo.connect(lg).connect(o.frequency); lfo.start(t); lfo.stop(end + 0.4);
      g.gain.linearRampToValueAtTime(0.6 * L, t + 0.06); g.gain.setValueAtTime(0.6 * L, Math.max(t + 0.06, end - 0.04)); g.gain.setTargetAtTime(0.0001, end, 0.06);
      tail = 0.6;
    } else if (inst === 'strings') {
      add('sawtooth', 1, 0.3, -9); add('sawtooth', 1, 0.3, 9); add('sawtooth', 0.5, 0.12);
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 2200; g.disconnect(); g.connect(lp).connect(bus);
      g.gain.linearRampToValueAtTime(0.5 * L, t + 0.12); g.gain.setValueAtTime(0.5 * L, Math.max(t + 0.12, end - 0.05)); g.gain.setTargetAtTime(0.0001, end, 0.2);
    } else if (inst === 'synth') {
      add('sawtooth', 1, 0.35, -7); add('sawtooth', 1, 0.35, 7); add('square', 0.5, 0.15);
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.setValueAtTime(400, t); lp.frequency.linearRampToValueAtTime(2600, t + 0.08); lp.frequency.setTargetAtTime(1200, t + 0.1, 0.2);
      g.disconnect(); g.connect(lp).connect(bus);
      g.gain.linearRampToValueAtTime(0.5 * L, t + 0.01); g.gain.setValueAtTime(0.45 * L, Math.max(t + 0.02, end - 0.03)); g.gain.setTargetAtTime(0.0001, end, 0.05);
    } else if (inst === 'marimba') {
      add('sine', 1, 0.7); add('sine', 4, 0.12); add('sine', 10, 0.03);
      g.gain.linearRampToValueAtTime(0.8 * L, t + 0.003); g.gain.setTargetAtTime(0.0001, t + 0.01, 0.16);
      tail = 0.8;
    } else { // music box / bell
      add('sine', 2, 0.55); add('sine', 4, 0.12); add('triangle', 1, 0.15);
      g.gain.linearRampToValueAtTime(0.7 * L, t + 0.003); g.gain.setTargetAtTime(0.0001, t + 0.01, 0.35);
    }
    for (const o of oscs) { o.start(t); o.stop(end + tail); }
  }
}

// ---------------------------------------------------------------- the band
function drums(ctx, bus, style, t0, spb, noise, full) {
  const st = style;
  if (st === 'ambient') return;
  for (let b = 0; b < 4; b++) {
    const t = t0 + b * spb;
    if (st === 'dance') { kick(ctx, bus, t, 0.95); hat(ctx, bus, t + spb / 2, noise, 0.16, 0.09); if (b % 2) snare(ctx, bus, t, noise, full ? 0.55 : 0.35); continue; }
    if (st === 'trap') {
      if (b === 0) kick(ctx, bus, t, 1); if (b === 1) kick(ctx, bus, t + spb / 2, 0.8); if (b === 2) { snare(ctx, bus, t, noise, 0.6); } if (b === 3 && full) kick(ctx, bus, t - spb / 4, 0.7);
      for (let i = 0; i < 4; i++) hat(ctx, bus, t + i * spb / 4, noise, i % 2 ? 0.05 : 0.09, 0.03);
      continue;
    }
    if (st === 'ballad' || st === 'scary') { if (b === 0) kick(ctx, bus, t, 0.45); if (b === 2 && full) snare(ctx, bus, t, noise, 0.18); hat(ctx, bus, t, noise, 0.04); continue; }
    if (st === 'rock') { kick(ctx, bus, t, b % 2 ? 0.6 : 1); if (b % 2) snare(ctx, bus, t, noise, 0.65); hat(ctx, bus, t, noise, 0.13); hat(ctx, bus, t + spb / 2, noise, 0.11); continue; }
    // pop / lofi / synth / epic / cute
    const swing = st === 'lofi' ? spb * 0.08 : 0;
    if (b % 2 === 0) kick(ctx, bus, t, st === 'cute' ? 0.6 : 0.9);
    if (st === 'pop' && b === 2) kick(ctx, bus, t + spb / 2, 0.5);
    if (st === 'epic' && b === 3) kick(ctx, bus, t + spb / 2, 0.7);
    if (b % 2 === 1 && (full || st !== 'lofi')) snare(ctx, bus, t, noise, st === 'lofi' ? 0.3 : st === 'cute' ? 0.3 : 0.5);
    hat(ctx, bus, t, noise, st === 'lofi' ? 0.06 : 0.1);
    if (full || st === 'synth') hat(ctx, bus, t + spb / 2 + swing, noise, 0.07, 0.04);
  }
}
function crash(ctx, bus, t, noise) {
  const n = ctx.createBufferSource(); n.buffer = noise; n.loop = true;
  const f = ctx.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = 5000;
  const g = ctx.createGain(); g.gain.setValueAtTime(0.18, t); g.gain.exponentialRampToValueAtTime(0.001, t + 1.6);
  n.connect(f).connect(g).connect(bus); n.start(t); n.stop(t + 1.7);
}
function bassAndChords(ctx, bus, style, chord, t0, spb, full, beats = 4) {
  const root = chord.root;
  const bassM = 36 + ((root - 36 + 120) % 12); // C2..B2
  const pcs = chordPcs(chord);
  // a close voicing around middle C
  const voicing = pcs.map((pc) => 55 + ((pc - 55 + 120) % 12)).sort((a, b) => a - b);
  const bar = spb * beats;
  const inside = (b) => b < beats - 0.01;
  if (style === 'trap') { tone(ctx, bus, t0, hz(bassM), spb * Math.min(1.5, beats), { type: 'sine', level: 0.24, attack: 0.01 }); if (inside(2.5)) tone(ctx, bus, t0 + spb * 2.5, hz(bassM), spb, { type: 'sine', level: 0.2, attack: 0.01 }); }
  else if (style === 'ballad' || style === 'ambient' || style === 'scary') tone(ctx, bus, t0, hz(bassM), bar, { type: 'sine', level: 0.14, attack: 0.03 });
  else if (style === 'dance') for (let i = 0; i < beats; i++) tone(ctx, bus, t0 + i * spb + spb / 2, hz(bassM + 12), spb * 0.45, { type: 'sawtooth', level: 0.12, cutoff: 600 });
  else if (style === 'rock') for (let i = 0; i < beats * 2; i++) tone(ctx, bus, t0 + i * spb / 2, hz(bassM), spb * 0.45, { type: 'sawtooth', level: 0.12, cutoff: 500 });
  else {
    const pat = beats === 4 ? [[0, 0, 0.9], [1.5, 0, 0.5], [2, 0, 0.8], [3.5, 7, 0.6]] : [[0, 0, 0.9], [1.5, 7, 0.45]];
    for (const [b, iv, d] of pat) tone(ctx, bus, t0 + b * spb, hz(bassM + iv), spb * d, { type: 'sawtooth', level: 0.12, cutoff: 420 });
  }
  // chords: a soft pad all bar, and (pop, lofi, rock, cute) short stabs / (ballad, synth) an arpeggio
  const padType = style === 'synth' ? 'sawtooth' : style === 'lofi' || style === 'ambient' ? 'sine' : 'triangle';
  for (const m of voicing) tone(ctx, bus, t0, hz(m), bar, { type: padType, level: full ? 0.045 : 0.035, attack: 0.15, cutoff: style === 'synth' ? 1500 : 0 });
  if (['pop', 'lofi', 'rock', 'cute', 'epic', 'dance'].includes(style)) {
    for (const b of [0.5, 1.5, 2.5, 3.5].filter(inside)) for (const m of voicing) tone(ctx, bus, t0 + b * spb, hz(m + 12), spb * 0.3, { type: 'triangle', level: 0.03, attack: 0.005 });
  } else if (style === 'ballad' || style === 'synth') {
    for (let i = 0; i < beats * 2; i++) tone(ctx, bus, t0 + i * spb / 2, hz(voicing[i % 3] + 12), spb * 0.6, { type: style === 'synth' ? 'square' : 'triangle', level: 0.03, attack: 0.005 });
  }
}

// ---------------------------------------------------------------- the voice, in tune and in time
export function voiceTrack(hum, melody, offset, total, shiftFor = (n) => n.vmidi - n.pitch) {
  const src = hum.getChannelData(0); const sr = hum.sampleRate;
  const out = new Float32Array(Math.ceil(total * sr));
  for (const n of melody) {
    const a = Math.max(0, Math.floor((n.rawT - 0.03) * sr)); const b = Math.min(src.length, Math.ceil((n.rawT + n.rawDur + 0.05) * sr));
    if (b - a < sr * 0.04) continue;
    let seg = src.slice(a, b);
    const semi = shiftFor(n);
    if (Math.abs(semi) > 0.05) seg = pitchShift(seg, semi);
    const want = n.dur + 0.06; const f = Math.min(2.5, Math.max(0.5, (want * sr) / seg.length));
    if (Math.abs(f - 1) > 0.04) seg = timeStretch(seg, f);
    const fadeIn = Math.floor(sr * 0.012); const fadeOut = Math.floor(sr * 0.04);
    const start = Math.floor((offset + n.t - 0.03) * sr);
    for (let i = 0; i < seg.length; i++) {
      const j = start + i; if (j < 0 || j >= out.length) continue;
      const env = Math.min(1, i / fadeIn, (seg.length - i) / fadeOut);
      out[j] += seg[i] * env;
    }
  }
  return out;
}
/** A third (or so) above, in the key: for a second voice. */
function harmonyOf(n, key) {
  const scale = scaleOf(key);
  let m = n.vmidi + 1; let steps = 0;
  while (steps < 2 && m < n.vmidi + 6) { if (scale.includes(pcOf(m))) steps++; if (steps < 2) m++; }
  return m;
}

/**
 * The finished song: { buffer, notes (for the picture), chords [{ t, dur, name }], key, length }.
 * raw: the notes from humToNotes. hum: the recording. keepVoice: the voice tuned into the song.
 */
export async function renderSong({ raw, hum, beat, inst, keepVoice = true }) {
  const key = findKey(raw);
  const melody = fitNotes(raw, beat, key);
  if (!melody.length) return null;
  const spb = 60 / beat.bpm; const bar = spb * 4;
  const last = melody.at(-1);
  const M = Math.max(1, Math.ceil((last.t + last.dur - bar) / bar - 1e-6)); // bars the tune takes
  const twice = (M * 2 + 2) * bar <= 46;
  const passes = twice ? [bar, bar + M * bar] : [bar];
  const length = (passes.length * M + 2) * bar;
  const ctx = new (Off())(2, Math.ceil(length * RATE), RATE);
  const noise = noiseBuffer(ctx);
  const master = ctx.createDynamicsCompressor(); master.threshold.value = -14; master.ratio.value = 3;
  const out = ctx.createGain(); out.gain.value = 0.9; master.connect(out).connect(ctx.destination);
  const band = ctx.createGain(); band.gain.value = 0.85; band.connect(master);
  if (beat.style === 'lofi') { band.disconnect(); const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 3400; band.connect(lp).connect(master); }
  // a room for the lead and the voice
  const room = ctx.createConvolver(); const irLen = Math.floor(RATE * 1.8); const ir = ctx.createBuffer(2, irLen, RATE);
  for (let c = 0; c < 2; c++) { const d = ir.getChannelData(c); for (let i = 0; i < irLen; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / irLen) ** 3.2; }
  room.buffer = ir; const roomOut = ctx.createGain(); roomOut.gain.value = 0.22; room.connect(roomOut).connect(master);

  const melodyLocal = melody.map((n) => ({ ...n, t: n.t - bar })); // relative to the start of the tune
  // short tunes get two chords a bar (so the music still moves), longer ones one a bar
  const per = M <= 2 ? 2 : 1; const unit = bar / per;
  const chordsLocal = pickChords(melodyLocal, key, M * per, unit, 0);
  const chords = [];
  // intro bar: drums + the first chord
  drums(ctx, band, beat.style, 0, spb, noise, false);
  for (let k = 0; k < per; k++) {
    const c = chordsLocal[k % chordsLocal.length];
    bassAndChords(ctx, band, beat.style, c, k * unit, spb, false, 4 / per);
    chords.push({ t: k * unit, dur: unit, name: chordName(c) });
  }
  passes.forEach((off, p) => {
    const full = p > 0 || !twice;
    if (p > 0) crash(ctx, band, off, noise);
    for (let b = 0; b < M; b++) {
      const t0 = off + b * bar;
      drums(ctx, band, beat.style, t0, spb, noise, full);
      for (let k = 0; k < per; k++) {
        const c = chordsLocal[b * per + k];
        bassAndChords(ctx, band, beat.style, c, t0 + k * unit, spb, full, 4 / per);
        chords.push({ t: t0 + k * unit, dur: unit, name: chordName(c) });
      }
    }
    // the tune on the instrument (quieter under the voice; an octave of sparkle on the second time)
    const lead = ctx.createGain(); lead.gain.value = keepVoice ? 0.55 : 1; lead.connect(master); lead.connect(room);
    playNotes(ctx, lead, melodyLocal.map((n) => ({ ...n, t: n.t + off })), inst);
    if (p > 0) { const sp = ctx.createGain(); sp.gain.value = 0.18; sp.connect(master); playNotes(ctx, sp, melodyLocal.map((n) => ({ ...n, t: n.t + off, midi: n.midi + 12 })), 'musicbox'); }
  });
  // ending: home chord, held
  const endT = (passes.length * M + 1) * bar;
  const home = diatonic(key)[0];
  bassAndChords(ctx, band, 'ambient', home, endT, spb, true);
  kick(ctx, band, endT, 0.8); crash(ctx, band, endT, noise);
  chords.push({ t: endT, dur: bar, name: chordName(home) });
  // the voice: tuned to the right notes and put on the beat, with a second voice on the second time
  if (keepVoice && hum) {
    const sr = hum.sampleRate;
    const vt = new Float32Array(Math.ceil(length * sr));
    passes.forEach((off, p) => {
      const v = voiceTrack(hum, melodyLocal, off, length);
      for (let i = 0; i < v.length; i++) vt[i] += v[i];
      if (p > 0) {
        const h2 = voiceTrack(hum, melodyLocal, off, length, (n) => harmonyOf(n, key) - n.pitch);
        for (let i = 0; i < h2.length; i++) vt[i] += h2[i] * 0.4;
      }
    });
    let pk = 0; for (let i = 0; i < vt.length; i++) pk = Math.max(pk, Math.abs(vt[i]));
    if (pk > 1e-4) for (let i = 0; i < vt.length; i++) vt[i] *= 0.8 / pk;
    const vb = new AudioBuffer({ length: vt.length, numberOfChannels: 1, sampleRate: sr });
    vb.copyToChannel(vt, 0);
    const vs = ctx.createBufferSource(); vs.buffer = vb;
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 110;
    const pres = ctx.createBiquadFilter(); pres.type = 'peaking'; pres.frequency.value = 3000; pres.gain.value = 3;
    const vg = ctx.createGain(); vg.gain.value = 1.05;
    vs.connect(hp).connect(pres).connect(vg); vg.connect(master); vg.connect(room);
    // a short echo on the beat (an eighth note), like on records
    const dl = ctx.createDelay(2); dl.delayTime.value = spb / 2; const fb = ctx.createGain(); fb.gain.value = 0.22; const dw = ctx.createGain(); dw.gain.value = 0.16;
    vg.connect(dl); dl.connect(fb).connect(dl); dl.connect(dw).connect(master);
    vs.start(0);
  }
  out.gain.setValueAtTime(0.9, length - bar * 0.5); out.gain.linearRampToValueAtTime(0, length);
  const buffer = normalise(await ctx.startRendering(), 0.9);
  const notes = passes.flatMap((off) => melodyLocal.map((n) => ({ ...n, t: n.t + off })));
  return { buffer, notes, chords, key, length };
}
