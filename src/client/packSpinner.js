import { listPacks } from '../shared/packs/index.js';

let activePackLoads = 0;
let spinnerTimer = null;

function ensureStyles() {
  if (document.getElementById('packSpinnerStyles')) return;
  const style = document.createElement('style');
  style.id = 'packSpinnerStyles';
  style.textContent = `
    #packLoading { position: fixed; inset: 0; display: none; align-items: center; justify-content: center; background: rgba(0,0,0,.35); z-index: 9999; }
    #packLoading.show { display: flex; }
    .pack-spinner { width: 32px; height: 32px; border: 4px solid #ccc; border-top-color: #333; border-radius: 50%; animation: packspin .8s linear infinite; margin-right: 10px; }
    @keyframes packspin { to { transform: rotate(360deg); } }
    @media (prefers-reduced-motion: reduce) { .pack-spinner { animation: none; } }
  `;
  document.head.appendChild(style);
}

function ensureOverlay() {
  ensureStyles();
  let el = document.getElementById('packLoading');
  if (!el) {
    el = document.createElement('div');
    el.id = 'packLoading';
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    document.body.appendChild(el);
  }
  return el;
}

export function withPackSpinner(packId, task) {
  activePackLoads++;
  if (activePackLoads === 1) {
    spinnerTimer = setTimeout(() => {
      const meta = listPacks().find(p => p.id === packId);
      const name = meta?.name || packId;
      const el = ensureOverlay();
      el.innerHTML = `<div class="pack-spinner"></div><span>Loading ${name}…</span>`;
      el.classList.add('show');
    }, 150);
  }
  return (async () => {
    try {
      return await task();
    } finally {
      activePackLoads = Math.max(0, activePackLoads - 1);
      if (activePackLoads === 0) {
        if (spinnerTimer) { clearTimeout(spinnerTimer); spinnerTimer = null; }
        const el = document.getElementById('packLoading');
        if (el) { el.classList.remove('show'); el.innerHTML = ''; }
      }
    }
  })();
}
