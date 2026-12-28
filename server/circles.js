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

/**
 * How far a side mark is from where it should be. Corrects for paper that is not flat. On paper that curls a lot, only
 * part of the mark is in the first place looked at, so the place follows the mark until all of it is seen.
 */
function tickOffset(img, map, x, y) {
  const [px, py] = map(x, y);
  const scale = Math.hypot(...map(x + 1, y).map((c, i) => c - [px, py][i]));
  const half = Math.round(9 * scale);
  const expected = (TICK.size * scale) ** 2;
  let found = null, ox = 0, oy = 0;
  for (let turn = 0; turn < 5; turn++) {
    const at = (dx, dy) => pixel(img, [px + ox + dx, py + oy + dy]);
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
    if (high - low <= 50 || n < expected * 0.2 || n >= expected * 1.8) return found;
    ox += sx / n; oy += sy / n;
    if (Math.hypot(ox, oy) > 14 * scale) return found; // too far to be this mark
    if (n > expected * 0.5) found = [ox, oy];
    if (Math.hypot(sx / n, sy / n) < 0.3) break;
  }
  return found;
}

// Points on a printed circle, and just outside it at the sides and below (the number is above).
const RING = row(0, Math.PI / 8, 16).map((a) => [Math.cos(a), Math.sin(a)]);
const AROUND = RING.filter(([, dy]) => dy > -0.1);
/**
 * Paper that curls can move the middle of a row while its side marks stay in place, and small circles are easily
 * missed. Finds how far (in points, down and sideways) each place in the row moved: a shift and a bow in each direction.
 */
function followRow(at, xs, y, r) {
  const move = ([shift, bow]) => (x) => shift + bow * 4 * across(x) * (1 - across(x));
  const score = (down, side) => {
    const [dy0, dx0] = [move(down), move(side)];
    let sum = -[...down, ...side].reduce((n, v) => n + Math.abs(v), 0) * 0.3; // when in doubt, flat
    for (const x of xs) {
      const cx = x + dx0(x), cy = y + dy0(x);
      let ring = 0, around = 0;
      for (const [dx, dy] of RING) ring += at(x, cx + dx * r, cy + dy * r);
      for (const [dx, dy] of AROUND) around += at(x, cx + dx * r * 1.5, cy + dy * r * 1.5);
      sum += Math.min(around / AROUND.length - ring / RING.length, 60); // a filled circle counts no more than an empty one
    }
    return sum;
  };
  const pick = (list) => list.map((c) => ({ c, n: score(...c) })).reduce((a, b) => (b.n > a.n ? b : a)).c;
  const steps = (from, to, step) => row(from, step, Math.round((to - from) / step) + 1);
  const pairs = (shifts, bows) => shifts.flatMap((s) => bows.map((b) => [s, b]));
  // Both directions together first, in large steps: one alone can end up on the printed numbers above the circles.
  const sides = pairs([0], steps(-4, 4, 2));
  let [down, side] = pick(pairs(steps(-1, 1, 1), steps(-8, 8, 1)).flatMap((d) => sides.map((s) => [d, s])));
  // Then each on its own, in small steps.
  side = pick(pairs(steps(-1.5, 1.5, 0.5), steps(-4, 4, 0.5)).map((s) => [down, s]))[1];
  down = pick(pairs(steps(-1.5, 1.5, 0.5), steps(-8, 8, 0.5)).map((d) => [d, side]))[0];
  return { down: move(down), side: move(side) };
}
/** The last bit: puts one circle exactly on its printed ring, up to half a radius away. Real paper is never quite even. */
function settle(at, x, px, y, r) {
  let best = { score: -Infinity };
  for (let sy = -0.5; sy <= 0.5; sy += 0.125) for (let sx = -0.5; sx <= 0.5; sx += 0.125) {
    const cx = px + sx * r, cy = y + sy * r;
    let ring = 0, around = 0;
    for (const [dx, dy] of RING) ring += at(x, cx + dx * r, cy + dy * r);
    for (const [dx, dy] of AROUND) around += at(x, cx + dx * r * 1.5, cy + dy * r * 1.5);
    const score = around / AROUND.length - ring / RING.length - Math.hypot(sx, sy) * 20; // when in doubt, stay
    if (score > best.score) best = { score, at: [cx, cy] };
  }
  return best.at;
}
const across = (x) => (x - TICK.x[0]) / (TICK.x[1] - TICK.x[0]);

// The area sampled around each circle, in parts of its radius.
const REACH = 2.1, STEP = 0.15;
const SPOTS = [];
for (let dy = -REACH; dy <= REACH + 0.01; dy += STEP) for (let dx = -REACH; dx <= REACH + 0.01; dx += STEP) SPOTS.push([dx, dy]);
const within = (cx, cy, radius) => SPOTS.flatMap(([dx, dy], i) => (Math.hypot(dx - cx, dy - cy) < radius ? [i] : []));
// The hand does not hit the middle exactly, so the best of a few places is used.
const INSIDE = [-0.3, 0, 0.3].flatMap((cy) => [-0.3, 0, 0.3].map((cx) => within(cx, cy, 0.74)));
// Just outside, at the sides and below: a filled circle stops here, a stain goes on. The number is above.
const OUTSIDE = SPOTS.flatMap(([dx, dy], i) => { const d = Math.hypot(dx, dy); return d > 1.45 && d < 2 && dy > -0.2 ? [i] : []; });
const mean = (list, at) => list.reduce((sum, i) => sum + at[i], 0) / list.length;

/**
 * What was added by hand in each circle of a row. The circles of a row are printed alike and most are empty, so the
 * usual look of the row is taken away from each; the printed ring, blur and paper colour go with it.
 * level: how dark, 0 to 1. cover: how much of the circle has ink on it. around: how dark it is just outside.
 * `band` gives the outline of a strip of the page here, for showing it to the admin.
 */
function inkIn(img, map, { x: xs, y, r, small }) {
  const left = tickOffset(img, map, TICK.x[0], y), right = tickOffset(img, map, TICK.x[1], y);
  const a = left ?? right ?? [0, 0], b = right ?? left ?? [0, 0];
  /** Where a page point that belongs to the circle at x is in the photo. */
  const place = (x, px, py) => {
    const [u, v] = map(px, py);
    const t = across(x);
    return [u + a[0] + (b[0] - a[0]) * t, v + a[1] + (b[1] - a[1]) * t];
  };
  const at = (x, px, py) => {
    return pixel(img, place(x, px, py));
  };
  const { down, side } = small ? followRow(at, xs, y, r) : { down: () => 0, side: () => 0 };
  /** The strip from x0 to x1 and from y0 to y1 as the paper really lies: points around it, in parts of the picture. */
  const band = (x0, x1, y0, y1) => {
    const edge = row(x0, (x1 - x0) / 6, 7).map((x) => [x, down(x)]);
    return [...edge.map(([x, d]) => place(x, x, y0 + d)), ...edge.reverse().map(([x, d]) => place(x, x, y1 + d))]
      .map(([u, v]) => [u / img.width, v / img.height].map((n) => Math.round(n * 1e4) / 1e4));
  };
  const seen = xs.map((x) => {
    const [cx, cy] = settle(at, x, x + side(x), y + down(x), r);
    const values = SPOTS.map(([dx, dy]) => at(x, cx + dx * r, cy + dy * r));
    const paper = Math.max([...values].sort((p, q) => p - q)[Math.floor(values.length * 0.9)], 1);
    return values.map((v) => Math.max(0, 1 - v / paper));
  });
  const usual = SPOTS.map((_, i) => seen.map((s) => s[i]).sort((p, q) => p - q)[Math.floor(xs.length / 2)]);
  const circles = seen.map((s) => {
    const ink = s.map((v, i) => v - usual[i]);
    const place = INSIDE.reduce((best, list) => (mean(list, ink) > mean(best, ink) + 0.01 ? list : best), INSIDE[4]);
    const level = mean(place, ink);
    const enough = Math.min(Math.max(level / 2, 0.04), 0.12);
    const found = { level, cover: place.filter((i) => ink[i] > enough).length / place.length, around: mean(OUTSIDE, ink) };
    return { ...found, kind: judgeInk(found, small) };
  });
  return { circles, band };
}

// Limits, from the test photos: quick and careless filling is at least 0.28 dark and covers 0.7 of a small circle; empty
// circles stay below 0.05, and below 0.09 on real, uneven paper. Ticks, crosses, dots and lines cover less, and stains and weak marks are lighter.
const DARK = 0.24;
const FAINT = 0.12; // next to a filled circle: worth a look, for example a mark that was rubbed out
const TRACE = 0.09;
/** 'full': certainly a filled circle. 'weak': something is there, for the admin to check. null: nothing, or only a stain. */
function judgeInk({ level, cover, around }, small) {
  if (level >= DARK) return cover >= (small ? 0.7 : 0.5) && around < level / 2 ? 'full' : 'weak';
  return level >= TRACE && cover >= 0.28 && around < level * 0.15 ? 'weak' : null;
}
/** Which one circle of a row is filled. `second`: another circle that has something in it. */
function choose(row) {
  const [top, next] = row.map((c, i) => ({ ...c, i })).filter((c) => c.kind).sort((a, b) => b.level - a.level);
  if (!top) return { index: null };
  if (next?.kind === 'full') return { index: null, several: true };
  if (top.kind === 'full') return next?.level >= FAINT ? { index: top.i, unclear: true, second: next.i } : { index: top.i };
  if (!next) return { index: top.i, unclear: true };
  // Two weak marks: only if one clearly stands out.
  return next.level <= top.level / 2 ? { index: top.i, unclear: true, second: next.i } : { index: null, several: true };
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
  const [tens, ones, judge, round, ...rows] = [...Object.values(g.header), ...g.rows].map((line) => inkIn(flat, clean.map, line));
  const t = choose(tens.circles), o = choose(ones.circles), j = choose(judge.circles), r = choose(round.circles);
  const marks = rows.map(({ circles: row, band }, i) => {
    const top = g.top + i * g.rowHeight;
    const whole = choose(row.slice(0, 11));
    const half = row[11];
    const weakHalf = half.kind === 'weak';
    // A weak half counts only if it was filled about as firmly as the mark itself.
    const plusHalf = half.kind === 'full' || (weakHalf && whole.index !== null && half.level >= row[whole.index].level / 2);
    const tooHigh = whole.index === 10 && plusHalf; // 10 and also a half: read well, but not a mark
    const unsure = whole.index === null || whole.unclear || weakHalf || tooHigh;
    return {
      exerciseId: exerciseIds[i],
      mark: whole.index === null ? null : whole.index + (plusHalf ? 0.5 : 0),
      unclear: !!whole.unclear || weakHalf,
      several: !!whole.several,
      ...(unsure && { band: band(56, 539, top, top + g.rowHeight) }),
      ...(whole.second !== undefined && { second: whole.second }),
      ...(weakHalf && { weakHalf: plusHalf ? 'counted' : 'left out' }),
    };
  });
  return {
    competitor: { number: t.several || o.index === null ? null : (t.index ?? 0) * 10 + o.index, unclear: !!(t.unclear || o.unclear) },
    judge: { number: j.index === null ? null : j.index + 1, unclear: !!j.unclear },
    round: { number: r.index === null ? null : r.index + 1, unclear: !!r.unclear },
    // The parts of the page these three are read from.
    bands: { competitor: tens.band(300, 545, 112, 155), judge: judge.band(50, 298, 112, 133), round: round.band(50, 298, 134, 155) },
    marks,
  };
}
