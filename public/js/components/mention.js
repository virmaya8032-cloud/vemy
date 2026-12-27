// @mentions: type "@" in a caption, a Say, a message or a note, and the names of your people appear
// straight away (friends first, then anyone matching what you type). Tap one to put "@username " in.
import { api, store } from '../api.js';
import { html, el, avatar, hydrateAvatars } from '../ui.js';

let friendsP = null;
const friends = () => (friendsP ||= api.get('/api/messages-contacts').then((d) => d.items || []).catch(() => { friendsP = null; return []; }));
const SKIP_TYPES = ['email', 'password', 'url', 'number', 'search', 'tel', 'date', 'time', 'checkbox', 'radio', 'file', 'hidden', 'range', 'color'];
const SKIP_NAMES = ['username', 'email', 'password', 'title', 'link', 'url', 'q'];

let box = null; let field = null; let start = -1; let items = []; let pick = 0; let seq = 0;

function eligible(t) {
  if (!store.me || !t || t.readOnly || t.disabled || t.dataset.noMention !== undefined) return false;
  if (t.tagName === 'TEXTAREA') return true;
  return t.tagName === 'INPUT' && !SKIP_TYPES.includes(t.type) && !SKIP_NAMES.includes(t.name);
}
function close() { box?.remove(); box = null; field = null; items = []; }
function place() {
  if (!box || !field) return;
  const r = field.getBoundingClientRect();
  const below = innerHeight - r.bottom > 220 || r.top < 240;
  box.style.left = `${Math.max(8, Math.min(r.left, innerWidth - 288))}px`;
  box.style.width = `${Math.min(280, innerWidth - 16)}px`;
  if (below) { box.style.top = `${r.bottom + 4}px`; box.style.bottom = ''; } else { box.style.bottom = `${innerHeight - r.top + 4}px`; box.style.top = ''; }
}
function insert(u) {
  if (!field) return;
  const v = field.value; const end = field.selectionStart ?? v.length;
  const text = `@${u.username} `;
  field.value = v.slice(0, start) + text + v.slice(end);
  const at = start + text.length;
  field.setSelectionRange?.(at, at);
  field.dispatchEvent(new Event('input', { bubbles: true }));
  field.focus();
  close();
}
function render() {
  if (!items.length) { close(); return; }
  if (!box) {
    box = el('<div class="mention-pop" role="listbox" aria-label="People"></div>');
    box.addEventListener('pointerdown', (e) => e.preventDefault()); // keep the keyboard open
    box.addEventListener('click', (e) => { const b = e.target.closest('[data-i]'); if (b) insert(items[Number(b.dataset.i)]); });
    document.body.append(box);
  }
  box.replaceChildren(...items.map((u, i) => el(html`<button type="button" class="mention-item ${i === pick ? 'on' : ''}" role="option" aria-selected="${i === pick}" data-i="${i}">${avatar(u, 28)}<span><strong>${u.displayName}</strong><small>@${u.username}</small></span></button>`)));
  hydrateAvatars(box);
  place();
}
async function update(t) {
  const v = t.value; const caret = t.selectionStart ?? v.length;
  const m = /(^|[\s(])@([\w.]{0,30})$/.exec(v.slice(0, caret));
  if (!m) { if (field === t) close(); return; }
  field = t; start = caret - m[2].length - 1;
  const q = m[2].toLowerCase(); const my = ++seq;
  const mine = (await friends()).filter((u) => !q || u.username.toLowerCase().startsWith(q) || u.displayName.toLowerCase().includes(q));
  let more = [];
  if (q) more = await api.get(`/api/search/suggest?q=${encodeURIComponent(q)}`).then((d) => (d.items || []).filter((x) => x.kind === 'user').map((x) => ({ id: x.text, username: x.text, displayName: x.displayName, avatarUrl: x.avatarUrl }))).catch(() => []);
  if (my !== seq || field !== t) return;
  const seen = new Set();
  items = [...mine, ...more].filter((u) => !seen.has(u.username) && seen.add(u.username)).slice(0, 8);
  pick = 0;
  render();
}

/** Turn on @mention suggestions for every text box in the app (called once). */
export function startMentions() {
  document.addEventListener('input', (e) => { if (eligible(e.target)) update(e.target); }, true);
  document.addEventListener('focusout', (e) => { if (e.target === field) setTimeout(() => { if (document.activeElement !== field) close(); }, 150); }, true);
  document.addEventListener('keydown', (e) => {
    if (!box || e.target !== field) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); pick = (pick + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length; render(); } else if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); insert(items[pick]); } else if (e.key === 'Escape') close();
  }, true);
  addEventListener('resize', place);
  addEventListener('scroll', place, true);
}
