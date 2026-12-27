// Sound tools for Voice only and Hum to Beat, all on the phone: record the microphone, read a recording into
// a stereo 48 kHz buffer, change the voice (Web Audio, rendered offline), measure loudness for the moving
// waves, find the notes someone hums, and write WAV files.
import { pickRecorderType } from '../views/live.js';

export const RATE = 48000;
const Off = () => window.OfflineAudioContext || window.webkitOfflineAudioContext;

/** Start recording the microphone. Resolves { stop(): Promise<Blob>, cancel(), level(): 0..1 }. */
export async function recordMic() {
  const type = pickRecorderType(['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm', 'audio/ogg;codecs=opus']);
  if (!type || !navigator.mediaDevices?.getUserMedia) throw new Error("Recording sound isn't supported in this browser.");
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }); } catch (e) {
    throw new Error(e?.name === 'NotAllowedError' ? 'The microphone is off for Vemy. iPhone: Settings > Apps > Safari > Microphone > Allow. Android: tap the lock next to the address > Permissions > Microphone.' : `The microphone could not be opened (${e?.name || 'unknown'}).`);
  }
  const chunks = [];
  const rec = new MediaRecorder(stream, { mimeType: type, audioBitsPerSecond: 128_000 });
  rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  // live level for the meter
  let analyser = null; let ac = null; const buf = new Float32Array(1024);
  try { ac = new (window.AudioContext || window.webkitAudioContext)(); analyser = ac.createAnalyser(); analyser.fftSize = 1024; ac.createMediaStreamSource(stream).connect(analyser); } catch { analyser = null; }
  rec.start(250);
  const end = () => { stream.getTracks().forEach((t) => t.stop()); ac?.close().catch(() => {}); };
  return {
    level() { if (!analyser) return 0; analyser.getFloatTimeDomainData(buf); let s = 0; for (const v of buf) s += v * v; return Math.min(1, Math.sqrt(s / buf.length) * 4); },
    stop() { return new Promise((resolve) => { rec.onstop = () => { end(); resolve(new Blob(chunks, { type: type.split(';')[0] })); }; rec.stop(); }); },
    cancel() { rec.onstop = null; try { rec.stop(); } catch { /* stopped */ } end(); },
  };
}

/** Read any recording / audio file into a stereo 48 kHz AudioBuffer (max `max` seconds). */
export async function decodeSound(blob, max = 60) {
  const raw = await blob.arrayBuffer();
  const dec = await new (Off())(2, RATE, RATE).decodeAudioData(raw);
  const len = Math.max(1, Math.ceil(Math.min(dec.duration, max) * RATE));
  const off = new (Off())(2, len, RATE);
  const n = off.createBufferSource(); n.buffer = dec; n.connect(off.destination); n.start(0);
  return off.startRendering();
}

/** Trim silence at both ends (keeps a little air). */
export function trimSilence(buf, threshold = 0.012) {
  const d = buf.getChannelData(0); const win = 480;
  let a = 0; let b = d.length;
  const loud = (i) => { let s = 0; for (let k = i; k < Math.min(d.length, i + win); k++) s += Math.abs(d[k]); return s / win > threshold; };
  while (a < d.length && !loud(a)) a += win;
  while (b > a && !loud(Math.max(0, b - win))) b -= win;
  a = Math.max(0, a - RATE * 0.15); b = Math.min(d.length, b + RATE * 0.25);
  if (b - a < RATE * 0.3) return buf;
  const out = new AudioBuffer({ length: b - a, numberOfChannels: buf.numberOfChannels, sampleRate: buf.sampleRate });
  for (let c = 0; c < buf.numberOfChannels; c++) out.copyToChannel(buf.getChannelData(c).subarray(a, b), c);
  return out;
}

// Voice changers like the ones in TikTok, CapCut and Snapchat. Higher / lower voices keep their speed
// (the pitch is moved with a time-stretch + resample, so words are not faster or slower).
export const VOICES = [
  { id: 'normal', name: 'Normal', emoji: '🙂' },
  { id: 'chipmunk', name: 'Chipmunk', emoji: '🐿️' },
  { id: 'helium', name: 'Helium', emoji: '🎈' },
  { id: 'elf', name: 'Elf', emoji: '🧝' },
  { id: 'baby', name: 'Baby', emoji: '👶' },
  { id: 'cartoon', name: 'Cartoon', emoji: '🐥' },
  { id: 'trickster', name: 'Trickster', emoji: '🃏' },
  { id: 'deep', name: 'Giant', emoji: '👹' },
  { id: 'baritone', name: 'Baritone', emoji: '🎩' },
  { id: 'monster', name: 'Monster', emoji: '👾' },
  { id: 'demon', name: 'Demon', emoji: '😈' },
  { id: 'robot', name: 'Robot', emoji: '🤖' },
  { id: 'alien', name: 'Alien', emoji: '👽' },
  { id: 'synth', name: 'Synth', emoji: '🎹' },
  { id: 'electronic', name: 'Electronic', emoji: '⚡' },
  { id: 'echo', name: 'Echo', emoji: '🔁' },
  { id: 'hall', name: 'Big Hall', emoji: '🏛️' },
  { id: 'cave', name: 'Cave', emoji: '🕳️' },
  { id: 'stadium', name: 'Stadium', emoji: '🏟️' },
  { id: 'mic', name: 'Karaoke Mic', emoji: '🎤' },
  { id: 'choir', name: 'Choir', emoji: '👥' },
  { id: 'underwater', name: 'Underwater', emoji: '🌊' },
  { id: 'megaphone', name: 'Megaphone', emoji: '📢' },
  { id: 'radio', name: 'Old Radio', emoji: '📻' },
  { id: 'phone', name: 'Phone Call', emoji: '📞' },
  { id: 'lofi', name: 'Lo-fi', emoji: '📼' },
  { id: 'lowbattery', name: 'Low Battery', emoji: '🪫' },
  { id: 'vibrato', name: 'Vibrato', emoji: '〰️' },
  { id: 'shiver', name: 'Shiver', emoji: '🥶' },
  { id: 'drunk', name: 'Wobbly', emoji: '🥴' },
  { id: 'ghost', name: 'Ghost', emoji: '👻' },
];

function impulse(ctx, seconds = 2.4, decay = 3) {
  const len = Math.floor(ctx.sampleRate * seconds);
  const b = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let c = 0; c < 2; c++) { const d = b.getChannelData(c); for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len) ** decay; }
  return b;
}
function crunch(amount = 6) {
  const n = 1024; const curve = new Float32Array(n);
  for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1; curve[i] = Math.tanh(x * amount) / Math.tanh(amount); }
  return curve;
}
function steps(levels = 12) {
  const n = 2048; const curve = new Float32Array(n);
  for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1; curve[i] = Math.round(x * levels) / levels; }
  return curve;
}

/**
 * Stretch a sound in time without changing its pitch (WSOLA: overlapping windows, each one placed where it
 * lines up best with the last, so the result stays smooth). factor 2 = twice as long.
 */
export function timeStretch(x, factor) {
  const N = 2048; const Hs = N / 2; const Ha = Hs / factor; const tol = 384;
  const outLen = Math.ceil(x.length * factor) + N;
  const out = new Float32Array(outLen); const norm = new Float32Array(outLen);
  const win = new Float32Array(N); for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
  let prev = 0; // input position of the last window used
  for (let k = 0; ; k++) {
    const target = Math.round(k * Ha);
    if (target + N >= x.length) break;
    let pos = target;
    if (k > 0) {
      // the natural continuation of the last window, compared (every 4th sample) with nearby candidates
      const nat = prev + Hs; let best = -Infinity;
      for (let d = -tol; d <= tol; d += 4) {
        const c = target + d; if (c < 0 || c + N >= x.length) continue;
        let s = 0; for (let i = 0; i < Hs; i += 4) s += (x[nat + i] || 0) * x[c + i];
        if (s > best) { best = s; pos = c; }
      }
    }
    const o = k * Hs;
    for (let i = 0; i < N; i++) { out[o + i] += x[pos + i] * win[i]; norm[o + i] += win[i]; }
    prev = pos;
  }
  for (let i = 0; i < outLen; i++) if (norm[i] > 1e-3) out[i] /= norm[i];
  return out.subarray(0, Math.ceil(x.length * factor));
}
/** Move the pitch by `semi` semitones, keeping the length. */
export function pitchShift(x, semi) {
  if (!semi) return x;
  const r = 2 ** (semi / 12);
  const st = timeStretch(x, r);
  const out = new Float32Array(x.length);
  for (let i = 0; i < out.length; i++) { const p = i * r; const j = Math.floor(p); const f = p - j; out[i] = (st[j] || 0) * (1 - f) + (st[j + 1] || 0) * f; }
  return out;
}
const SEMI = { chipmunk: 7, helium: 12, elf: 5, baby: 9, cartoon: 6, deep: -7, baritone: -4, monster: -10, demon: -12, ghost: 3, choir: 0 };

/** Change a voice. Returns a new stereo AudioBuffer (same length, plus an echo tail for some). */
export async function applyVoice(buf, id) {
  if (id === 'normal' || !VOICES.some((v) => v.id === id)) return buf;
  // 1. the pitch (keeps the speed)
  let src0 = buf;
  if (SEMI[id]) {
    const mono = new Float32Array(buf.length);
    for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); for (let i = 0; i < d.length; i++) mono[i] += d[i] / buf.numberOfChannels; }
    const shifted = pitchShift(mono, SEMI[id]);
    src0 = new AudioBuffer({ length: shifted.length, numberOfChannels: 2, sampleRate: buf.sampleRate });
    src0.copyToChannel(shifted, 0); src0.copyToChannel(shifted, 1);
  }
  // 2. the sound of the room / device
  const rate = id === 'lowbattery' ? 0.8 : 1;
  const tail = { hall: 2, cave: 3, stadium: 2.5, echo: 2, demon: 1.5, ghost: 2.5, mic: 1, choir: 0.6 }[id] || (['robot', 'alien', 'synth'].includes(id) ? 0.2 : 0);
  const len = Math.ceil((src0.duration / rate + tail) * RATE);
  const ctx = new (Off())(2, len, RATE);
  const src = ctx.createBufferSource(); src.buffer = src0;
  if (id === 'lowbattery') { src.playbackRate.setValueAtTime(1, 0); src.playbackRate.linearRampToValueAtTime(0.6, src0.duration / rate); }
  const out = ctx.createGain(); out.connect(ctx.destination);
  const reverb = (seconds, decay, wetV, dryV, input = src) => {
    const conv = ctx.createConvolver(); conv.buffer = impulse(ctx, seconds, decay);
    const wet = ctx.createGain(); wet.gain.value = wetV; const dry = ctx.createGain(); dry.gain.value = dryV;
    input.connect(dry).connect(out); input.connect(conv).connect(wet).connect(out);
  };
  const delayLine = (time, fbV, wetV, input = src) => {
    const d = ctx.createDelay(5); d.delayTime.value = time; const fb = ctx.createGain(); fb.gain.value = fbV; const w = ctx.createGain(); w.gain.value = wetV;
    input.connect(d); d.connect(fb).connect(d); d.connect(w).connect(out);
  };
  // pitch that moves up and down: a delay whose length swings (vibrato)
  const wobble = (freq, depth, input = src, base = 0.008) => {
    const d = ctx.createDelay(0.2); d.delayTime.value = base;
    const lfo = ctx.createOscillator(); lfo.frequency.value = freq; const g = ctx.createGain(); g.gain.value = depth;
    lfo.connect(g).connect(d.delayTime); lfo.start(0);
    input.connect(d); return d;
  };
  const filt = (type, f, q = 0.8, gain = 0) => { const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; b.gain.value = gain; return b; };
  const shaper = (curve) => { const w = ctx.createWaveShaper(); w.curve = curve; return w; };

  if (['chipmunk', 'helium', 'elf', 'baby'].includes(id)) {
    const hs = filt('highshelf', id === 'baby' ? 2500 : 3200, 0.7, id === 'elf' ? 6 : 3);
    src.connect(hs);
    if (id === 'baby') hs.connect(filt('lowpass', 6000)).connect(out); else hs.connect(out);
  } else if (id === 'cartoon') {
    wobble(6, 0.0016).connect(filt('peaking', 1800, 1, 5)).connect(out);
  } else if (id === 'trickster') {
    // up and down like a joker
    const w = wobble(0.9, 0.006, src, 0.012); w.connect(out);
  } else if (['deep', 'baritone'].includes(id)) {
    src.connect(filt('lowshelf', 220, 0.7, id === 'deep' ? 5 : 3)).connect(out);
  } else if (id === 'monster') {
    src.connect(filt('lowshelf', 200, 0.7, 6)).connect(shaper(crunch(3))).connect(out); out.gain.value = 0.85;
  } else if (id === 'demon') {
    const lo = filt('lowshelf', 180, 0.7, 6); src.connect(lo); const sh = shaper(crunch(2.5)); lo.connect(sh); reverb(1.8, 2.5, 0.45, 0.85, sh);
  } else if (id === 'robot' || id === 'alien' || id === 'synth') {
    // ring modulation (the voice times a tone) + a short metallic echo
    const ring = ctx.createGain(); ring.gain.value = 0;
    const freqs = id === 'robot' ? [55] : id === 'alien' ? [420] : [110, 165, 220];
    for (const f of freqs) {
      const osc = ctx.createOscillator(); osc.type = id === 'robot' ? 'square' : id === 'synth' ? 'sawtooth' : 'sine'; osc.frequency.value = f;
      const depth = ctx.createGain(); depth.gain.value = 1 / freqs.length; osc.connect(depth).connect(ring.gain); osc.start(0);
      if (id === 'alien') { const lfo = ctx.createOscillator(); lfo.frequency.value = 5; const lg = ctx.createGain(); lg.gain.value = 120; lfo.connect(lg).connect(osc.frequency); lfo.start(0); }
    }
    const dly = ctx.createDelay(0.1); dly.delayTime.value = id === 'robot' ? 0.012 : 0.03;
    const fb = ctx.createGain(); fb.gain.value = id === 'synth' ? 0.3 : 0.45;
    src.connect(ring); ring.connect(out); ring.connect(dly); dly.connect(fb).connect(dly); dly.connect(out);
    const dry = ctx.createGain(); dry.gain.value = id === 'robot' ? 0.15 : id === 'synth' ? 0.25 : 0.35; src.connect(dry).connect(out);
    out.gain.value = 1.3;
  } else if (id === 'electronic') {
    const c = shaper(steps(10)); src.connect(c); const lp = filt('lowpass', 5000); c.connect(lp);
    lp.connect(out); wobble(0.6, 0.002, lp, 0.015).connect(out);
  } else if (id === 'echo') {
    src.connect(out); delayLine(0.32, 0.42, 0.55);
  } else if (id === 'hall') {
    reverb(2.4, 3, 0.55, 0.8);
  } else if (id === 'cave') {
    reverb(3, 2.2, 0.6, 0.7); delayLine(0.45, 0.35, 0.35);
  } else if (id === 'stadium') {
    reverb(2.6, 2.4, 0.5, 0.75); delayLine(0.12, 0.2, 0.3);
  } else if (id === 'mic') {
    const comp = ctx.createDynamicsCompressor(); comp.threshold.value = -24; comp.ratio.value = 4;
    const pres = filt('peaking', 3000, 0.9, 4); src.connect(comp).connect(pres); reverb(1.2, 3.5, 0.3, 0.95, pres);
  } else if (id === 'choir') {
    src.connect(out);
    for (const [f, dep, base] of [[0.8, 0.002, 0.018], [1.1, 0.0025, 0.025], [0.6, 0.003, 0.032]]) { const g = ctx.createGain(); g.gain.value = 0.55; wobble(f, dep, src, base).connect(g).connect(out); }
    out.gain.value = 0.8;
  } else if (id === 'underwater') {
    const lp = filt('lowpass', 520, 1.2); src.connect(lp);
    wobble(1.5, 0.003, lp).connect(out);
  } else if (id === 'megaphone') {
    src.connect(filt('highpass', 700, 1)).connect(filt('lowpass', 2800, 1.2)).connect(shaper(crunch(8))).connect(out); out.gain.value = 0.8;
  } else if (id === 'radio' || id === 'phone') {
    const hp = filt('highpass', id === 'radio' ? 450 : 350, 0.9); const lp = filt('lowpass', id === 'radio' ? 3200 : 3400, 0.9);
    src.connect(hp).connect(lp).connect(shaper(crunch(id === 'radio' ? 5 : 2.5))).connect(out);
    out.gain.value = 0.9;
    if (id === 'radio') { // a little hiss
      const nb = ctx.createBuffer(1, len, RATE); const d = nb.getChannelData(0); for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * 0.012;
      const n = ctx.createBufferSource(); n.buffer = nb; n.connect(ctx.destination); n.start(0);
    }
  } else if (id === 'lofi') {
    src.connect(shaper(steps(14))).connect(filt('lowpass', 3500, 0.7)).connect(out);
    const nb = ctx.createBuffer(1, len, RATE); const d = nb.getChannelData(0); for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * 0.008 + (Math.random() < 0.0004 ? (Math.random() - 0.5) * 0.3 : 0);
    const n = ctx.createBufferSource(); n.buffer = nb; n.connect(ctx.destination); n.start(0);
  } else if (id === 'lowbattery') {
    src.connect(filt('lowpass', 4000, 0.7)).connect(out);
  } else if (id === 'vibrato') {
    wobble(6, 0.0022).connect(out);
  } else if (id === 'shiver') {
    // trembling: the volume and the pitch shake fast
    const trem = ctx.createGain(); trem.gain.value = 0.6;
    const lfo = ctx.createOscillator(); lfo.frequency.value = 11; const lg = ctx.createGain(); lg.gain.value = 0.4; lfo.connect(lg).connect(trem.gain); lfo.start(0);
    wobble(11, 0.0008).connect(trem).connect(out);
  } else if (id === 'drunk') {
    wobble(0.45, 0.009, src, 0.02).connect(filt('lowpass', 3000)).connect(out);
  } else if (id === 'ghost') {
    const hp = filt('highpass', 300); const trem = ctx.createGain(); trem.gain.value = 0.7;
    const lfo = ctx.createOscillator(); lfo.frequency.value = 3; const lg = ctx.createGain(); lg.gain.value = 0.3; lfo.connect(lg).connect(trem.gain); lfo.start(0);
    src.connect(hp).connect(trem); reverb(2.5, 1.8, 0.7, 0.5, trem);
  }
  src.start(0);
  const r = await ctx.startRendering();
  return normalise(r);
}

/** Make the loudest point about -1 dB (so changed voices are not too quiet or clipping). */
export function normalise(buf, peak = 0.89) {
  let m = 0;
  for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); for (let i = 0; i < d.length; i++) { const v = Math.abs(d[i]); if (v > m) m = v; } }
  if (m < 1e-4) return buf;
  const k = peak / m;
  for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); for (let i = 0; i < d.length; i++) d[i] *= k; }
  return buf;
}

/** Loudness in `bands` slices around time t (0..1 each), for drawing moving waves. */
export function wavesAt(buf, t, bands = 32) {
  const d = buf.getChannelData(0); const centre = Math.floor(t * buf.sampleRate); const span = 2048;
  const out = new Array(bands).fill(0); const step = Math.floor(span / bands);
  for (let b = 0; b < bands; b++) {
    let s = 0; const a = centre - span / 2 + b * step;
    for (let i = a; i < a + step; i++) { const v = d[i] || 0; s += v * v; }
    out[b] = Math.min(1, Math.sqrt(s / step) * 5);
  }
  return out;
}
export function levelAt(buf, t, win = 0.05) {
  const d = buf.getChannelData(0); const a = Math.max(0, Math.floor((t - win / 2) * buf.sampleRate)); const n = Math.floor(win * buf.sampleRate);
  let s = 0; for (let i = a; i < Math.min(d.length, a + n); i++) s += d[i] * d[i];
  return Math.min(1, Math.sqrt(s / Math.max(1, n)) * 4);
}

/** A mono 16-bit WAV file of the buffer (for saving a sound). */
export function toWav(buf, rate = 44100) {
  const src = buf.getChannelData(0); const src2 = buf.numberOfChannels > 1 ? buf.getChannelData(1) : src;
  const ratio = buf.sampleRate / rate; const n = Math.floor(src.length / ratio);
  const out = new DataView(new ArrayBuffer(44 + n * 2));
  const w = (o, s) => { for (let i = 0; i < s.length; i++) out.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); out.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt '); out.setUint32(16, 16, true);
  out.setUint16(20, 1, true); out.setUint16(22, 1, true); out.setUint32(24, rate, true); out.setUint32(28, rate * 2, true);
  out.setUint16(32, 2, true); out.setUint16(34, 16, true); w(36, 'data'); out.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) { const j = Math.floor(i * ratio); const v = Math.max(-1, Math.min(1, (src[j] + src2[j]) / 2)); out.setInt16(44 + i * 2, v * 0x7fff, true); }
  return new Blob([out], { type: 'audio/wav' });
}

// ---------------------------------------------------------------- humming -> notes
/** The pitch (Hz) of a short piece of sound, or 0 when it is not a clear note (YIN). */
export function pitchOf(d, start, size, rate) {
  const half = Math.floor(size / 2);
  let rms = 0; for (let i = 0; i < size; i++) { const v = d[start + i] || 0; rms += v * v; }
  rms = Math.sqrt(rms / size);
  if (rms < 0.02) return 0;
  const minLag = Math.floor(rate / 1000); const maxLag = Math.min(half, Math.floor(rate / 70));
  const diff = new Float32Array(maxLag + 1);
  for (let lag = minLag; lag <= maxLag; lag++) {
    let s = 0; for (let i = 0; i < half; i++) { const x = (d[start + i] || 0) - (d[start + i + lag] || 0); s += x * x; }
    diff[lag] = s;
  }
  // cumulative mean normalised difference
  let run = 0; let best = -1;
  for (let lag = minLag; lag <= maxLag; lag++) {
    run += diff[lag];
    const v = run ? (diff[lag] * (lag - minLag + 1)) / run : 1;
    diff[lag] = v;
  }
  for (let lag = minLag + 1; lag < maxLag; lag++) {
    if (diff[lag] < 0.2) { while (lag + 1 < maxLag && diff[lag + 1] < diff[lag]) lag++; best = lag; break; }
  }
  if (best < 0) { // no clear dip: take the deepest one if it is still fairly clear (breathy humming)
    let m = 1; for (let lag = minLag + 1; lag < maxLag; lag++) if (diff[lag] < m) { m = diff[lag]; best = lag; }
    if (m > 0.35) return 0;
  }
  // parabolic interpolation
  const a = diff[best - 1]; const b = diff[best]; const c = diff[best + 1];
  const shift = (a - c) / (2 * (a - 2 * b + c)) || 0;
  return rate / (best + (Number.isFinite(shift) ? shift : 0));
}

/**
 * The notes someone hummed: [{ t, dur, midi }] (seconds and MIDI note numbers).
 * Short wobbles are smoothed out; notes shorter than 70 ms are dropped.
 */
export function humToNotes(buf) {
  // a third of the samples is plenty for a voice (and 9x less work)
  const src = buf.getChannelData(0); const k = buf.sampleRate >= 44100 ? 3 : 1; const rate = buf.sampleRate / k;
  const d = new Float32Array(Math.floor(src.length / k));
  for (let i = 0; i < d.length; i++) { let s = 0; for (let j = 0; j < k; j++) s += src[i * k + j]; d[i] = s / k; }
  // as loud as possible (a quiet phone microphone must not lose the notes)
  let peak = 0; for (let i = 0; i < d.length; i++) peak = Math.max(peak, Math.abs(d[i]));
  if (peak > 1e-4) for (let i = 0; i < d.length; i++) d[i] /= peak;
  const hop = Math.floor(rate * 0.02); const size = Math.floor(rate * 0.04);
  const frames = [];
  for (let s = 0; s + size < d.length; s += hop) {
    const f = pitchOf(d, s, size, rate);
    frames.push(f > 70 && f < 1000 ? 69 + 12 * Math.log2(f / 440) : 0);
  }
  // median of 5 to remove jumps
  const med = frames.map((_, i) => { const w = frames.slice(Math.max(0, i - 2), i + 3).filter((x) => x > 0); if (!w.length || !frames[i]) return 0; w.sort((a, b) => a - b); return w[Math.floor(w.length / 2)]; });
  const notes = [];
  let cur = null;
  med.forEach((m, i) => {
    const t = (i * hop) / rate;
    const r = m ? Math.round(m) : 0;
    if (cur && r && Math.abs(m - cur.sum / cur.n) < 0.8) { cur.n++; cur.sum += m; cur.end = t + hop / rate; return; }
    if (cur) notes.push(cur);
    cur = r ? { start: t, end: t + hop / rate, n: 1, sum: m } : null;
  });
  if (cur) notes.push(cur);
  return notes.map((n) => ({ t: n.start, dur: n.end - n.start, midi: Math.round(n.sum / n.n), pitch: n.sum / n.n })).filter((n) => n.dur >= 0.07);
}
