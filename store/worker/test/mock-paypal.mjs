// A tiny stand-in for the PayPal REST API, used only by the end-to-end test.
import http from 'node:http';

export function startMock(port) {
  const orders = new Map();
  let n = 0;
  const send = (res, status, data) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(data === undefined ? '' : JSON.stringify(data)); };
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = raw && req.headers['content-type']?.includes('json') ? JSON.parse(raw) : {};
      const url = req.url;
      if (url === '/emails') { mock.emails.push(body); return send(res, 200, { id: 'em' }); }
      if (url === '/v1/oauth2/token') return send(res, 200, { access_token: 'tok', expires_in: 32000 });
      if (url === '/v2/checkout/orders' && req.method === 'POST') {
        const id = `ORDER${++n}`;
        const o = { id, intent: body.intent, amount: body.purchase_units[0].amount, card: body.payment_source?.card, status: 'CREATED', log: body };
        orders.set(id, o);
        if (o.card?.vault_id) { // merchant initiated renewal
          if (mock.failRenewals) return send(res, 422, { name: 'UNPROCESSABLE_ENTITY', details: [{ issue: 'INSTRUMENT_DECLINED' }] });
          o.status = 'COMPLETED'; o.paid = { name: 'Jane Doe', last: '1111', brand: 'VISA' };
          return send(res, 201, view(o));
        }
        return send(res, 201, { id, status: 'CREATED' });
      }
      let m;
      if (req.method === 'POST' && (m = url.match(/^\/_attach\/(\w+)$/))) { orders.get(m[1]).paid = body; return send(res, 200, {}); }
      if (req.method === 'POST' && (m = url.match(/^\/v2\/checkout\/orders\/(\w+)\/(capture|authorize)$/))) {
        const o = orders.get(m[1]);
        if (!o?.paid) return send(res, 422, { name: 'UNPROCESSABLE_ENTITY', details: [{ issue: 'INSTRUMENT_DECLINED' }] });
        o.status = 'COMPLETED';
        return send(res, 201, view(o));
      }
      if (req.method === 'POST' && url.match(/^\/v2\/payments\/authorizations\/\w+\/void$/)) { mock.voids++; return send(res, 204); }
      send(res, 404, { name: 'NOT_FOUND' });
    });
  });
  const view = (o) => {
    const p = o.paid;
    const card = { name: p.name, last_digits: p.last, brand: p.brand, attributes: o.card?.attributes?.vault || o.card?.vault_id ? { vault: { id: `VAULT${o.id}`, customer: { id: `CUST${o.id}` } } } : {} };
    const payments = o.intent === 'AUTHORIZE'
      ? { authorizations: [{ id: `AUTH${o.id}`, status: 'CREATED' }] }
      : { captures: [{ id: `CAP${o.id}`, status: 'COMPLETED', network_transaction_reference: { id: 'NTR123', network: 'VISA' } }] };
    return { id: o.id, status: o.status, payment_source: { card }, purchase_units: [{ payments }] };
  };
  const mock = { emails: [], voids: 0, failRenewals: false, orders, close: () => srv.close(), listen: () => new Promise((r) => srv.listen(port, '127.0.0.1', r)) };
  return mock;
}
