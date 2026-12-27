// Cloudinary (free plan) for all media: videos, covers (a frame of the video), sounds (the video's
// audio track) and profile photos. The browser uploads with an *unsigned* upload preset, so the
// preset itself must carry the limits (see SETUP.md): folder vemy/, allowed formats, max size.
// Delivery URLs are built here; derived files (cover JPG, MP3) are made once by Cloudinary and cached.
import { CONFIG } from '../config.js';

const res = () => `${CONFIG.cloudinary.deliveryBase || 'https://res.cloudinary.com'}/${CONFIG.cloudinary.cloudName}`;
const enc = (id) => String(id).split('/').map(encodeURIComponent).join('/');

export const LIMITS = {
  // Cloudinary Free allows 100 MB uploads, but only videos up to 40 MB can be transformed (cover frame,
  // MP4 conversion), so public videos are capped at 40 MB.
  videoBytes: 40 * 1024 * 1024,
  videoSeconds: 180,
  imageBytes: 5 * 1024 * 1024,
  audioBytes: 15 * 1024 * 1024,
};
const AUDIO_TYPES = ['audio/mpeg', 'audio/mp3', 'audio/mp4', 'audio/x-m4a', 'audio/m4a', 'audio/aac', 'audio/wav', 'audio/x-wav', 'audio/wave', 'audio/ogg', 'audio/webm', 'audio/opus'];

export const media = {
  // Played in the app: an MP4 no larger than 720x1280 at automatic quality. Phone cameras record big
  // files (often 1080p or 4K); this copy is usually 3-5x smaller, so videos start much faster on mobile
  // data. Cloudinary makes it once (about 4 transformations per second of video, from the free
  // credits) and then serves the cached copy, which also uses far less of the bandwidth allowance.
  video: (id, format) => (id ? (CONFIG.cloudinary.fullSizeVideo ? media.videoBasic(id, format) : `${res()}/video/upload/w_720,h_1280,c_limit,f_mp4,vc_h264,q_auto/${enc(id)}.mp4`) : null),
  // Backup used by the player when the small copy can't be made or isn't ready yet (Cloudinary answers
  // "423 processing" the first time a long video is converted): the uploaded file itself, or for
  // WebM/MOV a plain MP4 conversion - exactly what older versions played.
  videoBasic: (id, format) => (id ? `${res()}/video/upload/${format === 'mp4' ? '' : 'f_mp4,vc_h264,q_auto/'}${enc(id)}.mp4` : null),
  original: (id, format) => (id ? `${res()}/video/upload/${enc(id)}.${format || 'mp4'}` : null),
  // Adaptive streaming (HLS) is optional: it uses more of the free monthly credits.
  hls: (id) => (id && CONFIG.cloudinary.hls ? `${res()}/video/upload/sp_auto/${enc(id)}.m3u8` : null),
  cover: (id, offset = 0.5) => (id ? `${res()}/video/upload/so_${Math.max(0, Number(offset) || 0).toFixed(1)},w_480,c_limit,q_auto/${enc(id)}.jpg` : null),
  audio: (id) => (id ? `${res()}/video/upload/${enc(id)}.mp3` : null),
  avatar: (id) => (id ? `${res()}/image/upload/w_200,h_200,c_fill,q_auto/${enc(id)}.jpg` : null),
  // photo posts: a phone-sized copy for the feed, and a small one for grids
  photo: (id) => (id ? `${res()}/image/upload/w_1080,h_1920,c_limit,q_auto/${enc(id)}.jpg` : null),
  photoCover: (id) => (id ? `${res()}/image/upload/w_480,c_limit,q_auto/${enc(id)}.jpg` : null),
};

const rand = () => Array.from(crypto.getRandomValues(new Uint8Array(9)), (b) => b.toString(16).padStart(2, '0')).join('');

/**
 * Upload a video or image straight to Cloudinary. kind: 'videos' | 'avatars' | 'photos'.
 * The public id always sits in vemy/{kind}/{uid}/ - Firestore rules only accept posts that point there.
 * Resolves Cloudinary's response (public_id, duration, width, height, format, bytes, delete_token).
 */
export function uploadToCloudinary(kind, uid, file, onProgress) {
  const isAudio = kind === 'sounds';
  const isVideo = kind === 'videos' || isAudio; // Cloudinary keeps audio under "video"
  const fromLink = isAudio && typeof file === 'string'; // a direct link: Cloudinary fetches the file itself
  if (fromLink && !/^(https:\/\/|http:\/\/(127\.0\.0\.1|localhost)[:/])[^\s]+$/i.test(file)) return Promise.reject(new Error('Paste a direct https:// link to the audio file.'));
  const type = fromLink ? '' : String(file.type || '').split(';')[0];
  if (fromLink) { /* format and size are checked by Cloudinary (upload preset) */ } else if (isAudio) {
    if (!AUDIO_TYPES.includes(type) && !/\.(mp3|m4a|aac|wav|ogg|oga|opus|weba)$/i.test(file.name || '')) return Promise.reject(new Error('Choose an MP3, M4A, AAC, WAV or OGG audio file.'));
    if (file.size > LIMITS.audioBytes) return Promise.reject(new Error('Choose an audio file under 15 MB.'));
  } else if (isVideo && !['video/mp4', 'video/webm', 'video/quicktime'].includes(type)) return Promise.reject(new Error('Choose an MP4, WebM or MOV video.'));
  if (!fromLink && !isVideo && !['image/jpeg', 'image/png', 'image/webp'].includes(type)) return Promise.reject(new Error('Choose a JPEG, PNG or WebP image.'));
  if (!fromLink && !isAudio && file.size > (isVideo ? LIMITS.videoBytes : LIMITS.imageBytes)) {
    return Promise.reject(new Error(isVideo ? 'Public videos can be up to 40 MB on the free plan.' : 'Choose an image under 5 MB.'));
  }
  const fd = new FormData();
  fd.append('file', file);
  fd.append('upload_preset', CONFIG.cloudinary.uploadPreset);
  fd.append('public_id', `vemy/${kind}/${uid}/${Date.now().toString(36)}${rand()}`);
  fd.append('tags', `vemy,${uid}`);
  // (No "return_delete_token" here: Cloudinary refuses that parameter on unsigned uploads. Turn on
  // "Return delete token" in the upload preset instead; the app then uses the token it gets back
  // to undo an upload when saving the post fails, and simply skips that step if there is none.)
  const url = `${CONFIG.cloudinary.apiBase || 'https://api.cloudinary.com'}/v1_1/${CONFIG.cloudinary.cloudName}/${isVideo ? 'video' : 'image'}/upload`;
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress?.(e.loaded / e.total); };
    xhr.onload = () => {
      let data = {};
      try { data = JSON.parse(xhr.responseText); } catch { /* ignore */ }
      if (xhr.status >= 200 && xhr.status < 300 && data.public_id) resolve(data);
      else if (isAudio && /format/i.test(data.error?.message || '')) reject(new Error('Audio uploads are not switched on yet: the Vemy admin needs to allow mp3, m4a, wav and ogg in the Cloudinary upload preset (see SETUP.md).'));
      else reject(new Error(data.error?.message ? `Upload failed: ${data.error.message}` : `Upload failed (${xhr.status})`));
    };
    xhr.onerror = () => reject(new Error('Network error during upload.'));
    xhr.send(fd);
  });
}

/** Undo an upload right away (Cloudinary allows this for 10 minutes with the delete token). */
export function discardUpload(deleteToken) {
  if (!deleteToken) return Promise.resolve();
  const fd = new FormData();
  fd.append('token', deleteToken);
  return fetch(`${CONFIG.cloudinary.apiBase || 'https://api.cloudinary.com'}/v1_1/${CONFIG.cloudinary.cloudName}/delete_by_token`, { method: 'POST', body: fd }).catch(() => {});
}

/**
 * Ask Cloudinary to make the phone-sized copy of a new video now, so viewers don't wait for it.
 * Only the first 2 bytes are fetched. Resolves true once the copy exists (Cloudinary answers 423
 * "processing" while a longer video is still being converted), false if it can't be made.
 */
export async function warmSmallCopy(url, { tries = 40, wait = 6000 } = {}) {
  for (let i = 0; i < tries; i++) {
    try {
      const ctl = new AbortController();
      const res = await fetch(url, { headers: { Range: 'bytes=0-1' }, signal: ctl.signal, cache: 'no-store' });
      ctl.abort();
      if (res.ok) return true;
      if (res.status !== 423 && res.status < 500) return false;
    } catch { /* offline for a moment: try again */ }
    await new Promise((r) => setTimeout(r, wait));
  }
  return false;
}
