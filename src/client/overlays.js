// The battle and mini-game overlays as mountable markup, so the game page and the sandbox
// page share exactly the same DOM (and the views can be created from any page).

const BATTLE_HTML = `
<div id="battleOverlay" class="overlay" hidden>
  <div class="battle-wrap">
    <div class="battle-main">
      <h2 id="bTitle"></h2>
      <canvas id="bCanvas" width="672" height="504"></canvas>
      <button id="bFullscreen" class="b-fs-btn" aria-label="Toggle fullscreen">⛶</button>
    </div>
    <div class="battle-side">
      <div id="bHoverInfo" class="battle-hover-info">Hover a hex to inspect terrain</div>
      <div id="bInfo"></div>
      <div id="bStacks"></div>
      <div class="btns">
        <button class="btn primary" id="bEnd">End turn</button>
        <button class="btn" id="bRetreat">Retreat</button>
        <button class="btn" id="bAuto">Auto-resolve</button>
      </div>
      <details id="bLogDetails">
        <summary>Battle log</summary>
        <div id="bLog"></div>
      </details>
      <div id="bHint" class="hint"></div>
    </div>
  </div>
  <section id="bResult" class="battle-result" hidden aria-live="polite">
    <h2 id="bResultTitle">Battle result</h2>
    <p id="bResultSummary"></p>
    <p id="bResultDefender"></p>
    <p id="bResultLand"></p>
    <div id="bResultArmies"></div>
    <button class="btn primary" id="bResultClose">Close</button>
  </section>
  <div id="bInfoPopup" class="unit-info-popup" hidden></div>
</div>`;

const MINI_HTML = `
<div id="miniOverlay" class="overlay" hidden>
  <div class="mini-wrap">
    <h2 id="miniTitle"></h2>
    <div class="mini-stage">
      <canvas id="miniCanvas" width="720" height="360"></canvas>
      <div class="touch">
        <button class="btn big" id="miniJump" tabindex="-1">Jump</button>
        <button class="btn big" id="miniAttack" tabindex="-1">Attack</button>
      </div>
    </div>
    <div id="miniKeys" class="hint"></div>
  </div>
</div>`;

/** Idempotent: adds the overlays to `parent` if they are not there yet. */
export function mountOverlays(parent = document.body) {
  if (!parent.querySelector('#battleOverlay')) parent.insertAdjacentHTML('beforeend', BATTLE_HTML);
  if (!parent.querySelector('#miniOverlay')) parent.insertAdjacentHTML('beforeend', MINI_HTML);
}
