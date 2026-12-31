// Movement rules for the base pack: what may move or attack where.

// checkMove returns an error message, or null when the move is allowed.
// ctx.adjacent: the source and destination touch.
// ctx.sendsTrait(flag): reports whether the units being moved carry `flag`
// (used for the storm, which grounds the mounted units).
/**
 * @param {any} ctx
 * @returns {string | null}
 */
export function validHexSlots(st) {
  const placed = Object.values(st.territories || {});
  if (!placed.length) return [{ q: 0, r: 0 }];
  const occupied = new Set(Object.keys(st.territories || {}));
  const slots = new Set();
  for (const t of placed) {
    const dirs = [[1,0],[1,-1],[0,-1],[-1,0],[-1,1],[0,1]];
    for (const [dq, dr] of dirs) {
      const q = t.q + dq, r = t.r + dr;
      const id = `hex_${q}_${r}`;
      if (occupied.has(id)) continue;
      const dist = Math.max(Math.abs(q), Math.abs(r), Math.abs(q + r));
      if (dist > 3) continue;
      if (dist === 0) continue;
      slots.add(`${q},${r}`);
    }
  }
  return [...slots].map(s => { const [q, r] = s.split(',').map(Number); return { q, r }; });
}

export function checkMove(ctx) {
  if (!ctx.adjacent) return 'Those territories are not adjacent.';
  if (ctx.st.modifiers.storm && ctx.sendsTrait) {
    const sendsMounted = ctx.units !== undefined ? ctx.sendsTrait(ctx.units) : ctx.sendsTrait();
    if (sendsMounted) return 'A storm grounds the cavalry this round.';
  }
  return null;
}
