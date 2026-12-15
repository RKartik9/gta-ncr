import * as THREE from 'three/webgpu';
import { builtinAOContext, float, luminance, mix, mrt, normalView, packNormalToRGB, pass, renderOutput, sample, saturation, screenUV, smoothstep, uniform, unpackRGBToNormal, vec3, vec4 } from 'three/tsl';
import { ssao } from 'three/addons/tsl/display/SSAONode.js';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { fxaa } from 'three/addons/tsl/display/FXAANode.js';
import { CSMShadowNode } from 'three/addons/csm/CSMShadowNode.js';
import { FixedClusteredLighting } from './clustered.ts';
import type { Quality } from '../config.ts';

export async function createRenderer(canvas: HTMLCanvasElement, quality: Quality, forceWebGL: boolean) {
  // WebGPU where the browser has it, WebGL 2 otherwise: same scene, same materials.
  const renderer = new THREE.WebGPURenderer({ canvas, antialias: false, forceWebGL, powerPreference: 'high-performance' });
  await renderer.init();
  stableBufferNames(renderer);
  stableBufferNamesGL(renderer);
  renderer.setPixelRatio(topRatio(quality));
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  // ACES gives the shoulder and mid-tone punch; the grade in createPipeline() puts back the saturation it eats.
  // (Neutral kept colours true but flat; AgX washed the city out to grey.) DayNight sets the exposure.
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.8;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  // Forward+ on WebGPU: plain point lights (headlight pools, far lamps) cost only where they reach, so there can be
  // dozens. Spots and the sun are lit as before. WebGL has no compute for it.
  if (!forceWebGL && backendName(renderer) === 'WebGPU') renderer.lighting = new FixedClusteredLighting(256, 32, 24, 32);
  compileInBackground(renderer);
  return renderer;
}

/**
 * The first time anything is drawn in a new way (a cell's walls, a car, a figure, any of them in the shadow pass)
 * the graphics driver compiles a pipeline for it, and three.js waits for that on the spot: the whole game froze for
 * a second or more each time, far longer on Windows, where every shader is compiled again for Direct3D. Here every
 * draw asks for its pipeline the way `compileAsync` does: the driver compiles it in the background and three.js
 * leaves that one object out of the picture until it is ready, a frame or two later.
 * ponytail: reaches into three.js internals (`_pipelines`, r186); recheck on a three.js upgrade.
 */
function compileInBackground(renderer: THREE.WebGPURenderer) {
  type Pipelines = { getForRender(o: unknown, promises: Promise<void>[] | null): unknown; updateForRender(o: unknown): void; _releasePipeline(p: unknown): void; _releaseProgram(p: unknown): void };
  const pipelines = (renderer as unknown as { _pipelines: Pipelines })._pipelines;
  // three.js only needs somewhere to put the promises; nobody waits on them
  const ignored: Promise<void>[] = [];
  pipelines.updateForRender = (renderObject) => {
    pipelines.getForRender(renderObject, ignored);
    ignored.length = 0;
  };
  // Once built, a pipeline is kept. three.js threw one away as soon as nothing drew with it, and built it again the
  // next time it was needed: a street gone and another like it come, and above all a mesh whose parts differ in side
  // (the traffic's canvas hoods on closed tubs), which the shadow pass draws part by part under one cache entry, so
  // it swapped between two pipelines, each thrown away and rebuilt, hundreds of times a second. On Windows Direct3D
  // compiles every one afresh, and that queue held each new street, car and figure back for seconds.
  // ponytail: never freed; a few hundred pipelines and their shader text, a few tens of MB at most.
  pipelines._releasePipeline = pipelines._releaseProgram = () => {};
}

/**
 * Keeps the frame rate up on a slow graphics card by trading sharpness for speed: when the card cannot keep up the
 * picture is rendered at a lower resolution, and it goes back up when there is headroom. Call once a frame with
 * the seconds since the last one and the milliseconds this page's own code took.
 * Every change of resolution rebuilds every render target (MSAA, bloom, shadows), which flashes the screen and
 * stalls a frame: so it changes rarely, in big steps, never above the preset, and never when the processor is
 * what is slow (a smaller picture does nothing for that but blur it).
 */
export function resolutionGovernor(renderer: THREE.WebGPURenderer, quality: Quality) {
  let top = topRatio(quality);
  let floor = Math.min(top, quality.minPixelRatio);
  let ratio = renderer.getPixelRatio();
  // a bigger window (or the game moved to the denser screen) lowers the ceiling at once; a smaller one raises it
  addEventListener('resize', () => {
    top = topRatio(quality);
    floor = Math.min(top, quality.minPixelRatio);
    if (ratio > top + 0.01) renderer.setPixelRatio((ratio = top));
  });
  let avg = 1 / 60, cpu = 0, timer = 0, hold = 5;
  return (dt: number, cpuMs: number) => {
    avg += (dt - avg) * 0.05;
    cpu += (cpuMs / 1000 - cpu) * 0.05;
    timer += dt;
    hold -= dt;
    if (timer < 2 || hold > 0) return;
    timer = 0;
    // the graphics card is the bottleneck when the frame takes well over what the page's code does
    const gpuBound = avg - cpu > 1 / 120;
    let next = ratio;
    if (avg > 1 / 50 && gpuBound) next = Math.max(floor, ratio - 0.25);
    else if (avg < 1 / 58) next = Math.min(top, ratio + 0.25);
    if (Math.abs(next - ratio) > 0.01) {
      // a while at the new size before it is judged again, so it never see-saws: short after a step down (a game
      // that is still too slow should not wait twenty seconds for the next), long after a step up
      hold = next < ratio ? 4 : 20;
      ratio = next;
      renderer.setPixelRatio(ratio);
    }
  };
}

/**
 * The WebGPU shader writer names a buffer it has no name for after the buffer's own id ("NodeBuffer_727155"), and
 * every skinned figure has a buffer of its own, its bones: so no two figures' shaders were the same text, each
 * copy of a person was a new pipeline for the graphics driver to compile (half a second to several seconds of the
 * picture frozen on this machine's card), however many of the same person had been drawn before. Here each
 * shader numbers its own unnamed buffers in the order it meets them, so the same figure writes the same shader.
 */
function stableBufferNames(renderer: THREE.WebGPURenderer) {
  type Builder = { getUniformFromNode(node: unknown, type: string, stage: string, name?: string | null): { name: string } };
  const backend = renderer.backend as unknown as { createNodeBuilder?: (object: THREE.Object3D, renderer: THREE.WebGPURenderer) => Builder };
  if (!(backend as { isWebGPUBackend?: boolean }).isWebGPUBackend || !backend.createNodeBuilder) return;
  const proto = Object.getPrototypeOf(backend.createNodeBuilder(new THREE.Object3D(), renderer)) as Builder;
  const own = proto.getUniformFromNode;
  const names = new WeakMap<object, Map<object, string>>();
  proto.getUniformFromNode = function (node, type, stage, name) {
    const uniform = own.call(this, node, type, stage, name);
    if (!name && /^NodeBuffer_\d+$/.test(uniform.name)) {
      let mine = names.get(this);
      if (!mine) names.set(this, (mine = new Map()));
      let stable = mine.get(uniform);
      if (stable === undefined) mine.set(uniform, (stable = `NodeBuffer_n${mine.size}`));
      uniform.name = stable;
    }
    return uniform;
  };
}

/**
 * The same for WebGL (Linux, and any browser without WebGPU), where it cost more still: every program is linked on
 * the browser's one graphics thread, a tenth of a second each on this machine's NVIDIA card, and the figures' bones
 * made some sixty of the hundred and seventy programs at the start. The GLSL writer puts the id in the block's name
 * ("NodeBuffer_795121") and in the array's ("buffer795121"), and WebGL finds a block by its name when the program is
 * set up (only then: after that each is bound by its place in the list). So a shader with one such buffer, which is
 * every skinned figure, has them renamed in its text, and is set up by that name. A shader with more is left as it
 * was: which of its blocks is which could not be told apart by order alone.
 * ponytail: reaches into three.js internals (`buildCode`, `_setupBindings`, r186); recheck on a three.js upgrade.
 */
function stableBufferNamesGL(renderer: THREE.WebGPURenderer) {
  type Builder = { buildCode(): void; vertexShader: string; fragmentShader: string };
  type Binding = { name: string; isUniformsGroup?: boolean; isUniformBuffer?: boolean; isSampledTexture?: boolean };
  type Backend = {
    isWebGLBackend?: boolean;
    gl: WebGL2RenderingContext;
    createNodeBuilder(object: THREE.Object3D, renderer: THREE.WebGPURenderer): Builder;
    _setupBindings(bindings: { bindings: Binding[] }[], program: WebGLProgram): void;
  };
  const backend = renderer.backend as unknown as Backend;
  if (!backend.isWebGLBackend) return;
  const proto = Object.getPrototypeOf(backend.createNodeBuilder(new THREE.Object3D(), renderer)) as Builder;
  const build = proto.buildCode;
  const only = (code: string) => {
    const ids = new Set(code.match(/\bNodeBuffer_\d+\b/g));
    return ids.size === 1 ? [...ids][0].slice('NodeBuffer_'.length) : null;
  };
  proto.buildCode = function () {
    build.call(this);
    const id = only(this.vertexShader + this.fragmentShader);
    if (id === null) return;
    const rename = (code: string) => code.replace(new RegExp(`\\bNodeBuffer_${id}\\b`, 'g'), 'NodeBuffer_n0').replace(new RegExp(`\\bbuffer${id}\\b`, 'g'), 'buffer_n0');
    this.vertexShader = rename(this.vertexShader);
    this.fragmentShader = rename(this.fragmentShader);
  };
  // three.js's own set-up, but the one id-named block is looked for by the name it was given above
  backend._setupBindings = function (bindings, program) {
    const gl = this.gl;
    const named = [...new Set(bindings.flatMap((g) => g.bindings).filter((b) => b.isUniformBuffer && /^NodeBuffer_\d+$/.test(b.name)))];
    let buffers = 0, textures = 0;
    for (const group of bindings) {
      for (const binding of group.bindings) {
        if (binding.isUniformsGroup || binding.isUniformBuffer) {
          const name = named.length === 1 && binding === named[0] ? 'NodeBuffer_n0' : binding.name;
          gl.uniformBlockBinding(program, gl.getUniformBlockIndex(program, name), buffers++);
        } else if (binding.isSampledTexture) {
          gl.uniform1i(gl.getUniformLocation(program, binding.name), textures++);
        }
      }
    }
  };
}

/** The render scale a preset starts at and never goes past: its own, but no more pixels than its budget. */
export function topRatio(quality: Quality) {
  const budget = Math.sqrt((quality.maxMegapixels * 1e6) / Math.max(1, window.innerWidth * window.innerHeight));
  return Math.max(0.5, Math.min(window.devicePixelRatio, quality.pixelRatio, budget));
}

export function backendName(renderer: THREE.WebGPURenderer) {
  return (renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend ? 'WebGPU' : 'WebGL 2';
}

/** Sun shadows. Cascades keep them crisp under the car and still present down the street. */
/** `lightDir` is where the light shines from; it moves with the time of day. */
export function setupShadows(sun: THREE.DirectionalLight, lightDir: THREE.Vector3, quality: Quality) {
  if (quality.shadowCascades < 1) return { follow: (_target: THREE.Vector3) => {}, refit: () => {} };
  sun.castShadow = true;
  sun.shadow.mapSize.set(quality.shadowMapSize, quality.shadowMapSize);
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.06;
  const c = sun.shadow.camera;
  c.near = 1;
  c.far = 1200;
  if (quality.shadowCascades > 1) {
    const csm = new CSMShadowNode(sun, { cascades: quality.shadowCascades, maxFar: quality.shadowFar, mode: 'practical', lightMargin: 250 });
    // The node picks up the camera itself on first use; setting it here would skip its own set-up.
    sun.shadow.shadowNode = csm;
    return {
      follow: (_target: THREE.Vector3) => {},
      // the cascades are only built on the first render; before that there is nothing to refit
      refit: () => {
        if (csm.mainFrustum) csm.updateFrustums();
      },
    };
  }
  const half = quality.shadowFar / 2;
  c.left = c.bottom = -half;
  c.right = c.top = half;
  c.updateProjectionMatrix();
  return {
    // one shadow map, kept centred on the car
    follow: (target: THREE.Vector3) => {
      sun.target.position.copy(target);
      sun.position.copy(target).addScaledVector(lightDir, 400);
    },
    refit: () => {},
  };
}

export function createPipeline(renderer: THREE.WebGPURenderer, scene: THREE.Scene, camera: THREE.Camera, quality: Quality) {
  const pipeline = new THREE.RenderPipeline(renderer);
  const scenePass = pass(scene, camera, { samples: quality.msaa });
  const prePassOf: { pass: ReturnType<typeof pass> | null } = { pass: null };

  if (quality.ambientOcclusion) {
    // Depth and normals first, so contact shadows can darken only the ambient light.
    const prePass = pass(scene, camera);
    prePass.transparent = false;
    prePass.setMRT(mrt({ output: packNormalToRGB(normalView) }));
    prePass.getTexture('output').type = THREE.UnsignedByteType;
    prePassOf.pass = prePass;
    const normals = sample((uv) => unpackRGBToNormal(prePass.getTextureNode().sample(uv)));
    const aoPass = ssao(prePass.getTextureNode('depth'), normals, camera);
    aoPass.radius.value = 1.4;
    aoPass.intensity.value = 1.6;
    aoPass.resolutionScale = 0.5;
    scenePass.contextNode = builtinAOContext(aoPass.getTextureNode().sample(screenUV).r);
  }

  const colour = scenePass.getTextureNode('output');
  // Bloom only on what is genuinely bright: the sun on chrome and glass, lamps, brake lights.
  const glow = quality.bloom ? bloom(colour, 0.07, 0.4, 2.2) : null;
  const lit = glow ? colour.add(glow) : colour;
  // Tone map and encode first, then grade on what the eye sees (after mrdoob's slop-newyork, MIT).
  const look = { contrast: uniform(0.1), saturation: uniform(1.08), warmth: uniform(1) };
  const graded = grade(renderOutput(lit), look);
  // No MSAA on low: FXAA smooths the edges for almost nothing.
  pipeline.outputNode = quality.msaa ? graded : fxaa(graded);
  pipeline.outputColorTransform = false;
  const passes = [scenePass, ...(prePassOf.pass ? [prePassOf.pass] : [])];
  const webGPU = backendName(renderer) === 'WebGPU';
  // three.js keys every shader by the render context it is drawn in, and a context by how deeply the render call is
  // nested: a pass draws inside the pipeline's render (two deep), compileAsync at the top. So nothing compile() built
  // was ever used, and each new street, landmark and figure was built again in the frame it first showed. Here each
  // render target remembers the depth it is really drawn at, and compiling for it asks for that context.
  // ponytail: reaches into three.js internals (`_renderContexts`, r186); recheck on a three.js upgrade.
  const contexts = (renderer as unknown as { _renderContexts: { get(target: object | null, mrt: unknown, depth?: number): unknown } })._renderContexts;
  const contextOf = contexts.get.bind(contexts);
  const depthOf = new WeakMap<object, number>();
  let compiling = false;
  contexts.get = (target, mrt, depth = 0) => {
    if (target && compiling) depth = depthOf.get(target) ?? depth;
    else if (target && depth >= 0) depthOf.set(target, depth);
    return contextOf(target, mrt, depth);
  };
  return {
    pipeline,
    /**
     * Builds the shaders `object` will be drawn with, in the background, before it is first seen. The renderer would
     * otherwise build each one in the middle of the frame that first shows it, a twentieth of a second or more each:
     * a new street of buildings or a car coming round the corner froze the picture. They are built for the passes
     * the scene is really drawn in (compileAsync on its own builds them for the screen, which nothing is drawn to
     * but the finished picture), and for everything in the object whether or not it is in view or shown just now.
     */
    async compile(object: THREE.Object3D) {
      // Not under WebGL (Linux, and any browser without WebGPU): there compileAsync waits a frame or more for each
      // object in turn, so a map cell waited many seconds to be shown, and the start of it builds every material in
      // the object at once, so the whole scene after the loading screen froze the game for nine seconds. Under WebGL
      // compileInBackground already keeps the driver's compiling out of the frame.
      if (!webGPU) return;
      const hidden: THREE.Object3D[] = [], culled: THREE.Object3D[] = [];
      object.traverse((o) => {
        // a mesh with nothing in it yet (the route line before there is a route) has no shader to build
        const geometry = (o as THREE.Mesh).geometry;
        if (!o.visible && (!geometry || geometry.attributes.position)) hidden.push(o);
        if (o.frustumCulled) culled.push(o);
      });
      for (const o of hidden) o.visible = true;
      for (const o of culled) o.frustumCulled = false;
      const target = renderer.getRenderTarget(), mrt = renderer.getMRT(), within = renderer.contextNode, waits: Promise<void>[] = [];
      compiling = true;
      try {
        for (const p of passes) {
          renderer.setRenderTarget(p.renderTarget);
          renderer.setMRT(p.getMRT());
          // a pass with a context of its own (the ambient occlusion) draws in it, made on its first frame
          renderer.contextNode = (p as unknown as { _contextNodeCache: { context: typeof within } | null })._contextNodeCache?.context ?? within;
          // the objects are gathered, and their builds begun, before the first await inside
          waits.push(renderer.compileAsync(object, camera, scene));
        }
      } finally {
        compiling = false;
        renderer.setRenderTarget(target);
        renderer.setMRT(mrt);
        renderer.contextNode = within;
        for (const o of hidden) o.visible = false;
        for (const o of culled) o.frustumCulled = true;
      }
      await Promise.all(waits);
    },
    /** night: 0 by day, 1 at night. Lamps and windows bloom at night without blowing out the daytime sun on glass. */
    setNight(night: number) {
      // nights a touch flatter and cooler, so lamps carry the colour rather than the grade
      look.contrast.value = 0.1 - 0.02 * night;
      look.warmth.value = 1 - night;
      if (!glow) return;
      glow.threshold.value = 2.2 - 1.4 * night;
      glow.strength.value = 0.07 + 0.18 * night;
    },
  };
}

/**
 * The colour grade, on display-encoded colour: cool shadows and warm highlights, a soft S-curve for contrast that
 * never clips, saturation plus vibrance (which lifts dull colours more than vivid ones), and a light vignette.
 */
function grade(input: ReturnType<typeof renderOutput>, look: { contrast: UniformNumber; saturation: UniformNumber; warmth: UniformNumber }) {
  const c = input.rgb;
  const l = luminance(c);
  // by day only a breath of warmth in the highlights: the sun is already warm, and more turned noon into evening
  const cool = vec3(0.985, 1, 1.02), warm = vec3(1.02, 1.003, 0.98);
  const split = mix(cool, mix(vec3(1), warm, look.warmth), smoothstep(0.2, 0.8, l));
  let o = c.mul(split).clamp(0, 1);
  o = mix(o, smoothstep(0, 1, o), look.contrast);
  o = saturation(o, look.saturation);
  const edge = smoothstep(0.35, 0.95, screenUV.sub(0.5).length().mul(1.4));
  return vec4(o.mul(float(1).sub(edge.mul(0.12))), 1);
}
type UniformNumber = ReturnType<typeof uniform<'float'>>;
