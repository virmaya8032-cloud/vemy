// Interactive Story Points on a video page: markers at chosen moments (and positions) that open an extra
// photo, caption, voice note or related video. Opening one pauses the video. A plain list offers the
// same content without tapping on the video. Attachments are readable by exactly the people who can
// see the video (firestore.rules), and deleted/unavailable ones are labelled as such.
import { api, store } from '../api.js';
import { html, el, $, $$, modal, toast, fmtTime } from '../ui.js';
import { icons } from '../icons.js';
import { protectedUrl, recordMedia, chooseFile, shrinkPhoto } from './media-tools.js';

const KIND_LABEL = { photo: 'Photo', caption: 'Note', voice: 'Voice note', video: 'Related video' };

export async function attachStoryPoints(node, getVideo, media) {
  const v = getVideo();
  let data;
  try { data = await api.get(`/api/videos/${v.id}/points`); } catch { return; }
  if (!data.items.length && !data.canEdit) return;
  const stage = $('.vstage', node);
  const bar = $('.v-bar', node);
  const pins = [];
  for (const pt of data.items) {
    // a tick on the progress bar...
    if (bar && v.duration) { const tk = el('<span class="sp-tick" aria-hidden="true"></span>'); tk.style.left = `${Math.min(100, (pt.t / v.duration) * 100)}%`; bar.append(tk); }
    // ...and a pin on the picture around its moment
    const pin = el(html`<button class="sp-pin" hidden aria-label="${KIND_LABEL[pt.kind]} at ${fmtTime(pt.t)}${pt.caption ? `: ${pt.caption}` : ''}">${icons.pin}</button>`);
    pin.style.left = `${pt.x}%`; pin.style.top = `${pt.y}%`;
    pin.addEventListener('click', (e) => { e.stopPropagation(); openPoint(pt); });
    stage.append(pin);
    pins.push([pt, pin]);
  }
  media.addEventListener('timeupdate', () => {
    for (const [pt, pin] of pins) pin.hidden = Math.abs(media.currentTime - pt.t) > 2;
  });
  function openPoint(pt) {
    media.pause();
    const box = el(html`<div class="sp-box"><p class="small muted">${KIND_LABEL[pt.kind]} · at ${fmtTime(pt.t)}</p><div class="sp-content"></div>${pt.caption && pt.kind !== 'caption' ? html`<p>${pt.caption}</p>` : ''}</div>`);
    const content = $('.sp-content', box);
    if (pt.kind === 'caption') content.append(el(html`<p class="sp-note">${pt.caption}</p>`));
    else if (pt.kind === 'video') {
      content.append(pt.related?.available
        ? el(html`<a class="btn" href="/@${pt.related.username}/video/${pt.related.id}">${icons.play16} Open related video${pt.related.caption ? `: ${pt.related.caption}` : ''}</a>`)
        : el('<p class="muted">This related video is not available - it was deleted, or you do not have access to it.</p>'));
    } else {
      content.append(el('<div class="spinner" aria-label="Loading"></div>'));
      protectedUrl(`/api/videos/${v.id}/points/${pt.id}/media`).then((u) => {
        content.replaceChildren(pt.kind === 'photo' ? el(html`<img src="${u}" alt="${pt.caption || 'Attached photo'}">`) : el(html`<audio src="${u}" controls autoplay></audio>`));
      }).catch(() => content.replaceChildren(el('<p class="muted">This attachment was removed or is not available.</p>')));
    }
    if (data.canEdit) {
      const del = el('<button class="btn btn-sm btn-danger">Remove this story point</button>');
      del.addEventListener('click', async () => { try { await api.del(`/api/videos/${v.id}/points/${pt.id}`); m.close(); toast('Removed', 'success'); location.reload(); } catch (ex) { toast(ex.message, 'error'); } });
      box.append(del);
    }
    const m = modal(box, { title: 'Story point', cls: 'modal-wide' });
  }
  // list-based alternative (and the creator's add button), below the video
  const panel = el(html`<section class="sp-panel" aria-label="Story points">
    <h2>Story points <small class="muted">(${data.items.length})</small></h2>
    <ol class="sp-list">${data.items.map((pt) => html`<li><button class="link-btn sp-item" data-id="${pt.id}">${fmtTime(pt.t)} · ${KIND_LABEL[pt.kind]}${pt.caption ? ` - ${pt.caption}` : ''}${pt.kind === 'video' && !pt.related?.available ? ' (unavailable)' : ''}</button></li>`)}</ol>
    ${data.canEdit ? html`<button class="btn btn-sm sp-add">${icons.pin} Add story point at current time</button>` : ''}
  </section>`);
  for (const b of $$('.sp-item', panel)) b.addEventListener('click', () => { const pt = data.items.find((x) => x.id === b.dataset.id); media.currentTime = pt.t; openPoint(pt); });
  $('.sp-add', panel)?.addEventListener('click', () => addPoint(v, media));
  node.after(panel);
}

function addPoint(v, media) {
  media.pause();
  const t = Math.round(media.currentTime * 10) / 10;
  const form = el(html`<form class="form sp-form">
    <p class="muted small">At ${fmtTime(t)}. Attachments can be seen by exactly the people who can see this video.</p>
    <label class="field"><span>Attach</span><select name="kind"><option value="caption">A note</option><option value="photo">A photo</option><option value="voice">A voice note</option><option value="video">A related video</option></select></label>
    <label class="field"><span>Note / caption</span><input name="caption" maxlength="300"></label>
    <label class="field sp-rel" hidden><span>Link to the related video</span><input name="rel" placeholder="https://…/video/…"></label>
    <div class="btn-row sp-file" hidden><button type="button" class="btn sp-choose">Choose photo</button><button type="button" class="btn sp-rec">${icons.mic} Record voice</button><span class="small muted sp-picked"></span></div>
    <div class="field-row"><label class="field"><span>Across (%)</span><input type="number" name="x" min="0" max="100" value="50"></label><label class="field"><span>Down (%)</span><input type="number" name="y" min="0" max="100" value="40"></label></div>
    <div class="progress" hidden><div class="progress-bar"></div><span class="progress-label"></span></div>
    <p class="form-error" role="alert" hidden></p>
    <div class="btn-row end"><button class="btn btn-primary">Add</button></div></form>`);
  let blob = null;
  const sync = () => {
    const k = form.kind.value;
    $('.sp-rel', form).hidden = k !== 'video';
    $('.sp-file', form).hidden = !['photo', 'voice'].includes(k);
    $('.sp-choose', form).hidden = k !== 'photo';
    $('.sp-rec', form).hidden = k !== 'voice';
  };
  form.kind.addEventListener('change', () => { blob = null; $('.sp-picked', form).textContent = ''; sync(); });
  sync();
  $('.sp-choose', form).addEventListener('click', async () => { const f = await chooseFile('image/jpeg,image/png,image/webp'); if (f) { blob = await shrinkPhoto(f); $('.sp-picked', form).textContent = `${(blob.size / 1024).toFixed(0)} KB ready`; } });
  $('.sp-rec', form).addEventListener('click', async () => { const b = await recordMedia({ kind: 'audio', maxSeconds: 120 }); if (b) { blob = b; $('.sp-picked', form).textContent = 'Voice note ready'; } });
  const m = modal(form, { title: 'Add a story point' });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('.form-error', form);
    const k = form.kind.value;
    const body = { kind: k, t, x: Number(form.x.value), y: Number(form.y.value), caption: form.caption.value, relatedVideoId: form.rel.value.trim() };
    if (['photo', 'voice'].includes(k)) {
      if (!blob) { err.textContent = k === 'photo' ? 'Choose a photo.' : 'Record a voice note.'; err.hidden = false; return; }
      body.bytes = new Uint8Array(await blob.arrayBuffer()); body.mime = blob.type;
      const prog = $('.progress', form); prog.hidden = false;
      body.onProgress = (f) => { $('.progress-bar', form).style.width = `${Math.round(f * 100)}%`; };
    }
    try { await api('POST', `/api/videos/${v.id}/points`, body); m.close(); toast('Story point added', 'success'); location.reload(); } catch (ex) { err.textContent = ex.message; err.hidden = false; }
  });
  void store;
}
