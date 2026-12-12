// Store home: search and category filter. Everything is visible without JavaScript.
(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const cards = [...document.querySelectorAll('.sf-card')];
  const groups = [...document.querySelectorAll('.sf-group')];
  const chips = [...document.querySelectorAll('.sf-chip')];
  const q = $('#sf-q'), status = $('#sf-status'), none = $('#sf-none');
  let cat = 'all';
  $('.sf-tools').hidden = false;

  function apply() {
    const term = q.value.trim().toLowerCase();
    let shown = 0;
    for (const c of cards) {
      const ok = (cat === 'all' || c.dataset.cat === cat) && (!term || c.dataset.name.toLowerCase().includes(term) || c.textContent.toLowerCase().includes(term));
      c.hidden = !ok; if (ok) shown++;
    }
    for (const g of groups) g.hidden = !g.querySelector('.sf-card:not([hidden])');
    none.hidden = shown > 0;
    status.textContent = shown ? `${shown} app${shown > 1 ? 's' : ''} shown` : 'No apps match.';
  }

  chips.forEach((b) => b.addEventListener('click', () => {
    cat = b.dataset.cat;
    chips.forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    apply();
  }));
  q.addEventListener('input', apply);
})();
