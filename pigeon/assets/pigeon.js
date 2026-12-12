// Pigeon page: shows the "Buy direct" badge only when the store is switched on AND the annual plan is live in the store,
// and the free download badge only when the Worker says Pigeon is free to download. A visitor is never sent to
// a checkout or a download that cannot work.
document.getElementById('yr').textContent = new Date().getFullYear();

(async () => {
  const cfg = window.STORE_CONFIG;
  if (!cfg || !cfg.enabled || !cfg.api) return;
  try {
    const res = await fetch(cfg.api + '/config');
    if (!res.ok) return;
    const pigeon = (await res.json()).products?.pigeon || {};
    const plans = pigeon.plans || {};
    const annual = plans.annual?.planId;
    if (annual) {
      document.getElementById('buy-annual').hidden = false;
      document.getElementById('buy-note').hidden = false;
    }
    if (pigeon.freeDownload) {
      const free = document.getElementById('free-dl');
      free.href = cfg.api + '/download/free?product=pigeon';
      free.hidden = false;
    }
  } catch { /* leave the badges hidden */ }
})();
