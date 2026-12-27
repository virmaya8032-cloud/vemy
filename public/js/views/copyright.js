// Copyright notice (from a copyright owner) and counter notice (from the uploader of a removed video).
// Copyright Act 1987, Part VIB: notices are handled by the admins within 48 hours (see /info/copyright).
import { api, store } from '../api.js';
import { html, el, $, toast } from '../ui.js';
import { navigate } from '../router.js';
import { ensureLogin } from '../components/auth.js';

const videoIdFrom = (s) => {
  const t = String(s || '').trim();
  const m = t.match(/\/video\/([\w-]+)/) || t.match(/[?&]v=([\w-]+)/);
  return m ? m[1] : /^[\w-]{6,}$/.test(t) ? t : '';
};

export async function copyrightNoticeView({ query }) {
  if (!store.me) { await ensureLogin(); if (!store.me) return { el: el('<div class="page narrow"><p class="muted">Log in to send a copyright notice.</p></div>') }; }
  const root = el(html`<div class="page narrow copyright-page">
    <h1>Copyright notice</h1>
    <p class="muted">Use this form if you own the copyright in a work (or are authorised to act for the owner) and a video on Vemy uses it without permission. We act on complete notices within 48 hours.</p>
    <form class="form cr-notice">
      <label class="field"><span>Link to the video on Vemy</span><input name="video" required value="${query.video ? `${location.origin}/video/${query.video}` : ''}" placeholder="https://tiktik-14a52.web.app/@name/video/…"></label>
      <label class="field"><span>Your full name or company (owner or authorised agent)</span><input name="name" required maxlength="100"></label>
      <label class="field"><span>Email for our reply</span><input name="email" type="email" required maxlength="120" value="${store.me?.email || ''}"></label>
      <label class="field"><span>The work you own</span><textarea name="work" required minlength="10" maxlength="600" rows="3" placeholder="e.g. the song &quot;…&quot; (2024), written and recorded by …"></textarea></label>
      <label class="field"><span>Where the original can be found <small class="muted">optional</small></span><input name="original" maxlength="300" placeholder="link to the original"></label>
      <label class="check"><input type="checkbox" name="goodFaith" required> I believe in good faith that this use is not authorised by the copyright owner, its agent or the law.</label>
      <label class="check"><input type="checkbox" name="accurate" required> The information in this notice is accurate, and I am the copyright owner or authorised to act for the owner. I understand that a knowingly false notice is an offence.</label>
      <p class="form-error" role="alert" hidden></p>
      <div class="btn-row end"><button class="btn btn-primary">Send notice</button></div>
    </form>
  </div>`);
  const form = $('.cr-notice', root);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('.form-error', form);
    const videoId = videoIdFrom(form.video.value);
    if (!videoId) { err.textContent = 'Paste the link to the video on Vemy.'; err.hidden = false; return; }
    try {
      const r = await api.post('/api/copyright/notice', {
        videoId, name: form.name.value, email: form.email.value, work: form.work.value, original: form.original.value,
        goodFaith: form.goodFaith.checked, accurate: form.accurate.checked,
      });
      toast(r.duplicate ? 'You already sent a notice for this video. We are reviewing it.' : 'Notice sent. We will act on it within 48 hours.', 'success');
      navigate('/info/copyright');
    } catch (ex) { err.textContent = ex.message; err.hidden = false; }
  });
  return { el: root };
}

export async function counterNoticeView({ query }) {
  if (!store.me) { await ensureLogin(); if (!store.me) return { el: el('<div class="page narrow"><p class="muted">Log in to send a counter notice.</p></div>') }; }
  const root = el(html`<div class="page narrow copyright-page">
    <h1>Counter notice</h1>
    <p class="muted">If your video was removed after a copyright notice and you believe that was a mistake (for example, you own the music or have a licence), tell us here. We send your counter notice to the person who complained. If they do not start court action within 10 business days, your video may be restored.</p>
    <form class="form cr-counter">
      <label class="field"><span>Link to your removed video</span><input name="video" required value="${query.video ? `${location.origin}/video/${query.video}` : ''}"></label>
      <label class="field"><span>Your full name</span><input name="name" required maxlength="100"></label>
      <label class="field"><span>Why the removal was a mistake</span><textarea name="statement" required minlength="20" maxlength="1500" rows="5" placeholder="e.g. I composed this music myself / I have a licence from …"></textarea></label>
      <label class="check"><input type="checkbox" name="sworn" required> I believe in good faith that the video was removed by mistake, and the information here is true.</label>
      <p class="form-error" role="alert" hidden></p>
      <div class="btn-row end"><button class="btn btn-primary">Send counter notice</button></div>
    </form>
  </div>`);
  const form = $('.cr-counter', root);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('.form-error', form);
    const videoId = videoIdFrom(form.video.value);
    if (!videoId) { err.textContent = 'Paste the link to your removed video.'; err.hidden = false; return; }
    try {
      await api.post('/api/copyright/counter', { videoId, name: form.name.value, statement: form.statement.value, sworn: form.sworn.checked });
      toast('Counter notice sent. We will let you know what happens.', 'success');
      navigate('/inbox');
    } catch (ex) { err.textContent = ex.message; err.hidden = false; }
  });
  return { el: root };
}
