// Makes a pretend phone photo of a filled-in page with circles, for the tests.
import sharp from 'sharp';
import { geometry, projection } from '../server/circles.js';

const PAGE = [595.28, 841.89];
function random(seed) {
  let a = seed;
  return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/**
 * answers: { competitor, judge, round, marks: [7.5, 8, null, ...], extra: [[row, circle]] }
 * strokes: how thoroughly the circles are filled. layout: which printed page it is (see circles.js)
 * extraPen: the colour of the extra circles. drawing: more SVG to put on the page, in points
 * look: tilt (0 to 0.15), turn (quarter turns), shadow (0 to 0.7), blur, noise, bend, curl (sideways, most at the top), lift (sideways, most at the left edge), pen (colour), size
 */
export async function photo(pagePng, answers, { tilt = 0.03, turn = 0, shadow = 0.3, blur = 0.8, noise = 6, bend = 0, curl = 0, lift = 0, pen = '#1b2f8a', seed = 1, width = 1500, height = 2000, background = 90, quality = 80, layout = 2, strokes = 10, extraPen = pen, drawing = '' } = {}) {
  const rnd = random(seed);
  const g = geometry(answers.marks.length, layout);
  const spots = [];
  let colour = pen;
  const put = (line, i) => spots.push([line.x[i], line.y, line.r, colour]);
  if (answers.competitor != null) {
    put(g.header.tens, Math.floor(answers.competitor / 10));
    put(g.header.ones, answers.competitor % 10);
  }
  if (answers.judge) put(g.header.judge, answers.judge - 1);
  if (answers.round) put(g.header.round, answers.round - 1);
  answers.marks.forEach((m, i) => {
    if (m == null) return;
    put(g.rows[i], Math.floor(m));
    if (m % 1) put(g.rows[i], 11);
  });
  colour = extraPen;
  for (const [row, i] of answers.extra ?? []) put(g.rows[row], i);
  // Hand-filled: a scribble that misses the edges a little.
  const scribbles = spots.map(([x, y, r, ink]) => {
    const cx = x + (rnd() - 0.5) * r * 0.4, cy = y + (rnd() - 0.5) * r * 0.4;
    let d = '';
    for (let k = 0; k <= strokes; k++) {
      const v = -0.8 + (1.6 / strokes) * k, w = Math.sqrt(Math.max(0, 0.8 - v * v)) * (0.85 + rnd() * 0.3);
      d += `${k ? 'L' : 'M'}${cx + (k % 2 ? w : -w) * r},${cy + v * r}`;
    }
    return `<path d="${d}" fill="none" stroke="${ink}" stroke-width="1.5" stroke-linejoin="round"/>`;
  });
  const meta = await sharp(pagePng).metadata();
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${meta.width}" height="${meta.height}" viewBox="0 0 ${PAGE[0]} ${PAGE[1]}">${scribbles.join('')}${drawing}</svg>`;
  const { data, info } = await sharp(pagePng).toColourspace('srgb').composite([{ input: Buffer.from(svg) }]).removeAlpha().raw().toBuffer({ resolveWithObject: true });

  const j = () => rnd() * tilt;
  const corners = [[0.04 + j(), 0.04 + j()], [0.96 - j(), 0.04 + j()], [0.96 - j(), 0.96 - j()], [0.04 + j(), 0.96 - j()]]
    .map(([u, v]) => [u * width, v * height]);
  const back = projection(corners, [[0, 0], [info.width, 0], [info.width, info.height], [0, info.height]]);
  const out = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    let [u, v] = back(x, y);
    const aside = Math.sin((u / info.width) * Math.PI) * curl * info.width * (1 - v / info.height);
    v += Math.sin((u / info.width) * Math.PI) * bend * info.height;
    const lifted = Math.max(0, 1 - u / info.width) ** 2 * Math.sin((v / info.height) * Math.PI) * lift * info.width;
    u += aside + lifted;
    const inside = u >= 0 && v >= 0 && u < info.width - 1 && v < info.height - 1;
    const light = 1 - shadow * (1 / (1 + Math.exp(-(x + y * 0.6 - width * 0.9) / 60)));
    const u0 = Math.floor(u), v0 = Math.floor(v), fu = u - u0, fv = v - v0;
    for (let c = 0; c < 3; c++) {
      let p = background;
      if (inside) {
        const at = (a, b) => data[((v0 + b) * info.width + u0 + a) * info.channels + c];
        p = (at(0, 0) * (1 - fu) + at(1, 0) * fu) * (1 - fv) + (at(0, 1) * (1 - fu) + at(1, 1) * fu) * fv;
        p = 25 + p * 0.85;
      }
      out[(y * width + x) * 3 + c] = Math.max(0, Math.min(255, p * light + (rnd() - 0.5) * 2 * noise));
    }
  }
  let img = sharp(out, { raw: { width, height, channels: 3 } });
  if (blur) img = img.blur(blur);
  const jpeg = await img.jpeg({ quality }).toBuffer();
  return turn ? sharp(jpeg).rotate(turn * 90).jpeg({ quality }).toBuffer() : jpeg;
}
