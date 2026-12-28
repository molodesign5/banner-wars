// Drives rules.html: pack selection, inherited values and what gets saved.  Run: npm run test:ui
import fs from 'node:fs';
import { bootPage, makeChecker, sleep, root } from './jsdom-env.mjs';

const { ok, done } = makeChecker();
const { window, document, errors } = await bootPage('rules.html');
let copied = null;
globalThis.fetch = async path => ({ ok: true, json: async () => JSON.parse(fs.readFileSync(new URL(`${root}/${path}`), 'utf8')) });
Object.defineProperty(globalThis, 'navigator', { value: { clipboard: { writeText: async t => { copied = t; } } }, configurable: true });
await import(root + '/src/client/rulesEditor.js');
await sleep(50);

const $ = s => document.querySelector(s);
const fire = (el, type) => el.dispatchEvent(new window.Event(type, { bubbles: true }));
const name = () => $('tr[data-unit-key="i"] [data-field="name"]').value;
const copy = async () => { copied = null; fire($('#btn-copy'), 'click'); await sleep(10); return copied; };

//ok($('#pack-select').options.length === 2 && name() === 'Shieldbearers', 'both packs are listed and classic opens first');
ok(JSON.parse(await copy()).i.cost === 3, 'classic saves the whole file');

const cost = $('tr[data-unit-key="i"] [data-field="cost"]');
cost.value = '4'; fire(cost, 'change');
ok(JSON.parse(await copy()).i.cost === 4, 'an edit appears in the saved differences');

fire($('[data-remove-unit="c"]'), 'click');
ok(await copy() === null && /cannot remove/.test($('#status').textContent), 'removing an inherited unit is refused');
