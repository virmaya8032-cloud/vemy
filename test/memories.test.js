// Memories (Group Memories, Collaborative Memory Video, One Photo - Many Stories, Growing Memories,
// Moment Mosaic, Questions for your future self) and Interactive Story Points. Every call goes through
// the real firestore.rules: hidden answers, reveal timing, consent, membership and failure clean-up.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { world, advance, denied } from './harness.js';

const w = world();
let ana; let ben; let cai; let dee; let eve; let fam;
const bytes = (n, v = 3) => new Uint8Array(n).fill(v);
const tick = () => advance(3_100);

async function join(p, cid, inviteId) { const r = await p.call('POST', `/api/invites/${cid}/${inviteId}/accept`); assert.equal(r.joined, true, r.error); }
async function create(p, body) { advance(10_100); const r = await p.call('POST', '/api/memories', body); assert.equal(r.status, 201, r.error); return r.id; }
async function add(p, id, body) { tick(); return p.call('POST', `/api/memories/${id}/contribs`, body); }
const media = (p, id, cid) => p.call('GET', `/api/memories/${id}/contribs/${cid}/media`);

before(async () => {
  ana = await w.person('ana'); ben = await w.person('ben'); cai = await w.person('cai'); dee = await w.person('dee'); eve = await w.person('eve');
  fam = (await ana.call('POST', '/api/circles', { name: 'Family', kind: 'family' })).circle.id;
  advance(6000);
  const inv = (await ana.call('POST', `/api/circles/${fam}/invites`, { maxUses: 10 })).invite;
  for (const p of [ben, cai, eve]) await join(p, fam, inv.id);
});

let g;
test('Group Memories: answers are hidden from everyone (organiser too) until the reveal - data and media', async () => {
  g = await create(ana, { type: 'group', circleId: fam, title: 'Our funniest school memory', invited: [ben.uid, cai.uid], deadlineHours: 48 });
  assert.ok((await ben.call('GET', '/api/notifications')).items.some((n) => n.type === 'memory'), 'invited people are notified');
  assert.equal((await ben.call('GET', `/api/memories?circle=${fam}`)).items[0].title, 'Our funniest school memory');
  // not invited / not in the Circle: nothing
  assert.equal((await eve.call('GET', `/api/memories/${g}`)).status, 404);
  assert.equal((await dee.call('GET', `/api/memories/${g}`)).status, 404);
  assert.ok(!(await eve.call('GET', `/api/memories?circle=${fam}`)).items.some((p) => p.id === g));
  const r = await add(ben, g, { bytes: bytes(1_500_000, 9), mime: 'video/webm', duration: 20, caption: 'Sports day' });
  assert.equal(r.status, 201, r.error);
  assert.equal((await media(ben, g, ben.uid)).bytes.length, 1_500_000, 'the author sees their own answer');
  for (const p of [ana, cai]) {
    assert.equal((await media(p, g, ben.uid)).status, 404);
    await denied(p.db.doc(`projects/${g}/contribs/${ben.uid}`).get());
    await denied(p.db.doc(`projects/${g}/contribs/${ben.uid}/chunks/0`).get());
    await denied(p.db.collection(`projects/${g}/contribs`).get());
    const view = await p.call('GET', `/api/memories/${g}`);
    assert.equal(view.project.revealed, false);
    assert.ok(!view.contribs.some((x) => x.id === ben.uid));
  }
  // the organiser sees who answered, not what
  assert.equal((await ana.call('GET', `/api/memories/${g}`)).participants.find((x) => x.id === ben.uid).state, 'submitted');
});

test('Group Memories: replace and withdraw before the reveal; no faking states; early reveal only when everyone answered or declined', async () => {
  const again = await add(ben, g, { bytes: bytes(900_100, 5), mime: 'video/webm', duration: 15 });
  assert.equal(again.status, 201, again.error);
  assert.equal((await media(ben, g, ben.uid)).bytes.length, 900_100, 'replaced, still one answer');
  assert.equal((await ben.call('DELETE', `/api/memories/${g}/contribs/${ben.uid}`)).ok, true);
  assert.equal((await ana.call('GET', `/api/memories/${g}`)).participants.find((x) => x.id === ben.uid).state, 'pending');
  // forging states / reveal directly in Firestore
  await denied(ben.db.doc(`projects/${g}`).update({ [`status.${ben.uid}`]: 'submitted' }));
  await denied(ben.db.doc(`projects/${g}`).update({ [`status.${cai.uid}`]: 'declined' }));
  await denied(ben.db.doc(`projects/${g}`).update({ revealed: true }));
  await denied(ana.db.doc(`projects/${g}`).update({ revealed: true }));
  assert.equal((await ana.call('POST', `/api/memories/${g}/reveal`)).status, 403);
  // answers over 60 s are refused
  assert.equal((await add(ben, g, { bytes: bytes(1000), mime: 'video/webm', duration: 75 })).status, 400);
  // ben answers again, cai declines, ana answers -> early reveal allowed
  assert.equal((await add(ben, g, { bytes: bytes(1_200_000, 1), mime: 'video/webm', duration: 30 })).status, 201);
  assert.equal((await cai.call('POST', `/api/memories/${g}/decline`)).state, 'declined');
  assert.equal((await add(ana, g, { bytes: bytes(800_000, 2), mime: 'video/webm', duration: 10 })).status, 201);
  assert.equal((await ana.call('GET', `/api/memories/${g}`)).canReveal, true);
  assert.equal((await ana.call('POST', `/api/memories/${g}/reveal`)).ok, true);
  const view = await cai.call('GET', `/api/memories/${g}`);
  assert.equal(view.project.revealed, true);
  assert.deepEqual(view.contribs.map((x) => x.author.username).sort(), ['ana', 'ben']);
  assert.equal((await media(cai, g, ben.uid)).bytes.length, 1_200_000);
  // after the reveal: no withdrawing, no late answers
  assert.equal((await ben.call('DELETE', `/api/memories/${g}/contribs/${ben.uid}`)).status, 403);
  assert.equal((await add(cai, g, { bytes: bytes(1000), mime: 'video/webm', duration: 5 })).status, 403);
});

test('Group Memories: sharing outside the Circle needs every contributor\'s approval', async () => {
  assert.equal((await ana.call('POST', `/api/memories/${g}/share`)).status, 403);
  assert.equal((await ana.call('POST', `/api/memories/${g}/consent`)).state, 'approved');
  assert.equal((await ana.call('POST', `/api/memories/${g}/share`)).status, 403, 'ben has not approved yet');
  // a public post made "from" the memory is refused before consent; posting in the same Circle is fine
  advance(31_000);
  const early = await ana.call('POST', '/api/videos', { upload: { public_id: `vemy/videos/${ana.uid}/memorycut01`, format: 'mp4', duration: 30 }, caption: 'cut', projectId: g });
  assert.equal(early.status, 403);
  const inCircle = await w.post(ana, 'family cut', { privacy: 'circle', circleId: fam, projectId: g });
  assert.equal(inCircle.status, 201, inCircle.error);
  assert.equal((await ben.call('POST', `/api/memories/${g}/consent`)).state, 'approved');
  assert.equal((await ana.call('POST', `/api/memories/${g}/share`)).ok, true);
  advance(31_000);
  const pub = await ana.call('POST', '/api/videos', { upload: { public_id: `vemy/videos/${ana.uid}/memorycut02`, format: 'mp4', duration: 30 }, caption: 'cut', projectId: g });
  assert.equal(pub.status, 201, pub.error);
});

test('Group Memories: answers open automatically at the deadline, without waiting for missing people', async () => {
  const g2 = await create(ana, { type: 'group', circleId: fam, title: 'What everyone remembers about Raya', invited: [ben.uid, cai.uid], deadlineHours: 2 });
  assert.equal((await add(ben, g2, { bytes: bytes(400_000), mime: 'video/webm', duration: 8 })).status, 201);
  assert.equal((await media(cai, g2, ben.uid)).status, 404);
  advance(2 * 3600_000 + 1000);
  assert.equal((await cai.call('GET', `/api/memories/${g2}`)).project.revealed, true);
  assert.equal((await media(cai, g2, ben.uid)).status, 200);
  assert.equal((await add(cai, g2, { bytes: bytes(1000), mime: 'video/webm', duration: 5 })).status, 403, 'late answers refused');
});

test('removed Circle members and blocked people lose access to memories', async () => {
  const g3 = await create(ana, { type: 'group', circleId: fam, title: 'Removal test', invited: [eve.uid, ben.uid], deadlineHours: 5 });
  assert.equal((await eve.call('GET', `/api/memories/${g3}`)).project.title, 'Removal test');
  assert.equal((await ana.call('DELETE', `/api/circles/${fam}/members/${eve.uid}`)).ok, true);
  assert.equal((await eve.call('GET', `/api/memories/${g3}`)).status, 404);
  assert.equal((await add(eve, g3, { bytes: bytes(1000), mime: 'video/webm', duration: 5 })).status, 404);
  await ana.call('POST', '/api/users/ben/block');
  assert.equal((await ben.call('GET', `/api/memories/${g3}`)).status, 404, 'blocked by the organiser');
  await ana.call('DELETE', '/api/users/ben/block');
  assert.equal((await ben.call('GET', `/api/memories/${g3}`)).status, 200);
});

test('Collaborative Memory Video: contributions, reorder, withdraw, finalise once, consent', async () => {
  const c = await create(ana, { type: 'collab', circleId: fam, title: 'Wedding day' });
  const b1 = await add(ben, c, { bytes: bytes(300_000), mime: 'image/jpeg', caption: 'Rings' });
  const b2 = await add(ben, c, { bytes: bytes(1_000_000), mime: 'video/webm', caption: 'Dance', duration: 12 });
  const c1 = await add(cai, c, { bytes: bytes(200_000), mime: 'image/png', caption: 'Cake' });
  for (const x of [b1, b2, c1]) assert.equal(x.status, 201, x.error);
  // retrying an upload that already finished does not create a duplicate
  const retry = await add(ben, c, { bytes: bytes(300_000), mime: 'image/jpeg', caption: 'Rings', id: b1.id });
  assert.equal(retry.duplicate, true);
  let view = await ana.call('GET', `/api/memories/${c}`);
  assert.equal(view.contribs.length, 3);
  assert.equal((await ana.call('PATCH', `/api/memories/${c}`, { order: [c1.id, b2.id, b1.id] })).ok, true);
  assert.deepEqual((await ben.call('GET', `/api/memories/${c}`)).project.order, [c1.id, b2.id, b1.id]);
  assert.equal((await ben.call('PATCH', `/api/memories/${c}`, { order: [] })).status, 403, 'only the organiser reorders');
  assert.equal((await ben.call('DELETE', `/api/memories/${c}/contribs/${b1.id}`)).ok, true, 'withdraw before finalising');
  assert.equal((await cai.call('DELETE', `/api/memories/${c}/contribs/${b2.id}`)).status, 403, "can't remove someone else's");
  assert.equal((await dee.call('GET', `/api/memories/${c}`)).status, 404);
  assert.equal((await ana.call('POST', `/api/memories/${c}/finalize`)).ok, true);
  assert.equal((await ana.call('POST', `/api/memories/${c}/finalize`)).already, true);
  await denied(ana.db.doc(`projects/${c}`).update({ finalized: false }), 'cannot be re-opened');
  assert.equal((await add(cai, c, { bytes: bytes(1000), mime: 'image/jpeg' })).status, 403, 'closed after finalising');
  assert.equal((await ben.call('DELETE', `/api/memories/${c}/contribs/${b2.id}`)).status, 403);
  // sharing outside needs ben and cai
  assert.equal((await ana.call('POST', `/api/memories/${c}/share`)).status, 403);
  await ben.call('POST', `/api/memories/${c}/consent`);
  assert.equal((await ana.call('POST', `/api/memories/${c}/share`)).status, 403);
  await cai.call('POST', `/api/memories/${c}/consent`);
  assert.equal((await ana.call('POST', `/api/memories/${c}/share`)).ok, true);
  view = await ana.call('GET', `/api/memories/${c}`);
  assert.equal(view.project.shared, true);
});

test('One Photo, Many Stories: manual markers, voice or video per marker, removal, outsiders blocked', async () => {
  const ph = await create(ana, { type: 'photo', circleId: fam, title: 'Kampung 1998' });
  assert.equal((await add(ana, ph, { bytes: bytes(500_000), mime: 'image/jpeg', kind: 'base' })).status, 201);
  assert.equal((await ana.call('PATCH', `/api/memories/${ph}`, { markers: { m1: { x: 20, y: 40, label: 'Tok Wan' }, m2: { x: 70, y: 35, label: 'Ben' } } })).ok, true);
  assert.equal((await add(ben, ph, { bytes: bytes(200_000), mime: 'audio/webm', marker: 'zz' })).status, 400);
  const v = await add(ben, ph, { bytes: bytes(200_000), mime: 'audio/webm', marker: 'm1', caption: 'Her kitchen' });
  assert.equal(v.status, 201, v.error);
  const c = await add(cai, ph, { bytes: bytes(600_000), mime: 'video/webm', marker: 'm1', duration: 9 });
  assert.equal(c.status, 201);
  const view = await cai.call('GET', `/api/memories/${ph}`);
  assert.equal(view.contribs.filter((x) => x.marker === 'm1').length, 2);
  assert.equal(view.project.markers.m1.label, 'Tok Wan');
  assert.equal((await media(cai, ph, 'base')).status, 200);
  assert.equal((await media(dee, ph, 'base')).status, 404);
  await denied(ben.db.doc(`projects/${ph}`).update({ markers: {} }));
  assert.equal((await ana.call('DELETE', `/api/memories/${ph}/contribs/${c.id}`)).ok, true, 'owner removes a story');
  assert.equal((await ben.call('DELETE', `/api/memories/${ph}/contribs/${v.id}`)).ok, true, 'author removes own story');
});

test('Growing Memories: dated chapters, manual order, audience can never be widened', async () => {
  const gr = await create(ana, { type: 'growing', circleId: fam, title: 'Our mango tree' });
  const ch1 = await add(ana, gr, { bytes: bytes(100_000), mime: 'image/jpeg', caption: 'Planted', date: Date.UTC(2024, 0, 1) });
  const ch2 = await add(ana, gr, { bytes: bytes(100_000), mime: 'image/jpeg', caption: 'First fruit', date: Date.UTC(2026, 5, 1) });
  const ch3 = await add(ben, gr, { bytes: bytes(300_000), mime: 'video/webm', caption: 'Harvest', date: Date.UTC(2026, 6, 1), duration: 10 });
  for (const x of [ch1, ch2, ch3]) assert.equal(x.status, 201, x.error);
  const view = await cai.call('GET', `/api/memories/${gr}`);
  assert.equal(view.contribs.length, 3);
  assert.ok(view.contribs.every((x) => x.date));
  assert.equal((await dee.call('GET', `/api/memories/${gr}`)).status, 404);
  for (const patch of [{ circleId: 'other' }, { everyone: false }, { invited: [dee.uid] }, { type: 'future' }]) await denied(ana.db.doc(`projects/${gr}`).update(patch));
});

test('Questions for your future self: owner-only, then/now answers, reminders can change, deletion', async () => {
  advance(10_100);
  const bad = await ana.call('POST', '/api/memories', { type: 'future', title: 'Where will you live?', revisitAt: Date.now() - 1000 });
  assert.equal(bad.status, 400);
  const f = await create(ana, { type: 'future', title: 'What makes you happy?', revisitAt: Date.now() + 30 * 86400_000 });
  const a1 = await add(ana, f, { bytes: bytes(500_000), mime: 'video/webm', duration: 20 });
  assert.equal(a1.status, 201);
  assert.equal((await ben.call('GET', `/api/memories/${f}`)).status, 404);
  await denied(ben.db.doc(`projects/${f}/contribs/${a1.id}`).get());
  assert.equal((await add(ben, f, { bytes: bytes(1000), mime: 'video/webm' })).status, 404);
  assert.equal((await ana.call('PATCH', `/api/memories/${f}`, { revisitAt: Date.now() + 60 * 86400_000 })).ok, true);
  advance(61 * 86400_000);
  const a2 = await add(ana, f, { bytes: bytes(400_000), mime: 'video/webm', duration: 15 });
  assert.equal(a2.status, 201);
  assert.equal((await ana.call('GET', `/api/memories/${f}`)).contribs.length, 2, 'then and now');
  assert.equal((await ana.call('DELETE', `/api/memories/${f}`)).ok, true);
  assert.equal((await ana.call('GET', `/api/memories/${f}`)).status, 404);
  await denied(ana.db.doc(`projects/${f}/contribs/${a1.id}`).get().then((s) => { if (s.exists) throw Object.assign(new Error('left behind'), { code: 'x' }); throw Object.assign(new Error('gone'), { code: 'permission-denied' }); }));
});

test('Moment Mosaic: one response each, visible to the Circle, closed after the deadline', async () => {
  const m = await create(ana, { type: 'mosaic', circleId: fam, title: 'Show us the sky where you are today', deadlineHours: 24 });
  assert.equal((await add(ben, m, { bytes: bytes(200_000), mime: 'image/jpeg' })).status, 201);
  assert.equal((await add(cai, m, { bytes: bytes(500_000), mime: 'video/webm', duration: 8 })).status, 201);
  const view = await ben.call('GET', `/api/memories/${m}`);
  assert.equal(view.contribs.length, 2, 'visible at once');
  assert.ok(!('score' in view.contribs[0]) && !('rank' in view.contribs[0]), 'no rankings');
  advance(25 * 3600_000);
  assert.equal((await add(ana, m, { bytes: bytes(1000), mime: 'image/jpeg' })).status, 403);
});

test('upload failures and cancellation leave nothing behind; retry works', async () => {
  const c = await create(ana, { type: 'collab', circleId: fam, title: 'Failure test' });
  const ctrl = new AbortController();
  ctrl.abort();
  const r = await add(ben, c, { bytes: bytes(2_000_000), mime: 'video/webm', signal: ctrl.signal, id: 'retryabc12345' });
  assert.equal(r.status, 499);
  assert.equal(w.raw.docs.get(`projects/${c}/contribs/retryabc12345`), undefined, 'no half-made contribution');
  const ok = await add(ben, c, { bytes: bytes(2_000_000), mime: 'video/webm', id: 'retryabc12345' });
  assert.equal(ok.status, 201);
  assert.equal(ok.id, 'retryabc12345');
  const big = await add(ben, c, { bytes: bytes(9 * 1024 * 1024), mime: 'video/webm' });
  assert.equal(big.status, 413);
});

test('Interactive Story Points: owner-only, same audience as the video, missing attachments handled', async () => {
  const pub = (await w.post(ana, 'Our trip')).video.id;
  tick();
  assert.equal((await ana.call('POST', `/api/videos/${pub}/points`, { kind: 'caption', t: 2, x: 30, y: 40, caption: 'This is where we stopped' })).status, 201);
  tick();
  assert.equal((await ana.call('POST', `/api/videos/${pub}/points`, { kind: 'photo', t: 4, bytes: bytes(300_000), mime: 'image/jpeg', caption: 'The view' })).status, 201);
  const priv = await w.post(ben, 'family only', { privacy: 'circle', circleId: fam });
  tick();
  assert.equal((await ana.call('POST', `/api/videos/${pub}/points`, { kind: 'video', t: 5, relatedVideoId: priv.video.id })).status, 201);
  assert.equal((await ben.call('POST', `/api/videos/${pub}/points`, { kind: 'caption', t: 1, caption: 'mine' })).status, 403, 'only the creator');
  const anon = w.anon();
  const seen = await anon.call('GET', `/api/videos/${pub}/points`);
  assert.equal(seen.items.length, 3);
  assert.equal(seen.items.find((x) => x.kind === 'video').related.available, false, 'a private related video stays private');
  assert.equal((await cai.call('GET', `/api/videos/${pub}/points`)).items.find((x) => x.kind === 'video').related.available, true);
  const photo = seen.items.find((x) => x.kind === 'photo');
  assert.equal((await anon.call('GET', `/api/videos/${pub}/points/${photo.id}/media`)).bytes.length, 300_000);
  // points on a Circle video: invisible to outsiders, including their files
  tick();
  assert.equal((await ben.call('POST', `/api/videos/${priv.video.id}/points`, { kind: 'voice', t: 1, bytes: bytes(50_000), mime: 'audio/webm' })).status, 201);
  assert.equal((await dee.call('GET', `/api/videos/${priv.video.id}/points`)).status, 404);
  await denied(dee.db.collection(`videos/${priv.video.id}/points`).get());
  // a deleted related video shows as unavailable
  await ben.call('DELETE', `/api/videos/${priv.video.id}`);
  assert.equal((await cai.call('GET', `/api/videos/${pub}/points`)).items.find((x) => x.kind === 'video').related.available, false);
});
