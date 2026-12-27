import { api, store } from '../api.js';
import { watchQuery } from '../firebase.js';
import { html, el, $, $$, avatar, hydrateAvatars, timeAgo, toast, modal, debounce } from '../ui.js';
import { icons } from '../icons.js';
import { loginRequired } from './upload.js';

/**
 * Direct messages: conversation list on the left, the open conversation on the right (one at a time on phones).
 * Sending goes through the API; new messages, read receipts and unsends arrive live from Firestore.
 */
export async function messagesView({ params }) {
  if (!store.me) return loginRequired('Log in to send and read direct messages.');
  const current = params.username || null;
  const root = el(html`<div class="page page-wide dm ${current ? 'has-thread' : ''}">
    <div class="dm-wrap">
      <aside class="dm-list" aria-label="Conversations">
        <div class="dm-list-head"><h1>Messages</h1><a class="btn btn-sm dm-activity" href="/inbox">${icons.inbox} Activity${store.unread ? html` <b class="dm-badge">${store.unread}</b>` : ''}</a><button class="btn btn-sm btn-primary dm-new">${icons.plusSmall} New</button></div>
        <ul class="dm-convs"><li><div class="spinner" aria-label="Loading"></div></li></ul>
      </aside>
      <section class="dm-thread" aria-live="polite"></section>
    </div>
  </div>`);
  const convs = $('.dm-convs', root);
  const thread = $('.dm-thread', root);
  const cleanups = [];
  let destroyed = false;

  // ---- conversation list (reloaded whenever any of my conversations changes) ----
  async function loadList() {
    try {
      const data = await api.get('/api/messages');
      convs.replaceChildren();
      if (!data.items.length) {
        convs.append(el(html`<li class="empty small dm-empty">No conversations yet. Message a friend - a Buddy who is also your fan.</li>`));
        return;
      }
      for (const c of data.items) {
        const preview = c.last.video ? (c.last.mine ? 'You shared a video' : 'Shared a video') : `${c.last.mine ? 'You: ' : ''}${c.last.body}`;
        const open = c.user.username === current;
        const li = el(html`<li><a class="dm-conv ${open ? 'on' : ''} ${c.unread && !open ? 'unread' : ''}" href="/messages/${c.user.username}">
          ${avatar(c.user, 48)}<span class="dm-conv-main"><strong>${c.user.displayName}</strong><small class="dm-prev">${preview}</small></span>
          <span class="dm-conv-side"><small>${timeAgo(c.lastAt)}</small>${c.unread && !open ? html`<b class="dm-badge">${c.unread}</b>` : ''}</span></a></li>`);
        hydrateAvatars(li);
        convs.append(li);
      }
    } catch (ex) { convs.replaceChildren(el(html`<li class="empty small">${ex.message}</li>`)); }
  }
  const reloadList = debounce(loadList, 400);
  watchQuery((db, f) => f.query(f.collection(db, 'conversations'), f.where('participants', 'array-contains', store.uid), f.orderBy('lastMessageAt', 'desc'), f.limit(100)),
    () => reloadList()).then((stop) => (destroyed ? stop() : cleanups.push(stop)));

  $('.dm-new', root).addEventListener('click', async () => {
    const box = el('<div class="user-list"><div class="spinner" aria-label="Loading"></div></div>');
    const m = modal(box, { title: 'New message' });
    try {
      const { items } = await api.get('/api/messages-contacts');
      if (!items.length) { box.replaceChildren(el('<p class="empty small">You can message friends - Buddies who are also your fans. You have none yet.</p>')); return; }
      box.replaceChildren(...items.map((u) => {
        const row = el(html`<a class="user-row user-row-main" href="/messages/${u.username}">${avatar(u, 44)}<span><strong>${u.displayName}</strong><small>@${u.username}</small></span></a>`);
        hydrateAvatars(row);
        row.addEventListener('click', () => m.close());
        return row;
      }));
    } catch (ex) { box.replaceChildren(el(html`<p class="empty small">${ex.message}</p>`)); }
  });

  // ---- one conversation ----
  const videoCache = new Map();
  async function videoPreview(id) {
    if (!videoCache.has(id)) {
      videoCache.set(id, api.get(`/api/videos/${id}`).then(({ video: v }) => ({ id: v.id, coverUrl: v.coverUrl, caption: v.caption, author: { username: v.author.username } })).catch(() => ({ unavailable: true })));
    }
    return videoCache.get(id);
  }

  async function openThread(username) {
    thread.replaceChildren(el('<div class="spinner" aria-label="Loading"></div>'));
    let data;
    try { data = await api.get(`/api/messages/${encodeURIComponent(username)}`); } catch (ex) {
      thread.replaceChildren(el(html`<div class="empty-state"><h2>Can't open this conversation</h2><p class="muted">${ex.message}</p></div>`));
      return;
    }
    const other = data.user;
    const node = el(html`<div class="dm-thread-inner">
      <header class="dm-head"><a href="/messages" class="icon-btn dm-back" aria-label="Back to conversations">${icons.up}</a>
        <a href="/@${other.username}" class="dm-who">${avatar(other, 40)}<span><strong>${other.displayName}</strong><small>@${other.username}</small></span></a></header>
      <div class="dm-messages" tabindex="0" aria-label="Messages"></div>
      ${data.canMessage
    ? html`<form class="dm-compose"><input name="body" maxlength="1000" autocomplete="off" placeholder="Send a message..." aria-label="Message"><button class="icon-btn dm-send" aria-label="Send">${icons.send}</button></form>`
    : html`<p class="dm-cant muted small">${data.reason}</p>`}
    </div>`);
    hydrateAvatars(node);
    thread.replaceChildren(node);
    const box = $('.dm-messages', node);
    const nodes = new Map(); // message id -> element
    const atBottom = () => box.scrollHeight - box.scrollTop - box.clientHeight < 80;

    function render(m) {
      const mine = m.senderId ? m.senderId === store.uid : m.mine;
      const n = el(html`<div class="dm-msg ${mine ? 'mine' : ''}" data-id="${m.id}" data-at="${m.createdAt}">
        <div class="dm-bubble">${m.videoId || m.video ? html`<span class="dm-video-slot"></span>` : ''}${m.body ? html`<p>${m.body}</p>` : ''}</div>
        <small class="dm-time">${timeAgo(m.createdAt)}${mine ? html` <button class="link-btn dm-unsend" aria-label="Unsend message">Unsend</button>` : ''}</small>
      </div>`);
      $('.dm-unsend', n)?.addEventListener('click', async () => {
        try { await api.del(`/api/messages/${other.username}/${m.id}`); } catch (ex) { toast(ex.message, 'error'); }
      });
      const vid = m.videoId || m.video?.id;
      if (vid || m.video) {
        (m.video && !m.video.id ? Promise.resolve(m.video) : videoPreview(vid)).then((v) => {
          $('.dm-video-slot', n)?.replaceWith(el(v.unavailable
            ? html`<span class="dm-video unavailable">Video unavailable</span>`
            : html`<a class="dm-video" href="/@${v.author.username}/video/${v.id}">${v.coverUrl ? html`<img src="${v.coverUrl}" alt="">` : html`<span class="ph"></span>`}<span>@${v.author.username}${v.caption ? ` · ${v.caption}` : ''}</span></a>`));
        });
      }
      n.dataset.read = m.readAt ? '1' : '';
      return n;
    }
    function updateSeen() {
      $$('.dm-seen', box).forEach((x) => x.remove());
      const mine = $$('.dm-msg.mine', box);
      const last = mine[mine.length - 1];
      if (last?.dataset.read) last.append(el('<small class="dm-seen">Seen</small>'));
    }

    if (!data.items.length) box.append(el(html`<p class="muted small dm-start">This is the start of your conversation with ${other.displayName}.</p>`));
    for (const m of data.items) { const n = render({ ...m, senderId: m.mine ? store.uid : other.id, videoId: m.video?.id }); nodes.set(m.id, n); box.append(n); }
    updateSeen();
    box.scrollTop = box.scrollHeight;
    reloadList();

    // Live: new messages, read receipts and unsends.
    const markRead = debounce(() => api.post(`/api/messages/${other.username}/read`).catch(() => {}), 300);
    const stop = await watchQuery((db, f) => f.query(f.collection(db, 'conversations', data.conversationId, 'messages'), f.orderBy('createdAt', 'asc'), f.limitToLast(100)),
      (_docs, changes) => {
        const stick = atBottom();
        for (const ch of changes) {
          const m = { id: ch.doc.id, ...ch.doc.data() };
          if (ch.type === 'removed') { nodes.get(m.id)?.remove(); nodes.delete(m.id); continue; }
          if (ch.type === 'modified' && nodes.has(m.id)) { nodes.get(m.id).dataset.read = m.readAt ? '1' : ''; continue; }
          if (nodes.has(m.id)) { const k = nodes.get(m.id); k.dataset.read = m.readAt ? '1' : ''; if (!ch.doc.metadata?.hasPendingWrites) k.classList.remove('sending'); continue; }
          $('.dm-start', box)?.remove();
          const n = render(m);
          nodes.set(m.id, n);
          // Keep time order (the first snapshot can include messages already shown).
          const after = $$('.dm-msg', box).find((x) => Number(x.dataset.at) > m.createdAt);
          box.insertBefore(n, after || null);
          if (m.senderId !== store.uid && !m.readAt) markRead();
        }
        updateSeen();
        if (stick) box.scrollTop = box.scrollHeight;
      });
    if (destroyed) stop(); else cleanups.push(stop);

    const form = $('.dm-compose', node);
    form?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const body = form.body.value.trim();
      if (!body) return;
      form.body.value = '';
      // shown at once; the live list later brings the same message (same id), which just confirms it
      const id = newMessageId();
      const n = render({ id, senderId: store.uid, body, createdAt: Date.now(), readAt: null });
      n.classList.add('sending');
      $('.dm-start', box)?.remove();
      nodes.set(id, n);
      box.append(n);
      box.scrollTop = box.scrollHeight;
      try {
        await api.post(`/api/messages/${other.username}`, { body, clientId: id });
        n.classList.remove('sending');
      } catch (ex) {
        n.remove(); nodes.delete(id);
        toast(ex.message, 'error');
        if (!form.body.value) form.body.value = body;
      }
    });
    form?.body.focus();
  }

  await loadList();
  if (current) await openThread(current);
  else thread.replaceChildren(el(html`<div class="empty-state dm-placeholder">${icons.message}<h2>Your messages</h2><p class="muted">Send private messages and videos to your friends.</p></div>`));
  return { el: root, destroy() { destroyed = true; cleanups.forEach((fn) => fn()); } };
}

/** A new message's id, made here so the message can be shown before it is saved (Firestore-style, 20 characters). */
function newMessageId() {
  const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const r = crypto.getRandomValues(new Uint8Array(20));
  return Array.from(r, (x) => abc[x % abc.length]).join('');
}

/** "Send to friend" picker used by the share sheet. */
export async function sendVideoToFriend(video) {
  const box = el('<div class="user-list"><div class="spinner" aria-label="Loading"></div></div>');
  const m = modal(box, { title: 'Send to' });
  try {
    const { items } = await api.get('/api/messages-contacts');
    if (!items.length) { box.replaceChildren(el('<p class="empty small">You can send videos to friends - Buddies who are also your fans.</p>')); return; }
    box.replaceChildren(...items.map((u) => {
      const row = el(html`<div class="user-row"><span class="user-row-main">${avatar(u, 44)}<span><strong>${u.displayName}</strong><small>@${u.username}</small></span></span>
        <button class="btn btn-sm btn-primary">Send</button></div>`);
      hydrateAvatars(row);
      $('button', row).addEventListener('click', async (e) => {
        const b = e.currentTarget;
        b.disabled = true;
        try {
          await api.post(`/api/messages/${u.username}`, { videoId: video.id });
          b.textContent = 'Sent';
          api.post(`/api/videos/${video.id}/share`, { channel: 'other' }).catch(() => {});
        } catch (ex) { toast(ex.message, 'error'); b.disabled = false; }
      });
      return row;
    }));
  } catch (ex) { m.close(); toast(ex.message, 'error'); }
}
