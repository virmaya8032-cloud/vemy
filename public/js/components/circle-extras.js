// Circle videos only: Voice Reply (short voice notes under the video) and Who's in it (tag Circle members).
import { api, store } from '../api.js';
import { html, el, $, avatar, hydrateAvatars, toast, modal, fmtTime, timeAgo } from '../ui.js';
import { icons } from '../icons.js';
import { ensureLogin } from './auth.js';
import { recordMedia, mediaDuration } from './media-tools.js';
import { videoGrid } from './grid.js';

// One shared audio context for voice notes: the sound is decoded once, so play and replay start at once
// (an <audio> tag on a recorded WebM has no length or index, so it is slow to start and to replay on phones).
let actx = null;
const audioCtx = () => { if (!actx) { const A = window.AudioContext || window.webkitAudioContext; actx = A ? new A() : null; } return actx; };
let playing = null; // the voice note playing now (only one at a time)

/** A small player for one voice note: tap to play, tap again to stop, replay is instant. */
function voicePlayer(bytes, mime, duration) {
  const p = el(html`<div class="vr-player"><button type="button" class="icon-btn vr-play" aria-label="Play voice reply"><span class="vr-i-play">${icons.play}</span><span class="vr-i-stop" hidden>${icons.pause}</span></button>
    <div class="vr-bar" aria-hidden="true"><i></i></div><small class="muted vr-t">${fmtTime(duration || 0)}</small></div>`);
  const btn = $('.vr-play', p); const bar = $('.vr-bar i', p); const tEl = $('.vr-t', p);
  let buf = null; let decoding = null; let src = null; let t0 = 0; let raf = 0; let fallback = null;
  const decode = () => {
    if (buf || decoding) return decoding;
    const ac = audioCtx();
    if (!ac) return Promise.reject(new Error('no audio'));
    const copy = bytes.slice ? bytes.slice(0) : new Uint8Array(bytes);
    decoding = new Promise((ok, no) => ac.decodeAudioData(copy.buffer || copy, ok, no)).then((b) => { buf = b; return b; });
    return decoding;
  };
  const ui = (on) => { $('.vr-i-play', btn).hidden = on; $('.vr-i-stop', btn).hidden = !on; btn.setAttribute('aria-label', on ? 'Stop' : 'Play voice reply'); p.classList.toggle('on', on); };
  const tick = () => {
    const ac = audioCtx(); const d = buf?.duration || duration || 1;
    const at = Math.min(d, ac.currentTime - t0);
    bar.style.width = `${(at / d) * 100}%`; tEl.textContent = fmtTime(at);
    raf = requestAnimationFrame(tick);
  };
  const stop = () => {
    cancelAnimationFrame(raf);
    if (src) { src.onended = null; try { src.stop(); } catch { /* already stopped */ } src = null; }
    if (fallback) fallback.pause();
    bar.style.width = '0%'; tEl.textContent = fmtTime(buf?.duration || duration || 0); ui(false);
    if (playing === ctl) playing = null;
  };
  const ctl = { stop, decode, url: null };
  btn.addEventListener('click', async () => {
    if (p.classList.contains('on')) { stop(); return; }
    playing?.stop(); playing = ctl; ui(true);
    try {
      const ac = audioCtx();
      if (ac.state === 'suspended') ac.resume();
      const b = await decode();
      if (playing !== ctl) return;
      src = ac.createBufferSource(); src.buffer = b; src.connect(ac.destination);
      src.onended = stop; t0 = ac.currentTime; src.start(); tick();
    } catch {
      // this phone can't decode it here: play it the ordinary way
      if (!fallback) { ctl.url = URL.createObjectURL(new Blob([bytes], { type: mime })); fallback = new Audio(ctl.url); fallback.onended = stop; }
      fallback.currentTime = 0; fallback.play().catch(() => stop());
    }
  });
  p.voice = ctl;
  return p;
}

/** Voice replies: listen, record (≤15 s), remove your own. */
export async function openVoiceReplies(v) {
  if (!(await ensureLogin())) return;
  const box = el(html`<div class="voice-box"><p class="small muted">Reply with your voice - up to 15 seconds. Only this Circle can hear it.</p>
    <button type="button" class="btn btn-primary btn-block vr-rec">${icons.mic} Record a voice reply</button>
    <ul class="vr-list"><li><div class="spinner" aria-label="Loading"></div></li></ul></div>`);
  const m = modal(box, { title: 'Voice replies' });
  const players = [];
  const list = $('.vr-list', box);
  const row = (it) => {
    const pl = voicePlayer(it.audio, it.mime, it.duration);
    players.push(pl.voice);
    const li = el(html`<li class="vr-item">${avatar(it.by, 36)}<div class="vr-main"><p><strong>${it.by.displayName}</strong> <small class="muted vr-when">${timeAgo(it.createdAt)}</small></p></div>${it.canDelete ? html`<button class="icon-btn vr-del" aria-label="Remove voice reply">${icons.trash}</button>` : ''}</li>`);
    $('.vr-main', li).append(pl);
    $('.vr-del', li)?.addEventListener('click', async () => {
      if (!li.dataset.id) return; // still sending
      li.hidden = true; pl.voice.stop(); // gone at once; back if the server says no
      try { await api.del(`/api/videos/${v.id}/voices/${li.dataset.id}`); li.remove(); if (!$('.vr-item', list)) showEmpty(); toast('Removed'); } catch (ex) { li.hidden = false; toast(ex.message, 'error'); }
    });
    if (it.id) li.dataset.id = it.id;
    return li;
  };
  const showEmpty = () => list.replaceChildren(el('<li class="empty small vr-empty">No voice replies yet. Be the first!</li>'));
  // newest 10 first; "Show more" fetches the next 10 (each voice note carries its sound)
  async function load(cursor = 0) {
    let items; let hasMore = false; let next = 0;
    try { ({ items, hasMore, cursor: next } = await api.get(`/api/videos/${v.id}/voices${cursor ? `?cursor=${cursor}` : ''}`)); } catch (ex) {
      if (cursor) { toast(ex.message, 'error'); return; }
      list.replaceChildren(el(html`<li class="form-error">${ex.message}</li>`)); return;
    }
    $('.vr-more', list)?.remove();
    if (!cursor && !items.length) { if (!$('.vr-item', list)) showEmpty(); return; }
    const rows = items.map(row);
    rows.forEach((li) => li.querySelector('.vr-player')?.voice.decode()?.catch(() => {})); // ready to play at the first tap
    if (cursor) list.append(...rows);
    else { const mine = [...list.querySelectorAll('.vr-item.sending')]; list.replaceChildren(...mine, ...rows); }
    if (hasMore) {
      const more = el(html`<li class="vr-more"><button type="button" class="btn btn-sm btn-block">Show more</button></li>`);
      $('button', more).addEventListener('click', (e) => { e.currentTarget.disabled = true; load(next); });
      list.append(more);
    }
    hydrateAvatars(list);
  }
  $('.vr-rec', box).addEventListener('click', async () => {
    const blob = await recordMedia({ kind: 'audio', maxSeconds: 15, title: 'Voice reply' });
    if (!blob) return;
    if (blob.size > 300_000) { toast('That recording is too big. Keep it under 15 seconds.', 'error'); return; }
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const mime = (blob.type || 'audio/webm').split(';')[0];
    const duration = Math.min(blob.seconds || (await mediaDuration(blob)) || 1, 15);
    // shown in the list straight away (you can play it), sent in the background
    const me = store.me || {};
    const li = row({ by: me, audio: bytes, mime, duration, createdAt: Date.now(), canDelete: true });
    li.classList.add('sending');
    $('.vr-empty', list)?.remove();
    list.prepend(li); hydrateAvatars(li);
    li.querySelector('.vr-player')?.voice.decode()?.catch(() => {});
    try {
      const r = await api.post(`/api/videos/${v.id}/voices`, { audio: bytes, mime, duration });
      li.dataset.id = r.id; li.classList.remove('sending');
    } catch (ex) {
      li.querySelector('.vr-player')?.voice.stop(); li.remove();
      if (!$('.vr-item', list)) showEmpty();
      toast(ex.message, 'error');
    }
  });
  load();
  const close = m.close;
  m.close = () => { players.forEach((p) => { p.stop(); if (p.url) URL.revokeObjectURL(p.url); }); close(); };
}

/** Who's in it: see who is tagged, tag Circle members (the poster) or yourself, see someone's videos. */
export async function openWhosIn(v) {
  if (!(await ensureLogin())) return;
  const box = el(html`<div class="who-box"><div class="spinner" aria-label="Loading"></div></div>`);
  const m = modal(box, { title: "Who's in this video" });
  async function load() {
    let d;
    try { d = await api.get(`/api/videos/${v.id}/tags`); } catch (ex) { box.replaceChildren(el(html`<p class="form-error">${ex.message}</p>`)); return; }
    const taggedIds = new Set(d.tagged.map((p) => p.id));
    const tagged = el(html`<div><h3 class="small muted">In this video</h3><ul class="who-list">${d.tagged.length ? '' : html`<li class="empty small">Nobody tagged yet.</li>`}</ul></div>`);
    for (const p of d.tagged) {
      const li = el(html`<li class="who-row"><button type="button" class="who-open">${avatar(p, 36)}<span><strong>${p.displayName}</strong><small class="muted">See all their videos in this Circle</small></span></button>
        ${p.canRemove ? html`<button class="link-btn small who-del">Remove</button>` : ''}</li>`);
      $('.who-open', li).addEventListener('click', () => personVideos(d.circleId, p));
      $('.who-del', li)?.addEventListener('click', async () => { try { await api.del(`/api/videos/${v.id}/tags/${p.id}`); load(); } catch (ex) { toast(ex.message, 'error'); } });
      $('.who-list', tagged).append(li);
    }
    const add = el(html`<div class="who-add"><h3 class="small muted">${d.canTagOthers ? 'Tag people from the Circle' : 'Are you in this video?'}</h3><div class="chips"></div></div>`);
    const candidates = d.canTagOthers ? d.members : d.members.filter((p) => p.id === store.uid);
    for (const p of candidates.filter((x) => !taggedIds.has(x.id))) {
      const b = el(html`<button type="button" class="chip">+ ${p.id === store.uid ? 'Me' : p.displayName}</button>`);
      b.addEventListener('click', async () => { b.disabled = true; try { await api.post(`/api/videos/${v.id}/tags`, { uid: p.id }); load(); } catch (ex) { toast(ex.message, 'error'); b.disabled = false; } });
      $('.chips', add).append(b);
    }
    if (!$('.chips', add).children.length) $('.chips', add).append(el('<span class="small muted">Everyone is tagged.</span>'));
    box.replaceChildren(tagged, add);
    hydrateAvatars(box);
  }
  async function personVideos(circleId, p) {
    m.close();
    const wrap = el(html`<div class="who-videos"><div class="spinner" aria-label="Loading"></div></div>`);
    modal(wrap, { title: `${p.displayName} in this Circle` });
    try {
      const { items } = await api.get(`/api/circles/${circleId}/people/${p.id}/videos`);
      wrap.replaceChildren(items.length ? videoGrid(items, { metric: 'views' }) : el('<p class="empty small">No other videos yet.</p>'));
    } catch (ex) { wrap.replaceChildren(el(html`<p class="form-error">${ex.message}</p>`)); }
  }
  load();
}
