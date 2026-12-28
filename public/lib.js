/** Build an element: h('div', { class: 'x', onclick: fn }, child, 'text') */
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value' || k === 'checked') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}
export const main = document.getElementById('main');
export const show = (...nodes) => main.replaceChildren(...nodes.flat().filter(Boolean));

/** Whether this person asked their device for less motion. */
export const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
/** Moves an element in from (x, y) pixels away. For something new on the page, not for what is drawn again on a timer. */
export function enter(el, x = 0, y = 10, duration = 260) {
  if (calm()) return;
  el.animate([{ opacity: 0, transform: `translate(${x}px, ${y}px)` }, {}], { duration, easing: 'cubic-bezier(.2, .8, .3, 1)' });
}

export async function api(method, path, body, type) {
  let res;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: body === undefined ? {} : { 'content-type': type ?? 'application/json' },
      body: body === undefined ? undefined : type ? body : JSON.stringify(body),
    });
  } catch {
    throw Object.assign(new Error('אין חיבור לשרת. יש לבדוק את הקליטה ולנסות שוב.'), { status: 0 });
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error ?? 'אירעה תקלה.'), { status: res.status, data });
  return data;
}

// A click is lost if its button is replaced between press and release, so nothing is redrawn while this is true.
export let pressed = false;
addEventListener('pointerdown', () => { pressed = true; }, true);
for (const end of ['pointerup', 'pointercancel', 'blur']) addEventListener(end, () => setTimeout(() => { pressed = false; }), true); // the click comes right after
// A small slip of the mouse on a link is still a click, not the start of dragging the link away.
addEventListener('dragstart', (e) => { if (e.target.closest?.('a')) e.preventDefault(); });

let toastTimer;
export function toast(message, isError = false) {
  const el = document.getElementById('toast');
  el.textContent = message;
  el.className = isError ? 'on error' : 'on';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = ''; }, isError ? 7000 : 3000);
}
/** A JPEG small enough to upload quickly, also on mobile data. draw(context, width, height) puts the picture on it. */
export async function jpegOf(width, height, draw) {
  const scale = Math.min(1, 2400 / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const context = canvas.getContext('2d');
  context.imageSmoothingQuality = 'high';
  await draw(context, canvas.width, canvas.height);
  const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.85));
  canvas.width = 0; // gives the memory back at once, which matters on phones
  if (!blob) throw new Error('No picture');
  return blob;
}
export async function toJpeg(file, message) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return await jpegOf(img.naturalWidth, img.naturalHeight, (c, w, height) => c.drawImage(img, 0, 0, w, height));
  } catch {
    throw new Error(message);
  } finally {
    URL.revokeObjectURL(url);
  }
}
export const showDate = (iso) => (iso ? iso.split('-').reverse().join('/') : '');
/** The blue area at the top of a page. */
export const hero = (...nodes) => h('section', { class: 'hero' }, nodes);
/** Joins parts with dots. Each part keeps its own text direction, so names and dates do not mix. */
export const joined = (...parts) => parts.filter(Boolean).flatMap((p, i) => [i > 0 && ' · ', h('bdi', {}, p)]);
export const showScore = (n) => (n === null ? '–' : n.toFixed(2));

export function passwordForm({ title, hint, label, input, onSubmit }) {
  const error = h('p', { class: 'form-error', role: 'alert' });
  const field = h('input', { id: 'pw', required: true, ...input });
  const button = h('button', { class: 'primary' }, 'המשך');
  return h('form', { class: 'card login', onsubmit: async (e) => {
    e.preventDefault();
    error.textContent = '';
    button.disabled = true;
    try { await onSubmit(field.value.trim()); } catch (err) { error.textContent = err.message; field.select(); }
    button.disabled = false;
  } }, h('h1', {}, title), h('p', { class: 'muted' }, hint), h('label', { for: 'pw' }, label), field, error, button);
}

if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
