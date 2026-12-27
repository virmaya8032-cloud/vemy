// Play Together: Video Relay, Act & Guess and Continue the Story in private rooms.
// Turns, hidden answers and consent are enforced by firestore.rules (see backend/play.js); this file is the interface.
import { api, store } from '../api.js';
import { swr } from '../swr.js';
import { html, el, $, $$, avatar, hydrateAvatars, toast, modal, timeAgo, fmtTime } from '../ui.js';
import { icons } from '../icons.js';
import { navigate, refresh } from '../router.js';
import { loginRequired, setPendingUpload } from './upload.js';
import { watchDoc } from '../firebase.js';
import {
  recordMedia, chooseFile, isIOS, mediaDuration, prepareVideo, protectedUrl, saveDraft, loadDraft, clearDraft, renderSequence, canRender, lastFrame,
} from '../components/media-tools.js';

export const ACTIVITIES = {
  relay: { name: 'Video Relay', blurb: 'Each person continues the previous clip - watch its last 3 seconds, then pick up the action.', emoji: '🏃' },
  story: { name: 'Continue the Story', blurb: 'Start with a story idea; everyone adds the next video chapter in turn.', emoji: '📖' },
  truths: { name: 'Two Truths, One Lie', blurb: 'Say three things about yourself - one is a lie. Everyone else guesses which one.', emoji: '🤥' },
  closeup: { name: 'Close-up Guess', blurb: 'Film something at home very close up. Everyone guesses what it is before the zoom-out reveal.', emoji: '🔍' },
  challenge: { name: 'Challenge & Vote', blurb: 'Everyone does the same challenge, then votes for the best clip. The winner gets the trophy.', emoji: '🏆' },
  guess: { name: 'Act & Guess', blurb: 'One person acts out a secret prompt without sound; everyone else guesses.', emoji: '🎭', legacy: true },
};
const ROUND_MODES = ['guess', 'truths', 'closeup'];
const CHALLENGE_IDEAS = ['Decorate a fried egg as beautifully as you can', 'Your best football trick in 10 seconds', 'Fold a T-shirt as fast as you can',
  'Make the funniest face', 'Show your best dance move', 'Draw a cat with your eyes closed', 'Make a paper plane - furthest flight wins', 'Balance a spoon on your nose'];
const PHASE = { open: 'Waiting to start', active: 'In progress', completed: 'Completed', cancelled: 'Cancelled' };
const STATE = { host: 'Host', accepted: 'Joined', invited: 'Invited', declined: 'Declined', left: 'Left' };
const fmtDate = (ms) => (ms ? new Date(ms).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '');
const clipUrl = (rid, cid) => protectedUrl(`/api/play/rooms/${encodeURIComponent(rid)}/clips/${encodeURIComponent(cid)}/media`);

function roomCard(r, { actions = false } = {}) {
  const a = ACTIVITIES[r.activity];
  const card = el(html`<article class="circle-card play-card">
    <a class="pc-main" href="/play/${r.id}"><span class="cc-kind" aria-hidden="true">${a.emoji}</span>
      <span class="cc-main"><strong>${r.title}</strong><small class="muted">${a.name} · ${r.host?.displayName || ''} · ${PHASE[r.phase]}${r.myTurn ? ' · Your turn' : ''}</small></span></a>
    ${actions ? html`<span class="btn-row"><button class="btn btn-sm pc-decline">Decline</button><button class="btn btn-sm btn-primary pc-accept">Accept</button></span>` : ''}
  </article>`);
  $('.pc-accept', card)?.addEventListener('click', async () => { try { await api.post(`/api/play/rooms/${r.id}/accept`); navigate(`/play/${r.id}`); } catch (ex) { toast(ex.message, 'error'); } });
  $('.pc-decline', card)?.addEventListener('click', async () => { try { await api.post(`/api/play/rooms/${r.id}/decline`); toast('Declined'); refresh(); } catch (ex) { toast(ex.message, 'error'); } });
  return card;
}

// ---------------- lobby ----------------
export async function playView() {
  if (!store.me) return loginRequired('Play video games with friends: relays, stories, guessing games and challenges.');
  const req = swr('/api/play');
  const data = req.hit || await req.fresh;
  let chosen = 'relay';
  const root = el(html`<div class="page play-page">
    <h1>Play Together</h1>
    <p class="muted">Choose an activity with friends</p>
    <div class="activity-cards" role="radiogroup" aria-label="Activity">${Object.entries(ACTIVITIES).filter(([, a]) => !a.legacy).map(([k, a]) => html`
      <button type="button" class="activity-card" role="radio" aria-checked="${k === chosen}" data-k="${k}"><span class="ac-emoji" aria-hidden="true">${a.emoji}</span><strong>${a.name}</strong><small class="muted">${a.blurb}</small></button>`)}</div>
    <button class="btn btn-primary btn-block play-create">Create Room</button>
    <p class="muted small">Rooms are private: only the people you invite can see them. Clips never go to the public feed unless every contributor approves.</p>
    <section><h2>Invitations</h2><div class="circle-list pl-inv"></div></section>
    <section><h2>Active rooms</h2><div class="circle-list pl-act"></div></section>
    <section><h2>Completed sessions</h2><div class="circle-list pl-done"></div></section>
  </div>`);
  for (const b of $$('.activity-card', root)) b.addEventListener('click', () => { chosen = b.dataset.k; for (const x of $$('.activity-card', root)) x.setAttribute('aria-checked', String(x === b)); });
  $('.play-create', root).addEventListener('click', () => navigate(`/play/new?activity=${chosen}`));
  const fill = (sel, items, empty, opts) => { const box = $(sel, root); box.replaceChildren(...(items.length ? items.map((r) => roomCard(r, opts)) : [el(`<p class="muted small">${empty}</p>`)])); };
  fill('.pl-inv', data.invitations, 'No invitations right now.', { actions: true });
  fill('.pl-act', data.active, 'No active rooms.');
  fill('.pl-done', data.completed, 'No completed sessions yet.');
  // opened from the last copy: put in the latest rooms when they arrive
  if (req.hit) Promise.all([req.fresh, new Promise((r) => setTimeout(r, 0))]).then(([d]) => {
    if (!req.changed(d) || !root.isConnected) return;
    fill('.pl-inv', d.invitations, 'No invitations right now.', { actions: true });
    fill('.pl-act', d.active, 'No active rooms.');
    fill('.pl-done', d.completed, 'No completed sessions yet.');
  }).catch(() => {});
  return { el: root };
}

export async function newRoomView({ query = {} }) {
  if (!store.me) return loginRequired('Create a room to play together.');
  const activity = ACTIVITIES[query.activity] && !ACTIVITIES[query.activity].legacy ? query.activity : 'relay';
  const [{ items: circles }, { limits, prompts }] = await Promise.all([api.get('/api/circles'), api.get('/api/play')]);
  const friends = (await api.get('/api/messages-contacts').catch(() => ({ items: [] }))).items;
  const a = ACTIVITIES[activity];
  const root = el(html`<div class="page narrow new-room">
    <h1>${a.emoji} ${a.name}</h1><p class="muted">${a.blurb}</p>
    <form class="form">
      <label class="field"><span>Room title</span><input name="title" maxlength="80" required placeholder="${{ truths: 'Family secrets', closeup: 'What is it?', challenge: 'Weekend challenge', story: 'The lost cat' }[activity] || 'Dance relay'}"></label>
      ${activity === 'story' ? html`<label class="field"><span>Story idea</span><textarea name="story" maxlength="300" rows="2" placeholder="A cat goes missing on Hari Raya morning…"></textarea></label>` : ''}
      ${activity === 'challenge' ? html`<label class="field"><span>The challenge</span><textarea name="story" maxlength="300" rows="2" required placeholder="${CHALLENGE_IDEAS[0]}"></textarea></label>
        <div class="chips ch-ideas" aria-label="Ideas">${CHALLENGE_IDEAS.map((x) => html`<button type="button" class="chip" data-idea="${x}">${x}</button>`)}</div>` : ''}
      ${activity === 'truths' ? html`<p class="muted small">Each round one person records a clip saying three things about themselves, numbered 1, 2 and 3. One is a lie. Everyone else picks the lie. You score for every right guess, and for everyone you fool.</p>` : ''}
      ${activity === 'closeup' ? html`<p class="muted small">Each round one person films something at home very close up, then zooms out in the last 2 seconds. Everyone else sees only the close-up and guesses. The zoom-out and the answer are shown when the round closes.</p>` : ''}
      <label class="field"><span>Invite from</span><select name="src"><option value="">My friends</option>${circles.map((c) => html`<option value="${c.id}">Circle: ${c.name}</option>`)}</select></label>
      <fieldset class="field"><legend class="field-label">People</legend><div class="who-list"></div></fieldset>
      <div class="field-row">
        <label class="field"><span>Participants (incl. you)</span><select name="max">${[3, 4, 5, 6, 7, 8].filter((n) => n <= limits.maxPlayers).map((n) => html`<option ${n === limits.defaultPlayers ? 'selected' : ''}>${n}</option>`)}</select></label>
        <label class="field"><span>Clip length</span><select name="clip">${[5, 10, 15].filter((n) => n <= limits.maxClipSeconds).map((n) => html`<option value="${n}" ${n === limits.clipSeconds ? 'selected' : ''}>${n} seconds</option>`)}</select></label>
      </div>
      <div class="field-row">
        <label class="field"><span>${ROUND_MODES.includes(activity) ? 'Round length' : activity === 'challenge' ? 'Voting time' : 'Time per turn'}</span><select name="turn"><option value="2">2 hours</option><option value="12">12 hours</option><option value="24" selected>1 day</option><option value="48">2 days</option></select></label>
        <label class="field"><span>Submission deadline</span><select name="days"><option value="1">1 day</option><option value="3" selected>3 days</option><option value="7">1 week</option><option value="14">2 weeks</option></select></label>
      </div>
      <label class="field"><span>Keep the session and its videos</span><select name="keep"><option value="7">7 days after the deadline</option><option value="30" selected>30 days after the deadline</option><option value="0">Until I delete it</option></select>
        <small class="muted">After this the room and all its clips disappear for everyone and are deleted.</small></label>

      <p class="form-error" role="alert" hidden></p>
      <div class="btn-row end"><a class="btn" href="/play">Cancel</a><button class="btn btn-primary">Create Room</button></div>
    </form></div>`);
  const form = $('form', root);
  for (const b of $$('[data-idea]', form)) b.addEventListener('click', () => { form.story.value = b.dataset.idea; });
  const whoList = $('.who-list', form);
  async function people() {
    const src = form.src.value;
    let list = friends;
    if (src) list = (await api.get(`/api/circles/${src}`)).members.filter((m) => !m.isMe);
    whoList.replaceChildren(...(list.length ? list.map((p) => el(html`<label class="check"><input type="checkbox" name="p" value="${p.id}"> ${p.displayName} <small class="muted">@${p.username}</small></label>`))
      : [el(`<p class="muted small">${src ? 'Nobody else in this Circle yet.' : 'You can invite friends (Buddies who are also your fans) or members of a Circle.'}</p>`)]));
  }
  form.src.addEventListener('change', people);
  await people();
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('.btn-primary', form); btn.disabled = true;
    try {
      const invited = $$('input[name=p]:checked', form).map((x) => x.value);
      const { id } = await api.post('/api/play/rooms', {
        activity, title: form.title.value, circleId: form.src.value || null, invited, maxPlayers: Number(form.max.value), clipSeconds: Number(form.clip.value),
        turnHours: Number(form.turn.value), deadlineDays: Number(form.days.value), keepDays: Number(form.keep.value), storyPrompt: form.story?.value || '',
      });
      navigate(`/play/${id}`);
    } catch (ex) { const er = $('.form-error', form); er.textContent = ex.message; er.hidden = false; btn.disabled = false; }
  });
  return { el: root };
}

// ---------------- submit a clip (preview, progress, cancel, retry, draft) ----------------
// Recorded WebM files often report no duration and show a blank box until played.
// Jump to the end once so the browser learns the length, then back to the first frame.
function showFirstFrame(v) {
  v.preload = 'auto';
  v.addEventListener('loadedmetadata', function once() {
    v.removeEventListener('loadedmetadata', once);
    if (Number.isFinite(v.duration)) { v.currentTime = 0.05; return; }
    const back = () => { if (Number.isFinite(v.duration)) { v.removeEventListener('durationchange', back); v.currentTime = 0.05; } };
    v.addEventListener('durationchange', back);
    v.currentTime = 1e7;
  });
}

function clipSubmit(room, { overlayFrom = null, silent = false, label = 'Submit' } = {}) {
  const draftKey = `play:${room.id}:${room.activity === 'challenge' ? 'c' : ROUND_MODES.includes(room.activity) ? `r${room.round}` : room.turn}:${store.uid}`;
  const box = el(html`<div class="contrib-form clip-submit">
    <div class="cf-draft" hidden></div>
    <div class="btn-row cf-pick"><button type="button" class="btn btn-primary cs-rec">${icons.camera} Record Video</button><button type="button" class="btn cs-file">${icons.upload} Choose Video</button></div>
    <p class="small muted">Up to ${room.clipSeconds} seconds${silent ? ' · silent (sound is removed)' : ''}.</p>
    <div class="cf-ready" hidden><video class="cs-preview" controls playsinline></video><p class="small muted cs-info"></p>
      <div class="progress" hidden><div class="progress-bar"></div><span class="progress-label"></span></div>
      <p class="form-error" role="alert" hidden></p>
      <div class="btn-row"><button type="button" class="btn cs-discard">Discard</button><button type="button" class="btn cs-cancel" hidden>Cancel upload</button><button type="button" class="btn btn-primary cs-send">${label}</button></div></div>
  </div>`);
  let blob = null; let duration = 0; let ctrl = null;
  const err = (t) => { const e = $('.form-error', box); e.textContent = t; e.hidden = !t; };
  async function ready(b, fromDraft = false) {
    if (!b) return;
    // any phone video: iPhone .MOV is labelled MP4, a big file is made smaller on this phone (limit 4 MB)
    try {
      const big = b.size > 4 * 1024 * 1024;
      if (big) toast('Making the video smaller for sending…');
      const ready = await prepareVideo(b, { maxBytes: 4 * 1024 * 1024 - 64 * 1024, maxSeconds: room.clipSeconds });
      b = ready.file;
      duration = ready.duration || await mediaDuration(b);
    } catch (ex) { toast(ex.message.replace('Up to', `Clips in this room can be up to`), 'error'); return; }
    if (!duration || duration > room.clipSeconds + 1) { toast(`Clips in this room can be up to ${room.clipSeconds} seconds.`, 'error'); return; }
    if (silent && !fromDraft && canRender()) {
      // make sure an uploaded acting clip has no sound: re-record its picture only, on this device
      toast('Removing sound…');
      try {
        const u = URL.createObjectURL(b);
        try {
          const { blob: muted } = await renderSequence([{ kind: 'video', url: u, seconds: duration }], { audio: false }).promise;
          b = muted;
        } finally { URL.revokeObjectURL(u); }
        duration = await mediaDuration(b) || duration;
      } catch { toast('Could not remove the sound on this device - the clip will be played muted.', 'error'); }
    }
    blob = b;
    showFirstFrame($('.cs-preview', box));
    $('.cs-preview', box).src = URL.createObjectURL(b);
    $('.cs-preview', box).muted = silent;
    $('.cs-info', box).textContent = `Preview · ${fmtTime(duration)} · ${(b.size / 1048576).toFixed(1)} MB - not submitted yet`;
    $('.cf-ready', box).hidden = false; $('.cf-pick', box).hidden = true; err('');
  }
  $('.cs-rec', box).addEventListener('click', async () => {
    if (isIOS()) { ready(await recordMedia({ kind: 'video' })); return; } // straight to the iPhone camera (no await before it)
    let overlay = null;
    if (overlayFrom) overlay = await lastFrame(overlayFrom).catch(() => null);
    ready(await recordMedia({ kind: 'video', maxSeconds: room.clipSeconds, overlay, audio: !silent, title: silent ? 'Act it out - no sound' : 'Your turn' }));
  });
  $('.cs-file', box).addEventListener('click', async () => ready(await chooseFile('video/*')));
  $('.cs-discard', box).addEventListener('click', () => { blob = null; $('.cf-ready', box).hidden = true; $('.cf-pick', box).hidden = false; clearDraft(draftKey); });
  $('.cs-cancel', box).addEventListener('click', () => ctrl?.abort());
  $('.cs-send', box).addEventListener('click', async (e) => {
    if (!blob) return;
    const btn = e.currentTarget; btn.disabled = true; err('');
    const prog = $('.progress', box); prog.hidden = false; $('.cs-cancel', box).hidden = false;
    ctrl = new AbortController();
    await saveDraft(draftKey, { blob });
    try {
      await api('POST', `/api/play/rooms/${room.id}/clips`, {
        bytes: new Uint8Array(await blob.arrayBuffer()), mime: blob.type, duration, signal: ctrl.signal,
        onProgress: (f) => { $('.progress-bar', box).style.width = `${Math.round(f * 100)}%`; $('.progress-label', box).textContent = `Uploading ${Math.round(f * 100)}%`; },
      });
      await clearDraft(draftKey);
      toast('Submitted', 'success');
      refresh();
    } catch (ex) {
      err(ex.status === 499 ? 'Upload cancelled. Your clip is kept here - submit again when ready.' : `${ex.message}${ex.status === 409 ? '' : ' You can retry.'}`);
      btn.textContent = 'Retry';
      if (ex.status === 409) setTimeout(refresh, 2500);
    } finally { btn.disabled = false; prog.hidden = true; $('.cs-cancel', box).hidden = true; }
  });
  loadDraft(draftKey).then((d) => {
    if (!d?.blob) return;
    const bar = $('.cf-draft', box); bar.hidden = false;
    bar.replaceChildren(el(html`<p class="up-audience small">You have an unsubmitted clip saved on this device (${timeAgo(d.savedAt)}). <button type="button" class="link-btn d-use">Use it</button> · <button type="button" class="link-btn d-drop">Discard</button></p>`));
    $('.d-use', bar).addEventListener('click', () => { bar.hidden = true; ready(d.blob, true); });
    $('.d-drop', bar).addEventListener('click', () => { clearDraft(draftKey); bar.hidden = true; });
  });
  return box;
}

function participants(room) {
  const ul = el('<ul class="member-list participants" aria-label="Participants"></ul>');
  room.participants.forEach((p) => {
    const idx = room.order.indexOf(p.id);
    const turnLabel = room.phase === 'active' && room.turnUser === p.id ? '▶ Current turn'
      : ['relay', 'story'].includes(room.activity) && idx >= 0 && room.skipped.includes(idx) ? 'Skipped' : p.submitted ? (room.activity === 'challenge' ? '✓ Clip in' : '✓ Submitted') : '';
    const li = el(html`<li class="member-row ${room.turnUser === p.id && room.phase === 'active' ? 'is-turn' : ''}"><span class="user-row-main">${avatar(p, 32)}<span><strong>${idx >= 0 ? `${idx + 1}. ` : ''}${p.displayName}${p.id === store.uid ? ' (you)' : ''}</strong><small class="muted">${STATE[p.state] || p.state}</small></span></span><span class="p-state">${turnLabel}</span></li>`);
    hydrateAvatars(li);
    ul.append(li);
  });
  return ul;
}

// ---------------- a room ----------------
export async function roomView({ params }) {
  if (!store.me) return loginRequired('Log in to see this room.');
  let room;
  try { room = await api.get(`/api/play/rooms/${encodeURIComponent(params.id)}`); } catch (ex) {
    return { el: el(html`<div class="page narrow"><div class="empty-state"><h2>Room not available</h2><p class="muted">${ex.message}</p><a class="btn" href="/play">Play Together</a></div></div>`) };
  }
  const a = ACTIVITIES[room.activity];
  const cleanups = [];
  const root = el(html`<div class="page room-page">
    <p class="muted small"><a href="/play">Play Together</a> ›</p>
    <header class="page-head"><div><h1>${a.emoji} ${room.title}</h1>
      <p class="muted">${a.name} · host ${room.host?.displayName || ''} · ${PHASE[room.phase]} · clips up to ${room.clipSeconds}s · submissions until ${fmtDate(room.deadline)}${room.expiresAt ? ` · kept until ${fmtDate(room.expiresAt)}` : ''}</p>
      <p class="small audience-note">🔒 Private room - only the people invited.</p></div>
      <div class="btn-row host-ctl"></div></header>
    <div class="room-body"></div></div>`);
  const body = $('.room-body', root);
  const ctl = $('.host-ctl', root);
  const act = (label, path, { cls = '', confirm = false, done = 'Done' } = {}) => {
    const b = el(html`<button class="btn btn-sm ${cls}">${label}</button>`);
    b.addEventListener('click', async () => {
      if (confirm && b.dataset.armed !== '1') { b.dataset.armed = '1'; b.textContent = `Confirm: ${label}`; return; }
      try { await api.post(`/api/play/rooms/${room.id}/${path}`); toast(done, 'success'); refresh(); } catch (ex) { toast(ex.message, 'error'); }
    });
    ctl.append(b);
  };
  if (room.isHost) {
    if (room.phase === 'open') act('Start', 'start', { cls: 'btn-primary', done: 'Started' });
    if (room.phase === 'active' && ['relay', 'story'].includes(room.activity)) act(room.turnExpired ? 'Skip expired turn' : 'Skip turn', 'skip', { cls: room.turnExpired ? 'btn-primary' : '', confirm: true, done: 'Turn skipped' });
    if (room.phase === 'active') act('End session', 'end', { confirm: true, done: 'Session completed' });
    if (['open', 'active'].includes(room.phase)) act('Cancel session', 'cancel', { cls: 'btn-danger', confirm: true, done: 'Cancelled' });
    // edit everything while the room is open or playing; delete the room and its clips for everyone
    const edit = el(html`<button class="btn btn-sm r-edit">Edit</button>`);
    edit.hidden = !['open', 'active'].includes(room.phase);
    edit.addEventListener('click', () => editRoom(room));
    const del = el(html`<button class="btn btn-sm btn-danger r-delete">Delete</button>`);
    del.addEventListener('click', async () => {
      if (del.dataset.armed !== '1') { del.dataset.armed = '1'; del.textContent = 'Tap again: delete room and clips'; return; }
      try { await api.del(`/api/play/rooms/${room.id}`); toast('Room deleted', 'success'); navigate('/play'); } catch (ex) { toast(ex.message, 'error'); }
    });
    ctl.append(edit, del);
  } else if (room.myState === 'invited' && room.phase === 'open') {
    act('Decline', 'decline', { done: 'Declined' });
    act('Accept', 'accept', { cls: 'btn-primary', done: 'Joined' });
  } else if (room.myState === 'accepted' && ['open', 'active'].includes(room.phase)) act('Leave room', 'leave', { confirm: true, done: 'You left the room' });

  body.append(participants(room));
  if (room.phase === 'open') body.append(el(html`<p class="up-audience">${room.isHost ? 'Start when enough people have joined. People who have not accepted by then do not take part.' : room.myState === 'accepted' ? 'Waiting for the host to start.' : 'Accept to take part.'}</p>`));
  if (room.phase === 'cancelled') body.append(el('<p class="up-audience">This session was cancelled.</p>'));
  if (ROUND_MODES.includes(room.activity) && room.phase !== 'open') renderRounds(room, body);
  else if (room.activity === 'challenge' && room.phase !== 'open') renderChallenge(room, body);
  else if (room.phase === 'active') renderTurn(room, body);
  if (room.phase === 'completed' && room.activity !== 'guess') renderOurStory(room, body, cleanups);
  return { el: root, destroy() { cleanups.forEach((f) => f()); } };
}

function renderTurn(room, body) {
  const last = room.clips[room.clips.length - 1];
  if (room.activity === 'story') {
    body.append(el(html`<section class="story-prompt"><h2>The story so far</h2>${room.storyPrompt ? html`<p class="sp-idea">“${room.storyPrompt}”</p>` : ''}</section>`));
    const list = el('<ol class="chapter-list"></ol>');
    for (const c of room.clips) {
      const li = el(html`<li><p class="small"><strong>Chapter ${c.turn + 1}</strong> · ${c.author?.displayName || ''}</p><video controls playsinline preload="metadata"></video></li>`);
      clipUrl(room.id, c.id).then((u) => { showFirstFrame($('video', li)); $('video', li).src = u; }).catch(() => li.append(el('<p class="muted small">Not available.</p>')));
      list.append(li);
    }
    if (!room.clips.length) list.append(el('<li class="muted">No chapters yet.</li>'));
    body.append(list);
  }
  if (room.myTurn) {
    const sec = el(html`<section class="your-turn"><h2 class="yt-title">Your turn</h2></section>`);
    if (room.activity === 'relay' && last) {
      const v = el(html`<div class="relay-prev"><p class="small muted">Watch the last 3 seconds of ${last.author?.displayName || 'the previous'}'s clip, then continue it.</p><video controls playsinline muted></video><button type="button" class="btn btn-sm rp-replay">↺ Replay last 3 seconds</button></div>`);
      const video = $('video', v);
      let url = null;
      clipUrl(room.id, last.id).then((u) => {
        url = u; video.src = u;
        const toEnd = () => { const d = Number.isFinite(video.duration) ? video.duration : last.duration; video.currentTime = Math.max(0, d - 3); video.play().catch(() => {}); };
        video.addEventListener('loadedmetadata', toEnd, { once: true });
        $('.rp-replay', v).addEventListener('click', toEnd);
        sec.append(clipSubmit(room, { overlayFrom: url }));
      }).catch(() => sec.append(el('<p class="muted">The previous clip is not available.</p>'), clipSubmit(room)));
      sec.append(v);
    } else {
      if (room.activity === 'relay') sec.append(el('<p class="muted">You open the relay - record the first clip.</p>'));
      if (room.activity === 'story') sec.append(el(html`<p class="muted">${room.clips.length ? 'Add the next chapter.' : 'Start the story.'}</p>`));
      sec.append(clipSubmit(room));
    }
    body.append(sec);
  } else {
    const who = room.participants.find((p) => p.id === room.turnUser);
    const dueAt = room.turnStartedAt ? room.turnStartedAt + room.turnHours * 3600_000 : null;
    body.append(el(html`<p class="up-audience">Waiting for <strong>${who?.displayName || 'the next person'}</strong>${dueAt ? ` · turn ${room.turnExpired ? 'expired' : 'ends'} ${fmtDate(dueAt)}` : ''}${room.isHost && room.turnExpired ? ' - you can skip it.' : ''}</p>`));
    if (room.activity === 'relay') body.append(el(html`<p class="muted small">${room.clips.length} clip${room.clips.length === 1 ? '' : 's'} so far. The whole relay is shown when it is complete.</p>`));
  }
}

const nameOf = (room, uid) => room.participants.find((p) => p.id === uid)?.displayName || 'Someone';
const post = async (room, path, body, done) => { try { await api.post(`/api/play/rooms/${room.id}/${path}`, body); if (done) toast(done, 'success'); refresh(); } catch (ex) { toast(ex.message, 'error'); } };

/** A clip of the room. hideEnd: stop before the last seconds (Close-up Guess, until the round closes). */
function roomClip(room, clip, { muted = false, hideEnd = 0 } = {}) {
  const v = el(html`<div class="act-clip"><video controls playsinline ${muted ? 'muted' : ''} loop></video>${hideEnd ? html`<p class="small muted">The last ${hideEnd} seconds (the zoom-out) are shown when the round closes.</p>` : ''}</div>`);
  clipUrl(room.id, clip.id).then((u) => {
    const vid = $('video', v); showFirstFrame(vid); vid.src = u;
    if (muted) { vid.muted = true; vid.addEventListener('volumechange', () => { vid.muted = true; }); }
    if (hideEnd) {
      vid.loop = false;
      vid.addEventListener('timeupdate', () => {
        const d = Number.isFinite(vid.duration) ? vid.duration : clip.duration;
        if (vid.currentTime > d - hideEnd) { vid.pause(); vid.currentTime = 0; }
      });
    }
  }).catch(() => v.append(el('<p class="muted small">Not available.</p>')));
  return v;
}

/** Rounds: one person plays (Two Truths, Close-up Guess; Act & Guess rooms made earlier), everyone else guesses. */
function renderRounds(room, body) {
  const kind = room.activity;
  const iPlay = room.actor === store.uid;
  const playerName = nameOf(room, room.actor);
  const clip = room.clips.find((c) => c.id === `r${room.round}`);
  if (room.phase === 'active') {
    const verb = kind === 'truths' ? 'tells three things' : kind === 'closeup' ? 'films something close up' : 'is acting';
    const sec = el(html`<section class="guess-round"><h2>Round ${room.round + 1} · ${iPlay ? 'Your turn' : `${playerName} ${verb}`}</h2>
      <p class="small muted">${room.roundClosed ? 'Round closed - the answer is shown below.' : `Guesses close ${fmtDate(room.roundEndsAt)} or when the host closes the round.`}</p></section>`);
    if (iPlay && !room.roundClosed) {
      if (!room.secret) {
        if (kind === 'truths') {
          const box = el(html`<div class="tt-pick"><p><strong>1. Choose which one will be your lie</strong> <small class="muted">(only you can see this)</small></p>
            <div class="btn-row">${['1', '2', '3'].map((n) => html`<button type="button" class="btn tt-n" data-n="${n}">Statement ${n}</button>`)}</div></div>`);
          for (const b of $$('.tt-n', box)) b.addEventListener('click', () => post(room, 'prompt', { prompt: b.dataset.n }));
          sec.append(box);
        } else if (kind === 'closeup') {
          const f = el(html`<form class="form cu-ans"><label class="field"><span>1. What will you film? <small class="muted">(the answer - secret until the round closes)</small></span><input name="a" maxlength="100" required placeholder="e.g. coconut grater"></label><button class="btn btn-primary">Save answer</button></form>`);
          f.addEventListener('submit', (e) => { e.preventDefault(); post(room, 'prompt', { prompt: f.a.value }); });
          sec.append(f);
        } else {
          const b = el('<button class="btn btn-primary">Get my secret prompt</button>');
          b.addEventListener('click', () => post(room, 'prompt'));
          sec.append(b);
        }
      } else {
        const told = kind === 'truths' ? html`Your lie is <strong>statement ${room.secret.prompt}</strong>`
          : kind === 'closeup' ? html`You are filming: <strong>${room.secret.prompt}</strong>` : html`Act out: <strong>${room.secret.prompt}</strong>`;
        sec.append(el(html`<p class="secret-prompt">${told}<br><small class="muted">Only you can see this until the round closes.</small></p>`));
        if (!clip) {
          const how = kind === 'truths' ? 'Record yourself saying three things about you, numbered "One…", "Two…", "Three…". Keep a straight face!'
            : kind === 'closeup' ? 'Film it VERY close so it is hard to recognise. In the last 2 seconds, zoom out (move the phone back) to show what it is.' : '';
          sec.append(el(html`<h3>2. Record</h3>`), ...(how ? [el(html`<p class="muted small">${how}</p>`)] : []),
            clipSubmit(room, { silent: kind === 'guess', label: kind === 'guess' ? 'Submit acting video' : 'Submit' }));
        }
      }
    }
    if (clip) sec.append(roomClip(room, clip, { muted: kind === 'guess', hideEnd: kind === 'closeup' && !room.roundClosed && !iPlay ? 2 : 0 }));
    else if (!iPlay) sec.append(el(html`<p class="muted">Waiting for ${playerName}'s video…</p>`));
    if (!iPlay && !room.roundClosed && clip) {
      if (kind === 'truths') {
        const box = el(html`<div class="tt-vote"><p><strong>Which one is the lie?</strong> <small class="muted">${room.myGuess ? 'you can change it until the round closes' : 'hidden from others until the round closes'}</small></p>
          <div class="btn-row">${['1', '2', '3'].map((n) => html`<button type="button" class="btn tt-g ${room.myGuess === n ? 'btn-primary' : ''}" data-n="${n}" aria-pressed="${room.myGuess === n}">${n}</button>`)}</div></div>`);
        for (const b of $$('.tt-g', box)) b.addEventListener('click', () => post(room, 'guess', { text: b.dataset.n }, 'Saved - hidden from others until the round closes'));
        sec.append(box);
      } else {
        const f = el(html`<form class="form guess-form"><label class="field"><span>${room.myGuess ? 'Your guess (you can change it)' : kind === 'closeup' ? 'What is it?' : 'Your guess'}</span><input name="g" maxlength="80" required value="${room.myGuess || ''}"></label><button class="btn btn-primary">Send guess</button></form>`);
        f.addEventListener('submit', (e) => { e.preventDefault(); post(room, 'guess', { text: f.g.value }, 'Guess saved - hidden from others until the round closes'); });
        sec.append(f);
      }
    }
    if (room.isHost) {
      const row = el('<div class="btn-row"></div>');
      const b = el(room.roundClosed ? '<button class="btn btn-primary">Next round (next person)</button>' : '<button class="btn">Close round & reveal answer</button>');
      b.addEventListener('click', () => (room.roundClosed ? post(room, 'next-round', { roundHours: room.turnHours }) : post(room, 'close-round')));
      row.append(b);
      sec.append(row);
    }
    body.append(sec);
  }
  // results of closed rounds
  const answers = (room.answers || []).filter((x) => x.round < room.round || room.roundClosed || room.phase !== 'active');
  if (!answers.length) return;
  const res = el(html`<section class="guess-results"><h2>Results ${kind === 'truths' ? '' : html`<small class="muted">(the host can change ✓ / ✗)</small>`}</h2></section>`);
  const points = new Map();
  const add = (uid, n = 1) => points.set(uid, (points.get(uid) || 0) + n);
  for (const ans of answers.sort((x, y) => x.round - y.round)) {
    const gs = room.guesses.filter((x) => x.round === ans.round);
    const title = kind === 'truths' ? `${nameOf(room, ans.actor)}'s lie was statement ${ans.prompt}`
      : kind === 'closeup' ? `${nameOf(room, ans.actor)} filmed: “${ans.prompt}”` : `${nameOf(room, ans.actor)} acted “${ans.prompt}”`;
    const fooled = gs.filter((g) => g.correct === false).length;
    if (kind === 'truths') add(ans.actor, fooled);
    const blk = el(html`<div class="gr-round"><h3>Round ${ans.round + 1}: ${title}</h3>${kind === 'truths' && gs.length ? html`<p class="small muted">${nameOf(room, ans.actor)} fooled ${fooled} of ${gs.length}</p>` : ''}<ul class="gr-guesses"></ul></div>`);
    const clipR = room.clips.find((c) => c.id === `r${ans.round}`);
    if (clipR && kind === 'closeup') blk.append(roomClip(room, clipR));
    for (const g of gs) {
      if (g.correct === true) add(g.author?.id);
      const li = el(html`<li><span>${g.author?.displayName || ''}: ${kind === 'truths' ? `statement ${g.text}` : `“${g.text}”`}</span> <strong class="gr-mark">${g.correct === true ? '✓ right' : g.correct === false ? '✗' : 'not marked'}</strong></li>`);
      if (room.isHost && kind !== 'truths') {
        for (const [lab, val] of [['✓', true], ['✗', false]]) {
          const b = el(html`<button class="btn btn-sm" aria-label="Mark ${val ? 'right' : 'wrong'}">${lab}</button>`);
          b.addEventListener('click', () => post(room, `guesses/${g.id}/mark`, { correct: val }));
          li.append(b);
        }
      }
      $('.gr-guesses', blk).append(li);
    }
    res.append(blk);
  }
  if (points.size) {
    const rows = [...points].filter(([u]) => u).sort((a, b) => b[1] - a[1]);
    res.append(el(html`<div class="score-board"><h3>Scores</h3><ol>${rows.map(([u, n]) => html`<li>${n > 0 && n === rows[0][1] ? '🏆 ' : ''}<strong>${nameOf(room, u)}</strong> · ${n} point${n === 1 ? '' : 's'}</li>`)}</ol></div>`));
  }
  body.append(res);
}

/** Challenge & Vote: everyone sends a clip, then votes for the best (not their own). */
function renderChallenge(room, body) {
  const voting = room.round === 1;
  const resultsOpen = room.phase === 'completed' || (voting && room.roundClosed);
  const sent = room.submitters.includes(store.uid);
  const playing = room.order.includes(store.uid);
  const sec = el(html`<section class="challenge"><h2>🏆 The challenge</h2><p class="sp-idea">“${room.storyPrompt}”</p></section>`);
  if (room.phase === 'active' && !voting) {
    sec.append(el(html`<p class="up-audience">${room.submitters.length} of ${room.order.length} clips in · send yours before ${fmtDate(room.deadline)}. Clips are shown to everyone when voting opens.</p>`));
    if (playing && !sent) sec.append(el('<h3>Your clip</h3>'), clipSubmit(room, { label: 'Send my clip' }));
    else if (sent) sec.append(el('<p class="secret-prompt">✓ Your clip is in. Wait for voting to open.</p>'));
    if (room.isHost) {
      const b = el(html`<button class="btn btn-primary" ${room.submitters.length < 2 ? 'disabled' : ''}>Start voting</button>`);
      b.addEventListener('click', () => post(room, 'start-voting', { roundHours: room.turnHours }, 'Voting is open'));
      const row = el('<div class="btn-row ch-host"></div>');
      row.append(b);
      sec.append(row);
      if (room.submitters.length < 2) sec.append(el('<p class="muted small">Voting can start when at least 2 clips are in.</p>'));
    }
  }
  if (voting || room.phase === 'completed') {
    const tally = {};
    for (const g of room.guesses) tally[g.text] = (tally[g.text] || 0) + 1;
    const list = [...room.clips].sort((a, b) => (resultsOpen ? (tally[b.author?.id] || 0) - (tally[a.author?.id] || 0) : a.turn - b.turn));
    const top = resultsOpen && list.length ? (tally[list[0].author?.id] || 0) : 0;
    if (voting && !resultsOpen) sec.append(el(html`<p class="up-audience">Voting is open until ${fmtDate(room.roundEndsAt)}. ${room.myGuess ? 'You voted - you can change your vote.' : 'Vote for the best clip (not your own).'} Votes are secret until the results.</p>`));
    if (resultsOpen) sec.append(el(html`<h3>Results</h3>`));
    const grid = el('<div class="ch-grid"></div>');
    for (const c of list) {
      const uid = c.author?.id;
      const votes = tally[uid] || 0;
      const card = el(html`<div class="ch-card ${resultsOpen && top > 0 && votes === top ? 'winner' : ''}">
        <p class="ch-who">${resultsOpen && top > 0 && votes === top ? '🏆 ' : ''}<strong>${c.author?.displayName || ''}</strong>${resultsOpen ? html` · ${votes} vote${votes === 1 ? '' : 's'}` : ''}</p></div>`);
      card.append(roomClip(room, c));
      if (voting && !resultsOpen && playing && uid !== store.uid) {
        const mine = room.myGuess === uid;
        const b = el(html`<button class="btn ${mine ? 'btn-primary' : ''}" aria-pressed="${mine}">${mine ? '✓ Your vote' : 'Vote'}</button>`);
        b.addEventListener('click', () => post(room, 'guess', { text: uid }, 'Vote saved'));
        card.append(b);
      }
      grid.append(card);
    }
    sec.append(grid);
    if (room.isHost && room.phase === 'active' && !room.roundClosed) {
      const b = el('<button class="btn btn-primary">Show the results</button>');
      b.addEventListener('click', () => post(room, 'close-round', null, 'Results are out'));
      sec.append(b);
    }
    if (room.isHost && room.phase === 'active' && resultsOpen) sec.append(el('<p class="muted small">Tap "End session" to finish and make the compilation video.</p>'));
  }
  body.append(sec);
}

// ---------------- completed: Our Story ----------------
function renderOurStory(room, body, cleanups) {
  const clips = room.clips;
  const sec = el(html`<section class="our-story"><h2 class="os-title">Our Story</h2><p class="muted os-sub">${clips.length} clip${clips.length === 1 ? '' : 's'}${room.skipped.length ? ` · ${room.skipped.length} turn${room.skipped.length === 1 ? '' : 's'} skipped` : ''}</p>
    <div class="os-player"><video class="os-main" controls playsinline></video><p class="small muted os-now"></p></div>
    <ol class="os-thumbs" aria-label="Clips in order"></ol>
    <div class="btn-row"><button class="btn os-playall">▶ Play all</button><button class="btn btn-primary os-save">Save</button>${room.isHost ? html`<button class="btn os-consent">Request Sharing Consent</button>` : ''}</div>
    <div class="progress" hidden><div class="progress-bar"></div><span class="progress-label"></span></div><button class="btn btn-sm os-cancel" hidden>Cancel</button>
    <p class="form-error" role="alert" hidden></p><div class="os-out"></div>
    <div class="watch-together"></div><div class="consent-panel"></div></section>`);
  const main = $('.os-main', sec);
  let urls = [];
  let index = 0;
  let sequential = false;
  let following = false; // Watch Together: following the host
  const show = (i, { autoplay = false, at = 0 } = {}) => {
    index = i;
    if (!urls[i]) return;
    if (main.src !== urls[i]) main.src = urls[i];
    const go = () => { try { main.currentTime = at; } catch { /* ignore */ } if (autoplay) main.play().catch(() => {}); };
    if (main.readyState >= 1) go(); else main.addEventListener('loadedmetadata', go, { once: true });
    $('.os-now', sec).textContent = `Clip ${i + 1} of ${clips.length} · ${clips[i].author?.displayName || ''}`;
    $$('.os-thumb', sec).forEach((t, k) => t.setAttribute('aria-current', String(k === i)));
  };
  main.addEventListener('ended', () => { if (sequential && index < clips.length - 1 && !following) show(index + 1, { autoplay: true }); });
  Promise.all(clips.map((c) => clipUrl(room.id, c.id).catch(() => null))).then((list) => {
    urls = list;
    const ol = $('.os-thumbs', sec);
    ol.replaceChildren(...clips.map((c, i) => {
      const li = el(html`<li><button class="os-thumb" aria-label="Clip ${i + 1}: ${c.author?.displayName || ''}"><video muted playsinline preload="metadata"></video><span>${i + 1}. ${c.author?.displayName || ''}</span></button></li>`);
      if (urls[i]) $('video', li).src = `${urls[i]}#t=0.5`;
      $('.os-thumb', li).addEventListener('click', () => { sequential = false; show(i, { autoplay: true }); });
      return li;
    }));
    show(0);
  });
  $('.os-playall', sec).addEventListener('click', () => { sequential = true; show(0, { autoplay: true }); });
  // Save: one real file where the device can make it; otherwise say so.
  let job = null;
  $('.os-save', sec).addEventListener('click', async (e) => {
    const er = $('.form-error', sec); er.hidden = true;
    if (!canRender()) { er.textContent = 'This browser cannot make one video file. Use "Play all" to watch the clips in order (a playlist).'; er.hidden = false; return; }
    const btn = e.currentTarget; btn.disabled = true;
    const prog = $('.progress', sec); prog.hidden = false; $('.os-cancel', sec).hidden = false;
    job = renderSequence(clips.map((c, i) => ({ kind: 'video', url: urls[i], seconds: c.duration })).filter((x) => x.url), {
      onProgress: (f) => { $('.progress-bar', sec).style.width = `${Math.round(f * 100)}%`; $('.progress-label', sec).textContent = `Making the video ${Math.round(f * 100)}%`; },
    });
    try {
      const res = await job.promise;
      const u = URL.createObjectURL(res.blob);
      const ext = res.type.includes('mp4') ? 'mp4' : 'webm';
      const out = el(html`<div class="cb-result"><p class="small">One video file · ${(res.blob.size / 1048576).toFixed(1)} MB · ${res.width}×${res.height}</p>
        <div class="btn-row"><a class="btn btn-primary" href="${u}" download="our-story.${ext}">Download</a>${room.isHost && room.consentComplete ? html`<button class="btn os-publish">Publish to ${room.compilation.audience === 'public' ? 'Public' : room.compilation.audience === 'followers' ? 'Followers' : 'the Circle'}</button>` : ''}</div></div>`);
      $('.os-publish', out)?.addEventListener('click', () => {
        setPendingUpload(new File([res.blob], `our-story.${ext}`, { type: res.type }));
        const aud = room.compilation.audience;
        navigate(`/upload?audience=${aud}${aud === 'circle' ? `&circle=${room.circleId}` : ''}&room=${room.id}`);
      });
      $('.os-out', sec).replaceChildren(out);
    } catch (ex) {
      if (!ex.cancelled) { er.textContent = `The video could not be made here (${ex.message}). You can still "Play all" as a playlist, or try again.`; er.hidden = false; }
    } finally { btn.disabled = false; prog.hidden = true; $('.os-cancel', sec).hidden = true; job = null; }
  });
  $('.os-cancel', sec).addEventListener('click', () => job?.cancel());

  // Request Sharing Consent (host) and approvals (everyone who contributed)
  const panel = $('.consent-panel', sec);
  const c = room.compilation;
  const contributors = room.participants.filter((p) => room.submitters.includes(p.id));
  if (c.rev > 0) {
    const mine = room.consent[store.uid] === c.rev;
    const cp = el(html`<div class="consent-box"><h3>Sharing request · version ${c.rev}</h3>
      <p class="small muted">Audience: <strong>${c.audience === 'room' ? 'this room only' : c.audience === 'circle' ? 'the Circle' : c.audience === 'followers' ? "the host's fans" : 'Public'}</strong> · ${c.clips.length} clips. Every contributor must approve this exact version. Any change asks everyone again. No answer means no.</p>
      <ul class="member-list">${contributors.map((p) => html`<li class="member-row"><span>${p.displayName}</span><span class="p-state">${room.consent[p.id] === c.rev ? '✓ Approved' : 'Not yet'}</span></li>`)}</ul>
      <div class="btn-row"></div></div>`);
    if (room.submitters.includes(store.uid)) {
      const b = el(html`<button class="btn ${mine ? '' : 'btn-primary'}" aria-pressed="${mine}">${mine ? '✓ I approve (tap to withdraw)' : `Approve version ${c.rev}`}</button>`);
      b.addEventListener('click', async () => { try { await api.post(`/api/play/rooms/${room.id}/consent`, mine ? { approve: false } : { rev: c.rev }); refresh(); } catch (ex) { toast(ex.message, 'error'); } });
      $('.btn-row', cp).append(b);
    }
    if (room.consentComplete) $('.btn-row', cp).append(el('<span class="small">Everyone approved - "Save" to make the file, then publish.</span>'));
    panel.append(cp);
  }
  $('.os-consent', sec)?.addEventListener('click', () => {
    const f = el(html`<form class="form"><p class="small muted">Ask every contributor to approve sharing this compilation. Clips are not shared until everyone approves.</p>
      <fieldset class="field"><legend class="field-label">Clips (in this order)</legend>${clips.map((cl, i) => html`<label class="check"><input type="checkbox" name="cl" value="${cl.id}" checked> ${i + 1}. ${cl.author?.displayName || ''}</label>`)}</fieldset>
      <label class="field"><span>Share with</span><select name="aud">${room.circleId ? html`<option value="circle">The Circle</option>` : ''}<option value="followers">My fans</option><option value="public">Public</option><option value="room">Keep in this room</option></select></label>
      <div class="btn-row end"><button class="btn btn-primary">Send request</button></div></form>`);
    const m = modal(f, { title: 'Request Sharing Consent' });
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      try { await api.post(`/api/play/rooms/${room.id}/compilation`, { clips: $$('input[name=cl]:checked', f).map((x) => x.value), audience: f.aud.value }); m.close(); toast('Request sent - previous approvals were reset', 'success'); refresh(); } catch (ex) { toast(ex.message, 'error'); }
    });
  });

  // Watch Together: the host controls play / pause / seek; others follow. No video call or live stream.
  const wt = $('.watch-together', sec);
  const wbox = el(html`<div class="consent-box"><h3>Watch Together</h3><p class="small muted">${room.isHost ? 'Everyone who joins follows your play, pause and position. (No call or live stream - just synchronised playback.)' : 'Follow the host’s play, pause and position.'}</p>
    <div class="btn-row"><button class="btn wt-go">${room.isHost ? 'Start Watch Together' : 'Join Watch Together'}</button><span class="small wt-state" role="status"></span></div></div>`);
  wt.append(wbox);
  $('.wt-go', wbox).addEventListener('click', async (e) => {
    e.currentTarget.disabled = true;
    if (room.isHost) {
      const send = async () => { try { await api.post(`/api/play/rooms/${room.id}/watch`, { playing: !main.paused, position: main.currentTime, index }); } catch { /* best effort */ } };
      let last = 0;
      const throttled = () => { const t = Date.now(); if (t - last > 1500) { last = t; send(); } };
      for (const ev of ['play', 'pause', 'seeked']) main.addEventListener(ev, send);
      main.addEventListener('timeupdate', () => { if (!main.paused) throttled(); });
      main.addEventListener('ended', () => { if (index < clips.length - 1) { show(index + 1, { autoplay: true }); setTimeout(send, 300); } });
      await send();
      $('.wt-state', wbox).textContent = 'You are leading. Others follow when they join.';
    } else {
      following = true;
      const stop = await watchDoc(`rooms/${room.id}/watch/state`, (s) => {
        if (!s) { $('.wt-state', wbox).textContent = 'Waiting for the host to start…'; return; }
        const drift = s.playing && s.updatedAt ? Math.max(0, (Date.now() - s.updatedAt) / 1000) : 0;
        const target = s.position + drift;
        if (index !== s.index) show(s.index, { at: target, autoplay: s.playing });
        else if (Math.abs(main.currentTime - target) > 1.2) main.currentTime = target;
        if (s.playing && main.paused) main.play().catch(() => {});
        if (!s.playing && !main.paused) main.pause();
        $('.wt-state', wbox).textContent = `Following the host · ${s.playing ? 'playing' : 'paused'} · clip ${s.index + 1}`;
      }, () => { $('.wt-state', wbox).textContent = 'Connection lost - reconnecting…'; });
      cleanups.push(stop);
      // after the tab comes back (sleep / network), re-read the state
      const vis = () => { if (document.visibilityState === 'visible') $('.wt-state', wbox).textContent += ' (re-syncing)'; };
      document.addEventListener('visibilitychange', vis);
      cleanups.push(() => document.removeEventListener('visibilitychange', vis));
    }
  });
  body.append(sec);
}

/** The host edits a room: title, the story / challenge, limits, deadline, and who is in it. */
async function editRoom(room) {
  const playing = room.phase === 'active';
  const inOrder = new Set(room.order || []);
  const current = room.participants.filter((p) => p.state !== 'host');
  const form = el(html`<form class="form edit-room">
    <label class="field"><span>Title</span><input name="title" maxlength="80" required value="${room.title}"></label>
    ${['story', 'challenge'].includes(room.activity) ? html`<label class="field"><span>${room.activity === 'challenge' ? 'The challenge' : 'Story idea'}</span><textarea name="story" maxlength="300" rows="2">${room.storyPrompt || ''}</textarea></label>` : ''}
    <fieldset class="field"><legend class="field-label">People</legend>
      <div class="er-people">${current.map((p) => html`<label class="check"><input type="checkbox" name="p" value="${p.id}" checked ${playing && inOrder.has(p.id) ? 'disabled' : ''}> ${p.displayName} <small class="muted">@${p.username}${playing && inOrder.has(p.id) ? ' · in the game' : p.state === 'accepted' ? ' · joined' : p.state === 'declined' ? ' · declined' : ' · invited'}</small></label>`)}</div>
      <p class="muted small">${playing ? 'New people play after everyone else. People already in the game stay (use Skip when it is their turn).' : 'Untick to remove someone.'}</p>
      <div class="er-add"><p class="small"><strong>Add people</strong></p><div class="er-more"><div class="spinner" aria-label="Loading"></div></div></div>
    </fieldset>
    <div class="field-row">
      <label class="field"><span>Participants (incl. you)</span><select name="max">${[3, 4, 5, 6, 7, 8].map((n) => html`<option ${n === room.maxPlayers ? 'selected' : ''}>${n}</option>`)}</select></label>
      <label class="field"><span>Clip length</span><select name="clip">${[5, 10, 15].map((n) => html`<option value="${n}" ${n === room.clipSeconds ? 'selected' : ''}>${n} seconds</option>`)}</select></label>
    </div>
    <div class="field-row">
      <label class="field"><span>${ROUND_MODES.includes(room.activity) ? 'Round length' : room.activity === 'challenge' ? 'Voting time' : 'Time per turn'}</span><select name="turn">${[2, 12, 24, 48].map((n) => html`<option value="${n}" ${n === room.turnHours ? 'selected' : ''}>${n < 24 ? `${n} hours` : n === 24 ? '1 day' : '2 days'}</option>`)}</select></label>
      <label class="field"><span>Submission deadline</span><select name="days"><option value="">Keep (${new Date(room.deadline).toLocaleDateString()})</option><option value="1">1 day from now</option><option value="3">3 days from now</option><option value="7">1 week from now</option><option value="14">2 weeks from now</option></select></label>
    </div>
    <p class="form-error" role="alert" hidden></p>
    <div class="btn-row end"><button type="button" class="btn et-cancel">Cancel</button><button class="btn btn-primary">Save</button></div></form>`);
  const m = modal(form, { title: 'Edit room' });
  $('.et-cancel', form).addEventListener('click', () => m.close());
  // who can be added: the room's Circle members, or friends
  const have = new Set([room.host?.id, ...current.map((p) => p.id)]);
  (async () => {
    let list = [];
    try {
      list = room.circleId ? (await api.get(`/api/circles/${room.circleId}`)).members.filter((x) => !x.isMe) : (await api.get('/api/messages-contacts')).items;
    } catch { list = []; }
    list = list.filter((x) => !have.has(x.id));
    $('.er-more', form).replaceChildren(...(list.length ? list.map((x) => el(html`<label class="check"><input type="checkbox" name="add" value="${x.id}"> ${x.displayName} <small class="muted">@${x.username}</small></label>`))
      : [el(`<p class="muted small">${room.circleId ? 'Everyone in this Circle is already here.' : 'No other friends to add (Buddies who are also your fans).'}</p>`)]));
  })();
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('.btn-primary', form); btn.disabled = true;
    try {
      const keep = current.filter((p) => { const cb = form.querySelector(`input[name=p][value="${p.id}"]`); return cb.disabled || cb.checked; }).map((p) => p.id);
      const add = $$('input[name=add]:checked', form).map((x) => x.value);
      await api.patch(`/api/play/rooms/${room.id}`, {
        title: form.title.value, ...(form.story ? { storyPrompt: form.story.value } : {}),
        invited: [...keep, ...add], maxPlayers: Number(form.max.value), clipSeconds: Number(form.clip.value), turnHours: Number(form.turn.value),
        ...(form.days.value ? { deadlineDays: Number(form.days.value) } : {}),
      });
      m.close(); toast(add.length ? `Saved. ${add.length} ${add.length === 1 ? 'person was' : 'people were'} invited (they see it in Notifications).` : 'Saved', 'success'); refresh();
    } catch (ex) { const er = $('.form-error', form); er.textContent = ex.message; er.hidden = false; btn.disabled = false; }
  });
}
