// A tiny stand-in for the PayPal and Resend REST APIs, used only by the end-to-end test.
import http from 'node:http';

export function startMock(port) {
  const orders = new Map();
  const subs = new Map();
  let n = 0;
  const send = (res, status, data) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(data === undefined ? '' : JSON.stringify(data)); };
  const mock = { emails: [], voids: 0, orders, subs, calls: [] };
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = raw && req.headers['content-type']?.includes('json') ? JSON.parse(raw) : {};
      const url = req.url;
      let m;
      mock.calls.push(`${req.method} ${url}`);
      if (url === '/emails') { mock.emails.push(body); return send(res, 200, { id: 'em' }); }
      if (url === '/v1/oauth2/token') return send(res, 200, { access_token: 'tok', expires_in: 32000 });
      if (req.method === 'POST' && (m = url.match(/^\/_sub\/(\w[\w-]*)$/))) { subs.set(m[1], { id: m[1], ...body }); return send(res, 200, {}); }
      if ((m = url.match(/^\/v1\/billing\/subscriptions\/([\w-]+)(?:\/(suspend|activate|cancel))?$/))) {
        const sub = subs.get(m[1]);
        if (!sub) return send(res, 404, { name: 'RESOURCE_NOT_FOUND' });
        if (m[2]) { sub.status = { suspend: 'SUSPENDED', activate: 'ACTIVE', cancel: 'CANCELLED' }[m[2]]; return send(res, 204); }
        return send(res, 200, sub);
      }
      if ((m = url.match(/^\/v1\/billing\/plans\/(P-[\w-]+)$/))) {
        const cycle = (sequence, tenure_type, unit, count, value) => ({ sequence, tenure_type, frequency: { interval_unit: unit, interval_count: count }, pricing_scheme: { fixed_price: { value, currency_code: 'GBP' } } });
        const plans = {
          'P-TEST': [cycle(1, 'TRIAL', 'DAY', 7, '0'), cycle(2, 'REGULAR', 'YEAR', 1, '10')],          // iGroup yearly, 7 day trial
          'P-PGW': [cycle(1, 'TRIAL', 'DAY', 3, '0'), cycle(2, 'REGULAR', 'WEEK', 1, '5')],            // Pigeon weekly, 3 day trial
          'P-PGA': [cycle(1, 'REGULAR', 'YEAR', 1, '25')],                                             // Pigeon annual, no trial
        };
        return plans[m[1]] ? send(res, 200, { id: m[1], billing_cycles: plans[m[1]] }) : send(res, 404, { name: 'RESOURCE_NOT_FOUND' });
      }
      if (url === '/v2/checkout/orders' && req.method === 'POST') {
        const id = `ORDER${++n}`;
        orders.set(id, { id, intent: body.intent, amount: body.purchase_units[0].amount, body });
        return send(res, 201, { id, status: 'CREATED' });
      }
      if (req.method === 'POST' && (m = url.match(/^\/_attach\/(\w+)$/))) { orders.get(m[1]).payer = body; return send(res, 200, {}); }
      if (req.method === 'POST' && (m = url.match(/^\/v2\/checkout\/orders\/(\w+)\/authorize$/))) {
        const o = orders.get(m[1]);
        if (!o?.payer) return send(res, 422, { name: 'UNPROCESSABLE_ENTITY', details: [{ issue: 'INSTRUMENT_DECLINED' }] });
        const [given_name, ...rest] = o.payer.name.split(' ');
        return send(res, 201, {
          id: o.id, status: 'COMPLETED', payer: { name: { given_name, surname: rest.join(' ') } },
          purchase_units: [{ payments: { authorizations: [{ id: `AUTH${o.id}`, status: 'CREATED' }] } }],
        });
      }
      if (req.method === 'POST' && url.match(/^\/v2\/payments\/authorizations\/\w+\/void$/)) { mock.voids++; return send(res, 204); }
      send(res, 404, { name: 'NOT_FOUND' });
    });
  });
  srv.keepAliveTimeout = 120000; // the test runs slow wrangler commands between calls
  mock.close = () => srv.close();
  mock.listen = () => new Promise((r) => srv.listen(port, '127.0.0.1', r));
  return mock;
}
