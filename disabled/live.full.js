import { api, store } from '../api.js';
import { watchDoc, watchQuery, uploadSegment, idToken } from '../firebase.js';
import { html, el, $, avatar, hydrateAvatars, fmtCount, timeAgo, toast } from '../ui.js';
import { icons } from '../icons.js';
import { ensureLogin } from '../components/auth.js';
import { navigate } from '../router.js';

const SEGMENT_MS = 2000;

/** Pick the first recording format this browser supports (Chrome/Firefox: WebM, Safari: MP4). */
export function pickRecorderType(prefs = ['video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus', 'video/webm', 'video/mp4;codecs=avc1,mp4a', 'video/mp4']) {
  if (typeof MediaRecorder === 'undefined') return null;
  return prefs.find((t) => MediaRecorder.isTypeSupported(t)) || null;
}

// ---------- list ----------
export async function liveListView() {
  const { items, myLiveId } = await api.get('/api/live');
  const root = el(html`<div class="page page-wide live-list">
    <div class="sec-head"><h1>LIVE</h1>
      ${myLiveId ? html`<a class="btn btn-primary" href="/live/${myLiveId}">Back to your LIVE</a>` : html`<a class="btn btn-primary go-live" href="/live/new">${icons.live} Go LIVE</a>`}</div>
    <p class="muted">Watch creators broadcasting right now, and chat with them.</p>
    <div class="grid live-grid"></div>
  </div>`);
  const grid = $('.live-grid', root);
  if (!items.length) {
    grid.replaceWith(el('<div class="empty-state"><h2>No one is LIVE right now</h2><p class="muted">When creators go LIVE, they show up here. Followers get a notification.</p></div>'));
  }
  for (const s of items) {
    const card = el(html`<a class="live-card" href="/live/${s.id}">
      <div class="live-card-media">${avatar(s.host, 96)}<span class="live-badge">LIVE</span><span class="live-viewers">${icons.eye}${fmtCount(s.viewers)}</span></div>
      <div class="live-card-meta"><strong>${s.title || `${s.host.displayName} is LIVE`}</strong><small>@${s.host.username} · started ${timeAgo(s.startedAt)}</small></div>
    </a>`);
    hydrateAvatars(card);
    grid.append(card);
  }
  return { el: root };
}

// ---------- one stream (watch or host) ----------
export async function liveView({ params }) {
  if (params.id === 'new') return hostSetup();
  const data = await api.get(`/api/live/${encodeURIComponent(params.id)}`);
  return data.stream.isHost && data.stream.status === 'live' ? hostRoom(data.stream, data.chat, null) : watchRoom(data);
}

function roomShell(stream, { host }) {
  const root = el(html`<div class="live-room ${host ? 'is-host' : ''}">
    <div class="live-stage">
      <video class="live-video" playsinline autoplay muted></video>
      <div class="live-top">
        <a class="live-host" href="/@${stream.host.username}">${avatar(stream.host, 36)}<span><strong>${stream.host.displayName}</strong><small>${stream.title || '@' + stream.host.username}</small></span></a>
        <span class="live-badge">LIVE</span><span class="live-viewers"><span class="lv-n">${fmtCount(stream.viewers)}</span> watching</span>
      </div>
      <div class="live-hearts" aria-hidden="true"></div>
      <div class="live-msg" hidden></div>
      <div class="live-ctrl"></div>
    </div>
    <aside class="live-side">
      <h2>LIVE chat</h2>
      <ul class="live-chat" aria-live="polite"></ul>
      <form class="live-compose"><input name="body" maxlength="200" autocomplete="off" placeholder="Say something nice..." aria-label="Chat message">
        <button class="icon-btn" aria-label="Send">${icons.send}</button>
        <button type="button" class="icon-btn live-heart" aria-label="Send a heart">${icons.heart}</button></form>
    </aside>
  </div>`);
  hydrateAvatars(root);
  return root;
}

function wireChat(root, stream, initialChat, { canModerate }) {
  const list = $('.live-chat', root);
  const add = (m) => {
    if ($(`[data-id="${m.id}"]`, list)) return;
    const li = el(html`<li data-id="${m.id}">${avatar(m.user, 24)}<span><strong>${m.user.username}</strong> ${m.body}</span>
      ${canModerate || m.user.id === store.me?.id ? html`<button class="link-btn lc-del" aria-label="Delete message">${icons.close}</button>` : ''}</li>`);
    hydrateAvatars(li);
    $('.lc-del', li)?.addEventListener('click', () => api.del(`/api/live/${stream.id}/chat/${m.id}`).catch((ex) => toast(ex.message, 'error')));
    const stick = list.scrollHeight - list.scrollTop - list.clientHeight < 60;
    list.append(li);
    while (list.children.length > 200) list.firstElementChild.remove();
    if (stick) list.scrollTop = list.scrollHeight;
  };
  initialChat.forEach(add);
  list.scrollTop = list.scrollHeight;
  const form = $('.live-compose', root);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!(await ensureLogin())) return;
    const body = form.body.value.trim();
    if (!body) return;
    form.body.value = '';
    try { add((await api.post(`/api/live/${stream.id}/chat`, { body })).message); } catch (ex) { toast(ex.message, 'error'); form.body.value = body; }
  });
  const hearts = $('.live-hearts', root);
  const burst = (n = 1) => {
    for (let i = 0; i < Math.min(n, 6); i++) {
      const h = el(html`<span class="lh">${icons.heart}</span>`);
      h.style.setProperty('--x', `${Math.round(Math.random() * 60 - 30)}px`);
      h.style.animationDelay = `${i * 120}ms`;
      hearts.append(h);
      setTimeout(() => h.remove(), 2400 + i * 120);
    }
  };
  let pending = 0;
  let flushTimer = null;
  $('.live-heart', root).addEventListener('click', () => {
    burst(1);
    pending++;
    clearTimeout(flushTimer);
    flushTimer = setTimeout(() => { const n = pending; pending = 0; api.post(`/api/live/${stream.id}/like`, { count: n }).catch(() => {}); }, 600);
  });
  // Chat arrives live from Firestore; the stream document carries hearts, viewers and the end.
  const subs = [];
  let gone = false;
  watchQuery((db, f) => f.query(f.collection(db, 'liveStreams', String(stream.id), 'chat'), f.orderBy('createdAt', 'asc'), f.limitToLast(100)), (_d, changes) => {
    for (const ch of changes) {
      if (ch.type === 'removed') $(`[data-id="${ch.doc.id}"]`, list)?.remove();
      else if (ch.type === 'added') add({ id: ch.doc.id, ...ch.doc.data() });
    }
  }).then((stop) => (gone ? stop() : subs.push(stop)));
  let likes = stream.likes || 0;
  const handlers = [];
  watchDoc(`liveStreams/${stream.id}`, (d) => {
    if (!d) return;
    if ((d.likes || 0) > likes) burst(d.likes - likes);
    likes = d.likes || 0;
    $('.lv-n', root).textContent = fmtCount(d.viewers || 0);
    handlers.forEach((fn) => fn(d));
  }).then((stop) => (gone ? stop() : subs.push(stop)));
  return {
    onStream: (fn) => handlers.push(fn),
    close() { gone = true; subs.forEach((fn) => fn()); },
  };
}

function showEnded(root, stream, text = 'This LIVE has ended') {
  const box = $('.live-msg', root);
  box.replaceChildren(el(html`<div><h2>${text}</h2><p><a class="btn btn-primary" href="/@${stream.host.username}">See @${stream.host.username}'s profile</a></p></div>`));
  box.hidden = false;
  root.classList.add('ended');
}

// ---------- viewer ----------
function watchRoom({ stream, chat }) {
  const root = roomShell(stream, { host: false });
  const video = $('.live-video', root);
  const ctrl = $('.live-ctrl', root);
  ctrl.replaceChildren(el(html`<button class="icon-btn lv-mute" aria-label="Unmute">${icons.mute}</button>`));
  $('.lv-mute', ctrl).addEventListener('click', (e) => {
    video.muted = !video.muted;
    e.currentTarget.replaceChildren(el(video.muted ? icons.mute : icons.volume));
    e.currentTarget.setAttribute('aria-label', video.muted ? 'Unmute' : 'Mute');
    video.play().catch(() => {});
  });
  const chatWire = wireChat(root, stream, chat, { canModerate: false });
  const viewerKey = Math.random().toString(36).slice(2, 12);
  let stopped = false;
  let last = 0;
  let ms = null;
  let sb = null;
  const queue = [];
  const segUrl = (n, type) => stream.segmentUrlTemplate.replace('__N__', n).replace('__EXT__', type.startsWith('video/mp4') ? 'mp4' : 'webm');

  if (stream.status !== 'live') { showEnded(root, stream); return { el: root, destroy: () => chatWire.close() }; }
  if (typeof MediaSource === 'undefined') showEnded(root, stream, 'Your browser cannot play LIVE video. Try Chrome, Edge or Firefox.');

  function setupMedia(t) {
    if (!MediaSource.isTypeSupported(t)) { showEnded(root, stream, "Your browser can't play this LIVE's video format."); stopped = true; return; }
    ms = new MediaSource();
    video.src = URL.createObjectURL(ms);
    ms.addEventListener('sourceopen', () => {
      sb = ms.addSourceBuffer(t);
      sb.mode = 'sequence'; // each segment is a complete little file starting at 0
      sb.addEventListener('updateend', pump);
      pump();
    }, { once: true });
  }
  function pump() {
    if (!sb || sb.updating || !queue.length) return;
    const buf = queue.shift();
    try {
      if (video.buffered.length && video.currentTime - video.buffered.start(0) > 40) {
        sb.remove(video.buffered.start(0), video.currentTime - 30);
        queue.unshift(buf);
        return;
      }
      sb.appendBuffer(buf);
    } catch (err) { console.warn('live append', err); }
    if (video.buffered.length) {
      const end = video.buffered.end(video.buffered.length - 1);
      if (end - video.currentTime > 6) video.currentTime = end - 1.5;
    }
    video.play().catch(() => {});
  }
  let fetching = false;
  async function fetchUpTo(d) {
    if (stopped || fetching || !d.segType || !d.lastSegment) return;
    fetching = true;
    try {
      if (!ms && typeof MediaSource !== 'undefined') setupMedia(d.segType);
      // A new viewer starts close to the live edge.
      let n = last ? last + 1 : Math.max(1, d.lastSegment - 1);
      for (; n <= d.lastSegment && !stopped; n++) {
        const res = await fetch(segUrl(n, d.segType));
        last = n;
        if (res.ok) { queue.push(await res.arrayBuffer()); pump(); }
      }
    } finally { fetching = false; }
  }
  let latest = null;
  chatWire.onStream((d) => {
    latest = d;
    if (d.status !== 'live') { setTimeout(() => { stopped = true; showEnded(root, stream); }, 2500); return; }
    fetchUpTo(d);
  });
  const beat = () => api.post(`/api/live/${stream.id}/watch`, { k: viewerKey }).catch(() => {});
  beat();
  const timer = setInterval(() => { beat(); if (latest) fetchUpTo(latest); }, 5000);
  return {
    el: root,
    destroy() { stopped = true; clearInterval(timer); chatWire.close(); video.removeAttribute('src'); video.load(); },
  };
}

// ---------- host ----------
async function getCamera(facing = 'user') {
  return navigator.mediaDevices.getUserMedia({
    video: { facingMode: facing, width: { ideal: 720 }, height: { ideal: 1280 }, frameRate: { ideal: 30 } },
    audio: { echoCancellation: true, noiseSuppression: true },
  });
}

async function hostSetup() {
  if (!(await ensureLogin())) { navigate('/live', { replace: true }); return { el: el('<div></div>') }; }
  const type = pickRecorderType();
  const root = el(html`<div class="page narrow live-setup">
    <h1>Go LIVE</h1>
    <div class="live-preview"><video playsinline autoplay muted class="mirror"></video><p class="muted small lp-msg">Starting camera...</p></div>
    <form class="form">
      <label class="field"><span>Title</span><input name="title" maxlength="100" placeholder="What are you doing today?"></label>
      <p class="muted small">Your followers get a notification. Keep it friendly: LIVE follows the same community guidelines as videos. Nothing is recorded or saved after the LIVE ends.</p>
      <p class="form-error" role="alert" hidden></p>
      <button class="btn btn-primary btn-block" disabled>Go LIVE</button>
    </form>
  </div>`);
  const video = $('video', root);
  const err = $('.form-error', root);
  const btn = $('button', root);
  let stream = null;
  if (!type || !navigator.mediaDevices?.getUserMedia) {
    $('.lp-msg', root).textContent = "This browser can't broadcast. Use a recent Chrome, Edge, Firefox or Safari.";
  } else {
    try {
      stream = await getCamera();
      video.srcObject = stream;
      $('.lp-msg', root).hidden = true;
      btn.disabled = false;
    } catch (ex) {
      $('.lp-msg', root).textContent = `Camera unavailable: ${ex.message}. Allow camera and microphone access, then reload.`;
    }
  }
  let handedOver = false;
  $('form', root).addEventListener('submit', async (e) => {
    e.preventDefault();
    btn.disabled = true;
    try {
      const { stream: s } = await api.post('/api/live', { title: e.target.title.value.trim() });
      handedOver = true;
      history.replaceState(null, '', `/live/${s.id}`);
      const room = hostRoom(s, [], stream);
      root.replaceWith(room.el);
      hostRoomCleanup = room.destroy;
    } catch (ex) { err.textContent = ex.message; err.hidden = false; btn.disabled = false; }
  });
  let hostRoomCleanup = null;
  return {
    el: root,
    destroy() {
      if (hostRoomCleanup) hostRoomCleanup();
      else if (!handedOver) stream?.getTracks().forEach((t) => t.stop());
    },
  };
}

function hostRoom(s, chat, existingStream) {
  const root = roomShell(s, { host: true });
  const video = $('.live-video', root);
  video.classList.add('mirror');
  const ctrl = $('.live-ctrl', root);
  ctrl.replaceChildren(el(html`<div class="btn-row"><button class="icon-btn lv-flip" aria-label="Switch camera">${icons.flip}</button>
    <button class="btn btn-danger lv-end">End LIVE</button></div>`));
  const chatWire = wireChat(root, s, chat, { canModerate: true });
  let seq = s.lastSegment || 0;
  chatWire.onStream((d) => { if (d.status !== 'live' && !ended) { stop(false); showEnded(root, s, 'Your LIVE was ended.'); } });
  const type = pickRecorderType();
  let media = existingStream;
  let rec = null;
  let cycle = null;
  let ended = false;
  let facing = 'user';
  let chain = Promise.resolve();
  let failures = 0;

  const upload = (blob) => {
    const n = ++seq;
    chain = chain.then(async () => {
      try {
        // Straight to Cloud Storage, then tell viewers it is there.
        await uploadSegment(s.id, n, blob, type);
        await api.post(`/api/live/${s.id}/segments`, { n, type });
        failures = 0;
      } catch (ex) {
        if (ex.status === 410) { stop(false); showEnded(root, s, 'Your LIVE was ended.'); return; }
        failures++;
      }
      if (failures >= 5) { toast('Connection problems - viewers may see a pause.', 'error'); failures = 0; }
    });
  };
  // A fresh recorder every 2 s gives self-contained segments a viewer can start from at any time.
  function startRecorder() {
    const r = new MediaRecorder(media, { mimeType: type, videoBitsPerSecond: 1_200_000, audioBitsPerSecond: 96_000 });
    r.ondataavailable = (e) => { if (e.data.size) upload(e.data); };
    r.start();
    return r;
  }
  async function begin() {
    try {
      media ??= await getCamera(facing);
    } catch (ex) { toast(`Camera unavailable: ${ex.message}`, 'error'); return; }
    video.srcObject = media;
    rec = startRecorder();
    cycle = setInterval(() => {
      if (ended) return;
      const old = rec;
      rec = startRecorder();
      old.stop();
    }, SEGMENT_MS);
  }
  function stop(callApi = true, { flush = true } = {}) {
    if (ended) return;
    ended = true;
    clearInterval(cycle);
    const end = async () => {
      const token = await idToken().catch(() => null);
      fetch(`/api/live/${s.id}/end`, { method: 'POST', keepalive: true, headers: { 'X-Requested-With': 'clipwave', 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: '{}' }).catch(() => {});
    };
    // Send the last few seconds first, then end the LIVE (when leaving the page, end right away).
    const last = rec && rec.state !== 'inactive' ? rec : null;
    if (callApi && flush && last) last.addEventListener('stop', () => setTimeout(() => chain.then(end), 0), { once: true });
    else if (callApi) end();
    try { last?.stop(); } catch { /* already stopped */ }
    media?.getTracks().forEach((t) => t.stop());
  }
  $('.lv-end', root).addEventListener('click', () => { stop(); showEnded(root, s, 'You ended your LIVE'); toast('LIVE ended'); });
  $('.lv-flip', root).addEventListener('click', async () => {
    try {
      facing = facing === 'user' ? 'environment' : 'user';
      const next = await getCamera(facing);
      clearInterval(cycle);
      try { rec?.stop(); } catch { /* ignore */ }
      media?.getTracks().forEach((t) => t.stop());
      media = next;
      video.classList.toggle('mirror', facing === 'user');
      begin();
    } catch (ex) { toast(ex.message, 'error'); }
  });
  const onUnload = () => stop(true, { flush: false });
  window.addEventListener('pagehide', onUnload);
  begin();
  return {
    el: root,
    destroy() { window.removeEventListener('pagehide', onUnload); stop(); chatWire.close(); },
  };
}
