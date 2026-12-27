// Sound on phones. iPhones only let a <video> play WITH sound if that very element was once started from a
// tap. So at the person's first taps, a few spare video elements are unlocked by playing a moment of silence
// (with sound on) inside the tap; new videos in the feed then use an unlocked element and keep their sound.
const spare = [];
let silentUrl = null;
let tries = 0;

function silence() {
  if (silentUrl) return silentUrl;
  const rate = 8000; const n = rate / 4; const b = new DataView(new ArrayBuffer(44 + n * 2));
  const w = (o, s) => { for (let i = 0; i < s.length; i++) b.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); b.setUint32(4, 36 + n * 2, true); w(8, 'WAVE'); w(12, 'fmt '); b.setUint32(16, 16, true); b.setUint16(20, 1, true); b.setUint16(22, 1, true);
  b.setUint32(24, rate, true); b.setUint32(28, rate * 2, true); b.setUint16(32, 2, true); b.setUint16(34, 16, true); w(36, 'data'); b.setUint32(40, n * 2, true);
  silentUrl = URL.createObjectURL(new Blob([b], { type: 'audio/wav' }));
  return silentUrl;
}

/** Call inside a tap (again on the next taps until it worked). */
export function unlockSound() {
  if (spare.length >= 8 || tries > 6) return;
  tries++;
  for (let i = spare.length; i < 8; i++) {
    const v = document.createElement('video');
    v.playsInline = true; v.setAttribute('playsinline', ''); v.muted = false; v.src = silence();
    try {
      v.play().then(() => { v.pause(); v._vemyBlessed = true; v.removeAttribute('src'); v.load(); if (spare.length < 12) spare.push(v); }).catch(() => {});
    } catch { /* not this time */ }
  }
}

/** Use an unlocked element in place of a new card's <video> (same attributes), when one is free. */
export function takeVideo(el) {
  const v = spare.pop();
  if (!v) return el;
  for (const a of [...el.attributes]) v.setAttribute(a.name, a.value);
  v.muted = el.muted; v.loop = el.loop; v.playsInline = true;
  el.replaceWith(v);
  return v;
}
/** Give an unlocked element back when its card goes away. */
export function giveBack(v) {
  if (!v?._vemyBlessed || spare.length >= 12) return;
  for (const a of [...v.attributes]) v.removeAttribute(a.name);
  v.remove();
  spare.push(v);
}
