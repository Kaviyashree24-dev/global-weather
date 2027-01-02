/* Shared helpers and one matching set of 24x24 line icons. */

window.AppCommon = (function () {
  const STORAGE_KEY = "giwp_active_location";

  // Single consistent line-icon set (stroke-width 1.65, rounded caps/joins)
  const ICON_PATHS = {
    compass: '<circle cx="12" cy="12" r="9"/><polygon points="16.2 7.8 14.1 14.1 7.8 16.2 9.9 9.9 16.2 7.8"/>',
    home: '<path d="M3 10.5 12 3l9 7.5"/><path d="M5.5 9.5V20h13V9.5"/>',
    map: '<polygon points="3 6 9 3 15 6 21 3 21 18 15 21 9 18 3 21 3 6"/><line x1="9" y1="3" x2="9" y2="18"/><line x1="15" y1="6" x2="15" y2="21"/>',
    "bar-chart": '<line x1="6" y1="20" x2="6" y2="12"/><line x1="12" y1="20" x2="12" y2="5"/><line x1="18" y1="20" x2="18" y2="9"/><line x1="3" y1="20" x2="21" y2="20"/>',
    "alert-triangle": '<path d="M10.3 3.9 2.4 18a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/><line x1="12" y1="9" x2="12" y2="13.5"/><line x1="12" y1="17" x2="12.01" y2="17"/>',
    "trending-up": '<polyline points="3 17 9 11 13 15 21 7"/><polyline points="15 7 21 7 21 13"/>',
    bookmark: '<path d="M6 4h12a1 1 0 0 1 1 1v16l-7-4-7 4V5a1 1 0 0 1 1-1Z"/>',
    search: '<circle cx="11" cy="11" r="7"/><line x1="20" y1="20" x2="16.2" y2="16.2"/>',
    crosshair: '<circle cx="12" cy="12" r="7"/><line x1="12" y1="2" x2="12" y2="5"/><line x1="12" y1="19" x2="12" y2="22"/><line x1="2" y1="12" x2="5" y2="12"/><line x1="19" y1="12" x2="22" y2="12"/><circle cx="12" cy="12" r="1.5"/>',
    x: '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>',
    sun: '<circle cx="12" cy="12" r="4"/><line x1="12" y1="2.5" x2="12" y2="5"/><line x1="12" y1="19" x2="12" y2="21.5"/><line x1="2.5" y1="12" x2="5" y2="12"/><line x1="19" y1="12" x2="21.5" y2="12"/><line x1="5.3" y1="5.3" x2="7" y2="7"/><line x1="17" y1="17" x2="18.7" y2="18.7"/><line x1="18.7" y1="5.3" x2="17" y2="7"/><line x1="7" y1="17" x2="5.3" y2="18.7"/>',
    moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z"/>',
    "cloud-sun": '<path d="M12 3v1.5"/><path d="M5.6 5.6 6.7 6.7"/><path d="M18.4 5.6 17.3 6.7"/><path d="M15.8 11a4 4 0 0 0-7.5-1.2"/><path d="M7 19h9a4 4 0 0 0 .5-7.97A5.5 5.5 0 0 0 6 12.5 3.5 3.5 0 0 0 7 19Z"/>',
    cloud: '<path d="M6.5 19h10.8a4.2 4.2 0 0 0 .7-8.35A5.8 5.8 0 0 0 6.8 11.2 4 4 0 0 0 6.5 19Z"/>',
    fog: '<path d="M6.5 14h10.8a3.8 3.8 0 0 0 .5-7.55A5.5 5.5 0 0 0 6.9 7.1 3.7 3.7 0 0 0 6.5 14Z"/><line x1="4" y1="17.5" x2="20" y2="17.5"/><line x1="6" y1="20.5" x2="18" y2="20.5"/>',
    drizzle: '<path d="M6.5 15h10.8a3.8 3.8 0 0 0 .5-7.55A5.5 5.5 0 0 0 6.9 8.1 3.7 3.7 0 0 0 6.5 15Z"/><line x1="8.5" y1="18" x2="8" y2="20"/><line x1="12.5" y1="18" x2="12" y2="20"/><line x1="16.5" y1="18" x2="16" y2="20"/>',
    rain: '<path d="M6.5 14.5h10.8a3.8 3.8 0 0 0 .5-7.55A5.5 5.5 0 0 0 6.9 7.6 3.7 3.7 0 0 0 6.5 14.5Z"/><line x1="8.5" y1="17" x2="7" y2="21"/><line x1="12.5" y1="17" x2="11" y2="21"/><line x1="16.5" y1="17" x2="15" y2="21"/>',
    snow: '<path d="M6.5 14.5h10.8a3.8 3.8 0 0 0 .5-7.55A5.5 5.5 0 0 0 6.9 7.6 3.7 3.7 0 0 0 6.5 14.5Z"/><circle cx="8.5" cy="18.5" r="0.8"/><circle cx="12.5" cy="19.5" r="0.8"/><circle cx="16.5" cy="18.5" r="0.8"/>',
    storm: '<path d="M6.5 14h10.8a3.8 3.8 0 0 0 .5-7.55A5.5 5.5 0 0 0 6.9 7.1 3.7 3.7 0 0 0 6.5 14Z"/><polyline points="13 14.5 10.2 18.5 13 18.5 11.2 21.8"/>',
    umbrella: '<path d="M12 3a9 9 0 0 1 9 9H3a9 9 0 0 1 9-9Z"/><path d="M12 12v6a2.5 2.5 0 0 1-5 0"/>',
    thermometer: '<path d="M14 14.8V5a2 2 0 1 0-4 0v9.8a4 4 0 1 0 4 0Z"/>',
    wind: '<path d="M3 8h11a2.5 2.5 0 1 0-2.5-2.5"/><path d="M3 12h15a2.5 2.5 0 1 1-2.5 2.5"/><path d="M3 16h8"/>',
    activity: '<polyline points="3 12 7 12 10 5 14 19 17 12 21 12"/>',
    sliders: '<line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/>',
    bell: '<path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>',
    volume: '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.6 5.4a9.5 9.5 0 0 1 0 13.2"/>',
    "volume-x": '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="22" y1="9" x2="16" y2="15"/><line x1="16" y1="9" x2="22" y2="15"/>',
    info: '<circle cx="12" cy="12" r="9"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/>',
    "more-horizontal": '<circle cx="5" cy="12" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="19" cy="12" r="1.4"/>',
    user: '<path d="M20 21a8 8 0 0 0-16 0"/><circle cx="12" cy="7" r="4"/>',
    trash: '<polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/>',
    share: '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.6" y1="13.5" x2="15.4" y2="17.5"/><line x1="15.4" y1="6.5" x2="8.6" y2="10.5"/>',
    mic: '<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0"/><line x1="12" y1="17" x2="12" y2="22"/><line x1="8" y1="22" x2="16" y2="22"/>',
    "message-circle": '<path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5Z"/>',
    send: '<line x1="22" y1="2" x2="11" y2="13"/><polygon points="22 2 15 22 11 13 2 9 22 2"/>',
    shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/>',
    "chevron-down": '<polyline points="6 9 12 15 18 9"/>',
    "chevron-up": '<polyline points="18 15 12 9 6 15"/>',
  };

  let _wxUid = 0;
  function _uid(tag) {
    _wxUid += 1;
    return `w3d_${tag}_${_wxUid}`;
  }

  // Sculpted 3D weather symbols (layered radial/linear SVG shading, warm gold/cream/sage — no dark blue/navy)
  const WEATHER_3D_BUILDERS = {
    sun() {
      const g = _uid("sun");
      const h = _uid("sunh");
      const r = _uid("sunr");
      return `
        <defs>
          <radialGradient id="${g}" cx="36%" cy="30%" r="70%">
            <stop offset="0%" stop-color="#fff4c4"/>
            <stop offset="48%" stop-color="#e8b84f"/>
            <stop offset="100%" stop-color="#b57a1c"/>
          </radialGradient>
          <radialGradient id="${h}" cx="38%" cy="30%" r="55%">
            <stop offset="0%" stop-color="#ffffff" stop-opacity="0.72"/>
            <stop offset="100%" stop-color="#fff4c4" stop-opacity="0"/>
          </radialGradient>
          <radialGradient id="${r}" cx="50%" cy="50%" r="50%">
            <stop offset="55%" stop-color="#e3b04b" stop-opacity="0.28"/>
            <stop offset="100%" stop-color="#e3b04b" stop-opacity="0"/>
          </radialGradient>
        </defs>
        <circle cx="16" cy="16" r="14.5" fill="url(#${r})"/>
        <g stroke="#e8b84f" stroke-width="2.1" stroke-linecap="round">
          <line x1="16" y1="3.2" x2="16" y2="5.8"/>
          <line x1="16" y1="26.2" x2="16" y2="28.8"/>
          <line x1="3.2" y1="16" x2="5.8" y2="16"/>
          <line x1="26.2" y1="16" x2="28.8" y2="16"/>
          <line x1="6.9" y1="6.9" x2="8.8" y2="8.8"/>
          <line x1="23.2" y1="23.2" x2="25.1" y2="25.1"/>
          <line x1="25.1" y1="6.9" x2="23.2" y2="8.8"/>
          <line x1="8.8" y1="23.2" x2="6.9" y2="25.1"/>
        </g>
        <circle cx="16" cy="16" r="7.6" fill="url(#${g})"/>
        <ellipse cx="14.2" cy="13.2" rx="4.2" ry="2.7" fill="url(#${h})"/>`;
    },
    moon() {
      const g = _uid("mn");
      const m = _uid("mnm");
      const glow = _uid("mng");
      return `
        <defs>
          <radialGradient id="${g}" cx="35%" cy="28%" r="78%">
            <stop offset="0%" stop-color="#fff4c4"/>
            <stop offset="52%" stop-color="#e3b64d"/>
            <stop offset="100%" stop-color="#9e7118"/>
          </radialGradient>
          <radialGradient id="${glow}" cx="50%" cy="50%" r="50%">
            <stop offset="40%" stop-color="#c9982f" stop-opacity="0.22"/>
            <stop offset="100%" stop-color="#c9982f" stop-opacity="0"/>
          </radialGradient>
          <mask id="${m}">
            <rect width="32" height="32" fill="#000"/>
            <circle cx="15.5" cy="16" r="9.4" fill="#fff"/>
            <circle cx="20.4" cy="12.2" r="7.4" fill="#000"/>
          </mask>
        </defs>
        <circle cx="16" cy="16" r="14" fill="url(#${glow})"/>
        <g mask="url(#${m})">
          <circle cx="15.5" cy="16" r="9.4" fill="url(#${g})" stroke="#7a5a0e" stroke-width="0.6"/>
          <circle cx="11.2" cy="19.2" r="1.4" fill="#7a5a0e" fill-opacity="0.34"/>
          <circle cx="14.5" cy="21.5" r="0.95" fill="#7a5a0e" fill-opacity="0.30"/>
        </g>
        <path d="M23.5 5.5 L24.2 7.5 L26.2 8.2 L24.2 8.9 L23.5 10.9 L22.8 8.9 L20.8 8.2 L22.8 7.5 Z" fill="#c9982f"/>
        <circle cx="26.5" cy="14" r="1.1" fill="#b5831f"/>`;
    },
    _cloudShapes(dark) {
      const top = _uid("ct");
      const back = _uid("cb");
      const topA = dark ? "#cfd4cf" : "#ffffff";
      const topB = dark ? "#9fa7a0" : "#e3e1d9";
      const topC = dark ? "#68706a" : "#9c9a92";
      const backA = dark ? "#7a827b" : "#c5c5be";
      const backB = dark ? "#4c544e" : "#808078";
      const rim = dark ? "#4a504b" : "#8b8880";
      return `
        <defs>
          <linearGradient id="${top}" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="${topA}"/>
            <stop offset="58%" stop-color="${topB}"/>
            <stop offset="100%" stop-color="${topC}"/>
          </linearGradient>
          <linearGradient id="${back}" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="${backA}"/>
            <stop offset="100%" stop-color="${backB}"/>
          </linearGradient>
        </defs>
        <path d="M12.5 18.8h12.2a4.1 4.1 0 0 0 .5-8.17 5.5 5.5 0 0 0-10.3-1.45 3.8 3.8 0 0 0-2.4 9.62Z" fill="url(#${back})" stroke="${rim}" stroke-width="0.55" opacity="0.92"/>
        <path d="M7.2 22.8h15.2a4.9 4.9 0 0 0 .6-9.76 6.8 6.8 0 0 0-12.9-1.75 4.4 4.4 0 0 0-2.9 11.51Z" fill="url(#${top})" stroke="${rim}" stroke-width="0.65"/>
        <ellipse cx="13.5" cy="14.2" rx="4.6" ry="2.2" fill="#ffffff" fill-opacity="${dark ? "0.28" : "0.55"}"/>`;
    },
    cloud() {
      return `<g transform="translate(0, 1)">${WEATHER_3D_BUILDERS._cloudShapes(false)}</g>`;
    },
    "cloud-sun"() {
      const g = _uid("cs");
      return `
        <defs>
          <radialGradient id="${g}" cx="38%" cy="32%" r="68%">
            <stop offset="0%" stop-color="#fff4c4"/>
            <stop offset="55%" stop-color="#e8b84f"/>
            <stop offset="100%" stop-color="#b57a1c"/>
          </radialGradient>
        </defs>
        <g stroke="#e8b84f" stroke-width="1.65" stroke-linecap="round">
          <line x1="21.5" y1="3.4" x2="21.5" y2="5.1"/>
          <line x1="27.3" y1="6.1" x2="26.1" y2="7.3"/>
          <line x1="29.4" y1="11.8" x2="27.7" y2="11.8"/>
          <line x1="15.8" y1="6.1" x2="17" y2="7.3"/>
        </g>
        <circle cx="21.5" cy="11.6" r="5.3" fill="url(#${g})"/>
        <g transform="translate(-1.2, 2.2) scale(0.92)">${WEATHER_3D_BUILDERS._cloudShapes(false)}</g>`;
    },
    "cloud-moon"() {
      const g = _uid("cm");
      const m = _uid("cmm");
      return `
        <defs>
          <radialGradient id="${g}" cx="35%" cy="30%" r="72%">
            <stop offset="0%" stop-color="#fffaf0"/>
            <stop offset="55%" stop-color="#ebd29a"/>
            <stop offset="100%" stop-color="#b58d3c"/>
          </radialGradient>
          <mask id="${m}">
            <rect width="32" height="32" fill="#000"/>
            <circle cx="21.8" cy="10.2" r="5.6" fill="#fff"/>
            <circle cx="24.6" cy="8.2" r="4.4" fill="#000"/>
          </mask>
        </defs>
        <circle cx="21.8" cy="10.2" r="5.6" fill="url(#${g})" mask="url(#${m})"/>
        <circle cx="13.5" cy="6.2" r="0.95" fill="#f7e4a8"/>
        <g transform="translate(-1.2, 2.2) scale(0.92)">${WEATHER_3D_BUILDERS._cloudShapes(true)}</g>`;
    },
    fog() {
      const f = _uid("fg");
      return `
        <defs>
          <linearGradient id="${f}" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stop-color="#9aa89e" stop-opacity="0.35"/>
            <stop offset="50%" stop-color="#e9ebe6" stop-opacity="0.95"/>
            <stop offset="100%" stop-color="#9aa89e" stop-opacity="0.35"/>
          </linearGradient>
        </defs>
        <g transform="translate(0, -2.5) scale(0.96)">${WEATHER_3D_BUILDERS._cloudShapes(false)}</g>
        <rect x="4" y="21.2" width="24" height="2.4" rx="1.2" fill="url(#${f})"/>
        <rect x="6.5" y="25.2" width="19" height="2.2" rx="1.1" fill="url(#${f})"/>`;
    },
    drizzle() {
      const d = _uid("dz");
      return `
        <defs>
          <linearGradient id="${d}" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stop-color="#f4f8f5"/>
            <stop offset="100%" stop-color="#7c9689"/>
          </linearGradient>
        </defs>
        <g transform="translate(0, -2.5) scale(0.95)">${WEATHER_3D_BUILDERS._cloudShapes(false)}</g>
        <path d="M10.5 22.5 C10.5 22.5 8.8 25.1 8.8 26.2 A1.7 1.7 0 0 0 12.2 26.2 C12.2 25.1 10.5 22.5 10.5 22.5 Z" fill="url(#${d})"/>
        <path d="M16.5 24 C16.5 24 14.9 26.4 14.9 27.4 A1.6 1.6 0 0 0 18.1 27.4 C18.1 26.4 16.5 24 16.5 24 Z" fill="url(#${d})"/>
        <path d="M22.2 22.1 C22.2 22.1 20.6 24.4 20.6 25.4 A1.6 1.6 0 0 0 23.8 25.4 C23.8 24.4 22.2 22.1 22.2 22.1 Z" fill="url(#${d})"/>`;
    },
    rain() {
      const d = _uid("rn");
      return `
        <defs>
          <linearGradient id="${d}" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stop-color="#f7f5ec"/>
            <stop offset="48%" stop-color="#b9c9be"/>
            <stop offset="100%" stop-color="#5d7669"/>
          </linearGradient>
        </defs>
        <g transform="translate(0, -3) scale(0.96)">${WEATHER_3D_BUILDERS._cloudShapes(true)}</g>
        <path d="M10.4 20.8 C10.4 20.8 8.0 24.6 8.0 26.2 A2.4 2.4 0 0 0 12.8 26.2 C12.8 24.6 10.4 20.8 10.4 20.8 Z" fill="url(#${d})"/>
        <path d="M16.5 22.4 C16.5 22.4 14.2 26.0 14.2 27.5 A2.3 2.3 0 0 0 18.8 27.5 C18.8 26.0 16.5 22.4 16.5 22.4 Z" fill="url(#${d})"/>
        <path d="M22.5 20.4 C22.5 20.4 20.4 23.8 20.4 25.2 A2.1 2.1 0 0 0 24.6 25.2 C24.6 23.8 22.5 20.4 22.5 20.4 Z" fill="url(#${d})"/>`;
    },
    snow() {
      const s = _uid("sn");
      return `
        <defs>
          <radialGradient id="${s}" cx="35%" cy="30%" r="68%">
            <stop offset="0%" stop-color="#ffffff"/>
            <stop offset="65%" stop-color="#dfe8e1"/>
            <stop offset="100%" stop-color="#9cb0a3"/>
          </radialGradient>
        </defs>
        <g transform="translate(0, -3) scale(0.95)">${WEATHER_3D_BUILDERS._cloudShapes(false)}</g>
        <circle cx="10.2" cy="24.2" r="2.2" fill="url(#${s})"/>
        <circle cx="16.2" cy="26.6" r="2.5" fill="url(#${s})"/>
        <circle cx="22.1" cy="23.9" r="2.1" fill="url(#${s})"/>`;
    },
    storm() {
      const b = _uid("st");
      return `
        <defs>
          <linearGradient id="${b}" x1="0" y1="0" x2="0.4" y2="1">
            <stop offset="0%" stop-color="#fff0a8"/>
            <stop offset="52%" stop-color="#e3b04b"/>
            <stop offset="100%" stop-color="#f08066"/>
          </linearGradient>
        </defs>
        <g transform="translate(0, -3.2) scale(0.96)">${WEATHER_3D_BUILDERS._cloudShapes(true)}</g>
        <polygon points="17.8,16.5 11.4,24.1 16.0,24.1 13.8,30.2 21.8,21.4 17.0,21.4" fill="url(#${b})" stroke="#525252" stroke-width="0.6" stroke-linejoin="round"/>`;
    },
  };

  function iconSvg(name, sizeClass) {
    if (WEATHER_3D_BUILDERS[name]) {
      const cls = sizeClass ? `icon weather-3d-icon ${sizeClass}` : "icon weather-3d-icon";
      return `<svg class="${cls}" viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">${WEATHER_3D_BUILDERS[name]()}</svg>`;
    }
    const body = ICON_PATHS[name] || ICON_PATHS.cloud;
    const cls = sizeClass ? `icon ${sizeClass}` : "icon";
    return `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
  }

  function hydrateIcons(root) {
    const scope = root || document;
    scope.querySelectorAll("[data-icon]").forEach((el) => {
      const name = el.getAttribute("data-icon");
      el.innerHTML = iconSvg(name, el.getAttribute("data-icon-size") || "");
    });
  }

  function escapeHtml(value) {
    return String(value ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  }

  function formatCoords(lat, lon) {
    const latLabel = `${Math.abs(Number(lat)).toFixed(2)}° ${Number(lat) >= 0 ? "N" : "S"}`;
    const lonLabel = `${Math.abs(Number(lon)).toFixed(2)}° ${Number(lon) >= 0 ? "E" : "W"}`;
    return `${latLabel}, ${lonLabel}`;
  }

  function getActiveLocation() {
    const params = new URLSearchParams(window.location.search);
    const qLat = params.get("lat");
    const qLon = params.get("lon");
    if (qLat !== null && qLon !== null && !Number.isNaN(Number(qLat)) && !Number.isNaN(Number(qLon))) {
      return {
        name: params.get("name") || "Selected location",
        region: params.get("region") || "",
        country: params.get("country") || "",
        latitude: Number(qLat),
        longitude: Number(qLon),
      };
    }

    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (typeof parsed.latitude === "number" && typeof parsed.longitude === "number") {
          return parsed;
        }
      }
    } catch (_err) {
      // Ignore storage errors and fall back to default location
    }

    return window.APP_CONFIG.defaultLocation;
  }

  function saveActiveLocation(place) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(place));
    } catch (_err) {
      // Storage may be disabled; keep working in memory
    }
  }

  function setStatus(element, type, message) {
    if (!element) return;
    element.className = "status-bar";
    if (!message) {
      element.hidden = true;
      element.innerHTML = "";
      return;
    }

    element.hidden = false;
    if (type === "loading") {
      element.classList.add("is-loading");
      element.innerHTML = `<span class="status-spinner" aria-hidden="true"></span><span>${escapeHtml(message)}</span>`;
    } else if (type === "error") {
      element.classList.add("is-error");
      element.innerHTML = `${iconSvg("alert-triangle", "icon-sm")}<span>${escapeHtml(message)}</span>`;
    } else {
      element.innerHTML = `<span>${escapeHtml(message)}</span>`;
    }
  }

  function getCsrfToken() {
    const meta = document.querySelector('meta[name="csrf-token"]');
    return meta ? meta.getAttribute("content") || "" : "";
  }

  function setCsrfToken(token) {
    if (!token) return;
    const meta = document.querySelector('meta[name="csrf-token"]');
    if (meta) meta.setAttribute("content", token);
    document.querySelectorAll('input[name="csrf_token"]').forEach((el) => {
      el.value = token;
    });
  }

  async function apiFetch(url, options) {
    const opts = Object.assign({ method: "GET", headers: {} }, options || {});
    const headers = Object.assign({}, opts.headers);
    if (opts.method.toUpperCase() !== "GET" && opts.method.toUpperCase() !== "HEAD") {
      headers["X-CSRF-Token"] = getCsrfToken();
    }
    if (opts.body && typeof opts.body === "object" && !(opts.body instanceof FormData)) {
      headers["Content-Type"] = "application/json";
      opts.body = JSON.stringify(opts.body);
    }
    opts.headers = headers;
    return fetch(url, opts);
  }

  const SAVED_PLACES_KEY = "giwp_saved_places";
  const SEARCH_HISTORY_KEY = "giwp_search_history";
  const LANG_STORAGE_KEY = "giwp_lang";
  const MAX_SAVED_PLACES = 20;
  const MAX_HISTORY_ITEMS = 30;

  function _readJsonList(key) {
    try {
      const raw = localStorage.getItem(key);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch (_err) {
      return [];
    }
  }

  function _writeJson(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (_err) {
      // Ignore storage errors (private mode / quota)
    }
  }

  function _placeKey(lat, lon) {
    return `${Number(lat).toFixed(4)},${Number(lon).toFixed(4)}`;
  }

  function getSavedPlaces() {
    return _readJsonList(SAVED_PLACES_KEY).filter(
      (p) => p && p.name && typeof p.latitude === "number" && typeof p.longitude === "number"
    );
  }

  function addSavedPlace(place) {
    if (!place || typeof place.latitude !== "number" || typeof place.longitude !== "number") {
      return { saved: null, created: false };
    }
    const clean = {
      name: String(place.name || "Selected location").trim().slice(0, 80),
      region: String(place.region || "").trim().slice(0, 80),
      country: String(place.country || "").trim().slice(0, 80),
      latitude: Number(Number(place.latitude).toFixed(4)),
      longitude: Number(Number(place.longitude).toFixed(4)),
      created_at: new Date().toISOString(),
    };
    const key = _placeKey(clean.latitude, clean.longitude);
    const list = getSavedPlaces();
    const existing = list.find((item) => _placeKey(item.latitude, item.longitude) === key);
    if (existing) {
      return { saved: existing, created: false };
    }
    const next = [clean, ...list].slice(0, MAX_SAVED_PLACES);
    _writeJson(SAVED_PLACES_KEY, next);
    return { saved: clean, created: true };
  }

  function removeSavedPlace(latitude, longitude) {
    const key = _placeKey(latitude, longitude);
    const next = getSavedPlaces().filter((item) => _placeKey(item.latitude, item.longitude) !== key);
    _writeJson(SAVED_PLACES_KEY, next);
    return next;
  }

  function clearSavedPlaces() {
    try {
      localStorage.removeItem(SAVED_PLACES_KEY);
    } catch (_err) {
      // Ignore storage errors
    }
  }

  function getSearchHistory() {
    return _readJsonList(SEARCH_HISTORY_KEY).filter(
      (p) => p && p.name && typeof p.latitude === "number" && typeof p.longitude === "number"
    );
  }

  function recordSearchHistory(place) {
    if (!place || typeof place.latitude !== "number" || typeof place.longitude !== "number") return;
    const clean = {
      name: String(place.name || "Selected location").trim().slice(0, 80),
      region: String(place.region || "").trim().slice(0, 80),
      country: String(place.country || "").trim().slice(0, 80),
      latitude: Number(Number(place.latitude).toFixed(4)),
      longitude: Number(Number(place.longitude).toFixed(4)),
      searched_at: new Date().toISOString(),
    };
    const key = _placeKey(clean.latitude, clean.longitude);
    const list = getSearchHistory().filter((item) => _placeKey(item.latitude, item.longitude) !== key);
    _writeJson(SEARCH_HISTORY_KEY, [clean, ...list].slice(0, MAX_HISTORY_ITEMS));
  }

  function clearSearchHistory() {
    try {
      localStorage.removeItem(SEARCH_HISTORY_KEY);
    } catch (_err) {
      // Ignore storage errors
    }
  }

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      document.querySelectorAll(".search-results:not([hidden])").forEach((box) => {
        box.hidden = true;
        box.innerHTML = "";
      });
    }
  });

  const PREFS_KEY = "giwp_preferences";

  function defaultPrefs() {
    const t = (window.APP_CONFIG && window.APP_CONFIG.defaultThresholds) || {
      heavy_rain_mm: 64.5,
      heat_temp_c: 40.0,
      strong_wind_kmh: 40.0,
    };
    return {
      temp_unit: "C",
      wind_unit: "kmh",
      heavy_rain_mm: t.heavy_rain_mm,
      heat_temp_c: t.heat_temp_c,
      strong_wind_kmh: t.strong_wind_kmh,
    };
  }

  function getPreferences() {
    const base = defaultPrefs();
    try {
      const raw = localStorage.getItem(PREFS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        return Object.assign(base, parsed);
      }
    } catch (_err) {
      // Ignore storage errors
    }
    return base;
  }

  function savePreferencesLocal(prefs) {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch (_err) {
      // Ignore storage errors
    }
  }

  function convertTemp(valueC, prefs) {
    if (valueC == null || Number.isNaN(Number(valueC))) return null;
    const p = prefs || getPreferences();
    return p.temp_unit === "F" ? Number(valueC) * 9 / 5 + 32 : Number(valueC);
  }

  function tempUnitLabel(prefs) {
    return (prefs || getPreferences()).temp_unit === "F" ? "°F" : "°C";
  }

  function windUnitLabel(prefs) {
    return (prefs || getPreferences()).wind_unit === "mph" ? "mph" : "km/h";
  }

  function formatTemp(valueC, decimals) {
    const v = convertTemp(valueC);
    if (v === null) return "—";
    const d = decimals == null ? 0 : decimals;
    return `${v.toFixed(d)}${tempUnitLabel()}`;
  }

  function formatTempNum(valueC, decimals) {
    const v = convertTemp(valueC);
    if (v === null) return "—";
    return v.toFixed(decimals == null ? 0 : decimals);
  }

  function convertWind(valueKmh, prefs) {
    if (valueKmh == null || Number.isNaN(Number(valueKmh))) return null;
    const p = prefs || getPreferences();
    return p.wind_unit === "mph" ? Number(valueKmh) * 0.621371 : Number(valueKmh);
  }

  function formatWind(valueKmh, decimals) {
    const v = convertWind(valueKmh);
    if (v === null) return "—";
    return `${v.toFixed(decimals == null ? 0 : decimals)} ${windUnitLabel()}`;
  }

  function thresholdQuery() {
    const p = getPreferences();
    return `rain_limit=${encodeURIComponent(p.heavy_rain_mm)}&heat_limit=${encodeURIComponent(p.heat_temp_c)}&wind_limit=${encodeURIComponent(p.strong_wind_kmh)}`;
  }

  function humidityLabel(value) {
    if (value == null) return "";
    if (value < 35) return "dry";
    if (value <= 65) return "comfortable";
    return "humid";
  }

  function formatAlertValue(item) {
    if (item.metric === "temp_c" && item.raw_value != null) {
      return formatTemp(item.raw_value, 1).replace(/\.0(°[CF])$/, "$1");
    }
    if (item.metric === "wind_kmh" && item.raw_value != null) {
      return formatWind(item.raw_value, 0);
    }
    return item.value || "—";
  }

  function setupPreferencesDialog() {
    const dialog = document.getElementById("prefs-dialog");
    const form = document.getElementById("prefs-form");
    if (!dialog || !form) return;

    const tempSel = document.getElementById("pref-temp-unit");
    const windSel = document.getElementById("pref-wind-unit");
    const rainInput = document.getElementById("pref-rain-limit");
    const heatInput = document.getElementById("pref-heat-limit");
    const windInput = document.getElementById("pref-wind-limit");
    const heatLabel = document.getElementById("pref-heat-label");
    const windLabel = document.getElementById("pref-wind-label");
    const errEl = document.getElementById("prefs-error");
    const closeBtn = document.getElementById("prefs-close-btn");
    const resetBtn = document.getElementById("prefs-reset-btn");

    function updateUnitLabels() {
      heatLabel.textContent = tempSel.value === "F" ? "Heat (°F)" : "Heat (°C)";
      windLabel.textContent = windSel.value === "mph" ? "Strong wind (mph)" : "Strong wind (km/h)";
    }

    function fillForm(prefs) {
      tempSel.value = prefs.temp_unit;
      windSel.value = prefs.wind_unit;
      rainInput.value = Number(prefs.heavy_rain_mm).toFixed(1).replace(/\.0$/, "");
      heatInput.value =
        prefs.temp_unit === "F"
          ? Math.round(prefs.heat_temp_c * 9 / 5 + 32)
          : Number(prefs.heat_temp_c).toFixed(1).replace(/\.0$/, "");
      windInput.value =
        prefs.wind_unit === "mph"
          ? Math.round(prefs.strong_wind_kmh * 0.621371)
          : Number(prefs.strong_wind_kmh).toFixed(0);
      updateUnitLabels();
      errEl.hidden = true;
    }

    function openDialog() {
      fillForm(getPreferences());
      if (typeof dialog.showModal === "function") dialog.showModal();
    }

    document.querySelectorAll("#open-prefs-btn, [data-open-prefs]").forEach((btn) => {
      btn.addEventListener("click", openDialog);
    });
    if (closeBtn) closeBtn.addEventListener("click", () => dialog.close());
    tempSel.addEventListener("change", () => {
      const val = Number(heatInput.value);
      if (!Number.isNaN(val)) {
        heatInput.value =
          tempSel.value === "F"
            ? Math.round(val * 9 / 5 + 32)
            : Math.round((val - 32) * 5 / 9);
      }
      updateUnitLabels();
    });
    windSel.addEventListener("change", () => {
      const val = Number(windInput.value);
      if (!Number.isNaN(val)) {
        windInput.value =
          windSel.value === "mph"
            ? Math.round(val * 0.621371)
            : Math.round(val / 0.621371);
      }
      updateUnitLabels();
    });
    if (resetBtn) {
      resetBtn.addEventListener("click", () => fillForm(defaultPrefs()));
    }

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      errEl.hidden = true;

      const tUnit = tempSel.value === "F" ? "F" : "C";
      const wUnit = windSel.value === "mph" ? "mph" : "kmh";
      const rainMm = Number(rainInput.value);
      const heatRaw = Number(heatInput.value);
      const windRaw = Number(windInput.value);
      const heatC = tUnit === "F" ? (heatRaw - 32) * 5 / 9 : heatRaw;
      const windKmh = wUnit === "mph" ? windRaw / 0.621371 : windRaw;

      const prefs = {
        temp_unit: tUnit,
        wind_unit: wUnit,
        heavy_rain_mm: Number(rainMm.toFixed(1)),
        heat_temp_c: Number(heatC.toFixed(1)),
        strong_wind_kmh: Number(windKmh.toFixed(1)),
      };

      savePreferencesLocal(prefs);
      dialog.close();
      window.dispatchEvent(new CustomEvent("giwp:prefs-changed", { detail: prefs }));
    });
  }

  function resetPreferences() {
    try {
      localStorage.removeItem(PREFS_KEY);
    } catch (_err) {
      // Ignore storage errors
    }
    const defaults = defaultPrefs();
    window.dispatchEvent(new CustomEvent("giwp:prefs-changed", { detail: defaults }));
    return defaults;
  }

  function clearAllBrowserData() {
    clearSavedPlaces();
    clearSearchHistory();
    try {
      localStorage.removeItem(PREFS_KEY);
      localStorage.removeItem(LANG_STORAGE_KEY);
      localStorage.removeItem("giwp_active_location");
    } catch (_err) {
      // Ignore storage errors
    }
    document.cookie = "giwp_lang=en; path=/; max-age=0; SameSite=Lax";
  }

  function tr(path, vars) {
    const parts = path.split(".");
    let cur = window.I18N || {};
    for (const part of parts) {
      if (cur && typeof cur === "object" && part in cur) cur = cur[part];
      else return path;
    }
    if (typeof cur !== "string") return path;
    if (!vars) return cur;
    return cur.replace(/\{(\w+)\}/g, (_m, key) => (key in vars ? String(vars[key]) : `{${key}}`));
  }

  function trWeather(label) {
    const dict = (window.I18N && window.I18N.weather) || {};
    return dict[label] || label || "—";
  }

  function trAqi(label) {
    const dict = (window.I18N && window.I18N.aqi) || {};
    return dict[label] || label || "—";
  }

  function trHumidity(label, isShort) {
    if (!label) return "";
    const dict = (window.I18N && window.I18N.humidity) || {};
    const key = isShort ? `short_${label}` : label;
    return dict[key] || label;
  }

  function setupLanguageSwitch() {
    document.querySelectorAll("[data-lang-choice]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const chosen = btn.getAttribute("data-lang-choice") === "ta" ? "ta" : "en";
        if (chosen === window.APP_LANG) return;
        // Persist in cookie + localStorage so SSR and client match immediately
        document.cookie = `giwp_lang=${chosen}; path=/; max-age=31536000; SameSite=Lax`;
        try {
          localStorage.setItem(LANG_STORAGE_KEY, chosen);
        } catch (_err) {
          // Ignore storage errors
        }
        window.location.reload();
      });
    });
  }

  function setupMobileMoreMenu() {
    const moreBtn = document.getElementById("mobile-more-btn");
    const moreMenu = document.getElementById("mobile-more-menu");
    if (!moreBtn || !moreMenu) return;

    function closeMenu() {
      moreMenu.hidden = true;
      moreBtn.setAttribute("aria-expanded", "false");
    }

    moreBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      const willOpen = moreMenu.hidden;
      moreMenu.hidden = !willOpen;
      moreBtn.setAttribute("aria-expanded", willOpen ? "true" : "false");
    });

    document.addEventListener("click", (event) => {
      if (!moreMenu.hidden && !moreMenu.contains(event.target) && !moreBtn.contains(event.target)) {
        closeMenu();
      }
    });

    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !moreMenu.hidden) {
        closeMenu();
        moreBtn.focus();
      }
    });
  }

  document.addEventListener("DOMContentLoaded", () => {
    hydrateIcons();
    setupPreferencesDialog();
    setupLanguageSwitch();
    setupMobileMoreMenu();
  });

  return {
    iconSvg,
    hydrateIcons,
    escapeHtml,
    formatCoords,
    getActiveLocation,
    saveActiveLocation,
    setStatus,
    getCsrfToken,
    setCsrfToken,
    apiFetch,
    getSavedPlaces,
    addSavedPlace,
    removeSavedPlace,
    clearSavedPlaces,
    getSearchHistory,
    recordSearchHistory,
    clearSearchHistory,
    getPreferences,
    resetPreferences,
    clearAllBrowserData,
    convertTemp,
    convertWind,
    tempUnitLabel,
    windUnitLabel,
    formatTemp,
    formatTempNum,
    formatWind,
    thresholdQuery,
    humidityLabel,
    formatAlertValue,
    tr,
    trWeather,
    trAqi,
    trHumidity,
  };
})();
