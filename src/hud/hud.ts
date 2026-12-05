import { REGION } from '../world/landmarks.ts';
import { HOME } from '../world/home.ts';
import { CAMERA_LABELS, CAMERA_MODES, type CameraMode } from '../camera/director.ts';
import type { Tile } from '../world/tile.ts';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** Metres of map across the minimap. */
const MINIMAP_SPAN = 320;
/** Pixels per metre in the pre-drawn map. */
const MAP_SCALE = 1.25;
/** A cell's roads and parks run past its edge; its map piece is drawn that much bigger so they are not cut off. */
const MAP_PAD = 300;

interface MapPiece {
  canvas: HTMLCanvasElement;
  minX: number;
  minZ: number;
}

interface Rect {
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
}

/**
 * Paints map tiles (parks, buildings, roads) onto a canvas covering `area` at `scale` pixels a metre.
 * The dark ground goes only under `ground`, so a padded piece never paints over its neighbours.
 */
export function drawTiles(tiles: Tile[], area: Rect, scale: number, ground: Rect = area) {
  const c = document.createElement('canvas');
  c.width = Math.ceil((area.maxX - area.minX) * scale);
  c.height = Math.ceil((area.maxZ - area.minZ) * scale);
  const g = c.getContext('2d')!;
  g.scale(scale, scale);
  g.translate(-area.minX, -area.minZ);
  g.fillStyle = '#2a2d2f';
  g.fillRect(ground.minX, ground.minZ, ground.maxX - ground.minX, ground.maxZ - ground.minZ);
  const fill = (ring: number[], colour: string) => {
    g.beginPath();
    for (let i = 0; i < ring.length; i += 2) g.lineTo(ring[i], ring[i + 1]);
    g.closePath();
    g.fillStyle = colour;
    g.fill();
  };
  for (const t of tiles) for (const a of t.areas) fill(a.outer, a.kind === 'water' ? '#3f6f8f' : a.kind === 'sand' ? '#8a7a5a' : '#35553a');
  for (const t of tiles) for (const b of t.buildings) fill(b.outer, '#43474a');
  g.lineCap = g.lineJoin = 'round';
  // minor roads first, so the main roads read on top; never thinner than a pixel and a half
  for (const major of [false, true]) {
    for (const t of tiles) {
      for (const r of t.roads) {
        if ((r.width >= 8) !== major) continue;
        g.beginPath();
        for (let i = 0; i < r.pts.length; i += 2) g.lineTo(r.pts[i], r.pts[i + 1]);
        g.strokeStyle = major ? '#e6e2d6' : '#8d9093';
        g.lineWidth = Math.max(r.width, 4, 1.5 / scale);
        g.stroke();
      }
    }
  }
  return c;
}

function drawMap(tile: Tile): MapPiece {
  const b = tile.bounds;
  const area = { minX: b.minX - MAP_PAD, minZ: b.minZ - MAP_PAD, maxX: b.maxX + MAP_PAD, maxZ: b.maxZ + MAP_PAD };
  return { canvas: drawTiles([tile], area, MAP_SCALE, b), minX: area.minX, minZ: area.minZ };
}

/** The GPS colour, as in the classic open-world games. */
export const ROUTE_COLOUR = '#b84dff';
/** the colour of the marker on the maps for the car left behind */
export const CAR_COLOUR = '#3fa2ff';

/** The car left behind, as a marker: a little car from above, nose up at `turn` 0, centred on the current origin. */
export function drawCarMarker(g: CanvasRenderingContext2D, turn: number, size = 1) {
  g.save();
  g.rotate(turn);
  g.scale(size, size);
  g.beginPath();
  g.roundRect(-7, -12, 14, 24, 4);
  g.fillStyle = CAR_COLOUR;
  g.strokeStyle = '#fff';
  g.lineWidth = 2.5;
  g.stroke();
  g.fill();
  // the windscreen and the back window, so it reads as a car and shows which way it faces
  g.fillStyle = '#0d2a44';
  g.fillRect(-5, -7, 10, 4);
  g.fillRect(-5, 5, 10, 3);
  g.restore();
}

/** The player's house, as a marker: a gold house centred on the current origin. */
export function drawHomeMarker(g: CanvasRenderingContext2D, size = 1) {
  g.save();
  g.scale(size, size);
  g.beginPath();
  g.moveTo(0, -12);
  g.lineTo(11, -2);
  g.lineTo(8, -2);
  g.lineTo(8, 10);
  g.lineTo(-8, 10);
  g.lineTo(-8, -2);
  g.lineTo(-11, -2);
  g.closePath();
  g.fillStyle = '#e8b54a';
  g.strokeStyle = '#fff';
  g.lineWidth = 2.5;
  g.lineJoin = 'round';
  g.stroke();
  g.fill();
  g.fillStyle = '#5a3d12';
  g.fillRect(-2.5, 3, 5, 7);
  g.restore();
}

export class Hud {
  private speed = $('speed');
  private gear = $('gear');
  private road = $('road');
  private stats = $('stats');
  private carSwitch = $('car-switch');
  private credit = $('credit');
  private toast = $('toast');
  private buttons = new Map<CameraMode, HTMLButtonElement>();
  private maps = new Map<string, MapPiece>();
  private mini: CanvasRenderingContext2D;
  private attribution: string;
  private toastTimer = 0;
  private lastRoad = '';
  private miniDrawn = 0;

  constructor(attribution: string, onCamera: (mode: CameraMode) => void, onSwitchCar: () => void) {
    this.attribution = attribution;
    this.mini = (document.querySelector('#minimap canvas') as HTMLCanvasElement).getContext('2d')!;
    const bar = $('cameras');
    CAMERA_MODES.forEach((mode, i) => {
      const b = document.createElement('button');
      b.innerHTML = `<kbd>${i + 1}</kbd>${CAMERA_LABELS[mode]}`;
      b.addEventListener('click', () => {
        onCamera(mode);
        b.blur(); // keep the arrow keys driving the car, not the button row
      });
      bar.append(b);
      this.buttons.set(mode, b);
    });
    this.carSwitch.addEventListener('click', () => {
      onSwitchCar();
      this.carSwitch.blur();
    });
    setTimeout(() => $('hint').classList.add('faded'), 12000);
    $('resume').addEventListener('click', () => this.toggleMenu(false));
    // menu tabs: one section showing at a time; arrow keys move along the tab list as well
    const tabs = [...document.querySelectorAll<HTMLButtonElement>('#menu [role="tab"]')];
    const select = (tab: HTMLButtonElement) => {
      for (const t of tabs) {
        const on = t === tab;
        t.setAttribute('aria-selected', String(on));
        t.tabIndex = on ? 0 : -1;
        $(t.getAttribute('aria-controls')!).hidden = !on;
      }
    };
    tabs.forEach((t, i) => {
      t.addEventListener('click', () => select(t));
      t.addEventListener('keydown', (e) => {
        const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
        if (!step) return;
        e.stopPropagation(); // not steering the (paused) car
        const next = tabs[(i + step + tabs.length) % tabs.length];
        select(next);
        next.focus();
      });
    });
    select(tabs[0]);
  }

  private menu = $('menu');
  /** Esc: controls, camera, car, clock and frame rate, all off the driving screen. The game pauses while it is open. */
  get menuOpen() {
    return this.menu.classList.contains('open');
  }

  toggleMenu(open = !this.menuOpen) {
    this.menu.classList.toggle('open', open);
    this.menu.setAttribute('aria-hidden', String(!open));
    if (!open) (document.getElementById('view') as HTMLCanvasElement).focus();
  }

  /** The menu's time-of-day slider drives the clock, and follows it. */
  bindTime(get: () => number, set: (hour: number) => void) {
    const slider = $<HTMLInputElement>('time-slider');
    slider.addEventListener('input', () => set(Number(slider.value)));
    const label = $('time-label');
    const show = () => {
      const h = get();
      if (document.activeElement !== slider) slider.value = String(h);
      label.textContent = `${String(Math.floor(h)).padStart(2, '0')}:${String(Math.floor((h % 1) * 60)).padStart(2, '0')}`;
    };
    show();
    setInterval(() => this.menuOpen && show(), 200);
  }

  setCamera(mode: CameraMode) {
    for (const [m, b] of this.buttons) b.classList.toggle('active', m === mode);
    document.body.classList.toggle('cinematic', mode === 'cinematic');
  }

  setCar(name: string, credit: string) {
    this.carSwitch.innerHTML = `<kbd>V</kbd>${name}`;
    this.credit.textContent = `Map data ${this.attribution}. ${credit ? `Car model: ${credit}. ` : ''}Engine sound: "Car Engine Loop" by qubodup (opengameart.org), CC BY 3.0. Other sounds CC0 from freesound.org.`;
  }

  /** Out of the car: no speedometer, and how much the player has left in them instead. */
  setOnFoot(on: boolean) {
    document.body.classList.toggle('on-foot', on);
  }

  private health = $('health').firstElementChild as HTMLElement;
  private healthShown = -1;
  /** 0 to 1 */
  setHealth(share: number) {
    const shown = Math.round(share * 100);
    if (shown === this.healthShown) return;
    this.healthShown = shown;
    this.health.style.transform = `scaleX(${shown / 100})`;
    this.health.classList.toggle('low', shown < 30);
  }

  private hurtShown = 0;
  private hurtFlash = 0;
  private hurtEl = $('hurt');
  /** The player has been hurt (0 to 1): the edges of the screen flash red. */
  flash(amount: number) {
    this.hurtFlash = Math.max(this.hurtFlash, amount);
  }

  /** Every frame on foot: the red at the edges, a flash fading and a glow that stays while badly hurt. */
  setHurt(dt: number, health: number) {
    this.hurtFlash = Math.max(0, this.hurtFlash - dt * 1.6);
    const level = Math.min(1, Math.max(this.hurtFlash, (0.45 - health) * 1.6));
    if (Math.abs(level - this.hurtShown) < 0.01) return;
    this.hurtShown = level;
    this.hurtEl.style.opacity = String(level);
  }

  private carInfo = $('car-info');
  private carShown = -1;
  /** How far the car is, under the minimap; null when the player is in it. */
  setCarDistance(metres: number | null) {
    const shown = metres === null ? -1 : Math.round(metres);
    if (shown === this.carShown) return;
    this.carShown = shown;
    this.carInfo.classList.toggle('show', metres !== null);
    if (metres !== null) this.carInfo.textContent = `Your car · ${metres < 1000 ? `${shown} m` : `${(metres / 1000).toFixed(1)} km`}`;
  }

  private prompt = $('prompt');
  private promptShown = '';
  /** What the player can do where they stand, as "key|what it does", several joined by ';'; '' for nothing. */
  setPrompt(text: string) {
    if (text === this.promptShown) return;
    this.promptShown = text;
    this.prompt.classList.toggle('show', !!text);
    if (text) this.prompt.innerHTML = text.split(';').map((option) => {
      const [key, what] = option.split('|');
      return `<kbd>${key}</kbd>${what}`;
    }).join('<span class="gap"></span>');
  }

  /** The screen goes dark (knocked out), and comes back. */
  fade(on: boolean) {
    $('fade').classList.toggle('on', on);
  }

  private region = $('region');
  setRegion(name: string) {
    const text = name === REGION ? REGION : `${name} · ${REGION}`;
    if (this.region.textContent !== text) this.region.textContent = text;
  }

  setRoad(name: string) {
    if (name === this.lastRoad) return;
    this.lastRoad = name;
    this.road.textContent = name || '\u00a0';
  }

  say(text: string, ms = 2200) {
    this.toast.textContent = text;
    this.toast.classList.add('show');
    clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => this.toast.classList.remove('show'), ms);
  }

  /** The minimap holds a piece for each map cell that is loaded. */
  addCell(key: string, tile: Tile) {
    this.maps.set(key, drawMap(tile));
  }

  removeCell(key: string) {
    this.maps.delete(key);
  }

  setStats(html: string) {
    this.stats.innerHTML = html;
  }

  private waypointInfo = $('waypoint-info');
  /** Distance left to the waypoint, under the minimap; null hides it. */
  setWaypointDistance(metres: number | null) {
    this.waypointInfo.classList.toggle('show', metres !== null);
    if (metres !== null) this.waypointInfo.textContent = `◆ Waypoint · ${metres < 1000 ? `${Math.round(metres / 10) * 10} m` : `${(metres / 1000).toFixed(1)} km`}`;
  }

  /** `car` is where the car was left, when the player is out of it. */
  update(speed: number, x: number, z: number, heading: number, route: number[] | null = null, waypoint: [number, number] | null = null, car: { x: number; z: number; heading: number } | null = null) {
    const kmh = Math.abs(speed) * 3.6;
    this.speed.textContent = String(Math.round(kmh));
    this.gear.textContent = kmh < 1 ? 'N' : speed < 0 ? 'R' : 'D';

    // the minimap turns smoothly enough at 30 frames a second, and redrawing it is not free
    const now = performance.now();
    if (now - this.miniDrawn < 33) return;
    this.miniDrawn = now;
    const g = this.mini;
    const size = g.canvas.width;
    const scale = size / MINIMAP_SPAN;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = '#202224';
    g.fillRect(0, 0, size, size);
    // The car sits a little below centre and always points up; the map turns under it.
    g.translate(size / 2, size * 0.6);
    g.rotate(heading - Math.PI);
    g.scale(scale / MAP_SCALE, scale / MAP_SCALE);
    for (const m of this.maps.values()) {
      // only the pieces near enough to show
      if (Math.abs(m.minX + m.canvas.width / MAP_SCALE / 2 - x) > 1200 || Math.abs(m.minZ + m.canvas.height / MAP_SCALE / 2 - z) > 1200) continue;
      g.drawImage(m.canvas, (m.minX - x) * MAP_SCALE, (m.minZ - z) * MAP_SCALE);
    }
    if (route) {
      g.beginPath();
      for (let i = 0; i < route.length; i += 2) g.lineTo((route[i] - x) * MAP_SCALE, (route[i + 1] - z) * MAP_SCALE);
      g.lineCap = g.lineJoin = 'round';
      g.strokeStyle = ROUTE_COLOUR;
      g.lineWidth = 6 * MAP_SCALE;
      g.stroke();
    }
    // a marker for a place off the minimap sits on its rim, the way to it
    const place = (wx: number, wz: number, inset: number) => {
      const a = heading - Math.PI, dx = (wx - x) * scale, dz = (wz - z) * scale;
      let px = size / 2 + dx * Math.cos(a) - dz * Math.sin(a), pz = size * 0.6 + dx * Math.sin(a) + dz * Math.cos(a);
      const ox = px - size / 2, oz = pz - size / 2, r = Math.hypot(ox, oz), rim = size / 2 - inset;
      if (r > rim) {
        px = size / 2 + (ox / r) * rim;
        pz = size / 2 + (oz / r) * rim;
      }
      g.setTransform(1, 0, 0, 1, px, pz);
    };
    if (HOME) {
      place(HOME.x, HOME.z, 18);
      drawHomeMarker(g, 0.9);
    }
    if (waypoint) {
      place(waypoint[0], waypoint[1], 16);
      g.beginPath();
      g.moveTo(0, -12);
      g.lineTo(10, 0);
      g.lineTo(0, 12);
      g.lineTo(-10, 0);
      g.closePath();
      g.fillStyle = ROUTE_COLOUR;
      g.strokeStyle = '#fff';
      g.lineWidth = 3;
      g.stroke();
      g.fill();
    }
    if (car) {
      place(car.x, car.z, 18); // the car left behind
      drawCarMarker(g, heading - car.heading, 1.1);
    }
    g.setTransform(1, 0, 0, 1, size / 2, size * 0.6);
    g.beginPath();
    g.moveTo(0, -15);
    g.lineTo(10, 11);
    g.lineTo(0, 5);
    g.lineTo(-10, 11);
    g.closePath();
    g.fillStyle = '#ffb347';
    g.strokeStyle = '#111';
    g.lineWidth = 2.5;
    g.stroke();
    g.fill();
  }
}

/**
 * The title screen's two buttons: carry on from the saved place, or start again. Resolves true for "continue".
 * With nothing saved there is only the one way in. Nothing is loaded until one is pressed.
 */
export function chooseStart(hasSave: boolean): Promise<boolean> {
  const screen = $('loading');
  const [go, fresh] = [...screen.querySelectorAll<HTMLButtonElement>('.start button')];
  if (!hasSave) {
    go.hidden = true;
    fresh.textContent = 'Start';
    fresh.classList.add('primary');
  }
  screen.classList.add('choosing');
  (hasSave ? go : fresh).focus();
  return new Promise((resolve) => {
    for (const b of [go, fresh]) b.addEventListener('click', () => {
      screen.classList.remove('choosing');
      resolve(b === go);
    }, { once: true });
  });
}

/** `progress` is 0 to 1; left out, the bar stays where it is. */
export function setLoading(text: string, error = false, progress?: number) {
  const el = $('loading-text');
  el.textContent = text;
  el.classList.toggle('error', error);
  if (progress !== undefined) $('loading-bar').style.transform = `scaleX(${Math.max(0.04, progress)})`;
}

export function hideLoading() {
  $('loading-bar').style.transform = 'none';
  setTimeout(() => $('loading').classList.add('done'), 350);
}
