import * as THREE from 'three/webgpu';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { rideHeight } from './cars.ts';
import type { CarModel } from './carModel.ts';
import { mergeInto } from './gltfCar.ts';

// Whoever is driving: one rigged figure (public/models/rider/model.glb, the usual Mixamo skeleton), bent into a
// seat or over a bike's bars when a vehicle is loaded and then frozen into plain meshes, so it costs what a
// wing mirror costs. He does not move: no hands turning the wheel, no head turning.

export type V3 = [number, number, number];
/** Where each bone points, in the figure's own space: x to his left, y up, z the way he faces. Right limbs mirror the left. */
export type Pose = Record<string, V3>;

const DRIVING: Pose = {
  Hips: [0, 0.95, -0.3], Spine: [0, 0.96, -0.27], Spine1: [0, 0.97, -0.24], Spine2: [0, 1, -0.12], Neck: [0, 1, 0.06], Head: [0, 1, 0],
  // the shin is set per car, below
  UpLeg: [0.12, 0.12, 1], Leg: [0, -1, 0], Foot: [0.02, -0.25, 1],
  Arm: [0.18, -0.6, 0.75], ForeArm: [-0.22, 0.28, 1],
};
const RIDING: Pose = {
  Hips: [0, 0.9, 0.42], Spine: [0, 0.88, 0.47], Spine1: [0, 0.88, 0.47], Spine2: [0, 0.9, 0.42], Neck: [0, 1, 0.2], Head: [0, 1, -0.05],
  // the arms are not here: they reach for the grips, wherever this bike has them
  UpLeg: [0.24, -0.28, 1], Leg: [0, -0.85, -0.5], Foot: [0.05, -0.2, 1],
};

export type Figure = { root: THREE.Object3D; bones: Map<string, THREE.Object3D>; rest: Map<THREE.Object3D, THREE.Quaternion> };
const figures = new Map<string, Promise<Figure>>();
/** A rigged figure under public/models (any with the usual Mixamo / Ready Player Me skeleton); the driver by default. */
export const loadFigure = (file = 'rider/model.glb') => {
  let figure = figures.get(file);
  if (!figure) figures.set(file, (figure = new GLTFLoader().loadAsync(`${import.meta.env.BASE_URL}models/${file}`).then((gltf) => {
    const bones = new Map<string, THREE.Object3D>(), rest = new Map<THREE.Object3D, THREE.Quaternion>();
    gltf.scene.traverse((o) => {
      if (!(o as THREE.Bone).isBone) return;
      // "mixamorig:LeftArm", "LeftArm_27": the exporters each add their own wrapping
      bones.set(o.name.replace(/^mixamorig:?/i, '').replace(/_\d+$/, ''), o);
      rest.set(o, o.quaternion.clone());
    });
    if (!bones.has('Hips') || !bones.has('LeftUpLeg')) throw new Error(`${file} has no skeleton this knows`);
    return { root: gltf.scene, bones, rest };
  }).then(async (figure) => (file === 'rider/model.glb' ? await ownFace(figure) : figure))));
  return figure;
};

/**
 * The player's own face: a FaceBuilder head (rider/face.glb, unrigged, head and neck) put on the Head bone in place
 * of the figure's own head, hair, eyes, teeth and glasses. It is sized to the width of the head it replaces and set
 * with its crown where that one's was, so whatever poses the figure takes, the head goes with them.
 */
async function ownFace(figure: Figure): Promise<Figure> {
  const head = figure.bones.get('Head');
  if (!head) return figure;
  let face: THREE.Object3D;
  try {
    face = (await new GLTFLoader().loadAsync(`${import.meta.env.BASE_URL}models/rider/face.glb`)).scene;
  } catch (err) {
    console.warn('No face for the player, keeping the model\'s own', err);
    return figure;
  }
  const { root } = figure;
  root.updateWorldMatrix(true, true);
  const old = new THREE.Box3(), p = new THREE.Vector3();
  root.traverse((o) => {
    const mesh = o as THREE.SkinnedMesh;
    if (!mesh.isMesh || Array.isArray(mesh.material) || !/Wolf3D_(Skin|Hair|Eye|Teeth|Glasses)/.test(mesh.material.name)) return;
    mesh.visible = false;
    if (!mesh.isSkinnedMesh || !/Skin/.test(mesh.material.name)) return;
    const pos = mesh.geometry.attributes.position;
    for (let i = 0; i < pos.count; i += 3) old.expandByPoint(mesh.applyBoneTransform(i, p.fromBufferAttribute(pos, i)).applyMatrix4(mesh.matrixWorld));
  });
  if (old.isEmpty()) return figure;
  const box = new THREE.Box3().setFromObject(face), size = box.getSize(new THREE.Vector3()), want = old.getSize(new THREE.Vector3());
  const k = want.x / size.x;
  face.scale.setScalar(k);
  // crown to crown, and centred over the old head front to back and side to side
  face.position.set((old.min.x + old.max.x) / 2 - ((box.min.x + box.max.x) / 2) * k, old.max.y - box.max.y * k, (old.min.z + old.max.z) / 2 - ((box.min.z + box.max.z) / 2) * k);
  face.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.castShadow = mesh.receiveShadow = true;
    // The scan's neck runs down inside the collar, and its lower edge stuck out through the back of the shirt like
    // a tear: the bottom fifth of it is drawn in towards the middle of the neck, the further down the more.
    const pos = mesh.geometry.attributes.position;
    let lo = Infinity, hi = -Infinity, cx = 0, cz = 0, n = 0;
    for (let i = 0; i < pos.count; i++) lo = Math.min(lo, pos.getY(i)), hi = Math.max(hi, pos.getY(i));
    const cut = lo + (hi - lo) * 0.2;
    for (let i = 0; i < pos.count; i++) if (pos.getY(i) < cut) cx += pos.getX(i), cz += pos.getZ(i), n++;
    cx /= n; cz /= n;
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i);
      if (y >= cut) continue;
      const s = 1 - 0.2 * ((cut - y) / (cut - lo));
      pos.setXYZ(i, cx + (pos.getX(i) - cx) * s, y, cz + (pos.getZ(i) - cz) * s);
    }
    pos.needsUpdate = true;
    // Skin, not the scan's flat preview: a soft, broad highlight, a little less of it than plastic would give,
    // and a warm sheen at the edges where light scatters back out through the skin.
    const scan = mesh.material as THREE.MeshStandardMaterial;
    mesh.material = new THREE.MeshPhysicalNodeMaterial({
      map: scan.map, roughness: 0.6, metalness: 0, specularIntensity: 0.55,
      sheen: 0.15, sheenRoughness: 0.6, sheenColor: new THREE.Color(0xa86a55),
    });
  });
  // the model's own arms and neck (a flat orange in its texture) in the face texture's average skin tone
  root.traverse((o) => {
    const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
    if (!m || Array.isArray(m)) return;
    // the shirt is one-sided: from behind and below, its folded collar showed the neck through it like a tear
    if (m.name === 'Wolf3D_Outfit_Top') m.side = THREE.DoubleSide;
    if (m.name === 'Wolf3D_Outfit_Top' && m.map) m.map = repaint(m.map, whiteJacket);
    if (m.name === 'Wolf3D_Outfit_Footwear' && m.map) m.map = repaint(m.map, blackShoes);
    if (m.name === 'Wolf3D_Outfit_Bottom' && m.map) {
      m.map = denim(m.map);
      m.roughness = 0.9;
      m.metalness = 0;
      m.needsUpdate = true;
    }
    if (m.name !== 'Wolf3D_Body') return;
    m.map = null;
    m.color.set(0xc08f74);
    m.needsUpdate = true;
  });
  head.attach(face);
  return figure;
}

/**
 * The outfit's grey trousers as blue jeans. The texture's shading (folds, seams, pockets, the stitching) is
 * kept: its brightness is mapped from dark indigo up to worn mid-blue, with a fine diagonal twill over it.
 */
function denim(source: THREE.Texture) {
  const img = source.image as CanvasImageSource & { width: number; height: number };
  const c = document.createElement('canvas');
  c.width = img.width;
  c.height = img.height;
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(img, 0, 0);
  const data = g.getImageData(0, 0, c.width, c.height), d = data.data;
  let lo = 255, hi = 0;
  for (let i = 0; i < d.length; i += 4) {
    const l = (d[i] + d[i + 1] + d[i + 2]) / 3;
    lo = Math.min(lo, l);
    hi = Math.max(hi, l);
  }
  const dark = [22, 30, 52], light = [92, 118, 158];
  for (let i = 0, p = 0; i < d.length; i += 4, p++) {
    const x = p % c.width, y = (p / c.width) | 0;
    const t = ((d[i] + d[i + 1] + d[i + 2]) / 3 - lo) / Math.max(1, hi - lo);
    const twill = (x + y) % 4 < 2 ? 1.06 : 0.94;
    for (let k = 0; k < 3; k++) d[i + k] = (dark[k] + (light[k] - dark[k]) * t) * twill;
  }
  g.putImageData(data, 0, 0);
  const t = source.clone();
  t.image = c;
  t.needsUpdate = true;
  return t;
}

/** A copy of `source` with every pixel passed through `paint` (0 to 1 each, the texture's own colour space). */
function repaint(source: THREE.Texture, paint: (r: number, g: number, b: number) => [number, number, number]) {
  const img = source.image as CanvasImageSource & { width: number; height: number };
  const c = document.createElement('canvas');
  c.width = img.width;
  c.height = img.height;
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(img, 0, 0);
  const data = g.getImageData(0, 0, c.width, c.height), d = data.data;
  for (let i = 0; i < d.length; i += 4) {
    const [r, gr, b] = paint(d[i] / 255, d[i + 1] / 255, d[i + 2] / 255);
    d[i] = r * 255;
    d[i + 1] = gr * 255;
    d[i + 2] = b * 255;
  }
  g.putImageData(data, 0, 0);
  const t = source.clone();
  t.image = c;
  t.needsUpdate = true;
  return t;
}

/**
 * The open jacket (brown, lined in teal, in the model as made) in off-white, its folds and seams kept as shade. The
 * T-shirt under it is the near-black part of the same texture and stays black.
 */
function whiteJacket(r: number, g: number, b: number): [number, number, number] {
  const l = (r + g + b) / 3;
  if (Math.max(r, g, b) < 0.2) return [l * 0.5, l * 0.5, l * 0.5];
  const v = Math.min(1, 0.6 + l * 0.6);
  return [v * 0.96, v * 0.95, v * 0.92];
}

/** The boots in black, on soles a shade lighter (the pale parts of the texture). */
function blackShoes(r: number, g: number, b: number): [number, number, number] {
  const l = (r + g + b) / 3;
  const v = l > 0.5 ? 0.25 + l * 0.2 : l * 0.25;
  return [v, v, v];
}

const a = new THREE.Vector3(), b = new THREE.Vector3(), turn = new THREE.Quaternion(), world = new THREE.Quaternion(), parent = new THREE.Quaternion();

/** Turns one bone, by the shortest way round, until it points along `to`. Parents first. */
function aim(bone: THREE.Object3D, to: V3) {
  bone.updateWorldMatrix(true, true);
  bone.getWorldPosition(a);
  bone.children[0].getWorldPosition(b);
  turn.setFromUnitVectors(b.sub(a).normalize(), a.set(...to).normalize());
  bone.getWorldQuaternion(world).premultiply(turn);
  bone.parent!.getWorldQuaternion(parent);
  bone.quaternion.copy(parent.invert().multiply(world));
}

/** Where a bike's grips are, in the space of its leaning frame: half the distance between them, their height, and how far forward. */
function findGrips(frame: THREE.Object3D, hips: THREE.Vector3, shoulderUp: number): V3 {
  // The bar ends are the widest part of the bike a hand could rest on: ahead of the rider and a forearm or so
  // below his shoulders. (The mirrors are wider still, but higher.)
  const v = new THREE.Vector3();
  let wide = 0, up = 0, along = 0, n = 0;
  for (let pass = 0; pass < 2; pass++) {
    frame.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      const pos = mesh.geometry.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        frame.worldToLocal(v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld));
        if (v.z < hips.z + 0.3 || v.z > hips.z + 0.95 || v.y < shoulderUp - 0.5 || v.y > shoulderUp - 0.25) continue;
        if (pass === 0) wide = Math.max(wide, Math.abs(v.x));
        else if (Math.abs(v.x) > wide - 0.03) (up += v.y), (along += v.z), n++;
      }
    });
  }
  // nothing there to hold: a bar of the usual size where it usually is
  return n && wide > 0.2 ? [wide - 0.07, up / n, along / n] : [0.3, shoulderUp - 0.35, hips.z + 0.6];
}

/**
 * Puts the driver in a car, his eyes where the cockpit camera is, or the rider on a bike's saddle.
 * A vehicle that cannot have him (the figure failed to load) simply goes without.
 */
/** Bends the figure into `pose`, parents first. A name with no Left or Right is the left side's, mirrored onto the right. */
export function applyPose(bones: Map<string, THREE.Object3D>, pose: Pose) {
  for (const [name, [x, y, z]] of Object.entries(pose)) {
    const bone = bones.get(name);
    if (bone) aim(bone, [x, y, z]);
    else {
      aim(bones.get(`Left${name}`)!, [x, y, z]);
      aim(bones.get(`Right${name}`)!, [-x, y, z]);
    }
  }
}

/** Frozen: every vertex goes where its bones have carried it, and the skeleton is left behind. */
function freeze(root: THREE.Object3D) {
  root.updateWorldMatrix(true, true);
  const still = new THREE.Group();
  const p = new THREE.Vector3(), n = new THREE.Vector3();
  root.traverse((o) => {
    const skinned = o as THREE.SkinnedMesh;
    // the figure's own head is hidden under the player's face (ownFace), and stays out of the frozen figure too
    if (!skinned.isMesh || !skinned.visible || Array.isArray(skinned.material) || /teeth/i.test(skinned.material.name)) return;
    if (!skinned.isSkinnedMesh) {
      // a part that rides on a bone (the player's face, on the head) goes where the bone has carried it
      const g = skinned.geometry.clone().applyMatrix4(skinned.matrixWorld);
      still.add(new THREE.Mesh(g, skinned.material));
      return;
    }
    const from = skinned.geometry, pos = from.attributes.position, nor = from.attributes.normal;
    const g = new THREE.BufferGeometry();
    const at = new Float32Array(pos.count * 3), up = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
      p.fromBufferAttribute(pos, i);
      n.fromBufferAttribute(nor, i).multiplyScalar(0.01).add(p);
      skinned.applyBoneTransform(i, p).applyMatrix4(skinned.matrixWorld);
      skinned.applyBoneTransform(i, n).applyMatrix4(skinned.matrixWorld).sub(p).normalize();
      p.toArray(at, i * 3);
      n.toArray(up, i * 3);
    }
    g.setAttribute('position', new THREE.BufferAttribute(at, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(up, 3));
    if (from.attributes.uv) g.setAttribute('uv', from.attributes.uv);
    g.setIndex(from.index);
    still.add(new THREE.Mesh(g, skinned.material));
  });
  return still;
}

/** A figure stood in each of `poses` and frozen, for the people in the street: plain meshes in its own space (x to its left, z ahead). */
export async function posedFigures(poses: Pose[], file?: string) {
  const { root, bones, rest } = await loadFigure(file);
  return poses.map((pose) => {
    for (const [bone, q] of rest) bone.quaternion.copy(q);
    applyPose(bones, pose);
    return freeze(root);
  });
}

export async function seatRider(model: CarModel): Promise<CarModel> {
  try {
    const { root, bones, rest } = await loadFigure();
    const spec = model.spec, bike = !!model.lean;
    for (const [bone, q] of rest) bone.quaternion.copy(q);
    const pose: Pose = { ...(bike ? RIDING : DRIVING) };
    const [eyeX, eyeY, eyeZ] = spec.cockpitCamera;
    if (!bike) {
      // The lower the seat, the further the legs stretch: in a supercar they lie almost flat, and never go through the floor.
      const shin = bones.get('LeftLeg')!.children[0].position.length();
      const drop = THREE.MathUtils.clamp(eyeY - 0.62 - spec.groundClearance - 0.14, 0.04, shin * 0.9) / shin;
      pose.Leg = [0, -drop, Math.sqrt(1 - drop * drop)];
    }
    applyPose(bones, pose);
    const hipsAt = bones.get('Hips')!.getWorldPosition(new THREE.Vector3());
    if (bike) {
      const [up, along] = spec.imported?.seat ?? [spec.height * 0.72, -spec.length * 0.13];
      model.lean!.updateWorldMatrix(true, true);
      const shoulder = bones.get('LeftArm')!.getWorldPosition(new THREE.Vector3());
      const seat = new THREE.Vector3(0, up, along);
      const [gx, gy, gz] = spec.imported?.grips ?? findGrips(model.lean!, seat, up + shoulder.y - hipsAt.y);
      for (const [side, sign] of [['Left', 1], ['Right', -1]] as const) {
        // Shoulder, elbow, wrist: the wrist goes a palm's width short of the grip, and the elbow hangs down and out.
        const arm = bones.get(`${side}Arm`)!, fore = bones.get(`${side}ForeArm`)!, hand = bones.get(`${side}Hand`)!;
        const s = arm.getWorldPosition(new THREE.Vector3()), e = fore.getWorldPosition(new THREE.Vector3()), h = hand.getWorldPosition(new THREE.Vector3());
        const upper = s.distanceTo(e), lower = e.distanceTo(h);
        const to = new THREE.Vector3(sign * gx, gy, gz).sub(seat).add(hipsAt).sub(s);
        const reach = Math.min(to.length() - 0.07, (upper + lower) * 0.995);
        to.normalize();
        const near = (upper * upper - lower * lower + reach * reach) / (2 * reach);
        const out = new THREE.Vector3(sign * 0.5, -1, -0.2).addScaledVector(to, -to.dot(new THREE.Vector3(sign * 0.5, -1, -0.2))).normalize();
        const elbow = to.clone().multiplyScalar(near).addScaledVector(out, Math.sqrt(Math.max(0, upper * upper - near * near)));
        aim(arm, elbow.toArray());
        aim(fore, to.multiplyScalar(reach).sub(elbow).toArray());
      }
    }
    // hands that hold something: the fingers curl
    for (const [name, bone] of bones) if (/Hand(Index|Middle|Ring|Pinky)[123]$/.test(name)) bone.rotateX(0.85);
    root.updateWorldMatrix(true, true);

    const still = freeze(root);
    const p = new THREE.Vector3();

    const rider = new THREE.Group();
    rider.name = 'rider';
    const hips = bones.get('Hips')!.getWorldPosition(new THREE.Vector3());
    const eyes = bones.get('Head')!.children[0].getWorldPosition(new THREE.Vector3()).lerp(bones.get('Head')!.getWorldPosition(p), 0.55);
    eyes.z += 0.09;
    if (bike) {
      // on the saddle, and the cockpit camera becomes his eyes
      const [up, along] = spec.imported?.seat ?? [spec.height * 0.72, -spec.length * 0.13];
      still.position.copy(hips).negate();
      mergeInto(still, rider);
      rider.position.set(0, up, along);
      spec.cockpitCamera = [0, up + eyes.y - hips.y + 0.04, along + eyes.z - hips.z + 0.1];
      model.lean!.add(rider);
    } else {
      still.position.copy(eyes).negate();
      mergeInto(still, rider);
      rider.position.set(eyeX, eyeY - rideHeight(spec), eyeZ);
      model.group.add(rider);
    }
    model.rider = rider;
  } catch (err) {
    console.warn('No driver: the figure could not be seated', err);
  }
  return model;
}
