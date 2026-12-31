// Fullscreen toggle and PWA install prompt handling.

export function initPwa() {
  initFullscreen();
  initInstall();
  registerServiceWorker();
}

function initFullscreen() {
  const btn = document.querySelector('#btnFullscreen');
  if (!btn) return;
  const docEl = document.documentElement;
  const supported = !!(docEl.requestFullscreen || docEl.webkitRequestFullscreen);
  if (!supported) {
    btn.hidden = true;
    return;
  }

  const sync = () => {
    const active = !!(document.fullscreenElement || document.webkitFullscreenElement);
    btn.textContent = active ? 'Exit full screen' : 'Full screen';
    btn.setAttribute('aria-pressed', String(active));
  };

  btn.addEventListener('click', async () => {
    try {
      if (document.fullscreenElement || document.webkitFullscreenElement) {
        await (document.exitFullscreen?.() ?? document.webkitExitFullscreen?.());
      } else {
        await (docEl.requestFullscreen?.() ?? docEl.webkitRequestFullscreen?.());
      }
    } catch { /* user cancelled or browser blocked */ }
  });

  document.addEventListener('fullscreenchange', sync);
  document.addEventListener('webkitfullscreenchange', sync);
  sync();
}

function initInstall() {
  const buttons = [
    document.querySelector('#btnInstall'),
    document.querySelector('#homeInstall'),
  ].filter(Boolean);
  let deferredPrompt = null;

  const setVisible = show => {
    for (const btn of buttons) btn.hidden = !show;
  };
  setVisible(false);

  window.addEventListener('beforeinstallprompt', e => {
    e.preventDefault();
    deferredPrompt = e;
    setVisible(true);
  });

  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    setVisible(false);
  });

  for (const btn of buttons) {
    btn.addEventListener('click', async () => {
      if (!deferredPrompt) return;
      deferredPrompt.prompt();
      try {
        await deferredPrompt.userChoice;
      } finally {
        deferredPrompt = null;
        setVisible(false);
      }
    });
  }
}


let swReg = null;
let lastSwUpdate = 0;
const SW_UPDATE_INTERVAL = 5 * 60 * 1000;

function onHomeScreen() {
  return !window.session;
}

function showUpdateBanner(onReload) {
  if (document.querySelector('#pwaUpdateBanner')) return;
  const bar = document.createElement('div');
  bar.id = 'pwaUpdateBanner';
  bar.style.cssText = 'position:fixed;bottom:12px;left:50%;transform:translateX(-50%);z-index:9999;background:#1f2937;color:#fff;padding:10px 14px;border-radius:8px;display:flex;gap:10px;align-items:center;font:14px system-ui,sans-serif;box-shadow:0 4px 12px rgba(0,0,0,.25);';
  bar.textContent = 'Update available — Reload';
  const btn = document.createElement('button');
  btn.textContent = 'Reload';
  btn.style.cssText = 'background:#2563eb;color:#fff;border:0;border-radius:6px;padding:6px 10px;cursor:pointer;';
  btn.addEventListener('click', onReload);
  bar.appendChild(btn);
  document.body.appendChild(bar);
}

function handleWaiting(worker) {
  if (!worker) return;
  if (onHomeScreen()) {
    worker.postMessage({ type: 'SKIP_WAITING' });
  } else {
    showUpdateBanner(() => worker.postMessage({ type: 'SKIP_WAITING' }));
  }
}

function throttledUpdate(reg) {
  const now = Date.now();
  if (now - lastSwUpdate < SW_UPDATE_INTERVAL) return;
  lastSwUpdate = now;
  reg.update().catch(() => { /* ignore */ });
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  const hadController = !!navigator.serviceWorker.controller;
  let refreshing = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (refreshing) return;
    if (!hadController) return;
    refreshing = true;
    window.location.reload();
  });

  navigator.serviceWorker.register('./sw.js', { updateViaCache: 'none' })
    .then(reg => {
      swReg = reg;
      throttledUpdate(reg);
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && swReg) throttledUpdate(swReg);
      });
      if (reg.waiting) handleWaiting(reg.waiting);
      reg.addEventListener('updatefound', () => {
        const nw = reg.installing;
        if (!nw) return;
        nw.addEventListener('statechange', () => {
          if (nw.state === 'installed' && navigator.serviceWorker.controller) {
            handleWaiting(nw);
          }
        });
      });
    })
    .catch(() => { /* ignore in unsupported envs */ });
}
