import { APP, G } from '../icons.ts';
import { type App, type PhoneShell, SPRING, esc, h } from '../shared.ts';

interface Fav {
  name: string;
  url: string | (() => string);
  colour: string;
  letter: string;
}

/** What text typed in the address bar means: a web address, or a search. Google's `igu=1` page may be framed. */
function resolve(text: string) {
  const s = text.trim();
  if (!s) return '';
  if (/^https?:\/\//i.test(s)) return s;
  if (/^[\w-]+(\.[\w-]+)+(:\d+)?(\/\S*)?$/.test(s) && !/\s/.test(s)) return `https://${s}`;
  return `https://www.google.com/search?igu=1&q=${encodeURIComponent(s)}`;
}

/**
 * A browser: real pages in a frame. Many big sites refuse to be shown inside another page (the browser then
 * draws its own "refused to connect" page): the ↗ button opens whatever is showing in a real tab.
 */
export function browserApp(phone: PhoneShell): App {
  const favs: Fav[] = [
    { name: 'Google', url: 'https://www.google.com/webhp?igu=1', colour: '#4285f4', letter: 'G' },
    { name: 'Wikipedia', url: 'https://en.m.wikipedia.org/wiki/Delhi', colour: '#3a3a3c', letter: 'W' },
    {
      name: 'Where am I',
      colour: '#34c759',
      letter: '⌖',
      url: () => {
        const { lat, lon } = phone.hooks.where(), d = 0.006;
        return `https://www.openstreetmap.org/export/embed.html?bbox=${lon - d},${lat - d},${lon + d},${lat + d}&layer=mapnik&marker=${lat},${lon}`;
      },
    },
    { name: 'India Gate', url: 'https://en.m.wikipedia.org/wiki/India_Gate', colour: '#ff9f0a', letter: 'I' },
    { name: 'Connaught Place', url: 'https://en.m.wikipedia.org/wiki/Connaught_Place', colour: '#af52de', letter: 'C' },
    { name: 'Delhi Metro', url: 'https://en.m.wikipedia.org/wiki/Delhi_Metro', colour: '#ff375f', letter: 'M' },
    { name: 'Weather', url: 'https://www.google.com/search?igu=1&q=weather+new+delhi', colour: '#0a84ff', letter: '☀' },
    { name: 'OpenStreetMap', url: 'https://www.openstreetmap.org/export/embed.html?bbox=77.17,28.58,77.26,28.66&layer=mapnik', colour: '#7ebc6f', letter: 'O' },
  ];
  const el = h('div', 'web-app', `
    <div class="wb-page">
      <div class="wb-start">
        <div class="wb-h">Favourites</div>
        <div class="wb-favs">${favs.map((f, i) => `<button data-i="${i}"><span style="background:${f.colour}">${esc(f.letter)}</span><em>${esc(f.name)}</em></button>`).join('')}</div>
        <div class="wb-card"><b>Some sites stay blank</b>Big sites often refuse to open inside another page. Tap ${G.out} to open what is showing in a real browser tab.</div>
      </div>
      <iframe title="Browser" referrerpolicy="strict-origin-when-cross-origin" allow="autoplay; encrypted-media; fullscreen; geolocation" sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox"></iframe>
      <div class="wb-progress"><i></i></div>
    </div>
    <div class="wb-bar">
      <button class="wb-back" aria-label="Back">${G.back}</button>
      <form class="wb-addr">${G.search}<input type="text" enterkeyhint="go" spellcheck="false" autocomplete="off" placeholder="Search or enter website"></form>
      <button class="wb-reload" aria-label="Reload">${G.reload}</button>
      <button class="wb-out" aria-label="Open in a new tab">${G.out}</button>
    </div>`);
  const q = <T extends HTMLElement = HTMLElement>(s: string) => el.querySelector(s) as T;
  const frame = q<HTMLIFrameElement>('iframe'), input = q<HTMLInputElement>('input'), bar = q('.wb-progress i');
  /** pages visited from the address bar and the favourites (links followed inside a page stay with the page) */
  const history: string[] = [''];
  let at = 0;
  let loadAnim: Animation | null = null;
  el.classList.add('home');

  const showAddress = () => {
    const url = history[at];
    if (document.activeElement === input) return;
    try {
      input.value = url ? new URL(url).hostname.replace(/^www\./, '') : '';
    } catch {
      input.value = url;
    }
    el.classList.toggle('home', !url);
    q<HTMLButtonElement>('.wb-back').disabled = at === 0;
  };

  const load = (url: string) => {
    el.classList.toggle('home', !url);
    showAddress();
    if (!url) {
      frame.removeAttribute('src');
      return;
    }
    frame.src = url;
    // the bar creeps most of the way, as browsers do, and finishes when the page says it has loaded
    loadAnim?.cancel();
    q('.wb-progress').classList.add('on');
    loadAnim = bar.animate([{ transform: 'scaleX(0)' }, { transform: 'scaleX(0.8)' }], { duration: 2600, easing: 'cubic-bezier(0.1, 0.7, 0.3, 1)', fill: 'forwards' });
    frame.animate([{ opacity: 0.4, transform: 'scale(0.985)' }, { opacity: 1, transform: 'none' }], { duration: 500, easing: SPRING });
  };
  frame.addEventListener('load', () => {
    if (!frame.getAttribute('src')) return;
    loadAnim?.cancel();
    bar.animate([{ transform: 'scaleX(0.8)', opacity: 1 }, { transform: 'scaleX(1)', opacity: 1, offset: 0.6 }, { transform: 'scaleX(1)', opacity: 0 }], { duration: 450, fill: 'forwards' });
    setTimeout(() => q('.wb-progress').classList.remove('on'), 450);
  });

  const go = (url: string) => {
    if (!url) return;
    history.splice(at + 1);
    history.push(url);
    at = history.length - 1;
    load(url);
  };

  q('.wb-favs').addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-i]');
    if (!b) return;
    const f = favs[Number(b.dataset.i)];
    b.animate([{ transform: 'scale(0.88)' }, { transform: 'none' }], { duration: 300, easing: SPRING });
    go(typeof f.url === 'function' ? f.url() : f.url);
  });
  q('.wb-addr').addEventListener('submit', (e) => {
    e.preventDefault();
    const url = resolve(input.value);
    input.blur();
    if (url) go(url);
  });
  input.addEventListener('focus', () => {
    input.value = history[at];
    input.select();
    el.classList.add('typing');
  });
  input.addEventListener('blur', () => {
    el.classList.remove('typing');
    showAddress();
  });
  q('.wb-back').addEventListener('click', () => {
    if (at === 0) return;
    load(history[--at]);
  });
  q('.wb-reload').addEventListener('click', () => {
    if (history[at]) load(history[at]);
    q('.wb-reload').animate([{ transform: 'rotate(0)' }, { transform: 'rotate(360deg)' }], { duration: 500, easing: 'ease-out' });
  });
  q('.wb-out').addEventListener('click', () => window.open(history[at] || 'https://www.google.com/', '_blank', 'noopener'));

  return {
    id: 'browser',
    name: 'Browser',
    icon: APP.browser,
    tint: 'linear-gradient(160deg,#5ac8fa,#0a63f5)',
    light: true,
    el,
    shown() {
      el.classList.toggle('home', !history[at]);
      showAddress();
    },
    back() {
      if (document.activeElement === input) {
        input.blur();
        return true;
      }
      if (at === 0) return false;
      load(history[--at]);
      return true;
    },
  };
}
