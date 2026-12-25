import assert from 'node:assert/strict';
import test from 'node:test';
import { finalScore, flightScore, rank, roundScore } from '../server/scoring.js';

test('flight score is the sum of mark x K', () => {
  assert.equal(flightScore({ 1: 7.5, 2: 8 }, [{ id: 1, k: 2 }, { id: 2, k: 10 }]), 95);
});
test('round score is the average of the judges', () => {
  assert.equal(roundScore([900, 1000, 1100], 3), 1000);
  assert.equal(roundScore([900, 1000], 3), null); // a judge is still missing
  assert.equal(roundScore([], 3), null);
});
test('one, two and three rounds', () => {
  assert.equal(finalScore([800]).score, 800);
  assert.equal(finalScore([800, 900]).score, 850);
  assert.deepEqual(finalScore([800, 1000, 900]), { score: 950, counted: [2, 3] });
});
test('a missing round is ignored while live and counts 0 when finished', () => {
  assert.equal(finalScore([800, null]).score, 800);
  assert.equal(finalScore([800, null], { finished: true }).score, 400);
  assert.equal(finalScore([800, null, 900], { finished: true }).score, 850);
  assert.equal(finalScore([null, null], { finished: true }).score, null);
});
test('equal scores share a place, no score has no place', () => {
  const rows = rank([{ name: 'D', final: null }, { name: 'C', final: 5 }, { name: 'B', final: 9 }, { name: 'A', final: 9 }]);
  assert.deepEqual(rows.map((r) => [r.name, r.place]), [['A', 1], ['B', 1], ['C', 3], ['D', null]]);
});
