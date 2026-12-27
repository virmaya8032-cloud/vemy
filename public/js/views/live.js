// LIVE is switched off on the free plan (Firebase Spark has no Cloud Functions or Storage to relay a
// stream safely). The full LIVE view is kept in disabled/live.full.js for when the project moves to Blaze.
import { html, el } from '../ui.js';
import { icons } from '../icons.js';
import { CONFIG } from '../config.js';

export function pickRecorderType(prefs = ['video/webm;codecs=vp8,opus', 'video/webm;codecs=vp9,opus', 'video/webm', 'video/mp4;codecs=avc1,mp4a', 'video/mp4']) {
  if (typeof MediaRecorder === 'undefined') return null;
  return prefs.find((t) => MediaRecorder.isTypeSupported?.(t)) || null;
}

function comingSoon() {
  return { el: el(html`<div class="page narrow"><div class="empty-state">
    <div class="empty-icon">${icons.live}</div>
    <h2>LIVE is coming soon</h2>
    <p class="muted">Live streaming is paused while Vemy runs on the free plan. Videos, comments, messages and everything else work as usual.</p>
    <a class="btn btn-primary" href="/">Back to For You</a>
  </div></div>`) };
}

export async function liveListView() { return comingSoon(); }
export async function liveView() { void CONFIG.live; return comingSoon(); }
