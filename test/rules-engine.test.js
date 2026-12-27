// Sanity checks of the rules interpreter itself, so a bug there can't make the security tests pass by accident.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RulesEngine } from '../tools/rules-engine.js';

const rules = (body) => new RulesEngine(`rules_version = '2'; service cloud.firestore { match /databases/{database}/documents { ${body} } }`);
const run = (e, ctx) => e.evaluate({ auth: { uid: 'u1', token: {} }, time: 1000, read: () => null, ...ctx }).allowed;

test('allow true / false / no rule', () => {
  const e = rules("match /a/{id} { allow read: if true; } match /b/{id} { allow read: if false; }");
  assert.equal(run(e, { method: 'get', path: ['a', 'x'], resource: null }), true);
  assert.equal(run(e, { method: 'get', path: ['b', 'x'], resource: null }), false);
  assert.equal(run(e, { method: 'get', path: ['c', 'x'], resource: null }), false);
  assert.equal(run(e, { method: 'create', path: ['a', 'x'], request: {} }), false, 'read does not grant write');
});
test('errors make a condition false; || and && are error-tolerant like Firestore', () => {
  const e = rules("match /a/{id} { allow get: if resource.data.missing == 1 || true; allow update: if resource.data.missing == 1 && false; allow delete: if resource.data.missing == 1; }");
  assert.equal(run(e, { method: 'get', path: ['a', 'x'], resource: {} }), true);
  assert.equal(run(e, { method: 'update', path: ['a', 'x'], resource: {}, request: {} }), false);
  assert.equal(run(e, { method: 'delete', path: ['a', 'x'], resource: {} }), false);
});
test('wildcards, functions, in, diff, timestamps, get/getAfter', () => {
  const e = rules(`
    function owner(d) { return d.uid == request.auth.uid; }
    match /posts/{pid} {
      allow update: if owner(resource.data) && request.resource.data.diff(resource.data).affectedKeys().hasOnly(['title', 'at'])
        && request.resource.data.at == request.time && 'x' in request.resource.data.tags
        && getAfter(/databases/$(database)/documents/counts/$(pid)).data.n == get(/databases/$(database)/documents/counts/$(pid)).data.n + 1;
    }
    match /{path=**}/likes/{l} { allow list: if resource.data.uid == request.auth.uid; }`);
  const pre = { 'counts/p1': { n: 1 } };
  const post = { 'counts/p1': { n: 2 } };
  const read = (s, after) => (after ? post : pre)[s.join('/')] ?? null;
  const ok = { method: 'update', path: ['posts', 'p1'], resource: { uid: 'u1', title: 'a', tags: ['x'] }, request: { uid: 'u1', title: 'b', tags: ['x'], at: { __ts: 1000 } }, read };
  assert.equal(run(e, ok), true);
  assert.equal(run(e, { ...ok, request: { ...ok.request, uid: 'u2' } }), false, 'changed another key');
  assert.equal(run(e, { ...ok, request: { ...ok.request, at: { __ts: 5 } } }), false, 'timestamp must be request.time');
  assert.equal(run(e, { ...ok, read: (s, after) => pre[s.join('/')] }), false, 'counter did not move');
  assert.equal(run(e, { method: 'list', path: ['a', 'b', 'likes', 'q'], resource: { uid: 'u1' }, groupOnly: true }), true);
  assert.equal(run(e, { method: 'list', path: ['a', 'b', 'likes', 'q'], resource: { uid: 'u9' }, groupOnly: true }), false);
});
test('get/exists limit', () => {
  const calls = Array.from({ length: 11 }, (_, i) => `exists(/databases/$(database)/documents/x/d${i})`).join(' || ');
  const e = rules(`match /a/{id} { allow get: if ${calls} || true; }`);
  assert.equal(run(e, { method: 'get', path: ['a', 'x'], resource: {} }), true, 'error then true still passes with ||');
  const e2 = rules(`match /a/{id} { allow get: if !(${calls}); }`);
  assert.equal(run(e2, { method: 'get', path: ['a', 'x'], resource: {} }), false, 'the 11th lookup fails');
});
