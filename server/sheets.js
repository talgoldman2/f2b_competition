import { PageError, cleanPage, readCircles } from './circles.js';
import { activeExercises, listOf, marksOf, printedPage } from './db.js';
import { readerErrorText } from './reader.js';
import { flightScore } from './scoring.js';

export const isDate = (s) =>
  typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(`${s}T00:00:00Z`).toJSON()?.slice(0, 10) === s;
const validMark = (m) => typeof m === 'number' && m >= 0 && m <= 10;

/** The filled circles, in the same form as a page read by AI. The date is the printed one, or the day of the scan. */
export function fromCircles(c, now, { date: printedDate, notes, people }, scannedAt) {
  notes = [...notes];
  /** On a ready page the number means the person it was printed for, also if someone else has the number today. */
  const who = (kind, f, one) => {
    const printed = people?.[kind].find((p) => p.number === f.number);
    if (!printed) return { id: people ? null : now[kind].find((p) => p.number === f.number)?.id ?? null, written: f.number === null ? null : `מספר ${f.number}` };
    const person = now[kind].find((p) => p.id === printed.id);
    if (!person) notes.push(`${one} שמודפס בדף, "${printed.name}", כבר לא ברשימה של התחרות.`);
    else if (person.name !== printed.name) notes.push(`${one} שמודפס בדף, "${printed.name}", מופיע עכשיו בתחרות בשם "${person.name}".`);
    return { id: person?.id ?? null, written: `${printed.name} (מספר ${f.number})` };
  };
  const judge = who('judges', c.judge, 'השופט'), competitor = who('competitors', c.competitor, 'המתחרה');
  const day = new Date(`${scannedAt.replace(' ', 'T')}Z`);
  return {
    by: 'circles', isScoreSheet: true,
    notes,
    judgeWritten: judge.written, judgeId: judge.id,
    competitorWritten: competitor.written, competitorId: competitor.id,
    round: c.round.number,
    datePrinted: !!printedDate,
    date: printedDate || new Date(day - day.getTimezoneOffset() * 60e3).toISOString().slice(0, 10),
    unclearFields: ['judge', 'competitor', 'round'].filter((f) => c[f].unclear),
    marks: c.marks,
    bands: [['judge', judge.id], ['competitor', competitor.id], ['round', c.round.number]]
      .flatMap(([f, value]) => (c.bands && (!value || c[f].unclear) ? [{ points: c.bands[f], failed: !value }] : [])),
  };
}

/** Turns what was read into database values and a list of problems a person must check. */
export function checkRead(read, { competition, judges, competitors, exercises }) {
  const problems = [];
  if (!read.isScoreSheet) {
    return { judgeId: null, competitorId: null, round: null, date: null, marks: {}, problems: ['התמונה לא נראית כמו דף שיפוט.'] };
  }
  const unclear = new Set(read.unclearFields);
  const { judgeId, competitorId } = read;
  let { round } = read;

  problems.push(...(read.notes ?? []));
  if (!judgeId) problems.push(`השופט לא זוהה${read.judgeWritten ? `: "${read.judgeWritten}"` : ''}.`);
  else if (unclear.has('judge')) problems.push('שם השופט לא ברור.');
  if (!competitorId) problems.push(`המתחרה לא זוהה${read.competitorWritten ? `: "${read.competitorWritten}"` : ''}.`);
  else if (unclear.has('competitor')) problems.push('שם המתחרה לא ברור.');
  if (!Number.isInteger(round) || round < 1 || round > competition.rounds) {
    problems.push(round ? `סבב ${round} לא קיים בתחרות הזאת.` : 'מספר הסבב חסר.');
    round = null;
  } else if (unclear.has('round')) problems.push('מספר הסבב לא ברור.');
  const date = isDate(read.date) ? read.date : null;
  if (!date) problems.push('התאריך חסר.');
  else if (unclear.has('date')) problems.push('התאריך לא ברור.');

  const marks = {};
  const found = new Map(read.marks.map((m) => [m.exerciseId, m]));
  for (const e of exercises) {
    const m = found.get(e.id);
    if (m?.several) problems.push(`${e.name}: סומן יותר מעיגול אחד.`);
    else if (!m || m.mark === null) problems.push(`${e.name}: לא נמצא ציון.`);
    else if (m.mark === 10.5) problems.push(`${e.name}: סומנו 10 וגם ½. הציון המרבי הוא 10.`);
    else if (!validMark(m.mark)) problems.push(`${e.name}: הערך ${m.mark} אינו ציון בין 0 ל-10.`);
    else {
      marks[e.id] = m.mark;
      const why = [
        m.second !== undefined && `יש סימון גם ב-${m.second}`,
        m.weakHalf === 'counted' && 'ה-½ סומן חלש ונכלל בציון',
        m.weakHalf === 'left out' && 'יש סימון חלש ב-½, והוא לא נכלל בציון',
      ].filter(Boolean);
      if (m.unclear) problems.push(`${e.name}: הציון ${m.mark} לא ברור${why.length ? ` (${why.join('; ')})` : ''}.`);
    }
  }
  return { judgeId, competitorId, round, date, marks, problems };
}

export function createSheets({ db, readPage, onChange }) {
  const getSheet = (id) => db.prepare('SELECT * FROM sheets WHERE id = ?').get(id);
  const getCompetition = (id) => db.prepare('SELECT * FROM competitions WHERE id = ?').get(id);
  const context = (competition) => ({
    competition,
    judges: listOf(db, 'judges', competition.id),
    competitors: listOf(db, 'competitors', competition.id),
    exercises: activeExercises(db, competition.id),
  });
  const findDuplicate = (cid, v, exceptId, includeWaiting = false) =>
    db
      .prepare(
        `SELECT id FROM sheets WHERE competition_id = ? AND judge_id = ? AND competitor_id = ? AND round = ?
         AND status IN ('accepted', ?) AND id != ?`,
      )
      .get(cid, v.judgeId, v.competitorId, v.round, includeWaiting ? 'review' : 'accepted', exceptId);

  const store = db.transaction((id, v, status, problems, readJson) => {
    db.prepare(
      `UPDATE sheets SET status = ?, judge_id = ?, competitor_id = ?, round = ?, flight_date = ?, problems = ?,
       read_json = COALESCE(?, read_json), updated_at = datetime('now') WHERE id = ?`,
    ).run(status, v.judgeId, v.competitorId, v.round, v.date, JSON.stringify(problems), readJson, id);
    db.prepare('DELETE FROM marks WHERE sheet_id = ?').run(id);
    const add = db.prepare('INSERT INTO marks VALUES (?, ?, ?)');
    for (const [exerciseId, mark] of Object.entries(v.marks)) add.run(id, Number(exerciseId), mark);
  });

  const saveClean = (id, jpeg) => db.prepare('INSERT OR REPLACE INTO sheet_pages VALUES (?, ?)').run(id, jpeg);

  async function read(id) {
    const sheet = getSheet(id);
    if (sheet?.status !== 'processing') return;
    const image = db.prepare('SELECT * FROM sheet_images WHERE sheet_id = ?').get(id);
    const before = context(getCompetition(sheet.competition_id));
    let page = null;
    let failure = null;
    let clean = null;
    try {
      // Pages with circles are read here, for free. Only other pages go to the AI reader.
      let printed;
      const circles = await readCircles(image.data, (pageId) => {
        printed = printedPage(db, sheet.competition_id, pageId);
        if (printed.error) throw new PageError(printed.error);
        return printed.exerciseIds;
      }, (jpeg) => { clean = jpeg; });
      page = circles ? fromCircles(circles, before, printed, sheet.created_at) : await readPage({ image: image.data, mime: image.mime, ...before, rounds: before.competition.rounds });
    } catch (err) {
      if (err instanceof PageError) failure = err.message;
      else {
        console.error(`Sheet ${id}: ${err?.name}: ${err?.message}`);
        failure = readerErrorText(err);
      }
    }
    // Things may have changed while the page was being read.
    if (!getSheet(id)) return;
    saveClean(id, clean);
    if (getSheet(id).status !== 'processing') return;
    const now = context(getCompetition(sheet.competition_id));
    if (failure) {
      db.prepare("UPDATE sheets SET status = 'review', problems = ?, updated_at = datetime('now') WHERE id = ?").run(
        JSON.stringify([failure]), id);
    } else {
      const v = checkRead(page, now);
      if (!now.judges.some((j) => j.id === v.judgeId)) v.judgeId = null;
      if (!now.competitors.some((p) => p.id === v.competitorId)) v.competitorId = null;
      if (v.judgeId && v.competitorId && v.round && findDuplicate(now.competition.id, v, id, true)) {
        v.problems.push('כבר קיים דף של השופט הזה למתחרה ולסבב האלה.');
      }
      // A scan never counts by itself: the admin must approve it next to the photo.
      store(id, v, 'review', v.problems, JSON.stringify(page));
    }
    onChange(sheet.competition_id);
  }

  // At most three pages are read at the same time.
  const queue = [];
  let running = 0;
  function pump() {
    while (running < 3 && queue.length) {
      running++;
      read(queue.shift())
        .catch((err) => console.error('Reading failed:', err))
        .finally(() => { running--; pump(); });
    }
  }
  const enqueue = (id) => { queue.push(id); pump(); };

  // Continue pages that were waiting when the server stopped.
  for (const id of db.prepare("SELECT id FROM sheets WHERE status = 'processing' ORDER BY id").pluck().all()) enqueue(id);

  return {
    add(competitionId, mime, data, replaces) {
      const id = db.transaction(() => {
        if (replaces) {
          db.prepare(
            "UPDATE sheets SET status = 'discarded', updated_at = datetime('now') WHERE id = ? AND competition_id = ? AND status = 'review'",
          ).run(replaces, competitionId);
        }
        const { lastInsertRowid } = db
          .prepare("INSERT INTO sheets (competition_id, status) VALUES (?, 'processing')")
          .run(competitionId);
        db.prepare('INSERT INTO sheet_images VALUES (?, ?, ?)').run(lastInsertRowid, mime, data);
        return Number(lastInsertRowid);
      })();
      enqueue(id);
      return id;
    },

    readAgain(id) {
      db.prepare("UPDATE sheets SET status = 'processing', problems = '[]', read_json = NULL WHERE id = ?").run(id);
      enqueue(id);
    },

    setStatus(id, status, problems = []) {
      db.prepare("UPDATE sheets SET status = ?, problems = ?, updated_at = datetime('now') WHERE id = ?").run(
        status, JSON.stringify(problems), id);
      onChange(getSheet(id).competition_id);
    },

    /** The admin confirms or corrects a page. Returns { error } or { duplicate } if it cannot be saved. */
    confirm(id, input) {
      const sheet = getSheet(id);
      const { competition, judges, competitors, exercises } = context(getCompetition(sheet.competition_id));
      const v = {
        judgeId: Number(input.judgeId), competitorId: Number(input.competitorId),
        round: Number(input.round), date: input.date, marks: {},
      };
      if (!exercises.length) return { error: 'יש להוסיף תרגילים לתחרות קודם.' };
      if (!judges.some((j) => j.id === v.judgeId)) return { error: 'יש לבחור שופט.' };
      if (!competitors.some((p) => p.id === v.competitorId)) return { error: 'יש לבחור מתחרה.' };
      if (!Number.isInteger(v.round) || v.round < 1 || v.round > competition.rounds) return { error: 'יש לבחור סבב.' };
      if (!isDate(v.date)) return { error: 'יש להזין את תאריך הטיסה.' };
      for (const e of exercises) {
        const mark = input.marks?.[e.id];
        if (!validMark(mark)) return { error: `${e.name}: יש להזין ציון בין 0 ל-10.` };
        v.marks[e.id] = mark;
      }
      const duplicate = findDuplicate(competition.id, v, id);
      if (duplicate && !input.replace) return { duplicate: duplicate.id };
      db.transaction(() => {
        if (duplicate) db.prepare("UPDATE sheets SET status = 'discarded' WHERE id = ?").run(duplicate.id);
        store(id, v, 'accepted', [], null);
      })();
      onChange(competition.id);
      return {};
    },

    /** Results the admin types in, without a photo. They count at once. */
    addManual(competitionId, input) {
      const { lastInsertRowid } = db
        .prepare("INSERT INTO sheets (competition_id, status) VALUES (?, 'review')")
        .run(competitionId);
      const id = Number(lastInsertRowid);
      const outcome = this.confirm(id, input);
      if (outcome.error || outcome.duplicate) db.prepare('DELETE FROM sheets WHERE id = ?').run(id);
      return { id, ...outcome };
    },

    get: getSheet,

    /** The clean picture made during the scan, or the photo itself if the page was not found in it. */
    async page(id) {
      const photo = db.prepare('SELECT data FROM sheet_images WHERE sheet_id = ?').pluck().get(id);
      if (!photo) return null;
      let made = db.prepare('SELECT data FROM sheet_pages WHERE sheet_id = ?').get(id);
      if (!made && getSheet(id).status !== 'processing') { // scanned before clean pictures were kept: make it once
        made = { data: await cleanPage(photo).catch(() => null) };
        if (getSheet(id)) saveClean(id, made.data);
      }
      return made?.data ?? photo;
    },

    view(sheet) {
      const { judges, competitors, exercises } = context(getCompetition(sheet.competition_id));
      const marks = marksOf(db, sheet.id);
      const read = sheet.read_json && JSON.parse(sheet.read_json);
      const readMarks = new Map(read?.marks.map((m) => [m.exerciseId, m]));
      return {
        hasPhoto: !!db.prepare('SELECT 1 FROM sheet_images WHERE sheet_id = ?').get(sheet.id),
        // Rows to highlight on the clean picture while the page waits for the admin. failed: there is no usable mark there.
        bands: sheet.status !== 'review' || !read ? [] : [...(read.bands ?? []), ...exercises.map((e) => readMarks.get(e.id))
          .filter((m) => m?.band).map((m) => ({ points: m.band, failed: !validMark(m.mark) }))],
        read: read && { by: read.by ?? 'ai', judge: read.judgeWritten, competitor: read.competitorWritten, round: read.round, date: read.date, datePrinted: read.datePrinted },
        id: sheet.id, status: sheet.status, round: sheet.round, date: sheet.flight_date,
        judgeId: sheet.judge_id, judge: judges.find((j) => j.id === sheet.judge_id)?.name ?? null,
        competitorId: sheet.competitor_id, competitor: competitors.find((p) => p.id === sheet.competitor_id)?.name ?? null,
        problems: JSON.parse(sheet.problems), createdAt: `${sheet.created_at.replace(' ', 'T')}Z`,
        marks: exercises.map((e) => ({ exerciseId: e.id, name: e.name, k: e.k, mark: marks[e.id] ?? null,
          read: readMarks.get(e.id)?.mark ?? null, unclear: readMarks.get(e.id)?.unclear ?? false })),
        total: flightScore(marks, exercises),
      };
    },

    list: (competitionId) =>
      db.prepare('SELECT * FROM sheets WHERE competition_id = ? ORDER BY id DESC').all(competitionId),
  };
}
