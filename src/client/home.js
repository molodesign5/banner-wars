// First page (local or online), the online lobby and the waiting room. When an online game
// starts, the session is handed to the game screen through onOnlineGame(session, net).

import { createIdentity } from '../shared/crypto.js';
import { cleanName } from '../shared/protocol.js';
import { createApi } from './net/api.js';
import { listPacks, loadPack } from '../shared/packs/index.js';
import { withPackSpinner } from './packSpinner.js';
import { joinRoom, RelayClientTransport, RelayHostHub } from './net/relay.js';
import { FallbackClientTransport } from './net/fallback.js';
import { HostSession } from './net/host-session.js';
import { RemoteSession } from './net/remote-session.js';

const $ = s => document.querySelector(s);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const load = (store, key) => { try { return globalThis[store].getItem(key); } catch { return null; } };
const save = (store, key, v) => { try { globalThis[store].setItem(key, v); } catch { /* private mode */ } };

export function createHome({ onLocal, onOnlineGame, onRules, toast }) {
  let api = null, identity = null;
  let conn = null;          // the room we are in (waiting or playing)
  let listings = [], poll = null, busy = false;

  const panel = name => {
    for (const p of ['Choose', 'Lobby', 'Room']) $('#home' + p).hidden = p.toLowerCase() !== name;
    clearInterval(poll);
    if (name === 'lobby') { refresh(); poll = setInterval(refresh, 4000); }
  };
  const show = (name = 'choose') => { $('#home').hidden = false; panel(name); };
  const hide = () => { $('#home').hidden = true; clearInterval(poll); };
  const status = msg => { $('#netStatus').textContent = msg; };
  const myName = () => cleanName($('#netName').value) || 'Player';
  const setUrl = code => history.replaceState(null, '', code ? `?room=${code}` : location.pathname);

  async function ready() {
    let tabStore = null;
    try { tabStore = window.sessionStorage; } catch { /* blocked */ }
    identity ||= await createIdentity(tabStore);
    api ||= createApi({ identity });
  }

  async function refresh() {
    try {
      await ready();
      listings = await api.listings();
      status('');
    } catch {
      listings = [];
      status('The online server is not reachable. Locally, start it with npm run dev.');
    }
    $('#netGames').innerHTML = listings.map(l => `
      <li><span><b>${esc(l.name)}</b> <span class="muted">${l.open} of ${l.total} seats free, ${esc(l.mapMode)} map, build ${esc(l.buildMap || 'auto')}, units ${esc(l.placeUnits || 'auto')}</span></span>
      <button class="btn small" data-join="${esc(l.code)}" ${l.open ? '' : 'disabled'}>Join</button></li>`).join('')
      || '<li class="muted">No public games yet. Create one.</li>';
  }

  // ---- connection -----------------------------------------------------------------------
  /** Joins the Room, keeps it alive and rejoins after a dropped socket. `bind(room)` wires it up. */
  async function connect(code, bind) {
    const c = { code, room: null, closed: false, timers: [], cleanup: [] };
    const open = async () => {
      const room = await joinRoom({ url: api.roomUrl(code), identity, name: myName() });
      if (c.closed) { room.close(); return; }
      c.room = room;
      room.onerror = e => { if (/replaced/i.test(e)) { c.closed = true; toast('This seat was opened in another tab.'); } };
      bind(room, c);
      const wired = room.onclose;
      room.onclose = () => { wired?.(); retry(); };
    };
    const retry = () => {
      if (!c.closed) c.timers.push(setTimeout(() => open().catch(retry), 2000));
    };
    c.leave = () => {
      if (c.closed && !c.room) return;
      c.closed = true;
      c.timers.forEach(clearTimeout);
      c.cleanup.forEach(fn => fn());
      c.room?.close();
      if (conn === c) conn = null;
      setUrl(null);
    };
    await open();
    c.timers.push(setInterval(() => c.room.socket.send('{"t":"ping"}'), 30000));
    return c;
  }

  const rtcOptions = async () => ({
    rtc: window.RTCPeerConnection ? window : null,
    iceServers: await api.iceServers().catch(() => []),
  });

  /** One create/join at a time, with errors shown in the lobby. */
  async function attempt(fn) {
    if (busy) return;
    busy = true;
    status('Connecting\u2026');
    try {
      save('localStorage', 'bw:name', myName());
      await ready();
      await fn();
      status('');
    } catch (e) {
      status(e.message);
    } finally { busy = false; }
  }

  function renderRoom(seats, isHost) {
    $('#roomSeats').innerHTML = (seats || []).map(s => {
      let who;
      if (isHost && !s.pubKey && s.seat !== 0) {
        who = `<span class="seat-toggle" role="group" aria-label="Seat ${s.seat + 1} type">`
          + `<button type="button" class="btn small${!s.ai ? ' active' : ''}" data-seat="${s.seat}" data-ai="0">Player</button>`
          + `<button type="button" class="btn small${s.ai ? ' active' : ''}" data-seat="${s.seat}" data-ai="1">AI</button>`
          + `</span>`;
      } else {
        who = s.ai ? 'Computer' : s.pubKey ? esc(s.name) : '<span class="muted">Waiting for a player</span>';
      }
      const tag = s.pubKey === identity.pubKey ? 'You' : s.seat === 0 ? 'Host' : '';
      return `<li><span>${who}</span><span class="muted">${tag}</span></li>`;
    }).join('');
    const joined = (seats || []).filter(s => !s.ai && s.pubKey).length;
    $('#roomStart').hidden = !isHost;
    $('#roomStart').disabled = joined < 2;
    $('#roomNote').textContent = isHost
      ? (joined < 2 ? 'Send the link to a friend. You can start once someone joins.' : 'Empty seats become computer players. Keep this tab open: it runs the game.')
      : 'Waiting for the host to start.';
  }

  function enterRoom(code, isHost) {
    $('#roomCode').textContent = code;
    $('#roomLink').value = `${location.origin}${location.pathname}?room=${code}`;
    setUrl(code);
    renderRoom([], isHost);
    panel('room');
  }

  async function host() {
    const players = Number($('#netPlayers').value), ai = Number($('#netAi').value);
    const humans = players - ai, isPublic = $('#netPublic').checked;
    const battleMode = $('#netBattle').value, mapMode = $('#netMap').value, pack = $('#netPack').value;
    const diceSplitMode = $('#netDiceSplit')?.value || 'auto';
    const buildMap = $('#netBuildMap')?.value || 'auto';
    const placeUnits = $('#netPlaceUnits')?.value || 'auto';
    await withPackSpinner(pack, () => loadPack(pack));
    const code = await api.createRoom(humans);
    const session = new HostSession({
      identity, name: myName(),
      config: {
        battleMode, diceSplitMode, mapMode, buildMap, placeUnits,
        players: Array.from({ length: players }, (_, i) => ({ name: i < humans ? `Player ${i + 1}` : `Computer ${i - humans + 1}`, ai: i >= humans })),
        pack,
      },
    });
    const opts = await rtcOptions();
    conn = await connect(code, room => new RelayHostHub(room, session, { ...opts, identity }));
    const c = conn;
    enterRoom(code, true);
    renderRoom(session.publicSeats(), true);

    let listed = '';
    const publish = (force = false) => {
      if (!isPublic || session.started || c.closed) return;
      const open = session.seats.filter(s => !s.ai && !s.pubKey).length;
      if (!force && listed === `${open}`) return;
      listed = `${open}`;
      api.publish({ code, name: myName(), open, total: players, battleMode, diceSplitMode, mapMode, buildMap, placeUnits }).catch(() => {});
    };
    const withdraw = () => { if (isPublic) api.withdraw().catch(() => {}); };
    publish(true);
    const beat = setInterval(() => publish(true), 15000);
    const tick = setInterval(() => session.tick(), 1000);
    const warn = e => { e.preventDefault(); e.returnValue = ''; }; // closing the host tab ends the game
    c.cleanup.push(() => { clearInterval(beat); clearInterval(tick); window.removeEventListener('beforeunload', warn); $('#roomSeats').onclick = null; if (!session.started) withdraw(); });

    const off = session.subscribe((st, meta) => {
      if (meta?.lobby) { renderRoom(session.publicSeats(), true); publish(); }
      if (meta?.started) {
        off(); clearInterval(beat); withdraw();
        window.addEventListener('beforeunload', warn);
        hide();
        onOnlineGame(session, { seat: 0, isHost: true, leave: c.leave });
      }
    });
    $('#roomSeats').onclick = e => {
      const btn = e.target.closest('[data-seat]');
      if (!btn || session.started) return;
      const r = session.setSeatAi(Number(btn.dataset.seat), btn.dataset.ai === '1');
      if (!r.ok) toast(r.error);
    };
    $('#roomStart').onclick = () => { const r = session.start(); if (!r.ok) toast(r.error); };
  }

  async function join(code) {
    code = String(code).trim().toUpperCase();
    if (!/^[A-Z2-9]{5}$/.test(code)) throw new Error('A room code has 5 letters and digits.');
    let session = null, transport = null;
    const opts = await rtcOptions();
    conn = await connect(code, room => {
      session ||= new RemoteSession({ identity, name: myName(), hostPubKey: room.hostPubKey });
      const relay = new RelayClientTransport(room);
      transport = opts.rtc ? new FallbackClientTransport({ relay, identity, hostPubKey: room.hostPubKey, ...opts }) : relay;
      session.attach(transport);
    }).catch(e => { throw new Error(/no such room|closed before/i.test(e.message) ? `Room ${code} was not found.` : e.message); });
    const c = conn;
    enterRoom(code, false);
    const tick = setInterval(() => session.tick(), 1000);
    c.cleanup.push(() => clearInterval(tick));

    let playing = false;
    const onChange = (st, meta) => {
      if (playing) return;
      if (session.started && session.state) {
        playing = true;
        off();
        const packId = (typeof session.state.settings?.pack === 'string') ? session.state.settings.pack : (session.state.settings?.pack?.id || 'base');
        withPackSpinner(packId, () => loadPack(packId)).then(() => {
          hide();
          onOnlineGame(session, { seat: session.seat, isHost: false, leave: c.leave });
        }).catch(err => { toast(err?.message || String(err)); show('lobby'); });
      } else if (meta?.lobby) renderRoom(session.seats, false);
      else if (meta?.error || meta?.fault) { c.leave(); show('lobby'); toast(meta.error || meta.fault); }
    };
    const off = session.subscribe(onChange);
    if (session.seats || session.state) onChange(session.state, { lobby: true }); // may have synced already
  }

  // ---- wiring -----------------------------------------------------------------------------
  const fillPack = () => {
    const sel = $('#netPack');
    if (!sel) return;
    const prev = sel.value;
    sel.innerHTML = listPacks().map(p => `<option value="${p.id}">${p.name}</option>`).join('');
    if (prev && [...sel.options].some(o => o.value === prev)) sel.value = prev;
  };
  fillPack();
  const fillAi = () => {
    const max = Number($('#netPlayers').value) - 2, was = Number($('#netAi').value) || 0;
    $('#netAi').innerHTML = Array.from({ length: max + 1 }, (_, i) => `<option ${i === Math.min(was, max) ? 'selected' : ''}>${i}</option>`).join('');
  };
  fillAi();
  $('#netName').value = load('localStorage', 'bw:name') || '';
  $('#netPlayers').addEventListener('change', fillAi);
  $('#homeRules')?.addEventListener('click', () => onRules?.());
  $('#homeLocal').addEventListener('click', () => { hide(); onLocal(); });
  $('#homeOnline').addEventListener('click', () => panel('lobby'));
  $('[data-home="choose"]').addEventListener('click', () => panel('choose'));
  $('#createForm').addEventListener('submit', e => { e.preventDefault(); attempt(host); });
  $('#joinForm').addEventListener('submit', e => { e.preventDefault(); attempt(() => join($('#netCode').value)); });
  $('#netGames').addEventListener('click', e => {
    const b = e.target.closest('[data-join]');
    if (b) attempt(() => join(b.dataset.join));
  });
  $('#netQuick').addEventListener('click', () => attempt(async () => {
    const found = (await api.listings()).find(l => l.open > 0);
    if (!found) throw new Error('No open games right now. Create one.');
    await join(found.code);
  }));
  $('#copyLink').addEventListener('click', () => {
    $('#roomLink').select();
    navigator.clipboard?.writeText($('#roomLink').value).then(() => toast('Link copied.'), () => {});
  });
  $('#roomLeave').addEventListener('click', () => { conn?.leave(); panel('lobby'); });

  return {
    /** Opens the first page, or the lobby with the code filled in when arriving by invite link. */
    show() {
      const invited = new URLSearchParams(window.location.search).get('room');
      if (invited && !conn) {
        $('#netCode').value = invited.toUpperCase();
        show('lobby');
      } else show('choose');
    },
  };
}
