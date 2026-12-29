
export const SQRT3 = Math.sqrt(3);

/**
 * Computes an outer hex radius R and top-left hex center (ox, oy)
 * that fit a `w x h` odd-r board cleanly inside `canvasW x canvasH`.
 */
export function hexMetrics(canvasW, canvasH, w, h, pad = 10) {
  const availW = Math.max(1, canvasW - pad * 2);
  const availH = Math.max(1, canvasH - pad * 2);
  const rByW = availW / (SQRT3 * (w + 0.5));
  const rByH = availH / (1.5 * h + 0.5);
  const R = Math.floor(Math.min(rByW, rByH));
  const boardW = SQRT3 * R * (w + 0.5);
  const boardH = R * (1.5 * h + 0.5);
  return {
    R,
    ox: (canvasW - boardW) / 2 + (SQRT3 * R) / 2,
    oy: (canvasH - boardH) / 2 + R,
  };
}

/** Pixel center of odd-r hex (x, y). */
export function hexCenter(x, y, m) {
  return {
    px: m.ox + m.R * SQRT3 * (x + 0.5 * (y & 1)),
    py: m.oy + m.R * 1.5 * y,
  };
}

/** Six pointy-top vertex coordinates [px, py] for hex (x, y). */
export function hexPolygon(x, y, m, inset = 0) {
  const { px, py } = hexCenter(x, y, m);
  const r = Math.max(1, m.R - inset);
  const pts = [];
  for (let i = 0; i < 6; i++) {
    const angle = (Math.PI / 180) * (60 * i - 30);
    pts.push([px + r * Math.cos(angle), py + r * Math.sin(angle)]);
  }
  return pts;
}

/** Converts canvas pixel (px, py) to odd-r integer hex { x, y }. */
export function pixelToHex(px, py, m) {
  const lx = px - m.ox;
  const ly = py - m.oy;
  const qf = ((SQRT3 / 3) * lx - (1 / 3) * ly) / m.R;
  const rf = ((2 / 3) * ly) / m.R;
  let q = Math.round(qf);
  let r = Math.round(rf);
  const s = Math.round(-qf - rf);
  const dq = Math.abs(q - qf);
  const dr = Math.abs(r - rf);
  const ds = Math.abs(s - (-qf - rf));
  if (dq > dr && dq > ds) q = -r - s;
  else if (dr > ds) r = -q - s;
  return { x: q + ((r - (r & 1)) >> 1), y: r };
}