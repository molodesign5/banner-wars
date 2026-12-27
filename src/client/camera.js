// src/client/camera.js
export function createCamera(canvas, onChange, {
  minZoom = 0.45,
  maxZoom = 2.5,
  zoomStep = 1.12,
  dragThreshold = 5,
} = {}) {
  const state = { x: 0, y: 0, zoom: 1 };
  let drag = null;
  let didDrag = false;

  const prevTouchAction = canvas.style.touchAction;
  const prevCursor = canvas.style.cursor;
  canvas.style.touchAction = 'none';

  function canvasPoint(ev) {
    const rect = canvas.getBoundingClientRect();
    return {
      cx: (ev.clientX - rect.left) * (canvas.width / rect.width),
      cy: (ev.clientY - rect.top) * (canvas.height / rect.height),
      scaleX: canvas.width / rect.width,
      scaleY: canvas.height / rect.height,
    };
  }

  function screenToWorld(ev) {
    const { cx, cy } = canvasPoint(ev);
    return {
      x: (cx - state.x) / state.zoom,
      y: (cy - state.y) / state.zoom,
    };
  }

  function onPointerDown(ev) {
    if (ev.button !== 0 && ev.button !== 1) return;
    didDrag = false;
    drag = {
      pointerId: ev.pointerId,
      startX: ev.clientX,
      startY: ev.clientY,
      camX: state.x,
      camY: state.y,
      moved: false,
    };
    canvas.setPointerCapture(ev.pointerId);
  }

  function onPointerMove(ev) {
    if (!drag || ev.pointerId !== drag.pointerId) return;
    const dx = ev.clientX - drag.startX;
    const dy = ev.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) < dragThreshold) return;

    drag.moved = true;
    canvas.style.cursor = 'grabbing';
    const { scaleX, scaleY } = canvasPoint(ev);
    state.x = drag.camX + dx * scaleX;
    state.y = drag.camY + dy * scaleY;
    onChange();
  }

  function endDrag(ev) {
    if (!drag || ev.pointerId !== drag.pointerId) return;
    didDrag = drag.moved;
    drag = null;
    canvas.style.cursor = prevCursor;
  }

  function onWheel(ev) {
    ev.preventDefault();
    const { cx, cy } = canvasPoint(ev);
    const wx = (cx - state.x) / state.zoom;
    const wy = (cy - state.y) / state.zoom;

    const factor = ev.deltaY < 0 ? zoomStep : 1 / zoomStep;
    const nextZoom = Math.min(maxZoom, Math.max(minZoom, state.zoom * factor));

    state.zoom = nextZoom;
    state.x = cx - wx * nextZoom;
    state.y = cy - wy * nextZoom;
    onChange();
  }

  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);
  canvas.addEventListener('wheel', onWheel, { passive: false });

  return {
    state,
    screenToWorld,
    consumeDrag() {
      const wasDrag = didDrag;
      didDrag = false;
      return wasDrag;
    },
    apply(ctx) {
      ctx.translate(state.x, state.y);
      ctx.scale(state.zoom, state.zoom);
    },
    reset() {
      state.x = 0;
      state.y = 0;
      state.zoom = 1;
      onChange();
    },
    destroy() {
      canvas.style.touchAction = prevTouchAction;
      canvas.style.cursor = prevCursor;
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', endDrag);
      canvas.removeEventListener('pointercancel', endDrag);
      canvas.removeEventListener('wheel', onWheel);
    },
  };
}
