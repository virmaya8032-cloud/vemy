// Make an MP4 on the phone, picture by picture: the caller draws each frame on a canvas, the phone's own
// encoders (WebCodecs) turn the pictures and the sound into H.264/AAC (or VP9/Opus), and mediabunny packs them.
// Nothing has to "play", so the phone's playback rules can't stall it. Used by the editor, Voice only and
// Hum to Beat. The finished file is opened again to check it before it is handed back.

const MB_URL = '/vendor/mediabunny/mediabunny.min.mjs';
let mbP = null;
export const loadMediabunny = () => (mbP ||= import(MB_URL));

/** Can this phone make videos this way? */
export function canMakeVideo() { return typeof VideoEncoder !== 'undefined' && typeof VideoFrame !== 'undefined'; }

/**
 * @param {object} o
 * @param {number} o.W width (even)
 * @param {number} o.H height (even)
 * @param {number} o.duration seconds
 * @param {(ctx: CanvasRenderingContext2D, t: number, k: number) => (void|Promise<void>)} o.draw draws frame k at time t
 * @param {AudioBuffer|null} [o.sound] the whole sound, from 0
 * @param {number} [o.fps]
 * @param {(p: number) => void} [o.onProgress]
 * @param {{cancelled?: boolean}} [o.job]
 * @param {() => (void|Promise<void>)} [o.reset] called before each attempt (e.g. back to the start)
 * @param {number} [o.bitrate] picture bits per second (default: by size). Simple moving graphics (Voice, Hum) need far
 *   less than camera video, and a smaller file uploads and opens much faster (Circle/Fans files go through Firestore).
 * @param {number} [o.audioBitrate] sound bits per second (default 128 kbps)
 * @returns {Promise<{blob: Blob, info: string}|null>} null = this phone can't (or cancelled)
 */
export async function makeVideo({ W, H, duration, draw, sound = null, fps = 30, onProgress, job = {}, reset, bitrate, audioBitrate }) {
  if (!canMakeVideo()) return null;
  if (sound && typeof AudioEncoder === 'undefined') return null;
  W = Math.max(2, W & ~1); H = Math.max(2, H & ~1);
  const MB = await loadMediabunny();
  const vcs = [];
  for (const c of ['avc', 'vp9']) if (await MB.canEncodeVideo(c, { width: W, height: H }).catch(() => false)) vcs.push(c);
  const acs = [];
  if (sound) for (const c of ['aac', 'opus']) if (await MB.canEncodeAudio(c, { numberOfChannels: 2, sampleRate: sound.sampleRate }).catch(() => false)) acs.push(c);
  if (!vcs.length || (sound && !acs.length)) return null;
  const tries = [];
  for (const v of vcs) for (const a of (sound ? acs : [null])) tries.push([v, a]);
  let last = null; let info = '';
  for (const [vc, ac] of tries.slice(0, 3)) {
    if (job.cancelled) return null;
    try {
      await reset?.();
      const blob = await encodeOnce(MB, { W, H, duration, draw, sound, fps, onProgress, job, vc, ac, bitrate, audioBitrate });
      if (!blob) return null; // cancelled
      const why = await checkVideo(MB, blob, !!sound);
      info = `${vc}/${ac || 'no sound'}${why ? ` (${why})` : ''}`;
      if (!why) return { blob, info };
      last = new Error(`the video made on this phone did not check out (${why})`);
    } catch (e) { last = e; info = `${vc}/${ac || '-'} failed: ${e?.message}`.slice(0, 160); }
  }
  const err = last || new Error('could not make the video');
  err.info = info;
  throw err;
}

/** Open the finished file again (as the uploader will) to be sure it is a proper video. '' = fine. */
export async function checkVideo(MB, blob, wantSound) {
  try {
    const input = new MB.Input({ source: new MB.BlobSource(blob), formats: MB.ALL_FORMATS });
    const v = await input.getPrimaryVideoTrack();
    if (!v) return 'no picture track';
    if (!(v.displayWidth > 0)) return 'no picture size';
    if (wantSound && !(await input.getPrimaryAudioTrack())) return 'no sound track';
    const d = await input.computeDuration();
    if (!(d > 0.2)) return 'no length';
    const pkt = await new MB.EncodedPacketSink(v).getFirstPacket();
    if (!pkt || !pkt.data?.byteLength) return 'no pictures';
    input.dispose?.();
  } catch (e) { return `unreadable: ${e?.message || e}`.slice(0, 80); }
  // and the phone's own player must be able to open it
  const url = URL.createObjectURL(blob);
  const el = document.createElement('video');
  el.muted = true; el.preload = 'metadata';
  try {
    return await new Promise((resolve) => {
      const t = setTimeout(() => resolve(''), 6000); // slow phone: don't block on this
      el.onloadedmetadata = () => { clearTimeout(t); resolve(el.videoWidth > 0 || el.duration > 0 ? '' : 'player sees no picture'); };
      el.onerror = () => { clearTimeout(t); resolve(`player error ${el.error?.code || ''}`); };
      el.src = url;
    });
  } finally { el.removeAttribute('src'); el.load(); URL.revokeObjectURL(url); }
}

async function encodeOnce(MB, { W, H, duration, draw, sound, fps, onProgress, job, vc, ac, bitrate, audioBitrate }) {
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  const output = new MB.Output({ format: new MB.Mp4OutputFormat({ fastStart: 'in-memory' }), target: new MB.BufferTarget() });
  const video = new MB.CanvasSource(canvas, { codec: vc, bitrate: bitrate || (W * H >= 900_000 ? 2_500_000 : 1_800_000), keyFrameInterval: 2 });
  output.addVideoTrack(video, { frameRate: fps });
  let audio = null;
  if (ac) { audio = new MB.AudioBufferSource({ codec: ac, bitrate: audioBitrate || 128_000 }); output.addAudioTrack(audio); }
  await output.start();
  const frames = Math.max(1, Math.round(duration * fps));
  try {
    for (let k = 0; k < frames; k++) {
      if (job.cancelled) { await output.cancel().catch(() => {}); return null; }
      const t = k / fps;
      await draw(ctx, t, k);
      await video.add(t, 1 / fps);
      onProgress?.(Math.min(0.95, (k + 1) / frames));
      job.onStall?.(false);
    }
    video.close();
    if (audio) {
      // only the length of the video
      const n = Math.min(sound.length, Math.ceil(duration * sound.sampleRate));
      let buf = sound;
      if (n < sound.length) {
        buf = new AudioBuffer({ length: n, numberOfChannels: sound.numberOfChannels, sampleRate: sound.sampleRate });
        for (let c = 0; c < sound.numberOfChannels; c++) buf.copyToChannel(sound.getChannelData(c).subarray(0, n), c);
      }
      await audio.add(buf);
      audio.close();
    }
    await output.finalize();
  } catch (e) {
    await output.cancel().catch(() => {});
    throw e;
  }
  onProgress?.(1);
  return new Blob([output.target.buffer], { type: 'video/mp4' });
}

/**
 * The sound of a video/audio file as an AudioBuffer. The browser's own decoder first; if it can't read the
 * file (some phone videos), the sound track is read with mediabunny instead. null = no sound.
 */
export async function decodeFileAudio(file, ctx) {
  try { return await ctx.decodeAudioData(await file.arrayBuffer()); } catch { /* try mediabunny */ }
  try {
    const MB = await loadMediabunny();
    const input = new MB.Input({ source: new MB.BlobSource(file), formats: MB.ALL_FORMATS });
    const track = await input.getPrimaryAudioTrack();
    if (!track || !(await track.canDecode())) return null;
    const first = await track.getFirstTimestamp().catch(() => 0);
    const parts = [];
    for await (const { buffer, timestamp } of new MB.AudioBufferSink(track).buffers()) parts.push({ buffer, at: timestamp - first });
    if (!parts.length) return null;
    const rate = parts[0].buffer.sampleRate; const ch = Math.max(...parts.map((p) => p.buffer.numberOfChannels));
    const end = Math.max(...parts.map((p) => p.at + p.buffer.duration));
    const out = new AudioBuffer({ length: Math.ceil(end * rate) + 1, numberOfChannels: ch, sampleRate: rate });
    for (const { buffer, at } of parts) {
      const o = Math.max(0, Math.round(at * rate));
      for (let c = 0; c < ch; c++) out.getChannelData(c).set(buffer.getChannelData(Math.min(c, buffer.numberOfChannels - 1)).subarray(0, Math.max(0, out.length - o)), o);
    }
    input.dispose?.();
    return out;
  } catch { return null; }
}
