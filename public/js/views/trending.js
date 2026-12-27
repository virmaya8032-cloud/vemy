import { api } from '../api.js';
import { html, el, $, avatar, hydrateAvatars, fmtCount, fmtTime } from '../ui.js';
import { icons } from '../icons.js';
import { videoGrid } from '../components/grid.js';
import { userRow } from './discover.js';

/** A small play/pause button for a sound preview. Only one plays at a time. */
let playing = null;
function soundButton(sound) {
  const b = el(html`<button class="icon-btn sound-play" aria-label="Play ${sound.title}">${icons.play}</button>`);
  b.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (playing?.btn === b) { playing.audio.pause(); return; }
    playing?.audio.pause();
    const audio = new Audio(sound.audioUrl);
    playing = { btn: b, audio };
    const set = (on) => { b.replaceChildren(el(on ? icons.pause : icons.play)); b.setAttribute('aria-label', `${on ? 'Pause' : 'Play'} ${sound.title}`); };
    audio.addEventListener('play', () => set(true));
    audio.addEventListener('pause', () => { set(false); if (playing?.audio === audio) playing = null; });
    audio.addEventListener('ended', () => set(false));
    audio.play().catch(() => set(false));
  });
  return b;
}

function soundRow(s, rank) {
  const row = el(html`<a class="sound-row" href="/sound/${s.id}">
    ${rank ? html`<span class="rank">${rank}</span>` : ''}<span class="sound-disc">${avatar(s.author, 44)}</span>
    <span class="sound-main"><strong>${s.title}</strong><small>@${s.author.username} · ${fmtCount(s.uses)} videos${s.duration ? ` · ${fmtTime(s.duration)}` : ''}</small></span>
  </a>`);
  hydrateAvatars(row);
  row.append(soundButton(s));
  return row;
}

export async function trendingView() {
  const t = await api.get('/api/trending');
  const root = el(html`<div class="page page-wide trending">
    <h1>Trending</h1>
    <p class="muted">What's taking off on Vemy this week.</p>
    <div class="trend-cols">
      <section><h2>${icons.hash} Hashtags</h2><ol class="trend-tags"></ol></section>
      <section><h2>${icons.music} Sounds</h2><div class="trend-sounds"></div></section>
      <section><h2>${icons.users} Rising creators</h2><div class="user-list trend-creators"></div></section>
    </div>
    <h2>Trending videos</h2>
    <div class="trend-videos"></div>
  </div>`);
  const tags = $('.trend-tags', root);
  if (!t.hashtags.length) tags.replaceWith(el('<p class="muted small">No trending hashtags yet.</p>'));
  t.hashtags.forEach((h, i) => tags.append(el(html`<li><a class="tag-row" href="/tag/${h.name}"><span class="rank">${i + 1}</span>
    <span><strong>#${h.name}</strong><small>${fmtCount(h.videos)} videos · ${fmtCount(h.views)} views</small></span></a></li>`)));
  const sounds = $('.trend-sounds', root);
  if (!t.sounds.length) sounds.append(el('<p class="muted small">No trending sounds yet.</p>'));
  t.sounds.forEach((s, i) => sounds.append(soundRow({ ...s, uses: s.recentUses }, i + 1)));
  const creators = $('.trend-creators', root);
  if (!t.creators.length) creators.append(el('<p class="muted small">No rising creators this week.</p>'));
  creators.append(...t.creators.map(userRow));
  const vids = $('.trend-videos', root);
  if (t.videos.length) vids.append(videoGrid(t.videos));
  else vids.append(el('<p class="muted">No videos this week yet.</p>'));
  return { el: root, destroy() { playing?.audio.pause(); } };
}

export async function soundView({ params }) {
  const { sound, items } = await api.get(`/api/sounds/${encodeURIComponent(params.id)}`);
  const root = el(html`<div class="page page-wide sound-page">
    <header class="sound-head">
      <div class="sound-cover">${avatar(sound.author, 120)}</div>
      <div><h1>${sound.title}</h1>
        <p class="muted"><a href="/@${sound.author.username}">@${sound.author.username}</a> · ${fmtCount(sound.uses)} videos${sound.duration ? ` · ${fmtTime(sound.duration)}` : ''}</p>
        <div class="btn-row"><span class="sound-play-slot"></span>${sound.reusable ? html`<a class="btn btn-primary" href="/upload?sound=${sound.id}">${icons.camera} Use this sound</a>` : ''}</div>
        ${sound.reusable ? '' : html`<p class="small muted sound-locked">Only original sounds can be reused. Songs owned by others can't be shared through Vemy.</p>`}
      </div>
    </header>
    <h2>Videos with this sound</h2>
  </div>`);
  hydrateAvatars(root);
  $('.sound-play-slot', root).replaceWith(soundButton(sound));
  root.append(items.length ? videoGrid(items) : el('<p class="muted">No public videos use this sound yet. Be the first!</p>'));
  return { el: root, destroy() { playing?.audio.pause(); } };
}
