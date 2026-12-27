import { getStats, fmtUsers } from './user-stats.js';
// Sign in / sign up with Firebase Authentication: email + password, Google or Facebook.
// After the first sign-in every account picks a Vemy username (the "profile" step).
import { api, store } from '../api.js';
import { fb } from '../firebase.js';
import { html, el, $, $$, modal, toast, raw } from '../ui.js';
import { icons } from '../icons.js';

const PROVIDER_ICONS = {
  google: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="#4285F4" d="M22.5 12.3c0-.8-.1-1.5-.2-2.2H12v4.2h5.9a5 5 0 01-2.2 3.3v2.7h3.5c2.1-1.9 3.3-4.7 3.3-8z"/><path fill="#34A853" d="M12 23c3 0 5.5-1 7.3-2.7l-3.5-2.7c-1 .7-2.3 1.1-3.8 1.1-2.9 0-5.4-2-6.3-4.6H2.1v2.8A11 11 0 0012 23z"/><path fill="#FBBC05" d="M5.7 14.1a6.6 6.6 0 010-4.2V7.1H2.1a11 11 0 000 9.8z"/><path fill="#EA4335" d="M12 5.4c1.6 0 3.1.6 4.2 1.7l3.2-3.2A11 11 0 002.1 7.1l3.6 2.8C6.6 7.4 9.1 5.4 12 5.4z"/></svg>',
  facebook: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><circle cx="12" cy="12" r="11" fill="#1877F2"/><path fill="#fff" d="M13.4 19.5v-6h2l.3-2.4h-2.3V9.6c0-.7.2-1.2 1.2-1.2h1.2V6.3c-.2 0-1-.1-1.8-.1-1.8 0-3 1.1-3 3.1v1.8h-2v2.4h2v6z"/></svg>',
};

const FB_ERRORS = {
  'auth/invalid-credential': 'Incorrect email or password.',
  'auth/wrong-password': 'Incorrect email or password.',
  'auth/user-not-found': 'Incorrect email or password.',
  'auth/invalid-email': 'Enter a valid email address.',
  'auth/email-already-in-use': 'An account with this email already exists. Log in instead.',
  'auth/weak-password': 'Password must be at least 8 characters.',
  'auth/too-many-requests': 'Too many attempts. Try again in a few minutes.',
  'auth/user-disabled': 'This account has been suspended for breaking the community guidelines.',
  'auth/popup-closed-by-user': 'Sign-in was cancelled.',
  'auth/cancelled-popup-request': 'Sign-in was cancelled.',
  'auth/popup-blocked': 'Your browser blocked the sign-in window. Allow pop-ups for this site and try again.',
  'auth/account-exists-with-different-credential': 'This email already uses another sign-in method. Use that method instead.',
  'auth/operation-not-allowed': 'This sign-in method is not turned on for this site yet.',
  'auth/network-request-failed': 'Network error - check your connection.',
  'auth/unauthorized-domain': 'Google sign-in is not set up for this address yet (see SETUP.md, "Google sign-in on iPhone").',
};
const message = (e) => FB_ERRORS[e?.code] || e?.message || 'Something went wrong.';
// a redirect sign-in that failed after coming back to the site
window.addEventListener('vemy-signin-error', (e) => toast(message(e.detail), 'error'));

let configPromise = null;
const authConfig = () => (configPromise ??= api.get('/api/auth/config').catch(() => ({ inviteRequired: false, providers: [] })));

/** Suggest a username from a name or email: letters, digits, "_" and "." only. */
const suggestName = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[^\w.]/g, '').replace(/^[._]+|[._]+$/g, '').slice(0, 20);

/**
 * Login / sign-up box. onDone(user) runs once the person is fully signed in with a profile.
 * step: 'choose' (method list), 'form' (email form), 'forgot', 'profile' (pick a username).
 */
export function authForm({ mode = 'login', step = 'form', onDone } = {}) {
  const root = el(html`<div class="auth">
    <div class="auth-logo" aria-hidden="true">${icons.logo}${icons.wordmark}</div>
    <h2 class="auth-title"></h2>
    <p class="auth-join" hidden></p>
    <div class="auth-choose">
      <div class="auth-providers"></div>
      <button type="button" class="auth-opt auth-email-opt">${icons.mail}<span></span></button>
    </div>
    <form class="form auth-form" novalidate>
      <button type="button" class="link-btn auth-back">← Other ways</button>
      <div class="auth-providers auth-providers-inline"></div>
      <label class="field"><span>Email</span><input name="email" type="email" required autocomplete="email" autocapitalize="off" spellcheck="false" placeholder="you@example.com"></label>
      <label class="field"><span>Password</span><input name="password" type="password" required minlength="8" autocomplete="current-password" placeholder="At least 8 characters"></label>
      <label class="field reg-only"><span>Username</span><input name="username" minlength="3" maxlength="24" autocomplete="username" autocapitalize="off" spellcheck="false" placeholder="e.g. sunny.days"></label>
      <label class="field reg-only"><span>Display name</span><input name="displayName" maxlength="40" autocomplete="name" placeholder="How people see you"></label>
      <label class="field reg-only invite-field" hidden><span>Invite code</span><input name="inviteCode" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Ask the group owner for the code"></label>
      <p class="form-error" role="alert" hidden></p>
      <button type="button" class="link-btn login-only auth-forgot-link">Forgot password?</button>
      <button class="btn btn-primary btn-block" type="submit"></button>
      <p class="muted small reg-only">Usernames use letters, numbers, "_" or "." (3-24 characters).</p>
    </form>
    <form class="form auth-forgot" novalidate>
      <p class="muted small">Enter the email on your account and we'll send a link to choose a new password.</p>
      <label class="field"><span>Email</span><input name="email" type="email" required autocomplete="email"></label>
      <p class="form-error" role="alert" hidden></p>
      <p class="form-ok small" role="status" hidden></p>
      <button class="btn btn-primary btn-block" type="submit">Send reset link</button>
      <button type="button" class="link-btn auth-forgot-back">← Back to log in</button>
    </form>
    <form class="form auth-profile" novalidate>
      <p class="muted small">One last step: choose the username people will see on Vemy.</p>
      <label class="field"><span>Username</span><input name="username" required minlength="3" maxlength="24" autocapitalize="off" spellcheck="false"></label>
      <label class="field"><span>Display name</span><input name="displayName" maxlength="40"></label>
      <label class="field invite-field" hidden><span>Invite code</span><input name="inviteCode" autocomplete="off" autocapitalize="off" spellcheck="false"></label>
      <p class="form-error" role="alert" hidden></p>
      <button class="btn btn-primary btn-block" type="submit">Continue</button>
      <button type="button" class="link-btn auth-signout">Use a different account</button>
    </form>
    <p class="auth-legal">By continuing, you agree to Vemy's <a href="/info/terms">Terms of Service</a> and confirm that you have read Vemy's <a href="/info/privacy">Privacy Policy</a>.</p>
    <div class="auth-switch">
      <span class="login-only">Don't have an account? <button type="button" class="link-btn" data-mode="register">Sign up</button></span>
      <span class="reg-only">Already have an account? <button type="button" class="link-btn" data-mode="login">Log in</button></span>
    </div>
  </div>`);

  const form = $('.auth-form', root);
  const forgot = $('.auth-forgot', root);
  const profile = $('.auth-profile', root);
  const err = (f, m) => { const e = $('.form-error', f); e.textContent = m || ''; e.hidden = !m; };
  let config = { inviteRequired: false, providers: [] };

  const setStep = (st) => {
    step = st;
    root.dataset.step = st;
    $('.auth-title', root).textContent = st === 'profile' ? 'Create your profile' : st === 'forgot' ? 'Reset password' : mode === 'login' ? 'Log in to Vemy' : 'Sign up for Vemy';
    if (st === 'form') form.email.focus({ preventScroll: true });
    if (st === 'profile') profile.username.focus({ preventScroll: true });
  };
  const setMode = (m) => {
    mode = m;
    root.dataset.mode = m;
    $('.auth-email-opt span', root).textContent = m === 'login' ? 'Use email and password' : 'Sign up with email';
    $('button[type=submit]', form).textContent = m === 'login' ? 'Log in' : 'Create account';
    if (m === 'register') {
      getStats().then((s) => { const j = $('.auth-join', root); if (s?.users > 0) { j.textContent = `Join ${fmtUsers(s.users)} ${s.users === 1 ? 'person' : 'people'} on Vemy`; j.hidden = false; } }).catch(() => {});
    }
    form.password.autocomplete = m === 'login' ? 'current-password' : 'new-password';
    form.username.required = m === 'register';
    err(form, '');
    setStep(step);
  };
  $$('[data-mode]', root).forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));
  $('.auth-email-opt', root).addEventListener('click', () => setStep('form'));
  $('.auth-back', root).addEventListener('click', () => setStep('choose'));
  if (step === 'form') $('.auth-back', root).remove();
  setMode(mode);

  async function finish() {
    await store.refresh();
    if (store.needsProfile) {
      const u = (await fb()).auth.currentUser;
      profile.username.value ||= suggestName(form.username.value || u?.displayName || u?.email?.split('@')[0]);
      profile.displayName.value ||= form.displayName.value || u?.displayName || '';
      profile.inviteCode.value ||= form.inviteCode.value;
      setStep('profile');
      return;
    }
    toast(`Welcome, ${store.me.displayName}!`, 'success');
    onDone?.(store.me);
  }

  authConfig().then((c) => {
    config = c;
    for (const box of $$('.auth-providers', root)) {
      box.replaceChildren(...(c.providers || []).map((p) => {
        const b = el(html`<button type="button" class="auth-opt auth-provider" data-provider="${p.id}">${raw(PROVIDER_ICONS[p.id] || '')}<span>Continue with ${p.label}</span></button>`);
        b.addEventListener('click', async () => {
          const { auth, F } = await fb();
          const provider = p.id === 'facebook' ? new F.FacebookAuthProvider() : new F.GoogleAuthProvider();
          if (p.id === 'google') provider.setCustomParameters({ prompt: 'select_account' });
          // Apps added to the Home Screen can't keep a pop-up window: go to the provider and come back.
          const standalone = matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;
          const viaRedirect = async () => {
            try { sessionStorage.setItem('vemy-redirect', '1'); } catch { /* still try */ }
            await F.signInWithRedirect(auth, provider); // leaves the page
          };
          try {
            if (standalone && F.signInWithRedirect) { await viaRedirect(); return; }
            try {
              await F.signInWithPopup(auth, provider);
            } catch (e) {
              // pop-ups blocked or not possible in this browser (in-app browsers): use a redirect instead
              if (F.signInWithRedirect && ['auth/popup-blocked', 'auth/operation-not-supported-in-this-environment', 'auth/web-storage-unsupported'].includes(e?.code)) { await viaRedirect(); return; }
              throw e;
            }
            await finish();
          } catch (e) { err(step === 'choose' ? form : form, message(e)); if (step === 'choose') toast(message(e), 'error'); }
        });
        return b;
      }));
      if (box.classList.contains('auth-providers-inline') && c.providers?.length) box.append(el('<p class="auth-or"><span>or</span></p>'));
    }
    for (const f of $$('.invite-field', root)) f.hidden = !c.inviteRequired;
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    err(form, '');
    const { auth, F } = await fb();
    const email = form.email.value.trim();
    const password = form.password.value;
    const submit = $('button[type=submit]', form);
    submit.disabled = true;
    try {
      if (mode === 'login') {
        await F.signInWithEmailAndPassword(auth, email, password);
        await finish();
        return;
      }
      const username = form.username.value.trim();
      if (!/^[a-z0-9_.]{3,24}$/i.test(username)) throw new Error('Username must be 3-24 characters: letters, numbers, _ or .');
      if (password.length < 8) throw new Error('Password must be at least 8 characters.');
      if (config.inviteRequired && !form.inviteCode.value.trim()) throw new Error('Enter the invite code.');
      const cred = await F.createUserWithEmailAndPassword(auth, email, password);
      try {
        await api.post('/api/auth/profile', { username, displayName: form.displayName.value.trim() || username, inviteCode: form.inviteCode.value.trim() });
      } catch (ex) {
        // Username taken or wrong invite: remove the half-made login so the person can simply try again.
        await cred.user.delete().catch(() => F.signOut(auth));
        throw ex;
      }
      // Posting, commenting and messaging need a verified email (checked by the Firestore rules).
      await F.sendEmailVerification(cred.user).then(() => toast('We sent a verification link to your email.', 'success')).catch(() => {});
      await finish();
    } catch (ex) {
      err(form, message(ex));
    } finally { submit.disabled = false; }
  });

  profile.addEventListener('submit', async (e) => {
    e.preventDefault();
    err(profile, '');
    try {
      await api.post('/api/auth/profile', { username: profile.username.value.trim(), displayName: profile.displayName.value.trim(), inviteCode: profile.inviteCode.value.trim() });
      await finish();
    } catch (ex) { err(profile, ex.message); }
  });
  $('.auth-signout', root).addEventListener('click', async () => { await logout(); setStep('choose'); });

  $('.auth-forgot-link', root).addEventListener('click', () => { forgot.email.value = form.email.value; setStep('forgot'); forgot.email.focus(); });
  $('.auth-forgot-back', root).addEventListener('click', () => setStep('form'));
  forgot.addEventListener('submit', async (e) => {
    e.preventDefault();
    err(forgot, '');
    const ok = $('.form-ok', forgot);
    ok.hidden = true;
    try {
      const { auth, F } = await fb();
      await F.sendPasswordResetEmail(auth, forgot.email.value.trim());
      ok.textContent = 'If an account uses this email, a reset link is on its way. Check your inbox (and spam folder).';
      ok.hidden = false;
    } catch (ex) {
      if (ex.code === 'auth/user-not-found') { ok.textContent = 'If an account uses this email, a reset link is on its way.'; ok.hidden = false; } else err(forgot, message(ex));
    }
  });
  return root;
}

export async function logout() {
  const { auth, F } = await fb();
  await F.signOut(auth);
  await store.refresh();
}

/** How this account signs in, e.g. ['password'] or ['google.com']. */
export async function signInMethods() {
  const { auth } = await fb();
  return (auth.currentUser?.providerData || []).map((p) => p.providerId);
}
/** Email a password-reset link to the signed-in account's own address. */
export async function sendResetLink() {
  const { auth, F } = await fb();
  const email = auth.currentUser?.email;
  if (!email) throw new Error('This account has no email address.');
  try { await F.sendPasswordResetEmail(auth, email); } catch (ex) { throw new Error(message(ex)); }
  return email;
}

let pending = null;
/** Show the auth modal (used whenever a logged-out user tries to interact). */
export function openAuthModal(mode = 'login', step = 'choose') {
  if (pending) return pending;
  pending = new Promise((resolve) => {
    let user = null;
    const m = modal(authForm({ mode, step, onDone: (u) => { user = u; m.close(); } }), {
      title: 'Log in to Vemy', cls: 'modal-auth', onClose: () => { pending = null; resolve(user); },
    });
  });
  return pending;
}
export const openProfileSetup = () => openAuthModal('register', 'profile');

/** Ensure the user is logged in; prompts if needed. Resolves to the user or null. */
export async function ensureLogin() {
  if (store.me) return store.me;
  return openAuthModal(store.needsProfile ? 'register' : 'login', store.needsProfile ? 'profile' : 'choose');
}
