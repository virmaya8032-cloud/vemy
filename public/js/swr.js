// "Show the last copy now, refresh it in the background" for pages people open again and again
// (Circles, a Circle, Play). The copy lives in memory for this tab only and belongs to the signed-in account.
import { api, store } from './api.js';

const cache = new Map();
const keyOf = (url) => `${store.uid || '-'}|${url}`;

/** Fetch `url`; also returns the last copy (if any) and whether the new one differs from it. */
export function swr(url) {
  const old = cache.get(keyOf(url));
  const fresh = api.get(url).then((d) => { cache.set(keyOf(url), d); return d; });
  fresh.catch(() => {}); // a page that never reads it (e.g. Circle not found) shouldn't report an error
  return { hit: old ? structuredClone(old) : null, fresh, changed: (d) => JSON.stringify(d) !== JSON.stringify(old) };
}
/** Get a copy ready ahead of time (no-op when one is already there). */
export function prefetch(url) {
  if (!store.uid || cache.has(keyOf(url))) return;
  api.get(url).then((d) => cache.set(keyOf(url), d)).catch(() => {});
}
/** Forget a page's copy after a change made in the app (e.g. a new Circle). */
export function forget(prefix) { for (const k of cache.keys()) if (k.split('|')[1].startsWith(prefix)) cache.delete(k); }

// a change made in the app (new Circle, invite, room, ...) drops the copies, so pages show it at once
// (only changes to Circles, invitations, Play rooms and memories affect these pages)
api.changeHandlers.add((url) => { if (/^\/api\/(circles|invites|play|memories)\b/.test(url)) cache.clear(); });
