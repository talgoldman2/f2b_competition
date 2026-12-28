import { api, h, jpegOf, toJpeg } from './lib.js';

const isPdf = (file) => file.type === 'application/pdf' || /\.pdf$/i.test(file.name);

/** The pictures in a file, one at a time: { of, make }. A PDF has one for each page. */
async function* pictures(file) {
  if (!isPdf(file)) {
    yield { of: 1, make: () => toJpeg(file, 'אי אפשר לפתוח את הקובץ. יש לשמור אותו כ-JPG, PNG או PDF.') };
    return;
  }
  const pdfjs = await import('/vendor/pdfjs/legacy/build/pdf.min.mjs')
    .catch(() => { throw new Error('אי אפשר לטעון את פותח ה-PDF. יש לבדוק את החיבור ולנסות שוב.'); });
  pdfjs.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/legacy/build/pdf.worker.min.mjs';
  const at = (folder) => `/vendor/pdfjs/${folder}/`;
  const task = pdfjs.getDocument({ data: await file.arrayBuffer(), useWasm: false, wasmUrl: at('wasm'),
    standardFontDataUrl: at('standard_fonts'), cMapUrl: at('cmaps'), iccUrl: at('iccs') });
  try {
    const pdf = await task.promise.catch((err) => {
      throw new Error(err?.name === 'PasswordException' ? 'הקובץ נעול בסיסמה.' : 'אי אפשר לפתוח את קובץ ה-PDF.');
    });
    for (let n = 1; n <= pdf.numPages; n++) {
      yield { of: pdf.numPages, make: async () => {
        try {
          const page = await pdf.getPage(n);
          const size = page.getViewport({ scale: 1 });
          const viewport = page.getViewport({ scale: 2400 / Math.max(size.width, size.height) });
          // 'print' also works while the browser tab is in the background.
          return await jpegOf(viewport.width, viewport.height, (canvasContext) => page.render({ canvas: null, canvasContext, viewport, intent: 'print' }).promise);
        } catch { throw new Error('אי אפשר לפתוח את העמוד.'); }
      } };
    }
  } finally {
    task.destroy();
  }
}

/** The upload button of one competition and the report below it. An upload goes on while other tabs are open. */
export function createUploader(competitionId, onSent) {
  const report = h('section', { class: 'card upload', hidden: true, 'aria-label': 'העלאת סריקות' });
  const queue = [];
  let busy = false, sent = 0, failures = [];
  const leaving = (e) => e.preventDefault();

  const draw = (now) => {
    report.hidden = false;
    const count = sent === 1 ? 'דף אחד הועלה.' : `${sent} דפים הועלו.`;
    report.replaceChildren(...[
      h('p', { role: 'status' }, now ? h('b', {}, now) : h('b', {}, sent ? `${count} הקריאה מתעדכנת ברשימה.` : 'שום דף לא הועלה.'), now && sent > 0 && ` ${count}`),
      failures.length > 0 && h('ul', { class: 'problems' }, failures.map((f) => h('li', {}, h('bdi', {}, f.name), `: ${f.message}`))),
      !now && h('div', { class: 'actions' },
        failures.some((f) => f.retry) && h('button', { onclick: () => { const again = failures.filter((f) => f.retry); failures = failures.filter((f) => !f.retry); queue.push(...again.map((f) => f.retry)); run(); } }, 'שליחה חוזרת'),
        h('button', { class: 'link', onclick: () => { report.hidden = true; sent = 0; failures = []; } }, 'סגירה')),
    ].filter(Boolean));
  };
  const send = async (name, jpeg) => {
    try {
      await api('POST', `/admin/competitions/${competitionId}/scans`, jpeg, 'image/jpeg');
      sent++;
      onSent();
    } catch (err) {
      failures.push({ name, message: err.message, retry: { name, jpeg } });
    }
  };
  async function run() {
    if (busy) return;
    busy = true;
    addEventListener('beforeunload', leaving);
    while (queue.length) {
      const { file, name = file.name, jpeg } = queue.shift();
      const more = queue.length ? `, ועוד ${queue.length} בתור` : '';
      draw(`מעלה את ${name}${more}…`);
      if (jpeg) { await send(name, jpeg); continue; }
      try {
        let n = 0;
        for await (const { of, make } of pictures(file)) {
          const label = of > 1 ? `${name}, עמוד ${++n}` : name;
          if (of > 1) draw(`מעלה את ${name}, עמוד ${n} מתוך ${of}${more}…`);
          let picture;
          try { picture = await make(); } catch (err) { failures.push({ name: label, message: err.message }); continue; }
          await send(label, picture);
        }
      } catch (err) { failures.push({ name, message: err.message }); }
    }
    removeEventListener('beforeunload', leaving);
    busy = false;
    draw();
  }
  const input = h('input', { type: 'file', accept: 'image/*,.pdf,application/pdf', multiple: true, hidden: true, onchange: () => {
    if (!busy) { sent = 0; failures = []; }
    queue.push(...[...input.files].map((file) => ({ file })));
    input.value = '';
    if (queue.length) run();
  } });
  return { competitionId, report, button: () => h('button', { onclick: () => input.click() }, 'העלאת סריקות') };
}
