import * as THREE from 'three/webgpu';
import RAPIER from '@dimforge/rapier3d-compat';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { uniform } from 'three/tsl';
import { CITY } from '../config.ts';
import { onNight } from '../render/sky.ts';
import { barkTexture, leafCardTexture, leafTexture } from '../render/textures.ts';
import { mulberry32 } from '../util.ts';
import { poolTexture } from './props.ts';

/**
 * The player's house: a walled plot on Tees January Lane, in the bungalow zone of Lutyens' Delhi, that
 * OpenStreetMap leaves empty (no buildings, roads or trees on it). Its own frame has x running along the lane
 * and +z pointing at it; `turn` swings that frame round to the lane's bearing.
 */
export const HOME = CITY === 'delhi' ? { x: -195.2, z: 3042, turn: -0.077 } : null;

/** The plot's own (x, z) as a place on the map. */
function toWorld(x: number, z: number): [number, number] {
  const cos = Math.cos(HOME!.turn), sin = Math.sin(HOME!.turn);
  return [HOME!.x + x * cos + z * sin, HOME!.z - x * sin + z * cos];
}

const BAY = 3.3, FIRST = -28.6;
/** Where the car kept in bay `k` (0 to 5) of the carport stands: backed in against the wall, nose out to the drive. */
export function homeBay(k: number, length: number) {
  const [x, z] = toWorld(-39.4 + length / 2, FIRST + (k + 0.5) * BAY);
  return { x, z, heading: HOME!.turn + Math.PI / 2 };
}

type Mat =
  | 'plaster' | 'cedar' | 'walnut' | 'stone' | 'marble' | 'pavers' | 'deck' | 'lawn' | 'poolTile' | 'water' | 'glass'
  | 'frame' | 'interior' | 'fabric' | 'dark' | 'lamp' | 'flame' | 'line' | 'hedge' | 'leaf' | 'bark' | 'frond'
  | 'bulb' | 'screen' | 'brass' | 'sofa' | 'accent';

/** Materials whose geometry keeps its own UVs: leaf cards are a picture, not a surface to tile. */
const OWN_UV = new Set<Mat>(['frond']);

/**
 * Metre-scale UVs for any shape, projected from whichever axis each face looks along, so a tiled texture keeps
 * the same size on every wall, floor and slab, however big the box.
 */
function boxUV(g: THREE.BufferGeometry) {
  const p = g.attributes.position, n = g.attributes.normal, uv = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i++) {
    const ax = Math.abs(n.getX(i)), ay = Math.abs(n.getY(i)), az = Math.abs(n.getZ(i));
    const [u, v] = ay >= ax && ay >= az ? [p.getX(i), p.getZ(i)] : ax >= az ? [p.getZ(i), p.getY(i)] : [p.getX(i), p.getY(i)];
    uv[i * 2] = u;
    uv[i * 2 + 1] = v;
  }
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return g;
}

const night = uniform(0);
onNight((n) => (night.value = n));

function materials(): Record<Mat, THREE.Material> {
  const loader = new THREE.TextureLoader();
  const base = `${import.meta.env.BASE_URL}models/home/`;
  const maps = new Map<string, THREE.Texture>();
  // CC0 scans from Poly Haven; `tile` is how many metres one copy of the picture covers
  const load = (file: string, tile: number, srgb: boolean) => {
    const key = `${file}@${tile}`;
    let t = maps.get(key);
    if (!t) {
      t = loader.load(base + file);
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.repeat.set(1 / tile, 1 / tile);
      t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      t.anisotropy = 8;
      maps.set(key, t);
    }
    return t;
  };
  const scan = (name: string, tile: number, extra: THREE.MeshStandardNodeMaterialParameters = {}) =>
    new THREE.MeshStandardNodeMaterial({ map: load(`${name}_diff.jpg`, tile, true), normalMap: load(`${name}_nor.jpg`, tile, false), roughness: 0.85, ...extra });
  /** Lit from within after dark: `strength` of warm light at full night, a little even by day. */
  const glowing = (params: THREE.MeshStandardNodeMaterialParameters, glow: number, strength: number, day = 0) => {
    const m = new THREE.MeshStandardNodeMaterial(params);
    // as uniforms, not written into the shader, so every glowing material shares one shader (and one pipeline)
    m.emissiveNode = uniform(new THREE.Color(glow)).mul(night.mul(uniform(strength)).add(uniform(day)));
    return m;
  };
  const leaf = leafTexture();
  return {
    plaster: scan('white_plaster_02', 3, { color: 0xf3efe7, roughness: 0.92 }),
    cedar: scan('japanese_cedar_planks', 2.4, { color: 0xc8d0d6, roughness: 0.65 }),
    walnut: scan('japanese_cedar_planks', 1.6, { color: 0x8a7e78, roughness: 0.45 }),
    stone: scan('stone_tile_wall', 2.4, { color: 0xe4dacb, roughness: 0.8 }),
    marble: scan('marble_01', 2.2, { roughness: 0.22 }),
    pavers: scan('granite_tile', 2.4, { roughness: 0.55 }), // dark flamed granite for the drive
    deck: scan('japanese_cedar_planks', 1.8, { color: 0xd2d8dc, roughness: 0.75 }),
    lawn: scan('leafy_grass', 3, { color: 0xb8d090, roughness: 1 }),
    poolTile: scan('blue_floor_tiles_01', 1.2, { roughness: 0.25 }),
    // pool lights under the water: it glows turquoise after dark
    water: glowing({ color: 0x2aa6c8, roughness: 0.03, metalness: 0.1, transparent: true, opacity: 0.72, depthWrite: false }, 0x2fd0f0, 0.35),
    // dark, reflective and mostly see-through: the sky by day, the lit rooms by night
    glass: new THREE.MeshStandardNodeMaterial({ color: 0x3a4b55, roughness: 0.03, metalness: 0.6, transparent: true, opacity: 0.3, depthWrite: false }),
    frame: new THREE.MeshStandardNodeMaterial({ color: 0x1d1e20, roughness: 0.35, metalness: 0.7 }),
    // the rooms' walls catch the lamps at night, which is what makes the glass glow from the lane
    interior: glowing({ color: 0xeae2d4, roughness: 0.9 }, 0xffc88a, 0.6, 0.05),
    fabric: new THREE.MeshStandardNodeMaterial({ color: 0xcfc6b8, roughness: 0.95 }),
    dark: new THREE.MeshStandardNodeMaterial({ color: 0x2b2623, roughness: 0.55, metalness: 0.2 }),
    lamp: glowing({ color: 0xfff3dc, roughness: 0.4 }, 0xffd9a0, 6, 0.15),
    flame: glowing({ color: 0xff8a3a }, 0xff6a10, 8, 2),
    // bare bulbs and globes: lit by day too, since the rooms are always on when someone is home
    bulb: glowing({ color: 0xfff6e6, roughness: 0.3 }, 0xffd9a0, 2.2, 1),
    screen: new THREE.MeshStandardNodeMaterial({ color: 0x06080b, roughness: 0.08, metalness: 0.4 }),
    brass: new THREE.MeshStandardNodeMaterial({ color: 0xc9a25a, roughness: 0.3, metalness: 1 }),
    sofa: new THREE.MeshStandardNodeMaterial({ color: 0x9a948a, roughness: 1 }),
    accent: new THREE.MeshStandardNodeMaterial({ color: 0xb4683a, roughness: 0.9 }),
    line: new THREE.MeshStandardNodeMaterial({ color: 0xf2f2ee, roughness: 0.8 }),
    hedge: new THREE.MeshStandardNodeMaterial({ map: leaf, color: 0x55803a, roughness: 0.95 }),
    leaf: new THREE.MeshStandardNodeMaterial({ map: leaf, color: 0x7fa54e, roughness: 0.9 }),
    bark: new THREE.MeshStandardNodeMaterial({ map: barkTexture(), color: 0xd8cab6, roughness: 0.95 }),
    frond: new THREE.MeshStandardNodeMaterial({ map: leafCardTexture(), color: 0x7aa346, alphaTest: 0.4, side: THREE.DoubleSide, roughness: 0.8 }),
  };
}

/** A brass name plate on the gate pier. */
function plaque() {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 192;
  const g = c.getContext('2d')!;
  g.fillStyle = '#16171a';
  g.fillRect(0, 0, 512, 192);
  g.strokeStyle = '#c9a45c';
  g.lineWidth = 6;
  g.strokeRect(14, 14, 484, 164);
  g.fillStyle = '#d8b46a';
  g.textAlign = 'center';
  g.font = '600 92px Georgia, "Times New Roman", serif';
  g.fillText('HOME', 256, 120);
  g.font = '24px Georgia, serif';
  g.fillText('TEES JANUARY LANE', 256, 160);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return new THREE.Mesh(new THREE.PlaneGeometry(0.9, 0.34), new THREE.MeshStandardNodeMaterial({ map: t, roughness: 0.4, metalness: 0.3 }));
}

/**
 * A contemporary villa on a 80 x 62 m plot: two full floors and a glass pavilion on the roof terrace, cantilevered
 * slabs, cedar and stone over white plaster, a raised infinity pool before the lawn, and a covered carport for six
 * cars by the gate. Built once and kept, like the landmarks; one mesh per material, so about twenty draws.
 */
export function buildHome(scene: THREE.Scene, world: RAPIER.World, drawDistance: number) {
  if (!HOME) return null;
  const parts = new Map<Mat, THREE.BufferGeometry[]>();
  const add = (m: Mat, g: THREE.BufferGeometry) => {
    let list = parts.get(m);
    if (!list) parts.set(m, (list = []));
    list.push(g);
  };
  /** A box spanning x0..x1, y0..y1, z0..z1 in the plot's frame. */
  const block = (m: Mat, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) =>
    add(m, new THREE.BoxGeometry(x1 - x0, y1 - y0, z1 - z0).translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2));

  /** Floor-to-ceiling glass along x or along z (a0 < a1), mullioned in dark aluminium about every `bay` metres. */
  const glazing = (alongX: boolean, a0: number, a1: number, at: number, y0: number, y1: number, bay = 1.8) => {
    const put = (m: Mat, b0: number, b1: number, c0: number, c1: number, d: number) =>
      alongX ? block(m, b0, b1, c0, c1, at - d, at + d) : block(m, at - d, at + d, c0, c1, b0, b1);
    put('glass', a0, a1, y0, y1, 0.015);
    put('frame', a0, a1, y0, y0 + 0.06, 0.06);
    put('frame', a0, a1, y1 - 0.06, y1, 0.06);
    const n = Math.max(1, Math.round((a1 - a0) / bay));
    for (let i = 0; i <= n; i++) {
      const a = a0 + ((a1 - a0) * i) / n;
      put('frame', a - 0.03, a + 0.03, y0, y1, 0.06);
    }
  };
  /** Recessed downlights on a grid in a ceiling at height y. */
  const downlights = (x0: number, x1: number, z0: number, z1: number, y: number, step = 2.4) => {
    for (let x = x0 + step / 2; x < x1; x += step)
      for (let z = z0 + step / 2; z < z1; z += step) block('lamp', x - 0.09, x + 0.09, y - 0.015, y, z - 0.09, z + 0.09);
  };
  /** Solid to the car and to people on foot: a box in the plot's frame, `h` tall. */
  const solid = (x0: number, x1: number, h: number, z0: number, z1: number) => {
    const [wx, wz] = toWorld((x0 + x1) / 2, (z0 + z1) / 2);
    return world.createCollider(
      RAPIER.ColliderDesc.cuboid((x1 - x0) / 2, h / 2, (z1 - z0) / 2)
        .setTranslation(wx, h / 2, wz)
        .setRotation({ x: 0, y: Math.sin(HOME.turn / 2), z: 0, w: Math.cos(HOME.turn / 2) }),
    );
  };

  // ---- Grounds. Each surface its own patch, none overlapping, just proud of the city's ground.
  block('pavers', -40, -20, 0, 0.04, -31, 31); // the drive, the carport and the turning court
  block('pavers', -20, 40, 0, 0.04, -31, -26);
  block('marble', -20, 40, 0, 0.05, -8, -1); // the terrace across the garden front
  block('marble', 26, 40, 0, 0.05, -26, -8); // and round the east side
  block('deck', -20, 2, 0, 0.05, -1, 8); // sun decks either end of the pool
  block('deck', 30, 40, 0, 0.05, -1, 8);
  block('lawn', 2, 30, 0, 0.05, 6.5, 8);
  block('lawn', -20, 40, 0, 0.05, 8, 28.6);
  block('stone', -20, -19.6, 0, 0.18, 8, 28.6); // kerb between the drive and the lawn

  // ---- Boundary: a 2.6 m stone wall to the lane, plaster on the other three sides, the gate at the west end.
  const WALL = 2.6;
  for (const [x0, x1] of [[-40, -37.5], [-29.5, 40]]) {
    block('stone', x0, x1, 0, WALL, 30.6, 31);
    block('marble', x0, x1, WALL, WALL + 0.08, 30.5, 31.1); // coping
    block('lamp', x0, x1, WALL - 0.12, WALL - 0.08, 31, 31.02); // a line of light under it
    solid(x0, x1, WALL, 30.6, 31);
  }
  // cedar panels let into the long run of the street wall
  for (let x = -26; x < 38; x += 8) block('cedar', x, x + 6.4, 0.6, 2.2, 31, 31.04);
  block('plaster', -40, -39.7, 0, WALL, -31, 30.6);
  block('plaster', 39.7, 40, 0, WALL, -31, 30.6);
  block('plaster', -39.7, 39.7, 0, WALL, -31, -30.7);
  solid(-40, -39.7, WALL, -31, 30.6);
  solid(39.7, 40, WALL, -31, 30.6);
  solid(-39.7, 39.7, WALL, -31, -30.7);
  // gate piers with lanterns, and the sliding gate run back open behind the wall
  for (const x of [-38.5, -29.5]) {
    block('stone', x, x + 1, 0, 3, 30.3, 31.3);
    block('marble', x - 0.08, x + 1.08, 3, 3.1, 30.22, 31.38);
    block('lamp', x + 0.3, x + 0.7, 3.1, 3.4, 30.6, 31);
    block('frame', x + 0.25, x + 0.75, 3.4, 3.46, 30.55, 31.05);
    solid(x, x + 1, 3, 30.3, 31.3);
  }
  for (let y = 0.15; y < 2.4; y += 0.2) block('frame', -28.5, -20.5, y, y + 0.1, 30.2, 30.3);
  for (const x of [-28.5, -20.6]) block('frame', x, x + 0.1, 0.05, 2.45, 30.18, 30.32);
  const plate = plaque();
  plate.position.set(-29, 1.9, 31.31);

  // ---- The carport: six bays nose-in to the west wall under a floating slab with a cedar soffit.
  block('plaster', -40, -32.4, 3, 3.35, -29, -8.4);
  block('cedar', -39.7, -32.6, 2.97, 3, -28.8, -8.6);
  for (let k = 0; k <= 6; k++) block('line', -39.5, -34, 0.04, 0.05, FIRST + k * BAY - 0.05, FIRST + k * BAY + 0.05);
  for (let k = 0; k < 6; k++) {
    const z = FIRST + (k + 0.5) * BAY;
    block('dark', -39.2, -38.95, 0.04, 0.16, z - 0.9, z + 0.9); // wheel stop
    // a charger on the wall for every bay, its ring lit
    block('frame', -39.7, -39.5, 1.0, 1.6, z - 0.2, z + 0.2);
    block('lamp', -39.5, -39.48, 1.42, 1.48, z - 0.12, z + 0.12);
    // a light in the soffit over each car
    block('lamp', -37.2, -35.2, 2.94, 2.97, z - 0.05, z + 0.05);
  }
  block('cedar', -39.7, -39.66, 0.3, 2.9, -28.8, -8.6); // the back of the carport, clad
  for (const z of [-28.6, -22, -15.4, -8.8]) {
    block('frame', -32.9, -32.7, 0.04, 3, z - 0.1, z + 0.1);
    solid(-32.9, -32.7, 3, z - 0.1, z + 0.1);
  }

  // ---- The house. Ground floor 0.15 to 4.3 m, first floor 4.75 to 8, roof terrace at 8.4 and a pavilion on it.
  // the floor is barely proud of the ground: whoever walks in stands on the city's ground underneath
  const GF = 0.06, FF = 4.75, ROOF = 8.4;
  block('marble', -20, 26, 0, GF, -26, -8); // the plinth, and the ground-floor floor
  // walls of the ground floor: the formal wing in stone to the south and west, glass everywhere the garden is
  block('stone', -20, -12, GF, 4.3, -8.3, -8); // stone to the garden in front of the entrance hall
  block('stone', -20, -19.7, GF, 4.3, -26, -19.2); // west face, either side of the door
  block('stone', -20, -19.7, GF, 4.3, -14, -8);
  block('stone', -20, -19.7, GF, 4.3, -17, -16.8);
  block('stone', -20, -19.7, 3.6, 4.3, -19.2, -14); // over the door
  block('plaster', -19.7, 26, GF, 4.3, -26, -25.7); // north wall, mostly blank, behind the kitchen
  for (const x of [-16, -4, 6]) block('glass', x, x + 0.4, 0.6, 3.9, -26.02, -25.98); // slot windows to the service yard
  glazing(true, -12, 26, -8.1, GF, 4.3, 1.9); // the garden front
  glazing(false, -25.7, -8.1, 25.9, GF, 4.3, 1.9); // the east end
  // the front door (built below, it swings) and a glass light beside it
  glazing(false, -16.8, -14, -19.85, GF, 3.6, 3);
  block('marble', -23, -20, 0, 0.05, -20.5, -13.5); // the landing outside it

  // first-floor slab: a thick white band that runs out 3 to 4 m past the walls below on three sides
  block('plaster', -23, 30, 4.3, FF, -28, -4.5);
  block('lamp', -22.6, 29.6, 4.28, 4.3, -5.0, -4.9); // a cove of light along its underside
  downlights(-23, -20, -28, -4.5, 4.3, 2.6); // the porte-cochère
  downlights(-20, 26, -8, -4.5, 4.3, 2.6); // the terrace
  downlights(26, 30, -28, -4.5, 4.3, 2.6);
  // first floor: cedar box to the west, glass behind a balcony to the south and east, plaster to the north
  block('plaster', -23, 30, FF, 8, -28, -27.7);
  block('cedar', -23, -22.7, FF, 8, -27.7, -6.5);
  block('glass', -22.98, -22.94, 5.4, 7.6, -20, -19.4); // a slit in the cedar
  // the south front in three bays: glass, a white wall that splits the balcony, glass to the master suite
  glazing(true, -22.7, 10, -6.5, FF, 8, 2.1);
  block('plaster', 10, 15, FF, 8, -7, -4.6);
  glazing(true, 15, 29.7, -6.5, FF, 8, 2.1);
  block('plaster', 29.7, 30, FF, 8, -6.5, -4.5);
  glazing(false, -27.7, -6.5, 29.7, FF, 8, 2.1);
  // the balcony: a glass balustrade at the slab's edge, a handrail on it; cedar fins screen the west rooms
  for (const [x0, x1] of [[-8, 10], [15, 29.7]]) {
    glazing(true, x0, x1, -4.4, FF, FF + 1.1, 2.4);
    block('frame', x0, x1, FF + 1.1, FF + 1.15, -4.45, -4.35);
  }
  glazing(false, -27.6, -4.6, 30.2, FF, FF + 1.1, 2.4);
  for (let x = -22.6; x < -8.2; x += 0.45) block('cedar', x, x + 0.08, FF, 8, -4.85, -4.5);
  block('cedar', -22.7, -8, 7.9, 8, -4.85, -4.5);

  // roof: a thin overhanging slab, a deck on it, glass round its edge and the pavilion in the middle
  block('plaster', -23.6, 30.6, 8, ROOF, -28.6, -4);
  block('deck', -6, 26, ROOF, ROOF + 0.06, -27.4, -5.2);
  glazing(true, -23.3, 30.3, -4.3, ROOF, ROOF + 1.1, 2.6);
  glazing(true, -23.3, 30.3, -28.3, ROOF, ROOF + 1.1, 2.6);
  glazing(false, -28.3, -4.3, -23.3, ROOF, ROOF + 1.1, 2.6);
  glazing(false, -28.3, -4.3, 30.3, ROOF, ROOF + 1.1, 2.6);
  const PAV = ROOF + 3.1;
  glazing(true, 2, 18, -13, ROOF, PAV, 2);
  glazing(true, 2, 18, -25, ROOF, PAV, 2);
  glazing(false, -25, -13, 2, ROOF, PAV, 2);
  block('stone', 17.7, 18, ROOF, PAV, -25, -13); // the lift and stair core behind it
  block('plaster', 0, 20.5, PAV, PAV + 0.32, -26.5, -11); // its roof floats out past the glass
  block('lamp', 0.4, 20.1, PAV - 0.02, PAV, -11.5, -11.4);
  downlights(2, 18, -25, -13, PAV, 2.4);
  // planters of clipped green along the roof edge
  for (const [x0, x1] of [[-22.8, -8], [-4, 0], [21, 29.8]]) {
    block('stone', x0, x1, ROOF, ROOF + 0.55, -5.6, -4.7);
    block('hedge', x0 + 0.05, x1 - 0.05, ROOF + 0.55, ROOF + 0.95, -5.55, -4.75);
  }
  // a hot tub on the roof's east end
  block('stone', 22, 26, ROOF, ROOF + 0.7, -12, -8);
  block('water', 22.2, 25.8, ROOF + 0.4, ROOF + 0.62, -11.8, -8.2);

  // ---- Inside, seen through the glass: the rooms' walls, furniture and lights.
  block('interior', -12.2, -12, GF, 4.3, -25.7, -14); // the hall's inner wall
  block('walnut', -10, 8, GF, 4.3, -25.6, -25.4); // a panelled wall to the living room, the fire let into it
  block('dark', -3.5, 1.5, 0.6, 1.3, -25.45, -25.3);
  block('flame', -3.2, 1.2, 0.68, 0.9, -25.42, -25.35);
  // the living room faces the fire, a big screen over it and walnut consoles either side
  block('fabric', -9, 3.5, GF, GF + 0.03, -24.4, -16.8); // rug
  block('dark', -2.35, 0.35, 1.62, 3.14, -25.4, -25.34); // the television, a 120-inch panel on the wall
  block('screen', -2.3, 0.3, 1.66, 3.1, -25.34, -25.33);
  for (const x of [-3.5, 1.1]) block('dark', x, x + 0.4, GF, 1.25, -25.4, -25); // speakers
  for (const [x0, x1] of [[-9.5, -4], [2, 7.5]]) {
    block('walnut', x0, x1, 0.3, 0.75, -25.4, -24.9);
    block('brass', x0, x1, 0.3, 0.32, -24.9, -24.88);
  }
  block('brass', -7.5, -7.45, 0.75, 1.15, -25.2, -25.15); // a pair of lamps on the west console
  add('lamp', new THREE.CylinderGeometry(0.16, 0.22, 0.32, 20).translate(-7.47, 1.3, -25.17));
  add('accent', new THREE.CylinderGeometry(0.12, 0.16, 0.5, 16).translate(5, 1, -25.15)); // a vase on the east one
  // a deep sofa, L-shaped, its back to the garden: base, seat and back cushions, arms and a few pillows
  const sofa = (x0: number, x1: number, z0: number, z1: number, back: 'n' | 's' | 'w') => {
    block('sofa', x0, x1, GF, 0.4, z0, z1);
    const along = back === 'w' ? [z0, z1] : [x0, x1], n = Math.max(1, Math.round((along[1] - along[0]) / 1.1));
    for (let i = 0; i < n; i++) {
      const a = along[0] + ((along[1] - along[0]) * i) / n + 0.02, b = along[0] + ((along[1] - along[0]) * (i + 1)) / n - 0.02;
      if (back === 'w') {
        block('sofa', x0 + 0.3, x1 - 0.02, 0.4, 0.55, a, b);
        block('sofa', x0, x0 + 0.28, 0.4, 0.98, a, b);
      } else {
        block('sofa', a, b, 0.4, 0.55, z0 + 0.02, z1 - 0.3);
        block('sofa', a, b, 0.4, 0.98, z1 - 0.28, z1);
      }
    }
  };
  sofa(-7.4, 1.4, -18.7, -17.6, 's');
  sofa(-8.5, -7.4, -23.2, -17.6, 'w');
  for (const [x0, x1, z0, z1] of [[-8.5, -7.4, -23.5, -23.2], [1.4, 1.7, -18.7, -17.6]]) block('sofa', x0, x1, GF, 0.7, z0, z1); // arms
  for (const x of [-6.6, -5.9, 0.2]) block('accent', x, x + 0.5, 0.55, 0.98, -18.0, -17.85); // pillows
  block('line', -8.1, -7.95, 0.55, 0.98, -22.6, -22.1);
  // two armchairs across from the chaise, and a marble coffee table
  for (const z of [-22.8, -20.6]) {
    block('sofa', 2.6, 3.6, GF, 0.45, z, z + 1);
    block('sofa', 3.35, 3.6, 0.45, 0.95, z, z + 1);
    block('walnut', 2.6, 3.6, 0.45, 0.62, z - 0.08, z);
    block('walnut', 2.6, 3.6, 0.45, 0.62, z + 1, z + 1.08);
  }
  block('dark', -4.6, -0.6, GF, 0.36, -22.3, -20.7); // coffee table
  block('marble', -4.8, -0.4, 0.36, 0.42, -22.5, -20.5);
  add('brass', new THREE.CylinderGeometry(0.2, 0.14, 0.12, 20).translate(-2.6, 0.48, -21.5)); // a bowl on it
  // an arc floor lamp at the sofa's end
  block('dark', 1.8, 2.3, GF, 0.1, -17.8, -17.3);
  block('brass', 2.02, 2.08, 0.1, 2.1, -17.58, -17.52);
  add('lamp', new THREE.CylinderGeometry(0.2, 0.32, 0.36, 20).translate(2.05, 2.15, -17.55));
  // plants in tall dark pots in the corners
  for (const [x, z] of [[-11.2, -24.6], [7.2, -24.4], [-11.2, -15], [24.8, -24.6]]) {
    add('dark', new THREE.CylinderGeometry(0.32, 0.24, 0.7, 18).translate(x, GF + 0.35, z));
    for (let i = 0; i < 5; i++) add('leaf', new THREE.IcosahedronGeometry(0.42 - i * 0.04, 1).translate(x + Math.sin(i * 2.4) * 0.15, 1 + i * 0.32, z + Math.cos(i * 2.4) * 0.15));
  }
  // shelves of books on the living-room side of the hall wall, and a painting on the hall side
  const books = mulberry32(37);
  block('walnut', -12, -11.6, GF, 3.2, -24.6, -19.6);
  for (let y = 0.5; y < 3.1; y += 0.62) {
    block('walnut', -12, -11.62, y, y + 0.04, -24.6, -19.6);
    for (let z = -24.5; z < -19.8; ) {
      const t = 0.04 + books() * 0.05, hgt = 0.26 + books() * 0.16;
      block((['accent', 'line', 'dark', 'sofa'] as const)[Math.floor(books() * 4)], -11.98, -11.72, y + 0.04, y + 0.04 + hgt, z, z + t);
      z += t + (books() < 0.15 ? 0.35 : 0.005);
    }
  }
  block('frame', -12.28, -12.2, 1.3, 2.9, -22.9, -18.9);
  block('accent', -12.3, -12.28, 1.36, 2.84, -22.84, -20.6);
  block('line', -12.3, -12.28, 1.36, 2.84, -20.6, -19.6);
  block('dark', -12.3, -12.28, 1.36, 2.84, -19.6, -18.96);
  block('walnut', 10, 13.4, 0.85, 0.92, -17, -15.6); // dining table, eight chairs
  block('dark', 10.2, 13.2, GF, 0.85, -16.5, -16.1);
  for (let k = 0; k < 4; k++) for (const z of [-17.6, -15]) block('fabric', 10.2 + k * 0.85, 10.7 + k * 0.85, GF, 1.0, z, z + 0.5);
  // globe pendants on long cords: three over the dining table, three over the island
  const pendant = (x: number, y: number, z: number, r = 0.17) => {
    block('frame', x - 0.008, x + 0.008, y + r, 4.3, z - 0.008, z + 0.008);
    add('bulb', new THREE.SphereGeometry(r, 20, 14).translate(x, y, z));
  };
  for (const x of [10.7, 11.7, 12.7]) pendant(x, 2.3, -16.3);
  for (const x of [11, 13, 15]) pendant(x, 2.2, -20.9, 0.14);
  // a ring of bulbs in the double-height hall
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2;
    pendant(-16 + Math.cos(a) * 0.8, 3.1 + (i % 2) * 0.25, -20 + Math.sin(a) * 0.8, 0.09);
  }
  block('walnut', 8.2, 9.2, GF, 0.8, -18.5, -14); // a sideboard by the table
  block('dark', 8, 18, GF, 0.9, -25.7, -25.1); // the kitchen: tall cabinets, a marble counter, an island
  block('marble', 8, 18, 0.9, 0.96, -25.7, -25);
  block('walnut', 8, 18, 2.2, 3.4, -25.7, -25.35);
  block('dark', 10, 16, GF, 0.92, -21.4, -20.4);
  block('marble', 9.9, 16.1, 0.92, 0.98, -21.5, -20.3);
  for (const x of [11, 13, 15]) { // bar stools at the island
    block('brass', x - 0.03, x + 0.03, GF, 0.7, -19.73, -19.67);
    add('sofa', new THREE.CylinderGeometry(0.22, 0.2, 0.08, 20).translate(x, 0.74, -19.7));
    add('brass', new THREE.TorusGeometry(0.18, 0.012, 6, 24).rotateX(Math.PI / 2).translate(x, 0.3, -19.7));
  }
  // a floating walnut stair up to the first floor, behind a glass balustrade
  for (let i = 0; i < 16; i++) {
    const y = GF + ((i + 1) * (FF - GF)) / 16, z = -9.5 - i * 0.29;
    block('walnut', 21, 22.6, y - 0.07, y, z - 0.29, z);
  }
  block('stone', 22.6, 23, GF, FF, -15, -8.3);
  glazing(false, -14.2, -9.2, 20.9, GF, 4.3, 5);
  downlights(-19.7, 25.8, -25.7, -8.3, 4.3, 2.6);
  // first floor: four bedrooms opening on the balcony, each a bed facing the garden
  for (const x of [-8, 8, 20]) block('interior', x, x + 0.2, FF, 8, -27.7, -6.6);
  block('interior', -22.6, -8, FF, 8, -27.6, -27.4);
  for (const x of [-16, 0, 14, 25]) {
    block('walnut', x - 1.3, x + 1.3, FF, FF + 1.2, -27.4, -27.2); // headboard
    block('fabric', x - 1.1, x + 1.1, FF, FF + 0.55, -27.2, -25); // bed
    block('line', x - 1.05, x + 1.05, FF + 0.55, FF + 0.6, -27.1, -26.3); // pillows and turned-down sheet
    block('accent', x - 1.1, x + 1.1, FF + 0.55, FF + 0.57, -25.8, -25); // a throw across the foot
    block('fabric', x - 2.2, x + 2.2, FF, FF + 0.02, -27.2, -23.4); // a rug under it
    for (const s of [-1, 1]) { // bedside tables, each with a lamp
      block('walnut', x + s * 1.35 - 0.25, x + s * 1.35 + 0.25, FF, FF + 0.5, -27.2, -26.8);
      add('lamp', new THREE.CylinderGeometry(0.12, 0.15, 0.24, 16).translate(x + s * 1.35, FF + 0.75, -27));
      block('brass', x + s * 1.35 - 0.015, x + s * 1.35 + 0.015, FF + 0.5, FF + 0.63, -27.015, -26.985);
    }
  }
  downlights(-22.7, 29.7, -27.7, -6.6, 8, 2.6);
  // the pavilion: a long sofa and a bar
  block('fabric', 4, 12, ROOF, ROOF + 0.45, -24.6, -23.6);
  block('fabric', 4, 12, ROOF, ROOF + 0.85, -24.95, -24.6);
  block('marble', 13.5, 17.3, ROOF, ROOF + 1.05, -20, -18.8);

  // The house is solid where its walls are, so it can be walked into by the front door: the outer walls (glass
  // included), the hall's wall, the stair and the furniture big enough to walk into.
  const H = 4.3;
  solid(-20, 26, H, -26, -25.4);
  solid(-20, -19.7, H, -26, -19.2);
  solid(-20, -19.7, H, -17, -8);
  solid(-20, 26, H, -8.3, -8);
  solid(25.8, 26, H, -26, -8);
  solid(-12.2, -12, H, -25.7, -14);
  solid(-7.4, 1.7, 1, -18.7, -17.6);
  solid(-8.5, -7.4, 1, -23.5, -17.6);
  solid(-4.8, -0.4, 0.42, -22.5, -20.5);
  solid(2.6, 3.6, 0.95, -22.9, -19.5);
  solid(-12, -11.6, 3.2, -24.6, -19.6);
  solid(10, 13.4, 1, -17.6, -14.5);
  solid(8, 18, 1, -25.7, -25);
  solid(10, 16, 1, -21.5, -20.3);
  solid(20.9, 23, H, -14.2, -8.3);

  // ---- The pool: raised 0.55 m in stone, coped in marble, its far edge brimming over into a slot.
  const P = { x0: 2, x1: 30, z0: -1, z1: 6.5 }, RIM = 0.55;
  block('stone', P.x0, P.x1, 0, RIM, P.z0, P.z0 + 0.35);
  block('stone', P.x0, P.x0 + 0.35, 0, RIM, P.z0, P.z1);
  block('stone', P.x1 - 0.35, P.x1, 0, RIM, P.z0, P.z1);
  block('stone', P.x0, P.x1, 0, RIM - 0.08, P.z1 - 0.3, P.z1);
  block('marble', P.x0 - 0.1, P.x1 + 0.1, RIM, RIM + 0.06, P.z0 - 0.1, P.z0 + 0.4);
  block('marble', P.x0 - 0.1, P.x0 + 0.4, RIM, RIM + 0.06, P.z0, P.z1);
  block('marble', P.x1 - 0.4, P.x1 + 0.1, RIM, RIM + 0.06, P.z0, P.z1);
  block('poolTile', P.x0 + 0.35, P.x1 - 0.35, 0.05, 0.08, P.z0 + 0.35, P.z1 - 0.3);
  block('poolTile', P.x0 + 0.35, P.x1 - 0.35, 0.08, RIM, P.z0 + 0.35, P.z0 + 0.37);
  block('water', P.x0 + 0.35, P.x1 - 0.35, 0.08, RIM - 0.04, P.z0 + 0.35, P.z1 - 0.3);
  block('water', P.x0 + 0.35, P.x1 - 0.35, 0.04, RIM - 0.06, P.z1, P.z1 + 0.02); // the sheet running over the edge
  solid(P.x0, P.x1, RIM, P.z0, P.z1);
  // loungers on the west deck
  for (let k = 0; k < 4; k++) {
    const x = -16 + k * 3.6;
    block('walnut', x, x + 0.75, 0.1, 0.32, 0.5, 2.6);
    block('fabric', x + 0.04, x + 0.71, 0.32, 0.4, 0.55, 2.6);
    add('fabric', new THREE.BoxGeometry(0.67, 0.08, 0.9).rotateX(-0.7).translate(x + 0.375, 0.6, 0.35));
  }

  // ---- Planting: clipped hedges inside the walls, frangipani-like trees on the lawn, palms along the drive.
  block('hedge', -19.6, 39.6, 0, 1.6, 28.8, 30.5);
  block('hedge', 38.4, 39.6, 0, 1.6, -30.5, 28.8);
  block('hedge', -19.6, 26, 0, 1.2, -30.5, -29.6);
  const rnd = mulberry32(911);
  const tree = (x: number, z: number, s: number) => {
    add('bark', new THREE.CylinderGeometry(0.12 * s, 0.2 * s, 2.8 * s, 8).translate(x, 1.4 * s, z));
    for (let k = 0; k < 7; k++) {
      const a = rnd() * Math.PI * 2, r = (0.4 + rnd() * 1.1) * s;
      add('leaf', new THREE.IcosahedronGeometry((0.9 + rnd() * 0.8) * s, 1).scale(1, 0.7, 1).translate(x + Math.cos(a) * r, (3.2 + rnd() * 0.9) * s, z + Math.sin(a) * r));
    }
    solid(x - 0.25, x + 0.25, 3, z - 0.25, z + 0.25);
  };
  const palm = (x: number, z: number, h: number) => {
    const lean = (rnd() - 0.5) * 0.12;
    add('bark', new THREE.CylinderGeometry(0.17, 0.24, h, 10, 6).rotateZ(lean).translate(x - (Math.sin(lean) * h) / 2, h / 2, z));
    const tx = x - Math.sin(lean) * h, ty = h * Math.cos(lean);
    for (let k = 0; k < 14; k++) {
      // a leaf card bent down along its length, the way a frond arches out and droops
      const f = new THREE.PlaneGeometry(1.5, 3.8, 1, 6).rotateX(-Math.PI / 2).translate(0, 0, 1.9);
      const p = f.attributes.position;
      for (let i = 0; i < p.count; i++) p.setY(i, p.getY(i) + 0.35 * p.getZ(i) - 0.16 * p.getZ(i) ** 2);
      f.computeVertexNormals();
      add('frond', f.rotateY((k / 14) * Math.PI * 2 + rnd() * 0.3).translate(tx, ty, z));
    }
    solid(x - 0.25, x + 0.25, 3, z - 0.25, z + 0.25);
  };
  tree(-13, 21, 1.15);
  tree(10, 24, 1);
  tree(33, 20, 1.2);
  tree(33, -19, 1.05);
  for (const z of [12, 18, 24]) palm(-21.2, z, 6.5 + rnd() * 1.5);
  palm(36, 2.5, 7.5);
  palm(-18.5, 5, 7);

  // garden lights: steel bollards along the drive and the lawn's edge, lanterns that pool light on the ground
  const pools: [number, number, number][] = [];
  const bollard = (x: number, z: number) => {
    block('frame', x - 0.08, x + 0.08, 0, 0.75, z - 0.08, z + 0.08);
    block('lamp', x - 0.07, x + 0.07, 0.6, 0.72, z - 0.085, z + 0.085);
    pools.push([x, z, 4]);
  };
  for (let z = 10; z <= 28; z += 6) bollard(-20.6, z);
  for (let x = -12; x <= 36; x += 8) bollard(x, 27.6);
  for (let k = 0; k < 6; k++) pools.push([-36.2, FIRST + (k + 0.5) * BAY, 5]);
  for (const [x, z] of [[-22, -17], [-6, -6], [10, -6], [24, -6], [28, -16]]) pools.push([x, z, 6]);

  // ---- Assemble: everything of one material in one mesh, turned onto the lane.
  const group = new THREE.Group();
  group.name = 'home';
  group.position.set(HOME.x, 0, HOME.z);
  group.rotation.y = HOME.turn;
  const mats = materials();
  for (const [m, geos] of parts) {
    const geo = mergeGeometries(geos.map((g) => {
      const flat = g.index ? g.toNonIndexed() : g;
      return OWN_UV.has(m) ? flat : boxUV(flat);
    }))!;
    const mesh = new THREE.Mesh(geo, mats[m]);
    mesh.name = `home-${m}`;
    // glass and water would shut the sun out of the rooms and the pool; lamps cast nothing
    mesh.castShadow = !['glass', 'water', 'lamp', 'line'].includes(m);
    mesh.receiveShadow = true;
    group.add(mesh);
  }
  group.add(plate);

  // The front door: a 2.2 m walnut slab on a pivot at its north edge, locked (solid) until the owner comes up
  // to it, when it swings in; it closes behind them once they are well clear of it.
  const door = new THREE.Group();
  door.position.set(-19.95, 0, -17);
  const slab = new THREE.Mesh(boxUV(new THREE.BoxGeometry(0.18, 3.54 - GF, 2.2).translate(0, GF + (3.54 - GF) / 2, -1.1).toNonIndexed()), mats.walnut);
  const pull = new THREE.Mesh(new THREE.BoxGeometry(0.34, 1.4, 0.06).translate(0, 1.7, -1.85), mats.frame);
  slab.castShadow = slab.receiveShadow = true;
  door.add(slab, pull);
  group.add(door);
  const lock = solid(-20.05, -19.85, 3.6, -19.2, -17);
  const [doorX, doorZ] = toWorld(-19.95, -18.1);
  let open = 0;

  // the light the lanterns and soffits throw on the paving, after dark
  const pool = new THREE.Mesh(
    mergeGeometries(pools.map(([x, z, r]) => new THREE.PlaneGeometry(r, r).rotateX(-Math.PI / 2).translate(x, 0.14, z)))!,
    new THREE.MeshBasicMaterial({ map: poolTexture(), color: 0xffc27a, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }),
  );
  pool.renderOrder = 2;
  onNight((n) => {
    (pool.material as THREE.MeshBasicMaterial).opacity = 0.6 * n;
    pool.visible = n > 0.01;
  });
  group.add(pool);

  // Real light in the rooms, not just glowing fittings: warm points with a strength each. Clustered lighting makes
  // them cheap; they are faded out away from home rather than removed, so the number of lights never changes
  // (which would rebuild every material). They hang well below the ceilings and well above anything they light:
  // near the ceiling each left a hot blotch on it, and low over the tables they burnt the tops white.
  const bulbs = [[-6, 2.8, -21, 40], [0, 2.8, -22, 40], [2, 2.8, -15, 35], [-16, 2.8, -19, 18], [-16, 2.8, -11, 22],
    [11.7, 3.3, -15, 22], [13, 3.3, -22.5, 22], [18, 2.8, -12, 25],
    ...[-16, 0, 14, 25].flatMap((x) => [[x, FF + 2, -25, 28], [x, FF + 2, -17, 28]])].map(([x, y, z, k]) => {
    const l = new THREE.PointLight(0xffd6a0, 0, 15, 2);
    l.position.set(x, y, z);
    l.userData.k = k;
    group.add(l);
    return l;
  });
  const [homeX, homeZ] = toWorld(3, -17);
  // Drawn only within the draw distance (and the plot's own size), beyond which the fog hides it whole anyway: the
  // camera sees six kilometres, so from across the city its twenty-odd photo textures were uploaded at the start and
  // the house drawn every frame, unseen. Only the meshes: the bulbs stay (see above), and the pool of light keeps to
  // the night. Shown by update() once the player is near.
  const body = group.children.filter((o) => (o as THREE.Mesh).isMesh && o !== pool);
  let shown = true;
  const show = (on: boolean) => {
    if (on === shown) return;
    shown = on;
    for (const o of body) o.visible = on;
  };
  show(false);
  scene.add(group);

  return {
    /** Each frame, with where the player (or their car) is: the door opens for them within 3.5 m. */
    update(dt: number, x: number, z: number) {
      const away = Math.hypot(x - homeX, z - homeZ);
      show(away < drawDistance + 80);
      const near = Math.min(1, Math.max(0, (110 - away) / 30));
      for (const l of bulbs) l.intensity = l.userData.k * near;
      const want = Math.hypot(x - doorX, z - doorZ) < 3.5 ? 1 : 0;
      if (want === open) return;
      open = want ? Math.min(1, open + dt * 1.2) : Math.max(0, open - dt * 0.9);
      const k = open * open * (3 - 2 * open);
      door.rotation.y = -k * 1.45; // inwards, short of the hall wall
      lock.setEnabled(open < 0.05);
    },
  };
}
