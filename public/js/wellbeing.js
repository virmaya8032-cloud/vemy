// Time and well-being. While you're logged in, the reminder choice and today's time are saved to your
// account, so every device adds to the same total. Each device reports what it counted every 5 minutes
// (and when the app is hidden), which keeps writes low on the free plan. Logged out: this device only.
import { el, html, modal } from './ui.js';

const LIMIT_KEY = 'vemy-break-minutes';
const PENDING_KEY = 'vemy-use-pending';
const TICK = 30_000;
const FLUSH_EVERY = 5 * 60_000;
const CHOICES = [15, 30, 45, 60, 90];
const read = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const write = (k, v) => { try { localStorage.setItem(k, v); } catch { /* storage unavailable */ } };
/** Local calendar day, e.g. 2026-10-28. */
export const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const api = async () => (await import('./api.js'));

let serverMs = 0; // today's total from the account, as last seen
let serverDay = '';
function pending() { try { const p = JSON.parse(read(PENDING_KEY) || 'null'); return p && p.day === today() ? p.ms : 0; } catch { return 0; } }
function setPending(ms) { write(PENDING_KEY, JSON.stringify({ day: today(), ms })); }

/** Minutes after which to suggest a break (0 = off). */
export function breakMinutes() { const n = Number(read(LIMIT_KEY)); return CHOICES.includes(n) ? n : 0; }
/** Save the reminder choice: on this device now, and to the account when logged in. */
export async function setBreakMinutes(n) {
  write(LIMIT_KEY, String(n || 0));
  sinceBreak = 0;
  const { api: call, store } = await api();
  if (store.me) await call('PATCH', '/api/me/settings', { breakMinutes: n || 0 });
}
/** Minutes used today: the account total (all devices) plus what this device hasn't reported yet. */
export async function minutesToday() {
  const { api: call, store } = await api();
  if (store.me) {
    try { const r = await call('GET', `/api/me/usage?day=${today()}`); serverMs = r.ms; serverDay = today(); } catch { /* show what we have */ }
  }
  return Math.round(((serverDay === today() ? serverMs : 0) + pending()) / 60000);
}

async function flush() {
  const ms = pending();
  if (!ms) return;
  const { api: call, store } = await api();
  if (!store.me) return;
  const day = today();
  setPending(0); // claim it first, so two flushes can't send the same minutes
  try { const r = await call('POST', '/api/me/usage', { day, ms }); serverMs = r.ms; serverDay = day; } catch { setPending(pending() + ms); }
}

let sinceBreak = 0;
let open = false;
let lastFlush = Date.now();
export async function startWellbeing() {
  // the reminder choice follows the account (fetched once, after sign-in has finished)
  let synced = '';
  const sync = async () => {
    try {
      const { api: call, store } = await api();
      if (!store.me || synced === store.me.id) return;
      synced = store.me.id;
      const s = await call('GET', '/api/me/settings');
      write(LIMIT_KEY, String(s.breakMinutes || 0));
    } catch { synced = ''; }
  };
  setTimeout(sync, 3000);
  addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });
  addEventListener('pagehide', () => { flush(); });
  setInterval(() => {
    if (document.visibilityState !== 'visible') return;
    sync();
    setPending(pending() + TICK);
    if (Date.now() - lastFlush >= FLUSH_EVERY) { lastFlush = Date.now(); flush(); }
    sinceBreak += TICK;
    const limit = breakMinutes();
    if (limit && !open && sinceBreak >= limit * 60000) {
      open = true;
      sinceBreak = 0;
      const box = el(html`<div class="break-box"><p>You've been on Vemy for <strong>${limit} minutes</strong>. A short break is good for your eyes and mind.</p>
        <p class="small muted">Change or turn off this reminder in Settings and privacy → Time and well-being.</p>
        <div class="btn-row end"><button class="btn btn-primary bb-ok">OK</button></div></div>`);
      const m = modal(box, { title: 'Time for a break?', onClose: () => { open = false; } });
      box.querySelector('.bb-ok').addEventListener('click', () => m.close());
    }
  }, TICK);
}
