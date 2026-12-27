// Play Together: private rooms for Video Relay, Continue the Story, Two Truths One Lie, Close-up Guess and
// Challenge & Vote (rooms made earlier as Act & Guess keep working).
//   rooms/{id}                      - host, invited people and their answers, turn order, deadlines,
//                                     contributors, the proposed compilation and its approvals
//   rooms/{id}/clips/{turn | rN | c_uid} - one clip per turn (relay/story), per round (truths/closeup/guess)
//                                     or per person (challenge),
//                                     file stored in /chunks (Firestore, protected by the same rules)
//   rooms/{id}/secrets/{round}      - the round's answer (which statement is the lie / what the object is):
//                                     readable by the person playing that round only, until the round closes
//   rooms/{id}/guesses/{round_uid}  - guesses and votes: private to their author until the round closes
//   rooms/{id}/watch/state          - Watch Together: the host's play/pause/position
// firestore.rules enforces membership, turns, hidden answers and consent; this file shapes the writes.

export const PLAY_ACTIVITIES = ['relay', 'story', 'truths', 'closeup', 'challenge']; // new rooms ('guess' is no longer offered)
export const ROUND_MODES = ['guess', 'truths', 'closeup']; // one person plays each round, everyone else guesses
const isRound = (r) => ROUND_MODES.includes(r.activity);
const norm = (t) => String(t || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
  .replace(/^(a|an|the|sebuah|seekor|sebiji|satu)\s+/, '');
// Product defaults (not service limits) - change here.
export const PLAY_LIMITS = {
  minPlayers: 3, maxPlayers: 8, defaultPlayers: 6,
  clipSeconds: 15, minClipSeconds: 5, maxClipSeconds: 15,
  clipBytes: 4 * 1024 * 1024, chunk: 900_000,
  turnHours: 24, maxTurnHours: 72, deadlineDays: 3, maxDeadlineDays: 14, roundHours: 24, maxRoundHours: 48,
};
export const DEFAULT_PROMPTS = [
  'Brushing your teeth', 'Riding a motorcycle in the rain', 'Cooking nasi lemak', 'A cat chasing a laser', 'Playing badminton',
  'Waiting for the bus', 'Taking a selfie', 'Eating something very spicy', 'Fishing at the river', 'Learning to swim',
  'Opening a surprise present', 'Making teh tarik', 'Climbing a mountain', 'A traffic police officer', 'Playing the guitar',
  'Washing a car', 'Losing your keys', 'A football goalkeeper', 'Flying a kite', 'Planting a tree',
];

export function registerPlay(x) {
  const { on, db, FV, ts, HttpError, bad, notFound, forbidden, requireUser, requireVerified, myMembership, getUsers, serializeUser,
    stamp, cleanId, isDenied, notify, toInt, follows } = x;
  const rooms = db.collection('rooms');
  const now = () => Date.now();

  // ---- helpers ----
  async function load(c, id) {
    const me = requireUser(c);
    let s;
    try { s = await rooms.doc(cleanId(id)).get(); } catch (e) { if (isDenied(e)) throw notFound('This room is not available to you.'); throw e; }
    if (!s.exists) throw notFound('This room is not available to you.');
    const r = { id: s.id, ...s.data() };
    if (r.expiresAt && r.expiresAt <= Date.now()) {
      if (isHost(r, me.id)) await destroyRoom(r).catch(() => {});
      throw notFound('This session was kept for its chosen time and has been deleted.');
    }
    return { me, r };
  }
  const isHost = (r, me) => r.hostId === me;
  const actorOf = (r, round = r.round) => (r.order.length ? r.order[round % r.order.length] : null);
  const clipIdFor = (r, uid) => (r.activity === 'challenge' ? `c_${uid}` : isRound(r) ? `r${r.round}` : String(r.turn));
  const turnUser = (r) => (r.activity === 'challenge' ? null : isRound(r) ? actorOf(r) : r.order[r.turn] || null);
  const roundClosed = (r) => r.roundClosed || (r.roundEndsAt && now() >= r.roundEndsAt);
  const turnExpired = (r) => r.status === 'active' && ['relay', 'story'].includes(r.activity) && r.turnStartedAt && now() > r.turnStartedAt + r.turnHours * 3600_000;
  async function waitRate(uid, field, ms, what) {
    const L = (await db.doc(`users/${uid}/private/limits`).get()).data() || {};
    if (L[field] && now() - L[field] < ms) throw new HttpError(429, `Please wait a few seconds before ${what}.`);
  }
  async function guarded(fn, msg) {
    try { return await fn(); } catch (e) { if (isDenied(e)) throw forbidden(msg); throw e; }
  }
  async function deleteChunks(base, n = 5) {
    const b = db.batch();
    for (let i = 0; i < n; i++) b.delete(db.doc(`${base}/chunks/${i}`));
    await b.commit().catch(() => {});
  }

  function serialize(r, me, people) {
    const roster = r.status === 'open' || !r.order.length ? [r.hostId, ...r.invited] : [...r.order, ...r.invited.filter((u) => !r.order.includes(u))];
    return {
      // (named "phase", not "status": "status" is the HTTP status of every API answer)
      id: r.id, activity: r.activity, title: r.title, circleId: r.circleId || null, phase: r.status, createdAt: r.createdAt,
      host: people.get(r.hostId) ? serializeUser(people.get(r.hostId)) : null, isHost: isHost(r, me),
      myState: isHost(r, me) ? 'host' : r.members?.[me] || 'invited',
      maxPlayers: r.maxPlayers, clipSeconds: r.clipSeconds, turnHours: r.turnHours, deadline: r.deadline,
      order: r.order, turn: r.turn, turnUser: r.status === 'active' ? turnUser(r) : null, myTurn: r.status === 'active' && turnUser(r) === me,
      turnStartedAt: r.turnStartedAt, turnExpired: turnExpired(r), skipped: r.skipped || [],
      round: r.round, roundEndsAt: r.roundEndsAt, roundClosed: !!roundClosed(r), actor: isRound(r) && r.status === 'active' ? actorOf(r) : null,
      voting: r.activity === 'challenge' && r.status === 'active' && r.round === 1,
      prompts: r.prompts || [], storyPrompt: r.storyPrompt || '', expiresAt: r.expiresAt || null,
      submitters: Object.keys(r.submitters || {}), compilation: r.compilation, consent: r.consent || {},
      consentComplete: r.compilation?.rev > 0 && Object.keys(r.submitters || {}).every((u) => r.consent?.[u] === r.compilation.rev),
      participants: roster.map((u) => ({
        ...(people.get(u) ? serializeUser(people.get(u)) : { id: u, username: '?', displayName: 'Former member' }),
        state: u === r.hostId ? 'host' : r.members?.[u] || 'invited', submitted: !!r.submitters?.[u],
      })),
    };
  }

  // ---- lobby ----
  on('GET', '/api/play', async (r, c) => {
    const me = requireUser(c);
    const seen = new Map();
    // both lists at once
    const snaps = await Promise.all([rooms.where('invited', 'array-contains', me.id).orderBy('createdAt', 'desc').limit(60).get(), rooms.where('hostId', '==', me.id).orderBy('createdAt', 'desc').limit(60).get()]);
    for (const s of snaps) for (const d of s.docs) seen.set(d.id, { id: d.id, ...d.data() });
    let list = [...seen.values()].sort((a, b) => b.createdAt - a.createdAt);
    // rooms whose keeping time is over: gone for everyone; the host's app deletes them
    const expired = list.filter((x) => x.expiresAt && x.expiresAt <= Date.now());
    for (const x of expired) if (x.hostId === me.id) destroyRoom(x).catch(() => {});
    list = list.filter((x) => !expired.includes(x));
    const people = await getUsers(list.flatMap((x) => [x.hostId, ...x.invited]));
    const all = list.filter((x) => people.get(x.hostId)).map((x) => serialize(x, me.id, people));
    return {
      invitations: all.filter((x) => x.myState === 'invited' && x.phase === 'open'),
      active: all.filter((x) => ['open', 'active'].includes(x.phase) && ['host', 'accepted'].includes(x.myState)),
      completed: all.filter((x) => x.phase === 'completed' && ['host', 'accepted'].includes(x.myState)),
      limits: PLAY_LIMITS, prompts: DEFAULT_PROMPTS,
    };
  });

  on('POST', '/api/play/rooms', async (r, c) => {
    const me = requireUser(c);
    requireVerified(c);
    const b = r.body || {};
    const activity = PLAY_ACTIVITIES.includes(b.activity) ? b.activity : null;
    if (!activity) throw bad('Choose an activity.');
    const title = String(b.title || '').trim().slice(0, 80);
    if (!title) throw bad('Give the room a title.');
    if (activity === 'challenge' && !String(b.storyPrompt || '').trim()) throw bad('Write the challenge.');
    const maxPlayers = toInt(b.maxPlayers, PLAY_LIMITS.defaultPlayers, PLAY_LIMITS.minPlayers, PLAY_LIMITS.maxPlayers);
    let circleId = null;
    let invited = [...new Set((Array.isArray(b.invited) ? b.invited : []).map(String))].filter((u) => u !== me.id);
    if (b.circleId) {
      circleId = cleanId(b.circleId);
      if (!(await myMembership(circleId, me.id))) throw forbidden('Choose a Circle you belong to.');
      if (!invited.length) {
        const ms = await db.collection(`circles/${circleId}/members`).limit(50).get();
        invited = ms.docs.map((d) => d.id).filter((u) => u !== me.id);
      }
      for (const u of invited) if (!(await myMembership(circleId, u))) throw bad('Everyone invited must be in that Circle.');
    } else {
      // without a Circle: only friends (people who follow each other)
      for (const u of invited) if (!(await follows(me.id, u)) || !(await follows(u, me.id))) throw bad('Without a Circle you can invite friends only (people who follow each other).');
    }
    if (invited.length + 1 < PLAY_LIMITS.minPlayers) throw bad(`A room needs at least ${PLAY_LIMITS.minPlayers} people including you.`);
    if (invited.length + 1 > maxPlayers) throw bad(`This room allows ${maxPlayers} people including you. Invite fewer people or raise the limit (max ${PLAY_LIMITS.maxPlayers}).`);
    await waitRate(me.id, 'lastRoom', 10_000, 'creating another room');
    const prompts = (Array.isArray(b.prompts) && b.prompts.length ? b.prompts : DEFAULT_PROMPTS).map((p) => String(p).trim().slice(0, 100)).filter(Boolean).slice(0, 60);
    const deadlineMs = now() + toInt(b.deadlineDays, PLAY_LIMITS.deadlineDays, 1, PLAY_LIMITS.maxDeadlineDays) * 86400_000;
    const doc = {
      activity, title, hostId: me.id, circleId, invited, members: {}, maxPlayers,
      clipSeconds: toInt(b.clipSeconds, PLAY_LIMITS.clipSeconds, PLAY_LIMITS.minClipSeconds, PLAY_LIMITS.maxClipSeconds),
      turnHours: toInt(b.turnHours, PLAY_LIMITS.turnHours, 1, PLAY_LIMITS.maxTurnHours),
      deadline: ts(deadlineMs),
      status: 'open', order: [], turn: 0, turnStartedAt: null, skipped: [], submitters: {}, round: 0, roundEndsAt: null, roundClosed: false,
      prompts: [], storyPrompt: ['story', 'challenge'].includes(activity) ? String(b.storyPrompt || '').trim().slice(0, 300) : '',
      compilation: { rev: 0, clips: [], audience: 'room' }, consent: {}, createdAt: FV.serverTimestamp(),
    };
    // keep the room and its clips for 7 or 30 days after the submission deadline (0 = until the host deletes it)
    const keep = Number(b.keepDays);
    if (keep === 7 || keep === 30) doc.expiresAt = ts(deadlineMs + keep * 86400_000);
    const ref = rooms.doc();
    const batch = db.batch();
    batch.set(ref, doc);
    stamp(batch, me.id, 'lastRoom');
    await guarded(() => batch.commit(), 'The room could not be created.');
    for (const u of invited) await notify(u, me.id, 'room', { roomId: ref.id });
    return { status: 201, id: ref.id };
  });

  // ---- one room ----
  on('GET', '/api/play/rooms/:id', async (r, c) => {
    const { me, r: room } = await load(c, r.params.id);
    const people = await getUsers([room.hostId, ...room.invited]);
    const out = serialize(room, me.id, people);
    out.clips = [];
    out.secret = null; out.myGuess = null; out.guesses = [];
    const player = isHost(room, me.id) || room.members?.[me.id] === 'accepted';
    if (player && room.status !== 'open') {
      const s = await rooms.doc(room.id).collection('clips').limit(200).get();
      out.clips = s.docs.map((d) => ({ id: d.id, ...d.data() })).filter((x) => x.complete).sort((a, b) => a.turn - b.turn)
        .map((x) => ({ id: x.id, turn: x.turn, duration: x.duration, mime: x.mime, author: people.get(x.uid) ? serializeUser(people.get(x.uid)) : null, mine: x.uid === me.id }));
      if (isRound(room) || room.activity === 'challenge') {
        // whatever the rules let me read: my own answer as the player of the round, or past/closed rounds' answers
        const rounds = [];
        for (let i = 0; i <= room.round; i++) rounds.push(i);
        const secrets = isRound(room) ? await Promise.all(rounds.map((i) => db.doc(`rooms/${room.id}/secrets/${i}`).get().catch(() => null))) : [];
        out.answers = secrets.map((s, i) => (s?.exists ? { round: i, prompt: s.data().prompt, actor: s.data().actorId } : null)).filter(Boolean);
        out.secret = out.answers.find((a) => a.round === room.round) || null;
        const mine = await db.doc(`rooms/${room.id}/guesses/${room.round}_${me.id}`).get().catch(() => null);
        out.myGuess = mine?.exists ? mine.data().text : null;
        const closed = room.round < 1 ? [] : (await rooms.doc(room.id).collection('guesses').where('round', '<', room.round).limit(500).get().catch(() => ({ docs: [] }))).docs;
        let current = [];
        if (roundClosed(room)) current = (await rooms.doc(room.id).collection('guesses').where('round', '==', room.round).limit(100).get()).docs;
        // Two Truths: right when the lie's number matches; Close-up: right when the words match (the host can change it)
        const answerOf = (rd) => out.answers.find((x) => x.round === rd)?.prompt;
        const auto = (g) => {
          const a = answerOf(g.round);
          if (a == null || room.activity === 'challenge') return null;
          if (room.activity === 'truths') return g.text === a;
          if (room.activity === 'closeup') return norm(g.text) === norm(a) || (norm(a).length > 3 && norm(g.text).includes(norm(a)));
          return null;
        };
        out.guesses = [...closed, ...current].map((d) => ({ id: d.id, ...d.data() })).map((g) => ({
          id: g.id, round: g.round, text: g.text, correct: g.correct ?? auto(g), author: people.get(g.uid) ? serializeUser(people.get(g.uid)) : null, mine: g.uid === me.id,
        }));
      }
    }
    return out;
  });

  async function setMember(c, id, state) {
    const { me, r: room } = await load(c, id);
    if (isHost(room, me.id)) throw bad(state === 'left' ? 'The host cannot leave. Cancel the session instead.' : 'You are the host.');
    await guarded(() => rooms.doc(room.id).update({ [`members.${me.id}`]: state }), state === 'accepted' ? 'This room has already started or you can no longer join.' : "This can't be changed now.");
    return { ok: true, state };
  }
  on('POST', '/api/play/rooms/:id/accept', (r, c) => setMember(c, r.params.id, 'accepted'));
  on('POST', '/api/play/rooms/:id/decline', (r, c) => setMember(c, r.params.id, 'declined'));
  on('POST', '/api/play/rooms/:id/leave', (r, c) => setMember(c, r.params.id, 'left'));

  on('POST', '/api/play/rooms/:id/start', async (r, c) => {
    const { me, r: room } = await load(c, r.params.id);
    if (!isHost(room, me.id)) throw forbidden('Only the host can start.');
    if (room.status !== 'open') throw bad('This room has already started.');
    const accepted = room.invited.filter((u) => room.members?.[u] === 'accepted');
    if (accepted.length + 1 < 2) throw bad('Wait until at least one invited person has accepted.');
    const patch = { status: 'active', order: [me.id, ...accepted], turn: 0, turnStartedAt: FV.serverTimestamp(), round: 0, roundClosed: false, roundEndsAt: null };
    if (isRound(room)) patch.roundEndsAt = ts(now() + toInt(r.body?.roundHours ?? room.turnHours, PLAY_LIMITS.roundHours, 1, PLAY_LIMITS.maxRoundHours) * 3600_000);
    await guarded(() => rooms.doc(room.id).update(patch), 'The room could not be started.');
    return { ok: true };
  });

  // Upload my clip for the current turn/round. body: { bytes, mime, duration, onProgress, signal }
  on('POST', '/api/play/rooms/:id/clips', async (r, c) => {
    const { me, r: room } = await load(c, r.params.id);
    requireVerified(c);
    const b = r.body || {};
    if (room.status !== 'active') throw forbidden('This room is not running.');
    if (now() >= room.deadline) throw forbidden('The submission deadline has passed.');
    if (room.activity === 'challenge') {
      if (room.round !== 0) throw forbidden('Voting has started: clips can no longer be sent.');
      if (!room.order.includes(me.id)) throw forbidden('You are not taking part in this challenge.');
    } else if (turnUser(room) !== me.id) throw new HttpError(409, "It's not your turn (any more). The page will refresh.");
    if (isRound(room) && roundClosed(room)) throw forbidden('This round is closed.');
    const bytes = b.bytes;
    const mime = String(b.mime || '').split(';')[0];
    if (!(bytes instanceof Uint8Array) || !bytes.length) throw bad('Record or choose a video first.');
    if (!['video/webm', 'video/mp4'].includes(mime)) throw bad('Use an MP4 or WebM video.');
    if (bytes.length > PLAY_LIMITS.clipBytes) throw new HttpError(413, `Clips can be up to ${PLAY_LIMITS.clipBytes / 1048576} MB.`);
    const duration = Math.round((Number(b.duration) || 0) * 10) / 10;
    if (!(duration > 0) || duration > room.clipSeconds + 1) throw bad(`Clips in this room can be up to ${room.clipSeconds} seconds.`);
    const cid = clipIdFor(room, me.id);
    const ref = rooms.doc(room.id).collection('clips').doc(cid);
    const old = await ref.get().catch(() => null);
    if (old?.exists) {
      if (old.data().complete) throw new HttpError(409, 'Your clip for this turn is already saved.');
      await ref.delete().catch(() => {});   // a half-finished earlier attempt
      await deleteChunks(`rooms/${room.id}/clips/${cid}`);
    }
    await waitRate(me.id, 'lastContrib', 3_000, 'sending another clip');
    const n = Math.ceil(bytes.length / PLAY_LIMITS.chunk);
    const head = db.batch();
    head.set(ref, { uid: me.id, mime, bytes: bytes.length, chunks: n, complete: false, createdAt: FV.serverTimestamp(), duration, turn: room.activity === 'challenge' ? room.order.indexOf(me.id) : isRound(room) ? room.round : room.turn });
    stamp(head, me.id, 'lastContrib');
    await guarded(() => head.commit(), "It's not your turn, or the room has closed.");
    try {
      const todo = Array.from({ length: n }, (_, i) => i);
      let sent = 0;
      const send = async () => { // three pieces at a time
        while (todo.length) {
          const i = todo.shift();
          if (b.signal?.aborted) throw new HttpError(499, 'Upload cancelled.');
          await db.doc(`rooms/${room.id}/clips/${cid}/chunks/${i}`).set({ d: FV.bytes(bytes.subarray(i * PLAY_LIMITS.chunk, (i + 1) * PLAY_LIMITS.chunk)) });
          b.onProgress?.(++sent / (n + 1));
        }
      };
      await Promise.all([send(), send(), send()]);
      // Saved -> complete AND move on, in one write (the turn never moves before the clip is saved).
      const done = db.batch();
      done.update(ref, { complete: true });
      if (isRound(room) || room.activity === 'challenge') done.update(rooms.doc(room.id), { [`submitters.${me.id}`]: true });
      else {
        const next = room.turn + 1;
        done.update(rooms.doc(room.id), { turn: next, turnStartedAt: FV.serverTimestamp(), [`submitters.${me.id}`]: true, status: next >= room.order.length ? 'completed' : 'active' });
      }
      await done.commit();
      b.onProgress?.(1);
    } catch (e) {
      await ref.delete().catch(() => {});
      await deleteChunks(`rooms/${room.id}/clips/${cid}`, n);
      if (e instanceof HttpError) throw e;
      if (isDenied(e)) throw new HttpError(409, 'The turn changed while uploading (the host may have skipped it). Your clip is kept on this device.');
      throw new HttpError(503, 'The upload failed (connection or quota). Your clip is kept on this device - try again.');
    }
    if (['relay', 'story'].includes(room.activity) && room.turn + 1 < room.order.length) {
      await notify(room.order[room.turn + 1], me.id, 'turn', { roomId: room.id });
    }
    return { status: 201, id: cid };
  });

  on('GET', '/api/play/rooms/:id/clips/:cid/media', async (r, c) => {
    requireUser(c);
    const id = cleanId(r.params.id);
    const cid = cleanId(r.params.cid);
    let s;
    try { s = await db.doc(`rooms/${id}/clips/${cid}`).get(); } catch (e) { if (isDenied(e)) throw notFound('Not available.'); throw e; }
    if (!s.exists || !s.data().complete) throw notFound('This clip is not available.');
    const h = s.data();
    const parts = await db.getAll(...Array.from({ length: h.chunks }, (_, i) => db.doc(`rooms/${id}/clips/${cid}/chunks/${i}`)));
    if (parts.some((p) => !p.exists)) throw notFound('This clip is not available.');
    const out = new Uint8Array(h.bytes);
    let o = 0;
    for (const p of parts) { const d = p.data().d; out.set(d, o); o += d.length; }
    return { bytes: out, mime: h.mime };
  });

  async function hostWrite(c, id, fn, msg) {
    const { me, r: room } = await load(c, id);
    if (!isHost(room, me.id)) throw forbidden('Only the host can do that.');
    await guarded(() => fn(room, me), msg);
    return { ok: true };
  }
  on('POST', '/api/play/rooms/:id/skip', (r, c) => hostWrite(c, r.params.id, async (room) => {
    if (!['relay', 'story'].includes(room.activity)) throw bad('Use "Next round" instead.');
    const next = room.turn + 1;
    await rooms.doc(room.id).update({ turn: next, turnStartedAt: FV.serverTimestamp(), skipped: [...(room.skipped || []), room.turn], status: next >= room.order.length ? 'completed' : 'active' });
  }, 'The turn has already moved on.'));
  on('POST', '/api/play/rooms/:id/end', (r, c) => hostWrite(c, r.params.id, (room) => rooms.doc(room.id).update({ status: 'completed' }), 'This room is already finished.'));
  on('POST', '/api/play/rooms/:id/cancel', (r, c) => hostWrite(c, r.params.id, (room) => rooms.doc(room.id).update({ status: 'cancelled' }), 'This room is already finished.'));
  // the host edits the room (open or playing): wording, limits, deadline, and who is in it
  on('PATCH', '/api/play/rooms/:id', async (r, c) => {
    const { me, r: room } = await load(c, r.params.id);
    if (!isHost(room, me.id)) throw forbidden('Only the host can edit this room.');
    if (!['open', 'active'].includes(room.status)) throw bad('This room can no longer be edited.');
    const b = r.body || {};
    const patch = {};
    if (b.title !== undefined) { const t = String(b.title).trim().slice(0, 80); if (!t) throw bad('Title cannot be empty.'); patch.title = t; }
    if (Array.isArray(b.prompts)) patch.prompts = b.prompts.map((p) => String(p).trim().slice(0, 100)).filter(Boolean).slice(0, 60);
    if (b.storyPrompt !== undefined) patch.storyPrompt = String(b.storyPrompt).trim().slice(0, 300);
    if (b.maxPlayers !== undefined) patch.maxPlayers = toInt(b.maxPlayers, room.maxPlayers, PLAY_LIMITS.minPlayers, PLAY_LIMITS.maxPlayers);
    if (b.clipSeconds !== undefined) patch.clipSeconds = toInt(b.clipSeconds, room.clipSeconds, PLAY_LIMITS.minClipSeconds, PLAY_LIMITS.maxClipSeconds);
    if (b.turnHours !== undefined) patch.turnHours = toInt(b.turnHours, room.turnHours, 1, PLAY_LIMITS.maxTurnHours);
    if (b.deadlineDays !== undefined) patch.deadline = ts(now() + toInt(b.deadlineDays, PLAY_LIMITS.deadlineDays, 1, PLAY_LIMITS.maxDeadlineDays) * 86400_000);
    let added = [];
    if (Array.isArray(b.invited)) {
      const want = [...new Set(b.invited.map(String))].filter((u) => u && u !== me.id);
      added = want.filter((u) => !room.invited.includes(u));
      const removed = room.invited.filter((u) => !want.includes(u));
      if (room.status === 'active' && removed.some((u) => room.order.includes(u))) throw bad("Someone you removed already has a turn in this game. Keep them, and use Skip when it's their turn.");
      // the same people as when making a room: that Circle's members, or friends
      for (const u of added) {
        if (room.circleId) { if (!(await myMembership(room.circleId, u))) throw bad('Everyone invited must be in the room\'s Circle.'); } else if (!(await follows(me.id, u)) || !(await follows(u, me.id))) throw bad('Without a Circle you can invite friends only (people who follow each other).');
      }
      patch.invited = want;
      const members = { ...(room.members || {}) };
      for (const u of removed) delete members[u];
      patch.members = members;
      // a game in progress: new people play after everyone else
      if (room.status === 'active' && added.length) patch.order = [...room.order, ...added];
    }
    const max = patch.maxPlayers ?? room.maxPlayers;
    const people = (patch.invited ?? room.invited).length + 1;
    if (people > max) throw bad(`This room allows ${max} people including you. Raise the limit (up to ${PLAY_LIMITS.maxPlayers}) or invite fewer.`);
    if (room.status === 'open' && people < PLAY_LIMITS.minPlayers) throw bad(`A room needs at least ${PLAY_LIMITS.minPlayers} people including you.`);
    if (!Object.keys(patch).length) return { ok: true };
    const full = { title: room.title, prompts: room.prompts || [], storyPrompt: room.storyPrompt || '', maxPlayers: room.maxPlayers, clipSeconds: room.clipSeconds, turnHours: room.turnHours, ...patch };
    await guarded(() => rooms.doc(room.id).update(full), 'This room can no longer be edited.');
    for (const u of added) await notify(u, me.id, 'room', { roomId: room.id });
    return { ok: true, added: added.length };
  });

  // ---- rounds: the answer of the round (Two Truths: which statement is the lie; Close-up: what it is) ----
  on('POST', '/api/play/rooms/:id/prompt', async (r, c) => {
    const { me, r: room } = await load(c, r.params.id);
    if (!isRound(room) || room.status !== 'active' || actorOf(room) !== me.id) throw forbidden('Only the person playing this round sets the answer.');
    let prompt = String(r.body?.prompt || '').trim().slice(0, 100);
    if (room.activity === 'truths' && !['1', '2', '3'].includes(prompt)) throw bad('Choose which statement (1, 2 or 3) is the lie.');
    if (room.activity === 'closeup' && !prompt) throw bad('Write what the object is.');
    if (!prompt) {
      const list = room.prompts.length ? room.prompts : DEFAULT_PROMPTS;
      prompt = list[crypto.getRandomValues(new Uint32Array(1))[0] % list.length];
    }
    await guarded(() => db.doc(`rooms/${room.id}/secrets/${room.round}`).set({ actorId: me.id, prompt, createdAt: FV.serverTimestamp() }), 'This round is closed.');
    return { prompt };
  });
  on('POST', '/api/play/rooms/:id/guess', async (r, c) => {
    const { me, r: room } = await load(c, r.params.id);
    const text = String(r.body?.text || '').trim().slice(0, 80);
    if (!text) throw bad(room.activity === 'challenge' ? 'Choose a clip to vote for.' : 'Type your guess.');
    if (room.activity === 'truths' && !['1', '2', '3'].includes(text)) throw bad('Choose 1, 2 or 3.');
    if (room.activity === 'challenge') {
      if (room.round !== 1) throw forbidden('Voting has not started yet.');
      if (text === me.id) throw bad("You can't vote for your own clip.");
      if (!room.submitters?.[text]) throw bad('That clip is not in the challenge.');
    } else if (actorOf(room) === me.id) throw bad("You're playing this round.");
    const ref = db.doc(`rooms/${room.id}/guesses/${room.round}_${me.id}`);
    const had = await ref.get().catch(() => null);
    await guarded(() => (had?.exists ? ref.update({ text }) : ref.set({ uid: me.id, round: room.round, text, correct: null, createdAt: FV.serverTimestamp() })), 'Guessing is closed for this round.');
    return { ok: true, text };
  });
  // Challenge & Vote: everyone has sent a clip (or the host decides) -> voting opens
  on('POST', '/api/play/rooms/:id/start-voting', (r, c) => hostWrite(c, r.params.id, (room) => {
    if (room.activity !== 'challenge' || room.round !== 0) throw bad('Voting is already open.');
    if (Object.keys(room.submitters || {}).length < 2) throw bad('Wait until at least 2 clips are in.');
    return rooms.doc(room.id).update({ round: 1, roundClosed: false, roundEndsAt: ts(now() + toInt(r.body?.roundHours ?? room.turnHours, PLAY_LIMITS.roundHours, 1, PLAY_LIMITS.maxRoundHours) * 3600_000) });
  }, 'Voting could not start.'));
  on('POST', '/api/play/rooms/:id/close-round', (r, c) => hostWrite(c, r.params.id, (room) => rooms.doc(room.id).update({ roundClosed: true }), 'This round is already closed.'));
  on('POST', '/api/play/rooms/:id/next-round', (r, c) => hostWrite(c, r.params.id, (room) => {
    if (room.activity === 'challenge') throw bad('A challenge has one vote. End the session to finish.');
    if (!roundClosed(room)) throw bad('Close this round first (the answer is revealed when it closes).');
    return rooms.doc(room.id).update({ round: room.round + 1, roundClosed: false, roundEndsAt: ts(now() + toInt(r.body?.roundHours, PLAY_LIMITS.roundHours, 1, PLAY_LIMITS.maxRoundHours) * 3600_000) });
  }, 'The next round could not start.'));
  on('POST', '/api/play/rooms/:id/guesses/:gid/mark', (r, c) => hostWrite(c, r.params.id, (room) => db.doc(`rooms/${room.id}/guesses/${cleanId(r.params.gid)}`).update({ correct: r.body?.correct === true }), 'Guesses can be marked after the round closes.'));

  // ---- consent & sharing ----
  on('POST', '/api/play/rooms/:id/compilation', (r, c) => hostWrite(c, r.params.id, (room) => {
    const clips = (Array.isArray(r.body?.clips) ? r.body.clips : []).map(String).slice(0, 60);
    if (!clips.length) throw bad('Choose the clips to include.');
    const audience = ['room', 'circle', 'followers', 'public'].includes(r.body?.audience) ? r.body.audience : 'room';
    if (audience === 'circle' && !room.circleId) throw bad('This room is not linked to a Circle.');
    return rooms.doc(room.id).update({ compilation: { rev: (room.compilation?.rev || 0) + 1, clips, audience }, consent: {} });
  }, 'A compilation can be proposed after the session is completed.'));
  on('POST', '/api/play/rooms/:id/consent', async (r, c) => {
    const { me, r: room } = await load(c, r.params.id);
    const approve = r.body?.approve !== false;
    if (approve && !(room.compilation?.rev > 0)) throw bad('Nothing has been proposed yet.');
    if (approve && Number(r.body?.rev) !== room.compilation.rev) throw new HttpError(409, 'The compilation changed. Please review the new version before approving.');
    await guarded(() => rooms.doc(room.id).update({ [`consent.${me.id}`]: approve ? room.compilation.rev : FV.deleteField() }), "This can't be changed now.");
    return { ok: true };
  });

  // ---- Watch Together (host-controlled) ----
  on('POST', '/api/play/rooms/:id/watch', (r, c) => hostWrite(c, r.params.id, (room) => db.doc(`rooms/${room.id}/watch/state`).set({
    playing: r.body?.playing === true, position: Math.max(0, Number(r.body?.position) || 0), index: toInt(r.body?.index, 0, 0, 200), updatedAt: FV.serverTimestamp(),
  }), 'Only the host controls Watch Together.'));

  on('DELETE', '/api/play/rooms/:id', async (r, c) => {
    const { me, r: room } = await load(c, r.params.id);
    if (!isHost(room, me.id)) throw forbidden('Only the host can delete the room.');
    await destroyRoom(room);
    return { ok: true };
  });
  async function destroyRoom(room) {
    const clips = (await rooms.doc(room.id).collection('clips').limit(200).get()).docs;
    await rooms.doc(room.id).delete();
    for (const d of clips) { await d.ref.delete().catch(() => {}); await deleteChunks(`rooms/${room.id}/clips/${d.id}`, d.data().chunks || 5); }
    for (let i = 0; i <= (room.round || 0); i++) await db.doc(`rooms/${room.id}/secrets/${i}`).delete().catch(() => {});
    await db.doc(`rooms/${room.id}/watch/state`).delete().catch(() => {});
  }

  return {
    /** Delete rooms I host whose keeping time is over. */
    async cleanupExpired(uid) {
      let n = 0;
      for (const d of (await rooms.where('hostId', '==', uid).orderBy('createdAt', 'desc').limit(100).get().catch(() => ({ docs: [] }))).docs) {
        const x = { id: d.id, ...d.data() };
        if (x.expiresAt && x.expiresAt <= Date.now()) { await destroyRoom(x).catch(() => {}); n++; }
      }
      return n;
    },
    // account deletion: rooms I host are deleted; in others I am marked as having left
    async onAccountDelete(uid) {
      for (const d of (await rooms.where('hostId', '==', uid).orderBy('createdAt', 'desc').limit(100).get().catch(() => ({ docs: [] }))).docs) {
        const clips = (await d.ref.collection('clips').limit(200).get().catch(() => ({ docs: [] }))).docs;
        await d.ref.delete().catch(() => {});
        for (const cl of clips) { await cl.ref.delete().catch(() => {}); await deleteChunks(`rooms/${d.id}/clips/${cl.id}`, cl.data().chunks || 5); }
      }
      for (const d of (await rooms.where('invited', 'array-contains', uid).orderBy('createdAt', 'desc').limit(100).get().catch(() => ({ docs: [] }))).docs) {
        // remove this person's own clips first (while they can still read the room), then leave it
        const own = (await d.ref.collection('clips').where('uid', '==', uid).limit(50).get().catch(() => ({ docs: [] }))).docs;
        for (const cl of own) { await deleteChunks(`rooms/${d.id}/clips/${cl.id}`, cl.data().chunks || 5); await cl.ref.delete().catch(() => {}); }
        await d.ref.update({ [`members.${uid}`]: 'left' }).catch(() => {});
      }
    },
  };
}
