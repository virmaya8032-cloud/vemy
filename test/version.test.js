import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

test('deploy counter: existing ver 1.2 becomes 1.3 then 1.4; build is preserved and increases', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vemy-version-'));
  try {
    fs.mkdirSync(path.join(root, 'tools')); fs.mkdirSync(path.join(root, 'public'));
    const tool = path.join(root, 'tools/bump-version.mjs');
    const target = path.join(root, 'public/version.json');
    fs.copyFileSync(new URL('../tools/bump-version.mjs', import.meta.url), tool);
    fs.writeFileSync(target, JSON.stringify({ build: 27, major: 1, minor: 2 }));
    for (const [build, version] of [[28, '1.3'], [29, '1.4']]) {
      const r = spawnSync(process.execPath, [tool], { encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
      const data = JSON.parse(fs.readFileSync(target));
      assert.equal(data.build, build);
      assert.equal(data.version, version);
    }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('footer label format and invalid metadata', async () => {
  const { formatVersion } = await import('../public/js/build-version.js');
  assert.equal(formatVersion({ major: 1, minor: 4 }), 'ver 1.4');
  assert.equal(formatVersion({ major: 1, minor: 10 }), 'ver 1.10');
  for (const d of [{}, { major: 0, minor: 1 }, { major: 1, minor: -1 }, { major: 1, minor: '4' }]) assert.throws(() => formatVersion(d));
});

test('the version is bumped by the deploy hook only (firebase.json predeploy), not by the page', () => {
  const fb = JSON.parse(fs.readFileSync(new URL('../firebase.json', import.meta.url)));
  assert.ok(String(fb.hosting.predeploy).includes('bump-version.mjs'));
  const page = fs.readFileSync(new URL('../public/js/build-version.js', import.meta.url), 'utf8');
  assert.ok(!/writeFile|POST|put\(/.test(page));
});
