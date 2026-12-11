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
      const s = document.createElement('script');
      s.src = `https://www.paypal.com/sdk/js?client-id=${encodeURIComponent(clientId)}&components=card-fields&currency=GBP&intent=${intent}`;
      s.onload = resolve; s.onerror = () => reject(new Error('Could not load the payment form.'));
      document.head.appendChild(s);
    });
  }

  function showError(msg) { const m = $('#error'); m.textContent = msg; show(m); m.scrollIntoView({ block: 'nearest' }); }
  const clearError = () => show($('#error'), false);

  // Mounts PayPal's hosted card fields. Card numbers never touch this site or the Worker.
  async function mountCard({ intent, createOrder, onApprove, button }) {
    const cfg = await api('/config');
    await loadSdk(cfg.paypalClientId, intent);
    let lastError = '';
    const style = { input: { 'font-size': '16px', 'font-family': 'Archivo, Arial, sans-serif', color: '#000', padding: '0 12px' } };
    const fields = window.paypal.CardFields({
      style,
      createOrder: async () => { try { return await createOrder(); } catch (e) { lastError = e.message; throw e; } },
      onApprove: async (data) => { try { await onApprove(data); } catch (e) { showError(e.message); busy(false); } },
      onError: () => { showError(lastError || 'Your card could not be processed. Please check the details and try again.'); lastError = ''; busy(false); },
    });
    if (!fields.isEligible()) throw new Error('Card payments are not available right now.');
    fields.NameField().render('#cf-name');
    fields.NumberField().render('#cf-number');
    fields.ExpiryField().render('#cf-expiry');
    fields.CVVField().render('#cf-cvv');
    const btn = $(button);
    const label = btn.textContent;
    function busy(on) { btn.disabled = on; btn.textContent = on ? 'Working...' : label; }
    btn.addEventListener('click', async () => {
      clearError();
      if (!$('#postcode').value.trim()) return showError('Please enter your billing postcode.');
      busy(true);
      try {
        await fields.submit({ billingAddress: { postalCode: $('#postcode').value.trim(), countryCode: $('#country').value } });
      } catch { /* reported through onError */ }
    });
    return { busy };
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
        const hold = await mountCard({
          intent: 'capture', button: '#pay',
          createOrder: async () => {
            const email = $('#email').value.trim();
            if (!email) throw new Error('Please enter your email address.');
            if (!$('#terms').checked) throw new Error('Please tick the box to accept the terms.');
            return (await api('/purchase/create', { method: 'POST', body: { product, email, terms: true } })).id;
          },
          onApprove: async (data) => {
            const r = await api('/purchase/capture', { method: 'POST', body: { orderId: data.orderID } });
            showLicence(r.licence, r.downloadToken);
          },
        });
        void hold;
      } else {
        const params = new URLSearchParams(location.search);
        const session = params.get('session') || '';
        const product = params.get('app') || 'igroup';
        if (page === 'activate' && !/^[A-Za-z0-9_-]{16,128}$/.test(session)) {
          show($('#form'), false); show($('#nosession')); return;
        }
        const purpose = { redownload: 'download', activate: 'activate', manage: 'manage' }[page];
        await mountCard({
          intent: 'authorize', button: '#verify',
          createOrder: async () => {
            const identifier = $('#identifier').value.trim();
            if (!identifier) throw new Error('Please enter your email address or download code.');
            return (await api('/verify/start', { method: 'POST', body: { identifier, purpose, product, session } })).id;
          },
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
    const paint = (l) => {
      $('#m-name').textContent = l.productName;
      $('#m-until').textContent = fmtDate(l.activeUntil);
      $('#m-state').textContent = !l.active ? 'Ended' : l.cancelAtPeriodEnd ? `Cancelled. Works until ${fmtDate(l.activeUntil)}` : `Active. Renews on ${fmtDate(l.activeUntil)}`;
      show($('#m-cancel'), l.active && !l.cancelAtPeriodEnd);
      show($('#m-resume'), l.active && l.cancelAtPeriodEnd);
    };
    const act = (path) => async () => {
      try { paint((await api(path, { method: 'POST', body: { g } })).licence); clearError(); } catch (e) { showError(e.message); }
    };
    $('#m-cancel').onclick = act('/manage/cancel');
    $('#m-resume').onclick = act('/manage/resume');
    try { paint((await api(`/manage/info?g=${encodeURIComponent(g)}`)).licence); } catch (e) { showError(e.message); }
  }

  const cardFields = `
        <div class="field"><span>Name on card</span><div id="cf-name" class="cf"></div></div>
        <div class="field"><span>Card number</span><div id="cf-number" class="cf"></div></div>
        <div class="row2">
          <div class="field"><span>Expiry</span><div id="cf-expiry" class="cf"></div></div>
          <div class="field"><span>Security code</span><div id="cf-cvv" class="cf"></div></div>
        </div>
        <div class="row2">
          <div class="field"><label for="postcode">Billing postcode</label><input id="postcode" autocomplete="postal-code"></div>
          <div class="field"><label for="country">Country</label>
            <select id="country" autocomplete="country"><option value="GB">United Kingdom</option><option value="IE">Ireland</option><option value="US">United States</option><option value="CA">Canada</option><option value="AU">Australia</option><option value="NZ">New Zealand</option><option value="DE">Germany</option><option value="FR">France</option><option value="ES">Spain</option><option value="IT">Italy</option><option value="NL">Netherlands</option></select></div>
        </div>`;
  document.querySelectorAll('[data-card-fields]').forEach((el) => { el.innerHTML = cardFields; });
  run();
})();
