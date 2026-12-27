import { api, store } from '../api.js';
import { uploadToCloudinary } from '../backend/cloudinary.js';
import { shrinkPhoto } from '../components/media-tools.js';
import { html, el, $, $$, avatar, hydrateAvatars, fmtCount, toast, modal, copyText, timeAgo } from '../ui.js';
import { icons } from '../icons.js';
import { albumGrid } from '../components/grid.js';
import { toggleFollow } from '../components/player.js';
import { userRow } from './discover.js';
import { refresh, navigate } from '../router.js';
import { openReportDialog } from '../components/report.js';
import { ensureLogin } from '../components/auth.js';

// Profiles open instantly from the last copy seen in this session (or one fetched in the background
// after the app starts), then refresh themselves when the newer copy arrives.
const profileCache = new Map();
// my profile, username, or a post added / removed: show the new version rather than the last copy
api.changeHandlers.add((url) => { if (/^\/api\/me(\/username)?$|^\/api\/videos(\/[\w-]+)?$/.test(url)) profileCache.clear(); });
const profileUrl = (username, tab) => `/api/users/${encodeURIComponent(username)}${tab === 'videos' ? '?with=videos' : ''}`;
const cacheKey = (username, tab) => `${store.uid || '-'}|${String(username).toLowerCase()}|${tab}`;
function fetchProfile(username, tab) {
  return api.get(profileUrl(username, tab)).then((d) => { profileCache.set(cacheKey(username, tab), d); return d; });
}
/** Fetch my own profile ahead of time so the Profile tab opens without waiting. */
export function prefetchMyProfile() {
  if (!store.me || profileCache.has(cacheKey(store.me.username, 'videos'))) return;
  fetchProfile(store.me.username, 'videos').catch(() => {});
}

export async function profileView({ params, query }) {
  const wantTab = ['videos', 'favorites', 'liked', 'history'].includes(query.tab) ? query.tab : 'videos';
  const hit = profileCache.get(cacheKey(params.username, wantTab));
  const fresh = fetchProfile(params.username, wantTab);
  if (!hit) return buildProfile(await fresh, { params, query });
  const view = buildProfile(structuredClone(hit), { params, query });
  // (after the page is on screen: the router puts it there once this function returns)
  Promise.all([fresh, new Promise((r) => setTimeout(r, 0))]).then(([d]) => {
    if (view.el.isConnected && JSON.stringify(d) !== JSON.stringify(hit)) view.el.replaceWith(buildProfile(d, { params, query: { ...query, welcome: null } }).el);
  }).catch(() => {});
  return view;
}

// order by views (tap the same one again for the usual order: newest first)
const SORTS = [['views', 'Most views'], ['fewest', 'Fewest views']];

function buildProfile(data, { params, query }) {
  const { user, viewer } = data;
  let stats = data.stats;
  // Public and Circle posts are kept apart; Saved / Loved / History are only for you.
  const main = [['videos', 'Public'], ...(store.me ? [['circles', 'Circles']] : []), ...(viewer.isMe ? [['favorites', 'Saved']] : [])];
  const extra = viewer.isMe ? [['history', 'History']] : [];
  const tabs = [...main, ...extra];
  const tab = tabs.some(([k]) => k === query.tab) ? query.tab : 'videos';
  const href = (k) => `/@${user.username}${k === 'videos' ? '' : `?tab=${k}`}`;
  let sort = ['views', 'fewest'].includes(query.sort) ? query.sort : 'newest';

  const root = el(html`<div class="page page-wide profile">
    <header class="p-head">
      <div class="p-avatar p-leaf">${avatar(user, 116)}</div>
      <div class="p-info">
        <h1>${user.displayName}${user.verified ? icons.verified : ''}</h1>
        <p class="p-name">@${user.username}</p>
        <p class="p-bio">${user.bio || (viewer.isMe ? 'No bio yet.' : '')}</p>
      </div>
    </header>
    <div class="p-stats">
      <button class="p-stat" data-list="following"><strong class="s-following">${fmtCount(stats.following)}</strong><span>${icons.buddy}Buddy</span></button>
      <button class="p-stat" data-list="followers"><strong class="s-followers">${fmtCount(stats.followers)}</strong><span>${icons.fans}Fans</span></button>
      <span class="p-stat"><strong>${fmtCount(stats.videos)}</strong>Videos</span>
    </div>
    <div class="p-actions"></div>
    <div class="p-seg" role="tablist">
      ${main.map(([k, label]) => html`<a role="tab" aria-selected="${k === tab}" href="${href(k)}">${k === 'circles' ? icons.circles : ''}${label}</a>`)}
    </div>
    <div class="p-subtabs">${extra.map(([k, label]) => html`<a role="tab" aria-selected="${k === tab}" href="${href(k)}">${icons.clock}${label}</a>`)}
      <span class="p-sort" role="group" aria-label="Order">${SORTS.map(([k, label]) => html`<button type="button" data-sort="${k}" aria-pressed="${k === sort}">${label}</button>`)}</span></div>
    <div class="p-grid"></div>
  </div>`);
  hydrateAvatars(root);

  const actions = $('.p-actions', root);
  function renderActions() {
    if (viewer.isMe) {
      actions.replaceChildren(el(html`<div class="btn-row p-pills"><button class="btn p-pill p-edit">Edit profile ${icons.edit}</button><a class="btn p-pill p-settings" href="/settings" aria-label="Settings and privacy" title="Settings and privacy">${icons.settings} Settings</a><button class="btn icon-only p-pill p-share" aria-label="Share profile">${icons.link}</button></div>`));
      $('.p-edit', actions).addEventListener('click', () => editProfile(user));
    } else if (viewer.isBlocked) {
      actions.replaceChildren(el(html`<div class="btn-row">
        <button class="btn btn-primary p-unblock">Unblock</button>
        <button class="btn icon-only p-share" aria-label="Share profile">${icons.link}</button></div>`));
      $('.p-unblock', actions).addEventListener('click', async () => {
        try {
          await api.del(`/api/users/${user.username}/block`);
          toast(`@${user.username} unblocked`, 'success');
          refresh();
        } catch (ex) { toast(ex.message, 'error'); }
      });
    } else {
      actions.replaceChildren(el(html`<div class="btn-row">
        <button class="btn ${viewer.isFollowing ? '' : 'btn-primary'} p-follow">${viewer.isFollowing ? (viewer.followsYou ? 'Buddies ✓' : 'Fan ✓') : viewer.followsYou ? 'Fan back' : 'Be a fan'}</button>
        ${viewer.isFollowing && viewer.followsYou ? html`<a class="btn p-message" href="/messages/${user.username}">${icons.message} Message</a>` : ''}
        <button class="btn icon-only p-share" aria-label="Share profile">${icons.link}</button>
        <button class="btn icon-only p-more" aria-label="More options">${icons.more}</button></div>`));
      $('.p-more', actions).addEventListener('click', () => profileMenu(user));
      $('.p-follow', actions).addEventListener('click', async () => {
        try {
          const res = await toggleFollow(user.username, viewer.isFollowing);
          if (!res) return;
          viewer.isFollowing = res.following;
          stats = { ...stats, followers: res.followers };
          $('.s-followers', root).textContent = fmtCount(res.followers);
          renderActions();
        } catch (ex) { toast(ex.message, 'error'); }
      });
    }
    $('.p-share', actions).addEventListener('click', async () => {
      if (await copyText(`${location.origin}/@${user.username}`)) toast('Profile link copied', 'success');
    });
  }
  renderActions();
  if (query.welcome && viewer.isMe) {
    history.replaceState(null, '', `/@${user.username}`);
    toast(`Welcome to Vemy, ${user.displayName}! Edit your profile to change your name or photo.`, 'success');
  }

  for (const b of $$('[data-list]', root)) {
    b.addEventListener('click', async () => {
      const list = b.dataset.list;
      const { items } = await api.get(`/api/users/${user.username}/${list}`);
      const box = el('<div class="user-list"></div>');
      if (!items.length) box.append(el(html`<p class="empty small">${list === 'followers' ? 'No fans yet.' : 'No Buddies yet.'}</p>`));
      box.append(...items.map((u) => userRow(u)));
      modal(box, { title: list === 'followers' ? 'Fans' : 'Buddies' });
    });
  }

  const gridBox = $('.p-grid', root);
  if (viewer.isBlocked) {
    gridBox.append(el(html`<div class="empty-state"><h2>You blocked @${user.username}</h2><p class="muted">You won't see their videos or comments, and they can't interact with you. Unblock to see them again.</p></div>`));
    return { el: root };
  }
  // Show the profile straight away; other tabs fill in when their videos arrive.
  let shown = [];
  const fill = (items) => {
    shown = items;
    gridBox.replaceChildren();
    if (!items.length) {
      const msg = { videos: viewer.isMe ? ['Upload your first video', 'Your videos will appear here.'] : ['No videos yet', `@${user.username} hasn't posted anything.`],
        favorites: ['Nothing saved yet', 'Tap the bookmark on any video to save it here.'], liked: ['No Hi5s yet', 'Videos you give a Hi5 appear here.'],
        reposts: ['No reposts yet', viewer.isMe ? 'Videos you repost will appear here.' : `@${user.username} hasn't reposted anything.`],
        history: ['No viewing history yet', 'Videos you watch will appear here.'],
        circles: viewer.isMe ? ['No Circle videos yet', 'Videos you post to a Circle appear here - only that Circle can see them.'] : ['No Circle videos', `You'll see @${user.username}'s Circle videos here when you are in the same Circle.`] }[tab] || ['Nothing here yet', ''];
      gridBox.append(el(html`<div class="empty-state"><h2>${msg[0]}</h2><p class="muted">${msg[1]}</p>${viewer.isMe && tab === 'videos' ? html`<a class="btn btn-primary" href="/upload">Upload</a>` : ''}</div>`));
    } else {
      // photo album: the newest video comes first with the biggest number (#7, #6 … #1 = the very first video)
      // the album number stays the video's own (#1 = the very first), whatever the order
      const numbered = items.map((v, i) => ({ ...v, albumNo: items.length - i }));
      const views = (v) => v.stats?.views || 0;
      if (sort === 'views') numbered.sort((a, b) => views(b) - views(a));
      if (sort === 'fewest') numbered.sort((a, b) => views(a) - views(b));
      gridBox.append(albumGrid(numbered, { metric: 'views', showAuthor: !['videos', 'circles'].includes(tab) }));
    }
  };
  for (const b of $$('[data-sort]', root)) b.addEventListener('click', () => {
    sort = sort === b.dataset.sort ? 'newest' : b.dataset.sort;
    for (const x of $$('[data-sort]', root)) x.setAttribute('aria-pressed', String(x.dataset.sort === sort));
    const u = new URL(location.href);
    if (sort === 'newest') u.searchParams.delete('sort'); else u.searchParams.set('sort', sort);
    history.replaceState(history.state, '', u.pathname + u.search);
    fill(shown);
  });
  if (tab === 'videos' && data.videos) fill(data.videos);
  else {
    gridBox.append(el('<div class="spinner" role="status" aria-label="Loading videos"></div>'));
    api.get(`/api/users/${user.username}/videos?tab=${tab}`).then(({ items }) => fill(items))
      .catch((ex) => gridBox.replaceChildren(el(html`<div class="empty-state"><p class="muted">${ex.message}</p></div>`)));
  }
  return { el: root };
}

/** Report or block another account. */
function profileMenu(user) {
  const box = el(html`<div class="menu-list">
    <button class="menu-item pm-report">${icons.flag} Report account</button>
    <button class="menu-item btn-danger pm-block">${icons.block} Block @${user.username}</button>
  </div>`);
  const m = modal(box, { title: `@${user.username}` });
  $('.pm-report', box).addEventListener('click', () => { m.close(); openReportDialog({ type: 'user', id: user.id, label: 'account' }); });
  $('.pm-block', box).addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    if (!(await ensureLogin())) return;
    if (btn.dataset.armed !== '1') {
      btn.dataset.armed = '1';
      btn.textContent = `Confirm: block @${user.username}? They won't be told.`;
      return;
    }
    try {
      await api.post(`/api/users/${user.username}/block`);
      m.close();
      toast(`@${user.username} blocked`, 'success');
      refresh();
    } catch (ex) { toast(ex.message, 'error'); }
  });
}

export async function blockedAccounts() {
  const box = el('<div class="user-list"><div class="spinner" aria-label="Loading"></div></div>');
  modal(box, { title: 'Blocked accounts' });
  try {
    const { items } = await api.get('/api/me/blocks');
    if (!items.length) { box.replaceChildren(el('<p class="empty small">You haven\'t blocked anyone.</p>')); return; }
    box.replaceChildren(...items.map((u) => {
      const row = el(html`<div class="user-row">
        <a href="/@${u.username}" class="user-row-main">${avatar(u, 52)}
          <span><strong>${u.displayName}</strong><small>@${u.username}</small></span></a>
        <button class="btn btn-sm b-unblock">Unblock</button>
      </div>`);
      hydrateAvatars(row);
      $('.b-unblock', row).addEventListener('click', async () => {
        try {
          await api.del(`/api/users/${u.username}/block`);
          row.remove();
          toast(`@${u.username} unblocked`, 'success');
        } catch (ex) { toast(ex.message, 'error'); }
      });
      return row;
    }));
  } catch (ex) { box.replaceChildren(el(html`<p class="empty small">${ex.message}</p>`)); }
}

export function deleteAccount(user) {
  const form = el(html`<form class="form delete-account">
    <p>This permanently deletes <strong>@${user.username}</strong> and cannot be undone:</p>
    <ul class="small">
      <li>your videos, profile photo and their files</li>
      <li>everything you said (and the replies under it), your Hi5s, saved videos, fans and Buddies</li>
      <li>your notifications, blocks and login sessions</li>
    </ul>
    <label class="field"><span>Type your username <strong>${user.username}</strong> to confirm</span><input name="confirm" required autocomplete="off" autocapitalize="off"></label>
    <label class="check-row"><input type="checkbox" name="sure" required> I understand this can't be undone</label>
    <p class="form-error" role="alert" hidden></p>
    <div class="btn-row end"><button type="button" class="btn d-cancel">Cancel</button><button class="btn btn-primary">Delete my account</button></div>
  </form>`);
  const m = modal(form, { title: 'Delete account' });
  $('.d-cancel', form).addEventListener('click', () => m.close());
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const submit = $('.btn-primary', form);
    submit.disabled = true;
    try {
      await api('DELETE', '/api/me', { confirm: form.confirm.value });
      // The data is gone; now remove the sign-in itself (Firebase allows this right after a recent login).
      const { fb } = await import('../firebase.js');
      const { auth } = await fb();
      await auth.currentUser?.delete().catch(async () => {
        const { logout } = await import('../components/auth.js');
        await logout().catch(() => {});
      });
      m.close();
      // Forget the account locally before leaving, so nothing re-requests the deleted profile.
      store.me = null;
      await navigate('/');
      await store.refresh();
      toast('Your account was deleted', 'success');
    } catch (ex) {
      const err = $('.form-error', form);
      err.textContent = ex.message; err.hidden = false;
      submit.disabled = false;
    }
  });
}

// Change @username: allowed once every 30 days. The old name is released straight away, so old links
// to the profile stop working (and someone else could take the old name).
export async function changeUsername() {
  let next = null;
  try { next = (await api.get('/api/me/settings')).account.usernameNextChange; } catch { /* checked again by the server */ }
  const waiting = next && next > Date.now();
  const fmt = (t) => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
  const form = el(html`<form class="form change-username">
    <label class="field"><span>Username</span><span class="un-input"><span class="un-at">@</span><input name="username" required minlength="3" maxlength="24"
      pattern="[A-Za-z0-9_.]{3,24}" autocomplete="off" autocapitalize="none" spellcheck="false" value="${store.me.username}" ${waiting ? 'disabled' : ''}></span></label>
    <p class="small muted">3-24 letters, numbers, "_" or ".". You can change it once every 30 days.
      Old links to your profile (vemy/@${store.me.username}) will stop working, and someone else may take your old username.</p>
    ${waiting ? html`<p class="form-note">You changed your username recently. You can change it again on ${fmt(next)}.</p>` : ''}
    <p class="form-error" role="alert" hidden></p>
    <div class="btn-row end"><button type="button" class="btn un-cancel">Cancel</button><button class="btn btn-primary" ${waiting ? 'disabled' : ''}>Save</button></div>
  </form>`);
  const m = modal(form, { title: 'Change username' });
  $('.un-cancel', form).addEventListener('click', () => m.close());
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('.btn-primary', form);
    const err = $('.form-error', form);
    err.hidden = true;
    btn.disabled = true;
    try {
      const r = await api.post('/api/me/username', { username: form.username.value.trim().replace(/^@/, '') });
      await store.refresh();
      m.close();
      if (!r.changed) return;
      toast(`Your username is now @${r.user.username}`, 'success');
      if (/^\/@/.test(location.pathname)) navigate(`/@${r.user.username}`, { replace: true }); else refresh();
    } catch (ex) {
      err.textContent = ex.message; err.hidden = false; btn.disabled = false;
    }
  });
}

export function editProfile(user) {
  const form = el(html`<form class="form edit-profile">
    <div class="ep-avatar">
      <span class="ep-preview">${avatar({ ...user }, 96)}</span>
      <label class="btn btn-sm">Change photo<input type="file" name="avatar" accept="image/png,image/jpeg,image/webp" class="sr-only"></label>
    </div>
    <div class="field ep-username"><span>Username</span><button type="button" class="ep-uname"><span>@${user.username}</span><small class="muted">Change</small></button></div>
    <label class="field"><span>Name</span><input name="displayName" maxlength="40" required value="${user.displayName}"></label>
    <label class="field"><span>Bio <small class="muted bio-count"></small></span><textarea name="bio" maxlength="160" rows="3">${user.bio}</textarea></label>
    <p class="form-error" role="alert" hidden></p>
    <div class="btn-row end"><button type="button" class="btn ep-cancel">Cancel</button><button class="btn btn-primary">Save</button></div>
    <div class="ep-account">
      <h3>Privacy and safety</h3>
      <button type="button" class="link-btn ep-blocks">Blocked accounts</button>
      <button type="button" class="link-btn btn-danger ep-delete">Delete account</button>
    </div>
  </form>`);
  hydrateAvatars(form);
  const m = modal(form, { title: 'Edit profile' });
  const count = () => { $('.bio-count', form).textContent = `${form.bio.value.length}/160`; };
  form.bio.addEventListener('input', count);
  count();
  form.avatar.addEventListener('change', () => {
    const f = form.avatar.files[0];
    if (!f) return;
    if (f.size > 5 * 1024 * 1024) { toast('Choose an image under 5 MB', 'error'); form.avatar.value = ''; return; }
    const img = el('<img class="avatar" alt="New avatar">');
    img.src = URL.createObjectURL(f);
    img.style.width = '96px'; img.style.height = '96px';
    $('.ep-preview', form).replaceChildren(img);
  });
  $('.ep-cancel', form).addEventListener('click', () => m.close());
  $('.ep-uname', form).addEventListener('click', () => { m.close(); changeUsername(); });
  $('.ep-blocks', form).addEventListener('click', () => { m.close(); blockedAccounts(); });
  $('.ep-delete', form).addEventListener('click', () => { m.close(); deleteAccount(user); });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = { displayName: form.displayName.value, bio: form.bio.value };
    const save = $('button.btn-primary', form);
    save.disabled = true; save.textContent = 'Saving…';
    try {
      const photo = form.avatar.files[0];
      // the photo is made small on this phone first (512 px, ~50 KB instead of several MB), so it uploads in a moment
      if (photo) {
        const small = await shrinkPhoto(photo, 512, 0.85).catch(() => null);
        const file = small ? new File([small], 'avatar.jpg', { type: 'image/jpeg' }) : photo;
        const { checkMedia, reportBlocked, BLOCKED_MESSAGE } = await import('../components/safety-check.js');
        if ((await checkMedia({ images: [file] })).blocked) { reportBlocked('avatar'); throw new Error(BLOCKED_MESSAGE.replace('This', 'This photo')); }
        body.avatarId = (await uploadToCloudinary('avatars', store.uid, file)).public_id;
      }
      await api.patch('/api/me', body);
      m.close();
      toast('Profile updated', 'success');
      // show it straight away; the rest of the app catches up in the background
      store.me = { ...store.me, displayName: body.displayName };
      refresh();
      store.refresh().catch(() => {});
    } catch (ex) {
      const err = $('.form-error', form);
      err.textContent = ex.message; err.hidden = false;
      save.disabled = false; save.textContent = 'Save';
    }
  });
}

export async function inboxView({ query }) {
  if (!store.me) {
    const { loginRequired } = await import('./upload.js');
    return loginRequired('Log in to see Hi5s, Says, mentions and new fans.');
  }
  const INVITES = ['room', 'watch', 'memory', 'cinvite', 'turn'];
  const filters = [['all', 'All activity'], ['invites', 'Invites'], ['like', 'Hi5s'], ['comment', 'Says'], ['mention', 'Mentions'], ['follow', 'Fans'], ['join', 'Circles'], ['watch', 'Watch Together']];
  const active = filters.some(([k]) => k === query.type) ? query.type : 'all';
  const { items } = await api.get('/api/notifications');
  const shown = items.filter((n) => n.type !== 'remix').filter((n) => active === 'all' || n.type === active || (active === 'comment' && n.type === 'reply') || (active === 'invites' && INVITES.includes(n.type)));
  // invitations not opened yet come first, so none is missed
  if (active === 'all') shown.sort((a, b) => (Number(!a.read && INVITES.includes(a.type)) - Number(!b.read && INVITES.includes(b.type))) * -1);
  const root = el(html`<div class="page inbox">
    <div class="sec-head"><h1>Inbox</h1><a class="btn" href="/messages">${icons.message} Messages${store.unreadMessages ? html` <b class="dm-badge">${store.unreadMessages}</b>` : ''}</a></div>
    <div class="chips">${filters.map(([k, label]) => html`<a class="chip" aria-selected="${k === active}" href="/inbox${k === 'all' ? '' : `?type=${k}`}">${label}</a>`)}</div>
    <ul class="notif-list"></ul>
  </div>`);
  const list = $('.notif-list', root);
  if (store.me?.isAdmin && store.adminPending) {
    $('.chips', root).before(el(html`<a class="adm-line" href="/admin?tab=review">${store.adminPending} post${store.adminPending === 1 ? '' : 's'} waiting for your review <span>Open ›</span></a>`));
  }
  const verb = { like: 'gave your video a Hi5.', comment: 'said:', reply: 'replied to what you said:', mention: 'mentioned you:', follow: 'is now your fan.',
    live: 'started a LIVE.', remix: 'made a Duet or Stitch with your video.', repost: 'spread your video.', join: 'joined your Circle.', memory: 'invited you to a shared memory.', room: 'invited you to Play Together. Tap to answer.', cinvite: 'invited you to join their Circle. Tap to join.', turn: "says it's your turn to play.",
    watch: 'wants to watch a video with you. Tap to join.', copyright: 'removed your video after a copyright notice. If you believe this is a mistake, tap to send a counter notice. Repeated copyright removals lead to account suspension.', voice: 'left a voice reply on your video.', tag: 'tagged you in a Circle video.', announce: 'announcement:',
    report_actioned: 'reviewed your report. Thank you: it broke our Community Guidelines and has been removed.',
    report_dismissed: 'reviewed your report. It does not break our Community Guidelines, so it stays up. Thank you for helping keep Vemy safe.',
    guidelines: 'removed your post because it breaks the Community Guidelines (nudity, sexual content, violence or similar). This is a strike: 3 strikes and the account is suspended.' };
  if (!shown.length) list.append(el('<li class="empty-state"><h2>No activity yet</h2><p class="muted">When people interact with you, you\'ll see it here.</p></li>'));
  for (const n of shown) {
    const href = n.type === 'announce' ? '/inbox'
      : n.type === 'copyright' && n.videoId ? `/copyright/counter?video=${n.videoId}`
      : ['guidelines', 'report_actioned', 'report_dismissed'].includes(n.type) ? '/info/community-guidelines'
      : n.type === 'watch' && n.watchId ? `/watch/${n.watchId}`
      : n.type === 'live' ? (n.streamLive ? `/live/${n.streamId}` : `/@${n.actor.username}`)
      : ['room', 'turn'].includes(n.type) && n.roomId ? `/play/${n.roomId}`
      : n.type === 'memory' && n.projectId ? `/memories/${n.projectId}`
      : n.type === 'join' && n.circleId ? `/circles/${n.circleId}`
      : n.type === 'cinvite' && n.joinPath ? n.joinPath
        : n.videoId ? `/@${n.videoOwner || store.me.username}/video/${n.videoId}` : `/@${n.actor.username}`;
    const li = el(html`<li class="notif ${n.read ? '' : 'unread'} ${INVITES.includes(n.type) ? 'n-invite' : ''}">
      <a href="/@${n.actor.username}" class="n-avatar">${avatar(n.actor, 44)}</a>
      <a class="n-main" href="${href}"><strong>${['copyright', 'guidelines', 'report_actioned', 'report_dismissed', 'announce'].includes(n.type) ? 'Vemy' : n.actor.displayName}</strong> ${verb[n.type]}
        ${n.commentBody ? html`<span class="n-quote">${n.commentBody}</span>` : ''}${n.announce ? html`<span class="n-quote n-announce">${n.announce}</span>` : ''}<small>${timeAgo(n.createdAt)}</small></a>
      ${n.coverUrl ? html`<a href="${href}" class="n-thumb"><img src="${n.coverUrl}" alt=""></a>` : ''}
    </li>`);
    hydrateAvatars(li);
    list.append(li);
  }
  if (items.some((n) => !n.read)) {
    api.post('/api/notifications/read').then(() => store.set({ unread: 0 })).catch(() => {});
  }
  return { el: root };
}
