import { api, store } from '../api.js';
import { uploadToCloudinary, discardUpload, warmSmallCopy, LIMITS } from '../backend/cloudinary.js';
import { PRIVATE_MEDIA } from '../backend/routes.js';

// A finished file handed over from another tool (e.g. Photos to Video) to be posted here.
let pendingUpload = null;
let pendingEdited = false;
/** Hand a file to the upload screen. edited = made on this phone by a Vemy tool (already phone-sized MP4: not shrunk again). */
export function setPendingUpload(file, { edited = false } = {}) { pendingUpload = file; pendingEdited = edited; }

const AUDIENCE_HELP = {
  public: 'Everyone, on Vemy and on the web. Public videos are stored on Cloudinary and can be shared by link.',
  followers: 'Only your fans. Stored privately (max 10 MB on the free plan).',
  circle: 'Only current members of the Circle you choose. Stored privately (max 10 MB on the free plan).',
  private: 'Only you. Stored privately (max 10 MB on the free plan).',
};
import { html, el, $, $$, toast, modal, fmtCount, fmtTime, timeAgo, debounce } from '../ui.js';
import { icons } from '../icons.js';
import { authForm } from '../components/auth.js';
import { navigate, refresh } from '../router.js';
import { openRecorder } from '../components/studio.js';
import { openEditor } from '../components/editor.js';
import { emitVideoUpdate } from '../components/player.js';
import { setAudience, moves } from '../components/admin-audience.js';
import { checkMedia, warmSafety, reportBlocked, reportUnsure, releaseSafetyModel, BLOCKED_MESSAGE } from '../components/safety-check.js';
import { compressVideo, canRender, shrinkPhoto, isIOS, nativeCapture } from '../components/media-tools.js';
import { newDraftId, savePostFiles, savePostInfo, getPostDraft, deletePostDraft, draftsSection } from '../components/post-drafts.js';

const MAX_BYTES = LIMITS.videoBytes;
const MAX_SECONDS = LIMITS.videoSeconds;

export function loginRequired(message) {
  const root = el(html`<div class="page narrow"><div class="empty-state"><h2>Log in to continue</h2><p class="muted">${message}</p></div></div>`);
  $('.empty-state', root).append(authForm({ onDone: () => refresh() }));
  return { el: root };
}

export async function loginView({ query }) {
  const next = query.next && query.next.startsWith('/') && !query.next.startsWith('//') ? query.next : '/';
  if (store.me) { navigate(next, { replace: true }); return { el: el('<div></div>') }; }
  const root = el('<div class="page narrow login-page"></div>');
  const errors = {
    oauth: "We couldn't sign you in with that account. Please try again.",
    state: 'That sign-in link expired or was opened in another browser. Please try again.',
    cancelled: 'Sign-in was cancelled.',
    invite: 'This Vemy is invite-only. Enter the invite code, then continue with Google or Facebook.',
    suspended: 'This account has been suspended for breaking the community guidelines.',
    provider: 'That sign-in method is not available.',
  };
  if (errors[query.error]) root.append(el(html`<p class="form-error" role="alert">${errors[query.error]}</p>`));
  root.append(authForm({ mode: query.mode === 'register' ? 'register' : 'login', onDone: () => navigate(next, { replace: true }) }));
  return { el: root };
}

/** Read duration/dimensions from a local file via a detached <video>. */
// (Browser-recorded WebM reports an infinite duration until it is seeked to the end.)
function probe(url) {
  return new Promise((resolve, reject) => {
    const v = document.createElement('video');
    v.preload = 'metadata';
    v.muted = true;
    v.onloadedmetadata = () => {
      // Some WebM files report Infinity until seeked to the end.
      if (v.duration === Infinity) {
        v.currentTime = 1e9;
        v.ontimeupdate = () => { v.ontimeupdate = null; resolve({ duration: v.duration, width: v.videoWidth, height: v.videoHeight }); };
      } else resolve({ duration: v.duration, width: v.videoWidth, height: v.videoHeight });
    };
    v.onerror = () => reject(new Error("This file can't be played in your browser."));
    v.src = url;
  });
}

/** Re-encode a cover frame small enough for private storage (<= 300 KB). */
async function shrinkCover(blob) {
  const bmp = await createImageBitmap(blob);
  const scale = Math.min(1, 480 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  return new Promise((r) => c.toBlob(r, 'image/jpeg', 0.72));
}

/** Draw the frame at time t of a playing <video> into a JPEG blob. */
function captureFrame(video) {
  const w = video.videoWidth;
  const h = video.videoHeight;
  if (!w || !h) return Promise.resolve(null);
  const scale = Math.min(1, 720 / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
}

export async function uploadView({ query = {} } = {}) {
  if (!store.me) return loginRequired('Upload videos and spread them to the Vemy community.');
  // Optional starting point: "Use this sound" (?sound=ID).
  let music = null;
  if (query.sound) {
    try {
      const { sound } = await api.get(`/api/sounds/${encodeURIComponent(query.sound)}`);
      music = { url: sound.audioUrl, title: sound.title, soundId: sound.id, start: 0, duration: sound.duration };
    } catch (ex) { toast(ex.message, 'error'); }
  }
  const root = el(html`<div class="page upload">
    <h1>Upload</h1>
    <p class="muted up-sub">Post a video to your account</p>
    ${music ? '' : html`<div class="seg up-mode" role="tablist" aria-label="What to post">
      <button type="button" role="tab" data-mode="video" aria-selected="true">${icons.play16 || ''} Video</button>
      <button type="button" role="tab" data-mode="photos" aria-selected="false">${icons.photos} Photos</button></div>`}
    <div class="up-banners"></div>
    <div class="up-drafts"></div>
    <div class="up-grid">
      <div class="up-photos" hidden>
        <label class="drop-photos" tabindex="0">
          <input type="file" accept="image/*" multiple class="sr-only" name="photos">
          <span class="drop-ic">${icons.photos}</span>
          <strong>Select photos</strong>
          <span class="muted small">1 to 10 photos · JPEG, PNG or WebP · made smaller on your phone before uploading</span>
          <span class="btn btn-primary">Select photos</span>
        </label>
        <ol class="ph-pick" aria-label="Chosen photos"></ol>
        <button type="button" class="btn btn-block ph-edit" hidden>${icons.wand} Edit: filters, effects, text, stickers</button>
        <p class="small muted ph-note">In the feed each photo shows for 3 seconds, and people can swipe through them.</p>
      </div>
      <div class="drop-wrap">
        <label class="drop" tabindex="0">
          <input type="file" accept="video/*" class="sr-only" name="file">
          <span class="drop-ic">${icons.upload}</span>
          <strong>Select video to upload</strong>
          <span class="muted">Or drag and drop a file</span>
          <span class="muted small">MP4, WebM or MOV · up to 3 minutes · Public: max 40 MB · Fans, Circle, Only me: max 10 MB</span>
          <span class="btn btn-primary">Select file</span>
        </label>
        <button type="button" class="btn btn-block up-record">${icons.camera} Record with camera</button>
      </div>
      <div class="up-preview" hidden>
        <video playsinline muted loop controls></video>
        <button type="button" class="btn btn-block up-edit">${icons.wand} Edit: filters, effects, text, sound</button>
        <div class="cover-pick">
          <span class="field-label">Cover <small class="muted">drag to choose a frame</small></span>
          <input type="range" min="0" max="1000" value="100" aria-label="Cover frame">
          <img alt="Cover preview" class="cover-img">
        </div>
        <p class="small muted up-saved" role="status" hidden>${icons.check || ''} Saved to Drafts on this phone</p>
        <button class="link-btn up-change">Change video</button>
      </div>
      <form class="form up-form" novalidate>
        <label class="field"><span>Caption <small class="muted cap-count">0/2200</small></span>
          <textarea name="caption" maxlength="2200" rows="4" placeholder="Describe your video. Add #hashtags and @mention friends."></textarea></label>
        <div class="btn-row"><button type="button" class="btn btn-sm ins" data-ins="#">#&nbsp;Hashtags</button><button type="button" class="btn btn-sm ins" data-ins="@">@&nbsp;Mention</button></div>
        <label class="field"><span>Sound name <small class="muted">optional</small></span><input name="sound" maxlength="100" placeholder="original sound - ${store.me.displayName}"></label>
        <label class="check up-music"><input type="checkbox" name="othersMusic"> This video uses music or sound by someone else</label>
        <p class="small muted up-music-note">Using a popular song? Make sure you have the right to use it. Vemy does not license music for you. Sounds by others can't be reused by other people.</p>
        <div class="field-row">
          <label class="field"><span>Audience</span><select name="privacy"><option value="public">Public</option><option value="followers">Fans</option><option value="circle">A Circle</option><option value="private">Only me</option></select></label>
        </div>
        <label class="field up-circle" hidden><span>Circle</span><select name="circleId"></select></label>
        <label class="field up-keep" hidden><span>Keep in the Circle for</span><select name="keepDays"><option value="7">7 days</option><option value="30" selected>30 days</option><option value="0">Until I delete it</option></select>
          <small class="muted">After this it disappears for everyone and is deleted.</small></label>
        <p class="up-audience" role="status"><strong class="ua-title"></strong> <span class="ua-help muted small"></span></p>
        <label class="check"><input type="checkbox" name="hideLikes"> Hide Hi5 count from others</label>
        <label class="check"><input type="checkbox" name="allowComments" checked> Allow Say</label>
        <label class="check up-rights"><input type="checkbox" name="rights" required> <span>I own this video and its sound, or I have permission to use them, and it has no nudity, sexual content or violence. I understand that posts breaking these rules are removed and my account may be suspended. <a href="/info/community-guidelines" target="_blank" rel="noopener">Community Guidelines</a> · <a href="/info/copyright" target="_blank" rel="noopener">Copyright</a></span></label>
        <div class="progress" hidden><div class="progress-bar"></div><span class="progress-label">0%</span></div>
        <p class="form-error" role="alert" hidden></p>
        <div class="btn-row end"><button type="button" class="btn up-discard">Discard</button><button class="btn btn-primary up-post" disabled>Post</button></div>
      </form>
    </div>
  </div>`);

  let mode = 'video'; // or 'photos'
  const drop = $('.drop-wrap .drop', root);
  const dropWrap = $('.drop-wrap', root);
  const fileInput = $('.drop-wrap input[type=file]', root);
  const preview = $('.up-preview', root);
  const pv = $('video', preview);
  const range = $('.cover-pick input', root);
  const coverImg = $('.cover-img', root);
  const form = $('.up-form', root);
  const err = $('.form-error', root);
  const postBtn = $('.up-post', root);
  // ---- audience: shown in words before publishing ----
  const circleRow = $('.up-circle', root);
  let circlesLoaded = false;
  async function renderAudience() {
    const p = form.privacy.value;
    circleRow.hidden = p !== 'circle';
    $('.up-keep', root).hidden = p !== 'circle';
    if (p === 'circle' && !circlesLoaded) {
      circlesLoaded = true;
      try {
        const { items } = await api.get('/api/circles');
        form.circleId.replaceChildren(...(items.length ? items.map((c) => el(html`<option value="${c.id}">${c.name}</option>`)) : [el('<option value="">No Circles yet - create one under Circles</option>')]));
        if (query.circle) form.circleId.value = query.circle;
      } catch (ex) { showError(ex.message); }
    }
    const name = p === 'circle' ? form.circleId.selectedOptions[0]?.textContent || 'a Circle' : null;
    $('.ua-title', root).textContent = `Audience: ${p === 'public' ? 'Public' : p === 'followers' ? 'Fans' : p === 'circle' ? `Circle - ${name}` : 'Only me'}.`;
    $('.ua-help', root).textContent = AUDIENCE_HELP[p];
  }
  form.privacy.addEventListener('change', renderAudience);
  form.circleId.addEventListener('change', renderAudience);
  // your defaults from Settings and privacy (a link that names an audience still wins)
  try {
    const d = (await api.get('/api/me/settings')).defaults;
    if (d) { form.privacy.value = d.privacy; form.allowComments.checked = d.comments; }
  } catch { /* keep the built-in defaults */ }
  if (query.audience && ['public', 'followers', 'circle', 'private'].includes(query.audience)) form.privacy.value = query.audience;
  renderAudience();
  let file = null;
  let meta = null;
  let coverBlob = null;
  let coverOffset = 0;
  let objectUrl = null;
  let coverUrl = null;
  // The unedited source, so re-editing starts from the original instead of re-compressing.
  let source = null; // { file, url }
  let exportInfo = ''; // how the editor made the file (shown with an upload error, to help fix it)
  let fileEdited = false; // made by the editor: already phone-sized, so not made smaller again
  let safetyP = null; // the safety check runs in the background while the caption is written
  async function checkAll(list) {
    let review = false;
    for (const f of list) {
      const isImg = String(f.type || '').startsWith('image/');
      const r = await checkMedia(isImg ? { images: [f] } : { video: f }).catch(() => ({ blocked: false }));
      if (r.blocked) return r;
      review ||= !!r.review;
    }
    return { blocked: false, review };
  }
  let soundId = music?.soundId || null;
  let soundTitle = music?.title || '';
  const urls = [];

  const showError = (m) => { err.textContent = m; err.hidden = !m; };

  // ---- drafts: a chosen / recorded / edited video is kept on this phone until it is posted or deleted ----
  const uid = store.uid;
  let draftId = null;
  let savedFile = null; // the file already in the draft (so it isn't written again)
  const KEEP_MAX = 150 * 1048576; // a gallery video bigger than this can be picked again, so it isn't copied
  const savedNote = $('.up-saved', root);
  const draftInfo = () => ({
    caption: form.caption.value, sound: form.sound.value, othersMusic: form.othersMusic.checked,
    privacy: form.privacy.value, circleId: form.circleId.value, keepDays: form.keepDays.value,
    hideLikes: form.hideLikes.checked, allowComments: form.allowComments.checked,
    soundId, soundTitle, coverFrac: meta?.duration ? coverOffset / meta.duration : 0.1, cover: coverBlob || null, exportInfo,
  });
  async function keepDraft() {
    if (mode !== 'video' || !file) return;
    if (savedFile !== file) {
      if (!fileEdited && file.size > KEEP_MAX) return;
      draftId ||= newDraftId();
      const src = source?.file && source.file !== file && source.file.size <= KEEP_MAX ? source.file : null;
      const ok = await savePostFiles(uid, draftId, { file, source: src, edited: fileEdited });
      if (!ok) { toast("Couldn't save a draft on this phone (storage full?). Post it now, or free some space.", 'error'); return; }
      savedFile = file;
    }
    await savePostInfo(uid, draftId, draftInfo());
    savedNote.hidden = false;
  }
  const keepSoon = debounce(() => { keepDraft().catch(() => {}); }, 700);
  async function openDraft(id) {
    const d = await getPostDraft(uid, id);
    if (!d) { toast('That draft is no longer on this phone.', 'error'); drafts.refresh(); return; }
    if (mode !== 'video' && $('.up-mode', root)) setMode('video');
    const i = d.info;
    form.caption.value = i.caption || ''; capCount();
    if (!soundId) form.sound.value = i.sound || '';
    form.othersMusic.checked = !!i.othersMusic;
    if (i.privacy) form.privacy.value = i.privacy;
    if (i.keepDays != null) form.keepDays.value = i.keepDays;
    form.hideLikes.checked = !!i.hideLikes;
    if (i.allowComments != null) form.allowComments.checked = !!i.allowComments;
    if (i.soundId !== undefined) { soundId = i.soundId || null; soundTitle = i.soundTitle || ''; music = soundTitle ? { soundId, title: soundTitle } : music; renderBanners(); }
    await renderAudience();
    if (i.circleId) { form.circleId.value = i.circleId; renderAudience(); }
    draftId = id;
    savedFile = d.file;
    setSource(d.source || d.file);
    await choose(d.file, { edited: d.edited, info: i.exportInfo || '' });
    if (file === d.file) {
      savedNote.hidden = false;
      pv.addEventListener('loadeddata', () => setCover(i.coverFrac ?? 0.1), { once: true });
      toast('Draft opened', 'success');
    }
  }

  function renderBanners() {
    const box = $('.up-banners', root);
    box.replaceChildren();
    if (soundTitle) {
      const b = el(html`<div class="up-banner">${icons.music}<span>Sound: <strong>${soundTitle}</strong></span><button type="button" class="link-btn">Remove</button></div>`);
      $('button', b).addEventListener('click', () => { music = null; soundId = null; soundTitle = ''; form.sound.disabled = false; form.sound.value = ''; renderBanners(); });
      box.append(b);
      form.sound.value = soundTitle;
      form.sound.disabled = !!soundId; // a reused sound keeps its own name
    }
  }

  async function choose(f, { edited = false, sources = null, info = '' } = {}) {
    exportInfo = info;
    showError('');
    if (!f) return;
    fileEdited = edited;
    // check the originals (not the edited copy): the same pictures, and much quicker to read
    const list = sources?.length ? sources : [f];
    safetyP = new Promise((res) => setTimeout(() => res(checkAll(list)), 1200)); // a moment later, once the page has settled
    const type = String(f.type || '').split(';')[0].toLowerCase();
    const isVideo = type.startsWith('video/') || (!type && /\.(mov|mp4|m4v|webm|3gp|qt)$/i.test(f.name || ''));
    if (!isVideo) return showError('Please choose a video.');
    // phone formats (iPhone .MOV, M4V, 3GP or no type) are the MP4 family: send them as MP4, nothing to set
    if (type !== 'video/mp4' && type !== 'video/webm') f = new File([f], (String(f.name || 'video').replace(/\.[^.]+$/, '') || 'video') + '.mp4', { type: 'video/mp4' });
    // Bigger phone videos are made smaller on this device before upload (see the submit step).
    if (f.size > MAX_BYTES && !canRender()) return showError('Videos can be up to 40 MB on the free plan.');
    if (f.size > 400 * 1048576) return showError('This video file is too large. Choose a shorter video.');
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = URL.createObjectURL(f);
    try {
      meta = await probe(objectUrl);
    } catch (ex) { return showError(ex.message); }
    if (meta.duration > MAX_SECONDS) return showError('Videos can be up to 3 minutes long.');
    file = f;
    pv.src = objectUrl;
    dropWrap.hidden = true;
    preview.hidden = false;
    postBtn.disabled = false;
    drafts.hidden = true;
    pv.addEventListener('loadeddata', () => setCover(0.1), { once: true });
    keepSoon();
  }

  /** Open the editor on the current source; the result replaces the file to post. */
  async function edit({ fromRecording = false } = {}) {
    if (!source) return false;
    pv.pause();
    const clips = [{ url: source.url, file: source.file }];
    const res = await openEditor({ clips, music });
    if (!res) return false;
    if (res.soundId !== undefined) {
      soundId = res.soundId;
      soundTitle = res.soundTitle;
      music = soundTitle ? { ...(music || {}), soundId, title: soundTitle } : null;
      if (!soundTitle) form.sound.disabled = false;
      renderBanners();
    }
    await choose(res.file, { edited: !!res.edited, sources: res.sources, info: res.exportInfo || '' });
    if (fromRecording) toast('Looks great! Add a caption and post.', 'success');
    return true;
  }

  function setSource(f) {
    const url = URL.createObjectURL(f);
    urls.push(url);
    source = { file: f, url };
  }

  async function record() {
    // iPhone: Record opens the phone's camera straight away (selfie or back camera, switch inside it);
    // the clip then goes to the editor for filters and effects, like an in-app recording.
    if (isIOS() && !music) {
      const f = await nativeCapture({ accept: 'video/*', facing: 'user' });
      if (!f) return;
      setSource(f);
      if (!(await edit({ fromRecording: true }))) await choose(f);
      return;
    }
    const rec = await openRecorder({ music, maxSeconds: 60 });
    if (!rec) return;
    // a clip from the phone's camera app (iPhone .MOV) goes through the normal file path, so it is converted as needed
    if (rec.native) { await pickFile(rec.blob); return; }
    const type = rec.blob.type.includes('mp4') ? 'video/mp4' : 'video/webm';
    setSource(new File([rec.blob], `recording.${type === 'video/mp4' ? 'mp4' : 'webm'}`, { type }));
    const edited = await edit({ fromRecording: true });
    if (!edited) {
      await choose(source.file);
    }
  }

  async function setCover(frac) {
    if (!meta) return;
    pv.pause();
    pv.currentTime = Math.min(meta.duration - 0.05, Math.max(0, meta.duration * frac));
    coverOffset = pv.currentTime;
    await new Promise((r) => pv.addEventListener('seeked', r, { once: true }));
    coverBlob = await captureFrame(pv);
    if (coverUrl) URL.revokeObjectURL(coverUrl);
    coverUrl = coverBlob ? URL.createObjectURL(coverBlob) : '';
    coverImg.src = coverUrl;
    keepSoon();
  }

  async function pickFile(f) {
    if (!f) return;
    setSource(f);
    // A chosen sound must be mixed in, so go straight to the editor.
    if (music && !(await edit())) { await choose(f); return; }
    if (!music) await choose(f);
  }

  fileInput.addEventListener('change', () => pickFile(fileInput.files[0]));
  drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } });
  for (const ev of ['dragenter', 'dragover']) drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); });
  for (const ev of ['dragleave', 'drop']) drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); });
  drop.addEventListener('drop', (e) => pickFile(e.dataTransfer.files[0]));
  range.addEventListener('change', () => setCover(range.value / 1000));
  $('.up-change', root).addEventListener('click', () => fileInput.click());
  $('.up-record', root).addEventListener('click', record);
  $('.up-edit', root).addEventListener('click', () => edit());
  renderBanners();
  const drafts = draftsSection(uid, { onOpen: (id) => openDraft(id).catch((ex) => showError(ex.message)) });
  $('.up-drafts', root).append(drafts);
  form.addEventListener('input', keepSoon);
  form.addEventListener('change', keepSoon);

  const capCount = () => { $('.cap-count', root).textContent = `${form.caption.value.length}/2200`; };
  form.caption.addEventListener('input', capCount);
  for (const b of $$('.ins', root)) {
    b.addEventListener('click', () => {
      const ta = form.caption;
      const pos = ta.selectionStart ?? ta.value.length;
      const pre = ta.value.slice(0, pos);
      const ins = (pre && !/\s$/.test(pre) ? ' ' : '') + b.dataset.ins;
      ta.value = pre + ins + ta.value.slice(pos);
      ta.focus();
      ta.selectionStart = ta.selectionEnd = pos + ins.length;
      capCount();
    });
  }

  $('.up-discard', root).addEventListener('click', async () => {
    if (draftId && file) {
      if (!confirm('Discard this video? It will also be removed from your Drafts.')) return;
      await deletePostDraft(uid, draftId);
    }
    draftId = null; savedFile = null; savedNote.hidden = true;
    drafts.refresh();
    pics.forEach((p) => URL.revokeObjectURL(p.url)); pics = []; renderPicks();
    file = null; meta = null; coverBlob = null; coverOffset = 0; source = null;
    pv.removeAttribute('src'); pv.load();
    form.reset(); capCount();
    preview.hidden = true; dropWrap.hidden = false; postBtn.disabled = true;
    fileInput.value = '';
    showError('');
    renderBanners();
    if ($('.up-mode', root)) setMode(mode);
  });

  // ---------------- Photos: a post of 1-10 pictures ----------------
  mode = query.mode === 'photos' && !music ? 'photos' : 'video';
  let pics = []; // [{ blob, width, height, url }]
  const photosBox = $('.up-photos', root);
  const pickList = $('.ph-pick', root);
  const photoInput = $('input[name=photos]', root);
  function setMode(m) {
    mode = m;
    for (const b of $$('.up-mode [data-mode]', root)) b.setAttribute('aria-selected', String(b.dataset.mode === m));
    photosBox.hidden = m !== 'photos';
    dropWrap.hidden = m === 'photos' || !!file;
    preview.hidden = m === 'photos' || !file;
    $('.up-sub', root).textContent = m === 'photos' ? 'Post photos to your account' : 'Post a video to your account';
    form.sound.closest('label').hidden = m === 'photos';
    form.caption.placeholder = m === 'photos' ? 'Describe your photos. Add #hashtags and @mention friends.' : 'Describe your video. Add #hashtags and @mention friends.';
    postBtn.disabled = m === 'photos' ? !pics.length : !file;
    showError('');
  }
  for (const b of $$('.up-mode [data-mode]', root)) b.addEventListener('click', () => setMode(b.dataset.mode));
  /** Make a picture phone-sized: at most 1080 px on the long side and small enough for one storage piece. */
  async function prepPhoto(f) {
    let blob = null;
    for (const [side, q] of [[1080, 0.82], [1080, 0.7], [900, 0.65]]) {
      blob = await shrinkPhoto(f, side, q);
      if (blob && blob.size <= 880_000) break;
    }
    if (!blob || blob.size > 880_000) throw new Error('One of the photos could not be made small enough.');
    const bmp = await createImageBitmap(blob);
    const out = { blob, width: bmp.width, height: bmp.height, url: URL.createObjectURL(blob) };
    bmp.close?.();
    return out;
  }
  function renderPicks() {
    pickList.replaceChildren(...pics.map((p, i) => {
      const li = el(html`<li class="ph-item"><img alt="Photo ${i + 1}"><span class="ph-n">${i + 1}</span>
        <button type="button" class="ph-left" aria-label="Move photo ${i + 1} earlier" ${i ? '' : 'disabled'}>‹</button>
        <button type="button" class="ph-del" aria-label="Remove photo ${i + 1}">×</button></li>`);
      $('img', li).src = p.url;
      $('.ph-del', li).addEventListener('click', () => { URL.revokeObjectURL(p.url); pics.splice(i, 1); renderPicks(); });
      $('.ph-left', li).addEventListener('click', () => { [pics[i - 1], pics[i]] = [pics[i], pics[i - 1]]; renderPicks(); });
      return li;
    }));
    $('.drop-photos strong', root).textContent = pics.length ? `Add more photos (${pics.length}/10)` : 'Select photos';
    $('.drop-photos', root).hidden = pics.length >= 10;
    $('.ph-edit', root).hidden = !pics.length;
    postBtn.disabled = mode === 'photos' ? !pics.length : !file;
  }
  // the same editor as for videos: each photo is a clip; the edited photos replace the chosen ones
  $('.ph-edit', root).addEventListener('click', async () => {
    if (!pics.length) return;
    const res = await openEditor({ clips: pics.map((p) => ({ kind: 'photo', url: p.url, dur: 3 })), mode: 'photos' });
    if (!res?.edited || !res.photos?.length) return;
    showError('');
    const next = [];
    for (const b of res.photos.slice(0, 10)) { try { next.push(await prepPhoto(b)); } catch { showError('One edited photo could not be made small enough.'); } }
    if (!next.length) return;
    for (const p of pics) URL.revokeObjectURL(p.url);
    pics.splice(0, pics.length, ...next);
    renderPicks();
    toast('Photos edited', 'success');
  });
  photoInput.addEventListener('change', async () => {
    const files = [...photoInput.files];
    photoInput.value = '';
    showError('');
    if (pics.length + files.length > 10) toast('Up to 10 photos in one post - the extra ones were left out.', 'error');
    for (const f of files.slice(0, 10 - pics.length)) {
      if (!String(f.type).startsWith('image/')) { showError('Please choose photos (JPEG, PNG or WebP).'); continue; }
      warmSafety();
      try { pics.push(await prepPhoto(f)); } catch { showError('This photo format can\'t be read here. Choose JPEG, PNG or WebP photos.'); }
      renderPicks();
    }
  });
  $('.drop-photos', root).addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); photoInput.click(); } });
  if ($('.up-mode', root)) setMode(mode);

  async function postPhotos() {
    if (!pics.length) return showError('Choose at least one photo.');
    showError('');
    const prog = $('.progress', root);
    const bar = $('.progress-bar', root);
    const label = $('.progress-label', root);
    const setP = (p) => { bar.style.width = `${Math.round(p * 100)}%`; label.textContent = `Uploading ${Math.round(p * 100)}%`; };
    prog.hidden = false; postBtn.disabled = true; setP(0);
    const uploaded = [];
    try {
      if (!store.emailVerified) throw new Error('Verify your email address before posting. Check your inbox for the link.');
      if (!form.rights.checked) throw new Error('Please confirm you own this video and its sound, or have permission to use them.');
      const privacy = form.privacy.value;
      const circleId = privacy === 'circle' ? form.circleId.value : null;
      if (privacy === 'circle' && !circleId) throw new Error('Choose a Circle, or create one first under Circles.');
      label.textContent = 'Checking photos...';
      const photoSafety = await checkMedia({ images: pics.map((p) => p.blob) });
      if (photoSafety.blocked) { reportBlocked('photo'); throw new Error(BLOCKED_MESSAGE); }
      const common = {
        caption: form.caption.value.trim(), privacy, circleId,
        ...(privacy === 'circle' ? { keepDays: Number(form.keepDays.value) } : {}),
        hideLikes: form.hideLikes.checked, allowComments: form.allowComments.checked, allowRemix: false,
      };
      let video;
      if (privacy === 'public') {
        // each picture straight to Cloudinary (three at a time), then the post
        const done = new Array(pics.length).fill(0);
        const todo = pics.map((p, i) => i);
        const send = async () => {
          while (todo.length) {
            const i = todo.shift();
            const f = new File([pics[i].blob], `photo-${i + 1}.jpg`, { type: 'image/jpeg' });
            const up = await uploadToCloudinary('photos', store.uid, f, (x) => { done[i] = x; setP(done.reduce((a, b) => a + b, 0) / pics.length); });
            uploaded[i] = { public_id: up.public_id, width: pics[i].width, height: pics[i].height, token: up.delete_token };
          }
        };
        await Promise.all([send(), send(), send()]);
        label.textContent = 'Saving...';
        ({ video } = await api.post('/api/videos', { photos: uploaded.map(({ token, ...x }) => x), ...common }));
      } else {
        // Followers / Circle / Only me: the pictures are kept in Firestore, readable only by that audience
        const photos = await Promise.all(pics.map(async (p) => new Uint8Array(await p.blob.arrayBuffer())));
        const cover = new Uint8Array(await (await shrinkPhoto(pics[0].blob, 480, 0.75)).arrayBuffer());
        const up = await api('POST', '/api/vmedia', { mime: 'image/jpeg', photos, cover: cover.length <= PRIVATE_MEDIA.maxCoverBytes ? cover : null, onProgress: setP });
        label.textContent = 'Saving...';
        try {
          ({ video } = await api.post('/api/videos', { media: { id: up.id, mime: 'image/jpeg', kind: 'photos', count: pics.length, width: pics[0].width, height: pics[0].height }, ...common }));
        } catch (ex) { api.del(`/api/vmedia/${up.id}`).catch(() => {}); throw ex; }
      }
      toast('Your photos are posted!', 'success');
      releaseSafetyModel();
      if (photoSafety.review) reportUnsure(video.id);
      navigate(`/@${video.author.username}/video/${video.id}`);
    } catch (ex) {
      for (const u of uploaded) if (u?.token) discardUpload(u.token);
      showError(ex.message);
      postBtn.disabled = false;
      prog.hidden = true;
    }
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (mode === 'photos') return postPhotos();
    if (!file) return showError('Choose a video first.');
    showError('');
    const prog = $('.progress', root);
    const bar = $('.progress-bar', root);
    const label = $('.progress-label', root);
    prog.hidden = false;
    postBtn.disabled = true;
    try {
      if (!store.emailVerified) throw new Error('Verify your email address before posting. Check your inbox for the link.');
      if (!form.rights.checked) throw new Error('Please confirm you own this video and its sound, or have permission to use them.');
      const privacy = form.privacy.value;
      const circleId = privacy === 'circle' ? form.circleId.value : null;
      if (privacy === 'circle' && !circleId) throw new Error('Choose a Circle, or create one first under Circles.');
      label.textContent = 'Checking video...';
      const safety = await (safetyP || checkAll([file]));
      if (safety.blocked) { reportBlocked('video'); throw new Error(BLOCKED_MESSAGE); }
      // Make big phone videos smaller first: much quicker to send than a 1080p/4K original.
      let sendFile = file;
      let sendMeta = meta;
      const shrink = fileEdited && file.size <= MAX_BYTES ? { promise: Promise.resolve(null) } : compressVideo(file, meta, { maxSeconds: file.size > MAX_BYTES ? MAX_SECONDS : 90,
        onProgress: (p) => { bar.style.width = `${Math.round(p * 100)}%`; label.textContent = `Preparing video for a faster upload ${Math.round(p * 100)}%`; } });
      const small = await shrink.promise.catch(() => null);
      if (small) { sendFile = small; sendMeta = { ...meta, width: small.width, height: small.height }; }
      if (sendFile.size > MAX_BYTES) throw new Error('Videos can be up to 40 MB on the free plan. Choose a shorter video.');
      const common = {
        caption: form.caption.value.trim(),
        sound: soundId ? '' : form.sound.value.trim(),
        soundId: soundId || null,
        othersMusic: !soundId && form.othersMusic.checked,
        privacy, circleId,
        ...(privacy === 'circle' ? { keepDays: Number(form.keepDays.value) } : {}),
        hideLikes: form.hideLikes.checked,
        allowComments: form.allowComments.checked,
        allowRemix: false,
        remixType: null,
        remixOf: null,
        duration: sendMeta.duration, width: sendMeta.width, height: sendMeta.height,
        ...(query.project && /^[\w-]{1,128}$/.test(query.project) ? { projectId: query.project } : {}),
        ...(query.room && /^[\w-]{1,128}$/.test(query.room) ? { roomId: query.room } : {}),
      };
      const onProgress = (p) => { bar.style.width = `${Math.round(p * 100)}%`; label.textContent = `Uploading ${Math.round(p * 100)}%`; };
      let video;
      if (privacy === 'public') {
        // Public: the browser uploads straight to Cloudinary (own folder), then the post is saved in Firestore.
        const upload = await uploadToCloudinary('videos', store.uid, sendFile, onProgress);
        if (Number(upload.duration) > MAX_SECONDS + 1) { discardUpload(upload.delete_token); throw new Error('Videos can be up to 3 minutes long.'); }
        label.textContent = 'Processing...';
        try { ({ video } = await api.post('/api/videos', { upload, coverOffset, ...common })); } catch (ex) { discardUpload(upload.delete_token); throw ex; }
      } else {
        // Followers / Circle / Only me: the file is stored in Firestore, readable only by the chosen audience.
        if (sendFile.size > PRIVATE_MEDIA.maxBytes) throw new Error(`Fans, Circle and Only-me videos can be up to ${PRIVATE_MEDIA.maxBytes / 1048576} MB on the free plan. Shorten the video (or use Photos to Video), or post it as Public.`);
        if (!['video/mp4', 'video/webm'].includes(String(sendFile.type).split(';')[0])) throw new Error('For Fans, Circle and Only me, use an MP4 or WebM video.');
        const bytes = new Uint8Array(await sendFile.arrayBuffer());
        const cover = coverBlob ? new Uint8Array(await (await shrinkCover(coverBlob)).arrayBuffer()) : null;
        const up = await api('POST', '/api/vmedia', { bytes, mime: String(sendFile.type).split(';')[0], cover: cover && cover.length <= PRIVATE_MEDIA.maxCoverBytes ? cover : null, onProgress });
        label.textContent = 'Saving...';
        try {
          ({ video } = await api.post('/api/videos', { media: { id: up.id, mime: String(sendFile.type).split(';')[0], duration: sendMeta.duration, width: sendMeta.width, height: sendMeta.height }, coverOffset, ...common }));
        } catch (ex) { api.del(`/api/vmedia/${up.id}`).catch(() => {}); throw ex; }
      }
      // get the phone-sized copy made now (in the background), then let viewers use it
      if (video.smallUrl) {
        const { id, smallUrl } = video;
        warmSmallCopy(smallUrl).then((ok) => ok && api.post(`/api/videos/${id}/small`)).catch(() => {});
      }
      if (draftId) deletePostDraft(uid, draftId).catch(() => {});
      toast('Your video is posted!', 'success');
      releaseSafetyModel();
      if (safety.review) reportUnsure(video.id);
      navigate(`/@${video.author.username}/video/${video.id}`);
    } catch (ex) {
      showError(fileEdited && exportInfo ? `${ex.message} · ${exportInfo}` : ex.message);
      if (draftId) toast('Your video is safe in Drafts - try again when ready.');
      postBtn.disabled = false;
      prog.hidden = true;
    }
  });

  return {
    el: root,
    mounted() {
      if (pendingUpload) { const f = pendingUpload; const edited = pendingEdited; pendingUpload = null; pendingEdited = false; setSource(f); choose(f, { edited }); return; }
      if (query.draft && /^[a-z0-9]{1,32}$/.test(query.draft)) openDraft(query.draft).catch((ex) => showError(ex.message));
    },
    destroy() {
      drafts.dispose();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      if (coverUrl) URL.revokeObjectURL(coverUrl);
      urls.forEach((u) => URL.revokeObjectURL(u));
    },
  };
}

// Admins: Creator studio also has "All creators" - every post, by anyone, to watch over and change who can watch.
const studioTabs = (all) => (store.me?.isAdmin ? html`<div class="chips studio-tabs"><a class="chip" aria-selected="${!all}" href="/studio">My videos</a><a class="chip" aria-selected="${all}" href="/studio?all=1">All creators <small>admin</small></a></div>` : '');
const AUD_NAMES = { public: 'Public', followers: 'Fans', circle: 'Circle', private: 'Only me' };
const STUDIO_BACK = html`<button type="button" class="icon-btn set-back studio-back" aria-label="Back">${icons.back}</button>`;
// Back: to the page you came from in the app (the My videos / All creators tabs don't count), else Home
function wireStudio(root) {
  $('.studio-back', root)?.addEventListener('click', () => { if (history.state) history.back(); else navigate('/'); /* history.state is set only by moves inside the app */ });
  for (const a of $$('.studio-tabs a', root)) a.addEventListener('click', (e) => { e.preventDefault(); navigate(a.getAttribute('href'), { replace: true }); });
}

async function allCreatorsView(query) {
  const q = String(query.q || '');
  const { items } = await api.get(`/api/admin/posts?filter=all&q=${encodeURIComponent(q)}`);
  const root = el(html`<div class="page page-wide studio">
    <div class="sec-head"><span class="studio-title">${STUDIO_BACK}<h1>Creator studio</h1></span></div>
    ${studioTabs(true)}
    <form class="adm-find"><input type="search" name="q" value="${q}" placeholder="Words, #hashtag or @username" aria-label="Search posts" maxlength="60"><button class="btn btn-primary">Search</button></form>
    <p class="muted small">Newest ${items.length} posts by everyone. Set who can watch any post: Public, Fans, Circle (one of the owner's) or Only me. If the file has to move (to or from Public) the row shows how far it is. Every change is written to the moderation log; the owner can still change it later - use Hide to keep a post away from everyone.</p>
    <div class="table-wrap"><table class="posts">
      <thead><tr><th>Video</th><th>By</th><th>Posted</th><th>Who can watch</th><th>Views</th><th>Hi5s</th><th></th></tr></thead>
      <tbody></tbody>
    </table></div>
  </div>`);
  wireStudio(root);
  $('.adm-find', root).addEventListener('submit', (e) => {
    e.preventDefault();
    const v = e.currentTarget.q.value.trim();
    navigate(`/studio?all=1${v ? `&q=${encodeURIComponent(v)}` : ''}`, { replace: true });
  });
  const body = $('tbody', root);
  if (!items.length) body.append(el('<tr><td colspan="7" class="empty">No posts found.</td></tr>'));
  for (const v of items) {
    const allowed = ['public', 'followers', 'circle', 'private'];
    const tr = el(html`<tr class="${v.hidden ? 'is-hidden' : ''}">
      <td><a class="post-cell" href="${v.url}">${v.coverUrl ? html`<img src="${v.coverUrl}" alt="">` : html`<span class="ph"></span>`}<span><span class="post-caption">${v.caption || '(no caption)'}</span>${v.hidden ? html`<span class="badge">Hidden</span>` : ''}</span></a></td>
      <td><a href="/@${v.owner?.username || ''}">@${v.owner?.username || '?'}</a></td>
      <td>${timeAgo(v.createdAt)}</td>
      <td><select aria-label="Who can watch" class="priv">${allowed.map((k) => html`<option value="${k}" ${v.privacy === k ? 'selected' : ''}>${AUD_NAMES[k]}</option>`)}</select><small class="muted priv-prog" hidden></small></td>
      <td>${fmtCount(v.views)}</td><td>${fmtCount(v.likes)}</td>
      <td><button class="btn btn-sm adm-hide">${v.hidden ? 'Restore' : 'Hide'}</button></td>
    </tr>`);
    // Public <-> Only me (file stays): shown at once, saved in the background, put back if the server says no.
    // Anything that moves the file (or picks a Circle) shows its progress and waits.
    let saving = Promise.resolve();
    $('.priv', tr).addEventListener('change', (e) => {
      const sel = e.target; const to = sel.value; const was = { privacy: v.privacy, storage: v.storage, circleId: v.circleId };
      const prog = $('.priv-prog', tr);
      const slow = to === 'circle' || moves(v.storage === 'fs', to);
      if (!slow) { v.privacy = to; toast(`Now ${AUD_NAMES[to]}`, 'success'); } else sel.disabled = true;
      const job = saving.then(async () => {
        try {
          const onProgress = (x) => { prog.hidden = false; prog.textContent = `Moving… ${Math.round(x * 100)}%`; };
          const res = await setAudience(v.id, to, { ownerId: v.owner?.id, ownerName: v.owner?.username, circleId: v.circleId, onProgress });
          if (!res) { Object.assign(v, was); return; } // no Circle chosen
          const nv = res.video || {};
          Object.assign(v, { privacy: nv.privacy || to, storage: nv.privateMedia === undefined ? v.storage : (nv.privateMedia ? 'fs' : 'cloudinary'), circleId: nv.circleId || null });
          if (slow) toast(`Now ${AUD_NAMES[v.privacy]}`, 'success');
        } catch (ex) { Object.assign(v, was); toast(ex.message, 'error'); }
        finally { sel.disabled = false; prog.hidden = true; if (job === saving) sel.value = v.privacy; }
      });
      saving = job;
    });
    $('.adm-hide', tr).addEventListener('click', async (e) => {
      const b = e.currentTarget; b.disabled = true;
      try {
        await api.post(`/api/admin/videos/${v.id}/${v.hidden ? 'unhide' : 'hide'}`, { note: 'Creator studio (admin)' });
        v.hidden = !v.hidden; b.textContent = v.hidden ? 'Restore' : 'Hide'; tr.classList.toggle('is-hidden', v.hidden);
        toast(v.hidden ? 'Hidden from everyone' : 'Restored', 'success');
      } catch (ex) { toast(ex.message, 'error'); } finally { b.disabled = false; }
    });
    body.append(tr);
  }
  return { el: root };
}

export async function studioView({ query = {} } = {}) {
  if (!store.me) return loginRequired('Creator studio shows how your videos are performing.');
  if (query.all && store.me.isAdmin) return allCreatorsView(query);
  const { items, totals } = await api.get('/api/studio');
  const root = el(html`<div class="page page-wide studio">
    <div class="sec-head"><span class="studio-title">${STUDIO_BACK}<h1>Creator studio</h1></span><a class="btn btn-primary" href="/upload">Upload</a></div>
    ${studioTabs(false)}
    <div class="kpis">
      ${[['Views', totals.views], ['Hi5s', totals.likes], ['Says', totals.comments], ['Spreads', totals.shares], ['Fans', totals.followers], ['Videos', totals.videos]]
    .map(([k, n]) => html`<div class="kpi"><span>${k}</span><strong>${fmtCount(n)}</strong></div>`)}
    </div>
    <h2>Posts</h2>
    <div class="table-wrap"><table class="posts">
      <thead><tr><th>Video</th><th>Posted</th><th>Privacy</th><th>Views</th><th>Hi5s</th><th>Says</th><th>Spreads</th><th>Avg. watch</th><th>Completion</th><th></th></tr></thead>
      <tbody></tbody>
    </table></div>
  </div>`);
  wireStudio(root);
  const body = $('tbody', root);
  if (!items.length) body.append(el('<tr><td colspan="10" class="empty">No posts yet - upload your first video.</td></tr>'));
  // Which Circle a video goes to: the one it was in, the only one you have, or you pick
  let myCircles = null;
  async function pickCircle(v) {
    if (!myCircles) myCircles = (await api.get('/api/circles')).items || [];
    if (!myCircles.length) throw new Error('You are not in any Circle yet. Create or join a Circle first.');
    if (myCircles.length === 1) return myCircles[0].id;
    return new Promise((resolve) => {
      let chosen = null;
      const box = el(html`<div class="form circle-pick"><p class="small muted">Which Circle can watch this video?</p>
        ${myCircles.map((c) => html`<button type="button" class="btn btn-block" data-id="${c.id}">${c.name}${c.id === v.circleId ? ' (now)' : ''}</button>`)}</div>`);
      const m = modal(box, { title: 'Choose a Circle', onClose: () => resolve(chosen) });
      for (const b of $$('[data-id]', box)) b.addEventListener('click', () => { chosen = b.dataset.id; m.close(); });
    });
  }
  for (const v of items) {
    const tr = el(html`<tr>
      <td><a class="post-cell" href="/@${v.author.username}/video/${v.id}">${v.coverUrl ? html`<img src="${v.coverUrl}" alt="">` : html`<span class="ph"></span>`}<span><span class="post-caption">${v.caption || '(no caption)'}</span>${v.viewer.hiddenByModerator ? html`<span class="badge" title="Only you can see this video. It was hidden for breaking the community guidelines.">Hidden by moderator</span>` : ''}</span></a></td>
      <td>${timeAgo(v.createdAt)}</td>
      <td><select aria-label="Audience" class="priv">
        ${[['public', 'Public'], ['followers', 'Fans'], ['circle', 'Circle'], ['private', 'Only me']]
    .map(([k, label]) => html`<option value="${k}" ${v.privacy === k ? 'selected' : ''}>${label}</option>`)}</select><small class="muted priv-prog" hidden></small></td>
      <td>${fmtCount(v.stats.views)}</td><td>${fmtCount(v.stats.likes)}</td><td>${fmtCount(v.stats.comments)}</td><td>${fmtCount(v.stats.shares)}</td>
      <td>${fmtTime(v.analytics.avgWatchMs / 1000)}</td><td>${Math.round(v.analytics.completionRate * 100)}%</td>
      <td><button class="btn btn-sm edit-caption" aria-label="Edit video caption">Edit</button> <button class="btn btn-sm btn-danger del" aria-label="Delete video">${icons.trash}</button></td>
    </tr>`);
    $('.edit-caption', tr).addEventListener('click', async () => {
      const current = v.caption || '';
      const caption = window.prompt('Edit caption (maximum 2200 characters):', current);
      if (caption === null || caption === current) return;
      if (caption.length > 2200) { toast('Caption must be 2200 characters or less.', 'error'); return; }
      const btn = $('.edit-caption', tr);
      btn.disabled = true;
      try {
        const result = await api.patch(`/api/videos/${v.id}`, { caption });
        v.caption = result.video.caption;
        $('.post-caption', tr).textContent = v.caption || '(no caption)';
        toast('Caption updated', 'success');
      } catch (ex) { toast(ex.message, 'error'); }
      finally { btn.disabled = false; }
    });
    // any of the four, for every post; when the file has to move (Public <-> the others) it shows how far it is
    // A change that keeps the file where it is shows as saved at once (put back if the server says no);
    // a change that moves the file shows how far it is. Other open screens get the new audience too.
    let saving = Promise.resolve();
    $('.priv', tr).addEventListener('change', async (e) => {
      const sel = e.target; const to = sel.value;
      const prog = $('.priv-prog', tr);
      const was = { privacy: v.privacy, circleId: v.circleId || null };
      let circleId = null;
      if (to === 'circle') {
        sel.disabled = true;
        try { circleId = await pickCircle(v); } catch (ex) { toast(ex.message, 'error'); } finally { sel.disabled = false; }
        if (!circleId) { sel.value = v.privacy; return; } // closed without choosing
      }
      const moving = (to === 'public' && v.privateMedia) || (!v.privateMedia && ['followers', 'circle'].includes(to));
      if (moving) { sel.disabled = true; toast('Moving the file… keep this page open'); prog.hidden = false; prog.textContent = 'Moving… 0%'; }
      else { Object.assign(v, { privacy: to, circleId }); toast('Audience updated', 'success'); }
      const job = saving.then(async () => {
        try {
          const { video } = await api.post(`/api/videos/${v.id}/audience`, { privacy: to, circleId, onProgress: (x) => { prog.textContent = `Moving… ${Math.round(x * 100)}%`; } });
          Object.assign(v, { privacy: video.privacy, privateMedia: video.privateMedia, circleId: video.circleId || null });
          if (moving) toast('Audience updated', 'success');
          emitVideoUpdate(video);
        } catch (ex) {
          Object.assign(v, was); toast(ex.message, 'error');
        } finally {
          if (moving) { sel.disabled = false; prog.hidden = true; }
          if (job === saving) sel.value = v.privacy; // the last change decides what the menu shows
        }
      });
      saving = job;
    });
    $('.del', tr).addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      if (btn.dataset.armed !== '1') { btn.dataset.armed = '1'; btn.textContent = 'Confirm'; setTimeout(() => { btn.dataset.armed = ''; btn.replaceChildren(el(icons.trash)); }, 4000); return; }
      try { await api.del(`/api/videos/${v.id}`); tr.remove(); toast('Video deleted'); } catch (ex) { toast(ex.message, 'error'); }
    });
    body.append(tr);
  }
  return { el: root };
}
