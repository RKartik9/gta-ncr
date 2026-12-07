import * as THREE from 'three/webgpu';
import RAPIER from '@dimforge/rapier3d-compat';
import { CITY, QUALITY_NAMES, type QualityName, detectGpu, pickQuality, query, saveQuality, savedQuality } from './config.ts';
import { type Progress, clearProgress, loadProgress, saveProgress } from './save.ts';
import { ClusteredLighting } from 'three/addons/lighting/ClusteredLighting.js';
import { backendName, createPipeline, createRenderer, resolutionGovernor, setupShadows } from './render/renderer.ts';
import { DayNight, onNight } from './render/sky.ts';
import { TyreFx } from './render/tyreFx.ts';
import { setAnisotropy } from './render/textures.ts';
import { type Grid, type Tile, deckHeight, loadJson, nearestRoad, offRoadInWater } from './world/tile.ts';
import { RoadGraph } from './world/route.ts';
import { Gps } from './world/gps.ts';
import { BigMap } from './hud/bigmap.ts';
import { ROAD_HEIGHT, buildBasePlane, hasPavement, isMajor, isStreet } from './world/ground.ts';
import { LampLights } from './world/props.ts';
import { STEP, createPhysics, stepWorld } from './world/physics.ts';
import { Streamer } from './world/streamer.ts';
import { Traffic } from './world/traffic.ts';
import { Pedestrians } from './world/pedestrians.ts';
import { setSpeaker } from './hud/shouts.ts';
import { buildLandmarks, neighbourhood } from './world/landmarks.ts';
import { HOME, buildHome, homeBay } from './world/home.ts';
import { CARS, type CarSpec, axleHeight, restLength, rideHeight } from './vehicle/cars.ts';
import { loadGarage, loadImported, setupImporter } from './vehicle/garage.ts';
import { seatRider } from './vehicle/rider.ts';
import { CarLamps, type CarModel, buildCodedCar, buildHatchback } from './vehicle/carModel.ts';
import { loadGltfCar } from './vehicle/gltfCar.ts';
import { Vehicle } from './vehicle/vehicle.ts';
import { Keyboard } from './vehicle/input.ts';
import { CAMERA_MODES, CameraDirector, type CameraMode } from './camera/director.ts';
import { Hud, chooseStart, hideLoading, setLoading } from './hud/hud.ts';
import { Sound } from './audio/sound.ts';
import { Music } from './audio/music.ts';
import { Phone } from './phone/phone.ts';
import { type CarRef, Combat, PLAYER_HEIGHT } from './character/combat.ts';

const RESUME = 'delhi-drive:resume';
/** physics steps a frame may catch up at most: a slow frame that is made up with five steps of the whole world makes the next one slow too, and the picture locks up; past three the game slows down instead */
const MAX_STEPS = 3;

async function boot() {
  const gpu = detectGpu();
  const quality = pickQuality(gpu);
  if (CITY === 'mumbai') {
    // its own title and pictures: the Sea Link, Marine Drive and the Gateway, taken in the game
    document.title = 'Namaste Bombay · drive from Bandra to Colaba in your browser';
    document.querySelector('#loading h1')!.innerHTML = 'Namaste<br><span>Bombay</span>';
    document.getElementById('brand')!.textContent = 'Namaste Bombay';
    for (const a of document.querySelectorAll('#loading .cities a')) a.classList.toggle('active', (a as HTMLElement).dataset.city === CITY);
    document.querySelectorAll<HTMLElement>('#loading .panel i').forEach((el, k) => {
      el.style.backgroundImage = `url(loading/mumbai-${['sealink', 'marine-drive', 'gateway'][k]}.jpg)`;
    });
  }
  // Saved progress, unless the address asks for a particular start (?x=&z=) or a clean one (?fresh).
  const stored = query.has('x') || query.has('fresh') ? null : loadProgress();
  // The title screen asks: carry on, or a new game. An address that says how to start (any ?option, as the dev
  // tools use) is not asked, nor is the reload that only changes the graphics preset.
  let resuming = false;
  try {
    resuming = !!sessionStorage.getItem(RESUME);
    sessionStorage.removeItem(RESUME);
  } catch {
    // storage blocked: there is nothing saved to resume either
  }
  // ?city= only says which map: the title screen still asks
  const asked = [...query.keys()].every((k) => k === 'city') && !resuming;
  const saved = !asked || (await chooseStart(!!stored)) ? stored : null;
  const canvas = document.getElementById('view') as HTMLCanvasElement;

  // every road in the city: the GPS, the big map and the traffic need it, and so does each map cell, to keep
  // its trees and poles off roads that belong to the cell next door. Fetched while the renderer starts.
  const area = CITY === 'mumbai' ? 'mumbai' : 'central';
  const overviewLoad = loadJson<Tile>(`${area}/overview`);
  // which car to start in; its model is fetched while the city is built
  const garageLoad = loadGarage().then(() => Math.max(0, CARS.findIndex((c) => c.id === (query.get('car') ?? saved?.car))));
  setLoading('Starting the renderer…', false, 0.05);
  const renderer = await createRenderer(canvas, quality, query.has('gl'));
  setAnisotropy(Math.min(quality.anisotropy, renderer.getMaxAnisotropy()));

  setLoading(`Loading the map of ${CITY === 'mumbai' ? 'South Bombay' : 'central Delhi'}…`, false, 0.12);
  const grid = await loadJson<Grid>(`${area}/index`);
  const all = await overviewLoad;
  // no Connaught Place here: nothing is a Georgian block and no flag flies
  if (!grid.plaza) grid.plaza = [Infinity, Infinity];
  const plaza = grid.plaza;

  const scene = new THREE.Scene();
  const director = new CameraDirector(canvas);
  const camera = director.camera;
  // ?time=22 starts at night; ?speed= is game hours per real second (0 freezes the clock)
  const daynight = new DayNight(scene, renderer, Number(query.get('time') ?? saved?.hour ?? 16), Number(query.get('speed') ?? 1 / 60), quality.fog, quality.drawDistance);
  if (saved && !query.has('time')) daynight.running = saved.clockRunning;
  const sun = daynight.sun;
  scene.add(buildBasePlane(grid.bounds));
  const world = await createPhysics(grid.bounds);
  buildLandmarks(scene, world, all.roads);
  const home = buildHome(scene, world);

  // Cars load once and are kept, so switching back is instant.
  const models = new Map<string, Promise<CarModel>>();
  const hud = new Hud(grid.attribution, (mode) => setCamera(mode), () => void switchCar());
  // with clustered lighting (WebGPU) point lights are cheap: the street lamps and headlights further out light the road too
  const clustered = renderer.lighting instanceof ClusteredLighting;
  const lampLights = new LampLights(scene, [], quality.lampLights, clustered ? 24 : 0);
  // in the scene from the start, so its shaders are built behind the loading screen
  const traffic = new Traffic(scene, world, quality.traffic, quality.drawDistance, clustered ? Math.round(quality.traffic / 2) : 0);
  const tyreFx = new TyreFx(scene, quality.name === 'low' ? 80 : 160);
  // Bombay's pavements are far busier than Delhi's
  const pedestrians = new Pedestrians(scene, world, Math.round(quality.pedestrians * (CITY === 'mumbai' ? 1.8 : 1)));
  // everything on foot: getting out of the car, the fights, the stick on the boot
  const combat = new Combat(scene, world, pedestrians, traffic, quality.fighters, {
    sound: (kind, strength, distance, voice) => sound.thump(kind, strength, distance, voice),
    shake: (amount) => director.shake(amount),
    hurt: (amount) => hud.flash(amount),
    pulledOut: () => setFoot(true),
    entered: () => setFoot(false),
    recoil: (pitch, yaw) => director.recoil(pitch, yaw),
    say: (text) => hud.say(text),
    rumble: (strength, ms) => keys.rumble(strength, ms),
    fade: (on) => hud.fade(on),
  });
  const streamer = new Streamer(grid, area, all.roads, scene, world, quality.treeDensity, quality.drawDistance, quality.detailDistance, quality.buildingDistance);
  let booting = true, built = 0;
  streamer.onChange = (added, removed) => {
    if (added && booting) setLoading(`Building the city… ${++built} blocks of ${CITY === 'mumbai' ? 'Bombay' : 'Delhi'}`, false, 0.18 + Math.min(0.7, built * 0.07));
    if (added) hud.addCell(added.key, added.tile);
    if (removed) hud.removeCell(removed);
    lampLights.heads = streamer.lampHeads;
  };
  const getModel = (spec: CarSpec) => {
    let p = models.get(spec.id);
    if (!p) {
      p = !spec.model && !spec.imported ? Promise.resolve(buildCodedCar(spec)) : (spec.imported ? loadImported(spec) : loadGltfCar(spec)).catch((err) => {
        console.warn(`Could not load the ${spec.name} model, using the stand-in hatchback`, err);
        hud.say(`${spec.name} model missing: using the stand-in`);
        return spec.imported ? buildCodedCar(spec) : buildHatchback();
      });
      p = p.then(seatRider);
      models.set(spec.id, p);
    }
    return p;
  };
  void garageLoad.then((i) => getModel(CARS[i]));
  // ponytail: only the next car in the V cycle is fetched ahead; the rest load when asked for
  const prefetchNext = () => void getModel(CARS[(carIndex + 1) % CARS.length]);

  // Start on the Inner Circle, facing the way its one-way traffic runs; ?x=&z= starts anywhere on the map.
  // (in Mumbai: on the Sea Link out of Bandra, heading for Worli)
  const [homeX, homeZ] = CITY === 'delhi' ? [plaza[0] + 120, plaza[1] + 150] : grid.spawn;
  const startX = Number(query.get('x') ?? saved?.x ?? homeX), startZ = Number(query.get('z') ?? saved?.z ?? homeZ);
  setLoading('Building the city…');
  await streamer.update(startX, startZ);
  const spawnAt = (x: number, z: number) => {
    const tiles = streamer.tiles;
    const hit = nearestRoad(tiles, x, z, (r) => r.name === 'Inner Circle' && query.get('x') === null) ?? nearestRoad(tiles, x, z, isStreet) ?? nearestRoad(tiles, x, z);
    return hit ? { x: hit.x, z: hit.z, heading: hit.heading } : { x, z, heading: 0 };
  };
  // back exactly where the car was left, or on a road near the asked-for spot
  const start = saved ? { x: saved.x, z: saved.z, heading: saved.heading } : spawnAt(startX, startZ);
  booting = false;
  streamer.budget.ms = 4; // from here on the car is being driven: building takes only a sliver of each frame
  streamer.budget.worst = 0;
  streamer.cull(start.x, start.z);
  if (query.has('h')) start.heading = THREE.MathUtils.degToRad(Number(query.get('h')));

  setLoading('Bringing the car round…', false, 0.92);
  let carIndex = await garageLoad;
  setupImporter(() => model.spec);
  let model = await getModel(CARS[carIndex]);
  // a car saved (or started) on a flyover or the Sea Link is set down on its deck
  let vehicle = new Vehicle(world, model.spec, start.x, start.z, start.heading, deckHeight(streamer.tiles, start.x, start.z));
  scene.add(model.group);
  hud.setCar(model.spec.name, model.spec.credit ?? '');
  /** The car as the people on foot know it: where its doors and its boot are, and the road it stands on. */
  const carRef = (): CarRef => {
    const v = vehicle, m = model;
    return {
      group: m.group, spec: m.spec, body: v.body, bike: !!m.lean,
      get ground() {
        return Math.max(0, v.body.translation().y - rideHeight(m.spec) - 0.02);
      },
      get heading() {
        return v.heading;
      },
    };
  };
  combat.setCar(carRef());

  // The cars not being driven stand where they were left: at first each in its own bay of the carport at home
  // (CARS index = bay), filled once the player comes near. Each has a collider of its own, made once and moved.
  const parkedCars = new Map<number, CarModel>();
  const parkedSolid = new Map<number, RAPIER.Collider>();
  function park(i: number, m: CarModel, x: number, z: number, heading: number, ground = 0) {
    const s = m.spec;
    m.group.position.set(x, ground + rideHeight(s) + ROAD_HEIGHT, z);
    m.group.quaternion.set(0, Math.sin(heading / 2), 0, Math.cos(heading / 2));
    if (m.rider) m.rider.visible = false;
    if (m.lean) m.lean.rotation.z = 0;
    m.setBraking(false);
    m.setLights(false);
    if (!m.group.parent) scene.add(m.group);
    let c = parkedSolid.get(i);
    if (!c) parkedSolid.set(i, (c = world.createCollider(RAPIER.ColliderDesc.cuboid(s.width / 2, s.height / 2, s.length / 2))));
    c.setTranslation({ x, y: ground + s.height / 2, z });
    c.setRotation({ x: 0, y: Math.sin(heading / 2), z: 0, w: Math.cos(heading / 2) });
    c.setEnabled(true);
    parkedCars.set(i, m);
  }
  let garageFilled = false;
  function fillGarage() {
    garageFilled = true;
    CARS.forEach((spec, i) => {
      if (i >= 6) return; // ponytail: six bays; a seventh car still comes round on V
      void getModel(spec).then(async (m) => {
        await compile(m.group);
        // it may have been taken out, or be standing elsewhere, by the time it has loaded
        if (i === carIndex || parkedCars.has(i)) return;
        const b = homeBay(i, m.spec.length);
        park(i, m, b.x, b.z, b.heading);
      });
    });
  }
  /** The parked car whose side the player is standing at, if any: measured as combat.canEnter measures. */
  function parkedBeside() {
    if (!combat.onFoot || combat.player.state !== 'move') return -1;
    const p = combat.player.pos;
    for (const [i, m] of parkedCars) {
      const c = m.group.position, dx = p.x - c.x, dz = p.z - c.z;
      const h = 2 * Math.atan2(m.group.quaternion.y, m.group.quaternion.w);
      const along = dx * Math.sin(h) + dz * Math.cos(h), across = dx * Math.cos(h) - dz * Math.sin(h);
      if (Math.abs(along) < m.spec.length / 2 + 0.4 && Math.abs(across) < m.spec.width / 2 + 1.3) return i;
    }
    return -1;
  }

  let switching = false;
  async function switchCar() {
    if (switching) return;
    if (combat.onFoot) {
      // on foot the same button ducks out of the way
      combat.dodge(keys.foot(), director.facing);
      return;
    }
    await changeCar((carIndex + 1) % CARS.length);
  }
  /**
   * Into car `next`. With `take`, it is a parked one the player is on foot beside: they walk to its door, and the
   * car they came in stays where they left it. Without (V at the wheel), `next` is brought round to where the car
   * is and the old one goes home to its bay (or away, in a city with no home).
   */
  async function changeCar(next: number, take = false) {
    if (switching) return;
    switching = true;
    const waiting = parkedCars.get(next);
    if (!waiting) {
      // Say so straight away: the model may still be loading, and its shaders are readied before the swap, so the
      // game keeps running (and the toast shows) instead of stalling on the first frame with the new car.
      hud.say(`Bringing the ${CARS[next].name} round…`);
    }
    const incoming = waiting ?? (await getModel(CARS[next]));
    if (!waiting) await compile(incoming.group);
    const p = vehicle.body.translation();
    const heading = vehicle.heading;
    // the road under the old car (a flyover deck, or the ground below one), for the new one to stand on
    const ground = Math.max(0, p.y - rideHeight(model.spec) - 0.3);
    const there = waiting && take ? { x: waiting.group.position.x, z: waiting.group.position.z, heading: 2 * Math.atan2(waiting.group.quaternion.y, waiting.group.quaternion.w) } : null;
    vehicle.dispose();
    if (waiting) {
      parkedCars.delete(next);
      parkedSolid.get(next)!.setEnabled(false);
    }
    if (take) park(carIndex, model, p.x, p.z, heading, ground);
    else if (HOME && carIndex < 6) {
      const b = homeBay(carIndex, model.spec.length);
      park(carIndex, model, b.x, b.z, b.heading);
    } else scene.remove(model.group);
    carIndex = next;
    model = incoming;
    if (!model.group.parent) scene.add(model.group);
    vehicle = there ? new Vehicle(world, model.spec, there.x, there.z, there.heading, 0) : new Vehicle(world, model.spec, p.x, p.z, heading, ground);
    combat.setCar(carRef());
    tyreFx.reset();
    carLamps.attach(model);
    readPose(current);
    previous.p.copy(current.p);
    previous.q.copy(current.q);
    if (!take) director.cut();
    hud.setCar(model.spec.name, model.spec.credit ?? '');
    hud.say(model.spec.name);
    sound.setCar(model.spec);
    switching = false;
    prefetchNext();
  }

  const shadows = setupShadows(sun, daynight.lightDir, quality);
  director.onLensChange = shadows.refit;
  const { pipeline, setNight, compile } = createPipeline(renderer, scene, camera, quality);
  streamer.prepare = compile;
  onNight(setNight);

  // Headlights: on by themselves after dusk; L overrides until the next dusk or dawn.
  const carLamps = new CarLamps(quality.headlightShadow);
  carLamps.attach(model);
  let headlights: boolean | null = saved?.headlights ?? null;
  let wasDark = false;
  /** seconds the car has lain on its side or roof; the way back is told once it has come to rest there */
  let overTime = 0;

  function setCamera(mode: CameraMode) {
    director.setMode(mode);
    hud.setCamera(mode);
  }
  const wanted = (query.get('cam') ?? saved?.camera ?? null) as CameraMode | null;
  setCamera(wanted && CAMERA_MODES.includes(wanted) ? wanted : 'chase');

  function resetCar() {
    if (combat.onFoot) return;
    const p = vehicle.body.translation();
    const hit = nearestRoad(streamer.tiles, p.x, p.z, (r) => isStreet(r) && !r.elev) ?? nearestRoad(streamer.tiles, p.x, p.z, (r) => !r.elev);
    if (!hit) return;
    // keep the way the car was facing rather than snapping it round to the way the road was drawn
    const along = Math.cos(hit.heading - vehicle.heading) >= 0 ? hit.heading : hit.heading + Math.PI;
    vehicle.place(hit.x, hit.z, along);
    tyreFx.reset();
    readPose(current);
    previous.p.copy(current.p);
    previous.q.copy(current.q);
    director.cut();
  }

  const sound = new Sound();
  const earAhead = new THREE.Vector3(), aimDir = new THREE.Vector3();
  /** the figures' meshes still to be drawn once out of sight (see the frame loop); null when there are none */
  let warmQueue: THREE.Object3D[] | null = null;
  sound.setCar(model.spec);
  const music = new Music();
  music.resumeOnGesture();

  const keys = new Keyboard();
  keys.on('KeyC', () => {
    if (combat.onFoot) return;
    director.next();
    hud.setCamera(director.mode);
  });
  // at the wheel the number keys pick a camera; on foot, 1 is fists, 2 the M416 and 3 the AKM
  CAMERA_MODES.forEach((mode, i) => keys.on(`Digit${i + 1}`, () => (combat.onFoot ? i < 3 && combat.equip(([null, 'm416', 'akm'] as const)[i]) : setCamera(mode))));
  // Out of the car and back in. On foot the camera goes over the player's shoulder and the mouse is theirs to look and hit with.
  const setFoot = (on: boolean) => {
    director.setOnFoot(on, vehicle.heading);
    hud.setOnFoot(on);
  };
  keys.on('KeyF', () => {
    if (hud.menuOpen || bigmap.open) return;
    const beside = combat.onFoot && !combat.canEnter ? parkedBeside() : -1;
    if (beside >= 0) void changeCar(beside, true).then(() => combat.enter());
    else if (combat.onFoot) combat.enter();
    else if (Math.abs(vehicle.speed) > 2) hud.say('Stop first');
    else if (combat.exit()) setFoot(true);
  });
  keys.on('KeyE', () => combat.interact());
  keys.on('KeyJ', () => combat.attack());
  keys.on('KeyQ', () => combat.kick());
  // talking to people on the pavement
  keys.on('KeyG', () => combat.talk('greet'));
  keys.on('KeyB', () => combat.talk('compliment'));
  keys.on('KeyZ', () => combat.talk('ask'));
  keys.on('KeyX', () => combat.talk('insult'));
  // the emote: a carton of protein lassi
  keys.on('KeyU', () => combat.drink());
  // K: he talks big (blocking is the right mouse button)
  keys.on('KeyK', () => combat.quip('lilbro'));
  keys.on('Mouse1', () => combat.kick());
  keys.on('Space', () => combat.dodge(keys.foot(), director.facing));
  keys.on('Mouse0', () => !hud.menuOpen && !bigmap.open && combat.attack());
  // Esc gives the mouse back (the browser sees to that), and the game pauses as it does for Esc at the wheel.
  document.addEventListener('pointerlockchange', () => {
    if (!document.pointerLockElement && combat.onFoot && !hud.menuOpen && !bigmap.open && !phone.isOpen) hud.toggleMenu(true);
  });
  keys.on('KeyV', () => void switchCar());
  // GPS: the big map (M) sets a waypoint; the route is worked out over every road once the overview is in.
  const gps = new Gps(scene);
  if (saved?.waypoint) gps.waypoint = saved.waypoint; // routed as soon as the road graph is in
  const bigmap = new BigMap(grid);
  /** where the player is: at the wheel, or wherever they have walked to */
  const carPos = () => (combat.onFoot ? combat.player.pos : model.group.position);
  bigmap.onWaypoint = (p) => {
    gps.set(p, carPos());
    hud.say(p ? (gps.ready ? 'Waypoint set' : 'Waypoint set: working out the route…') : 'Waypoint cleared');
  };
  gps.setGraph(new RoadGraph(all.roads), carPos());
  traffic.setRoads(all.roads.filter((r) => isStreet(r) && !r.elev), all.signals, carPos().x, carPos().z);
  pedestrians.setRoads(all.roads.filter(hasPavement));
  traffic.walkers = pedestrians.positions;
  pedestrians.vehicles = traffic.positions;
  traffic.onHonk = (x, z, kind, pitch) => sound.honk(x, z, kind, pitch);
  setSpeaker((file, rate, x, z, cut) => sound.speak(file, rate, x, z, cut));
  bigmap.setTiles([all]);
  const toggleMap = (open = !bigmap.open) => {
    if (open) hud.toggleMenu(false);
    bigmap.toggle(open, carPos());
    if (open && document.pointerLockElement) document.exitPointerLock();
  };
  keys.on('KeyM', () => toggleMap());

  // The phone (P): it comes out over the game, which carries on behind it. Its torch is a real light, put in the
  // scene now and left at nothing: a light added later would have every material's shader built again.
  const torch = new THREE.SpotLight(0xfff2dc, 0, 45, 0.5, 0.6, 1.4);
  scene.add(torch, torch.target);
  let torchLevel = 0, torchFlash = false;
  const torchDir = new THREE.Vector3();
  const phone = new Phone(document.getElementById('phone')!, {
    torch: (level, flash = false) => {
      torchLevel = level;
      torchFlash = flash;
    },
    openMap: () => {
      phone.toggle(false);
      toggleMap(true);
    },
    quietRadio: () => music.stop(),
    place: () => neighbourhood(carPos().x, carPos().z),
    where: () => {
      // metres east and south of the map's origin, back to degrees
      const p = carPos(), o = grid.origin;
      const lat = o.lat - p.z / 111_320;
      return { lat, lon: o.lon + p.x / (111_320 * Math.cos((lat * Math.PI) / 180)) };
    },
  });
  // the mouse is wanted for the phone's screen: on foot it is let go, and a click on the game no longer takes it back
  phone.onToggle = (open) => {
    // out, the phone takes every key, as in GTA: the car and the fists wait until it is put away
    keys.capture(open ? (code) => phone.key(code) : null);
    director.holdMouse = !open;
    if (open && document.pointerLockElement) document.exitPointerLock();
  };
  keys.on('KeyP', () => !hud.menuOpen && !bigmap.open && phone.toggle());
  // on the map, the controller's face buttons work the waypoint instead of the car
  keys.on('PadA', () => bigmap.open && bigmap.pickCentre());
  keys.on('KeyR', () => (bigmap.open ? toggleMap(false) : combat.onFoot ? (combat.weapon ? combat.reload() : combat.kick()) : resetCar()));
  // held: the horn, read each frame. On foot it is the controller's X, which takes the stick and puts it back.
  keys.on('KeyH', () => (bigmap.open ? bigmap.onWaypoint(null) : combat.interact()));
  keys.on('KeyN', () => {
    daynight.toggle();
    headlights = null;
    hud.say(daynight.night > 0.5 ? 'Night' : 'Day');
  });
  keys.on('KeyT', () => {
    daynight.running = !daynight.running;
    hud.say(daynight.running ? 'Time running' : 'Time paused');
  });
  keys.on('Escape', () => (bigmap.open ? toggleMap(false) : hud.toggleMenu()));
  keys.onPadChange = (name) => {
    console.info(name ? `[controller] connected: ${name}` : '[controller] disconnected');
    hud.say(name ? `Controller connected: ${name}` : 'Controller disconnected');
  };
  // Browsers hide controllers from plain-http pages other than localhost (a phone or PC opening the dev server by IP).
  if (!window.isSecureContext) {
    console.warn(`[controller] blocked: ${location.origin} is not a secure page; controllers need https:// or localhost`);
    document.getElementById('hint')!.classList.add('warn');
    document.getElementById('hint')!.innerHTML = `<b>Controllers are blocked on this address</b> (${location.host}). Open the game over https:// or on localhost to use one.`;
  }
  document.getElementById('build')!.textContent = `Build ${__BUILD__}`;
  const padReport = document.getElementById('pad-report')!;
  setInterval(() => {
    if (hud.menuOpen) padReport.textContent = keys.padReport();
  }, 100);
  hud.bindTime(() => daynight.hour, (h) => {
    daynight.hour = h;
    headlights = null;
  });
  keys.on('KeyL', () => {
    headlights = !carLamps.on;
    hud.say(headlights ? 'Headlights on' : 'Headlights off');
  });

  window.addEventListener('resize', () => {
    renderer.setSize(window.innerWidth, window.innerHeight, false);
    director.resize();
  });

  // Physics runs at a fixed 60 Hz; the picture blends between the last two steps, so it stays smooth at any refresh rate.
  const previous = { p: new THREE.Vector3(), q: new THREE.Quaternion() };
  const current = { p: new THREE.Vector3(), q: new THREE.Quaternion() };
  function readPose(into: typeof current) {
    const t = vehicle.body.translation(), r = vehicle.body.rotation();
    into.p.set(t.x, t.y, t.z);
    into.q.set(r.x, r.y, r.z, r.w);
  }
  readPose(current);
  readPose(previous);

  const axle = new THREE.Vector3(-1, 0, 0);
  // `cpu` is the part of each frame this page's own code takes (physics, and telling the graphics card what to
  // draw); the rest of the frame is the graphics card drawing it, or waiting for the screen.
  const perf = { fps: 0, ms: 0, worst: 0, frames: 0, time: 0, peak: 0, drawCalls: 0, triangles: 0, cpu: 0, busy: 0 };
  let last = performance.now();
  let lag = 0;
  /** the last place the car stood on land or road, where it is held if it runs into the water */
  const dry = new THREE.Vector2(start.x, start.z);
  /** the same for the player on foot */
  const dryFoot = new THREE.Vector3(start.x, 0, start.z);
  /** the car while the player is out of it: left where it stands with the handbrake on */
  const PARKED = { throttle: 0, steer: 0, handbrake: true };
  let roadTimer = 0;
  let firstFrame = true;
  let wasHonking = false;

  const governor = resolutionGovernor(renderer, quality);

  // Save progress every few seconds, and whenever the tab is hidden or closed.
  const snapshot = (): Progress => {
    const p = model.group.position;
    return {
      car: model.spec.id, x: +p.x.toFixed(2), z: +p.z.toFixed(2), heading: vehicle.heading, camera: director.mode,
      hour: daynight.hour, clockRunning: daynight.running, waypoint: gps.waypoint, headlights,
    };
  };
  let saving = true;
  const save = () => saving && saveProgress(snapshot());
  setInterval(save, 5000);
  document.addEventListener('visibilitychange', () => document.hidden && save());
  window.addEventListener('pagehide', save);

  // Menu: graphics quality (applied by reloading, which keeps your place) and starting over.
  const qualityRow = document.getElementById('quality-row')!;
  const chosen = savedQuality();
  for (const q of ['auto', ...QUALITY_NAMES] as (QualityName | 'auto')[]) {
    const b = document.createElement('button');
    b.textContent = q === 'auto' ? `Auto (${quality.name})` : q[0].toUpperCase() + q.slice(1);
    b.classList.toggle('active', q === chosen);
    b.addEventListener('click', () => {
      saveQuality(q);
      save();
      try {
        sessionStorage.setItem(RESUME, '1');
      } catch {
        // storage blocked: the title screen will ask
      }
      const url = new URL(location.href);
      url.searchParams.delete('q');
      location.replace(url);
    });
    qualityRow.append(b);
  }
  // Menu: which graphics card the browser is drawing on, and what to do when it is the wrong one.
  const otherCard = gpu.kind === 'integrated' && /Windows/.test(navigator.userAgent);
  const gpuAdvice =
    gpu.kind === 'software' ? 'No graphics card is in use: the browser is drawing on the processor, which is very slow. Turn on hardware (graphics) acceleration in the browser settings and restart it.'
    : otherCard ? 'This is the small graphics chip built into the processor. If this computer also has an NVIDIA or AMD card, Windows is keeping the browser off it: follow the steps below. A web page cannot make that choice itself.'
    : gpu.kind === 'integrated' ? 'This is the small graphics chip built into the processor, so the game starts on the Low preset.'
    : 'The game asks the browser for the fastest graphics card, and this is the one it was given.';
  document.getElementById('gpu-name')!.textContent = gpu.name || 'The browser will not say';
  document.getElementById('gpu-hint')!.textContent = gpuAdvice;
  // The steps themselves, for anyone on a computer: they are the same whichever card is in use now.
  const ua = navigator.userAgent;
  const os = /Windows/.test(ua) ? 'windows' : /Mac OS X/.test(ua) && !matchMedia('(pointer: coarse)').matches ? 'mac' : /Linux/.test(ua) && !/Android/.test(ua) ? 'linux' : null;
  if (os) {
    const [browser, exe] =
      'brave' in navigator ? ['Brave', 'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe']
      : /Edg\//.test(ua) ? ['Edge', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe']
      : /OPR\//.test(ua) ? ['Opera', '%LocalAppData%\\Programs\\Opera\\opera.exe']
      : /Firefox\//.test(ua) ? ['Firefox', 'C:\\Program Files\\Mozilla Firefox\\firefox.exe']
      : ['Chrome', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'];
    const intro: Record<string, string> = {
      windows: 'For laptops and PCs with two graphics cards (a built-in one and an NVIDIA or AMD one). Windows gives browsers the slow one unless told otherwise. With only one card there is nothing to change.',
      mac: 'For MacBooks with two graphics cards (older Intel models). Macs with Apple chips have one, and there is nothing to change.',
      linux: 'For laptops with two graphics cards (a built-in one and an NVIDIA or AMD one).',
    };
    const steps: Record<string, string[]> = {
      windows: [
        'Open Windows <b>Settings › System › Display › Graphics</b>.',
        `If ${browser} is not in the list of apps, choose <b>Add desktop app</b> (or <b>Browse</b>) and pick <code>${exe}</code>`,
        `Click ${browser} in the list, then <b>Options</b> (or the <b>GPU preference</b> menu), choose <b>High performance</b> and save.`,
        `Close every ${browser} window and open it again. The change only takes effect on a fresh start.`,
        'Come back to this menu: the card named above should now be the NVIDIA or AMD one. Then set the preset to Auto.',
        'On a laptop, plug in the charger: many slow the graphics card down on battery.',
      ],
      mac: [
        'Open <b>System Settings › Battery › Options</b> (older macOS: System Preferences › Battery).',
        'Turn <b>Automatic graphics switching</b> off.',
        `Quit ${browser} completely (Cmd+Q) and open it again.`,
        'Come back to this menu and check the card named above.',
      ],
      linux: [
        `Close every ${browser} window.`,
        `Start ${browser} on the fast card. NVIDIA: <code>__NV_PRIME_RENDER_OFFLOAD=1 __GLX_VENDOR_LIBRARY_NAME=nvidia ${browser.toLowerCase()}</code> · AMD: <code>DRI_PRIME=1 ${browser.toLowerCase()}</code> (the command name may differ on your system).`,
        'Come back to this menu and check the card named above.',
      ],
    };
    const box = document.getElementById('gpu-steps') as HTMLDetailsElement;
    document.getElementById('gpu-steps-intro')!.textContent = intro[os];
    document.getElementById('gpu-steps-list')!.innerHTML = steps[os].map((t) => `<li>${t}</li>`).join('');
    box.hidden = false;
    box.open = otherCard; // already open for the people who most likely need it
  }

  document.getElementById('start-over')!.addEventListener('click', () => {
    saving = false;
    clearProgress();
    location.replace(location.pathname);
  });

  // Menu: music from a YouTube link, and the effects volume.
  const musicUrl = document.getElementById('music-url') as HTMLInputElement;
  const musicStatus = document.getElementById('music-status')!;
  const musicVolume = document.getElementById('music-volume') as HTMLInputElement;
  const sfxVolume = document.getElementById('sfx-volume') as HTMLInputElement;
  musicUrl.value = music.url;
  musicVolume.value = String(music.volume);
  sfxVolume.value = String(Math.round(sound.volume * 100));
  music.onStatus = (t) => (musicStatus.textContent = t);
  document.getElementById('music-form')!.addEventListener('submit', (e) => {
    e.preventDefault();
    musicUrl.blur();
    void music.play(musicUrl.value);
  });
  document.getElementById('music-stop')!.addEventListener('click', () => music.stop());
  musicVolume.addEventListener('input', () => music.setVolume(Number(musicVolume.value)));
  sfxVolume.addEventListener('input', () => sound.setVolume(Number(sfxVolume.value) / 100));

  // The car drawn once with its lights off and once with them on, behind the loading screen: the first draw builds
  // its shaders (half a second or more). Other cars are fetched later and readied in switchCar.
  setLoading('Getting the cars ready…', false, 0.96);
  {
    const here = model;
    const ahead = new THREE.Vector3();
    camera.getWorldDirection(ahead);
    for (const spec of CARS) {
      if (spec.id !== here.spec.id) continue;
      const m = await getModel(spec);
      scene.remove(model.group);
      scene.add(m.group);
      m.group.position.copy(camera.position).addScaledVector(ahead, 10);
      const culled: THREE.Object3D[] = [];
      m.group.traverse((o) => o.frustumCulled && culled.push(o));
      for (const o of culled) o.frustumCulled = false; // drawn in every pass, shadows included, wherever it is
      model = m;
      carLamps.attach(m);
      for (const on of [false, true]) {
        carLamps.set(on, on);
        pipeline.render();
        await new Promise(requestAnimationFrame);
      }
      for (const o of culled) o.frustumCulled = true;
    }
    scene.remove(model.group);
    model = here;
    scene.add(model.group);
    carLamps.attach(model);
    carLamps.set(false, false);
  }
  renderer.setAnimationLoop((now: number) => {
    const began = performance.now();
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;

    keys.poll();
    // right stick looks round, at about the speed of a brisk mouse drag
    if (keys.look.x || keys.look.y) director.turn(keys.look.x * dt * 700, keys.look.y * dt * 500);
    const speedBefore = vehicle.speed;
    const paused = hud.menuOpen || bigmap.open;
    lag += paused ? 0 : dt; // the Esc menu and the map pause the game
    if (bigmap.open) bigmap.steer(dt, keys.raw.x, keys.raw.y, keys.raw.rt, keys.raw.lt);
    const foot = combat.onFoot;
    const input = foot ? PARKED : keys.drive();
    let steps = 0;
    while (lag >= STEP && steps < MAX_STEPS) {
      previous.p.copy(current.p);
      previous.q.copy(current.q);
      vehicle.update(input, STEP);
      // the traffic keeps clear of the player, wherever they are
      const pv = foot ? combat.velocity : vehicle.body.linvel(), at = foot ? combat.player.pos : current.p;
      traffic.step(STEP, at.x, at.z, pv.x, pv.z);
      combat.step(STEP);
      stepWorld(world);
      combat.afterStep();
      readPose(current);
      // the sea is not a road: a car that runs off the land (or off the Sea Link) is stopped at the water's edge
      if (offRoadInWater(streamer.tiles, current.p.x, current.p.z)) {
        vehicle.place(dry.x, dry.y, vehicle.heading, deckHeight(streamer.tiles, dry.x, dry.y));
        tyreFx.reset();
        readPose(current);
        previous.p.copy(current.p);
      } else dry.set(current.p.x, current.p.z);
      lag -= STEP;
      steps++;
    }
    if (steps === MAX_STEPS) lag = 0;
    if (foot) {
      // nobody walks into the sea either
      const p = combat.player.pos;
      if (offRoadInWater(streamer.tiles, p.x, p.z)) combat.putPlayer(dryFoot.x, dryFoot.y, dryFoot.z);
      else if (combat.player.standing) dryFoot.copy(p);
    }
    // a sudden loss of speed is a hit: shake the controller in proportion
    const jolt = Math.abs(vehicle.speed - speedBefore);
    if (steps && jolt > 2.5) {
      keys.rumble(jolt / 12, 120 + jolt * 15);
      sound.crash(jolt);
    }
    sound.setPaused(paused);
    const honking = !bigmap.open && !foot && keys.held('KeyH');
    sound.setHorn(honking);
    if (honking && !wasHonking) {
      // the car in front makes way, people in the road hurry out of it
      const fx = Math.sin(vehicle.heading), fz = Math.cos(vehicle.heading);
      traffic.hornFrom(current.p.x, current.p.z, fx, fz);
      pedestrians.hornFrom(current.p.x, current.p.z, fx, fz);
    }
    wasHonking = honking;
    // tyres at their limit come through the controller as a light buzz, the anti-lock as a harder one
    if (steps && (vehicle.skid > 0.2 || vehicle.abs)) keys.rumble(Math.max(vehicle.skid * 0.35, vehicle.abs ? 0.3 : 0), 60);
    sound.update(dt, vehicle.speed, vehicle.wheelSpeed, input.throttle, vehicle.skid, foot ? combat.player.pos.distanceTo(current.p) : 0);
    camera.getWorldDirection(earAhead);
    sound.listen(dt, camera.position.x, camera.position.y, camera.position.z, earAhead.x, earAhead.z);
    sound.traffic(dt, traffic.positions);
    tyreFx.update(paused ? 0 : dt, vehicle, !!model.lean);
    streamer.sync();
    {
      // the people on the pavement: a car that runs one down feels it
      const lv = vehicle.body.linvel(), p = current.p;
      pedestrians.playerOnFoot = combat.onFoot;
      pedestrians.playerArmed = combat.onFoot && !!combat.weapon;
      const struck = pedestrians.update(paused ? 0 : dt, p.x, p.z, lv.x, lv.z, carPos().x, carPos().z);
      if (struck) {
        sound.crash(struck * 0.4);
        keys.rumble(0.4, 150);
      }
    }
    const blend = lag / STEP;
    model.group.position.lerpVectors(previous.p, current.p, blend);
    model.group.position.y += ROAD_HEIGHT;
    model.group.quaternion.slerpQuaternions(previous.q, current.q, blend);
    if (foot) {
      // the rifle: rounds go down the middle of the screen; the right button brings it up to the eye
      camera.getWorldDirection(aimDir);
      combat.trigger(!paused && !hud.menuOpen && !bigmap.open && keys.held('Mouse0'), camera.position, aimDir, paused ? 0 : dt);
      director.aiming = !!combat.weapon && keys.held('Mouse2');
    }
    combat.update(paused ? 0 : dt, blend, keys.foot(), director.facing);
    // cars stop for anyone on foot in their lane: the people on the pavement, and whoever is out here fighting
    traffic.walkers = combat.obstacles.length ? [...pedestrians.positions, ...combat.obstacles] : pedestrians.positions;
    const here = carPos(), facing = foot ? director.facing : vehicle.heading;
    const beside = !combat.prompt && !switching ? parkedBeside() : -1;
    hud.setPrompt(paused ? '' : beside >= 0 ? `F|drive the ${CARS[beside].name}` : combat.prompt);
    home?.update(paused ? 0 : dt, here.x, here.z);
    if (HOME && !garageFilled && Math.hypot(here.x - HOME.x, here.z - HOME.z) < 600) fillGarage();
    if (foot) {
      hud.setHealth(combat.player.health / 100);
      hud.setHurt(paused ? 0 : dt, combat.player.health / 100);
    } else hud.setHurt(dt, 1);
    // where the car was left, for the maps
    const parked = foot ? { x: current.p.x, z: current.p.z, heading: vehicle.heading } : null;
    hud.setCarDistance(parked && Math.hypot(parked.x - here.x, parked.z - here.z));
    streamer.cull(here.x, here.z);

    const spec = model.spec;
    model.wheels.forEach((w, i) => {
      const n = w.follows ?? i;
      const length = vehicle.controller.wheelSuspensionLength(n) ?? restLength(spec);
      w.pivot.position.y = axleHeight(spec) - length + w.lift;
      // a bike's front wheel is held by a fork that is part of the body: it leans, and does not turn on its own
      w.pivot.rotation.y = model.lean ? 0 : (vehicle.controller.wheelSteering(n) ?? 0);
      w.spin.quaternion.setFromAxisAngle(axle, vehicle.wheelAngle[n]);
    });
    if (model.lean) {
      // a bike is leant into the corner by as much as would balance it
      // and laid over into a donut, where it is turning fast but hardly moving
      const turning = vehicle.body.angvel().y, sliding = Math.max(vehicle.wheelSlide[2], vehicle.wheelSlide[3]);
      const into = THREE.MathUtils.clamp(-Math.atan((vehicle.speed * turning) / 9.81) - THREE.MathUtils.clamp(turning * 0.18, -0.5, 0.5) * sliding, -0.8, 0.8);
      model.lean.rotation.z += (into - model.lean.rotation.z) * Math.min(1, dt * 12);
    }
    if (model.rider) model.rider.visible = !foot && director.mode !== 'cockpit';
    model.setBraking(vehicle.braking);
    if (!paused && vehicle.isFlipped && Math.abs(vehicle.speed) < 2) {
      const before = overTime;
      overTime += dt;
      if (before < 1.5 && overTime >= 1.5) hud.say('Rolled it. Press R (B on a controller) to get back on the road', 5000);
    } else if (!vehicle.isFlipped) overTime = 0;

    daynight.update(paused ? 0 : dt);
    if (gps.update(paused ? 0 : dt, here)) hud.say('You have arrived');
    hud.setWaypointDistance(gps.waypoint ? gps.length : null);
    if (bigmap.open) bigmap.render(here, facing, gps.route, gps.waypoint, gps.length, parked);
    const dark = daynight.night > 0.5;
    if (dark !== wasDark) {
      wasDark = dark;
      headlights = null;
    }
    carLamps.set(headlights ?? dark, vehicle.braking);
    traffic.setLights(dark);
    lampLights.update(dt, here);

    if (foot) director.updateOnFoot(dt, here, PLAYER_HEIGHT, (from, dir, reach) => combat.sight(from, dir, reach));
    else director.update(dt, model.group, vehicle, spec);
    shadows.follow(here);
    daynight.follow(camera.position);
    hud.update(vehicle.speed, here.x, here.z, facing, gps.route, gps.waypoint, parked);

    roadTimer -= dt;
    if (roadTimer <= 0) {
      roadTimer = 0.6;
      const p = here;
      const hit = nearestRoad(streamer.tiles, p.x, p.z, (r) => !!r.name && (isMajor(r) || isStreet(r)));
      void streamer.update(p.x, p.z);
      hud.setRegion(neighbourhood(p.x, p.z));
      hud.setRoad(hit && hit.distance < 25 ? hit.road.name! : '');
    }

    // the torch shines from the player's chest on foot, from the camera at the wheel, the way the camera looks
    // a camera flash lights the whole picture, far and bright enough to show by day; the torch is a narrow beam
    torch.intensity = torchLevel * (torchFlash ? 2400 : 320);
    torch.angle = torchFlash ? 1.2 : 0.5;
    torch.penumbra = torchFlash ? 1 : 0.6;
    torch.distance = torchFlash ? 90 : 45;
    if (torchLevel > 0) {
      camera.getWorldDirection(torchDir);
      if (foot) torch.position.set(here.x, here.y + 1.35, here.z).addScaledVector(torchDir, 0.35);
      else torch.position.copy(camera.position);
      torch.target.position.copy(torch.position).addScaledVector(torchDir, 12);
    }
    // compileAsync makes the main pass's shaders, not the shadow's or the ambient occlusion's: the figures and the
    // rifles are drawn for real, a thousandth of their size in front of the camera, so the first time the player gets
    // out is not a stall. One more mesh each frame, then the rifles: all at once it froze the game for most of a second.
    // out of the car before it is done: the figures may be needed now, whole
    if (warmQueue && combat.onFoot) for (const m of warmQueue.splice(0)) m.visible = true;
    const warmNext = warmQueue && !combat.onFoot ? (warmQueue.shift() ?? 'rifles') : null;
    if (warmNext) {
      camera.getWorldDirection(aimDir);
      combat.warm.position.copy(camera.position).addScaledVector(aimDir, 5);
      combat.warm.scale.setScalar(0.001);
      scene.add(combat.warm);
      if (warmNext === 'rifles') combat.armoury.warm(combat.warm.position);
      else warmNext.visible = true;
    }
    pipeline.render();
    // the phone's camera reads the frame just drawn, before the browser shows it and clears it
    phone.frame(canvas);
    if (warmNext === 'rifles') {
      scene.remove(combat.warm);
      combat.armoury.warm(null);
      warmQueue = null;
    }
    governor(dt, performance.now() - began);

    if (firstFrame) {
      firstFrame = false;
      // The starting cells were streamed in before `streamer.prepare` was set, and the landmarks and the home are not
      // the streamer's at all: their shaders were built in the frame each first came into view, India Gate, a tomb, a
      // street of walls, a stall each (a twentieth of a second and more on a small laptop). Built here, once a frame
      // has been drawn: before it the lamps and headlights are not yet lit, and shaders built for a different set of
      // lights are not the ones the frames use. Nobody waits for it: three.js builds them a slice at a time, and
      // waiting for the graphics driver to finish them all held the loading screen half a minute on High.
      hideLoading();
      void Promise.all([compile(scene), streamer.readyAll()]).catch((err) => console.warn('Scene shaders not readied', err));
      prefetchNext();
      // the people who can be fought, drawn once out of sight: nobody waits for shaders at the first punch
      void combat.ready.then(() => compile(combat.warm)).then(() => {
        const meshes: THREE.Object3D[] = [];
        combat.warm.traverse((o) => (o as THREE.Mesh).isMesh && o.visible && meshes.push(o));
        for (const m of meshes) m.visible = false;
        warmQueue = meshes;
      }).catch((err) => console.warn('Figures not readied', err));
      if (gpu.kind === 'software' || otherCard) hud.say(`Drawing on ${gpu.name}: slow graphics. Esc › Graphics says how to use a faster card.`, 9000);
    }
    perf.frames++;
    perf.time += dt;
    perf.peak = Math.max(perf.peak, dt);
    perf.busy += performance.now() - began;
    if (perf.time >= 0.5) {
      perf.fps = perf.frames / perf.time;
      perf.ms = (perf.time / perf.frames) * 1000;
      perf.worst = perf.peak * 1000;
      perf.cpu = perf.busy / perf.frames;
      perf.frames = perf.time = perf.peak = perf.busy = 0;
      perf.drawCalls = renderer.info.render.drawCalls;
      perf.triangles = renderer.info.render.triangles;
      hud.setStats(
        `<b>${perf.fps.toFixed(0)}</b> fps  ${perf.ms.toFixed(1)} ms  worst ${perf.worst.toFixed(0)} ms  (game code ${perf.cpu.toFixed(1)} ms)\n` +
          `${gpu.name || 'unknown graphics card'}\n` +
          `${backendName(renderer)} · ${quality.name} · ${renderer.domElement.width}×${renderer.domElement.height}\n` +
          `${perf.drawCalls} draws · ${(perf.triangles / 1000).toFixed(0)}k tris`,
      );
    }
  });

  // Handles for the browser console and for automated checks.
  Object.assign(window, {
    game: {
      perf,
      grid,
      streamer,
      traffic,
      pedestrians,
      combat,
      phone,
      debug: { THREE, scene, sun, renderer, camera, director },
      get vehicle() {
        return vehicle;
      },
      get car() {
        return model.spec.id;
      },
      setCamera,
      daynight,
      gps,
      waypoint: (x: number, z: number) => bigmap.onWaypoint([x, z]),
      toggleMap,
      switchCar,
      place: (x: number, z: number, headingDeg: number) => {
        void streamer.update(x, z);
        vehicle.place(x, z, THREE.MathUtils.degToRad(headingDeg), deckHeight(streamer.tiles, x, z));
        readPose(current);
        readPose(previous);
        director.cut();
      },
      state: () => {
        const p = vehicle.body.translation();
        return {
          onFoot: combat.onFoot, health: Math.round(combat.player.health),
          car: model.spec.id, camera: director.mode, x: +p.x.toFixed(2), y: +p.y.toFixed(2), z: +p.z.toFixed(2),
          hour: +daynight.hour.toFixed(2), night: +daynight.night.toFixed(2),
          heading: +THREE.MathUtils.radToDeg(vehicle.heading).toFixed(1), kmh: +(vehicle.speed * 3.6).toFixed(1), flipped: vehicle.isFlipped,
          fps: +perf.fps.toFixed(1), ms: +perf.ms.toFixed(2), cpuMs: +perf.cpu.toFixed(2), backend: backendName(renderer), gpu: gpu.name, quality: quality.name,
          drawCalls: perf.drawCalls, triangles: perf.triangles, cells: streamer.cells.size, buildings: streamer.tiles.reduce((n, t) => n + t.buildings.length, 0), knocked: streamer.awake,
        };
      },
    },
  });
}

boot().catch((err) => {
  console.error(err);
  setLoading(`Could not start: ${err instanceof Error ? err.message : String(err)}`, true);
});
