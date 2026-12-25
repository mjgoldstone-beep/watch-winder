// All artwork is drawn in code: an octagonal bezel with eight hex screws, and
// an openworked movement with twin balance wheels. No brand artwork is used.

const rad = (d) => (d * Math.PI) / 180;
const pt = (cx, cy, r, deg) => [cx + r * Math.sin(rad(deg)), cy - r * Math.cos(rad(deg))];
const f = (n) => n.toFixed(2);
const poly = (cx, cy, r, sides, offset) =>
  Array.from({ length: sides }, (_, i) => pt(cx, cy, r, offset + (360 / sides) * i).map(f).join(',')).join(' ');

// Shared gradients. Inserted once per page and referenced by every drawing.
export const DEFS = `
<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>
  <linearGradient id="brushed" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="#d3d8dc"/><stop offset=".3" stop-color="#959da4"/>
    <stop offset=".52" stop-color="#c3c9ce"/><stop offset=".75" stop-color="#7b838a"/><stop offset="1" stop-color="#a9b0b6"/>
  </linearGradient>
  <linearGradient id="polished" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#ffffff"/><stop offset=".35" stop-color="#aab2b9"/>
    <stop offset=".6" stop-color="#4d555c"/><stop offset="1" stop-color="#dfe4e8"/>
  </linearGradient>
  <linearGradient id="screw" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="#ffffff"/><stop offset=".5" stop-color="#c9ced3"/><stop offset="1" stop-color="#828a91"/>
  </linearGradient>
  <linearGradient id="rose" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="#f7cfae"/><stop offset=".5" stop-color="#c98a63"/><stop offset="1" stop-color="#8c5638"/>
  </linearGradient>
  <linearGradient id="slate" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="#6b757e"/><stop offset=".5" stop-color="#434b53"/><stop offset="1" stop-color="#2c3238"/>
  </linearGradient>
  <radialGradient id="well"><stop offset="0" stop-color="#20262b"/><stop offset=".8" stop-color="#0d1013"/><stop offset="1" stop-color="#050607"/></radialGradient>
  <radialGradient id="ruby" cx=".35" cy=".3"><stop offset="0" stop-color="#ff9db6"/><stop offset=".45" stop-color="#c4164a"/><stop offset="1" stop-color="#5d0520"/></radialGradient>
  <pattern id="grain" width="400" height="3" patternUnits="userSpaceOnUse">
    <path d="M0 .5H400" stroke="#fff" stroke-opacity=".16" stroke-width=".6"/><path d="M0 2H400" stroke="#000" stroke-opacity=".13" stroke-width=".6"/>
  </pattern>
</defs></svg>`;

const ring = (r) => `M200 ${200 - r}a${r} ${r} 0 1 0 .01 0z`;
const OPEN = 142;

export function bezel() {
  const plate = (r) => 'M' + poly(200, 200, r, 8, 22.5).split(' ').join('L') + 'Z';
  let screws = '';
  for (let i = 0; i < 8; i++) {
    const a = 22.5 + 45 * i;
    const [x, y] = pt(200, 200, 163, a);
    screws += `<g transform="translate(${f(x)} ${f(y)}) rotate(${a})">
      <polygon points="${poly(0, 0, 12.5, 6, 0)}" fill="#3a4147"/>
      <polygon points="${poly(0, 0, 10.8, 6, 0)}" fill="url(#screw)" stroke="#fff" stroke-opacity=".7" stroke-width=".7"/>
      <rect x="-8.6" y="-1.4" width="17.2" height="2.8" rx=".8" fill="#23282c"/></g>`;
  }
  return `<svg class="bezel-svg" viewBox="0 0 400 400" aria-hidden="true">
    <path fill-rule="evenodd" d="${plate(192)}${ring(OPEN)}" fill="url(#polished)" stroke="url(#polished)" stroke-width="8" stroke-linejoin="round"/>
    <path fill-rule="evenodd" d="${plate(185)}${ring(OPEN + 4)}" fill="url(#brushed)" stroke="url(#brushed)" stroke-width="4" stroke-linejoin="round"/>
    <path fill-rule="evenodd" d="${plate(185)}${ring(OPEN + 4)}" fill="url(#grain)"/>
    <circle cx="200" cy="200" r="${OPEN + 2}" fill="none" stroke="url(#polished)" stroke-width="4"/>
    <circle cx="200" cy="200" r="${OPEN - 1}" fill="none" stroke="#000" stroke-opacity=".7" stroke-width="3"/>
    ${screws}</svg>`;
}

function gear(cx, cy, r, teeth, spokes, fill, cls) {
  const step = 360 / teeth;
  let d = '';
  for (let i = 0; i < teeth; i++) {
    const a = i * step;
    [[r - 3.2, 0], [r, 0.2], [r, 0.48], [r - 3.2, 0.68]].forEach(([rr, k], j) => {
      const [x, y] = pt(cx, cy, rr, a + step * k);
      d += (i || j ? 'L' : 'M') + f(x) + ' ' + f(y);
    });
  }
  const ir = r - 8;
  d += `ZM${cx} ${f(cy - ir)}a${ir} ${ir} 0 1 0 .01 0z`;
  let arms = '';
  for (let i = 0; i < spokes; i++) {
    const [x, y] = pt(cx, cy, ir + 1, (360 / spokes) * i);
    arms += `M${cx} ${cy}L${f(x)} ${f(y)}`;
  }
  return `<g class="${cls}" style="transform-origin:${cx}px ${cy}px">
    <path d="${d}" fill-rule="evenodd" fill="url(#${fill})" stroke="#000" stroke-opacity=".35" stroke-width=".6"/>
    <path d="${arms}" stroke="url(#${fill})" stroke-width="3.4"/><path d="${arms}" stroke="#fff" stroke-opacity=".25" stroke-width=".7"/>
    <circle cx="${cx}" cy="${cy}" r="${f(r * 0.2 + 2)}" fill="url(#${fill})" stroke="#000" stroke-opacity=".35" stroke-width=".6"/></g>`;
}

function spiral(cx, cy, r0, r1, turns) {
  let d = '';
  const n = turns * 24;
  for (let i = 0; i <= n; i++) {
    const [x, y] = pt(cx, cy, r0 + ((r1 - r0) * i) / n, i * 15);
    d += (i ? 'L' : 'M') + f(x) + ' ' + f(y);
  }
  return d;
}

const jewel = (x, y, r = 4.6) =>
  `<circle cx="${x}" cy="${y}" r="${r + 2.6}" fill="url(#rose)"/><circle cx="${x}" cy="${y}" r="${r}" fill="url(#ruby)"/><circle cx="${x}" cy="${y}" r="1.1" fill="#2a0410"/>`;

// A bridge is one path stroked three times: polished bevel, slate face, grain.
const bridge = (d, w = 11) =>
  `<g fill="none" stroke-linecap="round" stroke-linejoin="round"><path d="${d}" stroke="#000" stroke-opacity=".5" stroke-width="${w + 5}" transform="translate(1.5 2.5)"/>
   <path d="${d}" stroke="#dfe5ea" stroke-width="${w + 2.2}"/><path d="${d}" stroke="url(#slate)" stroke-width="${w}"/></g>`;

export function movement() {
  let track = '';
  for (let i = 0; i < 60; i++) {
    const [x1, y1] = pt(200, 200, 138, i * 6);
    const [x2, y2] = pt(200, 200, i % 5 ? 134 : 131, i * 6);
    track += `M${f(x1)} ${f(y1)}L${f(x2)} ${f(y2)}`;
  }
  let batons = '';
  for (let h = 0; h < 12; h++) {
    const one = (dx) => `<rect x="${dx - 3.4}" y="-127" width="6.8" height="22" rx="3.4" fill="url(#rose)"/><rect x="${dx - 1.5}" y="-124.5" width="3" height="17" rx="1.5" fill="#f3f6ee"/>`;
    batons += `<g transform="translate(200 200) rotate(${h * 30})">${h ? one(0) : one(-5) + one(5)}</g>`;
  }
  const hand = (len, w) => `<path d="M${-w / 2} 12V${-len}a${w / 2} ${w / 2} 0 0 1 ${w} 0V12z" fill="url(#rose)" stroke="#5b341f" stroke-width=".6"/><rect x="${-w / 4}" y="${-len}" width="${w / 2}" height="${len * 0.55}" rx="${w / 4}" fill="#f3f6ee"/>`;
  return `<svg class="movement" viewBox="0 0 400 400" aria-hidden="true">
    <circle cx="200" cy="200" r="142" fill="url(#well)"/>
    <circle cx="200" cy="200" r="122" fill="none" stroke="url(#slate)" stroke-width="9"/><circle cx="200" cy="200" r="117.5" fill="none" stroke="#dfe5ea" stroke-opacity=".6"/>
    ${gear(152, 143, 45, 48, 5, 'brushed', 'g g-slow')}
    <path d="${spiral(152, 143, 9, 33, 5)}" fill="none" stroke="#aeb7be" stroke-width="1.3" stroke-opacity=".8"/>
    ${gear(200, 200, 40, 44, 5, 'rose', 'g g-slow rev')}
    ${gear(254, 160, 32, 36, 4, 'rose', 'g g-mid')}
    ${gear(262, 217, 28, 32, 4, 'brushed', 'g g-mid rev')}
    ${gear(226, 262, 19, 15, 4, 'rose', 'g g-fast')}
    ${bridge('M127 106L152 143L200 200L262 217L313 237', 15)}
    ${bridge('M273 106L254 160L262 217', 12)}
    ${bridge('M200 200L226 262L235 314', 12)}
    <g class="balance back" style="transform-origin:158px 247px"><circle cx="158" cy="247" r="40" fill="none" stroke="#8c5638" stroke-width="4"/></g>
    <path class="hairspring" style="transform-origin:158px 247px" d="${spiral(158, 247, 5, 24, 6)}" fill="none" stroke="#b9cfe6" stroke-width=".9"/>
    <g class="balance" style="transform-origin:158px 247px">
      <circle cx="158" cy="247" r="37" fill="none" stroke="url(#rose)" stroke-width="7"/><circle cx="158" cy="247" r="40.5" fill="none" stroke="#fbe0cb" stroke-width=".8"/>
      <path d="M158 210V284M121 247H195" stroke="url(#rose)" stroke-width="4.4"/>
      ${[45, 135, 225, 315].map((a) => { const [x, y] = pt(158, 247, 37, a); return `<circle cx="${f(x)}" cy="${f(y)}" r="3.2" fill="#fbe0cb" stroke="#6b3d25" stroke-width=".7"/>`; }).join('')}
    </g>
    ${bridge('M82 217L158 247L154 310', 11)}
    ${jewel(152, 143, 5.4)}${jewel(254, 160)}${jewel(262, 217)}${jewel(226, 262, 3.8)}${jewel(158, 247, 5)}
    <path d="${track}" stroke="#e6ebef" stroke-opacity=".75" stroke-width="1"/>${batons}
    <g transform="translate(200 200)"><g class="hand-h">${hand(62, 9)}</g><g class="hand-m">${hand(98, 7.4)}</g>
      <g class="hand-s"><path d="M-.8 26V-116H.8V26z" fill="#f0b48c"/><circle cy="20" r="5" fill="#f0b48c"/></g><circle r="5.5" fill="url(#rose)"/><circle r="2" fill="#40210f"/></g>
  </svg>`;
}

export function setHands(root, now = new Date()) {
  const s = now.getSeconds();
  const m = now.getMinutes() + s / 60;
  const h = (now.getHours() % 12) + m / 60;
  for (const [sel, deg] of [['.hand-h', h * 30], ['.hand-m', m * 6], ['.hand-s', s * 6]]) {
    root.querySelector(sel)?.setAttribute('transform', `rotate(${deg})`);
  }
}

const icon = (d) => `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
export const ICONS = {
  back: icon('<path d="M15 5l-7 7 7 7"/>'),
  close: icon('<path d="M6 6l12 12M18 6L6 18"/>'),
  plus: icon('<path d="M12 5v14M5 12h14"/>'),
  down: icon('<path d="M7 10l5 5 5-5"/>'),
  chat: icon('<path d="M4 5h16v11H11l-5 4v-4H4z"/><path d="M8 9h8M8 12.3h5"/>'),
  send: icon('<path d="M12 19V6M6 11.5L12 5.5l6 6"/>'),
  camera: icon('<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.6"/>'),
  library: icon('<rect x="4" y="5" width="16" height="14" rx="1.5"/><path d="M4 16l5-5 4 4 3-3 4 4"/><circle cx="15.5" cy="9" r="1.2"/>'),
  settings: icon(`<polygon points="${poly(12, 12, 9.5, 6, 0)}"/><path d="M7.5 12h9"/>`),
};
