// In-browser creation tools: the camera recorder, the music picker, and the drawing of edited frames
// (filters, effects, transitions, text and stickers) used by the editor (editor.js).
import { api, store } from '../api.js';
import { uploadToCloudinary } from '../backend/cloudinary.js';
import { html, el, $, $$, toast, fmtTime, avatar, hydrateAvatars, modal } from '../ui.js';
import { icons } from '../icons.js';
import { BEATS, beatUrl, beatBlob } from './beats.js';
import { pickRecorderType } from '../views/live.js';
import { showStream, openCamera, cameraError, ensureLive, mediaDuration } from './media-tools.js';
import { applyFilter } from './colour.js';
import { MOODS } from '../moods.js';

export const FILTERS = [
  ['none', 'Normal', 'none'],
  ['vivid', 'Vivid', 'saturate(1.55) contrast(1.08)'],
  ['warm', 'Warm', 'sepia(.28) saturate(1.35) hue-rotate(-8deg)'],
  ['cool', 'Cool', 'saturate(1.1) hue-rotate(14deg) brightness(1.04)'],
  ['bw', 'B&W', 'grayscale(1) contrast(1.12)'],
  ['vintage', 'Vintage', 'sepia(.55) contrast(.9) brightness(1.06) saturate(.9)'],
  ['fade', 'Fade', 'contrast(.82) brightness(1.12) saturate(.75)'],
  ['drama', 'Drama', 'contrast(1.4) saturate(1.25) brightness(.92)'],
  ['glow', 'Glow', 'brightness(1.12) saturate(1.3) blur(.6px)'],
  ['golden', 'Golden hour', 'sepia(.35) saturate(1.45) brightness(1.06) hue-rotate(-12deg) contrast(1.05)'],
  ['beach', 'Beach', 'saturate(1.3) brightness(1.08) hue-rotate(-6deg) contrast(1.04)'],
  ['teal', 'Teal & orange', 'contrast(1.15) saturate(1.25) hue-rotate(-10deg) sepia(.12)'],
  ['film', 'Film', 'contrast(1.05) saturate(.85) sepia(.18) brightness(1.03)'],
  ['noir', 'Noir', 'grayscale(1) contrast(1.6) brightness(.9)'],
  ['silver', 'Silver', 'grayscale(1) brightness(1.15) contrast(.95)'],
  ['pop', 'Pop', 'saturate(1.9) contrast(1.15)'],
  ['pastel', 'Pastel', 'saturate(.6) brightness(1.18) contrast(.88)'],
  ['matte', 'Matte', 'contrast(.86) saturate(.95) brightness(1.04) sepia(.06)'],
  ['clear', 'Clear', 'contrast(1.12) saturate(1.12) brightness(1.03)'],
  ['moody', 'Moody', 'brightness(.85) contrast(1.2) saturate(.8) hue-rotate(8deg)'],
  ['bright', 'Bright', 'brightness(1.22) saturate(1.1)'],
  ['night', 'Night', 'brightness(.8) contrast(1.15) saturate(.7) hue-rotate(22deg)'],
  ['sunset', 'Sunset', 'sepia(.45) saturate(1.6) hue-rotate(-18deg) contrast(1.08)'],
  ['forest', 'Forest', 'saturate(1.25) hue-rotate(-24deg) brightness(.98) contrast(1.06)'],
  ['aura', 'Aura', 'sepia(.22) saturate(1.45) hue-rotate(-12deg) contrast(1.12) brightness(1.03)'],
  ['peach', 'Peach', 'sepia(.3) saturate(1.25) hue-rotate(-20deg) brightness(1.1) contrast(.95)'],
  ['ocean', 'Ocean', 'saturate(1.3) hue-rotate(26deg) contrast(1.06) brightness(1.02)'],
  ['rosy', 'Rosy', 'sepia(.25) saturate(1.35) hue-rotate(-32deg) brightness(1.06)'],
  ['lomo', 'Lomo', 'contrast(1.35) saturate(1.5) brightness(.95)'],
  ['cyber', 'Cyber', 'hue-rotate(40deg) saturate(1.7) contrast(1.15)'],
  ['bluemood', 'Blue mood', 'grayscale(.5) sepia(.35) hue-rotate(185deg) saturate(1.7) brightness(.96)'],
  ['copper', 'Copper', 'grayscale(1) sepia(.8) saturate(2) hue-rotate(-10deg) contrast(1.05)'],
  ['dreamy', 'Dreamy', 'brightness(1.15) saturate(1.2) contrast(.9) blur(.8px)'],
  ['desert', 'Desert', 'sepia(.5) saturate(1.2) contrast(1.1) hue-rotate(-5deg)'],
  ['instant', 'Instant', 'sepia(.2) contrast(1.1) brightness(1.08) saturate(1.2) hue-rotate(-4deg)'],
  ['classic', 'Classic film', 'sepia(.3) contrast(1.2) saturate(1.3) brightness(.98)'],
].map(([id, name, css]) => ({ id, name, css }));

// Fine-tuning on top of a filter (Adjust tab). 0 = unchanged.
export const ADJUST = [
  ['bright', 'Brightness', (v) => `brightness(${1 + v / 100})`],
  ['contrast', 'Contrast', (v) => `contrast(${1 + v / 100})`],
  ['sat', 'Saturation', (v) => `saturate(${1 + v / 100})`],
  ['warm', 'Warmth', (v) => (v >= 0 ? `sepia(${v / 160}) saturate(${1 + v / 300})` : `hue-rotate(${-v / 3}deg)`)],
  ['fade', 'Fade', (v) => `contrast(${1 - Math.max(0, v) / 250}) brightness(${1 + Math.max(0, v) / 400})`],
  ['blur', 'Soften', (v) => `blur(${Math.max(0, v) / 50}px)`],
  ['tint', 'Tint (blue ↔ orange)', null],
  ['vignette', 'Vignette', null],
  ['grain', 'Grain', null],
].map(([id, name, css]) => ({ id, name, css }));
const adjustCss = (a = {}) => ADJUST.filter((x) => x.css && a[x.id]).map((x) => x.css(a[x.id])).join(' ');
/** The full colour filter for an edit: chosen filter + Adjust sliders. */
export function editCss(o = {}) {
  const f = FILTERS.find((x) => x.id === o.filter) || FILTERS[0];
  return [f.css === 'none' ? '' : f.css, adjustCss(o.adjust)].join(' ').trim() || 'none';
}

export const EFFECTS = [
  ['none', 'None'], ['sparkle', 'Sparkle'], ['hearts', 'Hearts'], ['snow', 'Snow'], ['vignette', 'Vignette'],
  ['mirror', 'Mirror'], ['split3', 'Triple'], ['zoom', 'Pulse zoom'], ['retro', 'Retro TV'],
  ['confetti', 'Confetti'], ['bokeh', 'Bokeh lights'], ['rain', 'Rain'], ['stars', 'Starry night'], ['frame', 'Photo frame'],
  ['leak', 'Light leak'], ['split2', 'Side by side'], ['grid4', 'Four up'], ['shake', 'Shake'], ['cinema', 'Cinema bars'],
  ['glitch', 'Glitch'], ['neon', 'Neon frame'], ['flash', 'Beat flash'], ['bubbles', 'Bubbles'], ['petals', 'Petals'],
  ['dust', 'Old film'], ['blurbg', 'Blur fill'], ['kaleido', 'Kaleidoscope'],
].map(([id, name]) => ({ id, name }));

// colours for text in the video (the person's own content, so every colour; the app itself stays orange and blue)
export const TEXT_COLORS = ['#FFFFFF', '#000000', '#FFC48A', '#FFA24A', '#F07E26', '#C65E28', '#0F2060', '#2141B4', '#5C7CFF', '#C8D4FA',
  '#FF3B30', '#FF2D55', '#FF6B9A', '#AF52DE', '#7B2FF7', '#34C759', '#00C2A8', '#30B0C7', '#007AFF', '#FFD60A', '#FFCC00', '#A2845E', '#8E8E93', '#3A3A3C'];
export const TRANSITIONS = [['none', 'None'], ['fade', 'Fade'], ['dip', 'Dip'], ['slide', 'Slide'], ['up', 'Slide up'], ['zoom', 'Zoom'], ['blur', 'Blur'], ['wipe', 'Wipe'], ['circle', 'Circle']]
  .map(([id, name]) => ({ id, name }));
export const STICKERS = ['😍', '😂', '🥰', '😎', '🤩', '🥳', '😭', '😱', '🤔', '😴', '🙌', '👏', '👍', '✌️', '🤙', '💪', '🙏', '🔥',
  '✨', '💯', '⭐', '🌟', '💥', '💫', '🎉', '🎂', '🎁', '🎵', '📸', '🌈', '☀️', '🌙', '🌸', '🌴', '🍕', '🍦', '☕', '🐱', '🐶',
  '🦋', '⚽', '🏆', '🚀', '📍', '💬', '👀', '💙', '🧡'];
// stickers in groups (the first group is the old list, so nothing that was there is lost)
const g = (id, name, list) => ({ id, name, items: [...new Set(list.split(' ').filter(Boolean))] });
export const STICKER_GROUPS = [
  g('top', 'Popular', STICKERS.join(' ')),
  g('faces', 'Faces', '😀 😃 😄 😁 😆 😅 🤣 😂 🙂 🙃 😉 😊 😇 🥰 😍 🤩 😘 😗 😚 😋 😛 😜 🤪 😝 🤑 🤗 🤭 🫢 🤫 🤔 🫡 🤐 🤨 😐 😑 😶 🫥 😏 😒 🙄 😬 😮‍💨 🤥 😌 😔 😪 🤤 😴 😷 🤒 🤕 🤢 🤮 🥵 🥶 🥴 😵 😵‍💫 🤯 🤠 🥳 🥸 😎 🤓 🧐 😕 🫤 😟 🙁 😮 😯 😲 😳 🥺 🥹 😦 😧 😨 😰 😥 😢 😭 😱 😖 😣 😞 😓 😩 😫 🥱 😤 😡 😠 🤬 😈 👿 💀 ☠️ 💩 🤡 👹 👺 👻 👽 👾 🤖 😺 😸 😹 😻 😼 😽 🙀 😿 😾'),
  g('love', 'Love', '❤️ 🧡 💛 💚 💙 💜 🤎 🖤 🤍 🩷 🩵 🩶 ❤️‍🔥 ❤️‍🩹 💔 ❣️ 💕 💞 💓 💗 💖 💘 💝 💟 💌 💋 😘 😍 🥰 😻 💑 💏 👩‍❤️‍👨 🌹 💐 🌷 🫶 🤟'),
  g('hands', 'Hands', '👋 🤚 🖐️ ✋ 🖖 🫱 🫲 👌 🤌 🤏 ✌️ 🤞 🫰 🤟 🤘 🤙 👈 👉 👆 🖕 👇 ☝️ 🫵 👍 👎 ✊ 👊 🤛 🤜 👏 🙌 🫶 👐 🤲 🤝 🙏 ✍️ 💅 🤳 💪 🦾'),
  g('party', 'Party', '🎉 🎊 🥳 🎂 🍰 🧁 🎁 🎈 🎀 🪅 🎆 🎇 ✨ 🎄 🎃 🧧 🏮 🪔 🕌 🌙 ⭐ 🌟 💫 🎵 🎶 🎤 🎧 🎸 🥁 🎹 🎺 🎷 🪩 🕺 💃 🏆 🥇 🎯 🎮 🎬 📸'),
  g('animals', 'Animals', '🐶 🐱 🐭 🐹 🐰 🦊 🐻 🐼 🐻‍❄️ 🐨 🐯 🦁 🐮 🐷 🐸 🐵 🙈 🙉 🙊 🐔 🐧 🐦 🐤 🦆 🦅 🦉 🦇 🐺 🐗 🐴 🦄 🐝 🪱 🐛 🦋 🐌 🐞 🐢 🐍 🦎 🐙 🦑 🦐 🦀 🐡 🐠 🐟 🐬 🐳 🐋 🦈 🐊 🐅 🐆 🦓 🦍 🐘 🦛 🦏 🐪 🦒 🦘 🐃 🐄 🐎 🐑 🐐 🦌 🐕 🐈 🐓 🦚 🦜 🦢 🦩 🐇 🐿️ 🦔'),
  g('food', 'Food', '🍏 🍎 🍐 🍊 🍋 🍌 🍉 🍇 🍓 🫐 🍈 🍒 🍑 🥭 🍍 🥥 🥝 🍅 🍆 🥑 🥦 🌽 🌶️ 🥕 🥔 🍠 🥐 🍞 🥖 🧀 🥚 🍳 🥞 🧇 🥓 🍗 🍖 🌭 🍔 🍟 🍕 🥪 🌮 🌯 🥗 🍝 🍜 🍲 🍛 🍣 🍱 🥟 🍤 🍙 🍚 🍘 🍢 🍡 🍧 🍨 🍦 🥧 🧁 🍰 🎂 🍮 🍭 🍬 🍫 🍿 🍩 🍪 🥛 ☕ 🍵 🧋 🥤 🧃 🍹'),
  g('nature', 'Nature', '🌸 🌺 🌻 🌼 🌷 🌹 🥀 💐 🌱 🌿 ☘️ 🍀 🍃 🍂 🍁 🌾 🌵 🌴 🌳 🌲 🪴 🍄 🌍 🌙 🌛 🌜 🌝 🌞 ⭐ 🌟 ✨ ⚡ 🔥 🌈 ☀️ 🌤️ ⛅ 🌥️ ☁️ 🌧️ ⛈️ 🌩️ ❄️ ☃️ ⛄ 🌬️ 💨 💧 💦 🌊 🌋'),
  g('travel', 'Travel', '🚗 🚕 🚙 🏎️ 🚓 🚑 🚒 🚐 🛻 🚚 🏍️ 🛵 🚲 🛴 ✈️ 🛫 🛬 🚁 🚀 🛸 🚢 ⛵ 🚤 🚂 🚆 🚇 🗺️ 🧭 🏔️ ⛰️ 🏕️ 🏖️ 🏝️ 🏜️ 🏙️ 🌆 🌇 🌃 🌉 🎡 🎢 🏰 🕌 🕍 ⛪ 🛕 📍 🧳 🎒 📷'),
  g('symbols', 'Symbols', '✅ ❌ ⭕ ❗ ❓ ‼️ ⁉️ 💯 🔝 🆕 🆒 🆓 🆗 🆙 🔥 💥 💢 💤 💬 💭 🗯️ 👀 👁️ 🔔 📣 📢 🔊 🎵 ➡️ ⬅️ ⬆️ ⬇️ ↗️ 🔄 ▶️ ⏸️ ⏩ 🔁 ♻️ ⚠️ 🚫 ⛔ 💲 💰 💎 🏷️ 📌 📍 🔗 🕐 ⏰ ⌛ 📅 ✏️ 📝 📚'),
];
// Word stickers: ready-made styled words (they become text, so they can still be changed)
export const WORD_STICKERS = [
  ['WOW', '#F07E26', 'box', 'tall', -0.08], ['OMG', '#FF2D55', 'outline', 'tall', 0.06], ['LOL', '#FFD60A', 'outline', 'round', 0], ['So cute!', '#FF6B9A', 'box', 'round', -0.05],
  ['Yummy!', '#FFCC00', 'box', 'round', 0.05], ['Happy Birthday', '#AF52DE', 'neon', 'script', 0], ['Selamat Hari Raya', '#34C759', 'box', 'classic', 0], ['Happy Deepavali', '#FF9500', 'neon', 'classic', 0],
  ['Gong Xi Fa Cai', '#FF3B30', 'box', 'bold', 0], ['Merry Christmas', '#34C759', 'outline', 'script', 0], ['Love you', '#FF2D55', 'neon', 'script', -0.06], ['Thank you!', '#5C7CFF', 'box', 'round', 0],
  ['Best day ever', '#00C2A8', 'plain', 'bold', 0], ['Wait for it...', '#FFFFFF', 'box', 'mono', 0], ['Part 2', '#F07E26', 'box', 'tall', 0], ['Follow for more', '#2141B4', 'box', 'bold', 0],
  ['NEW', '#FF3B30', 'box', 'tall', -0.1], ['SALE', '#FFD60A', 'box', 'tall', 0.08], ['Good morning', '#FFCC00', 'plain', 'script', 0], ['Good night', '#5C7CFF', 'neon', 'script', 0],
  ['Congrats!', '#AF52DE', 'outline', 'tall', 0], ['Lepak', '#30B0C7', 'box', 'round', 0], ['Sedap!', '#FF9500', 'outline', 'tall', -0.05], ['Jom!', '#F07E26', 'box', 'tall', 0.05],
  ['Weekend vibes', '#00C2A8', 'neon', 'bold', 0], ['Before', '#FFFFFF', 'box', 'mono', 0], ['After', '#F07E26', 'box', 'mono', 0], ['POV:', '#FFFFFF', 'plain', 'bold', 0],
].map(([text, color, style, font, rot]) => ({ text, color, style, font, rot, anim: 'pop' }));
export const FONTS = [
  ['bold', 'Bold', '800 SIZEpx "Nunito", system-ui, sans-serif'],
  ['classic', 'Classic', 'italic 700 SIZEpx Georgia, "Times New Roman", serif'],
  ['script', 'Script', '400 SIZEpx "Snell Roundhand", "Brush Script MT", "Segoe Script", cursive'],
  ['mono', 'Typewriter', '700 SIZEpx "Courier New", ui-monospace, Menlo, monospace'],
  ['round', 'Rounded', '800 SIZEpx ui-rounded, "Arial Rounded MT Bold", "Nunito", sans-serif'],
  ['tall', 'Tall', '900 SIZEpx Impact, "Arial Narrow", "Roboto Condensed", sans-serif'],
].map(([id, name, font]) => ({ id, name, font }));
export const TEXT_ANIMS = [['none', 'None'], ['pop', 'Pop'], ['bounce', 'Bounce'], ['float', 'Float'], ['fade', 'Fade in'], ['type', 'Typewriter'], ['pulse', 'Pulse'], ['spin', 'Spin']]
  .map(([id, name]) => ({ id, name }));
const rand = (i) => { const x = Math.sin(i * 12.9898 + 78.233) * 43758.5453; return x - Math.floor(x); };
export const even = (n) => Math.max(2, Math.round(n / 2) * 2);
let noiseCanvas = null;
function noise() {
  if (noiseCanvas) return noiseCanvas;
  noiseCanvas = document.createElement('canvas'); noiseCanvas.width = 128; noiseCanvas.height = 128;
  const c = noiseCanvas.getContext('2d'); const img = c.createImageData(128, 128);
  for (let i = 0; i < img.data.length; i += 4) { const v = Math.round(rand(i * 0.37 + 1) * 255); img.data[i] = v; img.data[i + 1] = v; img.data[i + 2] = v; img.data[i + 3] = 255; }
  c.putImageData(img, 0, 0);
  return noiseCanvas;
}

// ---------------------------------------------------------------- drawing
export function srcSize(src) { return [src.videoWidth || src.width || 0, src.videoHeight || src.height || 0]; }

/** Draw src scaled to cover the rectangle (dx, dy, dw, dh). */
export function drawCover(ctx, src, dx, dy, dw, dh, { mirror = false, zoom = 1 } = {}) {
  const [sw, sh] = srcSize(src);
  if (!sw || !sh) return;
  const scale = Math.max(dw / sw, dh / sh) * zoom;
  const w = sw * scale;
  const h = sh * scale;
  ctx.save();
  ctx.beginPath(); ctx.rect(dx, dy, dw, dh); ctx.clip();
  if (mirror) { ctx.translate(dx * 2 + dw, 0); ctx.scale(-1, 1); }
  ctx.drawImage(src, dx + (dw - w) / 2, dy + (dh - h) / 2, w, h);
  ctx.restore();
}

function heart(ctx, x, y, s) {
  ctx.beginPath();
  ctx.moveTo(x, y + s * 0.3);
  ctx.bezierCurveTo(x, y, x - s * 0.5, y, x - s * 0.5, y + s * 0.3);
  ctx.bezierCurveTo(x - s * 0.5, y + s * 0.6, x, y + s * 0.8, x, y + s);
  ctx.bezierCurveTo(x, y + s * 0.8, x + s * 0.5, y + s * 0.6, x + s * 0.5, y + s * 0.3);
  ctx.bezierCurveTo(x + s * 0.5, y, x, y, x, y + s * 0.3);
  ctx.fill();
}

function lightColor(hex) {
  const n = parseInt(hex.slice(1), 16);
  return ((n >> 16) * 299 + ((n >> 8) & 255) * 587 + (n & 255) * 114) / 1000 > 150;
}

const pictures = new Map(); // drawn text and stickers, reused while they don't change
/** Draw a text or sticker once (centred in its own small canvas) and keep it. fixedW keeps the typewriter in place. */
function itemPicture(tx, size, lines, fixedW = 0) {
  const sticker = tx.kind === 'sticker';
  const key = [tx.kind || 't', lines.join('\n'), tx.font, Math.round(size * 2), tx.color, tx.style, fixedW].join('|');
  const hit = pictures.get(key);
  if (hit) { pictures.delete(key); pictures.set(key, hit); return hit; }
  const font = sticker ? `${size}px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif`
    : (FONTS.find((f) => f.id === tx.font) || FONTS[0]).font.replace('SIZE', String(size));
  const m = document.createElement('canvas').getContext('2d');
  m.font = font;
  const lh = size * 1.2;
  const tw = Math.max(1, ...lines.map((l) => m.measureText(l).width));
  const w = fixedW || tw; const h = lh * lines.length;
  const pad = Math.ceil(size * 0.7);
  const out = { w, h, c: null };
  if (lines.join('').length) {
    const c = document.createElement('canvas');
    c.width = Math.ceil(w + pad * 2); c.height = Math.ceil(h + pad * 2);
    const x = c.getContext('2d');
    x.font = font; x.textAlign = 'center'; x.textBaseline = 'middle';
    x.translate(c.width / 2, c.height / 2);
    const each = (fn) => lines.forEach((l, i) => fn(l, -h / 2 + lh * (i + 0.5)));
    if (sticker) { x.fillStyle = '#FFC48A'; each((l, y) => x.fillText(l, 0, y)); }
    else if (tx.style === 'box') {
      const bp = size * 0.35;
      x.fillStyle = tx.color; x.beginPath();
      if (x.roundRect) x.roundRect(-tw / 2 - bp, -h / 2 - bp * 0.6, tw + bp * 2, h + bp * 1.2, size * 0.3); else x.rect(-tw / 2 - bp, -h / 2 - bp * 0.6, tw + bp * 2, h + bp * 1.2);
      x.fill();
      x.fillStyle = lightColor(tx.color) ? '#0F2060' : '#FFC48A';
      each((l, y) => x.fillText(l, 0, y));
    } else if (tx.style === 'neon') {
      x.shadowColor = tx.color; x.shadowBlur = size * 0.45; x.fillStyle = tx.color;
      each((l, y) => { x.fillText(l, 0, y); x.fillText(l, 0, y); });
    } else if (tx.style === 'plain') {
      x.shadowColor = 'rgba(8,18,60,.6)'; x.shadowBlur = size * 0.12; x.shadowOffsetY = size * 0.05; x.fillStyle = tx.color;
      each((l, y) => x.fillText(l, 0, y));
    } else {
      x.lineJoin = 'round'; x.lineWidth = size * 0.16;
      x.strokeStyle = lightColor(tx.color) ? 'rgba(15,32,96,.85)' : 'rgba(255,196,138,.9)'; x.fillStyle = tx.color;
      each((l, y) => { x.strokeText(l, 0, y); x.fillText(l, 0, y); });
    }
    out.c = c;
  }
  pictures.set(key, out);
  if (pictures.size > 80) pictures.delete(pictures.keys().next().value);
  return out;
}
/** Free the drawing caches (after the editor closes). */
export function releaseDrawing() {
  pictures.clear();
  if (tmpCanvas) { tmpCanvas.width = 0; tmpCanvas.height = 0; tmpCanvas = null; }
}

let tmpCanvas = null;
/** Mix the last picture of the previous clip (tr.snap) into the start of this one, tr.p = 0..1. */
function drawTransition(ctx, W, H, tr) {
  const { type, snap } = tr;
  const p = Math.min(1, Math.max(0, tr.p));
  const e = p < 0.5 ? 2 * p * p : 1 - (-2 * p + 2) ** 2 / 2;
  ctx.save();
  if (type === 'fade') { ctx.globalAlpha = 1 - e; ctx.drawImage(snap, 0, 0, W, H); }
  else if (type === 'dip') {
    if (p < 0.5) { ctx.drawImage(snap, 0, 0, W, H); ctx.globalAlpha = p * 2; } else ctx.globalAlpha = (1 - p) * 2;
    ctx.fillStyle = '#0F2060'; ctx.fillRect(0, 0, W, H);
  } else if (type === 'slide' || type === 'up') {
    tmpCanvas ||= document.createElement('canvas');
    if (tmpCanvas.width !== W || tmpCanvas.height !== H) { tmpCanvas.width = W; tmpCanvas.height = H; }
    const t = tmpCanvas.getContext('2d'); t.clearRect(0, 0, W, H); t.drawImage(ctx.canvas, 0, 0, W, H, 0, 0, W, H);
    if (type === 'slide') { ctx.drawImage(snap, -e * W, 0, W, H); ctx.drawImage(tmpCanvas, (1 - e) * W, 0, W, H); }
    else { ctx.drawImage(snap, 0, -e * H, W, H); ctx.drawImage(tmpCanvas, 0, (1 - e) * H, W, H); }
  } else if (type === 'zoom') {
    ctx.globalAlpha = 1 - e; ctx.translate(W / 2, H / 2); ctx.scale(1 + e * 0.6, 1 + e * 0.6); ctx.drawImage(snap, -W / 2, -H / 2, W, H);
  } else if (type === 'blur') {
    const px = Math.max(0.01, (p < 0.5 ? p : 1 - p) * 2 * (W / 50));
    if (p < 0.5) ctx.drawImage(snap, 0, 0, W, H);
    ctx.restore(); applyFilter(ctx, 0, 0, W, H, `blur(${px.toFixed(2)}px)`); return;
  } else if (type === 'wipe') {
    ctx.beginPath(); ctx.rect(e * W, 0, W - e * W, H); ctx.clip(); ctx.drawImage(snap, 0, 0, W, H);
  } else if (type === 'circle') {
    ctx.beginPath(); ctx.rect(0, 0, W, H); ctx.arc(W / 2, H / 2, e * Math.hypot(W, H) / 2, 0, Math.PI * 2); ctx.clip('evenodd'); ctx.drawImage(snap, 0, 0, W, H);
  }
  ctx.restore();
}

/** Canvas "Fit": the whole picture inside the frame, on a blurred copy of itself or a colour. */
function drawFit(ctx, src, W, H, o) {
  const bg = o.bg || 'blur';
  if (bg === 'blur') {
    drawCover(ctx, src, 0, 0, W, H, { mirror: o.mirror, zoom: 1.25 });
    applyFilter(ctx, 0, 0, W, H, `blur(${Math.max(6, W / 45)}px) brightness(.75)`);
  } else { ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H); }
  const [sw, sh] = srcSize(src);
  if (!sw || !sh) return;
  const sc = Math.min(W / sw, H / sh) * (o.kb || 1); const w = sw * sc; const h = sh * sc;
  ctx.save(); ctx.beginPath(); ctx.rect(0, 0, W, H); ctx.clip();
  if (o.mirror) { ctx.translate(W, 0); ctx.scale(-1, 1); }
  ctx.drawImage(src, (W - w) / 2, (H - h) / 2, w, h); ctx.restore();
}

export const PIP_SHAPES = [['round', 'Rounded'], ['rect', 'Square corners'], ['circle', 'Circle'], ['heart', 'Heart'], ['star', 'Star']].map(([id, name]) => ({ id, name }));
export const PIP_BORDERS = [['none', 'None'], ['#FFFFFF', 'White'], ['#F07E26', 'Orange'], ['#FFC48A', 'Peach'], ['#0F2060', 'Navy'], ['#000000', 'Black']].map(([id, name]) => ({ id, name }));
function shapePath(ctx, shape, w, h) {
  ctx.beginPath();
  if (shape === 'circle') { ctx.arc(0, 0, Math.min(w, h) / 2, 0, Math.PI * 2); return; }
  if (shape === 'heart') {
    const s = Math.min(w, h); const y0 = -s / 2;
    ctx.moveTo(0, y0 + s * 0.28);
    ctx.bezierCurveTo(0, y0, -s * 0.5, y0, -s * 0.5, y0 + s * 0.3);
    ctx.bezierCurveTo(-s * 0.5, y0 + s * 0.62, 0, y0 + s * 0.8, 0, y0 + s);
    ctx.bezierCurveTo(0, y0 + s * 0.8, s * 0.5, y0 + s * 0.62, s * 0.5, y0 + s * 0.3);
    ctx.bezierCurveTo(s * 0.5, y0, 0, y0, 0, y0 + s * 0.28);
    return;
  }
  if (shape === 'star') {
    const R = Math.min(w, h) / 2; const r = R * 0.48;
    for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + (i * Math.PI) / 5; const q = i % 2 ? r : R; ctx[i ? 'lineTo' : 'moveTo'](Math.cos(a) * q, Math.sin(a) * q); }
    ctx.closePath(); return;
  }
  if (shape === 'round' && ctx.roundRect) { ctx.roundRect(-w / 2, -h / 2, w, h, Math.min(w, h) * 0.09); return; }
  ctx.rect(-w / 2, -h / 2, w, h);
}
/** Picture in picture: a second video or photo on top, in a shape, with a border; tx.frame is its current picture. */
function drawPip(ctx, W, H, tx, lt, u) {
  const src = tx.frame;
  let w = tx.size * u; let h = w * (tx.ar || 1.7778);
  if (['circle', 'heart', 'star'].includes(tx.shape)) h = w;
  const cx = tx.x * W; const cy = tx.y * H;
  const box = { id: tx.id, kind: 'pip', x: (cx - w / 2) / W, y: (cy - h / 2) / H, w: w / W, h: h / H, cx, cy, pw: w, ph: h, rot: tx.rot || 0 };
  if (!src) return box;
  const an = tx.anim || 'none';
  let sc = 1; let dy = 0; let rot = 0; let alpha = tx.opacity ?? 1;
  if (an === 'pop') { const p = Math.min(1, lt / 0.35); sc = p < 1 ? Math.max(0.01, 1 + 2.7 * (p - 1) ** 3 + 1.7 * (p - 1) ** 2) : 1; }
  else if (an === 'bounce') dy = -Math.abs(Math.sin(lt * 3.2)) * 0.035 * H;
  else if (an === 'float') dy = Math.sin(lt * 2) * 0.015 * H;
  else if (an === 'fade') alpha *= Math.min(1, lt / 0.9);
  else if (an === 'pulse') sc = 1 + 0.05 * Math.sin(lt * 6);
  else if (an === 'spin') rot = Math.sin(lt * 2.5) * 0.12;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(cx, cy + dy); ctx.rotate(rot + (tx.rot || 0)); ctx.scale(sc, sc);
  if (tx.border && tx.border !== 'none') { ctx.save(); ctx.shadowColor = 'rgba(8,18,60,.45)'; ctx.shadowBlur = 14 * u; shapePath(ctx, tx.shape, w, h); ctx.fillStyle = tx.border; ctx.fill(); ctx.restore(); }
  ctx.save(); shapePath(ctx, tx.shape, w, h); ctx.clip();
  drawCover(ctx, src, -w / 2, -h / 2, w, h);
  ctx.restore();
  if (tx.border && tx.border !== 'none') { shapePath(ctx, tx.shape, w, h); ctx.lineWidth = 6 * u; ctx.strokeStyle = tx.border; ctx.lineJoin = 'round'; ctx.stroke(); }
  ctx.restore();
  return box;
}

/**
 * Draw one output frame. o = { filter, effect, texts, mirror }. Returns text hit boxes (for dragging).
 */
export function drawFrame(ctx, W, H, src, t, o = {}) {
  ctx.save();
  ctx.fillStyle = '#0F2060';
  ctx.fillRect(0, 0, W, H);
  const effect = o.effect || 'none';
  let area = [0, 0, W, H]; // the part showing the video, which gets the colour filter
  if (src) {
    if (effect === 'zoom') drawCover(ctx, src, 0, 0, W, H, { mirror: o.mirror, zoom: 1.04 + 0.05 * Math.sin(t * Math.PI * 2 * 1.1) });
    else if (effect === 'shake') { ctx.save(); ctx.translate(Math.sin(t * 37) * 6 * (W / 720), Math.cos(t * 29) * 6 * (W / 720)); drawCover(ctx, src, 0, 0, W, H, { mirror: o.mirror, zoom: 1.04 }); ctx.restore(); }
    else if (effect === 'split2') for (let i = 0; i < 2; i++) drawCover(ctx, src, (W / 2) * i, 0, W / 2, H, { mirror: o.mirror !== (i === 1) });
    else if (effect === 'grid4') for (let i = 0; i < 4; i++) drawCover(ctx, src, (W / 2) * (i % 2), (H / 2) * Math.floor(i / 2), W / 2, H / 2, { mirror: o.mirror });
    else if (effect === 'frame') {
      const m = Math.round(W * 0.06);
      ctx.fillStyle = '#FFD9B0'; ctx.fillRect(0, 0, W, H);
      drawCover(ctx, src, m, m, W - m * 2, H - m * 4, { mirror: o.mirror });
      area = [m, m, W - m * 2, H - m * 4];
    } else if (effect === 'blurbg') {
      // the whole picture, smaller, on a soft blurred copy of itself
      drawCover(ctx, src, 0, 0, W, H, { mirror: o.mirror, zoom: 1.2 });
      applyFilter(ctx, 0, 0, W, H, `blur(${Math.max(4, W / 60)}px) brightness(.8)`);
      const [sw, sh] = srcSize(src);
      if (sw && sh) {
        const sc = Math.min(W / sw, H / sh) * 0.86; const w = sw * sc; const h = sh * sc;
        ctx.save(); ctx.beginPath(); ctx.roundRect?.((W - w) / 2, (H - h) / 2, w, h, 18 * (W / 720)); if (!ctx.roundRect) ctx.rect((W - w) / 2, (H - h) / 2, w, h); ctx.clip();
        if (o.mirror) { ctx.translate(W, 0); ctx.scale(-1, 1); }
        ctx.drawImage(src, (W - w) / 2, (H - h) / 2, w, h); ctx.restore();
      }
    } else if (effect === 'kaleido') {
      drawCover(ctx, src, 0, 0, W / 2, H / 2, { mirror: o.mirror });
      for (const [sx, sy] of [[-1, 1], [1, -1], [-1, -1]]) {
        ctx.save(); ctx.translate(sx < 0 ? W : 0, sy < 0 ? H : 0); ctx.scale(sx, sy);
        ctx.drawImage(ctx.canvas, 0, 0, W / 2, H / 2, 0, 0, W / 2, H / 2); ctx.restore();
      }
    } else if (effect === 'split3') for (let i = 0; i < 3; i++) drawCover(ctx, src, 0, (H / 3) * i, W, H / 3, { mirror: o.mirror });
    else if (effect === 'mirror') {
      drawCover(ctx, src, 0, 0, W, H, { mirror: o.mirror });
      ctx.save(); ctx.beginPath(); ctx.rect(W / 2, 0, W / 2, H); ctx.clip();
      drawCover(ctx, src, 0, 0, W, H, { mirror: !o.mirror });
      ctx.restore();
    } else if (o.fit) drawFit(ctx, src, W, H, o);
    else drawCover(ctx, src, 0, 0, W, H, { mirror: o.mirror, zoom: o.kb || 1 });
    if (o.trans) drawTransition(ctx, W, H, o.trans);
    const css = editCss(o);
    if (css !== 'none') applyFilter(ctx, area[0], area[1], area[2], area[3], css, o.strength ?? 1);
  }

  const adj = o.adjust || {};
  if (adj.tint) {
    ctx.save(); ctx.globalCompositeOperation = 'soft-light';
    ctx.globalAlpha = Math.min(1, Math.abs(adj.tint) / 100) * 0.75;
    ctx.fillStyle = adj.tint > 0 ? '#F07E26' : '#2141B4';
    ctx.fillRect(area[0], area[1], area[2], area[3]); ctx.restore();
  }
  if (adj.grain > 0) {
    ctx.save(); ctx.globalCompositeOperation = 'overlay'; ctx.globalAlpha = Math.min(1, adj.grain / 100) * 0.55;
    const n = noise(); const ox = Math.floor(rand(Math.floor(t * 24)) * 128); const oy = Math.floor(rand(Math.floor(t * 24) + 5) * 128);
    ctx.translate(-ox, -oy); ctx.fillStyle = ctx.createPattern(n, 'repeat'); ctx.fillRect(area[0] + ox, area[1] + oy, area[2], area[3]); ctx.restore();
  }
  if (adj.vignette > 0) {
    const g = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.3, W / 2, H / 2, Math.max(W, H) * 0.72);
    g.addColorStop(0, 'rgba(8,18,60,0)'); g.addColorStop(1, `rgba(8,18,60,${Math.min(1, adj.vignette / 100) * 0.85})`);
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  }
  const u = W / 720; // unit relative to a 720 px wide frame
  if (effect === 'vignette' || effect === 'retro') {
    const g = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.35, W / 2, H / 2, Math.max(W, H) * 0.75);
    g.addColorStop(0, 'rgba(8,18,60,0)');
    g.addColorStop(1, effect === 'retro' ? 'rgba(8,18,60,.55)' : 'rgba(8,18,60,.7)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  }
  if (effect === 'retro') {
    ctx.fillStyle = 'rgba(8,18,60,.18)';
    for (let y = 0; y < H; y += 4 * u) ctx.fillRect(0, y, W, 1.5 * u);
    ctx.fillStyle = `rgba(255,196,138,${0.02 + 0.03 * rand(Math.floor(t * 24))})`;
    ctx.fillRect(0, 0, W, H);
  }
  if (effect === 'sparkle') {
    for (let i = 0; i < 40; i++) {
      const a = 0.5 + 0.5 * Math.sin(t * 3 + i * 1.7);
      const x = rand(i) * W; const y = rand(i + 99) * H; const s = (3 + rand(i + 7) * 7) * u * a;
      ctx.fillStyle = `rgba(255,255,240,${a})`;
      ctx.beginPath();
      ctx.moveTo(x, y - s * 2); ctx.lineTo(x + s * 0.4, y - s * 0.4); ctx.lineTo(x + s * 2, y); ctx.lineTo(x + s * 0.4, y + s * 0.4);
      ctx.lineTo(x, y + s * 2); ctx.lineTo(x - s * 0.4, y + s * 0.4); ctx.lineTo(x - s * 2, y); ctx.lineTo(x - s * 0.4, y - s * 0.4);
      ctx.fill();
    }
  }
  if (effect === 'hearts') {
    for (let i = 0; i < 16; i++) {
      const speed = (60 + rand(i) * 90) * u;
      const y = H + 60 * u - ((t * speed + rand(i + 3) * (H + 120 * u)) % (H + 120 * u));
      const x = rand(i + 11) * W + Math.sin(t * 2 + i) * 18 * u;
      ctx.fillStyle = `rgba(255,${100 + Math.round(rand(i + 8) * 70)},${20 + Math.round(rand(i + 2) * 50)},.85)`;
      heart(ctx, x, y, (18 + rand(i + 21) * 22) * u);
    }
  }
  if (effect === 'confetti') {
    const cols = ['#F07E26', '#FFA24A', '#2141B4', '#9DB5FF', '#FFC48A'];
    for (let i = 0; i < 70; i++) {
      const speed = (90 + rand(i) * 120) * u;
      const y = (t * speed + rand(i + 1) * H) % (H + 20 * u) - 10 * u;
      const x = rand(i + 40) * W + Math.sin(t * 3 + i) * 10 * u;
      ctx.save(); ctx.translate(x, y); ctx.rotate(t * 4 + i); ctx.fillStyle = cols[i % cols.length];
      ctx.fillRect(-5 * u, -2.5 * u, 10 * u, 5 * u); ctx.restore();
    }
  }
  if (effect === 'bokeh') {
    for (let i = 0; i < 22; i++) {
      const x = (rand(i) * W + Math.sin(t * 0.4 + i) * 30 * u); const y = (rand(i + 31) * H + Math.cos(t * 0.3 + i) * 30 * u);
      const r = (20 + rand(i + 7) * 50) * u;
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, `rgba(255,${170 + Math.round(rand(i + 3) * 60)},${110 + Math.round(rand(i + 5) * 60)},.35)`); g.addColorStop(1, 'rgba(255,200,150,0)');
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
    }
  }
  if (effect === 'rain') {
    ctx.strokeStyle = 'rgba(200,225,235,.55)'; ctx.lineWidth = 1.5 * u;
    for (let i = 0; i < 110; i++) {
      const speed = (700 + rand(i) * 500) * u;
      const y = (t * speed + rand(i + 2) * H) % H; const x = (rand(i + 60) * W + y * 0.12) % W;
      ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + 4 * u, y + 22 * u); ctx.stroke();
    }
    ctx.fillStyle = 'rgba(10,30,40,.12)'; ctx.fillRect(0, 0, W, H);
  }
  if (effect === 'stars') {
    ctx.fillStyle = 'rgba(5,15,30,.35)'; ctx.fillRect(0, 0, W, H);
    for (let i = 0; i < 90; i++) {
      const a = 0.35 + 0.65 * Math.abs(Math.sin(t * (1 + rand(i) * 2) + i));
      ctx.fillStyle = `rgba(255,255,240,${a})`;
      ctx.beginPath(); ctx.arc(rand(i + 3) * W, rand(i + 8) * H * 0.7, (0.8 + rand(i + 1) * 1.8) * u, 0, Math.PI * 2); ctx.fill();
    }
  }
  if (effect === 'leak') {
    const x = W * (0.5 + 0.5 * Math.sin(t * 0.6));
    const g = ctx.createRadialGradient(x, H * 0.2, 0, x, H * 0.2, W * 0.9);
    g.addColorStop(0, 'rgba(255,150,60,.42)'); g.addColorStop(1, 'rgba(255,120,40,0)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  }
  if (effect === 'cinema') {
    const bar = H * 0.11; ctx.fillStyle = '#0F2060'; ctx.fillRect(0, 0, W, bar); ctx.fillRect(0, H - bar, W, bar);
  }
  if (effect === 'snow') {
    ctx.fillStyle = 'rgba(255,196,138,.85)';
    for (let i = 0; i < 80; i++) {
      const speed = (40 + rand(i) * 70) * u;
      const y = (t * speed + rand(i + 1) * H) % H;
      const x = (rand(i + 50) * W + Math.sin(t + i) * 14 * u) % W;
      ctx.beginPath(); ctx.arc(x, y, (1.5 + rand(i + 9) * 3) * u, 0, Math.PI * 2); ctx.fill();
    }
  }

  if (effect === 'glitch') {
    const beat = t % 1.1;
    if (beat < 0.22) {
      const seed = Math.floor(t * 18);
      for (let i = 0; i < 7; i++) {
        const y = rand(seed + i) * H; const h = (8 + rand(seed + i + 40) * 60) * u; const dx = (rand(seed + i + 80) - 0.5) * 70 * u;
        ctx.drawImage(ctx.canvas, 0, y, W, h, dx, y, W, h);
      }
      ctx.save(); ctx.globalCompositeOperation = 'screen';
      ctx.fillStyle = 'rgba(240,126,38,.22)'; ctx.fillRect(0, rand(seed) * H, W, 30 * u);
      ctx.fillStyle = 'rgba(33,65,180,.3)'; ctx.fillRect(0, rand(seed + 3) * H, W, 22 * u);
      ctx.restore();
    }
  }
  if (effect === 'neon') {
    const m = 22 * u; const hue = 0.5 + 0.5 * Math.sin(t * 2.4);
    ctx.save(); ctx.lineWidth = 7 * u; ctx.lineJoin = 'round';
    ctx.shadowBlur = 26 * u; ctx.shadowColor = hue > 0.5 ? '#F07E26' : '#5C7CFF';
    ctx.strokeStyle = hue > 0.5 ? '#FFA24A' : '#9DB5FF';
    ctx.beginPath(); ctx.roundRect?.(m, m, W - m * 2, H - m * 2, 28 * u); if (!ctx.roundRect) ctx.rect(m, m, W - m * 2, H - m * 2); ctx.stroke();
    ctx.restore();
  }
  if (effect === 'flash') {
    const ph = (t * 2) % 1; // two beats a second
    const a = Math.max(0, 0.38 - ph * 1.6);
    if (a > 0) { ctx.fillStyle = `rgba(255,196,138,${a})`; ctx.fillRect(0, 0, W, H); }
  }
  if (effect === 'bubbles') {
    ctx.lineWidth = 2 * u;
    for (let i = 0; i < 26; i++) {
      const speed = (50 + rand(i) * 80) * u; const r = (8 + rand(i + 4) * 26) * u;
      const y = H + r - ((t * speed + rand(i + 9) * (H + r * 2)) % (H + r * 2));
      const x = rand(i + 17) * W + Math.sin(t * 1.5 + i) * 16 * u;
      ctx.strokeStyle = 'rgba(157,181,255,.75)'; ctx.fillStyle = 'rgba(157,181,255,.12)';
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.fillStyle = 'rgba(255,196,138,.7)'; ctx.beginPath(); ctx.arc(x - r * 0.35, y - r * 0.35, r * 0.18, 0, Math.PI * 2); ctx.fill();
    }
  }
  if (effect === 'petals') {
    for (let i = 0; i < 30; i++) {
      const speed = (60 + rand(i) * 70) * u;
      const y = (t * speed + rand(i + 1) * H) % (H + 30 * u) - 15 * u;
      const x = (rand(i + 70) * W + Math.sin(t * 1.2 + i) * 40 * u + W) % W;
      ctx.save(); ctx.translate(x, y); ctx.rotate(t * 1.5 + i);
      ctx.fillStyle = i % 3 ? 'rgba(255,170,120,.85)' : 'rgba(240,126,38,.8)';
      ctx.beginPath(); ctx.ellipse(0, 0, 9 * u, 5 * u, 0, 0, Math.PI * 2); ctx.fill(); ctx.restore();
    }
  }
  if (effect === 'dust') {
    const f = Math.floor(t * 18);
    ctx.fillStyle = 'rgba(255,214,170,.06)'; ctx.fillRect(0, 0, W, H);
    for (let i = 0; i < 14; i++) {
      ctx.fillStyle = i % 2 ? 'rgba(15,32,96,.7)' : 'rgba(255,214,170,.7)';
      ctx.beginPath(); ctx.arc(rand(f * 31 + i) * W, rand(f * 17 + i) * H, (0.8 + rand(f + i) * 2.4) * u, 0, Math.PI * 2); ctx.fill();
    }
    ctx.strokeStyle = 'rgba(255,214,170,.35)'; ctx.lineWidth = 1.2 * u;
    for (let i = 0; i < 2; i++) { const x = rand(Math.floor(t * 3) + i * 9) * W; ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x + 6 * u, H); ctx.stroke(); }
    const g = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.35, W / 2, H / 2, Math.max(W, H) * 0.75);
    g.addColorStop(0, 'rgba(8,18,60,0)'); g.addColorStop(1, 'rgba(40,24,8,.45)'); ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  }

  // text and stickers (with their animation): each one is drawn once into a small picture that is kept and
  // reused every frame (drawing emoji and outlined text 30 times a second is slow on phones)
  const boxes = [];
  for (const tx of o.texts || []) {
    if ((tx.start != null && t < tx.start) || (tx.end != null && t > tx.end)) continue; // not shown at this moment
    // o.animLt: the editor's paused preview plays the animations on a loop (the finished video uses the real time)
    const lt = o.animLt != null && tx.anim && tx.anim !== 'none' ? o.animLt : t - (tx.start || 0);
    if (tx.kind === 'pip') { const b = drawPip(ctx, W, H, tx, lt, u); if (b) boxes.push(b); continue; }
    const sticker = tx.kind === 'sticker';
    const lines = String(tx.text).split('\n');
    const full = itemPicture(tx, tx.size * u, lines);
    const cx = tx.x * W;
    const cy = tx.y * H;
    const w = full.w; const h = full.h;
    boxes.push({ id: tx.id, kind: tx.kind || 'text', x: (cx - w / 2) / W, y: (cy - h / 2) / H, w: w / W, h: h / H, cx, cy, pw: w, ph: h, rot: tx.rot || 0 });
    // animation
    const an = tx.anim || 'none';
    let sc = 1; let dy = 0; let rot = 0; let alpha = 1; let pic = full;
    if (an === 'pop') { const p = Math.min(1, lt / 0.35); sc = p < 1 ? Math.max(0.01, 1 + 2.7 * (p - 1) ** 3 + 1.7 * (p - 1) ** 2) : 1; }
    else if (an === 'bounce') dy = -Math.abs(Math.sin(lt * 3.2)) * 0.035 * H;
    else if (an === 'float') dy = Math.sin(lt * 2) * 0.015 * H;
    else if (an === 'fade') alpha = Math.min(1, lt / 0.9);
    else if (an === 'pulse') sc = 1 + 0.08 * Math.sin(lt * 6);
    else if (an === 'spin') rot = sticker ? lt * 2 : Math.sin(lt * 2.5) * 0.12;
    else if (an === 'type' && !sticker) {
      let n = Math.floor(lt * 14);
      const total = lines.reduce((m, l) => m + l.length, 0);
      if (n < total) { pic = itemPicture(tx, tx.size * u, lines.map((l) => { const part = l.slice(0, Math.max(0, n)); n -= l.length; return part; }), full.w); }
    }
    if (!pic.c) continue;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(cx, cy + dy); ctx.rotate(rot + (tx.rot || 0)); ctx.scale(sc, sc);
    ctx.drawImage(pic.c, -pic.c.width / 2, -pic.c.height / 2);
    ctx.restore();
  }
  // Fade in from / out to dark at the start and end of the whole video
  if (o.duration && (o.fadeIn || o.fadeOut)) {
    let a = 0;
    if (o.fadeIn && t < o.fadeIn) a = 1 - t / o.fadeIn;
    if (o.fadeOut && t > o.duration - o.fadeOut) a = Math.max(a, (t - (o.duration - o.fadeOut)) / o.fadeOut);
    if (a > 0) { ctx.globalAlpha = Math.min(1, a); ctx.fillStyle = '#000000'; ctx.fillRect(0, 0, W, H); ctx.globalAlpha = 1; }
  }
  ctx.restore();
  return boxes;
}

// ---------------------------------------------------------------- media helpers
/** A <video> whose metadata is loaded and whose duration is finite (browser-recorded WebM reports Infinity). */
export function loadVideo(url) {
  return new Promise((resolve, reject) => {
    const v = document.createElement('video');
    v.preload = 'auto';
    v.playsInline = true;
    v.crossOrigin = 'anonymous';
    v.onerror = () => reject(new Error("This video can't be played in your browser."));
    v.onloadedmetadata = () => {
      if (Number.isFinite(v.duration) && v.duration > 0) { resolve(v); return; }
      v.currentTime = 1e9;
      const ok = () => { v.ontimeupdate = null; clearTimeout(t); v.currentTime = 0; resolve(v); };
      v.ontimeupdate = ok;
      const t = setTimeout(ok, 5000); // some phones never report it: carry on rather than hang on "loading"
    };
    v.src = url;
  });
}

export function seek(v, t) {
  return new Promise((resolve) => {
    if (Math.abs(v.currentTime - t) < 0.01) { resolve(); return; }
    const done = () => { v.removeEventListener('seeked', done); resolve(); };
    v.addEventListener('seeked', done);
    v.currentTime = t;
    setTimeout(done, 1500);
  });
}

// ---------------------------------------------------------------- overlays
export function overlay(cls, label) {
  const root = el(html`<div class="cstudio ${cls}" role="dialog" aria-modal="true" aria-label="${label}"></div>`);
  document.body.append(root);
  document.body.classList.add('studio-open');
  const prev = document.activeElement;
  return {
    root,
    close() { root.remove(); if (!$('.cstudio')) document.body.classList.remove('studio-open'); prev?.focus?.(); },
  };
}

async function getCamera(facing) {
  return openCamera(facing, { echoCancellation: true, noiseSuppression: true });
}

/**
 * Camera recorder. Tap to record, tap to pause, record more, then Done.
 * remix: { type: 'duet', video } records side by side with the original.
 * music: { url, title } plays while recording (use headphones to keep it out of the mic).
 * Resolves { blob, duration } or null when closed.
 */
export function openRecorder({ remix = null, music = null, maxSeconds = 60 } = {}) {
  return new Promise((resolve) => {
    const type = pickRecorderType();
    if (!type || !navigator.mediaDevices?.getUserMedia) {
      toast("Recording isn't supported in this browser. Upload a video instead.", 'error');
      resolve(null);
      return;
    }
    const duet = remix?.type === 'duet';
    const ov = overlay('studio-cam', 'Record video');
    ov.root.append(el(html`<div class="cam">
      <div class="cam-stage ${duet ? 'duet' : ''}">
        <video class="cam-video mirror" playsinline muted autoplay></video>
        <canvas class="cam-canvas" hidden></canvas>
        <div class="cam-count" hidden></div>
        <div class="cam-progress"><div class="cam-fill"></div></div>
        <span class="cam-time">00:00</span>
      </div>
      <div class="cam-top">
        <button class="icon-btn cam-x" aria-label="Close">${icons.close}</button>
        ${music ? html`<span class="cam-music">${icons.music}<span>${music.title}</span></span>` : html`<span></span>`}
        <div class="cam-side">
          <button class="icon-btn cam-flip" aria-label="Switch camera">${icons.flip}</button>
          <button class="icon-btn cam-timer" aria-pressed="false" aria-label="3 second timer">${icons.timer}</button>
          <label class="icon-btn cam-native" aria-label="Record with the phone's own camera app" title="Phone camera">${icons.camera}<input type="file" accept="video/*" capture="user" hidden></label>
        </div>
      </div>
      <div class="cam-bottom">
        <div class="chips cam-lens" role="radiogroup" aria-label="Maximum length">${[[15, '15s'], [60, '60s'], [180, '3m']].map(([n, l]) => html`<button class="chip" role="radio" data-max="${n}" aria-checked="${n === maxSeconds}" aria-selected="${n === maxSeconds}">${l}</button>`)}</div>
        <div class="cam-row">
          <button class="btn cam-retake" disabled>Retake</button>
          <button class="cam-rec" aria-label="Start recording" disabled><span></span></button>
          <button class="btn btn-primary cam-done" disabled>${icons.check} Done</button>
        </div>
        <p class="cam-msg muted small" hidden></p>
      </div>
    </div>`));
    const r = ov.root;
    const video = $('.cam-video', r);
    const canvas = $('.cam-canvas', r);
    const fill = $('.cam-fill', r);
    const timeEl = $('.cam-time', r);
    const recBtn = $('.cam-rec', r);
    const doneBtn = $('.cam-done', r);
    const retakeBtn = $('.cam-retake', r);
    const msg = $('.cam-msg', r);
    let cam = null;
    let facing = 'user';
    let rec = null;
    let chunks = [];
    let elapsed = 0;
    let segStart = 0;
    let state = 'idle'; // idle | counting | recording | paused
    let max = maxSeconds;
    let raf = 0;
    let timerOn = false;
    let ac = null;
    let original = null;
    let musicEl = null;
    let recStream = null;
    let closed = false;

    const now = () => (state === 'recording' ? elapsed + (performance.now() - segStart) / 1000 : elapsed);
    const showMsg = (t) => { msg.textContent = t; msg.hidden = !t; };

    async function startCamera() {
      cam?.getTracks().forEach((t) => t.stop());
      try {
        cam = await getCamera(facing);
      } catch (ex) {
        showMsg(cameraError(ex));
        return false;
      }
      await showStream(video, cam, { mirror: facing === 'user' });
      if (cam.noMic) { showMsg('Microphone is off - recording without sound.'); setTimeout(() => showMsg(''), 4000); }
      ensureLive(video, $('.cam-stage', r)).then((ok) => {
        if (!ok && !closed) showMsg("The camera picture won't show on this phone. Tap the camera button at the top right to record with your phone's camera app instead.");
      });
      return true;
    }

    async function setupStreams() {
      if (duet) {
        // Side by side: you on the left, the original on the right, both voices mixed.
        canvas.width = 720; canvas.height = 640;
        canvas.hidden = false;
        video.classList.add('offscreen');
        ac = new AudioContext();
        original = await loadVideo((remix.video.smallUrl ? remix.video.videoUrl : remix.video.videoUrlAlt) || remix.video.videoUrl);
        original.loop = false;
        const dest = ac.createMediaStreamDestination();
        const os = ac.createMediaElementSource(original);
        os.connect(dest); os.connect(ac.destination);
        if (cam.getAudioTracks().length) ac.createMediaStreamSource(cam).connect(dest);
        recStream = new MediaStream([...canvas.captureStream(30).getVideoTracks(), ...dest.stream.getAudioTracks()]);
        max = Math.min(max, Math.max(1, Math.floor(original.duration)));
      } else {
        recStream = cam;
      }
      if (music) {
        musicEl = new Audio(music.url);
        musicEl.loop = true;
        musicEl.currentTime = music.start || 0;
      }
    }

    function draw() {
      raf = requestAnimationFrame(draw);
      if (duet) {
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#0F2060'; ctx.fillRect(0, 0, 720, 640);
        drawCover(ctx, video, 0, 0, 360, 640, { mirror: facing === 'user' });
        drawCover(ctx, original, 360, 0, 360, 640);
      }
      const t = now();
      fill.style.width = `${Math.min(100, (t / max) * 100)}%`;
      timeEl.textContent = `${fmtTime(t)} / ${fmtTime(max)}`;
      if (state === 'recording') {
        doneBtn.disabled = t < 1;
        if (t >= max) finishRecording();
      }
    }

    function setState(s) {
      state = s;
      r.classList.toggle('recording', s === 'recording');
      recBtn.setAttribute('aria-label', s === 'recording' ? 'Pause recording' : elapsed ? 'Continue recording' : 'Start recording');
      doneBtn.disabled = !(elapsed >= 1 || (s === 'recording' && now() >= 1));
      retakeBtn.disabled = s === 'recording' || !elapsed;
      $('.cam-flip', r).disabled = s !== 'idle' || duet;
      for (const b of $$('[data-max]', r)) b.disabled = s !== 'idle';
    }

    function startRecording() {
      if (!rec) {
        chunks = [];
        rec = new MediaRecorder(recStream, { mimeType: type, videoBitsPerSecond: 4_000_000 });
        rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
        rec.start(1000);
      } else rec.resume();
      segStart = performance.now();
      original?.play().catch(() => {});
      musicEl?.play().catch(() => {});
      setState('recording');
    }
    function pauseRecording() {
      if (state !== 'recording') return;
      elapsed = now();
      rec.pause();
      original?.pause();
      musicEl?.pause();
      setState('paused');
    }
    async function finishRecording() {
      if (state === 'recording') pauseRecording();
      if (!rec || elapsed < 0.5) return;
      doneBtn.disabled = true;
      const stopped = new Promise((res) => { rec.onstop = res; });
      rec.stop();
      await stopped;
      const blob = new Blob(chunks, { type: type.split(';')[0] });
      finish({ blob, duration: elapsed });
    }

    recBtn.addEventListener('click', () => {
      if (state === 'counting') return;
      if (state === 'recording') { pauseRecording(); return; }
      if (now() >= max) return;
      if (!timerOn) { startRecording(); return; }
      let n = 3;
      const count = $('.cam-count', r);
      setState('counting');
      count.hidden = false;
      count.textContent = String(n);
      const iv = setInterval(() => {
        n--;
        if (n <= 0 || closed) { clearInterval(iv); count.hidden = true; if (!closed) startRecording(); return; }
        count.textContent = String(n);
      }, 1000);
    });
    doneBtn.addEventListener('click', finishRecording);
    retakeBtn.addEventListener('click', () => {
      try { rec?.stop(); } catch { /* ignore */ }
      rec = null; chunks = []; elapsed = 0;
      if (original) original.currentTime = 0;
      if (musicEl) musicEl.currentTime = music.start || 0;
      setState('idle');
    });
    $('.cam-timer', r).addEventListener('click', (e) => {
      timerOn = !timerOn;
      e.currentTarget.setAttribute('aria-pressed', String(timerOn));
      toast(timerOn ? '3 second timer on' : 'Timer off');
    });
    $('.cam-flip', r).addEventListener('click', async () => {
      facing = facing === 'user' ? 'environment' : 'user';
      if (await startCamera()) recStream = cam;
    });
    for (const b of $$('[data-max]', r)) {
      b.addEventListener('click', () => {
        max = Number(b.dataset.max);
        if (duet && original) max = Math.min(max, Math.floor(original.duration));
        for (const x of $$('[data-max]', r)) { x.setAttribute('aria-checked', String(x === b)); x.setAttribute('aria-selected', String(x === b)); }
      });
    }
    if (duet) $('.cam-lens', r).hidden = true;

    function finish(result) {
      if (closed) return;
      closed = true;
      cancelAnimationFrame(raf);
      try { if (rec && rec.state !== 'inactive') rec.stop(); } catch { /* ignore */ }
      cam?.getTracks().forEach((t) => t.stop());
      original?.pause();
      musicEl?.pause();
      ac?.close();
      document.removeEventListener('keydown', onKey, true);
      ov.close();
      resolve(result);
    }
    const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); finish(null); } };
    document.addEventListener('keydown', onKey, true);
    $('.cam-x', r).addEventListener('click', () => finish(null));
    // the phone's own camera app: always works, and the clip comes straight back here
    const nativeInput = $('.cam-native input', r);
    $('.cam-native', r).addEventListener('click', () => { nativeInput.setAttribute('capture', facing === 'user' ? 'user' : 'environment'); });
    nativeInput.addEventListener('change', async () => {
      const f = nativeInput.files?.[0];
      if (!f) return;
      const duration = (await mediaDuration(f).catch(() => 0)) || 1;
      finish({ blob: f, duration, native: true });
    });

    (async () => {
      if (!(await startCamera())) { recBtn.disabled = true; return; }
      try { await setupStreams(); } catch (ex) { showMsg(ex.message); recBtn.disabled = true; return; }
      if (duet) showMsg(`Duet with @${remix.video.author.username} - use headphones so their sound isn't recorded twice.`);
      else if (music) showMsg('Tip: use headphones so the music is not picked up by your microphone.');
      setState('idle');
      recBtn.disabled = false;
      draw();
      recBtn.focus();
    })();
  });
}

// ---------------------------------------------------------------- music picker
export function pickMusic() {
  return new Promise((resolve) => {
    const ov = overlay('studio-music', 'Choose music');
    ov.root.append(el(html`<div class="st-sheet">
      <header class="st-head"><button class="icon-btn st-x" aria-label="Close">${icons.close}</button><h2>Add sound</h2><span></span></header>
      <div class="tabs mp-tabs" role="tablist">
        <button role="tab" aria-selected="true" data-tab="free">Free music</button>
        <button role="tab" aria-selected="false" data-tab="beats">Vemy Beats</button>
        <button role="tab" aria-selected="false" data-tab="sounds">Sounds</button>
        <button role="tab" aria-selected="false" data-tab="upload">Upload</button>
        <button role="tab" aria-selected="false" data-tab="file">From device</button>
      </div>
      <div class="mp-panel" data-panel="free"><form class="search-inline mp-fsearch"><input name="q" placeholder="Search free music" aria-label="Search free music"><button class="btn">Search</button></form>
        <div class="mp-moods" role="radiogroup" aria-label="Mood"><button type="button" class="chip" role="radio" aria-checked="true" data-mood="">All</button>${MOODS.map((m) => html`<button type="button" class="chip" role="radio" aria-checked="false" data-mood="${m.id}">${m.emoji} ${m.name}<b class="mp-mc" data-mc="${m.id}"></b></button>`)}</div>
        <p class="muted small">Music that is free to use in your videos. For music marked CC BY, credit the artist in your caption.</p><div class="mp-flist"></div></div>
      <div class="mp-panel" data-panel="beats" hidden></div>
      <div class="mp-panel" data-panel="sounds" hidden><form class="search-inline mp-search"><input name="q" placeholder="Search sounds" aria-label="Search sounds"><button class="btn">Search</button></form><div class="mp-list"></div></div>
      <div class="mp-panel" data-panel="upload" hidden>
        <form class="form mp-up">
          <p class="muted small">Share your own music or sound, or music that is free to use (royalty-free, Creative Commons or public domain). Everyone on Vemy can then use it in their videos.</p>
          <label class="drop mp-updrop"><input type="file" name="file" accept="audio/*,.mp3,.m4a,.wav,.ogg,.aac" class="sr-only" ${store.me?.isAdmin ? '' : 'required'}><strong class="mp-up-name">Choose an audio file</strong><span class="muted small">MP3, M4A, AAC, WAV or OGG, up to 15 MB and 3 minutes</span></label>
          ${store.me?.isAdmin ? html`<label class="field"><span>Or a direct link to the audio file <small class="muted">admins · e.g. an MP3 from incompetech.com</small></span><input name="link" type="url" inputmode="url" placeholder="https://…/song.mp3"></label>` : ''}
          <label class="field"><span>Title</span><input name="title" required maxlength="100" placeholder="Name of the song or sound"></label>
          <label class="field"><span>Artist <small class="muted">optional</small></span><input name="artist" maxlength="80" placeholder="Who made it"></label>
          <label class="field"><span>Where is it from?</span><select name="license" required>
            <option value="">Choose…</option>
            <option value="own">I made it myself</option>
            <option value="royalty-free">Royalty-free music whose licence allows use in videos</option>
            <option value="cc0">Creative Commons Zero (CC0)</option>
            <option value="cc-by">Creative Commons Attribution (CC BY) – credit needed</option>
            <option value="public-domain">Public domain</option>
          </select></label>
          <span class="field-label">Mood <small class="muted">up to 3 - where it shows in Free music</small></span>
          <div class="mp-up-moods">${MOODS.map((m) => html`<button type="button" class="chip" aria-pressed="false" data-um="${m.id}">${m.emoji} ${m.name}</button>`)}</div>
          <label class="check"><input type="checkbox" name="agree" required> I made this sound, or its licence lets anyone use it in videos shared on Vemy. Sounds that break copyright are removed.</label>
          ${store.me?.isAdmin ? html`<label class="check"><input type="checkbox" name="library" checked> Add to Free music (shown to everyone first)</label>` : ''}
          <p class="form-error" role="alert" hidden></p>
          <div class="progress mp-up-p" hidden><div class="progress-bar"></div><span class="progress-label">0%</span></div>
          <div class="btn-row end"><button class="btn btn-primary mp-up-go">${icons.upload} Upload sound</button></div>
        </form>
        <h3 class="st-sub">Your uploaded sounds</h3><div class="mp-mine"></div>
      </div>
      <div class="mp-panel" data-panel="file" hidden>
        <label class="drop mp-drop"><input type="file" accept="audio/*" class="sr-only"><strong>Choose an audio file</strong><span class="muted small">MP3, M4A, WAV or OGG. Only use music you have the right to use.</span></label>
      </div>
    </div>`));
    const r = ov.root;
    let preview = null;
    const stopPreview = () => { preview?.pause(); preview = null; };
    const finish = (val) => { stopPreview(); ov.close(); resolve(val); };
    $('.st-x', r).addEventListener('click', () => finish(null));
    for (const b of $$('[data-tab]', r)) {
      b.addEventListener('click', () => {
        for (const x of $$('[data-tab]', r)) x.setAttribute('aria-selected', String(x === b));
        for (const p of $$('[data-panel]', r)) p.hidden = p.dataset.panel !== b.dataset.tab;
        if (b.dataset.tab === 'sounds' && !$('.mp-list', r).children.length) loadSounds('');
        if (b.dataset.tab === 'upload') loadMine();
      });
    }
    const row = (title, sub, onPlay, onUse, img = null, onDelete = null) => {
      const node = el(html`<div class="mp-row">${img || html`<span class="mp-disc">${icons.music}</span>`}<span class="mp-main"><strong>${title}</strong><small>${sub}</small></span>
        <button class="icon-btn mp-play" aria-label="Preview ${title}">${icons.play}</button>${onDelete ? html`<button class="icon-btn mp-del" aria-label="Delete ${title}">${icons.trash}</button>` : ''}<button class="btn btn-sm btn-primary mp-use">Use</button></div>`);
      if (onDelete) $('.mp-del', node).addEventListener('click', async (e) => { e.currentTarget.disabled = true; try { await onDelete(); node.remove(); } catch (ex) { toast(ex.message, 'error'); e.currentTarget.disabled = false; } });
      hydrateAvatars(node);
      $('.mp-play', node).addEventListener('click', async (e) => {
        const b = e.currentTarget;
        if (preview && preview.btn === b) { stopPreview(); b.replaceChildren(el(icons.play)); return; }
        stopPreview();
        for (const x of $$('.mp-play', r)) x.replaceChildren(el(icons.play));
        b.disabled = true;
        try {
          const url = await onPlay();
          preview = new Audio(url);
          preview.btn = b;
          await preview.play();
          b.replaceChildren(el(icons.pause));
        } catch (ex) { toast(ex.message || 'Could not play', 'error'); } finally { b.disabled = false; }
      });
      $('.mp-use', node).addEventListener('click', async (e) => {
        e.currentTarget.disabled = true;
        try { finish(await onUse()); } catch (ex) { toast(ex.message, 'error'); e.currentTarget.disabled = false; }
      });
      return node;
    };
    $('[data-panel=beats]', r).append(...BEATS.map((b) => row(b.name, `${b.blurb} · ${b.bpm} BPM · Vemy original`,
      () => beatUrl(b.id), async () => ({ url: await beatUrl(b.id), blob: await beatBlob(b.id), title: `Vemy Beats - ${b.name}`, soundId: null, start: 0 }))));
    const LICENSE = { own: 'Original', 'royalty-free': 'Royalty-free', cc0: 'CC0', 'cc-by': 'CC BY · Credit', 'public-domain': 'Public domain' };
    const use = (s) => async () => ({ url: s.audioUrl, title: s.artist ? `${s.title} - ${s.artist}` : s.title, soundId: s.id, start: 0, duration: s.duration });
    const canDelete = (s) => store.me && (s.author?.id === store.me.id || store.me.isAdmin);
    const del = (s) => async () => { await api.del(`/api/sounds/${s.id}`); toast('Sound deleted', 'success'); };
    const moodName = (id) => MOODS.find((m) => m.id === id);
    const uploadedRow = (s) => {
      const node = row(s.title, [s.artist, LICENSE[s.license] || '', s.duration ? fmtTime(s.duration) : '', (s.moods || []).map((m) => moodName(m)?.emoji || '').join('')].filter(Boolean).join(' · '),
        async () => s.audioUrl, use(s), null, canDelete(s) ? del(s) : null);
      if (canDelete(s)) {
        const tag = el(html`<button type="button" class="icon-btn mp-tag" aria-label="Moods of ${s.title}">🏷</button>`);
        tag.addEventListener('click', () => editMoods(s));
        $('.mp-use', node).before(tag);
      }
      return node;
    };
    function editMoods(s) {
      const chosen = new Set(s.moods || []);
      const box = el(html`<div class="form"><p class="muted small">Up to 3 moods.</p><div class="mp-up-moods">${MOODS.map((m) => html`<button type="button" class="chip" aria-pressed="${chosen.has(m.id)}" data-em="${m.id}">${m.emoji} ${m.name}</button>`)}</div>
        <div class="btn-row end"><button type="button" class="btn btn-primary em-save">Save</button></div></div>`);
      for (const b of $$('[data-em]', box)) b.addEventListener('click', () => {
        if (chosen.has(b.dataset.em)) chosen.delete(b.dataset.em); else if (chosen.size < 3) chosen.add(b.dataset.em); else { toast('Up to 3 moods', 'error'); return; }
        b.setAttribute('aria-pressed', String(chosen.has(b.dataset.em)));
      });
      const m = modal(box, { title: `Moods · ${s.title}` });
      $('.em-save', box).addEventListener('click', async () => {
        try { await api.patch(`/api/sounds/${s.id}`, { moods: [...chosen] }); m.close(); toast('Moods saved', 'success'); loadFree(''); loadMine(); } catch (ex) { toast(ex.message, 'error'); }
      });
    }
    let mood = '';
    for (const b of $$('[data-mood]', r)) {
      b.addEventListener('click', () => {
        mood = b.dataset.mood;
        for (const x of $$('[data-mood]', r)) x.setAttribute('aria-checked', String(x === b));
        loadFree($('.mp-fsearch input', r).value.trim());
      });
    }
    async function loadFree(q) {
      const list = $('.mp-flist', r);
      list.replaceChildren(el('<div class="spinner" aria-label="Loading"></div>'));
      try {
        const { items, moodCounts } = await api.get(`/api/sounds?library=1&q=${encodeURIComponent(q)}&mood=${encodeURIComponent(mood)}`);
        if (moodCounts) {
          const beats = {};
          for (const bt of BEATS) for (const m of bt.moods || []) beats[m] = (beats[m] || 0) + 1;
          for (const c of $$('[data-mc]', r)) { const n = (moodCounts[c.dataset.mc] || 0) + (beats[c.dataset.mc] || 0); c.textContent = n ? ` ${n}` : ''; c.closest('.chip').classList.toggle('empty', !n); }
        }
        // Vemy Beats with this mood are free music too
        const beatRows = !q ? BEATS.filter((bt) => !mood || (bt.moods || []).includes(mood)).map((bt) => row(bt.name, `${bt.blurb} · Vemy Beats · original`,
          () => beatUrl(bt.id), async () => ({ url: await beatUrl(bt.id), blob: await beatBlob(bt.id), title: `Vemy Beats - ${bt.name}`, soundId: null, start: 0 }))) : [];
        list.replaceChildren(...items.map(uploadedRow), ...beatRows);
        if (!items.length && !beatRows.length) list.append(el(html`<p class="muted small">${q ? 'Nothing found.' : mood ? `No ${moodName(mood)?.name || ''} music yet.` : 'No free music yet. Try Vemy Beats, or upload music you made.'}</p>`));
      } catch (ex) { list.replaceChildren(el(html`<p class="muted small">${ex.message}</p>`)); }
    }
    async function loadMine() {
      const list = $('.mp-mine', r);
      if (!store.me) { list.replaceChildren(el('<p class="muted small">Log in to upload sounds.</p>')); return; }
      try {
        const { items } = await api.get('/api/sounds?mine=1');
        list.replaceChildren(...items.map(uploadedRow));
        if (!items.length) list.append(el('<p class="muted small">Nothing yet.</p>'));
      } catch (ex) { list.replaceChildren(el(html`<p class="muted small">${ex.message}</p>`)); }
    }
    loadFree('');
    $('.mp-fsearch', r).addEventListener('submit', (e) => { e.preventDefault(); loadFree(e.target.q.value.trim()); });
    const upForm = $('.mp-up', r);
    const upMoods = new Set();
    for (const b of $$('[data-um]', upForm)) b.addEventListener('click', () => {
      if (upMoods.has(b.dataset.um)) upMoods.delete(b.dataset.um); else if (upMoods.size < 3) upMoods.add(b.dataset.um); else { toast('Up to 3 moods', 'error'); return; }
      b.setAttribute('aria-pressed', String(upMoods.has(b.dataset.um)));
    });
    upForm.file.addEventListener('change', () => {
      const f = upForm.file.files[0];
      $('.mp-up-name', r).textContent = f ? f.name : 'Choose an audio file';
      if (f && !upForm.elements.title.value) upForm.elements.title.value = f.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').slice(0, 100);
    });
    upForm.elements.link?.addEventListener('change', (e) => {
      let name = '';
      try { name = decodeURIComponent(new URL(e.target.value).pathname.split('/').pop() || ''); } catch { /* not a link yet */ }
      if (name && !upForm.elements.title.value) upForm.elements.title.value = name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').slice(0, 100);
    });
    upForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const err = $('.form-error', upForm);
      err.hidden = true;
      const f = upForm.file.files[0];
      const link = upForm.elements.link?.value.trim() || '';
      if (!f && !link) { err.textContent = store.me?.isAdmin ? 'Choose an audio file or paste a link.' : 'Choose an audio file.'; err.hidden = false; return; }
      const btn = $('.mp-up-go', r); btn.disabled = true;
      const prog = $('.mp-up-p', r); prog.hidden = false;
      try {
        const duration = f ? await new Promise((res) => { const a = new Audio(); a.preload = 'metadata'; a.onloadedmetadata = () => res(Number.isFinite(a.duration) ? a.duration : 0); a.onerror = () => res(0); a.src = URL.createObjectURL(f); setTimeout(() => res(0), 5000); }) : 0;
        const up = await uploadToCloudinary('sounds', store.uid, f || link, (x) => { $('.progress-bar', prog).style.width = `${Math.round(x * 100)}%`; $('.progress-label', prog).textContent = `${Math.round(x * 100)}%`; });
        const { sound } = await api.post('/api/sounds/upload', {
          publicId: up.public_id, duration: up.duration || duration, title: upForm.elements.title.value, artist: upForm.artist.value,
          license: upForm.license.value, agree: upForm.agree.checked, library: !!upForm.library?.checked, moods: [...upMoods],
        });
        toast(sound.library ? 'Added to Free music' : 'Sound uploaded. Everyone can now use it.', 'success');
        upForm.reset(); $('.mp-up-name', r).textContent = 'Choose an audio file';
        upMoods.clear(); for (const b of $$('[data-um]', upForm)) b.setAttribute('aria-pressed', 'false');
        loadMine();
        if (sound.library) loadFree('');
      } catch (ex) { err.textContent = ex.message; err.hidden = false; } finally { btn.disabled = false; prog.hidden = true; }
    });
    async function loadSounds(q) {
      const list = $('.mp-list', r);
      list.replaceChildren(el('<div class="spinner" aria-label="Loading"></div>'));
      try {
        const { items } = await api.get(`/api/sounds?q=${encodeURIComponent(q)}`);
        list.replaceChildren(...items.map((s) => row(s.title, `@${s.author.username} · ${s.uses} videos`, async () => s.audioUrl,
          async () => ({ url: s.audioUrl, title: s.title, soundId: s.id, start: 0, duration: s.duration }), avatar(s.author, 40))));
        if (!items.length) list.append(el('<p class="muted small">No sounds found.</p>'));
      } catch (ex) { list.replaceChildren(el(html`<p class="muted small">${ex.message}</p>`)); }
    }
    $('.mp-search', r).addEventListener('submit', (e) => { e.preventDefault(); loadSounds(e.target.q.value.trim()); });
    $('.mp-drop input', r).addEventListener('change', (e) => {
      const f = e.target.files[0];
      if (!f) return;
      if (f.size > 30 * 1024 * 1024) { toast('Choose an audio file under 30 MB', 'error'); return; }
      finish({ url: URL.createObjectURL(f), blob: f, title: f.name.replace(/\.[^.]+$/, '').slice(0, 100), soundId: null, start: 0, local: true });
    });
  });
}

// The editor lives in editor.js.
