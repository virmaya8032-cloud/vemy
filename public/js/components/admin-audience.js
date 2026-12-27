// Admin: set who can watch any post - Public, Fans, Circle (one of the owner's Circles) or Only me.
import { api } from '../api.js';
import { html, el, $$, modal } from '../ui.js';

export const AUD_NAMES = { public: 'Public', followers: 'Fans', circle: 'Circle', private: 'Only me' };

/** Ask which of the owner's Circles (resolves null when closed). Returns the only one straight away. */
export async function pickOwnersCircle(ownerId, ownerName, current) {
  const { items } = await api.get(`/api/admin/users/${encodeURIComponent(ownerId)}/circles`);
  if (!items.length) throw new Error(`@${ownerName || 'this person'} is not in any Circle.`);
  if (items.length === 1) return items[0].id;
  return new Promise((resolve) => {
    let chosen = null;
    const box = el(html`<div class="form circle-pick"><p class="small muted">Which of @${ownerName || '?'}'s Circles can watch it?</p>
      ${items.map((x) => html`<button type="button" class="btn btn-block" data-id="${x.id}">${x.name}${x.id === current ? ' (now)' : ''}</button>`)}</div>`);
    const m = modal(box, { title: 'Choose a Circle', onClose: () => resolve(chosen) });
    for (const b of $$('[data-id]', box)) b.addEventListener('click', () => { chosen = b.dataset.id; m.close(); });
  });
}

/** Does this change move the file (Public <-> the others)? */
export const moves = (storageFs, to) => (storageFs ? to === 'public' : to !== 'public' && to !== 'private');

/** Set it. onProgress(0..1) while a file moves. Resolves with { privacy, video }. */
export async function setAudience(id, to, { ownerId, ownerName, circleId, onProgress } = {}) {
  let cid = null;
  if (to === 'circle') {
    cid = await pickOwnersCircle(ownerId, ownerName, circleId);
    if (!cid) return null; // closed without choosing
  }
  return api.post(`/api/admin/videos/${id}/audience`, { privacy: to, circleId: cid, onProgress });
}
