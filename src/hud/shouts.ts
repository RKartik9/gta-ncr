/**
 * What the street says out loud: at a driver who nearly ran them down, running from gunfire, egging on a fight,
 * squaring up to the player, walked into or walked past by him, at the sight of his rifle, and in answer when he
 * talks to them. The player has a voice of his own too: a greeting, a compliment, an insult, asking the way, and
 * how good that drink was (the emote). The lines are spoken by an AI voice told how to say each (angry, terrified,
 * casual), made ahead of time by tools/voices/make-lines.py into public/sounds/lines: eight street voices, five men
 * and three women, and the player's. Each person is given one the first time they speak, at a pitch of their own, and keeps it.
 */
export type ShoutKind = 'angry' | 'panic' | 'gawk' | 'fight' | 'bump' | 'passby' | 'armed' | 'greeted' | 'praised' | 'insulted' | 'directions';
/** what the player can say to someone */
export type PlayerLine = 'greet' | 'compliment' | 'insult' | 'ask' | 'drink';

/** whoever is shouting: a walker, or a fighter's feet */
type Who = { x: number; z: number };
/** plays a line; resolves to how many seconds it lasts, or 0 if it was not said. `cut`: said over whoever is talking, who stops. */
type Speaker = (file: string, rate: number, x: number, z: number, cut?: boolean) => Promise<number>;

let index: { voices: { id: string; woman: boolean }[]; lines: Partial<Record<ShoutKind, number>>; player?: Partial<Record<PlayerLine, number>> } | null = null;
void fetch(`${import.meta.env.BASE_URL}sounds/lines/index.json`)
  .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
  .then((j) => (index = j))
  .catch((err) => console.warn('the street has no voices', err));

let speaker: Speaker | null = null;
const people = new WeakMap<object, { voice: string; rate: number; until: number }>();
const pick = (n: number) => 1 + Math.floor(Math.random() * n);

/** Where the lines are played (audio/sound.ts `speak`). */
export function setSpeaker(play: Speaker) {
  speaker = play;
}

/**
 * `who` (a woman or a man) shouts a line of `kind`, one at a time each. `chance` is how likely they are to say
 * anything at all; `answer`: they were spoken to, and answer even if they have only just said something.
 */
export function shout(who: Who, woman: boolean, kind: ShoutKind, chance = 1, answer = false): Promise<number> {
  const lines = index?.lines[kind];
  if (!lines || !speaker || Math.random() > chance) return Promise.resolve(0);
  const now = performance.now() / 1000;
  let me = people.get(who);
  // one voice at a time across the street is kept by audio/sound.ts, which knows how long each line really is
  if (me && me.until > now && !answer) return Promise.resolve(0);
  if (!me) {
    // their own sex's voices if there are any, else whatever there is (while the lines are still being made)
    const own = index!.voices.filter((v) => v.woman === woman), voices = own.length ? own : index!.voices;
    if (!voices.length) return Promise.resolve(0);
    me = { voice: voices[Math.floor(Math.random() * voices.length)].id, rate: 0.94 + Math.random() * 0.12, until: 0 };
    people.set(who, me);
  }
  me.until = now + 2;
  return speaker(`lines/${me.voice}/${kind}-${pick(lines)}.mp3`, me.rate, who.x, who.z);
}

/** The player says a line of `kind` where he stands, over anyone else talking. Resolves to its length in seconds (0 if there is none). */
export function playerSays(kind: PlayerLine, x: number, z: number): Promise<number> {
  const lines = index?.player?.[kind];
  if (!lines || !speaker) return Promise.resolve(0);
  return speaker(`lines/player/${kind}-${pick(lines)}.mp3`, 1, x, z, true);
}
