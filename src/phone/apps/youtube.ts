import { loadApi, parseYouTube } from '../../audio/music.ts';
import { store, stored } from '../../util.ts';
import { APP, G } from '../icons.ts';
import { type App, type Media, type PhoneShell, SPRING, esc, h } from '../shared.ts';

interface Track {
  id: string;
  title: string;
  artist: string;
}

/** A few songs to start with, before anything is searched for. */
const PICKS: Track[] = [
  { id: 'kJQP7kiw5Fk', title: 'Despacito', artist: 'Luis Fonsi ft. Daddy Yankee' },
  { id: 'JGwWNGJdvx8', title: 'Shape of You', artist: 'Ed Sheeran' },
  { id: 'OPf0YbXqDm0', title: 'Uptown Funk', artist: 'Mark Ronson ft. Bruno Mars' },
  { id: '60ItHLz5WEA', title: 'Faded', artist: 'Alan Walker' },
  { id: 'RgKAFK5djSk', title: 'See You Again', artist: 'Wiz Khalifa ft. Charlie Puth' },
  { id: 'fJ9rUzIMcZQ', title: 'Bohemian Rhapsody', artist: 'Queen' },
  { id: '9bZkp7q19f0', title: 'Gangnam Style', artist: 'PSY' },
  { id: 'dQw4w9WgXcQ', title: 'Never Gonna Give You Up', artist: 'Rick Astley' },
];
const RECENT = 'delhi-drive:phone-yt';
/**
 * Search: YouTube's own API when the build has a key (VITE_YOUTUBE_KEY, restricted to the game's address in the
 * Google Cloud console), else public Piped mirrors, which need none and let a page ask them directly.
 * ponytail: mirrors come and go (these two answered in December 2026); a key is the dependable way.
 */
const KEY = import.meta.env.VITE_YOUTUBE_KEY as string | undefined;
const PIPED = ['https://api.piped.private.coffee', 'https://pipedapi.ducks.party'];
/** YouTube's API sends titles with HTML entities (&amp;#39;): read as text, never put in the page as HTML */
const plain = (s: string) => new DOMParser().parseFromString(s, 'text/html').documentElement.textContent ?? s;

async function search(q: string): Promise<Track[]> {
  if (KEY) {
    const r = await fetch(`https://www.googleapis.com/youtube/v3/search?part=snippet&type=video&videoEmbeddable=true&maxResults=15&q=${encodeURIComponent(q)}&key=${KEY}`);
    if (!r.ok) throw new Error(`YouTube search failed (${r.status})`);
    const d = (await r.json()) as { items: { id: { videoId: string }; snippet: { title: string; channelTitle: string } }[] };
    return d.items.map((i) => ({ id: i.id.videoId, title: plain(i.snippet.title), artist: plain(i.snippet.channelTitle) }));
  }
  for (const base of PIPED) {
    try {
      const r = await fetch(`${base}/search?q=${encodeURIComponent(q)}&filter=videos`, { signal: AbortSignal.timeout(6000) });
      if (!r.ok) continue;
      const d = (await r.json()) as { items: { type: string; url: string; title: string; uploaderName: string }[] };
      return d.items.flatMap((i) => {
        const id = i.type === 'stream' && /[?&]v=([\w-]{11})/.exec(i.url)?.[1];
        return id ? [{ id, title: i.title, artist: i.uploaderName }] : [];
      }).slice(0, 15);
    } catch {
      // down, slow or refusing: the next one
    }
  }
  throw new Error('Search is not reachable just now');
}

const thumb = (id: string) => `https://i.ytimg.com/vi/${id}/mqdefault.jpg`;

/** The calls used here, of the YouTube IFrame Player. */
interface Player {
  loadVideoById(id: string): void;
  playVideo(): void;
  pauseVideo(): void;
  setVolume(v: number): void;
  getVideoData(): { title?: string; author?: string };
}

/**
 * YouTube on the phone: a visible player (unlike the menu's hidden one) that keeps playing with the phone put
 * away. What is playing shows in the Dynamic Island and the Control Centre.
 */
export function youtubeApp(phone: PhoneShell): App {
  const el = h('div', 'yt-app', `
    <div class="yt-head"><span class="yt-logo">${APP.youtube}<b>YouTube</b></span></div>
    <form class="yt-paste">${G.search}<input type="text" spellcheck="false" autocomplete="off" placeholder="Search YouTube or paste a link"><button>Go</button></form>
    <div class="yt-stage"><div class="yt-player"><div></div></div><div class="yt-idle">${G.music}<span>Pick a song to start</span></div></div>
    <div class="yt-now"><div class="yt-meta"><div class="yt-title">Nothing playing</div><div class="yt-artist">YouTube</div></div>
      <div class="yt-ctl"><button class="yt-prev" aria-label="Previous">${G.prev}</button><button class="yt-play" aria-label="Play or pause">${G.play}</button><button class="yt-next" aria-label="Next">${G.next}</button></div></div>
    <div class="yt-scroll"><div class="yt-sec yt-res-h" hidden></div><div class="yt-results"></div><div class="yt-sec yt-recent-h">Recent</div><div class="yt-recent"></div><div class="yt-sec">Picks</div><div class="yt-list"></div></div>`);
  const q = <T extends HTMLElement = HTMLElement>(s: string) => el.querySelector(s) as T;
  let recent = stored<Track[]>(RECENT, []);
  let results: Track[] = [];
  let searching = 0;
  let player: Promise<Player> | null = null;
  let track: Track | null = null;
  let playing = false;
  let volume = 0.8;
  let skipTimer = 0;

  const queue = () => {
    const seen = new Set<string>();
    return [...results, ...recent, ...PICKS].filter((t) => !seen.has(t.id) && seen.add(t.id));
  };

  const row = (t: Track) => {
    const b = h('button', 'yt-row', `<img alt="" loading="lazy" src="${thumb(t.id)}"><span class="yt-rt"><b>${esc(t.title)}</b><span>${esc(t.artist)}</span></span><span class="bars"><i></i><i></i><i></i><i></i></span>`);
    b.dataset.id = t.id;
    b.addEventListener('click', () => {
      b.animate([{ transform: 'scale(0.96)' }, { transform: 'none' }], { duration: 320, easing: SPRING });
      play(t);
    });
    return b;
  };
  const renderLists = () => {
    q('.yt-recent').replaceChildren(...recent.slice(0, 6).map(row));
    q('.yt-recent-h').hidden = !recent.length;
    q('.yt-list').replaceChildren(...PICKS.map(row));
    q('.yt-results').replaceChildren(...results.map(row));
    mark();
  };
  const mark = () => {
    el.querySelectorAll<HTMLElement>('.yt-row').forEach((r) => r.classList.toggle('on', r.dataset.id === track?.id));
    el.classList.toggle('is-playing', playing);
    q('.yt-play').innerHTML = playing ? G.pause : G.play;
    q('.yt-title').textContent = track?.title ?? 'Nothing playing';
    q('.yt-artist').textContent = track?.artist ?? 'YouTube';
  };

  const remember = (t: Track) => {
    recent = [t, ...recent.filter((r) => r.id !== t.id)].slice(0, 12);
    store(RECENT, recent);
  };

  const getPlayer = () =>
    (player ??= loadApi().then(
      () =>
        new Promise<Player>((resolve) => {
          const p = new window.YT!.Player(q('.yt-player div'), {
            width: '100%',
            height: '100%',
            playerVars: { autoplay: 1, playsinline: 1, rel: 0, modestbranding: 1 },
            events: {
              onReady: () => {
                p.setVolume(volume * 100);
                resolve(p);
              },
              onStateChange: (e: { data: number }) => {
                if (e.data === 1 && track) {
                  // a pasted link arrives with only its id: YouTube knows its name once it plays
                  const d = p.getVideoData();
                  if (track.title === 'YouTube video' && d.title) {
                    track = { ...track, title: d.title, artist: d.author || 'YouTube' };
                    remember(track);
                    renderLists();
                  }
                }
                const now = e.data === 1 || e.data === 3;
                if (now !== playing) {
                  playing = now;
                  update();
                }
                if (e.data === 0) media.next();
              },
              onError: () => {
                phone.island("Can't play that one here", G.warn, '#ff9f0a');
                playing = false;
                update();
                // the uploader may not allow it outside YouTube: on to the next one
                clearTimeout(skipTimer);
                skipTimer = window.setTimeout(() => media.next(), 1600);
              },
            },
          }) as unknown as Player;
        }),
    ));

  async function play(t: Track) {
    clearTimeout(skipTimer);
    track = t;
    if (t.title !== 'YouTube video') remember(t);
    el.classList.add('has-video');
    phone.media = media;
    phone.hooks.quietRadio();
    renderLists();
    q('.yt-stage').animate([{ transform: 'scale(0.96)', opacity: 0.5 }, { transform: 'none', opacity: 1 }], { duration: 420, easing: SPRING });
    try {
      const p = await getPlayer();
      p.loadVideoById(t.id);
      p.playVideo();
    } catch (err) {
      player = null;
      phone.island(err instanceof Error ? err.message : 'YouTube is not reachable', G.warn, '#ff9f0a');
    }
  }

  const update = () => {
    mark();
    phone.changed();
  };

  const media: Media = {
    get playing() {
      return playing;
    },
    get title() {
      return track?.title ?? '';
    },
    get thumb() {
      return track ? thumb(track.id) : '';
    },
    get volume() {
      return volume;
    },
    toggle() {
      if (!track) return;
      void player?.then((p) => (playing ? p.pauseVideo() : p.playVideo()));
    },
    next() {
      const list = queue(), i = list.findIndex((t) => t.id === track?.id);
      void play(list[(i + 1) % list.length]);
    },
    prev() {
      const list = queue(), i = list.findIndex((t) => t.id === track?.id);
      void play(list[(i - 1 + list.length) % list.length]);
    },
    setVolume(v) {
      volume = v;
      void player?.then((p) => p.setVolume(v * 100));
    },
  };

  q('.yt-paste').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = q<HTMLInputElement>('input');
    const text = input.value.trim();
    if (!text) return;
    const id = parseYouTube(text);
    input.blur();
    if (id?.video) {
      input.value = '';
      const known = queue().find((t) => t.id === id.video);
      return void play(known ?? { id: id.video, title: 'YouTube video', artist: 'YouTube' });
    }
    void find(text);
  });

  /** Searches, and puts the results at the top, the first one picked so Enter plays it. */
  async function find(text: string) {
    const mine = ++searching, head = q('.yt-res-h');
    head.hidden = false;
    head.textContent = 'Searching…';
    q('.yt-results').replaceChildren();
    try {
      const found = await search(text);
      if (mine !== searching) return;
      results = found;
      head.textContent = found.length ? `Results for “${text}”` : `Nothing found for “${text}”`;
      renderLists();
      q('.yt-scroll').scrollTop = 0;
      q<HTMLElement>('.yt-results .yt-row')?.focus({ preventScroll: true });
    } catch (err) {
      if (mine !== searching) return;
      head.textContent = 'Search did not work';
      phone.island(err instanceof Error ? err.message : 'Search did not work', G.warn, '#ff9f0a');
    }
  }
  q('.yt-play').addEventListener('click', () => (track ? media.toggle() : play(PICKS[0])));
  q('.yt-next').addEventListener('click', () => media.next());
  q('.yt-prev').addEventListener('click', () => media.prev());
  renderLists();

  return {
    id: 'youtube',
    name: 'YouTube',
    icon: APP.youtube,
    tint: '#fff',
    el,
    back() {
      const input = q<HTMLInputElement>('input');
      if (document.activeElement !== input) return false;
      input.blur();
      return true;
    },
  };
}
