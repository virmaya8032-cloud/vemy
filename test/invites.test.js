// Invitations always reach Notifications: Circle invitations sent to friends (join with one tap).
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { world, advance, denied } from './harness.js';

const w = world();
let ana; let ben; let cai; let cid;
before(async () => {
  ana = await w.person('inv_ana'); ben = await w.person('inv_ben'); cai = await w.person('inv_cai');
  for (const [a, b] of [[ana, ben], [ben, ana]]) { advance(2000); const r = await a.call('POST', `/api/users/${b.username}/follow`); assert.ok(r.status < 300, r.error); }
  cid = (await ana.call('POST', '/api/circles', { name: 'Family', kind: 'family' })).circle.id;
});

test('invite a friend into a Circle: it shows in their Notifications and the link there lets them join', async () => {
  advance(6000);
  assert.equal((await ana.call('POST', `/api/circles/${cid}/invite-people`, { people: [cai.uid] })).status, 400, 'only friends');
  advance(6000);
  const r = await ana.call('POST', `/api/circles/${cid}/invite-people`, { people: [ben.uid] });
  assert.equal(r.status, 200, r.error); assert.equal(r.sent, 1);
  const n = (await ben.call('GET', '/api/notifications')).items.find((x) => x.type === 'cinvite');
  assert.ok(n, 'in Notifications');
  assert.match(n.joinPath, new RegExp(`^/join/${cid}/`));
  const [, , c, iid] = n.joinPath.split('/');
  assert.equal((await ben.call('POST', `/api/invites/${c}/${iid}/accept`)).joined, true);
  assert.ok((await ben.call('GET', '/api/circles')).items.some((x) => x.id === cid));
  // only managers; and nobody can invent an invitation notice
  assert.equal((await ben.call('POST', `/api/circles/${cid}/invite-people`, { people: [ana.uid] })).status, 403);
  await denied(cai.db.doc(`users/${ben.uid}/notifications/cinvite_${cid}_${cai.uid}`).set({ actorId: cai.uid, type: 'cinvite', circleId: cid, inviteId: iid, videoId: null, commentId: null, read: false, createdAt: cai.db.FV.serverTimestamp() }));
});
