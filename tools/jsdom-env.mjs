// Boots a page in jsdom with a stubbed <canvas>, so UI code can be smoke-tested without a browser.
// Optional tooling: npm install --save-dev jsdom
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const rootPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const root = pathToFileURL(rootPath).href;

export async function bootPage(file, { canvasW = 960, canvasH = 600 } = {}) {
  const { JSDOM } = await import('jsdom');
  const html = fs.readFileSync(path.join(rootPath, file), 'utf8').replace(/<script type="module".*?<\/script>/s, '');
  const dom = new JSDOM(html, { pretendToBeVisual: true, url: 'http://localhost/' });
  const { window } = dom;
  const ctxStub = new Proxy({}, {
    get(t, k) {
      if (k === 'createLinearGradient') return () => ({ addColorStop() {} });
      if (k === 'createImageData') return (w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h });
      if (k in t) return t[k];
      return () => {};
    },
    set(t, k, v) { t[k] = v; return true; },
  });
  window.HTMLCanvasElement.prototype.getContext = () => ctxStub;
  window.HTMLCanvasElement.prototype.getBoundingClientRect = () => ({ left: 0, top: 0, width: canvasW, height: canvasH });
  for (const k of ['window', 'document', 'requestAnimationFrame', 'cancelAnimationFrame', 'Image']) {
    Object.defineProperty(globalThis, k, { value: window[k], configurable: true, writable: true });
  }
  const errors = [];
  window.addEventListener('error', e => errors.push(e.error || e.message));
  process.on('unhandledRejection', e => errors.push(e));
  return { window, document: window.document, errors };
}

export function makeChecker() {
  const state = { failed: 0 };
  const ok = (c, m) => { if (!c) { state.failed++; console.error('FAIL:', m); } else console.log('ok:', m); };
  return { ok, state, done(label) {
    if (state.failed) { console.error(`\n${state.failed} ${label} check(s) failed`); process.exit(1); }
    console.log(`\n${label} passed.`); process.exit(0);
  } };
}

export const sleep = ms => new Promise(r => setTimeout(r, ms));
