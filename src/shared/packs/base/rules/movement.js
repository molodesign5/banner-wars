// Movement rules for the base pack: what may move or attack where.

// checkMove returns an error message, or null when the move is allowed.
// ctx.adjacent: the source and destination touch.
// ctx.sendsTrait(flag): reports whether the units being moved carry `flag`
// (used for the storm, which grounds the mounted units).
/**
 * @param {any} ctx
 * @returns {string | null}
 */
export function checkMove(ctx) {
  if (!ctx.adjacent) return 'Those territories are not adjacent.';
  if (ctx.st.modifiers.storm && ctx.sendsTrait && ctx.sendsTrait('mounted')) return 'A storm grounds the cavalry this round.';
  return null;
}
