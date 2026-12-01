/** What the phone needs from the game. */
export interface PhoneHooks {
  /** the torch: 0 is off, 1 is full. A camera flash is a brief, much wider burst that lights the whole picture. */
  torch(level: number, flash?: boolean): void;
  /** put the phone away and open the game's map */
  openMap(): void;
  /** a video started on the phone: the menu's background music stops, so the two never play at once */
  quietRadio(): void;
  /** the neighbourhood the player is in */
  place(): string;
  /** where the player is on the real map */
  where(): { lat: number; lon: number };
}

/** Something playing on the phone, for the Dynamic Island, the Control Centre and the chip on the game screen. */
export interface Media {
  playing: boolean;
  title: string;
  thumb: string;
  toggle(): void;
  next(): void;
  prev(): void;
  volume: number;
  setVolume(v: number): void;
}

/** What an app can ask of the phone. */
export interface PhoneShell {
  readonly hooks: PhoneHooks;
  readonly isOpen: boolean;
  /** the Dynamic Island grows to show a short message */
  island(text: string, icon?: string, accent?: string): void;
  openApp(id: string): void;
  home(): void;
  close(): void;
  torchLevel: number;
  setTorch(level: number): void;
  media: Media | null;
  /** something the other screens show has changed: the photos, the torch, what is playing */
  changed(): void;
  subscribe(fn: () => void): void;
  /** the screen, for working out where things sit inside it */
  readonly screen: HTMLElement;
}

export interface App {
  id: string;
  name: string;
  /** svg markup for the home-screen icon */
  icon: string;
  /** the icon's background */
  tint: string;
  /** opened from the home screen without a window of its own (Maps) */
  launch?(): void;
  el?: HTMLElement;
  /** light content under the status bar: the clock and battery are drawn black */
  light?: boolean;
  shown?(): void;
  hidden?(): void;
  /** called right after the game has drawn a frame, while the app is on screen */
  frame?(canvas: HTMLCanvasElement): void;
  /** Esc or the home bar: true when the app dealt with it itself (closed a photo, say) */
  back?(): boolean;
}

/** A new element with a class and, optionally, markup inside it. */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', html = ''): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (html) el.innerHTML = html;
  return el;
}

export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The real time, as the phone shows it: 24-hour, like an Indian phone set to it. */
export function clock(now = new Date()) {
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
}

/** A spring-ish ease for the Web Animations API, close to the one iOS uses for its zooms. */
export const SPRING = 'cubic-bezier(0.22, 1.12, 0.36, 1)';
export const EASE = 'cubic-bezier(0.25, 0.9, 0.3, 1)';

/** the torch's steps: off, low, medium, high */
export const TORCH_STEPS = [0, 0.35, 0.7, 1];

/**
 * A slider worked by dragging anywhere on `el`: `onValue` gets 0..1 along the axis (bottom to top for 'y'),
 * with `done` set on release.
 */
export function dragValue(el: HTMLElement, axis: 'x' | 'y', onValue: (v: number, done: boolean) => void) {
  const at = (e: PointerEvent) => {
    const r = el.getBoundingClientRect();
    const v = axis === 'y' ? 1 - (e.clientY - r.top) / r.height : (e.clientX - r.left) / r.width;
    return Math.max(0, Math.min(1, v));
  };
  el.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    el.setPointerCapture(e.pointerId);
    onValue(at(e), false);
    const move = (ev: PointerEvent) => onValue(at(ev), false);
    const up = (ev: PointerEvent) => {
      onValue(at(ev), true);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  });
}

/** Where `el` sits inside `screen`, in the screen's own pixels (the phone may be tilted or mid-animation). */
export function rectIn(el: Element, screen: HTMLElement) {
  const s = screen.getBoundingClientRect(), r = el.getBoundingClientRect();
  const k = screen.offsetWidth / s.width;
  return { left: (r.left - s.left) * k, top: (r.top - s.top) * k, width: r.width * k, height: r.height * k };
}

// --- photos ---------------------------------------------------------------------------------------------------

const PHOTOS = 'delhi-drive:photos';
/** localStorage holds about five megabytes for the whole game: a JPEG here is 100 to 200 kB, so keep a roll's worth. */
const MAX_PHOTOS = 20;

export interface Photo {
  id: string;
  /** when it was taken, ms since 1970 */
  t: number;
  /** a data: URL of the JPEG */
  data: string;
  w: number;
  h: number;
}

/** kept in memory: the roll is megabytes of JSON, too much to parse each time a screen asks for it */
let roll: Photo[] | null = null;

export function loadPhotos(): Photo[] {
  if (roll) return roll;
  try {
    const v = localStorage.getItem(PHOTOS);
    roll = v ? (JSON.parse(v) as Photo[]) : [];
  } catch {
    roll = [];
  }
  return roll;
}

/** Saves the roll, newest first. When storage is full the oldest go until it fits; returns how many went, or -1 when
 * nothing could be stored at all (it is then kept until the page is reloaded). */
export function savePhotos(list: Photo[]): number {
  let photos = list.slice(0, MAX_PHOTOS);
  let dropped = list.length - photos.length;
  while (true) {
    try {
      localStorage.setItem(PHOTOS, JSON.stringify(photos));
      roll = photos;
      return dropped;
    } catch {
      if (photos.length <= 1) {
        // storage blocked altogether: the photos last until the page is reloaded
        roll = list.slice(0, MAX_PHOTOS);
        return -1;
      }
      photos = photos.slice(0, -1);
      dropped++;
    }
  }
}

/** Roughly how much of localStorage the photos take, in kB. */
export function photosSize() {
  try {
    return Math.round(((localStorage.getItem(PHOTOS)?.length ?? 0) * 2) / 1024);
  } catch {
    return 0;
  }
}
