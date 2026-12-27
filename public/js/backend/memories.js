// Memories: shared projects inside a Circle (Group Memories, Collaborative Memory Video, One Photo -
// Many Stories, Growing Memories, Moment Mosaic) plus the private "Questions for your future self",
// and Interactive Story Points on videos. One shared model:
//   projects/{id}                 - the project (organiser, Circle, invited people, deadline, states)
//   projects/{id}/contribs/{cid}  - a contribution (video, photo, voice) with its file in /chunks
//   videos/{vid}/points/{pid}     - a story point with an optional file in /chunks
// Files are stored in Firestore in <= 900 KB chunks, so the same firestore.rules that hide a Group
// Memory answer until the reveal also hide its media. Nothing here uses a public URL.

export const MEMORY_TYPES = ['group', 'collab', 'photo', 'growing', 'mosaic', 'future'];
export const MEMORY_LIMITS = {
  maxInvited: 20,            // people per project
  responseSeconds: 60,       // Group Memories / Mosaic answers
  videoBytes: 8 * 1024 * 1024,
  photoBytes: 2 * 1024 * 1024,
  audioBytes: 3 * 1024 * 1024,
  pointBytes: 3 * 1024 * 1024,
  chunk: 900_000,
  maxDeadlineHours: 60 * 24,
  maxMarkers: 20,
  maxPointsPerVideo: 12,
};
const KIND_LIMIT = { video: MEMORY_LIMITS.videoBytes, answer: MEMORY_LIMITS.videoBytes, photo: MEMORY_LIMITS.photoBytes, topic: MEMORY_LIMITS.photoBytes, base: MEMORY_LIMITS.photoBytes, audio: MEMORY_LIMITS.audioBytes };
const MIME_KIND = (mime) => (mime.startsWith('video/') ? 'video' : mime.startsWith('image/') ? 'photo' : mime.startsWith('audio/') ? 'audio' : null);
const MIMES = ['video/webm', 'video/mp4', 'image/jpeg', 'image/png', 'image/webp', 'audio/webm', 'audio/ogg', 'audio/mp4'];

export function registerMemories(x) {
  const { on, db, FV, ts, HttpError, bad, notFound, forbidden, requireUser, requireVerified, myMembership, getUsers, serializeUser,
    stamp, cleanId, isDenied, notify, toInt, videos, mustVideo, rawVideo, randomId } = x;
  const projects = db.collection('projects');
  const now = () => Date.now();
  const isRevealed = (p) => p.type !== 'group' || p.revealed === true || now() >= p.deadline;
  const isOpen = (p) => !p.finalized && (p.deadline == null || now() < p.deadline) && !(p.type === 'group' && p.revealed);
  const baseMime = (m) => String(m || '').split(';')[0];

  async function limitsOf(uid) { return (await db.doc(`users/${uid}/private/limits`).get()).data() || {}; }
  async function waitRate(uid, field, ms, what) {
    const L = await limitsOf(uid);
    if (L[field] && now() - L[field] < ms) throw new HttpError(429, `Please wait a few seconds before ${what}.`);
  }

  async function loadProject(c, id, { mustOwn = false } = {}) {
    const me = requireUser(c);
    let s;
    try { s = await projects.doc(cleanId(id)).get(); } catch (e) { if (isDenied(e)) throw notFound('This memory is not available to you.'); throw e; }
    if (!s.exists) throw notFound('This memory is not available to you.');
    const p = { id: s.id, ...s.data() };
    if (mustOwn && p.ownerId !== me.id) throw forbidden('Only the organiser can do that.');
    return { me, p };
  }

  // ---- chunked files ----
  async function writeChunks(base, bytes, { onProgress, signal, extra = 0 } = {}) {
    const n = Math.ceil(bytes.length / MEMORY_LIMITS.chunk);
    const todo = Array.from({ length: n }, (_, i) => i);
    let done = 0;
    const send = async () => { // three pieces at a time
      while (todo.length) {
        const i = todo.shift();
        if (signal?.aborted) throw new HttpError(499, 'Upload cancelled.');
        await db.doc(`${base}/chunks/${i}`).set({ d: FV.bytes(bytes.subarray(i * MEMORY_LIMITS.chunk, (i + 1) * MEMORY_LIMITS.chunk)) });
        onProgress?.(++done / (n + extra));
      }
    };
    await Promise.all([send(), send(), send()]);
  }
  async function readChunks(base, head) {
    const parts = await db.getAll(...Array.from({ length: head.chunks }, (_, i) => db.doc(`${base}/chunks/${i}`)));
    if (parts.some((q) => !q.exists)) throw notFound('This file is no longer available.');
    const out = new Uint8Array(head.bytes);
    let o = 0;
    for (const q of parts) { const d = q.data().d; out.set(d, o); o += d.length; }
    return out;
  }
  async function deleteChunks(base, n = 10) {
    const b = db.batch();
    for (let i = 0; i < n; i++) b.delete(db.doc(`${base}/chunks/${i}`));
    await b.commit().catch(() => {});
  }

  // ---- serialisation ----
  const serializeProject = (p, me, owner) => {
    const states = Object.values(p.status || {});
    return {
      id: p.id, type: p.type, title: p.title, prompt: p.prompt || '', circleId: p.circleId || null,
      owner: owner ? serializeUser(owner) : null, isOwner: p.ownerId === me,
      deadline: p.deadline ?? null, revisitAt: p.revisitAt ?? null, createdAt: p.createdAt,
      invited: p.invited || [], everyone: !!p.everyone, markers: p.markers || {}, order: p.order || [],
      revealed: isRevealed(p), revealedEarly: !!p.revealed, finalized: !!p.finalized, shared: !!p.shared, open: isOpen(p),
      myState: (p.status || {})[me] || 'pending',
      counts: { submitted: states.filter((v) => v === 'submitted' || v === 'approved').length, declined: states.filter((v) => v === 'declined').length, invited: (p.invited || []).length },
      allApproved: states.length > 0 && states.every((v) => ['approved', 'declined', 'pending'].includes(v)) && states.includes('approved'),
    };
  };
  async function listProjects(qs, me) {
    const seen = new Map();
    for (const q of qs) {
      const s = await q.get().catch((e) => { if (isDenied(e)) return { docs: [] }; throw e; });
      for (const d of s.docs) seen.set(d.id, { id: d.id, ...d.data() });
    }
    const items = [...seen.values()].sort((a, b) => b.createdAt - a.createdAt);
    const owners = await getUsers(items.map((p) => p.ownerId));
    return items.filter((p) => owners.get(p.ownerId)).map((p) => serializeProject(p, me, owners.get(p.ownerId)));
  }

  on('GET', '/api/memories', async (r, c) => {
    const me = requireUser(c);
    if (r.query.circle) {
      const cid = cleanId(r.query.circle);
      if (!(await myMembership(cid, me.id))) throw notFound('Circle not found, or you are not a member.');
      return { items: await listProjects([
        projects.where('circleId', '==', cid).where('everyone', '==', true).orderBy('createdAt', 'desc').limit(50),
        projects.where('circleId', '==', cid).where('invited', 'array-contains', me.id).orderBy('createdAt', 'desc').limit(50),
      ], me.id), limits: MEMORY_LIMITS };
    }
    return { items: await listProjects([projects.where('ownerId', '==', me.id).orderBy('createdAt', 'desc').limit(100)], me.id), limits: MEMORY_LIMITS };
  });

  on('POST', '/api/memories', async (r, c) => {
    const me = requireUser(c);
    requireVerified(c);
    const b = r.body || {};
    const type = MEMORY_TYPES.includes(b.type) ? b.type : null;
    if (!type) throw bad('Choose a type of memory.');
    const title = String(b.title || '').trim().slice(0, 80);
    if (!title) throw bad(type === 'future' ? 'Write the question for your future self.' : 'Give it a title or topic.');
    const doc = {
      type, ownerId: me.id, circleId: null, title, prompt: String(b.prompt || '').trim().slice(0, 300), deadline: null,
      invited: [], everyone: false, status: {}, revealed: false, finalized: false, shared: false, order: [], markers: {},
      revisitAt: null, createdAt: FV.serverTimestamp(),
    };
    if (type === 'future') {
      const at = Number(b.revisitAt);
      if (!Number.isFinite(at) || at < now() + 3600_000) throw bad('Choose a revisit date in the future.');
      doc.revisitAt = ts(at);
    } else {
      const cid = cleanId(b.circleId);
      if (!(await myMembership(cid, me.id))) throw forbidden('Choose a Circle you belong to.');
      doc.circleId = cid;
      if (type === 'group') {
        const ids = [...new Set([me.id, ...(Array.isArray(b.invited) ? b.invited : [])].map(String))];
        if (ids.length < 2) throw bad('Invite at least one other Circle member.');
        if (ids.length > MEMORY_LIMITS.maxInvited) throw bad(`Up to ${MEMORY_LIMITS.maxInvited} people can take part.`);
        for (const id of ids) if (!(await myMembership(cid, id))) throw bad('Everyone invited must be a member of this Circle.');
        doc.invited = ids;
      } else if (b.everyone === false && Array.isArray(b.invited)) {
        const ids = [...new Set([me.id, ...b.invited.map(String)])].slice(0, MEMORY_LIMITS.maxInvited);
        for (const id of ids) if (!(await myMembership(cid, id))) throw bad('Everyone invited must be a member of this Circle.');
        doc.invited = ids;
      } else doc.everyone = true;
      if (['group', 'mosaic'].includes(type)) {
        const hours = toInt(b.deadlineHours, 72, 1, MEMORY_LIMITS.maxDeadlineHours);
        doc.deadline = ts(now() + hours * 3600_000);
      }
    }
    await waitRate(me.id, 'lastProject', 10_000, 'starting another memory');
    const ref = projects.doc();
    const batch = db.batch();
    batch.set(ref, doc);
    stamp(batch, me.id, 'lastProject');
    try { await batch.commit(); } catch (e) { if (isDenied(e)) throw forbidden('The memory could not be created. Check the Circle and the people invited.'); throw e; }
    for (const id of doc.invited) if (id !== me.id) await notify(id, me.id, 'memory', { projectId: ref.id });
    return { status: 201, id: ref.id };
  });

  on('GET', '/api/memories/:id', async (r, c) => {
    const { me, p } = await loadProject(c, r.params.id);
    const revealed = isRevealed(p);
    const col = projects.doc(p.id).collection('contribs');
    let docs;
    if (revealed) docs = (await col.orderBy('createdAt', 'asc').limit(300).get()).docs;
    else {
      // before the reveal only my own answer (and the organiser's topic photo) can be read
      const [mine, topic] = await db.getAll(col.doc(me.id), col.doc('topic'));
      docs = [mine, topic].filter((d) => d.exists);
    }
    const list = docs.map((d) => ({ id: d.id, ...d.data() }));
    const people = await getUsers([p.ownerId, ...(p.invited || []), ...list.map((x) => x.uid)]);
    const contribs = list.filter((x) => x.complete || x.uid === me.id).map((x) => ({
      id: x.id, kind: x.kind, caption: x.caption || '', mime: x.mime, bytes: x.bytes, complete: !!x.complete, createdAt: x.createdAt,
      date: x.date ?? null, marker: x.marker || null, duration: x.duration || 0, mine: x.uid === me.id,
      author: people.get(x.uid) ? serializeUser(people.get(x.uid)) : { username: 'deleted', displayName: 'Deleted account' },
    }));
    const participants = (p.everyone ? [] : p.invited || []).map((id) => ({ ...(people.get(id) ? serializeUser(people.get(id)) : { id, username: '?', displayName: 'Former member' }), state: (p.status || {})[id] || 'pending' }));
    const project = serializeProject(p, me.id, people.get(p.ownerId));
    const canReveal = p.type === 'group' && p.ownerId === me.id && !revealed
      && (p.invited || []).every((id) => ['submitted', 'declined', 'approved'].includes((p.status || {})[id]));
    return { project, contribs, participants, canReveal, limits: MEMORY_LIMITS };
  });

  on('PATCH', '/api/memories/:id', async (r, c) => {
    const { p } = await loadProject(c, r.params.id, { mustOwn: true });
    const b = r.body || {};
    const patch = {};
    if (b.title !== undefined) { const t = String(b.title).trim().slice(0, 80); if (!t) throw bad('The title cannot be empty.'); patch.title = t; }
    if (b.prompt !== undefined) patch.prompt = String(b.prompt).trim().slice(0, 300);
    if (Array.isArray(b.order)) patch.order = b.order.map(String).slice(0, 200);
    if (b.markers && typeof b.markers === 'object') {
      const m = {};
      for (const [k, v] of Object.entries(b.markers).slice(0, MEMORY_LIMITS.maxMarkers)) {
        if (!/^[a-z0-9]{1,12}$/i.test(k)) continue;
        m[k] = { x: Math.min(100, Math.max(0, Number(v.x) || 0)), y: Math.min(100, Math.max(0, Number(v.y) || 0)), label: String(v.label || '').slice(0, 40) };
      }
      patch.markers = m;
    }
    if (b.revisitAt !== undefined && p.type === 'future') {
      const at = Number(b.revisitAt);
      if (!Number.isFinite(at)) throw bad('Choose a valid date.');
      patch.revisitAt = ts(at);
    }
    if (Object.keys(patch).length) await projects.doc(p.id).update(patch);
    return { ok: true };
  });

  async function removeContrib(p, cid, me) {
    const ref = projects.doc(p.id).collection('contribs').doc(cid);
    const s = await ref.get().catch(() => null);
    const n = s?.exists ? s.data().chunks : 10;
    const b = db.batch();
    b.delete(ref);
    if (['group', 'mosaic'].includes(p.type) && cid === me) b.update(projects.doc(p.id), { [`status.${me}`]: 'pending' });
    await b.commit();
    await deleteChunks(`projects/${p.id}/contribs/${cid}`, n);
  }

  on('DELETE', '/api/memories/:id', async (r, c) => {
    const { me, p } = await loadProject(c, r.params.id, { mustOwn: true });
    // Read what can be read first; Group answers that are still hidden are removed by their known ids.
    const col = projects.doc(p.id).collection('contribs');
    const ids = new Set(['topic', 'base', ...(p.invited || [])]);
    const known = new Map();
    if (isRevealed(p)) (await col.limit(300).get()).docs.forEach((d) => { ids.add(d.id); known.set(d.id, d.data().chunks || 10); });
    await projects.doc(p.id).delete();
    for (const id of ids) {
      await col.doc(id).delete().catch(() => {});
      await deleteChunks(`projects/${p.id}/contribs/${id}`, known.get(id) || 10);
    }
    void me;
    return { ok: true };
  });

  // Upload a contribution. body: { bytes: Uint8Array, mime, kind?, caption, date(ms), marker, duration, id (for retry), onProgress, signal }
  on('POST', '/api/memories/:id/contribs', async (r, c) => {
    const { me, p } = await loadProject(c, r.params.id);
    requireVerified(c);
    const b = r.body || {};
    const bytes = b.bytes;
    const mime = baseMime(b.mime);
    if (!(bytes instanceof Uint8Array) || !bytes.length) throw bad('Choose a file first.');
    if (!MIMES.includes(mime)) throw bad('This file type is not supported here.');
    let kind = b.kind || MIME_KIND(mime);
    if (p.type === 'future') kind = 'answer';
    if (b.kind === 'topic' || b.kind === 'base') kind = b.kind;
    const limit = KIND_LIMIT[kind] || MEMORY_LIMITS.videoBytes;
    if (bytes.length > limit) throw new HttpError(413, `This ${kind === 'audio' ? 'recording' : kind} is too large (max ${Math.round(limit / 1048576)} MB on the free plan).`);
    if (!isOpen(p) && !['photo', 'growing', 'future'].includes(p.type)) throw forbidden(p.finalized ? 'This memory is finalised.' : 'Submissions are closed for this memory.');
    const duration = Math.round((Number(b.duration) || 0) * 10) / 10;
    if (['group', 'mosaic'].includes(p.type) && kind === 'video' && duration > MEMORY_LIMITS.responseSeconds + 1) throw bad(`Answers can be up to ${MEMORY_LIMITS.responseSeconds} seconds.`);
    const col = projects.doc(p.id).collection('contribs');
    let id;
    if (kind === 'topic' || kind === 'base') id = kind;
    else if (['group', 'mosaic'].includes(p.type)) id = me.id;
    else id = /^[A-Za-z0-9]{8,40}$/.test(String(b.id || '')) ? b.id : randomId();
    // Retry of an upload that already completed: nothing to do (no duplicates).
    const existing = await col.doc(id).get().catch(() => null);
    if (existing?.exists && existing.data().complete && b.id && id === b.id && !['group', 'mosaic'].includes(p.type)) return { status: 200, id, duplicate: true };
    if (existing?.exists) {
      // Replacing my answer (Group / Mosaic) or a half-finished upload: remove the old one first.
      if (existing.data().uid !== me.id) throw forbidden('That item belongs to someone else.');
      await removeContrib(p, id, me.id);
    }
    await waitRate(me.id, 'lastContrib', 3_000, 'adding another item');
    const head = {
      uid: me.id, kind, caption: String(b.caption || '').slice(0, 300), mime, bytes: bytes.length,
      chunks: Math.ceil(bytes.length / MEMORY_LIMITS.chunk), complete: false, createdAt: FV.serverTimestamp(),
    };
    if (duration) head.duration = duration;
    if (p.type === 'growing' && kind !== 'topic') head.date = ts(Number.isFinite(Number(b.date)) ? Number(b.date) : now());
    if (p.type === 'photo' && kind !== 'base') {
      if (!b.marker || !(b.marker in (p.markers || {}))) throw bad('Choose the marker this story belongs to.');
      head.marker = String(b.marker);
    }
    const batch = db.batch();
    batch.set(col.doc(id), head);
    stamp(batch, me.id, 'lastContrib');
    if (p.type === 'collab' && !['submitted', 'approved'].includes((p.status || {})[me.id])) batch.update(projects.doc(p.id), { [`status.${me.id}`]: 'submitted' });
    try { await batch.commit(); } catch (e) { if (isDenied(e)) throw forbidden("You can't add to this memory (closed, not invited, or limits)."); throw e; }
    try {
      await writeChunks(`projects/${p.id}/contribs/${id}`, bytes, { onProgress: b.onProgress, signal: b.signal, extra: 1 });
      const done = db.batch();
      done.update(col.doc(id), { complete: true });
      if (['group', 'mosaic'].includes(p.type) && kind !== 'topic') done.update(projects.doc(p.id), { [`status.${me.id}`]: 'submitted' });
      await done.commit();
      b.onProgress?.(1);
    } catch (e) {
      await removeContrib({ ...p }, id, me.id).catch(() => {});
      if (e instanceof HttpError) throw e;
      if (isDenied(e)) throw forbidden('The upload was refused - the memory may have closed or been revealed meanwhile.');
      throw new HttpError(503, 'The upload failed (connection or quota). Your recording is kept on this device - try again.');
    }
    return { status: 201, id };
  });

  on('DELETE', '/api/memories/:id/contribs/:cid', async (r, c) => {
    const { me, p } = await loadProject(c, r.params.id);
    const cid = cleanId(r.params.cid);
    const s = await projects.doc(p.id).collection('contribs').doc(cid).get().catch(() => null);
    if (!s?.exists) throw notFound('Already removed.');
    const mine = s.data().uid === me.id;
    if (!mine && !(p.ownerId === me.id && ['photo', 'growing', 'collab'].includes(p.type))) throw forbidden('Only the author can remove this.');
    if (mine && ['group', 'mosaic', 'collab'].includes(p.type) && !isOpen(p)) throw forbidden('Answers can only be withdrawn before the reveal / finalisation.');
    try { await removeContrib(p, cid, me.id); } catch (e) { if (isDenied(e)) throw forbidden("This can't be removed now."); throw e; }
    return { ok: true };
  });

  on('GET', '/api/memories/:id/contribs/:cid/media', async (r, c) => {
    requireUser(c);
    const pid = cleanId(r.params.id);
    const cid = cleanId(r.params.cid);
    let s;
    try { s = await db.doc(`projects/${pid}/contribs/${cid}`).get(); } catch (e) { if (isDenied(e)) throw notFound('Hidden until the reveal, or not available to you.'); throw e; }
    if (!s.exists || !s.data().complete) throw notFound('This file is no longer available.');
    try { return { bytes: await readChunks(`projects/${pid}/contribs/${cid}`, s.data()), mime: s.data().mime }; } catch (e) {
      if (isDenied(e)) throw notFound('Hidden until the reveal, or not available to you.'); throw e;
    }
  });

  async function setState(c, id, next) {
    const { me, p } = await loadProject(c, id);
    try { await projects.doc(p.id).update({ [`status.${me.id}`]: next }); } catch (e) {
      if (isDenied(e)) throw forbidden(next === 'declined' ? 'Withdraw your answer first, or the memory is already closed.' : "This can't be changed now.");
      throw e;
    }
    return { ok: true, state: next };
  }
  on('POST', '/api/memories/:id/decline', (r, c) => setState(c, r.params.id, 'declined'));
  on('POST', '/api/memories/:id/undecline', (r, c) => setState(c, r.params.id, 'pending'));
  // Consent to sharing outside the Circle (and withdrawing that consent).
  on('POST', '/api/memories/:id/consent', (r, c) => setState(c, r.params.id, r.body?.approve === false ? 'submitted' : 'approved'));

  on('POST', '/api/memories/:id/reveal', async (r, c) => {
    const { p } = await loadProject(c, r.params.id, { mustOwn: true });
    if (p.type !== 'group') throw bad('Only Group Memories are revealed.');
    if (isRevealed(p)) return { ok: true, already: true };
    try { await projects.doc(p.id).update({ revealed: true }); } catch (e) {
      if (isDenied(e)) throw forbidden('Early reveal is possible only when everyone invited has answered or declined. Otherwise answers open at the deadline.');
      throw e;
    }
    return { ok: true };
  });
  on('POST', '/api/memories/:id/finalize', async (r, c) => {
    const { p } = await loadProject(c, r.params.id, { mustOwn: true });
    if (p.finalized) return { ok: true, already: true };
    try { await projects.doc(p.id).update({ finalized: true }); } catch (e) { if (isDenied(e)) throw forbidden('This memory cannot be finalised.'); throw e; }
    return { ok: true };
  });
  on('POST', '/api/memories/:id/share', async (r, c) => {
    const { p } = await loadProject(c, r.params.id, { mustOwn: true });
    if (p.shared) return { ok: true, already: true };
    try { await projects.doc(p.id).update({ shared: true }); } catch (e) {
      if (isDenied(e)) throw forbidden('Sharing outside the Circle needs approval from every contributor (and the answers must be revealed).');
      throw e;
    }
    return { ok: true };
  });

  // ---------------- Interactive Story Points ----------------
  on('GET', '/api/videos/:id/points', async (r, c) => {
    const viewer = c.me?.id || null;
    const v = await mustVideo(r.params.id, viewer, { flags: false });
    const s = await videos.doc(v.id).collection('points').orderBy('t', 'asc').limit(MEMORY_LIMITS.maxPointsPerVideo + 5).get();
    const items = [];
    for (const d of s.docs) {
      const x = d.data();
      if (!x.complete) continue;
      const item = { id: d.id, t: x.t, x: x.x, y: x.y, kind: x.kind, caption: x.caption || '', mime: x.mime || null, hasMedia: x.chunks > 0 };
      if (x.kind === 'video') {
        const rel = await rawVideo(x.relatedVideoId);
        const owner = rel ? (await getUsers([rel.ownerId])).get(rel.ownerId) : null;
        item.related = rel && owner && !rel.hidden ? { available: true, id: rel.id, username: owner.username, caption: rel.caption || '' } : { available: false };
      }
      items.push(item);
    }
    return { items, canEdit: v.viewer.isAuthor };
  });
  on('POST', '/api/videos/:id/points', async (r, c) => {
    const me = requireUser(c);
    const v = await mustVideo(r.params.id, me.id, { flags: false });
    if (!v.viewer.isAuthor) throw forbidden('Only the creator can add story points.');
    const b = r.body || {};
    const kind = ['photo', 'caption', 'voice', 'video'].includes(b.kind) ? b.kind : null;
    if (!kind) throw bad('Choose what to attach.');
    const existing = await videos.doc(v.id).collection('points').limit(MEMORY_LIMITS.maxPointsPerVideo + 1).get();
    if (existing.size >= MEMORY_LIMITS.maxPointsPerVideo) throw bad(`Up to ${MEMORY_LIMITS.maxPointsPerVideo} story points per video.`);
    const head = {
      t: Math.max(0, Math.min(v.duration || 0, Number(b.t) || 0)), x: Math.min(100, Math.max(0, Number(b.x) || 50)), y: Math.min(100, Math.max(0, Number(b.y) || 50)),
      kind, caption: String(b.caption || '').slice(0, 300), relatedVideoId: null, mime: null, bytes: 0, chunks: 0, complete: true, createdAt: FV.serverTimestamp(),
    };
    if (kind === 'caption' && !head.caption) throw bad('Write the caption.');
    if (kind === 'video') {
      const rel = await rawVideo(String(b.relatedVideoId || '').split('/').pop());
      if (!rel) throw bad('That video was not found (or you cannot see it).');
      head.relatedVideoId = rel.id;
    }
    let bytes = null;
    if (kind === 'photo' || kind === 'voice') {
      bytes = b.bytes;
      const mime = baseMime(b.mime);
      if (!(bytes instanceof Uint8Array) || !bytes.length) throw bad('Choose a file first.');
      if (kind === 'photo' ? !mime.startsWith('image/') : !mime.startsWith('audio/')) throw bad('This file type is not supported here.');
      if (bytes.length > MEMORY_LIMITS.pointBytes) throw new HttpError(413, `Attachments can be up to ${MEMORY_LIMITS.pointBytes / 1048576} MB.`);
      Object.assign(head, { mime, bytes: bytes.length, chunks: Math.ceil(bytes.length / MEMORY_LIMITS.chunk), complete: false });
    }
    await waitRate(me.id, 'lastContrib', 3_000, 'adding another story point');
    const ref = videos.doc(v.id).collection('points').doc();
    const batch = db.batch();
    batch.set(ref, head);
    stamp(batch, me.id, 'lastContrib');
    await batch.commit();
    if (bytes) {
      try {
        await writeChunks(`videos/${v.id}/points/${ref.id}`, bytes, { onProgress: b.onProgress, signal: b.signal });
        await ref.update({ complete: true });
      } catch (e) {
        await ref.delete().catch(() => {});
        await deleteChunks(`videos/${v.id}/points/${ref.id}`, 4);
        if (e instanceof HttpError) throw e;
        throw new HttpError(503, 'The upload failed. Try again.');
      }
    }
    return { status: 201, id: ref.id };
  });
  on('DELETE', '/api/videos/:id/points/:pid', async (r, c) => {
    const me = requireUser(c);
    const v = await mustVideo(r.params.id, me.id, { flags: false });
    if (!v.viewer.isAuthor) throw forbidden('Only the creator can remove story points.');
    const pid = cleanId(r.params.pid);
    await videos.doc(v.id).collection('points').doc(pid).delete();
    await deleteChunks(`videos/${v.id}/points/${pid}`, 4);
    return { ok: true };
  });
  on('GET', '/api/videos/:id/points/:pid/media', async (r, c) => {
    const vid = cleanId(r.params.id);
    const pid = cleanId(r.params.pid);
    let s;
    try { s = await db.doc(`videos/${vid}/points/${pid}`).get(); } catch (e) { if (isDenied(e)) throw notFound('Not available.'); throw e; }
    if (!s.exists || !s.data().complete || !s.data().chunks) throw notFound('This attachment was removed.');
    return { bytes: await readChunks(`videos/${vid}/points/${pid}`, s.data()), mime: s.data().mime };
  });

  return { deletePoints: async (vid) => {
    const s = await videos.doc(vid).collection('points').limit(50).get().catch(() => ({ docs: [] }));
    for (const d of s.docs) { await d.ref.delete().catch(() => {}); await deleteChunks(`videos/${vid}/points/${d.id}`, 4); }
  } };
}
