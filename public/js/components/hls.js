// Plays a video's multi-quality HLS stream when it has one (Safari natively, other browsers with
// hls.js loaded on demand), otherwise the original uploaded file. Followers / Circle / Only-me videos
// come from Firestore through the app (see private-media.js).
import { setPrivateVideo } from '../private-media.js';

let hlsLib = null;
function loadHls() {
  hlsLib ??= new Promise((resolve, reject) => {
    if (window.Hls) { resolve(window.Hls); return; }
    const s = document.createElement('script');
    s.src = '/vendor/hls.min.js';
    s.onload = () => resolve(window.Hls);
    s.onerror = () => { hlsLib = null; reject(new Error('hls.js failed to load')); };
    document.head.append(s);
  });
  return hlsLib;
}

const nativeHls = (video) => !!video.canPlayType('application/vnd.apple.mpegurl');
// The HLS ladder is H.264/AAC (plays everywhere that matters). Browsers built without it keep the original file.
const h264 = () => !!window.MediaSource?.isTypeSupported?.('video/mp4; codecs="avc1.4d401f,mp4a.40.2"');

/**
 * Attach the best source for video `v` to the <video> element.
 * Returns { ready, qualities(), quality(), setQuality(name|'auto'), destroy() }.
 */
export function attachSource(video, v, { onFallback } = {}) {
  let hls = null;
  let names = [];
  // If the phone-sized copy fails (still being made, or not allowed on this Cloudinary account),
  // play the plain file instead - once, so a truly broken video still shows its error.
  if (v.videoUrlAlt && v.videoUrlAlt !== v.videoUrl) {
    const toAlt = () => {
      if (video.src === new URL(v.videoUrl, location.href).href) {
        const t = video.currentTime;
        video.src = v.videoUrlAlt;
        if (t) video.currentTime = t;
        video.play?.().catch(() => {});
      }
    };
    video.addEventListener('error', toAlt);
    // a copy that hasn't started after 8 s is probably still being made
    // (not when the main source is already the uploaded file: switching would only make it wait longer)
    const slow = v.smallUrl ? 0 : setTimeout(() => { if (video.readyState < 2 && !video.error && video.src === new URL(v.videoUrl, location.href).href && !video.paused) toAlt(); }, 8000);
    video.addEventListener('loadeddata', () => clearTimeout(slow), { once: true });
  }
  const fallback = () => {
    hls?.destroy(); hls = null; names = [];
    if (video.src !== new URL(v.videoUrl, location.href).href) { video.src = v.videoUrl; onFallback?.(); }
  };
  let ready;
  if (v.privateMedia) {
    // streamed piece by piece (plays after the first piece), or the whole file when that is not possible
    ready = setPrivateVideo(video, v.id).catch(() => { video.dispatchEvent(new Event('error')); });
  } else if (!v.hlsUrl) {
    video.src = v.videoUrl;
    ready = Promise.resolve();
  } else if (nativeHls(video)) {
    video.src = v.hlsUrl;
    ready = Promise.resolve();
  } else if (window.MediaSource && h264()) {
    ready = loadHls().then((Hls) => {
      if (!Hls?.isSupported()) { fallback(); return; }
      // No web worker: the page's Content-Security-Policy does not allow blob: workers.
      hls = new Hls({ enableWorker: false, capLevelToPlayerSize: true, startLevel: -1, maxBufferLength: 20 });
      hls.on(Hls.Events.MANIFEST_PARSED, (_e, data) => { names = data.levels.map((l) => l.name || `${Math.min(l.width, l.height)}p`); });
      hls.on(Hls.Events.ERROR, (_e, data) => { if (data.fatal) fallback(); });
      hls.loadSource(v.hlsUrl);
      hls.attachMedia(video);
      return new Promise((r) => { hls.once(Hls.Events.MEDIA_ATTACHED, r); setTimeout(r, 3000); });
    }).catch(fallback);
  } else {
    video.src = v.videoUrl;
    ready = Promise.resolve();
  }
  return {
    ready,
    qualities: () => names,
    quality: () => (hls && hls.manualLevel >= 0 ? names[hls.manualLevel] : 'auto'),
    setQuality(name) {
      if (!hls) return;
      const i = names.indexOf(name);
      hls.currentLevel = i; // -1 = automatic
    },
    destroy() { hls?.destroy(); hls = null; },
  };
}
