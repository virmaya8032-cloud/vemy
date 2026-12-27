// Photo posts in the feed: pictures you can swipe left/right, which also move on by themselves
// (3 seconds each) while the card is on screen. `media` behaves like the parts of a <video> element
// the video card uses (play/pause, currentTime, duration, events), so likes, views, the progress bar
// and tap-to-pause work the same for photos and videos.
import { html, el, $, $$ } from '../ui.js';
import { privateMediaUrl } from '../private-media.js';

export const PHOTO_SECONDS = 3;

export function createPhotoStage(v) {
  const n = Math.max(1, v.photoCount || (v.photoUrls || []).length || 1);
  const root = el(html`<div class="vphotos" role="group" aria-roledescription="carousel" aria-label="${n} photo${n === 1 ? '' : 's'}">
    <div class="ph-track">${Array.from({ length: n }, (_, i) => html`<figure class="ph-slide" aria-label="Photo ${i + 1} of ${n}"><img alt="" draggable="false" decoding="async" ${i > 1 ? 'loading="lazy"' : ''}></figure>`)}</div>
    ${n > 1 ? html`<div class="ph-dots" aria-hidden="true">${Array.from({ length: n }, () => html`<span></span>`)}</div><span class="ph-count">1/${n}</span>` : ''}
  </div>`);
  const track = $('.ph-track', root);
  const imgs = $$('img', root);
  const dots = $$('.ph-dots span', root);
  const count = $('.ph-count', root);
  // pictures: Cloudinary URLs for Public posts, otherwise fetched one by one from Firestore when needed
  const loaded = new Set();
  const load = (i) => {
    if (i < 0 || i >= n || loaded.has(i)) return;
    loaded.add(i);
    if (v.photoUrls) imgs[i].src = v.photoUrls[i];
    else privateMediaUrl(v.id, String(i)).then((u) => { if (u) imgs[i].src = u; }).catch(() => imgs[i].closest('figure').classList.add('ph-missing'));
  };
  load(0); load(1);

  const events = new EventTarget();
  const duration = n * PHOTO_SECONDS;
  let t = 0;
  let paused = true;
  let timer = null;
  let slide = 0;
  const fire = (type) => events.dispatchEvent(new Event(type));
  const show = (i, { scroll = true } = {}) => {
    slide = i;
    load(i); load(i + 1);
    dots.forEach((d, k) => d.classList.toggle('on', k === i));
    if (count) count.textContent = `${i + 1}/${n}`;
    if (scroll) track.scrollTo({ left: i * track.clientWidth, behavior: 'smooth' });
  };
  show(0, { scroll: false });
  const tick = () => {
    t += 0.25;
    if (t >= duration) t = 0; // loop, like videos
    const i = Math.min(n - 1, Math.floor(t / PHOTO_SECONDS));
    if (i !== slide) show(i);
    fire('timeupdate');
  };
  // a swipe moves the slideshow to that picture
  let scrollTimer = null;
  track.addEventListener('scroll', () => {
    clearTimeout(scrollTimer);
    scrollTimer = setTimeout(() => {
      const i = Math.round(track.scrollLeft / Math.max(1, track.clientWidth));
      if (i !== slide) { show(i, { scroll: false }); t = i * PHOTO_SECONDS; fire('seeked'); fire('timeupdate'); }
    }, 120);
  }, { passive: true });

  const media = {
    get paused() { return paused; },
    get currentTime() { return t; },
    set currentTime(x) { t = Math.max(0, Math.min(duration - 0.01, Number(x) || 0)); show(Math.min(n - 1, Math.floor(t / PHOTO_SECONDS))); fire('seeked'); fire('timeupdate'); },
    get duration() { return duration; },
    readyState: 4, error: null, muted: true, preload: 'auto', src: '',
    play() { if (paused) { paused = false; clearInterval(timer); timer = setInterval(tick, 250); fire('play'); } return Promise.resolve(); },
    pause() { if (!paused) { paused = true; clearInterval(timer); fire('pause'); } },
    addEventListener: (...a) => events.addEventListener(...a),
    removeEventListener: (...a) => events.removeEventListener(...a),
    dispatchEvent: (e) => events.dispatchEvent(e),
    removeAttribute() {}, load() {},
    destroy() { clearInterval(timer); paused = true; },
  };
  return { el: root, media, count: n };
}
