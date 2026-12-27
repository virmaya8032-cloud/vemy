// Backgrounds for "Voice only" videos: each one is a scene (sky, decoration) with a sound picture that moves
// with the voice (bars, a ring, a line, dots, a record, a cassette, a microphone). Drawn on a canvas, every frame.
// The person's video may use any colours; the app itself stays orange and blue.
import { wavesAt, levelAt } from './voice-fx.js';

export const VOICE_BACKGROUNDS = [
  { id: 'waves', name: 'Vemy Waves', sky: ['#152865', '#0F2060'], deco: 'glow', viz: 'bars', c: ['#FFB86A', '#C65E28'], ink: '#9DB5FF' },
  { id: 'circle', name: 'Orange Orb', sky: ['#152865', '#0F2060'], deco: 'glow', viz: 'circle', c: ['#FFB86A', '#F07E26'], ink: '#9DB5FF' },
  { id: 'night', name: 'Night Sky', sky: ['#070F2E', '#152865'], deco: 'stars moon', viz: 'bars', c: ['#9DB5FF', '#9DB5FF'], ink: '#9DB5FF' },
  { id: 'words', name: 'Podcast', sky: ['#1A1A2E', '#0B0B16'], deco: 'spot', viz: 'mic', c: ['#F07E26', '#FFC48A'], ink: '#FFC48A' },
  { id: 'sunset', name: 'Sunset', sky: ['#FF9A3C', '#FF5E7E', '#6B3FA0'], deco: 'sun hills', viz: 'bottom', c: ['#FFE3B3', '#FFB86A'], ink: '#FFE3B3' },
  { id: 'ocean', name: 'Ocean', sky: ['#7FD3E8', '#1A7FB5', '#0B3D66'], deco: 'sea', viz: 'line', c: ['#FFFFFF', '#E0F7FF'], ink: '#FFFFFF' },
  { id: 'city', name: 'City Lights', sky: ['#3A1C71', '#1B1446', '#0B0B24'], deco: 'city', viz: 'bars', c: ['#FF4FD8', '#29D3FF'], ink: '#FFD1F5' },
  { id: 'neon', name: 'Neon Grid', sky: ['#0B0221', '#2D0B4E', '#5A1278'], deco: 'synth', viz: 'line', c: ['#FF3CAC', '#FFB86A'], ink: '#FFB0E5' },
  { id: 'aurora', name: 'Aurora', sky: ['#020B1F', '#08243A'], deco: 'aurora stars', viz: 'dots', c: ['#7CFFCB', '#4AA8FF'], ink: '#B9FFE8' },
  { id: 'love', name: 'Love', sky: ['#FF9EC4', '#FF5C8A', '#C2185B'], deco: 'hearts', viz: 'circle', c: ['#FFFFFF', '#FFE0EC'], ink: '#FFFFFF' },
  { id: 'party', name: 'Party', sky: ['#4A00E0', '#8E2DE2'], deco: 'confetti', viz: 'rainbow', c: ['#FFD60A', '#FF3B30'], ink: '#FFE9A8' },
  { id: 'galaxy', name: 'Galaxy', sky: ['#000000', '#1B0B3B', '#2E1A6B'], deco: 'stars planet', viz: 'rings', c: ['#C9A7FF', '#7B5CFF'], ink: '#D9C8FF' },
  { id: 'rain', name: 'Rainy Day', sky: ['#5D7389', '#2E3E50'], deco: 'rain', viz: 'line', c: ['#DDEBF7', '#A9C4DD'], ink: '#DDEBF7' },
  { id: 'snow', name: 'Snow', sky: ['#BFE3FF', '#7FB4E6'], deco: 'snow', viz: 'dots', c: ['#1C3D6E', '#2D5AA0'], ink: '#1C3D6E' },
  { id: 'sakura', name: 'Sakura', sky: ['#FFE4EC', '#FFC2D4', '#F7A1B9'], deco: 'petals', viz: 'bars', c: ['#E0457B', '#B8325F'], ink: '#9C2A52' },
  { id: 'forest', name: 'Forest', sky: ['#A8E6CF', '#3E8E6E', '#1D4D3A'], deco: 'trees', viz: 'bottom', c: ['#F6FFE9', '#D8F5C5'], ink: '#F6FFE9' },
  { id: 'desert', name: 'Desert', sky: ['#FFD39B', '#FF9F5A'], deco: 'sun dunes', viz: 'line', c: ['#7A3B12', '#7A3B12'], ink: '#7A3B12' },
  { id: 'vinyl', name: 'Vinyl', sky: ['#3B2416', '#1A0F09'], deco: 'spot', viz: 'vinyl', c: ['#F07E26', '#FFC48A'], ink: '#FFC48A' },
  { id: 'cassette', name: 'Cassette', sky: ['#F4C95D', '#E8A33D'], deco: 'stripes', viz: 'tape', c: ['#3B2416', '#3B2416'], ink: '#3B2416' },
  { id: 'lava', name: 'Lava Lamp', sky: ['#2A0845', '#6441A5'], deco: 'lava', viz: 'circle', c: ['#FFB86A', '#FF6A3D'], ink: '#FFD7B0' },
  { id: 'fireworks', name: 'Fireworks', sky: ['#050A24', '#14204F'], deco: 'fireworks', viz: 'bottom', c: ['#FFC48A', '#F07E26'], ink: '#FFC48A' },
  { id: 'paper', name: 'Notebook', sky: ['#FFF8E7', '#F5EBD0'], deco: 'paper', viz: 'line', c: ['#1E3A8A', '#1E3A8A'], ink: '#1E3A8A' },
  { id: 'chalk', name: 'Chalkboard', sky: ['#2F4F3E', '#203A2C'], deco: 'chalk', viz: 'line', c: ['#F2F2E6', '#F2F2E6'], ink: '#F2F2E6' },
  { id: 'bokeh', name: 'Bokeh', sky: ['#2B1A12', '#120A06'], deco: 'bokeh', viz: 'rings', c: ['#FFC48A', '#F07E26'], ink: '#FFC48A' },
  { id: 'photo', name: 'Your photo', sky: ['#152865', '#0F2060'], deco: 'photo', viz: 'bars', c: ['#FFFFFF', '#FFC48A'], ink: '#FFFFFF' },
];
// the old name (kept for code that used it)
export const VOICE_LOOKS = VOICE_BACKGROUNDS;

const rnd = (i) => { const x = Math.sin(i * 12.9898) * 43758.5453; return x - Math.floor(x); };
const rr = (ctx, x, y, w, h, r) => { if (ctx.roundRect) ctx.roundRect(x, y, w, h, r); else ctx.rect(x, y, w, h); };
const TAU = Math.PI * 2;

function heart(ctx, x, y, s) {
  ctx.beginPath(); ctx.moveTo(x, y + s * 0.3);
  ctx.bezierCurveTo(x, y, x - s * 0.5, y, x - s * 0.5, y + s * 0.3);
  ctx.bezierCurveTo(x - s * 0.5, y + s * 0.6, x, y + s * 0.8, x, y + s);
  ctx.bezierCurveTo(x, y + s * 0.8, x + s * 0.5, y + s * 0.6, x + s * 0.5, y + s * 0.3);
  ctx.bezierCurveTo(x + s * 0.5, y, x, y, x, y + s * 0.3); ctx.fill();
}

function drawPhoto(ctx, img, W, H) {
  const sw = img.naturalWidth || img.width; const sh = img.naturalHeight || img.height;
  if (!sw || !sh) return;
  const sc = Math.max(W / sw, H / sh) * 1.08; const w = sw * sc; const h = sh * sc;
  ctx.save();
  try { ctx.filter = `blur(${Math.round(W / 90)}px) brightness(.62)`; } catch { /* no canvas filters */ }
  ctx.drawImage(img, (W - w) / 2, (H - h) / 2, w, h);
  ctx.restore();
  ctx.fillStyle = 'rgba(0,0,0,.18)'; ctx.fillRect(0, 0, W, H);
}

function scene(ctx, W, H, b, t, lvl, u, photo) {
  const g = ctx.createLinearGradient(0, 0, 0, H);
  b.sky.forEach((c, i) => g.addColorStop(i / Math.max(1, b.sky.length - 1), c));
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  const has = (k) => b.deco.split(' ').includes(k);
  if (has('photo') && photo) drawPhoto(ctx, photo, W, H);
  if (has('photo') && !photo) {
    ctx.save(); ctx.strokeStyle = 'rgba(255,196,138,.8)'; ctx.lineWidth = 8 * u; ctx.setLineDash([22 * u, 16 * u]);
    ctx.beginPath(); rr(ctx, W * 0.18, H * 0.2, W * 0.64, H * 0.18, 30 * u); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = '#FFC48A'; ctx.font = `900 ${90 * u}px Nunito, system-ui, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('+', W / 2, H * 0.29); ctx.restore();
  }
  if (has('glow')) {
    const rg = ctx.createRadialGradient(W / 2, H * 0.5, 10 * u, W / 2, H * 0.5, W * (0.6 + lvl * 0.5));
    rg.addColorStop(0, `rgba(240,126,38,${0.18 + lvl * 0.25})`); rg.addColorStop(1, 'rgba(240,126,38,0)');
    ctx.fillStyle = rg; ctx.fillRect(0, 0, W, H);
  }
  if (has('spot')) {
    const rg = ctx.createRadialGradient(W / 2, H * 0.45, 0, W / 2, H * 0.45, W * 0.75);
    rg.addColorStop(0, `rgba(255,190,120,${0.22 + lvl * 0.15})`); rg.addColorStop(1, 'rgba(255,190,120,0)');
    ctx.fillStyle = rg; ctx.fillRect(0, 0, W, H);
  }
  if (has('stars')) {
    for (let i = 0; i < 110; i++) { const tw = 0.35 + 0.65 * Math.abs(Math.sin(t * 1.5 + i)); ctx.globalAlpha = tw * 0.9; ctx.fillStyle = i % 5 ? '#FFF4E0' : '#9DB5FF'; ctx.beginPath(); ctx.arc(rnd(i) * W, rnd(i + 99) * H * 0.8, (0.8 + rnd(i + 7) * 2.2) * u, 0, TAU); ctx.fill(); }
    ctx.globalAlpha = 1;
  }
  if (has('moon')) {
    ctx.fillStyle = '#FFC48A'; ctx.beginPath(); ctx.arc(W * 0.78, H * 0.13, 46 * u, 0, TAU); ctx.fill();
    ctx.fillStyle = b.sky[0]; ctx.beginPath(); ctx.arc(W * 0.78 + 20 * u, H * 0.13 - 12 * u, 42 * u, 0, TAU); ctx.fill();
  }
  if (has('planet')) {
    const x = W * 0.76; const y = H * 0.16; const R = 70 * u;
    const pg = ctx.createRadialGradient(x - R * 0.4, y - R * 0.4, 4, x, y, R); pg.addColorStop(0, '#FFB86A'); pg.addColorStop(1, '#8A3FFC');
    ctx.fillStyle = pg; ctx.beginPath(); ctx.arc(x, y, R, 0, TAU); ctx.fill();
    ctx.strokeStyle = 'rgba(255,220,180,.7)'; ctx.lineWidth = 6 * u; ctx.beginPath(); ctx.ellipse(x, y, R * 1.7, R * 0.4, -0.35, 0, TAU); ctx.stroke();
  }
  if (has('sun')) {
    const y = has('dunes') ? H * 0.3 : H * 0.62;
    const sg = ctx.createRadialGradient(W / 2, y, 0, W / 2, y, 170 * u); sg.addColorStop(0, 'rgba(255,240,200,1)'); sg.addColorStop(0.5, 'rgba(255,200,120,.9)'); sg.addColorStop(1, 'rgba(255,200,120,0)');
    ctx.fillStyle = sg; ctx.beginPath(); ctx.arc(W / 2, y, 170 * u, 0, TAU); ctx.fill();
  }
  if (has('hills')) {
    ctx.fillStyle = 'rgba(60,20,80,.85)'; ctx.beginPath(); ctx.moveTo(0, H);
    for (let x = 0; x <= W; x += 20 * u) ctx.lineTo(x, H * 0.72 + Math.sin(x / W * 5 + 1) * 40 * u);
    ctx.lineTo(W, H); ctx.fill();
    ctx.fillStyle = 'rgba(40,12,60,.95)'; ctx.beginPath(); ctx.moveTo(0, H);
    for (let x = 0; x <= W; x += 20 * u) ctx.lineTo(x, H * 0.8 + Math.sin(x / W * 7 + 3) * 30 * u);
    ctx.lineTo(W, H); ctx.fill();
  }
  if (has('dunes')) {
    for (const [k, c, base] of [[3, '#E68A3E', 0.72], [5, '#C96A2A', 0.82]]) {
      ctx.fillStyle = c; ctx.beginPath(); ctx.moveTo(0, H);
      for (let x = 0; x <= W; x += 20 * u) ctx.lineTo(x, H * base + Math.sin(x / W * k + base * 9) * 36 * u);
      ctx.lineTo(W, H); ctx.fill();
    }
  }
  if (has('sea')) {
    for (let k = 0; k < 4; k++) {
      ctx.fillStyle = `rgba(255,255,255,${0.06 + k * 0.03})`; ctx.beginPath(); ctx.moveTo(0, H);
      for (let x = 0; x <= W; x += 16 * u) ctx.lineTo(x, H * (0.68 + k * 0.08) + Math.sin(x / W * 6 + t * (1 + k * 0.3) + k) * 16 * u);
      ctx.lineTo(W, H); ctx.fill();
    }
  }
  if (has('city')) {
    for (let i = 0; i < 16; i++) {
      const w = (40 + rnd(i) * 50) * u; const x = (i / 16) * W - 10 * u; const h = (180 + rnd(i + 5) * 360) * u;
      ctx.fillStyle = i % 2 ? '#120C30' : '#1A1240'; ctx.fillRect(x, H - h, w, h);
      for (let wy = H - h + 14 * u; wy < H - 10 * u; wy += 22 * u) for (let wx = x + 8 * u; wx < x + w - 8 * u; wx += 14 * u) {
        if (rnd(wx * 0.7 + wy) > 0.55) { ctx.fillStyle = rnd(wx + wy * 3) > 0.5 ? 'rgba(255,214,120,.85)' : 'rgba(120,220,255,.6)'; ctx.fillRect(wx, wy, 6 * u, 9 * u); }
      }
    }
  }
  if (has('synth')) {
    const hz = H * 0.62;
    const sg = ctx.createLinearGradient(0, hz - 220 * u, 0, hz); sg.addColorStop(0, '#FFD319'); sg.addColorStop(1, '#FF2975');
    ctx.save(); ctx.beginPath(); ctx.arc(W / 2, hz, 200 * u, Math.PI, TAU); ctx.fillStyle = sg; ctx.fill();
    ctx.fillStyle = b.sky[1]; for (let k = 0; k < 6; k++) ctx.fillRect(W / 2 - 200 * u, hz - (20 + k * 30) * u, 400 * u, (4 + k) * u);
    ctx.restore();
    ctx.fillStyle = '#12002A'; ctx.fillRect(0, hz, W, H - hz);
    ctx.strokeStyle = 'rgba(255,60,172,.75)'; ctx.lineWidth = 2 * u;
    for (let k = 0; k < 14; k++) { const p = ((k + (t * 1.2) % 1) / 14) ** 2; const y = hz + p * (H - hz); ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }
    for (let k = -10; k <= 10; k++) { ctx.beginPath(); ctx.moveTo(W / 2 + k * 30 * u, hz); ctx.lineTo(W / 2 + k * 160 * u, H); ctx.stroke(); }
  }
  if (has('aurora')) {
    for (let k = 0; k < 3; k++) {
      ctx.fillStyle = ['rgba(124,255,203,.18)', 'rgba(74,168,255,.16)', 'rgba(190,120,255,.12)'][k];
      ctx.beginPath(); ctx.moveTo(0, H * 0.1);
      for (let x = 0; x <= W; x += 16 * u) ctx.lineTo(x, H * (0.2 + k * 0.07) + Math.sin(x / W * 4 + t * 0.6 + k * 2) * 60 * u);
      for (let x = W; x >= 0; x -= 16 * u) ctx.lineTo(x, H * (0.38 + k * 0.07) + Math.sin(x / W * 3 + t * 0.5 + k) * 70 * u);
      ctx.fill();
    }
  }
  if (has('hearts')) {
    for (let i = 0; i < 18; i++) {
      const sp = (50 + rnd(i) * 80) * u; const y = H + 60 * u - ((t * sp + rnd(i + 3) * (H + 120 * u)) % (H + 120 * u));
      ctx.fillStyle = `rgba(255,255,255,${0.25 + rnd(i + 4) * 0.4})`; heart(ctx, rnd(i + 11) * W + Math.sin(t * 2 + i) * 18 * u, y, (20 + rnd(i + 21) * 26) * u);
    }
  }
  if (has('confetti')) {
    const cols = ['#FFD60A', '#FF3B30', '#34C759', '#5AC8FA', '#FF9500', '#FF2D55'];
    for (let i = 0; i < 80; i++) {
      const sp = (80 + rnd(i) * 120) * u; const y = (t * sp + rnd(i + 1) * H) % (H + 20 * u) - 10 * u; const x = rnd(i + 40) * W + Math.sin(t * 3 + i) * 10 * u;
      ctx.save(); ctx.translate(x, y); ctx.rotate(t * 4 + i); ctx.fillStyle = cols[i % cols.length]; ctx.fillRect(-6 * u, -3 * u, 12 * u, 6 * u); ctx.restore();
    }
  }
  if (has('rain')) {
    ctx.strokeStyle = 'rgba(220,235,250,.45)'; ctx.lineWidth = 1.6 * u;
    for (let i = 0; i < 120; i++) { const sp = (700 + rnd(i) * 500) * u; const y = (t * sp + rnd(i + 2) * H) % H; const x = (rnd(i + 60) * W + y * 0.1) % W; ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + 3 * u, y + 24 * u); ctx.stroke(); }
  }
  if (has('snow')) {
    ctx.fillStyle = 'rgba(255,255,255,.9)';
    for (let i = 0; i < 90; i++) { const sp = (30 + rnd(i) * 60) * u; const y = (t * sp + rnd(i + 1) * H) % H; const x = (rnd(i + 50) * W + Math.sin(t + i) * 14 * u + W) % W; ctx.beginPath(); ctx.arc(x, y, (1.5 + rnd(i + 9) * 3.5) * u, 0, TAU); ctx.fill(); }
  }
  if (has('petals')) {
    for (let i = 0; i < 34; i++) {
      const sp = (50 + rnd(i) * 70) * u; const y = (t * sp + rnd(i + 1) * H) % (H + 30 * u) - 15 * u; const x = (rnd(i + 70) * W + Math.sin(t * 1.2 + i) * 40 * u + W) % W;
      ctx.save(); ctx.translate(x, y); ctx.rotate(t * 1.5 + i); ctx.fillStyle = i % 3 ? 'rgba(255,140,180,.8)' : 'rgba(255,255,255,.85)';
      ctx.beginPath(); ctx.ellipse(0, 0, 10 * u, 5.5 * u, 0, 0, TAU); ctx.fill(); ctx.restore();
    }
  }
  if (has('trees')) {
    for (let i = 0; i < 12; i++) {
      const x = (i / 11) * W; const h = (220 + rnd(i) * 200) * u; const w = (60 + rnd(i + 3) * 40) * u;
      ctx.fillStyle = i % 2 ? '#174030' : '#1F5440';
      ctx.beginPath(); ctx.moveTo(x, H - h); ctx.lineTo(x - w, H); ctx.lineTo(x + w, H); ctx.fill();
    }
  }
  if (has('stripes')) {
    ['#E2562F', '#F08A24', '#3B2416'].forEach((c, k) => { ctx.fillStyle = c; ctx.fillRect(0, H * 0.14 + k * 26 * u, W, 16 * u); ctx.fillRect(0, H * 0.82 + k * 26 * u, W, 16 * u); });
  }
  if (has('lava')) {
    for (let i = 0; i < 7; i++) {
      const x = W * (0.2 + rnd(i) * 0.6) + Math.sin(t * 0.4 + i) * 60 * u; const y = H * (0.5 + 0.4 * Math.sin(t * 0.25 + i * 1.7)); const R = (60 + rnd(i + 2) * 70) * u * (1 + lvl * 0.2);
      const lg = ctx.createRadialGradient(x, y, 0, x, y, R); lg.addColorStop(0, 'rgba(255,140,60,.9)'); lg.addColorStop(1, 'rgba(255,80,60,0)');
      ctx.fillStyle = lg; ctx.beginPath(); ctx.arc(x, y, R, 0, TAU); ctx.fill();
    }
  }
  if (has('fireworks')) {
    for (let k = 0; k < 4; k++) {
      const cyc = 2.2; const p = ((t + k * 0.55) % cyc) / cyc; const n = Math.floor((t + k * 0.55) / cyc);
      const x = W * (0.2 + rnd(k * 7 + n) * 0.6); const y = H * (0.15 + rnd(k * 3 + n) * 0.3); const R = p * 160 * u;
      const col = ['#FFC48A', '#FF5E7E', '#7CFFCB', '#9DB5FF'][k];
      ctx.globalAlpha = Math.max(0, 1 - p); ctx.fillStyle = col;
      for (let i = 0; i < 24; i++) { const a = (i / 24) * TAU; ctx.beginPath(); ctx.arc(x + Math.cos(a) * R, y + Math.sin(a) * R + p * p * 40 * u, 3.2 * u, 0, TAU); ctx.fill(); }
      ctx.globalAlpha = 1;
    }
  }
  if (has('paper')) {
    ctx.strokeStyle = 'rgba(80,130,200,.35)'; ctx.lineWidth = 2 * u;
    for (let y = 120 * u; y < H; y += 46 * u) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }
    ctx.strokeStyle = 'rgba(220,70,70,.5)'; ctx.beginPath(); ctx.moveTo(90 * u, 0); ctx.lineTo(90 * u, H); ctx.stroke();
  }
  if (has('chalk')) {
    ctx.strokeStyle = '#7A5230'; ctx.lineWidth = 26 * u; ctx.strokeRect(13 * u, 13 * u, W - 26 * u, H - 26 * u);
    ctx.fillStyle = 'rgba(255,255,255,.04)'; for (let i = 0; i < 40; i++) ctx.fillRect(rnd(i) * W, rnd(i + 4) * H, (40 + rnd(i + 2) * 120) * u, 6 * u);
  }
  if (has('bokeh')) {
    for (let i = 0; i < 24; i++) {
      const x = rnd(i) * W + Math.sin(t * 0.4 + i) * 30 * u; const y = rnd(i + 31) * H + Math.cos(t * 0.3 + i) * 30 * u; const R = (24 + rnd(i + 7) * 60) * u;
      const bg = ctx.createRadialGradient(x, y, 0, x, y, R); bg.addColorStop(0, `rgba(255,${170 + Math.round(rnd(i + 3) * 60)},110,.4)`); bg.addColorStop(1, 'rgba(255,200,150,0)');
      ctx.fillStyle = bg; ctx.beginPath(); ctx.arc(x, y, R, 0, TAU); ctx.fill();
    }
  }
}

function viz(ctx, W, H, b, t, lvl, bars, u) {
  const [c1, c2] = b.c;
  const cy = H * 0.5;
  const grad = (y0, y1) => { const gr = ctx.createLinearGradient(0, y0, 0, y1); gr.addColorStop(0, c1); gr.addColorStop(1, c2); return gr; };
  if (b.viz === 'bars' || b.viz === 'rainbow') {
    const n = 32; const gap = (W * 0.8) / n; const x0 = W * 0.1 + gap / 2;
    for (let i = 0; i < n; i++) {
      const h = (8 + bars[i] * 260) * u; const w = gap * 0.62;
      ctx.fillStyle = b.viz === 'rainbow' ? `hsl(${(i / n) * 300 + t * 40}, 95%, 62%)` : grad(cy - h, cy + h);
      ctx.beginPath(); rr(ctx, x0 + i * gap - w / 2, cy - h, w, h * 2, w / 2); ctx.fill();
    }
  } else if (b.viz === 'bottom') {
    const n = 40; const gap = W / n; const base = H * 0.92;
    for (let i = 0; i < n; i++) {
      const v = bars[Math.floor((i / n) * 32)]; const h = (12 + v * 420) * u; const w = gap * 0.7;
      ctx.fillStyle = grad(base - h, base); ctx.beginPath(); rr(ctx, i * gap + (gap - w) / 2, base - h, w, h, w / 2); ctx.fill();
    }
  } else if (b.viz === 'line') {
    ctx.save(); ctx.lineWidth = 7 * u; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = c1;
    ctx.shadowColor = c1; ctx.shadowBlur = 16 * u;
    for (const k of [1, -0.6]) {
      ctx.globalAlpha = k > 0 ? 1 : 0.45; ctx.beginPath();
      for (let x = 0; x <= W; x += 6 * u) {
        const i = Math.min(31, Math.floor((x / W) * 32)); const env = Math.sin((x / W) * Math.PI);
        const y = cy + k * Math.sin(x / W * 14 + t * 6) * bars[i] * 170 * u * env;
        if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
    ctx.restore();
  } else if (b.viz === 'dots') {
    const cols = 16; const rows = 11; const gx = (W * 0.84) / cols; const gy = 30 * u;
    for (let i = 0; i < cols; i++) {
      const on = Math.round(bars[i * 2] * rows);
      for (let j = 0; j < rows; j++) {
        const lit = j < Math.max(1, on); ctx.fillStyle = lit ? (j > rows * 0.7 ? c2 : c1) : 'rgba(255,255,255,.12)';
        ctx.beginPath(); ctx.arc(W * 0.08 + gx * (i + 0.5), cy + (rows / 2 - j) * gy, 10 * u, 0, TAU); ctx.fill();
      }
    }
  } else if (b.viz === 'circle') {
    const R = (120 + lvl * 60) * u;
    for (let i = 0; i < 64; i++) {
      const a = (i / 64) * TAU - Math.PI / 2; const L = (14 + bars[i % 32] * 110) * u;
      ctx.strokeStyle = i % 2 ? c2 : c1; ctx.lineWidth = 7 * u; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(W / 2 + Math.cos(a) * (R + 12 * u), cy + Math.sin(a) * (R + 12 * u)); ctx.lineTo(W / 2 + Math.cos(a) * (R + 12 * u + L), cy + Math.sin(a) * (R + 12 * u + L)); ctx.stroke();
    }
    const cg = ctx.createRadialGradient(W / 2 - R * 0.3, cy - R * 0.3, 4, W / 2, cy, R);
    cg.addColorStop(0, c1); cg.addColorStop(1, c2);
    ctx.fillStyle = cg; ctx.beginPath(); ctx.arc(W / 2, cy, R, 0, TAU); ctx.fill();
    micGlyph(ctx, W / 2, cy, u, b.sky[b.sky.length - 1], 1);
  } else if (b.viz === 'rings') {
    for (let k = 0; k < 6; k++) {
      const p = ((t * 0.6 + k / 6) % 1); const R = (60 + p * 300 + lvl * 40) * u;
      ctx.strokeStyle = k % 2 ? c1 : c2; ctx.globalAlpha = (1 - p) * (0.5 + lvl * 0.5); ctx.lineWidth = (4 + lvl * 8) * u;
      ctx.beginPath(); ctx.arc(W / 2, cy, R, 0, TAU); ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.fillStyle = c1; ctx.beginPath(); ctx.arc(W / 2, cy, (54 + lvl * 26) * u, 0, TAU); ctx.fill();
    micGlyph(ctx, W / 2, cy, u * 0.7, b.sky[b.sky.length - 1], 1);
  } else if (b.viz === 'mic') {
    for (let k = 1; k <= 3; k++) {
      ctx.strokeStyle = c1; ctx.globalAlpha = Math.min(1, lvl * 2.2 - (k - 1) * 0.3); ctx.lineWidth = 9 * u; ctx.lineCap = 'round';
      for (const s of [-1, 1]) { ctx.beginPath(); ctx.arc(W / 2, cy - 20 * u, (110 + k * 46) * u, s > 0 ? -0.45 : Math.PI - 0.45, s > 0 ? 0.45 : Math.PI + 0.45); ctx.stroke(); }
    }
    ctx.globalAlpha = 1;
    micGlyph(ctx, W / 2, cy, u * 2.3, c1, 1 + lvl * 0.06);
  } else if (b.viz === 'vinyl') {
    const R = 250 * u; ctx.save(); ctx.translate(W / 2, cy); ctx.rotate(t * 3.5);
    ctx.fillStyle = '#111'; ctx.beginPath(); ctx.arc(0, 0, R, 0, TAU); ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,.07)'; ctx.lineWidth = 2 * u; for (let k = 50; k < 240; k += 9) { ctx.beginPath(); ctx.arc(0, 0, k * u, 0, TAU); ctx.stroke(); }
    ctx.fillStyle = 'rgba(255,255,255,.12)'; ctx.beginPath(); ctx.moveTo(0, 0); ctx.arc(0, 0, R, -0.3, 0.1); ctx.fill();
    ctx.fillStyle = c1; ctx.beginPath(); ctx.arc(0, 0, 80 * u, 0, TAU); ctx.fill();
    ctx.fillStyle = c2; ctx.fillRect(-40 * u, -6 * u, 80 * u, 12 * u);
    ctx.fillStyle = '#111'; ctx.beginPath(); ctx.arc(0, 0, 8 * u, 0, TAU); ctx.fill();
    ctx.restore();
    const n = 24; const gap = (W * 0.7) / n;
    for (let i = 0; i < n; i++) { const h = (6 + bars[i] * 60) * u; ctx.fillStyle = c1; ctx.fillRect(W * 0.15 + i * gap, H * 0.82 - h, gap * 0.6, h); }
  } else if (b.viz === 'tape') {
    const w = 520 * u; const h = 330 * u; const x = (W - w) / 2; const y = cy - h / 2;
    ctx.fillStyle = '#3B2416'; ctx.beginPath(); rr(ctx, x, y, w, h, 26 * u); ctx.fill();
    ctx.fillStyle = '#F7E7C6'; ctx.beginPath(); rr(ctx, x + 30 * u, y + 30 * u, w - 60 * u, 150 * u, 14 * u); ctx.fill();
    ctx.fillStyle = '#E2562F'; ctx.fillRect(x + 30 * u, y + 60 * u, w - 60 * u, 14 * u);
    ctx.fillStyle = '#2A1A10'; ctx.beginPath(); rr(ctx, x + 110 * u, y + 200 * u, w - 220 * u, 90 * u, 40 * u); ctx.fill();
    for (const s of [-1, 1]) {
      const rx = W / 2 + s * 100 * u; const ry = y + 245 * u;
      ctx.save(); ctx.translate(rx, ry); ctx.rotate(t * 4 * s);
      ctx.fillStyle = '#F7E7C6'; ctx.beginPath(); ctx.arc(0, 0, (30 + lvl * 6) * u, 0, TAU); ctx.fill();
      ctx.fillStyle = '#2A1A10'; for (let k = 0; k < 6; k++) { const a = (k / 6) * TAU; ctx.beginPath(); ctx.arc(Math.cos(a) * 16 * u, Math.sin(a) * 16 * u, 4 * u, 0, TAU); ctx.fill(); }
      ctx.restore();
    }
    const n = 28; const gap = (w - 80 * u) / n;
    for (let i = 0; i < n; i++) { const bh = (4 + bars[i] * 50) * u; ctx.fillStyle = '#3B2416'; ctx.fillRect(x + 40 * u + i * gap, y + 150 * u - bh, gap * 0.6, bh); }
  }
}
function micGlyph(ctx, x, y, u, col, s = 1) {
  ctx.save(); ctx.translate(x, y); ctx.scale(s, s);
  ctx.fillStyle = col; ctx.beginPath(); rr(ctx, -22 * u, -50 * u, 44 * u, 70 * u, 22 * u); ctx.fill();
  ctx.strokeStyle = col; ctx.lineWidth = 8 * u; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.arc(0, 2 * u, 38 * u, 0.15 * Math.PI, 0.85 * Math.PI); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(0, 40 * u); ctx.lineTo(0, 60 * u); ctx.stroke();
  ctx.restore();
}

/** Pretend bars for a still preview (before anything is recorded). */
function demoBars(t) { return Array.from({ length: 32 }, (_, i) => 0.25 + 0.35 * Math.abs(Math.sin(i * 0.55 + t * 3)) * (0.5 + 0.5 * Math.sin(i * 0.21 + 1))); }

/** Draw one picture of a Voice only video. */
export function drawVoice(ctx, W, H, { look = 'waves', t = 0, sound = null, name = '', photo = null, demo = false }) {
  const b = VOICE_BACKGROUNDS.find((x) => x.id === look) || VOICE_BACKGROUNDS[0];
  const u = W / 720; // everything is designed for 720 wide
  const lvl = sound ? levelAt(sound, t) : demo ? 0.4 : 0;
  const bars = sound ? wavesAt(sound, t, 32) : demo ? demoBars(t) : new Array(32).fill(0);
  ctx.save();
  scene(ctx, W, H, b, t, lvl, u, photo);
  viz(ctx, W, H, b, t, lvl, bars, u);
  // footer: who is talking
  ctx.font = `800 ${26 * u}px Nunito, system-ui, sans-serif`; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
  ctx.shadowColor = 'rgba(0,0,0,.35)'; ctx.shadowBlur = 6 * u;
  ctx.fillStyle = b.ink;
  ctx.fillText(name ? `🎙 ${name} · Vemy` : '🎙 Vemy', W / 2, H - 70 * u);
  ctx.restore();
}
