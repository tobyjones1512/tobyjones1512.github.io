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
  async function mountButtons({ intent, beforeOpen, createOrder, createSubscription, onApprove }) {
    const cfg = await api('/config');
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
        const product = new URLSearchParams(location.search).get('product') || 'igroup';
        const fields = () => ({ product, email: $('#email').value.trim(), terms: $('#terms').checked });
        const cfg = await mountButtons({
          intent: 'subscription',
          beforeOpen: async (cfg) => {
            if (!cfg.products[product]?.planId) throw new Error('This product is not on sale yet.');
            if (!fields().email) throw new Error('Please enter your email address.');
            if (!fields().terms) throw new Error('Please tick the box to accept the terms.');
            await api('/purchase/check', { method: 'POST', body: fields() });
          },
          createSubscription: (actions, cfg) => actions.subscription.create({ plan_id: cfg.products[product].planId }),
          onApprove: async (data) => {
            const r = await api('/purchase/capture', { method: 'POST', body: { ...fields(), subscriptionId: data.subscriptionID } });
            showLicence(r.licence, r.downloadToken);
          },
        });
        const t = cfg.products[product]?.trial;
        if (t) {
          const unit = { DAY: 'day', WEEK: 'week', MONTH: 'month', YEAR: 'year' }[t.unit] || 'day';
          const len = `${t.count} ${unit}${t.count > 1 ? 's' : ''}`;
          const cost = Number(t.price) > 0 ? `£${t.price}` : 'free';
          $('#bill-note').textContent = `Start with a ${len} trial (${cost}), then £${cfg.products[product].price} per year until you cancel. Pay with PayPal or a debit or credit card. If you cancel during the trial your access ends straight away and you are not charged. Cancel from the Manage subscription page.`;
        }
      } else {
        const params = new URLSearchParams(location.search);
        const session = params.get('session') || '';
        const product = params.get('app') || 'igroup';
        if (page === 'activate' && !/^[A-Za-z0-9_-]{16,128}$/.test(session)) {
          show($('#form'), false); show($('#nosession')); return;
        }
        const purpose = { redownload: 'download', activate: 'activate', manage: 'manage' }[page];
        await mountButtons({
          intent: 'authorize',
          beforeOpen: async () => { if (!$('#identifier').value.trim()) throw new Error('Please enter your email address or download code.'); },
          createOrder: async () => (await api('/verify/start', { method: 'POST', body: { identifier: $('#identifier').value.trim(), purpose, product, session } })).id,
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
      const price = l.price ? `£${l.price}` : 'the yearly price';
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
