import { crc32 } from 'node:zlib';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before } from 'node:test';
import Anthropic from '@anthropic-ai/sdk';
import { createApp } from '../server/app.js';
import { blankPageId, exerciseSets, openDb, printedPage, readyPageId } from '../server/db.js';
import { createReader } from '../server/reader.js';
import { fromCircles } from '../server/sheets.js';
import { photo } from './photo.js';

const PNG = Buffer.concat([Buffer.from('\x89PNG', 'latin1'), Buffer.alloc(200)]);
let base, server, db;
let nextRead; // what the fake reader returns
const cookies = {};

async function call(who, method, path, body, type) {
  const res = await fetch(base + path, {
    method,
    headers: { ...(cookies[who] && { cookie: cookies[who] }), ...(body && { 'content-type': type ?? 'application/json' }) },
    body: body && (type ? body : JSON.stringify(body)),
  });
  const set = res.headers.get('set-cookie');
  if (set) cookies[who] = set.split(';')[0];
  const isJson = res.headers.get('content-type')?.includes('json');
  return { status: res.status, body: isJson ? await res.json() : Buffer.from(await res.arrayBuffer()) };
}
async function scan(query = '') {
  const { status, body } = await call('judge', 'POST', `/api/judge/sheets${query}`, PNG, 'image/png');
  assert.equal(status, 202);
  for (;;) {
    const sheet = (await call('judge', 'GET', `/api/judge/sheets/${body.id}`)).body;
    if (sheet.status !== 'processing') return sheet;
    await new Promise((r) => setTimeout(r, 5));
  }
}
const page = (c, judge, competitor, round, mark, extra = {}) => ({
  isScoreSheet: true, judgeWritten: 'x', judgeId: c.judges[judge].id,
  competitorWritten: 'x', competitorId: c.competitors[competitor].id, round, date: '2026-12-25', unclearFields: [],
  marks: c.exercises.map((e) => ({ exerciseId: e.id, mark, unclear: false })), ...extra,
});

before(async () => {
  db = openDb(':memory:');
  const app = createApp({ db, adminPassword: 'test-admin', readPage: async () => {
    if (nextRead instanceof Error) throw nextRead;
    return nextRead;
  } });
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.closeAllConnections(); server.close(); });

let c, set; // set: the exercise set most tests use
test('admin area needs the password', async () => {
  assert.equal((await call('admin', 'GET', '/api/admin/competitions')).status, 401);
  assert.equal((await call('admin', 'POST', '/api/admin/login', { password: 'no' })).status, 401);
  assert.equal((await call('admin', 'POST', '/api/admin/login', { password: 'test-admin' })).status, 200);
  const [f2b, ...others] = (await call('admin', 'GET', '/api/admin/exercise-sets')).body;
  assert.deepEqual([f2b.name, others.length, f2b.exercises.length, f2b.exercises.reduce((s, e) => s + e.k, 0)], ['f2b', 0, 16, 131]);
  set = f2b.id;
  const put = (exercises) => call('admin', 'PATCH', `/api/admin/exercise-sets/${set}`, { exercises });
  assert.equal((await put([{ name: 'A', k: 1 }, { name: 'a', k: 1 }])).status, 400);
  assert.equal((await put([{ name: 'A', k: 0 }])).status, 400);
  // The other tests use 15 exercises with a K sum of 130, like the picture of the page with circles.
  assert.equal((await put(f2b.exercises.slice(1))).status, 200);
  const r = await call('admin', 'POST', '/api/admin/competitions', { exerciseSet: set,
    name: 'Cup', location: 'Field', date: '2026-12-25', rounds: 3, judges: ['Ann', 'Bob'], competitors: ['Zed', 'דנה כהן'],
  });
  assert.equal(r.status, 201);
  c = r.body;
  assert.match(c.pin, /^\d{4}$/);
  assert.equal(c.exercises.length, 15);
});
test('judge password, and a judge is not an admin', async () => {
  assert.equal((await call('judge', 'POST', '/api/judge/sheets', PNG, 'image/png')).status, 401);
  const login = await call('judge', 'POST', '/api/judge/login', { pin: c.pin });
  assert.equal(login.status, 200);
  assert.deepEqual(login.body, { name: 'Cup', date: '2026-12-25', status: 'live' });
  assert.deepEqual((await call('judge', 'GET', '/api/judge/me')).body, login.body);
  assert.equal((await call('judge', 'GET', '/api/admin/competitions')).status, 401);
});
async function approve(sheet) {
  const body = { judgeId: sheet.judgeId, competitorId: sheet.competitorId, round: sheet.round, date: sheet.date,
    marks: Object.fromEntries(sheet.marks.map((m) => [m.exerciseId, m.mark])) };
  return call('admin', 'PUT', `/api/admin/sheets/${sheet.id}`, body);
}
test('a scan counts only after the admin approves it', async () => {
  nextRead = page(c, 0, 0, 1, 5);
  const sheet = await scan();
  assert.equal(sheet.status, 'review');
  assert.deepEqual(sheet.problems, []);
  assert.equal(sheet.marks[0].read, 5);
  const score = async () => (await call('public', 'GET', `/api/results/${c.id}`)).body.rows.find((r) => r.name === 'Zed').final;
  assert.equal(await score(), null);
  assert.equal((await approve(sheet)).status, 200);
  // Two judges: one approved page is not enough, and the public must not see a part of the score.
  assert.equal(await score(), null);
  const zed = (await call('public', 'GET', `/api/results/${c.id}`)).body.rows.find((x) => x.name === 'Zed');
  assert.deepEqual([zed.rounds[0], zed.place], [{ score: null, judges: 1 }, null]);
  const { incomplete } = (await call('admin', 'GET', `/api/admin/competitions/${c.id}`)).body;
  assert.deepEqual(incomplete, [{ competitor: 'Zed', round: 1, missing: ['Bob'] }]);
});
test('scans give the final score', async () => {
  // K adds up to 130, so equal marks of 5 give 650 and 7 give 910.
  for (const [j, p, r, m] of [[1, 0, 1, 7], [0, 0, 2, 8], [1, 0, 2, 8], [0, 0, 3, 7], [1, 0, 3, 7], [0, 1, 1, 9]]) {
    nextRead = page(c, j, p, r, m);
    assert.equal((await approve(await scan())).status, 200);
  }
  const { body } = await call('public', 'GET', `/api/results/${c.id}`);
  assert.equal(body.maxScore, 1300);
  const zed = body.rows.find((r) => r.name === 'Zed');
  assert.deepEqual(zed.rounds.map((r) => r.score), [780, 1040, 910]);
  assert.equal(zed.final, 975);
  assert.deepEqual(zed.counted, [2, 3]);
  assert.equal(body.rows[0].name, 'Zed');
  assert.equal(body.rows[1].final, null); // one judge only
  assert.equal(body.pin, undefined);
  assert.equal(body.competition.pin, undefined);
});
test('the admin sees the score of every judge, the public does not', async () => {
  const path = `/api/admin/competitions/${c.id}/results`;
  assert.equal((await call('public', 'GET', path)).status, 401);
  assert.equal((await call('public', 'GET', `${path}.pdf`)).status, 401);
  const { body } = await call('admin', 'GET', path);
  assert.deepEqual(body.judges, ['Ann', 'Bob']);
  const [zed, dana] = body.rows;
  assert.deepEqual(zed.rounds.map((r) => r.byJudge), [[650, 910], [1040, 1040], [910, 910]]);
  assert.deepEqual(dana.rounds[0], { score: null, judges: 1, byJudge: [1170, null] });
  assert.equal((await call('admin', 'GET', `${path}.pdf`)).body.subarray(0, 5).toString(), '%PDF-');
  assert.doesNotMatch(JSON.stringify((await call('public', 'GET', `/api/results/${c.id}`)).body), /byJudge|Ann/);
});
test('unclear, missing, duplicate and failed pages are never counted', async () => {
  const good = page(c, 1, 1, 1, 6);
  nextRead = { ...good, marks: good.marks.map((m, i) => (i === 3 ? { ...m, mark: null } : m)) };
  assert.match((await scan()).problems[0], /לא נמצא ציון/);
  nextRead = { ...good, marks: good.marks.map((m, i) => (i === 3 ? { ...m, unclear: true } : m)) };
  assert.equal((await scan()).status, 'review');
  nextRead = { ...good, marks: good.marks.map((m) => ({ ...m, mark: 75 })) };
  assert.equal((await scan()).status, 'review');
  nextRead = { ...good, competitorId: null };
  assert.equal((await scan()).status, 'review');
  nextRead = { ...good, isScoreSheet: false };
  assert.equal((await scan()).status, 'review');
  nextRead = page(c, 0, 0, 1, 1);
  assert.match((await scan()).problems[0], /כבר קיים דף/);
  nextRead = new Error('boom');
  assert.equal((await scan()).status, 'review');
  const { body } = await call('public', 'GET', `/api/results/${c.id}`);
  assert.equal(body.rows.find((r) => r.name === 'Zed').final, 975);
});
test('retake replaces the earlier photo, admin corrects, replaces and discards', async () => {
  nextRead = page(c, 1, 1, 3, null);
  const first = await scan();
  const second = await scan(`?replaces=${first.id}`);
  assert.equal((await call('judge', 'GET', `/api/judge/sheets/${first.id}`)).body.status, 'discarded');
  const input = { judgeId: c.judges[0].id, competitorId: c.competitors[0].id, round: 1, date: '2026-12-25',
    marks: Object.fromEntries(c.exercises.map((e) => [e.id, 7])) };
  const clash = await call('admin', 'PUT', `/api/admin/sheets/${second.id}`, input);
  assert.equal(clash.status, 409);
  assert.ok(clash.body.duplicate);
  assert.equal((await call('admin', 'PUT', `/api/admin/sheets/${second.id}`, { ...input, replace: true })).status, 200);
  const zed = async () => (await call('public', 'GET', `/api/results/${c.id}`)).body.rows.find((r) => r.name === 'Zed');
  assert.equal((await zed()).rounds[0].score, 910);
  await call('admin', 'POST', `/api/admin/sheets/${second.id}/discard`);
  assert.deepEqual((await zed()).rounds[0], { score: null, judges: 1 });
  assert.equal((await call('admin', 'GET', `/api/admin/sheets/${second.id}/image`)).body.length, PNG.length);
  assert.equal((await call('admin', 'GET', `/api/admin/sheets/${second.id}/page?turn=4`)).status, 400);
  assert.equal((await call('judge', 'GET', `/api/admin/sheets/${second.id}/page`)).status, 401);
});
test('admin types results in without a photo', async () => {
  const url = `/api/admin/competitions/${c.id}/sheets`;
  const input = { judgeId: c.judges[1].id, competitorId: c.competitors[1].id, round: 2, date: '2026-12-25',
    marks: Object.fromEntries(c.exercises.map((e) => [e.id, 8])) };
  assert.equal((await call('judge', 'POST', url, input)).status, 401);
  const count = () => db.prepare('SELECT COUNT(*) FROM sheets').pluck().get();
  const before = count();
  assert.equal((await call('admin', 'POST', url, { ...input, marks: {} })).status, 400);
  assert.equal(count(), before);
  const { status, body } = await call('admin', 'POST', url, input);
  assert.equal(status, 201);
  assert.equal(body.status, 'accepted');
  assert.equal(body.hasPhoto, false);
  assert.equal((await call('admin', 'POST', url, input)).status, 409);
  assert.equal((await call('admin', 'POST', url, { ...input, replace: true })).status, 201);
  const row = (await call('public', 'GET', `/api/results/${c.id}`)).body.rows.find((r) => r.id === c.competitors[1].id);
  assert.deepEqual(row.rounds[1], { score: null, judges: 1 });
});
test('typed results can be exported, and the judging export goes by competitor, judge and round', async () => {
  const n = (await call('admin', 'POST', '/api/admin/competitions', { exerciseSet: set, name: 'Typed', location: '', date: '2026-12-25', rounds: 3, judges: ['Ann', 'Bob'], competitors: ['Dan', 'Eve'] })).body;
  const url = `/api/admin/competitions/${n.id}`;
  const pages = async (file) => (await call('admin', 'GET', `${url}/${file}`)).body.toString('latin1').match(/\/Type \/Page\b/g).length;
  assert.equal((await call('admin', 'GET', `${url}/judging.pdf`)).status, 404);
  for (const [who, judge, round, mark] of [[1, 0, 1, 6], [0, 1, 1, 5], [0, 0, 2, 8.5], [0, 0, 1, 7], [0, 0, 3, 4]]) {
    const typed = { judgeId: n.judges[judge].id, competitorId: n.competitors[who].id, round, date: '2026-12-25', marks: Object.fromEntries(n.exercises.map((e) => [e.id, mark])) };
    assert.equal((await call('admin', 'POST', `${url}/sheets`, typed)).status, 201);
  }
  assert.equal(await pages('scans.pdf'), 5);
  assert.equal(await pages('judging.pdf'), 5); // every approved page, also of a round that is not one of the best two
  // The list of contents shows the order. PDFKit writes these titles as UTF-16.
  const text = (await call('admin', 'GET', `${url}/judging.pdf`)).body.toString('latin1');
  const titles = [...text.matchAll(/\/Title \(\xfe\xff((?:\\[^]|[^\\)])*)\)/g)].map((m) => Buffer.from(m[1].replace(/\\([^])/g, '$1'), 'latin1').swap16().toString('utf16le'));
  assert.deepEqual(titles.filter((t) => t.includes(' - ')), ['Dan - Ann - סבב 1', 'Dan - Ann - סבב 2', 'Dan - Ann - סבב 3', 'Dan - Bob - סבב 1', 'Eve - Ann - סבב 1']);
  // A removed page is exported only if it is asked for.
  const { id } = (await call('admin', 'GET', `${url}/sheets`)).body[0];
  assert.ok((await call('admin', 'POST', `/api/admin/sheets/${id}/discard`)).status < 300);
  assert.equal(await pages('scans.pdf'), 4);
  assert.equal(await pages(`scans.pdf?ids=${id}`), 1);
  assert.equal((await call('admin', 'GET', `${url}/photos.zip`)).status, 404); // nothing was photographed
  assert.equal((await call('judge', 'GET', `${url}/judging.pdf`)).status, 401);
  assert.ok((await call('admin', 'DELETE', url)).status < 300);
});
test('a judge can report a waiting page but not undo an approval', async () => {
  nextRead = page(c, 1, 1, 3, 6);
  const sheet = await scan();
  const report = () => call('judge', 'POST', `/api/judge/sheets/${sheet.id}/report`);
  assert.equal((await report()).body.problems.length, 1);
  await approve(sheet);
  assert.equal((await report()).body.status, 'accepted');
});
test('results are pushed live', async () => {
  const res = await fetch(`${base}/api/results/${c.id}/live`);
  const reader = res.body.getReader();
  const next = async () => JSON.parse(new TextDecoder().decode((await reader.read()).value).slice(6));
  assert.equal((await next()).competition.status, 'live');
  await call('admin', 'PATCH', `/api/admin/competitions/${c.id}`, { status: 'finished' });
  assert.equal((await next()).competition.status, 'finished');
  await reader.cancel();
  assert.equal((await call('judge', 'POST', '/api/judge/sheets', PNG, 'image/png')).status, 409);
});
test('exercises, people and PIN rules', async () => {
  const url = `/api/admin/competitions/${c.id}`;
  const landing = c.exercises.at(-1);
  assert.equal((await call('admin', 'DELETE', `${url}/exercises/${landing.id}`)).body.exercises.length, 14);
  assert.equal((await call('public', 'GET', `/api/results/${c.id}`)).body.maxScore, 1250);
  assert.equal((await call('admin', 'POST', `${url}/exercises`, { name: 'נחיתה', k: 5 })).body.exercises.at(-1).id, landing.id);
  assert.equal((await call('admin', 'PATCH', `${url}/exercises/${landing.id}`, { move: -1 })).body.exercises[13].id, landing.id);
  assert.equal((await call('admin', 'DELETE', `${url}/judges/${c.judges[0].id}`)).status, 409);
  assert.equal((await call('admin', 'PATCH', url, { rounds: 2 })).status, 409);
  await call('admin', 'POST', `${url}/pin`);
  assert.equal((await call('judge', 'GET', '/api/judge/me')).status, 401);
});
test('a page with circles is read without AI', async () => {
  nextRead = new Error('the AI reader must not be used');
  const n = (await call('admin', 'POST', '/api/admin/competitions', { exerciseSet: set,
    name: 'Circles', location: '', date: '2026-12-25', rounds: 3, judges: ['Ann', 'Bob'], competitors: ['Zed', 'Dan'],
  })).body;
  assert.deepEqual(n.competitors.map((p) => p.number), [1, 2]);
  const pdf = await call('admin', 'GET', `/api/admin/competitions/${n.id}/circles.pdf`);
  assert.equal(pdf.body.subarray(0, 5).toString(), '%PDF-');
  assert.equal((await call('admin', 'GET', `/api/admin/competitions/${n.id}/numbers.pdf`)).status, 200);
  await call('judge', 'POST', '/api/judge/login', { pin: n.pin });
  const send = async (answers) => {
    const image = await photo(readFileSync(new URL('./fixtures/small-circle-page.png', import.meta.url)), answers, { width: 1200, height: 1600 });
    const { body } = await call('judge', 'POST', '/api/judge/sheets', image, 'image/jpeg');
    for (;;) {
      const sheet = (await call('judge', 'GET', `/api/judge/sheets/${body.id}`)).body;
      if (sheet.status !== 'processing') return sheet;
      await new Promise((r) => setTimeout(r, 20));
    }
  };
  const answers = { competitor: 2, judge: 1, round: 3, marks: Array(15).fill(7.5) };
  const other = await send(answers); // the picture shows page 7, which this competition never printed
  assert.match(other.problems[0], /לא מוכר/);
  const list = n.exercises.map((e) => e.id);
  db.prepare('INSERT INTO printed_pages (id, competition_id, exercise_ids) VALUES (7, ?, ?)').run(n.id, JSON.stringify(list)); // a blank page from before
  // Reordering after printing must not mix up the marks.
  await call('admin', 'PATCH', `/api/admin/competitions/${n.id}/exercises/${n.exercises[0].id}`, { move: 1 });
  answers.marks[0] = 3;
  const sheet = await send(answers);
  assert.deepEqual(sheet.problems, []);
  assert.deepEqual([sheet.status, sheet.competitor, sheet.judge, sheet.round, sheet.read.by], ['review', 'Dan', 'Ann', 3, 'circles']);
  assert.deepEqual(sheet.bands, []);
  answers.marks[1] = null; // a row left empty is highlighted as not read, on the clean picture
  const gap = await send(answers);
  answers.marks[1] = 7.5;
  assert.deepEqual(gap.bands.map((b) => b.failed), [true]);
  answers.marks[1] = 10.5; // read well, but not a mark
  const high = await send(answers);
  answers.marks[1] = 7.5;
  assert.deepEqual([high.bands.map((b) => b.failed), high.problems.filter((p) => p.includes('½')).length], [[true], 1]);
  // Export: clean pages as a PDF, the photos as they were taken as a ZIP.
  const scans = (file, ids) => call('admin', 'GET', `/api/admin/competitions/${n.id}/${file}${ids ? `?ids=${ids}` : ''}`);
  const book = await scans('scans.pdf', [gap.id, sheet.id]);
  assert.equal(book.body.toString('latin1').match(/\/Type \/Page\b/g).length, 2);
  const zip = (await scans('photos.zip', [sheet.id])).body;
  const photoOf = (await call('admin', 'GET', `/api/admin/sheets/${sheet.id}/image`)).body;
  assert.ok(zip.includes(photoOf) && zip.includes('Ann - סבב 3 - Dan'));
  assert.equal(zip.readUInt32LE(14), crc32(photoOf));
  assert.equal(zip.readUInt16LE(zip.length - 12), 1);
  assert.equal((await scans('photos.zip')).body.readUInt16LE((await scans('photos.zip')).body.length - 12), 4);
  assert.equal((await call('admin', 'GET', `/api/admin/competitions/${c.id}/photos.zip?ids=${sheet.id}`)).status, 404); // not from another competition
  assert.equal((await call('judge', 'GET', `/api/admin/competitions/${n.id}/photos.zip`)).status, 401);
  // The clean picture is made by the scan, not when the page is opened. Older scans get theirs once.
  const kept = () => db.prepare('SELECT data FROM sheet_pages WHERE sheet_id = ?').pluck().get(sheet.id);
  const clean = kept();
  assert.ok(clean.length > 10000);
  const shown = async () => (await call('admin', 'GET', `/api/admin/sheets/${sheet.id}/page`)).body;
  assert.ok(clean.equals(await shown()));
  db.prepare('DELETE FROM sheet_pages WHERE sheet_id = ?').run(sheet.id);
  assert.ok(clean.equals(await shown()));
  assert.ok(clean.equals(kept()));
  assert.equal(sheet.marks.find((m) => m.exerciseId === n.exercises[0].id).mark, 3);
  assert.equal(sheet.total, 130 * 7.5 - 2 * 4.5);
  assert.equal((await approve(sheet)).status, 200);
  // A ready page always has the competition's date printed; the day of the scan does not matter.
  assert.equal((await call('admin', 'PATCH', `/api/admin/competitions/${n.id}`, { date: '2027-01-02' })).status, 200);
  const flights = `/api/admin/competitions/${n.id}/flights.pdf`;
  const count = async (query) => (await call('admin', 'GET', flights + query)).body.toString('latin1').match(/\/Type \/Page\b/g).length;
  assert.equal(await count(''), 2 * 2 * 3);
  assert.equal(await count('?round=2&date=2030-05-05'), 4);
  assert.equal((await call('admin', 'GET', `${flights}?round=4`)).status, 400);
  const [j] = n.judges, [p] = n.competitors;
  assert.equal(await count(`?judge=${j.id}&competitor=&round=`), 2 * 3);
  assert.equal(await count(`?judge=&competitor=${p.id}&round=`), 2 * 3);
  assert.equal(await count(`?judge=${j.id}&competitor=${p.id}&round=2`), 1);
  assert.equal((await call('admin', 'GET', `${flights}?judge=${c.judges[0].id}`)).status, 400); // of another competition
  assert.equal((await call('admin', 'GET', `${flights}?competitor=x`)).status, 400);
  // The picture has code 7, so from here on it stands for the ready page.
  const codes = db.prepare('SELECT code FROM ready_pages WHERE competition_id = ?').pluck().all(n.id);
  assert.equal(codes.length, 1); // printing again without changes gives the same pages
  assert.ok(codes[0] >= 2 ** 16 && codes[0] < 2 ** 17);
  db.prepare("UPDATE printed_pages SET flight_date = '2027-01-02' WHERE id = 7").run();
  const ready = await send({ ...answers, round: 1 });
  assert.deepEqual([ready.date, ready.problems], ['2027-01-02', []]);
  const wrong = await send({ ...answers, competitor: 40, extra: [[4, 2]] });
  assert.equal(wrong.problems.length, 2);
  // The same ready page in another competition is refused.
  const m = (await call('admin', 'POST', '/api/admin/competitions', { exerciseSet: set,
    name: 'Second', location: '', date: '2026-12-25', rounds: 3, judges: ['Eve'], competitors: ['Kim', 'Lee'],
  })).body;
  await call('judge', 'POST', '/api/judge/login', { pin: m.pin });
  assert.match((await send(answers)).problems[0], /תחרות אחרת/);
  // A blank page is welcome, and its marks go to the exercises of the same name, in any order.
  db.prepare("UPDATE printed_pages SET flight_date = '' WHERE id = 7").run();
  await call('admin', 'PATCH', `/api/admin/competitions/${m.id}/exercises/${m.exercises[1].id}`, { move: -1 });
  const elsewhere = await send({ ...answers, marks: Array.from({ length: 15 }, (_, i) => i / 2) });
  assert.deepEqual([elsewhere.problems, elsewhere.competitor, elsewhere.judge], [[], 'Lee', 'Eve']);
  const printed = JSON.parse(db.prepare('SELECT exercise_ids FROM printed_pages WHERE id = 7').pluck().get())
    .map((id) => n.exercises.find((e) => e.id === id).name);
  for (const x of elsewhere.marks) assert.equal(x.mark, printed.indexOf(x.name) / 2);
  assert.equal((await call('admin', 'DELETE', `/api/admin/competitions/${n.id}`)).status, 200);
  assert.equal((await call('admin', 'DELETE', `/api/admin/competitions/${m.id}`)).status, 200);
});
test('blank pages fit every competition', async () => {
  const make = async (name) => (await call('admin', 'POST', '/api/admin/competitions', { exerciseSet: set, name, location: '', date: '2026-12-25', rounds: 1, judges: ['J'], competitors: ['P'] })).body;
  const [a, b] = [await make('A'), await make('B')];
  const ids = (x) => x.exercises.map((e) => e.id);
  const code = blankPageId(db, a.exercises);
  assert.ok(code >= 2 ** 17 && code < 2 ** 18);
  assert.equal(blankPageId(db, b.exercises), code);
  assert.deepEqual(printedPage(db, b.id, code), { exerciseIds: ids(b), date: '', notes: [] });
  // Another list: the exercises that exist here are filled in, the others are left out, and the admin is told.
  const odd = blankPageId(db, [{ id: 90001, name: 'Only there' }, { id: 90002, name: ` ${b.exercises[4].name} ` }]);
  const mixed = printedPage(db, b.id, odd);
  assert.deepEqual(mixed.exerciseIds, [null, ids(b)[4]]);
  assert.match(mixed.notes[0], /ואינם בתחרות.*"Only there"/);
  assert.match(mixed.notes[1], /ואינם מודפסים בדף/);
  // A new name after printing.
  await call('admin', 'PATCH', `/api/admin/competitions/${b.id}/exercises/${ids(b)[0]}`, { name: 'Renamed' });
  const renamed = printedPage(db, b.id, code);
  assert.match(renamed.notes.join(), /Renamed/);
  // Deleting the competition that printed the page changes nothing.
  await call('admin', 'DELETE', `/api/admin/competitions/${b.id}`);
  assert.deepEqual(printedPage(db, a.id, code).exerciseIds, ids(a));
  // Pages from another server.
  const foreign = (n) => (1 << 17) | (n << 12) | 1;
  const same = printedPage(db, a.id, foreign(15));
  assert.deepEqual(same.exerciseIds, ids(a));
  assert.match(same.notes[0], /לא מוכרת/);
  assert.deepEqual(printedPage(db, a.id, foreign(3)).exerciseIds, [null, null, null]);
  await call('admin', 'DELETE', `/api/admin/competitions/${a.id}`);
});
test('a ready page that no longer fits the competition says what is different', async () => {
  const url = (rest = '') => `/api/admin/competitions/${x.id}${rest}`;
  const x = (await call('admin', 'POST', '/api/admin/competitions', { exerciseSet: set, name: 'X', location: '', date: '2027-01-01', rounds: 1, judges: ['Ann', 'Bob'], competitors: ['Zed', 'Dan'] })).body;
  const y = (await call('admin', 'POST', '/api/admin/competitions', { exerciseSet: set, name: 'Y', location: '', date: '2027-01-01', rounds: 1, judges: ['Ann'], competitors: ['Zed'] })).body;
  const code = readyPageId(db, x.id);
  assert.equal(readyPageId(db, x.id), code);
  assert.deepEqual(printedPage(db, x.id, code).notes, []);
  assert.match(printedPage(db, y.id, code).error, /תחרות אחרת/);
  const unknown = code === 2 ** 16 ? code + 1 : code - 1;
  assert.match(printedPage(db, x.id, unknown).error, /לא הודפס מהאתר הזה/); // from another copy of the app

  const [first, second, third] = x.exercises;
  await call('admin', 'DELETE', url(`/exercises/${first.id}`));
  await call('admin', 'PATCH', url(`/exercises/${second.id}`), { name: 'New name' });
  await call('admin', 'POST', url('/exercises'), { name: 'Extra', k: 2 });
  await call('admin', 'PATCH', url(), { date: '2027-02-02' });
  const page = printedPage(db, x.id, code);
  assert.deepEqual(page.exerciseIds.slice(0, 3), [null, second.id, third.id]);
  assert.equal(page.notes.length, 4);
  for (const [i, part] of [first.name, 'Extra', 'New name', '02/02/2027'].entries()) assert.ok(page.notes[i].includes(part), page.notes[i]);

  // The last competitor leaves and a new one gets the same number: the page still belongs to the one printed on it.
  await call('admin', 'DELETE', url(`/competitors/${x.competitors[1].id}`));
  const now = (await call('admin', 'POST', url('/competitors'), { names: ['Kim'] })).body;
  assert.equal(now.competitors[1].number, 2);
  await call('admin', 'PATCH', url(`/judges/${x.judges[0].id}`), { name: 'Anna' });
  const context = { judges: [{ ...x.judges[0], name: 'Anna' }, x.judges[1]], competitors: now.competitors };
  const f = (number) => ({ number, unclear: false });
  const read = fromCircles({ judge: f(1), competitor: f(2), round: f(1), marks: [] }, context, page, '2027-01-01 10:00:00');
  assert.deepEqual([read.judgeId, read.competitorId], [x.judges[0].id, null]);
  assert.match(read.notes.join(), /"Ann", מופיע עכשיו בתחרות בשם "Anna"/);
  assert.match(read.notes.join(), /"Dan", כבר לא ברשימה/);
  // Without a ready page, the number is the one of today.
  assert.equal(fromCircles({ judge: f(1), competitor: f(2), round: f(1), marks: [] }, context, { date: '', notes: [] }, '2027-01-01 10:00:00').competitorId, now.competitors[1].id);
  assert.notEqual(readyPageId(db, x.id), code);
  for (const id of [x.id, y.id]) await call('admin', 'DELETE', `/api/admin/competitions/${id}`);
});
test('PDF is one page', async () => {
  const { body } = await call('admin', 'GET', `/api/admin/competitions/${c.id}/score-sheet.pdf`);
  assert.equal(body.subarray(0, 5).toString(), '%PDF-');
  assert.equal(body.toString('latin1').match(/\/Type \/Page\b/g).length, 1);
});
test('the admin can upload scans, also after the competition has finished', async () => {
  const x = (await call('admin', 'POST', '/api/admin/competitions', { exerciseSet: set, name: 'Up', location: '', date: '2027-01-01', rounds: 1, judges: ['J'], competitors: ['P'] })).body;
  const own = `/api/admin/competitions/${x.id}`;
  assert.equal((await call('judge', 'POST', `${own}/scans`, PNG, 'image/png')).status, 401);
  assert.equal((await call('admin', 'POST', `${own}/scans`, Buffer.from('%PDF-1.4'), 'image/jpeg')).status, 400);
  await call('admin', 'PATCH', own, { status: 'finished' });
  nextRead = page(x, 0, 0, 1, 8);
  const { status, body } = await call('admin', 'POST', `${own}/scans`, PNG, 'image/png');
  assert.equal(status, 202);
  let sheet;
  do sheet = (await call('admin', 'GET', `${own}/sheets`)).body.find((s) => s.id === body.id); while (sheet.status === 'processing');
  assert.deepEqual([sheet.status, sheet.judge, sheet.competitor, sheet.hasPhoto], ['review', 'J', 'P', true]);
  assert.equal((await call('admin', 'GET', '/vendor/pdfjs/legacy/build/pdf.min.mjs')).status, 200);
  await call('admin', 'DELETE', own);
});
test('exercise sets: a new competition must choose one, or none', async () => {
  const sets = '/api/admin/exercise-sets';
  assert.equal((await call('judge', 'GET', sets)).status, 401);
  const made = await call('admin', 'POST', sets, { name: 'Beginners', exercises: [{ name: 'Loop', k: 2 }] });
  assert.equal(made.status, 201);
  assert.equal((await call('admin', 'POST', sets, { name: 'beginners' })).status, 409);
  assert.equal((await call('admin', 'POST', sets, { name: ' ' })).status, 400);
  const own = `${sets}/${made.body.id}`;
  assert.equal((await call('admin', 'PATCH', own, { name: 'F2B' })).status, 409);
  assert.deepEqual((await call('admin', 'PATCH', own, { name: 'Junior' })).body, { id: made.body.id, name: 'Junior', exercises: [{ name: 'Loop', k: 2 }] });

  const start = (exerciseSet) => call('admin', 'POST', '/api/admin/competitions', { exerciseSet, name: 'S', location: '', date: '2027-01-01', rounds: 1, judges: ['J'], competitors: ['P'] });
  const before = (await call('admin', 'GET', '/api/admin/competitions')).body.length;
  for (const wrong of [undefined, '', 'x', 99999]) assert.equal((await start(wrong)).status, 400);
  assert.equal((await call('admin', 'GET', '/api/admin/competitions')).body.length, before);
  const junior = (await start(String(made.body.id))).body;
  assert.equal(junior.exercise_set, 'Junior');
  assert.equal((await call('admin', 'PATCH', `/api/admin/competitions/${junior.id}`, { exercise_set: 'Mine' })).body.exercise_set, 'Mine');
  assert.deepEqual(junior.exercises.map((e) => [e.name, e.k]), [['Loop', 2]]);
  const none = (await start('none')).body;
  assert.deepEqual([none.exercises, none.exercise_set], [[], '']);
  // Without exercises a page would be approved with a score of 0.
  const page = { judgeId: none.judges[0].id, competitorId: none.competitors[0].id, round: 1, date: '2027-01-01', marks: {} };
  assert.equal((await call('admin', 'POST', `/api/admin/competitions/${none.id}/sheets`, page)).status, 400);
  assert.equal((await call('admin', 'GET', `/api/admin/competitions/${none.id}/circles.pdf`)).status, 400);
  assert.equal((await call('admin', 'GET', `/api/results/${none.id}`)).status, 200);

  // Changing or deleting a set leaves its competitions as they are.
  assert.equal((await call('admin', 'DELETE', own)).status, 200);
  assert.equal((await call('admin', 'GET', own)).status, 404);
  assert.equal((await call('admin', 'GET', `/api/admin/competitions/${junior.id}`)).body.exercises.length, 1);
  for (const x of [junior, none]) await call('admin', 'DELETE', `/api/admin/competitions/${x.id}`);
});
test('the old default list becomes the set f2b, once', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'f2b-')), 'old.db');
  let db = openDb(file);
  const mine = [{ name: 'Mine', k: 3 }];
  const old = db.prepare("INSERT INTO competitions (name, date, rounds, pin) VALUES ('Old', '2026-01-01', 1, ?)");
  for (const [pin, k] of [['0001', 3], ['0002', 4]]) db.prepare("INSERT INTO exercises (competition_id, name, k, position) VALUES (?, 'Mine', ?, 1)").run(old.run(pin).lastInsertRowid, k);
  db.exec("ALTER TABLE competitions DROP COLUMN exercise_set; DROP TABLE exercise_sets; DELETE FROM settings WHERE key = 'first_set'");
  db.prepare("INSERT INTO settings VALUES ('default_exercises', ?)").run(JSON.stringify(mine));
  db.close();
  db = openDb(file);
  assert.deepEqual(exerciseSets(db).map((s) => [s.name, s.exercises]), [['f2b', mine]]);
  assert.deepEqual(db.prepare('SELECT exercise_set FROM competitions ORDER BY id').pluck().all(), ['f2b', '']); // only if the exercises are the same
  db.exec('DELETE FROM exercise_sets');
  db.close();
  db = openDb(file);
  assert.deepEqual(exerciseSets(db), []); // a deleted set stays deleted
  db.close();
});
test('a competition with pages can be deleted', async () => {
  assert.equal((await call('admin', 'DELETE', `/api/admin/competitions/${c.id}`)).status, 200);
  assert.equal(db.prepare('SELECT COUNT(*) FROM marks').pluck().get(), 0);
});
test('repeated wrong PINs are blocked', async () => {
  let last;
  for (let i = 0; i < 11; i++) last = await call('x', 'POST', '/api/judge/login', { pin: 'nope' });
  assert.equal(last.status, 429);
});

test('the real reader sends the photo and maps the answer to ids', async () => {
  let sent;
  const stub = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    sent = JSON.parse(Buffer.concat(chunks));
    const answer = { is_score_sheet: true, judge_written: 'An', judge_number: 1, competitor_written: 'Z',
      competitor_number: null, round: 1, date: '2026-12-25', unclear_fields: [],
      marks: [{ exercise_number: 2, mark: 7.5, unclear: false }, { exercise_number: 9, mark: 1, unclear: false }] };
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', model: sent.model, stop_reason: 'end_turn',
      stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: 'text', text: JSON.stringify(answer) }] }));
  }).listen(0);
  await new Promise((r) => stub.once('listening', r));
  const read = createReader(new Anthropic({ apiKey: 'test', baseURL: `http://127.0.0.1:${stub.address().port}` }));
  const out = await read({ image: PNG, mime: 'image/png', rounds: 2, judges: [{ id: 41, name: 'Ann' }],
    competitors: [{ id: 51, name: 'Zed' }], exercises: [{ id: 61, name: 'A' }, { id: 62, name: 'B' }] });
  stub.closeAllConnections();
  stub.close();
  assert.equal(sent.messages[0].content[0].source.data, PNG.toString('base64'));
  assert.equal(sent.output_config.format.type, 'json_schema');
  assert.equal(out.judgeId, 41);
  assert.equal(out.competitorId, null);
  assert.deepEqual(out.marks, [{ exerciseId: 62, mark: 7.5, unclear: false }]);
});
