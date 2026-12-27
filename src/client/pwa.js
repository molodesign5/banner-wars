// Fullscreen toggle and PWA install prompt handling.

export function initPwa() {
  initFullscreen();
  initInstall();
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
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => { /* ignore in unsupported envs */ });
  }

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
