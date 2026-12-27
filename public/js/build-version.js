// Shows the deployed version as plain text directly below the copyright line (and nowhere else).
// The number comes from /version.json, which tools/bump-version.mjs increments once per deploy.
let request = null;
// Owner and copyright line - the same on every app by this owner. The year follows the device clock.
export const OWNER = 'Veramuthutimrayan / KerjaSempoi';
export const copyrightLine = (year = new Date().getFullYear()) => `© ${year} ${OWNER} · Hak cipta terpelihara.`;
export function formatVersion(data) {
  if (!Number.isSafeInteger(data.major) || data.major < 1 || !Number.isSafeInteger(data.minor) || data.minor < 0) throw Error('Invalid version');
  return `ver ${data.major}.${data.minor}`;
}
export function showBuildVersion() { return request ??= renderVersion(); }
async function renderVersion() {
  const text = document.querySelector('.side-foot .version-footer');
  if (!text) return;
  document.querySelectorAll('.app-version-badge').forEach((e) => e.remove()); // older floating badge, if any
  try {
    const response = await fetch('/version.json', { cache: 'no-store' });
    if (!response.ok) throw Error('Version unavailable');
    const data = await response.json();
    text.textContent = formatVersion(data);
    text.title = `Vemy ${text.textContent}${data.builtAt ? ` · ${data.builtAt}` : ''}`;
  } catch { text.textContent = 'ver -'; }
}
