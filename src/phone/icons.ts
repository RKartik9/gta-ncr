/** The phone's icons, drawn here so nothing is fetched and nothing belongs to anyone else. */

const svg = (body: string, view = '0 0 24 24') => `<svg viewBox="${view}" aria-hidden="true">${body}</svg>`;
const line = (d: string, w = 1.9) => svg(`<path d="${d}" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`);

// --- app icons: a glyph on the tint, at 60 x 60 ---------------------------------------------------------------
export const APP = {
  youtube: svg('<rect x="9" y="15" width="42" height="30" rx="9" fill="#ff0033"/><path d="M26 23.5v13l11.5-6.5z" fill="#fff"/>', '0 0 60 60'),
  camera: svg(
    '<rect x="11" y="19" width="38" height="27" rx="6" fill="#2b2d31"/><path d="M23 19l3-5h8l3 5" fill="#2b2d31"/>' +
      '<circle cx="30" cy="32.5" r="9" fill="#55585e"/><circle cx="30" cy="32.5" r="6" fill="#121316"/><circle cx="27.8" cy="30.3" r="1.6" fill="#8fb3ff" opacity=".8"/>' +
      '<circle cx="43" cy="24.5" r="1.6" fill="#ffd36b"/>',
    '0 0 60 60',
  ),
  photos: svg(
    '<rect x="12" y="14" width="36" height="32" rx="7" fill="#fff" opacity=".95"/><circle cx="23" cy="24" r="4" fill="#ffb02e"/>' +
      '<path d="M12 40l10-10 7 7 6-5 13 11v1a7 7 0 0 1-7 7H19a7 7 0 0 1-7-7z" fill="#34c759"/><path d="M29 37l6-5 13 11v1a7 7 0 0 1-7 7H31z" fill="#1f9e45"/>',
    '0 0 60 60',
  ),
  browser: svg(
    '<circle cx="30" cy="30" r="18" fill="#fff"/><circle cx="30" cy="30" r="16" fill="none" stroke="#1a7cf5" stroke-width="1.4" stroke-dasharray="1 2.2"/>' +
      '<path d="M40 20L32.5 32.5 20 40l7.5-12.5z" fill="#ff3b30"/><path d="M32.5 32.5L20 40l7.5-12.5z" fill="#d7dbe2"/>',
    '0 0 60 60',
  ),
  torch: svg(
    '<path d="M24 12h12v6l-3 6v22a3 3 0 0 1-3 3 3 3 0 0 1-3-3V24l-3-6z" fill="#f2f2f7"/><rect x="24" y="12" width="12" height="4" rx="1" fill="#c7c7cc"/>' +
      '<circle cx="30" cy="31" r="2.4" fill="#ffcc00"/>',
    '0 0 60 60',
  ),
  maps: svg(
    '<path d="M11 18l12-5 14 5 12-5v29l-12 5-14-5-12 5z" fill="#fff" opacity=".95"/><path d="M23 13v29l14 5V18z" fill="#e4f6e8"/>' +
      '<path d="M11 34c8-4 14 6 22 1s10-8 16-6" stroke="#1a7cf5" stroke-width="3.2" fill="none" stroke-linecap="round"/>' +
      '<path d="M37 21a5 5 0 0 1 10 0c0 4-5 9-5 9s-5-5-5-9z" fill="#ff3b30"/><circle cx="42" cy="21" r="1.8" fill="#fff"/>',
    '0 0 60 60',
  ),
  settings: svg(
    '<g fill="#e5e5ea"><circle cx="30" cy="30" r="13"/>' +
      Array.from({ length: 12 }, (_, i) => `<rect x="27.6" y="10" width="4.8" height="8" rx="1.6" transform="rotate(${i * 30} 30 30)"/>`).join('') +
      '</g><circle cx="30" cy="30" r="8.5" fill="#8e8e93"/><circle cx="30" cy="30" r="4.2" fill="#e5e5ea"/>',
    '0 0 60 60',
  ),
};

// --- glyphs for the interface ----------------------------------------------------------------------------------
export const G = {
  play: svg('<path d="M7 4.5v15a1 1 0 0 0 1.5.86l12.5-7.5a1 1 0 0 0 0-1.72L8.5 3.64A1 1 0 0 0 7 4.5z" fill="currentColor"/>'),
  pause: svg('<rect x="6" y="4" width="4.2" height="16" rx="1.2" fill="currentColor"/><rect x="13.8" y="4" width="4.2" height="16" rx="1.2" fill="currentColor"/>'),
  next: svg('<path d="M3 6v12l8.5-6zM12 6v12l8.5-6z" fill="currentColor"/>'),
  prev: svg('<path d="M21 6v12l-8.5-6zM12 6v12l-8.5-6z" fill="currentColor"/>'),
  bolt: svg('<path d="M13 2L4 14h7l-1 8 9-12h-7z" fill="currentColor"/>'),
  boltOff: line('M13 2L4 14h7l-1 8 9-12h-7zM3 3l18 18'),
  grid: line('M9 3v18M15 3v18M3 9h18M3 15h18', 1.4),
  trash: line('M4 7h16M10 11v6M14 11v6M5 7l1 13h12l1-13M9 7V4h6v3'),
  download: line('M12 4v11M7 10l5 5 5-5M5 20h14'),
  back: line('M15 5l-7 7 7 7', 2.3),
  forward: line('M9 5l7 7-7 7', 2.3),
  reload: line('M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7'),
  out: line('M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5'),
  lock: svg('<rect x="5" y="10.5" width="14" height="10.5" rx="2.4" fill="currentColor"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" fill="none" stroke="currentColor" stroke-width="2"/>'),
  torch: svg('<path d="M8 2h8v4l-2 4v11a2 2 0 0 1-2 2 2 2 0 0 1-2-2V10L8 6z" fill="currentColor"/><circle cx="12" cy="14" r="1.3" fill="#000" opacity=".45"/>'),
  camera: svg('<path d="M4 7h3l2-3h6l2 3h3a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1z" fill="currentColor"/><circle cx="12" cy="13" r="4.2" fill="#000" opacity=".5"/>'),
  map: line('M3 6l6-2 6 2 6-2v14l-6 2-6-2-6 2zM9 4v14M15 6v14'),
  search: line('M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zM20 20l-4.8-4.8'),
  filters: svg('<circle cx="9" cy="10" r="5.2" fill="none" stroke="currentColor" stroke-width="1.7"/><circle cx="15" cy="10" r="5.2" fill="none" stroke="currentColor" stroke-width="1.7"/><circle cx="12" cy="15" r="5.2" fill="none" stroke="currentColor" stroke-width="1.7"/>'),
  sun: line('M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4'),
  volume: svg('<path d="M4 9h4l5-4v14l-5-4H4z" fill="currentColor"/><path d="M16 8.5a5 5 0 0 1 0 7M18.5 6a8.5 8.5 0 0 1 0 12" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/>'),
  music: svg('<path d="M9 18V6l11-2v12" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="6.5" cy="18" r="2.5" fill="currentColor"/><circle cx="17.5" cy="16" r="2.5" fill="currentColor"/>'),
  check: line('M5 12.5l4.5 4.5L19 7.5', 2.4),
  photo: svg('<rect x="3" y="5" width="18" height="14" rx="3" fill="currentColor"/><circle cx="8.5" cy="10" r="1.8" fill="#000" opacity=".45"/><path d="M3 16l5-4 4 3 3-2 6 5" fill="none" stroke="#000" stroke-opacity=".45" stroke-width="1.6"/>'),
  warn: svg('<path d="M12 3l10 18H2z" fill="currentColor"/><path d="M12 10v5M12 17.6v.4" stroke="#000" stroke-opacity=".6" stroke-width="2" stroke-linecap="round"/>'),
  signal: svg('<rect x="2" y="15" width="3.6" height="6" rx="1" fill="currentColor"/><rect x="7.5" y="11.5" width="3.6" height="9.5" rx="1" fill="currentColor"/><rect x="13" y="8" width="3.6" height="13" rx="1" fill="currentColor"/><rect x="18.5" y="4" width="3.6" height="17" rx="1" fill="currentColor" opacity=".4"/>'),
  battery: svg('<rect x="1.5" y="6" width="19" height="12" rx="3.6" fill="none" stroke="currentColor" stroke-opacity=".45" stroke-width="1.3"/><rect x="3.3" y="7.8" width="12" height="8.4" rx="2" fill="currentColor"/><path d="M22 10v4" stroke="currentColor" stroke-opacity=".45" stroke-width="1.6" stroke-linecap="round"/>', '0 0 24 24'),
};
