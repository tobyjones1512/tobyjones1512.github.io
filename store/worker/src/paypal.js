// Thin PayPal REST client (plain fetch, no SDK). Payment details never touch this Worker:
// buyers pay inside PayPal's own buttons.
import { HttpError, randomToken } from './util.js';

export function baseUrl(env) {
  if (env.PAYPAL_BASE) return env.PAYPAL_BASE; // tests only
  return env.PAYPAL_ENV === 'live' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com';
}

let cached = { token: null, exp: 0 };

async function accessToken(env) {
  if (cached.token && Date.now() < cached.exp) return cached.token;
  const res = await fetch(`${baseUrl(env)}/v1/oauth2/token`, {
    method: 'POST',
    headers: {
      authorization: `Basic ${btoa(`${env.PAYPAL_CLIENT_ID}:${env.PAYPAL_CLIENT_SECRET}`)}`,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: 'grant_type=client_credentials',
  });
  if (!res.ok) throw new HttpError(502, 'Payment provider is unavailable');
  const data = await res.json();
  cached = { token: data.access_token, exp: Date.now() + Math.max(60, data.expires_in - 120) * 1000 };
  return cached.token;
}

export async function pp(env, method, path, body, requestId) {
  const res = await fetch(`${baseUrl(env)}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${await accessToken(env)}`,
      'content-type': 'application/json',
      prefer: 'return=representation',
      'paypal-request-id': requestId || randomToken(16),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { /* non-JSON error page */ }
  if (!res.ok) {
    const issue = data?.details?.[0]?.issue || data?.name || `HTTP ${res.status}`;
    const err = new HttpError(res.status === 422 ? 402 : 502, declineMessage(issue), { paypal: issue });
    err.paypalIssue = issue;
    throw err;
  }
  return data;
}

function declineMessage(issue) {
  if (/INSTRUMENT_DECLINED|CARD_|DECLINED|PAYER_ACTION|3D/i.test(issue)) {
    return 'Your payment method was declined. Please try another one.';
  }
  return 'The request could not be completed. You have not been charged.';
}

// Yearly subscription (PayPal bills and retries; we read its status once a day).
export const getSubscription = (env, id) => pp(env, 'GET', `/v1/billing/subscriptions/${encodeURIComponent(id)}`);
export const suspendSubscription = (env, id) => pp(env, 'POST', `/v1/billing/subscriptions/${encodeURIComponent(id)}/suspend`, { reason: 'Customer stopped renewal' });
export const activateSubscription = (env, id) => pp(env, 'POST', `/v1/billing/subscriptions/${encodeURIComponent(id)}/activate`, { reason: 'Customer resumed renewal' });

// £1 identity check: authorise only, never capture.
export function createVerifyOrder(env, { value, currency, ref }) {
  return pp(env, 'POST', '/v2/checkout/orders', {
    intent: 'AUTHORIZE',
    purchase_units: [{ reference_id: ref, description: 'Identity check (not charged)', amount: { currency_code: currency, value } }],
    application_context: { shipping_preference: 'NO_SHIPPING', user_action: 'PAY_NOW', brand_name: 'Caffeine Media' },
  });
}

export const authorize = (env, orderId) => pp(env, 'POST', `/v2/checkout/orders/${orderId}/authorize`, {}, `auth-${orderId}`);
export const voidAuthorization = (env, authId) => pp(env, 'POST', `/v2/payments/authorizations/${authId}/void`, undefined, `void-${authId}`);

const join = (n) => (n ? (n.full_name || [n.given_name, n.surname].filter(Boolean).join(' ')) : '');

// The buyer's name as PayPal reports it: the PayPal account holder, or the name given for a guest card payment.
export function payerName(order) {
  return join(order?.payer?.name) || join(order?.payment_source?.paypal?.name) || order?.payment_source?.card?.name || '';
}
export const subscriberName = (sub) => join(sub?.subscriber?.name);
export const authorizationId = (order) => order?.purchase_units?.[0]?.payments?.authorizations?.[0]?.id || null;
