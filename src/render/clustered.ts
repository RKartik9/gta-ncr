import { ClusteredLighting } from 'three/addons/lighting/ClusteredLighting.js';
import { Fn, clamp, float, int, log, positionView, screenUV } from 'three/tsl';

/** the light grid's tiles across and down the screen, whatever its resolution */
const ACROSS = 48, DOWN = 27;

type Grid = {
  tileSize: number;
  zSlices: number;
  _bufferSize: unknown;
  _screenClusterIndex: unknown;
  _cameraNear: ReturnType<typeof float>;
  _cameraFar: ReturnType<typeof float>;
  create(width: number, height: number): void;
  updateProgram(renderer: unknown): void;
  setSize(width: number, height: number): unknown;
};

/**
 * Forward+ clustered lighting (three's add-on) with a light grid that does not depend on the size of the picture.
 * The add-on builds its grid to the drawing buffer, a tile every 32 pixels, and builds it again whenever that
 * changes; the grid's size is written into every lit material's shader, so each time it changed (the resolution
 * governor stepping, a window resized) every material in the city was compiled again: frozen for several seconds.
 * Here the grid is ACROSS by DOWN tiles over the whole screen at any resolution, found from where on the screen a
 * pixel is rather than which pixel it is, and built once.
 */
export class FixedClusteredLighting extends ClusteredLighting {
  createNode(lights = []) {
    const node = super.createNode(lights) as unknown as Grid;
    const create = node.create.bind(node);
    const build = () => {
      if (node._bufferSize !== null) return;
      create(ACROSS * node.tileSize, DOWN * node.tileSize);
      const slices = node.zSlices;
      node._screenClusterIndex = Fn(() => {
        const x = clamp(screenUV.x.mul(ACROSS).floor(), 0, ACROSS - 1), y = clamp(screenUV.y.mul(DOWN).floor(), 0, DOWN - 1);
        const slice = log(positionView.z.negate().div(node._cameraNear)).mul(float(1).div(log(node._cameraFar.div(node._cameraNear)))).mul(slices);
        const z = clamp(slice.floor(), 0, slices - 1);
        return int(x).add(int(y).mul(ACROSS)).add(int(z).mul(ACROSS * DOWN));
      })().toVar();
    };
    node.updateProgram = build;
    node.setSize = () => node;
    return node as unknown as ReturnType<ClusteredLighting['createNode']>;
  }
}
