import { getStats, fmtUsers } from '../components/user-stats.js';
import { html, el } from '../ui.js';
import { CONFIG } from '../config.js';
import { copyrightLine } from '../build-version.js';

const AGENT = CONFIG.copyright || { agentName: 'Vemy Copyright Agent', email: (CONFIG.ownerEmails || [])[0] || '', address: '' };

// Footer pages. Product pages describe how Vemy actually works today.
// Legal pages are DRAFTS: the Vemy owner must replace them with reviewed, official text before launch.
const DRAFT = 'Draft - this page is a placeholder. The official text must be written and reviewed by the Vemy owner before launch.';

export const INFO_PAGES = {
  company: {
    title: 'Company',
    body: [
      'Vemy is an independent short-video app for watching, creating and sharing vertical videos.',
      'It is not affiliated with, endorsed by or connected to TikTok or ByteDance.',
    ],
  },
  program: {
    title: 'Program',
    body: [
      'Every account can upload videos, build a following and track results in Creator Studio (views, average watch time, completion rate, Hi5s, Says and Spreads).',
      'Use #hashtags on each upload so people can find your videos in Explore and search.',
    ],
  },
  help: {
    title: 'Help',
    body: [
      'Watching: scroll or use the arrow keys to move between videos. Space plays or pauses, M mutes, L gives a Hi5, C opens Say. Double-tap a video for a Hi5.',
      'Uploading: choose Upload, pick an MP4, WebM or MOV file up to 200 MB and 10 minutes, choose a cover frame, add a caption with #hashtags and @mentions, then pick who can watch.',
      'Your account: edit your name, bio and photo from your profile. Your Hi5s and Saved tabs are only visible to you.',
    ],
  },
  safety: {
    title: 'Safety',
    body: [
      'Each video can be visible to Everyone, Fans only, a Circle, or Only me. You can change this at any time in Creator Studio.',
      'You can turn Say off for any video, and you can delete anything said on your own videos.',
      'Login attempts are rate-limited and passwords are stored hashed, never in plain text.',
    ],
  },
  terms: {
    title: 'Terms of Service',
    draft: true,
    body: [
      'Your content: you keep ownership of what you post, and you confirm you have all the rights needed to post it, including any music, sound, film clips or pictures in it. You give Vemy permission to host your content and show it on Vemy to the audience you choose.',
      'You are responsible for any claim arising from content you post. Vemy may remove content or suspend accounts that break these terms, including after a copyright notice (see Copyright).',
      'Downloads are for personal use only. Do not re-upload other people\'s videos without their permission.',
    ],
  },
  privacy: {
    title: 'Privacy Policy',
    draft: true,
    body: [
      'Data the app currently stores: your account details (username, display name, bio, photo), the videos you upload, your Hi5s, saves, fans and Buddies, what you say and spread, notifications, and how long videos are watched (used for recommendations and Creator Studio).',
    ],
  },
  accessibility: {
    title: 'Accessibility',
    body: [
      'Vemy supports full keyboard navigation, visible focus outlines, screen-reader labels on buttons and controls, light and dark themes, and reduced motion when your device asks for it.',
    ],
  },
  'privacy-center': {
    title: 'Privacy Center',
    body: [
      'Control who sees each video (Everyone, Fans, a Circle, Only me) in Creator Studio or when you upload.',
      'Your Hi5s and Saved lists are private to you.',
      'You can edit your profile details at any time from your profile page.',
    ],
  },
  'creator-academy': {
    title: 'Creator Academy',
    body: [
      'Hook viewers in the first second - the For You feed rewards videos people watch to the end.',
      'Keep it vertical (9:16) and use a clear cover frame.',
      'Add 2-4 relevant hashtags so Explore and search can surface your video.',
      'Check Creator Studio for average watch time and completion rate, and post again in the style that works.',
    ],
  },
  'community-guidelines': {
    title: 'Community Guidelines',
    body: [
      'Be respectful: no harassment, hate or threats.',
      'Only post content you own or have permission to use.',
      'No nudity or sexual content, no graphic violence, no scams or dangerous challenges.',
      'Anything that sexualises or harms children is never allowed. The account is suspended at once and the evidence is kept and reported to the authorities (PDRM / MCMC).',
      'Keep personal information - yours and other people\'s - private.',
      'Before an upload, your phone checks the pictures for nudity. Posts with nudity or sexual content are not uploaded. The check runs on your device; the pictures are not sent anywhere for it.',
      'Report anything that breaks these rules. When several different people report a post for sexual content, violence or child safety, it is hidden at once until an admin looks at it.',
      'Posts that break these rules are removed and the account gets a strike. 3 strikes and the account is suspended.',
    ],
  },
  copyright: {
    title: 'Copyright',
    body: [
      'Vemy respects copyright. Videos on Vemy are uploaded by users, who are responsible for what they post.',
      'If you own a copyright (or act for the owner) and believe a video on Vemy uses your work without permission, send a copyright notice. Include the link to the video, the work you own, and your contact details.',
      'We remove or disable access to the video within 48 hours of a complete notice. The uploader is told and may send a counter notice if they believe the removal was a mistake. If the person who sent the notice does not start court action within 10 business days, the video may be restored.',
      'Accounts that infringe copyright repeatedly are suspended (three removals).',
      'Knowingly false notices are an offence under the Copyright Act 1987.',
    ],
    agent: true,
    actions: [['/copyright/notice', 'Send a copyright notice'], ['/copyright/counter', 'Send a counter notice']],
  },
  'law-enforcement': { title: 'Law Enforcement Guidelines', draft: true, body: [] },
};

export const TERMS_LINKS = [
  ['help', 'Help'], ['safety', 'Safety'], ['terms', 'Terms'], ['privacy', 'Privacy Policy'],
  ['accessibility', 'Accessibility'], ['privacy-center', 'Privacy Center'], ['creator-academy', 'Creator Academy'],
  ['community-guidelines', 'Community Guidelines'], ['copyright', 'Copyright'], ['law-enforcement', 'Law Enforcement Guidelines'],
];

function fillNumbers(root) {
  const box = root.querySelector('.vemy-numbers');
  if (!box) return;
  getStats().then((s) => {
    if (s?.users == null) return;
    const rows = [['Users', s.users], ['Active today', s.activeToday], ['Active this week', s.active7], ['Public videos', s.videos]].filter(([, n]) => n != null);
    box.querySelector('dl').replaceChildren(...rows.map(([k, n]) => { const d = document.createElement('div'); const dt = document.createElement('dt'); dt.textContent = k; const dd = document.createElement('dd'); dd.textContent = fmtUsers(n); d.append(dt, dd); return d; }));
    box.hidden = false;
  }).catch(() => {});
}

export function infoView({ params }) {
  const page = INFO_PAGES[params.slug];
  if (!page) {
    const err = new Error('The link may be broken or the page may have been removed.');
    err.status = 404;
    throw err;
  }
  const root = el(html`<div class="page info-page">
      <h1>${page.title}</h1>
      ${page.draft ? html`<p class="info-draft">${DRAFT}</p>` : ''}
      ${page.body.map((p) => html`<p>${p}</p>`)}
      ${page.agent ? html`<div class="cr-agent"><h2>Copyright agent</h2><p><strong>${AGENT.agentName}</strong><br>
        ${AGENT.address ? html`${AGENT.address}<br>` : ''}Email: <a href="mailto:${AGENT.email}">${AGENT.email}</a></p></div>` : ''}
      ${page.actions ? html`<div class="btn-row">${page.actions.map(([href, label], i) => html`<a class="btn ${i ? '' : 'btn-primary'}" href="${href}">${label}</a>`)}</div>` : ''}
      <div class="vemy-numbers" hidden><h2>Vemy in numbers</h2><dl></dl></div>
      <p class="info-copy copyright">${copyrightLine()}</p>
    </div>`);
  fillNumbers(root);
  return { el: root };
}
