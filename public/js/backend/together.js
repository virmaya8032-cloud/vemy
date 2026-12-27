// Watch Together, Voice Reply and Who's in it.
//   watch/{sid}              - a short session (≤2 h) where up to 8 people watch the same video in sync:
//                              play/pause/position (`state`), who is here (`here`), and /chat
//   videos/{vid}/voices/{id} - Voice Reply on a Circle video: a voice note ≤15 s, seen by the Circle
//   videos/{vid}/tags/{uid}  - Who's in it on a Circle video: Circle members tagged in the video
// firestore.rules enforces who can see and change each of these; this file shapes the writes.

export const WATCH_LIMITS = { maxPeople: 8, hours: 2, chatChars: 200 };
export const VOICE_LIMITS = { seconds: 15, bytes: 300_000 };

export function registerTogether(x) {
  const { on, db, FV, ts, HttpError, bad, notFound, forbidden, requireUser, requireVerified, myMembership, getUsers, serializeUser,
    stamp, cleanId, isDenied, notify, follows, rawVideo, mustVideo, hydrate, strip } = x;
  const watch = db.collection('watch');
  const HOUR = 3_600_000;

  // ---------------- Watch Together ----------------
  // People I can invite: everyone in one of my Circles, or friends (people I follow who follow me back).
  on('GET', '/api/watch/people', async (r, c) => {
    const me = requireUser(c);
    // everything that doesn't depend on another answer is asked at the same time (much quicker on a phone)
    const [v, ms, fol] = await Promise.all([
      mustVideo(cleanId(r.query.video), me.id),
      db.collectionGroup('members').where('uid', '==', me.id).orderBy('joinedAt', 'desc').limit(30).get(),
      db.collection('follows').where('follower', '==', me.id).limit(200).get(),
    ]);
    const circles = [];
    const ids = ms.docs.map((d) => d.data().circleId).filter((id) => v.privacy !== 'circle' || id === v.circleId);
    const backP = v.privacy !== 'circle' ? Promise.all(fol.docs.map((d) => follows(d.data().followee, me.id).then((y) => (y ? d.data().followee : null)))) : Promise.resolve([]);
    const snaps = ids.length ? await db.getAll(...ids.map((id) => db.doc(`circles/${id}`))) : [];
    const lists = await Promise.all(snaps.map((s) => (s.exists ? db.collection(`circles/${s.id}/members`).limit(50).get().catch(() => ({ docs: [] })) : { docs: [] })));
    const everyone = new Set();
    snaps.forEach((s, i) => {
      if (!s.exists) return;
      const uids = lists[i].docs.map((d) => d.id).filter((u) => u !== me.id);
      uids.forEach((u) => everyone.add(u));
      circles.push({ id: s.id, name: s.data().name, uids });
    });
    const friends = (await backP).filter(Boolean);
    friends.forEach((u) => everyone.add(u));
    const people = await getUsers([...everyone]);
    const pick = (u) => (people.get(u) ? serializeUser(people.get(u)) : null);
    return {
      circles: circles.map((cc) => ({ id: cc.id, name: cc.name, people: cc.uids.map(pick).filter(Boolean) })),
      friends: friends.map(pick).filter(Boolean),
      max: WATCH_LIMITS.maxPeople - 1,
      circleOnly: v.privacy === 'circle',
    };
  });

  on('POST', '/api/watch', async (r, c) => {
    const me = requireUser(c);
    requireVerified(c);
    const b = r.body || {};
    const v = await mustVideo(cleanId(b.videoId), me.id);
    if (v.privacy !== 'public' && v.privacy !== 'circle') throw bad('Only Public and Circle videos can be watched together.');
    const circleId = v.privacy === 'circle' ? v.circleId : null;
    const invite = [...new Set((Array.isArray(b.invite) ? b.invite : []).map(String))].filter((u) => u && u !== me.id);
    if (!invite.length) throw bad('Choose at least one person to watch with.');
    if (invite.length > WATCH_LIMITS.maxPeople - 1) throw bad(`Up to ${WATCH_LIMITS.maxPeople} people can watch together.`);
    if (circleId) {
      const ok = await Promise.all(invite.map((u) => db.doc(`circles/${circleId}/members/${u}`).get().then((s) => s.exists).catch(() => false)));
      if (ok.some((y) => !y)) throw forbidden('Everyone you invite must be in this Circle.');
    }
    const ref = watch.doc();
    const members = [me.id, ...invite];
    const bb = db.batch();
    bb.set(ref, {
      hostId: me.id, videoId: v.id, circleId, members,
      state: { playing: false, pos: 0, by: me.id, at: FV.serverTimestamp() },
      here: { [me.id]: FV.serverTimestamp() },
      createdAt: FV.serverTimestamp(), expiresAt: ts(Date.now() + WATCH_LIMITS.hours * HOUR),
    });
    stamp(bb, me.id, 'lastWatch');
    try { await bb.commit(); } catch (e) {
      if (isDenied(e)) { console.warn('watch create denied', e.message); throw new HttpError(429, 'Please wait a few seconds before starting another session.'); }
      throw e;
    }
    await Promise.all(invite.map((u) => notify(u, me.id, 'watch', { videoId: v.id, watchId: ref.id })));
    return { status: 201, id: ref.id };
  });

  async function loadSession(c, id) {
    const me = requireUser(c);
    let s;
    try { s = await watch.doc(cleanId(id)).get(); } catch (e) { if (isDenied(e)) throw notFound('This session has ended or is not for you.'); throw e; }
    if (!s.exists) throw notFound('This session has ended.');
    const w = { id: s.id, ...s.data() };
    if (w.expiresAt <= Date.now()) {
      if (w.hostId === me.id) endSession(w.id).catch(() => {});
      throw notFound('This session has ended.');
    }
    return { me, w };
  }

  on('GET', '/api/watch/:id', async (r, c) => {
    const { me, w } = await loadSession(c, r.params.id);
    const [people, video] = await Promise.all([getUsers(w.members), mustVideo(w.videoId, me.id)]);
    return {
      id: w.id, isHost: w.hostId === me.id, hostId: w.hostId, circleId: w.circleId || null, expiresAt: w.expiresAt,
      members: w.members.map((u) => people.get(u)).filter(Boolean).map((u) => ({ ...serializeUser(u), here: !!w.here?.[u] && Date.now() - w.here[u] < 90_000 })),
      state: w.state, video,
    };
  });
  // my open invitations / sessions (newest first)
  on('GET', '/api/watch', async (r, c) => {
    const me = requireUser(c);
    const s = await watch.where('members', 'array-contains', me.id).orderBy('createdAt', 'desc').limit(10).get();
    const live = s.docs.map((d) => ({ id: d.id, ...d.data() })).filter((w) => w.expiresAt > Date.now());
    const people = await getUsers(live.map((w) => w.hostId));
    return { items: live.filter((w) => people.get(w.hostId)).map((w) => ({ id: w.id, host: serializeUser(people.get(w.hostId)), videoId: w.videoId, createdAt: w.createdAt })) };
  });

  on('POST', '/api/watch/:id/state', async (r, c) => {
    const { me, w } = await loadSession(c, r.params.id);
    const pos = Math.max(0, Math.min(36000, Number(r.body?.pos) || 0));
    await watch.doc(w.id).update({ state: { playing: !!r.body?.playing, pos, by: me.id, at: FV.serverTimestamp() } });
    return { ok: true };
  });
  on('POST', '/api/watch/:id/here', async (r, c) => {
    const { me, w } = await loadSession(c, r.params.id);
    await watch.doc(w.id).update({ [`here.${me.id}`]: FV.serverTimestamp() });
    return { ok: true };
  });
  on('POST', '/api/watch/:id/next', async (r, c) => {
    const { me, w } = await loadSession(c, r.params.id);
    if (w.hostId !== me.id) throw forbidden('Only the person who started the session can change the video.');
    const v = await mustVideo(cleanId(r.body?.videoId), me.id);
    if (w.circleId ? v.circleId !== w.circleId : v.privacy !== 'public') throw bad(w.circleId ? 'Choose a video from the same Circle.' : 'Choose a Public video.');
    await watch.doc(w.id).update({ videoId: v.id, state: { playing: true, pos: 0, by: me.id, at: FV.serverTimestamp() } });
    return { ok: true };
  });
  on('POST', '/api/watch/:id/chat', async (r, c) => {
    const { me, w } = await loadSession(c, r.params.id);
    const text = String(r.body?.text || '').trim().slice(0, WATCH_LIMITS.chatChars);
    if (!text) throw bad('Write a message first.');
    await watch.doc(w.id).collection('chat').doc().set({ uid: me.id, text, createdAt: FV.serverTimestamp() });
    return { status: 201, ok: true };
  });
  async function endSession(id) {
    const chat = await watch.doc(id).collection('chat').limit(400).get().catch(() => ({ docs: [] }));
    const b = db.batch();
    chat.docs.forEach((d) => b.delete(d.ref));
    b.delete(watch.doc(id));
    await b.commit();
  }
  on('DELETE', '/api/watch/:id', async (r, c) => {
    const { me, w } = await loadSession(c, r.params.id);
    if (w.hostId !== me.id) throw forbidden('Only the person who started the session can end it for everyone.');
    await endSession(w.id);
    return { ok: true };
  });

  // ---------------- Voice Reply (Circle videos) ----------------
  async function circleVideo(c, id) {
    const me = requireUser(c);
    const v = await rawVideo(cleanId(id));
    if (!v || v.privacy !== 'circle' || !(await myMembership(v.circleId, me.id))) throw notFound('Voice replies and tags are for Circle videos, for members of the Circle.');
    return { me, v };
  }
  on('GET', '/api/videos/:id/voices', async (r, c) => {
    // a page at a time (each voice note carries its sound, so 50 at once was slow to open); cursor = time of the last one shown
    const PAGE = 10;
    const before = Number.parseInt(r.query?.cursor, 10) || 0;
    let q = db.collection(`videos/${cleanId(r.params.id)}/voices`);
    if (before > 0) q = q.where('createdAt', '<', ts(before));
    // the voice notes are read at the same time as the Circle check (one wait instead of three in a row);
    // a non-member's read is refused by the rules anyway, and the check below still decides
    const [{ me, v }, s] = await Promise.all([circleVideo(c, r.params.id), q.orderBy('createdAt', 'desc').limit(PAGE + 1).get().catch((e) => e)]);
    if (s instanceof Error) throw s;
    const all = s.docs.map((d) => ({ id: d.id, ...d.data() }));
    const rows = all.slice(0, PAGE);
    const people = await getUsers(rows.map((x) => x.uid));
    return {
      items: rows.filter((x) => people.get(x.uid)).map((x) => ({
        id: x.id, by: serializeUser(people.get(x.uid)), mime: x.mime, duration: x.duration, createdAt: x.createdAt,
        audio: x.audio, canDelete: x.uid === me.id || v.ownerId === me.id,
      })),
      hasMore: all.length > PAGE,
      cursor: rows.length ? +rows[rows.length - 1].createdAt : before,
    };
  });
  on('POST', '/api/videos/:id/voices', async (r, c) => {
    const { me, v } = await circleVideo(c, r.params.id);
    requireVerified(c);
    const audio = r.body?.audio;
    const mime = String(r.body?.mime || '').split(';')[0];
    const duration = Math.round((Number(r.body?.duration) || 0) * 10) / 10;
    if (!(audio instanceof Uint8Array) || !audio.length) throw bad('Record a voice reply first.');
    if (audio.length > VOICE_LIMITS.bytes) throw bad('That voice reply is too long. Keep it under 15 seconds.');
    if (!['audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg', 'audio/aac'].includes(mime)) throw bad('This recording format is not supported.');
    if (!(duration > 0) || duration > VOICE_LIMITS.seconds + 1) throw bad('Voice replies can be up to 15 seconds.');
    const ref = db.collection(`videos/${v.id}/voices`).doc();
    const b = db.batch();
    b.set(ref, { uid: me.id, audio: FV.bytes(audio), mime, duration, createdAt: FV.serverTimestamp() });
    stamp(b, me.id, 'lastVoice');
    try { await b.commit(); } catch (e) { if (isDenied(e)) { console.warn('voice denied', e.message); throw new HttpError(429, 'Please wait a few seconds before sending another voice reply.'); } throw e; }
    notify(v.ownerId, me.id, 'voice', { videoId: v.id, commentId: ref.id }).catch(() => {}); // don't keep the sender waiting for this
    return { status: 201, id: ref.id };
  });
  on('DELETE', '/api/videos/:id/voices/:vid', async (r, c) => {
    const { v } = await circleVideo(c, r.params.id);
    try { await db.doc(`videos/${v.id}/voices/${cleanId(r.params.vid)}`).delete(); } catch (e) { if (isDenied(e)) throw forbidden('You can only remove your own voice replies.'); throw e; }
    return { ok: true };
  });

  // ---------------- Who's in it (Circle videos) ----------------
  on('GET', '/api/videos/:id/tags', async (r, c) => {
    const { me, v } = await circleVideo(c, r.params.id);
    const [tagSnap, memSnap] = await Promise.all([
      db.collection(`videos/${v.id}/tags`).limit(50).get(),
      db.collection(`circles/${v.circleId}/members`).limit(100).get(),
    ]);
    const tagged = tagSnap.docs.map((d) => d.data());
    const people = await getUsers([...new Set([...tagged.map((t) => t.uid), ...memSnap.docs.map((d) => d.id)])]);
    const isOwner = v.ownerId === me.id;
    return {
      circleId: v.circleId, canTagOthers: isOwner,
      tagged: tagged.filter((t) => people.get(t.uid)).map((t) => ({ ...serializeUser(people.get(t.uid)), canRemove: isOwner || t.uid === me.id || t.by === me.id })),
      members: memSnap.docs.map((d) => people.get(d.id)).filter(Boolean).map(serializeUser),
    };
  });
  on('POST', '/api/videos/:id/tags', async (r, c) => {
    const { me, v } = await circleVideo(c, r.params.id);
    const uid = String(r.body?.uid || '');
    if (uid !== me.id && v.ownerId !== me.id) throw forbidden('Only the person who posted can tag others. You can add yourself.');
    if (!(await myMembership(v.circleId, uid))) throw bad('Only people in this Circle can be tagged.');
    const ref = db.doc(`videos/${v.id}/tags/${uid}`);
    if ((await ref.get()).exists) return { ok: true, already: true };
    await ref.set({ uid, by: me.id, videoId: v.id, circleId: v.circleId, createdAt: FV.serverTimestamp() });
    if (uid !== me.id) await notify(uid, me.id, 'tag', { videoId: v.id });
    return { status: 201, ok: true };
  });
  on('DELETE', '/api/videos/:id/tags/:uid', async (r, c) => {
    const { v } = await circleVideo(c, r.params.id);
    try { await db.doc(`videos/${v.id}/tags/${cleanId(r.params.uid)}`).delete(); } catch (e) { if (isDenied(e)) throw forbidden('You can remove only tags you added, or yourself.'); throw e; }
    return { ok: true };
  });
  // all Circle videos someone is in
  on('GET', '/api/circles/:id/people/:uid/videos', async (r, c) => {
    const me = requireUser(c);
    const cid = cleanId(r.params.id);
    if (!(await myMembership(cid, me.id))) throw notFound('Circle not found, or you are not a member.');
    const s = await db.collectionGroup('tags').where('circleId', '==', cid).where('uid', '==', cleanId(r.params.uid)).orderBy('createdAt', 'desc').limit(60).get();
    const vids = (await Promise.all(s.docs.map((d) => rawVideo(d.data().videoId).catch(() => null)))).filter(Boolean);
    return { items: strip(await hydrate(vids, me.id, { flags: false })) };
  });

  return { endSession };
}
