import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import bidiFactory from 'bidi-js';
import PDFDocument from 'pdfkit';
import { CODE, FINDER, TICK, codeBits, geometry } from './circles.js';

const dejavu = join(dirname(createRequire(import.meta.url).resolve('dejavu-fonts-ttf/package.json')), 'ttf');
const rubik = fileURLToPath(new URL('./fonts/', import.meta.url));
// Everything is printed in black and white: no colours and no grey areas.
const INK = '#000', EDGE = '#777', SOFT = '#333';
const RTL = /[\u0590-\u08ff]/;
const bidi = bidiFactory();
/** The characters in the order they are drawn from left to right. PDFKit has no mixed-direction support. */
const visual = (s) => bidi.getReorderedString(s, bidi.getEmbeddingLevels(s, 'rtl'));

/** Rubik comes as one file per alphabet. DejaVu covers everything else. */
const SCRIPTS = [['hebrew', /[\u0590-\u05ff\u20aa]/], ['latin', /[\u0020-\u007e\u00a0-\u00ff\u2013\u2014\u2018-\u201e]/],
  ['latin-ext', /[\u0100-\u024f]/], ['cyrillic', /[\u0400-\u045f\u0490\u0491]/]];
const scriptOf = (c) => SCRIPTS.find(([, test]) => test.test(c))?.[0] ?? 'other';

/** Writes one line of text, made smaller until it fits. Returns where the text starts on the left. */
function writer(doc) {
  return (text, x, y, width, { font = 'regular', size = 10, align = 'right', color = INK } = {}) => {
    const s = String(text);
    const rtl = RTL.test(s);
    // Hebrew is drawn one character at a time so PDFKit cannot turn the order around again.
    const parts = [];
    for (const c of rtl ? visual(s) : s) {
      const script = scriptOf(c);
      if (!rtl && parts.at(-1)?.script === script) parts.at(-1).text += c;
      else parts.push({ script, text: c });
    }
    const widthOf = (p) => doc.font(`${font}-${p.script}`).widthOfString(p.text);
    const measure = () => parts.reduce((sum, p) => sum + widthOf(p), 0);
    doc.fontSize(size).fillColor(color);
    let total = measure();
    while (size > 5 && total > width) { doc.fontSize((size -= 0.5)); total = measure(); }
    const start = x + { left: 0, center: 0.5, right: 1 }[align] * (width - total);
    let at = start;
    for (const p of parts) {
      const w = widthOf(p); // also selects the font
      doc.text(p.text, at, y, { lineBreak: false });
      at += w;
    }
    return start;
  };
}

/** A soft box with a small title, for a name or a date. */
function box(doc, line, label, x, y, w, h, value, align = 'right') {
  doc.lineWidth(0.7).roundedRect(x, y, w, h, 5).fillAndStroke('#fff', INK);
  line(label, x + 7, y + 4, w - 14, { size: 7.5, color: INK, align });
  if (value) line(value, x + 7, y + h / 2 - 2.5, w - 14, { font: 'bold', size: 13.5, align });
}
/** The horizontal eight from the app's logo. */
function logo(doc, x, y, w) {
  const h = w * 0.42, m = x + w / 2, c = y + h / 2;
  doc.lineWidth(1.5).strokeColor(INK).moveTo(m, c)
    .bezierCurveTo(x + w * 0.64, y - h * 0.1, x + w, y - h * 0.15, x + w, c).bezierCurveTo(x + w, y + h * 1.15, x + w * 0.64, y + h * 1.1, m, c)
    .bezierCurveTo(x + w * 0.36, y - h * 0.1, x, y - h * 0.15, x, c).bezierCurveTo(x, y + h * 1.15, x + w * 0.36, y + h * 1.1, m, c).stroke();
}

/** The second line of the heading of a page. `competition` is the row of the database. */
const sheetOf = (competition) => ['דף שיפוט', competition.exercise_set].filter(Boolean).join(' ');

function drawPage(doc, exercises, competition) {
  const L = 42, W = doc.page.width - 84;
  const line = writer(doc);

  line(competition.name, L + 50, 28, W - 50, { font: 'bold', size: 19 });
  line(sheetOf(competition), L + 50, 52, W - 50, { size: 12 });
  logo(doc, L, 38, 38);
  const field = (label, x, y, width) => box(doc, line, label, x, y, width, 46);
  const half = (W - 10) / 2;
  field('מתחרה', L + half - 50, 72, half + 60);
  field('סבב', L, 72, half - 60);
  field('שופט', L + half - 50, 124, half + 60);
  field('תאריך (יום / חודש / שנה)', L, 124, half - 60);

  const top = 184, headH = 22, bottom = doc.page.height - 66;
  const rowH = Math.min(38, (bottom - top - headH) / Math.max(exercises.length, 1));
  // Columns from right to left: number, exercise, K, mark.
  const cols = [30, W - 30 - 50 - 130, 50, 130];
  const x = cols.map((_, i) => L + W - cols.slice(0, i + 1).reduce((a, w) => a + w, 0));
  const cell = (text, i, y, h, opt = {}) => {
    const size = Math.min(opt.size ?? 11, h * 0.55);
    line(text, x[i] + 6, y + (h - size * 1.17) / 2, cols[i] - 12, { ...opt, size });
  };
  doc.roundedRect(L, top, W, headH, 5).fill(INK);
  ['#', 'תרגיל', 'מקדם', 'ציון (0 עד 10)'].forEach((t, i) =>
    cell(t, i, top, headH, { font: 'bold', size: 10, color: '#fff', align: i > 1 ? 'center' : 'right' }));
  exercises.forEach((e, n) => {
    const y = top + headH + n * rowH;
    cell(n + 1, 0, y, rowH, { size: 9 });
    cell(e.name, 1, y, rowH, { size: 12 });
    cell(e.k, 2, y, rowH, { size: 11, align: 'center' });
    doc.lineWidth(0.5).strokeColor(EDGE).moveTo(L, y + rowH).lineTo(L + W, y + rowH).stroke();
  });
  const end = top + headH + exercises.length * rowH;
  doc.lineWidth(1.2).strokeColor(INK).rect(x[3], top + headH, cols[3], end - top - headH).stroke();
  line('יש לכתוב מספר ברור אחד בכל תיבה. תרגיל שלא בוצע: 0. לתיקון ציון, יש למחוק אותו בקו ולכתוב את החדש לידו.',
    L, doc.page.height - 54, W, { size: 8 });
}

function newDoc(out, title, layout = 'portrait') {
  const doc = new PDFDocument({ size: 'A4', layout, margin: 0, info: { Title: title, Language: 'he' } });
  for (const [name, weight, fallback] of [['regular', 400, 'DejaVuSans.ttf'], ['bold', 700, 'DejaVuSans-Bold.ttf']]) {
    for (const [script] of SCRIPTS) doc.registerFont(`${name}-${script}`, join(rubik, `rubik-${script}-${weight}.ttf`));
    doc.registerFont(`${name}-other`, join(dejavu, fallback));
  }
  doc.pipe(out);
  return doc;
}

/** The page for handwritten numbers, read by AI. */
export function scoreSheetPdf(out, exercises, competition) {
  const doc = newDoc(out, 'דף שיפוט');
  drawPage(doc, exercises, competition);
  doc.end();
}

/**
 * Pages with circles, read by the app itself. `id` is printed as a code and says which exercises are on them.
 * One page for every flight { judge, competitor, round, date }, or one general page without `flights`.
 */
export function circleSheetPdf(out, id, exercises, competition, flights = [null]) {
  const doc = newDoc(out, 'דפי שיפוט');
  const line = writer(doc);
  flights.forEach((flight, i) => {
    if (i) doc.addPage();
    drawCirclePage(doc, line, id, exercises, competition, flight);
  });
  doc.end();
}

/**
 * With `typed` { marks, total } this shows results that were typed in: the same page with the marks filled in.
 * It has no corner marks and no code, so it can not be scanned as if a judge had filled it in.
 */
function drawCirclePage(doc, line, id, exercises, competition, flight, typed) {
  const g = geometry(exercises.length);
  const square = (x, y, size, color) => doc.rect(x - size / 2, y - size / 2, size, size).fill(color);
  if (typed) doc.lineWidth(1.2).strokeColor(INK).roundedRect(56, 24, 150, 26, 5).stroke();
  if (typed) line('הוזן ידנית', 56, 28, 150, { font: 'bold', size: 15, align: 'center' });
  if (!typed) for (const [x, y] of FINDER.at) {
    square(x, y, FINDER.module * 7, '#000');
    square(x, y, FINDER.module * 5, '#fff');
    square(x, y, FINDER.module * 3, '#000');
  }
  if (!typed) codeBits(id).forEach((bit, i) => bit && doc.rect(CODE.x + i * CODE.cell, CODE.y, CODE.cell + 0.1, CODE.height).fill('#000'));
  // The competition and the kind of page. A long name goes on a line of its own, so that it never touches the code.
  const long = competition.name.length > 18;
  const left = long ? 539 : line(competition.name, 455, 28, 80, { font: 'bold', size: 12.5 });
  logo(doc, left - 23, 30.5, 19);
  if (long) line(competition.name, 215, 44, 320, { font: 'bold', size: 11 });
  line(sheetOf(competition), 215, long ? 58 : 45, 320, { size: 9.5 });
  if (!typed) line(`דף ${id}`, 64, 30, 90, { size: 8, align: 'left', color: SOFT });

  // For people only. The app reads the circles below, not these.
  const [y, h] = long ? [72, 35] : [60, 41];
  box(doc, line, 'שם המתחרה', 364, y, 175, h, flight?.competitor?.name);
  box(doc, line, 'שם השופט', 218, y, 140, h, flight?.judge?.name);
  box(doc, line, 'תאריך', 124, y, 88, h, flight?.date?.split('-').reverse().join('/'), 'center');
  box(doc, line, 'סבב', 56, y, 62, h, flight?.round, 'center');

  const ticks = (y) => !typed && TICK.x.forEach((x) => square(x, y, TICK.size, '#000'));
  const circle = (x, y, r, label, small) => {
    doc.lineWidth(0.8).circle(x, y, r).fillAndStroke('#fff', '#555');
    if (small) return line(label, x - 9, y - r * 3.35, 18, { size: r * 2, align: 'center', color: INK }); // above, so the circle is quick to fill
    const size = r * (label.length > 1 ? 0.95 : 1.15);
    line(label, x - r, y - size * 0.6, r * 2, { size, align: 'center', color: '#b8b8b8' }); // pale, so light pencil still stands out
  };
  const printed = flight && {
    tens: Math.floor(flight.competitor?.number / 10), ones: flight.competitor?.number % 10, judge: flight.judge?.number, round: flight.round,
  };
  const field = (name, label, first, labelX) => {
    const f = g.header[name];
    f.x.forEach((x, i) => {
      if (printed?.[name] === first + i) doc.circle(x, f.y, f.r).fill('#000');
      else circle(x, f.y, f.r, String(first + i));
    });
    line(label, labelX, f.y - 5, 60, { font: 'bold', size: 8.5 });
  };
  field('tens', 'מתחרה: עשרות', 0, 479);
  field('ones', 'מתחרה: יחידות', 0, 479);
  field('judge', 'מספר שופט', 1, 235);
  field('round', 'סבב', 1, 235);
  ticks(g.header.tens.y);
  ticks(g.header.ones.y);

  const { rows, top, rowHeight } = g;
  const end = top + rows.length * rowHeight;
  doc.lineWidth(0.4).strokeColor(EDGE);
  rows.slice(1).forEach((_, i) => doc.moveTo(56, top + (i + 1) * rowHeight).lineTo(539, top + (i + 1) * rowHeight).stroke());
  for (const x of [289, 321]) doc.moveTo(x, top).lineTo(x, end).stroke(); // the half point stands apart from the marks
  doc.lineWidth(0.9).strokeColor(INK).roundedRect(56, 162, 483, end - 162, 6).stroke();
  doc.roundedRect(56, 162, 483, 20, 6).fill(INK);
  const head = (text, x, w, align = 'center') => line(text, x, 166.5, w, { font: 'bold', size: 9.5, align, color: '#fff' });
  head('ציון', 68, 210); head('חצי +', 288, 34); head('מקדם', 319, 30); head('תרגיל', 350, 163, 'right'); head('#', 516, 20);
  exercises.forEach((e, i) => {
    const { x: xs, y, r } = rows[i];
    const mark = typed?.marks[e.id] ?? null;
    xs.forEach((x, n) => {
      circle(x, y, r, n === 11 ? '½' : String(n), true);
      if (mark !== null && (n === 11 ? mark % 1 > 0 : n === Math.floor(mark))) doc.circle(x, y, r).fill('#000');
    });
    ticks(y);
    const mid = top + (i + 0.5) * rowHeight;
    line(e.k, 322, mid - 6, 24, { font: 'bold', size: 10, align: 'center', color: INK });
    line(e.name, 350, mid - 7, 163, { size: 11.5 });
    line(i + 1, 516, mid - 5.5, 20, { size: 9, align: 'center', color: SOFT });
  });

  if (typed) {
    line(`סה"כ: ${typed.total.toFixed(1)} נקודות`, 56, 776, 483, { font: 'bold', size: 13 });
    line('הדף נוצר מציונים שהוקלדו במערכת. אין לו צילום.', 56, 795, 483, { size: 9, color: SOFT });
    return;
  }

  // How to fill a circle, shown and explained.
  const sample = (x, label, draw) => {
    doc.lineWidth(0.8).circle(x, 782, 6).fillAndStroke('#fff', '#555');
    draw(x);
    line(label, x - 20, 791, 40, { size: 8, align: 'center', color: SOFT });
  };
  sample(80, 'נכון', (x) => doc.circle(x, 782, 6).fill('#000'));
  sample(112, 'לא נכון', (x) => doc.lineWidth(1.3).strokeColor('#000').moveTo(x - 3, 782).lineTo(x - 0.5, 785).lineTo(x + 4, 778).stroke());
  line('יש למלא עיגול אחד בכל שורה, מלא וכהה. חצי נקודה: למלא גם ½. תרגיל שלא בוצע: 0.', 140, 776, 391, { size: 9 });
  line('טעות? יש למלא גם את העיגול הנכון ולכתוב את הציון לידו. המנהל יבדוק.' + (flight ? '' : ' מתחרה 1 עד 9: עשרות 0.'), 140, 790, 391, { size: 9 });
}

/** The numbers judges need for the circles. */
export function numbersPdf(out, { competition, judges, competitors }) {
  const doc = newDoc(out, 'מספרי מתחרים ושופטים');
  const line = writer(doc);
  const width = doc.page.width - 84;
  let y = 40;
  const need = (space) => { if (y + space > doc.page.height - 40) { doc.addPage(); y = 40; } };
  line(competition.name, 42, y, width, { font: 'bold', size: 20 });
  logo(doc, 42, y + 4, 38);
  y += 34;
  for (const [title, list] of [['שופטים', judges], ['מתחרים', competitors]]) {
    need(60);
    line(title, 42, y, width, { font: 'bold', size: 13, color: INK });
    y += 24;
    for (const p of list) {
      need(26);
      doc.lineWidth(0.7).strokeColor(INK).roundedRect(42 + width - 32, y - 2.5, 32, 19, 5).stroke();
      line(p.number, 42 + width - 32, y - 1, 32, { font: 'bold', size: 13, align: 'center' });
      line(p.name, 42, y, width - 44, { size: 12 });
      doc.lineWidth(0.4).strokeColor(EDGE).moveTo(42, y + 21.5).lineTo(42 + width, y + 21.5).stroke();
      y += 26;
    }
    y += 14;
  }
  doc.end();
}

/** Every result: a table for each round with every judge's score, then the summary. `data` is results(..., { perJudge: true }). */
export function resultsPdf(out, { competition: c, judges, maxScore, rows }) {
  const doc = newDoc(out, `תוצאות: ${c.name}`, judges.length > 6 ? 'landscape' : 'portrait');
  const line = writer(doc);
  const L = 42, W = doc.page.width - 84, bottom = doc.page.height - 40;
  const rowH = 20, headH = 28;
  let y = 36;
  const finished = c.status === 'finished';
  line(c.name, L + 50, y, W - 50, { font: 'bold', size: 20 });
  logo(doc, L, y + 4, 38);
  // Separate pieces, so the date keeps its own direction.
  const facts = [c.date.split('-').reverse().join('/'), c.location, `ניקוד מרבי: ${maxScore}`, finished ? 'תוצאות סופיות' : 'תוצאות ביניים'].filter(Boolean);
  facts.forEach((f, i) => line(f, L + W - (i + 1) * (W / facts.length), y + 29, W / facts.length - 6, { size: 10.5 }));
  y += 56;

  /** cols: [{ label, width }] from right to left. Cells: { text, bold, boxed }. The first column is a name. */
  const table = (title, cols, body) => {
    const xs = cols.map((_, i) => L + W - cols.slice(0, i + 1).reduce((a, col) => a + col.width, 0));
    const cell = (i, top, h, draw) => { doc.save().rect(xs[i], top, cols[i].width, h).clip(); draw(xs[i] + 4, cols[i].width - 8); doc.restore(); };
    const align = (i) => (cols[i].name ? 'right' : 'center');
    const head = (text) => {
      line(text, L, y, W, { font: 'bold', size: 13 });
      y += 20;
      doc.roundedRect(L, y, W, headH, 5).fill(INK);
      cols.forEach((col, i) => cell(i, y, headH, (x, w) => {
        // A long name goes on two lines.
        const words = String(col.label).split(/\s+/);
        const half = Math.ceil(words.length / 2);
        const parts = words.length > 1 && w < 90 && col.label.length > 7 ? [words.slice(0, half).join(' '), words.slice(half).join(' ')] : [col.label];
        parts.forEach((p, n) => line(p, x, y + (parts.length > 1 ? 3.5 + n * 11 : 8.5), w, { font: 'bold', size: 9, align: align(i), color: '#fff' }));
      }));
      y += headH;
    };
    const height = 20 + headH + body.length * rowH;
    // On one page when it fits on one. A longer table starts here if there is room for a few rows.
    if (y + (height <= bottom - 36 ? height : 20 + headH + 3 * rowH) > bottom) { doc.addPage(); y = 36; }
    head(title);
    for (const cells of body) {
      if (y + rowH > bottom) { doc.addPage(); y = 36; head(`${title} (המשך)`); }
      cells.forEach((v, i) => cell(i, y, rowH, (x, w) => {
        if (v.boxed) doc.lineWidth(1.1).strokeColor(INK).roundedRect(x + w / 2 - Math.min(w, 58) / 2, y + 2.5, Math.min(w, 58), rowH - 5, 4).stroke();
        line(v.text, x, y + 4, w, { size: 10, align: align(i), font: v.bold ? 'bold' : 'regular' });
      }));
      y += rowH;
      doc.lineWidth(0.4).strokeColor(EDGE).moveTo(L, y).lineTo(L + W, y).stroke();
    }
    y += 22;
  };

  const show = (n, digits = 2) => (n === null ? '–' : n.toFixed(digits));
  const nameW = Math.min(170, W * 0.28);
  const lastW = 70;
  const nth = Array.from({ length: c.rounds }, (_, i) => i);
  const byNumber = [...rows].sort((a, b) => a.number - b.number);
  for (const r of nth) {
    table(`סבב ${r + 1}`, [{ label: 'מתחרה', width: nameW, name: true },
      ...judges.map((label) => ({ label, width: (W - nameW - lastW) / judges.length })), { label: 'ממוצע', width: judges.length ? lastW : W - nameW }],
    byNumber.map((p) => [{ text: p.name }, ...p.rounds[r].byJudge.map((s) => ({ text: show(s, 1) })), { text: show(p.rounds[r].score), bold: true }]));
  }
  const best = c.rounds >= 3;
  table('סיכום', [{ label: 'מקום', width: 40 }, { label: 'מתחרה', width: nameW, name: true },
    ...nth.map((r) => ({ label: `סבב ${r + 1}`, width: (W - nameW - 40 - lastW) / c.rounds })), { label: finished ? 'תוצאה סופית' : 'תוצאה', width: lastW }],
  rows.map((p) => [{ text: p.place ?? '–' }, { text: p.name },
    ...p.rounds.map((x, i) => { const counted = p.counted.includes(i + 1); return { text: show(x.score ?? (counted ? 0 : null)), bold: best && counted, boxed: best && counted }; }),
    { text: show(p.final), bold: true }]));
  if (y > bottom - 4) { doc.addPage(); y = 36; }
  line(best ? 'התוצאה היא ממוצע שני הסבבים הגבוהים. הסבבים שנבחרו לחישוב מסומנים במסגרת.' : c.rounds === 2 ? 'התוצאה היא ממוצע שני הסבבים.' : 'התוצאה היא הניקוד של הסבב.',
    L, y - 14, W, { size: 9 });
  doc.end();
}

/** One A4 page for each. pages: an async iterable of { title, jpeg }, or { title, typed } for results typed in by hand. The titles become the list of contents. */
export async function pagesPdf(out, title, pages) {
  const doc = newDoc(out, title);
  const line = writer(doc);
  let first = true;
  for await (const { title: name, jpeg, typed } of pages) {
    if (out.destroyed) return;
    if (!first) doc.addPage();
    first = false;
    // A clean page has 10 points cut from each side (see clean.js), so this prints it in its real size.
    if (typed) drawCirclePage(doc, line, null, typed.exercises, typed.competition, typed.flight, typed);
    else doc.image(jpeg, 10, 10, { fit: [doc.page.width - 20, doc.page.height - 20], align: 'center', valign: 'center' });
    doc.outline.addItem(name);
  }
  doc.end();
}
