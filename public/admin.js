import { api, enter, h, hero, joined, main, passwordForm, pressed, show, showDate, showScore, toast } from './lib.js';
import { createUploader } from './upload.js';

let comp = null;
let timer = null;
let visit = 0; // goes up when another page is opened, so an answer that comes late does not draw over it
const lines = (s) => s.split('\n').map((x) => x.trim()).filter(Boolean);
const today = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60e3).toISOString().slice(0, 10);

function failed(err) {
  if (err.status === 401) login();
  else toast(err.message, true);
}
const act = (fn) => async (e) => {
  e?.preventDefault?.();
  try { await fn(e); } catch (err) { failed(err); }
};
const field = (label, input) => h('label', { class: 'field' }, h('span', {}, label), input);
const url = (rest = '') => `/admin/competitions/${comp.id}${rest}`;

function login() {
  clearInterval(timer);
  show(passwordForm({
    title: 'כניסת מנהל', hint: 'הגדרת תחרויות, שופטים ומתחרים.', label: 'סיסמת מנהל',
    input: { type: 'password', autocomplete: 'current-password' },
    onSubmit: async (password) => { await api('POST', '/admin/login', { password }); route(); },
  }));
}

// ---------- Competition list ----------
async function home() {
  const all = await api('GET', '/admin/competitions');
  show(
    hero(h('div', { class: 'bar' }, h('h1', {}, 'תחרויות'), h('div', { class: 'actions' }, h('a', { class: 'button', href: '#defaults' }, 'תרגילי ברירת מחדל'), h('a', { class: 'button primary', href: '#new' }, 'תחרות חדשה')))),
    all.length ? h('ul', { class: 'comps' }, all.map((c) => h('li', {}, h('a', { class: 'card', href: `#c/${c.id}/setup` },
      h('strong', {}, h('bdi', {}, c.name)),
      h('span', { class: 'muted' }, joined(c.location, showDate(c.date), c.rounds === 1 ? 'סבב אחד' : `${c.rounds} סבבים`, c.status === 'finished' && 'הסתיימה')),
      c.toCheck > 0 && h('span', { class: 'badge' }, `${c.toCheck} לאישור`)))))
      : h('p', { class: 'card empty' }, 'אין עדיין תחרויות. אפשר ליצור את הראשונה.'),
    h('button', { class: 'link', onclick: act(async () => { await api('POST', '/admin/logout', {}); login(); }) }, 'יציאה'),
  );
}

function detailFields(c) {
  return {
    name: h('input', { required: true, maxlength: 80, value: c.name ?? '' }),
    location: h('input', { maxlength: 80, value: c.location ?? '' }),
    date: h('input', { type: 'date', required: true, value: c.date ?? today() }),
    rounds: h('input', { type: 'number', min: 1, max: 6, required: true, value: c.rounds ?? 3 }),
  };
}
const detailValues = (f) => ({ name: f.name.value, location: f.location.value, date: f.date.value, rounds: Number(f.rounds.value) });

const KINDS = {
  judges: { title: 'שופטים', one: 'שופט', max: 10 },
  competitors: { title: 'מתחרים', one: 'מתחרה', max: 99 },
};
/** Fields for the names of a new competition. There is always an empty one at the end: typing in it opens the next. */
function nameList(kind) {
  const { title, one, max } = KINDS[kind];
  const box = h('ol', { class: 'names', role: 'group', 'aria-label': title });
  const rows = () => [...box.children];
  const input = (row) => row.querySelector('input');
  const blank = (row) => !input(row).value.trim();
  const values = () => rows().map((row) => input(row).value.trim()).filter(Boolean);
  const update = () => {
    let all = rows();
    while (all.length > 1 && blank(all.at(-1)) && blank(all.at(-2))) { all.at(-1).remove(); all = rows(); }
    if ((!all.length || !blank(all.at(-1))) && values().length < max) box.append(rowOf(''));
    let number = 0;
    rows().forEach((row, i, list) => {
      const counts = !blank(row) || i === list.length - 1; // an empty field in the middle is skipped when saving
      if (counts) number++;
      row.firstChild.textContent = counts && number <= max ? number : '';
      input(row).setAttribute('aria-label', `${one} ${i + 1}`);
      input(row).placeholder = i === list.length - 1 ? `שם ה${one}` : '';
      row.lastChild.style.visibility = blank(row) ? 'hidden' : '';
    });
  };
  const remove = (row) => {
    const near = row.previousElementSibling ?? row.nextElementSibling;
    row.remove();
    update();
    input(near ?? box.firstChild).focus();
  };
  const rowOf = (value) => {
    const row = h('li', {}, h('b', { class: 'number', title: 'המספר בדף העיגולים' }),
      h('input', { value, maxlength: 80, autocomplete: 'off', enterkeyhint: 'next', oninput: update,
        onkeydown: (e) => {
          if (e.isComposing) return;
          if (e.key === 'Enter') { // goes to the next name instead of sending the form
            e.preventDefault();
            if (!blank(row) && row.nextElementSibling) input(row.nextElementSibling).focus();
          } else if (e.key === 'Backspace' && !e.target.value && row.previousElementSibling) {
            e.preventDefault();
            remove(row);
          }
        },
        onpaste: (e) => { // a list copied from another place: each line gets its own field
          const names = lines(e.clipboardData.getData('text'));
          if (names.length < 2) return;
          e.preventDefault();
          const added = names.map(rowOf);
          if (blank(row)) row.replaceWith(...added); else row.after(...added);
          update();
          input(box.lastChild).focus();
        } }),
      h('button', { type: 'button', class: 'link danger', tabindex: -1, 'aria-label': `הסרת ה${one} מהרשימה`, onclick: () => remove(row) }, '✕'));
    return row;
  };
  update();
  return { box, values };
}

const countOf = (n) => (n === 1 ? 'תרגיל אחד' : `${n} תרגילים`);
function createForm(sets) {
  const f = detailFields({});
  const set = h('select', { required: true }, h('option', { value: '' }, 'בחירה…'),
    sets.map((s) => h('option', { value: s.id }, `${s.name} (${countOf(s.exercises.length)})`)), h('option', { value: 'none' }, 'ללא תרגילים'));
  const [judges, competitors] = ['judges', 'competitors'].map((kind) => nameList(kind));
  const block = (kind, list) => h('section', { class: 'card' }, h('h2', {}, KINDS[kind].title), list.box);
  const empty = h('p', { class: 'muted wide', hidden: true }, 'את התרגילים מוסיפים אחרי היצירה. עד אז אי אפשר להדפיס דפים או להזין ציונים.');
  set.addEventListener('change', () => { empty.hidden = set.value !== 'none'; });
  show(hero(h('a', { href: '#', class: 'back' }, 'כל התחרויות'), h('h1', {}, 'תחרות חדשה')),
    h('form', { class: 'new-form', onsubmit: act(async () => {
      const c = await api('POST', '/admin/competitions', { ...detailValues(f), exerciseSet: set.value, judges: judges.values(), competitors: competitors.values() });
      location.hash = `#c/${c.id}/${c.exercises.length ? 'setup' : 'exercises'}`;
    }) },
    h('section', { class: 'card new-details' }, h('h2', {}, 'פרטים'), field('שם התחרות', f.name), field('מקום', f.location),
      field('תאריך', f.date), field('מספר סבבים', f.rounds), field('סדרת תרגילים', set), empty),
    h('div', { class: 'cols' }, block('judges', judges), block('competitors', competitors)),
    h('div', { class: 'new-end' }, h('p', { class: 'muted' }, 'אפשר לשנות הכול גם אחרי היצירה.'), h('button', { class: 'primary' }, 'יצירת תחרות'))));
}

// ---------- One competition ----------
const scansLabel = () => (comp.toCheck ? `סריקות (${comp.toCheck})` : 'סריקות');
function frame(tab, ...content) {
  const link = (id, label) => h('a', { href: `#c/${comp.id}/${id}`, 'aria-current': tab === id ? 'page' : null }, label);
  show(hero(h('a', { href: '#', class: 'back' }, 'כל התחרויות'),
    h('div', { class: 'bar' }, h('div', { class: 'title' }, h('h1', {}, h('bdi', {}, comp.name)), h('p', { class: 'muted' }, showDate(comp.date))), h('a', { class: 'button', href: `/?c=${comp.id}`, target: '_blank' }, 'פתיחת התוצאות')),
    h('nav', { class: 'tabs' }, link('setup', 'הגדרות'), link('exercises', 'תרגילים'), link('print', 'הדפסה'),
      link('scans', scansLabel()), link('results', 'תוצאות'))),
    ...content);
  document.querySelector('.tabs [aria-current]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
/** Runs a change, keeps the returned competition and draws the tab again. */
const change = (redraw, fn, done) => act(async (e) => {
  const next = await fn(e);
  if (!next) return;
  comp = next;
  redraw();
  if (done) toast(done);
});

let typed = {}; // a name typed but not added yet, so another change on the page does not lose it
function people(kind) {
  const { title, one, max } = KINDS[kind];
  if (typed.id !== comp.id) typed = { id: comp.id };
  const name = h('input', { id: `add-${kind}`, required: true, maxlength: 80, autocomplete: 'off', placeholder: `שם ה${one}`, 'aria-label': `הוספת ${one}`,
    value: typed[kind] ?? '', oninput: () => { typed[kind] = name.value; } });
  return h('section', { class: 'card' }, h('h2', {}, title, h('small', {}, ` ${comp[kind].length}`)),
    h('ul', { class: 'rows' }, comp[kind].map((p) => h('li', {}, h('b', { class: 'number', title: 'המספר בדף העיגולים' }, p.number), h('span', {}, h('bdi', {}, p.name)),
      h('button', { class: 'link', 'aria-label': `שינוי שם: ${p.name}`, onclick: change(setup, async () => {
        const name = prompt(`שם חדש ל${one}`, p.name);
        return name && api('PATCH', url(`/${kind}/${p.id}`), { name });
      }) }, 'שינוי שם'),
      h('button', { class: 'link danger', 'aria-label': `הסרה: ${p.name}`, onclick: change(setup, async () =>
        confirm(`להסיר את ${p.name}?`) && api('DELETE', url(`/${kind}/${p.id}`))) }, 'הסרה')))),
    comp[kind].length >= max ? h('p', { class: 'muted' }, `יש ${max} ${title}, וזה המספר המרבי.`) : h('form', { class: 'add-one', onsubmit: act(async (e) => {
      if (kind === 'judges' && comp.approved && !confirm('כבר יש דפים מאושרים. ציון של סבב מתפרסם רק כשיש דפים מכל השופטים, לכן סבבים שכבר פורסמו יוסתרו עד שיהיה בהם גם דף של השופט החדש. להוסיף?')) return;
      const button = e.target.querySelector('button');
      button.disabled = true; // a double click must not add twice
      try { comp = await api('POST', url(`/${kind}`), { names: [name.value] }); } finally { button.disabled = false; }
      typed[kind] = '';
      setup();
      document.getElementById(`add-${kind}`)?.focus(); // ready for the next name
    }) }, name, h('button', {}, 'הוספה')));
}

function setup() {
  const f = detailFields(comp);
  const setName = h('input', { maxlength: 80, value: comp.exercise_set });
  const finished = comp.status === 'finished';
  const local = ['localhost', '127.0.0.1'].includes(location.hostname); // phones cannot open this address
  frame('setup',
    h('section', { class: 'card pinbox' }, h('div', {}, h('h2', {}, 'סיסמת שופטים'), h('output', {}, comp.pin),
      h('p', { class: 'muted' }, 'השופטים פותחים בטלפון את ', local ? 'כתובת ה-Wi-Fi שמוצגת בהפעלת השרת, בתוספת ' : '', h('b', { dir: 'ltr' }, local ? '/judge' : `${location.host}/judge`),
        ' ומזינים את 4 הספרות האלה.')),
      h('button', { onclick: change(setup, async () =>
        confirm('ליצור סיסמת שופטים חדשה? שופטים שכבר נכנסו יצטרכו להזין את הסיסמה החדשה.') && api('POST', url('/pin'), {}), 'נוצרה סיסמה חדשה') }, 'סיסמה חדשה')),
    h('div', { class: 'cols' }, people('judges'), people('competitors')),
    h('form', { class: 'card grid', onsubmit: change(setup, () => api('PATCH', url(), { ...detailValues(f), exercise_set: setName.value }), 'נשמר') },
      h('h2', { class: 'full' }, 'פרטים'), field('שם', f.name), field('מקום', f.location), field('תאריך', f.date), field('מספר סבבים', f.rounds),
      field('שם סדרת התרגילים בדפים', setName),
      h('div', { class: 'full' }, h('button', {}, 'שמירת הפרטים'))),
    h('section', { class: 'card' }, h('h2', {}, finished ? 'התחרות הסתיימה' : 'סיום התחרות'),
      h('p', { class: 'muted' }, finished ? 'שופטים לא יכולים להוסיף דפים. סבב שלא הוטס נספר כ-0. כדי להוסיף דפים יש לפתוח את התחרות מחדש.'
        : 'אי אפשר יהיה לסרוק דפים נוספים והטבלה תסומן כסופית. סבב שלא הוטס ייספר כ-0.'),
      h('div', { class: 'actions' },
        h('button', { onclick: change(setup, async () => {
          if (!finished && comp.toCheck && !confirm(`${comp.toCheck} דפים עדיין ממתינים לאישור ולא ייספרו. לסיים בכל זאת?`)) return null;
          if (!finished && comp.incomplete.length && !confirm(`ב-${comp.incomplete.length} טיסות חסרים דפים מאושרים של חלק מהשופטים. הטיסות האלה ייספרו כ-0. לסיים בכל זאת?`)) return null;
          return api('PATCH', url(), { status: finished ? 'live' : 'finished' });
        }) }, finished ? 'פתיחה מחדש' : 'סיום התחרות'),
        h('button', { class: 'link danger', onclick: act(async () => {
          if (prompt(`כל הדפים, התמונות והציונים יימחקו, ואי אפשר לבטל את הפעולה.\nכדי למחוק יש להקליד את שם התחרות: ${comp.name}`)?.trim() !== comp.name) return;
          await api('DELETE', url());
          location.hash = '#';
        }) }, 'מחיקת התחרות'))));
}

/** An exercise list that can be edited. Used for one competition and for the default list. */
function exerciseEditor(list, { hint, edit, move, remove, add }) {
  const name = h('input', { required: true, maxlength: 80 });
  const k = h('input', { type: 'number', step: 'any', min: 0.1, max: 100, required: true });
  return h('div', { class: 'exercise-page' }, h('p', { class: 'card muted hint' }, hint),
    h('section', { class: 'card list' }, !list.length && h('p', { class: 'muted' }, 'אין עדיין תרגילים. אפשר להוסיף אותם בטופס "תרגיל חדש".'),
      h('ol', { class: 'rows exercises' }, list.map((e, i) => {
      const n = h('input', { value: e.name, maxlength: 80, 'aria-label': `שם תרגיל ${i + 1}` });
      const f = h('input', { value: e.k, type: 'number', step: 'any', min: 0.1, max: 100, 'aria-label': `K של ${e.name}` });
      n.addEventListener('change', edit(i, () => ({ name: n.value })));
      f.addEventListener('change', edit(i, () => ({ k: Number(f.value) })));
      return h('li', {}, n, h('span', { class: 'k' }, 'K', f),
        h('button', { class: 'icon', disabled: i === 0, 'aria-label': `הזזת ${e.name} למעלה`, onclick: move(i, -1) }, '↑'),
        h('button', { class: 'icon', disabled: i === list.length - 1, 'aria-label': `הזזת ${e.name} למטה`, onclick: move(i, 1) }, '↓'),
        h('button', { class: 'link danger', 'aria-label': `הסרה: ${e.name}`, onclick: remove(i) }, 'הסרה'));
    }))),
    h('form', { class: 'card add', onsubmit: add(() => ({ name: name.value, k: Number(k.value) })) },
      h('h2', {}, 'תרגיל חדש'), field('שם', name), field('K', k), h('button', {}, 'הוספה')));
}
const maxScore = (list) => Math.round(list.reduce((s, e) => s + e.k * 10, 0) * 100) / 100;

function exercises() {
  const list = comp.exercises;
  const patch = (i, body, message) => change(exercises, () => api('PATCH', url(`/exercises/${list[i].id}`), body()), message);
  frame('exercises', exerciseEditor(list, {
    hint: `הניקוד לטיסה הוא סכום הציונים כפול K. הניקוד המרבי הוא ${maxScore(list)}. כל שינוי כאן מחשב מיד מחדש את כל התוצאות. תרגיל שנוסף אחרי טיסה נספר בה כ-0. אחרי שינוי יש להדפיס דפי שיפוט חדשים.`,
    edit: (i, body) => patch(i, body, 'נשמר'),
    move: (i, by) => patch(i, () => ({ move: by })),
    remove: (i) => change(exercises, async () =>
      confirm(`להסיר את ${list[i].name}? התרגיל לא ייספר עוד באף ניקוד בתחרות הזאת.`) && api('DELETE', url(`/exercises/${list[i].id}`))),
    add: (body) => change(exercises, () => api('POST', url('/exercises'), body()), 'התרגיל נוסף'),
  }));
}

/** The exercise sets a new competition can start with: one is chosen at the top and edited below. */
async function defaults(late, wanted) {
  const sets = await api('GET', '/admin/exercise-sets');
  if (late()) return;
  const open = (id) => { const same = location.hash === `#defaults/${id}`; location.hash = `#defaults/${id}`; if (same) route(); };
  const draw = (set) => {
    if (set) sets.splice(sets.findIndex((s) => s.id === set.id), 1, set);
    const save = (body, message) => act(async () => {
      const next = body();
      if (!next) return;
      let saved;
      try { saved = await api('PATCH', `/admin/exercise-sets/${set.id}`, next); } catch (err) { if (!late()) draw(set); throw err; }
      if (late()) return;
      draw(saved);
      toast(message);
    });
    const edit = (next, message) => save(() => { const exercises = next(); return exercises && { exercises }; }, message);
    const list = set?.exercises;
    const pick = set && h('select', { onchange: () => open(pick.value) }, sets.map((s) => h('option', { value: s.id }, s.name)));
    if (set) pick.value = set.id;
    const name = h('input', { required: true, maxlength: 80 });
    const from = h('select', {}, h('option', { value: '' }, 'רשימה ריקה'), sets.map((s) => h('option', { value: s.id }, `העתק של ${s.name}`)));
    show(hero(h('a', { href: '#', class: 'back' }, 'כל התחרויות'), h('h1', {}, 'תרגילי ברירת מחדל')),
      h('section', { class: 'card sets' },
        set ? h('div', { class: 'set-bar' }, field('סדרת תרגילים', pick), h('div', { class: 'actions' },
          h('button', { onclick: save(() => { const next = prompt('שם חדש לסדרה', set.name); return next && { name: next }; }, 'השם נשמר') }, 'שינוי שם'),
          h('button', { class: 'link danger', onclick: act(async () => {
            if (!confirm(`למחוק את הסדרה ${set.name}? תחרויות קיימות לא ישתנו.`)) return;
            await api('DELETE', `/admin/exercise-sets/${set.id}`);
            toast('הסדרה נמחקה');
            location.hash = '#defaults';
            if (!wanted) route();
          }) }, 'מחיקת הסדרה')))
          : h('p', {}, 'אין עדיין סדרות תרגילים. אפשר ליצור אחת כאן.'),
        h('details', { open: !set }, h('summary', {}, 'סדרה חדשה'),
          h('form', { class: 'grid', onsubmit: act(async () => {
            const exercises = sets.find((s) => s.id === Number(from.value))?.exercises ?? [];
            const made = await api('POST', '/admin/exercise-sets', { name: name.value, exercises });
            toast('הסדרה נוצרה');
            open(made.id);
          }) }, field('שם הסדרה', name), field('להתחיל עם', from), h('div', { class: 'full' }, h('button', { class: 'primary' }, 'יצירת הסדרה'))))),
      set && exerciseEditor(list, {
        hint: `ביצירת תחרות בוחרים אחת מהסדרות, והתרגילים שלה מועתקים לתחרות. הניקוד המרבי בסדרה הזאת הוא ${maxScore(list)}. שינוי כאן לא משפיע על תחרויות קיימות.`,
        edit: (i, body) => edit(() => list.map((e, n) => (n === i ? { ...e, ...body() } : e)), 'נשמר'),
        move: (i, by) => edit(() => { const next = [...list]; next.splice(i + by, 0, ...next.splice(i, 1)); return next; }, 'נשמר'),
        remove: (i) => edit(() => confirm(`להסיר את ${list[i].name} מהסדרה ${set.name}?`) && list.filter((_, n) => n !== i), 'התרגיל הוסר'),
        add: (body) => edit(() => [...list, body()], 'התרגיל נוסף'),
      }));
  };
  draw(sets.find((s) => s.id === wanted) ?? sets[0]);
}

function print() {
  const count = comp.exercises.length;
  if (!count) return frame('print', h('p', { class: 'card empty' }, 'יש להוסיף תרגילים קודם.'));
  const open = (file, label) => h('a', { class: 'button', href: `/api${url(`/${file}.pdf`)}`, target: '_blank' }, label);
  const menu = (name, label, all, list) => h('select', { name, 'aria-label': label, onchange: () => update() },
    h('option', { value: '' }, all), list.map((x) => h('option', { value: x.id }, x.name)));
  const judge = menu('judge', 'שופט', 'כל השופטים', comp.judges);
  const competitor = menu('competitor', 'מתחרה', 'כל המתחרים', comp.competitors);
  const round = menu('round', 'סבב', 'כל הסבבים', Array.from({ length: comp.rounds }, (_, i) => ({ id: i + 1, name: `סבב ${i + 1}` })));
  const menus = [judge, competitor, round];
  const pages = h('p', { role: 'status' });
  const clear = h('button', { type: 'button', class: 'link', onclick: () => { menus.forEach((el) => { el.value = ''; }); update(); } }, 'ניקוי הבחירה');
  /** How many are chosen in a menu, and the words for it. */
  const part = (el, one, many) => (el.value || el.length === 2 ? { n: 1, text: `${one}${el.options[el.value ? el.selectedIndex : 1].text}` } : { n: el.length - 1, text: `${el.length - 1} ${many}` });
  const update = () => {
    const parts = [part(judge, 'שופט: ', 'שופטים'), part(competitor, 'מתחרה: ', 'מתחרים'), part(round, '', 'סבבים')];
    const total = parts.reduce((t, p) => t * p.n, 1);
    pages.replaceChildren(h('b', {}, total === 1 ? 'דף אחד' : `${total} דפים`), h('span', { class: 'muted' }, joined(...parts.map((p) => p.text))));
    menus.forEach((el) => el.parentElement?.classList.toggle('on', el.value !== ''));
    clear.hidden = menus.every((el) => !el.value);
  };
  frame('print',
    h('section', { class: 'card' }, h('h2', {}, 'דפים מוכנים עם עיגולים ', h('span', { class: 'badge accepted' }, 'סריקה חינם')),
      h('p', { class: 'muted' }, 'דף לכל שופט, לכל מתחרה ולכל סבב. השמות, תאריך התחרות והסבב כבר מלאים, והשופט ממלא רק את הציונים. הדפים מסודרים בערימה לכל שופט, ובכל ערימה לפי סבב ואז לפי מתחרה.'),
      comp.judges.length && comp.competitors.length ? h('form', { class: 'ready', action: `/api${url('/flights.pdf')}`, target: '_blank' },
        h('div', { class: 'filters', role: 'group', 'aria-label': 'אילו דפים להדפיס' }, h('div', { class: 'menus three' },
          menus.map((el) => h('label', {}, h('span', {}, el.getAttribute('aria-label')), el)))),
        h('div', { class: 'ready-end' }, pages, clear, h('button', { class: 'primary' }, 'יצירת הדפים')))
        : h('p', {}, 'יש להוסיף קודם שופטים ומתחרים.'),
      h('p', { class: 'muted' }, 'אחרי שינוי בתאריך התחרות, בשופטים, במתחרים או בתרגילים יש להדפיס דפים חדשים.')),
    h('div', { class: 'cols' }, h('section', { class: 'card' }, h('h2', {}, 'דף ריק עם עיגולים'),
      h('p', { class: 'muted' }, 'דף רזרבי, בלי שמות ותאריך. מתאים לכל תחרות עם אותם תרגילים. השופט ממלא גם את מספר המתחרה, מספר השופט והסבב לפי רשימת המספרים.'),
      h('div', { class: 'actions' }, open('circles', 'דף ריק'), open('numbers', 'רשימת מספרים'))),
    h('section', { class: 'card' }, h('h2', {}, 'דף לכתב יד'),
      h('p', { class: 'muted' }, 'השופט כותב את הציונים במספרים. קריאה אוטומטית של הדף הזה דורשת חשבון AI בתשלום. בלי חשבון, מקלידים את הציונים ליד התמונה.'),
      h('div', { class: 'actions' }, open('score-sheet', 'דף לכתב יד')))));
  if (judge.isConnected) update();
}

const STATUS = { fix: 'דורש תיקון', processing: 'בקריאה', accepted: 'אושר', review: 'ממתין לאישור', discarded: 'הוסר' };
const ORDER = { review: 0, processing: 1, accepted: 2, discarded: 3 };
let missingOpen = false; // the list is redrawn every few seconds and must stay open
const missingPages = () => comp.incomplete.length > 0 && h('details', { class: 'card missing', open: missingOpen, ontoggle: (e) => { missingOpen = e.target.open; } },
  h('summary', {}, comp.incomplete.length === 1 ? 'טיסה אחת מחכה לדפים של כל השופטים' : `${comp.incomplete.length} טיסות מחכות לדפים של כל השופטים`),
  h('ul', { class: 'rows' }, comp.incomplete.map((f) => h('li', {}, h('b', { class: 'number' }, f.round), h('span', {}, h('strong', {}, h('bdi', {}, f.competitor)),
    h('small', { class: 'muted' }, 'חסר דף מאושר: ', joined(...f.missing)))))),
  h('p', { class: 'muted note' }, 'המספר הוא הסבב. הציון שלו יתפרסם אחרי אישור כל הדפים.'));
const NO_FILTER = { competitorId: '', round: '', judgeId: '', state: '' };
let filter = { ...NO_FILTER }; // kept while a page is opened and closed again
let picking = false; // whether pages are being chosen for download. Only then the list has boxes to tick. Kept while a page is opened and closed again.
const chosen = new Set(); // ids of the pages ticked
let filterFor = null; // the competition the filter and the ticks belong to
let scansView = null; // what is on screen. New pages only change the list, so an open menu stays open.
// Removed pages are out of the way. They are listed only when the status filter asks for them.
const current = (sheets) => sheets.filter((s) => s.status !== 'discarded');
const filtered = (sheets) => (filter.state === 'discarded' ? sheets : current(sheets)).filter((s) => Object.entries(filter).every(([key, v]) => !v || (v === 'none' ? !s[key] : String(s[key]) === v)));

const uploaders = new Map(); // one for each competition opened, so an upload is not lost when moving around
function uploaderFor(id) {
  if (!uploaders.has(id)) {
    uploaders.set(id, createUploader(id, () => {
      if (comp?.id === id && scansView?.box.isConnected) scans(() => comp?.id !== id || !scansView.box.isConnected).catch(() => {}); // the regular update tries again
    }));
  }
  return uploaders.get(id);
}
async function scans(late) {
  const sheets = await api('GET', url('/sheets'));
  const data = JSON.stringify([comp, sheets]);
  if (late() || (scansView?.box.isConnected && (pressed || scansView.data === data))) return;
  // Waiting pages first, the oldest on top. Everything else, the newest on top.
  sheets.sort((a, b) => ORDER[a.status] - ORDER[b.status] || (a.status === 'review' ? a.id - b.id : b.id - a.id));
  if (filterFor !== comp.id) { filter = { ...NO_FILTER }; picking = false; chosen.clear(); filterFor = comp.id; }
  sheets.forEach((s) => { s.state = s.status === 'review' && s.problems.length > 0 ? 'fix' : s.status; });
  const menus = JSON.stringify([comp.id, comp.name, comp.date, comp.rounds, comp.judges, comp.competitors]);
  if (!scansView?.box.isConnected || scansView.menus !== menus) {
    const box = h('div', { class: 'scans' });
    const menu = (key, label, list, unknown = true) => {
      const options = list.map((x) => h('option', { value: x.id }, x.name));
      const el = h('select', { onchange: () => { filter[key] = el.value; drawScans(); } },
        h('option', { value: '' }, 'הכול'), options, unknown && h('option', { value: 'none' }, 'לא זוהה'));
      el.value = filter[key];
      if (el.selectedIndex < 0) el.value = filter[key] = ''; // removed from the competition since
      return h('label', {}, h('span', {}, label), el);
    };
    const menusRow = [
      menu('competitorId', 'מתחרה', comp.competitors),
      menu('round', 'סבב', Array.from({ length: comp.rounds }, (_, i) => ({ id: i + 1, name: String(i + 1) }))),
      menu('judgeId', 'שופט', comp.judges),
      menu('state', 'סטטוס', ['review', 'fix', 'accepted', 'discarded', 'processing'].map((id) => ({ id, name: STATUS[id] })), false)];
    const uploader = uploaderFor(comp.id);
    const summary = h('div', { class: 'filter-summary' });
    const exporter = h('section', { class: 'card export', 'aria-label': 'הורדת דפים' });
    const opener = h('button', { type: 'button', onclick: () => pick(!picking) }, 'הורדת דפים');
    scansView = { box, menus, summary, exporter, opener, selects: menusRow.map((m) => m.lastChild) };
    frame('scans',
      h('div', { class: 'bar' }, h('p', { class: 'muted' }, 'ציון של סבב מתפרסם רק אחרי אישור הדפים של כל השופטים.'),
        h('div', { class: 'actions scan-actions' }, uploader.button(), opener, h('a', { class: 'button primary', href: `#c/${comp.id}/manual` }, 'הזנה ידנית'))),
      uploader.report,
      h('div', { class: 'filters', role: 'group', 'aria-label': 'סינון הסריקות' }, h('div', { class: 'menus' }, menusRow), summary), exporter, box);
  }
  document.querySelector('.tabs [aria-current]').textContent = scansLabel();
  Object.assign(scansView, { sheets, data });
  drawScans();
}

/** Starts or ends choosing pages for download. */
function pick(on) {
  picking = on;
  chosen.clear();
  drawScans();
  if (on) enter(scansView.exporter);
  else scansView.opener.focus({ preventScroll: true });
}

function drawScans() {
  const { box, sheets, selects, summary } = scansView;
  const some = filtered(sheets);
  drawExport(some);
  const active = Object.values(filter).some(Boolean);
  selects.forEach((el) => el.parentElement.classList.toggle('on', el.value !== ''));
  summary.replaceChildren(...(active ? [h('p', { role: 'status' }, h('b', {}, some.length), ` מתוך ${(filter.state === 'discarded' ? sheets : current(sheets)).length} דפים`),
    h('button', { class: 'link', onclick: () => { filter = { ...NO_FILTER }; selects.forEach((el) => { el.value = ''; }); drawScans(); } }, 'ניקוי הסינון')] : []));
  box.replaceChildren(...[
    !active && !picking && missingPages(),
    some.length ? h('ul', { class: `comps${picking ? ' picking' : ''}` }, some.map((s) => {
      const about = [h('strong', {}, h('bdi', {}, s.competitor ?? 'מתחרה לא ידוע')),
        h('span', { class: 'muted' }, joined(s.round && `סבב ${s.round}`, s.judge && `שופט: ${s.judge}`, !s.hasPhoto && 'הוזן ידנית',
          new Date(s.createdAt).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' }))),
        s.status === 'accepted' && h('span', { class: 'points' }, s.total.toFixed(1)),
        h('span', { class: `badge ${s.state === 'review' ? 'waiting' : s.state}` }, STATUS[s.state])];
      // The row itself always opens the page. Only the box beside it ticks it.
      return h('li', {}, picking && h('label', { class: 'pick' }, h('input', { type: 'checkbox', checked: chosen.has(s.id), 'aria-label': `בחירה להורדה: ${s.competitor ?? 'מתחרה לא ידוע'}${s.round ? `, סבב ${s.round}` : ''}${s.judge ? `, שופט: ${s.judge}` : ''}`,
        onchange: (e) => { if (e.target.checked) chosen.add(s.id); else chosen.delete(s.id); drawExport(filtered(scansView.sheets)); } })),
      h('a', { class: `card sheet ${s.status}`, href: `#c/${comp.id}/scan/${s.id}` }, about));
    }))
      : h('p', { class: 'card empty' }, active ? 'אין דפים שמתאימים לסינון.' : 'אין עדיין דפים. הם יופיעו כאן ברגע ששופט יסרוק דף, או אחרי העלאת סריקות.'),
  ].filter(Boolean));
}

/** The bar above the list while choosing: how many pages are ticked, and downloading them. Ticked pages that the filter hides do not count. */
function drawExport(pages) {
  const { exporter, opener, sheets } = scansView;
  opener.hidden = !sheets.length;
  opener.setAttribute('aria-expanded', picking);
  exporter.hidden = !picking;
  if (!picking) return exporter.replaceChildren();
  const list = pages.filter((s) => chosen.has(s.id));
  const all = pages.length > 0 && list.length === pages.length;
  const photos = list.filter((s) => s.hasPhoto);
  const link = (file, label, some, look = '') => (some.length
    ? h('a', { class: `button ${look}`, target: '_blank', href: `/api${url(`/${file}`)}${filter.state !== 'discarded' && list.length === current(sheets).length ? '' : `?ids=${some.map((s) => s.id)}`}` }, label)
    : h('button', { type: 'button', class: look, disabled: true }, label));
  const every = h('input', { type: 'checkbox', checked: all, disabled: !pages.length, onchange: () => { pages.forEach((s) => (all ? chosen.delete(s.id) : chosen.add(s.id))); drawScans(); } });
  every.indeterminate = list.length > 0 && !all;
  const refocus = exporter.querySelector('input') === document.activeElement;
  exporter.replaceChildren(
    h('div', { class: 'export-head' }, h('h2', {}, 'בחירת דפים להורדה'), h('button', { type: 'button', class: 'link', onclick: () => pick(false) }, 'ביטול הבחירה')),
    h('label', { class: 'pick-all' }, every, 'בחירת הכול'),
    h('p', { role: 'status', class: list.length ? null : 'muted' }, !list.length ? 'מסמנים בתיבה שליד הדף' : list.length === 1 ? 'נבחר דף אחד' : `נבחרו ${list.length} דפים`,
      photos.length > 0 && photos.length < list.length && h('small', { class: 'muted' }, photos.length === 1 ? 'רק אחד מהם צולם' : `רק ${photos.length} מהם צולמו`)),
    h('div', { class: 'actions' }, link('scans.pdf', 'הורדת PDF', list, 'primary'), link('photos.zip', 'הורדת צילומים (ZIP)', photos)));
  if (refocus) every.focus({ preventScroll: true });
}

let shown = ''; // what the results tab shows now, so it is drawn again only after a change
async function resultsTab(late) {
  const data = await api('GET', url('/results'));
  if (late()) return;
  const next = JSON.stringify([comp, data]);
  if (document.querySelector('.scores-page') && (pressed || shown === next)) return;
  shown = next;
  const { competition: c, judges, rows } = data;
  const nth = Array.from({ length: c.rounds }, (_, i) => i);
  const best = c.rounds >= 3;
  const name = (p) => h('th', { scope: 'row', class: 'who-is' }, h('bdi', {}, p.name));
  const table = (title, head, body, ...more) => h('section', { class: 'card' }, h('h2', {}, title),
    h('div', { class: 'scroll' }, h('table', { class: 'scores' }, h('thead', {}, h('tr', {}, head.map((t) => h('th', { scope: 'col', class: t === 'מתחרה' ? 'who-is' : null }, h('bdi', {}, t))))), h('tbody', {}, body))), ...more);
  const byNumber = [...rows].sort((a, b) => a.number - b.number);
  frame('results', !rows.length || !judges.length ? h('p', { class: 'card empty' }, 'יש להוסיף קודם שופטים ומתחרים.') : h('div', { class: 'scores-page' },
    h('div', { class: 'bar' }, h('p', { class: 'muted' }, 'רק דפים מאושרים נספרים. הממוצע מופיע אחרי אישור הדפים של כל השופטים.'),
      comp.exercises.length > 0 && h('div', { class: 'actions' },
        rows.some((p) => p.rounds.some((r) => r.judges > 0)) && h('a', { class: 'button', href: `/api${url('/judging.pdf')}`, target: '_blank', title: 'כל הדפים המאושרים, לפי מתחרה, שופט וסבב' }, 'ייצוא שיפוט'),
        h('a', { class: 'button primary', href: `/api${url('/results.pdf')}`, target: '_blank' }, 'ייצוא תוצאות'))),
    nth.map((r) => table(`סבב ${r + 1}`, ['מתחרה', ...judges, 'ממוצע'], byNumber.map((p) => h('tr', {}, name(p),
      p.rounds[r].byJudge.map((s) => h('td', {}, s === null ? '–' : s.toFixed(1))), h('td', { class: 'sum' }, showScore(p.rounds[r].score)))))),
    table('סיכום', ['מקום', 'מתחרה', ...nth.map((r) => `סבב ${r + 1}`), c.status === 'finished' ? 'תוצאה סופית' : 'תוצאה'], rows.map((p) => h('tr', {}, h('td', {}, p.place ?? '–'), name(p),
      p.rounds.map((x, i) => {
        const counted = p.counted.includes(i + 1);
        return h('td', {}, best && counted ? h('mark', { title: 'נבחר לחישוב' }, showScore(x.score ?? 0)) : showScore(x.score ?? (counted ? 0 : null)));
      }), h('td', { class: 'sum' }, showScore(p.final)))),
    h('p', { class: 'muted note' }, best ? 'התוצאה היא ממוצע שני הסבבים הגבוהים. הסבבים שנבחרו לחישוב מודגשים.'
      : c.rounds === 2 ? 'התוצאה היא ממוצע שני הסבבים.' : 'התוצאה היא הניקוד של הסבב.'))));
}

/** The fields of one page. Used to approve a scan, to correct a page and to type results in by hand. */
function sheetFields(s) {
  const choose = (list, value) => {
    const el = h('select', { required: true }, h('option', { value: '' }, 'בחירה…'), list.map((x) => h('option', { value: x.id }, x.name)));
    el.value = value ?? '';
    return el;
  };
  const judge = choose(comp.judges, s.judgeId);
  const competitor = choose(comp.competitors, s.competitorId);
  const round = choose(Array.from({ length: comp.rounds }, (_, i) => ({ id: i + 1, name: String(i + 1) })), s.round);
  const date = h('input', { type: 'date', required: true, value: s.date ?? '' });
  const total = h('output');
  const inputs = s.marks.map((m) => h('input', { type: 'number', min: 0, max: 10, step: 'any', required: true, inputmode: 'decimal', value: m.mark ?? '',
    'aria-label': `ציון: ${m.name}`, class: s.problems.some((p) => p.startsWith(`${m.name}:`)) ? (m.mark === null ? 'flag' : 'flag maybe') : null, oninput: () => sum() }));
  const sum = () => { total.textContent = s.marks.reduce((t, m, i) => t + Number(inputs[i].value) * m.k, 0).toFixed(1); };
  sum();
  const circles = s.read?.by === 'circles';
  const asRead = (value, label = circles ? 'סומן בדף: ' : 'ה-AI קרא: ') => s.read && h('small', { class: 'muted' }, label, h('bdi', {}, value || 'לא נמצא'));
  return {
    nodes: [
      h('div', { class: 'grid' },
        h('div', {}, field('מתחרה', competitor), asRead(s.read?.competitor)), h('div', {}, field('שופט', judge), asRead(s.read?.judge)),
        h('div', {}, field('סבב', round), asRead(s.read?.round && String(s.read.round))), h('div', {}, field('תאריך', date), asRead(showDate(s.read?.date), circles ? (s.read.datePrinted ? 'מודפס בדף: ' : 'יום הסריקה: ') : undefined))),
      h('table', { class: 'marktable' },
        h('thead', {}, h('tr', {}, h('th', {}, '#'), h('th', {}, 'תרגיל'), h('th', {}, 'K'), s.read && h('th', {}, circles ? 'נקרא' : 'AI'), h('th', {}, 'ציון'))),
        h('tbody', {}, s.marks.map((m, i) => h('tr', {}, h('td', {}, i + 1), h('td', {}, m.name), h('td', {}, m.k),
          s.read && h('td', { class: m.read === null || m.read > 10 ? 'ai unsure' : m.unclear ? 'ai unsure maybe' : 'ai' }, m.read ?? '–', m.unclear && ' ?'), h('td', {}, inputs[i]))))),
      h('p', { class: 'total' }, total, h('small', {}, ' נקודות')),
    ],
    /** Sends the page. Returns false if the admin chose not to replace an earlier one. */
    async send(method, path) {
      const body = { judgeId: judge.value, competitorId: competitor.value, round: round.value, date: date.value,
        marks: Object.fromEntries(s.marks.map((m, i) => [m.exerciseId, Number(inputs[i].value)])) };
      try { await api(method, path, body); } catch (err) {
        if (!err.data?.duplicate) throw err;
        if (!confirm(`${err.message}\nלהחליף את הדף הקודם בדף הזה?`)) return false;
        await api(method, path, { ...body, replace: true });
      }
      return true;
    },
    clear() {
      competitor.value = '';
      inputs.forEach((x) => { x.value = ''; });
      sum();
      competitor.focus();
    },
  };
}

function manual() {
  if (!comp.exercises.length) return frame('scans', h('p', { class: 'card empty' }, 'יש להוסיף תרגילים קודם.'));
  const fields = sheetFields({ date: comp.date, problems: [], read: null,
    marks: comp.exercises.map((e) => ({ exerciseId: e.id, name: e.name, k: e.k, mark: null })) });
  const [who, marks, total] = fields.nodes;
  frame('scans', h('a', { href: `#c/${comp.id}/scans`, class: 'back' }, 'חזרה לסריקות'),
    h('form', { class: 'card manual', onsubmit: act(async () => {
      if (!await fields.send('POST', url('/sheets'))) return;
      toast('התוצאה נשמרה');
      fields.clear(); // the judge, round and date stay for the next competitor
      scrollTo(0, 0);
    }) }, h('div', {}, h('h2', {}, 'הזנת תוצאה ידנית'),
    h('p', { class: 'muted' }, 'הציונים של שופט אחד לטיסה אחת. אין צורך באישור נוסף. תרגיל שלא בוצע: 0.'),
    who), marks, h('div', { class: 'save' }, total, h('button', { class: 'primary' }, 'שמירה'))));
}

async function scanDetail(id, late) {
  const all = await api('GET', url('/sheets'));
  if (late()) return;
  const s = all.find((x) => x.id === id);
  const back = () => { location.hash = `#c/${comp.id}/scans`; };
  if (!s) return back();
  // After a decision, go straight to the next waiting page.
  const next = all.filter((x) => x.status === 'review' && x.id !== id).sort((a, b) => a.id - b.id)[0];
  const forward = () => { if (s.status === 'review' && next) location.hash = `#c/${comp.id}/scan/${next.id}`; else back(); };
  const fields = sheetFields(s);
  const original = `/api/admin/sheets/${s.id}/image`;
  const page = (turn) => `/api/admin/sheets/${s.id}/page${turn ? `?turn=${turn}` : ''}`;
  let turn = 0;
  const picture = h('img', { src: page(0), alt: 'דף השיפוט. נפתח בגודל מלא.' });
  // Highlights the rows that need a look: yellow is not certain, red could not be read. They turn with the picture.
  const marker = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  marker.setAttribute('viewBox', '0 0 1 1');
  marker.setAttribute('preserveAspectRatio', 'none');
  marker.setAttribute('aria-hidden', 'true');
  picture.onload = () => marker.replaceChildren(...s.bands.map(({ points, failed }) => {
    const strip = document.createElementNS(marker.namespaceURI, 'polygon');
    if (failed) strip.setAttribute('class', 'failed');
    strip.setAttribute('points', points.map(([x, y]) => [[x, y], [1 - y, x], [1 - x, 1 - y], [y, 1 - x]][turn].join()).join(' '));
    return strip;
  }));
  const full = h('a', { href: page(0), target: '_blank', class: 'photo' }, h('span', { class: 'marked' }, picture, marker));
  picture.onerror = () => { marker.remove(); if (!picture.src.endsWith(original)) full.href = picture.src = original; };
  const rotate = () => { turn = (turn + 1) % 4; full.href = picture.src = page(turn); };
  frame('scans',
    h('div', { class: 'bar' }, h('a', { href: `#c/${comp.id}/scans`, class: 'back' }, 'חזרה לסריקות'),
      h('span', { class: `badge ${s.status === 'review' ? 'waiting' : s.status}` }, STATUS[s.status])),
    s.problems.length > 0 && h('ul', { class: 'card problems' }, s.problems.map((p) => h('li', {}, p))),
    h('div', { class: s.hasPhoto ? 'review' : null },
      s.hasPhoto && h('div', { class: 'paper' }, full,
        s.bands.length > 0 && h('p', { class: 'marked-key' }, s.bands.some((b) => !b.failed) && h('span', {}, 'לא ודאי'),
          s.bands.some((b) => b.failed) && h('span', { class: 'failed' }, 'לא נקרא או לא תקין')),
        h('div', { class: 'paper-tools' }, h('button', { type: 'button', onclick: rotate }, 'סיבוב'),
          h('a', { href: original, target: '_blank' }, 'התמונה המקורית שצולמה'))),
      s.status === 'processing' ? h('p', { class: 'card' }, 'הדף עדיין בקריאה.') :
      h('form', { class: 'card', onsubmit: act(async () => {
        if (!await fields.send('PUT', `/admin/sheets/${s.id}`)) return;
        toast('הדף אושר');
        forward();
      }) }, fields.nodes,
      h('div', { class: 'actions' },
        h('button', { class: 'primary' }, s.status === 'accepted' ? 'שמירת השינויים' : 'אישור הדף'),
        s.status === 'review' && s.hasPhoto && h('button', { type: 'button', onclick: act(async () => { await api('POST', `/admin/sheets/${s.id}/read-again`, {}); back(); }) }, 'קריאה חוזרת'),
        s.status !== 'discarded' && h('button', { type: 'button', class: 'link danger', onclick: act(async () => {
          if (!confirm('להסיר את הדף? הוא לא ייספר, ויוסתר מהרשימה. אפשר למצוא אותו בסינון לפי סטטוס.')) return;
          await api('POST', `/admin/sheets/${s.id}/discard`, {});
          forward();
        }) }, 'הסרת הדף')))));
}

async function route() {
  clearInterval(timer);
  const mine = ++visit;
  const late = () => mine !== visit;
  try {
    const [, id, tab, sub] = /^#c\/(\d+)\/(\w+)(?:\/(\d+))?/.exec(location.hash) ?? [];
    if (tab !== 'scans' && tab !== 'scan') { picking = false; chosen.clear(); }
    const defaultsPage = /^#defaults(?:\/(\d+))?$/.exec(location.hash);
    if (defaultsPage) return await defaults(late, Number(defaultsPage[1]));
    if (location.hash === '#new') {
      const sets = await api('GET', '/admin/exercise-sets');
      return late() ? undefined : createForm(sets);
    }
    if (!id) return await home();
    const opened = await api('GET', `/admin/competitions/${id}`);
    if (late()) return;
    comp = opened;
    if (tab === 'exercises') exercises();
    else if (tab === 'print') print();
    else if (tab === 'manual') manual();
    else if (tab === 'scan') await scanDetail(Number(sub), late);
    else if (tab === 'scans' || tab === 'results') {
      const draw = tab === 'scans' ? scans : resultsTab;
      await draw(late);
      if (late()) return;
      timer = setInterval(act(async () => {
        const next = await api('GET', url());
        if (late()) return;
        comp = next;
        await draw(late);
      }), 4000);
    } else setup();
  } catch (err) {
    if (late()) return;
    if (err.status === 404) location.hash = '#';
    else if (err.status === 401) login();
    else show(h('div', { class: 'card empty' }, h('p', {}, err.message), h('button', { onclick: route }, 'ניסיון נוסף')));
  }
}
addEventListener('hashchange', async () => {
  scrollTo(0, 0);
  const mine = visit + 1;
  await route();
  if (mine !== visit) return;
  for (const el of main.children) if (!el.matches('.hero')) enter(el, 0, 14, 650); // only when moving to another page, not on the timer
});
route();
