// What a child pack's file must contain so that merging it over the parent gives `edited`.
// `removed` lists inherited keys that are gone: a child pack cannot express a removal.

const isObj = v => v && typeof v === 'object' && !Array.isArray(v);

export function diffPack(parent, edited, path = '', removed = []) {
  const out = {};
  for (const k of Object.keys(parent)) if (!(k in edited)) removed.push(path + k);
  for (const [k, v] of Object.entries(edited)) {
    if (isObj(v) && isObj(parent[k])) {
      const inner = diffPack(parent[k], v, `${path}${k}.`, removed).out;
      if (Object.keys(inner).length) out[k] = inner;
    } else if (JSON.stringify(v) !== JSON.stringify(parent[k])) out[k] = v;
  }
  return { out, removed };
}
