import { api, calm, h, hero, joined, show, showDate, showScore } from './lib.js';

let stream;
const table = h('div', { class: 'board' });
const stage = h('div');
const title = h('div', { class: 'title' });
let before = new Map(); // final scores already on screen, to light up the ones that change
let shown = ''; // who stands on the podium, which rises again when that changes
const top3 = (rows) => rows.filter((r) => r.place).slice(0, 3).map((r) => r.id).join();
const status = h('span', { class: 'live' });

/** When the order changes, every row slides from its old place to its new one, and a new score counts up to its value. */
function move(rows, tops) {
  if (calm()) return;
  for (const r of rows) {
    const row = table.querySelector(`[data-id="${r.id}"]`);
    const by = tops.get(r.id) - row.getBoundingClientRect().top;
    if (Math.abs(by) > 2) row.animate([{ transform: `translateY(${by}px)`, position: 'relative', zIndex: by > 0 ? 1 : 0 }, { position: 'relative', zIndex: by > 0 ? 1 : 0 }], // the one that climbs passes over the others
      { duration: 1500, easing: 'cubic-bezier(.3, .7, .2, 1)' });
    const from = before.get(r.id);
    if (from === undefined || r.final === null || from === r.final) continue;
    const cell = row.querySelector('.final span');
    const began = performance.now();
    const count = (now) => {
      const part = Math.min(1, Math.max(0, now - began) / 2000);
      cell.textContent = showScore(from + (r.final - from) * (1 - (1 - part) ** 3));
      if (part < 1 && cell.isConnected) requestAnimationFrame(count);
    };
    requestAnimationFrame(count);
  }
}

function render(data) {
  const { competition: c, rows, judgeCount, maxScore } = data;
  const finished = c.status === 'finished';
  status.className = finished ? 'live done' : 'live on';
  status.textContent = finished ? 'תוצאות סופיות' : 'מתעדכן בזמן אמת';
  const nth = Array.from({ length: c.rounds }, (_, i) => i + 1);
  const leader = rows[0]?.final;
  title.replaceChildren(h('h1', {}, h('bdi', {}, c.name)), h('p', { class: 'muted' }, joined(c.location, showDate(c.date), judgeCount === 1 ? 'שופט אחד' : `${judgeCount} שופטים`, `ניקוד מרבי ${maxScore}`)));
  const order = top3(rows);
  const podiumChanged = order !== shown;
  shown = order;
  stage.replaceChildren(podium(rows, podiumChanged));
  const tops = new Map([...table.querySelectorAll('[data-id]')].map((row) => [Number(row.dataset.id), row.getBoundingClientRect().top]));
  table.replaceChildren(
    rows.length > 0 && leader === null ? h('p', { class: 'card soon' }, 'הניקוד של כל סבב יופיע כאן אחרי אישור הדפים של כל השופטים.') : '',
    rows.length === 0 ? h('p', { class: 'card empty' }, 'עדיין לא נוספו מתחרים.') :
    h('div', { class: 'scroll' }, h('table', { class: 'results' },
      h('thead', {}, h('tr', {}, h('th', {}, h('abbr', { title: 'מקום' }, '#')), h('th', { class: 'name' }, 'מתחרה'),
        nth.map((n) => h('th', { class: 'num' }, `סבב ${n}`)), h('th', { class: 'num' }, finished ? 'סופי' : 'ניקוד'))),
      h('tbody', {}, rows.map((r) => h('tr', { 'data-id': r.id, class: [r.place && r.place <= 3 && `p${r.place}`, before.has(r.id) && before.get(r.id) !== r.final && 'changed'].filter(Boolean).join(' ') },
        h('td', { class: 'place' }, h('span', {}, r.place ?? '–')),
        h('td', { class: 'name' }, h('bdi', {}, r.name)),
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
      ? 'הניקוד בכל סבב הוא ממוצע כל השופטים. הניקוד הסופי הוא ממוצע שני הסבבים הטובים. הסבבים שנבחרו לחישוב מודגשים, וסבב עם קו חוצה לא נספר.'
      : c.rounds === 2 ? 'הניקוד בכל סבב הוא ממוצע כל השופטים. הניקוד הסופי הוא ממוצע שני הסבבים.' : 'הניקוד הוא ממוצע כל השופטים.')
      + ' ציון של סבב מתפרסם רק אחרי אישור הדפים של כל השופטים.'),
  );
  if (before.size) move(rows, tops);
  before = new Map(rows.map((r) => [r.id, r.final]));
}

/** The first three, drawn as a podium. The table below has the same data, so screen readers skip this. */
function podium(rows, first) {
  const top = rows.filter((r) => r.place).slice(0, 3);
  if (top.length < 3) return '';
  return h('div', { class: `podium${first ? ' rise' : ''}`, 'aria-hidden': 'true' }, [top[1], top[0], top[2]].map((r, i) =>
    h('div', { class: `step s${[2, 1, 3][i]}` }, r.place === 1 && h('img', { src: '/trophy.svg', alt: '' }),
      h('strong', {}, h('bdi', {}, r.name)), h('div', { class: `block b${r.place}` }, h('b', {}, r.place), h('span', {}, showScore(r.final))))));
}

function open(id) {
  stream?.close();
  before = new Map();
  shown = '';
  stage.replaceChildren();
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
    show(hero(h('div', { class: 'picker' }, h('label', { for: 'comp' }, 'תחרות'), select, status), title, stage), table);
    open(current.id);
  } catch (err) {
    show(h('div', { class: 'card empty' }, h('p', {}, err.message), h('button', { onclick: start }, 'ניסיון נוסף')));
  }
}
start();
