// One-off: creates the PayPal product and the £10/year billing plan for iGroup.
// Usage:  PAYPAL_CLIENT_ID=... PAYPAL_CLIENT_SECRET=... PAYPAL_ENV=sandbox node scripts/create-plan.mjs
// Prints the plan id (P-...). Put it in wrangler.toml as PAYPAL_PLAN_IGROUP. Run it once per environment (sandbox and live).
const { PAYPAL_CLIENT_ID: id, PAYPAL_CLIENT_SECRET: secret, PAYPAL_ENV: envName = 'sandbox' } = process.env;
if (!id || !secret) { console.error('Set PAYPAL_CLIENT_ID and PAYPAL_CLIENT_SECRET'); process.exit(1); }
const base = envName === 'live' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com';

async function call(method, path, body, headers = {}) {
  const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { console.error(res.status, JSON.stringify(data, null, 2)); process.exit(1); }
  return data;
}

const tokenRes = await fetch(base + '/v1/oauth2/token', {
  method: 'POST',
  headers: { authorization: 'Basic ' + Buffer.from(`${id}:${secret}`).toString('base64'), 'content-type': 'application/x-www-form-urlencoded' },
  body: 'grant_type=client_credentials',
});
if (!tokenRes.ok) { console.error('Could not sign in to PayPal:', tokenRes.status); process.exit(1); }
const auth = { authorization: `Bearer ${(await tokenRes.json()).access_token}` };

const product = await call('POST', '/v1/catalogs/products', {
  name: 'iGroup', description: 'iGroup for Mac, yearly subscription', type: 'SERVICE', category: 'SOFTWARE',
}, auth);

const plan = await call('POST', '/v1/billing/plans', {
  product_id: product.id,
  name: 'iGroup yearly',
  description: 'iGroup for Mac, 1 year, renews until cancelled',
  status: 'ACTIVE',
  billing_cycles: [{
    frequency: { interval_unit: 'YEAR', interval_count: 1 },
    tenure_type: 'REGULAR', sequence: 1, total_cycles: 0,
    pricing_scheme: { fixed_price: { value: '10.00', currency_code: 'GBP' } },
  }],
  payment_preferences: { auto_bill_outstanding: true, payment_failure_threshold: 3, setup_fee_failure_action: 'CANCEL' },
}, auth);

console.log(`PayPal ${envName} plan id: ${plan.id}`);
