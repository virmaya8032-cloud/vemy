// 100 masks for selfie videos, drawn by Vemy (no well-known characters). Each is a small SVG on a 100x100
// board and a "kind" that says where it sits on the face:
//   full  - covers the face (centre of the board = centre of the face); mouthY = where its mouth opens
//   animal- ears, nose, whiskers and fur around your own face (same centre as full)
//   top   - sits on the head (bottom middle of the board = top of the forehead)
//   eyes  - glasses (centre = between the eyes)
//   lip   - above the mouth (moustache)
//   face  - paint / effects on the face (centre = face centre, a little see-through)
//   around- floats around the head (bigger)

const O = '#F07E26'; const O2 = '#FFB86A'; const C = '#FFC48A'; const N = '#0F2060'; const B = '#5B87BC'; const L = '#9DB5FF';
const R = '#E8453C'; const P = '#FF8FB1'; const G = '#5DBB63'; const Y = '#FFD23F'; const W = '#FFF6E8'; const K = '#2B2B33';
const BR = '#8B5A3C'; const GR = '#9AA3B5'; const PU = '#9B6BD6'; const GO = '#F2B632';

const svg = (body) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">${body}</svg>`;
const eyes = (c = N, r = 5, y = 46, dx = 14) => `<circle cx="${50 - dx}" cy="${y}" r="${r}" fill="${c}"/><circle cx="${50 + dx}" cy="${y}" r="${r}" fill="${c}"/>`;
const shine = (y = 44, dx = 14) => `<circle cx="${52 - dx}" cy="${y}" r="1.6" fill="${W}"/><circle cx="${52 + dx}" cy="${y}" r="1.6" fill="${W}"/>`;
const smile = (c = N, y = 70, w = 10) => `<path d="M${50 - w} ${y} Q50 ${y + 8} ${50 + w} ${y}" stroke="${c}" stroke-width="3" fill="none" stroke-linecap="round"/>`;
const star = (cx, cy, r, c) => { let d = ''; for (let i = 0; i < 10; i++) { const a = -Math.PI / 2 + (i * Math.PI) / 5; const rr = i % 2 ? r * 0.45 : r; d += `${i ? 'L' : 'M'}${(cx + rr * Math.cos(a)).toFixed(1)} ${(cy + rr * Math.sin(a)).toFixed(1)}`; } return `<path d="${d}Z" fill="${c}"/>`; };
const heart = (cx, cy, s, c) => `<path d="M${cx} ${cy + s * 0.9} C${cx - s * 1.4} ${cy - s * 0.1} ${cx - s * 0.7} ${cy - s} ${cx} ${cy - s * 0.35} C${cx + s * 0.7} ${cy - s} ${cx + s * 1.4} ${cy - s * 0.1} ${cx} ${cy + s * 0.9}Z" fill="${c}"/>`;
const whiskers = (c = N) => `<path d="M14 62 L32 64 M14 70 L32 68 M86 62 L68 64 M86 70 L68 68" stroke="${c}" stroke-width="2.2" stroke-linecap="round"/>`;

// ---------------------------------------------------------------- animals (20)
// Premium style: your own face stays visible; only ears, nose, whiskers and soft fur are added, with natural
// colours, soft shading and a little shine. The board's centre (50, 54) sits between the eyes and the mouth;
// the nose tip is near (50, 57), the forehead top near y 20.
const lin = (id, a, b, x2 = 0, y2 = 1) => `<linearGradient id="${id}" x1="0" y1="0" x2="${x2}" y2="${y2}"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient>`;
const rad = (id, a, b, cx = 0.35, cy = 0.3) => `<radialGradient id="${id}" cx="${cx}" cy="${cy}" r="0.75"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></radialGradient>`;
const soft = '<filter id="sf" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="1.4"/></filter><filter id="sh" x="-30%" y="-30%" width="160%" height="160%"><feDropShadow dx="0" dy="1.2" stdDeviation="1.2" flood-color="#000" flood-opacity=".35"/></filter>';
const mirror = (s) => `${s}<g transform="translate(100 0) scale(-1 1)">${s}</g>`;
/** Fine whiskers, light or dark. */
const fineWhiskers = (c = 'rgba(255,255,255,.9)', y = 60) => mirror(`<path d="M40 ${y - 1} Q30 ${y - 3.5} 18 ${y - 5} M40 ${y + 1.5} Q30 ${y + 1} 17 ${y + 2} M40 ${y + 4} Q31 ${y + 5.5} 19 ${y + 9}" stroke="${c}" stroke-width=".8" fill="none" stroke-linecap="round"/>`);
/** A glossy nose. */
const nose = (a, b, w = 7, h = 5, y = 56) => `<defs>${rad('ns', a, b, 0.4, 0.25)}</defs><path d="M${50 - w} ${y - h * 0.4} Q50 ${y - h * 1.1} ${50 + w} ${y - h * 0.4} Q${50 + w * 0.6} ${y + h} 50 ${y + h} Q${50 - w * 0.6} ${y + h} ${50 - w} ${y - h * 0.4}Z" fill="url(#ns)" filter="url(#sh)"/><ellipse cx="${50 - w * 0.3}" cy="${y - h * 0.35}" rx="${w * 0.32}" ry="${h * 0.22}" fill="#fff" opacity=".55"/>`;
/** Soft blush on the cheeks. */
const blush = (c, o = 0.35) => `<defs>${rad('bl', c, 'rgba(0,0,0,0)', 0.5, 0.5)}</defs><ellipse cx="26" cy="64" rx="11" ry="7" fill="url(#bl)" opacity="${o}"/><ellipse cx="74" cy="64" rx="11" ry="7" fill="url(#bl)" opacity="${o}"/>`;
/** Fur texture: short strokes along a path. */
const fur = (pts, c, len = 3) => pts.map(([x, y, a]) => `<path d="M${x} ${y} l${(Math.cos(a) * len).toFixed(2)} ${(Math.sin(a) * len).toFixed(2)}" stroke="${c}" stroke-width=".6" stroke-linecap="round" opacity=".7"/>`).join('');
const earPoint = (outer, inner, tuft = '#fff') => mirror(`<path d="M17 30 Q16 12 22 2 Q34 10 40 22 Q30 22 17 30Z" fill="url(#${outer})" filter="url(#sh)"/><path d="M21 25 Q21 13 24 7 Q31 13 35 21 Q28 21 21 25Z" fill="url(#${inner})"/>${fur([[23, 22, -1.2], [25, 20, -1.4], [27, 21, -1.6], [24, 18, -1.3]], tuft, 3.5)}`);
const earRound = (outer, inner, cx = 22, cy = 14, r = 10) => mirror(`<circle cx="${cx}" cy="${cy}" r="${r}" fill="url(#${outer})" filter="url(#sh)"/><circle cx="${cx + 1}" cy="${cy + 1}" r="${r * 0.55}" fill="url(#${inner})"/>`);
const big = (body) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-10 -20 120 120">${body}</svg>`;
const ANIMALS = [
  ['cat', 'Kitty', big(`<defs>${soft}${lin('eo', '#E9A15C', '#B9672D')}${lin('ei', '#F6C9B8', '#E59A91')}</defs>${earPoint('eo', 'ei')}${nose('#F4A3A8', '#C9666F', 5, 4)}<path d="M50 61 Q50 64 46 65.5 M50 61 Q50 64 54 65.5" stroke="#8A4A3A" stroke-width=".8" fill="none" stroke-linecap="round"/>${fineWhiskers()}${blush('#F29C9C')}`)],
  ['tiger', 'Tiger', big(`<defs>${soft}${lin('eo', '#F0A043', '#C4651E')}${lin('ei', '#FBEFE0', '#E8D3B8')}</defs>${earRound('eo', 'ei', 21, 15, 10)}${mirror('<path d="M21 6 Q17 9 14 15" stroke="#1C1A1A" stroke-width="2" fill="none" stroke-linecap="round"/>')}${mirror('<path d="M8 40 Q16 41 22 44 M6 50 Q14 50 20 52 M30 16 Q33 22 34 28" stroke="#1C1A1A" stroke-width="1.8" fill="none" stroke-linecap="round" opacity=".75"/>')}<path d="M46 18 Q50 26 54 18 M48 24 Q50 30 52 24" stroke="#1C1A1A" stroke-width="1.6" fill="none" opacity=".7" stroke-linecap="round"/>${nose('#5A3A35', '#2A1A18', 6, 4.5)}${fineWhiskers()}`)],
  ['panda', 'Panda', big(`<defs>${soft}${rad('eo', '#4A4A50', '#141418')}${rad('ei', '#2B2B30', '#0E0E12')}${rad('pt', 'rgba(20,20,26,.55)', 'rgba(20,20,26,0)', 0.5, 0.5)}</defs>${earRound('eo', 'ei', 20, 14, 11)}<ellipse cx="36" cy="42" rx="11" ry="9" fill="url(#pt)" transform="rotate(-20 36 42)"/><ellipse cx="64" cy="42" rx="11" ry="9" fill="url(#pt)" transform="rotate(20 64 42)"/>${nose('#4A4A52', '#0E0E12', 6, 4.2)}${blush('#F2A0A8', 0.3)}`)],
  ['owl', 'Owl', big(`<defs>${soft}${lin('ob', '#A47148', '#5E3B22')}${lin('bk', '#F4C35A', '#B9822A')}</defs>${mirror(`<path d="M14 26 Q12 12 18 2 Q24 12 34 18 Q24 20 14 26Z" fill="url(#ob)" filter="url(#sh)"/>${fur([[16, 18, -1.9], [18, 14, -1.8], [20, 10, -1.7], [22, 16, -1.5]], '#E8D2B0', 4)}<path d="M20 34 Q34 26 46 34" stroke="url(#ob)" stroke-width="4" fill="none" stroke-linecap="round"/>`)}<path d="M46 50 Q50 46 54 50 L50 62Z" fill="url(#bk)" filter="url(#sh)"/><path d="M48 50 Q50 48.5 52 50" stroke="#fff" stroke-width=".8" opacity=".6" fill="none"/>${mirror(fur([[12, 50, 2.6], [12, 56, 2.9], [13, 62, 3.1], [15, 68, 3.3]], '#C9A27A', 5))}`)],
  ['rabbit', 'Bunny', big(`<defs>${soft}${lin('eo', '#FBF4EC', '#E2D6CA')}${lin('ei', '#F7C6CC', '#E08E9B')}</defs>${mirror('<path d="M30 30 Q16 4 24 -16 Q34 -14 38 6 Q40 20 38 28Z" fill="url(#eo)" filter="url(#sh)" transform="translate(0 14)"/><path d="M31 38 Q22 18 27 2 Q33 6 35 20 Q36 30 35 38Z" fill="url(#ei)"/>')}${nose('#F7A9B4', '#D06B7E', 4.5, 3.5)}<path d="M50 60 L50 63 Q47 65.5 44.5 64.5 M50 63 Q53 65.5 55.5 64.5" stroke="#9C5A62" stroke-width=".8" fill="none" stroke-linecap="round"/>${fineWhiskers('rgba(255,255,255,.85)')}${blush('#F6A5B2', 0.4)}`)],
  ['dog', 'Puppy', big(`<defs>${soft}${lin('eo', '#9A6A43', '#5C3B22', 0.2, 1)}</defs>${mirror('<path d="M24 18 Q8 18 4 36 Q2 54 10 62 Q16 60 20 48 Q26 34 30 24Z" fill="url(#eo)" filter="url(#sh)"/><path d="M8 40 Q10 52 14 56" stroke="#3E2716" stroke-width=".7" fill="none" opacity=".6"/>')}${nose('#4A3530', '#141010', 7, 5)}<path d="M50 62 Q50 65 46 66 M50 62 Q50 65 54 66" stroke="#3E2716" stroke-width=".9" fill="none" stroke-linecap="round"/>`)],
  ['fox', 'Fox', big(`<defs>${soft}${lin('eo', '#E07A35', '#A3471C')}${lin('ei', '#FFF6EC', '#EAD9C6')}</defs>${mirror(`<path d="M16 32 Q12 10 18 -2 Q32 8 40 22 Q28 22 16 32Z" fill="url(#eo)" filter="url(#sh)"/><path d="M19 27 Q17 12 21 4 Q30 11 35 21 Q27 21 19 27Z" fill="url(#ei)"/><path d="M18 -2 Q16 4 17 10" stroke="#2A1A12" stroke-width="2.4" fill="none" stroke-linecap="round"/>${fur([[6, 58, 2.7], [5, 64, 2.9], [7, 70, 3.1]], '#FFF6EC', 6)}`)}${nose('#3A2A28', '#0E0A0A', 5, 4)}${fineWhiskers('rgba(255,255,255,.85)')}`)],
  ['bear', 'Bear', big(`<defs>${soft}${rad('eo', '#9C6B46', '#4E321D')}${rad('ei', '#D9B08A', '#A97C58')}</defs>${earRound('eo', 'ei', 20, 15, 10)}${nose('#4A332C', '#120C0A', 8, 5.5)}<path d="M50 63 L50 65.5" stroke="#3A2416" stroke-width="1" stroke-linecap="round"/>${blush('#E9A08A', 0.25)}`)],
  ['lion', 'Lion', big(`<defs>${soft}${rad('mn', '#E8B25A', '#8E5A22', 0.5, 0.55)}<mask id="hole"><rect width="100" height="100" fill="#fff"/><ellipse cx="50" cy="56" rx="27" ry="33" fill="#000"/></mask></defs><g mask="url(#hole)" filter="url(#sh)"><circle cx="50" cy="54" r="47" fill="url(#mn)"/>${[...Array(36)].map((_, i) => { const a = (i / 36) * Math.PI * 2; const r1 = 30; const r2 = 46 + (i % 3) * 2; return `<path d="M${(50 + r1 * Math.cos(a)).toFixed(1)} ${(54 + r1 * Math.sin(a)).toFixed(1)} Q${(50 + (r2 - 6) * Math.cos(a + 0.12)).toFixed(1)} ${(54 + (r2 - 6) * Math.sin(a + 0.12)).toFixed(1)} ${(50 + r2 * Math.cos(a + 0.05)).toFixed(1)} ${(54 + r2 * Math.sin(a + 0.05)).toFixed(1)}" stroke="${i % 2 ? '#6E4218' : '#F3C673'}" stroke-width="1.1" fill="none" opacity=".75"/>`; }).join('')}</g>${nose('#6A4232', '#2A160E', 6.5, 4.5)}${fineWhiskers('rgba(255,240,220,.85)')}`)],
  ['monkey', 'Monkey', big(`<defs>${soft}${rad('eo', '#8E6142', '#4B2F1B')}${rad('ei', '#E9C2A0', '#BE8E6A')}</defs>${earRound('eo', 'ei', 9, 46, 9)}<path d="M38 16 Q50 8 62 16 Q56 20 50 18 Q44 20 38 16Z" fill="#6B4528" opacity=".85" filter="url(#sf)"/>${nose('#8A5A44', '#3E241A', 4, 2.5, 57)}`)],
  ['cow', 'Cow', big(`<defs>${soft}${lin('hn', '#FFF4E2', '#CDB89A')}${lin('eo', '#F7F0E6', '#D8CABA')}${lin('ei', '#F6C3BE', '#D9908A')}</defs>${mirror('<path d="M28 18 Q20 12 18 2 Q24 6 32 14Z" fill="url(#hn)" filter="url(#sh)"/><path d="M22 24 Q8 18 2 24 Q8 32 22 30Z" fill="url(#eo)" filter="url(#sh)"/><path d="M19 25.5 Q10 22.5 6 25 Q10 29 19 28.5Z" fill="url(#ei)"/>')}<path d="M30 22 Q36 16 44 20 Q42 28 34 28 Q28 27 30 22Z" fill="#2A2522" opacity=".85"/>${nose('#F3B6B2', '#C9787A', 9, 5)}<ellipse cx="46" cy="57" rx="1.4" ry="2" fill="#7A3A3E"/><ellipse cx="54" cy="57" rx="1.4" ry="2" fill="#7A3A3E"/>`)],
  ['pig', 'Piggy', big(`<defs>${soft}${lin('eo', '#F7B9C4', '#E0879A')}${rad('sn', '#FBC4CD', '#E48C9E', 0.4, 0.3)}</defs>${mirror('<path d="M18 26 Q12 10 20 4 Q30 10 34 20Z" fill="url(#eo)" filter="url(#sh)"/><path d="M20 22 Q17 12 21 8" stroke="#C7647A" stroke-width=".8" fill="none" opacity=".6"/>')}<ellipse cx="50" cy="57" rx="9" ry="6.5" fill="url(#sn)" filter="url(#sh)"/><ellipse cx="46.5" cy="57.5" rx="1.6" ry="2.6" fill="#8E3C52"/><ellipse cx="53.5" cy="57.5" rx="1.6" ry="2.6" fill="#8E3C52"/><ellipse cx="47" cy="54" rx="3" ry="1.2" fill="#fff" opacity=".5"/>${blush('#F08FA6', 0.35)}`)],
  ['frog', 'Frog', big(`<defs>${soft}${rad('fe', '#9BE07A', '#3E8E3A')}${rad('ir', '#F2D35A', '#B98A1E', 0.5, 0.5)}</defs>${mirror('<circle cx="33" cy="20" r="11" fill="url(#fe)" filter="url(#sh)"/><circle cx="33" cy="21" r="6.5" fill="url(#ir)"/><ellipse cx="33" cy="21" rx="4.5" ry="1.6" fill="#141414"/><circle cx="31" cy="18" r="1.6" fill="#fff" opacity=".85"/>')}${blush('#F2A0A0', 0.3)}`)],
  ['mouse', 'Mouse', big(`<defs>${soft}${rad('eo', '#B8BDC8', '#7D8494')}${rad('ei', '#F7C8CE', '#E09AA6')}</defs>${earRound('eo', 'ei', 18, 14, 14)}${nose('#F4A9B5', '#CF6C82', 4, 3.2)}${fineWhiskers('rgba(60,60,70,.8)')}`)],
  ['koala', 'Koala', big(`<defs>${soft}${rad('eo', '#B4B8C2', '#6E7482')}${rad('ei', '#F4F2EE', '#D6D2CC')}</defs>${mirror(`<circle cx="12" cy="30" r="13" fill="url(#eo)" filter="url(#sh)"/><circle cx="13" cy="31" r="8" fill="url(#ei)"/>${fur([[4, 26, 3.4], [5, 32, 3.1], [7, 38, 2.8], [3, 21, 3.7]], '#fff', 4)}`)}${nose('#3C3C46', '#0E0E14', 6, 7, 55)}`)],
  ['leopard', 'Leopard', big(`<defs>${soft}${lin('eo', '#E7B05E', '#A8722C')}${lin('ei', '#F9EBD3', '#E6CFAA')}</defs>${earRound('eo', 'ei', 22, 15, 9)}${[[24, 30], [32, 24], [68, 24], [76, 30], [14, 46], [86, 46], [18, 56], [82, 56], [44, 20], [56, 20]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="2.4" fill="none" stroke="#2A1D14" stroke-width="1.3" opacity=".75"/><circle cx="${x}" cy="${y}" r="1" fill="#8A5A2A" opacity=".7"/>`).join('')}${nose('#C98A78', '#7A4A3E', 5, 4)}${fineWhiskers()}`)],
  ['deer', 'Deer', big(`<defs>${soft}${lin('an', '#C49A6C', '#7C5634')}${lin('eo', '#C18A5A', '#8A5A32')}${lin('ei', '#F2D9BE', '#D9B48E')}</defs>${mirror('<path d="M36 18 Q32 8 34 -2 M34 6 Q28 4 26 -2 M33 0 Q38 -4 40 -2" stroke="url(#an)" stroke-width="3" fill="none" stroke-linecap="round" filter="url(#sh)"/><path d="M26 24 Q10 18 4 22 Q10 30 24 30Z" fill="url(#eo)" filter="url(#sh)"/><path d="M23 25.5 Q12 21.5 8 23 Q12 28 23 28Z" fill="url(#ei)"/>')}${[[24, 52], [28, 47], [21, 57], [76, 52], [72, 47], [79, 57], [30, 54], [70, 54]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="1.1" fill="#FFF3E2" opacity=".85"/>`).join('')}${nose('#3A2A26', '#0E0A0A', 4.5, 3.5)}`)],
  ['wolf', 'Wolf', big(`<defs>${soft}${lin('eo', '#8C929E', '#4C515C')}${lin('ei', '#E8E6E2', '#C2BEB8')}</defs>${mirror(`<path d="M16 30 Q12 10 20 -2 Q32 10 38 22 Q28 22 16 30Z" fill="url(#eo)" filter="url(#sh)"/><path d="M19 25 Q17 12 22 6 Q29 13 33 21 Q26 21 19 25Z" fill="url(#ei)"/>${fur([[6, 56, 2.6], [5, 62, 2.9], [7, 68, 3.1], [9, 74, 3.3]], '#E8E6E2', 6)}`)}${nose('#3A3A40', '#0A0A0E', 6, 4.5)}`)],
  ['elephant', 'Elephant', big(`<defs>${soft}${lin('eo', '#A9AFBC', '#6C7280', 1, 1)}${lin('ei', '#E8B9C0', '#C98E99')}${lin('tr', '#A6ACB8', '#7A808E')}</defs>${mirror('<path d="M14 26 Q-4 30 -2 52 Q2 70 14 66 Q16 52 22 40Z" fill="url(#eo)" filter="url(#sh)"/><path d="M12 32 Q2 36 2 50 Q5 60 11 59 Q12 50 17 42Z" fill="url(#ei)" opacity=".8"/><path d="M38 62 Q36 70 30 72" stroke="#F8F2E6" stroke-width="2.6" fill="none" stroke-linecap="round"/>')}<path d="M46 50 Q46 66 50 76 Q54 82 58 78 Q53 70 54 50Z" fill="url(#tr)" filter="url(#sh)"/>${[60, 64, 68, 72].map((y) => `<path d="M${47.5 + (y - 60) * 0.15} ${y} Q50 ${y + 1} ${53 + (y - 60) * 0.1} ${y}" stroke="#5A606C" stroke-width=".6" fill="none"/>`).join('')}`)],
  ['lamb', 'Lamb', big(`<defs>${soft}${rad('wl', '#FFFDF8', '#E6DDCF', 0.4, 0.3)}${lin('eo', '#F1E6D6', '#C9B79E')}</defs>${[[30, 18], [38, 13], [46, 11], [54, 11], [62, 13], [70, 18], [34, 22], [44, 18], [56, 18], [66, 22], [50, 20]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="6.5" fill="url(#wl)" filter="url(#sh)"/>`).join('')}${mirror('<path d="M24 30 Q8 30 4 36 Q12 42 24 36Z" fill="url(#eo)" filter="url(#sh)"/>')}${nose('#F0A9A8', '#C77A7C', 4.5, 3.4)}${blush('#F3B0B0', 0.3)}`)],
];

// ---------------------------------------------------------------- culture (15)
const CULTURE = [
  ['wayang', 'Wayang Kulit', 'full', svg(`<path d="M30 96 Q16 70 24 50 Q20 30 36 20 Q42 4 56 4 Q60 16 68 20 Q78 30 74 42 L90 48 L76 54 Q80 64 72 70 L78 80 L64 80 Q60 92 52 96Z" fill="${BR}"/><path d="M56 4 Q60 16 68 20 M36 20 Q48 26 60 20 M38 36 Q50 32 62 38 M24 62 Q36 58 46 64" stroke="${GO}" stroke-width="3" fill="none"/>${[30, 40, 50, 60].map((x) => `<circle cx="${x}" cy="86" r="2.5" fill="${GO}"/>`).join('')}<ellipse cx="60" cy="46" rx="7" ry="3.5" fill="${GO}"/><path d="M46 70 Q54 74 62 70" stroke="${GO}" stroke-width="3" fill="none"/>`)],
  ['wau', 'Wau Bulan', 'top', svg(`<path d="M50 30 Q70 40 96 40 Q80 54 72 62 Q86 70 84 82 Q66 78 56 86 L50 100 L44 86 Q34 78 16 82 Q14 70 28 62 Q20 54 4 40 Q30 40 50 30Z" fill="${O}"/><path d="M50 40 Q64 48 82 48 Q70 56 64 64 Q72 70 74 76 Q62 74 54 80 L50 90 L46 80 Q38 74 26 76 Q28 70 36 64 Q30 56 18 48 Q36 48 50 40Z" fill="${Y}"/><circle cx="50" cy="62" r="7" fill="${B}"/><path d="M50 32 L50 98 M20 62 L80 62" stroke="${N}" stroke-width="1.5"/>`)],
  ['tanjak', 'Tanjak', 'top', svg(`<path d="M8 96 Q50 106 92 96 L86 74 Q72 66 66 38 Q60 26 52 34 Q46 46 28 54 Q16 62 14 76Z" fill="${N}"/><path d="M12 88 Q50 98 88 88" stroke="${GO}" stroke-width="6" fill="none"/><path d="M52 34 Q58 48 54 66 M28 56 L40 72 M66 44 L64 70" stroke="${GO}" stroke-width="2.5" fill="none"/><circle cx="50" cy="90" r="5" fill="${R}"/>`)],
  ['songkok', 'Songkok', 'top', svg(`<path d="M16 96 L20 56 Q50 46 80 56 L84 96 Q50 102 16 96Z" fill="${K}"/><path d="M20 56 Q50 46 80 56 Q50 64 20 56Z" fill="#45454F"/><path d="M18 90 Q50 96 82 90" stroke="#45454F" stroke-width="3" fill="none"/>`)],
  ['makyong', 'Mak Yong Crown', 'top', svg(`<path d="M10 98 L14 60 L26 74 L32 40 L44 64 L50 26 L56 64 L68 40 L74 74 L86 60 L90 98Z" fill="${GO}"/><path d="M10 98 Q50 90 90 98" stroke="${R}" stroke-width="6" fill="none"/>${[[50, 26], [32, 40], [68, 40], [14, 60], [86, 60]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="4" fill="${R}"/>`).join('')}<circle cx="50" cy="80" r="6" fill="${G}"/>`)],
  ['liondance', 'Lion Dance', 'full', svg(`<path d="M8 50 Q8 8 50 8 Q92 8 92 50 Q92 84 50 96 Q8 84 8 50Z" fill="${R}"/><path d="M8 50 Q4 30 16 20 M92 50 Q96 30 84 20" stroke="${W}" stroke-width="7" stroke-linecap="round"/><circle cx="50" cy="16" r="7" fill="${GO}"/><path d="M22 36 Q36 26 46 38 M78 36 Q64 26 54 38" stroke="${GO}" stroke-width="5" fill="none" stroke-linecap="round"/>${eyes(K, 7, 46, 16)}<circle cx="34" cy="46" r="3" fill="${W}"/><circle cx="66" cy="46" r="3" fill="${W}"/><ellipse cx="50" cy="60" rx="10" ry="6" fill="${GO}"/><path d="M24 72 Q50 92 76 72 Z" fill="${W}"/><path d="M30 74 Q50 86 70 74" stroke="${R}" stroke-width="3" fill="none"/>`)],
  ['bungaraya', 'Bunga Raya Crown', 'top', svg(`${[14, 32, 50, 68, 86].map((x, i) => `<g transform="translate(${x} ${i % 2 ? 76 : 70})">${[0, 72, 144, 216, 288].map((a) => `<ellipse cx="0" cy="-8" rx="7" ry="9" fill="${R}" transform="rotate(${a})"/>`).join('')}<circle r="3" fill="${Y}"/></g>`).join('')}<path d="M4 92 Q50 84 96 92" stroke="${G}" stroke-width="4" fill="none"/>`)],
  ['batik', 'Batik Headband', 'top', svg(`<path d="M4 72 Q50 58 96 72 L96 92 Q50 80 4 92Z" fill="${B}"/>${[14, 30, 46, 62, 78].map((x) => `<circle cx="${x + 4}" cy="${80 - (x > 40 && x < 60 ? 4 : 2)}" r="5" fill="none" stroke="${Y}" stroke-width="2"/><circle cx="${x + 4}" cy="${80 - (x > 40 && x < 60 ? 4 : 2)}" r="1.6" fill="${R}"/>`).join('')}<path d="M92 76 L100 100 L88 96Z" fill="${B}"/>`)],
  ['peacock', 'Peacock Crown', 'top', svg(`${[-50, -25, 0, 25, 50].map((a) => `<g transform="rotate(${a} 50 96)"><path d="M50 96 L50 30" stroke="${G}" stroke-width="2"/><ellipse cx="50" cy="26" rx="9" ry="13" fill="${G}"/><ellipse cx="50" cy="26" rx="5" ry="8" fill="${B}"/><circle cx="50" cy="26" r="3" fill="${N}"/></g>`).join('')}<path d="M20 98 Q50 86 80 98" stroke="${GO}" stroke-width="6" fill="none"/>`)],
  ['gasing', 'Gasing Top', 'top', svg(`<path d="M50 40 L84 74 Q50 100 16 74Z" fill="${R}"/><path d="M50 40 L84 74 Q50 82 16 74Z" fill="${O}"/><path d="M26 66 Q50 76 74 66" stroke="${Y}" stroke-width="3" fill="none"/><rect x="47" y="22" width="6" height="20" fill="${BR}"/><circle cx="50" cy="20" r="4" fill="${Y}"/>`)],
  ['tudungsaji', 'Tudung Saji', 'top', svg(`<path d="M8 96 Q10 42 50 36 Q90 42 92 96Z" fill="${O2}"/>${[20, 35, 50, 65, 80].map((x) => `<path d="M${x} 96 Q${(x + 50) / 2} 50 50 38" stroke="${R}" stroke-width="2.5" fill="none"/>`).join('')}<path d="M10 82 Q50 72 90 82" stroke="${G}" stroke-width="3" fill="none"/><circle cx="50" cy="34" r="5" fill="${BR}"/>`)],
  ['labusayong', 'Labu Sayong', 'top', svg(`<ellipse cx="50" cy="78" rx="28" ry="22" fill="${K}"/><path d="M42 58 Q42 34 46 26 L54 26 Q58 34 58 58Z" fill="${K}"/><rect x="44" y="20" width="12" height="8" rx="2" fill="${K}"/><path d="M30 76 Q50 86 70 76 M36 66 Q50 72 64 66" stroke="${GO}" stroke-width="2.5" fill="none"/><circle cx="50" cy="82" r="3" fill="${GO}"/>`)],
  ['rebana', 'Rebana Ubi', 'top', svg(`<ellipse cx="50" cy="72" rx="40" ry="16" fill="${BR}"/><ellipse cx="50" cy="66" rx="40" ry="16" fill="${C}"/><path d="M14 72 L18 86 M86 72 L82 86 M30 80 L32 92 M70 80 L68 92 M50 82 L50 96" stroke="${R}" stroke-width="3"/>${[20, 35, 50, 65, 80].map((x) => `<circle cx="${x}" cy="${66 + (x === 50 ? 0 : 2)}" r="2" fill="${BR}"/>`).join('')}`)],
  ['orchid', 'Orchid Crown', 'top', svg(`${[18, 50, 82].map((x) => `<g transform="translate(${x} 70)"><ellipse cx="-9" cy="-4" rx="9" ry="6" fill="${PU}"/><ellipse cx="9" cy="-4" rx="9" ry="6" fill="${PU}"/><ellipse cx="0" cy="-12" rx="6" ry="9" fill="${PU}"/><ellipse cx="0" cy="6" rx="6" ry="8" fill="${P}"/><circle r="3" fill="${Y}"/></g>`).join('')}<path d="M2 92 Q50 82 98 92" stroke="${G}" stroke-width="4" fill="none"/>`)],
  ['hornbill', 'Kenyalang', 'top', svg(`<path d="M50 96 L36 40 Q34 22 50 18 Q66 22 64 40Z" fill="${K}"/><path d="M50 18 Q78 4 96 22 Q80 30 62 34Z" fill="${Y}"/><path d="M60 22 Q78 10 92 20" stroke="${R}" stroke-width="5" fill="none"/><circle cx="52" cy="28" r="3" fill="${W}"/>${[-30, -15, 15, 30].map((a) => `<path d="M50 96 L50 40" stroke="${W}" stroke-width="5" transform="rotate(${a} 50 96)"/>`).join('')}<path d="M22 96 Q50 86 78 96" stroke="${R}" stroke-width="5" fill="none"/>`)],
];

// ---------------------------------------------------------------- fantasy (20)
const FANTASY = [
  ['robot', 'Robot', 'full', svg(`<path d="M50 2 L50 14" stroke="${C}" stroke-width="4"/><circle cx="50" cy="5" r="5" fill="${R}"/><rect x="14" y="14" width="72" height="76" rx="14" fill="${B}"/><rect x="22" y="30" width="56" height="26" rx="10" fill="${N}"/><circle cx="37" cy="43" r="7" fill="${O}"/><circle cx="63" cy="43" r="7" fill="${O}"/><rect x="32" y="66" width="36" height="12" rx="4" fill="${N}"/><path d="M38 66 L38 78 M46 66 L46 78 M54 66 L54 78 M62 66 L62 78" stroke="${B}" stroke-width="2"/><rect x="4" y="40" width="10" height="22" rx="4" fill="${C}"/><rect x="86" y="40" width="10" height="22" rx="4" fill="${C}"/>`), 72],
  ['alien', 'Alien', 'full', svg(`<path d="M28 18 Q20 4 14 8 M72 18 Q80 4 86 8" stroke="${G}" stroke-width="4" fill="none"/><circle cx="14" cy="8" r="5" fill="${Y}"/><circle cx="86" cy="8" r="5" fill="${Y}"/><path d="M50 14 Q90 14 88 48 Q84 82 50 96 Q16 82 12 48 Q10 14 50 14Z" fill="#8BE08F"/><ellipse cx="34" cy="48" rx="14" ry="8" fill="${K}" transform="rotate(30 34 48)"/><ellipse cx="66" cy="48" rx="14" ry="8" fill="${K}" transform="rotate(-30 66 48)"/><path d="M44 78 Q50 82 56 78" stroke="${K}" stroke-width="3" fill="none"/>`), 78],
  ['monster', 'Cute Monster', 'full', svg(`<path d="M20 30 L14 6 L32 20 M80 30 L86 6 L68 20" fill="${C}" stroke="${C}" stroke-width="3"/><rect x="10" y="18" width="80" height="76" rx="30" fill="${PU}"/><circle cx="50" cy="44" r="16" fill="${W}"/><circle cx="50" cy="46" r="8" fill="${K}"/><path d="M24 66 Q50 86 76 66Z" fill="${K}"/><path d="M32 68 L36 76 L40 70 L45 78 L50 71 L55 78 L60 70 L64 76 L68 68" fill="${W}"/>`), 74],
  ['ghost', 'Cute Ghost', 'full', svg(`<path d="M16 50 Q16 8 50 8 Q84 8 84 50 L84 94 L73 84 L62 94 L50 84 L38 94 L27 84 L16 94Z" fill="${W}"/>${eyes(K, 6, 44, 13)}<ellipse cx="50" cy="66" rx="7" ry="9" fill="${K}"/><circle cx="26" cy="56" r="5" fill="${P}" opacity=".7"/><circle cx="74" cy="56" r="5" fill="${P}" opacity=".7"/>`), 66],
  ['dragon', 'Dragon', 'full', svg(`<path d="M24 22 L12 2 L36 16 M76 22 L88 2 L64 16" fill="${G}" stroke="${G}" stroke-width="3"/><path d="M14 40 Q14 14 50 14 Q86 14 86 40 L94 54 L82 58 Q82 88 50 94 Q18 88 18 58 L6 54Z" fill="${G}"/><path d="M26 36 L44 44 L26 48Z M74 36 L56 44 L74 48Z" fill="${Y}"/><circle cx="35" cy="44" r="3" fill="${K}"/><circle cx="65" cy="44" r="3" fill="${K}"/><ellipse cx="50" cy="72" rx="20" ry="14" fill="#A8E6A0"/><circle cx="42" cy="70" r="3" fill="${K}"/><circle cx="58" cy="70" r="3" fill="${K}"/><path d="M50 4 L50 16 M40 8 L44 16 M60 8 L56 16" stroke="${O}" stroke-width="4" stroke-linecap="round"/>`), 80],
  ['unicorn', 'Unicorn', 'top', svg(`<path d="M50 6 L58 70 L42 70Z" fill="${Y}"/><path d="M44 58 L56 52 M45 46 L55 40 M46 34 L54 28" stroke="${O}" stroke-width="2.5"/><path d="M14 88 Q8 66 22 60 Q30 74 26 92Z M86 88 Q92 66 78 60 Q70 74 74 92Z" fill="${W}" stroke="${P}" stroke-width="2"/>${[[28, 76, P], [40, 72, L], [60, 72, Y], [72, 76, PU]].map(([x, y, c]) => `<circle cx="${x}" cy="${y}" r="7" fill="${c}"/>`).join('')}<path d="M10 96 Q50 82 90 96" stroke="${P}" stroke-width="5" fill="none"/>`)],
  ['vampire', 'Cute Vampire', 'full', svg(`<path d="M10 94 L10 30 Q10 6 50 6 Q90 6 90 30 L90 94 Q70 70 50 76 Q30 70 10 94Z" fill="${K}"/><path d="M26 40 Q26 24 50 24 Q74 24 74 40 L74 70 Q50 84 26 70Z" fill="${W}"/>${eyes(R, 5, 46, 12)}<path d="M38 66 Q50 72 62 66" stroke="${R}" stroke-width="3" fill="none"/><path d="M42 67 L44 74 L46 68 M54 68 L56 74 L58 67" fill="${W}" stroke="${GR}" stroke-width="1"/>`), 68],
  ['wizard', 'Wizard Hat', 'top', svg(`<path d="M50 2 Q60 30 80 80 L20 80 Q40 30 50 2Z" fill="${PU}"/><ellipse cx="50" cy="84" rx="46" ry="10" fill="${PU}"/><path d="M24 74 Q50 82 76 74" stroke="${Y}" stroke-width="6" fill="none"/>${star(48, 36, 7, Y)}${star(60, 58, 5, Y)}${star(38, 60, 4, Y)}`)],
  ['fairy', 'Fairy', 'around', svg(`<path d="M8 40 Q2 12 24 18 Q36 24 34 44 Q20 56 8 40Z M92 40 Q98 12 76 18 Q64 24 66 44 Q80 56 92 40Z" fill="${L}" opacity=".85"/><path d="M14 64 Q6 82 22 84 Q34 80 32 62Z M86 64 Q94 82 78 84 Q66 80 68 62Z" fill="${P}" opacity=".85"/>${star(50, 10, 7, Y)}${star(20, 96 - 6, 3, Y)}${star(84, 92, 3, Y)}<path d="M36 18 Q50 26 64 18" stroke="${Y}" stroke-width="2.5" fill="none"/>`)],
  ['pirate', 'Pirate', 'top', svg(`<path d="M6 88 Q8 50 50 46 Q92 50 94 88 Q50 76 6 88Z" fill="${K}"/><path d="M6 88 Q50 76 94 88" stroke="${GO}" stroke-width="4" fill="none"/><circle cx="50" cy="64" r="8" fill="${W}"/><circle cx="47" cy="63" r="2" fill="${K}"/><circle cx="53" cy="63" r="2" fill="${K}"/><path d="M42 74 L58 70 M42 70 L58 74" stroke="${W}" stroke-width="3"/>`)],
  ['astronaut', 'Astronaut', 'full', svg(`<circle cx="50" cy="50" r="46" fill="${W}" stroke="${GR}" stroke-width="4"/><rect x="18" y="26" width="64" height="50" rx="24" fill="${L}" opacity=".45"/><path d="M26 34 Q34 28 42 32" stroke="${W}" stroke-width="4" fill="none" stroke-linecap="round"/><rect x="40" y="84" width="20" height="8" rx="3" fill="${R}"/><circle cx="12" cy="50" r="6" fill="${GR}"/><circle cx="88" cy="50" r="6" fill="${GR}"/>`), 0],
  ['knight', 'Knight', 'full', svg(`<path d="M14 92 L14 40 Q14 8 50 8 Q86 8 86 40 L86 92Z" fill="${GR}"/><path d="M50 2 Q60 4 58 14 L50 18 Z" fill="${R}"/><rect x="22" y="40" width="56" height="8" rx="3" fill="${K}"/><path d="M50 48 L50 86" stroke="${K}" stroke-width="3"/>${[56, 64, 72].map((y) => `<path d="M30 ${y} L44 ${y} M56 ${y} L70 ${y}" stroke="${K}" stroke-width="2.5"/>`).join('')}`), 0],
  ['ninja', 'Ninja', 'face', svg(`<path d="M8 30 Q50 18 92 30 L92 92 Q50 100 8 92Z" fill="${K}"/><path d="M12 36 Q50 26 88 36 L88 54 Q50 46 12 54Z" fill="${C}"/>${eyes(K, 5, 44, 15)}<path d="M88 34 L100 26 L98 40Z" fill="${R}"/><rect x="8" y="26" width="84" height="6" fill="${R}"/>`)],
  ['hero', 'Hero Mask', 'eyes', svg(`<path d="M4 44 Q12 30 30 32 Q44 34 50 44 Q56 34 70 32 Q88 30 96 44 Q92 64 74 66 Q58 66 50 56 Q42 66 26 66 Q8 64 4 44Z" fill="${R}"/><ellipse cx="30" cy="48" rx="10" ry="7" fill="${K}" opacity=".85"/><ellipse cx="70" cy="48" rx="10" ry="7" fill="${K}" opacity=".85"/>`)],
  ['clown', 'Clown', 'face', svg(`<circle cx="50" cy="62" r="9" fill="${R}"/><circle cx="47" cy="59" r="2.5" fill="${W}"/>${star(30, 40, 9, B)}${star(70, 40, 9, B)}<path d="M30 76 Q50 92 70 76" stroke="${R}" stroke-width="6" fill="none" stroke-linecap="round"/><path d="M6 30 Q0 10 18 12 Q14 24 22 30Z M94 30 Q100 10 82 12 Q86 24 78 30Z" fill="${O}"/>`)],
  ['pumpkin', 'Pumpkin', 'full', svg(`<path d="M46 6 Q48 0 56 2 L54 12" stroke="${G}" stroke-width="5" fill="none"/><ellipse cx="50" cy="54" rx="44" ry="40" fill="${O}"/><path d="M50 14 Q34 54 50 94 M50 14 Q66 54 50 94 M30 18 Q14 54 30 92 M70 18 Q86 54 70 92" stroke="#D96A1C" stroke-width="3" fill="none"/><path d="M28 48 L38 36 L46 48Z M54 48 L62 36 L72 48Z" fill="${K}"/><path d="M26 66 L34 74 L42 66 L50 74 L58 66 L66 74 L74 66 Q50 92 26 66Z" fill="${K}"/>`), 72],
  ['mermaid', 'Mermaid Crown', 'top', svg(`${[[16, 82], [32, 74], [50, 68], [68, 74], [84, 82]].map(([x, y], i) => `<g transform="translate(${x} ${y})"><path d="M-9 6 Q-10 -10 0 -12 Q10 -10 9 6Z" fill="${i % 2 ? P : L}"/>${[-6, -2, 2, 6].map((d) => `<path d="M0 6 L${d} -10" stroke="${W}" stroke-width="1.2"/>`).join('')}</g>`).join('')}<path d="M4 96 Q50 82 96 96" stroke="${B}" stroke-width="5" fill="none"/>${[[24, 92], [76, 92], [50, 84]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="3" fill="${W}"/>`).join('')}`)],
  ['devil', 'Little Horns', 'top', svg(`<path d="M18 92 Q8 60 22 44 Q26 66 36 84Z M82 92 Q92 60 78 44 Q74 66 64 84Z" fill="${R}"/><path d="M10 96 Q50 84 90 96" stroke="${K}" stroke-width="5" fill="none"/>`)],
  ['angel', 'Halo', 'top', svg(`<ellipse cx="50" cy="40" rx="30" ry="9" fill="none" stroke="${Y}" stroke-width="7"/><ellipse cx="50" cy="40" rx="30" ry="9" fill="none" stroke="${W}" stroke-width="2" opacity=".7"/>${star(18, 26, 4, Y)}${star(84, 22, 4, Y)}`)],
  ['viking', 'Viking', 'top', svg(`<path d="M14 96 Q14 52 50 50 Q86 52 86 96Z" fill="${GR}"/><path d="M14 80 Q50 70 86 80" stroke="${BR}" stroke-width="7" fill="none"/><path d="M18 66 Q2 50 8 24 Q20 40 30 58Z M82 66 Q98 50 92 24 Q80 40 70 58Z" fill="${W}"/><path d="M50 50 L50 96" stroke="${BR}" stroke-width="5"/>`)],
];

// ---------------------------------------------------------------- wear (20)
const glasses = (frame, lens, shape = 'round') => {
  const lensSvg = shape === 'round' ? `<circle cx="30" cy="50" r="16" fill="${lens}" stroke="${frame}" stroke-width="5"/><circle cx="70" cy="50" r="16" fill="${lens}" stroke="${frame}" stroke-width="5"/>`
    : shape === 'square' ? `<rect x="12" y="38" width="34" height="26" rx="5" fill="${lens}" stroke="${frame}" stroke-width="5"/><rect x="54" y="38" width="34" height="26" rx="5" fill="${lens}" stroke="${frame}" stroke-width="5"/>`
      : shape === 'heart' ? `${heart(29, 50, 15, frame)}${heart(71, 50, 15, frame)}${heart(29, 50, 10, lens)}${heart(71, 50, 10, lens)}`
        : `${star(29, 50, 19, frame)}${star(71, 50, 19, frame)}${star(29, 50, 12, lens)}${star(71, 50, 12, lens)}`;
  return svg(`<path d="M2 46 L12 48 M88 48 L98 46 M44 48 Q50 44 56 48" stroke="${frame}" stroke-width="4" fill="none"/>${lensSvg}`);
};
const WEAR = [
  ['roundglasses', 'Round Glasses', 'eyes', glasses(O, `${L}66`)],
  ['sunglasses', 'Sunglasses', 'eyes', svg(`<path d="M2 42 L98 42" stroke="${K}" stroke-width="5"/><path d="M10 42 L46 42 L42 62 Q28 70 14 60Z M54 42 L90 42 L86 60 Q72 70 58 62Z" fill="${K}"/><path d="M16 48 L24 48 M60 48 L68 48" stroke="${W}" stroke-width="3" opacity=".6"/>`)],
  ['heartglasses', 'Heart Glasses', 'eyes', glasses(R, P, 'heart')],
  ['starglasses', 'Star Glasses', 'eyes', glasses(Y, O, 'star')],
  ['nerdglasses', 'Nerd Glasses', 'eyes', glasses(K, `${W}55`, 'square')],
  ['moustache', 'Moustache', 'lip', svg(`<path d="M50 46 Q40 32 24 40 Q12 48 4 38 Q4 64 28 62 Q44 60 50 52 Q56 60 72 62 Q96 64 96 38 Q88 48 76 40 Q60 32 50 46Z" fill="${K}"/>`)],
  ['curlymoustache', 'Curly Moustache', 'lip', svg(`<path d="M50 46 Q38 34 24 44 Q16 52 10 46 Q4 40 10 34 Q14 32 16 36 Q12 40 16 42 Q24 34 36 38 Q46 40 50 46 Q54 40 64 38 Q76 34 84 42 Q88 40 84 36 Q86 32 90 34 Q96 40 90 46 Q84 52 76 44 Q62 34 50 46Z" fill="${BR}"/>`)],
  ['beard', 'Beard', 'full', svg(`<path d="M10 40 Q12 96 50 98 Q88 96 90 40 L80 42 Q78 78 50 82 Q22 78 20 42Z" fill="${BR}"/><path d="M30 64 Q40 56 50 62 Q60 56 70 64 Q60 70 50 66 Q40 70 30 64Z" fill="${BR}"/>`), 0],
  ['crown', 'Crown', 'top', svg(`<path d="M10 90 L14 48 L32 68 L50 34 L68 68 L86 48 L90 90Z" fill="${GO}"/><rect x="10" y="88" width="80" height="10" rx="3" fill="${O2}"/><circle cx="14" cy="46" r="5" fill="${R}"/><circle cx="50" cy="32" r="6" fill="${B}"/><circle cx="86" cy="46" r="5" fill="${R}"/><circle cx="50" cy="76" r="6" fill="${R}"/>`)],
  ['tiara', 'Tiara', 'top', svg(`<path d="M10 94 Q50 66 90 94" stroke="${GR}" stroke-width="5" fill="none"/><path d="M30 84 L36 66 L42 80 L50 56 L58 80 L64 66 L70 84" stroke="${GR}" stroke-width="3" fill="none"/>${[[36, 66], [50, 56], [64, 66]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="4" fill="${L}"/>`).join('')}<circle cx="50" cy="76" r="5" fill="${P}"/>`)],
  ['chef', 'Chef Hat', 'top', svg(`<circle cx="28" cy="46" r="18" fill="${W}"/><circle cx="50" cy="34" r="22" fill="${W}"/><circle cx="72" cy="46" r="18" fill="${W}"/><rect x="20" y="52" width="60" height="36" rx="4" fill="${W}"/><rect x="18" y="84" width="64" height="12" rx="3" fill="${GR}"/>`)],
  ['bunnyears', 'Bunny Ears', 'top', svg(`<ellipse cx="32" cy="46" rx="11" ry="36" fill="${W}" transform="rotate(-12 32 46)"/><ellipse cx="68" cy="46" rx="11" ry="36" fill="${W}" transform="rotate(12 68 46)"/><ellipse cx="32" cy="48" rx="5" ry="26" fill="${P}" transform="rotate(-12 32 48)"/><ellipse cx="68" cy="48" rx="5" ry="26" fill="${P}" transform="rotate(12 68 48)"/><path d="M8 96 Q50 76 92 96" stroke="${P}" stroke-width="7" fill="none" stroke-linecap="round"/>`)],
  ['catears', 'Cat Ears', 'top', svg(`<path d="M14 90 L20 46 L42 78Z M86 90 L80 46 L58 78Z" fill="${K}"/><path d="M20 80 L23 58 L34 76Z M80 80 L77 58 L66 76Z" fill="${P}"/><path d="M8 96 Q50 78 92 96" stroke="${K}" stroke-width="6" fill="none" stroke-linecap="round"/>`)],
  ['cap', 'Cap', 'top', svg(`<path d="M14 92 Q14 48 50 48 Q86 48 86 92Z" fill="${B}"/><path d="M14 92 Q50 84 98 96 Q90 100 60 98 L14 96Z" fill="${N}"/><circle cx="50" cy="48" r="4" fill="${N}"/><path d="M50 48 L50 90" stroke="${N}" stroke-width="2"/>`)],
  ['cowboy', 'Cowboy Hat', 'top', svg(`<path d="M2 84 Q50 104 98 84 Q90 96 50 98 Q10 96 2 84Z" fill="${BR}"/><path d="M24 88 Q20 50 36 46 Q44 54 50 50 Q56 54 64 46 Q80 50 76 88Z" fill="${BR}"/><path d="M24 80 Q50 88 76 80" stroke="${K}" stroke-width="4" fill="none"/>`)],
  ['tophat', 'Top Hat', 'top', svg(`<rect x="28" y="20" width="44" height="68" rx="4" fill="${K}"/><ellipse cx="50" cy="90" rx="40" ry="8" fill="${K}"/><rect x="28" y="72" width="44" height="8" fill="${R}"/>`)],
  ['headphones', 'Headphones', 'around', svg(`<path d="M16 58 Q16 14 50 14 Q84 14 84 58" stroke="${K}" stroke-width="7" fill="none"/><rect x="6" y="50" width="18" height="28" rx="8" fill="${O}"/><rect x="76" y="50" width="18" height="28" rx="8" fill="${O}"/>`)],
  ['bow', 'Bow', 'top', svg(`<path d="M50 78 L18 60 Q10 78 18 96Z M50 78 L82 60 Q90 78 82 96Z" fill="${P}"/><circle cx="50" cy="78" r="9" fill="#FF6F9A"/>`)],
  ['gradcap', 'Graduation Cap', 'top', svg(`<path d="M50 44 L96 62 L50 80 L4 62Z" fill="${K}"/><path d="M24 70 L24 92 Q50 100 76 92 L76 70 L50 80Z" fill="${K}"/><path d="M50 62 L88 66 L88 90" stroke="${GO}" stroke-width="2.5" fill="none"/><path d="M84 88 L92 88 L90 98 L86 98Z" fill="${GO}"/>`)],
  ['bandana', 'Bandana', 'top', svg(`<path d="M8 92 Q8 56 50 54 Q92 56 92 92 Q50 82 8 92Z" fill="${R}"/>${[[24, 72], [40, 66], [58, 66], [74, 72], [50, 78]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="3" fill="${W}"/>`).join('')}<path d="M90 86 L100 98 L86 96Z" fill="${R}"/>`)],
];

// ---------------------------------------------------------------- face effects (15)
const FACE = [
  ['blush', 'Rosy Cheeks', 'face', svg(`<ellipse cx="22" cy="64" rx="13" ry="8" fill="${P}" opacity=".75"/><ellipse cx="78" cy="64" rx="13" ry="8" fill="${P}" opacity=".75"/><path d="M14 60 L18 68 M20 60 L24 68 M76 60 L80 68 M82 60 L86 68" stroke="${W}" stroke-width="2" opacity=".8"/>`)],
  ['stareyes', 'Star Eyes', 'face', svg(`${star(32, 46, 12, Y)}${star(68, 46, 12, Y)}${star(14, 20, 4, Y)}${star(88, 74, 4, Y)}`)],
  ['rainbowtears', 'Rainbow Tears', 'face', svg(`${[R, O, Y, G, B].map((c, i) => `<path d="M${28 + i * 3} 54 Q${24 + i * 3} 76 ${30 + i * 3} 100" stroke="${c}" stroke-width="3.2" fill="none"/><path d="M${72 - i * 3} 54 Q${76 - i * 3} 76 ${70 - i * 3} 100" stroke="${c}" stroke-width="3.2" fill="none"/>`).join('')}`)],
  ['gold', 'Golden Glow', 'face', svg(`<ellipse cx="50" cy="54" rx="40" ry="46" fill="${GO}" opacity=".45"/>${star(84, 16, 6, Y)}${star(14, 86, 4, Y)}${star(20, 18, 3, W)}`)],
  ['hearts', 'Floating Hearts', 'around', svg(`${heart(16, 20, 7, R)}${heart(84, 14, 6, P)}${heart(90, 60, 5, R)}${heart(8, 64, 5, P)}${heart(50, 6, 5, R)}`)],
  ['freckles', 'Freckles', 'face', svg(`${[[20, 58], [26, 64], [18, 68], [30, 58], [80, 58], [74, 64], [82, 68], [70, 58], [24, 72], [76, 72]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="1.8" fill="${BR}"/>`).join('')}`)],
  ['sparkles', 'Sparkles', 'around', svg(`${[[12, 30, 7], [88, 26, 8], [20, 82, 5], [84, 78, 6], [50, 6, 5], [94, 52, 4], [6, 56, 4]].map(([x, y, r]) => star(x, y, r, Y)).join('')}`)],
  ['sweat', 'Nervous Sweat', 'face', svg(`<path d="M84 18 Q74 34 80 40 Q88 44 90 34 Q90 26 84 18Z" fill="${L}"/><path d="M82 26 Q80 32 82 36" stroke="${W}" stroke-width="2" fill="none"/><path d="M10 40 L22 46 M8 50 L20 52" stroke="${N}" stroke-width="2.5" stroke-linecap="round"/>`)],
  ['laser', 'Laser Eyes', 'face', svg(`<circle cx="32" cy="46" r="8" fill="${R}"/><circle cx="68" cy="46" r="8" fill="${R}"/><circle cx="32" cy="46" r="3.5" fill="${Y}"/><circle cx="68" cy="46" r="3.5" fill="${Y}"/><path d="M32 46 L0 30 M68 46 L100 30" stroke="${R}" stroke-width="5" opacity=".8"/>`)],
  ['rednose', 'Red Nose', 'face', svg(`<circle cx="50" cy="60" r="10" fill="${R}"/><circle cx="46" cy="56" r="3" fill="${W}" opacity=".8"/>`)],
  ['whiskerpaint', 'Cat Paint', 'face', svg(`<path d="M10 58 L34 62 M8 66 L34 66 M10 74 L34 70 M90 58 L66 62 M92 66 L66 66 M90 74 L66 70" stroke="${K}" stroke-width="2.5" stroke-linecap="round"/><path d="M45 58 L55 58 L50 64Z" fill="${K}"/>`)],
  ['butterfly', 'Butterfly Paint', 'face', svg(`<path d="M50 40 Q30 14 14 30 Q8 46 30 50 Q12 60 22 74 Q36 80 50 56Z" fill="${PU}" opacity=".85"/><path d="M50 40 Q70 14 86 30 Q92 46 70 50 Q88 60 78 74 Q64 80 50 56Z" fill="${B}" opacity=".85"/><circle cx="26" cy="34" r="4" fill="${Y}"/><circle cx="74" cy="34" r="4" fill="${Y}"/>`)],
  ['tigerpaint', 'Tiger Paint', 'face', svg(`<path d="M8 40 L26 44 L10 50 M6 58 L24 58 L8 64 M92 40 L74 44 L90 50 M94 58 L76 58 L92 64 M44 10 L50 26 L56 10" stroke="${K}" stroke-width="3.5" fill="none" stroke-linejoin="round"/><path d="M44 58 L56 58 L50 64Z" fill="${K}"/>`)],
  ['gems', 'Face Gems', 'face', svg(`<defs>${'<radialGradient id="gm" cx=".35" cy=".3" r=".8"><stop offset="0" stop-color="#FFFFFF"/><stop offset=".45" stop-color="#BFE3FF"/><stop offset="1" stop-color="#6E8FD6"/></radialGradient>'}</defs>${[[24, 52, 2.4], [29, 55.5, 1.8], [20, 57, 1.5], [33, 58, 1.2], [76, 52, 2.4], [71, 55.5, 1.8], [80, 57, 1.5], [67, 58, 1.2]].map(([x, y, r]) => `<path d="M${x} ${y - r * 1.4} L${x + r} ${y} L${x} ${y + r * 1.4} L${x - r} ${y}Z" fill="url(#gm)"/>`).join('')}`)],
  ['dizzy', 'Dizzy Eyes', 'face', svg(`${[32, 68].map((x) => `<path d="M${x} 46 m-1 0 a1 1 0 1 1 2 0 a3 3 0 1 1 -6 0 a5 5 0 1 1 10 0 a7 7 0 1 1 -14 0" stroke="${N}" stroke-width="2.5" fill="none"/>`).join('')}${star(20, 14, 4, Y)}${star(50, 8, 4, Y)}${star(80, 14, 4, Y)}`)],
];

// ---------------------------------------------------------------- festive (10)
const FESTIVE = [
  ['raya', 'Hari Raya', 'top', svg(`<path d="M8 96 L14 62 Q50 50 86 62 L92 96Z" fill="${K}"/>${[[30, 30], [70, 30]].map(([x, y]) => `<g transform="translate(${x} ${y})"><path d="M0 -14 L14 0 L0 14 L-14 0Z" fill="${G}"/><path d="M-7 -7 L7 7 M7 -7 L-7 7" stroke="${Y}" stroke-width="2.5"/><path d="M0 14 L0 26" stroke="${G}" stroke-width="2"/></g>`).join('')}<path d="M14 62 Q50 50 86 62" stroke="${GO}" stroke-width="3" fill="none"/>`)],
  ['fireworks', 'Fireworks', 'around', svg(`${[[16, 20, '#FFD23F'], [84, 16, '#FF8FB1'], [10, 64, '#9DB5FF'], [90, 62, '#F07E26']].map(([x, y, c]) => `<g transform="translate(${x} ${y})">${[...Array(12)].map((_, i) => { const a = (i / 12) * Math.PI * 2; return `<path d="M${(Math.cos(a) * 2.5).toFixed(1)} ${(Math.sin(a) * 2.5).toFixed(1)} L${(Math.cos(a) * 9).toFixed(1)} ${(Math.sin(a) * 9).toFixed(1)}" stroke="${c}" stroke-width="1.4" stroke-linecap="round"/>`; }).join('')}<circle r="1.6" fill="#FFF6E8"/></g>`).join('')}${star(50, 5, 3.5, '#FFD23F')}`)],
  ['lantern', 'Lanterns', 'top', svg(`${[22, 78].map((x) => `<g transform="translate(${x} 0)"><path d="M0 40 L0 50" stroke="${GO}" stroke-width="2"/><ellipse cy="66" rx="16" ry="16" fill="${R}"/><path d="M0 50 Q-10 66 0 82 M0 50 Q10 66 0 82" stroke="${GO}" stroke-width="1.6" fill="none"/><rect x="-6" y="48" width="12" height="4" fill="${GO}"/><rect x="-6" y="80" width="12" height="4" fill="${GO}"/><path d="M-2 84 L-3 96 M2 84 L3 96" stroke="${GO}" stroke-width="1.6"/></g>`).join('')}<path d="M22 40 Q50 30 78 40" stroke="${GO}" stroke-width="2" fill="none"/>`)],
  ['deepavali', 'Deepavali', 'top', svg(`${[22, 50, 78].map((x, i) => `<g transform="translate(${x} ${i === 1 ? 76 : 84})"><path d="M0 -22 Q8 -10 3 -2 Q0 2 -3 -2 Q-8 -10 0 -22Z" fill="${Y}"/><path d="M0 -14 Q3 -8 1 -4 Q0 -3 -1 -4 Q-3 -8 0 -14Z" fill="${O}"/><path d="M-14 0 Q0 -4 14 0 Q10 12 0 12 Q-10 12 -14 0Z" fill="${O}"/><path d="M-9 4 Q0 7 9 4" stroke="${Y}" stroke-width="1.6" fill="none"/></g>`).join('')}`)],
  ['christmas', 'Christmas Hat', 'top', svg(`<path d="M16 86 Q30 30 70 22 Q92 30 88 56 Q80 44 72 46 Q78 66 84 86Z" fill="${R}"/><circle cx="88" cy="60" r="8" fill="${W}"/><rect x="10" y="80" width="80" height="16" rx="8" fill="${W}"/>`)],
  ['birthday', 'Birthday', 'top', svg(`<path d="M50 6 L76 92 L24 92Z" fill="${B}"/><path d="M38 36 L62 36 M32 56 L68 56 M28 74 L72 74" stroke="${Y}" stroke-width="5"/><circle cx="50" cy="8" r="7" fill="${P}"/><path d="M8 24 L16 30 M90 22 L82 30 M10 60 L18 58 M90 58 L82 60" stroke="${O}" stroke-width="3" stroke-linecap="round"/>`)],
  ['newyear', 'New Year', 'eyes', svg(`<path d="M2 44 L98 44" stroke="${GO}" stroke-width="3"/><text x="50" y="62" text-anchor="middle" font-family="Arial,sans-serif" font-weight="900" font-size="34" fill="${GO}">${new Date().getFullYear() + (new Date().getMonth() >= 9 ? 1 : 0)}</text>${star(12, 24, 6, Y)}${star(88, 24, 6, Y)}`)],
  ['gawai', 'Gawai', 'top', svg(`<path d="M8 92 Q50 78 92 92" stroke="${K}" stroke-width="8" fill="none"/>${[10, 22, 34, 46, 58, 70, 82].map((x, i) => `<circle cx="${x + 4}" cy="${88 - Math.sin((i / 6) * Math.PI) * 8}" r="3.2" fill="${[R, Y, W, B][i % 4]}"/>`).join('')}${[-24, -8, 8, 24].map((a) => `<path d="M50 82 Q50 50 50 26" stroke="${W}" stroke-width="5" stroke-linecap="round" transform="rotate(${a} 50 84)"/><path d="M50 30 L50 38" stroke="${K}" stroke-width="5" transform="rotate(${a} 50 84)"/>`).join('')}`)],
  ['kaamatan', 'Kaamatan', 'top', svg(`<path d="M6 92 L14 66 Q50 56 86 66 L94 92 Q50 84 6 92Z" fill="${K}"/>${[20, 36, 52, 68].map((x) => `<path d="M${x} 66 L${x + 8} 66 L${x + 4} 80Z" fill="${R}"/>`).join('')}<path d="M14 66 Q50 56 86 66" stroke="${Y}" stroke-width="3" fill="none"/><path d="M80 64 L96 42 L90 66Z" fill="${Y}"/>`)],
  ['mooncake', 'Mid-Autumn', 'around', svg(`<circle cx="14" cy="24" r="12" fill="${GO}"/><circle cx="14" cy="24" r="8" fill="none" stroke="${BR}" stroke-width="2"/><path d="M8 24 L20 24 M14 18 L14 30" stroke="${BR}" stroke-width="1.6"/><circle cx="86" cy="20" r="12" fill="${Y}" opacity=".9"/><circle cx="82" cy="17" r="10" fill="${N}" opacity=".0"/>${[[86, 70], [12, 72]].map(([x, y]) => `<g transform="translate(${x} ${y})"><ellipse rx="9" ry="10" fill="${R}"/><path d="M0 -10 Q-6 0 0 10 M0 -10 Q6 0 0 10" stroke="${GO}" stroke-width="1.4" fill="none"/></g>`).join('')}`)],
];

const tag = (group) => (row) => {
  if (group === 'animals') { const [id, name, s] = row; return { id, name, group, kind: 'animal', svg: s, mouthY: 0, box: [-10, -20, 120] }; }
  const [id, name, kind, s, mouthY] = row;
  return { id, name, group, kind, svg: s, mouthY: mouthY ?? (kind === 'full' ? 70 : 0) };
};

export const MASK_GROUPS = [
  { id: 'animals', name: 'Animals', emoji: '🐱' },
  { id: 'culture', name: 'Culture', emoji: '🎭' },
  { id: 'fantasy', name: 'Fantasy', emoji: '🤖' },
  { id: 'wear', name: 'Wear', emoji: '😎' },
  { id: 'face', name: 'Face effects', emoji: '✨' },
  { id: 'festive', name: 'Festive', emoji: '🎉' },
];

export const MASKS = [
  ...ANIMALS.map(tag('animals')), ...CULTURE.map(tag('culture')), ...FANTASY.map(tag('fantasy')),
  ...WEAR.map(tag('wear')), ...FACE.map(tag('face')), ...FESTIVE.map(tag('festive')),
];
export const maskById = (id) => MASKS.find((m) => m.id === id) || null;
export const maskUrl = (m) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(m.svg)}`;
// a calm "mannequin" face under the animal pieces, for the pictures in the mask list only
const DUMMY = '<defs><radialGradient id="dm" cx=".42" cy=".35" r=".8"><stop offset="0" stop-color="#F3D9C1"/><stop offset="1" stop-color="#C99E7C"/></radialGradient></defs><ellipse cx="50" cy="52" rx="27" ry="34" fill="url(#dm)"/><path d="M38 44 Q41 42.5 44 44 M56 44 Q59 42.5 62 44" stroke="#7A5440" stroke-width="1.2" fill="none" stroke-linecap="round"/><path d="M44 69 Q50 72 56 69" stroke="#9A5A50" stroke-width="1.4" fill="none" stroke-linecap="round"/>';
/** The picture shown in the list (animals get a mannequin face so the ears and nose read well). */
export const thumbUrl = (m) => (m.kind === 'animal' ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(m.svg.replace(/(<svg[^>]*>)/, `$1${DUMMY}`))}` : maskUrl(m));

// ---------------------------------------------------------------- drawing
const pics = new Map();
/** The mask as a picture ready to draw (made once). */
export function maskPicture(m) {
  if (!pics.has(m.id)) {
    const img = new Image();
    img.decoding = 'async';
    const ready = new Promise((r) => { img.onload = () => r(img); img.onerror = () => r(null); });
    img.src = maskUrl(m);
    pics.set(m.id, { img, ready });
  }
  return pics.get(m.id);
}

/**
 * Draw mask m on ctx (W x H) for a face pose (0..1 coordinates of the same picture).
 * If there is no face, the mask waits in the middle (so the screen never looks broken).
 */
export function drawMask(ctx, m, pose, W, H) {
  const pic = maskPicture(m);
  if (!pic.img.complete || !pic.img.naturalWidth) return;
  const S = Math.min(W, H);
  // sizes are in canvas widths
  const p = pose || { x: 0.5, y: 0.42, w: 0.5, h: 0.62, angle: 0, eyes: { x: 0.5, y: 0.37, gap: 0.2 }, mouth: { x: 0.5, y: 0.5, open: 0 }, top: { x: 0.5, y: 0.22 } };
  const fw = p.w * W; // face width in pixels
  let cx; let cy; let size; let ax = 50; let ay = 50;
  switch (m.kind) {
    case 'full': cx = p.x * W; cy = p.y * H; size = fw * 1.45; ay = 54; break;
    case 'animal': cx = p.x * W; cy = p.y * H; size = fw * 1.18; ay = 55; break;
    case 'top': {
      // just above the forehead, leaning with the head
      const up = p.h * W * 0.08;
      cx = p.top.x * W + Math.sin(p.angle) * up; cy = p.top.y * H - Math.cos(p.angle) * up;
      size = fw * 1.25; ay = 92; break;
    }
    case 'eyes': cx = p.eyes.x * W; cy = p.eyes.y * H; size = Math.max(p.eyes.gap * W * 2.4, fw * 1.0); break;
    case 'lip': cx = p.mouth.x * W - Math.sin(-p.angle) * p.h * W * 0.07; cy = p.mouth.y * H - Math.cos(p.angle) * p.h * W * 0.07; size = fw * 0.75; ay = 50; break;
    case 'face': cx = p.x * W; cy = p.y * H; size = fw * 1.2; ay = 54; break;
    default: cx = p.x * W; cy = p.y * H - p.h * W * 0.12; size = fw * 1.9; break; // around
  }
  if (!Number.isFinite(size) || size < S * 0.05) return;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(p.angle || 0);
  if (m.kind === 'face') ctx.globalAlpha = 0.92;
  const k = size / 100;
  const [bx, by, bs] = m.box || [0, 0, 100];
  if (m.kind === 'animal') {
    // ears/horns (top of the board) sit higher, on top of the head; nose and whiskers stay on the face
    const cut = (36 - ay) * k; const lift = 18 * k;
    ctx.save(); ctx.beginPath(); ctx.rect(-bs * k, cut - lift - bs * k, bs * 2 * k, bs * k); ctx.clip();
    ctx.drawImage(pic.img, (bx - ax) * k, (by - ay) * k - lift, bs * k, bs * k); ctx.restore();
    ctx.save(); ctx.beginPath(); ctx.rect(-bs * k, cut, bs * 2 * k, bs * k); ctx.clip();
    ctx.drawImage(pic.img, (bx - ax) * k, (by - ay) * k, bs * k, bs * k); ctx.restore();
  } else ctx.drawImage(pic.img, (bx - ax) * k, (by - ay) * k, bs * k, bs * k);
  // the mask's mouth opens with yours
  if (m.kind === 'full' && m.mouthY && pose && p.mouth.open > 0.18) {
    const open = Math.min(1, (p.mouth.open - 0.18) / 0.5);
    ctx.fillStyle = '#2B1020';
    ctx.beginPath();
    ctx.ellipse(0, (m.mouthY - ay) * k, 9 * k, (3 + 9 * open) * k, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#FF7A8A';
    ctx.beginPath();
    ctx.ellipse(0, (m.mouthY - ay + 2 + 5 * open) * k, 5 * k, (1.5 + 3 * open) * k, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}
