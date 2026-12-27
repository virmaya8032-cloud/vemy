// Vemy Beats: short royalty-free backing tracks synthesised in the browser with the Web Audio API.
// Nothing is downloaded; each track is rendered once into a WAV blob and cached for the session.

export const BEATS = [
  { id: 'sunny', name: 'Sunny Day', bpm: 104, minor: false, style: 'pop', blurb: 'Bright, bouncy pop', moods: ['happy', 'cute', 'travel'] },
  { id: 'hype', name: 'Hype Up', bpm: 126, minor: true, style: 'dance', blurb: 'Four-on-the-floor dance', moods: ['energetic', 'party', 'sport'] },
  { id: 'chill', name: 'Lo-fi Chill', bpm: 80, minor: false, style: 'lofi', blurb: 'Dusty, laid-back lo-fi', moods: ['chill', 'lofi', 'calm'] },
  { id: 'night', name: 'Night Drive', bpm: 94, minor: true, style: 'synth', blurb: 'Moody synthwave', moods: ['mysterious', 'retro', 'electronic'] },
  { id: 'march', name: 'Big Moment', bpm: 112, minor: false, style: 'epic', blurb: 'Drums and big chords', moods: ['epic', 'inspiring', 'cinematic'] },
  { id: 'rainy', name: 'Rainy Window', bpm: 70, minor: true, style: 'ballad', key: -3, blurb: 'Slow, soft and a little sad', moods: ['sad', 'piano', 'calm'] },
  { id: 'heart', name: 'Two Hearts', bpm: 76, minor: false, style: 'ballad', key: 2, blurb: 'Warm, gentle love song', moods: ['romantic', 'wedding', 'piano'] },
  { id: 'cloud', name: 'Cloud Nine', bpm: 66, minor: false, style: 'ambient', key: 5, blurb: 'Floating pads, no drums', moods: ['dreamy', 'calm', 'nature'] },
  { id: 'deep', name: 'Deep Space', bpm: 60, minor: true, style: 'ambient', key: -5, blurb: 'Wide and spacey', moods: ['cinematic', 'mysterious', 'dreamy'] },
  { id: 'shadow', name: 'Shadows', bpm: 72, minor: true, style: 'scary', key: -1, blurb: 'Dark drone and creaks', moods: ['scary', 'mysterious', 'dramatic'] },
  { id: 'street', name: 'Street Talk', bpm: 140, minor: true, style: 'trap', key: 1, blurb: 'Half-time hip-hop beat', moods: ['hiphop', 'groovy', 'energetic'] },
  { id: 'garage', name: 'Garage Riff', bpm: 132, minor: false, style: 'rock', key: -2, blurb: 'Loud guitars and drums', moods: ['rock', 'sport', 'energetic'] },
  { id: 'bubble', name: 'Bubble Pop', bpm: 128, minor: false, style: 'cute', key: 4, blurb: 'Tiny, sweet and bouncy', moods: ['cute', 'kids', 'funny'] },
  { id: 'party', name: 'Party Time', bpm: 124, minor: false, style: 'dance', key: 3, blurb: 'Happy club bounce', moods: ['party', 'birthday', 'happy'] },
  { id: 'road', name: 'Road Trip', bpm: 110, minor: false, style: 'pop', key: -5, blurb: 'Windows down, sun out', moods: ['travel', 'holiday', 'happy'] },
  { id: 'arcade', name: 'Arcade', bpm: 118, minor: true, style: 'synth', key: 2, blurb: '8-bit style retro synth', moods: ['retro', 'funny', 'electronic'] },
  { id: 'rise', name: 'Rise Up', bpm: 96, minor: false, style: 'epic', key: -3, blurb: 'Slow build, big finish', moods: ['inspiring', 'epic', 'sport'] },
  { id: 'tension', name: 'The Chase', bpm: 138, minor: true, style: 'epic', key: 1, blurb: 'Fast, tense, dramatic', moods: ['dramatic', 'cinematic', 'energetic'] },
  { id: 'cafe', name: 'Corner Café', bpm: 88, minor: false, style: 'lofi', key: 5, blurb: 'Jazzy lo-fi chords', moods: ['jazz', 'chill', 'lofi'] },
  { id: 'groove', name: 'Funky Feet', bpm: 108, minor: true, style: 'trap', key: 3, blurb: 'Bouncy bass groove', moods: ['groovy', 'funny', 'party'] },
  { id: 'morning', name: 'Good Morning', bpm: 98, minor: false, style: 'cute', key: 0, blurb: 'Light and cheerful', moods: ['happy', 'kids', 'acoustic'] },
];

const cache = new Map();
const midi = (n) => 440 * 2 ** ((n - 69) / 12);
// Chord roots (MIDI) and qualities for a 4-bar loop.
const PROG_MAJOR = [[60, 'maj'], [67, 'maj'], [69, 'min'], [65, 'maj']]; // C G Am F
const PROG_MINOR = [[57, 'min'], [65, 'maj'], [60, 'maj'], [67, 'maj']]; // Am F C G
const triad = (root, q) => [root, root + (q === 'min' ? 3 : 4), root + 7];

export function noiseBuffer(ctx, seconds = 1) {
  const b = ctx.createBuffer(1, ctx.sampleRate * seconds, ctx.sampleRate);
  const d = b.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return b;
}

export function kick(ctx, out, t, level = 1) {
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.frequency.setValueAtTime(150, t);
  o.frequency.exponentialRampToValueAtTime(42, t + 0.14);
  g.gain.setValueAtTime(level, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + 0.32);
  o.connect(g).connect(out);
  o.start(t); o.stop(t + 0.35);
}
export function snare(ctx, out, t, noise, level = 0.5) {
  const n = ctx.createBufferSource(); n.buffer = noise;
  const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 1900; f.Q.value = 0.8;
  const g = ctx.createGain();
  g.gain.setValueAtTime(level, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.18);
  n.connect(f).connect(g).connect(out);
  n.start(t); n.stop(t + 0.2);
  const o = ctx.createOscillator(); o.frequency.value = 190;
  const og = ctx.createGain(); og.gain.setValueAtTime(level * 0.5, t); og.gain.exponentialRampToValueAtTime(0.001, t + 0.08);
  o.connect(og).connect(out); o.start(t); o.stop(t + 0.1);
}
export function hat(ctx, out, t, noise, level = 0.12, len = 0.045) {
  const n = ctx.createBufferSource(); n.buffer = noise;
  const f = ctx.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = 7500;
  const g = ctx.createGain();
  g.gain.setValueAtTime(level, t); g.gain.exponentialRampToValueAtTime(0.001, t + len);
  n.connect(f).connect(g).connect(out);
  n.start(t); n.stop(t + len + 0.01);
}
export function tone(ctx, out, t, freq, dur, { type = 'triangle', level = 0.08, attack = 0.01, cutoff = 0 } = {}) {
  const o = ctx.createOscillator(); o.type = type; o.frequency.value = freq;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(level, t + attack);
  g.gain.setValueAtTime(level, t + Math.max(attack, dur - 0.08));
  g.gain.linearRampToValueAtTime(0.0001, t + dur);
  let node = o.connect(g);
  if (cutoff) { const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = cutoff; node = g.connect(f); }
  node.connect(out);
  o.start(t); o.stop(t + dur + 0.02);
}

function schedule(ctx, beat, seconds) {
  const master = ctx.createGain();
  master.gain.value = 0.8;
  let bus = master;
  if (beat.style === 'lofi') {
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 3200;
    master.connect(lp).connect(ctx.destination);
  } else master.connect(ctx.destination);
  const comp = ctx.createDynamicsCompressor();
  comp.connect(master);
  bus = comp;
  const noise = noiseBuffer(ctx);
  const spb = 60 / beat.bpm; // seconds per beat
  const prog = (beat.minor ? PROG_MINOR : PROG_MAJOR).map(([r, q]) => [r + (beat.key || 0), q]);
  const bars = Math.ceil(seconds / (spb * 4));
  const extra = ['ballad', 'ambient', 'scary', 'trap', 'rock', 'cute'].includes(beat.style);
  if (extra) { scheduleMore(ctx, bus, beat, prog, bars, spb, noise); return; }
  for (let bar = 0; bar < bars; bar++) {
    const t0 = bar * spb * 4;
    const [root, q] = prog[bar % 4];
    const chord = triad(root, q);
    // Pads / chords
    const padType = beat.style === 'synth' ? 'sawtooth' : beat.style === 'lofi' ? 'sine' : 'triangle';
    for (const n of chord) tone(ctx, bus, t0, midi(n), spb * 4, { type: padType, level: beat.style === 'epic' ? 0.07 : 0.05, attack: 0.08, cutoff: beat.style === 'synth' ? 1400 : 0 });
    for (let b = 0; b < 4; b++) {
      const t = t0 + b * spb;
      const swing = beat.style === 'lofi' ? spb * 0.08 : 0;
      // Drums
      if (beat.style === 'dance' || b % 2 === 0) kick(ctx, bus, t, beat.style === 'epic' ? 1 : 0.9);
      if (beat.style === 'epic' && b === 3) kick(ctx, bus, t + spb / 2, 0.7);
      if (b % 2 === 1) snare(ctx, bus, t, noise, beat.style === 'lofi' ? 0.3 : 0.5);
      hat(ctx, bus, t, noise, beat.style === 'lofi' ? 0.07 : 0.11);
      hat(ctx, bus, t + spb / 2 + swing, noise, beat.style === 'dance' ? 0.16 : 0.08, beat.style === 'dance' ? 0.09 : 0.04);
      // Bass on the chord root
      const bassNote = midi(root - 24);
      tone(ctx, bus, t, bassNote, spb * 0.45, { type: 'sawtooth', level: 0.12, cutoff: 380 });
      if (beat.style !== 'lofi') tone(ctx, bus, t + spb / 2, bassNote, spb * 0.4, { type: 'sawtooth', level: 0.09, cutoff: 380 });
      // A simple arpeggio for pop/synth
      if (beat.style === 'pop' || beat.style === 'synth') {
        const n = chord[(bar + b) % 3] + 12;
        tone(ctx, bus, t + spb / 2, midi(n), spb * 0.4, { type: beat.style === 'synth' ? 'square' : 'triangle', level: 0.035 });
      }
    }
  }
  if (beat.style === 'lofi') {
    // Vinyl crackle
    const n = ctx.createBufferSource(); n.buffer = noise; n.loop = true;
    const g = ctx.createGain(); g.gain.value = 0.012;
    n.connect(g).connect(ctx.destination); n.start(0);
  }
}

// More styles: ballad (soft piano-like arpeggios), ambient (pads only), scary (drone), trap (half-time hip-hop),
// rock (power chords), cute (high, bouncy).
function scheduleMore(ctx, bus, beat, prog, bars, spb, noise) {
  const st = beat.style;
  if (st === 'scary') {
    // a low, slowly beating drone and a few eerie high notes
    const root = midi(prog[0][0] - 24);
    for (const d of [0, 0.7]) tone(ctx, bus, 0, root + d, bars * spb * 4, { type: 'sawtooth', level: 0.05, attack: 2, cutoff: 260 });
    for (let bar = 0; bar < bars; bar++) {
      const t0 = bar * spb * 4;
      tone(ctx, bus, t0 + spb * 1.5, midi(prog[bar % 4][0] + 13), spb * 2, { type: 'sine', level: 0.03, attack: 0.6 });
      if (bar % 2 === 1) kick(ctx, bus, t0, 0.5);
      if (bar % 4 === 3) snare(ctx, bus, t0 + spb * 3, noise, 0.15);
    }
    return;
  }
  for (let bar = 0; bar < bars; bar++) {
    const t0 = bar * spb * 4;
    const [root, q] = prog[bar % 4];
    const chord = triad(root, q);
    if (st === 'ambient') {
      for (const n of [...chord, chord[0] + 12]) tone(ctx, bus, t0, midi(n), spb * 4.4, { type: 'sine', level: 0.045, attack: spb * 1.2 });
      tone(ctx, bus, t0 + spb * 2, midi(chord[2] + 24), spb * 1.5, { type: 'sine', level: 0.02, attack: 0.3 });
      continue;
    }
    if (st === 'ballad') {
      for (let i = 0; i < 8; i++) tone(ctx, bus, t0 + i * spb / 2, midi([chord[0], chord[1], chord[2], chord[1] + 12][i % 4] + 12), spb * 0.9, { type: 'triangle', level: 0.05, attack: 0.005 });
      tone(ctx, bus, t0, midi(root - 12), spb * 4, { type: 'sine', level: 0.08, attack: 0.02 });
      kick(ctx, bus, t0, 0.35);
      continue;
    }
    if (st === 'rock') {
      // power chord (root + fifth) on every eighth, distorted-ish
      for (let i = 0; i < 8; i++) for (const n of [root - 12, root - 5]) tone(ctx, bus, t0 + i * spb / 2, midi(n), spb * 0.45, { type: 'sawtooth', level: 0.045, cutoff: 1800 });
      for (let b = 0; b < 4; b++) {
        const t = t0 + b * spb;
        kick(ctx, bus, t, b % 2 === 0 ? 1 : 0.6);
        if (b % 2 === 1) snare(ctx, bus, t, noise, 0.6);
        hat(ctx, bus, t, noise, 0.12); hat(ctx, bus, t + spb / 2, noise, 0.1);
      }
      continue;
    }
    if (st === 'trap') {
      for (const n of chord) tone(ctx, bus, t0, midi(n), spb * 4, { type: 'sine', level: 0.04, attack: 0.05 });
      kick(ctx, bus, t0, 1); kick(ctx, bus, t0 + spb * 1.5, 0.8); kick(ctx, bus, t0 + spb * 2.75, 0.7);
      snare(ctx, bus, t0 + spb * 2, noise, 0.6);
      for (let i = 0; i < 16; i++) hat(ctx, bus, t0 + i * spb / 4, noise, i % 4 === 3 ? 0.1 : 0.06, 0.03);
      tone(ctx, bus, t0, midi(root - 24), spb * 1.4, { type: 'sine', level: 0.22, attack: 0.01 });
      tone(ctx, bus, t0 + spb * 2.5, midi(root - 24), spb * 1, { type: 'sine', level: 0.18, attack: 0.01 });
      continue;
    }
    // cute: high square-wave melody over light drums
    for (const n of chord) tone(ctx, bus, t0, midi(n + 12), spb * 4, { type: 'triangle', level: 0.03, attack: 0.05 });
    for (let i = 0; i < 8; i++) tone(ctx, bus, t0 + i * spb / 2, midi(chord[(i + bar) % 3] + 24), spb * 0.3, { type: 'square', level: 0.025 });
    for (let b = 0; b < 4; b++) {
      const t = t0 + b * spb;
      if (b % 2 === 0) kick(ctx, bus, t, 0.6);
      if (b % 2 === 1) snare(ctx, bus, t, noise, 0.3);
      hat(ctx, bus, t + spb / 2, noise, 0.07);
      tone(ctx, bus, t, midi(root - 12), spb * 0.4, { type: 'triangle', level: 0.1 });
    }
  }
}

function toWav(buffer) {
  const ch = buffer.numberOfChannels;
  const len = buffer.length;
  const out = new DataView(new ArrayBuffer(44 + len * ch * 2));
  const str = (o, s) => { for (let i = 0; i < s.length; i++) out.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); out.setUint32(4, 36 + len * ch * 2, true); str(8, 'WAVE'); str(12, 'fmt ');
  out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, ch, true);
  out.setUint32(24, buffer.sampleRate, true); out.setUint32(28, buffer.sampleRate * ch * 2, true);
  out.setUint16(32, ch * 2, true); out.setUint16(34, 16, true); str(36, 'data'); out.setUint32(40, len * ch * 2, true);
  const data = [...Array(ch)].map((_, c) => buffer.getChannelData(c));
  let o = 44;
  for (let i = 0; i < len; i++) {
    for (let c = 0; c < ch; c++) {
      const v = Math.max(-1, Math.min(1, data[c][i]));
      out.setInt16(o, v < 0 ? v * 0x8000 : v * 0x7fff, true);
      o += 2;
    }
  }
  return new Blob([out], { type: 'audio/wav' });
}

/** Returns an object URL for a rendered beat (cached). */
export async function beatUrl(id, seconds = 60) {
  const key = `${id}:${seconds}`;
  if (cache.has(key)) return cache.get(key);
  const beat = BEATS.find((b) => b.id === id);
  if (!beat) throw new Error('Unknown beat');
  const p = (async () => {
    const ctx = new OfflineAudioContext(2, Math.ceil(44100 * seconds), 44100);
    schedule(ctx, beat, seconds);
    const rendered = await ctx.startRendering();
    const blob = toWav(rendered);
    blobs.set(key, blob);
    return URL.createObjectURL(blob);
  })();
  cache.set(key, p);
  return p;
}
const blobs = new Map();
/** The rendered beat itself (WAV), e.g. to mix it into a finished video. */
export async function beatBlob(id, seconds = 60) { await beatUrl(id, seconds); return blobs.get(`${id}:${seconds}`); }
