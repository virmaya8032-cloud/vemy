import { api, store } from '../api.js';

// "How many people use Vemy": totals only (no names), kept for 10 minutes so it costs almost nothing.
const KEY = 'vemy-stats';
const KEEP = 10 * 60_000;
let pending = null;
const fmt = (n) => Number(n || 0).toLocaleString('en-US');

export function getStats() {
  try { const s = JSON.parse(localStorage.getItem(KEY) || 'null'); if (s && Date.now() - s.at < KEEP) return Promise.resolve(s); } catch { /* private mode */ }
  return (pending ??= api.get('/api/stats').then((s) => {
    if (s.users != null) try { localStorage.setItem(KEY, JSON.stringify({ ...s, at: Date.now() })); } catch { /* private mode */ }
    return s;
  }).finally(() => { pending = null; }));
}

/** "1,234 users · 56 active today" */
export const statsText = (s) => (s?.users == null ? '' : `${fmt(s.users)} ${s.users === 1 ? 'user' : 'users'}${s.activeToday != null ? ` · ${fmt(s.activeToday)} active today` : ''}`);

/** Fill every [data-user-stats] inside root (quietly does nothing if the numbers can't be read). */
export function fillStats(root = document) {
  const els = [...root.querySelectorAll('[data-user-stats]')];
  if (!els.length) return;
  getStats().then((s) => { const t = statsText(s); for (const e of els) { e.textContent = t ? `👥 ${t}` : ''; e.hidden = !t; } }).catch(() => {});
}

/**
 * Once a day (Malaysia time) per device: count me as active today. The day is remembered only after it was
 * really saved, so being offline, or opening Vemy just after midnight, doesn't lose the day: it tries again.
 */
const RETRY = 15 * 60_000;
const done = new Map(); // person -> day saved (also when this phone won't keep localStorage)
let nextTry = 0; let triedFor = null; let timer = 0;
export function markActive() {
  const id = store.me?.id;
  if (!id) return;
  const day = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  const key = `vemy-active-${id}`;
  if (done.get(id) === day) return;
  try { if (localStorage.getItem(key) === day) return; } catch { /* private mode */ }
  if (triedFor === id && Date.now() < nextTry) return;
  triedFor = id; nextTry = Date.now() + RETRY;
  const again = () => { clearTimeout(timer); timer = setTimeout(markActive, RETRY + 1000); };
  api.post('/api/me/active').then((r) => {
    if (!r.marked) { again(); return; }
    done.set(id, day);
    try { localStorage.setItem(key, day); localStorage.removeItem(KEY); } catch { /* private mode */ }
  }).catch(again);
}

export { fmt as fmtUsers };
