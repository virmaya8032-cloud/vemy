// Circles: optional private spaces (Family, Close Friends, Projects). Membership is enforced by the
// Firestore rules - a Circle's posts, their media, comments and reactions are readable only by
// current members. Invitation links carry a random code that lets someone join; they never contain
// any access to videos themselves.
import { api, store } from '../api.js';
import { swr } from '../swr.js';
import { html, el, $, avatar, hydrateAvatars, toast, modal, copyText, timeAgo } from '../ui.js';
import { icons } from '../icons.js';
import { navigate, refresh } from '../router.js';
import { videoGrid } from '../components/grid.js';
import { loginRequired } from './upload.js';
import { renderCircleMemories } from './memories.js';
import { draftsSection } from '../components/post-drafts.js';

const KIND_LABEL = { family: 'Family', friends: 'Close Friends', project: 'Project', other: 'Other' };
const KIND_ICON = { family: '🏠', friends: '💬', project: '📁', other: '⭕' };

function circleForm(c = {}) {
  return el(html`<form class="form circle-form">
    <label class="field"><span>Name</span><input name="name" maxlength="40" required value="${c.name || ''}" placeholder="e.g. Family"></label>
    <label class="field"><span>Type</span><select name="kind">${Object.entries(KIND_LABEL).map(([k, l]) => html`<option value="${k}" ${c.kind === k ? 'selected' : ''}>${l}</option>`)}</select></label>
    <label class="field"><span>Description <small class="muted">optional</small></span><textarea name="description" maxlength="200" rows="2">${c.description || ''}</textarea></label>
    <p class="form-error" role="alert" hidden></p>
    <div class="btn-row end"><button type="button" class="btn cf-cancel">Cancel</button><button class="btn btn-primary">${c.id ? 'Save' : 'Create Circle'}</button></div>
  </form>`);
}

export async function circlesView() {
  if (!store.me) return loginRequired('Circles are private spaces for family, close friends and projects.');
  const root = el(html`<div class="page circles-page">
    <header class="page-head"><h1>Circles</h1><span class="btn-row"><button class="btn btn-primary c-new">${icons.plus} New Circle</button></span></header>
    <p class="muted">Private spaces for family, close friends and project groups. Posts shared to a Circle are visible only to its current members, newest first, with no outside recommendations.</p>
    <div class="circle-list"><div class="spinner" aria-label="Loading"></div></div>
  </div>`);
  const list = $('.circle-list', root);
  async function load() {
    try {
      const { hit, fresh, changed } = swr('/api/circles');
      // last copy now, the latest in the background; only the very first visit waits
      if (hit) { show(hit.items); fresh.then((d) => { if (changed(d)) show(d.items); }).catch(() => {}); return; }
      show((await fresh).items);
    } catch (ex) { list.replaceChildren(el(html`<p class="form-error">${ex.message}</p>`)); }
  }
  function show(items) {
    {
      if (!items.length) {
        list.replaceChildren(el(html`<div class="empty-state"><div class="empty-big">${icons.circles}</div><h2>No Circles yet</h2><p class="muted">Create one for your family, close friends or a project, then invite people with a link or QR code.</p></div>`));
        return;
      }
      list.replaceChildren(...items.map((c) => el(html`<a class="circle-card" href="/circles/${c.id}">
        <span class="cc-kind" aria-hidden="true">${KIND_ICON[c.kind] || '⭕'}</span>
        <span class="cc-main"><strong>${c.name}</strong><small class="muted">${KIND_LABEL[c.kind] || 'Circle'} · ${c.members} member${c.members === 1 ? '' : 's'}${c.myRole !== 'member' ? ` · you are ${c.myRole}` : ''}</small></span>
        <span class="cc-go" aria-hidden="true">›</span></a>`)));
    }
  }
  $('.c-new', root).addEventListener('click', () => {
    const form = circleForm();
    const m = modal(form, { title: 'New Circle' });
    $('.cf-cancel', form).addEventListener('click', () => m.close());
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = $('.btn-primary', form);
      btn.disabled = true;
      try {
        const { circle } = await api.post('/api/circles', { name: form.name.value, kind: form.kind.value, description: form.description.value });
        m.close();
        toast(`Circle "${circle.name}" created`, 'success');
        navigate(`/circles/${circle.id}`);
      } catch (ex) { const err = $('.form-error', form); err.textContent = ex.message; err.hidden = false; btn.disabled = false; }
    });
  });
  await load();
  return { el: root };
}

function qrImage(url) {
  return import('/vendor/qrcode.js').then(({ default: qrcode }) => {
    const q = qrcode(0, 'M');
    q.addData(url);
    q.make();
    return q.createDataURL(6, 3);
  });
}

function showInvite(path, circleName) {
  const url = `${location.origin}${path}`;
  const box = el(html`<div class="invite-box">
    <p>Anyone with this link or QR code can ask to join <strong>${circleName}</strong> until it expires, is used up or you cancel it. It does not open any video by itself.</p>
    <div class="invite-qr"><div class="spinner" aria-label="Making QR code"></div></div>
    <label class="field"><span>Invitation link</span><input readonly class="inv-url" value="${url}"></label>
    <div class="btn-row"><button type="button" class="btn btn-primary inv-copy">Copy link</button>${navigator.share ? html`<button type="button" class="btn inv-share">Share…</button>` : ''}</div>
  </div>`);
  modal(box, { title: 'Invite to Circle' });
  qrImage(url).then((src) => $('.invite-qr', box).replaceChildren(el(html`<img src="${src}" alt="QR code for the invitation link" width="220" height="220">`)))
    .catch(() => $('.invite-qr', box).replaceChildren(el('<p class="muted small">QR code unavailable - use the link.</p>')));
  $('.inv-copy', box).addEventListener('click', async () => { if (await copyText(url)) toast('Link copied', 'success'); });
  $('.inv-share', box)?.addEventListener('click', () => navigator.share({ title: `Join ${circleName} on Vemy`, url }).catch(() => {}));
}

export async function circleView({ params }) {
  if (!store.me) return loginRequired('Log in to see this Circle.');
  let data;
  const circleUrl = `/api/circles/${encodeURIComponent(params.id)}`;
  const feedUrl = `/api/circles/${encodeURIComponent(params.id)}/feed?count=30`;
  const feedReq = swr(feedUrl); // starts together with the Circle itself
  const req = swr(circleUrl);
  // shown from the last copy: refresh the page once if the Circle changed meanwhile
  if (req.hit) req.fresh.then((d) => { if (req.changed(d) && location.pathname === `/circles/${params.id}`) refresh(); }).catch(() => {});
  try { data = req.hit || await req.fresh; } catch (ex) {
    return { el: el(html`<div class="page narrow"><div class="empty-state"><h2>Circle not available</h2><p class="muted">${ex.message}</p><a class="btn" href="/circles">Back to Circles</a></div></div>`) };
  }
  const { circle, members, invites, canManage, isOwner } = data;
  const root = el(html`<div class="page circle-page">
    <header class="page-head">
      <div><p class="muted small"><a href="/circles">Circles</a> ›</p><h1>${KIND_ICON[circle.kind] || ''} ${circle.name}</h1>
        <p class="muted">${KIND_LABEL[circle.kind]} · ${circle.members} member${circle.members === 1 ? '' : 's'} · you are ${circle.myRole}</p>
        ${circle.description ? html`<p>${circle.description}</p>` : ''}</div>
      <div class="btn-row">
        <a class="btn btn-primary" href="/create?circle=${circle.id}">${icons.plus} Post to Circle</a>
        ${canManage ? html`<button class="btn c-invite">Invite</button><button class="btn c-edit">Edit</button>` : ''}
        ${isOwner ? html`<button class="btn btn-danger c-delete">Delete</button>` : ''}
      </div>
    </header>
    <div class="tabs" role="tablist">
      <button role="tab" aria-selected="true" data-tab="feed">Posts</button>
      <button role="tab" aria-selected="false" data-tab="shared">Shared</button>
      <button role="tab" aria-selected="false" data-tab="memories">Memories</button>
      <button role="tab" aria-selected="false" data-tab="members">Members</button>
      ${canManage ? html`<button role="tab" aria-selected="false" data-tab="invites">Invitations</button>` : ''}
      <button role="tab" aria-selected="false" data-tab="settings">Settings</button>
    </div>
    <div class="circle-body"></div>
  </div>`);
  const body = $('.circle-body', root);

  let firstFeed = feedReq;
  async function renderFeed() {
    const r = firstFeed || swr(feedUrl);
    firstFeed = null;
    if (r.hit) showFeed(r.hit.items); else body.replaceChildren(el('<div class="spinner" aria-label="Loading"></div>'));
    const d = await r.fresh;
    if ((!r.hit || r.changed(d)) && $('[data-tab=feed][aria-selected=true]', root)) showFeed(d.items);
  }
  function showFeed(items) {
    if (!items.length) { body.replaceChildren(el(html`<div class="empty-state"><h2>No posts yet</h2><p class="muted">Posts shared to this Circle appear here, newest first.</p></div>`)); return; }
    body.replaceChildren(videoGrid(items, { metric: 'views' }));
  }
  function renderMembers() {
    const ul = el('<ul class="member-list"></ul>');
    for (const m of members) {
      const li = el(html`<li class="member-row">
        <a class="user-row-main" href="/@${m.username}">${avatar(m, 40)}<span><strong>${m.displayName}${m.isMe ? ' (you)' : ''}</strong><small class="muted">@${m.username} · ${m.role} · joined ${timeAgo(m.joinedAt)}</small></span></a>
        <span class="btn-row">
          ${isOwner && !m.isMe && m.role !== 'owner' ? html`<button class="btn btn-sm m-role">${m.role === 'admin' ? 'Make member' : 'Make admin'}</button>` : ''}
          ${!m.isMe && m.role !== 'owner' && (isOwner || (canManage && m.role === 'member')) ? html`<button class="btn btn-sm btn-danger m-remove">Remove</button>` : ''}
        </span></li>`);
      hydrateAvatars(li);
      $('.m-role', li)?.addEventListener('click', async () => {
        try { await api.patch(`/api/circles/${circle.id}/members/${m.id}`, { role: m.role === 'admin' ? 'member' : 'admin' }); toast('Role updated', 'success'); refresh(); } catch (ex) { toast(ex.message, 'error'); }
      });
      $('.m-remove', li)?.addEventListener('click', async (e) => {
        const b = e.currentTarget;
        if (b.dataset.armed !== '1') { b.dataset.armed = '1'; b.textContent = 'Confirm remove'; return; }
        try { await api.del(`/api/circles/${circle.id}/members/${m.id}`); toast(`${m.displayName} was removed and can't rejoin with old links`, 'success'); refresh(); } catch (ex) { toast(ex.message, 'error'); }
      });
      ul.append(li);
    }
    body.replaceChildren(ul);
  }
  function renderInvites() {
    const form = el(html`<form class="form invite-form">
      <div class="field-row">
        <label class="field"><span>Expires after</span><select name="days"><option value="1">1 day</option><option value="7" selected>7 days</option><option value="30">30 days</option></select></label>
        <label class="field"><span>Can be used</span><select name="maxUses"><option value="1">once</option><option value="5">5 times</option><option value="10" selected>10 times</option><option value="50">50 times</option></select></label>
      </div>
      <button class="btn btn-primary">Create invitation link</button>
      <p class="muted small">Vemy never reads your phone contacts. Send the link or QR code yourself.</p>
    </form>`);
    // invite friends directly: they see it in Notifications and join with one tap
    const direct = el(html`<form class="form invite-direct"><h3>Invite friends</h3><div class="id-list"><div class="spinner" aria-label="Loading"></div></div>
      <button class="btn btn-primary id-send" disabled>Send invitations</button></form>`);
    (async () => {
      const inCircle = new Set(members.map((m) => m.id));
      let friends = [];
      try { friends = (await api.get('/api/messages-contacts')).items.filter((u) => !inCircle.has(u.id)); } catch { friends = []; }
      $('.id-list', direct).replaceChildren(...(friends.length ? friends.map((u) => el(html`<label class="check"><input type="checkbox" name="u" value="${u.id}"> ${u.displayName} <small class="muted">@${u.username}</small></label>`))
        : [el('<p class="muted small">No friends to invite (friends = Buddies who are also your fans). Use a link instead.</p>')]));
      direct.addEventListener('change', () => { $('.id-send', direct).disabled = !$$('input[name=u]:checked', direct).length; });
    })();
    direct.addEventListener('submit', async (e) => {
      e.preventDefault();
      const people = $$('input[name=u]:checked', direct).map((x) => x.value);
      const btn = $('.id-send', direct); btn.disabled = true;
      try { const r = await api.post(`/api/circles/${circle.id}/invite-people`, { people }); toast(`Invitation sent to ${r.sent} ${r.sent === 1 ? 'person' : 'people'} (in their Notifications)`, 'success'); refresh(); } catch (ex) { toast(ex.message, 'error'); btn.disabled = false; }
    });
    const list = el('<ul class="invite-list"></ul>');
    for (const iv of invites) {
      const state = iv.revoked ? 'Cancelled' : !iv.active ? (iv.uses >= iv.maxUses ? 'Used up' : 'Expired') : 'Active';
      const li = el(html`<li class="invite-row"><span><strong>${state}</strong> <small class="muted">· used ${iv.uses}/${iv.maxUses} · expires ${new Date(iv.expiresAt).toLocaleDateString()}</small></span>
        <span class="btn-row">${iv.active ? html`<button class="btn btn-sm iv-show">Show</button><button class="btn btn-sm btn-danger iv-cancel">Cancel</button>` : ''}</span></li>`);
      $('.iv-show', li)?.addEventListener('click', () => showInvite(iv.path, circle.name));
      $('.iv-cancel', li)?.addEventListener('click', async () => {
        try { await api.del(`/api/circles/${circle.id}/invites/${iv.id}`); toast('Invitation cancelled', 'success'); refresh(); } catch (ex) { toast(ex.message, 'error'); }
      });
      list.append(li);
    }
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const { invite } = await api.post(`/api/circles/${circle.id}/invites`, { days: Number(form.days.value), maxUses: Number(form.maxUses.value) });
        showInvite(invite.path, circle.name);
        invites.unshift({ ...invite, uses: 0, revoked: false, active: true, expiresAt: Date.now() + invite.days * 86400000 });
        renderInvites();
      } catch (ex) { toast(ex.message, 'error'); }
    });
    body.replaceChildren(...(canManage ? [direct] : []), form, list);
  }
  function renderSettings() {
    const box = el('<div class="circle-settings"></div>');
    if (canManage) {
      const form = circleForm(circle);
      $('.cf-cancel', form).remove();
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        try { await api.patch(`/api/circles/${circle.id}`, { name: form.name.value, kind: form.kind.value, description: form.description.value }); toast('Circle updated', 'success'); refresh(); } catch (ex) { toast(ex.message, 'error'); }
      });
      box.append(form);
    }
    const danger = el(html`<div class="danger-zone"><h2>${isOwner ? 'Delete Circle' : 'Leave Circle'}</h2>
      <p class="muted small">${isOwner ? 'Removes the Circle, its members and invitations. Posts shared to it stay in your account but nobody else can see them.' : 'You will lose access to this Circle’s posts. You can rejoin only with a new invitation.'}</p>
      <button class="btn btn-danger dz-go">${isOwner ? 'Delete Circle' : 'Leave Circle'}</button></div>`);
    $('.dz-go', danger).addEventListener('click', async (e) => {
      const b = e.currentTarget;
      if (b.dataset.armed !== '1') { b.dataset.armed = '1'; b.textContent = 'Tap again to confirm'; return; }
      try {
        if (isOwner) await api.del(`/api/circles/${circle.id}`); else await api.post(`/api/circles/${circle.id}/leave`);
        toast(isOwner ? 'Circle deleted' : 'You left the Circle', 'success');
        navigate('/circles');
      } catch (ex) { toast(ex.message, 'error'); }
    });
    box.append(danger);
    body.replaceChildren(box);
  }
  // videos members sent here from the For You feed ("Circle" button on a video), with their note
  async function renderShared() {
    const r = swr(`/api/circles/${encodeURIComponent(circle.id)}/shares`);
    const show = (items) => {
      if (!items.length) { body.replaceChildren(el(html`<div class="empty-state"><h2>Nothing shared yet</h2><p class="muted">Tap <strong>Circle</strong> on any Public video to send it here with a note.</p></div>`)); return; }
      const list = el('<ul class="shared-list"></ul>');
      for (const it of items) {
        const li = el(html`<li class="shared-item">
          <a class="sh-video" href="/@${it.video.author.username}/video/${it.video.id}">${it.video.coverUrl ? html`<img src="${it.video.coverUrl}" alt="" loading="lazy">` : ''}</a>
          <div class="sh-main"><p class="sh-by">${avatar(it.by, 28)}<strong>${it.by.displayName}</strong> <small class="muted">${timeAgo(it.createdAt)}</small></p>
            ${it.note ? html`<p class="sh-note">${it.note}</p>` : ''}
            <p class="small muted">@${it.video.author.username} · ${it.video.caption.slice(0, 80)}</p>
            ${it.canRemove ? html`<button type="button" class="link-btn small sh-remove">Remove</button>` : ''}</div></li>`);
        $('.sh-remove', li)?.addEventListener('click', async () => {
          try { await api.del(`/api/circles/${encodeURIComponent(circle.id)}/shares/${encodeURIComponent(it.id)}`); li.remove(); toast('Removed'); } catch (ex) { toast(ex.message, 'error'); }
        });
        list.append(li);
      }
      hydrateAvatars(list);
      body.replaceChildren(list);
    };
    if (r.hit) show(r.hit.items); else body.replaceChildren(el('<div class="spinner" aria-label="Loading"></div>'));
    const d = await r.fresh;
    if ((!r.hit || r.changed(d)) && $('[data-tab=shared][aria-selected=true]', root)) show(d.items);
  }
  const renderers = { feed: renderFeed, shared: renderShared, memories: () => renderCircleMemories(circle, body), members: renderMembers, invites: renderInvites, settings: renderSettings };
  for (const tab of root.querySelectorAll('[role=tab]')) {
    tab.addEventListener('click', async () => {
      for (const t of root.querySelectorAll('[role=tab]')) t.setAttribute('aria-selected', String(t === tab));
      try { await renderers[tab.dataset.tab](); } catch (ex) { body.replaceChildren(el(html`<p class="form-error">${ex.message}</p>`)); }
    });
  }
  $('.c-invite', root)?.addEventListener('click', () => root.querySelector('[data-tab=invites]').click());
  $('.c-edit', root)?.addEventListener('click', () => {
    const form = circleForm(circle);
    const m = modal(form, { title: 'Edit Circle' });
    $('.cf-cancel', form).addEventListener('click', () => m.close());
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      try { await api.patch(`/api/circles/${circle.id}`, { name: form.name.value, kind: form.kind.value, description: form.description.value }); m.close(); toast('Circle updated', 'success'); refresh(); }
      catch (ex) { const er = $('.form-error', form); er.textContent = ex.message; er.hidden = false; }
    });
  });
  $('.c-delete', root)?.addEventListener('click', async (e) => {
    const b = e.currentTarget;
    if (b.dataset.armed !== '1') { b.dataset.armed = '1'; b.textContent = 'Tap again to delete'; return; }
    try { await api.del(`/api/circles/${circle.id}`); toast('Circle deleted', 'success'); navigate('/circles'); } catch (ex) { toast(ex.message, 'error'); }
  });
  try { await renderFeed(); } catch (ex) { body.replaceChildren(el(html`<p class="form-error">${ex.message}</p>`)); }
  return { el: root };
}

export async function joinView({ params }) {
  const next = `/join/${params.cid}/${params.iid}`;
  if (!store.me) return loginRequired('Log in or sign up to join this Circle.');
  const root = el('<div class="page narrow join-page"><div class="spinner" aria-label="Loading"></div></div>');
  try {
    const info = await api.get(`/api/invites/${encodeURIComponent(params.cid)}/${encodeURIComponent(params.iid)}`);
    if (info.member) { navigate(`/circles/${params.cid}`, { replace: true }); return { el: root }; }
    const ok = info.state === 'ok';
    const card = el(html`<div class="empty-state join-card">
      <div class="empty-big">${icons.circles}</div>
      <h1>${ok ? `Join "${info.circleName}"?` : 'This invitation can’t be used'}</h1>
      <p class="muted">${ok ? 'Members see the posts shared to this Circle. You can leave at any time.' : `It has ${info.state === 'used up' ? 'been used up' : info.state === 'expired' ? 'expired' : 'been cancelled'}. Ask for a new link.`}</p>
      <p class="form-error" role="alert" hidden></p>
      ${ok ? html`<div class="btn-row"><a class="btn" href="/">Not now</a><button class="btn btn-primary j-go">Join Circle</button></div>` : html`<a class="btn" href="/">Home</a>`}
    </div>`);
    $('.j-go', card)?.addEventListener('click', async (e) => {
      e.currentTarget.disabled = true;
      try {
        const r = await api.post(`/api/invites/${encodeURIComponent(params.cid)}/${encodeURIComponent(params.iid)}/accept`);
        toast(`Welcome to ${info.circleName}!`, 'success');
        navigate(`/circles/${r.circleId}`);
      } catch (ex) { const err = $('.form-error', card); err.textContent = ex.message; err.hidden = false; e.target.disabled = false; }
    });
    root.replaceChildren(card);
  } catch (ex) {
    root.replaceChildren(el(html`<div class="empty-state"><h1>Invitation not valid</h1><p class="muted">${ex.message}</p><a class="btn" href="/">Home</a></div>`));
  }
  void next;
  return { el: root };
}

/** Create: choose how to make a post. */
export async function createView({ query = {} } = {}) {
  if (!store.me) return loginRequired('Create videos and spread them to everyone, your fans or a Circle.');
  const q = query.circle ? `?audience=circle&circle=${encodeURIComponent(query.circle)}` : '';
  const root = el(html`<div class="page narrow create-page">
    <h1>Create</h1>
    <div class="create-options">
      <a class="create-opt" href="/upload${q}"><span class="co-ic">${icons.upload}</span><span><strong>Upload or record a video</strong><small class="muted">Use your camera (front/back), or pick a video file. Edit with filters, text and sound.</small></span></a>
      <a class="create-opt" href="/upload${q ? `${q}&mode=photos` : '?mode=photos'}"><span class="co-ic">${icons.photos}</span><span><strong>Photo post</strong><small class="muted">Post 1–10 photos that people swipe through in the feed.</small></span></a>
      <a class="create-opt" href="/create/photos${q}"><span class="co-ic">${icons.photos}</span><span><strong>Photos to Video</strong><small class="muted">Turn 1–20 photos into a real video file on your device, with text, music and gentle motion.</small></span></a>
      <p class="create-sep">Try something new</p>
      <a class="create-opt co-new" href="/create/masks${q}"><span class="co-ic">${icons.smile}</span><span><strong>Masks</strong><small class="muted">Selfie video with a mask that follows your face. 100 masks.</small></span></a>
      <a class="create-opt co-new" href="/create/voice${q}"><span class="co-ic">${icons.mic}</span><span><strong>Voice only</strong><small class="muted">Talk without showing your face. Change your voice.</small></span></a>
      <a class="create-opt co-new" href="/create/hum${q}"><span class="co-ic">${icons.music}</span><span><strong>Hum to Beat</strong><small class="muted">Hum a little - it becomes your own song.</small></span></a>
    </div>
  </div>`);
  // unfinished videos kept on this phone: shown first, so they are easy to find again
  const drafts = draftsSection(store.uid, { onOpen: (id) => navigate(`/upload?draft=${encodeURIComponent(id)}`) });
  $('h1', root).after(drafts);
  return { el: root, destroy() { drafts.dispose(); } };
}
