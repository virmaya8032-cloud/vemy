import { api, store } from '../api.js';
import { html, el, $, $$, avatar, hydrateAvatars, richText, fmtCount, fmtTime, timeAgo, toast, modal } from '../ui.js';
import { icons } from '../icons.js';
import { swr, prefetch } from '../swr.js';
import { ensureLogin } from './auth.js';
import { openShareSheet } from './share.js';
import { attachSource } from './hls.js';
import { createPhotoStage } from './photo-stage.js';
import { hydratePrivateMedia, forgetPrivateMedia } from '../private-media.js';
import { takeVideo, giveBack } from './sound-unlock.js';

// Cross-card sync: following a creator or muting applies to every mounted card.
const bus = new EventTarget();
// `at` = when the request that produced this state started; cards drop stale updates.
export const emitVideoUpdate = (video, at = Date.now()) => bus.dispatchEvent(new CustomEvent('video', { detail: { video, at } }));
/** Hear about any video change (audience, caption…) shown anywhere; returns a function that stops listening. */
export const onVideoUpdate = (fn) => { const h = (e) => fn(e.detail.video); bus.addEventListener('video', h); return () => bus.removeEventListener('video', h); };
export const emitFollow = (username, following) => bus.dispatchEvent(new CustomEvent('follow', { detail: { username, following } }));

export async function toggleFollow(username, following) {
  if (!(await ensureLogin())) return null;
  emitFollow(username, !following); // on screen at once; put back if the server refuses
  let res;
  try { res = following ? await api.del(`/api/users/${username}/follow`) : await api.post(`/api/users/${username}/follow`); } catch (ex) { emitFollow(username, following); throw ex; }
  emitFollow(username, res.following);
  toast(res.following ? `You're a fan of @${username}` : `No longer a fan of @${username}`);
  return res;
}

/**
 * One vertical video with overlay info, progress/seek, and the action rail.
 * mode: 'feed' (snap feed card) | 'detail' (video page).
 */
export function createVideoCard(initial, { mode = 'feed', onComments, onDeleted: deletedHook } = {}) {
  let v = initial;
  const node = el(html`<article class="vcard vcard-${mode}" data-id="${v.id}">
    <div class="vstage">
      ${v.coverUrl || v.privateMedia ? html`<img class="v-cover-fill" alt="" decoding="async" ${v.coverUrl ? html`src="${v.coverUrl}"` : html`data-pm-cover="${v.id}"`}>
      <img class="v-cover" alt="" decoding="async" ${v.coverUrl ? html`src="${v.coverUrl}"` : html`data-pm-cover="${v.id}"`}>` : ''}
      <video class="vmedia" playsinline loop preload="${mode === 'detail' ? 'auto' : 'metadata'}" ${v.coverUrl ? html`poster="${v.coverUrl}"` : ''} ${v.privateMedia ? html`data-pm-poster="${v.id}"` : ''} muted></video>
      <div class="v-tap" aria-hidden="true"></div>
      <div class="v-bigplay" hidden>${icons.bigPlay}</div>
      <div class="v-hearts" aria-hidden="true"></div>
      <div class="v-controls">
        <button class="icon-btn v-play" aria-label="Pause">${icons.pause}</button>
        <button class="icon-btn v-mute" aria-label="Unmute" aria-pressed="true">${icons.mute}</button>
        <button class="v-quality" hidden aria-label="Video quality: automatic" title="Video quality">Auto</button>
      </div>
      ${v.viewer.hiddenByModerator ? html`<a class="v-removed" href="/copyright/counter?video=${v.id}">Removed by Vemy - only you can see it. If this was a copyright mistake, tap to send a counter notice.</a>` : ''}
      <div class="v-info">
        <div class="v-who"><a class="v-avatar" href="/@${v.author.username}" aria-label="${v.author.username} profile">${avatar(v.author, 36)}</a>
          <a class="v-author" href="/@${v.author.username}">@${v.author.username}${v.author.verified ? icons.verified : ''}
          <span class="v-date"> · ${v.author.displayName} · ${timeAgo(v.createdAt)}</span></a>
          <button class="rail-follow" aria-label="Be a fan of ${v.author.username}">Be a fan</button></div>
        <p class="v-caption">${richText(v.caption)}</p>
        <a class="v-sound" href="${v.soundId ? `/sound/${v.soundId}` : `/search?q=${encodeURIComponent(v.sound)}&type=videos`}">${icons.music}<span class="marquee"><span>${v.sound}</span></span></a>
      </div>
      <div class="v-progress">
        <span class="v-time">00:00 / ${fmtTime(v.duration)}</span>
        <div class="v-bar" role="slider" tabindex="0" aria-label="Video progress" aria-valuemin="0" aria-valuemax="${Math.round(v.duration)}" aria-valuenow="0">
          <div class="v-fill"></div><div class="v-knob"></div>
        </div>
      </div>
      <!-- Vemy's own buttons: two counters (one tap) and the Vemy button, which opens the rest in a fan -->
      <div class="vrail">
        <button class="q-chip r-like" aria-pressed="false"><span class="rail-ic">${icons.heart}</span><strong></strong></button>
        <button class="q-chip r-comment"><span class="rail-ic">${icons.comment}</span><strong></strong></button>
        <button class="v-fab" aria-expanded="false" aria-label="More actions"><img class="fab-logo" src="/icons/logo-round-128.png" alt="" width="60" height="60"><span class="fab-x" aria-hidden="true">${icons.close}</span></button>
        <span class="fab-tip" hidden>Tap for more ›</span>
      </div>
      <div class="v-fan" hidden>
        <button class="fan-btn f-like" data-k="like"><span class="rail-ic">${icons.heart}</span><small>Hi5</small></button>
        <button class="fan-btn f-comment" data-k="comment"><span class="rail-ic">${icons.comment}</span><small>Say</small></button>
        ${v.privacy === 'public' ? html`<button class="fan-btn r-circle" aria-haspopup="dialog" aria-label="Send to a Circle"><span class="rail-ic">${icons.circles}</span><small>Circle</small></button>`
    : v.privacy === 'circle' ? html`<button class="fan-btn r-voice" aria-label="Voice replies"><span class="rail-ic">${icons.mic}</span><small>Voice</small></button>
        <button class="fan-btn r-who" aria-label="Who's in this video"><span class="rail-ic">${icons.users}</span><small>Who's in</small></button>` : ''}
        <button class="fan-btn r-watch" aria-label="Watch together"><span class="rail-ic">${icons.watch}</span><small>Watch</small></button>
        ${v.privacy === 'circle' ? '' : html`<button class="fan-btn r-share"><span class="rail-ic">${icons.share}</span><small>Spread</small></button>`}
        <button class="fan-btn r-more" aria-haspopup="dialog"><span class="rail-ic">${icons.more}</span><small>More</small></button>
      </div>
    </div>
  </article>`);
  hydrateAvatars(node);
  hydratePrivateMedia(node); // covers (and posters) of Followers / Circle / Only-me videos

  // Photo posts: a swipeable slideshow in place of the <video>, driven like a video (see photo-stage.js).
  const photos = v.kind === 'photo' ? createPhotoStage(v) : null;
  if (photos) {
    $('video', node).replaceWith(photos.el);
    node.classList.add('vcard-photo');
    $('.v-mute', node).hidden = true; // no sound in photo posts
    $('.v-sound', node).hidden = true;
  }
  const video = photos ? photos.media : takeVideo($('video', node));
  // The video file is attached only while the card is on or next to the screen, and released when
  // it is far away: a feed keeps every card it has shown, and phones (and then desktops) stall or
  // stop playing once too many <video> elements hold media at the same time.
  let source = null;
  let resumeAt = 0;
  const qualityBtn = $('.v-quality', node);
  function ensureSource() {
    if (source) return source;
    source = photos
      ? { ready: Promise.resolve(), qualities: () => [], quality: () => 'auto', setQuality() {}, destroy() { photos.media.destroy(); } }
      : attachSource(video, v, { onFallback: () => { if (active) play(); } });
    const s = source;
    s.ready.then(() => {
      // hls.js knows the renditions once the playlist loads.
      video.addEventListener('loadedmetadata', () => {
        if (s !== source) return;
        qualityBtn.hidden = s.qualities().length < 2;
        if (resumeAt) { try { video.currentTime = resumeAt; } catch { /* not seekable yet */ } resumeAt = 0; }
      }, { once: true });
    });
    return s;
  }
  // the cover stays until the video has a picture, so swiping never shows an empty screen
  video.addEventListener('loadeddata', () => node.classList.add('v-painted'));
  video.addEventListener('emptied', () => node.classList.remove('v-painted'));
  function releaseSource() {
    if (!source || photos || active) return;
    resumeAt = video.currentTime || 0;
    source.destroy();
    source = null;
    video.pause();
    video.removeAttribute('src');
    video.load(); // frees the decoder and the downloaded data
  }
  if (mode === 'detail' || photos) ensureSource();
  video.muted = store.muted || store.autoMuted;
  qualityBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!source) return;
    const opts = ['auto', ...source.qualities()];
    const next = opts[(opts.indexOf(source.quality()) + 1) % opts.length];
    source.setQuality(next);
    qualityBtn.textContent = next === 'auto' ? 'Auto' : next;
    qualityBtn.setAttribute('aria-label', `Video quality: ${next === 'auto' ? 'automatic' : next}`);
  });
  const bar = $('.v-bar', node);
  const fill = $('.v-fill', node);
  const knob = $('.v-knob', node);
  const time = $('.v-time', node);
  const bigPlay = $('.v-bigplay', node);
  const playBtn = $('.v-play', node);
  const muteBtn = $('.v-mute', node);

  // ---- state rendering ----
  function render() {
    const like = $('.r-like', node);
    like.classList.toggle('on', v.viewer.liked);
    like.setAttribute('aria-pressed', String(v.viewer.liked));
    const hiddenLikes = v.stats.likes == null;
    like.setAttribute('aria-label', `${v.viewer.liked ? 'Take back Hi5' : 'Hi5'} video, ${hiddenLikes ? 'count hidden by the creator' : `${v.stats.likes} Hi5s`}`);
    $('strong', like).textContent = hiddenLikes ? '' : fmtCount(v.stats.likes);
    const fl = $('.f-like', node);
    fl.classList.toggle('on', v.viewer.liked);
    fl.setAttribute('aria-pressed', String(v.viewer.liked));
    $('small', fl).textContent = v.viewer.liked ? 'Hi5 ✓' : 'Hi5';
    const com = $('.r-comment', node);
    com.setAttribute('aria-label', `Say, ${v.stats.comments} says`);
    $('strong', com).textContent = fmtCount(v.stats.comments);
    $('.r-share', node)?.setAttribute('aria-label', `Spread video, spread ${v.stats.shares} times`);
    $('.rail-follow', node).hidden = v.viewer.isAuthor || v.viewer.followingAuthor;
  }
  function applyUpdate(next) {
    if (next.id !== v.id) return;
    v = { ...v, ...next, viewer: { ...v.viewer, ...next.viewer } };
    render();
  }
  render();

  let mutatedAt = 0;
  const onBusVideo = (e) => { if (e.detail.at >= mutatedAt) applyUpdate(e.detail.video); };
  const onBusFollow = (e) => {
    if (e.detail.username !== v.author.username) return;
    v.viewer.followingAuthor = e.detail.following;
    render();
  };
  bus.addEventListener('video', onBusVideo);
  bus.addEventListener('follow', onBusFollow);
  // the button always shows what the video is really doing (sound on or off), from the start
  let shownMuted = null;
  const paintMute = () => {
    const m = !!video.muted;
    if (m === shownMuted) return;
    shownMuted = m;
    muteBtn.replaceChildren(el(m ? icons.mute : icons.volume));
    muteBtn.setAttribute('aria-label', m ? 'Unmute' : 'Mute');
    muteBtn.setAttribute('aria-pressed', String(m));
  };
  const showMute = (s) => { video.muted = !!(s.muted || s.autoMuted); paintMute(); };
  if (!photos) video.addEventListener('volumechange', paintMute);
  showMute(store);
  const unsubStore = store.subscribe(showMute);

  // ---- playback ----
  let active = false;
  let watchedMs = 0;
  let completed = false;
  let lastT = 0;

  function setPlayIcon() {
    const paused = video.paused;
    node.classList.toggle('is-paused', paused); // the sound button shows only while paused
    playBtn.replaceChildren(el(paused ? icons.play : icons.pause));
    playBtn.setAttribute('aria-label', paused ? 'Play' : 'Pause');
    bigPlay.hidden = !paused || !active;
  }
  async function play() {
    await ensureSource().ready;
    if (!active) return;
    try {
      await video.play();
    } catch {
      // Autoplay with sound blocked: retry muted, otherwise show the play button.
      // the browser wants a tap before sound: play silently now; sound comes on by itself at the first tap
      if (!video.muted) { video.muted = true; store.set({ autoMuted: true }); try { await video.play(); } catch { /* fallthrough */ } }
    }
    paintMute();
    setPlayIcon();
  }
  function pause() { video.pause(); setPlayIcon(); }
  function togglePlay() { if (video.paused) play(); else pause(); }

  function flushView() {
    if (watchedMs >= 1000 || completed) {
      api.post(`/api/videos/${v.id}/view`, { watchedMs: Math.round(watchedMs), completed }).catch(() => {});
      v.stats.views += 1;
    }
    watchedMs = 0;
    completed = false;
  }

  function setActive(on) {
    if (on === active) return;
    active = on;
    node.classList.toggle('active', on);
    if (on) {
      lastT = video.currentTime;
      video.preload = 'auto';
      play();
    } else {
      pause();
      flushView();
      bigPlay.hidden = true;
      closeFan();
    }
  }

  video.addEventListener('timeupdate', () => {
    const t = video.currentTime;
    const d = video.duration || v.duration || 0;
    const delta = t - lastT;
    if (delta > 0 && delta < 1.5) watchedMs += delta * 1000;
    if (delta < -1 && d && lastT > d * 0.8) completed = true; // looped back to start
    lastT = t;
    if (d) {
      const pct = Math.min(100, (t / d) * 100);
      fill.style.width = `${pct}%`;
      knob.style.left = `${pct}%`;
      bar.setAttribute('aria-valuenow', String(Math.round(t)));
      time.textContent = `${fmtTime(t)} / ${fmtTime(d)}`;
    }
  });
  video.addEventListener('seeked', () => { lastT = video.currentTime; });
  video.addEventListener('play', setPlayIcon);
  video.addEventListener('pause', setPlayIcon);
  video.addEventListener('error', () => {
    bigPlay.hidden = true;
    $('.vstage', node).classList.add('v-error');
  });
  // a file that does load (the edited video, a second try) takes the message away again
  for (const ev of ['loadeddata', 'playing']) video.addEventListener(ev, () => $('.vstage', node).classList.remove('v-error'));

  // Seek by dragging/clicking the progress bar or with arrow keys.
  const seekTo = (clientX) => {
    const r = bar.getBoundingClientRect();
    const d = video.duration || v.duration;
    if (!d) return;
    video.currentTime = Math.max(0, Math.min(1, (clientX - r.left) / r.width)) * d;
  };
  bar.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    bar.setPointerCapture(e.pointerId);
    node.classList.add('seeking');
    seekTo(e.clientX);
    const move = (ev) => seekTo(ev.clientX);
    const up = () => { node.classList.remove('seeking'); bar.removeEventListener('pointermove', move); bar.removeEventListener('pointerup', up); };
    bar.addEventListener('pointermove', move);
    bar.addEventListener('pointerup', up);
  });
  bar.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      e.stopPropagation();
      video.currentTime = Math.max(0, video.currentTime + (e.key === 'ArrowRight' ? 2 : -2));
    }
  });

  // Single tap toggles playback; double tap gives a Hi5 with a big copper hand.
  // (On photo posts the overlay steps aside so the pictures can be swiped; taps land on the pictures.)
  let tapTimer = null;
  if (photos) $('.v-tap', node).hidden = true;
  (photos ? photos.el : $('.v-tap', node)).addEventListener('click', (e) => {
    // the very first tap just turned the sound on: don't also pause the video
    if (Date.now() - (store.soundOnAt || 0) < 700) return;
    if (tapTimer) {
      clearTimeout(tapTimer);
      tapTimer = null;
      heartBurst(e);
      if (!v.viewer.liked) toggleLike();
      return;
    }
    tapTimer = setTimeout(() => { tapTimer = null; togglePlay(); }, 260);
  });
  bigPlay.addEventListener('click', () => play());
  playBtn.addEventListener('click', togglePlay);
  muteBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    // silent only because the browser waited for a tap: this tap turns the sound on
    if (store.autoMuted && !store.muted) { store.setMuted(false); video.play().catch(() => {}); return; }
    store.setMuted(!store.muted);
  });

  function heartBurst(e) {
    const layer = $('.v-hearts', node);
    const r = layer.getBoundingClientRect();
    const h = el(html`<span class="heart-pop">${icons.hi5Burst}</span>`);
    h.style.left = `${e.clientX - r.left}px`;
    h.style.top = `${e.clientY - r.top}px`;
    h.style.setProperty('--tilt', `${Math.round(Math.random() * 40 - 20)}deg`);
    layer.append(h);
    setTimeout(() => h.remove(), 900);
  }

  // ---- actions ----
  // One request at a time per button (a second tap on the same button while it's saving is ignored),
  // but different buttons don't wait for each other - on a slow connection a Follow tap right after
  // a Like used to be silently dropped.
  const busy = new Set();
  async function guarded(key, fn) {
    if (busy.has(key)) return;
    if (!(await ensureLogin())) return;
    busy.add(key);
    mutatedAt = Date.now();
    try { await fn(); } catch (ex) { toast(ex.message, 'error'); } finally { busy.delete(key); }
  }
  // Like / Save / Repost change on screen at once; the server is told in the background.
  // Quick double taps just change what is wanted: only the last choice is sent, and if the server
  // refuses, the button goes back and a message explains why.
  const wanted = {}; const sending = {};
  function flip(key, field, stat, path, done) {
    if (!store.me) { ensureLogin(); return; }
    const now = !v.viewer[field];
    const delta = now ? 1 : -1;
    mutatedAt = Date.now();
    applyUpdate({ id: v.id, viewer: { [field]: now }, stats: { ...v.stats, [stat]: v.stats[stat] == null ? null : Math.max(0, v.stats[stat] + delta) } });
    wanted[key] = now;
    if (sending[key]) return;
    sending[key] = true;
    (async () => {
      let sent;
      try {
        for (;;) {
          const target = wanted[key];
          if (target === sent) break;
          const { video: nv } = target ? await api.post(`/api/videos/${v.id}/${path}`) : await api.del(`/api/videos/${v.id}/${path}`);
          sent = target;
          if (wanted[key] === target) { mutatedAt = 0; emitVideoUpdate(nv); done?.(nv); break; }
        }
      } catch (ex) {
        const back = sent ?? !wanted[key];
        if (v.viewer[field] !== back) applyUpdate({ id: v.id, viewer: { [field]: back }, stats: { ...v.stats, [stat]: v.stats[stat] == null ? null : Math.max(0, v.stats[stat] + (back ? 1 : -1)) } });
        wanted[key] = back;
        toast(ex.message, 'error');
      } finally { sending[key] = false; }
    })();
  }
  function toggleLike() { flip('like', 'liked', 'likes', 'like'); }
  $('.r-like', node).addEventListener('click', (e) => {
    toggleLike();
    const ic = $('.rail-ic', e.currentTarget);
    ic.classList.remove('pop'); void ic.offsetWidth; ic.classList.add('pop');
  });
  $('.r-share', node)?.addEventListener('click', () => { closeFan(); openShareSheet(v, (nv) => emitVideoUpdate(nv)); });
  $('.r-circle', node)?.addEventListener('click', (e) => { e.stopPropagation(); closeFan(); sendToCircle(v); });
  const openComments = () => onComments?.(v, (n) => applyUpdate({ id: v.id, stats: { ...v.stats, comments: n } }));
  $('.r-comment', node).addEventListener('click', openComments);
  $('.f-comment', node).addEventListener('click', () => { closeFan(); openComments(); });
  $('.f-like', node).addEventListener('click', () => { toggleLike(); });
  $('.r-watch', node).addEventListener('click', () => { closeFan(); import('./watch-together.js').then((m) => m.startWatchTogether(v)); });
  $('.r-voice', node)?.addEventListener('click', () => { closeFan(); import('./circle-extras.js').then((m) => m.openVoiceReplies(v)); });
  $('.r-who', node)?.addEventListener('click', () => { closeFan(); import('./circle-extras.js').then((m) => m.openWhosIn(v)); });
  $('.r-more', node).addEventListener('click', () => { closeFan(); openMore(); });
  $('.rail-follow', node).addEventListener('click', () => guarded('follow', () => toggleFollow(v.author.username, false)));

  // ---- the Vemy button: tap to open the fan of actions, tap again (or anywhere else) to close ----
  const fab = $('.v-fab', node);
  const fan = $('.v-fan', node);
  let fanTimer = null;
  function layoutFan() {
    // a tidy column straight above the Vemy button: icon on the right, its name in a pill on the left
    const items = [...fan.children].filter((b) => !b.hidden);
    const gap = (node.clientHeight || 800) < 640 ? 54 : 60;
    items.forEach((b, i) => {
      b.style.setProperty('--fx', '0px');
      b.style.setProperty('--fy', `${-(i + 1) * gap - 12}px`);
      b.style.setProperty('--fd', `${i * 30}ms`);
    });
  }
  function openFan() {
    // the Circle and Watch Together lists start loading now, so they open straight away
    if (store.uid) { prefetch('/api/circles'); import('./watch-together.js').then((m) => m.prefetchWatchPeople(v)).catch(() => {}); }
    layoutFan();
    fan.hidden = false;
    node.classList.add('fan-open');
    fab.setAttribute('aria-expanded', 'true');
    fab.setAttribute('aria-label', 'Close actions');
    try { localStorage.setItem('vemy-fab-seen', '1'); } catch { /* storage unavailable */ }
    $('.fab-tip', node).hidden = true;
    clearTimeout(fanTimer);
    fanTimer = setTimeout(closeFan, 6000);
  }
  function closeFan() {
    clearTimeout(fanTimer);
    if (fan.hidden) return;
    fan.hidden = true;
    node.classList.remove('fan-open');
    fab.setAttribute('aria-expanded', 'false');
    fab.setAttribute('aria-label', 'More actions');
  }
  fab.addEventListener('click', (e) => { e.stopPropagation(); if (fan.hidden) openFan(); else closeFan(); });
  fan.addEventListener('click', (e) => { e.stopPropagation(); clearTimeout(fanTimer); fanTimer = setTimeout(closeFan, 6000); });
  node.addEventListener('pointerdown', (e) => { if (!fan.hidden && !fan.contains(e.target) && !fab.contains(e.target)) closeFan(); });
  // first time only: a small hint that the Vemy button opens more
  try {
    if (!localStorage.getItem('vemy-fab-seen')) {
      $('.fab-tip', node).hidden = false; fab.classList.add('pulse');
      setTimeout(() => { $('.fab-tip', node).hidden = true; fab.classList.remove('pulse'); }, 8000);
    }
  } catch { /* storage unavailable */ }

  // ---- More: Save, Download, Report ----
  // after Delete: drop the card (feed) or go to the profile (video page)
  function onDeleted(gone) {
    if (deletedHook) { deletedHook(gone); return; }
    if (mode === 'detail') { import('../router.js').then((x) => x.navigate(`/@${gone.author.username}`)); return; }
    node.remove();
  }
  /** Edit your own post: caption, audience (any of the four, for every post), Say on/off, Hi5 count shown or hidden. */
  async function editVideo() {
    const together = !!(v.fromRoom || v.fromProject);
    const form = el(html`<form class="form v-edit">
      <label class="field"><span>Caption</span><textarea name="caption" maxlength="2200" rows="4">${v.caption || ''}</textarea></label>
      <label class="field"><span>Who can watch</span><select name="privacy">${[['public', 'Public'], ['followers', 'Fans'], ['circle', 'Circle'], ['private', 'Only me']].map(([k, l]) => html`<option value="${k}" ${k === v.privacy ? 'selected' : ''}>${l}</option>`)}</select></label>
      <label class="field ve-circle" hidden><span>Which Circle</span><select name="circleId"><option value="">Loading…</option></select></label>
      <p class="small muted ve-note" hidden></p>
      <label class="check"><input type="checkbox" name="allowComments" ${v.allowComments === false ? '' : 'checked'}> Allow Say</label>
      <label class="check"><input type="checkbox" name="hideLikes" ${v.hideLikes ? 'checked' : ''}> Hide Hi5 count from others</label>
      ${v.kind !== 'photo' ? html`<button type="button" class="btn ve-media" ${together ? 'disabled' : ''}>${icons.wand} Edit the video itself <small>(filters, text, stickers, music, cut…)</small></button>
        ${together ? html`<small class="muted">Made together with others: the video stays as everyone agreed.</small>` : ''}` : html`<button type="button" class="btn ve-photos" ${together ? 'disabled' : ''}>${icons.wand} Edit the photos <small>(filters, text, stickers, effects…)</small></button>`}
      <div class="progress ve-prog" hidden><div class="progress-bar"></div><span class="progress-label">Moving…</span></div>
      <p class="form-error" role="alert" hidden></p>
      <div class="btn-row end"><button type="button" class="btn ve-cancel">Cancel</button><button class="btn btn-primary">Save</button></div>
    </form>`);
    const m = modal(form, { title: v.kind === 'photo' ? 'Edit post' : 'Edit video' });
    $('.ve-cancel', form).addEventListener('click', () => m.close());
    let circlesLoaded = false;
    const showAudience = async () => {
      const to = form.privacy.value;
      $('.ve-circle', form).hidden = to !== 'circle';
      const note = $('.ve-note', form);
      const moving = (v.privateMedia && to === 'public') || (!v.privateMedia && ['followers', 'circle'].includes(to));
      note.hidden = !moving && !(together && to !== v.privacy);
      note.textContent = together && to !== v.privacy && to !== 'private' ? 'This video was made together with others: it can only stay where everyone agreed, or be Only me.'
        : moving && to === 'public' ? 'The file will be moved to the public media service (this takes a moment). Hi5s and Says stay.'
          : moving ? 'The file will be moved to private storage (up to 10 MB; this takes a moment). Hi5s and Says stay. Note: the old public copy stays on the media service under a hard-to-guess address until it is removed there; anyone who already saved that file link could still open it.' : '';
      if (to === 'circle' && !circlesLoaded) {
        circlesLoaded = true;
        const req = swr('/api/circles');
        try {
          const { items } = req.hit || await req.fresh;
          form.circleId.replaceChildren(...(items.length ? items.map((c) => el(html`<option value="${c.id}" ${c.id === v.circleId ? 'selected' : ''}>${c.name}</option>`)) : [el('<option value="">You are not in any Circle yet</option>')]));
        } catch { form.circleId.replaceChildren(el('<option value="">Circles could not load</option>')); }
      }
    };
    form.privacy.addEventListener('change', showAudience);
    $('.ve-media', form)?.addEventListener('click', () => { m.close(); editMedia(); });
    $('.ve-photos', form)?.addEventListener('click', () => { m.close(); editPhotos(); });
    showAudience();
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = $('.btn-primary', form); btn.disabled = true;
      const er = $('.form-error', form); er.hidden = true;
      try {
        let { video } = await api.patch(`/api/videos/${v.id}`, { caption: form.caption.value, allowComments: form.allowComments.checked, hideLikes: form.hideLikes.checked });
        const to = form.privacy.value; const cid = to === 'circle' ? form.circleId.value : null;
        if (to === 'circle' && !cid) throw new Error('Choose a Circle.');
        if (to !== v.privacy || (to === 'circle' && cid !== v.circleId)) {
          const prog = $('.ve-prog', form); prog.hidden = false;
          const bar = $('.progress-bar', prog); const label = $('.progress-label', prog);
          ({ video } = await api.post(`/api/videos/${v.id}/audience`, { privacy: to, circleId: cid, onProgress: (x) => { bar.style.width = `${Math.round(x * 100)}%`; label.textContent = `Moving… ${Math.round(x * 100)}%`; } }));
        }
        applyUpdate(video);
        $('.v-caption', node).replaceChildren(el(html`<span>${richText(video.caption)}</span>`));
        emitVideoUpdate(video);
        m.close();
        toast('Saved', 'success');
      } catch (ex) { er.textContent = ex.message; er.hidden = false; btn.disabled = false; $('.ve-prog', form).hidden = true; }
    });
  }

  /** Open the posted video in the editor again; the new file replaces the old one (same post, Hi5s and Says). */
  async function editMedia() {
    const busy = el(html`<div class="form em-busy"><p class="em-msg">Getting your video…</p><div class="progress"><div class="progress-bar"></div><span class="progress-label"></span></div><p class="form-error" role="alert" hidden></p></div>`);
    const bm = modal(busy, { title: 'Edit video' });
    const bar = $('.progress-bar', busy); const label = $('.progress-label', busy);
    const setP = (x, msg) => { bar.style.width = `${Math.round(x * 100)}%`; label.textContent = `${Math.round(x * 100)}%`; if (msg) $('.em-msg', busy).textContent = msg; };
    const fail = (msg) => { const er = $('.form-error', busy); er.textContent = msg; er.hidden = false; };
    let file;
    try {
      if (v.privateMedia) {
        const r = await api.get(`/api/vmedia/${encodeURIComponent(v.id)}/video`);
        file = new File([r.bytes], `video.${r.mime === 'video/mp4' ? 'mp4' : 'webm'}`, { type: r.mime });
      } else {
        const res = await fetch(v.videoUrl || v.videoUrlAlt);
        if (!res.ok) throw new Error(`download failed (${res.status})`);
        const blob = await res.blob();
        file = new File([blob], 'video.mp4', { type: blob.type && blob.type.startsWith('video/') ? blob.type : 'video/mp4' });
      }
    } catch (ex) { fail(`Couldn't get the video: ${ex.message}`); return; }
    bm.close();
    pause();
    const { openEditor } = await import('./editor.js');
    const url = URL.createObjectURL(file);
    let res;
    try { res = await openEditor({ clips: [{ url, file }], music: null }); } finally { URL.revokeObjectURL(url); }
    if (!res || !res.edited) return; // nothing changed
    const sm = modal(busy, { title: 'Saving your video' });
    setP(0, 'Checking the video…');
    try {
      const { checkMedia, reportBlocked, reportUnsure, BLOCKED_MESSAGE } = await import('./safety-check.js');
      const chk = await checkMedia({ video: res.file });
      if (chk.blocked) { reportBlocked('video'); fail(BLOCKED_MESSAGE); return; }
      let cover = null;
      if (v.privateMedia) cover = await coverOf(res.file).catch(() => null);
      setP(0, 'Saving your edited video… keep this screen open');
      const { video } = await api.post(`/api/videos/${v.id}/media`, { file: res.file, duration: res.duration, width: res.width, height: res.height, cover, onProgress: (x) => setP(x) });
      if (chk.review) reportUnsure(v.id);
      forgetPrivateMedia(v.id);
      source?.destroy?.(); source = null;
      applyUpdate(video);
      emitVideoUpdate(video);
      if (active) play();
      sm.close();
      toast('Video updated', 'success');
    } catch (ex) { fail(ex.message); }
  }
  /** Open the pictures of a photo post in the editor again; the edited pictures replace the old ones (same post). */
  async function editPhotos() {
    const busy = el(html`<div class="form em-busy"><p class="em-msg">Getting your photos…</p><div class="progress"><div class="progress-bar"></div><span class="progress-label"></span></div><p class="form-error" role="alert" hidden></p></div>`);
    const bm = modal(busy, { title: 'Edit photos' });
    const bar = $('.progress-bar', busy); const label = $('.progress-label', busy);
    const setP = (x, msg) => { bar.style.width = `${Math.round(x * 100)}%`; label.textContent = `${Math.round(x * 100)}%`; if (msg) $('.em-msg', busy).textContent = msg; };
    const fail = (msg) => { const er = $('.form-error', busy); er.textContent = msg; er.hidden = false; };
    const n = Math.max(1, v.photoCount || (v.photoUrls || []).length || 1);
    const blobs = [];
    try {
      for (let i = 0; i < n; i++) {
        if (v.photoUrls) { const res = await fetch(v.photoUrls[i]); if (!res.ok) throw new Error(`download failed (${res.status})`); blobs.push(await res.blob()); }
        else { const r = await api.get(`/api/vmedia/${encodeURIComponent(v.id)}/${i}`); blobs.push(new Blob([r.bytes], { type: r.mime || 'image/jpeg' })); }
        setP((i + 1) / n);
      }
    } catch (ex) { fail(`Couldn't get the photos: ${ex.message}`); return; }
    bm.close();
    pause();
    const { openEditor } = await import('./editor.js');
    const urls = blobs.map((b) => URL.createObjectURL(b));
    let res;
    try { res = await openEditor({ clips: urls.map((url) => ({ kind: 'photo', url, dur: 3 })), mode: 'photos' }); } finally { urls.forEach((u) => URL.revokeObjectURL(u)); }
    if (!res?.edited || !res.photos?.length) return; // nothing changed
    const sm = modal(busy, { title: 'Saving your photos' });
    setP(0, 'Checking the photos…');
    try {
      const { shrinkPhoto } = await import('./media-tools.js');
      const small = [];
      for (const b of res.photos.slice(0, 10)) {
        let out = null;
        for (const [side, q] of [[1080, 0.82], [1080, 0.7], [900, 0.65]]) { out = await shrinkPhoto(b, side, q); if (out && out.size <= 880_000) break; }
        if (!out || out.size > 880_000) throw new Error('One of the photos could not be made small enough.');
        small.push(out);
      }
      const { checkMedia, reportBlocked, reportUnsure, BLOCKED_MESSAGE } = await import('./safety-check.js');
      const chk = await checkMedia({ images: small });
      if (chk.blocked) { reportBlocked('photo'); fail(BLOCKED_MESSAGE); return; }
      const bmp = await createImageBitmap(small[0]); const width = bmp.width; const height = bmp.height; bmp.close?.();
      const cover = v.privateMedia ? new Uint8Array(await (await shrinkPhoto(small[0], 480, 0.75)).arrayBuffer()) : null;
      setP(0, 'Saving your edited photos… keep this screen open');
      const photos = await Promise.all(small.map(async (b) => new Uint8Array(await b.arrayBuffer())));
      const { video } = await api.post(`/api/videos/${v.id}/photos`, { photos, width, height, cover, onProgress: (x) => setP(x) });
      if (chk.review) reportUnsure(v.id);
      forgetPrivateMedia(v.id);
      // show the new pictures straight away (the same number), or open the post again (a different number)
      const imgs = $$('.vphotos img', node);
      if (imgs.length === small.length) small.forEach((b, i) => { imgs[i].src = URL.createObjectURL(b); });
      applyUpdate(video);
      emitVideoUpdate(video);
      sm.close();
      toast('Photos updated', 'success');
      if (imgs.length !== small.length) import('../router.js').then((x) => x.refresh());
    } catch (ex) { fail(ex.message); }
  }
  /** A small JPEG picture of the video (for Fans / Circle / Only-me posts). */
  async function coverOf(f) {
    const u = URL.createObjectURL(f);
    const el2 = document.createElement('video'); el2.muted = true; el2.playsInline = true; el2.preload = 'auto'; el2.src = u;
    try {
      await new Promise((ok, no) => { el2.onloadeddata = ok; el2.onerror = no; setTimeout(ok, 6000); });
      await new Promise((ok) => { el2.onseeked = ok; el2.currentTime = Math.min(0.5, (el2.duration || 1) / 2); setTimeout(ok, 3000); });
      const c = document.createElement('canvas'); const s2 = Math.min(1, 480 / Math.max(el2.videoWidth, el2.videoHeight));
      c.width = Math.round(el2.videoWidth * s2); c.height = Math.round(el2.videoHeight * s2);
      c.getContext('2d').drawImage(el2, 0, 0, c.width, c.height);
      const b = await new Promise((ok) => c.toBlob(ok, 'image/jpeg', 0.75));
      return b ? new Uint8Array(await b.arrayBuffer()) : null;
    } finally { el2.removeAttribute('src'); el2.load(); URL.revokeObjectURL(u); }
  }

  /** Admin: who can watch this post (any post): Public, Fans, Circle (one of the owner's) or Only me. */
  function adminAudience() {
    const names = { public: 'Public', followers: 'Fans', circle: 'Circle', private: 'Only me (owner)' };
    const box = el(html`<div class="form adm-aud"><p class="small muted">Post by @${v.author?.username || '?'}. Changing it is written to the moderation log. The owner can still change it later; use Hide to keep it away from everyone.</p>
      ${['public', 'followers', 'circle', 'private'].map((k) => html`<button type="button" class="btn btn-block ${k === v.privacy ? 'btn-primary' : ''}" data-aud="${k}">${names[k]}${k === v.privacy ? ' (now)' : ''}</button>`)}
      <div class="progress" hidden><div class="progress-bar"></div><span class="progress-label">Moving…</span></div>
      <p class="form-error" role="alert" hidden></p></div>`);
    const am = modal(box, { title: 'Who can watch' });
    for (const b of $$('[data-aud]', box)) {
      b.addEventListener('click', async () => {
        const to = b.dataset.aud;
        if (to === v.privacy && to !== 'circle') { am.close(); return; }
        for (const x of $$('[data-aud]', box)) x.disabled = true;
        const prog = $('.progress', box);
        try {
          const { setAudience } = await import('./admin-audience.js');
          const res = await setAudience(v.id, to, {
            ownerId: v.author?.id, ownerName: v.author?.username, circleId: v.circleId,
            onProgress: (x) => { prog.hidden = false; $('.progress-bar', prog).style.width = `${Math.round(x * 100)}%`; $('.progress-label', prog).textContent = `Moving… ${Math.round(x * 100)}%`; },
          });
          if (!res) { for (const x of $$('[data-aud]', box)) x.disabled = false; return; } // no Circle chosen
          am.close();
          toast(`Now ${names[to]}`, 'success');
          emitVideoUpdate(res.video || { ...v, privacy: to }); // leaves Discover (and any feed it no longer belongs to) at once
        } catch (ex) { prog.hidden = true; const er = $('.form-error', box); er.textContent = ex.message; er.hidden = false; for (const x of $$('[data-aud]', box)) x.disabled = false; }
      });
    }
  }
  function openMore() {
    const saved = !!v.viewer.favorited;
    const box = el(html`<div class="menu-list v-more-list">
      ${v.viewer.isAuthor ? html`<button class="menu-item m-edit">${icons.edit} Edit</button>` : ''}
      <button class="menu-item r-fav ${saved ? 'on' : ''}" aria-pressed="${saved}">${icons.bookmark} Save</button>
      ${v.privacy === 'public' && v.kind !== 'photo' && (v.videoUrlAlt || v.videoUrl) ? html`<button class="menu-item m-download">${icons.download} Download <small class="muted">with the Vemy logo</small></button>` : ''}
      ${v.viewer.isAuthor ? html`<button class="menu-item m-delete btn-danger">${icons.trash} Delete</button>` : html`<button class="menu-item m-report">${icons.flag} Report</button>`}
      ${store.me?.isAdmin && !v.viewer.isAuthor ? html`<button class="menu-item m-admin-aud">${icons.lock} Who can watch <small class="muted">admin</small></button>` : ''}
    </div>`);
    const m = modal(box, { title: 'More' });
    // tap = Save (orange), tap again = not saved; the menu stays open so you see it change
    $('.r-fav', box).addEventListener('click', (e) => {
      const btn = e.currentTarget;
      const now = !v.viewer.favorited;
      flip('fav', 'favorited', 'favorites', 'favorite');
      if (!store.me) { m.close(); return; }
      btn.classList.toggle('on', now);
      btn.setAttribute('aria-pressed', String(now));
      toast(now ? 'Saved' : 'Removed from Saved');
    });
    $('.m-download', box)?.addEventListener('click', () => { m.close(); downloadWithLogo(v); });
    $('.m-edit', box)?.addEventListener('click', () => { m.close(); editVideo(); });
    // Delete: tap once to arm, tap again to delete (no browser pop-up)
    $('.m-delete', box)?.addEventListener('click', async (e) => {
      const b = e.currentTarget;
      if (b.dataset.armed !== '1') { b.dataset.armed = '1'; b.lastChild.textContent = ' Tap again to delete for good'; return; }
      b.disabled = true;
      try {
        await api.del(`/api/videos/${v.id}`);
        m.close();
        toast(v.kind === 'photo' ? 'Post deleted' : 'Video deleted', 'success');
        onDeleted?.(v);
      } catch (ex) { b.disabled = false; toast(ex.message, 'error'); }
    });
    $('.m-admin-aud', box)?.addEventListener('click', () => { m.close(); adminAudience(); });
    $('.m-report', box)?.addEventListener('click', () => { m.close(); import('./report.js').then((r) => r.openReportDialog({ type: 'video', id: v.id, label: 'video' })); });
  }

  // Interactive Story Points (video page only)
  if (mode === 'detail') {
    import('./story-points.js').then((m) => {
      let tries = 0;
      const go = () => { if (node.isConnected) m.attachStoryPoints(node, () => v, video); else if (tries++ < 50) setTimeout(go, 200); };
      go();
    }).catch(() => {});
  }

  return {
    el: node,
    get video() { return v; },
    setActive,
    togglePlay,
    preload() { ensureSource(); },
    release: releaseSource,
    setCommentCount(n) { applyUpdate({ id: v.id, stats: { ...v.stats, comments: n } }); },
    toggleLike,
    destroy() {
      if (active) flushView();
      active = false;
      bus.removeEventListener('video', onBusVideo);
      bus.removeEventListener('follow', onBusFollow);
      unsubStore();
      video.pause();
      source?.destroy();
      source = null;
      video.removeAttribute('src');
      video.load();
      if (!photos) { video.removeEventListener('volumechange', paintMute); giveBack(video); }
    },
  };
}

/**
 * "Send to Circle": share this Public video into one of your Circles with a short note.
 * Members see it in the Circle's "Shared" tab; nothing becomes more visible than it already is.
 */
export async function sendToCircle(v) {
  if (!(await ensureLogin())) return;
  const box = el(html`<form class="form send-circle"><div class="sc-list" role="radiogroup" aria-label="Circle"><div class="spinner" aria-label="Loading"></div></div>
    <label class="field"><span>Note <small class="muted">(optional)</small></span><input name="note" maxlength="150" placeholder="Why share this? e.g. Tengok ni, lawak!"></label>
    <p class="form-error" role="alert" hidden></p>
    <div class="btn-row end"><button type="button" class="btn sc-cancel">Cancel</button><button class="btn btn-primary sc-send" disabled>Send</button></div></form>`);
  const m = modal(box, { title: 'Send to a Circle' });
  $('.sc-cancel', box).addEventListener('click', () => m.close());
  let items = [];
  const req = swr('/api/circles');
  try { ({ items } = req.hit || await req.fresh); } catch (ex) { $('.sc-list', box).replaceChildren(el(html`<p class="form-error">${ex.message}</p>`)); return; }
  if (!items.length) {
    $('.sc-list', box).replaceChildren(el(html`<div class="empty small"><p>You're not in any Circle yet.</p><a class="btn btn-sm" href="/circles">Create a Circle</a></div>`));
    $('a', box).addEventListener('click', () => m.close());
    return;
  }
  $('.sc-list', box).replaceChildren(...items.map((c, i) => el(html`<label class="sc-opt"><input type="radio" name="cid" value="${c.id}" ${i === 0 ? 'checked' : ''}><span><strong>${c.name}</strong><small class="muted">${c.members} member${c.members === 1 ? '' : 's'}</small></span></label>`)));
  $('.sc-send', box).disabled = false;
  box.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('.sc-send', box);
    const cid = box.cid.value || box.querySelector('input[name=cid]:checked')?.value;
    btn.disabled = true;
    try {
      const r = await api.post(`/api/circles/${encodeURIComponent(cid)}/shares`, { videoId: v.id, note: box.note.value });
      m.close();
      toast(r.already ? 'Already in that Circle' : `Sent to ${items.find((c) => c.id === cid)?.name || 'the Circle'}`, 'success');
    } catch (ex) { const er = $('.form-error', box); er.textContent = ex.message; er.hidden = false; btn.disabled = false; }
  });
}

/**
 * Download a Public video with the Vemy logo in the corner. The phone plays the video into a canvas
 * with the logo drawn on top and records it (takes about as long as the video). No logo-less copy is offered.
 */
export async function downloadWithLogo(v) {
  const { renderSequence, canRender } = await import('./media-tools.js');
  if (!canRender()) { toast('This browser cannot add the Vemy logo to a video. Try Chrome or Safari.', 'error'); return; }
  const box = el(html`<div class="dl-logo"><p class="small muted">Adding the Vemy logo… keep this screen open. It takes about as long as the video.</p>
    <div class="dl-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><span></span></div>
    <p class="dl-pct"><strong>0%</strong></p>
    <p class="small muted dl-note">For personal use only. Don't re-upload other people's videos without their permission.</p><div class="btn-row end"><button type="button" class="btn dl-cancel">Cancel</button></div></div>`);
  const m = modal(box, { title: 'Download' });
  const job = renderSequence([{ kind: 'video', url: v.videoUrlAlt || v.videoUrl, seconds: v.duration || 60 }], {
    maxClipSeconds: 180, watermark: { logo: '/icons/logo-round-128.png', handle: `@${v.author.username}` },
    onProgress: (p) => { const n = Math.round(p * 100); $('.dl-bar span', box).style.width = `${n}%`; $('.dl-bar', box).setAttribute('aria-valuenow', String(n)); $('.dl-pct strong', box).textContent = `${n}%`; },
  });
  $('.dl-cancel', box).addEventListener('click', () => { job.cancel(); m.close(); });
  try {
    const { blob } = await job.promise;
    const ext = blob.type.includes('mp4') ? 'mp4' : 'webm';
    const url = URL.createObjectURL(blob);
    const a = Object.assign(document.createElement('a'), { href: url, download: `vemy-${v.author.username}-${v.id}.${ext}` });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    m.close();
    toast('Downloaded with the Vemy logo', 'success');
  } catch (ex) {
    if (!ex.cancelled) { m.close(); toast(ex.message || 'The download could not be made.', 'error'); }
  }
}
