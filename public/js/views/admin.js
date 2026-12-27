import { api, store } from '../api.js';
import { html, el, $, $$, fmtCount, timeAgo, toast, modal, copyText } from '../ui.js';
import { refresh, navigate } from '../router.js';
import { loginRequired } from './upload.js';

const REASON_LABELS = {
  spam: 'Spam or scam', harassment: 'Harassment', hate: 'Hate speech', violence: 'Violence', sexual: 'Sexual content',
  minor_safety: 'Child safety', self_harm: 'Self-harm', misinformation: 'False information', intellectual_property: 'Intellectual property', copyright: 'Copyright notice', other: 'Other',
};
const ACTION_LABELS = {
  hide_video: 'Hid video', unhide_video: 'Restored video', delete_video: 'Deleted video',
  hide_comment: 'Hid comment', unhide_comment: 'Restored comment', delete_comment: 'Deleted comment',
  suspend_user: 'Suspended account', unsuspend_user: 'Lifted suspension', dismiss_reports: 'Dismissed reports',
  reset_link: 'Created password reset link', copyright_remove: 'Removed video (copyright)', guidelines_remove: 'Removed post + strike (guidelines)', safety_suspend: 'Child safety: suspended, evidence kept', counter_restore: 'Restored video (counter notice)', counter_reject: 'Kept video down (counter notice)',
  verify_user: 'Gave Verified', unverify_user: 'Took Verified away', clear_strikes: 'Removed strikes', reset_avatar: 'Removed profile photo', check_ok: 'Unsure post looked at: OK', announce: 'Sent an announcement',
};
const TABS = [['dash', 'Dashboard'], ['review', 'Needs review'], ['unsure', 'Unsure'], ['open', 'Open reports'], ['posts', 'Posts'], ['people', 'Users'], ['uploads', 'New uploads'],
  ['blocked', 'Blocked'], ['strikes', 'Strikes'], ['counter', 'Counter notices'], ['actioned', 'Actioned'], ['dismissed', 'Dismissed'], ['suspended', 'Suspended accounts'],
  ['safety', 'Safety stats'], ['announce', 'Announce'], ['log', 'Activity log']];

/** Moderation panel for admins: report queue, content actions, suspensions and the audit log. */
export async function adminView({ query }) {
  if (!store.me) return loginRequired('Log in with a moderator account to open the moderation panel.');
  if (!store.me.isAdmin) {
    return { el: el('<div class="page"><div class="empty-state"><h2>Moderators only</h2><p class="muted">Your account does not have access to this page.</p></div></div>') };
  }
  const tab = TABS.some(([k]) => k === query.tab) ? query.tab : 'dash';
  const summary = await api.get('/api/admin/summary');
  store.adminPending = summary.needsReview || 0;
  document.dispatchEvent(new Event('vemy-admin-pending'));
  const root = el(html`<div class="page page-wide admin">
    <h1>Moderation</h1>
    <div class="kpis">
      ${[['Needs review', summary.needsReview, 'review', true], ['Uploads today', summary.uploadsToday, 'uploads'], ['Blocked on phone today', summary.blockedToday, 'blocked'],
    ['Strikes this week', summary.strikesWeek, 'strikes'], ['Open reports', summary.openReports, 'open'], ['Suspended accounts', summary.suspendedUsers, 'suspended']]
    .map(([k, n, t, hot]) => html`<a class="kpi ${hot && n ? 'hot' : ''}" href="/admin?tab=${t}"><span>${k}</span><strong>${fmtCount(n || 0)}</strong></a>`)}
    </div>
    <div class="tabs adm-tabs" role="tablist">
      ${TABS.map(([k, label]) => html`<a role="tab" aria-selected="${k === tab}" href="/admin${k === 'dash' ? '' : `?tab=${k}`}">${label}${k === 'review' && summary.needsReview ? html` <b class="adm-count">${summary.needsReview}</b>` : ''}</a>`)}
    </div>
    <div class="admin-body"><div class="spinner" aria-label="Loading"></div></div>
  </div>`);
  const body = $('.admin-body', root);
  try {
    if (tab === 'dash') await renderDashboard(body);
    else if (tab === 'unsure') await renderUnsure(body);
    else if (tab === 'posts') await renderPosts(body, query);
    else if (tab === 'people') await (query.user ? renderPerson(body, query.user) : renderPeople(body, query));
    else if (tab === 'safety') await renderSafety(body);
    else if (tab === 'announce') await renderAnnounce(body);
    else if (tab === 'review') await renderReview(body);
    else if (tab === 'uploads') await renderUploads(body);
    else if (tab === 'blocked') await renderBlocked(body);
    else if (tab === 'strikes') await renderStrikes(body);
    else if (tab === 'suspended') await renderSuspended(body);
    else if (tab === 'log') await renderLog(body);
    else if (tab === 'counter') await renderCounter(body);
    else await renderReports(body, tab);
  } catch (ex) {
    body.replaceChildren(el(html`<div class="empty-state"><p class="muted">${ex.message}</p></div>`));
  }
  return { el: root };
}

/** Run an admin call, then re-render the page so counts and lists stay accurate. */
async function run(fn, done) {
  try {
    await fn();
    toast(done, 'success');
    refresh();
  } catch (ex) { toast(ex.message, 'error'); }
}

function askReason(title, label, cb) {
  const form = el(html`<form class="form">
    <label class="field"><span>${label}</span><textarea name="reason" maxlength="300" rows="3" required></textarea></label>
    <div class="btn-row end"><button type="button" class="btn a-cancel">Cancel</button><button class="btn btn-primary">Confirm</button></div>
  </form>`);
  const m = modal(form, { title });
  $('.a-cancel', form).addEventListener('click', () => m.close());
  form.addEventListener('submit', (e) => { e.preventDefault(); m.close(); cb(form.reason.value.trim()); });
}

async function renderReports(body, status) {
  const { items } = await api.get(`/api/admin/reports?status=${status}`);
  if (!items.length) {
    body.replaceChildren(el(html`<div class="empty-state"><h2>${status === 'open' ? 'Queue is clear' : 'Nothing here yet'}</h2><p class="muted">${status === 'open' ? 'New reports from people will appear here.' : 'Resolved reports will appear here.'}</p></div>`));
    return;
  }
  // One card per target: the queue lists the most-reported targets first.
  const seen = new Set();
  const cards = [];
  for (const r of items) {
    const key = `${r.targetType}:${r.targetId}`;
    if (status === 'open' && seen.has(key)) continue;
    seen.add(key);
    cards.push(reportCard(r, status, items.filter((x) => `${x.targetType}:${x.targetId}` === key)));
  }
  body.replaceChildren(el('<div class="report-list"></div>'));
  $('.report-list', body).append(...cards);
}

function reportCard(r, status, group) {
  const t = r.target;
  const kind = { video: 'Video', comment: 'Comment', user: 'Account' }[r.targetType];
  const reasons = [...new Set(group.map((x) => REASON_LABELS[x.reason] || x.reason))];
  const card = el(html`<article class="report-card">
    <header class="rc-head">
      <span class="chip rc-kind">${kind}</span>
      <strong>${reasons.join(', ')}</strong>
      ${status === 'open' && r.openOnTarget > 1 ? html`<span class="badge">${r.openOnTarget} reports</span>` : ''}
      <small class="muted">${timeAgo(status === 'open' ? r.createdAt : r.resolvedAt)}</small>
      ${status === 'open' && group.some((x) => x.reason === 'copyright') ? html`<span class="badge rc-deadline">${deadline(group.find((x) => x.reason === 'copyright').createdAt)}</span>` : ''}
    </header>
    <div class="rc-main">
      ${t.exists && t.videoUrl ? html`<video class="rc-video" src="${t.videoUrl}" ${t.coverUrl ? html`poster="${t.coverUrl}"` : ''} controls muted playsinline preload="metadata"></video>` : ''}
      <div class="rc-text">
        <p class="rc-snapshot">${r.snapshot || '(no text)'}</p>
        <p class="small muted">
          ${r.owner ? html`Owner <a href="/@${r.owner.username}">@${r.owner.username}</a>${r.owner.suspended ? ' (suspended)' : ''} · ` : ''}
          Reported by ${group.map((x) => (x.reporter ? `@${x.reporter.username}` : 'a deleted account')).join(', ')}
        </p>
        ${group.filter((x) => x.details).map((x) => html`<p class="rc-details small">"${x.details}"</p>`)}
        <p class="small rc-state">${!t.exists ? 'Content already removed.' : t.autoHidden ? 'Hidden automatically after reports - waiting for your decision.' : t.hidden ? 'Hidden by a moderator.' : t.suspended ? 'Account suspended.' : ''}
          ${r.owner?.strikes ? html`<span class="badge">${r.owner.strikes}/3 strikes</span>` : ''}
          ${t.exists && t.url ? html`<a href="${t.url}">Open</a>` : ''}</p>
      </div>
    </div>
    <footer class="btn-row rc-actions"></footer>
  </article>`);
  const actions = $('.rc-actions', card);
  const btn = (label, cls, onClick) => {
    const b = el(html`<button class="btn btn-sm ${cls}">${label}</button>`);
    b.addEventListener('click', onClick);
    actions.append(b);
    return b;
  };
  const confirmTwice = (label, cls, onConfirm) => btn(label, cls, (e) => {
    const b = e.currentTarget;
    if (b.dataset.armed !== '1') { b.dataset.armed = '1'; b.textContent = `Confirm ${label.toLowerCase()}`; return; }
    onConfirm();
  });
  const path = r.targetType === 'video' ? 'videos' : 'comments';
  const notice = group.find((x) => x.reason === 'copyright');
  if (status === 'open' && notice && t.exists && !t.hidden) {
    btn('Remove for copyright', 'btn-primary', () => run(async () => {
      const res = await api.post(`/api/admin/copyright/${notice.id}/remove`);
      if (res.suspended) toast(`Owner suspended after ${res.strikes} copyright removals`, 'success');
    }, 'Video removed; the uploader was told and can send a counter notice'));
  }
  const childSafety = group.some((x) => x.reason === 'minor_safety');
  if (status === 'open' && childSafety && r.owner && !r.owner.suspended && !r.owner.isAdmin) {
    confirmTwice('Suspend & keep evidence', 'btn-danger', () => run(async () => {
      const res = await api.post(`/api/admin/users/${r.owner.id}/safety-suspend`);
      toast(`${res.hiddenPosts} posts hidden and kept. Report it to PDRM / MCMC.`, 'success');
    }, 'Account suspended; nothing was deleted'));
  }
  if (status === 'open' && r.targetType === 'video' && t.exists && !notice) {
    const why = group.find((x) => ['sexual', 'violence', 'minor_safety', 'hate', 'harassment', 'self_harm'].includes(x.reason))?.reason || 'other';
    btn('Remove + strike', 'btn-primary', () => run(async () => {
      const res = await api.post(`/api/admin/videos/${r.targetId}/strike`, { reason: why });
      toast(res.suspended ? `Owner suspended (${res.strikes} strikes)` : `Strike ${res.strikes} of 3 given`, 'success');
    }, 'Post removed; the owner was told'));
  }
  if (t.exists && r.targetType !== 'user') {
    if (t.hidden) btn('Restore', '', () => run(() => api.post(`/api/admin/${path}/${r.targetId}/unhide`), `${kind} restored`));
    else btn('Hide', 'btn-primary', () => run(() => api.post(`/api/admin/${path}/${r.targetId}/hide`), `${kind} hidden`));
    confirmTwice('Delete', 'btn-danger', () => run(() => api.del(`/api/admin/${path}/${r.targetId}`), `${kind} deleted`));
  }
  const suspendId = r.targetType === 'user' ? r.targetId : r.owner?.id;
  const suspended = r.targetType === 'user' ? t.suspended : r.owner?.suspended;
  if (suspendId && (r.targetType === 'user' ? t.exists : true) && !r.owner?.isAdmin) {
    if (suspended) btn('Lift suspension', '', () => run(() => api.post(`/api/admin/users/${suspendId}/unsuspend`), 'Suspension lifted'));
    else {
      btn(r.targetType === 'user' ? 'Suspend account' : 'Suspend owner', 'btn-danger', () => askReason('Suspend account', 'Reason (shown in the audit log)', (reason) => {
        run(() => api.post(`/api/admin/users/${suspendId}/suspend`, { reason }), 'Account suspended');
      }));
    }
  }
  if (status === 'open') btn('Dismiss', '', () => run(() => api.post(`/api/admin/reports/${r.id}/dismiss`), 'Reports dismissed'));
  return card;
}

const FLAG_LABEL = { sexual: 'Sexual', violence: 'Violence', minor_safety: 'Child safety' };

/** A picture that stays blurred until the admin taps it (then the video plays). */
function guardedMedia(v) {
  const box = el(html`<button type="button" class="mon-th blur" aria-label="Tap to view">
    ${v.coverUrl ? html`<img src="${v.coverUrl}" alt="">` : ''}<span>Tap to view</span></button>`);
  box.addEventListener('click', () => {
    if (v.videoUrl && v.kind !== 'photo') {
      const vid = el(html`<video class="mon-th" src="${v.videoUrl}" controls autoplay muted playsinline></video>`);
      box.replaceWith(vid);
    } else { box.classList.remove('blur'); $('span', box)?.remove(); }
  });
  return box;
}

/** Posts hidden automatically after reports: restore, remove with a strike, or suspend. */
async function renderReview(body) {
  const { items } = await api.get('/api/admin/review');
  if (!items.length) {
    body.replaceChildren(el('<div class="empty-state"><h2>Nothing waiting</h2><p class="muted">Posts that several people report for sexual content, violence or child safety are hidden at once and appear here for your decision.</p></div>'));
    return;
  }
  const list = el('<div class="mon-list"></div>');
  for (const v of items) {
    const total = Object.values(v.reasons).reduce((a, b) => a + b, 0);
    const child = !!v.reasons.minor_safety;
    const card = el(html`<article class="mon-card ${child ? 'child' : ''}">
      <div class="mon-media"></div>
      <div class="mon-main">
        <strong>${v.owner ? html`<a href="/@${v.owner.username}">@${v.owner.username}</a>` : 'deleted account'}</strong>
        <small class="muted">Hidden automatically · ${total} report${total === 1 ? '' : 's'} · ${timeAgo(v.flaggedAt)}</small>
        <div class="mon-tags">${Object.entries(v.reasons).map(([k, n]) => html`<span class="mon-tag o">${FLAG_LABEL[k] || k} ×${n}</span>`)}
          ${v.owner?.strikes ? html`<span class="mon-tag">${v.owner.strikes}/3 strikes</span>` : ''}${v.owner?.suspended ? html`<span class="mon-tag">suspended</span>` : ''}</div>
        ${v.caption ? html`<p class="small mon-cap">${v.caption}</p>` : ''}
        <div class="btn-row mon-actions"></div>
      </div>
    </article>`);
    $('.mon-media', card).append(guardedMedia(v));
    const acts = $('.mon-actions', card);
    const b = (label, cls, fn) => { const x = el(html`<button type="button" class="btn btn-sm ${cls}">${label}</button>`); x.addEventListener('click', fn); acts.append(x); return x; };
    const top = Object.entries(v.reasons).sort((a, c) => c[1] - a[1])[0]?.[0] || 'other';
    if (child && v.owner && !v.owner.suspended && !v.owner.isAdmin) {
      b('Suspend & keep evidence', 'btn-danger', (e) => {
        const x = e.currentTarget;
        if (x.dataset.armed !== '1') { x.dataset.armed = '1'; x.textContent = 'Confirm: suspend & keep evidence'; return; }
        run(async () => { const res = await api.post(`/api/admin/users/${v.owner.id}/safety-suspend`); toast(`${res.hiddenPosts} posts hidden and kept. Report it to PDRM / MCMC.`, 'success'); }, 'Account suspended; nothing was deleted');
      });
    }
    b('Restore', 'btn-primary', () => run(() => api.post(`/api/admin/videos/${v.id}/unhide`), 'Post restored'));
    b('Remove + strike', 'btn-danger', () => run(async () => {
      const res = await api.post(`/api/admin/videos/${v.id}/strike`, { reason: top });
      toast(res.suspended ? `Owner suspended (${res.strikes} strikes)` : `Strike ${res.strikes} of 3 given`, 'success');
    }, 'Post removed; the owner was told'));
    if (v.owner && !v.owner.suspended && !v.owner.isAdmin) {
      b('Suspend', '', () => askReason('Suspend account', 'Reason (shown in the audit log)', (reason) => run(() => api.post(`/api/admin/users/${v.owner.id}/suspend`, { reason }), 'Account suspended')));
    }
    list.append(card);
  }
  body.replaceChildren(list);
}

/** Every new Public post, newest first, with a one-tap Hide. */
async function renderUploads(body) {
  const { items } = await api.get('/api/admin/uploads');
  if (!items.length) { body.replaceChildren(el('<div class="empty-state"><h2>No Public posts yet</h2></div>')); return; }
  const grid = el('<div class="mon-grid"></div>');
  for (const v of items) {
    const tile = el(html`<div class="mon-tile">
      <a href="${v.url}" class="mon-tile-a">${v.coverUrl ? html`<img src="${v.coverUrl}" alt="" loading="lazy">` : ''}<span class="mon-who">@${v.owner?.username || '?'}</span></a>
      <small class="mon-when">${timeAgo(v.createdAt)}</small>
      <button type="button" class="btn btn-sm mon-hide">Hide</button>
    </div>`);
    const hb = $('.mon-hide', tile);
    hb.addEventListener('click', async () => {
      const hide = !tile.classList.contains('off');
      hb.disabled = true;
      try {
        await api.post(`/api/admin/videos/${v.id}/${hide ? 'hide' : 'unhide'}`);
        tile.classList.toggle('off', hide);
        hb.textContent = hide ? 'Undo' : 'Hide';
        toast(hide ? 'Post hidden' : 'Post restored', 'success');
      } catch (ex) { toast(ex.message, 'error'); } finally { hb.disabled = false; }
    });
    grid.append(tile);
  }
  body.replaceChildren(el('<p class="muted small">Public posts from everyone, newest first. Hide takes a post off Vemy at once; Undo brings it back.</p>'), grid);
}

async function renderBlocked(body) {
  const { items } = await api.get('/api/admin/blocked');
  if (!items.length) { body.replaceChildren(el('<div class="empty-state"><h2>Nothing here</h2><p class="muted">Uploads the phone check stopped (very sure of nudity), and posts it was unsure about (posted, for you to look at), appear here.</p></div>')); return; }
  const list = el('<div class="user-list"></div>');
  for (const x of items) {
    list.append(el(html`<div class="user-row ${x.kind === 'check' ? 'blk-check' : ''}"><span class="user-row-main"><span><strong>${x.user ? html`<a href="/@${x.user.username}">@${x.user.username}</a>` : 'deleted account'}</strong>
      <small>${x.kind === 'check' ? 'Posted · the phone check was unsure: please look' : html`${{ video: 'Video', photo: 'Photo post', avatar: 'Profile photo' }[x.kind]} · stopped by the phone check`}${x.user?.suspended ? ' · suspended' : ''}</small></span></span>
      ${x.url ? html`<a class="btn btn-sm" href="${x.url}">Look</a>` : ''}<small class="muted">${timeAgo(x.createdAt)}</small></div>`));
  }
  body.replaceChildren(list);
}

async function renderStrikes(body) {
  const { items } = await api.get('/api/admin/strikes');
  if (!items.length) { body.replaceChildren(el('<div class="empty-state"><h2>No strikes</h2><p class="muted">Strikes come from "Remove + strike". 3 strikes suspend the account.</p></div>')); return; }
  const list = el('<div class="user-list"></div>');
  for (const u of items) {
    list.append(el(html`<div class="user-row"><a href="/@${u.username}" class="user-row-main"><span><strong>@${u.username}</strong><small>${u.suspended ? 'Suspended' : 'Active'}</small></span></a>
      <span class="mon-tag ${u.strikes >= 2 ? "o" : ""}">${u.strikes} / 3</span></div>`));
  }
  body.replaceChildren(list);
}

async function renderSuspended(body) {
  const { items } = await api.get('/api/admin/users');
  if (!items.length) { body.replaceChildren(el('<div class="empty-state"><h2>No suspended accounts</h2></div>')); return; }
  const list = el('<div class="user-list"></div>');
  for (const u of items) {
    const row = el(html`<div class="user-row">
      <a href="/@${u.username}" class="user-row-main"><span><strong>@${u.username}</strong>
        <small>${u.suspendedReason} · ${timeAgo(u.suspendedAt)}</small></span></a>
      <button class="btn btn-sm">Lift suspension</button>
    </div>`);
    $('button', row).addEventListener('click', () => run(() => api.post(`/api/admin/users/${u.id}/unsuspend`), 'Suspension lifted'));
    list.append(row);
  }
  body.replaceChildren(list);
}

async function renderLog(body) {
  const { items } = await api.get('/api/admin/log');
  if (!items.length) { body.replaceChildren(el('<div class="empty-state"><h2>No moderator actions yet</h2></div>')); return; }
  body.replaceChildren(el(html`<div class="table-wrap"><table class="posts admin-log">
    <thead><tr><th>When</th><th>Moderator</th><th>Action</th><th>Target</th><th>Note</th></tr></thead>
    <tbody>${items.map((l) => html`<tr><td>${timeAgo(l.createdAt)}</td><td>${l.admin ? `@${l.admin}` : '-'}</td>
      <td>${ACTION_LABELS[l.action] || l.action}</td><td>${l.targetType} #${l.targetId}</td><td>${l.note}</td></tr>`)}</tbody>
  </table></div>`));
  for (const td of $$('td', body)) td.classList.add('small');
}

/** Copyright: time left of the 48 hours to act on a notice. */
function deadline(at) {
  const left = at + 48 * 3_600_000 - Date.now();
  if (left <= 0) return 'Over 48 h - act now';
  const h = Math.floor(left / 3_600_000);
  return h >= 1 ? `${h} h left to act` : `${Math.ceil(left / 60_000)} min left to act`;
}

async function renderCounter(body) {
  const { items } = await api.get('/api/admin/counter-notices');
  if (!items.length) { body.replaceChildren(el('<div class="empty-state"><h2>No counter notices</h2><p class="muted">When someone says a copyright removal was a mistake, it appears here.</p></div>')); return; }
  const list = el('<div class="report-list"></div>');
  for (const x of items) {
    const card = el(html`<article class="report-card">
      <header class="rc-head"><span class="chip rc-kind">Counter notice</span><strong>${x.name}</strong>${x.user ? html` <a href="/@${x.user.username}">@${x.user.username}</a>` : ''}<small class="muted">${timeAgo(x.createdAt)}</small></header>
      <p class="rc-details">"${x.statement}"</p>
      <p class="small muted">Send this to the person who sent the copyright notice. If they have not started court action within 10 business days, restore the video.</p>
      <footer class="btn-row rc-actions">${x.user ? html`<a class="btn btn-sm" href="/@${x.user.username}/video/${x.videoId}">Open video</a>` : ''}<button class="btn btn-sm btn-primary c-restore">Restore video</button><button class="btn btn-sm c-reject">Keep removed</button></footer>
    </article>`);
    $('.c-restore', card).addEventListener('click', () => run(() => api.post(`/api/admin/counter-notices/${x.id}/restore`), 'Video restored'));
    $('.c-reject', card).addEventListener('click', () => run(() => api.post(`/api/admin/counter-notices/${x.id}/reject`), 'Video stays removed'));
    list.append(card);
  }
  body.replaceChildren(list);
}

// ---------------- Dashboard, Unsure, Posts, Users, Safety stats, Announce ----------------

const SVGNS = 'http://www.w3.org/2000/svg';
const svgEl = (tag, attrs = {}) => { const n = document.createElementNS(SVGNS, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v)); return n; };
const dayLabel = (t) => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

/** One series per chart: thin orange bars, the title names it, hover (or tap) shows the day and number. */
function barChart(title, rows, key, unit) {
  const total = rows.reduce((a, r) => a + (r[key] || 0), 0);
  const max = Math.max(1, ...rows.map((r) => r[key] || 0));
  const W = 330; const H = 110; const pad = 20; const gap = 1.5;
  const bw = (W - pad) / rows.length - gap;
  const box = el(html`<figure class="chart">
    <figcaption><strong>${title}</strong><span class="chart-sum">${fmtCount(total)} in ${rows.length} days</span></figcaption>
    <div class="chart-plot"></div>
    <p class="chart-read small muted">Hover or tap a bar to see the day.</p>
    <details class="chart-table"><summary class="small">Show as table</summary>
      <table class="posts"><thead><tr><th>Day</th><th>${unit}</th></tr></thead>
      <tbody>${rows.slice().reverse().map((r) => html`<tr><td>${dayLabel(r.day)}</td><td>${r[key] || 0}</td></tr>`)}</tbody></table></details>
  </figure>`);
  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H + 18}`, class: 'chart-svg', role: 'img', 'aria-label': `${title}: ${total} in ${rows.length} days` });
  // recessive guides: the top value and the zero line
  svg.append(svgEl('line', { x1: pad, x2: W, y1: H, y2: H, class: 'chart-axis' }));
  svg.append(svgEl('line', { x1: pad, x2: W, y1: 6, y2: 6, class: 'chart-guide' }));
  const top = svgEl('text', { x: pad - 4, y: 10, class: 'chart-tick', 'text-anchor': 'end' }); top.textContent = String(max); svg.append(top);
  const zero = svgEl('text', { x: pad - 4, y: H, class: 'chart-tick', 'text-anchor': 'end' }); zero.textContent = '0'; svg.append(zero);
  const read = $('.chart-read', box);
  rows.forEach((r, i) => {
    const v = r[key] || 0;
    const h = v ? Math.max(3, (v / max) * (H - 8)) : 0;
    const x = pad + i * (bw + gap);
    const g = svgEl('g', { class: 'chart-col', tabindex: 0 });
    g.append(svgEl('rect', { x, y: 0, width: bw + gap, height: H, class: 'chart-hit' }));
    if (h) g.append(svgEl('rect', { x, y: H - h, width: bw, height: h, rx: Math.min(4, bw / 2), class: 'chart-bar' }));
    const tip = svgEl('title'); tip.textContent = `${dayLabel(r.day)}: ${v} ${unit.toLowerCase()}`; g.append(tip);
    const show = () => { read.textContent = `${dayLabel(r.day)}: ${v} ${unit.toLowerCase()}`; $$('.chart-col.on', svg).forEach((n) => n.classList.remove('on')); g.classList.add('on'); };
    g.addEventListener('pointerenter', show); g.addEventListener('focus', show); g.addEventListener('click', show);
    svg.append(g);
    if (i === 0 || i === rows.length - 1 || i === Math.floor(rows.length / 2)) {
      const t = svgEl('text', { x: x + bw / 2, y: H + 14, class: 'chart-tick', 'text-anchor': i === 0 ? 'start' : i === rows.length - 1 ? 'end' : 'middle' });
      t.textContent = dayLabel(r.day); svg.append(t);
    }
  });
  $('.chart-plot', box).append(svg);
  return box;
}

/** Horizontal bars for counts by kind (report reasons, actions): label, bar, number. */
function rankBars(title, entries, labels = {}) {
  const max = Math.max(1, ...entries.map(([, n]) => n));
  const box = el(html`<figure class="chart"><figcaption><strong>${title}</strong></figcaption><div class="rank-list"></div></figure>`);
  if (!entries.length) $('.rank-list', box).append(el('<p class="muted small">Nothing in the last 30 days.</p>'));
  for (const [k, n] of entries) {
    const row = el(html`<div class="rank-row"><span class="rank-label">${labels[k] || k}</span><span class="rank-track"><span class="rank-bar"></span></span><b>${n}</b></div>`);
    $('.rank-bar', row).style.width = `${Math.max(2, (n / max) * 100)}%`; // CSSOM, not an inline style attribute
    $('.rank-list', box).append(row);
  }
  return box;
}

async function renderDashboard(body) {
  const s = await api.get('/api/admin/stats');
  const t = s.totals;
  const wrap = el(html`<div class="dash">
    <div class="kpis">${[['Accounts', t.users], ['Posts (all)', t.videos], ['Public posts', t.publicVideos], ['Open reports', t.openReports]]
    .map(([k, n]) => html`<div class="kpi"><span>${k}</span><strong>${fmtCount(n || 0)}</strong></div>`)}</div>
    <div class="chart-grid-3"></div>
    <section class="dash-top"><h2>Most watched this week</h2>
      <p class="muted small">Public posts made in the last 7 days, by total views. Vemy counts views per post, not per day, so there is no views-per-day chart.</p>
      <ol class="top-list"></ol></section>
  </div>`);
  $('.chart-grid-3', wrap).append(barChart('New accounts', s.days, 'users', 'Accounts'), barChart('Uploads', s.days, 'uploads', 'Posts'), barChart('Reports', s.days, 'reports', 'Reports'));
  const ol = $('.top-list', wrap);
  if (!s.top.length) ol.append(el('<li class="muted small">No Public posts this week yet.</li>'));
  for (const v of s.top) {
    ol.append(el(html`<li class="top-row"><a href="${v.url}" class="top-th">${v.coverUrl ? html`<img src="${v.coverUrl}" alt="" loading="lazy">` : ''}</a>
      <span class="top-main"><a href="${v.url}">${v.caption || '(no caption)'}</a><small class="muted">@${v.owner?.username || '?'} · ${timeAgo(v.createdAt)}</small></span>
      <span class="top-num"><b>${fmtCount(v.views)}</b><small class="muted">views</small></span></li>`));
  }
  body.replaceChildren(wrap);
}

/** Posts the phone check was not sure about: they are up; look, then OK or Remove + strike. */
async function renderUnsure(body) {
  const { items } = await api.get('/api/admin/unsure');
  if (!items.length) { body.replaceChildren(el('<div class="empty-state"><h2>All checked</h2><p class="muted">When the phone check is not sure a new post is safe, the post still goes up and appears here for you to look at.</p></div>')); return; }
  const list = el('<div class="mon-list"></div>');
  for (const v of items) {
    const card = el(html`<article class="mon-card">
      <div class="mon-media"></div>
      <div class="mon-main">
        <strong>${v.owner ? html`<a href="/@${v.owner.username}">@${v.owner.username}</a>` : 'deleted account'}</strong>
        <small class="muted">Posted ${timeAgo(v.createdAt)} · ${v.hidden ? 'hidden' : v.privacy === 'public' ? 'Public' : 'not Public'}</small>
        <div class="mon-tags"><span class="mon-tag o">Phone check unsure</span>${v.owner?.strikes ? html`<span class="mon-tag">${v.owner.strikes}/3 strikes</span>` : ''}</div>
        ${v.caption ? html`<p class="small mon-cap">${v.caption}</p>` : ''}
        <div class="btn-row mon-actions"><a class="btn btn-sm" href="${v.url}">Open</a><button type="button" class="btn btn-sm btn-primary u-ok">OK, keep it</button><button type="button" class="btn btn-sm btn-danger u-rm">Remove + strike</button></div>
      </div>
    </article>`);
    $('.mon-media', card).append(guardedMedia(v));
    $('.u-ok', card).addEventListener('click', () => run(() => api.post(`/api/admin/unsure/${v.id}/ok`), 'Taken off the list'));
    $('.u-rm', card).addEventListener('click', (e) => {
      const x = e.currentTarget;
      if (x.dataset.armed !== '1') { x.dataset.armed = '1'; x.textContent = 'Confirm remove + strike'; return; }
      run(async () => {
        const res = await api.post(`/api/admin/videos/${v.id}/strike`, { reason: 'sexual' });
        await api.post(`/api/admin/unsure/${v.id}/ok`, { removed: true });
        toast(res.suspended ? `Owner suspended (${res.strikes} strikes)` : `Strike ${res.strikes} of 3 given`, 'success');
      }, 'Post removed; the owner was told');
    });
    list.append(card);
  }
  body.replaceChildren(el(html`<p class="muted small">${items.length} post${items.length === 1 ? '' : 's'} to look at. Pictures stay blurred until you tap.</p>`), list);
}

/** Find posts by words, #hashtag or @person; filter; select many and act at once. */
async function renderPosts(body, query) {
  const q = String(query.q || ''); const filter = query.filter || 'all';
  const FILTERS = [['all', 'All'], ['public', 'Public'], ['hidden', 'Hidden'], ['reported', 'Reported'], ['unsure', 'Unsure']];
  const top = el(html`<div class="adm-search">
    <form class="adm-find"><input type="search" name="q" value="${q}" placeholder="Words, #hashtag or @username" aria-label="Search posts" maxlength="60"><button class="btn btn-primary">Search</button></form>
    <div class="chips">${FILTERS.map(([k, l]) => html`<a class="chip" aria-selected="${k === filter}" href="/admin?tab=posts&filter=${k}${q ? `&q=${encodeURIComponent(q)}` : ''}">${l}</a>`)}</div>
    <div class="bulk-bar"><label class="bulk-all"><input type="checkbox"> Select all</label><span class="bulk-n muted small">0 selected</span>
      <button type="button" class="btn btn-sm b-hide" disabled>Hide</button><button type="button" class="btn btn-sm b-show" disabled>Restore</button><button type="button" class="btn btn-sm btn-danger b-del" disabled>Delete</button>
      <select class="b-aud" aria-label="Who can watch the selected posts" disabled><option value="">Who can watch…</option><option value="public">Public</option><option value="followers">Fans</option><option value="circle">Circle (the one it was in)</option><option value="private">Only me (owner)</option></select></div>
  </div>`);
  $('.adm-find', top).addEventListener('submit', (e) => {
    e.preventDefault();
    const v = e.currentTarget.q.value.trim();
    navigate(`/admin?tab=posts&filter=${filter}${v ? `&q=${encodeURIComponent(v)}` : ''}`);
  });
  const { items } = await api.get(`/api/admin/posts?filter=${filter}&q=${encodeURIComponent(q)}`);
  const grid = el('<div class="mon-grid"></div>');
  if (!items.length) grid.append(el('<p class="muted">No posts found.</p>'));
  for (const v of items) {
    grid.append(el(html`<label class="mon-tile pick ${v.hidden ? 'off' : ''}">
      <input type="checkbox" class="pick-box" value="${v.id}" aria-label="Select post">
      <span class="mon-tile-a">${v.coverUrl ? html`<img src="${v.coverUrl}" alt="" loading="lazy">` : ''}<span class="mon-who">@${v.owner?.username || '?'}</span></span>
      <small class="mon-when">${v.hidden ? 'Hidden · ' : ''}${{ public: 'Public', followers: 'Fans', circle: 'Circle', private: 'Only me' }[v.privacy] || v.privacy} · ${v.flags ? `${v.flags} reports · ` : ''}${fmtCount(v.views)} views</small>
      <a class="small mon-open" href="${v.url}">Open</a>
    </label>`));
  }
  const boxes = $$('.pick-box', grid);
  const picked = () => boxes.filter((b) => b.checked).map((b) => b.value);
  const sync = () => {
    const n = picked().length;
    $('.bulk-n', top).textContent = `${n} selected`;
    for (const b of $$('.bulk-bar .btn, .bulk-bar .b-aud', top)) { b.disabled = !n; delete b.dataset.armed; }
    $('.b-del', top).textContent = 'Delete';
  };
  boxes.forEach((b) => b.addEventListener('change', sync));
  $('.bulk-all input', top).addEventListener('change', (e) => { boxes.forEach((b) => { b.checked = e.currentTarget.checked; }); sync(); });
  const bulk = (label, call) => run(async () => {
    const ids = picked(); let ok = 0; const fails = [];
    for (const id of ids) { try { await call(id); ok++; } catch (ex) { fails.push(ex.message); } }
    if (fails.length) throw new Error(`${ok} done, ${fails.length} failed: ${fails[0]}`);
  }, `${label}: ${picked().length} post${picked().length === 1 ? '' : 's'}`);
  $('.b-hide', top).addEventListener('click', () => bulk('Hidden', (id) => api.post(`/api/admin/videos/${id}/hide`)));
  $('.b-show', top).addEventListener('click', () => bulk('Restored', (id) => api.post(`/api/admin/videos/${id}/unhide`)));
  $('.b-aud', top).addEventListener('change', (e) => {
    const to = e.currentTarget.value; e.currentTarget.value = '';
    const name = { public: 'Public', followers: 'Fans', circle: 'Circle', private: 'Only me' }[to];
    if (to) bulk(`Now ${name}`, (id) => api.post(`/api/admin/videos/${id}/audience`, { privacy: to }));
  });
  $('.b-del', top).addEventListener('click', (e) => {
    const x = e.currentTarget;
    if (x.dataset.armed !== '1') { x.dataset.armed = '1'; x.textContent = `Confirm delete ${picked().length}`; return; }
    bulk('Deleted', (id) => api.del(`/api/admin/videos/${id}`));
  });
  body.replaceChildren(top, el(html`<p class="muted small">${items.length} post${items.length === 1 ? '' : 's'}. Search finds one word of a caption, a #hashtag, or every post of an @username.</p>`), grid);
}

async function renderPeople(body, query) {
  const q = String(query.q || '');
  const form = el(html`<form class="adm-find"><input type="search" name="q" value="${q}" placeholder="Username or name" aria-label="Search accounts" maxlength="40"><button class="btn btn-primary">Search</button></form>`);
  form.addEventListener('submit', (e) => { e.preventDefault(); const v = form.q.value.trim(); navigate(`/admin?tab=people${v ? `&q=${encodeURIComponent(v)}` : ''}`); });
  const { items } = await api.get(`/api/admin/people?q=${encodeURIComponent(q)}`);
  const list = el('<div class="user-list"></div>');
  if (!items.length) list.append(el('<p class="muted">No accounts found.</p>'));
  for (const u of items) {
    list.append(el(html`<a class="user-row" href="/admin?tab=people&user=${u.id}"><span class="user-row-main"><span><strong>@${u.username}</strong>
      <small>${u.displayName} · joined ${u.createdAt ? timeAgo(u.createdAt) : '?'}</small></span></span>
      ${u.isAdmin ? html`<span class="mon-tag">admin</span>` : ''}${u.verified ? html`<span class="mon-tag">verified</span>` : ''}${u.suspended ? html`<span class="mon-tag o">suspended</span>` : ''}${u.strikes ? html`<span class="mon-tag o">${u.strikes}/3</span>` : ''}</a>`));
  }
  body.replaceChildren(form, el(html`<p class="muted small">${q ? 'Usernames and names that start with your words.' : 'Newest accounts.'} Email addresses are kept by Firebase sign-in, not in the app's database, so search by email is not possible on the free plan (find the person in the Firebase console, Authentication).</p>`), list);
}

async function renderPerson(body, id) {
  const d = await api.get(`/api/admin/people/${encodeURIComponent(id)}`);
  const u = d.user;
  const wrap = el(html`<div class="person">
    <p><a href="/admin?tab=people" class="small">‹ All users</a></p>
    <header class="person-head"><div><h2>@${u.username} ${u.verified ? html`<span class="mon-tag">verified</span>` : ''}${u.isAdmin ? html`<span class="mon-tag">admin</span>` : ''}${u.suspended ? html`<span class="mon-tag o">suspended</span>` : ''}</h2>
      <p class="muted small">${u.displayName} · joined ${u.createdAt ? new Date(u.createdAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) : '?'} · <a href="/@${u.username}">Open profile</a></p>
      ${u.suspended && u.suspendedReason ? html`<p class="small">Suspended: ${u.suspendedReason}</p>` : ''}</div></header>
    <div class="kpis">${[['Posts', d.posts.length], ['Fans', u.followers], ['Strikes', `${u.strikes}/3`], ['Copyright removals', u.copyrightStrikes], ['Reports about them', d.reports.total], ['Still open', d.reports.open]]
    .map(([k, n]) => html`<div class="kpi"><span>${k}</span><strong>${typeof n === 'number' ? fmtCount(n) : n}</strong></div>`)}</div>
    ${Object.keys(d.reports.reasons).length ? html`<div class="mon-tags">${Object.entries(d.reports.reasons).map(([k, n]) => html`<span class="mon-tag o">${REASON_LABELS[k] || k} ×${n}</span>`)}</div>` : ''}
    <div class="btn-row person-acts"></div>
    <h3>Posts</h3><div class="mon-grid p-posts"></div>
    <h3>Moderator history</h3><ul class="p-hist small"></ul>
  </div>`);
  const acts = $('.person-acts', wrap);
  const b = (label, cls, fn) => { const x = el(html`<button type="button" class="btn btn-sm ${cls}">${label}</button>`); x.addEventListener('click', fn); acts.append(x); };
  if (!u.isAdmin && u.id !== store.me.id) {
    if (u.suspended) b('Lift suspension', 'btn-primary', () => run(() => api.post(`/api/admin/users/${u.id}/unsuspend`), 'Suspension lifted'));
    else b('Suspend', 'btn-danger', () => askReason('Suspend account', 'Reason (shown in the audit log)', (reason) => run(() => api.post(`/api/admin/users/${u.id}/suspend`, { reason }), 'Account suspended')));
    b(u.verified ? 'Take Verified away' : 'Give Verified', '', () => run(() => api.post(`/api/admin/people/${u.id}/verified`, { verified: !u.verified }), u.verified ? 'Verified removed' : 'Verified given'));
    if (u.strikes) b('Remove strikes', '', () => askReason('Remove strikes', 'Why (shown in the audit log)', (note) => run(() => api.post(`/api/admin/people/${u.id}/clear-strikes`, { note }), 'Strikes removed')));
    if (u.hasAvatar) b('Remove profile photo', '', (e) => {
      const x = e.currentTarget;
      if (x.dataset.armed !== '1') { x.dataset.armed = '1'; x.textContent = 'Confirm remove photo'; return; }
      run(() => api.post(`/api/admin/people/${u.id}/reset-photo`), 'Profile photo removed');
    });
  } else acts.append(el('<p class="muted small">Admin accounts are changed in the Firebase console.</p>'));
  const grid = $('.p-posts', wrap);
  if (!d.posts.length) grid.append(el('<p class="muted small">No posts.</p>'));
  for (const v of d.posts) {
    grid.append(el(html`<a class="mon-tile ${v.hidden ? 'off' : ''}" href="${v.url}"><span class="mon-tile-a">${v.coverUrl ? html`<img src="${v.coverUrl}" alt="" loading="lazy">` : ''}</span>
      <small class="mon-when">${v.hidden ? 'Hidden · ' : v.privacy !== 'public' ? 'Not Public · ' : ''}${fmtCount(v.views)} views</small></a>`));
  }
  const hist = $('.p-hist', wrap);
  if (!d.history.length) hist.append(el('<li class="muted">Nothing yet.</li>'));
  for (const h of d.history) hist.append(el(html`<li>${timeAgo(h.createdAt)} · ${ACTION_LABELS[h.action] || h.action}${h.admin ? ` by @${h.admin}` : ''}${h.note ? ` · ${h.note}` : ''}</li>`));
  body.replaceChildren(wrap);
}

async function renderSafety(body) {
  const s = await api.get('/api/admin/safety-stats');
  const reasons = Object.entries(s.byReason).sort((a, b) => b[1] - a[1]);
  const actions = Object.entries(s.actions30).sort((a, b) => b[1] - a[1]);
  const removed = (s.actions30.guidelines_remove || 0) + (s.actions30.copyright_remove || 0) + (s.actions30.delete_video || 0);
  const wrap = el(html`<div class="dash">
    <div class="kpis">${[['Reports (30 days)', s.reports30], ['Open now', s.reports.open], ['Acted on (all time)', s.reports.actioned], ['Dismissed (all time)', s.reports.dismissed],
    ['Posts removed (30 days)', removed], ['Copyright removals (30 days)', s.actions30.copyright_remove || 0], ['Counter notices', s.counterNotices]]
    .map(([k, n]) => html`<div class="kpi"><span>${k}</span><strong>${fmtCount(n || 0)}</strong></div>`)}</div>
    <div class="chart-grid-2"></div>
    <section><h2>Most reported accounts (30 days)</h2><div class="user-list top-rep"></div></section>
  </div>`);
  $('.chart-grid-2', wrap).append(rankBars('Reports by reason (30 days)', reasons, REASON_LABELS), rankBars('Moderator actions (30 days)', actions, ACTION_LABELS));
  const list = $('.top-rep', wrap);
  if (!s.topReported.length) list.append(el('<p class="muted small">No reports in the last 30 days.</p>'));
  for (const u of s.topReported) {
    list.append(el(html`<a class="user-row" href="/admin?tab=people&user=${u.id}"><span class="user-row-main"><span><strong>@${u.username}</strong><small>${u.suspended ? 'Suspended' : 'Active'} · ${u.strikes}/3 strikes</small></span></span>
      <span class="mon-tag o">${u.reports} report${u.reports === 1 ? '' : 's'}</span></a>`));
  }
  body.replaceChildren(wrap);
}

async function renderAnnounce(body) {
  const { items } = await api.get('/api/admin/announcements');
  const form = el(html`<form class="form announce-form">
    <label class="field"><span>Message to everyone</span><textarea name="text" maxlength="500" rows="4" required placeholder="What everyone should know"></textarea></label>
    <p class="muted small"><span class="ann-left">500</span> characters left. It appears in every account's Notifications, from "Vemy". At most one a minute.</p>
    <div class="btn-row end"><button class="btn btn-primary ann-send">Send to everyone</button></div>
  </form>`);
  const ta = form.text;
  ta.addEventListener('input', () => { $('.ann-left', form).textContent = String(500 - ta.value.length); });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const btn = $('.ann-send', form);
    if (btn.dataset.armed !== '1') { btn.dataset.armed = '1'; btn.textContent = 'Confirm: send to everyone'; return; }
    btn.disabled = true; btn.textContent = 'Sending...';
    run(async () => { const r = await api.post('/api/admin/announce', { text: ta.value.trim() }); toast(`Sent to ${r.sent} account${r.sent === 1 ? '' : 's'}`, 'success'); }, 'Announcement sent')
      .finally(() => { btn.disabled = false; });
  });
  const past = el('<ul class="ann-list"></ul>');
  if (!items.length) past.append(el('<li class="muted small">No announcements yet.</li>'));
  for (const a of items) past.append(el(html`<li class="ann-item"><p>${a.text}</p><small class="muted">${timeAgo(a.createdAt)} · @${a.adminUsername} · sent to ${a.sent}</small></li>`));
  body.replaceChildren(form, el('<h2>Sent before</h2>'), past);
}
