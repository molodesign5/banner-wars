import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getPack, listPacks, loadPack } from '../src/shared/packs/index.js';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const lockPath = join(root, 'tools', 'rules-versions.json');
const sharedRuleFiles = ['src/shared/battle.js', 'src/shared/rules/actions.js'];
const norm = s => s.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
const snapshots = {};
for (const { id } of listPacks()) {
  const dir = join(root, 'src', 'shared', 'packs', id);
  const manifest = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'));
  const rulesDir = join(dir, 'rules');
  const files = {};
  try {
    for (const name of (await readdir(rulesDir)).filter(name => name.endsWith('.js')).sort()) {
      const path = join(rulesDir, name);
      files[relative(root, path).replaceAll('\\', '/')] = createHash('sha256').update(norm(await readFile(path, 'utf8'))).digest('hex');
    }
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  for (const rel of sharedRuleFiles) {
    const ap = join(root, ...rel.split('/'));
    files[rel] = createHash('sha256').update(norm(await readFile(ap, 'utf8'))).digest('hex');
  }
  snapshots[id] = { rulesVersion: manifest.rulesVersion, files };
}

const args = process.argv.slice(2);
let previous = {};
try { previous = JSON.parse(await readFile(lockPath, 'utf8')); } catch (err) { if (err.code !== 'ENOENT') throw err; }
if (args.includes('--update')) {
  for (const [id, next] of Object.entries(snapshots)) {
    const old = previous[id];
    const changed = old && JSON.stringify(old.files) !== JSON.stringify(next.files);
    if (changed && !(Number.isInteger(next.rulesVersion) && next.rulesVersion > old.rulesVersion)) {
      throw new Error(`${id}: rules files changed without increasing manifest.rulesVersion.`);
    }
  }
  await writeFile(lockPath, `${JSON.stringify(snapshots, null, 2)}\n`);
  console.log('Updated rules version snapshots.');
} else {
  if (JSON.stringify(previous) !== JSON.stringify(snapshots)) {
    throw new Error('Rule files or rulesVersion changed. Increase rulesVersion for code changes, then run node tools/rules-version-test.mjs --update and commit tools/rules-versions.json.');
  }
  await loadPack('frontier');
  await loadPack('setupTest');
  const frontier = getPack('frontier');
  if (!frontier.rulesVersionChain.some(item => item.id === 'base' && item.rulesVersion === getPack('base').rulesVersionChain[0].rulesVersion)) {
    throw new Error('Child pack digest must include its parent rulesVersion.');
  }
  if (frontier.rulesVersionChain.length !== 2) throw new Error('Unexpected rulesVersion inheritance chain for frontier.');
  console.log('Rule source snapshots and inherited rules versions match.');
}
