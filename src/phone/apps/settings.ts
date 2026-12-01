import { APP, G } from '../icons.ts';
import { type App, type PhoneShell, SPRING, dragValue, h, loadPhotos, photosSize, savePhotos } from '../shared.ts';
import type { PhoneSettings } from '../phone.ts';

const WALLPAPERS = ['Dusk', 'Lagoon', 'Ember'];

/** The phone's own settings: wallpaper and brightness (kept in localStorage), and the camera roll. */
export function settingsApp(phone: PhoneShell & { settings: PhoneSettings; saveSettings(s: Partial<PhoneSettings>): void }): App {
  const el = h('div', 'set-app', `
    <div class="st-title">Settings</div>
    <div class="st-h">Wallpaper</div>
    <div class="st-group st-walls">${WALLPAPERS.map((n, i) => `<button data-w="${i}"><span class="ph-wall w-${i}"><i></i><i></i><i></i><i></i></span><em>${n}</em></button>`).join('')}</div>
    <div class="st-h">Display</div>
    <div class="st-group"><div class="st-row">${G.sun}<div class="st-slider"><i></i></div></div></div>
    <div class="st-h">Photos</div>
    <div class="st-group">
      <div class="st-row"><span>Camera roll</span><span class="st-val st-count"></span></div>
      <div class="st-row"><span>Stored in this browser</span><span class="st-val st-size"></span></div>
      <button class="st-row st-danger">Delete all photos</button>
    </div>
    <div class="st-h">About</div>
    <div class="st-group">
      <div class="st-row"><span>Model</span><span class="st-val">17 Pro · Delhi Drive</span></div>
      <div class="st-row"><span>Network</span><span class="st-val">5G · NCR</span></div>
      <div class="st-row"><span>Open the phone</span><span class="st-val">P · arrows · Enter · Esc</span></div>
    </div>`);
  const q = <T extends HTMLElement = HTMLElement>(s: string) => el.querySelector(s) as T;
  const show = () => {
    el.querySelectorAll<HTMLElement>('[data-w]').forEach((b) => b.classList.toggle('on', Number(b.dataset.w) === phone.settings.wall));
    q('.st-slider i').style.transform = `scaleX(${(phone.settings.bright - 0.25) / 0.75})`;
    q('.st-count').textContent = String(loadPhotos().length);
    q('.st-size').textContent = `${photosSize()} kB`;
  };
  phone.subscribe(() => el.parentElement?.classList.contains('on') && show());
  q('.st-walls').addEventListener('click', (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-w]');
    if (!b) return;
    phone.saveSettings({ wall: Number(b.dataset.w) });
    b.animate([{ transform: 'scale(0.9)' }, { transform: 'none' }], { duration: 380, easing: SPRING });
  });
  dragValue(q('.st-slider'), 'x', (v, done) => {
    phone.settings.bright = 0.25 + v * 0.75;
    phone.saveSettings(done ? {} : { bright: phone.settings.bright });
  });
  let armed = false;
  q('.st-danger').addEventListener('click', () => {
    if (!loadPhotos().length) return;
    // twice, so a stray click does not empty the roll
    if (!armed) {
      armed = true;
      q('.st-danger').textContent = 'Tap again to delete them all';
      setTimeout(() => {
        armed = false;
        q('.st-danger').textContent = 'Delete all photos';
      }, 2500);
      return;
    }
    armed = false;
    savePhotos([]);
    q('.st-danger').textContent = 'Delete all photos';
    phone.island('All photos deleted', G.trash, '#ff453a');
    phone.changed();
  });
  return { id: 'settings', name: 'Settings', icon: APP.settings, tint: 'linear-gradient(160deg,#8e8e93,#48484a)', el, shown: show };
}
