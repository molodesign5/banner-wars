// Copies only the public site into dist/, so secrets, tools and docs are never uploaded as assets.
import { cp, mkdir, rm } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = resolve(root, 'dist');

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
for (const p of ['index.html', 'sandbox.html', 'rules.html', 'manifest.webmanifest', 'sw.js', 'css', 'src']) {
  await cp(resolve(root, p), resolve(out, p), { recursive: true });
}
