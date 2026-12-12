// Pigeon page: shows each "Buy direct" badge only when the store is switched on AND that plan is live in the store,
// and the free download link only when the Worker says Pigeon is free to download. A visitor is never sent to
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
    let any = false;
    for (const [key, id] of [['weekly', 'buy-weekly'], ['annual', 'buy-annual']]) {
      if (plans[key]?.planId) { document.getElementById(id).hidden = false; any = true; }
    }
    if (any) document.getElementById('buy-note').hidden = false;
    if (pigeon.freeDownload) {
      document.querySelector('#free-dl a').href = cfg.api + '/download/free?product=pigeon';
      document.getElementById('free-dl').hidden = false;
    }
  } catch { /* leave the badges hidden */ }
})();
