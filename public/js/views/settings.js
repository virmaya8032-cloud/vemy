import { fillStats } from '../components/user-stats.js';
// Settings and privacy. Choices that affect other people (who can message you, which notifications
// you get) are saved to your account and enforced by the database rules; device-only choices
// (theme, storage) are labelled "on this device".
import { api, store } from '../api.js';
import { html, el, $, $$, toast, modal } from '../ui.js';
import { icons } from '../icons.js';
import { navigate, refresh } from '../router.js';
import { loginRequired } from './upload.js';
import { editProfile, blockedAccounts, deleteAccount, changeUsername } from './profile.js';
import { logout, sendResetLink, signInMethods } from '../components/auth.js';
import { draftStats, clearAllDrafts } from '../components/media-tools.js';
import { setBreakMinutes, minutesToday } from '../wellbeing.js';
import { formatVersion, copyrightLine } from '../build-version.js';

const AUDIENCES = { public: 'Public', followers: 'Fans', circle: 'A Circle', private: 'Only me' };
const NOTIFS = [
  ['likes', 'Hi5s', 'When someone gives your video a Hi5'],
  ['comments', 'Says and replies', 'When someone says something on your video, or replies to you'],
  ['mentions', 'Mentions', 'When someone @mentions you'],
  ['follows', 'New fans', 'When someone becomes your fan'],
  ['circles', 'Circles', 'When someone joins a Circle you own'],
  ['together', 'Memories and Play Together', 'Invitations, and when it is your turn'],
];
const fmtMB = (b) => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(0, Math.round(b / 1024))} KB`);
const theme = () => document.documentElement.dataset.theme || 'dark';

function row({ icon, label, value = '', href = null, act = null, danger = false, sub = '' }) {
  const inner = html`<span class="sr-icon">${icon || ''}</span><span class="sr-text"><span class="sr-label">${label}</span>${sub ? html`<span class="sr-sub">${sub}</span>` : ''}</span>
    <span class="sr-value">${value}</span><span class="sr-chev">${icons.chevron}</span>`;
  return href
    ? el(html`<a class="set-row${danger ? ' danger' : ''}" href="${href}">${inner}</a>`)
    : el(html`<button type="button" class="set-row${danger ? ' danger' : ''}" data-act="${act}">${inner}</button>`);
}
function group(title, rows) {
  const g = el(html`<section class="set-group">${title ? html`<h2>${title}</h2>` : ''}<div class="set-card"></div></section>`);
  $('.set-card', g).append(...rows);
  return g;
}
function page(title, back = '/settings') {
  return el(html`<div class="page narrow settings-page">
    <header class="set-head">${back ? html`<a class="icon-btn set-back" href="${back}" aria-label="Back">${icons.back}</a>` : ''}<h1>${title}</h1></header>
    <div class="set-body"></div></div>`);
}
function toggle(name, label, sub, on) {
  return el(html`<label class="set-row set-toggle"><span class="sr-text"><span class="sr-label">${label}</span>${sub ? html`<span class="sr-sub">${sub}</span>` : ''}</span>
    <input type="checkbox" role="switch" name="${name}" ${on ? 'checked' : ''}><span class="switch" aria-hidden="true"></span></label>`);
}
function choice(name, options, value) {
  return el(html`<div class="set-card set-choice" role="radiogroup">${options.map(([v, label, sub]) => html`<label class="set-row"><span class="sr-text"><span class="sr-label">${label}</span>${sub ? html`<span class="sr-sub">${sub}</span>` : ''}</span>
    <input type="radio" name="${name}" value="${v}" ${v === value ? 'checked' : ''}><span class="radio" aria-hidden="true"></span></label>`)}</div>`);
}
async function save(patch) {
  try { const s = await api.patch('/api/me/settings', patch); toast('Saved', 'success'); return s; } catch (ex) { toast(ex.message, 'error'); return null; }
}

export async function settingsView({ params = {} }) {
  if (!store.me) return loginRequired('Log in to change your settings.');
  const section = params.section || '';
  const s = await api.get('/api/me/settings');
  const views = { account: accountPage, messages: messagesPage, posts: postsPage, notifications: notificationsPage, wellbeing: wellbeingPage, storage: storagePage };
  if (views[section]) return { el: await views[section](s) };
  return { el: mainPage(s) };
}

function mainPage(s) {
  const root = page('Settings and privacy', null);
  const body = $('.set-body', root);
  const offCount = Object.values(s.notifications).filter((x) => !x).length;
  body.append(
    group('Account', [
      row({ icon: icons.user, label: 'Edit profile', act: 'edit' }),
      row({ icon: icons.lock, label: 'Account', sub: 'Username, email, password, delete account', href: '/settings/account' }),
      row({ icon: icons.share, label: 'Spread my profile', act: 'share' }),
    ]),
    group('Privacy', [
      row({ icon: icons.message, label: 'Direct messages', value: { friends: 'Friends', chatted: 'Chatted with', none: 'No one' }[s.dmPolicy], href: '/settings/messages' }),
      row({ icon: icons.eye, label: 'Defaults for new posts', value: AUDIENCES[s.defaults.privacy], href: '/settings/posts' }),
      row({ icon: icons.block, label: 'Blocked accounts', act: 'blocks' }),
    ]),
    group('Notifications', [
      row({ icon: icons.bell, label: 'Notifications', value: offCount ? `${offCount} off` : 'All on', href: '/settings/notifications' }),
    ]),
    group('Content and activity', [
      row({ icon: icons.chart, label: 'Manage posts', sub: 'Creator Studio', href: '/studio' }),
      row({ icon: icons.inbox, label: 'Activity', href: '/inbox' }),
      row({ icon: icons.memory, label: 'My memories', href: '/memories' }),
      row({ icon: icons.timer, label: 'Time and well-being', value: s.breakMinutes ? `${s.breakMinutes} min` : 'Off', href: '/settings/wellbeing' }),
    ]),
    group('Display and storage', [
      row({ icon: theme() === 'dark' ? icons.moon : icons.sun, label: 'Theme', sub: 'On this device', value: theme() === 'dark' ? 'Dark' : 'Light', act: 'theme' }),
      row({ icon: icons.storage, label: 'Free up space', sub: 'On this device', href: '/settings/storage' }),
    ]),
    group('Support and about', [
      row({ icon: icons.chart, label: 'About Vemy', sub: 'Vemy in numbers', href: '/info/company' }),
      row({ icon: icons.help, label: 'Help', href: '/info/help' }),
      row({ icon: icons.shield, label: 'Safety', href: '/info/safety' }),
      row({ icon: icons.info, label: 'Terms of Service', href: '/info/terms' }),
      row({ icon: icons.lock, label: 'Privacy Policy', href: '/info/privacy' }),
    ]),
    ...(store.me.isAdmin ? [group('Admin', [row({ icon: icons.flag, label: 'Moderation', href: '/admin' })])] : []),
    group('Login', [row({ icon: icons.logout, label: 'Log out', act: 'logout' })]),
    el(html`<footer class="set-foot"><p class="user-stats" data-user-stats hidden></p><p class="copyright">${copyrightLine()}</p><p class="set-version"></p></footer>`),
  );
  fillStats(root); // "👥 N users · N active today" above the copyright line (the phone's place for it)
  // version: plain text directly below the copyright line, from the same /version.json as the sidebar
  fetch('/version.json', { cache: 'no-store' }).then((r) => r.json()).then((d) => { $('.set-version', root).textContent = formatVersion(d); }).catch(() => { $('.set-version', root).textContent = 'ver -'; });

  root.addEventListener('click', async (e) => {
    const b = e.target.closest('button.set-row');
    if (!b) return;
    const act = b.dataset.act;
    if (act === 'edit') {
      try { editProfile((await api.get(`/api/users/${encodeURIComponent(store.me.username)}`)).user); } catch (ex) { toast(ex.message, 'error'); }
    }
    if (act === 'blocks') blockedAccounts();
    if (act === 'share') shareProfile();
    if (act === 'theme') {
      const t = theme() === 'dark' ? 'light' : 'dark';
      document.documentElement.dataset.theme = t;
      try { localStorage.setItem('cw-theme', t); } catch { /* storage unavailable */ }
      refresh();
    }
    if (act === 'logout') { await logout(); toast('Logged out'); navigate('/'); }
  });
  return root;
}

function shareProfile() {
  const url = `${location.origin}/@${store.me.username}`;
  const box = el(html`<div class="share-profile"><p class="small muted">Anyone with this link can see your public profile and public videos.</p>
    <div class="share-url"><input readonly value="${url}" aria-label="Profile link"><button class="btn btn-primary sp-copy">Copy link</button></div>
    ${navigator.share ? html`<button class="btn btn-block sp-share">${icons.share} Spread…</button>` : ''}</div>`);
  const m = modal(box, { title: 'Spread my profile' });
  $('.sp-copy', box).addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(url); toast('Link copied', 'success'); } catch { $('input', box).select(); toast('Select the link and copy it', 'error'); }
  });
  $('.sp-share', box)?.addEventListener('click', async () => { try { await navigator.share({ title: `@${store.me.username} on Vemy`, url }); m.close(); } catch { /* cancelled */ } });
}

async function accountPage(s) {
  const root = page('Account');
  const methods = await signInMethods().catch(() => []);
  const usesPassword = methods.includes('password');
  const joined = s.account.createdAt ? new Date(s.account.createdAt).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' }) : '-';
  const info = el(html`<div class="set-card set-info">
    <button type="button" class="set-row acc-username"><span class="sr-text"><span class="sr-label">Username</span><span class="sr-sub">${s.account.usernameNextChange > Date.now()
      ? `You can change it again on ${new Date(s.account.usernameNextChange).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })}` : 'Change once every 30 days'}</span></span>
      <span class="sr-value">@${s.account.username}</span><span class="sr-chev">${icons.chevron}</span></button>
    <div class="set-row static"><span class="sr-text"><span class="sr-label">Email</span><span class="sr-sub">Only you can see this</span></span><span class="sr-value">${s.account.email || '-'}</span></div>
    <div class="set-row static"><span class="sr-text"><span class="sr-label">Email verified</span></span><span class="sr-value">${s.account.emailVerified ? 'Yes' : 'Not yet'}</span></div>
    <div class="set-row static"><span class="sr-text"><span class="sr-label">Signs in with</span></span><span class="sr-value">${methods.length ? methods.map((m) => (m === 'password' ? 'Email and password' : m === 'google.com' ? 'Google' : m === 'facebook.com' ? 'Facebook' : m)).join(', ') : '-'}</span></div>
    <div class="set-row static"><span class="sr-text"><span class="sr-label">Joined</span></span><span class="sr-value">${joined}</span></div></div>`);
  const pw = el(html`<section class="set-group"><h2>Password</h2><div class="set-card"><div class="set-row static"><span class="sr-text">
    ${usesPassword ? html`<span class="sr-label">Change password</span><span class="sr-sub">We'll email a secure link to ${s.account.email} to set a new password.</span>`
      : html`<span class="sr-label">No Vemy password</span><span class="sr-sub">You sign in with ${methods.includes('google.com') ? 'Google' : 'another provider'}, so your password is managed there.</span>`}
    </span>${usesPassword ? html`<button class="btn btn-sm acc-reset">Send link</button>` : ''}</div></div></section>`);
  const danger = group('', [row({ icon: icons.trash, label: 'Delete account', sub: 'Permanently removes your profile, videos and data', act: 'delete', danger: true })]);
  $('.set-body', root).append(info, pw, danger);
  $('.acc-username', root).addEventListener('click', () => changeUsername());
  $('.acc-reset', root)?.addEventListener('click', async (e) => {
    e.currentTarget.disabled = true;
    try { const to = await sendResetLink(); toast(`Link sent to ${to}. Check your inbox (and spam folder).`, 'success'); } catch (ex) { toast(ex.message, 'error'); e.currentTarget.disabled = false; }
  });
  $('[data-act=delete]', root).addEventListener('click', async () => {
    try { deleteAccount((await api.get(`/api/users/${encodeURIComponent(store.me.username)}`)).user); } catch (ex) { toast(ex.message, 'error'); }
  });
  return root;
}

async function messagesPage(s) {
  const root = page('Direct messages');
  const c = choice('dm', [
    ['friends', 'Friends', 'Your Buddies who are also your fans, plus anyone you have already written to.'],
    ['chatted', "People you've chatted with", 'Only people you have written to before. Nobody new can start a chat.'],
    ['none', 'No one', 'Nobody can send you messages, including replies. Your old chats stay so you can read them.'],
  ], s.dmPolicy);
  $('.set-body', root).append(el('<p class="set-note">Who can send you direct messages. This is checked by the server, not just the app.</p>'), c);
  c.addEventListener('change', (e) => save({ dmPolicy: e.target.value }));
  return root;
}

async function postsPage(s) {
  const root = page('Defaults for new posts');
  const aud = choice('aud', [
    ['public', 'Public', 'Anyone on Vemy can see it'],
    ['followers', 'Fans', 'Only your fans'],
    ['circle', 'A Circle', 'Only members of the Circle you choose'],
    ['private', 'Only me', 'Nobody else'],
  ], s.defaults.privacy);
  const opts = el('<div class="set-card"></div>');
  opts.append(toggle('comments', 'Allow comments', '', s.defaults.comments));
  $('.set-body', root).append(el('<p class="set-note">Used to fill in the upload form. You can still change them for each post.</p>'),
    el('<h2 class="set-sub">Audience</h2>'), aud, el('<h2 class="set-sub">Interactions</h2>'), opts);
  aud.addEventListener('change', (e) => save({ defaults: { privacy: e.target.value } }));
  opts.addEventListener('change', (e) => save({ defaults: { [e.target.name]: e.target.checked } }));
  return root;
}

async function notificationsPage(s) {
  const root = page('Notifications');
  const card = el('<div class="set-card"></div>');
  for (const [k, label, sub] of NOTIFS) card.append(toggle(k, label, sub, s.notifications[k]));
  $('.set-body', root).append(el('<p class="set-note">Choose what appears in your Activity. When a type is off, other people\'s actions no longer create those notifications for you, and the ones already in Activity are cleared. Messages always appear in Messages.</p>'), card);
  card.addEventListener('change', (e) => save({ notifications: { [e.target.name]: e.target.checked } }));
  return root;
}

async function wellbeingPage(s) {
  const root = page('Time and well-being');
  const current = s.breakMinutes || 0;
  const c = choice('brk', [['0', 'Off'], ['15', 'After 15 minutes'], ['30', 'After 30 minutes'], ['45', 'After 45 minutes'], ['60', 'After 1 hour'], ['90', 'After 1.5 hours']], String(current));
  const mins = await minutesToday();
  $('.set-body', root).append(
    el(html`<div class="set-card set-info"><div class="set-row static"><span class="sr-text"><span class="sr-label">Time on Vemy today</span><span class="sr-sub">All your devices, while the app is open. Updated every few minutes.</span></span><span class="sr-value wb-today">${mins} min</span></div></div>`),
    el('<h2 class="set-sub">Break reminder</h2>'),
    el('<p class="set-note">Vemy will suggest a short break after this much time without one. Saved to your account, so it applies on all your devices.</p>'), c);
  c.addEventListener('change', async (e) => {
    try { await setBreakMinutes(Number(e.target.value)); toast('Saved', 'success'); } catch (ex) { toast(ex.message, 'error'); }
  });
  return root;
}

async function storagePage() {
  const root = page('Free up space');
  const body = $('.set-body', root);
  async function render() {
    const d = await draftStats();
    let used = null;
    try { used = (await navigator.storage?.estimate?.())?.usage ?? null; } catch { /* not supported */ }
    let cacheCount = 0;
    try { cacheCount = (await caches.keys()).length; } catch { /* not supported */ }
    body.replaceChildren(
      el(html`<div class="set-card set-info"><div class="set-row static"><span class="sr-text"><span class="sr-label">Vemy storage on this device</span></span><span class="sr-value">${used == null ? 'Unknown' : fmtMB(used)}</span></div></div>`),
      el('<h2 class="set-sub">What you can remove</h2>'),
      el(html`<div class="set-card">
        <div class="set-row static"><span class="sr-text"><span class="sr-label">Unsent drafts</span><span class="sr-sub">${d.count} saved clip${d.count === 1 ? '' : 's'} · ${fmtMB(d.bytes)} - kept so a failed upload can be retried</span></span><button class="btn btn-sm st-drafts" ${d.count ? '' : 'disabled'}>Delete</button></div>
        <div class="set-row static"><span class="sr-text"><span class="sr-label">Offline page cache</span><span class="sr-sub">${cacheCount ? 'The page shown when you are offline' : 'Nothing cached'}</span></span><button class="btn btn-sm st-cache" ${cacheCount ? '' : 'disabled'}>Clear</button></div></div>`),
      el('<p class="set-note">Your posts, messages and account are stored on Vemy, not on this device, so nothing here deletes them.</p>'));
    $('.st-drafts', body).addEventListener('click', async () => {
      const m = modal(el(html`<div><p>Delete ${d.count} unsent draft${d.count === 1 ? '' : 's'}? Clips that failed to upload can't be retried after this.</p><div class="btn-row end"><button class="btn sd-no">Cancel</button><button class="btn btn-danger sd-yes">Delete</button></div></div>`), { title: 'Delete drafts' });
      $('.sd-no', m.body).addEventListener('click', () => m.close());
      $('.sd-yes', m.body).addEventListener('click', async () => { await clearAllDrafts().catch(() => {}); m.close(); toast('Drafts deleted', 'success'); render(); });
    });
    $('.st-cache', body).addEventListener('click', async () => {
      try { for (const k of await caches.keys()) await caches.delete(k); toast('Cache cleared', 'success'); } catch { toast('Could not clear the cache', 'error'); }
      render();
    });
  }
  await render();
  return root;
}
