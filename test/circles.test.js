import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import sharp from 'sharp';
import { PageError, readCircles } from '../server/circles.js';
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
test('circles: empty and double answers are reported, never guessed', async () => {
  const r = await read(await photo(PAGE, { ...answers, competitor: null, judge: null, marks: marks.with(0, null), extra: [[3, 9]] }));
  assert.equal(r.competitor.number, null);
  assert.equal(r.judge.number, null);
  assert.deepEqual([r.marks[0].mark, r.marks[0].several], [null, false]);
  assert.deepEqual([r.marks[3].mark, r.marks[3].several], [null, true]);
  assert.equal(r.marks[4].mark, 5.5);
});
test('circles: cut-off, unknown and other pages', async () => {
  const good = await photo(PAGE, answers);
  const cut = await sharp(good).extract({ left: 0, top: 0, width: 1500, height: 1500 }).toBuffer();
  await assert.rejects(read(cut), PageError);
  await assert.rejects(readCircles(good, () => { throw new PageError('other'); }), PageError);
  assert.equal(await read(await sharp({ create: { width: 800, height: 1000, channels: 3, background: '#eee' } }).jpeg().toBuffer()), null);
  assert.equal(await read(Buffer.from('not a picture')), null);
});
