// A clean picture of a photographed page: upright, straight, cropped to the paper, with shadows removed.
// The marks are read from this picture (see circles.js), and the admin sees the same one.
import sharp from 'sharp';

const SCALE = 2.4; // pixels per PDF point
const TRIM = 10; // points cut from each side, so nothing from outside the paper shows
const WIDTH = Math.round((595.28 - 2 * TRIM) * SCALE);
const HEIGHT = Math.round((841.89 - 2 * TRIM) * SCALE);

/** The photo flattened to a straight page, as RGB. */
function flatten({ data, info: { width, height } }, map) {
  const out = new Uint8Array(WIDTH * HEIGHT * 3);
  for (let y = 0, o = 0; y < HEIGHT; y++) for (let x = 0; x < WIDTH; x++, o += 3) {
    const [u, v] = map(TRIM + x / SCALE, TRIM + y / SCALE);
    const a = Math.min(Math.max(u, 0), width - 1.001), b = Math.min(Math.max(v, 0), height - 1.001);
    const i = (Math.floor(b) * width + Math.floor(a)) * 3, down = width * 3;
    const fu = a % 1, fv = b % 1;
    for (let c = 0; c < 3; c++) {
      out[o + c] = (data[i + c] * (1 - fu) + data[i + 3 + c] * fu) * (1 - fv) + (data[i + down + c] * (1 - fu) + data[i + down + 3 + c] * fu) * fv;
    }
  }
  return out;
}

/** Each value replaced by the largest (or smallest) one within `reach` tiles. */
function spread(grid, cols, rows, reach, pick) {
  return grid.map((_, i) => {
    const cx = i % cols, cy = Math.floor(i / cols);
    let best = grid[i];
    for (let y = Math.max(0, cy - reach); y <= Math.min(rows - 1, cy + reach); y++)
      for (let x = Math.max(0, cx - reach); x <= Math.min(cols - 1, cx + reach); x++) best = pick(best, grid[y * cols + x]);
    return best;
  });
}

/** Makes the paper white everywhere, whatever the light was. Changes `page` in place. */
function removeShadow(page) {
  const tile = 20;
  const cols = Math.ceil(WIDTH / tile), rows = Math.ceil(HEIGHT / tile);
  for (let c = 0; c < 3; c++) {
    // How bright the paper is in each tile. Print and marks smaller than a few tiles are then filled in from around them.
    let light = Array.from({ length: cols * rows }, (_, i) => {
      const x0 = (i % cols) * tile, y0 = Math.floor(i / cols) * tile, seen = [];
      for (let y = y0; y < Math.min(HEIGHT, y0 + tile); y += 2) for (let x = x0; x < Math.min(WIDTH, x0 + tile); x += 2) seen.push(page[(y * WIDTH + x) * 3 + c]);
      return seen.sort((a, b) => a - b)[Math.floor(seen.length * 0.8)];
    });
    light = spread(spread(light, cols, rows, 2, Math.max), cols, rows, 2, Math.min);
    const at = (x, y) => light[Math.min(rows - 1, Math.max(0, y)) * cols + Math.min(cols - 1, Math.max(0, x))];
    for (let y = 0; y < HEIGHT; y++) {
      const v = y / tile - 0.5, v0 = Math.floor(v), fv = v - v0;
      for (let x = 0; x < WIDTH; x++) {
        const u = x / tile - 0.5, u0 = Math.floor(u), fu = u - u0;
        const paper = (at(u0, v0) * (1 - fu) + at(u0 + 1, v0) * fu) * (1 - fv) + (at(u0, v0 + 1) * (1 - fu) + at(u0 + 1, v0 + 1) * fu) * fv;
        const i = (y * WIDTH + x) * 3 + c;
        // Only what is almost as bright as the paper turns white, so a weak mark can still be seen.
        page[i] = Math.max(0, Math.min(255, ((page[i] / Math.max(paper, 1) - 0.12) / 0.82) * 255));
      }
    }
  }
}

/**
 * Flattens and cleans a photo. `map` takes page points to pixels of the photo when it is `width` pixels wide.
 * Returns the picture as a JPEG, its RGB pixels, and where a page point is in it.
 */
export async function makeClean(image, map, width) {
  const photo = await sharp(image).rotate().flatten({ background: '#fff' }).toColourspace('srgb').removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const k = photo.info.width / width;
  const data = flatten(photo, (x, y) => map(x, y).map((p) => (p + 0.5) * k - 0.5));
  removeShadow(data);
  const jpeg = await sharp(data, { raw: { width: WIDTH, height: HEIGHT, channels: 3 } }).jpeg({ quality: 85 }).toBuffer();
  return { jpeg, data, width: WIDTH, height: HEIGHT, map: (x, y) => [(x - TRIM) * SCALE, (y - TRIM) * SCALE] };
}
