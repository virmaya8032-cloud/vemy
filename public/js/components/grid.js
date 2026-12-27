import { html, el, avatar, hydrateAvatars, fmtCount } from '../ui.js';
import { icons } from '../icons.js';
import { hydratePrivateMedia, privateMediaUrl } from '../private-media.js';

export const AUDIENCE_LABEL = { public: 'Public', followers: 'Fans', circle: 'Circle', private: 'Only me' };

/** "3 days left" / "1 day left" / "today" for posts kept for a set time. */
export function daysLeft(at) {
  const d = Math.ceil((at - Date.now()) / 86_400_000);
  return d <= 0 ? 'ends today' : d === 1 ? '1 day left' : `${d} days left`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** The day a post was made, as "06 Nov 2026" (the phone's own time zone). */
export function postDate(ms) {
  const d = new Date(ms);
  return `${String(d.getDate()).padStart(2, '0')} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

/** Thumbnail tile linking to a video page; hover previews play muted. */
export function videoTile(v, { metric = 'likes', showAuthor = true, album = 0 } = {}) {
  const value = metric === 'views' ? v.stats.views : v.stats.likes;
  const badge = !album ? (v.privacy !== 'public' ? html`<span class="tile-badge">${AUDIENCE_LABEL[v.privacy] || 'Only me'}${v.expiresAt ? ` · ${daysLeft(v.expiresAt)}` : ''}</span>` : '')
    : v.privacy === 'circle' ? html`<span class="tile-badge pol-circle">${icons.circles}${v.expiresAt ? daysLeft(v.expiresAt) : 'Circle'}</span>`
      : v.privacy !== 'public' ? html`<span class="tile-badge">${AUDIENCE_LABEL[v.privacy] || 'Only me'}</span>` : '';
  const tile = el(html`<a class="tile${album ? ' polaroid' : ''}" href="/@${v.author.username}/video/${v.id}" aria-label="${v.caption || 'Video'} by ${v.author.username}">
    <div class="tile-media">
      ${v.privateMedia ? html`<img data-pm-cover="${v.id}" alt="" class="pm-cover">` : v.coverUrl ? html`<img src="${v.coverUrl}" alt="" loading="lazy">` : v.videoUrl ? html`<video src="${v.videoUrl}#t=0.5" muted preload="metadata" playsinline></video>` : ''}
      <span class="tile-metric">${metric === 'views' ? icons.play16 : icons.heartLine}${value == null ? '' : fmtCount(value)}</span>
      ${v.kind === 'photo' ? html`<span class="tile-photos" aria-label="${v.photoCount} photos">${icons.photos}${v.photoCount}</span>` : ''}
      ${badge}
    </div>
    ${album ? html`<span class="pol-n"><strong class="pol-moment">Moment ${String(album).padStart(2, '0')}</strong>${v.createdAt ? html`<time class="pol-date" datetime="${new Date(v.createdAt).toISOString()}">${postDate(v.createdAt)}</time>` : ''}</span>` : ''}
    ${showAuthor ? html`<div class="tile-meta">
      <p class="tile-cap">${v.caption || ' '}</p>
      <span class="tile-author">${avatar(v.author, 20)}<span>${v.author.username}</span>${v.author.verified ? icons.verified : ''}</span>
    </div>` : ''}
  </a>`);
  hydrateAvatars(tile);
  hydratePrivateMedia(tile);

  // Lightweight hover preview (desktop pointers only).
  let preview = null;
  tile.addEventListener('pointerenter', (e) => {
    if (e.pointerType !== 'mouse' || v.kind === 'photo') return;
    if (v.privateMedia) return; // no hover preview: it would download the whole private file
    preview = document.createElement('video');
    Object.assign(preview, { src: v.videoUrl, muted: true, loop: true, playsInline: true, className: 'tile-preview' });
    if (v.videoUrlAlt) preview.addEventListener('error', function alt() { this.removeEventListener('error', alt); this.src = v.videoUrlAlt; this.play().catch(() => {}); });
    tile.querySelector('.tile-media').append(preview);
    preview.play().catch(() => {});
  });
  tile.addEventListener('pointerleave', () => { preview?.remove(); preview = null; });
  return tile;
}

/** Photo-album look for profiles: tilted polaroids with tape and a number. */
export function albumGrid(items, opts = {}) {
  const grid = el('<div class="grid album"></div>');
  grid.append(...items.map((v, i) => videoTile(v, { ...opts, album: v.albumNo || items.length - i }))); // newest first, biggest number
  return grid;
}

export function videoGrid(items, opts) {
  const grid = el('<div class="grid"></div>');
  grid.append(...items.map((v) => videoTile(v, opts)));
  return grid;
}
