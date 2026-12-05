import * as THREE from 'three/webgpu';

/** A 200 ml carton, metres: the face with the label, its height, and how deep it is from front to back. */
export const CARTON = { width: 0.056, height: 0.112, depth: 0.035 };
/** where the end of the straw is from the carton's middle: in the top corner away from the hand that holds it */
const STRAW_BASE = { x: CARTON.width * 0.28, y: CARTON.height / 2 - 0.012 }, STRAW_LEAN = 0.12, STRAW_LENGTH = 0.07;
export const STRAW = { x: STRAW_BASE.x + STRAW_LENGTH * Math.sin(STRAW_LEAN), y: STRAW_BASE.y + STRAW_LENGTH * Math.cos(STRAW_LEAN) };

/**
 * The carton of rose protein lassi the player drinks (the drink emote, Fighter.sip): a Tetra Pak with the photo of
 * the real one on its front and back, the sides and ends wrapped from strips of the same photo, and a straw out of
 * its top corner. Its middle is at the origin, +y up through the straw, +z out of the label.
 */
export class Lassi {
  readonly mesh = new THREE.Group();

  constructor(scene: THREE.Scene) {
    const map = new THREE.TextureLoader().load(`${import.meta.env.BASE_URL}models/props/protein-lassi.jpg`);
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = 4;
    const box = new THREE.BoxGeometry(CARTON.width, CARTON.height, CARTON.depth);
    // BoxGeometry gives each face the whole picture; the sides are given the photo's right-hand edge instead (pink
    // at the top, green, then white, as the print runs round the corner), the ends a patch of its white
    const uv = box.attributes.uv as THREE.BufferAttribute;
    const strip = (face: number, u0: number, u1: number, v0: number, v1: number) => {
      for (let k = 0; k < 4; k++) {
        const i = face * 4 + k;
        uv.setXY(i, uv.getX(i) ? u1 : u0, uv.getY(i) ? v1 : v0);
      }
    };
    strip(0, 0.86, 0.93, 0.03, 0.97);
    strip(1, 0.86, 0.93, 0.03, 0.97);
    strip(2, 0.12, 0.3, 0.03, 0.08);
    strip(3, 0.12, 0.3, 0.03, 0.08);
    // laminated board: a soft sheen, not plastic
    const carton = new THREE.Mesh(box, new THREE.MeshStandardMaterial({ map, roughness: 0.42 }));
    const straw = new THREE.Mesh(
      // leaning out over the corner, away from the middle of the top
      new THREE.CylinderGeometry(0.0028, 0.0028, STRAW_LENGTH, 8).translate(0, STRAW_LENGTH / 2, 0).rotateZ(-STRAW_LEAN)
        .translate(STRAW_BASE.x, STRAW_BASE.y, 0),
      new THREE.MeshStandardMaterial({ color: 0xf3f0ea, roughness: 0.35 }),
    );
    carton.castShadow = straw.castShadow = true;
    this.mesh.add(carton, straw);
    this.mesh.visible = false;
    scene.add(this.mesh);
  }

  /** In the hand this frame at `at`, turned by `turn`; or put away. */
  hold(at: THREE.Vector3, turn: THREE.Quaternion, shown: boolean) {
    this.mesh.visible = shown;
    if (!shown) return;
    this.mesh.position.copy(at);
    this.mesh.quaternion.copy(turn);
  }
}
