// Pigeon page: shows each "Buy direct" badge only when the store is switched on AND that plan is live in the store,
// so a visitor is never sent to a checkout that cannot take payment.
document.getElementById('yr').textContent = new Date().getFullYear();

(async () => {
  const cfg = window.STORE_CONFIG;
  if (!cfg || !cfg.enabled || !cfg.api) return;
  try {
    const res = await fetch(cfg.api + '/config');
    if (!res.ok) return;
    const plans = ((await res.json()).products || {}).pigeon?.plans || {};
    let any = false;
    for (const [key, id] of [['weekly', 'buy-weekly'], ['annual', 'buy-annual']]) {
      if (plans[key]?.planId) { document.getElementById(id).hidden = false; any = true; }
    }
    if (any && plans.weekly?.planId) document.getElementById('buy-note').hidden = false;
  } catch { /* leave the badges hidden */ }
})();
