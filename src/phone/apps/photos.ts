import { APP, G } from '../icons.ts';
import { type App, type PhoneShell, EASE, SPRING, h, loadPhotos, rectIn, savePhotos } from '../shared.ts';

/** The camera roll: a grid of what was taken, and a viewer that grows each photo out of its square. */
export function photosApp(phone: PhoneShell): App {
  const el = h('div', 'photos-app', `
    <div class="pa-head"><div class="pa-title">Library</div><div class="pa-count"></div></div>
    <div class="pa-grid"></div>
    <div class="pa-empty">${G.photo}<b>No photos yet</b><span>Take some of Delhi with the Camera.</span><button class="pa-go">Open Camera</button></div>
    <div class="pa-viewer">
      <div class="pv-top"><button class="pv-back">${G.back}<span>Library</span></button><div class="pv-when"></div></div>
      <div class="pv-stage"><img alt=""></div>
      <div class="pv-bar"><a class="pv-save" download aria-label="Download">${G.download}</a><span class="pv-pos"></span><button class="pv-del" aria-label="Delete">${G.trash}</button></div>
    </div>`);
  const q = <T extends HTMLElement = HTMLElement>(s: string) => el.querySelector(s) as T;
  const grid = q('.pa-grid'), viewer = q('.pa-viewer'), big = q<HTMLImageElement>('.pv-stage img');
  let open = -1;
  let shownIds = '';

  const render = () => {
    const photos = loadPhotos();
    const ids = photos.map((p) => p.id).join();
    if (ids === shownIds) return;
    shownIds = ids;
    grid.innerHTML = '';
    photos.forEach((p, i) => {
      const b = h('button', 'pa-cell');
      b.style.backgroundImage = `url(${p.data})`;
      b.addEventListener('click', () => view(i, b));
      grid.append(b);
    });
    q('.pa-count').textContent = `${photos.length} ${photos.length === 1 ? 'Photo' : 'Photos'}`;
    el.classList.toggle('empty', photos.length === 0);
  };
  phone.subscribe(() => el.parentElement?.classList.contains('on') && render());

  const fill = (i: number) => {
    const photos = loadPhotos(), p = photos[i];
    open = i;
    big.src = p.data;
    const a = q<HTMLAnchorElement>('.pv-save');
    a.href = p.data;
    a.download = `delhi-drive-${new Date(p.t).toISOString().slice(0, 19).replace(/[:T]/g, '-')}.jpg`;
    q('.pv-when').textContent = new Date(p.t).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    q('.pv-pos').textContent = `${i + 1} of ${photos.length}`;
  };

  /** the photo grows from its square in the grid to fill the screen */
  function view(i: number, cell: HTMLElement) {
    fill(i);
    viewer.classList.add('on');
    viewer.animate([{ backgroundColor: 'rgba(0,0,0,0)' }, { backgroundColor: 'rgba(0,0,0,1)' }], { duration: 300, easing: 'ease-out' });
    for (const bar of viewer.querySelectorAll('.pv-top, .pv-bar')) bar.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 350, delay: 120, fill: 'backwards' });
    requestAnimationFrame(() => {
      const from = rectIn(cell, phone.screen), to = rectIn(big, phone.screen);
      if (!to.width) return;
      const s = Math.max(from.width / to.width, from.height / to.height);
      const dx = from.left + from.width / 2 - (to.left + to.width / 2), dy = from.top + from.height / 2 - (to.top + to.height / 2);
      big.animate([{ transform: `translate(${dx}px, ${dy}px) scale(${s})`, borderRadius: '6px' }, { transform: 'none', borderRadius: '0px' }], { duration: 480, easing: SPRING });
    });
  }

  function close() {
    const cell = grid.children[open] as HTMLElement | undefined;
    const done = () => {
      viewer.classList.remove('on');
      open = -1;
    };
    if (!cell) return done();
    const from = rectIn(big, phone.screen), to = rectIn(cell, phone.screen);
    const s = Math.max(to.width / from.width, to.height / from.height);
    const dx = to.left + to.width / 2 - (from.left + from.width / 2), dy = to.top + to.height / 2 - (from.top + from.height / 2);
    viewer.animate([{ backgroundColor: 'rgba(0,0,0,1)' }, { backgroundColor: 'rgba(0,0,0,0)' }], { duration: 360, easing: 'ease-in' });
    for (const bar of viewer.querySelectorAll('.pv-top, .pv-bar')) bar.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160, fill: 'forwards' }).onfinish = (e) => (e.target as Animation).cancel();
    big.animate([{ transform: 'none' }, { transform: `translate(${dx}px, ${dy}px) scale(${s})`, opacity: 0.6 }], { duration: 360, easing: EASE }).onfinish = done;
  }

  const step = (d: number) => {
    const n = loadPhotos().length, next = open + d;
    if (next < 0 || next >= n) {
      big.animate([{ transform: 'none' }, { transform: `translateX(${-d * 18}px)` }, { transform: 'none' }], { duration: 300, easing: SPRING });
      return;
    }
    fill(next);
    big.animate([{ transform: `translateX(${d * 40}%)`, opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 380, easing: SPRING });
  };

  q('.pv-back').addEventListener('click', close);
  // left and right halves of the photo step through the roll
  q('.pv-stage').addEventListener('click', (e) => {
    const r = q('.pv-stage').getBoundingClientRect();
    step(e.clientX < r.left + r.width / 2 ? -1 : 1);
  });
  q('.pv-del').addEventListener('click', () => {
    const photos = loadPhotos().slice();
    photos.splice(open, 1);
    savePhotos(photos);
    big.animate([{ transform: 'none', opacity: 1 }, { transform: 'scale(0.6) translateY(30%)', opacity: 0 }], { duration: 320, easing: 'ease-in' }).onfinish = () => {
      render();
      phone.changed();
      if (!photos.length) return void viewer.classList.remove('on');
      fill(Math.min(open, photos.length - 1));
      big.animate([{ transform: 'scale(0.92)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 360, easing: SPRING });
    };
    phone.island('Photo deleted', G.trash, '#ff453a');
  });
  q('.pa-go').addEventListener('click', () => phone.openApp('camera'));

  return {
    id: 'photos',
    name: 'Photos',
    icon: APP.photos,
    tint: 'linear-gradient(160deg,#ffd35c,#ff8a3d 55%,#ff4f7b)',
    el,
    shown() {
      render();
      // the newest photos settle into the grid one after another
      [...grid.children].slice(0, 12).forEach((c, i) => (c as HTMLElement).animate([{ transform: 'scale(0.7)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 420, delay: 120 + i * 22, easing: SPRING, fill: 'backwards' }));
    },
    hidden() {
      viewer.classList.remove('on');
      open = -1;
    },
    back() {
      if (open < 0) return false;
      close();
      return true;
    },
  };
}
