export function createCamera(canvas, onChange, {
  minZoom = 0.45,
  maxZoom = 2.5,
  zoomStep = 1.12,
  dragThreshold = 5,
} = {}) {
  const state = { x: 0, y: 0, zoom: 1 };
  const pointers = new Map();
  let drag = null;
  let pinch = null;
  let didDrag = false;
  let suppressClick = false;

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
    return { x: (cx - state.x) / state.zoom, y: (cy - state.y) / state.zoom };
  }

  function pinchMetrics() {
    const [a, b] = [...pointers.values()];
    return {
      dist: Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)),
      midX: (a.x + b.x) / 2,
      midY: (a.y + b.y) / 2,
    };
  }

  function onPointerDown(ev) {
    if (ev.button !== 0 && ev.button !== 1) return;
    if (pointers.size === 0) {
      suppressClick = false;
      didDrag = false;
    }
    pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY, type: ev.pointerType });
    canvas.setPointerCapture(ev.pointerId);
    if (pointers.size >= 2) {
      suppressClick = true;
      didDrag = true;
      drag = null;
      pinch = pinchMetrics();
      return;
    }
    didDrag = false;
    drag = {
      pointerId: ev.pointerId,
      startX: ev.clientX,
      startY: ev.clientY,
      camX: state.x,
      camY: state.y,
      moved: false,
      threshold: ev.pointerType === 'touch' ? Math.max(12, dragThreshold) : dragThreshold,
    };
  }

  function onPointerMove(ev) {
    const pointer = pointers.get(ev.pointerId);
    if (!pointer) return;
    pointer.x = ev.clientX;
    pointer.y = ev.clientY;

    if (pointers.size >= 2) {
      const next = pinchMetrics();
      if (pinch) {
        const oldPoint = canvasPoint({ clientX: pinch.midX, clientY: pinch.midY });
        const nextPoint = canvasPoint({ clientX: next.midX, clientY: next.midY });
        const wx = (oldPoint.cx - state.x) / state.zoom;
        const wy = (oldPoint.cy - state.y) / state.zoom;
        const zoom = Math.min(maxZoom, Math.max(minZoom, state.zoom * next.dist / pinch.dist));
        state.zoom = zoom;
        state.x = nextPoint.cx - wx * zoom;
        state.y = nextPoint.cy - wy * zoom;
        onChange();
      }
      pinch = next;
      return;
    }

    if (!drag || ev.pointerId !== drag.pointerId) return;
    const dx = ev.clientX - drag.startX;
    const dy = ev.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) < drag.threshold) return;
    drag.moved = true;
    canvas.style.cursor = 'grabbing';
    const { scaleX, scaleY } = canvasPoint(ev);
    state.x = drag.camX + dx * scaleX;
    state.y = drag.camY + dy * scaleY;
    onChange();
  }

  function endPointer(ev) {
    if (!pointers.has(ev.pointerId)) return;
    pointers.delete(ev.pointerId);
    if (pointers.size === 1) {
      const [[pointerId, p]] = pointers;
      drag = { pointerId, startX: p.x, startY: p.y, camX: state.x, camY: state.y, moved: true, threshold: 0 };
      pinch = null;
    } else if (pointers.size === 0) {
      if (drag?.pointerId === ev.pointerId) didDrag = didDrag || drag.moved;
      drag = null;
      pinch = null;
      canvas.style.cursor = prevCursor;
    }
  }

  function onWheel(ev) {
    ev.preventDefault();
    const { cx, cy } = canvasPoint(ev);
    const wx = (cx - state.x) / state.zoom;
    const wy = (cy - state.y) / state.zoom;
    const factor = ev.deltaY < 0 ? zoomStep : 1 / zoomStep;
    state.zoom = Math.min(maxZoom, Math.max(minZoom, state.zoom * factor));
    state.x = cx - wx * state.zoom;
    state.y = cy - wy * state.zoom;
    onChange();
  }

  function zoomBy(factor) {
    const cx = canvas.width / 2, cy = canvas.height / 2;
    const wx = (cx - state.x) / state.zoom, wy = (cy - state.y) / state.zoom;
    state.zoom = Math.min(maxZoom, Math.max(minZoom, state.zoom * factor));
    state.x = cx - wx * state.zoom;
    state.y = cy - wy * state.zoom;
    onChange();
  }

  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', endPointer);
  canvas.addEventListener('pointercancel', endPointer);
  canvas.addEventListener('wheel', onWheel, { passive: false });

  return {
    state,
    screenToWorld,
    consumeDrag() {
      if (suppressClick) { didDrag = false; return true; }
      const wasDrag = didDrag;
      didDrag = false;
      return wasDrag;
    },
    apply(ctx) { ctx.translate(state.x, state.y); ctx.scale(state.zoom, state.zoom); },
    zoomIn() { zoomBy(zoomStep); },
    zoomOut() { zoomBy(1 / zoomStep); },
    reset() { state.x = 0; state.y = 0; state.zoom = 1; onChange(); },
    destroy() {
      canvas.style.touchAction = prevTouchAction;
      canvas.style.cursor = prevCursor;
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', endPointer);
      canvas.removeEventListener('pointercancel', endPointer);
      canvas.removeEventListener('wheel', onWheel);
    },
  };
}
