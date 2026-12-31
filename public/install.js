// Offers to install the judges' page as an app on the phone's home screen.
// Android (Chrome, Samsung, Edge): the browser's own install prompt. iPhone and iPad: how to add it from the Share menu.
import { h } from './lib.js';

const HIDE = 'f2b-install-hidden';
const installed = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const apple = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const hidden = () => { try { return localStorage.getItem(HIDE) === '1'; } catch { return false; } };

let prompt = null; // the browser's install prompt, kept until the judge asks for it
export const card = h('section', { class: 'card install', hidden: true, 'aria-labelledby': 'install-title' });

/** The Share icon of Safari, so the instructions show what to look for. */
function shareIcon() {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 20 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', 'M10 15V2M5.5 6.5 10 2l4.5 4.5M6.5 10H3v12h14V10h-3.5');
  svg.append(path);
  return svg;
}

function draw() {
  if (installed() || hidden() || (!prompt && !apple)) { card.hidden = true; return; }
  const later = h('button', { class: 'link', onclick: () => { try { localStorage.setItem(HIDE, '1'); } catch {} card.hidden = true; } }, 'לא עכשיו');
  const title = h('h2', { id: 'install-title' }, 'אפשר להתקין כאפליקציה');
  card.replaceChildren(h('img', { src: '/icon-judge-192.png', alt: '', width: 52, height: 52 }), h('div', {}, title,
    prompt
      ? [h('p', { class: 'muted' }, 'פתיחה מהירה ממסך הבית, במסך מלא.'),
        h('div', { class: 'actions' }, h('button', { class: 'primary', onclick: async () => {
          const event = prompt;
          prompt = null;
          await event.prompt();
          draw();
        } }, 'התקנת האפליקציה'), later)]
      : [h('p', { class: 'muted how' }, 'בספארי לוחצים על ', h('span', { class: 'share' }, shareIcon(), 'שיתוף'), ', ואז על ', h('b', {}, 'הוספה למסך הבית'), '.'),
        h('p', { class: 'muted note' }, 'באפליקציה מזינים שוב את 4 הספרות, פעם אחת.'),
        h('div', { class: 'actions' }, later)]));
  card.hidden = false;
}

addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); prompt = e; draw(); });
addEventListener('appinstalled', () => { prompt = null; draw(); });
draw();
