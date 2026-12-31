# F2B Scoring

Scoring for F2B control line aerobatics competitions. One server, one SQLite database, three screens:

| Address | Who | Sign-in |
|---|---|---|
| `/` | Everyone: live results, choose a competition | none |
| `/judge` | Judges: photograph score sheets | 4 numbers, different for each competition |
| `/admin` | Organiser: competitions, people, exercises, PDF pages, corrections | admin password |

## Start

Needs Node.js 22 or newer.

```bash
npm install
cp .env.example .env   # fill in ADMIN_PASSWORD; ANTHROPIC_API_KEY is optional
npm start
```

Open http://localhost:3000/admin. The server also prints the address for phones on the same Wi-Fi.
Without `ADMIN_PASSWORD`, a password is created in `data/admin-password.txt`.

Pages with circles are read by the server itself: free, no key, no internet. A key is only for reading handwritten numbers.
For that on your own computer, `ant auth login` also works instead of a key
(ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart).

## Put it online

**Render** (simplest): open https://render.com/deploy?repo=https://github.com/talgoldman2/f2b_competition, choose a long admin password and confirm.
The settings are in `render.yaml`: one small paid server and a 1 GB disk for the database.

**Any other host:**

Judges on mobile data and the public need a server on the internet with HTTPS. Any host that runs Docker works,
if it has a **persistent disk mounted at `/data`** (without it, all data is lost on every restart).
Set `ADMIN_PASSWORD` and `TRUST_PROXY=1` (and `ANTHROPIC_API_KEY` for handwriting). Run exactly one instance.

```bash
docker compose up -d --build
```

HTTPS is also what lets the phones install the pages as apps (see below).

## A competition

1. **Admin > New competition**: name, date, rounds, judges, competitors. Check the exercises and K factors.
2. **Print** a page with the competition's exercises. Two kinds:
   - **Circles** (free): judges fill one small circle per mark, under its number. Print ready pages for every judge, competitor and round (names, date and round filled in),
     or a blank page where the judge also fills in the numbers from the number list.
     Marks are in half points. Room for 99 competitors, 10 judges and 30 exercises. Print again after adding, removing or reordering exercises; pages already printed are still read correctly.
     Ready pages fit only the competition and the server they were printed from. Anything on a page that no longer fits the competition (exercises, names, date) is listed for the admin.
   - **Handwriting**: judges write numbers. Read by AI (paid), or typed in by the admin next to the photo.
3. Give judges the `/judge` address and the 4 numbers. They photograph each page.
   The judges' page can be installed as an app on the phone, and it says how: on Android it has an install button,
   on iPhone it shows the way through Share > Add to Home Screen. The app opens full screen from the home screen, straight to the judges' page.
   On iPhone the app does not share the browser's sign-in, so judges type the 4 numbers once more in the app. Installing needs HTTPS.
4. **Every scanned page waits for the admin.** In **Scans**, the page (straightened, cropped and with shadows removed, with a link to the original photo) and what was read are side by side; correct what is wrong and approve. Nothing counts before that.
   Results can also be typed in without a photo (**Scans > Manual entry**); those count as soon as they are saved.
5. **Results** in the admin area shows every judge's score for each round, and the summary. It can be exported to PDF.
6. **Finish competition** when the last page is in.

## Scoring

- One judge, one flight: sum of mark (0 to 10) x K.
- Round: average of all judges' scores for that flight. Published only when the pages of every judge are approved.
- Final: 1 round, that score. 2 rounds, the average. 3 or more, the average of the two highest.
- While live, only rounds with a published score are used. After finishing, a round without one counts as 0.
- Equal scores share a place.

The rules are in `server/scoring.js`. A new competition starts with a copy of an exercise set, chosen when it is created. The sets are edited in **Admin > Default exercises** (the built-in one, f2b, is in `server/db.js`).
The reader for circles is `server/circles.js`.
Scores are always calculated from the stored marks, so changing an exercise or K updates every result.

## Data

Everything, including the photos, is in `data/f2b.sqlite`. To back up while the server runs:

```bash
sqlite3 data/f2b.sqlite ".backup backup.sqlite"
```

The admin can also upload pictures or PDF files of scanned pages in the scans tab. PDF files are opened in the browser with `pdfjs-dist`.
Photos and the lists of names are sent to the Anthropic API for reading. The default model needs an account with 30-day data retention;
set `F2B_MODEL` to use a different one. If reading is unavailable, photos are still saved and the admin can type the marks in.

## Tests

```bash
npm test
```
