// Sound effects for the editor, made on the device with Web Audio (no files, no licences needed: Vemy originals).
const RATE = 44100;
const cache = new Map();

function noiseBuffer(ctx, sec) {
  const b = ctx.createBuffer(1, Math.ceil(RATE * sec), RATE);
  const d = b.getChannelData(0);
  let x = 12345;
  for (let i = 0; i < d.length; i++) { x = (x * 1103515245 + 12345) & 0x7fffffff; d[i] = (x / 0x3fffffff) - 1; }
  return b;
}
function noise(ctx, at, sec, { type = 'bandpass', f = 1500, q = 1, gain = 0.8, attack = 0.002, decay = sec, f2 = null } = {}) {
  const src = ctx.createBufferSource(); src.buffer = noiseBuffer(ctx, sec);
  const filt = ctx.createBiquadFilter(); filt.type = type; filt.frequency.setValueAtTime(f, at); filt.Q.value = q;
  if (f2) filt.frequency.exponentialRampToValueAtTime(f2, at + sec);
  const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, at); g.gain.exponentialRampToValueAtTime(gain, at + attack); g.gain.exponentialRampToValueAtTime(0.0001, at + decay);
  src.connect(filt).connect(g).connect(ctx.destination); src.start(at); src.stop(at + sec);
}
function tone(ctx, at, sec, { f = 440, f2 = null, type = 'sine', gain = 0.5, attack = 0.005, decay = sec } = {}) {
  const o = ctx.createOscillator(); o.type = type; o.frequency.setValueAtTime(f, at);
  if (f2) o.frequency.exponentialRampToValueAtTime(f2, at + sec);
  const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, at); g.gain.exponentialRampToValueAtTime(gain, at + attack); g.gain.exponentialRampToValueAtTime(0.0001, at + decay);
  o.connect(g).connect(ctx.destination); o.start(at); o.stop(at + sec);
}

export const SFX = [
  ['clap', 'Clap', 0.7, (c) => { for (const t of [0, 0.012, 0.03]) noise(c, t, 0.25, { f: 1400, q: 0.8, gain: 0.9, decay: 0.2 }); }],
  ['whoosh', 'Whoosh', 0.8, (c) => noise(c, 0, 0.75, { f: 300, f2: 3500, q: 1.2, gain: 0.7, attack: 0.3, decay: 0.75 })],
  ['ding', 'Ding', 1.4, (c) => { tone(c, 0, 1.3, { f: 1320, gain: 0.45 }); tone(c, 0, 0.8, { f: 2640, gain: 0.15 }); }],
  ['pop', 'Pop', 0.2, (c) => tone(c, 0, 0.12, { f: 900, f2: 150, gain: 0.8 })],
  ['boom', 'Boom', 1.4, (c) => { tone(c, 0, 1.3, { f: 90, f2: 35, gain: 0.95 }); noise(c, 0, 0.6, { type: 'lowpass', f: 400, gain: 0.6, decay: 0.5 }); }],
  ['drumroll', 'Drum roll', 2, (c) => { for (let i = 0; i < 34; i++) noise(c, i * 0.045, 0.06, { f: 2500, q: 0.7, gain: 0.15 + i * 0.016, decay: 0.05 }); tone(c, 1.55, 0.4, { f: 120, f2: 60, gain: 0.9 }); noise(c, 1.55, 0.4, { f: 5000, gain: 0.7, decay: 0.35, type: 'highpass' }); }],
  ['cash', 'Cha-ching', 1.2, (c) => { noise(c, 0, 0.12, { f: 4000, gain: 0.5, decay: 0.1 }); tone(c, 0.08, 1, { f: 2093, gain: 0.35 }); tone(c, 0.2, 1, { f: 2637, gain: 0.35 }); }],
  ['bell', 'Bell', 2, (c) => { for (const [f, g] of [[880, 0.4], [1760, 0.18], [2640, 0.08], [1320, 0.1]]) tone(c, 0, 1.9, { f, gain: g }); }],
  ['click', 'Click', 0.1, (c) => noise(c, 0, 0.03, { f: 3000, gain: 0.8, decay: 0.02 })],
  ['heart', 'Heartbeat', 1.6, (c) => { for (const t of [0, 0.22, 0.8, 1.02]) tone(c, t, 0.18, { f: 70, f2: 45, gain: 0.95 }); }],
  ['rise', 'Rise', 0.9, (c) => tone(c, 0, 0.85, { f: 200, f2: 1400, type: 'triangle', gain: 0.4, attack: 0.1 })],
  ['fail', 'Fail', 1.6, (c) => { [392, 370, 349, 330].forEach((f, i) => tone(c, i * 0.35, i === 3 ? 0.6 : 0.33, { f, f2: i === 3 ? 300 : null, type: 'sawtooth', gain: 0.18, attack: 0.02 })); }],
].map(([id, name, sec, make]) => ({ id, name, sec, make }));

/** Render one sound effect to an AudioBuffer (cached). */
export async function sfxBuffer(id) {
  if (cache.has(id)) return cache.get(id);
  const fx = SFX.find((x) => x.id === id);
  if (!fx) throw new Error('Unknown sound effect');
  const Off = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  const ctx = new Off(1, Math.ceil(RATE * fx.sec), RATE);
  fx.make(ctx);
  const done = new Promise((res) => { ctx.oncomplete = (e) => res(e.renderedBuffer); });
  const r = ctx.startRendering(); // a promise in current browsers, nothing in older Safari
  const buf = r?.then ? await r : await done;
  cache.set(id, buf);
  return buf;
}
