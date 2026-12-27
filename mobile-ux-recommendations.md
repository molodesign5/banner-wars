# Banner Wars: Mobile-Friendly UX Recommendations

Actionable changes tailored to the current hex canvas (`src/client/mapView.js`), pan/zoom controller (`src/client/camera.js`), and UI controller (`src/client/main.js`).

## 1. Multi-Touch Camera Controls (`src/client/camera.js`)

- **Add two-finger pinch-to-zoom alongside one-finger pan.** Track active touches in a `Map` keyed by `ev.pointerId`. When one pointer is active, pan the map; when two pointers are active, zoom around the midpoint between both fingers using the same world-coordinate lock already used by `onWheel`.
- **Suppress tap-clicks during pinch gestures.** If a second finger touches down at any point before all pointers lift, mark the gesture as a camera gesture so lifting the last finger never fires a tile selection or badge click.
- **Keep `touch-action: none` on `#map` only.** Leave side panels, modals, and logs with default vertical scrolling (`touch-action: pan-y`) so players can scroll turn logs and setup forms normally.
- **Expose quick zoom and recenter buttons for one-handed play.** Provide compact `+`, `-`, and `Reset` buttons floating over a corner of the canvas for players holding a phone with one thumb.

```js
// Sketch for tracking 1-finger pan and 2-finger pinch inside createCamera()
const pointers = new Map(); // pointerId -> { x, y }
let lastPinchDist = null;
let multiTouchActive = false;

function pinchMetrics() {
  const [a, b] = [...pointers.values()];
  return {
    dist: Math.hypot(b.x - a.x, b.y - a.y) || 1,
    midX: (a.x + b.x) * 0.5,
    midY: (a.y + b.y) * 0.5,
  };
}
```

## 2. Touch-Sized Hit Targets (`src/client/mapView.js`)

- **Decouple visual badge radius from touch hit radius.** Keeping `BADGE_R = 13` preserves clean borders at `zoom = 1`, while computing the hit radius in screen pixels (at least `22px` radius, i.e., `44px` diameter) divided by `this.camera.state.zoom` ensures edge badges stay easy to tap when zoomed out:

```js
actionAtEvent(ev) {
  const { x, y } = this.camera.screenToWorld(ev);
  const minWorldHit = 22 / this.camera.state.zoom;
  return (this.actionBadges ?? []).find((b) => {
    const hitR = Math.max(b.r + 4, minWorldHit);
    return Math.hypot(x - b.x, y - b.y) <= hitR;
  }) ?? null;
}
```

- **Raise `dragThreshold` slightly for touch pointers.** Fingers shift more than mouse clicks during a tap; use `ev.pointerType === 'touch' ? 12 : 8` before switching into drag mode.
- **Avoid hover-only cues.** Replace tooltip-dependent info (`#tooltip` on `mousemove`) with persistent details inside the selected-tile drawer on touch devices (`window.matchMedia('(hover: none)').matches`).

## 3. Hex Tile Placement Without a Keyboard (`src/client/main.js` & `src/client/mapView.js`)

- **Add on-screen Rotate and Place controls.** Right now rotating a frontier hex relies on pressing `R` and previewing with hover (`map.hoverSlot`). On touch screens:
  1. First tap on a dashed open slot locks `pendingSlot = { q, r }` and draws the ghost preview there.
  2. Floating action buttons (`Rotate 60°`, `Place tile`, `Cancel`) appear at the bottom edge of the map while `pendingSlot` is active.
  3. Tapping a different open slot moves `pendingSlot` without committing prematurely.

## 4. Responsive Layout & Bottom Sheet (`css/style.css` & `index.html`)

- **Give the map full viewport height on narrow screens (`<= 860px`).** Use `100dvh` instead of `100vh` so mobile browser address bars never clip bottom buttons, and apply `env(safe-area-inset-bottom)` padding inside fixed bars.
- **Turn `#side` into a collapsible bottom drawer.** Show a compact sticky bar by default with the active banner dot, gold count, income, selected tile summary, and `End turn` button; expand upward on tap to reveal recruitment (`+1` / `+5`), player standings, and the turn log.
- **Prevent accidental double-tap zoom and text selection on HUD buttons.** Set `touch-action: manipulation;` and `user-select: none;` on `.btn` controls.

## 5. Dialogs & Controls (`openMoveDialog`, Mini-Games, Setup)

- **Pair range sliders with `-` / `+` steppers in `openMoveDialog`.** Thin `<input type="range">` thumbs are hard to drag accurately on phones; add `44px x 44px` `-` and `+` buttons beside each unit row alongside `Send all`.
- **Keep mini-game touch buttons pinned to bottom corners.** Place `Jump` on the bottom-left thumb zone and `Attack` on the bottom-right thumb zone during `Citadel Raid` and `Rail Dash`, using `pointerdown` instead of `click` to eliminate tap latency.
- **Use `font-size: 16px` minimum on setup `<input>` and `<select>` fields.** Prevents mobile browsers from auto-zooming the page when editing player names.

## 6. Priority Implementation Order

| Priority | Change | Primary file(s) |
| :--- | :--- | :--- |
| 1 | Scale `actionAtEvent` hit radius to `>= 44px` on screen and bump touch `dragThreshold` to `12px` | `src/client/mapView.js`, `src/client/camera.js` |
| 2 | Tap-to-stage open hex slot plus on-screen `Rotate 60°` / `Place` buttons | `src/client/main.js`, `src/client/mapView.js` |
| 3 | Two-finger pinch-to-zoom and floating `+` / `-` / `Reset` camera controls | `src/client/camera.js` |
| 4 | Collapsible bottom sheet layout with `100dvh` and safe-area padding | `css/style.css`, `index.html` |
| 5 | Unit stepper buttons in `openMoveDialog` and `pointerdown` mini-game buttons | `src/client/main.js`, `src/client/minigameView.js` |
