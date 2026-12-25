import { PRODUCTS, planOf, GRACE_DAYS, MAX_DEVICES, VERIFY_AMOUNT } from './products.js';
import * as paypal from './paypal.js';
import * as mail from './email.js';
import {
  addInterval, HttpError, json, sha256Hex, randomToken, newDownloadCode, normaliseDownloadCode,
  sixDigitCode, namesMatch, EMAIL_RE,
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
    ctx.waitUntil(runSync(env));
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
  if (m === 'POST' && path === '/purchase/check') return purchaseCheck(req, env);
  if (m === 'POST' && path === '/purchase/capture') return purchaseCapture(req, env);
  if (m === 'POST' && path === '/verify/start') return verifyStart(req, env);
  if (m === 'POST' && path === '/verify/complete') return verifyComplete(req, env);
  if (m === 'GET' && path === '/download') return download(url, env);
  if (m === 'GET' && path === '/download/free') return freeDownload(url, env);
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
    plan: planOf(l.product, l.plan)?.key,
    productName: PRODUCTS[l.product]?.name || l.product,
    email: l.email,
    downloadCode: l.download_code,
    active: isActive(l),
    status: l.status,
    activeUntil: l.current_period_end,
    renews: !l.cancel_at_period_end && isActive(l),
  };
}

// ---------- routes ----------

async function config(env) {
  const out = {};
  for (const [k, p] of Object.entries(PRODUCTS)) {
    const plans = {};
    for (const [pk, pl] of Object.entries(p.plans)) {
      const planId = env[pl.planEnv] || null;
      plans[pk] = { price: pl.price, interval: pl.interval, planId, trial: planId ? (await paypal.planInfo(env, planId)).trial : null };
    }
    const d = plans[p.defaultPlan];
    // price, interval, planId and trial of the default plan stay at the top level for older pages.
    out[k] = { name: p.name, currency: p.currency, freeDownload: !!p.freeDownload, defaultPlan: p.defaultPlan, plans, price: d.price, interval: d.interval, planId: d.planId, trial: d.trial };
  }
  return json({
    env: env.PAYPAL_ENV === 'live' ? 'live' : 'sandbox',
    paypalClientId: env.PAYPAL_CLIENT_ID,
    verifyAmount: VERIFY_AMOUNT,
    products: out,
  });
}

function purchaseInput(b, env) {
  const product = PRODUCTS[b.product];
  const email = String(b.email || '').trim().toLowerCase();
  if (!product) throw new HttpError(400, 'Unknown product');
  if (!EMAIL_RE.test(email)) throw new HttpError(400, 'Please enter a valid email address');
  if (b.terms !== true) throw new HttpError(400, 'Please accept the terms to continue');
  if (b.plan != null && !product.plans[b.plan]) throw new HttpError(400, 'Unknown plan');
  const plan = planOf(b.product, b.plan);
  const planId = env[plan.planEnv];
  if (!planId) throw new HttpError(503, 'This product is not on sale yet.');
  return { product, email, planId, plan };
}

// Called before the PayPal button opens, so a duplicate purchase is stopped early.
async function purchaseCheck(req, env) {
  const b = await body(req);
  const { product, email } = purchaseInput(b, env);
  if (product.retired) throw new HttpError(410, `${product.name} is no longer sold here.`);
  const existing = await first(env.DB, "SELECT * FROM licences WHERE email = ? AND product = ? AND status IN ('active','past_due')", email, b.product);
  if (existing && isActive(existing)) {
    throw new HttpError(409, `This email already has an active ${product.name} subscription. Use "Re-download" instead.`);
  }
  return json({ ok: true });
}

// Called after the buyer approves the subscription inside PayPal.
async function purchaseCapture(req, env) {
  const b = await body(req);
  const { product, email, planId, plan } = purchaseInput(b, env);
  const subId = String(b.subscriptionId || '');
  if (!/^[A-Za-z0-9_-]{5,64}$/.test(subId)) throw new HttpError(400, 'Invalid request');

  let l = await first(env.DB, 'SELECT * FROM licences WHERE subscription_id = ?', subId);
  if (l) return json(await purchaseResult(env, l)); // already recorded (page reload or retry)

  const sub = await paypal.getSubscription(env, subId);
  if (sub.plan_id !== planId) throw new HttpError(400, 'This subscription is not for this product.');
  if (!['ACTIVE', 'APPROVED'].includes(sub.status)) throw new HttpError(402, 'The subscription was not completed. You have not been charged.');
  const name = paypal.subscriberName(sub);
  if (!name) throw new HttpError(502, 'PayPal did not share your name, so we cannot set up your licence. Please contact support.');

  const now = Date.now();
  const trial = paypal.isTrial(sub);
  let end = paypal.nextBilling(sub);
  if (!end) { // PayPal has not filled in the next billing date yet: work it out from the plan
    const info = await paypal.planInfo(env, planId);
    const c = info.cycles[0];
    end = c ? addInterval(now, c.frequency?.interval_unit, c.frequency?.interval_count) : addInterval(now, plan.interval.toUpperCase(), 1);
  }
  const id = crypto.randomUUID();
  try {
    await env.DB.prepare(`INSERT INTO licences (id, product, email, download_code, cardholder_name, subscription_id, plan, status,
        current_period_end, last_synced, created_at, updated_at) VALUES (?,?,?,?,?,?,?,'active',?,?,?,?)`)
      .bind(id, b.product, email, newDownloadCode(), name, subId, plan.key, end, now, now, now).run();
  } catch (e) {
    l = await first(env.DB, 'SELECT * FROM licences WHERE subscription_id = ?', subId); // lost a race with a retry
    if (!l) throw e;
    return json(await purchaseResult(env, l));
  }
  l = await first(env.DB, 'SELECT * FROM licences WHERE id = ?', id);
  await mail.sendReceipt(env, l, 'initial', { trial });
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
  const authId = paypal.authorizationId(order);
  if (authId) {
    // The £1 hold is released straight away. It is never captured.
    try { await paypal.voidAuthorization(env, authId); } catch (e) { console.error('void failed', authId, e.paypalIssue || e.message); }
  }
  if (!authId) return fail(402, 'We could not verify your payment method. Please try another one.');
  if (!namesMatch(paypal.payerName(order), l.cardholder_name)) {
    return fail(403, 'The name on this PayPal account or card does not match the one used for the original purchase.');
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

// Apps marked freeDownload can be downloaded without a licence (for example to receive files). No token, nothing recorded.
async function freeDownload(url, env) {
  const product = PRODUCTS[url.searchParams.get('product')];
  if (!product?.freeDownload) throw new HttpError(404, 'Not found');
  const obj = env.DOWNLOADS ? await env.DOWNLOADS.get(product.file) : null;
  if (!obj) throw new HttpError(404, 'The download is not available yet. Please contact support.');
  return new Response(obj.body, {
    headers: {
      'content-type': 'application/octet-stream',
      'content-disposition': `attachment; filename="${product.filename}"`,
      'content-length': String(obj.size),
      'cache-control': 'public, max-age=300',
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

async function liveSubscription(env, l) {
  if (!l.subscription_id) return null;
  return paypal.getSubscription(env, l.subscription_id);
}

async function manageInfo(url, env) {
  const l = await manageLicence(env, url.searchParams.get('g'));
  let trial = false;
  try { trial = paypal.isTrial(await liveSubscription(env, l)); } catch (e) { console.error('trial lookup failed', e.message); }
  return json({ licence: { ...publicLicence(l), cancelAtPeriodEnd: !!l.cancel_at_period_end, trial, price: planOf(l.product, l.plan)?.price, interval: planOf(l.product, l.plan)?.interval } });
}

async function manageSet(req, env, value) {
  const l = await manageLicence(env, (await body(req)).g);
  if (!isActive(l)) throw new HttpError(409, 'This subscription has already ended.');
  const sub = await liveSubscription(env, l); // fail loudly rather than guess whether this is a trial
  const trial = paypal.isTrial(sub);

  if (value && trial) {
    // Still in the trial: cancel the PayPal subscription for good and end access now. Nothing has been charged.
    try { await paypal.cancelSubscription(env, l.subscription_id); }
    catch (e) { if (!/STATUS_INVALID|SUBSCRIPTION_STATUS/i.test(e.paypalIssue || '')) throw e; }
    const now = Date.now();
    await env.DB.prepare("UPDATE licences SET status = 'expired', cancel_at_period_end = 1, current_period_end = ?, updated_at = ? WHERE id = ?").bind(now, now, l.id).run();
    await mail.sendCancelled(env, l, false, true);
    return json({
      licence: { ...publicLicence({ ...l, status: 'expired', current_period_end: now }), cancelAtPeriodEnd: true, trial: false },
      message: 'Your trial has been cancelled. Access has ended and you have not been charged.',
    });
  }

  if (l.subscription_id) {
    // Pausing stops PayPal charging; activating starts it again. The year already paid for keeps working.
    try { await (value ? paypal.suspendSubscription : paypal.activateSubscription)(env, l.subscription_id); }
    catch (e) { if (!/STATUS_INVALID|SUBSCRIPTION_STATUS/i.test(e.paypalIssue || '')) throw e; }
  }
  await env.DB.prepare('UPDATE licences SET cancel_at_period_end = ?, updated_at = ? WHERE id = ?').bind(value, Date.now(), l.id).run();
  await mail.sendCancelled(env, l, !value);
  return json({ licence: { ...publicLicence({ ...l, cancel_at_period_end: value }), cancelAtPeriodEnd: !!value, trial: false } });
}

// ---------- daily sync with PayPal (cron) ----------
// PayPal bills and retries each renewal payment. Once a day we read each subscription,
// extend the paid-until date after a successful payment, and expire anything that has lapsed.

export async function runSync(env) {
  const now = Date.now();
  const rows = await env.DB.prepare("SELECT * FROM licences WHERE subscription_id IS NOT NULL AND status IN ('active','past_due') LIMIT 200").all();
  const results = [];
  for (const l of rows.results) results.push(await syncOne(env, l, now));

  await env.DB.prepare("UPDATE licences SET status = 'expired', updated_at = ? WHERE status IN ('active','past_due') AND cancel_at_period_end = 1 AND current_period_end <= ?").bind(now, now).run();

  // Reminder email 14 days before a renewal, once per period.
  const soon = await env.DB.prepare(`SELECT * FROM licences WHERE status = 'active' AND cancel_at_period_end = 0
      AND current_period_end > ? AND current_period_end <= ? AND (reminder_sent_for IS NULL OR reminder_sent_for != current_period_end) LIMIT 100`)
    .bind(now, now + 14 * DAY).all();
  for (const l of soon.results) {
    if (planOf(l.product, l.plan).interval !== 'year') continue; // a reminder for a weekly renewal would be noise
    if (await mail.sendReminder(env, l)) await env.DB.prepare('UPDATE licences SET reminder_sent_for = ? WHERE id = ?').bind(l.current_period_end, l.id).run();
  }
  return results;
}

async function syncOne(env, l, now) {
  let sub;
  try { sub = await paypal.getSubscription(env, l.subscription_id); }
  catch (e) { console.error('sync failed', l.id, e.paypalIssue || e.message); return { id: l.id, error: true }; }

  const paid = sub.billing_info?.last_payment?.time ? Date.parse(sub.billing_info.last_payment.time) : null;
  const next = paypal.nextBilling(sub);
  const failed = (sub.billing_info?.failed_payments_count || 0) > 0;
  const live = sub.status === 'ACTIVE';           // SUSPENDED, CANCELLED and EXPIRED all mean "will not renew"
  // Access runs to PayPal's next billing date (the end of a trial or of the paid year), unless a payment is failing.
  let end = l.current_period_end;
  if (live && !failed) end = next ?? (paid ? Math.max(end, addInterval(paid, planOf(l.product, l.plan).interval.toUpperCase(), 1)) : end);
  let status = l.status;
  if (live) status = now > end ? 'past_due' : 'active';
  if (status === 'past_due' && now > end + GRACE_DAYS * DAY) status = 'expired';

  await env.DB.prepare('UPDATE licences SET status = ?, current_period_end = ?, cancel_at_period_end = ?, last_synced = ?, updated_at = ? WHERE id = ?')
    .bind(status, end, live ? 0 : 1, now, now, l.id).run();

  const fresh = { ...l, status, current_period_end: end };
  if (end > l.current_period_end + 30 * DAY) await mail.sendReceipt(env, fresh, 'renewal');
  else if (status === 'expired') await mail.sendFailed(env, fresh, true);
  else if (status === 'past_due' && l.status === 'active') await mail.sendFailed(env, fresh, false);
  return { id: l.id, status, end };
}
