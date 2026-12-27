// Memories inside Circles: Group Memories, Collaborative Memory Video, One Photo - Many Stories,
// Growing Memories, Moment Mosaic - and the private "Questions for your future self".
// Access is enforced by firestore.rules (see backend/memories.js); this file is only the interface.
import { api, store } from '../api.js';
import { html, el, $, $$, avatar, hydrateAvatars, toast, modal, timeAgo, fmtTime } from '../ui.js';
import { icons } from '../icons.js';
import { navigate, refresh } from '../router.js';
import { loginRequired, setPendingUpload } from './upload.js';
import {
  recordMedia, chooseFile, shrinkPhoto, mediaDuration, prepareVideo, uploadContribution, loadDraft, clearDraft, memoryFile,
  renderSequence, canRender, playlistPlayer, downloadReminder,
} from '../components/media-tools.js';

export const MEMORY_TYPES = {
  group: { name: 'Group Memory', blurb: 'Everyone answers the same topic on their own. Answers stay hidden until the reveal.', emoji: '🗣️' },
  collab: { name: 'Collaborative Memory Video', blurb: 'Everyone adds photos and short clips to one shared video.', emoji: '🎞️' },
  photo: { name: 'One Photo, Many Stories', blurb: 'Pin people or places on one photo; each person tells their story.', emoji: '📍' },
  growing: { name: 'Growing Memory', blurb: 'A story that gets new dated chapters over time.', emoji: '🌱' },
  mosaic: { name: 'Moment Mosaic', blurb: 'Everyone captures the same theme - shown together in a mosaic.', emoji: '🧩' },
  future: { name: 'Question for your future self', blurb: 'Answer privately now, answer again later, see Then and Now.', emoji: '⏳' },
};
const STATE_LABEL = { submitted: '✓ Answered', approved: '✓ Answered', declined: '– Declined', pending: '… Waiting' };
const fmtDate = (ms) => (ms ? new Date(ms).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '');
const fmtDay = (ms) => (ms ? new Date(ms).toLocaleDateString([], { dateStyle: 'medium' }) : '');

// ---------------- list (Circle tab and "My memories") ----------------
function projectCard(p) {
  const t = MEMORY_TYPES[p.type];
  const state = p.type === 'group' ? (p.revealed ? 'Revealed' : `${p.counts.submitted}/${p.counts.invited} answered · opens ${fmtDate(p.deadline)}`)
    : p.type === 'mosaic' ? (p.open ? `Open until ${fmtDate(p.deadline)}` : 'Closed')
      : p.type === 'future' ? `Revisit on ${fmtDay(p.revisitAt)}` : p.finalized ? 'Finalised' : 'Open';
  return el(html`<a class="circle-card memory-card" href="/memories/${p.id}">
    <span class="cc-kind" aria-hidden="true">${t.emoji}</span>
    <span class="cc-main"><strong>${p.title}</strong><small class="muted">${t.name} · ${state}</small></span>
    <span class="cc-go" aria-hidden="true">›</span></a>`);
}

export async function renderCircleMemories(circle, body) {
  body.replaceChildren(el('<div class="spinner" aria-label="Loading"></div>'));
  const { items } = await api.get(`/api/memories?circle=${circle.id}`);
  const head = el(html`<div class="btn-row memory-new">${Object.entries(MEMORY_TYPES).filter(([k]) => k !== 'future').map(([k, t]) => html`
    <a class="btn btn-sm" href="/memories/new?type=${k}&circle=${circle.id}">${t.emoji} ${t.name}</a>`)}</div>`);
  const list = el('<div class="circle-list"></div>');
  if (!items.length) list.append(el(html`<p class="muted">No shared memories yet. Start one above - only the members you invite (or the whole Circle) can see it.</p>`));
  list.append(...items.map(projectCard));
  body.replaceChildren(head, list);
}

export async function myMemoriesView() {
  if (!store.me) return loginRequired('Your memories and questions for your future self.');
  const { items } = await api.get('/api/memories');
  const root = el(html`<div class="page memories-page">
    <header class="page-head"><h1>My memories</h1><a class="btn btn-primary" href="/memories/new?type=future">⏳ Question for future me</a></header>
    <p class="muted">Memories you started. Shared memories live inside a Circle (Circles › a Circle › Memories).</p>
    <div class="circle-list"></div></div>`);
  const list = $('.circle-list', root);
  if (!items.length) list.append(el('<p class="muted">Nothing yet.</p>'));
  list.append(...items.map(projectCard));
  return { el: root };
}

// ---------------- create ----------------
export async function newMemoryView({ query = {} }) {
  if (!store.me) return loginRequired('Start a memory with your Circle.');
  const type = MEMORY_TYPES[query.type] ? query.type : 'group';
  const t = MEMORY_TYPES[type];
  let members = [];
  let circleName = '';
  if (type !== 'future' && !query.circle) {
    // opened without a Circle (e.g. a bookmark): let the person pick one instead of showing an error
    let mine = [];
    try { mine = (await api.get('/api/circles')).items || []; } catch { /* shown as empty below */ }
    const root = el(html`<div class="page narrow new-memory"><h1>${t.emoji} ${t.name}</h1>
      <p class="muted">Memories are shared inside a Circle. Choose the Circle for this memory:</p>
      <ul class="circle-pick"></ul></div>`);
    const ul = $('.circle-pick', root);
    for (const c of mine) ul.append(el(html`<li><a class="btn btn-block" href="/memories/new?type=${type}&circle=${c.id}">${c.name}</a></li>`));
    if (!mine.length) ul.append(el(html`<li class="muted">You are not in a Circle yet. <a href="/circles">Create or join a Circle</a> first.</li>`));
    return { el: root };
  }
  if (type !== 'future') {
    try {
      const d = await api.get(`/api/circles/${encodeURIComponent(query.circle || '')}`);
      members = d.members; circleName = d.circle.name;
    } catch (ex) { return { el: el(html`<div class="page narrow"><p class="form-error">${ex.message}</p><a class="btn" href="/circles">Circles</a></div>`) }; }
  }
  const examples = { group: 'Our funniest school memory', collab: 'Wedding day', photo: 'Kampung, 1998', growing: 'Our mango tree', mosaic: 'Show us the sky where you are today', future: 'What makes you happy right now?' };
  const root = el(html`<div class="page narrow new-memory">
    <h1>${t.emoji} ${t.name}</h1>
    <p class="muted">${t.blurb}${circleName ? html` In <strong>${circleName}</strong>.` : ''}</p>
    <form class="form">
      <label class="field"><span>${type === 'future' ? 'Your question' : 'Title or topic'}</span><input name="title" maxlength="80" required placeholder="${examples[type]}"></label>
      ${type !== 'future' ? html`<label class="field"><span>Details <small class="muted">optional</small></span><textarea name="prompt" maxlength="300" rows="2"></textarea></label>` : ''}
      ${['group', 'mosaic'].includes(type) ? html`<label class="field"><span>${type === 'group' ? 'Answers open (deadline)' : 'Closes in'}</span><select name="deadline">
        <option value="24">1 day</option><option value="72" selected>3 days</option><option value="168">1 week</option><option value="336">2 weeks</option></select></label>` : ''}
      ${type === 'future' ? html`<label class="field"><span>Ask me again on</span><input type="date" name="revisit" required></label>
        <p class="muted small">Only you can see your answers. Vemy shows a reminder in the app, and you can add one to your device calendar. It is a reminder, not a secure time lock.</p>` : ''}
      ${type !== 'future' ? html`<fieldset class="field invite-pick"><legend class="field-label">${type === 'group' ? 'Invite members (at least one)' : 'Who can see and add'}</legend>
        ${type !== 'group' ? html`<label class="check"><input type="radio" name="who" value="all" checked> Everyone in ${circleName}</label><label class="check"><input type="radio" name="who" value="some"> Only people I choose</label>` : ''}
        <div class="member-picks" ${type !== 'group' ? 'hidden' : ''}>${members.filter((m) => !m.isMe).map((m) => html`<label class="check"><input type="checkbox" name="m" value="${m.id}"> ${m.displayName} <small class="muted">@${m.username}</small></label>`)}</div>
      </fieldset>` : ''}
      <p class="form-error" role="alert" hidden></p>
      <div class="btn-row end"><a class="btn" href="${type === 'future' ? '/memories' : `/circles/${query.circle}`}">Cancel</a><button class="btn btn-primary">Create</button></div>
    </form></div>`);
  const form = $('form', root);
  if (form.revisit) { const d = new Date(Date.now() + 365 * 86400000); form.revisit.value = d.toISOString().slice(0, 10); form.revisit.min = new Date(Date.now() + 86400000).toISOString().slice(0, 10); }
  for (const r of $$('input[name=who]', form)) r.addEventListener('change', () => { $('.member-picks', form).hidden = form.who.value !== 'some'; });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('.btn-primary', form);
    btn.disabled = true;
    try {
      const invited = $$('input[name=m]:checked', form).map((x) => x.value);
      const body = { type, title: form.title.value, prompt: form.prompt?.value || '', circleId: query.circle || null };
      if (form.deadline) body.deadlineHours = Number(form.deadline.value);
      if (type === 'future') body.revisitAt = new Date(`${form.revisit.value}T09:00:00`).getTime();
      if (type === 'group') body.invited = invited;
      else if (type !== 'future') { body.everyone = form.who.value === 'all'; body.invited = invited; }
      const { id } = await api.post('/api/memories', body);
      toast('Created', 'success');
      navigate(`/memories/${id}`);
    } catch (ex) { const er = $('.form-error', form); er.textContent = ex.message; er.hidden = false; btn.disabled = false; }
  });
  return { el: root };
}

// ---------------- shared pieces ----------------
function mediaEl(pid, c, { controls = true } = {}) {
  const box = el(html`<div class="m-media" data-kind="${c.kind}"><div class="spinner small-spin" aria-label="Loading"></div></div>`);
  memoryFile(pid, c.id).then((url) => {
    if (!url) throw new Error('missing');
    const label = c.caption || `${c.author?.displayName || ''} ${c.kind}`;
    box.replaceChildren(c.mime.startsWith('image/') ? el(html`<img src="${url}" alt="${label}">`)
      : c.mime.startsWith('audio/') ? el(html`<audio src="${url}" ${controls ? 'controls' : ''} aria-label="${label}"></audio>`)
        : el(html`<video src="${url}" ${controls ? 'controls' : ''} playsinline preload="metadata" aria-label="${label}"></video>`));
  }).catch(() => box.replaceChildren(el('<p class="muted small">This file is no longer available.</p>')));
  return box;
}

/** Add-a-file widget with record / choose, progress, cancel, retry and draft recovery. */
function contribForm(p, { kinds, label, maxSeconds = 60, extra = () => ({}), fields = '', onDone, draftKey }) {
  const box = el(html`<div class="contrib-form">
    <div class="cf-draft" hidden></div>
    ${fields ? html`<div class="cf-fields">${fields}</div>` : ''}
    <div class="btn-row cf-pick">
      ${kinds.includes('video') ? html`<button type="button" class="btn cf-rec-video">${icons.camera} Record video</button>` : ''}
      ${kinds.includes('audio') ? html`<button type="button" class="btn cf-rec-audio">${icons.mic} Record voice</button>` : ''}
      <button type="button" class="btn cf-file">${icons.upload} ${label || 'Choose a file'}</button>
    </div>
    <div class="cf-ready" hidden><div class="cf-preview"></div><p class="small muted cf-info"></p>
      <label class="field"><span>Caption <small class="muted">optional</small></span><input name="caption" maxlength="300"></label>
      <div class="progress" hidden><div class="progress-bar"></div><span class="progress-label"></span></div>
      <p class="form-error" role="alert" hidden></p>
      <div class="btn-row"><button type="button" class="btn cf-discard">Discard</button><button type="button" class="btn cf-cancel" hidden>Cancel upload</button><button type="button" class="btn btn-primary cf-send">Send</button></div>
    </div>
  </div>`);
  let blob = null; let duration = 0; let ctrl = null; let retryId = null;
  const accept = [kinds.includes('photo') ? 'image/jpeg,image/png,image/webp' : '', kinds.includes('video') ? 'video/*' : '', kinds.includes('audio') ? 'audio/*' : ''].filter(Boolean).join(',');
  const err = (t) => { const e = $('.form-error', box); e.textContent = t; e.hidden = !t; };
  async function ready(b) {
    if (!b) return;
    if (b.type.startsWith('image/')) b = await shrinkPhoto(b);
    else if (!b.type.startsWith('audio/')) {
      // any phone video (iPhone .MOV too); made smaller on this phone when over the 8 MB limit
      try {
        if (b.size > 8 * 1024 * 1024) toast('Making the video smaller for sending…');
        b = (await prepareVideo(b, { maxBytes: 8 * 1024 * 1024 - 64 * 1024, maxSeconds })).file;
      } catch (ex) { toast(ex.message, 'error'); return; }
    }
    blob = b;
    duration = b.type.startsWith('image/') ? 0 : await mediaDuration(b);
    if (duration > maxSeconds + 1) { toast(`Up to ${maxSeconds} seconds, please.`, 'error'); blob = null; return; }
    const url = URL.createObjectURL(b);
    $('.cf-preview', box).replaceChildren(b.type.startsWith('image/') ? el(html`<img src="${url}" alt="Preview">`) : b.type.startsWith('audio/') ? el(html`<audio src="${url}" controls></audio>`) : el(html`<video src="${url}" controls playsinline></video>`));
    $('.cf-info', box).textContent = `${(b.size / 1048576).toFixed(1)} MB${duration ? ` · ${fmtTime(duration)}` : ''} - not sent yet`;
    $('.cf-ready', box).hidden = false; $('.cf-pick', box).hidden = true; err('');
  }
  $('.cf-rec-video', box)?.addEventListener('click', async () => ready(await recordMedia({ kind: 'video', maxSeconds })));
  $('.cf-rec-audio', box)?.addEventListener('click', async () => ready(await recordMedia({ kind: 'audio', maxSeconds })));
  $('.cf-file', box).addEventListener('click', async () => ready(await chooseFile(accept)));
  const reset = () => { blob = null; retryId = null; $('.cf-ready', box).hidden = true; $('.cf-pick', box).hidden = false; $('.cf-preview', box).replaceChildren(); };
  $('.cf-discard', box).addEventListener('click', () => { reset(); if (draftKey) clearDraft(draftKey); });
  $('.cf-cancel', box).addEventListener('click', () => ctrl?.abort());
  $('.cf-send', box).addEventListener('click', async (e) => {
    if (!blob) return;
    const send = e.currentTarget;
    send.disabled = true; err('');
    const prog = $('.progress', box); const bar = $('.progress-bar', box); const lab = $('.progress-label', box);
    prog.hidden = false; $('.cf-cancel', box).hidden = false;
    ctrl = new AbortController();
    try {
      const r = await uploadContribution(p.id, blob, { caption: $('[name=caption]', box).value, duration, id: retryId || undefined, ...extra() }, {
        signal: ctrl.signal, draftKey,
        onProgress: (f) => { bar.style.width = `${Math.round(f * 100)}%`; lab.textContent = `Uploading ${Math.round(f * 100)}%`; },
      });
      retryId = null;
      toast(r.duplicate ? 'Already sent' : 'Sent', 'success');
      reset();
      onDone?.();
    } catch (ex) {
      err(ex.status === 499 ? 'Upload cancelled. Your file is kept here - send again when ready.' : `${ex.message} You can retry.`);
      send.textContent = 'Retry';
    } finally { send.disabled = false; prog.hidden = true; $('.cf-cancel', box).hidden = true; bar.style.width = '0%'; }
  });
  if (draftKey) loadDraft(draftKey).then((d) => {
    if (!d?.blob) return;
    const bar = $('.cf-draft', box);
    bar.hidden = false;
    bar.replaceChildren(el(html`<p class="up-audience small">You have an unsent ${d.blob.type.split('/')[0]} saved on this device from ${timeAgo(d.savedAt)}. <button type="button" class="link-btn d-use">Use it</button> · <button type="button" class="link-btn d-drop">Discard</button></p>`));
    $('.d-use', bar).addEventListener('click', () => { retryId = d.meta?.id || null; bar.hidden = true; ready(d.blob); });
    $('.d-drop', bar).addEventListener('click', () => { clearDraft(draftKey); bar.hidden = true; });
  });
  return box;
}

function consentBlock(p, data) {
  if (!['group', 'collab', 'mosaic'].includes(p.type) || !p.revealed) return '';
  const mine = data.contribs.some((c) => c.mine && !['topic', 'base'].includes(c.kind));
  const box = el(html`<section class="consent-box"><h2>Sharing outside the Circle</h2>
    <p class="muted small">A combined video can be posted outside this Circle only after every contributor approves. ${p.shared ? 'Everyone approved - sharing is allowed.' : ''}</p>
    <div class="btn-row"></div></section>`);
  const row = $('.btn-row', box);
  if (mine) {
    const approved = p.myState === 'approved';
    const b = el(html`<button class="btn ${approved ? '' : 'btn-primary'}" aria-pressed="${approved}">${approved ? '✓ I approve (tap to withdraw)' : 'I approve sharing my part'}</button>`);
    b.addEventListener('click', async () => { try { await api.post(`/api/memories/${p.id}/consent`, { approve: !approved }); refresh(); } catch (ex) { toast(ex.message, 'error'); } });
    row.append(b);
  }
  if (p.isOwner && !p.shared) {
    const b = el(html`<button class="btn" ${p.allApproved ? '' : 'disabled'}>Allow sharing outside</button>`);
    b.addEventListener('click', async () => { try { await api.post(`/api/memories/${p.id}/share`); toast('Sharing outside the Circle is now allowed', 'success'); refresh(); } catch (ex) { toast(ex.message, 'error'); } });
    row.append(b);
  }
  return box;
}

/** Combine items into one video on the device, or offer a clearly labelled playlist. */
function combineBlock(p, items, { title = 'Make one video', aspect = '9:16' } = {}) {
  const box = el(html`<section class="combine-box"><h2>${title}</h2>
    <p class="muted small">${items.length} item${items.length === 1 ? '' : 's'}. ${canRender() ? 'The video is made on this device and takes as long as it plays.' : 'This browser cannot make a video file - you can still watch them as a playlist.'}</p>
    <div class="btn-row"><button class="btn cb-play">▶ Preview all</button>${canRender() ? html`<button class="btn btn-primary cb-make">Make video</button>` : ''}<button class="btn cb-cancel" hidden>Cancel</button></div>
    <div class="progress" hidden><div class="progress-bar"></div><span class="progress-label"></span></div>
    <p class="form-error" role="alert" hidden></p>
    <div class="cb-out"></div></section>`);
  let job = null;
  const urls = () => Promise.all(items.map(async (it) => ({ ...it, url: await memoryFile(p.id, it.id) })));
  $('.cb-play', box).addEventListener('click', async () => {
    const list = (await urls()).filter((x) => x.url);
    modal(playlistPlayer(list), { title: 'Preview (playlist)', cls: 'modal-wide' });
  });
  $('.cb-make', box)?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    const prog = $('.progress', box); const bar = $('.progress-bar', box); const lab = $('.progress-label', box);
    prog.hidden = false; $('.cb-cancel', box).hidden = false;
    const er = $('.form-error', box); er.hidden = true;
    try {
      const list = (await urls()).filter((x) => x.url);
      job = renderSequence(list, { aspect, onProgress: (f) => { bar.style.width = `${Math.round(f * 100)}%`; lab.textContent = `Making video ${Math.round(f * 100)}%`; } });
      const res = await job.promise;
      const url = URL.createObjectURL(res.blob);
      const ext = res.type.includes('mp4') ? 'mp4' : 'webm';
      const out = el(html`<div class="cb-result"><video src="${url}" controls playsinline></video>
        <p class="small muted">Video file · ${(res.blob.size / 1048576).toFixed(1)} MB · ${res.width}×${res.height}</p>
        <div class="btn-row"><a class="btn" href="${url}" download="vemy-memory.${ext}">Download</a>
          ${p.circleId ? html`<button class="btn btn-primary cb-post-circle">Post to the Circle</button>` : ''}
          ${p.shared ? html`<button class="btn cb-post-out">Post outside the Circle</button>` : ''}</div></div>`);
      const post = (audience) => {
        setPendingUpload(new File([res.blob], `memory.${ext}`, { type: res.type }));
        navigate(`/upload?audience=${audience}${audience === 'circle' ? `&circle=${p.circleId}` : ''}&project=${p.id}`);
      };
      $('.cb-post-circle', out)?.addEventListener('click', () => post('circle'));
      $('.cb-post-out', out)?.addEventListener('click', () => post('followers'));
      $('.cb-out', box).replaceChildren(out);
    } catch (ex) {
      if (ex.cancelled) toast('Cancelled');
      else { er.textContent = `${ex.unsupported ? '' : 'The video could not be made here. '}${ex.message} Use "Preview all" (playlist) instead.`; er.hidden = false; }
    } finally { btn.disabled = false; prog.hidden = true; $('.cb-cancel', box).hidden = true; job = null; }
  });
  $('.cb-cancel', box).addEventListener('click', () => job?.cancel());
  return box;
}

function participantsList(data) {
  if (!data.participants.length) return '';
  const ul = el(html`<ul class="member-list participants" aria-label="Participants"></ul>`);
  for (const m of data.participants) {
    const li = el(html`<li class="member-row"><span class="user-row-main">${avatar(m, 32)}<span><strong>${m.displayName}</strong></span></span><span class="p-state" data-state="${m.state}">${STATE_LABEL[m.state] || m.state}</span></li>`);
    hydrateAvatars(li);
    ul.append(li);
  }
  return ul;
}

function contribCard(p, c, { onRemove, canRemove, extraTop = '' } = {}) {
  const card = el(html`<article class="contrib-card">
    ${extraTop}<header class="cc-head">${avatar(c.author, 28)}<strong>${c.author.displayName}</strong><small class="muted">${c.date ? fmtDay(c.date) : timeAgo(c.createdAt)}</small></header>
    <div class="cc-media"></div>${c.caption ? html`<p class="cc-cap">${c.caption}</p>` : ''}
    ${canRemove ? html`<button class="btn btn-sm btn-danger cc-rm">${c.mine ? 'Withdraw' : 'Remove'}</button>` : ''}</article>`);
  hydrateAvatars(card);
  $('.cc-media', card).append(c.complete ? mediaEl(p.id, c) : el('<p class="muted small">Upload not finished.</p>'));
  $('.cc-rm', card)?.addEventListener('click', async (e) => {
    const b = e.currentTarget;
    if (b.dataset.armed !== '1') { b.dataset.armed = '1'; b.textContent = 'Tap again to confirm'; return; }
    try { await api.del(`/api/memories/${p.id}/contribs/${c.id}`); toast('Removed', 'success'); onRemove ? onRemove() : refresh(); } catch (ex) { toast(ex.message, 'error'); }
  });
  return card;
}

// ---------------- the project page ----------------
export async function memoryView({ params }) {
  if (!store.me) return loginRequired('Log in to see this memory.');
  let data;
  try { data = await api.get(`/api/memories/${encodeURIComponent(params.id)}`); } catch (ex) {
    return { el: el(html`<div class="page narrow"><div class="empty-state"><h2>Memory not available</h2><p class="muted">${ex.message}</p><a class="btn" href="/circles">Circles</a></div></div>`) };
  }
  const p = data.project;
  const t = MEMORY_TYPES[p.type];
  const root = el(html`<div class="page memory-page" data-type="${p.type}">
    <p class="muted small">${p.circleId ? html`<a href="/circles/${p.circleId}">Circle</a> › Memories` : html`<a href="/memories">My memories</a>`}</p>
    <header class="page-head"><div><h1>${t.emoji} ${p.title}</h1>
      <p class="muted">${t.name}${p.owner ? ` · by ${p.owner.displayName}` : ''}${p.deadline ? ` · ${p.type === 'group' ? 'answers open' : 'closes'} ${fmtDate(p.deadline)}` : ''}</p>
      ${p.prompt ? html`<p>${p.prompt}</p>` : ''}
      <p class="small audience-note">${p.type === 'future' ? '🔒 Only you can see this.' : p.everyone ? '🔒 Visible to members of this Circle.' : '🔒 Visible only to the people invited.'}</p></div>
      ${p.isOwner ? html`<span class="btn-row"><button class="btn btn-sm m-edit">Edit</button><button class="btn btn-sm btn-danger m-del">Delete</button></span>` : ''}</header>
    <div class="memory-body"></div></div>`);
  const body = $('.memory-body', root);
  $('.m-edit', root)?.addEventListener('click', () => {
    const form = el(html`<form class="form edit-title"><label class="field"><span>Title</span><input name="title" maxlength="80" required value="${p.title}"></label>
      <label class="field"><span>Question / description <small class="muted">optional</small></span><textarea name="prompt" maxlength="300" rows="3">${p.prompt || ''}</textarea></label>
      <p class="form-error" role="alert" hidden></p><div class="btn-row end"><button type="button" class="btn et-cancel">Cancel</button><button class="btn btn-primary">Save</button></div></form>`);
    const m = modal(form, { title: 'Edit' });
    $('.et-cancel', form).addEventListener('click', () => m.close());
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      try { await api.patch(`/api/memories/${p.id}`, { title: form.title.value, prompt: form.prompt.value }); m.close(); toast('Saved', 'success'); refresh(); } catch (ex) { const er = $('.form-error', form); er.textContent = ex.message; er.hidden = false; }
    });
  });
  $('.m-del', root)?.addEventListener('click', async (e) => {
    const b = e.currentTarget;
    if (b.dataset.armed !== '1') { b.dataset.armed = '1'; b.textContent = 'Tap again to delete everything'; return; }
    try { await api.del(`/api/memories/${p.id}`); toast('Deleted', 'success'); navigate(p.circleId ? `/circles/${p.circleId}` : '/memories'); } catch (ex) { toast(ex.message, 'error'); }
  });
  const draftKey = `${p.id}:${store.uid}`;
  const contributions = data.contribs.filter((c) => !['topic', 'base'].includes(c.kind));
  const r = { group: renderGroup, collab: renderCollab, photo: renderPhoto, growing: renderGrowing, mosaic: renderMosaic, future: renderFuture }[p.type];
  r(p, data, body, { draftKey, contributions });
  return { el: root };
}

function renderGroup(p, data, body, { draftKey, contributions }) {
  const topic = data.contribs.find((c) => c.kind === 'topic');
  if (topic) { const tb = el('<div class="m-topic"></div>'); tb.append(mediaEl(p.id, topic)); body.append(tb); } else if (p.isOwner && p.open) body.append(contribForm(p, { kinds: ['photo'], label: 'Add a topic photo (optional)', extra: () => ({ kind: 'topic' }), onDone: refresh }));
  if (!p.revealed) {
    body.append(el(html`<section><h2>Who has answered</h2><p class="muted small">Answers stay hidden from everyone - the organiser too - until ${fmtDate(p.deadline)}, or earlier once everyone has answered or declined.</p></section>`));
    body.append(participantsList(data));
    if (p.isOwner) {
      const b = el(html`<button class="btn btn-primary g-reveal" ${data.canReveal ? '' : 'disabled'}>Reveal now</button>`);
      b.addEventListener('click', async () => { try { await api.post(`/api/memories/${p.id}/reveal`); toast('Revealed', 'success'); refresh(); } catch (ex) { toast(ex.message, 'error'); } });
      const row = el('<div class="btn-row"></div>');
      row.append(b);
      body.append(row);
      if (!data.canReveal) body.append(el('<p class="muted small">Reveal now becomes available when everyone invited has answered or declined.</p>'));
    }
    const invited = p.invited.includes(store.uid);
    if (invited) {
      const mine = data.contribs.find((c) => c.mine && c.kind === 'video' && c.complete);
      const sec = el(html`<section class="my-answer"><h2>Your answer</h2></section>`);
      if (mine) {
        sec.append(el('<p class="muted small">Only you can see it until the reveal.</p>'), contribCard(p, mine, { canRemove: true }));
        sec.append(el('<h3>Replace it</h3>'), contribForm(p, { kinds: ['video'], label: 'Choose a video', maxSeconds: data.limits.responseSeconds, onDone: refresh, draftKey }));
      } else if (p.myState === 'declined') {
        const b = el('<button class="btn">Undo - I will answer</button>');
        b.addEventListener('click', async () => { try { await api.post(`/api/memories/${p.id}/undecline`); refresh(); } catch (ex) { toast(ex.message, 'error'); } });
        sec.append(el('<p class="muted">You declined.</p>'), b);
      } else {
        sec.append(el(html`<p class="muted small">Record or upload up to ${data.limits.responseSeconds} seconds.</p>`), contribForm(p, { kinds: ['video'], label: 'Choose a video', maxSeconds: data.limits.responseSeconds, onDone: refresh, draftKey }));
        const d = el('<button class="btn btn-sm g-decline">I\'ll skip this one</button>');
        d.addEventListener('click', async () => { try { await api.post(`/api/memories/${p.id}/decline`); refresh(); } catch (ex) { toast(ex.message, 'error'); } });
        sec.append(d);
      }
      body.append(sec);
    }
    return;
  }
  body.append(el(html`<section><h2>Everyone's answers <small class="muted">(${contributions.length})</small></h2></section>`));
  const grid = el('<div class="contrib-grid answer-grid"></div>');
  for (const c of contributions) grid.append(contribCard(p, c));
  body.append(grid);
  if (contributions.length) body.append(combineBlock(p, contributions.map((c) => ({ id: c.id, kind: 'video', caption: c.author.displayName, seconds: c.duration || 60 })), { title: 'Watch in order / make one video' }));
  body.append(consentBlock(p, data));
}

function renderCollab(p, data, body, { draftKey, contributions }) {
  const order = p.order || [];
  const sorted = [...contributions].sort((a, b) => ((order.indexOf(a.id) + 1 || 1e6) - (order.indexOf(b.id) + 1 || 1e6)) || (a.createdAt - b.createdAt));
  const people = new Set(sorted.map((c) => c.author.username));
  body.append(el(html`<p class="up-audience">${sorted.length} contribution${sorted.length === 1 ? '' : 's'} from ${people.size} ${people.size === 1 ? 'person' : 'people'}${p.finalized ? ' · finalised' : ''}.</p>`));
  if (!p.finalized) body.append(el('<h2>Add photos or clips</h2>'), contribForm(p, { kinds: ['photo', 'video'], label: 'Choose a photo or clip', maxSeconds: 60, onDone: refresh, draftKey }));
  const list = el('<ol class="contrib-list"></ol>');
  sorted.forEach((c, i) => {
    const li = el('<li></li>');
    const move = p.isOwner && !p.finalized ? html`<span class="btn-row cc-move"><button class="btn btn-sm up" ${i === 0 ? 'disabled' : ''} aria-label="Move earlier">↑</button><button class="btn btn-sm down" ${i === sorted.length - 1 ? 'disabled' : ''} aria-label="Move later">↓</button></span>` : '';
    const card = contribCard(p, c, { canRemove: !p.finalized && (c.mine || p.isOwner), extraTop: move });
    const reorder = async (to) => {
      const ids = sorted.map((x) => x.id);
      [ids[i], ids[to]] = [ids[to], ids[i]];
      try { await api.patch(`/api/memories/${p.id}`, { order: ids }); refresh(); } catch (ex) { toast(ex.message, 'error'); }
    };
    $('.up', card)?.addEventListener('click', () => reorder(i - 1));
    $('.down', card)?.addEventListener('click', () => reorder(i + 1));
    li.append(card);
    list.append(li);
  });
  body.append(list);
  if (sorted.length) body.append(combineBlock(p, sorted.map((c) => ({ id: c.id, kind: c.mime.startsWith('image/') ? 'photo' : 'video', caption: c.caption, seconds: c.duration || 3 })), { title: 'Preview and export' }));
  if (p.isOwner && !p.finalized) {
    const b = el('<button class="btn btn-primary">Finalise (no more changes)</button>');
    b.addEventListener('click', async () => { try { await api.post(`/api/memories/${p.id}/finalize`); toast('Finalised', 'success'); refresh(); } catch (ex) { toast(ex.message, 'error'); } });
    body.append(el('<p class="muted small">You can finalise without waiting for everyone.</p>'), b);
  }
  body.append(consentBlock({ ...p, revealed: true }, data));
}

function renderPhoto(p, data, body, { draftKey, contributions }) {
  const base = data.contribs.find((c) => c.kind === 'base');
  if (!base) {
    if (p.isOwner) body.append(el('<h2>First, add the photo</h2>'), contribForm(p, { kinds: ['photo'], label: 'Choose the photo', extra: () => ({ kind: 'base' }), onDone: refresh }));
    else body.append(el('<p class="muted">The organiser has not added the photo yet.</p>'));
    return;
  }
  const markers = Object.entries(p.markers || {});
  const stage = el(html`<div class="photo-stage" aria-label="Photo with story markers"><div class="ps-img"></div></div>`);
  $('.ps-img', stage).append(mediaEl(p.id, base));
  const storiesFor = (k) => contributions.filter((c) => c.marker === k);
  for (const [k, m] of markers) {
    const b = el(html`<button class="ps-marker" aria-label="${m.label}: ${storiesFor(k).length} stories">${icons.pin}<span>${m.label}</span></button>`);
    b.style.left = `${m.x}%`; b.style.top = `${m.y}%`; // set in script: the CSP forbids inline style attributes
    b.addEventListener('click', (e) => { e.stopPropagation(); openMarker(k, m); });
    stage.append(b);
  }
  body.append(stage);
  if (p.isOwner) {
    const tip = el(html`<p class="muted small">Organiser: <button class="link-btn ps-add">add a marker</button> by tapping on the photo, then give it a label (a person, a place). No face recognition is used.</p>`);
    let adding = false;
    $('.ps-add', tip).addEventListener('click', () => { adding = true; stage.classList.add('adding'); toast('Tap the photo where the marker should go'); });
    stage.addEventListener('click', async (e) => {
      if (!adding) return;
      adding = false; stage.classList.remove('adding');
      const rect = stage.getBoundingClientRect();
      const x = Math.round(((e.clientX - rect.left) / rect.width) * 1000) / 10;
      const y = Math.round(((e.clientY - rect.top) / rect.height) * 1000) / 10;
      const label = (window.prompt('Label for this marker (e.g. a name or a place):') || '').trim().slice(0, 40);
      if (!label) return;
      const id = `m${Date.now().toString(36)}`;
      try { await api.patch(`/api/memories/${p.id}`, { markers: { ...p.markers, [id]: { x, y, label } } }); refresh(); } catch (ex) { toast(ex.message, 'error'); }
    });
    body.append(tip);
  }
  function openMarker(k, m) {
    const box = el(html`<div class="marker-box"><div class="mb-list"></div><h3>Add your story about ${m.label}</h3></div>`);
    const list = $('.mb-list', box);
    const stories = storiesFor(k);
    if (!stories.length) list.append(el('<p class="muted">No stories yet.</p>'));
    for (const c of stories) list.append(contribCard(p, c, { canRemove: c.mine || p.isOwner }));
    box.append(contribForm(p, { kinds: ['audio', 'video'], label: 'Choose a voice or video file', maxSeconds: 120, extra: () => ({ marker: k }), onDone: () => { mm.close(); refresh(); }, draftKey: `${draftKey}:${k}` }));
    const mm = modal(box, { title: m.label, cls: 'modal-wide' });
    // pause anything playing on the page while a story is open
    $$('video, audio', document.querySelector('.memory-body')).forEach((v) => v.pause());
  }
  // accessible list
  const acc = el(html`<section class="ps-list"><h2>All stories</h2></section>`);
  for (const [k, m] of markers) {
    const sec = el(html`<div class="ps-group"><h3>${icons.pin} ${m.label} <small class="muted">(${storiesFor(k).length})</small> <button class="btn btn-sm ps-open">Open</button></h3></div>`);
    $('.ps-open', sec).addEventListener('click', () => openMarker(k, m));
    for (const c of storiesFor(k)) sec.append(contribCard(p, c, { canRemove: c.mine || p.isOwner }));
    acc.append(sec);
  }
  if (!markers.length) acc.append(el('<p class="muted">No markers yet.</p>'));
  body.append(acc);
}

function renderGrowing(p, data, body, { draftKey, contributions }) {
  let mode = 'date';
  const order = p.order || [];
  const sortChapters = () => [...contributions].sort(mode === 'date' ? (a, b) => (a.date || 0) - (b.date || 0)
    : (a, b) => ((order.indexOf(a.id) + 1 || 1e6) - (order.indexOf(b.id) + 1 || 1e6)) || (a.date - b.date));
  const wrap = el('<div></div>');
  const draw = () => {
    const chapters = sortChapters();
    const head = el(html`<div class="btn-row"><span class="muted small">${chapters.length} chapter${chapters.length === 1 ? '' : 's'} ·</span>
      <button class="chip" aria-selected="${mode === 'date'}" data-m="date">By date</button><button class="chip" aria-selected="${mode === 'custom'}" data-m="custom">My order</button>
      <button class="btn btn-sm g-compare">Compare two</button></div>`);
    for (const c of $$('[data-m]', head)) c.addEventListener('click', () => { mode = c.dataset.m; draw(); });
    const list = el('<ol class="contrib-list chapters"></ol>');
    chapters.forEach((c, i) => {
      const move = p.isOwner && mode === 'custom' ? html`<span class="btn-row cc-move"><button class="btn btn-sm up" ${i === 0 ? 'disabled' : ''} aria-label="Move earlier">↑</button><button class="btn btn-sm down" ${i === chapters.length - 1 ? 'disabled' : ''} aria-label="Move later">↓</button></span>` : '';
      const card = contribCard(p, c, { canRemove: c.mine || p.isOwner, extraTop: html`<label class="check small"><input type="checkbox" class="cmp" value="${c.id}"> Compare</label>${move}` });
      const reorder = async (to) => { const ids = chapters.map((x) => x.id); [ids[i], ids[to]] = [ids[to], ids[i]]; try { await api.patch(`/api/memories/${p.id}`, { order: ids }); refresh(); } catch (ex) { toast(ex.message, 'error'); } };
      $('.up', card)?.addEventListener('click', () => reorder(i - 1));
      $('.down', card)?.addEventListener('click', () => reorder(i + 1));
      const li = el('<li></li>'); li.append(card); list.append(li);
    });
    $('.g-compare', head).addEventListener('click', () => {
      const ids = $$('.cmp:checked', list).map((x) => x.value);
      if (ids.length !== 2) { toast('Tick exactly two chapters to compare', 'error'); return; }
      const [a, b] = ids.map((id) => chapters.find((c) => c.id === id)).sort((x, y) => x.date - y.date);
      const box = el(html`<div class="compare"><figure><figcaption>${fmtDay(a.date)}${a.caption ? ` · ${a.caption}` : ''}</figcaption></figure><figure><figcaption>${fmtDay(b.date)}${b.caption ? ` · ${b.caption}` : ''}</figcaption></figure></div>`);
      $$('figure', box)[0].prepend(mediaEl(p.id, a)); $$('figure', box)[1].prepend(mediaEl(p.id, b));
      modal(box, { title: 'Then and later', cls: 'modal-wide' });
    });
    wrap.replaceChildren(head, list);
    if (chapters.length) wrap.append(combineBlock(p, chapters.map((c) => ({ id: c.id, kind: c.mime.startsWith('image/') ? 'photo' : 'video', caption: [fmtDay(c.date), c.caption].filter(Boolean).join(' · '), seconds: c.duration || 3 })), { title: 'Recap video' }));
  };
  draw();
  const today = new Date().toISOString().slice(0, 10);
  body.append(el('<h2>Add a chapter</h2>'), contribForm(p, {
    kinds: ['photo', 'video'], label: 'Choose a photo or clip', maxSeconds: 60, draftKey, onDone: refresh,
    fields: html`<label class="field"><span>Date of this chapter</span><input type="date" class="ch-date" value="${today}" max="${today}"></label>`,
    extra: () => ({ date: new Date(`${$('.ch-date', body).value || today}T12:00:00`).getTime() }),
  }), wrap);
  body.append(el('<p class="muted small">New chapters are visible to the same people as this memory - never more.</p>'));
}

function renderMosaic(p, data, body, { draftKey, contributions }) {
  const mine = contributions.find((c) => c.mine);
  if (p.open) {
    const sec = el(html`<section class="my-answer"><h2>${mine ? 'Your response' : 'Add your response'}</h2><p class="muted small">Optional - take part only if you want. No location is needed.</p></section>`);
    sec.append(contribForm(p, { kinds: ['photo', 'video'], label: 'Choose a photo or clip', maxSeconds: data.limits.responseSeconds, onDone: refresh, draftKey }));
    body.append(sec);
  } else body.append(el('<p class="up-audience">Closed. Thank you to everyone who took part.</p>'));
  const grid = el('<div class="mosaic-grid" aria-label="Mosaic"></div>');
  for (const c of contributions) {
    const tile = el(html`<button class="mosaic-tile" aria-label="${c.author.displayName}${c.caption ? `: ${c.caption}` : ''}"></button>`);
    const m = mediaEl(p.id, c, { controls: false });
    tile.append(m, el(html`<span class="mt-name">${c.author.displayName}</span>`));
    tile.addEventListener('click', () => { const box = el('<div></div>'); box.append(contribCard(p, c, { canRemove: c.mine && p.open })); modal(box, { title: c.author.displayName, cls: 'modal-wide' }); });
    grid.append(tile);
  }
  body.append(el(html`<h2>Mosaic <small class="muted">(${contributions.length})</small></h2>`), grid);
  if (contributions.length) body.append(combineBlock(p, contributions.map((c) => ({ id: c.id, kind: c.mime.startsWith('image/') ? 'photo' : 'video', caption: c.author.displayName, seconds: c.duration || 3 })), { title: 'Montage', aspect: '1:1' }));
  if (p.isOwner && !p.finalized && !p.open) {
    const b = el('<button class="btn">Finalise</button>');
    b.addEventListener('click', async () => { try { await api.post(`/api/memories/${p.id}/finalize`); refresh(); } catch (ex) { toast(ex.message, 'error'); } });
    body.append(b);
  }
  body.append(consentBlock({ ...p, revealed: true }, data));
}

function renderFuture(p, data, body, { draftKey, contributions }) {
  const answers = [...contributions].sort((a, b) => a.createdAt - b.createdAt);
  const due = Date.now() >= p.revisitAt;
  const url = `${location.origin}/memories/${p.id}`;
  const reminder = el(html`<section class="future-reminder"><h2>Reminder</h2>
    <p>Revisit on <strong>${fmtDay(p.revisitAt)}</strong>. <span class="muted small">A reminder, not a secure time lock.</span></p>
    <div class="btn-row"><button class="btn f-ics">Add to my calendar</button><label class="field f-change"><span class="sr-only">New date</span><input type="date" value="${new Date(p.revisitAt).toISOString().slice(0, 10)}"></label><button class="btn btn-sm f-save">Change date</button></div></section>`);
  $('.f-ics', reminder).addEventListener('click', () => downloadReminder({ title: p.title, at: p.revisitAt, url }));
  $('.f-save', reminder).addEventListener('click', async () => {
    const v = $('.f-change input', reminder).value;
    try { await api.patch(`/api/memories/${p.id}`, { revisitAt: new Date(`${v}T09:00:00`).getTime() }); toast('Reminder changed', 'success'); refresh(); } catch (ex) { toast(ex.message, 'error'); }
  });
  if (!answers.length) {
    body.append(el('<h2>Your answer now</h2>'), contribForm(p, { kinds: ['video'], label: 'Choose a video', maxSeconds: 120, onDone: refresh, draftKey }), reminder);
  } else if (answers.length === 1 && !due) {
    body.append(el(html`<p class="up-audience">Your answer from ${fmtDay(answers[0].createdAt)} is saved privately. Come back on ${fmtDay(p.revisitAt)} - you'll answer again first, then see both.</p>`), reminder);
  } else if (answers.length === 1 && due) {
    body.append(el(html`<h2>It's time - answer again first</h2><p class="muted">Record your answer now. Your earlier answer appears after that.</p>`),
      contribForm(p, { kinds: ['video'], label: 'Choose a video', maxSeconds: 120, onDone: refresh, draftKey }));
  } else {
    const [then, now] = [answers[0], answers[answers.length - 1]];
    const box = el(html`<div class="compare then-now"><figure><figcaption><strong>Then</strong> · ${fmtDay(then.createdAt)}</figcaption></figure><figure><figcaption><strong>Now</strong> · ${fmtDay(now.createdAt)}</figcaption></figure></div>`);
    $$('figure', box)[0].prepend(mediaEl(p.id, then)); $$('figure', box)[1].prepend(mediaEl(p.id, now));
    body.append(el('<h2>Then and Now</h2>'), box, reminder);
  }
}
