import Database from 'better-sqlite3';
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { finalScore, flightScore, rank, roundScore } from './scoring.js';

// The exercise set that a new installation starts with, called f2b.
export const DEFAULT_EXERCISES = [
  ['שחרור תוך דקה', 1],
  ['המראה וטיסה אופקית', 2],
  ['חיצוי כפול', 8],
  ['שלוש לולאות רצופות פנימיות', 6],
  ['טיסה הפוכה (שתי הקפות)', 2],
  ['שלוש לולאות רצופות חיצוניות', 6],
  ['שתי לולאות פנימיות מרובעות רצופות', 12],
  ['שתי לולאות חיצוניות מרובעות רצופות', 12],
  ['שתי לולאות משולשות רצופות', 14],
  ['שתי שמיניות אופקיות', 7],
  ['שתי שמיניות אופקיות מרובעות', 18],
  ['שתי שמיניות אנכיות', 10],
  ['שמיניה אנכית משולשת', 10],
  ['שתי שמיניות מעל הראש', 10],
  ['דמוי עלי תלתן', 8],
  ['נחיתה', 5],
];

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
-- Lists of { name, k } to start a new competition with. A competition gets its own copy.
CREATE TABLE IF NOT EXISTS exercise_sets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL COLLATE NOCASE UNIQUE,
  exercises TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS competitions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  location TEXT NOT NULL DEFAULT '',
  date TEXT NOT NULL,
  rounds INTEGER NOT NULL CHECK (rounds BETWEEN 1 AND 6),
  status TEXT NOT NULL DEFAULT 'live' CHECK (status IN ('live','finished')),
  pin TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS judges (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  competition_id INTEGER NOT NULL REFERENCES competitions(id) ON DELETE CASCADE,
  name TEXT NOT NULL COLLATE NOCASE,
  UNIQUE (competition_id, name)
);
CREATE TABLE IF NOT EXISTS competitors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  competition_id INTEGER NOT NULL REFERENCES competitions(id) ON DELETE CASCADE,
  name TEXT NOT NULL COLLATE NOCASE,
  UNIQUE (competition_id, name)
);
CREATE TABLE IF NOT EXISTS exercises (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  competition_id INTEGER NOT NULL REFERENCES competitions(id) ON DELETE CASCADE,
  name TEXT NOT NULL COLLATE NOCASE,
  k REAL NOT NULL CHECK (k > 0),
  position INTEGER NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  UNIQUE (competition_id, name)
);
CREATE TABLE IF NOT EXISTS sheets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  competition_id INTEGER NOT NULL REFERENCES competitions(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('processing','accepted','review','discarded')),
  judge_id INTEGER REFERENCES judges(id),
  competitor_id INTEGER REFERENCES competitors(id),
  round INTEGER,
  flight_date TEXT,
  problems TEXT NOT NULL DEFAULT '[]',
  read_json TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
-- The database itself guarantees one counted page per judge, competitor and round.
CREATE UNIQUE INDEX IF NOT EXISTS one_accepted_sheet
  ON sheets (competition_id, judge_id, competitor_id, round) WHERE status = 'accepted';
CREATE TABLE IF NOT EXISTS marks (
  sheet_id INTEGER NOT NULL REFERENCES sheets(id) ON DELETE CASCADE,
  exercise_id INTEGER NOT NULL REFERENCES exercises(id) ON DELETE CASCADE,
  mark REAL NOT NULL CHECK (mark BETWEEN 0 AND 10),
  PRIMARY KEY (sheet_id, exercise_id)
);
CREATE TABLE IF NOT EXISTS sheet_images (
  sheet_id INTEGER PRIMARY KEY REFERENCES sheets(id) ON DELETE CASCADE,
  mime TEXT NOT NULL,
  data BLOB NOT NULL
);
-- The clean picture made while the page was read. Empty if the page was not found in the photo.
CREATE TABLE IF NOT EXISTS sheet_pages (
  sheet_id INTEGER PRIMARY KEY REFERENCES sheets(id) ON DELETE CASCADE,
  data BLOB
);
-- Pages printed before ready_pages and blank_pages existed. Only read, never added to: which exercises were on it, in order, and the printed date
-- ('' on blank pages from before they got codes of their own, see blank_pages).
-- The id is printed on the page as a code, so pages printed before a change are still read correctly.
CREATE TABLE IF NOT EXISTS printed_pages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  competition_id INTEGER NOT NULL REFERENCES competitions(id) ON DELETE CASCADE,
  exercise_ids TEXT NOT NULL,
  flight_date TEXT NOT NULL DEFAULT '',
  UNIQUE (competition_id, exercise_ids, flight_date)
);
-- Every printed version of the ready pages. The code is random, so a page from another copy of this app is not
-- mistaken for one from here. The column printed is what was on the pages: { date, exercises, judges, competitors }.
CREATE TABLE IF NOT EXISTS ready_pages (
  code INTEGER PRIMARY KEY,
  competition_id INTEGER NOT NULL REFERENCES competitions(id) ON DELETE CASCADE,
  printed TEXT NOT NULL,
  UNIQUE (competition_id, printed)
);
-- The exercise lists of blank pages. Not tied to a competition: a blank page can be used in any of them.
CREATE TABLE IF NOT EXISTS blank_pages (
  code INTEGER PRIMARY KEY,
  names TEXT NOT NULL,
  exercise_ids TEXT NOT NULL
);
`;

/** Page codes were first kept in a table without a date. Pages already printed must stay readable. */
function moveOldPages(db) {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'circle_pages'").get()) return;
  db.transaction(() => db.exec(`
    INSERT INTO printed_pages (id, competition_id, exercise_ids) SELECT id, competition_id, exercise_ids FROM circle_pages;
    DROP TABLE circle_pages;`))();
}

/** Judges and competitors have a fixed number, used on the page with circles. */
function addNumbers(db) {
  for (const table of ['judges', 'competitors']) {
    if (db.pragma(`table_info(${table})`).some((c) => c.name === 'number')) continue;
    db.transaction(() => {
      db.exec(`ALTER TABLE ${table} ADD COLUMN number INTEGER NOT NULL DEFAULT 0;
        UPDATE ${table} SET number = (SELECT COUNT(*) FROM ${table} o WHERE o.competition_id = ${table}.competition_id AND o.id <= ${table}.id);
        CREATE UNIQUE INDEX ${table}_number ON ${table} (competition_id, number);`);
    })();
  }
}

/** Runs once. There used to be a single default list, kept in settings. It becomes the set f2b, with the admin's changes. */
function addFirstSet(db) {
  if (db.prepare("SELECT 1 FROM settings WHERE key = 'first_set'").get()) return; // also if the set was deleted since
  const saved = db.prepare("SELECT value FROM settings WHERE key = 'default_exercises'").pluck().get();
  db.transaction(() => {
    db.prepare("INSERT INTO exercise_sets (name, exercises) VALUES ('f2b', ?)").run(saved ?? JSON.stringify(DEFAULT_EXERCISES.map(([name, k]) => ({ name, k }))));
    db.prepare("INSERT INTO settings VALUES ('first_set', '1')").run();
  })();
}

/** The name of the exercise set, printed on the pages. Competitions from before it was kept get it if their exercises are exactly those of a set. */
function addSetNames(db) {
  if (db.pragma('table_info(competitions)').some((c) => c.name === 'exercise_set')) return;
  db.transaction(() => {
    db.exec("ALTER TABLE competitions ADD COLUMN exercise_set TEXT NOT NULL DEFAULT ''");
    const same = (list) => JSON.stringify(list.map((e) => [e.name, e.k]));
    const names = new Map(exerciseSets(db).filter((s) => s.exercises.length).map((s) => [same(s.exercises), s.name]));
    const save = db.prepare('UPDATE competitions SET exercise_set = ? WHERE id = ?');
    for (const id of db.prepare('SELECT id FROM competitions').pluck().all()) save.run(names.get(same(activeExercises(db, id))) ?? '', id);
  })();
}

export function openDb(file) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA);
  addNumbers(db);
  moveOldPages(db);
  addFirstSet(db);
  addSetNames(db);
  return db;
}

export function getSecret(db) {
  db.prepare("INSERT OR IGNORE INTO settings VALUES ('session_secret', ?)").run(randomBytes(32).toString('hex'));
  return db.prepare("SELECT value FROM settings WHERE key = 'session_secret'").pluck().get();
}

export function newPin(db) {
  const taken = db.prepare('SELECT 1 FROM competitions WHERE pin = ?');
  for (let i = 0; i < 1000; i++) {
    const pin = String(randomInt(10000)).padStart(4, '0');
    if (!taken.get(pin)) return pin;
  }
  throw new Error('לא נשארו סיסמאות שופטים פנויות. יש למחוק קודם תחרויות ישנות.');
}

export const listOf = (db, table, competitionId) =>
  db.prepare(`SELECT id, name, number FROM ${table} WHERE competition_id = ? ORDER BY number`).all(competitionId);

const readSet = (row) => row && { ...row, exercises: JSON.parse(row.exercises) };
export const exerciseSets = (db) => db.prepare('SELECT id, name, exercises FROM exercise_sets ORDER BY id').all().map(readSet);
export const exerciseSet = (db, id) => readSet(db.prepare('SELECT id, name, exercises FROM exercise_sets WHERE id = ?').get(id));

/** How many numbers the page with circles has room for. */
export const MAX_PEOPLE = { judges: 10, competitors: 99 };

/** Adds a person with the next number, or with a free one when the last number is taken. Returns false if full. */
export function addPerson(db, table, competitionId, name) {
  const taken = new Set(listOf(db, table, competitionId).map((p) => p.number));
  let number = Math.max(0, ...taken) + 1;
  if (number > MAX_PEOPLE[table]) for (number = 1; taken.has(number); number++);
  if (number > MAX_PEOPLE[table]) return false;
  db.prepare(`INSERT INTO ${table} (competition_id, name, number) VALUES (?, ?, ?)`).run(competitionId, name, number);
  return true;
}

/** Codes of ready pages are from READY up to BLANK. Lower ones are from the older printed_pages. */
const READY = 1 << 16;
/** The code for ready pages of the competition as it is now. The same pages always get the same code. */
export function readyPageId(db, competitionId) {
  const person = ({ id, number, name }) => ({ id, number, name });
  const printed = JSON.stringify({
    date: db.prepare('SELECT date FROM competitions WHERE id = ?').pluck().get(competitionId),
    exercises: activeExercises(db, competitionId).map(({ id, name }) => ({ id, name })),
    judges: listOf(db, 'judges', competitionId).map(person),
    competitors: listOf(db, 'competitors', competitionId).map(person),
  });
  const find = db.prepare('SELECT code FROM ready_pages WHERE competition_id = ? AND printed = ?').pluck();
  const add = db.prepare('INSERT OR IGNORE INTO ready_pages VALUES (?, ?, ?)');
  let code;
  while (!(code = find.get(competitionId, printed))) add.run(randomInt(READY, BLANK), competitionId, printed);
  return code;
}

/**
 * Blank pages fit every competition, so their code describes the exercise list itself and not a row in this database:
 * 1, then the number of exercises (5 bits), then a check value of their names (12 bits). Codes of ready pages stay below BLANK.
 */
const BLANK = 1 << 17;
const plain = (name) => name.trim().replace(/\s+/g, ' ').toLowerCase();
function blankCode(names) {
  const check = createHash('sha256').update(JSON.stringify(names.map(plain))).digest().readUInt16BE(0) >> 4;
  return BLANK | (names.length << 12) | check;
}
/** The code for a blank page. The list is kept, also after its competition is deleted, so the page can always be read. */
export function blankPageId(db, exercises) {
  const names = exercises.map((e) => e.name);
  const code = blankCode(names);
  db.prepare('INSERT OR REPLACE INTO blank_pages VALUES (?, ?, ?)').run(code, JSON.stringify(names), JSON.stringify(exercises.map((e) => e.id)));
  return code;
}

const quoted = (names) => names.map((n) => `"${n}"`).join(', ');
/** Finds the printed exercises in the competition, and says what is different. `list`: [{ id, name }] as printed. */
function matchExercises(list, current) {
  const exerciseIds = list.map((p) => (current.find((e) => e.id === p.id) ?? current.find((e) => plain(e.name) === plain(p.name)))?.id ?? null);
  const notes = [];
  const gone = list.filter((p, i) => exerciseIds[i] === null);
  const added = current.filter((e) => !exerciseIds.includes(e.id));
  const renamed = list.map((p, i) => [p.name, current.find((e) => e.id === exerciseIds[i])?.name]).filter(([was, now]) => now && plain(was) !== plain(now));
  if (gone.length) notes.push(`תרגילים שמודפסים בדף ואינם בתחרות, והציון שלהם לא נספר: ${quoted(gone.map((e) => e.name))}.`);
  if (added.length) notes.push(`תרגילים שבתחרות ואינם מודפסים בדף: ${quoted(added.map((e) => e.name))}.`);
  for (const [was, now] of renamed) notes.push(`שם תרגיל השתנה אחרי ההדפסה: בדף "${was}", בתחרות "${now}".`);
  return { exerciseIds, notes };
}
const dateNotes = (printed, now) => (printed && printed !== now
  ? [`התאריך שמודפס בדף (${showDate(printed)}) שונה מתאריך התחרות (${showDate(now)}).`] : []);
const showDate = (iso) => iso.split('-').reverse().join('/');

/**
 * What is printed on a page with this code, for a judge of this competition: { exerciseIds, date, notes, people }.
 * An exercise id is null where the competition has no such exercise. `notes` lists everything on the page that does
 * not fit the competition. `people` (ready pages only) says who had which number when the page was printed.
 * Returns { error } if the page cannot be used.
 */
export function printedPage(db, competitionId, code) {
  const current = activeExercises(db, competitionId);
  const { date: today } = db.prepare('SELECT date FROM competitions WHERE id = ?').get(competitionId);
  const otherCompetition = { error: 'הדף המוכן הזה הודפס עבור תחרות אחרת. אפשר להשתמש בדף ריק או בדף מוכן של התחרות הזאת.' };

  if (code >= READY && code < BLANK) {
    const ready = db.prepare('SELECT * FROM ready_pages WHERE code = ?').get(code);
    if (!ready) return { error: 'הדף המוכן הזה לא הודפס מהאתר הזה, או שהתחרות שלו נמחקה. אפשר להשתמש בדף ריק או בדף מוכן של התחרות הזאת.' };
    if (ready.competition_id !== competitionId) return otherCompetition;
    const { date, exercises, judges, competitors } = JSON.parse(ready.printed);
    const { exerciseIds, notes } = matchExercises(exercises, current);
    return { exerciseIds, date, notes: [...notes, ...dateNotes(date, today)], people: { judges, competitors } };
  }

  // Printed before: only the ids of the exercises are known, so a new name since then cannot be noticed.
  const row = code < READY && db.prepare('SELECT * FROM printed_pages WHERE id = ?').get(code);
  if (row && row.flight_date && row.competition_id !== competitionId) return otherCompetition;
  if (row) {
    const name = db.prepare('SELECT name FROM exercises WHERE id = ?').pluck();
    const { exerciseIds, notes } = matchExercises(JSON.parse(row.exercise_ids).map((id) => ({ id, name: name.get(id) ?? '?' })), current);
    return { exerciseIds, date: row.flight_date, notes: [...notes, ...dateNotes(row.flight_date, today)] };
  }

  const currentIds = current.map((e) => e.id);
  if (current.length && code === blankCode(current.map((e) => e.name))) return { exerciseIds: currentIds, date: '', notes: [] };
  // A blank page with another list: printed before a change, or in another competition.
  const kept = db.prepare('SELECT * FROM blank_pages WHERE code = ?').get(code);
  if (kept) {
    const ids = JSON.parse(kept.exercise_ids);
    return { ...matchExercises(JSON.parse(kept.names).map((name, i) => ({ id: ids[i], name })), current), date: '' };
  }

  // A blank page this server never printed: the names are not known, only how many there are.
  const count = code >= BLANK ? (code >> 12) & 31 : 0;
  if (!count) return { error: 'הקוד שעל הדף לא מוכר. יש להדפיס דף חדש מהתחרות הזאת.' };
  if (count === current.length) return { exerciseIds: currentIds, date: '', notes: ['רשימת התרגילים שעל הדף לא מוכרת. הציונים מולאו לפי סדר השורות, ויש לבדוק כל אחד מול התמונה.'] };
  return { exerciseIds: Array(count).fill(null), date: '', notes: [`בדף יש ${count} תרגילים ובתחרות ${current.length}. יש להקליד את הציונים לפי התמונה.`] };
}

export const activeExercises = (db, competitionId) =>
  db
    .prepare('SELECT id, name, k, position FROM exercises WHERE competition_id = ? AND active = 1 ORDER BY position, id')
    .all(competitionId);

export function marksOf(db, sheetId) {
  const rows = db.prepare('SELECT exercise_id, mark FROM marks WHERE sheet_id = ?').all(sheetId);
  return Object.fromEntries(rows.map((r) => [r.exercise_id, r.mark]));
}

/** Flights that have some approved pages but not from every judge, so their round score is not published yet. */
export function incompleteFlights(db, competitionId) {
  const judges = listOf(db, 'judges', competitionId);
  const flights = new Map();
  for (const s of db.prepare(`SELECT s.round, s.judge_id, p.name FROM sheets s JOIN competitors p ON p.id = s.competitor_id
    WHERE s.competition_id = ? AND s.status = 'accepted' ORDER BY s.round, p.number`).all(competitionId)) {
    const key = `${s.round}:${s.name}`;
    if (!flights.has(key)) flights.set(key, { competitor: s.name, round: s.round, done: new Set() });
    flights.get(key).done.add(s.judge_id);
  }
  return [...flights.values()].filter((f) => f.done.size < judges.length).map(({ competitor, round, done }) =>
    ({ competitor, round, missing: judges.filter((j) => !done.has(j.id)).map((j) => j.name) }));
}

/**
 * The full results table, always calculated from the stored marks.
 * `perJudge` adds the judges and each one's score. Only for the admin: it also shows rounds that are not complete yet.
 */
export function results(db, competitionId, { perJudge = false } = {}) {
  const c = db
    .prepare('SELECT id, name, location, date, rounds, status FROM competitions WHERE id = ?')
    .get(competitionId);
  if (!c) return null;
  const exercises = activeExercises(db, competitionId);
  const judges = listOf(db, 'judges', competitionId);
  const judgeCount = judges.length;

  const marks = new Map();
  for (const m of db
    .prepare(
      `SELECT m.* FROM marks m JOIN sheets s ON s.id = m.sheet_id
       WHERE s.competition_id = ? AND s.status = 'accepted'`,
    )
    .all(competitionId)) {
    if (!marks.has(m.sheet_id)) marks.set(m.sheet_id, {});
    marks.get(m.sheet_id)[m.exercise_id] = m.mark;
  }
  const byFlight = new Map();
  for (const s of db
    .prepare("SELECT id, competitor_id, judge_id, round FROM sheets WHERE competition_id = ? AND status = 'accepted'")
    .all(competitionId)) {
    const key = `${s.competitor_id}:${s.round}`;
    if (!byFlight.has(key)) byFlight.set(key, []);
    byFlight.get(key).push({ judge: s.judge_id, score: flightScore(marks.get(s.id) ?? {}, exercises) });
  }

  const rows = listOf(db, 'competitors', competitionId).map((p) => {
    const rounds = Array.from({ length: c.rounds }, (_, i) => {
      const flight = byFlight.get(`${p.id}:${i + 1}`) ?? [];
      const round = { score: roundScore(flight.map((f) => f.score), judgeCount), judges: flight.length };
      return perJudge ? { ...round, byJudge: judges.map((j) => flight.find((f) => f.judge === j.id)?.score ?? null) } : round;
    });
    const { score, counted } = finalScore(rounds.map((r) => r.score), { finished: c.status === 'finished' });
    return { id: p.id, name: p.name, ...(perJudge && { number: p.number }), rounds, final: score, counted };
  });
  return {
    competition: c,
    judgeCount,
    ...(perJudge && { judges: judges.map((j) => j.name) }),
    maxScore: exercises.reduce((s, e) => s + e.k * 10, 0),
    rows: rank(rows),
  };
}
