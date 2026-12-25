// src/client/sprites.js
// Browser-only inline SVG sprite store with {{COLOR}} faction tokens and offscreen caching.

const DEFAULT_FALLBACK_COLOR = '#8c7a5b';
const RASTER_SIZE = 128;
const SVG_NS = ['http:', '', 'www.w3.org', '2000', 'svg'].join('/');

export const DEFAULT_SPRITE_MANIFEST = {
  infantry: `<svg xmlns="http://w3.org" width="128" height="128" viewBox="0 0 64 64">
    <path d="M32 6 L52 14 V31 C52 45 42 54 32 59 C22 54 12 45 12 31 V14 Z"
          fill="{{COLOR}}" stroke="#1b1f24" stroke-width="3.5" stroke-linejoin="round"/>
    <path d="M21 43 L43 19 M43 43 L21 19"
          stroke="#f2ecd8" stroke-width="4" stroke-linecap="round"/>
    <path d="M19 37 L27 45 M45 37 L37 45"
          stroke="#e5b43c" stroke-width="3.2" stroke-linecap="round"/>
  </svg>`,

  cavalry: `<svg xmlns="http://w3.org" width="128" height="128" viewBox="0 0 64 64">
    <circle cx="32" cy="32" r="26" fill="{{COLOR}}" stroke="#1b1f24" stroke-width="3.5"/>
    <path d="M20 48 L22 33 L18 27 L27 17 L31 12 L34 17 L44 23 L46 31 L39 33 L35 29 L33 36 L41 48 Z"
          fill="#f2ecd8" stroke="#1b1f24" stroke-width="3" stroke-linejoin="round"/>
    <circle cx="33" cy="22" r="2" fill="#1b1f24"/>
  </svg>`,

  artillery: `<svg xmlns="http://w3.org" width="128" height="128" viewBox="0 0 64 64">
    <circle cx="32" cy="32" r="26" fill="{{COLOR}}" stroke="#1b1f24" stroke-width="3.5"/>
    <path d="M16 33 L46 21 L49 29 L20 40 Z"
          fill="#d7dde2" stroke="#1b1f24" stroke-width="3" stroke-linejoin="round"/>
    <circle cx="29" cy="42" r="9" fill="#e5b43c" stroke="#1b1f24" stroke-width="3"/>
    <circle cx="29" cy="42" r="3" fill="#1b1f24"/>
  </svg>`,

  forest: `<svg xmlns="http://w3.org" width="128" height="128" viewBox="0 0 64 64">
    <rect x="29" y="45" width="6" height="11" fill="#4a3321" stroke="#1b1f24" stroke-width="2.5"/>
    <polygon points="32,8 14,32 50,32" fill="#2d5a36" stroke="#1b1f24" stroke-width="3" stroke-linejoin="round"/>
    <polygon points="32,20 11,46 53,46" fill="#3a7244" stroke="#1b1f24" stroke-width="3" stroke-linejoin="round"/>
  </svg>`,

  hill: `<svg xmlns="http://w3.org" width="128" height="128" viewBox="0 0 64 64">
    <path d="M6 50 L24 22 L37 39 L45 28 L58 50 Z"
          fill="#8f856d" stroke="#1b1f24" stroke-width="3" stroke-linejoin="round"/>
    <path d="M24 22 L19 31 L25 29 L29 32 Z" fill="#e8e3d5"/>
  </svg>`,

  water: `<svg xmlns="http://w3.org" width="128" height="128" viewBox="0 0 64 64">
    <path d="M8 24 Q20 14 32 24 T56 24" fill="none" stroke="#9ad7f0" stroke-width="4.5" stroke-linecap="round"/>
    <path d="M8 38 Q20 28 32 38 T56 38" fill="none" stroke="#c8ebfa" stroke-width="4.5" stroke-linecap="round"/>
    <path d="M12 50 Q22 43 32 50 T52 50" fill="none" stroke="#7ec4e3" stroke-width="4" stroke-linecap="round"/>
  </svg>`,

  fortress: `<svg xmlns="http://w3.org" width="128" height="128" viewBox="0 0 64 64">
    <path d="M12 54 V16 H20 V23 H28 V16 H36 V23 H44 V16 H52 V54 Z"
          fill="#c9c2b2" stroke="#1b1f24" stroke-width="3.2" stroke-linejoin="round"/>
    <path d="M26 54 V40 A6 6 0 0 1 38 40 V54 Z" fill="#2b2623" stroke="#1b1f24" stroke-width="2.5"/>
  </svg>`,

  // Heroic-fantasy supply caravan / stone road marker for Rail Dash targets
  railway: `<svg xmlns="http://w3.org" width="128" height="128" viewBox="0 0 64 64">
    <path d="M12 38 C12 22 52 22 52 38 Z" fill="#efe6cf" stroke="#1b1f24" stroke-width="3" stroke-linejoin="round"/>
    <rect x="10" y="36" width="44" height="9" rx="2" fill="#7a5130" stroke="#1b1f24" stroke-width="3"/>
    <circle cx="20" cy="48" r="6" fill="#e5b43c" stroke="#1b1f24" stroke-width="2.8"/>
    <circle cx="44" cy="48" r="6" fill="#e5b43c" stroke="#1b1f24" stroke-width="2.8"/>
  </svg>`,

  runner: `<svg xmlns="http://w3.org" width="128" height="128" viewBox="0 0 64 64">
    <path d="M28 24 L10 38 L22 44 L34 32 Z" fill="{{COLOR}}" stroke="#1b1f24" stroke-width="3" stroke-linejoin="round"/>
    <circle cx="36" cy="18" r="8" fill="#d7dde2" stroke="#1b1f24" stroke-width="3"/>
    <path d="M26 28 H44 L40 48 H28 Z" fill="{{COLOR}}" stroke="#1b1f24" stroke-width="3" stroke-linejoin="round"/>
    <path d="M42 32 L56 20" stroke="#f2ecd8" stroke-width="4" stroke-linecap="round"/>
  </svg>`,
};

function buildSvgDataUrl(template, colour) {
  const fill = colour || DEFAULT_FALLBACK_COLOR;
  const svg = template
    .replace(/xmlns="[^"]*"/, `xmlns="${SVG_NS}"`)
    .replaceAll('{{COLOR}}', fill);
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export function createSpriteStore(manifest = DEFAULT_SPRITE_MANIFEST) {
  const templates = new Map(Object.entries(manifest));
  const rasterCache = new Map();
  const pending = new Set();
  const listeners = new Set();

  function notify(key, colour) {
    for (const fn of listeners) fn(key, colour);
  }

  function subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  function rasterize(key, colour) {
    const template = templates.get(key);
    if (!template || typeof document === 'undefined') return null;

    const cacheKey = `${key}|${colour || ''}`;
    if (rasterCache.has(cacheKey)) return rasterCache.get(cacheKey);
    if (pending.has(cacheKey)) return null;

    pending.add(cacheKey);
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      const offscreen = document.createElement('canvas');
      offscreen.width = RASTER_SIZE;
      offscreen.height = RASTER_SIZE;
      offscreen.getContext('2d').drawImage(img, 0, 0, RASTER_SIZE, RASTER_SIZE);
      rasterCache.set(cacheKey, offscreen);
      pending.delete(cacheKey);
      notify(key, colour);
    };
    img.onerror = (err) => {
      pending.delete(cacheKey);
      console.warn(`Sprite failed to load: ${key}`, err);
    };
    img.src = buildSvgDataUrl(template, colour);
    return null;
  }

  function preload(colours = [null]) {
    const jobs = [];
    for (const key of templates.keys()) {
      for (const colour of colours) {
        const template = templates.get(key);
        const cacheKey = `${key}|${colour || ''}`;
        if (rasterCache.has(cacheKey)) continue;
        jobs.push(
          new Promise((resolve) => {
            const img = new Image();
            img.decoding = 'async';
            img.onload = () => {
              const offscreen = document.createElement('canvas');
              offscreen.width = RASTER_SIZE;
              offscreen.height = RASTER_SIZE;
              offscreen.getContext('2d').drawImage(img, 0, 0, RASTER_SIZE, RASTER_SIZE);
              rasterCache.set(cacheKey, offscreen);
              resolve({ key, colour, ok: true });
            };
            img.onerror = () => resolve({ key, colour, ok: false });
            img.src = buildSvgDataUrl(template, colour);
          })
        );
      }
    }
    return Promise.all(jobs);
  }

  function getTinted(key, colour = null) {
    return rasterize(key, colour);
  }

  function drawOrFallback(ctx, key, x, y, w, h, { colour = null, fallback } = {}) {
    const source = getTinted(key, colour);
    if (source) {
      ctx.drawImage(source, x, y, w, h);
      return true;
    }
    if (typeof fallback === 'function') fallback(ctx, x, y, w, h);
    return false;
  }

  function register(key, svgTemplate) {
    templates.set(key, svgTemplate);
    for (const cacheKey of rasterCache.keys()) {
      if (cacheKey.startsWith(`${key}|`)) rasterCache.delete(cacheKey);
    }
  }

  function clearTintCache() {
    rasterCache.clear();
    pending.clear();
  }

  return { preload, getTinted, drawOrFallback, register, subscribe, clearTintCache };
}
