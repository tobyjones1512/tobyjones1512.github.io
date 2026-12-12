// Transactional email through Resend. Always best effort: a failed email never fails a payment.
import { PRODUCTS, planOf } from './products.js';

const FROM = 'Caffeine Media <noreply@thecaffeinemediacompany.com>';
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const date = (ms) => new Date(ms).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/London' });
const site = (env) => String(env.SITE_ORIGINS || 'https://thecaffeinemediacompany.com').split(',')[0].trim();

async function send(env, to, subject, lines, key, product = 'igroup') {
  if (!env.RESEND_API_KEY) { console.log('RESEND_API_KEY not set, skipping email:', subject); return false; }
  const html = `<div style="font-family:-apple-system,Helvetica,Arial,sans-serif;font-size:16px;line-height:1.5;color:#16110E;max-width:540px">${lines.map((l) => `<p>${l.html}</p>`).join('')}<p style="color:#55504B;font-size:13px">Caffeine Media, Toby Jones T/A The Caffeine Media Company. Please do not reply to this address. For help use ${site(env)}/${product}/support.html</p></div>`;
  const text = lines.map((l) => l.text).join('\n\n');
  try {
    const res = await fetch(`${env.RESEND_BASE || 'https://api.resend.com'}/emails`, {
      method: 'POST',
      headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json', 'idempotency-key': key },
      body: JSON.stringify({ from: FROM, to: [to], subject, html, text }),
    });
    if (!res.ok) console.error('resend failed', res.status, await res.text());
    return res.ok;
  } catch (e) { console.error('resend error', e.message); return false; }
}

const per = (l) => { const pl = planOf(l.product, l.plan); return { price: pl.price.replace(/\.00$/, ''), unit: pl.interval }; };
const p = (text, html) => ({ text, html: html ?? esc(text) });

export function sendReceipt(env, l, kind, opts = {}) {
  const prod = PRODUCTS[l.product], { price, unit } = per(l);
  const lines = opts.trial
    ? [p(`Thank you for trying ${prod.name}.`),
       p(`Your trial has started. You have not been charged yet. PayPal will charge £${price} on ${date(l.current_period_end)} unless you cancel before then. Cancelling during the trial ends your access straight away and you are never charged.`)]
    : [p(`Thank you for ${kind === 'renewal' ? 'renewing' : 'buying'} ${prod.name}.`),
       p(`Paid: £${price} through PayPal. Active until ${date(l.current_period_end)}.`)];
  if (kind !== 'renewal') {
    lines.push(p(`Your download code: ${l.download_code}`, `Your download code: <strong style="font-family:monospace;font-size:18px">${esc(l.download_code)}</strong>`));
    lines.push(p(`Keep it safe. You need it (or this email address) to re-download the app: ${site(env)}/store/redownload/`));
  }
  lines.push(p(`It renews every ${unit} at £${price} until you cancel. Manage or cancel: ${site(env)}/store/manage/`));
  return send(env, l.email, opts.trial ? `Your ${prod.name} trial has started` : `${prod.name} receipt`, lines, `receipt-${l.id}-${l.current_period_end}`, l.product);
}

export function sendReminder(env, l) {
  const prod = PRODUCTS[l.product], { price } = per(l);
  return send(env, l.email, `Your ${prod.name} subscription renews on ${date(l.current_period_end)}`, [
    p(`Your ${prod.name} subscription renews on ${date(l.current_period_end)}.`),
    p(`PayPal will charge £${price} to your payment method. You do not need to do anything.`),
    p(`To cancel before then, visit ${site(env)}/store/manage/ (you will be asked to confirm with a £1 hold that is never charged).`),
  ], `reminder-${l.id}-${l.current_period_end}`, l.product);
}

export function sendFailed(env, l, expired) {
  const prod = PRODUCTS[l.product], { price } = per(l);
  const lines = expired
    ? [p(`We could not take the £${price} renewal for ${prod.name}, so your subscription has ended.`),
       p(`To carry on, buy again at ${site(env)}/store/checkout/?product=${l.product}`)]
    : [p(`We could not take the £${price} renewal for ${prod.name} through PayPal.`),
       p('The app keeps working for 7 days while we try again. Please check your payment method in your PayPal account, or contact support.')];
  return send(env, l.email, expired ? `Your ${prod.name} subscription has ended` : `Payment problem with your ${prod.name} renewal`, lines,
    `failed-${l.id}-${l.current_period_end}-${expired ? 'end' : 'first'}`, l.product);
}

export function sendCancelled(env, l, resumed, trial = false) {
  const prod = PRODUCTS[l.product];
  if (trial) {
    return send(env, l.email, `${prod.name} trial cancelled`, [
      p(`Your ${prod.name} trial has been cancelled. Access has ended and you have not been charged.`),
      p(`You can start again any time: ${site(env)}/store/checkout/?product=${l.product}`),
    ], `cancel-${l.id}-trial`, l.product);
  }
  return send(env, l.email, resumed ? `${prod.name} will keep renewing` : `${prod.name} renewal cancelled`, [
    resumed ? p(`Your ${prod.name} subscription will renew on ${date(l.current_period_end)}.`)
      : p(`Your ${prod.name} subscription will not renew. It keeps working until ${date(l.current_period_end)}, and you will not be charged again.`),
  ], `cancel-${l.id}-${resumed ? 'resume' : 'cancel'}-${Date.now()}`, l.product);
}
