import { APP, G } from '../icons.ts';
import { type App, type PhoneShell, SPRING, TORCH_STEPS, dragValue, h } from '../shared.ts';

const NAMES = ['Off', 'Low', 'Medium', 'High'];

/** A torch you can see from across the street: the game shines a real light where the player looks. */
export function torchApp(phone: PhoneShell): App {
  const el = h('div', 'torch-app', `
    <div class="tp-head"><div class="tp-title">Torch</div><div class="tp-level"></div></div>
    <div class="tp-beam"></div>
    <div class="tp-pill"><i class="tp-fill"></i><span class="tp-ic">${G.torch}</span></div>
    <button class="tp-power" aria-label="Torch on or off">${G.torch}</button>
    <div class="tp-note">Drag the bar for brightness. It lights the street where you look.</div>`);
  const fill = el.querySelector<HTMLElement>('.tp-fill')!;
  const level = el.querySelector<HTMLElement>('.tp-level')!;
  const pill = el.querySelector<HTMLElement>('.tp-pill')!;
  let lastOn = 3;
  const step = () => TORCH_STEPS.findIndex((s) => Math.abs(s - phone.torchLevel) < 0.01);
  const show = () => {
    const i = Math.max(0, step());
    fill.style.transform = `scaleY(${i / 3})`;
    level.textContent = NAMES[i];
    el.classList.toggle('on', i > 0);
    el.style.setProperty('--glow', String(i / 3));
  };
  phone.subscribe(show);
  dragValue(pill, 'y', (v) => {
    const i = Math.round(v * 3);
    if (i !== step()) {
      if (i > 0) lastOn = i;
      phone.setTorch(TORCH_STEPS[i]);
      pill.animate([{ transform: 'scale(1.04, 1.02)' }, { transform: 'none' }], { duration: 300, easing: SPRING });
    }
  });
  el.querySelector('.tp-power')!.addEventListener('click', (e) => {
    phone.setTorch(phone.torchLevel > 0 ? 0 : TORCH_STEPS[lastOn]);
    (e.currentTarget as HTMLElement).animate([{ transform: 'scale(0.86)' }, { transform: 'none' }], { duration: 420, easing: SPRING });
  });
  show();
  return { id: 'torch', name: 'Torch', icon: APP.torch, tint: 'linear-gradient(160deg,#3a3a3c,#111)', el };
}
