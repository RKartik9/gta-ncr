import * as THREE from 'three/webgpu';
import { SkyMesh } from 'three/addons/objects/SkyMesh.js';
import { exp, fog, max, positionView, positionWorld, pmremTexture, smoothstep, uniform, vec4 } from 'three/tsl';

// A clear blue day with a light haze at the horizon, a warm dusk, and a blue-black night lit by sodium lamps.
// degrees above the horizon at noon: Delhi's noon sun is 60 to 85 degrees up through the year. Lower, the shadows
// stayed long and the light stayed golden all day, and a morning looked like an evening.
const SUN_PEAK = 72;
const HAZE = new THREE.Color(0xb4c6d8); // the horizon's own blue, so distance reads as air rather than smog
const DUSK = new THREE.Color(0x9a7f6c);
const NIGHT = new THREE.Color(0x141a24);
const SUN_LOW = new THREE.Color(0xff9a5a);
const SUN_HIGH = new THREE.Color(0xfff3e4);
const MOON = new THREE.Color(0x9db4ff);

/** Sun direction for an hour of the day: east at 6, south at noon, west at 18, under the ground at night. */
export function sunAt(hour: number, out = new THREE.Vector3()) {
  const t = (hour - 6) / 12;
  const elevation = SUN_PEAK * Math.sin(t * Math.PI);
  const azimuth = 90 + t * 180;
  return { elevation, dir: out.setFromSphericalCoords(1, THREE.MathUtils.degToRad(90 - elevation), THREE.MathUtils.degToRad(azimuth)) };
}

/**
 * The sky as seen is dimmed against the sky that lights the city: at full strength it is about eight times brighter than
 * a sunlit wall, and the tone curve flattened it to white. The lighting environment keeps the whole of it.
 */
const SKY_SEEN = 0.16;

function makeSky(showSun: boolean, gain = 1) {
  const sky = new SkyMesh();
  sky.scale.setScalar(10000);
  // clean air and strong scattering: a deep blue overhead fading to pale at the horizon, not a white glare
  sky.turbidity.value = 1.8;
  sky.rayleigh.value = 2.8;
  sky.mieCoefficient.value = 0.003;
  sky.mieDirectionalG.value = 0.82;
  sky.cloudCoverage.value = 0.28;
  sky.cloudDensity.value = 0.35;
  sky.cloudElevation.value = 0.55;
  sky.showSunDisc.value = showSun ? 1 : 0;
  if (gain !== 1) {
    const c = sky.material.colorNode as unknown as ReturnType<typeof vec4>;
    sky.material.colorNode = vec4(c.rgb.mul(gain), 1);
  }
  return sky;
}

function makeStars() {
  const n = 2400;
  const pos = new Float32Array(n * 3);
  const v = new THREE.Vector3();
  for (let i = 0; i < n; i++) {
    do v.set(Math.random() * 2 - 1, Math.random(), Math.random() * 2 - 1);
    while (v.lengthSq() > 1 || v.y < 0.04);
    v.normalize().multiplyScalar(5000);
    pos.set([v.x, v.y, v.z], i * 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const m = new THREE.PointsMaterial({ color: 0xdfe8ff, size: 1.6, sizeAttenuation: false, transparent: true, opacity: 0, fog: false, depthWrite: false });
  const stars = new THREE.Points(g, m);
  stars.frustumCulled = false;
  stars.renderOrder = -1;
  return stars;
}

const nightHooks: ((night: number) => void)[] = [];
let currentNight = 0;
/** Anything that glows at night (windows, lamps, signs) registers here; called with 0 by day, 1 at full night. */
export function onNight(fn: (night: number) => void) {
  nightHooks.push(fn);
  fn(currentNight);
}

const smooth = (a: number, b: number, x: number) => THREE.MathUtils.smoothstep(x, a, b);

export class DayNight {
  hour: number;
  /** game hours per real second: one hour a minute */
  speed: number;
  running = true;
  night = 0;
  readonly sun: THREE.DirectionalLight;
  /** where the shadow-casting light (sun or moon) shines from; shadows read it */
  readonly lightDir = new THREE.Vector3();
  private sky: SkyMesh;
  private hemi: THREE.HemisphereLight;
  private fogColour = uniform(HAZE.clone());
  private stars: THREE.Points;
  private envs: THREE.Texture[];
  /** lighting environment as a shader input whose texture is swapped in place; see update() */
  private env: ReturnType<typeof pmremTexture>;
  private scene: THREE.Scene;
  private renderer: THREE.WebGPURenderer;
  private lastNight = -1;

  constructor(scene: THREE.Scene, renderer: THREE.WebGPURenderer, hour: number, speed: number, fogDensity = 0.00115, drawDistance = 400) {
    this.scene = scene;
    this.renderer = renderer;
    this.hour = hour;
    this.speed = speed;
    this.sky = makeSky(true, SKY_SEEN);
    this.stars = makeStars();
    scene.add(this.sky, this.stars);

    // Three lighting environments made once (day, dusk, night) rather than re-rendering the sky every frame.
    const pmrem = new THREE.PMREMGenerator(renderer);
    this.envs = [12, 18.4, 0].map((h) => {
      const envScene = new THREE.Scene();
      const sky = makeSky(false);
      sky.sunPosition.value.copy(sunAt(h).dir);
      envScene.add(sky);
      const floor = new THREE.Mesh(new THREE.PlaneGeometry(20000, 20000), new THREE.MeshBasicMaterial({ color: h === 0 ? 0x0c0d10 : 0x5c574d }));
      floor.rotation.x = -Math.PI / 2;
      floor.position.y = -2;
      envScene.add(floor);
      return pmrem.fromScene(envScene, 0, 1, 20000).texture;
    });
    pmrem.dispose();
    this.env = pmremTexture(this.envs[0]);
    scene.environmentNode = this.env;

    // Aerial haze rather than a flat grey wash: thin near the ground's own distance, thinner still up the side of a
    // tower, so the street keeps its colour to a few hundred metres and skylines stand against the sky. A separate
    // ramp over the last part of the draw distance still hides where the city stops.
    const d = positionView.length();
    const haze = exp(d.mul(fogDensity * 0.6).pow(2).negate()).oneMinus().mul(exp(max(positionWorld.y, 0).div(-70)));
    scene.fogNode = fog(this.fogColour, max(haze, smoothstep(drawDistance * 0.6, drawDistance, d)));
    // the ground half of the sky light is warm dust bounced off the street, the sky half the blue overhead
    this.hemi = new THREE.HemisphereLight(0xc4d0de, 0xc88a62, 0.5);
    this.sun = new THREE.DirectionalLight(0xffe2bd, 4.6);
    scene.add(this.hemi, this.sun, this.sun.target);
    this.update(0);
  }

  /** N: jump between midday and late night. */
  toggle() {
    this.hour = this.night > 0.5 ? 12 : 22;
  }

  /** The sky is a box 10 km across: it travels with the camera, or past 5 km from the map's origin there is no sky. */
  follow(p: THREE.Vector3) {
    this.sky.position.set(p.x, 0, p.z);
    this.stars.position.set(p.x, 0, p.z);
  }

  update(dt: number) {
    if (this.running) this.hour = (this.hour + dt * this.speed) % 24;
    const { elevation, dir } = sunAt(this.hour);
    this.sky.sunPosition.value.copy(dir);

    const day = smooth(-5, 8, elevation);
    this.night = 1 - day;
    const n = this.night;

    // One shadow-casting light: the sun by day, the moon by night, swapped while both are near zero.
    if (elevation > -3) {
      this.lightDir.copy(dir);
      this.sun.intensity = 4.2 * smooth(-3, 10, elevation);
      // orange only in the first and last hour of the sun; white the rest of the day
      this.sun.color.copy(SUN_LOW).lerp(SUN_HIGH, smooth(2, 16, elevation));
    } else {
      sunAt(this.hour + 12, this.lightDir);
      if (this.lightDir.y < 0.45) this.lightDir.setY(0.45).normalize();
      this.sun.intensity = 0.45 * smooth(-3, -12, elevation);
      this.sun.color.copy(MOON);
    }
    this.sun.position.copy(this.sun.target.position).addScaledVector(this.lightDir, 400);

    const dusk = 1 - Math.abs(smooth(-8, 14, elevation) * 2 - 1);
    this.fogColour.value.copy(HAZE).lerp(NIGHT, n).lerp(DUSK, dusk * 0.6);
    // sky fill: by day a shadow is lit by the whole bright sky and the sunlit street, so it is blue-grey, never
    // black; a dim moonlit blue by night
    this.hemi.intensity = 1.5 - 1.35 * n;
    this.hemi.color.setHex(0xc4d0de).lerp(MOON, n);
    // Swapping scene.environment rebuilt every material's shader (half a second frozen at each dusk and dawn);
    // changing the texture behind one environment node is just a new binding.
    const env = this.envs[elevation > 12 ? 0 : elevation > -6 ? 1 : 2];
    if (this.env.value !== env) this.env.value = env;
    this.scene.environmentIntensity = 0.85 - 0.67 * n;
    // ACES already lifts by 1/0.6; night needs more so lamps and windows carry the street
    this.renderer.toneMappingExposure = 0.88 + 0.37 * n;
    (this.stars.material as THREE.PointsMaterial).opacity = smooth(0.6, 1, n);

    if (Math.abs(n - this.lastNight) > 0.002) {
      this.lastNight = currentNight = n;
      for (const fn of nightHooks) fn(n);
    }
  }
}
