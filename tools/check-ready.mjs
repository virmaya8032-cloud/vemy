import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { CONFIG } from '../public/js/config.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const problems = [];
if (!CONFIG.cloudinary?.cloudName || CONFIG.cloudinary.cloudName === 'REPLACE_WITH_CLOUD_NAME') {
  problems.push('Fill cloudName in public/js/config.js, or copy settings with tools/configure.mjs.');
}
if (!CONFIG.cloudinary?.uploadPreset) problems.push('Set your existing unsigned uploadPreset in public/js/config.js.');
if (CONFIG.live) problems.push('Keep live: false for this release.');
const rc = JSON.parse(fs.readFileSync(path.join(root, '.firebaserc'), 'utf8'));
if (rc.projects.default !== 'tiktik-14a52') problems.push('Expected the existing Firebase project tiktik-14a52.');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'public/manifest.webmanifest'), 'utf8'));
if (manifest.name !== 'Tiotik' || manifest.id !== '/') problems.push('Check the Tiotik PWA name and existing app identity.');
const upload = fs.readFileSync(path.join(root, 'public/js/backend/cloudinary.js'), 'utf8');
if (/fd\.append\(['"]return_delete_token/.test(upload)) problems.push('Remove return_delete_token from the unsigned upload request.');
function checkJs(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) checkJs(file);
    else if (file.endsWith('.js') || file.endsWith('.mjs')) {
      const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
      if (result.status !== 0) problems.push(result.stderr || `Syntax check failed: ${file}`);
    }
  }
}
checkJs(path.join(root, 'public/js'));
checkJs(path.join(root, 'tools'));
if (problems.length) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log('Local checks passed. This does not test your live Firebase/Cloudinary account or quota.');
