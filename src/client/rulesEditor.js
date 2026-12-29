// Lightweight admin UI for inspecting and editing the JSON files of a rules pack
// (src/shared/packs/<id>/). A pack that extends another is shown with the inherited values filled
// in, but Copy and Download give only what differs from the parent.

import { checkPack } from '../shared/packs/validate.js';
import { getPack, listPacks, merge, registerPack } from '../shared/packs/index.js';
import { diffPack } from '../shared/packs/diff.js';
import { DEFAULT_SPRITE_MANIFEST, buildSvgDataUrl } from './sprites.js';

const TABS = ['units', 'combat', 'config', 'map', 'terrain', 'sprites', 'hexagones'];
const requested = new URLSearchParams(window.location.search).get('pack');
let packId = listPacks().some(p => p.id === requested) ? requested : 'base';
const fileOf = (id, tab) => `src/shared/packs/${id}/${tab}.json`;
const parentOf = id => packParent(id);
const parentData = {};   // tab -> the parent's effective values, when the pack extends another
const loadedPacks = new Map(); // id -> { files, raw }
const isLoaded = id => loadedPacks.has(id);
const packRaw = id => isLoaded(id) ? loadedPacks.get(id).raw : getPack(id).raw;
const packName = id => isLoaded(id) ? loadedPacks.get(id).raw.manifest.name : getPack(id).name;
const packParent = id => packRaw(id).manifest?.extends ?? null;
function resolveSprite(key, pack) {
  const units = (pack && pack.units) || {};
  const u = units[key] || {};
  if (u.sprite && u.sprite.trim().startsWith('<')) return u.sprite;
  if (DEFAULT_SPRITE_MANIFEST[key]) return DEFAULT_SPRITE_MANIFEST[key];
  // try role-based mapping
  const unit = (pack && pack.units && pack.units[key]) || {};
  const role = unit.role || '';
  const roleMap = { basic: 'infantry', fast: 'cavalry', ranged: 'artillery', cavalry: 'cavalry', artillery: 'artillery' };
  const mapped = roleMap[role] || role;
  return DEFAULT_SPRITE_MANIFEST[mapped] || DEFAULT_SPRITE_MANIFEST[key] || null;
}

const TERRAINS = ['plain', 'forest', 'hill', 'river'];

const state = {
  tab: 'units',
  data: { units: null, combat: null, config: null, map: null, terrain: null, sprites: null, hexagones: null },
  dirty: { units: false, combat: false, config: false, map: false, terrain: false, sprites: false, hexagones: false },
};

const $ = sel => document.querySelector(sel);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));

function setStatus(msg, kind = '') {
  const el = $('#status');
  el.textContent = msg;
  el.className = 're-status' + (kind ? ` ${kind}` : '');
}

function markDirty(tab, isDirty = true) {
  state.dirty[tab] = isDirty;
  const dot = $(`#dirty-${tab}`);
  if (dot) dot.hidden = !isDirty;
  if (tab === state.tab) syncRaw();
}

function syncRaw() {
  const data = state.data[state.tab];
  $('#raw-title').textContent = `Raw JSON — ${state.tab}.json`;
  $('#raw-json').value = data ? JSON.stringify(data, null, 2) + '\n' : '';
}

function switchTab(tab) {
  state.tab = tab;
  document.querySelectorAll('.re-tab').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.tab === tab);
  });
  for (const key of TABS) {
    $(`#tab-${key}`).hidden = key !== tab;
  }
  if (tab === 'combat' && state.data.combat) renderCombat(); // refresh "used by" after terrain edits
  syncRaw();
}

/** The values of one file for a pack, with everything it inherits. */
async function effective(id, tab) {
  const parent = parentOf(id);
  let own;
  if (isLoaded(id)) {
    own = loadedPacks.get(id).files[tab];
    if (own === undefined) own = {};
  } else {
    const res = await fetch(fileOf(id, tab), { cache: 'no-store' });
    if (res.status === 404 && parent) {
      // Child packs only need files for values they override; absent files inherit in full.
      own = {};
    } else {
      if (!res.ok) throw new Error(`HTTP ${res.status} loading ${fileOf(id, tab)}`);
      own = await res.json();
    }
  }
  return parent ? merge(await effective(parent, tab), own) : own;
}

async function loadFile(tab) {
  const id = packId;
  const parent = parentOf(id) ? await effective(parentOf(id), tab) : null;
  const data = await effective(id, tab);
  if (id !== packId) return; // another pack was chosen while this one was loading
  parentData[tab] = parent;
  state.data[tab] = data;
  markDirty(tab, false);
  renderTab(tab);
}


function renderGlobalSpritePreview() {
  const container = document.getElementById('global-sprite-preview-container');
  if (!container) return;
  const colorPicker = document.getElementById('sprite-color-picker');
  const color = colorPicker ? colorPicker.value : '#b83b3b';
  container.innerHTML = '';
  const spritesManifest = (packRaw(packId).sprites) || {};
  for (const [key, path] of Object.entries(spritesManifest)) {
    const div = document.createElement('div');
    div.style.textAlign = 'center';
    const img = document.createElement('img');
    img.src = `src/shared/packs/${packId}/${path}`;
    img.width = 48; img.height = 48;
    img.style.borderRadius = '4px';
    img.onerror = () => { img.alt = key; };
    div.style.setProperty('--color', color);
    div.appendChild(img);
    const label = document.createElement('div');
    label.style.fontSize = '11px';
    label.style.color = 'var(--muted)';
    label.textContent = key;
    div.appendChild(label);
    container.appendChild(div);
  }
}

async function loadAll() {
  setStatus('Loading…');
  $('#pack-info').textContent = parentOf(packId)
    ? `Extends ${parentOf(packId)}. Inherited values are filled in; Copy and Download give only the differences.`
    : 'Base pack: Copy and Download give the whole file.';
  try {
    await Promise.all(TABS.map(loadFile));
    syncRaw();
    setStatus(`Loaded ${packName(packId)}.`, 'ok');
    renderGlobalSpritePreview();
  } catch (err) {
    setStatus(err.message, 'err');
  }
}

/** The text to save for the open tab, or null (with the reason shown) if it cannot be saved. */
function fileText() {
  const tab = state.tab;
  // the files being edited, on top of the parts of the pack this editor does not show
  const problems = checkPack({ ...packRaw(packId), ...state.data });
  let data = state.data[tab];
  if (parentData[tab]) {
    const { out, removed } = diffPack(parentData[tab], data);
    if (removed.length) problems.push(`A child pack cannot remove inherited entries: ${removed.join(', ')}.`);
    data = out;
  }
  if (problems.length) { setStatus(`Not saved. ${problems.join(' ')}`, 'err'); return null; }
  return JSON.stringify(data, null, 2) + '\n';
}

function renderTab(tab) {
  if (tab === 'units') renderUnits();
  else if (tab === 'combat') renderCombat();
  else if (tab === 'config') renderConfig();
  else if (tab === 'map') renderMap();
  else if (tab === 'terrain') renderTerrain();
  else if (tab === 'sprites') renderSprites();
  else if (tab === 'hexagones') renderHexagones();
}

// ---------------------------------------------------------------------------------------------
// Units tab
// ---------------------------------------------------------------------------------------------
function spriteOpts(selected) {
  const sprites = (packRaw(packId).sprites) || {};
  const entries = Object.entries(sprites);
  let html = '<option value="">(default)</option>';
  for (const [k, path] of entries) {
    const val = path;
    html += `<option value="${esc(val)}" ${selected === val ? 'selected' : ''}>${esc(k)} (${esc(path)})</option>`;
  }
  // Also allow the stored value if it's a custom path not in manifest
  if (selected && !entries.some(([, p]) => p === selected)) {
    html += `<option value="${esc(selected)}" selected>${esc(selected)}</option>`;
  }
  return html;
}

function renderUnits() {
  const container = $('#tab-units');
  const units = state.data.units || {};
  const rows = Object.entries(units).map(([key, u]) => `
    <tr data-unit-key="${esc(key)}">
      <td><input class="re-input key" data-field="key" value="${esc(key)}"></td>
      <td><input class="re-input" data-field="name" value="${esc(u.name)}"></td>
      <td><input class="re-input short" data-field="short" value="${esc(u.short)}"></td>
      <td><input class="re-input num" type="number" step="1" data-field="cost" value="${esc(u.cost)}"></td>
      <td><input class="re-input num" type="number" step="1" data-field="atk" value="${esc(u.atk)}"></td>
      <td><input class="re-input num" type="number" step="1" min="1" data-field="hp" value="${esc(u.hp ?? 10)}"></td>
      <td><input class="re-input num" type="number" step="1" data-field="move" value="${esc(u.move)}"></td>
      <td><input class="re-input num" type="number" step="1" data-field="range" value="${esc(u.range)}"></td>
      <td><select class="re-select" data-field="sprite">${spriteOpts(u.sprite || '')}</select></td>
      <td><button class="btn small" type="button" data-remove-unit="${esc(key)}">Remove</button></td>
    </tr>
  `).join('');

  container.innerHTML = `
    <div class="re-subhead">
      <h2>Units</h2>
      <button class="btn small" type="button" id="add-unit">+ Add unit</button>
    </div>
    <div class="re-table-wrap">
      <table class="re-table">
        <thead>
          <tr><th>Key</th><th>Name</th><th>Short</th><th>Cost</th><th>Atk</th><th>HP</th><th>Move</th><th>Range</th><th>Sprite path</th><th></th></tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
  `;

  // (Sprite previews moved to global section)

  container.querySelector('#add-unit').addEventListener('click', () => {
    let idx = 1;
    while (units[`u${idx}`]) idx++;
    units[`u${idx}`] = { name: 'New Unit', short: 'New', cost: 3, atk: 3, hp: 10, move: 2, range: 1, traits: [] };
    markDirty('units');
    renderUnits();
  });

  container.querySelectorAll('[data-remove-unit]').forEach(btn => {
    btn.addEventListener('click', () => {
      delete units[btn.dataset.removeUnit];
      markDirty('units');
      renderUnits();
    });
  });

  container.querySelectorAll('tr[data-unit-key]').forEach(tr => {
    const oldKey = tr.dataset.unitKey;
    tr.querySelectorAll('input, select').forEach(inp => {
      inp.addEventListener('change', () => {
        const field = inp.dataset.field;
        if (field === 'key') {
          const newKey = inp.value.trim();
          if (!newKey || newKey === oldKey) { inp.value = oldKey; return; }
          if (units[newKey]) { setStatus(`Unit key "${newKey}" already exists.`, 'err'); inp.value = oldKey; return; }
          const rebuilt = {};
          for (const [k, v] of Object.entries(units)) {
            rebuilt[k === oldKey ? newKey : k] = v;
          }
          state.data.units = rebuilt;
          markDirty('units');
          renderUnits();
          return;
        }
        if (field === 'sprite' && !inp.value) {
          delete units[oldKey].sprite;
        } else {
          units[oldKey][field] = inp.type === 'number' ? Number(inp.value) : inp.value;
        }
        markDirty('units');
      });
    });
  });
}

// ---------------------------------------------------------------------------------------------
// Combat tab
// ---------------------------------------------------------------------------------------------
// Modifier values come from the pack's combat.json; the rules that use them from its rules/battle.js.
const humanize = key => key.replace(/([A-Z])/g, ' $1').replace(/^./, c => c.toUpperCase());

function ruleModifiers() {
  try { return getPack(packId).rules?.battle?.damageModifiers ?? []; } catch { return []; }
}

function usedBy(key) {
  const tiles = Object.entries(state.data.terrain?.tiles || {})
    .filter(([, t]) => t.atkMod === key || t.defMod === key)
    .map(([code, t]) => `tile ${t.name || code}`);
  const rules = ruleModifiers()
    .filter(m => new RegExp(`mods\\.${key}\\b`).test(String(m.apply)))
    .map(m => `rule ${m.id}`);
  return [...tiles, ...rules].join(', ');
}

function renderCombat() {
  const container = $('#tab-combat');
  const combat = state.data.combat || { matchup: {}, modifiers: {} };
  const unitKeys = Object.keys(state.data.units || combat.matchup || {});
  const labelFor = k => state.data.units?.[k]?.name ? `${state.data.units[k].name} (${k})` : k;

  const headerCols = unitKeys.map(dk => `<th>vs ${esc(labelFor(dk))}</th>`).join('');
  const matrixRows = unitKeys.map(ak => {
    const cells = unitKeys.map(dk => {
      const val = combat.matchup[ak]?.[dk] ?? 1;
      return `<td><input class="re-input num" type="number" step="0.05" min="0" data-match-a="${esc(ak)}" data-match-d="${esc(dk)}" value="${esc(val)}"></td>`;
    }).join('');
    return `<tr><td><b>${esc(labelFor(ak))}</b></td>${cells}</tr>`;
  }).join('');

  combat.modifiers ||= {};
  const modFields = Object.entries(combat.modifiers).map(([key, value]) => `
    <label class="re-field">${esc(humanize(key))}
      <input class="re-input" type="number" step="any" min="0" data-cmod="${esc(key)}" value="${esc(value)}">
      <small>${esc(usedBy(key))}</small>
    </label>
  `).join('');
  const ruleRows = ruleModifiers().map(m => `
    <tr><td>${esc(m.id)}</td><td>${esc(m.short)}</td><td>${esc(m.scope)}</td>
      <td>${esc(typeof m.label === 'function' ? '(depends on the battle)' : m.label)}</td></tr>
  `).join('');

  container.innerHTML = `
    <div class="re-section">
      <div>
        <div class="re-subhead"><h2>Matchup matrix (attacker row vs defender column)</h2></div>
        <div class="re-table-wrap">
          <table class="re-table">
            <thead><tr><th>Attacker \\ Defender</th>${headerCols}</tr></thead>
            <tbody>${matrixRows}</tbody>
          </table>
        </div>
      </div>

      <div>
        <div class="re-subhead"><h2>Combat modifiers</h2></div>
        <div class="re-fields">${modFields}</div>
        <p class="re-note">A new value takes effect once a terrain tile or a pack rule refers to its key. Remove values in the raw JSON.</p>
        <input class="re-input key" id="new-mod-key" placeholder="swampDefMult">
        <button class="btn small" type="button" id="add-mod">+ Add value</button>
      </div>

      <div>
        <div class="re-subhead"><h2>Damage rules (read only, from rules/battle.js)</h2></div>
        <div class="re-table-wrap">
          <table class="re-table">
            <thead><tr><th>ID</th><th>Badge</th><th>Scope</th><th>Label</th></tr></thead>
            <tbody>${ruleRows}</tbody>
          </table>
        </div>
      </div>
    </div>
  `;

  container.querySelectorAll('[data-match-a]').forEach(inp => {
    inp.addEventListener('change', () => {
      const a = inp.dataset.matchA;
      const d = inp.dataset.matchD;
      combat.matchup[a] = combat.matchup[a] || {};
      combat.matchup[a][d] = Number(inp.value);
      markDirty('combat');
    });
  });

  container.querySelector('#add-mod').addEventListener('click', () => {
    const key = container.querySelector('#new-mod-key').value.trim();
    if (!/^[a-z]\w*$/i.test(key) || key in combat.modifiers) { setStatus('Enter a new key made of letters and digits.', 'err'); return; }
    combat.modifiers[key] = 1;
    markDirty('combat');
    renderCombat();
  });

  container.querySelectorAll('[data-cmod]').forEach(inp => {
    inp.addEventListener('change', () => {
      combat.modifiers[inp.dataset.cmod] = Number(inp.value);
      markDirty('combat');
    });
  });
}

// ---------------------------------------------------------------------------------------------
// Config tab
// ---------------------------------------------------------------------------------------------
const CAMPAIGN_FIELDS = [
  ['startingGold', 'Starting gold', 1],
  ['baseIncome', 'Base income per turn', 1],
  ['catchupThreshold', 'Catch-up threshold (× avg)', 0.05],
  ['catchupBonus', 'Catch-up gold bonus', 1],
  ['defaultWinPct', 'Default win % (0–1)', 0.05],
  ['defaultMaxRounds', 'Default max rounds', 1],
  ['maxRecruitCount', 'Max recruit per action', 1],
];

function renderConfig() {
  const container = $('#tab-config');
  const c = state.data.config || {};
  const camp = c.campaign || {};

  const campaignFields = CAMPAIGN_FIELDS.map(([key, label, step]) => `
    <label class="re-field">${esc(label)}
      <input class="re-input" type="number" step="${step}" min="0" data-camp="${esc(key)}" value="${esc(camp[key] ?? '')}">
    </label>
  `).join('');

  const colorRows = (c.playerColors || []).map((p, i) => `
    <tr>
      <td><input class="re-input" data-color-name="${i}" value="${esc(p.name)}"></td>
      <td><span class="re-field-inline">
        <input class="re-color" type="color" data-color-hex="${i}" value="${esc(p.hex)}">
        <input class="re-input key" data-color-hex-text="${i}" value="${esc(p.hex)}">
      </span></td>
      <td><button class="btn small" type="button" data-remove-color="${i}">Remove</button></td>
    </tr>
  `).join('');

  const eventRows = (c.events || []).map((ev, i) => `
    <tr>
      <td><input class="re-input key" data-ev-field="id" data-ev-idx="${i}" value="${esc(ev.id)}"></td>
      <td><input class="re-input num" type="number" step="1" min="0" data-ev-field="weight" data-ev-idx="${i}" value="${esc(ev.weight)}"></td>
      <td><input class="re-input" data-ev-field="title" data-ev-idx="${i}" value="${esc(ev.title)}"></td>
      <td><button class="btn small" type="button" data-remove-ev="${i}">Remove</button></td>
    </tr>
  `).join('');

  const terrainRows = Object.entries(c.terrainLabels || {}).map(([k, v]) => `
    <tr>
      <td><code>${esc(k)}</code></td>
      <td><input class="re-input" data-terrain-label="${esc(k)}" value="${esc(v)}"></td>
    </tr>
  `).join('');

  container.innerHTML = `
    <div class="re-section">
      <div>
        <div class="re-subhead"><h2>Core settings</h2></div>
        <div class="re-fields">
          <label class="re-field">Map width <input class="re-input" type="number" data-cfg="mapWidth" value="${esc(c.mapWidth)}"></label>
          <label class="re-field">Map height <input class="re-input" type="number" data-cfg="mapHeight" value="${esc(c.mapHeight)}"></label>
          <label class="re-field">Max garrison <input class="re-input" type="number" data-cfg="maxGarrison" value="${esc(c.maxGarrison)}"></label>
          <label class="re-field">Event chance (0–1) <input class="re-input" type="number" step="0.05" min="0" max="1" data-cfg="eventChance" value="${esc(c.eventChance)}"></label>
          <label class="re-field">Neutral color
            <span class="re-field-inline">
              <input class="re-color" type="color" id="cfg-neutral-color" value="${esc(c.neutralColor)}">
              <input class="re-input key" id="cfg-neutral-text" value="${esc(c.neutralColor)}">
            </span>
          </label>
        </div>
      </div>

      <div>
        <div class="re-subhead"><h2>Campaign settings</h2></div>
        <div class="re-fields">${campaignFields}</div>
      </div>

      <div>
        <div class="re-subhead">
          <h2>Player colors</h2>
          <button class="btn small" type="button" id="add-color">+ Add color</button>
        </div>
        <div class="re-table-wrap">
          <table class="re-table">
            <thead><tr><th>Name</th><th>Hex</th><th></th></tr></thead>
            <tbody>${colorRows}</tbody>
          </table>
        </div>
      </div>

      <div>
        <div class="re-subhead">
          <h2>Events</h2>
          <button class="btn small" type="button" id="add-ev">+ Add event</button>
        </div>
        <div class="re-table-wrap">
          <table class="re-table">
            <thead><tr><th>ID</th><th>Weight</th><th>Title</th><th></th></tr></thead>
            <tbody>${eventRows}</tbody>
          </table>
        </div>
      </div>

      <div>
        <div class="re-subhead"><h2>Terrain labels</h2></div>
        <div class="re-table-wrap">
          <table class="re-table">
            <thead><tr><th>Key</th><th>Label</th></tr></thead>
            <tbody>${terrainRows}</tbody>
          </table>
        </div>
      </div>
    </div>
  `;

  container.querySelectorAll('[data-cfg]').forEach(inp => {
    inp.addEventListener('change', () => {
      c[inp.dataset.cfg] = Number(inp.value);
      markDirty('config');
    });
  });

  container.querySelectorAll('[data-camp]').forEach(inp => {
    inp.addEventListener('change', () => {
      c.campaign = c.campaign || {};
      c.campaign[inp.dataset.camp] = Number(inp.value);
      markDirty('config');
    });
  });

  const neutralColor = container.querySelector('#cfg-neutral-color');
  const neutralText = container.querySelector('#cfg-neutral-text');
  neutralColor.addEventListener('input', () => {
    c.neutralColor = neutralColor.value;
    neutralText.value = neutralColor.value;
    markDirty('config');
  });
  neutralText.addEventListener('change', () => {
    c.neutralColor = neutralText.value.trim();
    if (/^#[0-9a-f]{6}$/i.test(c.neutralColor)) neutralColor.value = c.neutralColor;
    markDirty('config');
  });

  container.querySelector('#add-color').addEventListener('click', () => {
    c.playerColors.push({ name: 'New', hex: '#888888' });
    markDirty('config');
    renderConfig();
  });
  container.querySelectorAll('[data-remove-color]').forEach(btn => {
    btn.addEventListener('click', () => {
      c.playerColors.splice(Number(btn.dataset.removeColor), 1);
      markDirty('config');
      renderConfig();
    });
  });
  container.querySelectorAll('[data-color-name]').forEach(inp => {
    inp.addEventListener('change', () => {
      c.playerColors[Number(inp.dataset.colorName)].name = inp.value;
      markDirty('config');
    });
  });
  container.querySelectorAll('[data-color-hex]').forEach(inp => {
    inp.addEventListener('input', () => {
      const i = Number(inp.dataset.colorHex);
      c.playerColors[i].hex = inp.value;
      container.querySelector(`[data-color-hex-text="${i}"]`).value = inp.value;
      markDirty('config');
    });
  });
  container.querySelectorAll('[data-color-hex-text]').forEach(inp => {
    inp.addEventListener('change', () => {
      const i = Number(inp.dataset.colorHexText);
      c.playerColors[i].hex = inp.value.trim();
      if (/^#[0-9a-f]{6}$/i.test(c.playerColors[i].hex)) {
        container.querySelector(`[data-color-hex="${i}"]`).value = c.playerColors[i].hex;
      }
      markDirty('config');
    });
  });

  container.querySelector('#add-ev').addEventListener('click', () => {
    c.events.push({ id: 'new_event', weight: 1, title: 'New Event', effect: { op: 'recruitDiscount', amount: 1 }, text: 'Recruiting costs {amount} less this round.' });
    markDirty('config');
    renderConfig();
  });
  container.querySelectorAll('[data-remove-ev]').forEach(btn => {
    btn.addEventListener('click', () => {
      c.events.splice(Number(btn.dataset.removeEv), 1);
      markDirty('config');
      renderConfig();
    });
  });
  container.querySelectorAll('[data-ev-field]').forEach(inp => {
    inp.addEventListener('change', () => {
      const ev = c.events[Number(inp.dataset.evIdx)];
      ev[inp.dataset.evField] = inp.type === 'number' ? Number(inp.value) : inp.value;
      markDirty('config');
    });
  });

  container.querySelectorAll('[data-terrain-label]').forEach(inp => {
    inp.addEventListener('change', () => {
      c.terrainLabels[inp.dataset.terrainLabel] = inp.value;
      markDirty('config');
    });
  });
}

// ---------------------------------------------------------------------------------------------
// Map tab
// ---------------------------------------------------------------------------------------------
function renderSprites() {
  const container = $('#tab-sprites');
  const sprites = state.data.sprites || {};
  const rows = Object.entries(sprites).map(([key, path]) => `
    <tr data-sprite-key="${esc(key)}">
      <td><input class="re-input key" data-sprite-field="key" value="${esc(key)}"></td>
      <td><input class="re-input" data-sprite-field="path" value="${esc(path)}" placeholder="sprites/my-sprite.svg"></td>
      <td><button class="btn small" type="button" data-remove-sprite="${esc(key)}">Remove</button></td>
    </tr>
  `).join('');

  container.innerHTML = `
    <div class="re-subhead">
      <h2>Sprites</h2>
      <button class="btn small" type="button" id="add-sprite">+ Add sprite</button>
    </div>
    <div class="re-table-wrap">
      <table class="re-table">
        <thead>
          <tr><th>Key</th><th>Path (relative to pack folder)</th><th></th></tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
    <div style="margin-top:12px">
      <h3 style="font-size:14px;margin:8px 0">Sprite preview</h3>
      <div style="display:flex;gap:12px;flex-wrap:wrap" id="sprite-preview-sprites"></div>
    </div>
  `;

  // Sprite preview
  const previewContainer = container.querySelector('#sprite-preview-sprites');
  for (const [key, path] of Object.entries(sprites)) {
    const div = document.createElement('div');
    div.style.textAlign = 'center';
    const img = document.createElement('img');
    img.src = `src/shared/packs/${packId}/${path}`;
    img.width = 48; img.height = 48;
    img.style.borderRadius = '4px';
    img.onerror = () => { img.alt = key; };
    div.appendChild(img);
    const label = document.createElement('div');
    label.style.fontSize = '11px';
    label.style.color = 'var(--muted)';
    label.textContent = key;
    div.appendChild(label);
    previewContainer.appendChild(div);
  }

  container.querySelector('#add-sprite').addEventListener('click', () => {
    let key = 'new_sprite';
    let idx = 1;
    while (sprites[key]) { key = 'new_sprite' + idx++; }
    sprites[key] = 'sprites/new.svg';
    markDirty('sprites');
    renderSprites();
  });

  container.querySelectorAll('[data-remove-sprite]').forEach(btn => {
    btn.addEventListener('click', () => {
      delete sprites[btn.dataset.removeSprite];
      markDirty('sprites');
      renderSprites();
    });
  });

  container.querySelectorAll('tr[data-sprite-key]').forEach(tr => {
    const oldKey = tr.dataset.spriteKey;
    tr.querySelectorAll('input, select').forEach(inp => {
      inp.addEventListener('change', () => {
        const field = inp.dataset.spriteField;
        if (field === 'key') {
          const newKey = inp.value.trim();
          if (!newKey || newKey === oldKey) { inp.value = oldKey; return; }
          if (sprites[newKey]) { setStatus(`Sprite key "${newKey}" already exists.`, 'err'); inp.value = oldKey; return; }
          const rebuilt = {};
          for (const [k, v] of Object.entries(sprites)) {
            rebuilt[k === oldKey ? newKey : k] = v;
          }
          state.data.sprites = rebuilt;
          markDirty('sprites');
          renderSprites();
          return;
        }
        if (field === 'path') {
          sprites[oldKey] = inp.value;
        }
        markDirty('sprites');
      });
    });
  });
}


function renderHexagones() {
  const container = $('#tab-hexagones');
  const hexes = state.data.hexagones || {};
  const rows = Object.entries(hexes).map(([key, hex]) => `
    <tr data-hex-key="${esc(key)}">
      <td><input class="re-input key" data-hex-field="key" value="${esc(key)}"></td>
      <td><input class="re-input" data-hex-field="name" value="${esc(hex.name || key)}"></td>
      <td><input class="re-input num" type="number" step="1" min="0" data-hex-field="income" value="${esc(hex.income ?? 1)}"></td>
      <td style="text-align:center"><input type="checkbox" data-hex-field="fortress" ${hex.fortress ? 'checked' : ''}></td>
      <td style="text-align:center"><input type="checkbox" data-hex-field="railway" ${hex.railway ? 'checked' : ''}></td>
      <td><select class="re-select" data-hex-field="sprite">${spriteOpts(typeof hex.sprite === 'string' && hex.sprite.startsWith('sprites/') ? hex.sprite : (hex.sprite || ''))}</select></td>
      <td><button class="btn small" type="button" data-remove-hex="${esc(key)}">Remove</button></td>
    </tr>
  `).join('');

  container.innerHTML = `
    <div class="re-subhead">
      <h2>Hexagones</h2>
      <button class="btn small" type="button" id="add-hex">+ Add hexagon</button>
    </div>
    <div class="re-table-wrap">
      <table class="re-table">
        <thead>
          <tr><th>Key</th><th>Name</th><th>Income</th><th>Fort</th><th>Rail</th><th>Sprite</th><th></th></tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
    <div style="margin-top:12px">
      <h3 style="font-size:14px;margin:8px 0">Hexagon preview</h3>
      <div style="display:flex;gap:12px;flex-wrap:wrap" id="sprite-preview-hexes"></div>
    </div>
  `;

  const previewContainer = container.querySelector('#sprite-preview-hexes');
  for (const [key, hex] of Object.entries(hexes)) {
    const spriteVal = hex.sprite || '';
    const div = document.createElement('div');
    div.style.textAlign = 'center';
    if (spriteVal && !spriteVal.trim().startsWith('<')) {
      const img = document.createElement('img');
      fetch(`src/shared/packs/${packId}/sprites/${spriteVal}.svg`).then(r => r.text()).then(text => {
        const svg = text.replace(/\{\{INCOME\}\}/g, hex.income ?? 1);
        img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
      }).catch(() => { img.alt = key; });
      img.width = 48; img.height = 48;
      img.style.borderRadius = '4px';
      div.appendChild(img);
    } else if (spriteVal && spriteVal.trim().startsWith('<')) {
      const img = document.createElement('img');
      img.src = buildSvgDataUrl(spriteVal, '#8c7a5b');
      img.width = 48; img.height = 48;
      img.style.borderRadius = '4px';
      div.appendChild(img);
    } else {
      div.textContent = 'No sprite';
    }
    const label = document.createElement('div');
    label.style.fontSize = '11px';
    label.style.color = 'var(--muted)';
    label.textContent = (hex.name || key) + (hex.income ? ` [$${hex.income}]` : '');
    div.appendChild(label);
    previewContainer.appendChild(div);
  }

  container.querySelector('#add-hex').addEventListener('click', () => {
    let key = 'new_hex';
    let idx = 1;
    while (hexes[key]) { key = 'new_hex' + idx++; }
    hexes[key] = { name: 'New Hex', sprite: 'sprites/hexTile.svg', income: 1, fortress: false, railway: false };
    markDirty('hexagones');
    renderHexagones();
  });

  container.querySelectorAll('[data-remove-hex]').forEach(btn => {
    btn.addEventListener('click', () => {
      delete hexes[btn.dataset.removeHex];
      markDirty('hexagones');
      renderHexagones();
    });
  });

  container.querySelectorAll('tr[data-hex-key]').forEach(tr => {
    const oldKey = tr.dataset.hexKey;
    tr.querySelectorAll('input, select').forEach(inp => {
      inp.addEventListener('change', () => {
        const field = inp.dataset.hexField;
        if (field === 'key') {
          const newKey = inp.value.trim();
          if (!newKey || newKey === oldKey) { inp.value = oldKey; return; }
          if (hexes[newKey]) { setStatus(`Hex key "${newKey}" already exists.`, 'err'); inp.value = oldKey; return; }
          const rebuilt = {};
          for (const [k, v] of Object.entries(hexes)) {
            rebuilt[k === oldKey ? newKey : k] = v;
          }
          state.data.hexagones = rebuilt;
          markDirty('hexagones');
          renderHexagones();
          return;
        }
        if (field === 'sprite') {
          if (!inp.value) delete hexes[oldKey].sprite;
          else hexes[oldKey].sprite = inp.value;
        } else if (field === 'income') {
          hexes[oldKey][field] = Number(inp.value);
        } else if (field === 'fortress' || field === 'railway') {
          hexes[oldKey][field] = inp.checked;
        } else {
          hexes[oldKey][field] = inp.value;
        }
        markDirty('hexagones');
      });
    });
  });
}


function renderTerrain() {
  const container = $('#tab-terrain');
  const t = state.data.terrain || { tiles: {}, mix: {} };
  const tiles = t.tiles || {};
  const rows = Object.entries(tiles).map(([key, tile]) => `
    <tr data-terrain-key="${esc(key)}">
      <td><input class="re-input key" data-tile-field="key" value="${esc(key)}"></td>
      <td><input class="re-input" data-tile-field="name" value="${esc(tile.name || '')}"></td>
      <td><input class="re-input num" type="number" step="1" min="1" data-tile-field="moveCost" value="${esc(tile.moveCost ?? 1)}"></td>
      <td><input class="re-input" data-tile-field="defMod" value="${esc(tile.defMod || '')}" placeholder="forestDefMult"></td>
      <td><input class="re-input" data-tile-field="defModLabel" value="${esc(tile.defModLabel || '')}"></td>
      <td><input class="re-input" data-tile-field="atkMod" value="${esc(tile.atkMod || '')}" placeholder="hillAtkMult"></td>
      <td><input class="re-input" data-tile-field="atkModLabel" value="${esc(tile.atkModLabel || '')}"></td>
      <td><input type="checkbox" data-tile-field="passable" ${tile.passable !== false ? 'checked' : ''}></td>
      <td><select class="re-select" data-tile-field="sprite">${spriteOpts(tile.sprite || '')}</select></td>
      <td><button class="btn small" type="button" data-remove-tile="${esc(key)}">Remove</button></td>
    </tr>
  `).join('');

  container.innerHTML = `
    <div class="re-subhead">
      <h2>Terrain tiles</h2>
      <button class="btn small" type="button" id="add-tile">+ Add tile</button>
    </div>
    <div class="re-table-wrap">
      <table class="re-table">
        <thead>
          <tr><th>Key</th><th>Name</th><th>Move cost</th><th>Def mod</th><th>Def label</th><th>Atk mod</th><th>Atk label</th><th>Passable</th><th>Sprite path</th><th></th></tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
    <div style="margin-top:12px">
      <h3 style="font-size:14px;margin:8px 0">Tile sprite preview</h3>
      <div style="display:flex;gap:12px;flex-wrap:wrap" id="sprite-preview-terrain"></div>
    </div>
  `;

  // Sprite preview
  const previewContainer = container.querySelector('#sprite-preview-terrain');
  const pack = packRaw(packId);
  const terrainTiles = (pack.terrain && pack.terrain.tiles) || {};
  for (const [key, tmpl] of Object.entries(terrainTiles)) {
    const tile = tiles[key] || {};
    const spriteVal = tile.sprite || tmpl;
    if (typeof spriteVal !== 'string' || !spriteVal.trim()) continue;
    const div = document.createElement('div');
    div.style.textAlign = 'center';
    if (spriteVal.trim().startsWith('<')) {
      const img = document.createElement('img');
      img.src = buildSvgDataUrl(spriteVal, '#8c7a5b');
      img.width = 40; img.height = 40;
      img.style.borderRadius = '4px';
      div.appendChild(img);
    } else {
      div.textContent = spriteVal;
    }
    const label = document.createElement('div');
    label.style.fontSize = '11px';
    label.style.color = 'var(--muted)';
    label.textContent = key;
    div.appendChild(label);
    previewContainer.appendChild(div);
  }

  container.querySelector('#add-tile').addEventListener('click', () => {
    let key = 'x';
    let idx = 1;
    while (tiles[key]) { key = 'x' + idx++; }
    tiles[key] = { moveCost: 1 };
    markDirty('terrain');
    renderTerrain();
  });

  container.querySelectorAll('[data-remove-tile]').forEach(btn => {
    btn.addEventListener('click', () => {
      delete tiles[btn.dataset.removeTile];
      markDirty('terrain');
      renderTerrain();
    });
  });

  container.querySelectorAll('tr[data-terrain-key]').forEach(tr => {
    const oldKey = tr.dataset.terrainKey;
    tr.querySelectorAll('input, select').forEach(inp => {
      inp.addEventListener('change', () => {
        const field = inp.dataset.tileField;
        if (field === 'key') {
          const newKey = inp.value.trim();
          if (!newKey || newKey === oldKey) { inp.value = oldKey; return; }
          if (tiles[newKey]) { setStatus(`Tile key "${newKey}" already exists.`, 'err'); inp.value = oldKey; return; }
          const rebuilt = {};
          for (const [k, v] of Object.entries(tiles)) {
            rebuilt[k === oldKey ? newKey : k] = v;
          }
          state.data.terrain.tiles = rebuilt;
          markDirty('terrain');
          renderTerrain();
          return;
        }
        if (field === 'passable') {
          tiles[oldKey].passable = inp.checked;
        } else if (field === 'moveCost') {
          tiles[oldKey].moveCost = Number(inp.value);
        } else if (field === 'sprite') {
          if (!inp.value) delete tiles[oldKey].sprite;
          else tiles[oldKey].sprite = inp.value;
        } else if (inp.value) {
          tiles[oldKey][field] = inp.value;
        } else {
          delete tiles[oldKey][field];
        }
        markDirty('terrain');
      });
    });
  });
}


function renderMap() {
  const container = $('#tab-map');
  const m = state.data.map || { regions: [], territories: [] };
  const regionOpts = selected => (m.regions || [])
    .map(r => `<option value="${esc(r.id)}" ${r.id === selected ? 'selected' : ''}>${esc(r.name)}</option>`)
    .join('');
  const terrainOpts = selected => TERRAINS
    .map(t => `<option value="${t}" ${t === selected ? 'selected' : ''}>${t}</option>`)
    .join('');

  const regionRows = (m.regions || []).map((r, i) => `
    <tr>
      <td><input class="re-input key" data-reg-field="id" data-reg-idx="${i}" value="${esc(r.id)}"></td>
      <td><input class="re-input" data-reg-field="name" data-reg-idx="${i}" value="${esc(r.name)}"></td>
      <td><input class="re-input num" type="number" step="1" data-reg-field="bonus" data-reg-idx="${i}" value="${esc(r.bonus)}"></td>
      <td><button class="btn small" type="button" data-remove-reg="${i}">Remove</button></td>
    </tr>
  `).join('');

  const hexOpts = selected => (Object.keys((packRaw(packId).hexagones) || {}))
    .map(k => `<option value="${esc(k)}" ${k === selected ? 'selected' : ''}>${esc(k)}</option>`)
    .join('');
  const territoryRows = (m.territories || []).map((t, i) => `
    <tr>
      <td><input class="re-input short" data-ter-field="id" data-ter-idx="${i}" value="${esc(t.id)}"></td>
      <td><input class="re-input" data-ter-field="name" data-ter-idx="${i}" value="${esc(t.name)}"></td>
      <td><input class="re-input num" type="number" step="1" data-ter-field="x" data-ter-idx="${i}" value="${esc(t.x)}"></td>
      <td><input class="re-input num" type="number" step="1" data-ter-field="y" data-ter-idx="${i}" value="${esc(t.y)}"></td>
      <td><select class="re-select" data-ter-field="hex" data-ter-idx="${i}">${hexOpts(t.hex || t.terrain)}</select></td>
      <td><select class="re-select" data-ter-field="region" data-ter-idx="${i}">${regionOpts(t.region)}</select></td>
      <td><button class="btn small" type="button" data-remove-ter="${i}">Remove</button></td>
    </tr>
  `).join('');

  container.innerHTML = `
    <div class="re-section">
      <div>
        <div class="re-subhead">
          <h2>Regions</h2>
          <button class="btn small" type="button" id="add-reg">+ Add region</button>
        </div>
        <div class="re-table-wrap">
          <table class="re-table">
            <thead><tr><th>ID</th><th>Name</th><th>Bonus</th><th></th></tr></thead>
            <tbody>${regionRows}</tbody>
          </table>
        </div>
      </div>

      <div>
        <div class="re-subhead">
          <h2>Territories (${(m.territories || []).length})</h2>
          <button class="btn small" type="button" id="add-ter">+ Add territory</button>
        </div>
        <div class="re-table-wrap">
          <table class="re-table">
            <thead><tr><th>ID</th><th>Name</th><th>X</th><th>Y</th><th>Hex</th><th>Region</th><th></th></tr></thead>
            <tbody>${territoryRows}</tbody>
          </table>
        </div>
      </div>
    </div>
  `;

  container.querySelector('#add-reg').addEventListener('click', () => {
    m.regions.push({ id: `reg_${m.regions.length + 1}`, name: 'New Region', bonus: 2 });
    markDirty('map');
    renderMap();
  });
  container.querySelectorAll('[data-remove-reg]').forEach(btn => {
    btn.addEventListener('click', () => {
      m.regions.splice(Number(btn.dataset.removeReg), 1);
      markDirty('map');
      renderMap();
    });
  });
  container.querySelectorAll('[data-reg-field]').forEach(inp => {
    inp.addEventListener('change', () => {
      const r = m.regions[Number(inp.dataset.regIdx)];
      r[inp.dataset.regField] = inp.type === 'number' ? Number(inp.value) : inp.value;
      markDirty('map');
      if (inp.dataset.regField === 'name' || inp.dataset.regField === 'id') renderMap();
    });
  });

  // Sprite preview for terrain tiles
  const tileSprites = document.createElement('div');
  tileSprites.style.marginTop = '12px';
  tileSprites.innerHTML = '<h3 style="font-size:14px;margin:8px 0">Tile sprite preview</h3><div style="display:flex;gap:12px;flex-wrap:wrap" id="sprite-preview-tiles"></div>';
  container.appendChild(tileSprites);
  const tilePreviewContainer = tileSprites.querySelector('#sprite-preview-tiles');
  const pack = packRaw(packId);
  const terrainTiles = (pack.terrain && pack.terrain.tiles) || {};
  for (const [key, tmpl] of Object.entries(terrainTiles)) {
    if (typeof tmpl !== 'string') continue;
    const div = document.createElement('div');
    div.style.textAlign = 'center';
    const img = document.createElement('img');
    img.src = buildSvgDataUrl(tmpl, '#8c7a5b');
    img.width = 40; img.height = 40;
    img.style.borderRadius = '4px';
    div.appendChild(img);
    const label = document.createElement('div');
    label.style.fontSize = '11px';
    label.style.color = 'var(--muted)';
    label.textContent = key;
    div.appendChild(label);
    tilePreviewContainer.appendChild(div);
  }

  container.querySelector('#add-ter').addEventListener('click', () => {
    const nextNum = String(m.territories.length + 1).padStart(2, '0');
    m.territories.push({
      id: `T${nextNum}`,
      name: 'New Territory',
      x: 480,
      y: 300,
      terrain: 'plain',
      hex: 'plain',
      region: m.regions[0]?.id ?? 'frost',
    });
    markDirty('map');
    renderMap();
  });
  container.querySelectorAll('[data-remove-ter]').forEach(btn => {
    btn.addEventListener('click', () => {
      m.territories.splice(Number(btn.dataset.removeTer), 1);
      markDirty('map');
      renderMap();
    });
  });
  container.querySelectorAll('[data-ter-field]').forEach(inp => {
    inp.addEventListener('change', () => {
      const t = m.territories[Number(inp.dataset.terIdx)];
      const f = inp.dataset.terField;
      if (f === 'hex') {
        t.hex = inp.value;
        const hex = (state.data.hexagones || {})[inp.value];
        if (hex) {
          t.terrain = hex.terrain;
          t.fortress = hex.fortress;
          t.railway = hex.railway;
        }
      } else {
        t[f] = inp.type === 'checkbox' ? inp.checked : inp.type === 'number' ? Number(inp.value) : inp.value;
      }
      markDirty('map');
    });
  });
}

// ---------------------------------------------------------------------------------------------
// Wiring
// ---------------------------------------------------------------------------------------------
document.querySelectorAll('.re-tab').forEach(btn => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});

$('#btn-reload').addEventListener('click', async () => {
  try {
    await loadFile(state.tab);
    setStatus(`Reloaded ${fileOf(packId, state.tab)}.`, 'ok');
  } catch (err) {
    setStatus(err.message, 'err');
  }
});

$('#btn-copy').addEventListener('click', async () => {
  const text = fileText();
  if (text === null) return;
  try {
    await navigator.clipboard.writeText(text);
    setStatus(`Copied. Paste into ${fileOf(packId, state.tab)}.`, 'ok');
  } catch {
    $('#raw-json').value = text;
    $('#raw-json').select();
    setStatus(`Clipboard blocked: copy the box into ${fileOf(packId, state.tab)}.`, 'err');
  }
});

$('#btn-download').addEventListener('click', () => {
  const text = fileText();
  if (text === null) return;
  const blob = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${state.tab}.json`;
  a.click();
  URL.revokeObjectURL(url);
  setStatus(`Downloaded. Save it as ${fileOf(packId, state.tab)}.`, 'ok');
});

$('#btn-apply-raw').addEventListener('click', () => {
  try {
    const parsed = JSON.parse($('#raw-json').value);
    state.data[state.tab] = parsed;
    markDirty(state.tab);
    renderTab(state.tab);
    setStatus(`Applied raw JSON to ${state.tab}.json.`, 'ok');
  } catch (err) {
    setStatus(`Invalid JSON: ${err.message}`, 'err');
  }
});

function loadSelectedPack() {
  const select = $('#pack-select');
  if (Object.values(state.dirty).some(Boolean) && !window.confirm('Discard your unsaved changes?')) {
    select.value = packId;
    return;
  }
  packId = select.value;
  window.history.replaceState(null, '', `?pack=${encodeURIComponent(packId)}`);
  const colorPicker = document.getElementById('sprite-color-picker');
if (colorPicker) colorPicker.addEventListener('input', renderGlobalSpritePreview);

loadAll();
}

$('#pack-select').innerHTML = listPacks()
  .map(p => `<option value="${esc(p.id)}" ${p.id === packId ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
$('#pack-select').addEventListener('change', loadSelectedPack);
for (const id of ['btn-load-pack', 'btn-load', 'load-pack']) {
  const btn = document.getElementById(id);
  if (btn) btn.addEventListener('click', loadSelectedPack);
}

const folderInput = document.getElementById('pack-folder');
if (folderInput) folderInput.addEventListener('change', async (e) => {
  console.log('HANDLER START', e.target.files && e.target.files.length);
  const files = [...(e.target.files || [])];
  if (!files.length) return;
  const byBase = {};
  let folderName = '';
  console.log('starting loop');
  for (const f of files) {
    console.log('file', f.name, f.webkitRelativePath);
    const rel = f.webkitRelativePath || f.name;
    const parts = rel.split('/');
    if (!folderName) folderName = parts[0] || '';
    const base = parts[parts.length - 1];
    if (base.endsWith('.json')) {
      try {
        const text = await new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = reject; r.readAsText(f); });
        byBase[base.replace(/\.json$/, '')] = JSON.parse(text);
      }
      catch (err) { setStatus(`Invalid JSON in ${base}: ${err.message}`, 'err'); e.target.value = ''; return; }
    }
  }
  const manifest = byBase.manifest || { id: folderName || 'loaded', version: 1, name: folderName || 'Loaded pack' };
  console.log('byBase keys', Object.keys(byBase), 'folderName', folderName);
  const id = manifest.id;
  const rawFiles = {};
  for (const k of ['manifest', 'units', 'combat', 'config', 'map', 'terrain', 'tiles']) {
    if (byBase[k] !== undefined) rawFiles[k] = byBase[k];
  }
  rawFiles.manifest = manifest;
  let parentRaw = null;
  if (manifest.extends) {
    try { parentRaw = packRaw(manifest.extends); } catch (err) { setStatus(err.message, 'err'); e.target.value = ''; return; }
  }
  const raw = parentRaw ? merge(structuredClone(parentRaw), rawFiles) : rawFiles;
  const problems = checkPack(raw);
  if (problems.length) { setStatus(`Invalid pack: ${problems.join(' ')}`, 'err'); e.target.value = ''; return; }
  loadedPacks.set(id, { files: rawFiles, raw });
  try { registerPack(raw); } catch (e) { /* already registered */ }
  window.dispatchEvent(new CustomEvent('pack-loaded', { detail: { id } }));
  if (![...$('#pack-select').options].some(o => o.value === id)) {
    const opt = document.createElement('option');
    opt.value = id; opt.textContent = raw.manifest.name;
    $('#pack-select').appendChild(opt);
  }
  $('#pack-select').value = id;
  loadSelectedPack();
  setStatus(`Loaded pack ${raw.manifest.name}.`, 'ok');
  e.target.value = '';
});

const colorPicker = document.getElementById('sprite-color-picker');
if (colorPicker) colorPicker.addEventListener('input', renderGlobalSpritePreview);

loadAll();
