import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const previous = process.argv[2];
if (!previous) {
  console.error('Usage: node tools/configure.mjs "PATH_TO_PREVIOUS_SPARK_FOLDER"');
  process.exit(1);
}
const source = path.resolve(previous, 'public/js/config.js');
const target = path.join(root, 'public/js/config.js');
if (source === target) {
  console.error('Choose the previous working project folder, not this new folder.');
  process.exit(1);
}
if (!fs.existsSync(source)) {
  console.error('Cannot find public/js/config.js in the previous folder.');
  process.exit(1);
}
const config = fs.readFileSync(source, 'utf8');
if (config.includes('REPLACE_WITH_CLOUD_NAME')) {
  console.error('The previous config still has a placeholder. Enter the working Cloudinary cloudName first.');
  process.exit(1);
}
fs.copyFileSync(source, target);
console.log('Copied your existing Cloudinary settings. Firebase stays on tiktik-14a52.');
console.log('Next: node tools/check-ready.mjs');
