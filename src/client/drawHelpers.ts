export type DrawFallback = (
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
) => void;

export interface DrawOrFallbackOptions {
  colour?: string | null;
  fallback: DrawFallback;
}

export interface SpriteRenderer {
  drawOrFallback: (
    ctx: CanvasRenderingContext2D,
    key: string,
    x: number,
    y: number,
    w: number,
    h: number,
    options: DrawOrFallbackOptions,
  ) => void;
}

export function drawTile(
  ctx: CanvasRenderingContext2D,
  tileKey: string,
  x: number,
  y: number,
  size: number,
  sprites: SpriteRenderer | null | undefined,
  fallback: DrawFallback,
): void {
  if (sprites) {
    sprites.drawOrFallback(ctx, tileKey, x, y, size, size, { fallback });
    return;
  }
  fallback(ctx, x, y, size, size);
}

export function drawUnitStack(
  ctx: CanvasRenderingContext2D,
  unitKey: string,
  colour: string | null,
  x: number,
  y: number,
  size: number,
  sprites: SpriteRenderer | null | undefined,
  fallback: DrawFallback,
): void {
  if (sprites) {
    sprites.drawOrFallback(ctx, unitKey, x, y, size, size, { colour, fallback });
    return;
  }
  fallback(ctx, x, y, size, size);
}

export function drawBox(
  ctx: CanvasRenderingContext2D,
  key: string,
  x: number,
  y: number,
  w: number,
  h: number,
  sprites: SpriteRenderer | null | undefined,
  fallback: DrawFallback,
  colour: string | null = null,
): void {
  if (sprites) {
    sprites.drawOrFallback(ctx, key, x, y, w, h, { colour, fallback });
    return;
  }
  fallback(ctx, x, y, w, h);
}
