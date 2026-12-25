# Banner Wars — Visual Direction (Mockup)

## Theme
Middle-age **heroic fantasy**, "Banner Wars": each faction is a **banner** (color + heraldic
silhouette). Tone is storybook-tactical, not grimdark: readable at small sizes, playable
on a phone, lightweight (pure SVG, no raster assets, no build step).

## Palette
- **Sea / board chrome**: deep teal `#173b4b` → `#0f2a37`, with faint wave lines.
- **Land**: warm parchment `#d6cdaf` base, shaded per-territory by owner (owner color mixed
  with parchment ~22%).
- **Terrain tints**: forest `#2c5c38`, hill `#aa8c5c`, river `#467896`, plain none.
- **Neutral**: `#9a9378`.
- **Factions**: Crimson `#d2473f`, Azure `#3d86d8`, Emerald `#2fa56b`, Amber `#e2a92f`,
  Violet `#8d5fcb`, Teal `#2db3b0`.
- **Accents**: gold `#f4c658` (selection, movable, UI primary), ink `#0a1218` (outlines/text).
- **Feedback**: move targets cyan `#82dcff`, attack targets amber `#ffc446`.

## Shapes & rendering
- Flat 2D, bold silhouettes, 1.5–2px ink outlines, no gradients except sea/board chrome.
- All art is **SVG** (or canvas primitives mirroring the SVG). No external image files.
- Units are **tokens**: circular badge (r ~14–18) with a silhouette + 1-letter fallback,
  colored by owner. Numbers are the stack size, centered.
- Territories are polygon cells (Voronoi-ish) with a central badge; terrain glyphs are small
  silhouettes drawn in ink at low opacity.

## Typography
- Territory / unit names: `Georgia, "Times New Roman", serif`, 600.
- Numbers / UI: `system-ui, sans-serif`, 700.
- Small caps avoided; keep labels short.

## Iconography
- Forest: three pine triangles.
- Hill: two semicircle ridges.
- River: three wavy strokes.
- Fortress: crenellated block.
- Path: winding gold-dashed road (replaces railway marker).
- Movable: small gold dot top-right of badge.

## Unit roster (Milestone 1)
| Unit | Key | Cost | ATK | Move | Range | Role |
|---|---|---|---|---|---|---|
| Infantry | i | 3g | 4 | 2 | 1 | beats Artillery |
| Cavalry  | c | 5g | 5 | 4 | 1 | beats Infantry |
| Artillery | a | 6g | 6 | 1 | 3 | beats Cavalry |

Rock-paper-scissors: Infantry > Artillery > Cavalry > Infantry.

## Proposed future units / creatures (heroic fantasy)
- **Archer** (ranged 2, low melee) — skirmishers.
- **Mage / Battle-priest** — area buffs, holy fire vs undead.
- **Griffin rider** — flying cavalry, ignores terrain.
- **Troll / Ogre** — slow, high HP, regeneration.
- **Dragon** — apex unit, rare, siege.
- **Skeleton / Undead** — cheap, raise from casualties.
- **Golem** — fortress-only defender.
- **Scout / Ranger** — vision & ambush.

These are *proposals only*; rules/data stay unchanged. Real-time mini-games are deferred.

## Map layout
24 territories across 6 regions (Frostmarch, Heartland, Eastmarch, Southwatch, Riverlands,
Sunreach). 4 territories per region; owning all of a region grants +2 gold. Fortresses (F)
and railways (R) mark special targets for the Citadel Raid / Rail Dash mini-games.

## Battle board
8×6 grid. Tiles: plain / forest (defender less damage) / hill (attacker more damage) /
water (blocks). Stacks move then attack once; melee targets strike back; 8 rounds then
attacker withdraws. Retreat costs 10% losses.

## Iteration notes (from feedback)
- Cavalry and artillery silhouettes redrawn; infantry kept.
- Railway markers replaced with path/road markers.
- Hex map keeps hex grid but adds Carcassonne-like inner tiles; player may seed initial tiles.
- Dark map keeps dark-fantasy palette but gains labels/contrast for playability.
- Battle tiles revisited (rounded tiles, clearer terrain).
- Mage, griffin rider, dragon, scout silhouettes redrawn.

## Mini-games
- **Rail Dash**: side-scrolling runner; gaps and crates; jump only.
- **Citadel Raid**: combat runner; spikes, barrels, guards; jump + attack.
- HUD shows lives, kills, progress; tier: perfect/good/fail.

## Mockup files
- `units.svg` — infantry / cavalry / artillery tokens.
- `map.svg` — strategic map mock (parchment over sea, territories, terrain glyphs).
- `map-hex.svg` — hex-grid map variant (regions as hex tiles).
- `battle.svg` — 8×6 battle board mock.
- `creatures.svg` — proposed creature silhouettes.
- `rail-dash.svg` — Rail Dash mini-game mockup.
- `citadel-raid.svg` — Citadel Raid mini-game mockup.
- `index.html` — gallery to view them.

## Map variants (proposals)
1. **Parchment (default)** — warm aged paper over deep sea; best readability.
2. **Hex grid** — territory cells become hexes; clearer adjacency, good for touch.
4. **Region-first zoom** — clicking a region zooms to its 4 territories (future).
5. **Minimap** — corner overview during battles (future).
