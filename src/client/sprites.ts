// src/client/sprites.ts
// Browser-only inline SVG sprite store with {{COLOR}} faction tokens and offscreen caching.

export type SpriteDrawFallback = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
) => void;

export interface DrawOrFallbackOptions {
  colour?: string | null;
  fallback?: SpriteDrawFallback;
}

export interface PreloadResult {
  key: string;
  colour: string | null;
  ok: boolean;
}

export type SpriteListener = (key: string, colour: string | null) => void;

export interface SpriteStore {
  preload: (colours?: Array<string | null>) => Promise<PreloadResult[]>;
  getTinted: (key: string, colour?: string | null) => HTMLCanvasElement | null;
  drawOrFallback: (
    ctx: CanvasRenderingContext2D,
    key: string,
    x: number,
    y: number,
    w: number,
    h: number,
    options?: DrawOrFallbackOptions,
  ) => boolean;
  register: (key: string, svgTemplate: string) => void;
  subscribe: (fn: SpriteListener) => () => boolean;
  clearTintCache: () => void;
}

const DEFAULT_FALLBACK_COLOR = '#8c7a5b';
const RASTER_SIZE = 128;
const SVG_NS = ['http:', '', 'www.w3.org', '2000', 'svg'].join('/');

const INFANTRY_BASE = (crest: string): string => `<svg xmlns="http://w3.org" width="128" height="128" viewBox="0 0 64 64">
  <path d="M32 5 L53 13 V30 C53 45 42 54 32 60 C22 54 11 45 11 30 V13 Z"
        fill="{{COLOR}}" stroke="#1b1f24" stroke-width="3.4" stroke-linejoin="round"/>
  <path d="M32 10 L48 16 V30 C48 41 40 49 32 54 C24 49 16 41 16 30 V16 Z"
        fill="none" stroke="rgba(255,255,255,0.28)" stroke-width="1.6"/>
  ${crest}
</svg>`;

const CAVALRY_BASE = (crest: string): string => `<svg xmlns="http://w3.org" width="128" height="128" viewBox="0 0 64 64">
  <circle cx="32" cy="32" r="27" fill="{{COLOR}}" stroke="#1b1f24" stroke-width="3.4"/>
  <path d="M18 48 L21 31 L16 25 L26 15 L31 9 L35 16 L46 23 L48 31 L40 34 L35 29 L33 36 L43 48 Z"
        fill="#f2ecd8" stroke="#1b1f24" stroke-width="2.8" stroke-linejoin="round"/>
  <path d="M24 18 L21 29 M28 14 L25 27" stroke="#b9b09a" stroke-width="2" stroke-linecap="round"/>
  <circle cx="34" cy="21" r="2.1" fill="#1b1f24"/>
  ${crest}
</svg>`;

const ARTILLERY_BASE = (crest: string): string => `<svg xmlns="http://w3.org" width="128" height="128" viewBox="0 0 64 64">
  <circle cx="32" cy="32" r="27" fill="{{COLOR}}" stroke="#1b1f24" stroke-width="3.4"/>
  <path d="M14 33 L46 19 L50 28 L19 41 Z"
        fill="#d7dde2" stroke="#1b1f24" stroke-width="2.8" stroke-linejoin="round"/>
  <ellipse cx="48" cy="23.5" rx="2.6" ry="5" transform="rotate(-23 48 23.5)"
           fill="#262b31" stroke="#1b1f24" stroke-width="2"/>
  <circle cx="28" cy="43" r="9.5" fill="#e5b43c" stroke="#1b1f24" stroke-width="2.8"/>
  <circle cx="28" cy="43" r="3" fill="#1b1f24"/>
  ${crest}
</svg>`;

// Attacker: crossed gold chevron spearhead at top; Defender: silver tower crown at top
const ATK_CREST = `<path d="M23 11 L32 4 L41 11" fill="none" stroke="#f6cf63" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/>`;
const DEF_CREST = `<path d="M23 12 V7 H27 V10 H30 V7 H34 V10 H37 V7 H41 V12 Z" fill="#e6edf3" stroke="#1b1f24" stroke-width="1.8" stroke-linejoin="round"/>`;

const SWORDS_ART = `
  <path d="M20 43 L44 19 M44 43 L20 19" stroke="#f2ecd8" stroke-width="4.2" stroke-linecap="round"/>
  <path d="M18 36 L28 46 M46 36 L36 46" stroke="#e5b43c" stroke-width="3.2" stroke-linecap="round"/>`;

export const DEFAULT_SPRITE_MANIFEST: Record<string, string> = {
  infantry: INFANTRY_BASE(SWORDS_ART),
  infantry_atk: INFANTRY_BASE(SWORDS_ART + ATK_CREST),
  infantry_def: INFANTRY_BASE(SWORDS_ART + DEF_CREST),

  cavalry: CAVALRY_BASE(''),
  cavalry_atk: CAVALRY_BASE(ATK_CREST),
  cavalry_def: CAVALRY_BASE(DEF_CREST),

  artillery: ARTILLERY_BASE(''),
  artillery_atk: ARTILLERY_BASE(ATK_CREST),
  artillery_def: ARTILLERY_BASE(DEF_CREST),

  // src/client/sprites.ts — heroic-fantasy terrain & map landmark SVGs inside DEFAULT_SPRITE_MANIFEST
  meadow: `<svg xmlns="http://w3.org" width="128" height="128" viewBox="0 0 64 64">
    <path d="M12 24 Q10 17 7 14 M12 24 Q13 15 14 11 M12 24 Q16 17 19 15"
          fill="none" stroke="rgba(34,58,28,0.4)" stroke-width="2.1" stroke-linecap="round"/>
    <path d="M44 21 Q42 15 39 12 M44 21 Q45 13 46 10 M44 21 Q48 15 51 13"
          fill="none" stroke="rgba(46,74,36,0.34)" stroke-width="2" stroke-linecap="round"/>
    <path d="M29 36 Q27 29 24 26 M29 36 Q30 27 31 23 M29 36 Q33 29 36 27 M29 36 Q35 32 38 31"
          fill="none" stroke="rgba(30,52,24,0.42)" stroke-width="2.2" stroke-linecap="round"/>
    <path d="M16 51 Q14 45 11 42 M16 51 Q17 43 18 40 M16 51 Q20 45 23 43"
          fill="none" stroke="rgba(46,74,36,0.36)" stroke-width="2" stroke-linecap="round"/>
    <path d="M49 48 Q47 41 44 38 M49 48 Q50 39 51 35 M49 48 Q53 41 56 39"
          fill="none" stroke="rgba(34,58,28,0.4)" stroke-width="2.1" stroke-linecap="round"/>
    <path d="M14 23 L15 15 M31 35 L32 26 M50 47 L51 39"
          fill="none" stroke="rgba(168,204,118,0.32)" stroke-width="1.3" stroke-linecap="round"/>
  </svg>`,

  forest: `<svg xmlns="http://w3.org" width="128" height="128" viewBox="0 0 64 64">
    <rect x="19" y="45" width="5" height="10" fill="#462e1c" stroke="#1b1f24" stroke-width="2.2"/>
    <polygon points="21.5,14 9,34 34,34" fill="#23482b" stroke="#1b1f24" stroke-width="2.5" stroke-linejoin="round"/>
    <polygon points="21.5,24 7,46 36,46" fill="#2f5e38" stroke="#1b1f24" stroke-width="2.5" stroke-linejoin="round"/>
    <rect x="38" y="44" width="6" height="12" fill="#4a311e" stroke="#1b1f24" stroke-width="2.4"/>
    <polygon points="41,7 25,31 57,31" fill="#2d5a36" stroke="#1b1f24" stroke-width="2.7" stroke-linejoin="round"/>
    <polygon points="41,19 22,45 60,45" fill="#3d7847" stroke="#1b1f24" stroke-width="2.7" stroke-linejoin="round"/>
    <path d="M41 11 L33 28 M41 22 L31 42" stroke="rgba(235,245,210,0.22)" stroke-width="1.8"/>
  </svg>`,

  hill: `<svg xmlns="http://w3.org" width="128" height="128" viewBox="0 0 64 64">
    <path d="M4 52 L22 18 L36 39 L46 25 L60 52 Z"
          fill="#8c8066" stroke="#1b1f24" stroke-width="2.8" stroke-linejoin="round"/>
    <path d="M22 18 L28 31 L23 36 L27 52 L36 39 Z" fill="#6f644d" opacity="0.65"/>
    <path d="M22 18 L16 30 L22 27 L27 31 Z" fill="#f2ece0" stroke="#1b1f24" stroke-width="1.4" stroke-linejoin="round"/>
    <path d="M46 25 L41 33 L46 31 L50 34 Z" fill="#e6dfd0" stroke="#1b1f24" stroke-width="1.4" stroke-linejoin="round"/>
    <path d="M12 44 L17 39 M44 45 L51 40" stroke="#d9ccb0" stroke-width="1.8" stroke-linecap="round" opacity="0.65"/>
  </svg>`,

  water: `<svg xmlns="http://w3.org" width="128" height="128" viewBox="0 0 64 64">
    <path d="M6 21 Q19 11 32 21 T58 21" fill="none" stroke="#8fd0ec" stroke-width="4.2" stroke-linecap="round"/>
    <path d="M8 35 Q20 26 32 35 T56 35" fill="none" stroke="#d4f1fc" stroke-width="4.2" stroke-linecap="round"/>
    <path d="M12 49 Q22 42 32 49 T52 49" fill="none" stroke="#6db6d9" stroke-width="3.6" stroke-linecap="round"/>
    <ellipse cx="22" cy="42" rx="4.5" ry="2.2" fill="#b7ae99" stroke="#1b1f24" stroke-width="1.5"/>
    <ellipse cx="42" cy="28" rx="4" ry="2" fill="#b7ae99" stroke="#1b1f24" stroke-width="1.5"/>
  </svg>`,

  fortress: `<svg xmlns="http://w3.org" width="128" height="128" viewBox="0 0 64 64">
    <line x1="32" y1="5" x2="32" y2="18" stroke="#1b1f24" stroke-width="2.4"/>
    <polygon points="32,6 45,10 32,14" fill="#d9534f" stroke="#1b1f24" stroke-width="1.6" stroke-linejoin="round"/>
    <path d="M11 55 V18 H19 V24 H25 V17 H39 V24 H45 V18 H53 V55 Z"
          fill="#cfc7b6" stroke="#1b1f24" stroke-width="3" stroke-linejoin="round"/>
    <path d="M25 55 V40 A7 7 0 0 1 39 40 V55 Z" fill="#2a2421" stroke="#1b1f24" stroke-width="2.4"/>
    <path d="M29 40 V54 M35 40 V54 M25 46 H39" stroke="#6c655c" stroke-width="1.4"/>
  </svg>`,

  caravan: `<svg xmlns="http://w3.org" width="128" height="128" viewBox="0 0 64 64">
    <path d="M6 53 H58" stroke="#6c5d45" stroke-width="3.2" stroke-dasharray="7 5" stroke-linecap="round"/>
    <path d="M12 37 C12 20 52 20 52 37 Z" fill="#f3ebd6" stroke="#1b1f24" stroke-width="2.8" stroke-linejoin="round"/>
    <path d="M24 23 V36 M40 23 V36" stroke="#c8bc9e" stroke-width="1.8"/>
    <rect x="10" y="35" width="44" height="9" rx="2" fill="#7a5130" stroke="#1b1f24" stroke-width="2.8"/>
    <circle cx="20" cy="47" r="6" fill="#e5b43c" stroke="#1b1f24" stroke-width="2.6"/>
    <circle cx="44" cy="47" r="6" fill="#e5b43c" stroke="#1b1f24" stroke-width="2.6"/>
  </svg>`,

  runner: `<svg xmlns="http://w3.org" width="128" height="128" viewBox="0 0 64 64">
    <path d="M28 24 L10 38 L22 44 L34 32 Z" fill="{{COLOR}}" stroke="#1b1f24" stroke-width="3" stroke-linejoin="round"/>
    <circle cx="36" cy="18" r="8" fill="#d7dde2" stroke="#1b1f24" stroke-width="3"/>
    <path d="M26 28 H44 L40 48 H28 Z" fill="{{COLOR}}" stroke="#1b1f24" stroke-width="3" stroke-linejoin="round"/>
    <path d="M42 32 L56 20" stroke="#f2ecd8" stroke-width="4" stroke-linecap="round"/>
  </svg>`,

  hexTile: `<svg xmlns="http://w3.org" width="160" height="160" viewBox="0 0 120 120">
    <defs>
      <linearGradient id="hexBevel" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#ffffff" stop-opacity="0.24"/>
        <stop offset="55%" stop-color="#ffffff" stop-opacity="0"/>
        <stop offset="100%" stop-color="#14181e" stop-opacity="0.34"/>
      </linearGradient>
    </defs>
    <polygon points="60,4 109,32 109,88 60,116 11,88 11,32"
             fill="{{COLOR}}" stroke="#1d1a14" stroke-width="4" stroke-linejoin="round"/>
    <polygon points="60,4 109,32 109,88 60,116 11,88 11,32"
             fill="url(#hexBevel)"/>
    <polygon points="60,11 103,35.5 103,84.5 60,109 17,84.5 17,35.5"
             fill="none" stroke="rgba(248,240,216,0.34)" stroke-width="1.6" stroke-linejoin="round"/>
  </svg>`,

  hexRingSelect: `<svg xmlns="http://w3.org" width="160" height="160" viewBox="0 0 120 120">
    <polygon points="60,4 109,32 109,88 60,116 11,88 11,32"
             fill="rgba(255,248,220,0.16)" stroke="#f6cf63" stroke-width="5.5" stroke-linejoin="round"/>
  </svg>`,

  hexRingAttack: `<svg xmlns="http://w3.org" width="160" height="160" viewBox="0 0 120 120">
    <polygon points="60,4 109,32 109,88 60,116 11,88 11,32"
             fill="rgba(255,120,70,0.2)" stroke="#ff6a45" stroke-width="5" stroke-dasharray="10 6" stroke-linejoin="round"/>
  </svg>`,

  hexRingMove: `<svg xmlns="http://w3.org" width="160" height="160" viewBox="0 0 120 120">
    <polygon points="60,4 109,32 109,88 60,116 11,88 11,32"
             fill="rgba(130,220,255,0.18)" stroke="#7fd8ff" stroke-width="4.5" stroke-linejoin="round"/>
  </svg>`,

  compassRose: `<svg xmlns="http://w3.org" width="160" height="160" viewBox="0 0 120 120">
    <circle cx="60" cy="60" r="42" fill="none" stroke="rgba(226,208,162,0.38)" stroke-width="1.8"/>
    <circle cx="60" cy="60" r="35" fill="none" stroke="rgba(226,208,162,0.25)" stroke-width="1.2" stroke-dasharray="3 4"/>
    <polygon points="60,10 68,52 60,60 52,52" fill="#e6cf95" stroke="#1b1f24" stroke-width="1.8"/>
    <polygon points="60,110 68,68 60,60 52,68" fill="#8f7e58" stroke="#1b1f24" stroke-width="1.8"/>
    <polygon points="10,60 52,52 60,60 52,68" fill="#8f7e58" stroke="#1b1f24" stroke-width="1.8"/>
    <polygon points="110,60 68,52 60,60 68,68" fill="#c7b280" stroke="#1b1f24" stroke-width="1.8"/>
    <circle cx="60" cy="60" r="5" fill="#f6cf63" stroke="#1b1f24" stroke-width="1.8"/>
  </svg>`,
};

function buildSvgDataUrl(template: string, colour: string | null): string {
  const fill = colour || DEFAULT_FALLBACK_COLOR;
  const svg = template
    .replace(/xmlns="[^"]*"/, `xmlns="${SVG_NS}"`)
    .replaceAll('{{COLOR}}', fill);
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export function createSpriteStore(manifest: Record<string, string> = DEFAULT_SPRITE_MANIFEST): SpriteStore {
  const templates = new Map<string, string>(Object.entries(manifest));
  const rasterCache = new Map<string, HTMLCanvasElement>();
  const pending = new Set<string>();
  const listeners = new Set<SpriteListener>();

  function notify(key: string, colour: string | null): void {
    for (const fn of listeners) fn(key, colour);
  }

  function subscribe(fn: SpriteListener): () => boolean {
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  function rasterize(key: string, colour: string | null): HTMLCanvasElement | null {
    const template = templates.get(key);
    if (!template || typeof document === 'undefined') return null;

    const cacheKey = `${key}|${colour || ''}`;
    const cached = rasterCache.get(cacheKey);
    if (cached) return cached;
    if (pending.has(cacheKey)) return null;

    pending.add(cacheKey);
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      const offscreen = document.createElement('canvas');
      offscreen.width = RASTER_SIZE;
      offscreen.height = RASTER_SIZE;
      const ctx = offscreen.getContext('2d');
      if (ctx) ctx.drawImage(img, 0, 0, RASTER_SIZE, RASTER_SIZE);
      rasterCache.set(cacheKey, offscreen);
      pending.delete(cacheKey);
      notify(key, colour);
    };
    img.onerror = err => {
      pending.delete(cacheKey);
      console.warn(`Sprite failed to load: ${key}`, err);
    };
    img.src = buildSvgDataUrl(template, colour);
    return null;
  }

  function preload(colours: Array<string | null> = [null]): Promise<PreloadResult[]> {
    const jobs: Promise<PreloadResult>[] = [];
    for (const [key, template] of templates.entries()) {
      for (const colour of colours) {
        const cacheKey = `${key}|${colour || ''}`;
        if (rasterCache.has(cacheKey)) continue;
        jobs.push(
          new Promise<PreloadResult>(resolve => {
            const img = new Image();
            img.decoding = 'async';
            img.onload = () => {
              const offscreen = document.createElement('canvas');
              offscreen.width = RASTER_SIZE;
              offscreen.height = RASTER_SIZE;
              const ctx = offscreen.getContext('2d');
              if (ctx) ctx.drawImage(img, 0, 0, RASTER_SIZE, RASTER_SIZE);
              rasterCache.set(cacheKey, offscreen);
              resolve({ key, colour, ok: true });
            };
            img.onerror = () => resolve({ key, colour, ok: false });
            img.src = buildSvgDataUrl(template, colour);
          }),
        );
      }
    }
    return Promise.all(jobs);
  }

  function getTinted(key: string, colour: string | null = null): HTMLCanvasElement | null {
    return rasterize(key, colour);
  }

  function drawOrFallback(
    ctx: CanvasRenderingContext2D,
    key: string,
    x: number,
    y: number,
    w: number,
    h: number,
    { colour = null, fallback }: DrawOrFallbackOptions = {},
  ): boolean {
    const source = getTinted(key, colour);
    if (source) {
      ctx.drawImage(source, x, y, w, h);
      return true;
    }
    if (typeof fallback === 'function') fallback(ctx, x, y, w, h);
    return false;
  }

  function register(key: string, svgTemplate: string): void {
    templates.set(key, svgTemplate);
    for (const cacheKey of rasterCache.keys()) {
      if (cacheKey.startsWith(`${key}|`)) rasterCache.delete(cacheKey);
    }
  }

  function clearTintCache(): void {
    rasterCache.clear();
    pending.clear();
  }

  return { preload, getTinted, drawOrFallback, register, subscribe, clearTintCache };
}
