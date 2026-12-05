import type { DriveInput } from './vehicle.ts';
import type { FootInput } from '../character/combat.ts';

const DRIVE_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'KeyW', 'KeyA', 'KeyS', 'KeyD', 'Space']);

/**
 * Controller buttons (W3C "standard" layout: Xbox names, PlayStation in brackets) fire the same actions as these keys,
 * so every action is defined once, in main.ts.
 */
const PAD_BUTTONS: Record<number, string> = {
  1: 'KeyR', // B [circle]: back onto the road; on foot, kick
  2: 'KeyH', // X [square]: horn; on foot, take or put back the stick
  3: 'KeyF', // Y [triangle]: out of the car, and back in
  11: 'KeyC', // right stick pressed [R3]: next camera
  4: 'KeyV', // LB [L1]: switch car; on foot, duck and step away
  5: 'KeyL', // RB [R1]: headlights
  8: 'KeyN', // View [Share]: day / night
  9: 'Escape', // Menu [Options]: pause menu
  12: 'KeyT', // d-pad up: pause or run the clock
  13: 'KeyM', // d-pad down: map
  15: 'KeyG', // d-pad right: on foot, greet whoever is close
  14: 'KeyX', // d-pad left: on foot, insult them
  0: 'PadA', // A [cross]: also the handbrake while driving; on the map, set the waypoint
};
/** Controller buttons while the phone is out: the d-pad moves, A presses, B goes back. */
const PAD_PHONE: Record<number, string> = { 12: 'ArrowUp', 13: 'ArrowDown', 14: 'ArrowLeft', 15: 'ArrowRight', 0: 'Enter', 1: 'Escape', 9: 'Escape' };
/** what still reaches the phone from a text box being typed in: the rest is typing */
const PAST_TYPING = new Set(['Escape', 'ArrowUp', 'ArrowDown']);
const HANDBRAKE = 0; // A [cross], held
const RT = 7, LT = 6;
const DEAD = 0.12;

/** Stick value with the dead zone cut out and the rest stretched back to the full -1..1. */
const stick = (v: number) => (Math.abs(v) < DEAD ? 0 : Math.sign(v) * ((Math.abs(v) - DEAD) / (1 - DEAD)));

/** Keyboard and game controller together: whichever is pushed harder wins. */
export class Keyboard {
  private down = new Set<string>();
  private handlers = new Map<string, () => void>();
  private padIndex: number | null = null;
  private padWas: boolean[] = [];
  private pad = { throttle: 0, steer: 0, handbrake: false };
  private rtWas = false;
  /** while set (the phone is out), every key and button goes here instead of to the game */
  private captured: ((code: string) => void) | null = null;
  /** right stick, -1..1, for looking round */
  look = { x: 0, y: 0 };
  /** left stick and triggers as they are, for the map */
  raw = { x: 0, y: 0, rt: 0, lt: 0 };
  /** called with the controller's name when one is plugged in, or null when it goes */
  onPadChange: (name: string | null) => void = () => {};

  constructor() {
    window.addEventListener('keydown', (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (this.captured) {
        if (e.target instanceof HTMLInputElement && e.target.type === 'text' && !PAST_TYPING.has(e.code)) return;
        e.preventDefault();
        // held arrows step on through a list, as a held key does anywhere
        if (!e.repeat || e.code.startsWith('Arrow')) this.captured(e.code);
        return;
      }
      // typing in a menu box (the music link) is not driving; Esc still closes the menu
      if (e.target instanceof HTMLInputElement && e.target.type === 'text' && e.code !== 'Escape') return;
      if (DRIVE_KEYS.has(e.code) || this.handlers.has(e.code)) e.preventDefault();
      if (!e.repeat) this.handlers.get(e.code)?.();
      this.down.add(e.code);
    });
    window.addEventListener('keyup', (e) => this.down.delete(e.code));
    // On foot the mouse is held by the game (see CameraDirector): its buttons are then keys like any other, 'Mouse0' and 'Mouse2'.
    window.addEventListener('mousedown', (e) => {
      if (!document.pointerLockElement) return;
      e.preventDefault(); // a middle click is a kick, not the browser's autoscroll
      this.down.add(`Mouse${e.button}`);
      this.handlers.get(`Mouse${e.button}`)?.();
    });
    window.addEventListener('mouseup', (e) => this.down.delete(`Mouse${e.button}`));
    window.addEventListener('contextmenu', (e) => document.pointerLockElement && e.preventDefault());
    // A key released while the tab is in the background would otherwise stay "held".
    window.addEventListener('blur', () => this.down.clear());
    window.addEventListener('gamepadconnected', (e) => this.adopt(e.gamepad));
    window.addEventListener('gamepaddisconnected', (e) => {
      if (e.gamepad.index !== this.padIndex) return;
      this.padIndex = null;
      this.padWas = [];
      this.pad = { throttle: 0, steer: 0, handbrake: false };
      this.look = { x: 0, y: 0 };
      this.raw = { x: 0, y: 0, rt: 0, lt: 0 };
      this.onPadChange(null);
    });
  }

  on(code: string, handler: () => void) {
    this.handlers.set(code, handler);
  }

  /** Hands every key to `fn` (null gives them back to the game). Whatever was held lets go, so the car does not drive on. */
  capture(fn: ((code: string) => void) | null) {
    this.captured = fn;
    this.down.clear();
  }

  /** Key held right now, or the controller button mapped to it. */
  held(code: string) {
    if (this.down.has(code)) return true;
    for (const i in PAD_BUTTONS) if (PAD_BUTTONS[i] === code && this.padWas[i]) return true;
    return false;
  }

  private adopt(gp: Gamepad) {
    if (this.padIndex !== null) return;
    this.padIndex = gp.index;
    this.padWas = gp.buttons.map((b) => b.pressed);
    const name = gp.id.replace(/\s*\(.*\)\s*/g, ' ').trim() || 'Controller';
    this.onPadChange(gp.mapping === 'standard' ? name : `${name} (unrecognised layout: some buttons may be off)`);
  }

  /** What the browser reports for the controller, for the pause menu: enough to see why one does not respond. */
  padReport() {
    const gp = this.padIndex === null ? null : navigator.getGamepads()[this.padIndex];
    if (!gp) {
      // Say why, as far as the page can tell: these are the usual reasons a paired controller never shows up.
      if (!window.isSecureContext) return `Blocked: browsers only allow controllers on https:// or localhost pages.\nThis page is ${location.origin}. Open http://localhost:${location.port || 80}/ instead.`;
      if (typeof navigator.getGamepads !== 'function') return 'This browser has no controller support (Gamepad API missing).';
      let slots: (Gamepad | null)[] = [];
      try {
        slots = [...navigator.getGamepads()];
      } catch (err) {
        return `The browser refused controller access: ${err instanceof Error ? err.message : String(err)}`;
      }
      return `None seen yet. Click the game, then press A / ✕ on the controller.\nBrowser reports ${slots.length} slots, all empty.\nIf it stays empty, the browser cannot see this controller (see notes).`;
    }
    const pressed = gp.buttons.flatMap((b, i) => (b.pressed || b.value > 0.05 ? [`${i}:${b.value.toFixed(2)}`] : []));
    return `${gp.id}\nlayout ${gp.mapping || 'non-standard'} · ${gp.buttons.length} buttons · ${gp.axes.length} axes\naxes ${gp.axes.map((a) => a.toFixed(2)).join(' ')}\npressed ${pressed.join(' ') || '-'}\nthrottle ${this.pad.throttle.toFixed(2)} · steer ${this.pad.steer.toFixed(2)}`;
  }

  /** Once a frame: read the controller and fire the actions of buttons that were just pressed. */
  poll() {
    // The browser announces a controller once, on its first button press; one pressed during loading
    // was announced before this listened. Looking for it every frame catches that, and reconnects too.
    if (this.padIndex === null) {
      const found = [...(navigator.getGamepads?.() ?? [])].find((g): g is Gamepad => !!g && g.connected);
      if (!found) return;
      this.adopt(found);
    }
    // the browser hands out a fresh snapshot each call; holding on to an old one reads stale values
    const gp = navigator.getGamepads()[this.padIndex!];
    if (!gp) {
      this.padIndex = null;
      return;
    }
    const b = (i: number) => gp.buttons[i];
    if (this.captured) {
      gp.buttons.forEach((btn, i) => {
        if (btn.pressed && !this.padWas[i] && PAD_PHONE[i]) this.captured?.(PAD_PHONE[i]);
        this.padWas[i] = btn.pressed;
      });
      this.pad = { throttle: 0, steer: 0, handbrake: false };
      this.raw = { x: 0, y: 0, rt: 0, lt: 0 };
      this.look = { x: 0, y: 0 };
      return;
    }
    gp.buttons.forEach((btn, i) => {
      if (btn.pressed && !this.padWas[i] && PAD_BUTTONS[i]) this.handlers.get(PAD_BUTTONS[i])?.();
      this.padWas[i] = btn.pressed;
    });
    // triggers are analogue on most pads; some report only pressed
    const trigger = (i: number) => (b(i) ? Math.max(b(i).value, b(i).pressed ? 1 : 0) : 0);
    const dpad = (i: number) => (b(i)?.pressed ? 1 : 0);
    this.pad.throttle = trigger(RT) - trigger(LT);
    this.pad.steer = -stick(gp.axes[0] ?? 0) || dpad(14) - dpad(15);
    this.pad.handbrake = !!b(HANDBRAKE)?.pressed;
    // the right trigger pulled is also a blow struck, on foot
    const rt = trigger(RT) > 0.5;
    if (rt && !this.rtWas) this.handlers.get('Mouse0')?.();
    this.rtWas = rt;
    this.raw = { x: stick(gp.axes[0] ?? 0), y: stick(gp.axes[1] ?? 0), rt: trigger(RT), lt: trigger(LT) };
    // only on the standard layout: elsewhere axes 2 and 3 are often the triggers, and the view swung with the throttle
    const std = gp.mapping === 'standard';
    this.look.x = std ? stick(gp.axes[2] ?? 0) : 0;
    this.look.y = std ? stick(gp.axes[3] ?? 0) : 0;
  }

  /** A short shake, where the controller can. */
  rumble(strength: number, ms: number) {
    if (this.padIndex === null) return;
    const gp = navigator.getGamepads()[this.padIndex];
    void gp?.vibrationActuator?.playEffect('dual-rumble', { duration: ms, strongMagnitude: Math.min(1, strength), weakMagnitude: Math.min(1, strength * 0.6) }).catch(() => {});
  }

  /** On foot: which way the player pushes (the left stick, or W A S D), whether they run, and whether their guard is up. */
  foot(): FootInput {
    const d = this.down;
    const held = (a: string, b: string) => (d.has(a) || d.has(b) ? 1 : 0);
    const stronger = (a: number, b: number) => (Math.abs(a) >= Math.abs(b) ? a : b);
    return {
      x: stronger(held('ArrowRight', 'KeyD') - held('ArrowLeft', 'KeyA'), this.raw.x),
      y: stronger(held('ArrowUp', 'KeyW') - held('ArrowDown', 'KeyS'), -this.raw.y),
      sprint: !!held('ShiftLeft', 'ShiftRight') || this.pad.handbrake,
      block: !!held('KeyK', 'Mouse2') || this.raw.lt > 0.3,
    };
  }

  drive(): DriveInput {
    const d = this.down;
    const held = (a: string, b: string) => (d.has(a) || d.has(b) ? 1 : 0);
    const keys = { throttle: held('ArrowUp', 'KeyW') - held('ArrowDown', 'KeyS'), steer: held('ArrowLeft', 'KeyA') - held('ArrowRight', 'KeyD') };
    const stronger = (a: number, b: number) => (Math.abs(a) >= Math.abs(b) ? a : b);
    // accelerate and brake held together: a power slide, on the throttle
    const keyDrift = !!held('ArrowUp', 'KeyW') && !!held('ArrowDown', 'KeyS');
    const padDrift = this.raw.rt > 0.3 && this.raw.lt > 0.3;
    return {
      drift: keyDrift || padDrift,
      throttle: keyDrift ? 1 : padDrift ? this.raw.rt : stronger(keys.throttle, this.pad.throttle),
      steer: stronger(keys.steer, this.pad.steer),
      handbrake: d.has('Space') || this.pad.handbrake,
    };
  }
}
