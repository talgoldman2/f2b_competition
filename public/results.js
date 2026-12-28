import { api, h, hero, joined, show, showDate, showScore } from './lib.js';

let stream;
const table = h('div', { class: 'board' });
const title = h('div', { class: 'title' });
let before = new Map(); // final scores already on screen, to light up the ones that change
const status = h('span', { class: 'live' });

function render(data) {
  const { competition: c, rows, judgeCount, maxScore } = data;
  const finished = c.status === 'finished';
  status.className = finished ? 'live done' : 'live on';
  status.textContent = finished ? 'תוצאות סופיות' : 'מתעדכן בזמן אמת';
  const nth = Array.from({ length: c.rounds }, (_, i) => i + 1);
  const leader = rows[0]?.final;
  const last = Math.min(...rows.filter((r) => r.final !== null).map((r) => r.final));
  title.replaceChildren(h('h1', {}, h('bdi', {}, c.name)), h('p', { class: 'muted' }, joined(c.location, showDate(c.date), judgeCount === 1 ? 'שופט אחד' : `${judgeCount} שופטים`, `ניקוד מרבי ${maxScore}`)));
  table.replaceChildren(
    rows.length > 0 && leader === null ? h('p', { class: 'card soon' }, 'הניקוד של כל סבב יופיע כאן אחרי אישור הדפים של כל השופטים.') : '',
    rows.length === 0 ? h('p', { class: 'card empty' }, 'עדיין לא נוספו מתחרים.') :
    h('div', { class: 'scroll' }, h('table', { class: `results r${c.rounds}${before.size ? '' : ' takeoff'}` },
      h('thead', {}, h('tr', {}, h('th', {}, h('abbr', { title: 'מקום' }, '#')), h('th', { class: 'name' }, 'מתחרה'),
        nth.map((n) => h('th', { class: 'num' }, `סבב ${n}`)), h('th', { class: 'num' }, finished ? 'סופי' : 'ניקוד'))),
      h('tbody', {}, rows.map((r) => h('tr', { class: [r.place && r.place <= 3 && `p${r.place}`, before.has(r.id) && before.get(r.id) !== r.final && 'changed'].filter(Boolean).join(' ') },
        h('td', { class: 'place' }, h('span', {}, r.place ?? '–')),
        h('td', { class: 'name' }, h('bdi', {}, r.name), r.final !== null && flight(r.final, leader, last)),
        r.rounds.map((x, i) => {
          const dropped = x.score !== null && !r.counted.includes(i + 1);
          const chosen = c.rounds >= 3 && r.counted.includes(i + 1);
          const waiting = x.score === null && x.judges > 0 && !chosen;
          return h('td', { class: `num${dropped ? ' dropped' : ''}${waiting ? ' waiting' : ''}${chosen ? ' chosen' : ''}`, 'data-round': `סבב ${i + 1}`, title: dropped ? 'לא נספר: רק שני הסבבים הטובים נספרים' : chosen ? 'נבחר לחישוב' : null },
            h('span', {}, waiting ? 'ממתין' : showScore(chosen ? x.score ?? 0 : x.score)), waiting && h('small', {}, `${x.judges} מתוך ${judgeCount} שופטים`));
        }),
        h('td', { class: 'num final' }, h('span', {}, showScore(r.final)),
          r.final !== null && r.final < leader && h('small', {}, h('bdi', { dir: 'ltr', title: 'פער מהמקום הראשון' }, `−${(leader - r.final).toFixed(2)}`)))))))),
    h('p', { class: 'muted note' }, (c.rounds >= 3
      ? 'הניקוד בכל סבב הוא ממוצע כל השופטים. הניקוד הסופי הוא ממוצע שני הסבבים הטובים. עיגול מלא ליד סבב: נבחר לחישוב. עיגול ריק: לא נספר.'
      : c.rounds === 2 ? 'הניקוד בכל סבב הוא ממוצע כל השופטים. הניקוד הסופי הוא ממוצע שני הסבבים.' : 'הניקוד הוא ממוצע כל השופטים.')
      + ' ציון של סבב מתפרסם רק אחרי אישור הדפים של כל השופטים.' + (leader ? ' המרחק בין המטוסים מראה את הפער בניקוד.' : '')),
  );
  before = new Map(rows.map((r) => [r.id, r.final]));
}

/**
 * A plane on its two control lines. The leader's lines are the longest, and the others fall short by their gap in
 * points. The numbers beside it say the same, so screen readers skip this.
 */
function flight(score, leader, last) {
  const el = h('div', { class: 'flight', 'aria-hidden': 'true' });
  const widest = Math.max(leader - last, leader * 0.05); // a tiny gap must not look like a large one
  el.style.setProperty('--out', `${100 - 65 * Math.min(1, (leader - score) / widest)}%`);
  return el;
}

function open(id) {
  stream?.close();
  before = new Map();
  table.replaceChildren(h('p', { class: 'muted' }, 'טוען…'));
  history.replaceState(null, '', `?c=${id}`);
  stream = new EventSource(`/api/results/${id}/live`);
  stream.onmessage = (e) => render(JSON.parse(e.data));
  stream.onerror = () => { status.className = 'live off'; status.textContent = 'מתחבר מחדש…'; };
  stream.addEventListener('gone', () => { stream.close(); start(); });
}

async function start() {
  try {
    const list = await api('GET', '/results');
    if (!list.length) return show(hero(h('h1', {}, 'תוצאות')), h('div', { class: 'card empty' }, h('h2', {}, 'אין עדיין תחרויות'), h('p', { class: 'muted' }, 'התוצאות יופיעו כאן כשתתחיל תחרות.')));
    const wanted = Number(new URLSearchParams(location.search).get('c'));
    const current = list.find((c) => c.id === wanted) ?? list.find((c) => c.status === 'live') ?? list[0];
    const select = h('select', { id: 'comp', onchange: (e) => open(e.target.value) },
      list.map((c) => h('option', { value: c.id }, `${c.name} (${showDate(c.date)})`)));
    select.value = current.id;
    show(hero(h('div', { class: 'picker' }, list.length > 1 && h('label', { for: 'comp' }, 'תחרות'), list.length > 1 && select, status), title), table);
    open(current.id);
  } catch (err) {
    show(h('div', { class: 'card empty' }, h('p', {}, err.message), h('button', { onclick: start }, 'ניסיון נוסף')));
  }
}
start();
