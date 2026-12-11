// Thin PayPal REST client (plain fetch, no SDK). Card details never touch this Worker:
// the browser sends them straight to PayPal's hosted card fields.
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
    return 'Your card was declined. Please check the details or try another card.';
  }
  return 'The payment could not be completed. You have not been charged.';
}

const card = (extra = {}) => ({
  attributes: { verification: { method: 'SCA_WHEN_REQUIRED' }, ...extra },
});

// First purchase: capture and save the card in PayPal's vault so we can bill renewals.
export function createPurchaseOrder(env, { product, price, currency, ref }) {
  return pp(env, 'POST', '/v2/checkout/orders', {
    intent: 'CAPTURE',
    purchase_units: [{
      reference_id: ref,
      custom_id: ref,
      description: `${product} - 1 year`,
      amount: { currency_code: currency, value: price },
    }],
    payment_source: { card: card({ vault: { store_in_vault: 'ON_SUCCESS' } }) },
  });
}

export const capture = (env, orderId) => pp(env, 'POST', `/v2/checkout/orders/${orderId}/capture`, {}, `cap-${orderId}`);

// £1 identity check: authorise only, never capture.
export function createVerifyOrder(env, { value, currency, ref }) {
  return pp(env, 'POST', '/v2/checkout/orders', {
    intent: 'AUTHORIZE',
    purchase_units: [{ reference_id: ref, description: 'Card check (not charged)', amount: { currency_code: currency, value } }],
    payment_source: { card: card() },
  });
}

export const authorize = (env, orderId) => pp(env, 'POST', `/v2/checkout/orders/${orderId}/authorize`, {}, `auth-${orderId}`);
export const voidAuthorization = (env, authId) => pp(env, 'POST', `/v2/payments/authorizations/${authId}/void`, undefined, `void-${authId}`);

// Merchant-initiated yearly renewal against the vaulted card.
export function chargeVaulted(env, { vaultId, price, currency, ref, requestId, network }) {
  const stored = {
    payment_initiator: 'MERCHANT', payment_type: 'RECURRING', usage: 'SUBSEQUENT',
  };
  if (network?.id) stored.previous_network_transaction_reference = { id: network.id, network: network.network };
  return pp(env, 'POST', '/v2/checkout/orders', {
    intent: 'CAPTURE',
    purchase_units: [{ reference_id: ref, custom_id: ref, description: 'Annual renewal', amount: { currency_code: currency, value: price } }],
    payment_source: { card: { vault_id: vaultId, stored_credential: stored } },
  }, requestId);
}

// Pull the bits we keep out of an order response.
export function readCard(order) {
  const c = order?.payment_source?.card || {};
  const vault = c.attributes?.vault || {};
  const cap = order?.purchase_units?.[0]?.payments?.captures?.[0];
  const auth = order?.purchase_units?.[0]?.payments?.authorizations?.[0];
  return {
    name: c.name || '',
    brand: c.brand || null,
    last4: c.last_digits || null,
    vaultId: vault.id || null,
    customerId: vault.customer?.id || null,
    captureId: cap?.id || null,
    captureStatus: cap?.status || null,
    authId: auth?.id || null,
    network: cap?.network_transaction_reference || null,
  };
}
