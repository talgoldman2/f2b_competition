// Pure scoring rules. No database access here, so the rules are easy to test and change.

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;

/** One judge's score for one flight: the sum of mark x K over the exercises. */
export function flightScore(marks, exercises) {
  return exercises.reduce((sum, e) => sum + (marks[e.id] ?? 0) * e.k, 0);
}

/** A round is the average of all judges' scores for that flight. There is no score until every judge's page is approved. */
export function roundScore(judgeScores, judgeCount) {
  return judgeScores.length && judgeScores.length >= judgeCount ? mean(judgeScores) : null;
}

/**
 * Final score from the round scores (null = not flown yet).
 *   1 round  -> that round
 *   2 rounds -> the average
 *   3+       -> the average of the two highest
 * While a competition is live, only rounds with a score are used. Once it is
 * finished, a round without a score counts as 0, so skipping never helps.
 */
export function finalScore(rounds, { finished = false } = {}) {
  if (rounds.every((r) => r === null)) return { score: null, counted: [] };
  const usable = rounds
    .map((score, i) => ({ round: i + 1, score: score ?? (finished ? 0 : null) }))
    .filter((r) => r.score !== null);
  const best =
    usable.length <= 2 ? usable : [...usable].sort((a, b) => b.score - a.score || a.round - b.round).slice(0, 2);
  return {
    score: mean(best.map((r) => r.score)),
    counted: best.map((r) => r.round).sort((a, b) => a - b),
  };
}

/** Sort by final score and give equal scores the same place (1, 2, 2, 4). */
export function rank(rows) {
  const key = (r) => (r.final === null ? -1 : Math.round(r.final * 1000));
  const sorted = [...rows].sort((a, b) => key(b) - key(a) || a.name.localeCompare(b.name, 'he'));
  sorted.forEach((row, i) => {
    if (row.final === null) row.place = null;
    else row.place = i > 0 && key(sorted[i - 1]) === key(row) ? sorted[i - 1].place : i + 1;
  });
  return sorted;
}
