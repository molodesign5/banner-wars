// Shared layout, colour, sprite, and text constants for the tactical battle view.

export const TILE = 84;

export const TILE_SPRITE = {
  p: 'meadow',
  f: 'forest',
  h: 'hill',
  w: 'water',
};

export const UNIT_SPRITE = {
  i: 'infantry',
  infantry: 'infantry',
  c: 'cavalry',
  cavalry: 'cavalry',
  a: 'artillery',
  artillery: 'artillery',
};

export const TILE_COL = {
  p: ['#7f9c64', '#789460'],
  f: ['#47714a', '#426a45'],
  h: ['#a58f60', '#9d8859'],
  w: ['#2f6f91', '#2b6887'],
};

export const GLYPH = { i: 'I', c: 'C', a: 'A' };

export const esc = s => String(s).replace(/[&<>"']/g, c => ({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}[c]));
