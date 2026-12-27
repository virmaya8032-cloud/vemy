// "Send to Circle": members share Public videos into a Circle with a note; only members see them.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { world, advance, denied } from './harness.js';

const w = world();
let ana; let ben; let eve; let fam; let pub; let priv;
before(async () => {
  ana = await w.person('sh_ana'); ben = await w.person('sh_ben'); eve = await w.person('sh_eve');
  fam = (await ana.call('POST', '/api/circles', { name: 'Family', kind: 'family' })).circle.id;
  advance(6000);
  const inv = (await ana.call('POST', `/api/circles/${fam}/invites`, { maxUses: 5 })).invite;
  await ben.call('POST', `/api/invites/${fam}/${inv.id}/accept`);
  pub = (await w.post(eve, 'funny cat #lawak')).video;
  advance(31_000);
  priv = (await w.post(eve, 'only me', { privacy: 'private' })).video;
});

test('a member sends a Public video with a note; members see it, outsiders do not', async () => {
  const r = await ben.call('POST', `/api/circles/${fam}/shares`, { videoId: pub.id, note: 'Tengok ni, lawak!' });
  assert.equal(r.status, 201, r.error);
  const list = await ana.call('GET', `/api/circles/${fam}/shares`);
  assert.equal(list.items.length, 1);
  assert.deepEqual([list.items[0].note, list.items[0].by.username, list.items[0].video.id, list.items[0].canRemove], ['Tengok ni, lawak!', 'sh_ben', pub.id, true]);
  assert.equal((await eve.call('GET', `/api/circles/${fam}/shares`)).status, 404);
  await denied(eve.db.collection(`circles/${fam}/shares`).get());
  // sending the same video again is fine (no duplicate)
  advance(4000);
  assert.equal((await ben.call('POST', `/api/circles/${fam}/shares`, { videoId: pub.id })).already, true);
});

test('only Public videos, only members, and the rules check it too', async () => {
  advance(4000);
  assert.equal((await ben.call('POST', `/api/circles/${fam}/shares`, { videoId: priv.id })).status, 400);
  assert.equal((await eve.call('POST', `/api/circles/${fam}/shares`, { videoId: pub.id })).status, 404);
  const at = ben.db.FV.serverTimestamp();
  // straight to the database: a private video, someone else's name, or a non-member
  let b = ben.db.batch();
  b.set(ben.db.doc(`circles/${fam}/shares/${priv.id}_${ben.uid}`), { uid: ben.uid, videoId: priv.id, note: '', createdAt: at });
  b.set(ben.db.doc(`users/${ben.uid}/private/limits`), { lastShare: at }, { merge: true });
  await denied(b.commit());
  b = ben.db.batch();
  b.set(ben.db.doc(`circles/${fam}/shares/${pub.id}_${ana.uid}`), { uid: ana.uid, videoId: pub.id, note: '', createdAt: at });
  b.set(ben.db.doc(`users/${ben.uid}/private/limits`), { lastShare: at }, { merge: true });
  await denied(b.commit());
  b = eve.db.batch();
  b.set(eve.db.doc(`circles/${fam}/shares/${pub.id}_${eve.uid}`), { uid: eve.uid, videoId: pub.id, note: '', createdAt: at });
  b.set(eve.db.doc(`users/${eve.uid}/private/limits`), { lastShare: at }, { merge: true });
  await denied(b.commit());
});

test('the sender or the Circle owner can remove a share; other members cannot', async () => {
  advance(4000);
  await ana.call('POST', `/api/circles/${fam}/shares`, { videoId: pub.id, note: 'from ana' });
  const items = (await ben.call('GET', `/api/circles/${fam}/shares`)).items;
  const anas = items.find((x) => x.by.username === 'sh_ana');
  assert.equal(anas.canRemove, false);
  assert.equal((await ben.call('DELETE', `/api/circles/${fam}/shares/${anas.id}`)).status, 403);
  const bens = items.find((x) => x.by.username === 'sh_ben');
  assert.equal((await ana.call('DELETE', `/api/circles/${fam}/shares/${bens.id}`)).ok, true, 'owner removes');
  assert.equal((await ana.call('DELETE', `/api/circles/${fam}/shares/${anas.id}`)).ok, true, 'sender removes');
  assert.equal((await ana.call('GET', `/api/circles/${fam}/shares`)).items.length, 0);
});
