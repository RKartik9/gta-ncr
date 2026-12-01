import './phone.css';
import { store, stored } from '../util.ts';
import { APP, G } from './icons.ts';
import { type App, type Media, type PhoneHooks, type PhoneShell, EASE, SPRING, clock, dragValue, esc, h, rectIn } from './shared.ts';
import { youtubeApp } from './apps/youtube.ts';
import { cameraApp } from './apps/camera.ts';
import { photosApp } from './apps/photos.ts';
import { browserApp } from './apps/browser.ts';
import { torchApp } from './apps/torch.ts';
import { settingsApp } from './apps/settings.ts';

const SETTINGS = 'delhi-drive:phone';
export interface PhoneSettings {
  wall: number;
  bright: number;
}

/** The phone stays unlocked if it is put away for less than this. */
const RELOCK_MS = 60_000;

const BARS = '<i></i><i></i><i></i><i></i>';

/** the phone's keys that move about the screen, and which way */
const NAV: Record<string, readonly [number, number]> = {
  ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0],
  KeyW: [0, -1], KeyS: [0, 1], KeyA: [-1, 0], KeyD: [1, 0],
};

/**
 * The phone the player pulls out with P: a 17 Pro-shaped handset drawn in HTML, with a lock screen, a home
 * screen, a Dynamic Island, a Control Centre and its apps. The game runs on behind it; it is only ever hidden
 * off the bottom of the screen, never taken out of the page, so a song keeps playing with the phone away.
 */
export class Phone implements PhoneShell {
  isOpen = false;
  torchLevel = 0;
  media: Media | null = null;
  /** told when the phone comes out or goes away, so the game can give the mouse back or take it */
  onToggle: (open: boolean) => void = () => {};
  readonly screen: HTMLElement;
  settings = stored<PhoneSettings>(SETTINGS, { wall: 0, bright: 1 });

  private body: HTMLElement;
  private tilt: HTMLElement;
  private lockEl: HTMLElement;
  private homeEl: HTMLElement;
  private appsEl: HTMLElement;
  private islandEl: HTMLElement;
  private ccEl: HTMLElement;
  private wall: HTMLElement;
  private dim: HTMLElement;
  private off: HTMLElement;
  private chip: HTMLElement;
  private apps = new Map<string, App>();
  private windows = new Map<string, HTMLElement>();
  private current: App | null = null;
  private locked = true;
  private ccOpen = false;
  private closedAt = 0;
  private listeners: (() => void)[] = [];
  private islandTimer = 0;
  private toasting = false;
  private bodyAnim: Animation | null = null;

  private root: HTMLElement;
  readonly hooks: PhoneHooks;

  constructor(root: HTMLElement, hooks: PhoneHooks) {
    this.root = root;
    this.hooks = hooks;
    root.innerHTML = `
      <div class="ph-tilt"><div class="ph-body">
        <div class="ph-edge" style="--z:-0.32em"></div><div class="ph-edge" style="--z:0em"></div><div class="ph-edge" style="--z:0.32em"></div>
        <div class="ph-back">
          <div class="ph-plateau">
            <div class="ph-lenses"><i class="ph-lens"></i><i class="ph-lens"></i><i class="ph-lens"></i></div>
            <div class="ph-aux"><i class="ph-led"></i><i class="ph-lidar"></i><i class="ph-mic"></i></div>
          </div>
          <div class="ph-mark">DELHI&nbsp;DRIVE</div>
        </div>
        <div class="ph-front">
          <i class="ph-key k-action"></i><i class="ph-key k-up"></i><i class="ph-key k-down"></i><i class="ph-key k-power"></i><i class="ph-key k-cam"></i>
          <div class="ph-bezel"><div class="ph-screen">
            <div class="ph-wall"><i></i><i></i><i></i><i></i></div>
            <div class="ph-home"></div>
            <div class="ph-apps"></div>
            <div class="ph-lock"></div>
            <div class="ph-cc"></div>
            <div class="ph-status"><span class="ph-time"></span><span class="ph-sys">${G.signal}<b>5G</b>${G.battery}</span></div>
            <div class="ph-island"><div class="isl-toast"><span class="isl-ic"></span><span class="isl-tx"></span></div><div class="isl-music"><img alt=""><span class="bars">${BARS}</span></div></div>
            <div class="ph-bar"><i></i></div>
            <div class="ph-dim"></div>
            <div class="ph-off"></div>
            <div class="ph-glare"></div>
          </div></div>
        </div>
      </div></div>`;
    const $ = <T extends HTMLElement = HTMLElement>(s: string) => root.querySelector(s) as T;
    this.tilt = $('.ph-tilt');
    this.body = $('.ph-body');
    this.screen = $('.ph-screen');
    this.lockEl = $('.ph-lock');
    this.homeEl = $('.ph-home');
    this.appsEl = $('.ph-apps');
    this.islandEl = $('.ph-island');
    this.ccEl = $('.ph-cc');
    this.wall = $('.ph-wall');
    this.dim = $('.ph-dim');
    this.off = $('.ph-off');

    const list: App[] = [
      youtubeApp(this),
      cameraApp(this),
      photosApp(this),
      browserApp(this),
      torchApp(this),
      { id: 'maps', name: 'Maps', icon: APP.maps, tint: 'linear-gradient(160deg,#6fe07f,#1fae4b)', launch: () => this.hooks.openMap() },
      settingsApp(this),
    ];
    for (const app of list) {
      this.apps.set(app.id, app);
      if (!app.el) continue;
      const win = h('div', 'ph-app');
      win.dataset.id = app.id;
      app.el.classList.add('ph-app-body');
      const cover = h('div', 'ph-app-cover', app.icon);
      cover.style.background = app.tint;
      win.append(app.el, cover);
      this.appsEl.append(win);
      this.windows.set(app.id, win);
    }

    this.buildHome();
    this.buildLock();
    this.buildControlCentre();
    this.buildGestures();
    this.applySettings();

    // the chip on the game screen: what is playing, while the phone is away
    this.chip = h('button', 'ph-chip', `<span class="bars">${BARS}</span><span class="t"></span><kbd>P</kbd>`);
    this.chip.addEventListener('click', () => {
      this.toggle(true);
      this.openApp('youtube');
    });
    document.body.append(this.chip);

    root.addEventListener('pointerdown', () => root.classList.remove('kb'));
    // what has focus is marked by hand: :focus alone does not show while the window itself is not focused
    root.addEventListener('focusin', (e) => this.mark(e.target as HTMLElement));
    this.islandEl.addEventListener('click', () => this.media && !this.toasting && this.openApp('youtube'));
    this.tick();
    setInterval(() => this.tick(), 1000);
    this.changed();
  }

  // --- coming out and going away ---------------------------------------------------------------------------------

  toggle(open = !this.isOpen) {
    if (open === this.isOpen) return;
    this.isOpen = open;
    this.bodyAnim?.cancel();
    if (open) {
      if (Date.now() - this.closedAt > RELOCK_MS && !this.locked) this.relock();
      this.root.classList.add('open');
      this.tick();
      // Up from below showing its back (the camera plateau), then turned over to face the player, with a little
      // overshoot as it settles in the hand. Each stretch has its own easing: a rise that slows, a quick turn.
      this.bodyAnim = this.body.animate(
        [
          { transform: 'translate3d(0, 120%, 0) rotateX(24deg) rotateY(-180deg) rotateZ(-10deg) scale(0.82)', easing: 'cubic-bezier(0.2, 0.8, 0.3, 1)' },
          { transform: 'translate3d(0, 14%, 0) rotateX(6deg) rotateY(-155deg) rotateZ(-4deg) scale(0.94)', offset: 0.36, easing: 'cubic-bezier(0.5, 0, 0.3, 1)' },
          { transform: 'translate3d(0, -4%, 0) rotateX(-5deg) rotateY(12deg) rotateZ(2deg) scale(1.03)', offset: 0.7, easing: 'ease-in-out' },
          { transform: 'translate3d(0, 1%, 0) rotateX(1.5deg) rotateY(-3deg) rotateZ(-0.5deg) scale(0.995)', offset: 0.86, easing: 'ease-out' },
          { transform: 'translate3d(0, 0, 0) rotateX(0deg) rotateY(0deg) rotateZ(0deg) scale(1)' },
        ],
        { duration: 1150, fill: 'both' },
      );
      // the screen wakes once it faces the player
      this.off.animate([{ opacity: 1 }, { opacity: 1, offset: 0.62 }, { opacity: 0 }], { duration: 1300, easing: 'ease-out', fill: 'both' });
      if (this.locked) {
        const t = this.lockEl.querySelector('.lk-time')!;
        t.animate([{ transform: 'scale(1.14)', opacity: 0 }, { transform: 'scale(1.14)', opacity: 0, offset: 0.5 }, { transform: 'none', opacity: 1 }], { duration: 1250, easing: EASE });
      } else if (this.current) this.current.shown?.();
    } else {
      this.closedAt = Date.now();
      if (this.ccOpen) this.closeControlCentre();
      this.bodyAnim = this.body.animate(
        [{ transform: 'translate3d(0, 0, 0) rotateX(0deg) rotateZ(0deg) scale(1)' }, { transform: 'translate3d(0, 122%, 0) rotateX(26deg) rotateZ(7deg) scale(0.9)' }],
        { duration: 400, easing: 'cubic-bezier(0.5, 0, 0.75, 0.25)', fill: 'both' },
      );
      this.bodyAnim.onfinish = () => !this.isOpen && this.root.classList.remove('open');
      this.current?.hidden?.();
    }
    document.body.classList.toggle('phone-open', open);
    this.onToggle(open);
    this.changed();
  }

  /** Esc: the innermost thing shut first; the phone put away last. */
  back() {
    if (!this.isOpen) return;
    if (this.ccOpen) return this.closeControlCentre();
    if (this.current) {
      if (!this.current.back?.()) this.home();
      return;
    }
    this.toggle(false);
  }

  close() {
    this.toggle(false);
  }

  // --- keys: while the phone is out the game hands it every one (see Keyboard.capture) -------------------------------

  /**
   * As in GTA: the arrows (or W A S D) move between whatever can be pressed on the screen, Enter or Space presses
   * it, Backspace or Esc goes back, P puts the phone away. The mouse still works as well.
   */
  key(code: string) {
    const dir = NAV[code];
    const at = document.activeElement as HTMLElement | null;
    const layer = this.layer();
    const press = code === 'Enter' || code === 'NumpadEnter' || code === 'Space';
    // the keys' ring shows until the mouse is used on the phone again
    this.root.classList.add('kb');
    if (code === 'KeyP') return this.toggle(false);
    if (code === 'Escape' || code === 'Backspace') this.back();
    // the lock screen: up (a swipe) or Enter opens it, unless Enter is on one of its buttons
    else if (this.locked && !this.ccOpen && (dir?.[1] === -1 || (press && !layer.contains(at)))) this.unlock();
    else if (dir) return this.move(dir);
    else if (press && at && layer.contains(at)) at.click();
    else if (press) return this.move(NAV.ArrowDown);
    else return;
    // what was pressed may have opened an app or gone back: something on the new screen is picked, to go on from
    requestAnimationFrame(() => {
      if (this.isOpen && !this.locked && !this.layer().contains(document.activeElement)) this.move(NAV.ArrowDown);
    });
  }

  /** what the keys move about on: the topmost thing showing */
  private layer() {
    if (this.ccOpen) return this.ccEl;
    if (this.locked) return this.lockEl;
    if (this.current) return this.windows.get(this.current.id)!;
    return this.homeEl;
  }

  /** To the nearest thing that can be pressed that way: nearest along it, and much less across it. */
  private move([dx, dy]: readonly [number, number]) {
    const items = [...this.layer().querySelectorAll<HTMLElement>('button:not(:disabled), input, a[href]')].filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden';
    });
    const at = document.activeElement as HTMLElement;
    if (!items.length) return;
    // from nowhere: the first thing, but not a text box, which would take the keys for typing
    if (!items.includes(at)) return this.focus(items.find((el) => el.tagName !== 'INPUT') ?? items[0]);
    const a = at.getBoundingClientRect();
    let best: HTMLElement | null = null, score = Infinity;
    for (const el of items) {
      const r = el.getBoundingClientRect();
      const x = r.left + r.width / 2 - (a.left + a.width / 2), y = r.top + r.height / 2 - (a.top + a.height / 2);
      const along = x * dx + y * dy, across = Math.abs(x * dy - y * dx);
      if (el === at || along < 2) continue;
      if (along + across * 2 < score) [best, score] = [el, along + across * 2];
    }
    if (best) this.focus(best);
  }

  private mark(el: HTMLElement) {
    this.root.querySelector('.ph-sel')?.classList.remove('ph-sel');
    el.classList.add('ph-sel');
  }

  /** Focused without the browser scrolling the phone's clipped screen about; a list it sits in is scrolled to show it. */
  private focus(el: HTMLElement) {
    el.focus({ preventScroll: true });
    this.mark(el);
    for (let p = el.parentElement; p && p !== this.screen; p = p.parentElement) {
      const css = getComputedStyle(p), r = el.getBoundingClientRect(), b = p.getBoundingClientRect();
      if (p.scrollHeight > p.clientHeight + 1 && /auto|scroll/.test(css.overflowY)) {
        if (r.top < b.top) p.scrollTop -= b.top - r.top + 12;
        else if (r.bottom > b.bottom) p.scrollTop += r.bottom - b.bottom + 12;
      }
      if (p.scrollWidth > p.clientWidth + 1 && /auto|scroll/.test(css.overflowX)) {
        if (r.left < b.left) p.scrollLeft -= b.left - r.left + 12;
        else if (r.right > b.right) p.scrollLeft += r.right - b.right + 12;
      }
    }
  }

  /** Called right after the game draws each frame: the camera's viewfinder reads it then. */
  frame(canvas: HTMLCanvasElement) {
    if (this.isOpen && this.current?.frame) this.current.frame(canvas);
  }

  // --- shared state ----------------------------------------------------------------------------------------------

  setTorch(level: number) {
    const was = this.torchLevel > 0;
    this.torchLevel = level;
    this.hooks.torch(level);
    this.root.classList.toggle('torch-on', level > 0);
    if (was !== level > 0) this.island(level > 0 ? 'Torch on' : 'Torch off', G.torch, level > 0 ? '#ffd60a' : '#8e8e93');
    this.changed();
  }

  subscribe(fn: () => void) {
    this.listeners.push(fn);
  }

  changed() {
    for (const fn of this.listeners) fn();
    const m = this.media;
    const playing = !!m?.playing;
    this.chip.classList.toggle('show', playing && !this.isOpen);
    this.chip.querySelector('.t')!.textContent = m?.title ?? '';
    this.root.classList.toggle('playing', playing);
    if (!this.toasting) this.islandEl.className = `ph-island${playing ? ' music' : ''}`;
    if (m) this.islandEl.querySelector('img')!.src = m.thumb;
    // Control Centre
    const cc = this.ccEl;
    cc.querySelector('.cc-torch')!.classList.toggle('lit', this.torchLevel > 0);
    cc.querySelector('.cc-media .cm-title')!.textContent = m?.title || 'Not playing';
    cc.querySelector('.cc-media .cm-sub')!.textContent = m ? 'YouTube' : 'Open YouTube to play a song';
    cc.querySelector('.cc-media .cm-play')!.innerHTML = playing ? G.pause : G.play;
    const art = cc.querySelector<HTMLImageElement>('.cc-media img')!;
    art.hidden = !m;
    if (m) art.src = m.thumb;
    cc.querySelector<HTMLElement>('.cc-vol i')!.style.transform = `scaleY(${m?.volume ?? 1})`;
    cc.querySelector<HTMLElement>('.cc-bright i')!.style.transform = `scaleY(${this.settings.bright})`;
    // lock screen and widget
    this.lockEl.querySelector('.lk-torch')!.classList.toggle('lit', this.torchLevel > 0);
    const card = this.lockEl.querySelector<HTMLElement>('.lk-media')!;
    card.hidden = !m;
    if (m) {
      card.querySelector('img')!.src = m.thumb;
      card.querySelector('.t')!.textContent = m.title;
      card.querySelector('.p')!.innerHTML = playing ? G.pause : G.play;
    }
    const wm = this.homeEl.querySelector<HTMLElement>('.wg-media')!;
    wm.classList.toggle('empty', !m);
    if (m) wm.querySelector('img')!.src = m.thumb;
    wm.querySelector('.wg-title')!.textContent = m?.title || 'Nothing playing';
  }

  saveSettings(next: Partial<PhoneSettings>) {
    this.settings = { ...this.settings, ...next };
    store(SETTINGS, this.settings);
    this.applySettings();
    this.changed();
  }

  private applySettings() {
    this.wall.className = `ph-wall w-${this.settings.wall}`;
    this.dim.style.opacity = String((1 - this.settings.bright) * 0.72);
  }

  /** The clocks: the status bar, the lock screen and the widget all show the real time, as a phone does. */
  private tick() {
    if (!this.isOpen && this.closedAt) return;
    const t = clock();
    this.root.querySelector('.ph-time')!.textContent = t;
    this.lockEl.querySelector('.lk-time')!.textContent = t;
    this.homeEl.querySelector('.wg-time')!.textContent = t;
    const place = this.hooks.place() || 'Central Delhi';
    this.lockEl.querySelector('.lk-place')!.textContent = place;
    this.homeEl.querySelector('.wg-place')!.textContent = place;
    this.lockEl.querySelector('.lk-date')!.textContent = new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' });
  }

  // --- the Dynamic Island -----------------------------------------------------------------------------------------

  island(text: string, icon = G.check, accent = '#34c759') {
    const isl = this.islandEl;
    isl.querySelector('.isl-ic')!.innerHTML = icon;
    (isl.querySelector('.isl-ic') as HTMLElement).style.color = accent;
    isl.querySelector('.isl-tx')!.textContent = text;
    this.toasting = true;
    isl.className = 'ph-island toast';
    clearTimeout(this.islandTimer);
    this.islandTimer = window.setTimeout(() => {
      this.toasting = false;
      this.changed();
    }, 2300);
  }

  // --- home screen --------------------------------------------------------------------------------------------------

  private icon(id: string, label: boolean) {
    const app = this.apps.get(id)!;
    const b = h('button', 'ic', `<span class="tile" style="background:${app.tint}">${app.icon}</span>${label ? `<span class="lbl">${esc(app.name)}</span>` : ''}`);
    b.dataset.app = id;
    b.setAttribute('aria-label', app.name);
    b.addEventListener('click', () => this.openApp(id));
    return b;
  }

  private buildHome() {
    const home = this.homeEl;
    home.innerHTML = `
      <div class="widget">
        <div class="wg-left"><div class="wg-label">DELHI · NCR</div><div class="wg-time"></div><div class="wg-place"></div></div>
        <button class="wg-media empty"><img alt=""><span class="wg-title"></span><span class="bars">${BARS}</span></button>
      </div>
      <div class="grid"></div>
      <div class="dots"><i class="on"></i><i></i></div>
      <div class="dock"></div>`;
    const grid = home.querySelector('.grid')!, dock = home.querySelector('.dock')!;
    for (const id of ['photos', 'torch', 'settings']) grid.append(this.icon(id, true));
    for (const id of ['browser', 'youtube', 'camera', 'maps']) dock.append(this.icon(id, false));
    home.querySelector('.wg-media')!.addEventListener('click', () => this.openApp('youtube'));
  }

  /** The icons fly in from behind the glass, the ones in the middle first, as the phone unlocks or an app closes. */
  private introIcons(delay = 0) {
    const items = [...this.homeEl.querySelectorAll<HTMLElement>('.widget, .ic, .dots')];
    const sw = this.screen.offsetWidth, sh = this.screen.offsetHeight;
    for (const el of items) {
      const r = rectIn(el, this.screen);
      const dx = r.left + r.width / 2 - sw / 2, dy = r.top + r.height / 2 - sh / 2;
      const d = Math.hypot(dx, dy) / sh;
      el.animate(
        [{ transform: `translate(${dx * 0.18}px, ${dy * 0.18}px) scale(1.3)`, opacity: 0 }, { transform: 'none', opacity: 1 }],
        { duration: 620, delay: delay + d * 180, easing: SPRING, fill: 'backwards' },
      );
    }
  }

  // --- lock screen --------------------------------------------------------------------------------------------------

  private buildLock() {
    const lock = this.lockEl;
    lock.innerHTML = `
      <div class="lk-pad">${G.lock}</div>
      <div class="lk-date"></div>
      <div class="lk-time"></div>
      <div class="lk-place"></div>
      <div class="lk-media" hidden><img alt=""><span class="t"></span><button class="p" aria-label="Play or pause"></button></div>
      <div class="lk-foot">
        <button class="lk-btn lk-torch" aria-label="Torch">${G.torch}</button>
        <div class="lk-hint">Swipe up to open</div>
        <button class="lk-btn lk-cam" aria-label="Camera">${G.camera}</button>
      </div>`;
    lock.querySelector('.lk-torch')!.addEventListener('click', (e) => {
      e.stopPropagation();
      this.setTorch(this.torchLevel > 0 ? 0 : 1);
    });
    lock.querySelector('.lk-cam')!.addEventListener('click', (e) => {
      e.stopPropagation();
      this.unlock();
      this.openApp('camera');
    });
    lock.querySelector('.lk-media .p')!.addEventListener('click', (e) => {
      e.stopPropagation();
      this.media?.toggle();
    });
    // swipe up (or just click: there is no finger here) to open
    let startY = 0, dy = 0, down = false, t0 = 0;
    lock.addEventListener('pointerdown', (e) => {
      if ((e.target as Element).closest('button')) return;
      down = true;
      startY = e.clientY;
      dy = 0;
      t0 = performance.now();
      lock.setPointerCapture(e.pointerId);
    });
    lock.addEventListener('pointermove', (e) => {
      if (!down) return;
      dy = Math.min(0, e.clientY - startY);
      lock.style.transform = `translateY(${dy}px)`;
      lock.style.opacity = String(1 + dy / 400);
    });
    const up = () => {
      if (!down) return;
      down = false;
      const quick = performance.now() - t0 < 260;
      if (dy < -50 || (quick && dy > -8) || (quick && dy < -15)) this.unlock();
      else {
        lock.animate([{ transform: lock.style.transform, opacity: lock.style.opacity }, { transform: 'none', opacity: 1 }], { duration: 380, easing: SPRING });
        lock.style.transform = lock.style.opacity = '';
      }
    };
    lock.addEventListener('pointerup', up);
    lock.addEventListener('pointercancel', up);
  }

  private unlock() {
    if (!this.locked) return;
    this.locked = false;
    const lock = this.lockEl;
    const from = { transform: lock.style.transform || 'translateY(0px)', opacity: lock.style.opacity || '1' };
    lock.style.transform = lock.style.opacity = '';
    lock.animate([from, { transform: 'translateY(-105%)', opacity: 0 }], { duration: 460, easing: EASE }).onfinish = () => {
      if (!this.locked) lock.classList.add('gone');
    };
    lock.classList.add('leaving');
    this.wall.animate([{ filter: 'blur(14px) brightness(.7)', transform: 'scale(1.12)' }, { filter: 'none', transform: 'none' }], { duration: 640, easing: EASE });
    this.introIcons(90);
  }

  private relock() {
    if (this.current) this.hideApp(this.current, false);
    if (this.ccOpen) this.closeControlCentre();
    this.locked = true;
    this.lockEl.classList.remove('gone', 'leaving');
  }

  // --- apps --------------------------------------------------------------------------------------------------------

  openApp(id: string) {
    const app = this.apps.get(id);
    if (!app) return;
    if (app.launch) return app.launch();
    if (!this.isOpen) this.toggle(true);
    if (this.locked) this.unlock();
    if (this.ccOpen) this.closeControlCentre();
    if (this.current === app) return;
    if (this.current) this.hideApp(this.current, false);
    const win = this.windows.get(id)!;
    this.current = app;
    win.classList.add('on');
    this.screen.classList.toggle('light', !!app.light);
    const zoom = this.zoomFrames(id);
    win.getAnimations().forEach((a) => a.cancel());
    win.animate(zoom, { duration: 560, easing: SPRING });
    const cover = win.querySelector<HTMLElement>('.ph-app-cover')!;
    cover.getAnimations().forEach((a) => a.cancel());
    cover.animate([{ opacity: 1 }, { opacity: 1, offset: 0.15 }, { opacity: 0 }], { duration: 380, easing: 'ease-out', fill: 'forwards' });
    this.homeEl.animate([{ transform: 'none', opacity: 1 }, { transform: 'scale(0.86)', opacity: 0 }], { duration: 420, easing: EASE, fill: 'forwards' });
    this.wall.animate([{ filter: 'none' }, { filter: 'blur(8px) brightness(.75)' }], { duration: 420, easing: EASE, fill: 'forwards' });
    app.shown?.();
  }

  /** Back to the home screen: the app shrinks into its icon. */
  home() {
    if (this.current) this.hideApp(this.current, true);
  }

  /**
   * The window, from its icon to the whole screen. It is scaled down to the icon's width and centred on it, and
   * clipped (in its own, unscaled pixels) to a square, so it starts exactly as the icon and grows into the app.
   */
  private zoomFrames(id: string, from?: string): Keyframe[] {
    const sw = this.screen.offsetWidth, sh = this.screen.offsetHeight;
    const radius = parseFloat(getComputedStyle(this.screen).borderTopLeftRadius) || 40;
    const full = { transform: from ?? 'translate(0px, 0px) scale(1)', clipPath: `inset(0px 0px 0px 0px round ${radius}px)` };
    const tile = [...this.homeEl.querySelectorAll(`.ic[data-app="${id}"] .tile`)][0];
    if (!tile) return [{ ...full, transform: 'scale(0.6)', opacity: 0 }, { ...full, opacity: 1 }];
    const r = rectIn(tile, this.screen);
    const s = r.width / sw;
    const dx = r.left + r.width / 2 - sw / 2, dy = r.top + r.height / 2 - sh / 2;
    const side = (sh - sw) / 2;
    return [{ transform: `translate(${dx}px, ${dy}px) scale(${s})`, clipPath: `inset(${side}px 0px ${side}px 0px round ${sw * 0.225}px)` }, full];
  }

  private hideApp(app: App, animate: boolean, from?: string) {
    const win = this.windows.get(app.id)!;
    this.current = null;
    this.screen.classList.remove('light');
    app.hidden?.();
    const done = () => {
      if (this.current !== app) win.classList.remove('on');
    };
    win.style.transform = '';
    if (!animate) {
      win.getAnimations().forEach((a) => a.cancel());
      done();
      this.homeEl.getAnimations().forEach((a) => a.cancel());
      this.wall.getAnimations().forEach((a) => a.cancel());
      return;
    }
    const zoom = this.zoomFrames(app.id, from).reverse();
    const a = win.animate(zoom, { duration: 460, easing: EASE, fill: 'forwards' });
    a.onfinish = () => {
      done();
      a.cancel();
    };
    win.querySelector('.ph-app-cover')!.animate([{ opacity: 0 }, { opacity: 0, offset: 0.5 }, { opacity: 1 }], { duration: 460, fill: 'forwards' });
    this.homeEl.getAnimations().forEach((a) => a.cancel());
    this.homeEl.animate([{ transform: 'scale(1.12)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 520, easing: SPRING });
    this.wall.getAnimations().forEach((a) => a.cancel());
    this.wall.animate([{ filter: 'blur(8px) brightness(.75)' }, { filter: 'none' }], { duration: 460, easing: EASE });
  }

  // --- gestures: the home bar, and the Control Centre pulled down from the top right --------------------------------

  private buildGestures() {
    const bar = this.root.querySelector<HTMLElement>('.ph-bar')!;
    let startY = 0, dy = 0, down = false;
    bar.addEventListener('pointerdown', (e) => {
      down = true;
      startY = e.clientY;
      dy = 0;
      bar.setPointerCapture(e.pointerId);
    });
    bar.addEventListener('pointermove', (e) => {
      if (!down) return;
      dy = Math.min(0, e.clientY - startY);
      const win = this.current && this.windows.get(this.current.id);
      // the app follows the finger up, shrinking as it goes, as it does before it is let go into its icon
      if (win) win.style.transform = `translateY(${dy * 0.55}px) scale(${1 + Math.max(-0.4, dy / 700)})`;
    });
    const up = () => {
      if (!down) return;
      down = false;
      const win = this.current && this.windows.get(this.current.id);
      if (!win) return void (this.ccOpen ? this.closeControlCentre() : this.locked ? this.unlock() : null);
      const at = win.style.transform;
      if (dy < -45 || dy > -4) {
        // a click on the bar is Esc: the app closes what it has open first
        if (dy > -4 && this.current?.back?.()) return void (win.style.transform = '');
        this.hideApp(this.current!, true, at || undefined);
      } else {
        win.animate([{ transform: at }, { transform: 'none' }], { duration: 360, easing: SPRING });
        win.style.transform = '';
      }
    };
    bar.addEventListener('pointerup', up);
    bar.addEventListener('pointercancel', up);

    // pull down from the battery to open the Control Centre (or just click it)
    const sys = this.root.querySelector<HTMLElement>('.ph-sys')!;
    sys.addEventListener('click', () => (this.ccOpen ? this.closeControlCentre() : this.openControlCentre()));

    // the phone leans a few degrees towards the pointer, and the light on the glass moves with it
    this.root.addEventListener('pointermove', (e) => {
      if (e.buttons) return;
      const r = this.root.getBoundingClientRect();
      const x = (e.clientX - r.left) / r.width - 0.5, y = (e.clientY - r.top) / r.height - 0.5;
      this.tilt.style.setProperty('--rx', `${(-y * 5).toFixed(2)}deg`);
      this.tilt.style.setProperty('--ry', `${(x * 7).toFixed(2)}deg`);
      this.tilt.style.setProperty('--gx', `${((x + 0.5) * 100).toFixed(1)}%`);
      this.tilt.style.setProperty('--gy', `${((y + 0.5) * 100).toFixed(1)}%`);
    });
    this.root.addEventListener('pointerleave', () => {
      this.tilt.style.setProperty('--rx', '0deg');
      this.tilt.style.setProperty('--ry', '0deg');
    });
  }

  // --- Control Centre ------------------------------------------------------------------------------------------------

  private buildControlCentre() {
    const cc = this.ccEl;
    cc.innerHTML = `
      <div class="cc-grid">
        <div class="cc-tile cc-media"><img alt="" hidden><div class="cm-title"></div><div class="cm-sub"></div>
          <div class="cm-ctl"><button class="cm-prev" aria-label="Previous">${G.prev}</button><button class="cm-play" aria-label="Play or pause"></button><button class="cm-next" aria-label="Next">${G.next}</button></div></div>
        <button class="cc-tile cc-round cc-torch" aria-label="Torch">${G.torch}</button>
        <button class="cc-tile cc-round cc-cam" aria-label="Camera">${G.camera}</button>
        <div class="cc-tile cc-slide cc-bright" aria-label="Brightness"><i></i>${G.sun}</div>
        <div class="cc-tile cc-slide cc-vol" aria-label="Volume"><i></i>${G.volume}</div>
        <button class="cc-tile cc-round cc-map" aria-label="Map">${G.map}</button>
        <button class="cc-tile cc-round cc-photos" aria-label="Photos">${G.photo}</button>
      </div>
      <div class="cc-hint">Tap anywhere to close</div>`;
    const q = (s: string) => cc.querySelector<HTMLElement>(s)!;
    q('.cc-torch').addEventListener('click', () => this.setTorch(this.torchLevel > 0 ? 0 : 1));
    q('.cc-cam').addEventListener('click', () => this.openApp('camera'));
    q('.cc-map').addEventListener('click', () => this.hooks.openMap());
    q('.cc-photos').addEventListener('click', () => this.openApp('photos'));
    q('.cm-play').addEventListener('click', () => (this.media ? this.media.toggle() : this.openApp('youtube')));
    q('.cm-next').addEventListener('click', () => this.media?.next());
    q('.cm-prev').addEventListener('click', () => this.media?.prev());
    dragValue(q('.cc-bright'), 'y', (v, done) => {
      this.settings.bright = 0.25 + v * 0.75;
      this.applySettings();
      if (done) this.saveSettings({});
      else this.changed();
    });
    dragValue(q('.cc-vol'), 'y', (v) => {
      this.media?.setVolume(v);
      this.changed();
    });
    cc.addEventListener('click', (e) => e.target === cc && this.closeControlCentre());
  }

  private openControlCentre() {
    if (this.locked) this.unlock();
    this.ccOpen = true;
    const cc = this.ccEl;
    cc.classList.add('on');
    cc.getAnimations().forEach((a) => a.cancel());
    cc.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 260, easing: 'ease-out' });
    [...cc.querySelectorAll<HTMLElement>('.cc-tile')].forEach((t, i) =>
      t.animate([{ transform: 'translateY(-2.2em) scale(0.82)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 520, delay: i * 28, easing: SPRING, fill: 'backwards' }),
    );
  }

  private closeControlCentre() {
    this.ccOpen = false;
    const cc = this.ccEl;
    cc.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateY(-4%) scale(1.03)' }], { duration: 240, easing: 'ease-in' }).onfinish = () => {
      if (!this.ccOpen) cc.classList.remove('on');
    };
  }
}
