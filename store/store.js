// Store front end: checkout, re-download, app activation and subscription management.
(() => {
  const CFG = window.STORE_CONFIG || {};
  const $ = (s) => document.querySelector(s);
  const page = document.body.dataset.page;
  const show = (el, on = true) => { if (el) el.hidden = !on; };

  async function api(path, { method = 'GET', body } = {}) {
    let res;
    try {
      res = await fetch(CFG.api + path, {
        method,
        headers: body ? { 'content-type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch { throw new Error('Could not reach the store. Check your connection and try again.'); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { const e = new Error(data.error || 'Something went wrong.'); e.data = data; throw e; }
    return data;
  }

  function loadSdk(clientId, intent) {
    return new Promise((resolve, reject) => {
      const extra = intent === 'subscription' ? '&vault=true' : '';
      const s = document.createElement('script');
      s.src = `https://www.paypal.com/sdk/js?client-id=${encodeURIComponent(clientId)}&currency=GBP&intent=${intent}${extra}`;
      s.onload = resolve; s.onerror = () => reject(new Error('Could not load PayPal. Please check your connection or ad blocker and try again.'));
      document.head.appendChild(s);
    });
  }

  function showError(msg) { const m = $('#error'); m.textContent = msg; show(m); m.scrollIntoView({ block: 'nearest' }); }
  const clearError = () => show($('#error'), false);

  // PayPal's standard buttons. The buyer pays or signs in inside PayPal, so no card details touch this site.
  async function mountButtons({ intent, beforeOpen, createOrder, createSubscription, onApprove, onConfig }) {
    const cfg = await api('/config');
    if (onConfig) onConfig(cfg); // show prices before PayPal loads
    await loadSdk(cfg.paypalClientId, intent);
    let lastError = '';
    window.paypal.Buttons({
      style: { layout: intent === 'subscription' ? 'horizontal' : 'vertical', shape: 'rect', color: 'black', label: intent === 'subscription' ? 'subscribe' : 'pay', height: 48 },
      onClick: async (_data, actions) => {
        clearError(); lastError = '';
        try { await beforeOpen(cfg); return actions.resolve(); } catch (e) { showError(e.message); return actions.reject(); }
      },
      createOrder: createOrder && (async () => { try { return await createOrder(); } catch (e) { lastError = e.message; throw e; } }),
      createSubscription: createSubscription && ((_d, actions) => createSubscription(actions, cfg)),
      onApprove: async (data) => { try { await onApprove(data); } catch (e) { showError(e.message); } },
      onError: () => showError(lastError || 'PayPal could not complete that. You have not been charged. Please try again.'),
    }).render('#paypal-buttons');
    return cfg;
  }

  // Fixed copy per app. Names, prices and trials come from the API; this is only wording for the page.
  const COPY = {
    igroup: { name: 'iGroup', lede: 'Tabs for every window on your Mac. One yearly subscription, cancel any time.', support: '/igroup/support.html' },
    pigeon: { name: 'Pigeon', lede: 'Private file delivery over Tor. A subscription is needed to send files (receiving is free). Pay weekly or yearly, cancel any time.', support: '/pigeon/support.html' },
    maestro: { name: 'Maestro Pro', movedTo: 'https://go.setapp.com/stp1706?refAppID=2284&utm_medium=vendor_program&utm_content=button', support: 'mailto:hello@thecaffeinemediacompany.com?subject=Maestro%20Pro%20support' },
  };
  const INTERVAL = { day: 'day', week: 'week', month: 'month', year: 'year' };
  const money = (v) => String(v).replace(/\.00$/, '');

  const fmtDate = (ms) => new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

  function downloadUrl(token) { return `${CFG.api}/download?t=${encodeURIComponent(token)}`; }

  function showLicence(l, token) {
    $('#lic-code').textContent = l.downloadCode;
    $('#lic-name').textContent = l.productName;
    $('#lic-until').textContent = fmtDate(l.activeUntil);
    $('#lic-email').textContent = l.email;
    $('#dl').href = downloadUrl(token);
    show($('#form'), false);
    show($('#done'));
    window.scrollTo({ top: 0 });
  }

  async function run() {
    if (!['checkout', 'redownload', 'activate', 'manage'].includes(page)) return;
    if (!CFG.enabled) { show($('#closed')); show($('#form'), false); return; }
    show($('#closed'), false);
    try {
      if (page === 'checkout') {
        const params = new URLSearchParams(location.search);
        const product = params.get('product') || 'igroup';
        const copy = COPY[product] || COPY.igroup;
        if (copy.movedTo) {           // no longer sold here: existing buyers keep using re-download and manage
          document.title = `${copy.name} is on Setapp - Caffeine Media Store`;
          $('#co-title').textContent = `${copy.name} is on Setapp`;
          $('#co-lede').textContent = `We no longer sell ${copy.name} here. If you already bought it from us, your subscription carries on as normal.`;
          $('#foot-support').href = copy.support;
          $('#moved-link').href = copy.movedTo;
          show($('#form'), false); show($('#moved'));
          return;
        }
        let chosen = null;            // { key, price, interval, planId, trial } of the selected plan
        const fields = () => ({ product, plan: chosen?.key, email: $('#email').value.trim(), terms: $('#terms').checked });

        document.title = `Buy ${copy.name} - Caffeine Media Store`;
        $('#co-title').textContent = `Buy ${copy.name}`;
        $('#co-lede').textContent = copy.lede;
        $('#foot-support').href = copy.support;
        if (product !== 'igroup') { $('#price').textContent = ''; $('#terms-renew').textContent = `${copy.name} renews until I cancel (after any free trial).`; }

        const paint = () => {
          const pl = chosen, per = INTERVAL[pl.interval] || pl.interval;
          $('#price').innerHTML = `£${money(pl.price)} <small>per ${per}</small>`;
          $('#terms-renew').textContent = `${copy.name} renews every ${per} at £${money(pl.price)} until I cancel (after any free trial).`;
          const t = pl.trial;
          let note = `Billed today, then every ${per} until you cancel. Pay with PayPal or a debit or credit card. Cancel from the Manage subscription page at any time.`;
          if (t) {
            const unit = { DAY: 'day', WEEK: 'week', MONTH: 'month', YEAR: 'year' }[t.unit] || 'day';
            const len = `${t.count}-${unit}`;
            const cost = Number(t.price) > 0 ? `£${t.price}` : 'free';
            note = `Start with a ${len} trial (${cost}), then £${money(pl.price)} per ${per} until you cancel. Pay with PayPal or a debit or credit card. If you cancel during the trial your access ends straight away and you are not charged. Cancel from the Manage subscription page.`;
          }
          $('#bill-note').textContent = note;
        };

        const onConfig = (cfg) => {
          const cfgProduct = cfg.products[product];
          if (!cfgProduct) throw new Error('This product is not on sale yet.');
          const keys = Object.keys(cfgProduct.plans || {});
          const plans = keys.length ? cfgProduct.plans : { [cfgProduct.defaultPlan || 'yearly']: cfgProduct };
          const want = params.get('plan');
          const trialKey = Object.keys(plans).find((k) => plans[k].trial);
        const otherKey = Object.keys(plans).find((k) => !plans[k].trial);
        const pick = (k) => {
          chosen = { key: k, ...plans[k] }; paint();
          for (const r of document.querySelectorAll('#plans input')) r.checked = r.value === k;
          $('#trial').checked = k === trialKey;
        };
          pick(plans[want] ? want : (plans[cfgProduct.defaultPlan] ? cfgProduct.defaultPlan : Object.keys(plans)[0]));
          if (Object.keys(plans).length > 1) {
            const box = $('#plans');
            for (const [k, pl] of Object.entries(plans)) {
              const label = document.createElement('label'); label.className = 'planopt';
              const input = document.createElement('input'); input.type = 'radio'; input.name = 'plan'; input.value = k; input.checked = k === chosen.key;
              input.addEventListener('change', () => pick(k));
              const text = document.createElement('span');
              const t = pl.trial, per = INTERVAL[pl.interval] || pl.interval;
              const b = document.createElement('b'); b.textContent = `£${money(pl.price)} per ${per}`;
              const sm = document.createElement('small');
              sm.textContent = t ? `${t.count}-${({ DAY: 'day', WEEK: 'week', MONTH: 'month', YEAR: 'year' }[t.unit] || 'day')} ${Number(t.price) > 0 ? '' : 'free '}trial first` : 'Billed today';
              text.append(b, sm); label.append(input, text); box.append(label);
            }
            show(box);
          }
          // A green "Free Trial Enabled" box for products with a trial plan and a plan without one.
          // Ticked while the trial plan is chosen. Ticking it moves the buyer to the trial plan; unticking moves them to the other plan.
          if (trialKey && otherKey) {
            $('#trial').checked = chosen.key === trialKey;
            $('#trial').addEventListener('change', (e) => pick(e.target.checked ? trialKey : otherKey));
            show($('#trial-toggle'));
          }
        };

        await mountButtons({
          onConfig,
          intent: 'subscription',
          beforeOpen: async () => {
            if (!chosen?.planId) throw new Error('This product is not on sale yet.');
            if (!fields().email) throw new Error('Please enter your email address.');
            if (!fields().terms) throw new Error('Please tick the box to accept the terms.');
            await api('/purchase/check', { method: 'POST', body: fields() });
          },
          createSubscription: (actions) => actions.subscription.create({ plan_id: chosen.planId }),
          onApprove: async (data) => {
            const r = await api('/purchase/capture', { method: 'POST', body: { ...fields(), subscriptionId: data.subscriptionID } });
            showLicence(r.licence, r.downloadToken);
          },
        });

      } else {
        const params = new URLSearchParams(location.search);
        const session = params.get('session') || '';
        const sel = $('#product');
        if (sel && params.get('app')) sel.value = params.get('app');
        // Activation always names its app. Re-download and manage use the picker (blank = whichever the code or email finds).
        const appFor = () => (page === 'activate' ? (params.get('app') || 'igroup') : (sel?.value || undefined));
        if (page === 'activate' && !/^[A-Za-z0-9_-]{16,128}$/.test(session)) {
          show($('#form'), false); show($('#nosession')); return;
        }
        const purpose = { redownload: 'download', activate: 'activate', manage: 'manage' }[page];
        await mountButtons({
          intent: 'authorize',
          beforeOpen: async () => { if (!$('#identifier').value.trim()) throw new Error('Please enter your email address or download code.'); },
          createOrder: async () => (await api('/verify/start', { method: 'POST', body: { identifier: $('#identifier').value.trim(), purpose, product: appFor(), session } })).id,
          onApprove: async (data) => {
            const r = await api('/verify/complete', { method: 'POST', body: { orderId: data.orderID } });
            show($('#form'), false); show($('#done'));
            if (page === 'redownload') { $('#lic-code').textContent = r.licence.downloadCode; $('#dl').href = downloadUrl(r.downloadToken); }
            if (page === 'activate') $('#six').textContent = r.code;
            if (page === 'manage') manage(r.manageToken);
          },
        });
      }
    } catch (e) { showError(e.message); }
  }

  async function manage(g) {
    const paint = (l, msg) => {
      const price = l.price ? `£${money(l.price)}` : 'the renewal price';
      $('#m-name').textContent = l.productName;
      $('#m-state').textContent = msg || (!l.active ? 'Ended'
        : l.trial ? `Free trial. ${price} will be charged on ${fmtDate(l.activeUntil)} unless you cancel before then.`
        : l.cancelAtPeriodEnd ? `Cancelled. Works until ${fmtDate(l.activeUntil)}`
        : `Active. Renews on ${fmtDate(l.activeUntil)}`);
      $('#m-cancel').textContent = l.trial ? 'Cancel trial and subscription' : 'Cancel renewal';
      $('#m-note').textContent = !l.active ? '' : l.trial
        ? 'Cancelling during your trial ends your access straight away. You will not be charged.'
        : 'Cancelling stops future charges. The app keeps working until the end of the period you have paid for.';
      show($('#m-cancel'), l.active && !l.cancelAtPeriodEnd);
      show($('#m-resume'), l.active && l.cancelAtPeriodEnd);
    };
    const act = (path) => async () => {
      try { const r = await api(path, { method: 'POST', body: { g } }); paint(r.licence, r.message); clearError(); } catch (e) { showError(e.message); }
    };
    $('#m-cancel').onclick = act('/manage/cancel');
    $('#m-resume').onclick = act('/manage/resume');
    try { paint((await api(`/manage/info?g=${encodeURIComponent(g)}`)).licence); } catch (e) { showError(e.message); }
  }

  run();
})();
