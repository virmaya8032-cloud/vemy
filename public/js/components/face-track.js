// Finds a face in camera pictures, on the phone, with MediaPipe Face Mesh (Apache-2.0, self-hosted in
// /vendor/facemesh, loaded only when Masks is opened). Nothing about the face leaves the device.
// Gives a small "pose" for drawing masks: centre, size, tilt, and how open the mouth and eyes are,
// all in 0..1 picture coordinates so it fits any size.

const BASE = '/vendor/facemesh/';
let meshP = null;

function loadScript(src) {
  return new Promise((resolve, reject) => {
    if (window.FaceMesh) { resolve(); return; }
    const s = document.createElement('script');
    s.src = src; s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('The face finder could not load.'));
    document.head.append(s);
  });
}

/** Load the face finder once (about 10 MB the first time, then kept by the browser). */
export function loadFaceTracker() {
  if (!meshP) {
    meshP = (async () => {
      await loadScript(`${BASE}face_mesh.js`);
      const mesh = new window.FaceMesh({ locateFile: (f) => BASE + f });
      mesh.setOptions({ maxNumFaces: 1, refineLandmarks: false, minDetectionConfidence: 0.5, minTrackingConfidence: 0.5, selfieMode: false });
      let waiting = null;
      mesh.onResults((r) => { const w = waiting; waiting = null; w?.(r); });
      await mesh.initialize();
      return {
        /** Find the face in a video/canvas/image. Resolves a pose or null. */
        find(src) {
          return new Promise((resolve) => {
            const iw = src.videoWidth || src.width || 1; const ih = src.videoHeight || src.height || 1;
            waiting = (r) => resolve(poseFrom(r.multiFaceLandmarks?.[0], iw, ih));
            mesh.send({ image: src }).catch(() => { waiting = null; resolve(null); });
          });
        },
        close() { try { mesh.close(); } catch { /* closed */ } },
      };
    })();
    meshP.catch(() => { meshP = null; });
  }
  return meshP;
}

export function releaseFaceTracker() {
  const p = meshP; meshP = null;
  p?.then((m) => m.close()).catch(() => {});
}

/**
 * The face's pose from the 468 Face Mesh points. Positions are 0..1 of the picture; sizes (w, h, gap) are in
 * picture widths, measured in real pixels (so a wide or tall picture doesn't squash them).
 */
export function poseFrom(lm, iw = 1, ih = 1) {
  if (!lm || lm.length < 400) return null;
  const P = (i) => ({ x: lm[i].x, y: lm[i].y });
  const d = (a, b) => Math.hypot((a.x - b.x) * iw, (a.y - b.y) * ih) / iw;
  const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  const eyeL = mid(P(33), P(133)); const eyeR = mid(P(362), P(263));
  const top = P(10); const chin = P(152); const left = P(234); const right = P(454);
  const mouthTop = P(13); const mouthBottom = P(14);
  const faceH = d(top, chin);
  const eyes = mid(eyeL, eyeR); const mouth = mid(mouthTop, mouthBottom);
  return {
    x: (eyes.x + mouth.x) / 2, // centre of the face (between the eyes and the mouth)
    y: (eyes.y + mouth.y) / 2,
    w: d(left, right), // face width
    h: faceH,
    angle: Math.atan2((eyeR.y - eyeL.y) * ih, (eyeR.x - eyeL.x) * iw),
    eyes: { ...eyes, gap: d(eyeL, eyeR) },
    mouth: { ...mouth, open: Math.min(1, (d(mouthTop, mouthBottom) / Math.max(1e-6, faceH)) * 6) },
    top,
  };
}

/**
 * Move a pose from the camera picture (iw x ih) onto a canvas (W x H) that shows it "cover"-cropped,
 * optionally mirrored (front camera, like a mirror).
 */
export function poseOnCanvas(p, iw, ih, W, H, mirror = false) {
  if (!p) return null;
  const s = Math.max(W / iw, H / ih); const ox = (W - iw * s) / 2; const oy = (H - ih * s) / 2;
  const fx = (x) => { const v = (ox + x * iw * s) / W; return mirror ? 1 - v : v; };
  const fy = (y) => (oy + y * ih * s) / H;
  const len = (l) => (l * iw * s) / W;
  return {
    x: fx(p.x), y: fy(p.y), w: len(p.w), h: len(p.h), angle: mirror ? -p.angle : p.angle,
    eyes: { x: fx(p.eyes.x), y: fy(p.eyes.y), gap: len(p.eyes.gap) },
    mouth: { x: fx(p.mouth.x), y: fy(p.mouth.y), open: p.mouth.open },
    top: { x: fx(p.top.x), y: fy(p.top.y) },
  };
}

/** Ease from the last pose to the new one (less shaking). */
export function smoothPose(prev, next, k = 0.55) {
  if (!prev || !next) return next || prev;
  const m = (a, b) => a + (b - a) * k;
  const mp = (a, b) => ({ ...b, x: m(a.x, b.x), y: m(a.y, b.y) });
  let da = next.angle - prev.angle;
  if (da > Math.PI) da -= 2 * Math.PI; if (da < -Math.PI) da += 2 * Math.PI;
  return {
    ...next, x: m(prev.x, next.x), y: m(prev.y, next.y), w: m(prev.w, next.w), h: m(prev.h, next.h), angle: prev.angle + da * k,
    eyes: { ...mp(prev.eyes, next.eyes), gap: m(prev.eyes.gap, next.eyes.gap) },
    mouth: { ...mp(prev.mouth, next.mouth), open: m(prev.mouth.open, next.mouth.open) },
    top: mp(prev.top, next.top),
  };
}
