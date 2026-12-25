// Store links are hidden site-wide: the download and buy badges are commented out in index.html, and their code below.
// Pigeon page: the "Buy direct" badge shows only when the store is switched on AND the annual plan is live in the store,
// so a visitor is never sent to a checkout that cannot take payment.
document.getElementById('yr').textContent = new Date().getFullYear();

const cfg = window.STORE_CONFIG;

// const free = document.getElementById('free-dl');
// if (cfg && cfg.api) free.href = cfg.api + '/download/free?product=pigeon';
// else free.hidden = true;
// (async () => {
//   if (!cfg || !cfg.enabled || !cfg.api) return;
//   try {
//     const res = await fetch(cfg.api + '/config');
//     if (!res.ok) return;
//     const plans = ((await res.json()).products?.pigeon || {}).plans || {};
//     if (plans.annual?.planId) {
//       document.getElementById('buy-annual').hidden = false;
//       document.getElementById('buy-note').hidden = false;
//     }
//   } catch { /* leave the buy badge hidden */ }
// })();
