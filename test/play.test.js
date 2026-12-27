// Play Together (Video Relay, Continue the Story, Close-up Guess, Two Truths One Lie, Challenge & Vote): rooms, turns, hidden answers, consent.
// Everything goes through the real firestore.rules (see harness.js).
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { world, advance, denied } from './harness.js';

const w = world();
let ana; let ben; let cai; let dee; let eve; let fam;
const clip = (n = 300_000, v = 4) => new Uint8Array(n).fill(v);
const up = (p, id, body = {}) => { advance(3_100); return p.call('POST', `/api/play/rooms/${id}/clips`, { bytes: clip(), mime: 'video/webm', duration: 10, ...body }); };
async function room(p, body) { advance(10_100); const r = await p.call('POST', '/api/play/rooms', body); assert.equal(r.status, 201, r.error); return r.id; }
const view = (p, id) => p.call('GET', `/api/play/rooms/${id}`);

before(async () => {
  ana = await w.person('ana'); ben = await w.person('ben'); cai = await w.person('cai'); dee = await w.person('dee'); eve = await w.person('eve');
  fam = (await ana.call('POST', '/api/circles', { name: 'Family', kind: 'family' })).circle.id;
  advance(6000);
  const inv = (await ana.call('POST', `/api/circles/${fam}/invites`, { maxUses: 10 })).invite;
  for (const p of [ben, cai, dee]) assert.equal((await p.call('POST', `/api/invites/${fam}/${inv.id}/accept`)).joined, true);
});

test('rooms: limits, private by default, invitations, accept/decline', async () => {
  advance(10_100);
  assert.equal((await ana.call('POST', '/api/play/rooms', { activity: 'relay', title: 'x', circleId: fam, invited: [ben.uid] })).status, 400, 'at least 3 people');
  advance(10_100);
  assert.equal((await ana.call('POST', '/api/play/rooms', { activity: 'relay', title: 'x', invited: [eve.uid, ben.uid] })).status, 400, 'without a Circle only friends');
  advance(10_100);
  assert.equal((await ana.call('POST', '/api/play/rooms', { activity: 'relay', title: 'x', circleId: fam, invited: [ben.uid, cai.uid, dee.uid], maxPlayers: 3 })).status, 400, 'participant limit');
  const id = await room(ana, { activity: 'relay', title: 'Dance relay', circleId: fam, invited: [ben.uid, cai.uid, dee.uid], clipSeconds: 15 });
  assert.ok((await ben.call('GET', '/api/notifications')).items.some((n) => n.type === 'room'));
  assert.ok((await ben.call('GET', '/api/play')).invitations.some((x) => x.id === id));
  // outsiders: nothing
  assert.equal((await eve.call('GET', `/api/play/rooms/${id}`)).status, 404);
  await denied(eve.db.doc(`rooms/${id}`).get());
  await denied(eve.db.collection('rooms').where('invited', 'array-contains', ben.uid).orderBy('createdAt', 'desc').get());
  assert.equal((await ben.call('POST', `/api/play/rooms/${id}/accept`)).state, 'accepted');
  assert.equal((await cai.call('POST', `/api/play/rooms/${id}/accept`)).state, 'accepted');
  assert.equal((await dee.call('POST', `/api/play/rooms/${id}/decline`)).state, 'declined');
  assert.equal((await dee.call('GET', `/api/play/rooms/${id}`)).status, 404, 'declined: no more access');
  // nobody can change someone else's answer or make themselves host
  await denied(ben.db.doc(`rooms/${id}`).update({ [`members.${cai.uid}`]: 'declined' }));
  await denied(ben.db.doc(`rooms/${id}`).update({ hostId: ben.uid }));
  await denied(eve.db.doc(`rooms/${id}`).update({ [`members.${eve.uid}`]: 'accepted' }));
  assert.equal((await ben.call('POST', `/api/play/rooms/${id}/start`)).status, 403);
  assert.equal((await ana.call('POST', `/api/play/rooms/${id}/start`)).ok, true);
  const v = await ana.call('GET', `/api/play/rooms/${id}`);
  assert.deepEqual(v.order, [ana.uid, ben.uid, cai.uid]);
  assert.equal(v.turnUser, ana.uid);
  assert.equal((await dee.call('POST', `/api/play/rooms/${id}/accept`)).status, 404, 'declined: gone');
});

let relay;
test('Video Relay: strict turn order, no duplicates, no turn change before a saved clip, failed uploads leave nothing', async () => {
  relay = (await ana.call('GET', '/api/play')).active.find((x) => x.title === 'Dance relay').id;
  assert.equal((await up(ben, relay)).status, 409, 'not ben\'s turn');
  await denied(ben.db.doc(`rooms/${relay}/clips/0`).set({ uid: ben.uid, mime: 'video/webm', bytes: 10, chunks: 1, complete: false, createdAt: ben.db.FV.serverTimestamp(), duration: 3, turn: 0 }));
  await denied(ben.db.doc(`rooms/${relay}`).update({ turn: 1 }));
  assert.equal((await up(ana, relay, { duration: 20 })).status, 400, 'clip longer than the room limit');
  assert.equal((await up(ana, relay, { bytes: clip(5 * 1024 * 1024) })).status, 413);
  assert.equal((await up(ana, relay, { mime: 'image/png' })).status, 400);
  assert.equal((await up(ana, relay)).status, 201);
  assert.equal((await up(ana, relay)).status, 409, 'no duplicate / second turn');
  assert.ok((await ben.call('GET', '/api/notifications')).items.some((n) => n.type === 'turn'), '"Your turn" notification');
  // ben's upload fails half-way: the turn does not move and nothing is left behind
  const ctrl = new AbortController(); ctrl.abort();
  assert.equal((await up(ben, relay, { signal: ctrl.signal, bytes: clip(1_800_000) })).status, 499);
  let v = await view(ana, relay);
  assert.equal(v.turn, 1);
  assert.equal(w.raw.docs.get(`rooms/${relay}/clips/1`), undefined);
  // completing a clip without moving the turn (or moving the turn without a complete clip) is refused
  advance(3_100);
  const r = await ben.call('POST', `/api/play/rooms/${relay}/clips`, { bytes: clip(), mime: 'video/webm', duration: 8 });
  assert.equal(r.status, 201);
  v = await view(ben, relay);
  assert.equal(v.turn, 2);
  assert.equal(v.clips.length, 2);
  assert.equal((await ben.call('GET', `/api/play/rooms/${relay}/clips/0/media`)).bytes.length, 300_000, 'players see earlier clips');
  for (const p of [eve, dee]) assert.equal((await p.call('GET', `/api/play/rooms/${relay}/clips/0/media`)).status, 404);
  await denied(eve.db.doc(`rooms/${relay}/clips/0/chunks/0`).get());
});

test('expired turns: only the host can skip, explicitly; the session completes after the last turn', async () => {
  advance(25 * 3600_000);
  assert.equal((await view(ana, relay)).turnExpired, true);
  assert.equal((await ben.call('POST', `/api/play/rooms/${relay}/skip`)).status, 403);
  await denied(ben.db.doc(`rooms/${relay}`).update({ turn: 3, skipped: [2] }));
  assert.equal((await ana.call('POST', `/api/play/rooms/${relay}/skip`)).ok, true);
  const v = await view(ana, relay);
  assert.deepEqual([v.phase, v.turn, v.skipped], ['completed', 3, [2]]);
  assert.equal((await up(cai, relay)).status, 403, 'room finished');
});

test('sharing consent: every contributor must approve the current revision; any change invalidates approvals', async () => {
  const post = (privacy, extra = {}) => { advance(31_000); return ana.call('POST', '/api/videos', { upload: { public_id: `vemy/videos/${ana.uid}/relaycut${Math.random().toString(36).slice(2, 8)}`, format: 'mp4', duration: 18 }, caption: 'Our relay', roomId: relay, privacy, ...extra }); };
  assert.equal((await post('public')).status, 403, 'no compilation, no consent');
  assert.equal((await ben.call('POST', `/api/play/rooms/${relay}/compilation`, { clips: ['0', '1'], audience: 'public' })).status, 403, 'host only');
  await ana.call('POST', `/api/play/rooms/${relay}/compilation`, { clips: ['0', '1'], audience: 'public' });
  assert.equal((await ben.call('POST', `/api/play/rooms/${relay}/consent`, { rev: 1 })).ok, true);
  assert.equal((await post('public')).status, 403, 'Ana (a contributor) has not approved yet - silence is not consent');
  assert.equal((await ana.call('POST', `/api/play/rooms/${relay}/consent`, { rev: 1 })).ok, true);
  assert.equal((await w.post(ana, 'cut', { privacy: 'followers', roomId: relay })).status, 403, 'only the audience that was approved');
  assert.equal((await post('public')).status, 201);
  // a new revision (different order or audience) drops every approval
  await ana.call('POST', `/api/play/rooms/${relay}/compilation`, { clips: ['1', '0'], audience: 'public' });
  let v = await view(ana, relay);
  assert.deepEqual([v.compilation.rev, Object.keys(v.consent).length, v.consentComplete], [2, 0, false]);
  assert.equal((await ben.call('POST', `/api/play/rooms/${relay}/consent`, { rev: 1 })).status, 409, 'approving an old revision is refused');
  await denied(ben.db.doc(`rooms/${relay}`).update({ [`consent.${ben.uid}`]: 1 }));
  await denied(ben.db.doc(`rooms/${relay}`).update({ [`consent.${ana.uid}`]: 2 }), 'cannot approve for someone else');
  assert.equal((await post('public')).status, 403);
  await ben.call('POST', `/api/play/rooms/${relay}/consent`, { rev: 2 });
  await ben.call('POST', `/api/play/rooms/${relay}/consent`, { approve: false });
  v = await view(ana, relay);
  assert.equal(v.consent[ben.uid], undefined, 'approval can be withdrawn');
});

test('Close-up Guess: the answer stays hidden until the round closes; matching guesses count as right (host can change); player rotates', async () => {
  assert.equal((await ana.call('POST', '/api/play/rooms', { activity: 'guess', title: 'x', circleId: fam, invited: [ben.uid, cai.uid] })).status, 400, 'Act & Guess is no longer offered');
  const id = await room(ana, { activity: 'closeup', title: 'What is it?', circleId: fam, invited: [ben.uid, cai.uid] });
  await ben.call('POST', `/api/play/rooms/${id}/accept`);
  await cai.call('POST', `/api/play/rooms/${id}/accept`);
  await ana.call('POST', `/api/play/rooms/${id}/start`, { roundHours: 6 });
  assert.equal((await ben.call('POST', `/api/play/rooms/${id}/prompt`, { prompt: 'x' })).status, 403, 'only the player of the round');
  assert.equal((await ana.call('POST', `/api/play/rooms/${id}/prompt`, { prompt: '' })).status, 400, 'the answer is required');
  const { prompt } = await ana.call('POST', `/api/play/rooms/${id}/prompt`, { prompt: 'Coconut grater' });
  assert.equal(prompt, 'Coconut grater');
  const bv = await view(ben, id);
  assert.equal(bv.secret, null);
  assert.ok(!JSON.stringify(bv).includes('Coconut'));
  await denied(ben.db.doc(`rooms/${id}/secrets/0`).get());
  assert.equal((await up(ana, id)).status, 201);
  assert.equal((await up(ben, id)).status, 409, 'only the player uploads');
  assert.equal((await ben.call('POST', `/api/play/rooms/${id}/guess`, { text: 'a coconut grater!' })).ok, true);
  advance(1000);
  assert.equal((await cai.call('POST', `/api/play/rooms/${id}/guess`, { text: 'hair brush' })).ok, true);
  assert.equal((await ana.call('POST', `/api/play/rooms/${id}/guess`, { text: 'x' })).status, 400, 'the player does not guess');
  await denied(ben.db.doc(`rooms/${id}/guesses/0_${cai.uid}`).get());
  assert.equal((await view(ben, id)).guesses.length, 0);
  assert.equal((await ben.call('POST', `/api/play/rooms/${id}/close-round`)).status, 403);
  assert.equal((await ana.call('POST', `/api/play/rooms/${id}/close-round`)).ok, true);
  const after = await view(ben, id);
  assert.equal(after.secret.prompt, 'Coconut grater', 'answer revealed when the round closes');
  assert.equal(after.guesses.find((g) => g.author.username === 'ben').correct, true, 'matching words are right');
  assert.equal(after.guesses.find((g) => g.author.username === 'cai').correct, false);
  assert.equal((await cai.call('POST', `/api/play/rooms/${id}/guess`, { text: 'late' })).status, 403);
  assert.equal((await ana.call('POST', `/api/play/rooms/${id}/guesses/0_${cai.uid}/mark`, { correct: true })).ok, true, 'the host can accept a near answer');
  assert.equal((await view(cai, id)).guesses.find((g) => g.author.username === 'cai').correct, true);
  // next round: Ben plays; the answer opens at the round deadline without the host
  assert.equal((await ana.call('POST', `/api/play/rooms/${id}/next-round`, { roundHours: 2 })).ok, true);
  assert.equal((await view(ana, id)).actor, ben.uid);
  await ben.call('POST', `/api/play/rooms/${id}/prompt`, { prompt: 'Cat fur' });
  await denied(cai.db.doc(`rooms/${id}/secrets/1`).get());
  advance(2 * 3600_000 + 1000);
  assert.equal((await view(cai, id)).secret.prompt, 'Cat fur', 'opens at the deadline');
});

test('Two Truths, One Lie: the player marks the lie (1-3); votes are 1-3, hidden until the round closes, scored automatically', async () => {
  const id = await room(ana, { activity: 'truths', title: 'Family secrets', circleId: fam, invited: [ben.uid, cai.uid] });
  await ben.call('POST', `/api/play/rooms/${id}/accept`);
  await cai.call('POST', `/api/play/rooms/${id}/accept`);
  await ana.call('POST', `/api/play/rooms/${id}/start`, { roundHours: 6 });
  assert.equal((await ana.call('POST', `/api/play/rooms/${id}/prompt`, { prompt: '4' })).status, 400);
  await denied(ana.db.doc(`rooms/${id}/secrets/0`).set({ actorId: ana.uid, prompt: 'nope', createdAt: ana.db.FV.serverTimestamp() }));
  assert.equal((await ana.call('POST', `/api/play/rooms/${id}/prompt`, { prompt: '2' })).prompt, '2');
  assert.equal((await up(ana, id)).status, 201);
  assert.equal((await ben.call('POST', `/api/play/rooms/${id}/guess`, { text: 'cooking' })).status, 400, 'only 1, 2 or 3');
  assert.equal((await ben.call('POST', `/api/play/rooms/${id}/guess`, { text: '2' })).ok, true);
  advance(1000);
  assert.equal((await cai.call('POST', `/api/play/rooms/${id}/guess`, { text: '3' })).ok, true);
  assert.equal((await view(ben, id)).answers.length, 0, 'the lie stays secret');
  await ana.call('POST', `/api/play/rooms/${id}/close-round`);
  const v = await view(cai, id);
  assert.equal(v.answers[0].prompt, '2');
  assert.deepEqual(v.guesses.map((g) => [g.author.username, g.correct]).sort(), [['ben', true], ['cai', false]]);
});

test('Challenge & Vote: everyone sends one clip, then votes for someone else; votes hidden until the host shows the results', async () => {
  assert.equal((await ana.call('POST', '/api/play/rooms', { activity: 'challenge', title: 'x', circleId: fam, invited: [ben.uid, cai.uid] })).status, 400, 'needs the challenge');
  const id = await room(ana, { activity: 'challenge', title: 'Prettiest fried egg', storyPrompt: 'Decorate a fried egg', circleId: fam, invited: [ben.uid, cai.uid] });
  await ben.call('POST', `/api/play/rooms/${id}/accept`);
  await cai.call('POST', `/api/play/rooms/${id}/accept`);
  await ana.call('POST', `/api/play/rooms/${id}/start`);
  assert.equal((await view(ben, id)).storyPrompt, 'Decorate a fried egg');
  assert.equal((await ana.call('POST', `/api/play/rooms/${id}/start-voting`)).status, 400, 'at least 2 clips first');
  // any order, one each
  assert.equal((await up(cai, id)).status, 201);
  assert.equal((await up(ben, id)).status, 201);
  assert.equal((await up(ben, id)).status, 409, 'one clip each');
  assert.equal((await ben.call('POST', `/api/play/rooms/${id}/guess`, { text: cai.uid })).status, 403, 'voting not open yet');
  assert.equal((await ben.call('POST', `/api/play/rooms/${id}/start-voting`)).status, 403, 'only the host opens voting');
  assert.equal((await ana.call('POST', `/api/play/rooms/${id}/start-voting`, { roundHours: 12 })).ok, true);
  assert.equal((await up(ana, id)).status, 403, 'no more clips once voting is open');
  assert.equal((await ben.call('POST', `/api/play/rooms/${id}/guess`, { text: ben.uid })).status, 400, 'not for yourself');
  assert.equal((await ben.call('POST', `/api/play/rooms/${id}/guess`, { text: ana.uid })).status, 400, 'only clips in the challenge');
  await denied(ben.db.doc(`rooms/${id}/guesses/1_${ben.uid}`).set({ uid: ben.uid, round: 1, text: ben.uid, correct: null, createdAt: ben.db.FV.serverTimestamp() }));
  assert.equal((await ben.call('POST', `/api/play/rooms/${id}/guess`, { text: cai.uid })).ok, true);
  advance(1000);
  assert.equal((await ana.call('POST', `/api/play/rooms/${id}/guess`, { text: cai.uid })).ok, true);
  advance(1000);
  assert.equal((await cai.call('POST', `/api/play/rooms/${id}/guess`, { text: ben.uid })).ok, true);
  assert.equal((await view(cai, id)).guesses.length, 0, 'votes hidden while voting');
  assert.equal((await view(ben, id)).myGuess, cai.uid);
  assert.equal((await ana.call('POST', `/api/play/rooms/${id}/close-round`)).ok, true);
  const v = await view(ben, id);
  const tally = {}; for (const g of v.guesses) tally[g.text] = (tally[g.text] || 0) + 1;
  assert.deepEqual(tally, { [cai.uid]: 2, [ben.uid]: 1 });
  assert.equal((await ana.call('POST', `/api/play/rooms/${id}/end`)).ok, true);
});

test('Continue the Story: chapters in turn with earlier chapters as context; host ends; Watch Together is host-controlled', async () => {
  const id = await room(ana, { activity: 'story', title: 'The lost cat', storyPrompt: 'A cat goes missing on Hari Raya morning', circleId: fam, invited: [ben.uid, cai.uid] });
  await ben.call('POST', `/api/play/rooms/${id}/accept`);
  await cai.call('POST', `/api/play/rooms/${id}/accept`);
  await ana.call('POST', `/api/play/rooms/${id}/start`);
  assert.equal((await up(ana, id)).status, 201);
  const bv = await view(ben, id);
  assert.equal(bv.storyPrompt, 'A cat goes missing on Hari Raya morning');
  assert.equal(bv.myTurn, true);
  assert.equal(bv.clips.length, 1);
  assert.equal((await up(ben, id)).status, 201);
  assert.equal((await ana.call('POST', `/api/play/rooms/${id}/end`)).ok, true);
  assert.equal((await view(cai, id)).phase, 'completed');
  // Watch Together
  assert.equal((await ana.call('POST', `/api/play/rooms/${id}/watch`, { playing: true, position: 3.5, index: 1 })).ok, true);
  const st = await ben.db.doc(`rooms/${id}/watch/state`).get();
  assert.deepEqual([st.data().playing, st.data().position, st.data().index], [true, 3.5, 1]);
  assert.equal((await ben.call('POST', `/api/play/rooms/${id}/watch`, { playing: false })).status, 403);
  await denied(ben.db.doc(`rooms/${id}/watch/state`).set({ playing: false, position: 0, index: 0, updatedAt: ben.db.FV.serverTimestamp() }));
  await denied(eve.db.doc(`rooms/${id}/watch/state`).get());
});

test('leaving, removal from the Circle, blocking and account deletion end access', async () => {
  const id = await room(ana, { activity: 'story', title: 'Access test', circleId: fam, invited: [ben.uid, cai.uid] });
  await ben.call('POST', `/api/play/rooms/${id}/accept`);
  await cai.call('POST', `/api/play/rooms/${id}/accept`);
  assert.equal((await cai.call('POST', `/api/play/rooms/${id}/leave`)).state, 'left');
  assert.equal((await cai.call('GET', `/api/play/rooms/${id}`)).status, 404);
  assert.equal((await ana.call('POST', `/api/play/rooms/${id}/leave`)).status, 400, 'the host cancels instead');
  await ana.call('POST', '/api/users/ben/block');
  assert.equal((await ben.call('GET', `/api/play/rooms/${id}`)).status, 404, 'blocked by the host');
  await ana.call('DELETE', '/api/users/ben/block');
  assert.equal((await ben.call('GET', `/api/play/rooms/${id}`)).status, 200);
  await ana.call('DELETE', `/api/circles/${fam}/members/${ben.uid}`);
  assert.equal((await ben.call('GET', `/api/play/rooms/${id}`)).status, 404, 'removed from the Circle');
  assert.equal((await ana.call('POST', `/api/play/rooms/${id}/cancel`)).ok, true);
  assert.equal((await view(ana, id)).phase, 'cancelled');
  // account deletion: dee's invitations become "left"
  const fay = await w.person('fay');
  await fay.call('POST', '/api/users/ana/follow'); await ana.call('POST', '/api/users/fay/follow');
  await dee.call('POST', '/api/users/ana/follow'); await ana.call('POST', '/api/users/dee/follow');
  const r2 = await room(ana, { activity: 'relay', title: 'Friends relay', invited: [fay.uid, dee.uid] });
  await fay.call('POST', `/api/play/rooms/${r2}/accept`); await dee.call('POST', `/api/play/rooms/${r2}/accept`);
  await ana.call('POST', `/api/play/rooms/${r2}/start`);
  assert.equal((await up(ana, r2)).status, 201);
  assert.equal((await up(fay, r2)).status, 201);
  assert.ok((await view(ana, r2)).clips.some((c) => c.uid === fay.uid || c.author?.id === fay.uid));
  assert.equal((await fay.call('DELETE', '/api/me', { confirm: 'fay' })).ok, true);
  assert.equal((await view(ana, r2)).participants.find((x) => x.id === fay.uid)?.state ?? 'left', 'left');
  assert.equal((await view(ana, r2)).clips.length, 1, 'the deleted account\'s clip is gone');
  assert.equal((await ana.call('DELETE', `/api/play/rooms/${r2}`)).ok, true);
  assert.equal((await view(ana, r2)).status, 404);
});

test('the host edits a room: title, story, limits, deadline and people (open and while playing)', async () => {
  advance(6000);
  const club = (await ana.call('POST', '/api/circles', { name: 'Club', kind: 'friends' })).circle.id;
  advance(6000);
  const inv = (await ana.call('POST', `/api/circles/${club}/invites`, { maxUses: 10 })).invite;
  for (const p of [ben, cai, dee]) assert.equal((await p.call('POST', `/api/invites/${club}/${inv.id}/accept`)).joined, true);
  const id = await room(ana, { activity: 'story', title: 'Old title', storyPrompt: 'A cat', circleId: club, invited: [ben.uid, cai.uid] });
  // open: add Dee, remove Cai, change everything else
  let r = await ana.call('PATCH', `/api/play/rooms/${id}`, { title: 'New title', storyPrompt: 'A dog', invited: [ben.uid, dee.uid], maxPlayers: 5, clipSeconds: 10, turnHours: 12, deadlineDays: 7 });
  assert.equal(r.status, 200, r.error);
  assert.equal(r.added, 1);
  let v = await view(ana, id);
  assert.equal(v.title, 'New title'); assert.equal(v.storyPrompt, 'A dog'); assert.equal(v.maxPlayers, 5); assert.equal(v.clipSeconds, 10); assert.equal(v.turnHours, 12);
  assert.deepEqual(v.participants.map((p) => p.id).sort(), [ana.uid, ben.uid, dee.uid].sort());
  assert.ok((await dee.call('GET', '/api/notifications')).items.some((n) => n.type === 'room' && n.roomId === id), 'the new person is told in Notifications');
  assert.equal((await cai.call('GET', `/api/play/rooms/${id}`)).status, 404, 'removed: no more access');
  // only the host; nobody outside the Circle
  assert.equal((await ben.call('PATCH', `/api/play/rooms/${id}`, { title: 'Mine' })).status, 403);
  assert.equal((await ana.call('PATCH', `/api/play/rooms/${id}`, { invited: [ben.uid, dee.uid, eve.uid] })).status, 400);
  await denied(ana.db.doc(`rooms/${id}`).update({ [`members.${ben.uid}`]: 'accepted' }));
  // playing: new people join at the end; people already in the game can't be removed
  for (const p of [ben, dee]) await p.call('POST', `/api/play/rooms/${id}/accept`);
  assert.equal((await ana.call('POST', `/api/play/rooms/${id}/start`)).ok, true);
  assert.equal((await ana.call('PATCH', `/api/play/rooms/${id}`, { invited: [dee.uid] })).status, 400, 'Ben is in the game');
  r = await ana.call('PATCH', `/api/play/rooms/${id}`, { invited: [ben.uid, dee.uid, cai.uid], title: 'Still going' });
  assert.equal(r.status, 200, r.error);
  v = await view(ana, id);
  assert.deepEqual(v.order, [ana.uid, ben.uid, dee.uid, cai.uid], 'Cai plays last');
  assert.equal((await cai.call('POST', `/api/play/rooms/${id}/accept`)).state, 'accepted', 'can join a game in progress');
  // the order can't be reshuffled directly
  await denied(ana.db.doc(`rooms/${id}`).update({ order: [ana.uid, cai.uid, ben.uid, dee.uid] }));
});
