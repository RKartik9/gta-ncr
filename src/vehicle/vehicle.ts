import RAPIER from '@dimforge/rapier3d-compat';
import { type CarSpec, axleHeight, rideHeight } from './cars.ts';
import { TYRE_GROUPS } from '../world/physics.ts';

export interface DriveInput {
  /** -1 (brake / reverse) to 1 (accelerate) */
  throttle: number;
  /** -1 (right) to 1 (left) */
  steer: number;
  handbrake: boolean;
  /** accelerate and brake held together: the rear tyres let go and the car slides on the throttle */
  drift?: boolean;
}

/** Chassis-space wheel order: front-left, front-right, rear-left, rear-right. Forward is +z, so left is +x. */
export function wheelLayout(c: CarSpec) {
  return [
    { x: c.track, z: c.axleFront, front: true },
    { x: -c.track, z: c.axleFront, front: true },
    { x: c.track, z: c.axleRear, front: false },
    { x: -c.track, z: c.axleRear, front: false },
  ];
}

type Vec = { x: number; y: number; z: number };

const G = 9.81;
/** A tyre grips hardest when it is slipping a little: about 11% faster or slower than the road, or 7.5 degrees off its heading. */
const PEAK_RATIO = 0.11;
const PEAK_ANGLE = Math.tan((7.5 * Math.PI) / 180);
/** Share of its peak grip a tyre keeps once it is sliding outright. */
const SLIDE = 0.8;
/** Below this road speed (m/s) slip is measured against this speed instead, or it would blow up as the car stops. */
const CRAWL = 1.5;
/** A wheel is so much lighter than the car that it needs smaller time steps of its own. */
const SUBSTEPS = 4;
/** kg m2: a wheel and tyre, and what the engine and gearbox add to the wheels they turn. */
const WHEEL_INERTIA = 1.4, DRIVE_INERTIA = 2.4;
/** N m of torque a limited-slip differential passes across for each rad/s its two sides differ by. */
const LIMITED_SLIP = 90;
/** g of extra stopping on the brake pedal, on top of what the tyres manage: real cars stop at about 1 g, which feels slow on a screen.
 * It pulls on the body, not the tyres, so it cannot lock a wheel or roll a tall car over. */
const BRAKE_ASSIST = 1.3;
/** m/s at which the steering lock has come halfway down to its high-speed limit. Raise to keep more lock at speed. */
const LOCK_FADE = 38;
/** Share of their sideways grip the rear tyres keep in a power slide (accelerate and brake held together). Lower slides more. */
const DRIFT_GRIP = 0.45;
/** Slide angle (radians) past which the rear tyres get their grip back, so a drift holds an angle rather than spinning. */
const DRIFT_ANGLE = 0.9;
/** How hard the car is turned back in line with where it is going after a slide (rad/s of turn per radian of slide). */
const DRIFT_RECOVERY = 3;
/** In a power slide the engine pushes the rear tyres with this many times what they can grip with, whatever the car: they spin. */
const DRIFT_SPIN = 1.6;
/** m/s the spinning rear tyres are let run faster than the road: standing still, and at speed, where more would leave no grip to hold the slide with. */
const DRIFT_OVERSPEED = 16, DRIFT_OVERSPEED_FAST = 12;
/** m/s by which the front brakes have let go: under it both pedals hold the nose while the tail smokes (a burnout) or swings round it (a donut). */
const DRIFT_LOCK_FADE = 8;
/** g with which the front brakes hold the car still in a burnout. */
const DRIFT_HOLD = 1.6;
/** rad/s a donut turns at, and the most the car is let turn in any power slide. */
const DRIFT_TURN = 2.8, DRIFT_TURN_MAX = 3.5;

/** A bike's most lean, radians (about 39 degrees, 0.8 g of turn): a little inside where the tyres let go, so it carves rather than slides. */
const BIKE_LEAN = 0.68;
/** rad/s a rider can tip a bike in or pick it up: from upright to full lean in about a third of a second. */
const BIKE_ROLL = 2.2;

/** Grip against slip, both as a share of their peak: rises to 1 at 1, then eases down to SLIDE. */
const tyreCurve = (s: number) => (s < 1 ? s * (2 - s) : SLIDE + (1 - SLIDE) / (1 + ((s - 1) / 2) ** 2));
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const approach = (v: number, to: number, step: number) => v + clamp(to - v, -step, step);
const dot = (a: Vec, b: Vec) => a.x * b.x + a.y * b.y + a.z * b.z;
/** Vector (x, y, z) turned by quaternion q. */
function turn(q: { x: number; y: number; z: number; w: number }, x: number, y: number, z: number): Vec {
  const tx = 2 * (q.y * z - q.z * y), ty = 2 * (q.z * x - q.x * z), tz = 2 * (q.x * y - q.y * x);
  return { x: x + q.w * tx + q.y * tz - q.z * ty, y: y + q.w * ty + q.z * tx - q.x * tz, z: z + q.w * tz + q.x * ty - q.y * tx };
}

/**
 * The car. Rapier holds the body up on four sprung wheels; the tyres are worked out here.
 * Each wheel turns at its own speed, driven by the engine and slowed by its brake, and pushes on the road by how
 * much it is slipping over it. So a wheel can spin under power or lock under the brake, a sliding tyre grips
 * less than a rolling one, and hard braking or cornering shifts the car's weight onto the tyres that then do the work.
 */
export class Vehicle {
  readonly spec: CarSpec;
  readonly body: RAPIER.RigidBody;
  readonly controller: RAPIER.DynamicRayCastVehicleController;
  steer = 0;
  braking = false;
  /** how hard the tyres are sliding: 0 gripping, 1 howling. For the tyre sound and the controller's rumble. */
  skid = 0;
  /** the anti-lock brakes are letting a wheel go this step */
  abs = false;
  /** how far each wheel has turned about its axle, radians: a locked wheel stops, a spinning one races */
  readonly wheelAngle = [0, 0, 0, 0];
  /** speed of the driven wheels' tread, m/s: what the engine is turning at, which is not the car's speed when they spin */
  wheelSpeed = 0;
  /** angle between where the nose points and where the car is going, radians, positive when it slides to its left */
  drift = 0;
  /** how hard each tyre is sliding over the road, 0 to 1: for the smoke and the marks it leaves */
  readonly wheelSlide = [0, 0, 0, 0];
  /** where each tyre stands on the road, or null for one in the air */
  readonly wheelContact: (Vec | null)[] = [null, null, null, null];
  private spin = [0, 0, 0, 0];
  /** how far each tyre is off its heading, as a share of the angle where it grips hardest; from the last step */
  private slip = [0, 0, 0, 0];
  /** the handbrake has thrown the car into a slide: stability control stands back until it is straight again */
  private loose = false;
  /** 0 to 1: how far into a power slide the car is; eased so the tail goes and comes back smoothly */
  private driftHold = 0;
  /** seconds left in which a just-finished power slide is straightened out */
  private recover = 0;
  private cut = 0;
  private gas = 0;
  private brake = 0;
  private reverse = false;
  private world: RAPIER.World;
  /** a bike: it is steered by leaning it over, not by turning the bars */
  private readonly bike: boolean;
  /** how far the rider has the bike leant over, radians, positive into a turn to the left */
  private bikeLean = 0;

  /** `ground` is the height of the road under (x, z): above 0 on a flyover or the Sea Link. */
  constructor(world: RAPIER.World, spec: CarSpec, x: number, z: number, heading: number, ground = 0) {
    this.world = world;
    this.spec = spec;
    this.bike = !!spec.imported?.bike;
    // The tyres and the air do the slowing down; damping here is only to settle a car tumbling through the air.
    const desc = RAPIER.RigidBodyDesc.dynamic().setCanSleep(false).setAngularDamping(0.12).setLinearDamping(0).setCcdEnabled(true);
    this.body = world.createRigidBody(desc);

    const ride = rideHeight(spec);
    const halfH = ((spec.height - spec.groundClearance) / 2) * 0.82;
    const m = spec.mass * 0.7;
    // A car is not a brick: its bumpers, sills and roof are rounded. With rounded edges a car that slides sideways
    // into something low is lifted over it and goes over, and one already rolling keeps rolling rather than
    // stopping dead on a flat side; with square ones it would just stop. Steel and glass on tarmac grip about 0.5.
    const edge = Math.min(0.25, halfH * 0.5);
    const collider = RAPIER.ColliderDesc.roundCuboid(spec.width / 2 - edge, halfH - edge, spec.length / 2 - edge, edge)
      .setTranslation(0, spec.groundClearance + halfH - ride, 0)
      .setFriction(0.5)
      .setRestitution(0.1)
      // The centre of mass is where the real car's is: a tall car leans, and goes over if it is thrown about.
      .setMassProperties(
        spec.mass,
        { x: 0, y: spec.centreOfMass - ride, z: spec.axleRear + spec.weightFront * (spec.axleFront - spec.axleRear) },
        { x: (m * (spec.height ** 2 + spec.length ** 2)) / 12, y: (m * (spec.width ** 2 + spec.length ** 2)) / 12, z: (m * (spec.width ** 2 + spec.height ** 2)) / 12 },
        { x: 0, y: 0, z: 0, w: 1 },
      );
    world.createCollider(collider, this.body);

    // Solid tyres, standing where the wheels sit at rest. The suspension's rays carry the car on the road and
    // these pass through it (TYRE_GROUPS); they are what strikes a kerb, a post or another car side-on. A car
    // sliding sideways whose tyres catch on something is tripped and goes over, which is how nearly every real
    // rollover starts. They add no weight: the body's mass and balance are set above.
    const axis = { x: 0, y: 0, z: Math.SQRT1_2, w: Math.SQRT1_2 };
    for (const w of wheelLayout(spec)) {
      world.createCollider(
        RAPIER.ColliderDesc.cylinder(spec.wheelRadius * 0.38, spec.wheelRadius)
          .setTranslation(w.x, spec.wheelRadius - ride, w.z)
          .setRotation(axis)
          .setDensity(0)
          .setFriction(0.9)
          .setRestitution(0.2)
          .setCollisionGroups(TYRE_GROUPS),
        this.body,
      );
    }

    this.controller = world.createVehicleController(this.body);
    this.controller.indexUpAxis = 1;
    this.controller.setIndexForwardAxis = 2;
    wheelLayout(spec).forEach((w, n) => {
      this.controller.addWheel({ x: w.x, y: axleHeight(spec), z: w.z }, { x: 0, y: -1, z: 0 }, { x: -1, y: 0, z: 0 }, spec.suspensionRest, spec.wheelRadius);
      this.controller.setWheelSuspensionStiffness(n, spec.suspensionStiffness);
      this.controller.setWheelSuspensionCompression(n, 0.55 * Math.sqrt(spec.suspensionStiffness));
      this.controller.setWheelSuspensionRelaxation(n, 0.72 * Math.sqrt(spec.suspensionStiffness));
      this.controller.setWheelMaxSuspensionTravel(n, spec.suspensionRest * 0.85);
      this.controller.setWheelMaxSuspensionForce(n, spec.mass * 28);
      // Rapier's own tyres are switched off: it does the springs, `update` does the grip.
      this.controller.setWheelFrictionSlip(n, 0);
    });
    this.place(x, z, heading, ground);
  }

  dispose() {
    this.world.removeVehicleController(this.controller);
    this.world.removeRigidBody(this.body);
  }

  place(x: number, z: number, heading: number, ground = 0) {
    this.body.setTranslation({ x, y: ground + rideHeight(this.spec) + 0.05, z }, true);
    this.body.setRotation({ x: 0, y: Math.sin(heading / 2), z: 0, w: Math.cos(heading / 2) }, true);
    this.body.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.body.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this.steer = this.gas = this.brake = this.skid = this.drift = this.wheelSpeed = this.cut = this.driftHold = this.recover = this.bikeLean = 0;
    this.loose = false;
    this.slip.fill(0);
    this.wheelSlide.fill(0);
    this.wheelContact.fill(null);
    this.spin.fill(0);
  }

  /** Signed speed along the car's nose, metres per second. */
  get speed(): number {
    const v = this.body.linvel();
    const q = this.body.rotation();
    // third column of the rotation matrix: the chassis +z axis in world space
    const fx = 2 * (q.x * q.z + q.w * q.y);
    const fy = 2 * (q.y * q.z - q.w * q.x);
    const fz = 1 - 2 * (q.x * q.x + q.y * q.y);
    return v.x * fx + v.y * fy + v.z * fz;
  }

  get heading(): number {
    const q = this.body.rotation();
    return Math.atan2(2 * (q.x * q.z + q.w * q.y), 1 - 2 * (q.x * q.x + q.y * q.y));
  }

  update(input: DriveInput, dt: number) {
    const c = this.spec, body = this.body, ctl = this.controller;
    const q = body.rotation(), vel = body.linvel();
    const up = turn(q, 0, 1, 0), nose = turn(q, 0, 0, 1), left = turn(q, 1, 0, 0);
    const v = dot(vel, nose), sideways = dot(vel, left);

    // Pedals. The same control brakes when the car is rolling the other way, and drives once it has stopped.
    let gas = 0, brake = 0;
    // (a car rolling backwards is braked first; one already sliding that has swung right round stays in the slide)
    const drifting = !!input.drift && (v > -0.8 || this.driftHold > 0.5);
    if (drifting) {
      // power slide: throttle on, the front brakes holding the nose at low speed, and the stability control stood back (below)
      [gas, this.reverse] = [Math.max(input.throttle, 0.6), false];
    } else if (input.throttle > 0) {
      if (v < -0.8) brake = input.throttle;
      else [gas, this.reverse] = [input.throttle, false];
    } else if (input.throttle < 0) {
      if (v > 0.8) brake = -input.throttle;
      else [gas, this.reverse] = [-input.throttle, true];
    }
    // A foot takes a moment to press a pedal; a key does not. Without this every touch of a key is a stamp.
    this.gas = approach(this.gas, gas, (gas > this.gas ? 5 : 10) * dt);
    this.brake = approach(this.brake, brake, (brake > this.brake ? 6 : 14) * dt);
    this.braking = this.brake > 0.05 || input.handbrake;

    // Steering. Less lock at speed, so a held arrow key does not spin the car out. In a slide the wheels are
    // let run towards the way the car is going, as a real car's do when the wheel is let slip through the hands:
    // steering then works from there, which is what makes a slide catchable.
    // Backing up is not a slide: read as one (tail first is 180 degrees of it) the wheels were thrown from lock to
    // lock and the chase camera swung from side to side.
    this.drift = Math.hypot(v, sideways) > 4 && !(this.reverse && v < 0) ? Math.atan2(sideways, v) : 0;
    const sliding = clamp((Math.abs(this.drift) - 0.05) / 0.12, 0, 1);
    // let go of the pedals and the rear tyres bite again at once, and the stability control is back to catch it
    this.driftHold = approach(this.driftHold, drifting ? 1 : 0, (drifting ? 4 : 8) * dt);
    const hold = this.driftHold, pace = Math.hypot(v, sideways);
    // 1 standing still, 0 once the car is under way: how far the front brakes are on in a power slide
    const slow = hold * clamp(1 - pace / DRIFT_LOCK_FADE, 0, 1);
    // 0 at donut speeds, where the car may turn right round; 1 at speed, where the slide is held to DRIFT_ANGLE
    const fast = clamp((pace - 6) / 6, 0, 1);
    const beyond = fast * (Math.abs(this.drift) - DRIFT_ANGLE);
    if (input.handbrake) this.loose = true;
    else if (Math.abs(this.drift) < 0.05) this.loose = false;
    // At speed the lock comes down to just past the angle where the tyres grip hardest: any more only scrubs them.
    // A power slide has all of it, and less of the wheels running to where the car is going: the driver decides.
    const least = Math.atan(PEAK_ANGLE) * 1.2;
    const lock = least + (c.maxSteer - least) * (hold + (1 - hold) / (1 + (Math.abs(v) / LOCK_FADE) ** 1.6));
    const target = clamp(input.steer * lock + this.drift * (0.8 - 0.4 * hold * (1 - fast)) * sliding, -c.maxSteer, c.maxSteer);
    // and it goes on more gently, but comes back to catch a slide as fast as ever
    const rate = (input.steer === 0 || sliding > 0 || hold > 0 ? 4 : 4.2 / (1 + Math.abs(v) / 40)) * dt;
    // A bike turns because it leans: the rider tips it over, as fast as a body can, and the bars then sit at just
    // the angle that holds that lean at this speed (the turn that balances it, g tan(lean) / v, over the wheelbase).
    // So the turn comes on and goes off with the lean, it never asks the tyres for more than they hold, and at
    // speed the bars hardly move. Walking pace, reversing, a handbrake turn or a power slide steer as a car does.
    if (this.bike) {
      this.bikeLean = approach(this.bikeLean, input.steer * BIKE_LEAN, BIKE_ROLL * dt);
      if (v > 2 && hold < 0.01 && !this.loose) {
        const wheelbase = c.axleFront - c.axleRear;
        this.steer = clamp(Math.atan((wheelbase * G * Math.tan(this.bikeLean)) / (v * v)), -c.maxSteer, c.maxSteer);
      } else this.steer += clamp(target - this.steer, -rate, rate);
    } else this.steer += clamp(target - this.steer, -rate, rate);

    for (let n = 0; n < 4; n++) ctl.setWheelSteering(n, n < 2 ? this.steer : 0);
    ctl.updateVehicle(dt);

    // What each wheel is standing on, and how hard it is pressed down.
    // Every push on the body is worked out from how it is moving now, and only then applied: applied one by
    // one, each wheel would feel the wheels before it, and the car would pull to one side.
    const pushes: [Vec, Vec][] = [];
    const load = [0, 0, 0, 0];
    for (let n = 0; n < 4; n++) load[n] = ctl.wheelIsInContact(n) ? (ctl.wheelSuspensionForce(n) ?? 0) : 0;
    // Anti-roll bars: each axle's two wheels are tied so the car leans less, which also moves weight across the axle.
    const front = c.antiRollFront ?? 0.575;
    for (const [l, r, share] of [[0, 1, 2 * front], [2, 3, 2 * (1 - front)]]) {
      if (!load[l] && !load[r]) continue;
      const lean = (ctl.wheelSuspensionLength(r) ?? 0) - (ctl.wheelSuspensionLength(l) ?? 0);
      // it can lift a wheel's load off, no more
      const f = clamp(lean * c.antiRoll * share * c.mass, -load[l], load[r]);
      load[l] += f;
      load[r] -= f;
      const pl = ctl.wheelHardPoint(l), pr = ctl.wheelHardPoint(r);
      if (!pl || !pr) continue;
      pushes.push([{ x: up.x * f * dt, y: up.y * f * dt, z: up.z * f * dt }, pl], [{ x: -up.x * f * dt, y: -up.y * f * dt, z: -up.z * f * dt }, pr]);
    }
    const weight = load[0] + load[1] + load[2] + load[3];

    // Engine: full push from rest, tailing off to nothing at top speed. It follows the wheels, so it also
    // tails off when they spin. The air's own drag is added back so the two together still reach top speed.
    const R = c.wheelRadius;
    // a power slide is driven from the back, whatever the car
    const driveFront = c.driveFront * (1 - hold);
    const axleShare = (n: number) => (n < 2 ? driveFront : 1 - driveFront);
    const tread = Math.abs(this.wheelSpeed);
    const top = this.reverse ? c.reverseSpeed : c.topSpeed;
    // Stability control, as both real cars have: when the rear tyres are past the angle they grip at (the tail is
    // coming round) or the fronts well past it (the nose is running wide), the engine is held back until they
    // bite again. Without it a floored throttle in a corner spun the car, and the turn was lost catching it.
    // A pull on the handbrake asks for the slide, and switches it off until the car is straight.
    const over = Math.max(Math.abs(this.slip[2]), Math.abs(this.slip[3])) - 1, wide = Math.max(Math.abs(this.slip[0]), Math.abs(this.slip[1])) - 1.6;
    this.cut = approach(this.cut, this.loose || input.drift ? 0 : clamp(Math.max(over, wide) / 0.6, 0, 1), 8 * dt);
    // past the drift angle the throttle is feathered, as a driver would, or a rear-drive car powers round into a spin
    const feather = 1 - hold * clamp(beyond / 0.3, 0, 0.85);
    // and in a power slide there is always enough to spin the rear tyres, up to so much faster than the road
    const overspeed = DRIFT_OVERSPEED + (DRIFT_OVERSPEED_FAST - DRIFT_OVERSPEED) * fast;
    const rearTread = ((this.spin[2] + this.spin[3]) / 2) * c.wheelRadius;
    const engine = (this.reverse ? c.reverseForce : c.engineForce) * (1 - (tread / top) ** 2) + c.drag * tread * tread;
    const wheelspin = Math.max(engine, DRIFT_SPIN * c.gripRear * (load[2] + load[3]) * (1 - (tread / top) ** 2)) * clamp((Math.abs(v) + overspeed - rearTread) / 3, 0, 1);
    // a rider rolls the throttle off as the bike goes over: at full lean the tyre's grip is all turning, and power
    // on top of it stepped the rear out
    const rolled = this.bike && hold < 0.01 ? 1 - 0.75 * Math.min(1, Math.abs(this.bikeLean) / BIKE_LEAN) ** 2 : 1;
    const push = tread < top ? rolled * feather * (1 - this.cut) * this.gas * (engine + (wheelspin - engine) * hold) : 0;

    // Differentials. Left to itself a driven wheel with no weight on it (the inside one in a hard corner) just
    // spins up and wastes the engine; a limited-slip differential drags it back towards its partner's speed,
    // and on a four-wheel-drive car the centre one does the same between the front and rear axles.
    const start = [...this.spin];
    const front2 = (start[0] + start[1]) / 2, rear2 = (start[2] + start[3]) / 2;
    const tie = (n: number) => {
      if (!axleShare(n)) return 0;
      const across = LIMITED_SLIP * (start[n ^ 1] - start[n]);
      // the handbrake lets the centre one go, as a rally car's does, or locking the rear wheels would brake the front
      const along = c.driveFront > 0 && c.driveFront < 1 && !input.handbrake ? (1 - hold) * LIMITED_SLIP * ((n < 2 ? rear2 : front2) - (n < 2 ? front2 : rear2)) : 0;
      return across + along;
    };

    let skid = 0, treadSum = 0;
    this.abs = false;
    for (let n = 0; n < 4; n++) {
      const front = n < 2, share = axleShare(n) / 2;
      const inertia = WHEEL_INERTIA + DRIVE_INERTIA * share;
      // the handbrake works the rear wheels, and takes the drive off them
      const held = input.handbrake && !front;
      const drive = held ? 0 : (this.reverse ? -1 : 1) * push * R * share + tie(n);
      // always there: rolling resistance, and off the throttle the engine holding its wheels back
      const dragTorque = c.mass * R * (0.03 + (1 - this.gas) * 0.5 * share);
      const pedalTorque = this.brake * c.mass * c.brakeDecel * R * (front ? c.brakeFront : 1 - c.brakeFront) / 2;
      // the handbrake on the rear wheels; in a power slide at low speed the brake on the front ones, eased as the wheel is turned
      const handTorque = held ? c.mass * 12 * R : front ? slow * (1 - 0.8 * Math.abs(input.steer)) * c.mass * c.brakeDecel * R / 2 : 0;
      let w = this.spin[n];

      const N = load[n];
      const point = N > 0 ? ctl.wheelContactPoint(n) : null, normal = N > 0 ? ctl.wheelContactNormal(n) : null;
      if (!point || !normal) {
        // in the air: nothing but the engine and the brake act on the wheel
        w += (drive * dt) / inertia;
        const stop = ((dragTorque + pedalTorque + handTorque) * dt) / inertia;
        w = Math.abs(w) <= stop ? 0 : w - Math.sign(w) * stop;
        this.spin[n] = w;
        this.slip[n] = 0;
        this.wheelSlide[n] = 0;
        this.wheelContact[n] = null;
        this.wheelAngle[n] += w * dt;
        treadSum += w * R * share;
        continue;
      }

      // the wheel's heading and its axle, laid flat on whatever it is standing on
      const a = front ? this.steer : 0;
      const h = { x: nose.x * Math.cos(a) + left.x * Math.sin(a), y: nose.y * Math.cos(a) + left.y * Math.sin(a), z: nose.z * Math.cos(a) + left.z * Math.sin(a) };
      const hn = dot(h, normal);
      let fwd = { x: h.x - normal.x * hn, y: h.y - normal.y * hn, z: h.z - normal.z * hn };
      const fl = Math.hypot(fwd.x, fwd.y, fwd.z) || 1;
      fwd = { x: fwd.x / fl, y: fwd.y / fl, z: fwd.z / fl };
      const side = { x: normal.y * fwd.z - normal.z * fwd.y, y: normal.z * fwd.x - normal.x * fwd.z, z: normal.x * fwd.y - normal.y * fwd.x };
      const pv = body.velocityAtPoint(point);
      const vLong = dot(pv, fwd), vLat = dot(pv, side);

      // A tyre carrying more than its share grips a little less for each newton, so weight thrown onto one
      // corner loses more grip there than it gains: why a car pushed hard runs wide or steps out.
      const mu = (front ? c.gripFront : c.gripRear) * clamp(1 - 0.12 * (N / ((c.mass * G) / 4) - 1), 0.75, 1.1);
      // in a power slide the rear tyres grip less sideways, but still drive and brake along
      // and get it back as the slide passes DRIFT_ANGLE, so the drift holds instead of spinning the car round
      const holding = hold * clamp(1 - beyond / 0.25, 0, 1);
      const muSide = front ? mu : mu * (1 - (1 - DRIFT_GRIP) * holding);
      const ref = Math.max(Math.abs(vLong), CRAWL);
      const sy = vLat / ref / PEAK_ANGLE;
      this.slip[n] = Math.abs(vLong) > 3 ? sy : 0;
      const step = dt / SUBSTEPS;
      let fx = 0, fy = 0, slide = 0;
      for (let k = 0; k < SUBSTEPS; k++) {
        const slip = w * R - vLong;
        const sx = slip / ref / PEAK_RATIO;
        const s = Math.hypot(sx, sy);
        // newtons of grip for each m/s the tread slips: steep while it grips, shallow once it slides
        const stiff = (mu * N * (s > 1e-4 ? tyreCurve(s) / s : 2)) / (ref * PEAK_RATIO);
        // Anti-lock: a wheel that is being braked to a stop while the car is still moving has its brake let off.
        let pedal = pedalTorque;
        const locking = (-slip * Math.sign(vLong)) / ref / PEAK_RATIO - 1.2;
        if (pedal > 0 && Math.abs(vLong) > 2.5 && locking > 0) {
          pedal *= Math.max(0.05, 1 - locking);
          this.abs = true;
        }
        // Solved for the wheel's speed at the end of the step rather than the start: the tyre is far too
        // stiff a spring for so light a wheel to be stepped forward any other way.
        const resist = inertia / step + R * R * stiff;
        w = ((inertia * w) / step + drive + R * stiff * vLong) / resist;
        const stop = (dragTorque + pedal + handTorque) / resist;
        w = Math.abs(w) <= stop ? 0 : w - Math.sign(w) * stop;

        const slip2 = w * R - vLong, sx2 = slip2 / ref / PEAK_RATIO, s2 = Math.hypot(sx2, sy);
        if (s2 > 1e-4) {
          const f = (mu * N * tyreCurve(s2)) / s2;
          fx += f * sx2;
          fy -= (f * sy * muSide) / mu;
        }
        slide = s2;
      }
      fx /= SUBSTEPS;
      fy /= SUBSTEPS;
      this.spin[n] = w;
      this.wheelAngle[n] += w * dt;
      treadSum += w * R * share;

      // Never more than would stop the slip dead in this one step: at a crawl the tyre would otherwise
      // overshoot and shake the car to and fro.
      const carried = (c.mass * N) / weight / dt;
      fx = clamp(fx, -carried * Math.abs(w * R - vLong), carried * Math.abs(w * R - vLong));
      fy = clamp(fy, -carried * Math.abs(vLat), carried * Math.abs(vLat));
      pushes.push([{ x: (fwd.x * fx + side.x * fy) * dt, y: (fwd.y * fx + side.y * fy) * dt, z: (fwd.z * fx + side.z * fy) * dt }, point]);

      const scrub = Math.hypot(w * R - vLong, vLat);
      this.wheelSlide[n] = clamp((slide - 1.3) / 2.5, 0, 1) * clamp(scrub / 3, 0, 1) * clamp(N / ((c.mass * G) / 8), 0, 1);
      this.wheelContact[n] = point;
      skid = Math.max(skid, this.wheelSlide[n]);
    }
    this.wheelSpeed = treadSum;
    this.skid = skid;
    for (const [impulse, at] of pushes) body.applyImpulseAtPoint(impulse, at, true);

    // The air: drag against the way the car is going, and for a car with wings, a push down onto its tyres.
    // The brake assist rides along: against the way the car is going, as much as the wheels are on the road, and
    // never more than would stop it in this step.
    const air = Math.hypot(vel.x, vel.y, vel.z);
    const down = weight > 0 ? c.downforce * v * v : 0;
    // In a burnout the front brakes hold the whole car the same way, and let it go as the wheel is turned for a donut.
    // Only a car that is all but standing: one coming down out of a slide drives on.
    const stand = hold * clamp(1 - air / 3, 0, 1) * (1 - Math.abs(input.steer)) * DRIFT_HOLD;
    const assist = air > 1e-4 && (stand > 0 || air > 0.1) ? Math.min((this.brake * BRAKE_ASSIST + stand) * G * clamp(weight / (c.mass * G), 0, 1) * dt, air) / air : 0;
    body.applyImpulse({
      x: (-vel.x * (c.drag * air + c.mass * assist / dt) - up.x * down) * dt,
      y: (-vel.y * (c.drag * air + c.mass * assist / dt) - up.y * down) * dt,
      z: (-vel.z * (c.drag * air + c.mass * assist / dt) - up.z * down) * dt,
    }, true);

    // Just off a power slide, the car's turning is eased towards the way it is going, so it straightens out of the
    // drift as in an arcade game instead of carrying its swing round into a spin. Wheels on the road only.
    this.recover = input.drift ? 1.5 : Math.max(0, this.recover - dt);
    if (!input.drift && this.recover > 0 && !input.handbrake && weight > 0 && Math.abs(this.drift) > 0.1 && Math.abs(v) > 3) {
      const av = body.angvel();
      const want = clamp(this.drift * DRIFT_RECOVERY, -2.5, 2.5);
      body.setAngvel({ x: av.x, y: av.y + (want - av.y) * Math.min(1, 4 * dt), z: av.z }, true);
    }
    // In one, the car is helped round as in an arcade game: at donut speeds it is turned the way the wheel is held,
    // at speed a slide past DRIFT_ANGLE is eased back to it, and it never turns faster than can be followed.
    if (hold > 0 && weight > 0) {
      const av = body.angvel();
      let y = av.y + (input.steer * DRIFT_TURN - av.y) * Math.min(1, 8 * dt) * slow * Math.abs(input.steer);
      if (beyond > 0) y += (clamp(Math.sign(this.drift) * beyond * DRIFT_RECOVERY, -2.5, 2.5) - y) * Math.min(1, 6 * dt) * hold * clamp(beyond / 0.2, 0, 1);
      const most = DRIFT_TURN_MAX + (1 - hold) * 10;
      body.setAngvel({ x: av.x, y: clamp(y, -most, most), z: av.z }, true);
    }
  }

  /** On its roof or its side: the reset key is the way out. */
  get isFlipped(): boolean {
    const q = this.body.rotation();
    return 1 - 2 * (q.x * q.x + q.z * q.z) < 0.3;
  }

  /** Distance to the first thing a ray hits, ignoring the car itself. */
  castRay(from: { x: number; y: number; z: number }, dir: { x: number; y: number; z: number }, maxToi: number): number | null {
    const hit = this.world.castRay(new RAPIER.Ray(from, dir), maxToi, true, undefined, undefined, undefined, this.body);
    return hit ? hit.timeOfImpact : null;
  }
}
