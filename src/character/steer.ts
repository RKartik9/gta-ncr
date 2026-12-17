import RAPIER from '@dimforge/rapier3d-compat';

// Running from something without running into something else: shared by the crowd on the pavement
// (world/pedestrians.ts) and by whoever breaks off a fight (brain.ts).

/** what someone on foot can bump into in the physics world: everything but the ground */
export const QUERY_GROUPS = (0x0020 << 16) | (0xffff & ~0x0002);
/** seconds between one look round for a way out and the next: long enough to hold a line, short enough for a car pulling up */
export const GLANCE = 0.3;
/** metres of open ground that are as good as any more */
const FAR = 7;
/** ways looked at all round */
const WAYS = 16;
const NO_TURN = { x: 0, y: 0, z: 0, w: 1 };
// a little slimmer than a person, so one running along a wall is not thought to be blocked by it
let body: RAPIER.Ball | undefined;

/**
 * Which way (a heading) to run from (x, z): as near to `away` as there is room to run, rather than straight at a
 * wall. The way they are already going (`now`) counts for something, so nobody dithers between two that are as
 * good. `self` is the runner's own body, if they have one.
 */
export function wayOut(world: RAPIER.World, x: number, z: number, away: number, now: number, self?: RAPIER.RigidBody) {
  body ??= new RAPIER.Ball(0.2);
  let best = away, most = -Infinity;
  for (let k = 0; k < WAYS; k++) {
    const way = away + (k / WAYS) * Math.PI * 2;
    const hit = world.castShape({ x, y: 0.9, z }, NO_TURN, { x: Math.sin(way), y: 0, z: Math.cos(way) }, body, 0, FAR, true, undefined, QUERY_GROUPS, undefined, self);
    const score = ((hit?.time_of_impact ?? FAR) / FAR) * 3 + Math.cos(way - away) + 0.6 * Math.cos(way - now);
    if (score > most) [best, most] = [way, score];
  }
  return best;
}
