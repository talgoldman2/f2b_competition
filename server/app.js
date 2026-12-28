import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import sharp from 'sharp';
import { createAuth, createLimiter } from './auth.js';
import { MAX_PEOPLE, activeExercises, addPerson, blankPageId, exerciseSet, exerciseSets, getSecret, incompleteFlights, listOf, newPin, readyPageId, results } from './db.js';
import { circleSheetPdf, numbersPdf, pagesPdf, resultsPdf, scoreSheetPdf } from './pdf.js';
import { createSheets, isDate } from './sheets.js';
import { writeZip } from './zip.js';

const MAX_EXERCISES = 30;
const PEOPLE = ['judges', 'competitors'];

class HttpError extends Error {
  constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; }
}
const bad = (message, extra) => new HttpError(400, message, extra);
const conflict = (message, extra) => new HttpError(409, message, extra);

function text(value, label, { required = true, max = 80 } = {}) {
  const s = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
  if (required && !s) throw bad(`שדה חובה: ${label}.`);
  if (s.length > max) throw bad(`${label}: הטקסט ארוך מדי (עד ${max} תווים).`);
  return s;
}
function whole(value, label, min, max) {
  if (!Number.isInteger(value) || value < min || value > max) throw bad(`${label}: יש להזין מספר שלם בין ${min} ל-${max}.`);
  return value;
}
function factor(value) {
  if (typeof value !== 'number' || !(value > 0 && value <= 100)) throw bad('K חייב להיות מספר גדול מ-0 ועד 100.');
  return value;
}
function names(value, label) {
  if (!Array.isArray(value)) throw bad(`${label}: נדרשת רשימה.`);
  const list = value.map((n) => text(n, label));
  if (new Set(list.map((n) => n.toLowerCase())).size !== list.length) throw bad(`${label}: אותו שם מופיע פעמיים.`);
  return list;
}
function imageType(buf) {
  if (buf.length > 100 && buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg';
  if (buf.length > 100 && buf.subarray(0, 4).toString('latin1') === '\x89PNG') return 'image/png';
  return null;
}

export function createApp({ db, adminPassword, readPage, trustProxy = 0 }) {
  const app = express();
  app.set('trust proxy', trustProxy);
  app.disable('x-powered-by');
  const auth = createAuth({ secret: getSecret(db), adminPassword });
  const adminLimit = createLimiter();
  const judgeLimit = createLimiter();
  const bus = new EventEmitter().setMaxListeners(0);
  const changed = (id) => bus.emit('changed', id);
  const sheets = createSheets({ db, readPage, onChange: changed });

  const getCompetition = (id) => db.prepare('SELECT * FROM competitions WHERE id = ?').get(id);
  const unique = (fn, message) => {
    try { return fn(); } catch (err) {
      if (err.code === 'SQLITE_CONSTRAINT_UNIQUE') throw conflict(message);
      throw err;
    }
  };

  const addPeople = (table, cid, list, message) => {
    for (const n of list) {
      if (!unique(() => addPerson(db, table, cid, n), message(n))) {
        throw bad(`אפשר להוסיף עד ${MAX_PEOPLE[table]} ${table === 'judges' ? 'שופטים' : 'מתחרים'}.`);
      }
    }
  };

  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy': "default-src 'self'; img-src 'self' blob: data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
    });
    if (req.path.startsWith('/api')) res.set('Cache-Control', 'no-store');
    next();
  });
  app.use('/api', express.json({ limit: '200kb' }));
  app.param('cid', (req, res, next, id) => {
    req.competition = getCompetition(Number(id));
    next(req.competition ? undefined : new HttpError(404, 'התחרות לא נמצאה.'));
  });
  app.get('/api/health', (req, res) => res.json({ ok: true }));

  // ---------- Public results ----------
  app.get('/api/results', (req, res) => {
    res.json(db.prepare('SELECT id, name, location, date, status FROM competitions ORDER BY date DESC, id DESC').all());
  });
  app.get('/api/results/:cid', (req, res) => res.json(results(db, req.competition.id)));
  app.get('/api/results/:cid/live', (req, res) => {
    const id = req.competition.id;
    res.set({ 'Content-Type': 'text/event-stream', 'X-Accel-Buffering': 'no' });
    const send = () => {
      const data = results(db, id);
      res.write(data ? `data: ${JSON.stringify(data)}\n\n` : 'event: gone\ndata: {}\n\n');
    };
    const listener = (changedId) => changedId === id && send();
    bus.on('changed', listener);
    const beat = setInterval(() => res.write(': keep-alive\n\n'), 25_000);
    res.on('close', () => { clearInterval(beat); bus.off('changed', listener); });
    send();
  });

  // ---------- Judges ----------
  const judge = express.Router();
  app.use('/api/judge', judge);
  const forJudge = ({ name, date, status }) => ({ name, date, status });
  judge.post('/login', (req, res) => {
    if (judgeLimit.blocked(req.ip)) throw new HttpError(429, 'יותר מדי סיסמאות שגויות. יש להמתין 15 דקות.');
    const pin = String(req.body?.pin ?? '');
    const c = /^\d{4}$/.test(pin) && db.prepare('SELECT * FROM competitions WHERE pin = ?').get(pin);
    if (!c) {
      judgeLimit.fail(req.ip);
      throw new HttpError(401, 'סיסמה שגויה. אפשר לקבל את 4 הספרות ממנהל התחרות.');
    }
    auth.loginJudge(req, res, c);
    res.json(forJudge(c));
  });
  judge.post('/logout', (req, res) => { res.clearCookie('f2b_judge', { path: '/' }); res.json({}); });
  judge.use((req, res, next) => {
    req.competition = auth.judgeCompetition(req, getCompetition);
    next(req.competition ? undefined : new HttpError(401, 'יש להזין את סיסמת השופטים.'));
  });
  judge.get('/me', (req, res) => res.json(forJudge(req.competition)));
  const picture = express.raw({ type: ['image/jpeg', 'image/png'], limit: '4mb' });
  const receive = (req, res) => {
    const mime = Buffer.isBuffer(req.body) && imageType(req.body);
    if (!mime) throw bad('יש לשלוח תמונה מסוג JPEG או PNG.');
    res.status(202).json({ id: sheets.add(req.competition.id, mime, req.body, Number(req.query.replaces) || null) });
  };
  judge.post('/sheets', picture, (req, res) => {
    if (req.competition.status !== 'live') throw conflict('התחרות הסתיימה. אי אפשר להוסיף דפים.');
    receive(req, res);
  });
  judge.param('sid', (req, res, next, id) => {
    req.sheet = sheets.get(Number(id));
    next(req.sheet?.competition_id === req.competition.id ? undefined : new HttpError(404, 'הדף לא נמצא.'));
  });
  judge.get('/sheets/:sid', (req, res) => res.json(sheets.view(req.sheet)));
  judge.post('/sheets/:sid/report', (req, res) => {
    if (req.sheet.status === 'review') sheets.setStatus(req.sheet.id, 'review', [...new Set([...JSON.parse(req.sheet.problems), 'השופט דיווח שמשהו נקרא לא נכון.'])]);
    res.json(sheets.view(sheets.get(req.sheet.id)));
  });

  // ---------- Admin ----------
  const admin = express.Router();
  app.use('/api/admin', admin);
  admin.post('/login', (req, res) => {
    if (adminLimit.blocked(req.ip)) throw new HttpError(429, 'יותר מדי סיסמאות שגויות. יש להמתין 15 דקות.');
    if (!auth.checkAdmin(req.body?.password)) {
      adminLimit.fail(req.ip);
      throw new HttpError(401, 'סיסמה שגויה.');
    }
    auth.loginAdmin(req, res);
    res.json({});
  });
  admin.post('/logout', (req, res) => { res.clearCookie('f2b_admin', { path: '/' }); res.json({}); });
  admin.use((req, res, next) => next(auth.isAdmin(req) ? undefined : new HttpError(401, 'יש להזין את סיסמת המנהל.')));
  admin.param('cid', (req, res, next, id) => {
    req.competition = getCompetition(Number(id));
    next(req.competition ? undefined : new HttpError(404, 'התחרות לא נמצאה.'));
  });

  const details = (id) => ({
    ...getCompetition(id),
    judges: listOf(db, 'judges', id),
    competitors: listOf(db, 'competitors', id),
    exercises: activeExercises(db, id),
    incomplete: incompleteFlights(db, id),
    approved: db.prepare("SELECT COUNT(*) FROM sheets WHERE competition_id = ? AND status = 'accepted'").pluck().get(id),
    toCheck: db.prepare("SELECT COUNT(*) FROM sheets WHERE competition_id = ? AND status = 'review'").pluck().get(id),
  });
  const done = (req, res) => { changed(req.competition.id); res.json(details(req.competition.id)); };

  // Exercise sets for new competitions. Competitions that already exist keep their own exercises.
  const setList = (list) => {
    if (!Array.isArray(list)) throw bad('רשימת התרגילים לא תקינה.');
    if (list.length > MAX_EXERCISES) throw bad(`בדף יש מקום לכל היותר ל-${MAX_EXERCISES} תרגילים.`);
    return JSON.stringify(names(list.map((e) => e?.name), 'שם התרגיל').map((name, i) => ({ name, k: factor(list[i].k) })));
  };
  const setName = (name, save) => unique(() => save(text(name, 'שם הסדרה')), 'כבר יש סדרה בשם הזה.');
  admin.param('set', (req, res, next, id) => {
    req.set = exerciseSet(db, Number(id));
    next(req.set ? undefined : new HttpError(404, 'סדרת התרגילים לא נמצאה.'));
  });
  admin.get('/exercise-sets', (req, res) => res.json(exerciseSets(db)));
  admin.post('/exercise-sets', (req, res) => {
    const list = setList(req.body?.exercises ?? []);
    const { lastInsertRowid } = setName(req.body?.name, (name) => db.prepare('INSERT INTO exercise_sets (name, exercises) VALUES (?, ?)').run(name, list));
    res.status(201).json(exerciseSet(db, lastInsertRowid));
  });
  admin.patch('/exercise-sets/:set', (req, res) => {
    const b = { ...req.set, ...req.body };
    const list = setList(b.exercises);
    setName(b.name, (name) => db.prepare('UPDATE exercise_sets SET name = ?, exercises = ? WHERE id = ?').run(name, list, req.set.id));
    res.json(exerciseSet(db, req.set.id));
  });
  admin.delete('/exercise-sets/:set', (req, res) => {
    db.prepare('DELETE FROM exercise_sets WHERE id = ?').run(req.set.id);
    res.json({});
  });

  const base = '/competitions';
  admin.get(base, (req, res) => {
    res.json(db.prepare(`SELECT c.*, (SELECT COUNT(*) FROM sheets s WHERE s.competition_id = c.id AND s.status = 'review') AS toCheck
      FROM competitions c ORDER BY date DESC, id DESC`).all());
  });
  admin.post(base, (req, res) => {
    const b = req.body ?? {};
    const name = text(b.name, 'שם');
    const location = text(b.location, 'מקום', { required: false });
    if (!isDate(b.date)) throw bad('שדה חובה: תאריך.');
    const rounds = whole(b.rounds, 'מספר סבבים', 1, 6);
    const people = { judges: names(b.judges ?? [], 'שופטים'), competitors: names(b.competitors ?? [], 'מתחרים') };
    // Always an explicit choice: the id of a set, or 'none'.
    if (!b.exerciseSet) throw bad('יש לבחור סדרת תרגילים.');
    const starting = b.exerciseSet === 'none' ? { name: '', exercises: [] } : exerciseSet(db, Number(b.exerciseSet));
    if (!starting) throw bad('סדרת התרגילים לא נמצאה. יש לבחור סדרה אחרת.');
    const id = db.transaction(() => {
      const cid = db.prepare('INSERT INTO competitions (name, location, date, rounds, pin, exercise_set) VALUES (?, ?, ?, ?, ?, ?)')
        .run(name, location, b.date, rounds, newPin(db), starting.name).lastInsertRowid;
      for (const table of PEOPLE) {
        addPeople(table, cid, people[table], (n) => `"${n}" מופיע פעמיים.`);
      }
      const addExercise = db.prepare('INSERT INTO exercises (competition_id, name, k, position) VALUES (?, ?, ?, ?)');
      starting.exercises.forEach((e, i) => addExercise.run(cid, e.name, e.k, i + 1));
      return Number(cid);
    })();
    res.status(201).json(details(id));
  });
  admin.get(`${base}/:cid`, (req, res) => res.json(details(req.competition.id)));
  admin.patch(`${base}/:cid`, (req, res) => {
    const c = req.competition;
    const b = { ...c, ...req.body };
    if (!isDate(b.date)) throw bad('שדה חובה: תאריך.');
    whole(b.rounds, 'מספר סבבים', 1, 6);
    if (!['live', 'finished'].includes(b.status)) throw bad('מצב לא מוכר.');
    const last = db.prepare("SELECT MAX(round) FROM sheets WHERE competition_id = ? AND status = 'accepted'").pluck().get(c.id);
    if (last > b.rounds) throw conflict(`לסבב ${last} כבר יש ציונים. יש להסיר קודם את הדפים שלו.`);
    db.prepare('UPDATE competitions SET name = ?, location = ?, date = ?, rounds = ?, status = ?, exercise_set = ? WHERE id = ?')
      .run(text(b.name, 'שם'), text(b.location, 'מקום', { required: false }), b.date, b.rounds, b.status, text(b.exercise_set, 'שם סדרת התרגילים', { required: false }), c.id);
    done(req, res);
  });
  admin.delete(`${base}/:cid`, (req, res) => {
    // Marks and pages point at judges and exercises, so remove the pages first.
    db.transaction(() => {
      db.prepare('DELETE FROM sheets WHERE competition_id = ?').run(req.competition.id);
      db.prepare('DELETE FROM competitions WHERE id = ?').run(req.competition.id);
    })();
    changed(req.competition.id);
    res.json({});
  });
  admin.post(`${base}/:cid/pin`, (req, res) => {
    db.prepare('UPDATE competitions SET pin = ? WHERE id = ?').run(newPin(db), req.competition.id);
    done(req, res);
  });

  for (const table of PEOPLE) {
    const column = table === 'judges' ? 'judge_id' : 'competitor_id';
    admin.post(`${base}/:cid/${table}`, (req, res) => {
      const list = names(req.body?.names, 'שם');
      db.transaction(() => addPeople(table, req.competition.id, list, (n) => `"${n}" כבר ברשימה.`))();
      done(req, res);
    });
    admin.patch(`${base}/:cid/${table}/:id`, (req, res) => {
      const name = text(req.body?.name, 'שם');
      unique(() => db.prepare(`UPDATE ${table} SET name = ? WHERE id = ? AND competition_id = ?`)
        .run(name, Number(req.params.id), req.competition.id), `"${name}" כבר ברשימה.`);
      done(req, res);
    });
    admin.delete(`${base}/:cid/${table}/:id`, (req, res) => {
      const id = Number(req.params.id);
      const used = db.prepare(`SELECT COUNT(*) FROM sheets WHERE ${column} = ? AND status != 'discarded'`).pluck().get(id);
      if (used) throw conflict(`יש דפים סרוקים על השם הזה (${used}). יש להסיר אותם קודם.`);
      db.transaction(() => {
        db.prepare(`UPDATE sheets SET ${column} = NULL WHERE ${column} = ? AND competition_id = ?`).run(id, req.competition.id);
        db.prepare(`DELETE FROM ${table} WHERE id = ? AND competition_id = ?`).run(id, req.competition.id);
      })();
      done(req, res);
    });
  }

  admin.post(`${base}/:cid/exercises`, (req, res) => {
    const cid = req.competition.id;
    const name = text(req.body?.name, 'שם התרגיל');
    const k = factor(req.body?.k);
    const active = activeExercises(db, cid);
    if (active.length >= MAX_EXERCISES) throw bad(`בדף יש מקום לכל היותר ל-${MAX_EXERCISES} תרגילים.`);
    if (active.some((e) => e.name.toLowerCase() === name.toLowerCase())) throw conflict(`"${name}" כבר ברשימה.`);
    // Adding a removed exercise again brings its old marks back.
    db.prepare(`INSERT INTO exercises (competition_id, name, k, position) VALUES (?, ?, ?, ?)
      ON CONFLICT (competition_id, name) DO UPDATE SET active = 1, k = excluded.k, position = excluded.position`)
      .run(cid, name, k, (active.at(-1)?.position ?? 0) + 1);
    done(req, res);
  });
  admin.patch(`${base}/:cid/exercises/:id`, (req, res) => {
    const list = activeExercises(db, req.competition.id);
    const i = list.findIndex((e) => e.id === Number(req.params.id));
    if (i < 0) throw new HttpError(404, 'התרגיל לא נמצא.');
    const b = req.body ?? {};
    if (b.move === -1 || b.move === 1) {
      const [e] = list.splice(i, 1);
      list.splice(Math.max(0, i + b.move), 0, e);
      const set = db.prepare('UPDATE exercises SET position = ? WHERE id = ?');
      db.transaction(() => list.forEach((x, n) => set.run(n + 1, x.id)))();
    } else {
      const name = text(b.name ?? list[i].name, 'שם התרגיל');
      unique(() => db.prepare('UPDATE exercises SET name = ?, k = ? WHERE id = ?').run(name, factor(b.k ?? list[i].k), list[i].id),
        `"${name}" כבר נמצא בשימוש בתחרות הזאת.`);
    }
    done(req, res);
  });
  admin.delete(`${base}/:cid/exercises/:id`, (req, res) => {
    db.prepare('UPDATE exercises SET active = 0 WHERE id = ? AND competition_id = ?').run(Number(req.params.id), req.competition.id);
    done(req, res);
  });

  const pdf = (path, draw, check = () => {}) => admin.get(`${base}/:cid/${path}.pdf`, (req, res) => {
    check(req);
    const exercises = activeExercises(db, req.competition.id);
    if (!exercises.length) throw bad('יש להוסיף תרגילים קודם.');
    res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="f2b-${path}.pdf"` });
    draw(res, req.competition.id, exercises, req);
  });
  pdf('circles', (res, cid, exercises) => circleSheetPdf(res, blankPageId(db, exercises), exercises, getCompetition(cid).exercise_set));
  // A ready page for every flight and judge. A pile for each judge, in the order it is used: round, then competitor.
  pdf('flights', (res, cid, exercises, req) => circleSheetPdf(res, readyPageId(db, cid), exercises, req.competition.exercise_set, req.flights), (req) => {
    const { id, rounds, date } = req.competition;
    const only = req.query.round ? whole(Number(req.query.round), 'סבב', 1, rounds) : null;
    // One judge or one competitor, or everyone.
    const people = (table, wanted, message) => {
      const list = listOf(db, table, id);
      const some = wanted ? list.filter((p) => p.id === Number(wanted)) : list;
      if (list.length && !some.length) throw bad(message);
      return some;
    };
    const judges = people('judges', req.query.judge, 'השופט לא נמצא בתחרות.');
    const competitors = people('competitors', req.query.competitor, 'המתחרה לא נמצא בתחרות.');
    if (!judges.length || !competitors.length) throw bad('יש להוסיף קודם שופטים ומתחרים.');
    if (judges.some((j) => j.number > MAX_PEOPLE.judges) || competitors.some((p) => p.number > MAX_PEOPLE.competitors)) {
      throw bad(`בדף יש מקום ל-${MAX_PEOPLE.judges} שופטים ול-${MAX_PEOPLE.competitors} מתחרים.`);
    }
    const printed = Array.from({ length: rounds }, (_, i) => i + 1).filter((r) => !only || r === only);
    req.flights = judges.flatMap((judge) => printed.flatMap((round) => competitors.map((competitor) => ({ round, judge, competitor, date }))));
  });
  pdf('numbers', (res, cid) => numbersPdf(res, { competition: getCompetition(cid), judges: listOf(db, 'judges', cid), competitors: listOf(db, 'competitors', cid) }));
  pdf('results', (res, cid) => resultsPdf(res, results(db, cid, { perJudge: true })));
  admin.get(`${base}/:cid/results`, (req, res) => res.json(results(db, req.competition.id, { perJudge: true })));
  // The chosen pages (`ids`), or all that were not removed: clean in one PDF, or the photos as they were taken in a ZIP.
  const chosen = (req) => {
    const ids = typeof req.query.ids === 'string' && new Set(req.query.ids.split(',').map(Number));
    return (s) => (ids ? ids.has(s.id) : s.status !== 'discarded');
  };
  /** The pages that `wanted` accepts, sorted and named by `by`. */
  const pagesFor = (req, wanted, by = ['judge', 'round', 'competitor']) => {
    const list = sheets.list(req.competition.id).map(sheets.view).filter(wanted);
    if (!list.length) throw new HttpError(404, 'אין דפים לייצוא.');
    const place = (people, id) => people.findIndex((p) => p.id === id) + 1 || 1e6;
    const judges = listOf(db, 'judges', req.competition.id), competitors = listOf(db, 'competitors', req.competition.id);
    const order = (s) => {
      const at = { judge: place(judges, s.judgeId), round: s.round ?? 1e6, competitor: place(competitors, s.competitorId) };
      return [...by.map((key) => at[key]), s.id];
    };
    const title = (s) => {
      const names = { judge: s.judge ?? 'שופט לא ידוע', round: s.round ? `סבב ${s.round}` : 'סבב לא ידוע', competitor: s.competitor ?? 'מתחרה לא ידוע' };
      return by.map((key) => names[key]).join(' - ');
    };
    return list.map((s) => ({ s, key: order(s) }))
      .sort((a, b) => a.key.reduce((d, v, i) => d || v - b.key[i], 0))
      .map(({ s }) => ({
        typed: !s.hasPhoto && {
          exercises: s.marks.map((m) => ({ id: m.exerciseId, name: m.name, k: m.k })),
          marks: Object.fromEntries(s.marks.map((m) => [m.exerciseId, m.mark])),
          total: s.total,
          setName: req.competition.exercise_set,
          flight: { judge: judges.find((j) => j.id === s.judgeId), competitor: competitors.find((p) => p.id === s.competitorId), round: s.round, date: s.date },
        },
        id: s.id, date: new Date(s.createdAt), name: title(s),
      }));
  };
  const attach = (req, res, type, what, latin, ending) => {
    const name = `${what} - ${req.competition.name} - ${req.competition.date}.${ending}`.replace(/[\\/:*?"<>|\p{Cc}]/gu, ' ');
    res.set({ 'Content-Type': type, 'Content-Disposition': `${ending === 'pdf' ? 'inline' : 'attachment'}; filename="f2b-${latin}.${ending}"; filename*=UTF-8''${encodeURIComponent(name).replace(/['()]/g, escape)}` });
  };
  const sendPages = async (req, res, list, what, latin) => {
    attach(req, res, 'application/pdf', what, latin, 'pdf');
    await pagesPdf(res, `${what}: ${req.competition.name}`, (async function* () {
      for (const { id, name, typed } of list) {
        if (typed) { yield { title: name, typed }; continue; }
        const picture = await sheets.page(id);
        try {
          if (picture) yield { title: name, jpeg: await sharp(picture).rotate().jpeg({ quality: 88 }).toBuffer() };
        } catch (err) { console.error(`Sheet ${id} is not in the PDF: ${err.message}`); }
      }
    })());
  };
  admin.get(`${base}/:cid/scans.pdf`, (req, res) => sendPages(req, res, pagesFor(req, chosen(req)), 'סריקות', 'scans'));
  // Every approved page, by competitor, judge and round.
  admin.get(`${base}/:cid/judging.pdf`, (req, res) =>
    sendPages(req, res, pagesFor(req, (s) => s.status === 'accepted', ['competitor', 'judge', 'round']), 'שיפוט', 'judging'));
  admin.get(`${base}/:cid/photos.zip`, async (req, res) => {
    const wanted = chosen(req);
    const list = pagesFor(req, (s) => s.hasPhoto && wanted(s));
    attach(req, res, 'application/zip', 'צילומים', 'photos', 'zip');
    await writeZip(res, (function* () {
      for (const { id, name, date } of list) {
        const photo = db.prepare('SELECT mime, data FROM sheet_images WHERE sheet_id = ?').get(id);
        if (photo) yield { name: `${name} - ${id}.${photo.mime === 'image/png' ? 'png' : 'jpg'}`.replace(/[\\/:*?"<>|\p{Cc}]/gu, ' '), data: photo.data, date };
      }
    })());
  });
  pdf('score-sheet', (res, cid, exercises) => scoreSheetPdf(res, exercises, getCompetition(cid).exercise_set));

  admin.get(`${base}/:cid/sheets`, (req, res) => res.json(sheets.list(req.competition.id).map(sheets.view)));
  // Scans from the admin's computer. Like results typed in by hand, they can also be added to a finished competition.
  admin.post(`${base}/:cid/scans`, picture, receive);
  const duplicatePage = (duplicate) =>
    conflict('כבר קיים דף של השופט הזה למתחרה ולסבב האלה.', { duplicate });
  admin.post(`${base}/:cid/sheets`, (req, res) => {
    const { id, error, duplicate } = sheets.addManual(req.competition.id, req.body ?? {});
    if (error) throw bad(error);
    if (duplicate) throw duplicatePage(duplicate);
    res.status(201).json(sheets.view(sheets.get(id)));
  });
  admin.param('sid', (req, res, next, id) => {
    req.sheet = sheets.get(Number(id));
    next(req.sheet ? undefined : new HttpError(404, 'הדף לא נמצא.'));
  });
  admin.get('/sheets/:sid/image', (req, res) => {
    const image = db.prepare('SELECT mime, data FROM sheet_images WHERE sheet_id = ?').get(req.sheet.id);
    if (!image) throw new HttpError(404, 'אין תמונה.');
    res.type(image.mime).send(image.data);
  });
  // The clean picture of the page. `turn`: quarter turns.
  admin.get('/sheets/:sid/page', async (req, res) => {
    const turn = Number(req.query.turn ?? 0);
    if (![0, 1, 2, 3].includes(turn)) throw bad('סיבוב לא מוכר.');
    const page = await sheets.page(req.sheet.id);
    if (!page) throw new HttpError(404, 'אין תמונה.');
    if (!turn) return res.type(imageType(page)).send(page);
    let turned;
    try { turned = await sharp(await sharp(page).rotate().toBuffer()).rotate(turn * 90).jpeg({ quality: 85 }).toBuffer(); }
    catch { throw new HttpError(422, 'אי אפשר להציג את התמונה.'); }
    res.type('image/jpeg').send(turned);
  });
  const sheetReply = (req, res) => res.json(sheets.view(sheets.get(req.sheet.id)));
  admin.put('/sheets/:sid', (req, res) => {
    const { error, duplicate } = sheets.confirm(req.sheet.id, req.body ?? {});
    if (error) throw bad(error);
    if (duplicate) throw duplicatePage(duplicate);
    sheetReply(req, res);
  });
  admin.post('/sheets/:sid/read-again', (req, res) => {
    if (req.sheet.status !== 'review' || !sheets.view(req.sheet).hasPhoto) throw conflict('אפשר לקרוא שוב רק דף שממתין לבדיקה.');
    sheets.readAgain(req.sheet.id);
    sheetReply(req, res);
  });
  admin.post('/sheets/:sid/discard', (req, res) => { sheets.setStatus(req.sheet.id, 'discarded'); sheetReply(req, res); });

  app.use('/api', (req, res, next) => next(new HttpError(404, 'לא נמצא.')));
  // Opens PDF files in the browser, for scans uploaded by the admin.
  app.use('/vendor/pdfjs', express.static(dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json')), { maxAge: '1d' }));
  app.use(express.static(fileURLToPath(new URL('../public', import.meta.url)), { extensions: ['html'], cacheControl: true, maxAge: 0 }));
  app.use((req, res) => res.redirect('/'));

  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const status = err.status ?? 500;
    if (status >= 500) console.error(err);
    const message = err instanceof HttpError ? err.message
      : status === 413 ? 'התמונה גדולה מדי.' : status < 500 ? 'בקשה לא תקינה.' : 'אירעה תקלה בשרת.';
    res.status(status).json({ error: message, ...err.extra });
  });
  return app;
}
