// The page with circles: its geometry (shared with the PDF) and the reader. Runs entirely on this
// server: no internet, no AI. All positions are PDF points on an A4 page, measured from the top left.
import sharp from 'sharp';
import { makeClean } from './clean.js';

export const FINDER = { module: 4, at: [[40, 40], [555, 40], [555, 802], [40, 802]] }; // clockwise from top left
export const CODE = { x: 170, y: 28, cell: 8, height: 12 };
export const TICK = { size: 7, x: [40, 555] };
// The start of the page code tells the two layouts apart: 1 is the older page with large circles and the numbers
// inside them, 2 has small circles with the numbers above for the marks. Pages of both kinds are read; only 2 is printed.
const SYNC = { 1: [1, 0, 1, 1], 2: [1, 1, 0, 1] };
export const LAYOUT = 2;
const ID_BITS = 18;
const CRC_BITS = 10;

const row = (x, step, count) => Array.from({ length: count }, (_, i) => x + i * step);
/** Where every circle is on a page with `count` exercises. */
export function geometry(count, layout = LAYOUT) {
  const top = 184;
  const rowHeight = Math.min(36, (768 - top) / Math.max(count, 1));
  const small = layout === 2;
  const r = small ? Math.min(4.2, rowHeight * 0.18) : Math.min(8, rowHeight / 2 - 2.3);
  const down = small ? r * 1.2 : 0; // room for the number above
  return {
    header: {
      tens: { y: 122, r: 6.5, x: row(308, 18, 10) },
      ones: { y: 144, r: 6.5, x: row(308, 18, 10) },
      judge: { y: 122, r: 6.5, x: row(64, 18, 10) },
      round: { y: 144, r: 6.5, x: row(64, 18, 6) },
    },
    top,
    rowHeight,
    // Circles 0 to 10, then the half point.
    rows: Array.from({ length: count }, (_, i) => ({
      y: top + (i + 0.5) * rowHeight + down, r, small, x: [...row(68, 21, 11), 305],
    })),
  };
}

function crc(id) {
  let c = 0x2a5;
  for (let i = ID_BITS - 1; i >= 0; i--) {
    const bit = ((id >> i) & 1) ^ ((c >> (CRC_BITS - 1)) & 1);
    c = (c << 1) & 0x3ff;
    if (bit) c ^= 0x233;
  }
  return c;
}
const bitsOf = (n, count) => Array.from({ length: count }, (_, i) => (n >> (count - 1 - i)) & 1);
const numberOf = (bits) => bits.reduce((n, b) => n * 2 + b, 0);
/** The printed page code: a fixed start, the page id and a check value. */
export const codeBits = (id, layout = LAYOUT) => [...SYNC[layout], ...bitsOf(id, ID_BITS), ...bitsOf(crc(id), CRC_BITS)];
function decode(bits) {
  const layout = [1, 2].find((n) => SYNC[n].every((b, i) => bits[i] === b));
  if (!layout) return null;
  const id = numberOf(bits.slice(4, 4 + ID_BITS));
  return id > 0 && crc(id) === numberOf(bits.slice(4 + ID_BITS)) ? { id, layout } : null;
}

/** A page that could not be read. The message is shown to the judge. */
export class PageError extends Error {}

async function load(image) {
  const { data, info } = await sharp(image).rotate()
    .resize({ width: 1800, height: 1800, fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#fff' }).toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  return darkest(data, info);
}
/** The darkest colour channel, so blue, black, red and pencil marks all look dark. */
function darkest(data, { width, height, channels }) {
  const v = new Uint8Array(width * height);
  for (let i = 0, p = 0; i < v.length; i++, p += channels) {
    v[i] = channels < 3 ? data[p] : Math.min(data[p], data[p + 1], data[p + 2]);
  }
  return { v, width, height };
}

/** Pixels clearly darker than their surroundings, which works across shadows. */
function darkPixels({ v, width, height }) {
  const w1 = width + 1;
  const sum = new Float64Array(w1 * (height + 1));
  for (let y = 0; y < height; y++) {
    let line = 0;
    for (let x = 0; x < width; x++) {
      line += v[y * width + x];
      sum[(y + 1) * w1 + x + 1] = sum[y * w1 + x + 1] + line;
    }
  }
  const half = Math.round(Math.max(width, height) / 22);
  const dark = new Uint8Array(v.length);
  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - half), y1 = Math.min(height, y + half + 1);
    for (let x = 0; x < width; x++) {
      const x0 = Math.max(0, x - half), x1 = Math.min(width, x + half + 1);
      const mean = (sum[y1 * w1 + x1] - sum[y0 * w1 + x1] - sum[y1 * w1 + x0] + sum[y0 * w1 + x0]) / ((x1 - x0) * (y1 - y0));
      dark[y * width + x] = v[y * width + x] < mean * 0.75 ? 1 : 0;
    }
  }
  return dark;
}

function blobs(dark, width, height) {
  const found = [];
  const stack = new Int32Array(dark.length);
  for (let start = 0; start < dark.length; start++) {
    if (dark[start] !== 1) continue;
    let n = 0, area = 0, sx = 0, sy = 0, x0 = width, x1 = 0, y0 = height, y1 = 0;
    stack[n++] = start;
    dark[start] = 2;
    while (n) {
      const i = stack[--n];
      const x = i % width, y = (i - x) / width;
      area++; sx += x; sy += y;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (x > 0 && dark[i - 1] === 1) { dark[i - 1] = 2; stack[n++] = i - 1; }
      if (x < width - 1 && dark[i + 1] === 1) { dark[i + 1] = 2; stack[n++] = i + 1; }
      if (y > 0 && dark[i - width] === 1) { dark[i - width] = 2; stack[n++] = i - width; }
      if (y < height - 1 && dark[i + width] === 1) { dark[i + width] = 2; stack[n++] = i + width; }
    }
    const w = x1 - x0 + 1, h = y1 - y0 + 1;
    if (w >= 5 && h >= 5 && w / h < 1.8 && h / w < 1.8) found.push({ x: sx / area, y: sy / area, w, h, fill: area / (w * h) });
  }
  return found;
}

/** The corner markers: a square ring with a solid square exactly in its middle. */
function findMarkers(img) {
  const all = blobs(darkPixels(img), img.width, img.height);
  const solid = all.filter((b) => b.fill > 0.55);
  const markers = [];
  for (const ring of all) {
    if (ring.w < 18 || ring.h < 18 || ring.fill < 0.28 || ring.fill > 0.68) continue;
    const size = (ring.w + ring.h) / 2;
    const core = solid.find((b) => b !== ring && Math.hypot(b.x - ring.x, b.y - ring.y) < size * 0.12 &&
      (b.w + b.h) / 2 > size * 0.28 && (b.w + b.h) / 2 < size * 0.62);
    if (core) markers.push({ x: (ring.x + core.x) / 2, y: (ring.y + core.y) / 2, size });
  }
  return markers.sort((a, b) => b.size - a.size).slice(0, 9);
}

/** The projection that takes the four page points `from` to the four photo points `to`. */
export function projection(from, to) {
  const m = from.flatMap(([x, y], i) => {
    const [u, v] = to[i];
    return [[x, y, 1, 0, 0, 0, -u * x, -u * y, u], [0, 0, 0, x, y, 1, -v * x, -v * y, v]];
  });
  for (let c = 0; c < 8; c++) {
    let best = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(m[r][c]) > Math.abs(m[best][c])) best = r;
    [m[c], m[best]] = [m[best], m[c]];
    if (Math.abs(m[c][c]) < 1e-9) return null;
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const f = m[r][c] / m[c][c];
      for (let k = c; k < 9; k++) m[r][k] -= f * m[c][k];
    }
  }
  const h = m.map((r, i) => r[8] / r[i]);
  return (x, y) => {
    const d = h[6] * x + h[7] * y + 1;
    return [(h[0] * x + h[1] * y + h[2]) / d, (h[3] * x + h[4] * y + h[5]) / d];
  };
}

const pixel = (img, [x, y]) => {
  const i = Math.round(x), j = Math.round(y);
  return i < 0 || j < 0 || i >= img.width || j >= img.height ? 255 : img.v[j * img.width + i];
};

function readCode(img, map) {
  const cells = codeBits(1).map((_, i) => {
    let s = 0;
    for (let dx = -2; dx <= 2; dx++) for (let dy = -3; dy <= 3; dy++) {
      s += pixel(img, map(CODE.x + (i + 0.5) * CODE.cell + dx * 0.7, CODE.y + CODE.height / 2 + dy));
    }
    return s / 35;
  });
  const low = Math.min(...cells), high = Math.max(...cells);
  return high - low < 40 ? null : decode(cells.map((c) => (c < (low + high) / 2 ? 1 : 0)));
}

function* groupsOfFour(list) {
  for (let a = 0; a < list.length; a++) for (let b = a + 1; b < list.length; b++)
    for (let c = b + 1; c < list.length; c++) for (let d = c + 1; d < list.length; d++) yield [list[a], list[b], list[c], list[d]];
}

/** Finds the page in the photo, whatever way up it was taken. */
function findPage(img) {
  const markers = findMarkers(img);
  for (const four of groupsOfFour(markers)) {
    const sizes = four.map((m) => m.size);
    if (Math.max(...sizes) > Math.min(...sizes) * 2.5) continue;
    const cx = four.reduce((s, m) => s + m.x, 0) / 4, cy = four.reduce((s, m) => s + m.y, 0) / 4;
    const around = [...four].sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx)).map((m) => [m.x, m.y]);
    for (let turn = 0; turn < 4; turn++) {
      const map = projection(FINDER.at, [...around.slice(turn), ...around.slice(0, turn)]);
      const code = map && readCode(img, map);
      if (code) return { ...code, map };
    }
  }
  return { markers: markers.length };
}

/** How far a side mark is from where it should be. Corrects for paper that is not flat. */
function tickOffset(img, map, x, y) {
  const [px, py] = map(x, y);
  const scale = Math.hypot(...map(x + 1, y).map((c, i) => c - [px, py][i]));
  const half = Math.round(9 * scale);
  const at = (dx, dy) => pixel(img, [px + dx, py + dy]);
  let high = 0, low = 255;
  for (let dy = -half; dy <= half; dy++) for (let dx = -half; dx <= half; dx++) {
    const v = at(dx, dy);
    if (v > high) high = v;
    if (v < low) low = v;
  }
  let n = 0, sx = 0, sy = 0;
  for (let dy = -half; dy <= half; dy++) for (let dx = -half; dx <= half; dx++) {
    if (at(dx, dy) < (high + low) / 2) { n++; sx += dx; sy += dy; }
  }
  const expected = (TICK.size * scale) ** 2;
  return high - low > 50 && n > expected * 0.5 && n < expected * 1.8 ? [sx / n, sy / n] : null;
}

// Points on a printed circle, and just outside it at the sides and below (the number is above).
const RING = row(0, Math.PI / 8, 16).map((a) => [Math.cos(a), Math.sin(a)]);
const AROUND = RING.filter(([, dy]) => dy > -0.1);
/**
 * Paper that curls can move the middle of a row while its side marks stay in place, and small circles are easily
 * missed. Finds the shift and the bow (in points, down) that put the row on its printed circles.
 */
function followRow(at, xs, y, r) {
  let best = { score: -Infinity };
  for (let bow = -8; bow <= 8; bow += 0.5) for (let shift = -1.5; shift <= 1.5; shift += 0.5) {
    const down = (x) => shift + bow * 4 * across(x) * (1 - across(x));
    let score = -(Math.abs(bow) + Math.abs(shift)) * 0.3; // when in doubt, flat
    for (const x of xs) {
      const cy = y + down(x);
      let ring = 0, around = 0;
      for (const [dx, dy] of RING) ring += at(x, x + dx * r, cy + dy * r);
      for (const [dx, dy] of AROUND) around += at(x, x + dx * r * 1.5, cy + dy * r * 1.5);
      score += Math.min(around / AROUND.length - ring / RING.length, 60); // a filled circle counts no more than an empty one
    }
    if (score > best.score) best = { score, down };
  }
  return best.down;
}
const across = (x) => (x - TICK.x[0]) / (TICK.x[1] - TICK.x[0]);

/** For each circle of a row: how dark it is inside, from 0 (paper) to 1 (black), and where it is, as a pixel. */
function darkness(img, map, { x: xs, y, r, small }) {
  const left = tickOffset(img, map, TICK.x[0], y), right = tickOffset(img, map, TICK.x[1], y);
  const a = left ?? right ?? [0, 0], b = right ?? left ?? [0, 0];
  // The photo at a page point that belongs to the circle at x.
  const at = (x, px, py) => {
    const [u, v] = map(px, py);
    const t = across(x);
    return pixel(img, [u + a[0] + (b[0] - a[0]) * t, v + a[1] + (b[1] - a[1]) * t]);
  };
  const down = small ? followRow(at, xs, y, r) : () => 0;
  return xs.map((x) => {
    const cy = y + down(x);
    const near = [];
    let sum = 0, n = 0;
    for (let dy = -2.1; dy <= 2.1; dy += 0.15) for (let dx = -2.1; dx <= 2.1; dx += 0.15) {
      const v = at(x, x + dx * r, cy + dy * r);
      near.push(v);
      if (Math.hypot(dx, dy) < 0.74) { sum += v; n++; }
    }
    near.sort((p, q) => p - q);
    const paper = Math.max(near[Math.floor(near.length * 0.9)], 1);
    const [u, v] = map(x, cy);
    const t = across(x);
    return { level: Math.max(0, 1 - sum / n / paper), u: u + a[0] + (b[0] - a[0]) * t, v: v + a[1] + (b[1] - a[1]) * t };
  });
}

// How much darker than the empty circles of its row a circle is. Empty ones stay below 0.03 in the test photos.
const FILLED = 0.24; // certainly a mark
const FAINT = 0.12; // next to a filled circle: worth a look, for example a mark that was rubbed out
const TRACE = 0.05; // alone in its row: probably a weak mark. Always shown to the admin as unclear.
/** Which one circle of a row is filled. `second`: another circle that has something in it. */
function choose(levels) {
  const [top, next] = levels.map((_, i) => i).sort((a, b) => levels[b] - levels[a]);
  const high = levels[top], low = levels[next];
  if (high < TRACE) return { index: null };
  if (low >= FILLED) return { index: null, several: true };
  if (high >= FILLED) return low >= FAINT ? { index: top, unclear: true, second: next } : { index: top };
  if (low < TRACE) return { index: top, unclear: true };
  // Two weak marks: only if one clearly stands out.
  return low <= high / 2 ? { index: top, unclear: true, second: next } : { index: null, several: true };
}

const RETAKE = 'יש לצלם שוב את כל הדף, כולל ארבעת הריבועים בפינות.';

/** The clean picture of a page with circles, as a JPEG. Null if the page cannot be found in the photo. */
export async function cleanPage(image) {
  const img = await load(image);
  const page = findPage(img);
  return page.id ? (await makeClean(image, page.map, img.width)).jpeg : null;
}

/**
 * Reads a photo of a page with circles: finds the page, makes a clean picture of it, and reads the marks from that.
 * `onClean` gets the clean picture, also when the page then turns out not to belong here.
 * Returns null if this is not such a page. `getExercises(id)` gives the exercise ids the page was
 * printed with, or throws a PageError if the page cannot be used here.
 */
export async function readCircles(image, getExercises, onClean = () => {}) {
  let img;
  try { img = await load(image); } catch { return null; }
  const page = findPage(img);
  if (!page.id) {
    if (page.markers < 2) return null;
    throw new PageError(page.markers < 4 ? `לא רואים את כל הדף. ${RETAKE}` : `הדף לא ברור בתמונה. יש ליישר אותו על משטח. ${RETAKE}`);
  }
  const clean = await makeClean(image, page.map, img.width);
  onClean(clean.jpeg);
  const exerciseIds = getExercises(page.id);
  const flat = darkest(clean.data, { ...clean, channels: 3 });

  const g = geometry(exerciseIds.length, page.layout);
  const lines = [...Object.values(g.header), ...g.rows].map((line) => {
    const circles = darkness(flat, clean.map, line);
    // Most circles are empty, so the middle one is what "empty" looks like in this row.
    const empty = circles.map((c) => c.level).sort((a, b) => a - b)[Math.floor(circles.length / 2)];
    return { circles, r: line.r, levels: circles.map((c) => c.level - empty) };
  });
  const [tens, ones, judge, round, ...rows] = lines;
  /** What to outline for the admin: the circles with something in them, or the whole row. In parts of the picture. */
  const outline = ({ circles, r, levels }) => {
    const box = (list) => {
      const pad = r * (clean.map(1, 0)[0] - clean.map(0, 0)[0]) * 1.9;
      const us = list.map((c) => c.u), vs = list.map((c) => c.v);
      return [(Math.min(...us) - pad) / clean.width, (Math.min(...vs) - pad) / clean.height, (Math.max(...us) + pad) / clean.width, (Math.max(...vs) + pad) / clean.height]
        .map((n) => Math.round(n * 1e4) / 1e4);
    };
    const seen = circles.filter((_, i) => levels[i] >= TRACE);
    return seen.length ? seen.map((c) => box([c])) : [box(circles)];
  };

  const t = choose(tens.levels), o = choose(ones.levels), j = choose(judge.levels), r = choose(round.levels);
  const unsure = [[tens, t.unclear || t.several], [ones, o.unclear || o.index === null], [judge, j.unclear || j.index === null], [round, r.unclear || r.index === null]]
    .flatMap(([line, look]) => (look ? outline(line) : []));
  const marks = rows.map((line, i) => {
    const whole = choose(line.levels.slice(0, 11));
    const half = line.levels[11];
    const weakHalf = half >= TRACE && half < FILLED;
    // A weak half counts only if it was filled about as firmly as the mark itself.
    const plusHalf = half >= FILLED || (weakHalf && whole.index !== null && half >= line.levels[whole.index] / 2);
    const mark = {
      exerciseId: exerciseIds[i],
      mark: whole.index === null ? null : whole.index + (plusHalf ? 0.5 : 0),
      unclear: !!whole.unclear || weakHalf,
      several: !!whole.several,
      ...(whole.second !== undefined && { second: whole.second }),
      ...(weakHalf && { weakHalf: plusHalf ? 'counted' : 'left out' }),
    };
    if (mark.unclear || mark.mark === null) unsure.push(...outline(line));
    return mark;
  });
  return {
    competitor: { number: t.several || o.index === null ? null : (t.index ?? 0) * 10 + o.index, unclear: !!(t.unclear || o.unclear) },
    judge: { number: j.index === null ? null : j.index + 1, unclear: !!j.unclear },
    round: { number: r.index === null ? null : r.index + 1, unclear: !!r.unclear },
    marks,
    unsure,
  };
}
