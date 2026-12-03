import * as THREE from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { V3 } from '../vehicle/rider.ts';

export type GunName = 'm416' | 'akm';

export interface Gun {
  name: GunName;
  label: string;
  /** seconds between rounds, held down */
  interval: number;
  mag: number;
  reload: number;
  /** damage to the body; the head is always fatal and the legs take half */
  damage: number;
  /** N s a round pushes whoever it hits with */
  push: number;
  /** radians the muzzle climbs with each round, and its scatter */
  climb: number;
  spread: number;
  /**
   * Where it is held, in its own space (the pistol grip at the origin, the barrel along +z, up +y): the middle of
   * the butt that goes into the shoulder, the underside of the handguard where the left hand carries it, and
   * the magazine the left hand goes to on a reload.
   */
  butt: V3;
  support: V3;
  magazine: V3;
}

/** the rifles are drawn a little under life size: the figures' arms are short for their height, and a full-size rifle is more than they can hold */
const SIZE = 0.88;
const sized = (x: number, y: number, z: number): V3 => [x * SIZE, y * SIZE, z * SIZE];

export const GUNS: Record<GunName, Gun> = {
  m416: { name: 'm416', label: 'M416', interval: 60 / 720, mag: 30, reload: 2.6, damage: 34, push: 16, climb: 0.012, spread: 0.006, butt: sized(0, 0.019, -0.306), support: sized(0, 0.035, 0.25), magazine: sized(0, -0.08, 0.12) },
  akm: { name: 'akm', label: 'AKM', interval: 60 / 600, mag: 30, reload: 2.1, damage: 46, push: 22, climb: 0.02, spread: 0.01, butt: sized(0, -0.013, -0.286), support: sized(0, 0.007, 0.27), magazine: sized(0, -0.09, 0.165) },
};

/**
 * How each model sits in the rifle's own space (the pistol grip at the origin, where the right hand holds it, the
 * barrel along +z, up +y): metres to one of its units, its turn about y to bring the barrel round to +z, and where
 * the top of its grip is in its own units. The M416 file was rewritten from the download (the loose magazine,
 * rounds and plate laid beside it taken out, and the magazine in the well made a node of its own, "mag"); the AKM
 * is as it came, less the sling ("Bend") hanging off it.
 */
const MODELS: Record<GunName, { unit: number; turn: number; grip: V3; muzzle: V3 }> = {
  m416: { unit: 0.01, turn: Math.PI / 2, grip: [10.5, 12, 0], muzzle: [0, 0.063, 0.558] },
  akm: { unit: 0.0659, turn: Math.PI, grip: [0, 0.36, 2.2], muzzle: [0, 0.039, 0.594] },
};

/**
 * The rifle, life size, in its own space. It is empty until its model has loaded (a moment after the game starts),
 * knows where its muzzle is, for the flash and the tracer, and has its magazine as a part of its own, to come out in
 * the left hand on a reload.
 */
function build(name: GunName) {
  const g = new THREE.Group(), mag = new THREE.Group();
  const fit = MODELS[name];
  g.add(mag);
  g.userData.mag = mag;
  g.userData.muzzle = new THREE.Vector3(...fit.muzzle).multiplyScalar(SIZE);
  g.scale.setScalar(SIZE);
  g.visible = false;
  void new GLTFLoader().loadAsync(`${import.meta.env.BASE_URL}models/guns/${name}.glb`).then(({ scene }) => {
    scene.getObjectByName('Bend')?.removeFromParent();
    scene.scale.setScalar(fit.unit);
    scene.rotation.y = fit.turn;
    scene.position.set(...fit.grip).multiplyScalar(fit.unit).applyEuler(scene.rotation).negate();
    g.add(scene);
    g.updateWorldMatrix(true, true);
    // moved across with its place kept, so that the magazine group at rest is where it sits in the well
    const inWell = scene.getObjectByName('mag');
    if (inWell) mag.attach(inWell);
    g.traverse((o) => (o.castShadow = true));
  });
  return g;
}

/** The rifles, the flash at the muzzle and the streak of a round, and the crosshair and the count of rounds on the screen. */
export class Armoury {
  readonly group = new THREE.Group();
  private models: Record<GunName, THREE.Group>;
  private flash: THREE.Mesh;
  private light = new THREE.PointLight(0xffc070, 0, 9, 2);
  private flashLeft = 0;
  private tracers: { mesh: THREE.Mesh; life: number }[] = [];
  private nextTracer = 0;
  private held: GunName | null = null;
  private hud: HTMLDivElement;
  private count: HTMLDivElement;
  private v = new THREE.Vector3();

  constructor(scene: THREE.Scene) {
    this.models = { m416: build('m416'), akm: build('akm') };
    const glow = new THREE.MeshBasicMaterial({ color: 0xffd9a0, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false });
    this.flash = new THREE.Mesh(new THREE.ConeGeometry(0.07, 0.28, 6, 1, true).rotateX(Math.PI / 2).translate(0, 0, 0.14), glow);
    this.flash.visible = false;
    const streak = new THREE.MeshBasicMaterial({ color: 0xffe2a8, transparent: true, opacity: 0.7, blending: THREE.AdditiveBlending, depthWrite: false, fog: false });
    for (let i = 0; i < 12; i++) {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.012, 0.012, 1).translate(0, 0, 0.5), streak);
      mesh.visible = false;
      this.tracers.push({ mesh, life: 0 });
      this.group.add(mesh);
    }
    this.light.position.set(0, -1000, 0);
    this.group.add(this.models.m416, this.models.akm, this.flash, this.light);
    scene.add(this.group);

    // the crosshair in the middle of the screen, and the rounds left in the corner
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'position:fixed;left:50%;top:50%;width:22px;height:22px;margin:-11px 0 0 -11px;pointer-events:none;display:none;z-index:5;' +
      'background:linear-gradient(#fff,#fff) center/2px 7px no-repeat,linear-gradient(#fff,#fff) center/7px 2px no-repeat;filter:drop-shadow(0 0 2px #000)';
    this.hud.innerHTML = '<div style="position:absolute;inset:0;border:2px solid rgba(255,255,255,.85);border-radius:50%;clip-path:polygon(0 0,35% 0,35% 100%,65% 100%,65% 0,100% 0,100% 35%,0 35%,0 65%,100% 65%,100% 100%,0 100%)"></div>';
    this.count = document.createElement('div');
    this.count.style.cssText = 'position:fixed;right:28px;bottom:120px;color:#fff;font:600 22px/1.2 system-ui,sans-serif;text-align:right;' +
      'text-shadow:0 1px 4px #000;pointer-events:none;display:none;z-index:5';
    document.body.append(this.hud, this.count);
  }

  /** Drawn for a frame too small to see at `at` (null: put away again), so their shaders are made before anyone needs them. */
  warm(at: THREE.Vector3 | null) {
    for (const model of Object.values(this.models)) {
      model.visible = !!at;
      model.scale.setScalar(at ? 0.001 : SIZE);
      if (at) model.position.copy(at);
    }
    if (!at) this.show(this.held);
  }

  /** Which rifle is in the player's hands (or none), and what the screen says about it. */
  show(name: GunName | null, rounds = 0, reloading = false) {
    this.held = name;
    for (const [n, model] of Object.entries(this.models)) model.visible = n === name;
    this.hud.style.display = this.count.style.display = name ? 'block' : 'none';
    if (name) this.count.innerHTML = `${GUNS[name].label}<br><span style="font-size:30px">${reloading ? '…' : rounds}</span><span style="opacity:.6"> / ${GUNS[name].mag}</span>`;
  }

  /**
   * The rifle with its grip at `at`, turned by `turn`, as whoever holds it has it this frame; `mag` is how far
   * the magazine is out of it, in the rifle's own space (a reload). Returns where its muzzle is.
   */
  hold(at: THREE.Vector3, turn: THREE.Quaternion, mag: THREE.Vector3, out: THREE.Vector3) {
    if (!this.held) return out.copy(at);
    const model = this.models[this.held];
    model.position.copy(at);
    model.quaternion.copy(turn);
    (model.userData.mag as THREE.Group).position.copy(mag).divideScalar(SIZE);
    return out.copy(model.userData.muzzle as THREE.Vector3).applyQuaternion(turn).add(at);
  }

  /** A round fired from `muzzle` along `dir`, landing at `to`. */
  fired(muzzle: THREE.Vector3, dir: THREE.Vector3, to: THREE.Vector3) {
    this.flash.position.copy(muzzle);
    this.flash.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir);
    this.flash.rotateZ(Math.random() * Math.PI);
    this.flash.scale.setScalar(0.8 + Math.random() * 0.5);
    this.flash.visible = true;
    this.light.position.copy(muzzle);
    this.light.intensity = 30;
    this.flashLeft = 0.045;
    // one round in two drawn as a streak: enough to see where it is going
    if (this.nextTracer++ % 2) return;
    const t = this.tracers[this.nextTracer % this.tracers.length];
    const length = muzzle.distanceTo(to);
    t.mesh.position.copy(muzzle);
    t.mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), this.v.copy(to).sub(muzzle).normalize());
    t.mesh.scale.set(1, 1, length);
    t.mesh.visible = true;
    t.life = 0.06;
  }

  update(dt: number) {
    if ((this.flashLeft -= dt) <= 0) {
      this.flash.visible = false;
      this.light.intensity = 0;
    }
    for (const t of this.tracers) if (t.mesh.visible && (t.life -= dt) <= 0) t.mesh.visible = false;
  }
}
