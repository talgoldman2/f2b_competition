import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import sharp from 'sharp';
import { PageError, cleanPage, geometry, readCircles } from '../server/circles.js';
import { photo } from './photo.js';

// Page code 7, 15 exercises. The older page has large circles; it is no longer printed but must still be read.
const PAGE = readFileSync(new URL('./fixtures/small-circle-page.png', import.meta.url));
const OLD_PAGE = readFileSync(new URL('./fixtures/circle-page.png', import.meta.url));
const marks = [7.5, 0, 10, 6, 5.5, 8, 9.5, 0.5, 1, 2.5, 3, 4.5, 7, 8.5, 9];
const answers = { competitor: 12, judge: 10, round: 3, marks };
const ids = marks.map((_, i) => 100 + i);
const read = (image) => readCircles(image, (id) => { assert.equal(id, 7); return ids; });

const looks = {
  'straight photo': {},
  'sideways and tilted': { turn: 1, tilt: 0.1 },
  'upside down with a strong shadow': { turn: 2, shadow: 0.6 },
  'blurry, noisy and pencil': { blur: 2, noise: 15, pen: '#777' },
  'small photo of slightly bent paper': { width: 1000, height: 1333, bend: 0.005 },
};
const cases = [
  ...Object.entries(looks).map(([name, look]) => [name, PAGE, look]),
  ['filled quickly, in pencil', PAGE, { strokes: 4, pen: '#777', blur: 1.5 }],
  ['curled paper', PAGE, { bend: 0.01 }],
  ...Object.entries(looks).map(([name, look]) => [`older page, ${name}`, OLD_PAGE, { ...look, layout: 1 }]),
];
for (const [name, page, look] of cases) {
  test(`circles: ${name}`, async () => {
    const r = await read(await photo(page, answers, look));
    assert.deepEqual([r.competitor.number, r.judge.number, r.round.number], [12, 10, 3]);
    assert.deepEqual(r.marks.map((m) => m.mark), marks);
    assert.deepEqual(r.marks.map((m) => m.exerciseId), ids);
  });
}
// The circles move sideways off their places. That must not make the empty ones look like weak marks.
test('circles: paper curled sideways', async () => {
  for (const curl of [-0.008, 0.008]) {
    const r = await read(await photo(PAGE, answers, { curl, bend: 0.004 }));
    assert.deepEqual(r.marks.map((m) => m.mark), marks);
    assert.deepEqual(r.marks.filter((m) => m.unclear), []);
  }
});
// Here the marks at the side of the page move further than the reader first looks.
test('circles: one edge of the paper lifted', async () => {
  for (const lift of [-0.024, 0.024]) {
    const r = await read(await photo(PAGE, answers, { lift, tilt: 0.02 }));
    assert.deepEqual(r.marks.map((m) => m.mark), marks);
    assert.deepEqual(r.marks.filter((m) => m.unclear), []);
  }
});
test('circles: empty and double answers are reported, never guessed', async () => {
  const r = await read(await photo(PAGE, { ...answers, competitor: null, judge: null, marks: marks.with(0, null), extra: [[3, 9]] }));
  assert.equal(r.competitor.number, null);
  assert.equal(r.judge.number, null);
  assert.deepEqual([r.marks[0].mark, r.marks[0].several], [null, false]);
  assert.deepEqual([r.marks[3].mark, r.marks[3].several], [null, true]);
  assert.equal(r.marks[4].mark, 5.5);
});
test('circles: weak marks are suggested, but always for the admin to check', async () => {
  const r = await read(await photo(PAGE, answers, { pen: '#d6d6d6', shadow: 0.5, tilt: 0.1 }));
  assert.deepEqual(r.marks.map((m) => m.mark), marks);
  assert.ok(r.marks.every((m) => m.unclear));
  // A rubbed-out mark next to a firm one, and a trace in the half circle.
  const two = await read(await photo(PAGE, { ...answers, extra: [[3, 9], [5, 11]] }, { extraPen: '#c8c8c8' }));
  assert.deepEqual([two.marks[3].mark, two.marks[3].unclear, two.marks[3].second], [6, true, 9]);
  assert.deepEqual([two.marks[5].mark, two.marks[5].unclear, two.marks[5].weakHalf], [8, true, 'left out']);
  assert.equal(two.marks.filter((m) => m.unclear).length, 2);
  // Only those rows get a strip to highlight, across the whole table and one below the other.
  assert.deepEqual(two.marks.flatMap((m, i) => (m.band ? [i] : [])), [3, 5]);
  const [upper, lower] = [two.marks[3].band, two.marks[5].band].map((band) => band.map(([, y]) => y));
  assert.ok(Math.max(...upper) < Math.min(...lower));
  assert.ok(two.marks[3].band.some(([x]) => x < 0.09) && two.marks[3].band.some(([x]) => x > 0.91));
});
test('circles: ticks, lines and stains are never taken for a filled circle', async () => {
  const g = geometry(15);
  const at = (row, i) => [g.rows[row].x[i], g.rows[row].y];
  const [tx, ty] = at(0, 7), [lx, ly] = at(1, 4), [sx, sy] = at(2, 5), [cx, cy] = at(3, 6);
  const drawing = `<g fill="none" stroke="#1b2f8a" stroke-width="1.1"><path d="M${tx - 4},${ty}l3,3l6,-8"/><path d="M${lx - 4},${ly + 4}l8,-8"/></g>
    <radialGradient id="stain"><stop offset="0" stop-color="#555" stop-opacity=".35"/><stop offset="1" stop-color="#555" stop-opacity="0"/></radialGradient>
    <ellipse cx="${sx}" cy="${sy}" rx="20" ry="13" fill="url(#stain)"/><ellipse cx="${cx + 40}" cy="${cy}" rx="20" ry="13" fill="url(#stain)"/>`;
  const r = await read(await photo(PAGE, { ...answers, marks: marks.map((m, i) => (i < 3 ? null : m)) }, { drawing, shadow: 0.5, tilt: 0.08 }));
  assert.deepEqual([r.marks[0].mark, r.marks[0].unclear], [7, true]);
  assert.deepEqual([r.marks[1].mark, r.marks[1].unclear], [4, true]);
  assert.equal(r.marks[2].mark, null);
  assert.deepEqual(r.marks.slice(3).map((m) => [m.mark, m.unclear]), marks.slice(3).map((m) => [m, false]));
});
test('circles: cut-off, unknown and other pages', async () => {
  const good = await photo(PAGE, answers);
  const cut = await sharp(good).extract({ left: 0, top: 0, width: 1500, height: 1500 }).toBuffer();
  await assert.rejects(read(cut), PageError);
  await assert.rejects(readCircles(good, () => { throw new PageError('other'); }), PageError);
  assert.equal(await read(await sharp({ create: { width: 800, height: 1000, channels: 3, background: '#eee' } }).jpeg().toBuffer()), null);
  assert.equal(await read(Buffer.from('not a picture')), null);
});
test('clean page: upright, cropped and without shadow, however the photo was taken', async () => {
  const whole = await sharp(PAGE).flatten({ background: '#fff' }).resize({ width: 595, height: 842, fit: 'fill' })
    .extract({ left: 10, top: 10, width: 575, height: 822 }).blur(2).greyscale().raw().toBuffer();
  for (const look of [{}, { turn: 1, tilt: 0.1 }, { turn: 2, shadow: 0.6 }, { turn: 3, width: 1000, height: 1333 }]) {
    const page = await cleanPage(await photo(PAGE, { ...answers, competitor: null, judge: null, round: null, marks: Array(15).fill(null) }, look));
    const seen = await sharp(page).resize({ width: 575, height: 822, fit: 'fill' }).blur(2).greyscale().raw().toBuffer();
    let off = 0;
    for (let i = 0; i < seen.length; i++) off += Math.abs(seen[i] - whole[i]);
    assert.ok(off / seen.length < 6, `${JSON.stringify(look)}: ${off / seen.length}`);
  }
  const desk = await sharp({ create: { width: 800, height: 1000, channels: 3, background: '#eee' } }).jpeg().toBuffer();
  assert.equal(await cleanPage(desk), null);
});
