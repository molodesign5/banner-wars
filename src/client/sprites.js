// src/client/sprites.js
// Browser-only inline SVG sprite store with {{COLOR}} faction tokens and offscreen caching.

const DEFAULT_FALLBACK_COLOR = '#8c7a5b';
const RASTER_SIZE = 128;
const SVG_NS = ['http:', '', 'www.w3.org', '2000', 'svg'].join('/');

const INFANTRY_BASE = (crest) => `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 64 64">
  <path d="M32 5 L53 13 V30 C53 45 42 54 32 60 C22 54 11 45 11 30 V13 Z"
        fill="{{COLOR}}" stroke="#1b1f24" stroke-width="3.4" stroke-linejoin="round"/>
  <path d="M32 10 L48 16 V30 C48 41 40 49 32 54 C24 49 16 41 16 30 V16 Z"
        fill="none" stroke="rgba(255,255,255,0.28)" stroke-width="1.6"/>
  ${crest}
</svg>`;

const CAVALRY_BASE = (crest) => `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 64 64">
  <circle cx="32" cy="32" r="27" fill="{{COLOR}}" stroke="#1b1f24" stroke-width="3.4"/>
  <path d="M18 48 L21 31 L16 25 L26 15 L31 9 L35 16 L46 23 L48 31 L40 34 L35 29 L33 36 L43 48 Z"
        fill="#f2ecd8" stroke="#1b1f24" stroke-width="2.8" stroke-linejoin="round"/>
  <path d="M24 18 L21 29 M28 14 L25 27" stroke="#b9b09a" stroke-width="2" stroke-linecap="round"/>
  <circle cx="34" cy="21" r="2.1" fill="#1b1f24"/>
  ${crest}
</svg>`;

const ARTILLERY_BASE = (crest) => `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 64 64">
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

export const DEFAULT_SPRITE_MANIFEST = {
  infantry: INFANTRY_BASE(SWORDS_ART),
  infantry_atk: INFANTRY_BASE(SWORDS_ART + ATK_CREST),
  infantry_def: INFANTRY_BASE(SWORDS_ART + DEF_CREST),

  cavalry: CAVALRY_BASE(''),
  cavalry_atk: CAVALRY_BASE(ATK_CREST),
  cavalry_def: CAVALRY_BASE(DEF_CREST),

  artillery: ARTILLERY_BASE(''),
  artillery_atk: ARTILLERY_BASE(ATK_CREST),
  artillery_def: ARTILLERY_BASE(DEF_CREST),

// src/client/sprites.js — heroic-fantasy terrain & map landmark SVGs inside DEFAULT_SPRITE_MANIFEST
  meadow: `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 64 64">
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

  forest: `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 64 64">
    <rect x="19" y="45" width="5" height="10" fill="#462e1c" stroke="#1b1f24" stroke-width="2.2"/>
    <polygon points="21.5,14 9,34 34,34" fill="#23482b" stroke="#1b1f24" stroke-width="2.5" stroke-linejoin="round"/>
    <polygon points="21.5,24 7,46 36,46" fill="#2f5e38" stroke="#1b1f24" stroke-width="2.5" stroke-linejoin="round"/>
    <rect x="38" y="44" width="6" height="12" fill="#4a311e" stroke="#1b1f24" stroke-width="2.4"/>
    <polygon points="41,7 25,31 57,31" fill="#2d5a36" stroke="#1b1f24" stroke-width="2.7" stroke-linejoin="round"/>
    <polygon points="41,19 22,45 60,45" fill="#3d7847" stroke="#1b1f24" stroke-width="2.7" stroke-linejoin="round"/>
    <path d="M41 11 L33 28 M41 22 L31 42" stroke="rgba(235,245,210,0.22)" stroke-width="1.8"/>
  </svg>`,

  hill: `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 64 64">
    <path d="M4 52 L22 18 L36 39 L46 25 L60 52 Z"
          fill="#8c8066" stroke="#1b1f24" stroke-width="2.8" stroke-linejoin="round"/>
    <path d="M22 18 L28 31 L23 36 L27 52 L36 39 Z" fill="#6f644d" opacity="0.65"/>
    <path d="M22 18 L16 30 L22 27 L27 31 Z" fill="#f2ece0" stroke="#1b1f24" stroke-width="1.4" stroke-linejoin="round"/>
    <path d="M46 25 L41 33 L46 31 L50 34 Z" fill="#e6dfd0" stroke="#1b1f24" stroke-width="1.4" stroke-linejoin="round"/>
    <path d="M12 44 L17 39 M44 45 L51 40" stroke="#d9ccb0" stroke-width="1.8" stroke-linecap="round" opacity="0.65"/>
  </svg>`,

  water: `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 64 64">
    <path d="M6 21 Q19 11 32 21 T58 21" fill="none" stroke="#8fd0ec" stroke-width="4.2" stroke-linecap="round"/>
    <path d="M8 35 Q20 26 32 35 T56 35" fill="none" stroke="#d4f1fc" stroke-width="4.2" stroke-linecap="round"/>
    <path d="M12 49 Q22 42 32 49 T52 49" fill="none" stroke="#6db6d9" stroke-width="3.6" stroke-linecap="round"/>
    <ellipse cx="22" cy="42" rx="4.5" ry="2.2" fill="#b7ae99" stroke="#1b1f24" stroke-width="1.5"/>
    <ellipse cx="42" cy="28" rx="4" ry="2" fill="#b7ae99" stroke="#1b1f24" stroke-width="1.5"/>
  </svg>`,

  fortress: `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 64 64">
    <line x1="32" y1="5" x2="32" y2="18" stroke="#1b1f24" stroke-width="2.4"/>
    <polygon points="32,6 45,10 32,14" fill="#d9534f" stroke="#1b1f24" stroke-width="1.6" stroke-linejoin="round"/>
    <path d="M11 55 V18 H19 V24 H25 V17 H39 V24 H45 V18 H53 V55 Z"
          fill="#cfc7b6" stroke="#1b1f24" stroke-width="3" stroke-linejoin="round"/>
    <path d="M25 55 V40 A7 7 0 0 1 39 40 V55 Z" fill="#2a2421" stroke="#1b1f24" stroke-width="2.4"/>
    <path d="M29 40 V54 M35 40 V54 M25 46 H39" stroke="#6c655c" stroke-width="1.4"/>
  </svg>`,

  caravan: `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 64 64">
    <path d="M6 53 H58" stroke="#6c5d45" stroke-width="3.2" stroke-dasharray="7 5" stroke-linecap="round"/>
    <path d="M12 37 C12 20 52 20 52 37 Z" fill="#f3ebd6" stroke="#1b1f24" stroke-width="2.8" stroke-linejoin="round"/>
    <path d="M24 23 V36 M40 23 V36" stroke="#c8bc9e" stroke-width="1.8"/>
    <rect x="10" y="35" width="44" height="9" rx="2" fill="#7a5130" stroke="#1b1f24" stroke-width="2.8"/>
    <circle cx="20" cy="47" r="6" fill="#e5b43c" stroke="#1b1f24" stroke-width="2.6"/>
    <circle cx="44" cy="47" r="6" fill="#e5b43c" stroke="#1b1f24" stroke-width="2.6"/>
  </svg>`,

  runner: `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 64 64">
    <path d="M28 24 L10 38 L22 44 L34 32 Z" fill="{{COLOR}}" stroke="#1b1f24" stroke-width="3" stroke-linejoin="round"/>
    <circle cx="36" cy="18" r="8" fill="#d7dde2" stroke="#1b1f24" stroke-width="3"/>
    <path d="M26 28 H44 L40 48 H28 Z" fill="{{COLOR}}" stroke="#1b1f24" stroke-width="3" stroke-linejoin="round"/>
    <path d="M42 32 L56 20" stroke="#f2ecd8" stroke-width="4" stroke-linecap="round"/>
  </svg>`,

   hexTile: `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160" viewBox="0 0 120 120">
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

  hexRingSelect: `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160" viewBox="0 0 120 120">
    <polygon points="60,4 109,32 109,88 60,116 11,88 11,32"
             fill="rgba(255,248,220,0.16)" stroke="#f6cf63" stroke-width="5.5" stroke-linejoin="round"/>
  </svg>`,

  hexRingAttack: `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160" viewBox="0 0 120 120">
    <polygon points="60,4 109,32 109,88 60,116 11,88 11,32"
             fill="rgba(255,120,70,0.2)" stroke="#ff6a45" stroke-width="5" stroke-dasharray="10 6" stroke-linejoin="round"/>
  </svg>`,

  hexRingMove: `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160" viewBox="0 0 120 120">
    <polygon points="60,4 109,32 109,88 60,116 11,88 11,32"
             fill="rgba(130,220,255,0.18)" stroke="#7fd8ff" stroke-width="4.5" stroke-linejoin="round"/>
  </svg>`,

  compassRose: `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160" viewBox="0 0 120 120">
    <circle cx="60" cy="60" r="42" fill="none" stroke="rgba(226,208,162,0.38)" stroke-width="1.8"/>
    <circle cx="60" cy="60" r="35" fill="none" stroke="rgba(226,208,162,0.25)" stroke-width="1.2" stroke-dasharray="3 4"/>
    <polygon points="60,10 68,52 60,60 52,52" fill="#e6cf95" stroke="#1b1f24" stroke-width="1.8"/>
    <polygon points="60,110 68,68 60,60 52,68" fill="#8f7e58" stroke="#1b1f24" stroke-width="1.8"/>
    <polygon points="10,60 52,52 60,60 52,68" fill="#8f7e58" stroke="#1b1f24" stroke-width="1.8"/>
    <polygon points="110,60 68,52 60,60 68,68" fill="#c7b280" stroke="#1b1f24" stroke-width="1.8"/>
    <circle cx="60" cy="60" r="5" fill="#f6cf63" stroke="#1b1f24" stroke-width="1.8"/>
  </svg>`,
  hexForest: `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="-105 -105 210 210" width="210" height="210">
  <defs>
    <clipPath id="hex-forest">
      <polygon points="0,-92 79.67,-46 79.67,46 0,92 -79.67,46 -79.67,-46"/>
    </clipPath>
  </defs>
  <polygon points="0,-100 86.6,-50 86.6,50 0,100 -86.6,50 -86.6,-50" fill="#d9c69e" stroke="#3c4a2e" stroke-width="4" stroke-linejoin="round"/>
  <g clip-path="url(#hex-forest)">
    <rect x="-95" y="-95" width="190" height="190" fill="#4e7d44"/>
    <path d="M-95,22 Q-20,6 95,24 L95,95 L-95,95 Z" fill="#3d6635"/>
    <g stroke="#1e361a" stroke-width="2" stroke-linejoin="round">
      <rect x="-41" y="4" width="6" height="12" fill="#6b4423"/>
      <polygon points="-38,-36 -58,-8 -18,-8" fill="#2d5a27"/>
      <polygon points="-38,-22 -61,8 -15,8" fill="#234a1e"/>
      <rect x="35" y="6" width="6" height="12" fill="#6b4423"/>
      <polygon points="38,-34 18,-6 58,-6" fill="#2d5a27"/>
      <polygon points="38,-20 15,10 61,10" fill="#234a1e"/>
      <rect x="-3" y="14" width="6" height="13" fill="#6b4423"/>
      <polygon points="0,-28 -22,2 22,2" fill="#3a7332"/>
      <polygon points="0,-13 -25,18 25,18" fill="#2d5a27"/>
    </g>
    <text x="0" y="-56" text-anchor="middle" font-family="Georgia, serif" font-size="11" font-weight="bold" letter-spacing="1.5" fill="#e9f5e1">FOREST</text>
  </g>
  <polygon points="0,-92 79.67,-46 79.67,46 0,92 -79.67,46 -79.67,-46" fill="none" stroke="{{COLOR}}" stroke-width="2.5" stroke-linejoin="round"/>
</svg>`,
  hexFortress: `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="-105 -105 210 210" width="210" height="210">
  <defs>
    <clipPath id="hex-fortress">
      <polygon points="0,-92 79.67,-46 79.67,46 0,92 -79.67,46 -79.67,-46"/>
    </clipPath>
  </defs>
  <polygon points="0,-100 86.6,-50 86.6,50 0,100 -86.6,50 -86.6,-50" fill="#d9c69e" stroke="#45484f" stroke-width="4" stroke-linejoin="round"/>
  <g clip-path="url(#hex-fortress)">
    <rect x="-95" y="-95" width="190" height="190" fill="#9ea4ad"/>
    <path d="M-95,28 H95 V95 H-95 Z" fill="#7c828c"/>
    <g stroke="#2f3238" stroke-width="2.2" stroke-linejoin="round">
      <polygon points="-42,-16 -32,-16 -32,-8 -24,-8 -24,-16 -14,-16 -14,-8 -6,-8 -6,-16 6,-16 6,-8 14,-8 14,-16 24,-16 24,-8 32,-8 32,-16 42,-16 42,28 -42,28" fill="#6f7580"/>
      <rect x="-15" y="-34" width="30" height="24" fill="#858c96"/>
      <polygon points="-18,-34 -18,-42 -10,-42 -10,-34 -4,-34 -4,-42 4,-42 4,-34 10,-34 10,-42 18,-42 18,-34" fill="#6f7580"/>
      <path d="M-11,28 V10 A11,11 0 0,1 11,10 V28 Z" fill="#3a291e"/>
    </g>
    <text x="0" y="-56" text-anchor="middle" font-family="Georgia, serif" font-size="11" font-weight="bold" letter-spacing="1.2" fill="#23262b">FORTRESS</text>
  </g>
  <polygon points="0,-92 79.67,-46 79.67,46 0,92 -79.67,46 -79.67,-46" fill="none" stroke="{{COLOR}}" stroke-width="2.5" stroke-linejoin="round"/>
</svg>`,
  hexHill: `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="-105 -105 210 210" width="210" height="210">
  <defs>
    <clipPath id="hex-hill">
      <polygon points="0,-92 79.67,-46 79.67,46 0,92 -79.67,46 -79.67,-46"/>
    </clipPath>
  </defs>
  <polygon points="0,-100 86.6,-50 86.6,50 0,100 -86.6,50 -86.6,-50" fill="#d9c69e" stroke="#5e3a24" stroke-width="4" stroke-linejoin="round"/>
  <g clip-path="url(#hex-hill)">
    <rect x="-95" y="-95" width="190" height="190" fill="#d99b66"/>
    <path d="M-86,28 Q-38,-44 10,28 Z" fill="#b86b3b" stroke="#6e3b1c" stroke-width="2"/>
    <path d="M-12,30 Q36,-48 86,30 Z" fill="#a65a2e" stroke="#6e3b1c" stroke-width="2"/>
    <path d="M-56,34 Q0,-34 56,34 Z" fill="#c97b46" stroke="#6e3b1c" stroke-width="2.2"/>
    <path d="M-95,28 H95 V95 H-95 Z" fill="#8f4c27"/>
    <path d="M-18,-2 Q0,-12 18,-2" fill="none" stroke="#e6b081" stroke-width="2" stroke-linecap="round"/>
    <text x="0" y="-56" text-anchor="middle" font-family="Georgia, serif" font-size="11" font-weight="bold" letter-spacing="1.5" fill="#4f2912">HILL</text>
  </g>
  <polygon points="0,-92 79.67,-46 79.67,46 0,92 -79.67,46 -79.67,-46" fill="none" stroke="{{COLOR}}" stroke-width="2.5" stroke-linejoin="round"/>
</svg>`,
  hexPlain: `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="-105 -105 210 210" width="210" height="210">
  <defs>
    <clipPath id="hex-plain">
      <polygon points="0,-92 79.67,-46 79.67,46 0,92 -79.67,46 -79.67,-46"/>
    </clipPath>
  </defs>
  <polygon points="0,-100 86.6,-50 86.6,50 0,100 -86.6,50 -86.6,-50" fill="#d9c69e" stroke="#5c4a32" stroke-width="4" stroke-linejoin="round"/>
  <g clip-path="url(#hex-plain)">
    <rect x="-95" y="-95" width="190" height="190" fill="#c7d66d"/>
    <path d="M-95,10 Q-40,-15 15,8 T95,-5 L95,95 L-95,95 Z" fill="#b4c855"/>
    <path d="M-95,42 Q-30,24 30,44 T95,35 L95,95 L-95,95 Z" fill="#9fb542"/>
    <g stroke="#7d912b" stroke-width="2.5" stroke-linecap="round" fill="none">
      <path d="M-48,-18 q-3,-9 -8,-12 M-48,-18 q3,-10 7,-13 M-48,-18 v-14"/>
      <path d="M36,-24 q-3,-9 -8,-12 M36,-24 q3,-10 7,-13 M36,-24 v-14"/>
      <path d="M-22,22 q-3,-8 -7,-11 M-22,22 q3,-9 6,-12"/>
      <path d="M44,18 q-3,-8 -7,-11 M44,18 q3,-9 6,-12"/>
    </g>
    <text x="0" y="-56" text-anchor="middle" font-family="Georgia, serif" font-size="11" font-weight="bold" letter-spacing="1.5" fill="#475417">PLAIN</text>
  </g>
  <polygon points="0,-92 79.67,-46 79.67,46 0,92 -79.67,46 -79.67,-46" fill="none" stroke="{{COLOR}}" stroke-width="2.5" stroke-linejoin="round"/>
</svg>`,
  hexRailway: `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="-105 -105 210 210" width="210" height="210">
  <defs>
    <clipPath id="hex-railway">
      <polygon points="0,-92 79.67,-46 79.67,46 0,92 -79.67,46 -79.67,-46"/>
    </clipPath>
  </defs>
  <polygon points="0,-100 86.6,-50 86.6,50 0,100 -86.6,50 -86.6,-50" fill="#d9c69e" stroke="#4a4038" stroke-width="4" stroke-linejoin="round"/>
  <g clip-path="url(#hex-railway)">
    <rect x="-95" y="-95" width="190" height="190" fill="#cbb793"/>
    <line x1="-90" y1="22" x2="90" y2="-28" stroke="#998b78" stroke-width="34"/>
    <line x1="-90" y1="22" x2="90" y2="-28" stroke="#634128" stroke-width="26" stroke-dasharray="6,10"/>
    <line x1="-92" y1="15" x2="88" y2="-35" stroke="#3b4047" stroke-width="3.5"/>
    <line x1="-88" y1="29" x2="92" y2="-21" stroke="#3b4047" stroke-width="3.5"/>
    <text x="0" y="-56" text-anchor="middle" font-family="Georgia, serif" font-size="11" font-weight="bold" letter-spacing="1.2" fill="#3a3028">RAILWAY</text>
  </g>
  <polygon points="0,-92 79.67,-46 79.67,46 0,92 -79.67,46 -79.67,-46" fill="none" stroke="{{COLOR}}" stroke-width="2.5" stroke-linejoin="round"/>
</svg>`,
  hexRiver: `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="-105 -105 210 210" width="210" height="210">
  <defs>
    <clipPath id="hex-river">
      <polygon points="0,-92 79.67,-46 79.67,46 0,92 -79.67,46 -79.67,-46"/>
    </clipPath>
  </defs>
  <polygon points="0,-100 86.6,-50 86.6,50 0,100 -86.6,50 -86.6,-50" fill="#d9c69e" stroke="#2c536e" stroke-width="4" stroke-linejoin="round"/>
  <g clip-path="url(#hex-river)">
    <rect x="-95" y="-95" width="190" height="190" fill="#8fc272"/>
    <path d="M-92,-38 C-28,-38 -42,26 92,16" fill="none" stroke="#e6d2a2" stroke-width="42" stroke-linecap="round"/>
    <path d="M-92,-38 C-28,-38 -42,26 92,16" fill="none" stroke="#3b8ec2" stroke-width="32" stroke-linecap="round"/>
    <path d="M-78,-38 C-34,-38 -36,12 18,16 M34,18 C52,18 68,18 82,16" fill="none" stroke="#a7dcf7" stroke-width="3" stroke-linecap="round"/>
    <text x="0" y="-56" text-anchor="middle" font-family="Georgia, serif" font-size="11" font-weight="bold" letter-spacing="1.5" fill="#1e4057">RIVER</text>
  </g>
  <polygon points="0,-92 79.67,-46 79.67,46 0,92 -79.67,46 -79.67,-46" fill="none" stroke="{{COLOR}}" stroke-width="2.5" stroke-linejoin="round"/>
</svg>`,
  hexTile: `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160" viewBox="0 0 120 120">
    <defs>
      <linearGradient id="hexBevel" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#ffffff" stop-opacity="0.24"/>
        <stop offset="55%" stop-color="#ffffff" stop-opacity="0"/>
        <stop offset="100%" stop-color="#14181e" stop-opacity="0.34"/>
      </linearGradient>
    </defs>
    <polygon points="60,4 109,32 109,88 60,116 11,88 11,32"
             fill="var(--color, #3b82f6)" stroke="#1d1a14" stroke-width="4" stroke-linejoin="round"/>
    <polygon points="60,4 109,32 109,88 60,116 11,88 11,32"
             fill="url(#hexBevel)"/>
    <polygon points="60,11 103,35.5 103,84.5 60,109 17,84.5 17,35.5"
             fill="none" stroke="rgba(248,240,216,0.34)" stroke-width="1.6" stroke-linejoin="round"/>
  </svg>`,
  hexRingSelect: `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160" viewBox="0 0 120 120">
    <polygon points="60,4 109,32 109,88 60,116 11,88 11,32"
             fill="rgba(255,248,220,0.16)" stroke="#f6cf63" stroke-width="5.5" stroke-linejoin="round"/>
  </svg>`,
  hexRingAttack: `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160" viewBox="0 0 120 120">
    <polygon points="60,4 109,32 109,88 60,116 11,88 11,32"
             fill="rgba(255,120,70,0.2)" stroke="#ff6a45" stroke-width="5" stroke-dasharray="10 6" stroke-linejoin="round"/>
  </svg>`,
  hexRingMove: `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160" viewBox="0 0 120 120">
    <polygon points="60,4 109,32 109,88 60,116 11,88 11,32"
             fill="rgba(130,220,255,0.18)" stroke="#7fd8ff" stroke-width="4.5" stroke-linejoin="round"/>
  </svg>`,
  compassRose: `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160" viewBox="0 0 120 120">
    <circle cx="60" cy="60" r="42" fill="none" stroke="rgba(226,208,162,0.38)" stroke-width="1.8"/>
    <circle cx="60" cy="60" r="35" fill="none" stroke="rgba(226,208,162,0.25)" stroke-width="1.2" stroke-dasharray="3 4"/>
    <polygon points="60,10 68,52 60,60 52,52" fill="#e6cf95" stroke="#1b1f24" stroke-width="1.8"/>
    <polygon points="60,110 68,68 60,60 52,68" fill="#8f7e58" stroke="#1b1f24" stroke-width="1.8"/>
    <polygon points="10,60 52,52 60,60 52,68" fill="#8f7e58" stroke="#1b1f24" stroke-width="1.8"/>
    <polygon points="110,60 68,52 60,60 68,68" fill="#c7b280" stroke="#1b1f24" stroke-width="1.8"/>
    <circle cx="60" cy="60" r="5" fill="#f6cf63" stroke="#1b1f24" stroke-width="1.8"/>
  </svg>`,

  hexLake: `<?xml version="1.0" encoding="UTF-8"?>
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="-105 -105 210 210" width="210" height="210">
    <polygon points="0,-100 86.6,-50 86.6,50 0,100 -86.6,50 -86.6,-50" fill="#d9c69e" stroke="#2c536e" stroke-width="4" stroke-linejoin="round"/>
    <polygon points="0,-92 79.67,-46 79.67,46 0,92 -79.67,46 -79.67,-46" fill="#9bc777"/>
    <polygon points="-79.67,28 79.67,28 79.67,46 0,92 -79.67,46" fill="#82b060"/>
    <path d="M-46,-2 C-52,-22 -24,-38 6,-34 C36,-30 56,-12 50,12 C44,34 22,50 -8,50 C-38,50 -56,30 -50,10 C-48,4 -44,4 -46,-2 Z" fill="#e6d2a2" stroke="#8a7a52" stroke-width="2"/>
    <path d="M-38,-1 C-43,-17 -20,-30 5,-27 C29,-24 46,-9 41,10 C36,28 18,41 -7,41 C-31,41 -46,25 -41,9 C-39,4 -36,4 -38,-1 Z" fill="#3b8ec2" stroke="#1e4057" stroke-width="2"/>
    <ellipse cx="-2" cy="4" rx="22" ry="13" fill="#68b6d9" opacity="0.55"/>
    <path d="M-24,2 Q-8,-5 8,2 M-6,18 Q10,12 24,18" fill="none" stroke="#c7ecfa" stroke-width="3" stroke-linecap="round"/>
    <circle cx="-48" cy="-22" r="9" fill="#3a7332" stroke="#1e361a" stroke-width="2"/>
    <circle cx="48" cy="34" r="10" fill="#2d5a27" stroke="#1e361a" stroke-width="2"/>
    <text x="0" y="-56" text-anchor="middle" font-family="Georgia, serif" font-size="11" font-weight="bold" letter-spacing="1.5" fill="#1e4057">LAKE</text>
    <polygon points="0,-92 79.67,-46 79.67,46 0,92 -79.67,46 -79.67,-46" fill="none" stroke="{{COLOR}}" stroke-width="2.5" stroke-linejoin="round"/>
  </svg>`,

    hexFarmland: `<?xml version="1.0" encoding="UTF-8"?>
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="-105 -105 210 210" width="210" height="210">
    <polygon points="0,-100 86.6,-50 86.6,50 0,100 -86.6,50 -86.6,-50" fill="#d9c69e" stroke="#6b5626" stroke-width="4" stroke-linejoin="round"/>
    <polygon points="0,-92 79.67,-46 79.67,46 0,92 -79.67,46 -79.67,-46" fill="#c7bf74"/>
    <polygon points="-79.67,26 79.67,26 79.67,46 0,92 -79.67,46" fill="#b0a95f"/>
    <polygon points="-58,-12 -8,-24 -4,8 -54,18" fill="#e6c45c" stroke="#7d6020" stroke-width="2.2" stroke-linejoin="round"/>
    <path d="M-49,-6 L-15,-14 M-47,2 L-13,-6 M-45,10 L-11,2" stroke="#b8902e" stroke-width="2.4" stroke-linecap="round"/>
    <polygon points="6,-24 56,-12 52,18 2,8" fill="#a8c264" stroke="#53662b" stroke-width="2.2" stroke-linejoin="round"/>
    <path d="M16,-14 L13,4 M29,-11 L26,7 M42,-8 L39,10" stroke="#78943c" stroke-width="2.4" stroke-linecap="round"/>
    <polygon points="-48,26 4,16 14,48 -36,56" fill="#d49e46" stroke="#75501c" stroke-width="2.2" stroke-linejoin="round"/>
    <path d="M-38,32 L-2,25 M-34,40 L2,33 M-30,48 L6,41" stroke="#9e6d22" stroke-width="2.4" stroke-linecap="round"/>
    <g stroke="#2d1b14" stroke-width="2.2" stroke-linejoin="round">
      <polygon points="-14,-4 14,-4 14,15 -14,15" fill="#a64f38"/>
      <polygon points="-19,-4 0,-19 19,-4" fill="#7d3624"/>
    </g>
    <text x="0" y="-56" text-anchor="middle" font-family="Georgia, serif" font-size="11" font-weight="bold" letter-spacing="1.2" fill="#4f3b14">FARMLAND</text>
    <polygon points="0,-92 79.67,-46 79.67,46 0,92 -79.67,46 -79.67,-46" fill="none" stroke="{{COLOR}}" stroke-width="2.5" stroke-linejoin="round"/>
  </svg>`,

    hexRuins: `<?xml version="1.0" encoding="UTF-8"?>
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="-105 -105 210 210" width="210" height="210">
    <polygon points="0,-100 86.6,-50 86.6,50 0,100 -86.6,50 -86.6,-50" fill="#d9c69e" stroke="#474a3e" stroke-width="4" stroke-linejoin="round"/>
    <polygon points="0,-92 79.67,-46 79.67,46 0,92 -79.67,46 -79.67,-46" fill="#9ca382"/>
    <polygon points="-79.67,28 79.67,28 79.67,46 0,92 -79.67,46" fill="#7d8566"/>
    <g stroke="#2b2822" stroke-width="2.2" stroke-linejoin="round">
      <path d="M-44,28 V-24 H-28 V-10 H-10 V-24 H6 V28 H-8 V8 A11,11 0 0,0 -30,8 V28 Z" fill="#c7c2b3"/>
      <polygon points="18,-12 33,-12 33,28 18,28" fill="#aba697"/>
      <polygon points="15,-12 33,-21 36,-12" fill="#d9d4c7"/>
      <polygon points="39,6 52,6 52,28 39,28" fill="#9c9789"/>
      <polygon points="-56,32 -40,22 -30,34" fill="#aba697"/>
    </g>
    <circle cx="-38" cy="-24" r="7" fill="#3a7332" stroke="#1e361a" stroke-width="1.8"/>
    <circle cx="4" cy="-19" r="6" fill="#2d5a27" stroke="#1e361a" stroke-width="1.8"/>
    <text x="0" y="-56" text-anchor="middle" font-family="Georgia, serif" font-size="11" font-weight="bold" letter-spacing="1.5" fill="#2b2d24">RUINS</text>
    <polygon points="0,-92 79.67,-46 79.67,46 0,92 -79.67,46 -79.67,-46" fill="none" stroke="{{COLOR}}" stroke-width="2.5" stroke-linejoin="round"/>
  </svg>`,

};

export function buildSvgDataUrl(template, colour) {
  const fill = colour || DEFAULT_FALLBACK_COLOR;
  const svg = template
    .replace(/xmlns="[^"]*"/, `xmlns="${SVG_NS}"`)
    .replaceAll('{{COLOR}}', fill)
    .replaceAll(/var\(--color,\s*#[0-9a-f]+\)/g, fill)
    .replaceAll('{{INCOME}}', '1');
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

  function setManifest(next = DEFAULT_SPRITE_MANIFEST) {
    templates.clear();
    for (const [key, value] of Object.entries(next)) templates.set(key, value);
    clearTintCache();
    notify('*', null);
  }

  function clearTintCache() {
    rasterCache.clear();
    pending.clear();
  }

  async function loadOverrides(svgs) {
    if (!svgs || typeof svgs !== 'object') return;
    for (const [key, src] of Object.entries(svgs)) {
      try {
        let svgText = src;
        if (typeof src === 'string' && !src.trim().startsWith('<')) {
          const res = await fetch(src);
          svgText = await res.text();
        }
        register(key, svgText);
      } catch (err) {
        console.warn(`Sprite override failed to load: ${key}`, err);
      }
    }
  }

  return { preload, getTinted, drawOrFallback, register, setManifest, loadOverrides, subscribe, clearTintCache };
}
