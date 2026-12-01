import { APP, G } from '../icons.ts';
import { type App, type PhoneShell, EASE, SPRING, h, loadPhotos, rectIn, savePhotos } from '../shared.ts';

const FILTERS: [string, string][] = [
  ['Original', 'none'],
  ['Vivid', 'saturate(1.45) contrast(1.08)'],
  ['Warm', 'sepia(0.22) saturate(1.3) hue-rotate(-8deg) brightness(1.04)'],
  ['Cool', 'saturate(1.1) hue-rotate(12deg) brightness(1.02)'],
  ['Mono', 'grayscale(1) contrast(1.05)'],
  ['Noir', 'grayscale(1) contrast(1.5) brightness(0.9)'],
];
type Mode = 'photo' | 'wide';
/** the longer side of a saved photo, in pixels: sharp on a phone, small enough that a roll fits in localStorage */
const LONG_SIDE = 960;

let audio: AudioContext | null = null;
/** The shutter: two short clicks of filtered noise, like the real thing's sound file. */
function shutterSound() {
  try {
    audio ??= new AudioContext();
    const ac = audio, now = ac.currentTime;
    const buf = ac.createBuffer(1, Math.round(ac.sampleRate * 0.05), ac.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / d.length, 3);
    for (const [at, f, vol] of [[0, 2600, 0.5], [0.075, 1800, 0.35]] as const) {
      const src = ac.createBufferSource();
      src.buffer = buf;
      const band = ac.createBiquadFilter();
      band.type = 'bandpass';
      band.frequency.value = f;
      band.Q.value = 0.8;
      const g = ac.createGain();
      g.gain.value = vol;
      src.connect(band).connect(g).connect(ac.destination);
      src.start(now + at);
    }
  } catch {
    // no audio: a silent shutter
  }
}

/** The part of a w x h picture a viewfinder of `aspect` (width / height) sees, zoomed in `zoom` times. */
function crop(w: number, h: number, aspect: number, zoom: number) {
  let sw = w, sh = h;
  if (w / h > aspect) sw = h * aspect;
  else sh = w / aspect;
  sw /= zoom;
  sh /= zoom;
  return { sx: (w - sw) / 2, sy: (h - sh) / 2, sw, sh };
}

/**
 * The camera photographs the game: its viewfinder is the frame the game has just drawn, cropped to the phone's
 * 3:4 (or the full wide frame), and the shutter keeps one as a JPEG in localStorage.
 */
export function cameraApp(phone: PhoneShell): App {
  const el = h('div', 'cam-app', `
    <div class="cam-top"><button class="cam-flash" aria-label="Flash">${G.boltOff}</button><span class="cam-label"></span><button class="cam-gridbtn" aria-label="Grid">${G.grid}</button></div>
    <div class="cam-view"><canvas></canvas><div class="cam-grid"></div><div class="cam-focus"></div>
      <div class="cam-zoom"><button data-z="1" class="on">1×</button><button data-z="2">2</button><button data-z="4">4</button></div>
      <div class="cam-shot"></div></div>
    <div class="cam-filters">${FILTERS.map(([n], i) => `<button data-f="${i}"${i ? '' : ' class="on"'}>${n}</button>`).join('')}</div>
    <div class="cam-modes"><div class="cam-strip"><button data-m="wide">WIDE</button><button data-m="photo" class="on">PHOTO</button></div></div>
    <div class="cam-bottom"><button class="cam-thumb" aria-label="Photos"><img alt=""></button><button class="cam-shutter" aria-label="Take photo"><i></i></button><button class="cam-fbtn" aria-label="Filters">${G.filters}</button></div>`);
  const q = <T extends HTMLElement = HTMLElement>(s: string) => el.querySelector(s) as T;
  const view = q('.cam-view'), vf = q<HTMLCanvasElement>('canvas'), ctx = vf.getContext('2d')!;
  const strip = q('.cam-strip'), thumb = q<HTMLImageElement>('.cam-thumb img');
  let mode: Mode = 'photo', zoom = 1, filter = 0, flash = false, grid = false;
  let active = false, pending = 0, wide = 16 / 9;

  const aspect = () => (mode === 'photo' ? 3 / 4 : wide);
  /** the viewfinder's box on the screen: 3:4 sits under the top bar, wide is letterboxed in the middle */
  const layout = () => {
    const sw = phone.screen.offsetWidth, sh = phone.screen.offsetHeight;
    const hgt = sw / aspect();
    view.style.height = `${hgt}px`;
    view.style.top = `${mode === 'photo' ? sh * 0.125 : sh * 0.4 - hgt / 2}px`;
    strip.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.m === mode));
    const on = strip.querySelector<HTMLElement>('.on')!;
    strip.style.transform = `translateX(${strip.parentElement!.offsetWidth / 2 - (on.offsetLeft + on.offsetWidth / 2)}px)`;
    q('.cam-label').textContent = FILTERS[filter][0] === 'Original' ? (mode === 'photo' ? '3:4' : '16:9') : FILTERS[filter][0].toUpperCase();
  };
  const showThumb = () => {
    const last = loadPhotos()[0];
    thumb.hidden = !last;
    if (last && thumb.src !== last.data) thumb.src = last.data;
  };
  phone.subscribe(showThumb);

  strip.addEventListener('click', (e) => {
    const m = (e.target as HTMLElement).closest<HTMLElement>('[data-m]')?.dataset.m as Mode | undefined;
    if (!m || m === mode) return;
    mode = m;
    layout();
    view.animate([{ opacity: 0.2, filter: 'blur(10px)' }, { opacity: 1, filter: 'none' }], { duration: 420, easing: EASE });
  });
  q('.cam-zoom').addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-z]');
    if (!b) return;
    zoom = Number(b.dataset.z);
    q('.cam-zoom').querySelectorAll('button').forEach((x) => {
      x.classList.toggle('on', x === b);
      x.textContent = x === b ? `${x.dataset.z}×` : x.dataset.z!;
    });
    b.animate([{ transform: 'scale(1.25)' }, { transform: 'none' }], { duration: 380, easing: SPRING });
  });
  const pickFilter = (i: number) => {
    filter = i;
    vf.style.filter = FILTERS[i][1];
    q('.cam-filters').querySelectorAll('button').forEach((b) => b.classList.toggle('on', Number(b.dataset.f) === i));
    layout();
  };
  q('.cam-filters').addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-f]');
    if (b) pickFilter(Number(b.dataset.f));
  });
  q('.cam-fbtn').addEventListener('click', () => {
    el.classList.toggle('show-filters');
    q('.cam-fbtn').classList.toggle('on', el.classList.contains('show-filters'));
  });
  q('.cam-flash').addEventListener('click', () => {
    flash = !flash;
    q('.cam-flash').innerHTML = flash ? G.bolt : G.boltOff;
    q('.cam-flash').classList.toggle('on', flash);
    phone.island(flash ? 'Flash on' : 'Flash off', G.bolt, flash ? '#ffd60a' : '#8e8e93');
  });
  q('.cam-gridbtn').addEventListener('click', () => {
    grid = !grid;
    el.classList.toggle('grid-on', grid);
    q('.cam-gridbtn').classList.toggle('on', grid);
  });
  q('.cam-thumb').addEventListener('click', () => loadPhotos().length && phone.openApp('photos'));
  // a click on the picture: the focus square, as on the real thing (there is nothing to focus, but it feels right)
  view.addEventListener('click', (e) => {
    if ((e.target as HTMLElement).closest('button')) return;
    const r = view.getBoundingClientRect(), f = q('.cam-focus');
    f.style.left = `${((e.clientX - r.left) / r.width) * 100}%`;
    f.style.top = `${((e.clientY - r.top) / r.height) * 100}%`;
    f.animate([{ transform: 'translate(-50%,-50%) scale(1.6)', opacity: 0 }, { transform: 'translate(-50%,-50%) scale(1)', opacity: 1, offset: 0.3 }, { transform: 'translate(-50%,-50%) scale(1)', opacity: 1, offset: 0.8 }, { opacity: 0 }], { duration: 1100, easing: 'ease-out' });
  });
  q('.cam-shutter').addEventListener('click', () => {
    if (pending) return;
    q('.cam-shutter i').animate([{ transform: 'scale(0.82)' }, { transform: 'none' }], { duration: 300, easing: SPRING });
    // with the flash, the torch goes up full for the couple of frames it takes the game to draw it lit
    if (flash) phone.hooks.torch(1, true);
    pending = flash ? 4 : 1;
  });

  function capture(canvas: HTMLCanvasElement) {
    const a = aspect();
    const c = crop(canvas.width, canvas.height, a, zoom);
    const w = Math.round(a >= 1 ? Math.min(LONG_SIDE, c.sw) : Math.min(LONG_SIDE, c.sh) * a);
    const hgt = Math.round(w / a);
    const out = document.createElement('canvas');
    out.width = w;
    out.height = hgt;
    const o = out.getContext('2d')!;
    o.filter = FILTERS[filter][1];
    o.drawImage(canvas, c.sx, c.sy, c.sw, c.sh, 0, 0, w, hgt);
    const data = out.toDataURL('image/jpeg', 0.82);
    if (flash) phone.hooks.torch(phone.torchLevel);
    shutterSound();
    q('.cam-shot').animate([{ opacity: 0.95 }, { opacity: 0 }], { duration: 320, easing: 'ease-out' });
    view.animate([{ transform: 'scale(0.975)' }, { transform: 'none' }], { duration: 360, easing: SPRING });
    const dropped = savePhotos([{ id: `${Date.now().toString(36)}`, t: Date.now(), data, w, h: hgt }, ...loadPhotos()]);
    fly(data);
    if (dropped < 0) phone.island('Not saved: storage blocked', G.warn, '#ff9f0a');
    else if (dropped > 0) phone.island('Saved · oldest photo removed', G.photo, '#ffd60a');
    else phone.island('Photo saved', G.photo, '#ffd60a');
    phone.changed();
  }

  /** The new photo shrinks from the viewfinder into the thumbnail in the corner. */
  function fly(data: string) {
    const from = rectIn(view, phone.screen), to = rectIn(q('.cam-thumb'), phone.screen);
    const img = h('img', 'cam-fly');
    img.src = data;
    Object.assign(img.style, { left: `${from.left}px`, top: `${from.top}px`, width: `${from.width}px`, height: `${from.height}px` });
    el.append(img);
    const s = to.width / from.width;
    const dx = to.left + to.width / 2 - (from.left + from.width / 2), dy = to.top + to.height / 2 - (from.top + from.height / 2);
    img.animate(
      [
        { transform: 'none', borderRadius: '0px', opacity: 1 },
        { transform: `translate(${dx * 0.2}px, ${dy * 0.1}px) scale(0.8)`, borderRadius: '12px', opacity: 1, offset: 0.25 },
        { transform: `translate(${dx}px, ${dy}px) scale(${s}, ${(to.height / from.height)})`, borderRadius: `${to.width / s / 5}px`, opacity: 1 },
      ],
      { duration: 620, easing: 'cubic-bezier(0.5, 0, 0.2, 1)' },
    ).onfinish = () => {
      img.remove();
      showThumb();
      q('.cam-thumb').animate([{ transform: 'scale(1.18)' }, { transform: 'none' }], { duration: 400, easing: SPRING });
    };
  }

  return {
    id: 'camera',
    name: 'Camera',
    icon: APP.camera,
    tint: 'linear-gradient(160deg,#e9e9ee,#a9abb3)',
    el,
    shown() {
      active = true;
      showThumb();
      requestAnimationFrame(layout);
    },
    hidden() {
      active = false;
      if (pending && flash) phone.hooks.torch(phone.torchLevel);
      pending = 0;
    },
    back() {
      if (!el.classList.contains('show-filters')) return false;
      q<HTMLButtonElement>('.cam-fbtn').click();
      return true;
    },
    frame(canvas) {
      if (!active || !canvas.width) return;
      if (Math.abs(canvas.width / canvas.height - wide) > 0.01) {
        wide = canvas.width / canvas.height;
        if (mode === 'wide') layout();
      }
      if (pending && --pending === 0) capture(canvas);
      const k = Math.min(2, devicePixelRatio);
      const w = Math.round(view.offsetWidth * k), hgt = Math.round(view.offsetHeight * k);
      if (!w || !hgt) return;
      if (vf.width !== w || vf.height !== hgt) {
        vf.width = w;
        vf.height = hgt;
      }
      const c = crop(canvas.width, canvas.height, w / hgt, zoom);
      ctx.drawImage(canvas, c.sx, c.sy, c.sw, c.sh, 0, 0, w, hgt);
    },
  };
}
