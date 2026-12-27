// Runs the nudity check (NSFWJS + TensorFlow.js) off the main thread, so the app never freezes while it works.
// Receives small 224x224 pictures (ImageData) and answers with the model's scores. See safety-check.js.
/* eslint-env worker */
let modelP = null;
self.onmessage = async (e) => {
  const { id, frames = [], warm = false } = e.data || {};
  try {
    if (!modelP) {
      self.importScripts('/vendor/nsfw/nsfwjs.min.js');
      modelP = self.nsfwjs.load('/vendor/nsfw/model.json', { size: 224 });
    }
    const m = await modelP;
    if (warm) { self.postMessage({ id, ok: true }); return; }
    const out = [];
    for (const f of frames) out.push(await m.classify(f, 5));
    self.postMessage({ id, out });
  } catch (err) {
    modelP = null;
    self.postMessage({ id, error: String(err?.message || err) });
  }
};
