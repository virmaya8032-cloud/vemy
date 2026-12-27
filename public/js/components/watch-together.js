// Watch Together: up to 8 people watch the same video at the same time. Play, pause and jumping
// happen on every phone; a small chat sits under the video. Each phone loads the video itself -
// only "play / pause at 00:12" travels between phones (no call or live stream).
import { api, store } from '../api.js';
import { html, el, $, $$, avatar, hydrateAvatars, toast, modal, fmtTime, timeAgo } from '../ui.js';
import { icons } from '../icons.js';
import { navigate } from '../router.js';
import { ensureLogin } from './auth.js';
import { attachSource } from './hls.js';
import { watchDoc, watchQuery } from '../firebase.js';
import { swr } from '../swr.js';

let lastPeople = null;
/** Get the people list ready before the button is tapped (called when a video shows). */
export function prefetchWatchPeople(v) { if (store.uid && v?.privacy === 'public' && !lastPeople) api.get(`/api/watch/people?video=${encodeURIComponent(v.id)}`).then((d) => { lastPeople = d; }).catch(() => {}); }
/** Pick who to watch with, then open the session. */
export async function startWatchTogether(v) {
  if (!(await ensureLogin())) return;
  const box = el(html`<form class="form watch-pick"><p class="small muted">Watch <strong>at the same time</strong>: play, pause and skip happen on every phone, with a live chat. Up to 8 people.</p>
    <div class="wp-body"><div class="spinner" aria-label="Loading"></div></div>
    <p class="form-error" role="alert" hidden></p>
    <div class="btn-row end"><button type="button" class="btn wp-cancel">Cancel</button><button class="btn btn-primary wp-go" disabled>Start watching</button></div></form>`);
  const m = modal(box, { title: 'Watch Together' });
  $('.wp-cancel', box).addEventListener('click', () => m.close());
  let data;
  // show the last list at once (same people for every Public video), then the fresh one
  const req = swr(`/api/watch/people?video=${encodeURIComponent(v.id)}`);
  const quick = req.hit || (v.privacy !== 'circle' && lastPeople ? structuredClone(lastPeople) : null);
  try { data = quick || await req.fresh; } catch (ex) { $('.wp-body', box).replaceChildren(el(html`<p class="form-error">${ex.message}</p>`)); return; }
  req.fresh.then((d) => { if (v.privacy !== 'circle') lastPeople = d; }).catch(() => {});
  const chosen = new Set();
  const body = $('.wp-body', box);
  const groups = [...data.circles.map((c) => ({ title: c.name, circle: true, people: c.people })), ...(data.friends.length ? [{ title: 'Friends', circle: false, people: data.friends }] : [])];
  if (!groups.some((g) => g.people.length)) {
    body.replaceChildren(el(html`<div class="empty small"><p>${data.circleOnly ? 'Nobody else is in this Circle yet.' : 'Join a Circle or make friends (Buddies who are also your fans) to watch together.'}</p></div>`));
    return;
  }
  const refresh = () => {
    for (const cb of $$('input[data-uid]', box)) cb.checked = chosen.has(cb.dataset.uid);
    $('.wp-go', box).disabled = !chosen.size;
    $('.wp-go', box).textContent = chosen.size ? `Start watching (${chosen.size + 1})` : 'Start watching';
  };
  body.replaceChildren(...groups.filter((g) => g.people.length).map((g) => {
    const sec = el(html`<section class="wp-group"><header><strong>${g.circle ? html`${icons.circles} ` : ''}${g.title}</strong>
      ${g.circle ? html`<button type="button" class="link-btn small wp-all">Everyone</button>` : ''}</header>
      <div class="wp-people">${g.people.map((p) => html`<label class="wp-person"><input type="checkbox" data-uid="${p.id}">${avatar(p, 32)}<span>${p.displayName}<small class="muted">@${p.username}</small></span></label>`)}</div></section>`);
    $('.wp-all', sec)?.addEventListener('click', () => {
      for (const p of g.people) if (chosen.size < data.max || chosen.has(p.id)) chosen.add(p.id);
      if (g.people.some((p) => !chosen.has(p.id))) toast(`Up to ${data.max + 1} people can watch together.`);
      refresh();
    });
    return sec;
  }));
  hydrateAvatars(body);
  body.addEventListener('change', (e) => {
    const cb = e.target.closest('input[data-uid]');
    if (!cb) return;
    if (cb.checked && chosen.size >= data.max) { cb.checked = false; toast(`Up to ${data.max + 1} people can watch together.`); return; }
    if (cb.checked) chosen.add(cb.dataset.uid); else chosen.delete(cb.dataset.uid);
    refresh();
  });
  box.addEventListener('submit', async (e) => {
    e.preventDefault();
    const go = $('.wp-go', box);
    go.disabled = true;
    try {
      const r = await api.post('/api/watch', { videoId: v.id, invite: [...chosen] });
      m.close();
      toast('Invitations sent. Starting…', 'success');
      navigate(`/watch/${r.id}`);
    } catch (ex) { const er = $('.form-error', box); er.textContent = ex.message; er.hidden = false; go.disabled = false; }
  });
}

/** /watch/:id - the shared screen. */
export async function watchView({ params }) {
  if (!store.me) { await ensureLogin(); if (!store.me) return { el: el('<div class="page narrow"><p class="muted">Log in to watch together.</p></div>') }; }
  let s;
  try { s = await api.get(`/api/watch/${encodeURIComponent(params.id)}`); } catch (ex) {
    return { el: el(html`<div class="page narrow"><div class="empty-state"><h2>This session has ended</h2><p class="muted">${ex.message}</p><a class="btn btn-primary" href="/">Back to videos</a></div></div>`) };
  }
  const root = el(html`<div class="page watch-page">
    <header class="wt-head"><a class="icon-btn" href="/" aria-label="Leave">${icons.back}</a>
      <div class="wt-title"><strong>Watch Together</strong><small class="muted wt-status" role="status">Connecting…</small></div>
      ${s.isHost ? html`<button class="btn btn-sm wt-end">End for all</button>` : ''}</header>
    <div class="wt-people"></div>
    <div class="wt-stage"><video class="wt-video" playsinline controls></video></div>
    <p class="small muted wt-cap"></p>
    <ul class="wt-chat" aria-live="polite"></ul>
    <form class="wt-say"><input name="text" maxlength="200" placeholder="Say something…" autocomplete="off" aria-label="Message"><button class="btn btn-primary">Send</button></form>
  </div>`);
  const video = $('.wt-video', root);
  const status = $('.wt-status', root);
  let current = s.video;
  let source = attachSource(video, current);
  $('.wt-cap', root).textContent = `@${current.author.username} · ${current.caption}`;
  const people = new Map(s.members.map((p) => [p.id, p]));
  const drawPeople = (here = {}) => {
    $('.wt-people', root).replaceChildren(...s.members.map((p) => el(html`<span class="wt-p ${here[p.id] ? 'on' : ''}" title="${p.displayName}">${avatar(p, 32)}<small>${p.id === store.uid ? 'You' : p.displayName.split(' ')[0]}</small></span>`)));
    hydrateAvatars($('.wt-people', root));
  };
  drawPeople(Object.fromEntries(s.members.map((p) => [p.id, p.here])));

  // ---- keep everyone in step ----
  let applying = 0; // while applying someone else's action, our own play/pause events are not sent back
  const send = async () => {
    if (Date.now() < applying) return;
    try { await api.post(`/api/watch/${s.id}/state`, { playing: !video.paused, pos: video.currentTime }); } catch (ex) { status.textContent = ex.message; }
  };
  for (const ev of ['play', 'pause', 'seeked']) video.addEventListener(ev, send);
  const apply = (st, by) => {
    if (!st) return;
    const lag = st.playing && st.at ? Math.max(0, (Date.now() - st.at) / 1000) : 0;
    const target = (st.pos || 0) + lag;
    applying = Date.now() + 700;
    if (Number.isFinite(video.duration) && Math.abs(video.currentTime - target) > 1.2) video.currentTime = Math.min(target, Math.max(0, (video.duration || target) - 0.2));
    if (st.playing && video.paused) video.play().catch(() => { status.textContent = 'Tap play to join in'; });
    if (!st.playing && !video.paused) video.pause();
    const who = st.by === store.uid ? 'You' : people.get(st.by)?.displayName.split(' ')[0] || 'Someone';
    status.textContent = `In sync ✓ · ${who} ${st.playing ? 'played' : 'paused'} at ${fmtTime(st.pos || 0)}`;
  };
  const stops = [];
  const firstState = s.state;
  video.addEventListener('loadedmetadata', () => apply(firstState), { once: true });
  stops.push(await watchDoc(`watch/${s.id}`, async (w) => {
    if (!w) { status.textContent = 'This session has ended.'; video.pause(); $('.wt-say', root).hidden = true; return; }
    if (w.videoId !== current.id) {
      try { current = await api.get(`/api/videos/${w.videoId}`).then((r) => r.video); source.destroy(); source = attachSource(video, current); $('.wt-cap', root).textContent = `@${current.author.username} · ${current.caption}`; } catch { /* stays */ }
    }
    const here = Object.fromEntries(Object.entries(w.here || {}).map(([u, t]) => [u, Date.now() - t < 90_000]));
    drawPeople(here);
    if (w.state && w.state.by !== store.uid) apply(w.state); // my own actions are already on my screen
  }, () => {
    // a session that was ended can no longer be read: check whether that's why
    api.get(`/api/watch/${s.id}`).then(() => { status.textContent = 'Connection lost - reconnecting…'; })
      .catch(() => { status.textContent = 'This session has ended.'; video.pause(); $('.wt-say', root).hidden = true; });
  }));

  // ---- chat ----
  const chat = $('.wt-chat', root);
  stops.push(await watchQuery((db, f) => f.query(f.collection(db, `watch/${s.id}/chat`), f.orderBy('createdAt'), f.limitToLast(50)), (rows) => {
    chat.replaceChildren(...rows.map((m) => el(html`<li class="${m.uid === store.uid ? 'mine' : ''}"><strong>${m.uid === store.uid ? 'You' : people.get(m.uid)?.displayName || 'Someone'}</strong> ${m.text}<small class="muted">${timeAgo(m.createdAt)}</small></li>`)));
    chat.scrollTop = chat.scrollHeight;
  }));
  $('.wt-say', root).addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = e.currentTarget.text;
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    try { await api.post(`/api/watch/${s.id}/chat`, { text }); } catch (ex) { toast(ex.message, 'error'); input.value = text; }
  });

  // ---- "I'm here" every 45 s while the page is open ----
  const hereNow = () => { if (document.visibilityState === 'visible') api.post(`/api/watch/${s.id}/here`).catch(() => {}); };
  hereNow();
  const beat = setInterval(hereNow, 45_000);
  stops.push(() => clearInterval(beat));
  $('.wt-end', root)?.addEventListener('click', async () => {
    try { await api.del(`/api/watch/${s.id}`); toast('Session ended'); navigate('/'); } catch (ex) { toast(ex.message, 'error'); }
  });
  return { el: root, destroy: () => { stops.forEach((f) => { try { f(); } catch { /* gone */ } }); source.destroy(); video.pause(); } };
}
