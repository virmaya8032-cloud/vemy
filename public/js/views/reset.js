import { html, el } from '../ui.js';

/** Password resets are handled by Firebase: the email link opens Firebase's own reset page. */
export async function resetView() {
  return { el: el(html`<div class="page narrow"><div class="empty-state"><h2>Reset your password</h2>
    <p class="muted">Use "Forgot password?" on the log in screen. We'll email you a link to choose a new password.</p>
    <a class="btn btn-primary" href="/login">Log in</a></div></div>`) };
}
