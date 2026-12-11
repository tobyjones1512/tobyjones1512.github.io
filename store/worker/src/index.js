import { PRODUCTS, GRACE_DAYS, MAX_DEVICES, VERIFY_AMOUNT } from './products.js';
import * as paypal from './paypal.js';
import * as mail from './email.js';
import {
  HttpError, json, sha256Hex, randomToken, newDownloadCode, normaliseDownloadCode,
  sixDigitCode, addYear, namesMatch, EMAIL_RE,
} from './util.js';

const DAY = 86400000;
const MIN = 60000;

export default {
  async fetch(req, env) {
    const cors = corsHeaders(req, env);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    try {
      const res = await route(req, env);
      const out = new Response(res.body, res);
      for (const [k, v] of Object.entries(cors)) out.headers.set(k, v);
      return out;
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message, ...e.extra }, e.status, cors);
      console.error(e);
      return json({ error: 'Something went wrong. Please try again.' }, 500, cors);
    }
  },
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(runRenewals(env));
  },
};

function corsHeaders(req, env) {
  const origin = req.headers.get('origin');
  const allowed = String(env.SITE_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  const h = { vary: 'Origin' };
  if (origin && allowed.includes(origin)) {
    h['access-control-allow-origin'] = origin;
    h['access-control-allow-methods'] = 'GET,POST,OPTIONS';
    h['access-control-allow-headers'] = 'content-type,authorization';
    h['access-control-max-age'] = '86400';
  }
  return h;
}

async function body(req) {
  try { return await req.json(); } catch { throw new HttpError(400, 'Invalid request'); }
}

async function route(req, env) {
  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/api/, '').replace(/\/+$/, '') || '/';
  const m = req.method;
  if (m === 'GET' && path === '/health') return json({ ok: true });
  if (m === 'GET' && path === '/config') return config(env);
  if (m === 'POST' && path === '/purchase/create') return purchaseCreate(req, env);
  if (m === 'POST' && path === '/purchase/capture') return purchaseCapture(req, env);
  if (m === 'POST' && path === '/verify/start') return verifyStart(req, env);
  if (m === 'POST' && path === '/verify/complete') return verifyComplete(req, env);
  if (m === 'GET' && path === '/download') return download(url, env);
  if (m === 'POST' && path === '/activate/redeem') return redeem(req, env);
  if ((m === 'GET' || m === 'POST') && path === '/status') return status(req, url, env);
  if (m === 'GET' && path === '/manage/info') return manageInfo(url, env);
  if (m === 'POST' && path === '/manage/cancel') return manageSet(req, env, 1);
  if (m === 'POST' && path === '/manage/resume') return manageSet(req, env, 0);
  throw new HttpError(404, 'Not found');
}

// ---------- helpers ----------

const ip = (req) => req.headers.get('cf-connecting-ip') || 'unknown';

export function isActive(l, now = Date.now()) {
  if (!l || l.status === 'revoked' || l.status === 'expired') return false;
  const end = l.current_period_end + (l.status === 'past_due' ? GRACE_DAYS * DAY : 0);
  return now < end;
}

const first = (db, sql, ...args) => db.prepare(sql).bind(...args).first();

async function findLicence(env, identifier, product) {
  const id = String(identifier || '').trim();
  const code = normaliseDownloadCode(id);
  if (code) return first(env.DB, 'SELECT * FROM licences WHERE download_code = ?', code);
  if (EMAIL_RE.test(id)) {
    const sql = `SELECT * FROM licences WHERE email = ? ${product ? 'AND product = ?' : ''} AND status != 'revoked' ORDER BY current_period_end DESC LIMIT 1`;
    return product ? first(env.DB, sql, id.toLowerCase(), product) : first(env.DB, sql, id.toLowerCase());
  }
  return null;
}

async function grant(env, licenceId, kind, ttlMs) {
  const token = randomToken();
  await env.DB.prepare('INSERT INTO grants (token_hash, licence_id, kind, expires_at) VALUES (?,?,?,?)')
    .bind(await sha256Hex(token), licenceId, kind, Date.now() + ttlMs).run();
  return token;
}

function publicLicence(l) {
  return {
    product: l.product,
    productName: PRODUCTS[l.product]?.name || l.product,
    email: l.email,
    downloadCode: l.download_code,
    active: isActive(l),
    status: l.status,
    activeUntil: l.current_period_end,
    renews: !l.cancel_at_period_end && isActive(l),
    cardLast4: l.card_last4,
  };
}

// ---------- routes ----------

function config(env) {
  return json({
    env: env.PAYPAL_ENV === 'live' ? 'live' : 'sandbox',
    paypalClientId: env.PAYPAL_CLIENT_ID,
    verifyAmount: VERIFY_AMOUNT,
    products: Object.fromEntries(Object.entries(PRODUCTS).map(([k, p]) => [k, {
      name: p.name, price: p.price, currency: p.currency, interval: p.interval,
    }])),
  });
}

async function purchaseCreate(req, env) {
  const b = await body(req);
  const product = PRODUCTS[b.product];
  const email = String(b.email || '').trim().toLowerCase();
  if (!product) throw new HttpError(400, 'Unknown product');
  if (!EMAIL_RE.test(email)) throw new HttpError(400, 'Please enter a valid email address');
  if (b.terms !== true) throw new HttpError(400, 'Please accept the terms to continue');

  const existing = await first(env.DB, "SELECT * FROM licences WHERE email = ? AND product = ? AND status IN ('active','past_due')", email, b.product);
  if (existing && isActive(existing)) {
    throw new HttpError(409, `This email already has an active ${product.name} subscription. Use "Re-download" instead.`);
  }

  const order = await paypal.createPurchaseOrder(env, { product: product.name, price: product.price, currency: product.currency, ref: b.product });
  await env.DB.prepare('INSERT INTO pending_orders (order_id, kind, product, email, created_at) VALUES (?,?,?,?,?)')
    .bind(order.id, 'purchase', b.product, email, Date.now()).run();
  return json({ id: order.id });
}

async function purchaseCapture(req, env) {
  const { orderId } = await body(req);
  const pending = await first(env.DB, "SELECT * FROM pending_orders WHERE order_id = ? AND kind = 'purchase'", String(orderId || ''));
  if (!pending || Date.now() - pending.created_at > 2 * 60 * MIN) throw new HttpError(404, 'This order has expired. Please start again.');
  const product = PRODUCTS[pending.product];

  const claimed = await env.DB.prepare('UPDATE pending_orders SET used = 1 WHERE order_id = ? AND used = 0').bind(orderId).run();
  if (!claimed.meta.changes) {
    const l = await first(env.DB, 'SELECT * FROM licences WHERE initial_order_id = ?', orderId);
    if (!l) throw new HttpError(409, 'This order is already being processed. Please wait a moment.');
    return json(await purchaseResult(env, l));
  }

  let order;
  try {
    order = await paypal.capture(env, orderId);
  } catch (e) {
    await env.DB.prepare('UPDATE pending_orders SET used = 0 WHERE order_id = ?').bind(orderId).run();
    throw e;
  }
  const c = paypal.readCard(order);
  if (order.status !== 'COMPLETED' || c.captureStatus !== 'COMPLETED') {
    await env.DB.prepare('UPDATE pending_orders SET used = 0 WHERE order_id = ?').bind(orderId).run();
    throw new HttpError(402, 'The payment was not completed. You have not been charged.');
  }
  if (!c.name) console.error('Capture response had no cardholder name', orderId);
  if (!c.vaultId) console.error('Capture response had no vault id: renewals will fail', orderId);

  const now = Date.now();
  const id = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO licences (id, product, email, download_code, cardholder_name, card_brand, card_last4, vault_id,
        paypal_customer_id, network_txn_id, network, status, current_period_end, initial_order_id, created_at, updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,'active',?,?,?,?)`)
      .bind(id, pending.product, pending.email, newDownloadCode(), c.name, c.brand, c.last4, c.vaultId,
        c.customerId, c.network?.id || null, c.network?.network || null, addYear(now), orderId, now, now),
    env.DB.prepare('INSERT INTO payments (licence_id, kind, order_id, capture_id, amount, currency, status, created_at) VALUES (?,?,?,?,?,?,?,?)')
      .bind(id, 'initial', orderId, c.captureId, product.price, product.currency, 'COMPLETED', now),
  ]);
  const l = await first(env.DB, 'SELECT * FROM licences WHERE id = ?', id);
  await mail.sendReceipt(env, l, 'initial');
  return json(await purchaseResult(env, l));
}

async function purchaseResult(env, l) {
  const t = await grant(env, l.id, 'download', 10 * MIN);
  return { licence: publicLicence(l), downloadToken: t };
}

async function verifyStart(req, env) {
  const b = await body(req);
  const purpose = b.purpose;
  if (!['download', 'activate', 'manage'].includes(purpose)) throw new HttpError(400, 'Invalid request');
  if (purpose === 'activate' && !/^[A-Za-z0-9_-]{16,128}$/.test(String(b.session || ''))) throw new HttpError(400, 'This page must be opened from the app.');
  if (purpose === 'activate' && !PRODUCTS[b.product]) throw new HttpError(400, 'Unknown product');
  const now = Date.now();

  const recent = await first(env.DB, "SELECT COUNT(*) n FROM verifications WHERE ip = ? AND outcome = 'start' AND created_at > ?", ip(req), now - 60 * MIN);
  if (recent.n >= 20) throw new HttpError(429, 'Too many attempts. Please try again later.');

  const l = await findLicence(env, b.identifier, PRODUCTS[b.product] ? b.product : null);
  if (!l || l.status === 'revoked' || (purpose === 'activate' && l.product !== b.product)) {
    await env.DB.prepare("INSERT INTO verifications (licence_id, ip, outcome, created_at) VALUES (NULL,?,'start',?)").bind(ip(req), now).run();
    throw new HttpError(404, 'We could not find a purchase with those details.');
  }
  const fails = await first(env.DB, "SELECT COUNT(*) n FROM verifications WHERE licence_id = ? AND outcome = 'fail' AND created_at > ?", l.id, now - DAY);
  if (fails.n >= 5) throw new HttpError(429, 'Too many failed attempts for this purchase. Please try again tomorrow or contact support.');
  if (purpose === 'activate' && !isActive(l)) {
    throw new HttpError(402, 'This subscription has ended. Renew it on the store page to keep using the app.', { expired: true });
  }

  const order = await paypal.createVerifyOrder(env, { ...VERIFY_AMOUNT, ref: 'verify' });
  await env.DB.batch([
    env.DB.prepare('INSERT INTO pending_orders (order_id, kind, product, licence_id, purpose, session_id, created_at) VALUES (?,?,?,?,?,?,?)')
      .bind(order.id, 'verify', l.product, l.id, purpose, purpose === 'activate' ? b.session : null, now),
    env.DB.prepare("INSERT INTO verifications (licence_id, ip, outcome, created_at) VALUES (?,?,'start',?)").bind(l.id, ip(req), now),
  ]);
  return json({ id: order.id });
}

async function verifyComplete(req, env) {
  const { orderId } = await body(req);
  const p = await first(env.DB, "SELECT * FROM pending_orders WHERE order_id = ? AND kind = 'verify'", String(orderId || ''));
  if (!p || Date.now() - p.created_at > 30 * MIN) throw new HttpError(404, 'This check has expired. Please start again.');
  const claimed = await env.DB.prepare('UPDATE pending_orders SET used = 1 WHERE order_id = ? AND used = 0').bind(orderId).run();
  if (!claimed.meta.changes) throw new HttpError(409, 'This check has already been used. Please start again.');

  const l = await first(env.DB, 'SELECT * FROM licences WHERE id = ?', p.licence_id);
  const fail = async (status, msg) => {
    await env.DB.prepare("INSERT INTO verifications (licence_id, ip, outcome, created_at) VALUES (?,?,'fail',?)").bind(l.id, ip(req), Date.now()).run();
    throw new HttpError(status, msg);
  };

  let order;
  try { order = await paypal.authorize(env, orderId); } catch (e) { return fail(e.status || 502, e.message); }
  const c = paypal.readCard(order);
  if (c.authId) {
    // The £1 hold is released straight away. It is never captured.
    try { await paypal.voidAuthorization(env, c.authId); } catch (e) { console.error('void failed', c.authId, e.paypalIssue || e.message); }
  }
  if (!c.authId) return fail(402, 'Your card could not be verified. Please try another card.');
  if (!namesMatch(c.name, l.cardholder_name)) {
    return fail(403, 'The name on this card does not match the card used for the original purchase.');
  }
  await env.DB.prepare("INSERT INTO verifications (licence_id, ip, outcome, created_at) VALUES (?,?,'ok',?)").bind(l.id, ip(req), Date.now()).run();

  if (p.purpose === 'download') {
    const t = await grant(env, l.id, 'download', 10 * MIN);
    return json({ licence: publicLicence(l), downloadToken: t });
  }
  if (p.purpose === 'manage') {
    const t = await grant(env, l.id, 'manage', 30 * MIN);
    return json({ manageToken: t });
  }
  const code = sixDigitCode();
  await env.DB.prepare('INSERT OR REPLACE INTO activation_sessions (session_id, licence_id, code_hash, expires_at, attempts) VALUES (?,?,?,?,0)')
    .bind(p.session_id, l.id, await sha256Hex(`${p.session_id}:${code}`), Date.now() + 10 * MIN).run();
  return json({ code, expiresInSeconds: 600 });
}

async function download(url, env) {
  const t = url.searchParams.get('t') || '';
  const g = await first(env.DB, "SELECT * FROM grants WHERE token_hash = ? AND kind = 'download'", await sha256Hex(t));
  if (!g || g.used || g.expires_at < Date.now()) throw new HttpError(410, 'This download link has expired. Go back and request a new one.');
  const l = await first(env.DB, 'SELECT * FROM licences WHERE id = ?', g.licence_id);
  const product = PRODUCTS[l?.product];
  if (!product || l.status === 'revoked') throw new HttpError(404, 'Not found');
  const obj = env.DOWNLOADS ? await env.DOWNLOADS.get(product.file) : null;
  if (!obj) throw new HttpError(404, 'The download is not available yet. Please contact support.');
  await env.DB.prepare('UPDATE grants SET used = 1 WHERE token_hash = ?').bind(g.token_hash).run();
  return new Response(obj.body, {
    headers: {
      'content-type': 'application/octet-stream',
      'content-disposition': `attachment; filename="${product.filename}"`,
      'content-length': String(obj.size),
      'cache-control': 'no-store',
    },
  });
}

async function redeem(req, env) {
  const b = await body(req);
  const session = String(b.session || ''), code = String(b.code || '').replace(/\s/g, '');
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(session) || !/^\d{6}$/.test(code)) throw new HttpError(400, 'Invalid request');
  const s = await first(env.DB, 'SELECT * FROM activation_sessions WHERE session_id = ?', session);
  if (!s || s.expires_at < Date.now() || s.attempts >= 5) {
    if (s) await env.DB.prepare('DELETE FROM activation_sessions WHERE session_id = ?').bind(session).run();
    return json({ valid: false, error: 'This code has expired. Start again from the app.' });
  }
  if (s.code_hash !== await sha256Hex(`${session}:${code}`)) {
    await env.DB.prepare('UPDATE activation_sessions SET attempts = attempts + 1 WHERE session_id = ?').bind(session).run();
    return json({ valid: false, error: 'That code is not right.', attemptsLeft: 4 - s.attempts });
  }
  await env.DB.prepare('DELETE FROM activation_sessions WHERE session_id = ?').bind(session).run();
  const l = await first(env.DB, 'SELECT * FROM licences WHERE id = ?', s.licence_id);
  if (!isActive(l)) return json({ valid: false, error: 'This subscription is not active.' });

  const token = randomToken();
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare('INSERT INTO activations (token_hash, licence_id, device, created_at, last_seen) VALUES (?,?,?,?,?)')
      .bind(await sha256Hex(token), l.id, String(b.device || '').slice(0, 80) || null, now, now),
    env.DB.prepare(`DELETE FROM activations WHERE licence_id = ? AND token_hash NOT IN
        (SELECT token_hash FROM activations WHERE licence_id = ? ORDER BY created_at DESC LIMIT ?)`).bind(l.id, l.id, MAX_DEVICES),
  ]);
  return json({ valid: true, token, active: true, activeUntil: l.current_period_end });
}

async function status(req, url, env) {
  let token = url.searchParams.get('token') || '';
  const auth = req.headers.get('authorization');
  if (!token && auth?.startsWith('Bearer ')) token = auth.slice(7);
  if (!token && req.method === 'POST') token = String((await body(req)).token || '');
  if (!token) throw new HttpError(400, 'Missing token');
  const h = await sha256Hex(token);
  const l = await first(env.DB, 'SELECT l.* FROM activations a JOIN licences l ON l.id = a.licence_id WHERE a.token_hash = ?', h);
  if (l) await env.DB.prepare('UPDATE activations SET last_seen = ? WHERE token_hash = ?').bind(Date.now(), h).run();
  return json({ active: isActive(l), ...(l ? { activeUntil: l.current_period_end } : {}) });
}

async function manageLicence(env, token) {
  const g = await first(env.DB, "SELECT * FROM grants WHERE token_hash = ? AND kind = 'manage'", await sha256Hex(String(token || '')));
  if (!g || g.expires_at < Date.now()) throw new HttpError(401, 'Your session has expired. Please verify again.');
  return first(env.DB, 'SELECT * FROM licences WHERE id = ?', g.licence_id);
}

async function manageInfo(url, env) {
  const l = await manageLicence(env, url.searchParams.get('g'));
  return json({ licence: { ...publicLicence(l), cancelAtPeriodEnd: !!l.cancel_at_period_end } });
}

async function manageSet(req, env, value) {
  const l = await manageLicence(env, (await body(req)).g);
  if (!isActive(l)) throw new HttpError(409, 'This subscription has already ended.');
  await env.DB.prepare('UPDATE licences SET cancel_at_period_end = ?, updated_at = ? WHERE id = ?').bind(value, Date.now(), l.id).run();
  await mail.sendCancelled(env, l, !value);
  return json({ licence: { ...publicLicence({ ...l, cancel_at_period_end: value }), cancelAtPeriodEnd: !!value } });
}

// ---------- renewals (cron) ----------

export async function runRenewals(env) {
  const now = Date.now();
  await env.DB.prepare("UPDATE licences SET status = 'expired', updated_at = ? WHERE status IN ('active','past_due') AND cancel_at_period_end = 1 AND current_period_end <= ?").bind(now, now).run();
  const due = await env.DB.prepare(`SELECT * FROM licences WHERE status IN ('active','past_due') AND cancel_at_period_end = 0
      AND current_period_end <= ? AND (next_renewal_try IS NULL OR next_renewal_try <= ?) LIMIT 100`).bind(now, now).all();
  const results = [];
  for (const l of due.results) results.push(await renew(env, l, now));

  // Reminder email 14 days before a renewal, once per period.
  const soon = await env.DB.prepare(`SELECT * FROM licences WHERE status = 'active' AND cancel_at_period_end = 0
      AND current_period_end > ? AND current_period_end <= ? AND (reminder_sent_for IS NULL OR reminder_sent_for != current_period_end) LIMIT 100`)
    .bind(now, now + 14 * DAY).all();
  for (const l of soon.results) {
    if (await mail.sendReminder(env, l)) await env.DB.prepare('UPDATE licences SET reminder_sent_for = ? WHERE id = ?').bind(l.current_period_end, l.id).run();
  }
  return results;
}

async function renew(env, l, now) {
  const product = PRODUCTS[l.product];
  let ok = false, order = null, reason = null;
  try {
    if (!l.vault_id) throw new Error('no vaulted card');
    order = await paypal.chargeVaulted(env, {
      vaultId: l.vault_id, price: product.price, currency: product.currency, ref: l.product,
      requestId: `renew-${l.id}-${l.current_period_end}-${l.renewal_attempts}`,
      network: l.network_txn_id ? { id: l.network_txn_id, network: l.network } : null,
    });
    if (order.status === 'APPROVED') order = await paypal.capture(env, order.id);
    ok = order.status === 'COMPLETED';
  } catch (e) { reason = e.paypalIssue || e.message; }

  if (ok) {
    const c = paypal.readCard(order);
    let end = addYear(l.current_period_end);
    if (end <= now) end = addYear(now);
    await env.DB.batch([
      env.DB.prepare("UPDATE licences SET status='active', current_period_end=?, renewal_attempts=0, next_renewal_try=NULL, updated_at=? WHERE id=?").bind(end, now, l.id),
      env.DB.prepare('INSERT INTO payments (licence_id, kind, order_id, capture_id, amount, currency, status, created_at) VALUES (?,?,?,?,?,?,?,?)')
        .bind(l.id, 'renewal', order.id, c.captureId, product.price, product.currency, 'COMPLETED', now),
    ]);
    await mail.sendReceipt(env, { ...l, current_period_end: end }, 'renewal');
    return { id: l.id, renewed: true };
  }
  const expired = now > l.current_period_end + GRACE_DAYS * DAY;
  await env.DB.prepare('UPDATE licences SET status=?, renewal_attempts=renewal_attempts+1, next_renewal_try=?, updated_at=? WHERE id=?')
    .bind(expired ? 'expired' : 'past_due', now + DAY, now, l.id).run();
  console.error('renewal failed', l.id, reason);
  if (expired || l.renewal_attempts === 0) await mail.sendFailed(env, l, expired);
  return { id: l.id, renewed: false, reason };
}
