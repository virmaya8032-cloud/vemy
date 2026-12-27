/**
 * For You ranking - the original Vemy formula: engagement quality x freshness x personal affinity,
 * a boost for people you follow, a penalty for videos already seen, a little randomness, and a
 * diversity pass so the same creator never appears twice in a row. Runs in the browser; the
 * personal signals are users/{me}/private/prefs.affinity and users/{me}/watch.
 */
// Personal signals are read once and reused for 2 minutes (scrolling asks for more videos every few cards).
let signals = { at: 0, viewer: null, affinity: {}, seen: new Set() };
export async function rankForYou(db, candidates, viewerId, count) {
  if (!candidates.length) return [];
  const now = Date.now();
  let affinity = {};
  let seen = new Set();
  if (viewerId) {
    if (signals.viewer !== viewerId || now - signals.at > 120_000) {
      const [p, w] = await Promise.all([
        db.doc(`users/${viewerId}/private/prefs`).get().catch(() => null),
        db.collection(`users/${viewerId}/watch`).orderBy('lastAt', 'desc').limit(100).get().catch(() => ({ docs: [] })),
      ]);
      signals = { at: now, viewer: viewerId, affinity: (p?.exists && p.data().affinity) || {}, seen: new Set(w.docs.map((d) => d.id)) };
    }
    ({ affinity, seen } = signals);
  }
  const affinityTotal = Object.values(affinity).reduce((a, b) => a + Math.max(0, b), 0);
  const scored = candidates.map((v) => {
    const s = v.stats;
    const raw = v._raw || {};
    const completion = raw.views ? Math.min(1, (raw.completions || 0) / raw.views) : 0.5;
    const engagement = 1 + s.likes * 2 + s.comments * 3 + s.shares * 4 + s.favorites * 3 + s.views * 0.05;
    const quality = Math.log2(1 + engagement) * (0.6 + completion);
    const ageHours = (now - v.createdAt) / 3_600_000;
    const freshness = 1 / (1 + ageHours / 72);
    const aff = affinityTotal ? 1 + (2 * Math.max(0, affinity[v.category] || 0)) / affinityTotal : 1;
    const social = v.viewer.followingAuthor ? 1.3 : 1;
    const novelty = seen.has(v.id) ? 0.35 : 1;
    const jitter = 0.85 + Math.random() * 0.3;
    return { v, score: quality * (0.5 + freshness) * aff * social * novelty * jitter };
  });
  scored.sort((a, b) => b.score - a.score);
  const out = [];
  const pool = scored.map((x) => x.v);
  while (out.length < count && pool.length) {
    const last = out[out.length - 1];
    let i = pool.findIndex((v) => !last || v.author.id !== last.author.id);
    if (i < 0) i = 0;
    out.push(pool.splice(i, 1)[0]);
  }
  return out;
}
