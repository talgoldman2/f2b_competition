import { api, enter, h, hero, joined, passwordForm, show, showDate, toJpeg, toast } from './lib.js';

const list = h('div', { class: 'scans' });
let retakeId = null;

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** The lying eight from the top of the page, with a plane flying along it while the page is being read. */
function flying() {
  const svg = document.querySelector('.brand svg').cloneNode(true);
  svg.setAttribute('class', 'flying');
  const plane = svg.querySelector('path').cloneNode();
  plane.setAttribute('pathLength', 100);
  svg.append(plane);
  return svg;
}

async function scan(file, replaces) {
  const box = h('article', { class: 'card scan busy' }, h('h2', {}, flying(), 'מכין את התמונה…'));
  list.prepend(box);
  enter(box, 0, -14);
  let photo;
  const fail = (message, retry) => {
    box.className = 'card scan bad';
    box.replaceChildren(h('h2', {}, 'לא נשלח'), h('p', {}, message), retry && h('button', { class: 'primary', onclick: retry }, 'שליחה חוזרת'));
  };
  const send = async () => {
    box.className = 'card scan busy';
    box.replaceChildren(h('h2', {}, flying(), 'שולח את הדף…'));
    let id;
    try {
      ({ id } = await api('POST', `/judge/sheets${replaces ? `?replaces=${replaces}` : ''}`, photo, 'image/jpeg'));
    } catch (err) {
      if (err.status === 401) return start();
      return fail(err.message, send);
    }
    box.replaceChildren(h('h2', {}, flying(), 'קורא את הדף…'), h('p', { class: 'muted' }, 'אפשר כבר לסרוק את הדף הבא.'));
    for (;;) {
      await wait(1500);
      try {
        const sheet = await api('GET', `/judge/sheets/${id}`);
        if (sheet.status !== 'processing') return renderSheet(box, sheet);
      } catch (err) {
        if (err.status === 401) return start();
        if (err.status) return fail(err.message);
      }
    }
  };
  try { photo = await toJpeg(file, 'הטלפון לא יכול לפתוח את הקובץ הזה כתמונה.'); } catch (err) { return fail(err.message); }
  await send();
}

function renderSheet(box, s) {
  enter(box, 0, 0, 400);
  const approved = s.status === 'accepted';
  const clean = s.problems.length === 0;
  box.className = `card scan ${approved || clean ? 'good' : 'bad'}`;
  if (s.status === 'discarded') {
    box.className = 'card scan bad';
    return box.replaceChildren(h('h2', {}, 'הוסר'), h('p', {}, 'מנהל התחרות הסיר את הדף.'));
  }
  const who = h('p', { class: 'who' }, h('strong', {}, h('bdi', {}, s.competitor ?? 'מתחרה לא ידוע')),
    h('span', {}, joined(s.round && `סבב ${s.round}`, s.judge && `שופט: ${s.judge}`, showDate(s.date))));
  const marks = h('details', {}, h('summary', {}, 'הציונים שנקראו'),
    h('ol', { class: 'marks' }, s.marks.map((m) => h('li', {}, h('span', {}, m.name), h('b', {}, m.mark ?? '?')))));
  const retake = (primary) => h('button', { class: primary && 'primary',
    onclick: () => { retakeId = s.id; retakeBox = box; camera.click(); } }, 'צילום מחדש');
  if (approved) {
    box.replaceChildren(h('h2', {}, 'הדף אושר'), who, h('p', { class: 'total' }, s.total.toFixed(1), h('small', {}, ' נקודות')), marks);
  } else if (clean) {
    box.replaceChildren(h('h2', {}, 'הדף נקרא וממתין לאישור המנהל'), who,
      h('p', { class: 'total' }, s.total.toFixed(1), h('small', {}, ' נקודות')), marks,
      h('div', { class: 'actions' }, retake(false), h('button', { onclick: async () => {
        try { renderSheet(box, await api('POST', `/judge/sheets/${s.id}/report`)); } catch (err) { toast(err.message, true); }
      } }, 'משהו נקרא לא נכון')));
  } else {
    box.replaceChildren(h('h2', {}, 'דרושה בדיקה'), who, h('ul', { class: 'problems' }, s.problems.map((p) => h('li', {}, p))),
      h('p', { class: 'muted' }, 'אפשר לצלם תמונה חדה יותר, או להשאיר למנהל התחרות לתקן ולאשר.'), marks, retake(true));
  }
}
let retakeBox = null;

const picked = (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  const replaces = files.length === 1 ? retakeId : null;
  if (replaces) retakeBox?.remove();
  retakeId = retakeBox = null;
  files.forEach((f) => scan(f, replaces));
};
const camera = h('input', { type: 'file', accept: 'image/*', capture: 'environment', onchange: picked, hidden: true });
const gallery = h('input', { type: 'file', accept: 'image/*', multiple: true, onchange: picked, hidden: true });
const fresh = (input) => () => { retakeId = retakeBox = null; input.click(); };

function scanner(c) {
  show(
    hero(h('div', { class: 'bar' }, h('div', { class: 'title' }, h('h1', {}, h('bdi', {}, c.name)), h('p', { class: 'muted' }, showDate(c.date))),
      h('button', { class: 'link', onclick: async () => { await api('POST', '/judge/logout', {}).catch(() => {}); list.replaceChildren(); start(); } }, 'יציאה'))),
    c.status === 'finished'
      ? h('p', { class: 'card empty' }, 'התחרות הסתיימה. אי אפשר להוסיף דפים.')
      : [h('button', { class: 'primary shoot', onclick: fresh(camera) },
          h('img', { src: '/page.svg', alt: '' }), 'סריקת דף'),
        h('button', { class: 'wide', onclick: fresh(gallery) }, 'בחירת תמונות'),
        h('ul', { class: 'tips' }, [['1', 'דף אחד בכל תמונה'], ['2', 'משטח ישר, בלי צל חזק'], ['3', 'כל ארבע הפינות בתמונה']].map(([n, tip]) => h('li', {}, h('b', {}, n), tip)))],
    camera, gallery, list,
  );
}

async function start() {
  try { scanner(await api('GET', '/judge/me')); } catch (err) {
    if (err.status !== 401) return show(h('div', { class: 'card empty' }, h('p', {}, err.message), h('button', { onclick: start }, 'ניסיון נוסף')));
    show(passwordForm({
      title: 'כניסת שופטים', hint: 'יש להזין את 4 הספרות שהתקבלו ממנהל התחרות.', label: 'סיסמה',
      input: { inputmode: 'numeric', pattern: '[0-9]{4}', maxlength: 4, autocomplete: 'off', class: 'pin', dir: 'ltr', title: '4 ספרות' },
      onSubmit: async (pin) => scanner(await api('POST', '/judge/login', { pin })),
    }));
  }
}
start();
