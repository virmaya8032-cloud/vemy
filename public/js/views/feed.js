import { api, store } from '../api.js';
import { html, el, $, avatar, hydrateAvatars, fmtCount, toast } from '../ui.js';
import { icons } from '../icons.js';
import { createVideoCard, toggleFollow, emitVideoUpdate, onVideoUpdate } from '../components/player.js';
import { commentsPanel } from '../components/comments.js';
import { authForm } from '../components/auth.js';
import { refresh } from '../router.js';

/** Vertical snap-scroll feed. kind: 'foryou' (Discover) | 'following' (Buddy) | 'circles' (all my Circles). */
const CIRCLES_SEEN = 'vemy-circles-seen';
export async function feedView({ kind, query, list = null }) {
  const root = el(html`<div class="feed-page">
    ${kind === 'list' ? html`<a class="feed-back" href="${list.back}" aria-label="Back to ${list.title}">${icons.back}<span>${list.title}</span></a>` : ''}
    <nav class="feed-pill" role="tablist" aria-label="Feeds" ${kind === 'list' ? 'hidden' : ''}>
      ${[['foryou', '/', 'Discover', icons.discover], ['following', '/following', 'Buddy', icons.buddy], ['circles', '/feed/circles', 'Circles', icons.circles]]
    .map(([k, href, label, ic]) => html`<a href="${href}" role="tab" class="fp-${k}" aria-selected="${kind === k}" aria-label="${label}">${ic}<span class="fp-label">${label}</span>${k === 'circles' ? html`<b class="fp-new" hidden></b>` : ''}</a>`)}
    </nav>
    <div class="feed-stats" role="status" aria-live="off" hidden><span class="fs-views">${icons.eye}<b>0</b></span><span class="fs-spread">${icons.share}<b>0</b></span></div>
    <a href="/search" class="feed-search icon-btn" aria-label="Search">${icons.search}</a>
    <div class="feed" tabindex="-1"></div>
    <div class="feed-nav">
      <button class="round-btn f-prev" aria-label="Previous video">${icons.up}</button>
      <button class="round-btn f-next" aria-label="Next video">${icons.down}</button>
    </div>
    <aside class="drawer" hidden></aside>
  </div>`);
  const feed = $('.feed', root);
  const drawer = $('.drawer', root);
  const cards = [];
  let loading = false;
  let hasMore = true;
  let cursor = 0;
  let activeIdx = -1;

  if ((kind === 'following' || kind === 'circles') && !store.me) {
    feed.replaceChildren(el(kind === 'circles' ? html`<div class="empty-state feed-empty"><h2>Your Circles in one feed</h2>
      <p class="muted">Log in to see the newest videos from every Circle you are in.</p></div>` : html`<div class="empty-state feed-empty"><h2>See videos from your Buddies</h2>
      <p class="muted">Log in, then be a fan of creators to fill your Buddy feed.</p></div>`));
    feed.firstElementChild.append(authForm({ onDone: () => refresh() }));
    $('.feed-nav', root).hidden = true;
    return { el: root };
  }

  // the small orange number on Circles: new Circle videos since you last opened the Circles feed
  const markSeen = () => { try { localStorage.setItem(CIRCLES_SEEN, String(Date.now())); } catch { /* private mode */ } };
  if (kind === 'circles') markSeen();
  else if (store.me && kind !== 'list') setTimeout(async () => {
    let seen = 0; try { seen = Number(localStorage.getItem(CIRCLES_SEEN)) || 0; } catch { /* ignore */ }
    try {
      const d = await api.get('/api/feed/circles?count=9');
      const n = d.items.filter((v) => v.createdAt > seen && v.author.id !== store.uid).length;
      const b = $('.fp-new', root);
      if (b && n) { b.textContent = n >= 9 && d.hasMore ? '9+' : String(n); b.hidden = false; }
    } catch { /* no badge */ }
  }, 1500);

  // Every feed is newest first (by date and time): the newest video opens first, older ones as you scroll.

  async function loadMore() {
    if (loading || !hasMore) return;
    loading = true;
    try {
      let data;
      if (kind === 'list') {
        // a person's videos opened from their profile (or a link): all of them, swipe for the next
        data = { items: list.items.splice(0), hasMore: false };
      } else if (kind === 'foryou') {
        const exclude = cards.map((c) => c.video.id).slice(0, 30).join(',');
        data = await api.get(`/api/feed/foryou?count=5&cursor=${cursor}${exclude ? `&exclude=${exclude}` : ''}`);
        cursor = data.cursor;
      } else {
        data = await api.get(`/api/feed/${kind === 'circles' ? 'circles' : 'following'}?count=5&cursor=${cursor}`);
        cursor = data.cursor;
      }
      hasMore = data.hasMore;
      for (const v of data.items) addCard(v);
      if (!cards.length) showEmpty();
      else if (!hasMore && !$('.feed-end', feed)) feed.append(el('<div class="feed-end"><p>You\'re all caught up</p><a class="btn" href="/explore">Explore more</a></div>'));
    } catch (ex) {
      toast(ex.message, 'error');
    } finally {
      loading = false;
    }
  }

  async function showEmpty() {
    if (kind === 'circles') {
      feed.replaceChildren(el(html`<div class="empty-state feed-empty"><h2>No Circle videos yet</h2>
        <p class="muted">Videos posted to your Circles appear here, newest first. Only members of each Circle can see them.</p>
        <a class="btn btn-primary" href="/circles">Open Circles</a></div>`));
      $('.feed-nav', root).hidden = true;
      return;
    }
    const box = el(html`<div class="empty-state feed-empty">
      <h2>${kind === 'following' ? 'No videos from your Buddies yet' : 'No videos yet'}</h2>
      <p class="muted">${kind === 'following' ? 'Be a fan of some creators and their videos appear here.' : 'Be the first to upload something!'}</p>
      <div class="suggest-list"></div>
      <a class="btn btn-primary" href="${kind === 'following' ? '/explore' : '/upload'}">${kind === 'following' ? 'Explore creators' : 'Upload a video'}</a>
    </div>`);
    feed.replaceChildren(box);
    $('.feed-nav', root).hidden = true;
    if (kind !== 'following') return;
    const { items } = await api.get('/api/users').catch(() => ({ items: [] }));
    $('.suggest-list', box).append(...items.map((u) => {
      const row = el(html`<div class="user-row"><a href="/@${u.username}" class="user-row-main">${avatar(u, 44)}
        <span><strong>${u.displayName}</strong>${u.verified ? icons.verified : ''}<small>@${u.username} · ${fmtCount(u.followers)} fans</small></span></a>
        <button class="btn btn-primary btn-sm">Be a fan</button></div>`);
      hydrateAvatars(row);
      $('button', row).addEventListener('click', async (e) => {
        const res = await toggleFollow(u.username, false).catch((ex) => toast(ex.message, 'error'));
        if (res?.following) { e.target.textContent = 'Fan ✓'; e.target.disabled = true; }
      });
      return row;
    }));
    box.append(el('<button class="btn refresh-follow">Refresh feed</button>'));
    $('.refresh-follow', box).addEventListener('click', () => refresh());
  }

  // Each feed holds only its own audience: Discover = Public, Buddy = Public + Fans of people I follow,
  // Circles = Circle videos. Only-me videos are on your own profile only.
  const belongs = (v) => !v || (kind === 'foryou' ? v.privacy === 'public'
    : kind === 'circles' ? v.privacy === 'circle'
      : kind === 'following' ? ['public', 'followers'].includes(v.privacy) : true);
  function dropCard(card) {
    const i = cards.indexOf(card);
    if (i < 0) return;
    io.unobserve(card.el); card.destroy(); card.el.remove(); cards.splice(i, 1);
    if (activeIdx === i) { activeIdx = -1; const next = cards[Math.min(i, cards.length - 1)]; next?.el.scrollIntoView({ block: 'start' }); }
    else if (activeIdx > i) activeIdx -= 1;
    if (!cards.length) showEmpty();
  }
  // a video whose audience was changed (e.g. Public -> Circle) leaves this feed at once
  const stopUpdates = onVideoUpdate((v) => { if (belongs(v)) return; for (const c of cards.filter((x) => x.video.id === v.id)) dropCard(c); });
  function addCard(v) {
    if (!belongs(v)) return;
    const card = createVideoCard(v, {
      mode: 'feed', onComments: openComments,
      // Delete from More: the card leaves the feed and the next one plays
      onDeleted: () => { const i = cards.indexOf(card); io.unobserve(card.el); card.destroy(); card.el.remove(); if (i >= 0) cards.splice(i, 1); if (activeIdx >= cards.length) activeIdx = cards.length - 1; },
    });
    // Circles feed: which Circle this video is from
    if (kind === 'circles' && v.circleName) {
      const tag = el(html`<a class="vcard-circle" href="/circles/${v.circleId}">${icons.circles}${v.circleName}</a>`);
      $('.vstage', card.el).append(tag);
    }
    cards.push(card);
    $('.feed-end', feed)?.remove();
    feed.append(card.el);
    io.observe(card.el);
  }

  // Views and spreads of the video on screen, in a small pill between the feed tabs and the bell.
  const stats = $('.feed-stats', root);
  const pill = $('.feed-pill', root);
  function placeStats() {
    // next to the feed tabs, or (one person's videos) next to the back button
    const anchor = !pill.hidden && pill.offsetWidth ? pill : $('.feed-back', root);
    if (!anchor || !anchor.offsetWidth) { stats.hidden = true; return false; }
    const left = anchor.offsetLeft + anchor.offsetWidth + 8;
    // room up to the search button or the bell (phones), whichever comes first
    const rl = root.getBoundingClientRect().left;
    const lefts = [document.querySelector('.m-inbox.m-activity'), $('.feed-search', root)]
      .filter((x) => x && getComputedStyle(x).display !== 'none' && x.offsetWidth).map((x) => x.getBoundingClientRect().left - rl).filter((x) => x > left);
    const b = lefts.length ? Math.min(...lefts) : root.clientWidth - 56;
    stats.style.left = `${left}px`; stats.style.top = `${anchor.offsetTop}px`; stats.style.height = `${anchor.offsetHeight}px`;
    stats.style.maxWidth = `${Math.max(0, b - left - 8)}px`;
    return b - left - 8 >= 54;
  }
  function showStats() {
    const v = cards[activeIdx]?.video;
    if (!v || !placeStats()) { stats.hidden = true; return; }
    // full numbers (12,400); only if a number is too long for the space, the short form (1.2M)
    const full = (n) => Number(n || 0).toLocaleString('en-US');
    $('.fs-views b', stats).textContent = full(v.stats?.views);
    $('.fs-spread b', stats).textContent = full(v.stats?.shares);
    stats.setAttribute('aria-label', `${v.stats?.views || 0} views, ${v.stats?.shares || 0} spreads`);
    stats.hidden = false;
    if (stats.scrollWidth > stats.clientWidth + 1) {
      $('.fs-views b', stats).textContent = fmtCount(v.stats?.views || 0);
      $('.fs-spread b', stats).textContent = fmtCount(v.stats?.shares || 0);
    }
  }
  const statsTimer = setInterval(() => { if (document.contains(root)) showStats(); }, 2000);
  window.addEventListener('resize', showStats);
  // The card that is >= 60% visible is the active (playing) one.
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (e.isIntersecting && e.intersectionRatio >= 0.6) {
        const idx = cards.findIndex((c) => c.el === e.target);
        if (idx >= 0) activate(idx);
      }
    }
  }, { root: feed, threshold: [0.6] });

  function activate(idx) {
    if (idx === activeIdx) return;
    cards[activeIdx]?.setActive(false);
    activeIdx = idx;
    const card = cards[idx];
    card.setActive(true);
    showStats();
    // keep media only around the current card: the next one ready to play, far ones released
    cards.forEach((c, i) => {
      if (i === idx + 1 || i === idx - 1) c.preload?.();
      else if (Math.abs(i - idx) > 2) c.release?.();
    });
    // Keep the URL shareable: ?v=<id> reopens the feed at this video.
    if (kind === 'foryou') history.replaceState(history.state, '', `/?v=${card.video.id}`);
    if (kind === 'list') history.replaceState(history.state, '', `/@${card.video.author.username}/video/${card.video.id}`);
    if (!drawer.hidden) openComments(card.video, null, true);
    if (cards.length - idx <= 3) loadMore();
  }

  function scrollToIdx(idx) {
    const target = cards[Math.max(0, Math.min(cards.length - 1, idx))];
    target?.el.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
  }
  $('.f-prev', root).addEventListener('click', () => scrollToIdx(activeIdx - 1));
  $('.f-next', root).addEventListener('click', () => scrollToIdx(activeIdx + 1));

  function closeDrawer() {
    drawer.hidden = true;
    drawer.replaceChildren();
    root.classList.remove('with-drawer');
  }
  function openComments(video, _onCount, follow = false) {
    if (follow && drawer.hidden) return;
    const card = cards.find((c) => c.video.id === video.id);
    drawer.replaceChildren(commentsPanel(card?.video || video, {
      onCount: (n) => card?.setCommentCount(n),
      onClose: closeDrawer,
    }));
    drawer.hidden = false;
    root.classList.add('with-drawer');
  }

  // Keyboard: arrows/J/K move, space toggles play, L likes, M mutes, C comments.
  const onKey = (e) => {
    if (e.target.closest('input, textarea, select, [contenteditable], .modal') || e.metaKey || e.ctrlKey || e.altKey) return;
    const card = cards[activeIdx];
    switch (e.key) {
      case 'ArrowDown': case 'j': e.preventDefault(); scrollToIdx(activeIdx + 1); break;
      case 'ArrowUp': case 'k': e.preventDefault(); scrollToIdx(activeIdx - 1); break;
      case ' ': e.preventDefault(); card?.togglePlay(); break;
      case 'l': card?.toggleLike(); break;
      case 'm': store.setMuted(!(store.muted || store.autoMuted)); break;
      case 'c': if (card) $('.r-comment', card.el).click(); break;
      case 'Escape': if (!drawer.hidden) closeDrawer(); break;
      default:
    }
  };
  document.addEventListener('keydown', onKey);

  // Deep link: /?v=123 starts the feed with that video. Discover remembers the video you were on this way, so
  // coming back to Discover after making that video Fans / Circle / Only me must not bring it back: a video
  // that is no longer Public is skipped and Discover starts as usual.
  if (kind === 'foryou' && query.v) {
    try {
      const { video } = await api.get(`/api/videos/${encodeURIComponent(query.v)}`);
      if (video.privacy === 'public') addCard(video);
      else history.replaceState(history.state, '', '/');
    } catch { /* fall back to normal feed */ }
  }
  // (the old "videos shown last time" copy on this phone is not used any more: the newest always comes first)
  try { localStorage.removeItem(`vemy-fy-${store.uid || 'guest'}`); } catch { /* private mode */ }
  await loadMore();
  // opened on one video of the list: start there (the ones before/after are a swipe away)
  if (kind === 'list' && list.startId) {
    const i = cards.findIndex((c) => c.video.id === list.startId);
    if (i > 0) requestAnimationFrame(() => cards[i].el.scrollIntoView({ block: 'start' }));
  }

  return {
    el: root,
    mounted() { feed.focus({ preventScroll: true }); },
    // Logging in/out keeps the feed position; just refresh per-viewer flags.
    onAuthChange() {
      if (kind === 'following') return false;
      const at = Date.now();
      for (const c of cards) {
        api.get(`/api/videos/${c.video.id}`).then(({ video }) => emitVideoUpdate(video, at)).catch(() => {});
      }
      return true;
    },
    destroy() {
      stopUpdates();
      document.removeEventListener('keydown', onKey);
      clearInterval(statsTimer); window.removeEventListener('resize', showStats);
      io.disconnect();
      for (const c of cards) c.destroy();
    },
  };
}
