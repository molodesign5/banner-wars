// @ts-nocheck
export function drawTile(ctx, tileKey, x, y, size, sprites, fallback) {
  if (sprites) {
    sprites.drawOrFallback(ctx, tileKey, x, y, size, size, { fallback });
    return;
  }
  fallback(ctx, x, y, size, size);
}

export function drawUnitStack(ctx, unitKey, colour, x, y, size, sprites, fallback) {
  if (sprites) {
    sprites.drawOrFallback(ctx, unitKey, x, y, size, size, { colour, fallback });
    return;
  }
  fallback(ctx, x, y, size, size);
}

export function drawBox(ctx, key, x, y, w, h, sprites, fallback, colour = null) {
  if (sprites) {
    sprites.drawOrFallback(ctx, key, x, y, w, h, { colour, fallback });
    return;
  }
  fallback(ctx, x, y, w, h);
}