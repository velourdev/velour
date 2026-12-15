// Share banners, drawn as SVG over the mountain sky and rendered to PNG. 1200 x 630.
const W = 1200, H = 630;
const INK = '#EBC7C9', DIM = 'rgba(235,199,201,.66)', MARK = '#D98A3D', BG = '#0D0B0B';
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clip = (s, n) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);

const mark = (x, y, s) => `<g transform="translate(${x} ${y}) scale(${s / 24})"><circle cx="12" cy="12" r="7.6" fill="none" stroke="${INK}" stroke-width="2.4"/><rect x="10.9" y="1" width="2.2" height="22" fill="${INK}"/></g>`;
const mono = (x, y, text, size = 22, fill = DIM, anchor = 'start') =>
  `<text x="${x}" y="${y}" font-family="Geist Mono" font-size="${size}" fill="${fill}" text-anchor="${anchor}" letter-spacing="-0.4">${esc(text)}</text>`;

function frame(bg, inner) {
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
<rect width="${W}" height="${H}" fill="${BG}"/>
${bg ? `<image href="data:image/jpeg;base64,${bg}" x="0" y="0" width="${W}" height="${H}"/>` : ''}
${inner}
</svg>`;
}

// Splits a long name over two lines at the break nearest the middle.
function lines(title) {
  const t = clip(title.trim(), 58);
  if (t.length <= 22) return [t];
  const mid = t.length / 2;
  let best = -1;
  for (let i = 1; i < t.length - 1; i++) {
    if (/[\s\-_/]/.test(t[i]) && (best < 0 || Math.abs(i - mid) < Math.abs(best - mid))) best = i;
  }
  if (best < 0 || Math.min(best, t.length - best) < 4) return [t];
  const cut = t[best] === ' ' ? best : best + 1;
  return [t.slice(0, cut).trim(), t.slice(cut).trim()];
}

// The banner for the site itself.
export function siteSvg(bg) {
  return frame(bg, `
${mark(W / 2 - 62, 150, 124)}
<text x="${W / 2}" y="372" font-family="Geist" font-size="104" fill="${INK}" text-anchor="middle" letter-spacing="-7">Velour</text>
${mono(W / 2, 428, 'UNCENSORED AI MODELS, UNCUT', 24, DIM, 'middle')}`);
}

// One model. card: { eyebrow, title, badge, on, cells: [[label, value], ...], foot }
export function modelSvg(bg, card) {
  const rows = lines(card.title);
  const longest = Math.max(...rows.map(r => r.length));
  const size = Math.max(46, Math.min(rows.length > 1 ? 82 : 104, Math.floor(1020 / (longest * 0.54))));
  const top = rows.length > 1 ? 292 : 330;
  const title = rows.map((r, i) => `<text x="90" y="${top + i * size * 1.04}" font-family="Geist" font-size="${size}" fill="${INK}" letter-spacing="${(-size * 0.055).toFixed(1)}">${esc(r)}</text>`).join('\n');
  const badgeY = top + (rows.length - 1) * size * 1.04 + 62;
  const cells = (card.cells || []).slice(0, 4);
  const cw = 1020 / Math.max(cells.length, 1);
  return frame(bg, `
<rect width="${W}" height="${H}" fill="${BG}" opacity=".5"/>
${mark(88, 62, 40)}
<text x="138" y="93" font-family="Geist" font-size="34" fill="${INK}" letter-spacing="-2.4">Velour</text>
${mono(1110, 92, 'VELOUR.SH', 20, DIM, 'end')}
${mono(90, top - size * 0.98 - 6, clip(card.eyebrow, 60).toUpperCase(), 24)}
${title}
<rect x="90" y="${badgeY - 17}" width="18" height="18" fill="${card.on ? MARK : 'none'}" stroke="${card.on ? MARK : DIM}" stroke-width="2"/>
${mono(120, badgeY, card.badge.toUpperCase(), 24, card.on ? INK : DIM)}
<rect x="90" y="492" width="1020" height="1" fill="${INK}" opacity=".28"/>
${cells.map((c, i) => `${mono(90 + i * cw, 530, c[0].toUpperCase(), 18)}
<text x="${90 + i * cw}" y="572" font-family="Geist" font-size="32" fill="${INK}" letter-spacing="-1">${esc(clip(String(c[1]), Math.floor(cw / 18)))}</text>`).join('\n')}`);
}
