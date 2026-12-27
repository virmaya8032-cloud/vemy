// Drafts of video posts, kept on this device (IndexedDB) until they are posted or deleted.
// A video made or edited in Vemy (editor, camera, Voice, Hum, Photos to Video) is saved here straight away,
// so leaving the Upload page, a failed upload or closing the app never loses it.
//   post:{uid}:{id}     - the files: { file, source } (written only when the video changes)
//   postinfo:{uid}:{id} - caption, audience and the other choices, plus a small cover picture (written often)
import { saveDraft, loadDraft, clearDraft, listDrafts } from './media-tools.js';
import { html, el, $, toast, timeAgo } from '../ui.js';
import { icons } from '../icons.js';

const fileKey = (uid, id) => `post:${uid}:${id}`;
const infoKey = (uid, id) => `postinfo:${uid}:${id}`;

export const newDraftId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** Save the video (and its unedited original, for editing again). true = saved. */
export async function savePostFiles(uid, id, { file, source = null, edited = false }) {
  return !!(await saveDraft(fileKey(uid, id), { file, name: file.name || 'video.mp4', type: file.type || 'video/mp4', source, edited }));
}
/** Save the caption, audience, cover ... (no video bytes, so it is quick). */
export async function savePostInfo(uid, id, info) {
  return !!(await saveDraft(infoKey(uid, id), info));
}
/** One draft: { id, file, source, edited, info } or null. */
export async function getPostDraft(uid, id) {
  const [f, info] = await Promise.all([loadDraft(fileKey(uid, id)), loadDraft(infoKey(uid, id))]);
  if (!f?.file) return null;
  const file = f.file instanceof File ? f.file : new File([f.file], f.name || 'video.mp4', { type: f.type || f.file.type || 'video/mp4' });
  return { id, file, source: f.source || null, edited: !!f.edited, info: info || {}, savedAt: Math.max(f.savedAt || 0, info?.savedAt || 0) };
}
export async function deletePostDraft(uid, id) {
  await Promise.all([clearDraft(fileKey(uid, id)), clearDraft(infoKey(uid, id))]);
}
/** All my drafts, newest first: [{ id, info, size, savedAt }]. */
export async function listPostDrafts(uid) {
  const [files, infos] = await Promise.all([listDrafts(`post:${uid}:`), listDrafts(`postinfo:${uid}:`)]);
  const byId = new Map(infos.map(({ key, value }) => [key.slice(`postinfo:${uid}:`.length), value]));
  return files.filter(({ value }) => value?.file).map(({ key, value }) => {
    const id = key.slice(`post:${uid}:`.length);
    const info = byId.get(id) || {};
    return { id, info, size: value.file.size || 0, savedAt: Math.max(value.savedAt || 0, info.savedAt || 0) };
  }).sort((a, b) => b.savedAt - a.savedAt);
}

/** "Drafts" list: Continue opens the draft, Delete removes it. Empty (hidden) when there are none. */
export function draftsSection(uid, { onOpen, title = 'Drafts' } = {}) {
  const box = el(html`<section class="drafts" hidden aria-label="${title}"><h2>${title} <small class="muted dr-count"></small></h2>
    <p class="muted small">Saved on this phone only, until you post or delete them.</p><ul class="dr-list"></ul></section>`);
  const urls = [];
  async function render() {
    urls.splice(0).forEach((u) => URL.revokeObjectURL(u));
    const items = await listPostDrafts(uid).catch(() => []);
    box.hidden = !items.length;
    $('.dr-count', box).textContent = items.length ? `(${items.length})` : '';
    $('.dr-list', box).replaceChildren(...items.map((d) => {
      const cover = d.info.cover instanceof Blob ? URL.createObjectURL(d.info.cover) : '';
      if (cover) urls.push(cover);
      const caption = (d.info.caption || '').trim();
      const li = el(html`<li class="dr-item">
        ${cover ? html`<img class="dr-cover" src="${cover}" alt="">` : html`<span class="dr-cover dr-nocover" aria-hidden="true">${icons.play || ''}</span>`}
        <div class="dr-main"><strong>${caption ? caption.slice(0, 80) : 'Untitled video'}</strong>
          <small class="muted">Saved ${timeAgo(d.savedAt)} · ${(d.size / 1048576).toFixed(1)} MB</small></div>
        <button type="button" class="btn btn-primary btn-sm dr-open">Continue</button>
        <button type="button" class="icon-btn dr-del" aria-label="Delete draft">${icons.trash}</button></li>`);
      $('.dr-open', li).addEventListener('click', () => onOpen(d.id));
      $('.dr-del', li).addEventListener('click', async () => {
        if (!confirm('Delete this draft? The video in it will be gone from this phone.')) return;
        await deletePostDraft(uid, d.id);
        toast('Draft deleted');
        render();
      });
      return li;
    }));
  }
  render();
  box.refresh = render;
  box.dispose = () => urls.forEach((u) => URL.revokeObjectURL(u));
  return box;
}
