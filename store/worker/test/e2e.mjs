// End to end test: runs the real Worker locally (wrangler dev) against a mock PayPal and Resend.
import { spawn, execSync } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startMock } from './mock-paypal.mjs';

const STATE = '/tmp/store-e2e-state', W = 8799, P = 9911, API = `http://127.0.0.1:${W}/api`;
fs.rmSync(STATE, { recursive: true, force: true });
const sh = (c) => execSync(c, { stdio: 'pipe', encoding: 'utf8' });
sh(`npx wrangler d1 execute caffeine-store --local --persist-to ${STATE} --file=schema.sql`);
fs.writeFileSync('/tmp/igroup.dmg', 'DMGDATA');
fs.writeFileSync('/tmp/pigeon.dmg', 'PIGEONDATA');
sh(`npx wrangler r2 object put caffeine-downloads/igroup/iGroup.dmg --file /tmp/igroup.dmg --local --persist-to ${STATE}`);
sh(`npx wrangler r2 object put caffeine-downloads/pigeon/Pigeon.dmg --file /tmp/pigeon.dmg --local --persist-to ${STATE}`);
const sql = (q) => JSON.parse(sh(`npx wrangler d1 execute caffeine-store --local --persist-to ${STATE} --json --command "${q}"`))[0].results;

const mock = startMock(P); await mock.listen();
const dev = spawn('npx', ['wrangler', 'dev', '--local', '--port', String(W), '--persist-to', STATE, '--test-scheduled',
  '--var', `PAYPAL_BASE:http://127.0.0.1:${P}`, '--var', 'PAYPAL_CLIENT_SECRET:secret', '--var', 'PAYPAL_PLAN_IGROUP:P-TEST', '--var', 'PAYPAL_PLAN_PIGEON_WEEKLY:P-PGW', '--var', 'PAYPAL_PLAN_PIGEON_ANNUAL:P-PGA',
  '--var', `RESEND_BASE:http://127.0.0.1:${P}`, '--var', 'RESEND_API_KEY:re_test'], { stdio: 'pipe', detached: true });
await new Promise((res, rej) => { dev.stdout.on('data', (d) => /Ready on/.test(d) && res()); setTimeout(() => rej(new Error('wrangler did not start')), 60000); });

const call = async (m, p, b) => { const r = await fetch(API + p, { method: m, headers: { 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }); return { status: r.status, body: r.headers.get('content-type')?.includes('json') ? await r.json() : await r.text() }; };
const post = (path, data) => fetch(`http://127.0.0.1:${P}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
const cron = async () => { await fetch(`http://127.0.0.1:${W}/__scheduled?cron=0+6+*+*+*`); await new Promise((r) => setTimeout(r, 1500)); };
const DAY = 86400000;
const iso = (ms) => new Date(ms).toISOString();
const paidUp = () => ({ next_billing_time: iso(Date.now() + 365 * DAY), cycle_executions: [{ tenure_type: 'TRIAL', cycles_completed: 1 }, { tenure_type: 'REGULAR', cycles_completed: 1 }] });
const subState = (over = {}) => ({ status: 'ACTIVE', plan_id: 'P-TEST', subscriber: { name: { given_name: 'Jane', surname: 'Doe' }, email_address: 'jane@example.com' }, billing_info: paidUp(), ...over });
const session = 'abcdefghijklmnopqrstuvwxyz012345';
let ok = false;
try {
  const cfg = (await call('GET', '/config')).body;
  assert.equal(cfg.products.igroup.price, '10.00'); assert.equal(cfg.products.igroup.planId, 'P-TEST'); assert.deepEqual(cfg.products.igroup.trial, { count: 7, unit: 'DAY', price: '0' });
  assert.equal(cfg.products.igroup.interval, 'year'); assert.equal(cfg.products.igroup.plans.yearly.planId, 'P-TEST'); // iGroup looks the same as before
  const pc = cfg.products.pigeon;
  assert.equal(pc.name, 'Pigeon'); assert.equal(pc.defaultPlan, 'annual');
  assert.deepEqual([pc.plans.weekly.price, pc.plans.weekly.interval, pc.plans.weekly.planId], ['5.00', 'week', 'P-PGW']);
  assert.deepEqual(pc.plans.weekly.trial, { count: 3, unit: 'DAY', price: '0' });
  assert.deepEqual([pc.plans.annual.price, pc.plans.annual.interval, pc.plans.annual.planId, pc.plans.annual.trial], ['25.00', 'year', 'P-PGA', null]);
  assert.equal(pc.freeDownload, true); assert.equal(cfg.products.igroup.freeDownload, false);
  assert.equal(pc.price, '25.00'); assert.equal(pc.planId, 'P-PGA'); // top level mirrors the default plan

  // purchase: buyer approves the subscription in PayPal, the page then tells the Worker
  const buy = { product: 'igroup', email: 'Jane@Example.com', terms: true, subscriptionId: 'I-SUB1' };
  assert.equal((await call('POST', '/purchase/check', { ...buy, email: 'bad' })).status, 400);
  assert.equal((await call('POST', '/purchase/check', { ...buy, terms: false })).status, 400);
  assert.equal((await call('POST', '/purchase/check', buy)).status, 200);
  assert.equal((await call('POST', '/purchase/capture', buy)).status, 502); // unknown subscription
  await post('/_sub/I-SUB1', subState({ plan_id: 'P-OTHER' }));
  assert.equal((await call('POST', '/purchase/capture', buy)).status, 400); // wrong plan
  await post('/_sub/I-SUB1', subState({ status: 'APPROVAL_PENDING' }));
  assert.equal((await call('POST', '/purchase/capture', buy)).status, 402); // not paid
  await post('/_sub/I-SUB1', subState());
  const bought = (await call('POST', '/purchase/capture', buy)).body;
  const code = bought.licence.downloadCode;
  assert.match(code, /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.equal(bought.licence.active, true);
  assert.ok(bought.licence.activeUntil > Date.now() + 360 * DAY);
  assert.equal((await call('POST', '/purchase/capture', buy)).body.licence.downloadCode, code); // idempotent
  const rcpt = mock.emails.find((e) => /receipt/.test(e.subject));
  assert.deepEqual(rcpt.to, ['jane@example.com']); assert.match(rcpt.from, /noreply@thecaffeinemediacompany\.com/); assert.ok(rcpt.text.includes(code));
  assert.equal(await (await fetch(`${API}/download?t=${bought.downloadToken}`)).text(), 'DMGDATA');
  assert.equal((await fetch(`${API}/download?t=${bought.downloadToken}`)).status, 410); // single use
  assert.equal((await call('POST', '/purchase/check', buy)).status, 409); // already subscribed

  // re-download with the £1 check
  const verify = async (identifier, purpose, payerName, extra = {}) => {
    const s = await call('POST', '/verify/start', { identifier, purpose, product: 'igroup', ...extra });
    if (s.status !== 200) return s;
    const o = mock.orders.get(s.body.id);
    assert.equal(o.intent, 'AUTHORIZE'); assert.equal(o.amount.value, '1.00'); assert.equal(o.amount.currency_code, 'GBP');
    await post(`/_attach/${s.body.id}`, { name: payerName });
    return call('POST', '/verify/complete', { orderId: s.body.id });
  };
  assert.equal((await call('POST', '/verify/start', { identifier: 'NOPE-NOPE-NOPE', purpose: 'download' })).status, 404);
  assert.equal((await verify(code, 'download', 'Someone Else')).status, 403);
  assert.equal(mock.voids, 1, 'the £1 authorisation must be voided, even on a mismatch');
  const right = await verify('jane@example.com', 'download', 'JANE DOE');
  assert.equal(right.status, 200); assert.equal(mock.voids, 2);
  assert.equal(await (await fetch(`${API}/download?t=${right.body.downloadToken}`)).text(), 'DMGDATA');

  // app activation: 6 digit code, then status
  const act = await verify(code, 'activate', 'Mrs J Doe', { session });
  assert.equal(act.status, 200); assert.match(act.body.code, /^\d{6}$/);
  const bad = act.body.code === '000000' ? '111111' : '000000';
  assert.equal((await call('POST', '/activate/redeem', { session, code: bad })).body.valid, false);
  const red = (await call('POST', '/activate/redeem', { session, code: act.body.code, device: 'Toby MacBook' })).body;
  assert.equal(red.valid, true);
  assert.equal((await call('POST', '/activate/redeem', { session, code: act.body.code })).body.valid, false); // single use
  assert.equal((await call('GET', `/status?token=${red.token}`)).body.active, true);
  assert.equal((await call('POST', '/status', { token: 'wrong' })).body.active, false);

  const s2 = session.replace('a', 'b');
  const act2 = await verify(code, 'activate', 'Jane Doe', { session: s2 });
  for (let i = 0; i < 5; i++) await call('POST', '/activate/redeem', { session: s2, code: act2.body.code === '999999' ? '123456' : '999999' });
  assert.equal((await call('POST', '/activate/redeem', { session: s2, code: act2.body.code })).body.valid, false); // too many tries

  // manage: cancel then resume (pauses and resumes the PayPal subscription)
  const man = (await verify(code, 'manage', 'Jane Doe')).body.manageToken;
  assert.equal((await call('GET', `/manage/info?g=${man}`)).body.licence.renews, true);
  assert.equal((await call('POST', '/manage/cancel', { g: man })).body.licence.cancelAtPeriodEnd, true);
  assert.equal(mock.subs.get('I-SUB1').status, 'SUSPENDED');
  assert.ok(mock.emails.some((e) => /cancelled/.test(e.subject)));
  assert.equal((await call('POST', '/manage/resume', { g: man })).body.licence.cancelAtPeriodEnd, false);
  assert.equal(mock.subs.get('I-SUB1').status, 'ACTIVE');

  // lockout after 5 failures (1 so far)
  for (let i = 0; i < 4; i++) await verify(code, 'download', 'Wrong Person');
  assert.equal((await verify(code, 'download', 'Jane Doe')).status, 429);

  // daily sync: a renewal payment extends the licence and sends a receipt
  const past = Date.now() - 3600000;
  sql(`UPDATE licences SET current_period_end = ${past}`);
  await post('/_sub/I-SUB1', subState());              // PayPal charged today
  await cron();
  let l = sql('SELECT status, current_period_end e FROM licences')[0];
  assert.equal(l.status, 'active'); assert.ok(l.e > Date.now() + 360 * DAY);
  assert.equal(mock.emails.filter((e) => /receipt/.test(e.subject)).length, 2); // initial + renewal

  // reminder 14 days ahead, only once
  sql(`UPDATE licences SET current_period_end = ${Date.now() + 5 * DAY}, reminder_sent_for = NULL`);
  await post('/_sub/I-SUB1', subState({ billing_info: { ...paidUp(), next_billing_time: iso(Date.now() + 5 * DAY) } }));
  await cron(); await cron();
  assert.equal(mock.emails.filter((e) => /renews on/.test(e.subject)).length, 1);

  // buyer cancels inside PayPal: sync notices and stops renewing
  await post('/_sub/I-SUB1', subState({ status: 'CANCELLED' }));
  await cron();
  assert.equal(sql('SELECT cancel_at_period_end c FROM licences')[0].c, 1);

  // payment fails: past_due keeps working for the grace period, then expires
  const lapsed = subState({ billing_info: { ...paidUp(), failed_payments_count: 1, next_billing_time: iso(Date.now() + DAY) } });
  await post('/_sub/I-SUB1', lapsed);
  sql(`UPDATE licences SET current_period_end = ${past}, cancel_at_period_end = 0`);
  await cron();
  assert.equal(sql('SELECT status FROM licences')[0].status, 'past_due');
  assert.ok(mock.emails.some((e) => /Payment problem/.test(e.subject)));
  assert.equal((await call('GET', `/status?token=${red.token}`)).body.active, true);
  await post('/_sub/I-SUB1', lapsed);
  sql(`UPDATE licences SET current_period_end = ${Date.now() - 9 * DAY}`);
  await cron();
  assert.equal(sql('SELECT status FROM licences')[0].status, 'expired');
  assert.ok(mock.emails.some((e) => /has ended/.test(e.subject)));
  assert.equal((await call('GET', `/status?token=${red.token}`)).body.active, false);

  // trial: access runs to the end of the trial, and cancelling during it cancels the PayPal subscription and ends access
  await post('/_sub/I-SUB2', subState({ billing_info: { next_billing_time: iso(Date.now() + 7 * DAY), cycle_executions: [{ tenure_type: 'TRIAL', cycles_completed: 0 }, { tenure_type: 'REGULAR', cycles_completed: 0 }] } }));
  const tbuy = { product: 'igroup', email: 'trial@example.com', terms: true, subscriptionId: 'I-SUB2' };
  const tb = (await call('POST', '/purchase/capture', tbuy)).body;
  assert.ok(tb.licence.activeUntil < Date.now() + 8 * DAY && tb.licence.activeUntil > Date.now() + 6 * DAY);
  assert.ok(mock.emails.some((e) => /trial has started/.test(e.subject) && e.to[0] === 'trial@example.com'));
  const tman = (await verify(tb.licence.downloadCode, 'manage', 'Jane Doe')).body.manageToken;
  const tinfo = (await call('GET', `/manage/info?g=${tman}`)).body.licence;
  assert.equal(tinfo.trial, true); assert.equal(tinfo.active, true);
  const tcancel = (await call('POST', '/manage/cancel', { g: tman })).body;
  assert.equal(mock.subs.get('I-SUB2').status, 'CANCELLED'); // cancelled outright, not paused
  assert.equal(tcancel.licence.active, false); assert.match(tcancel.message, /not been charged/);
  assert.equal(sql("SELECT status FROM licences WHERE email='trial@example.com'")[0].status, 'expired');
  assert.ok(mock.emails.some((e) => /trial cancelled/.test(e.subject)));
  const tact = await verify(tb.licence.downloadCode, 'activate', 'Jane Doe', { session: session.replace('a', 'c') });
  assert.equal(tact.status, 402); // an ended trial cannot activate

  // ---- Pigeon: a second product with a weekly (3 day trial) and an annual plan ----
  const trialing = (days) => ({ next_billing_time: iso(Date.now() + days * DAY), cycle_executions: [{ tenure_type: 'TRIAL', cycles_completed: 0 }, { tenure_type: 'REGULAR', cycles_completed: 0 }] });
  await post('/_sub/I-PGW1', subState({ plan_id: 'P-PGW', billing_info: trialing(3) }));
  await post('/_sub/I-PGA1', subState({ plan_id: 'P-PGA', billing_info: { next_billing_time: iso(Date.now() + 365 * DAY), cycle_executions: [{ tenure_type: 'REGULAR', cycles_completed: 1 }] } }));
  await post('/_sub/I-IG2', subState());                                  // an iGroup subscription (P-TEST)
  const pw = { product: 'pigeon', plan: 'weekly', email: 'pw@example.com', terms: true, subscriptionId: 'I-PGW1' };
  assert.equal((await call('POST', '/purchase/capture', { ...pw, plan: 'monthly' })).status, 400);               // unknown plan
  assert.equal((await call('POST', '/purchase/capture', { ...pw, plan: 'annual' })).status, 400);               // weekly sub on the annual plan
  assert.equal((await call('POST', '/purchase/capture', { ...pw, subscriptionId: 'I-IG2' })).status, 400);      // an iGroup subscription cannot buy Pigeon
  assert.equal((await call('POST', '/purchase/capture', { ...tbuy, subscriptionId: 'I-PGW1', email: 'x@example.com' })).status, 400); // and a Pigeon one cannot buy iGroup
  const pwb = (await call('POST', '/purchase/capture', pw)).body;
  assert.equal(pwb.licence.product, 'pigeon'); assert.equal(pwb.licence.plan, 'weekly'); assert.equal(pwb.licence.productName, 'Pigeon');
  assert.ok(pwb.licence.activeUntil < Date.now() + 4 * DAY && pwb.licence.activeUntil > Date.now() + 2 * DAY); // access runs to the end of the 3 day trial
  const pwMail = mock.emails.find((e) => /Pigeon trial has started/.test(e.subject) && e.to[0] === 'pw@example.com');
  assert.ok(pwMail); assert.match(pwMail.text, /£5 on/); assert.match(pwMail.text, /every week at £5/); assert.match(pwMail.html, /\/pigeon\/support\.html/);
  assert.equal(await (await fetch(`${API}/download?t=${pwb.downloadToken}`)).text(), 'PIGEONDATA');  // Pigeon downloads its own file

  // Pigeon is free to download (to receive); iGroup is not
  assert.equal(await (await fetch(`${API}/download/free?product=pigeon`)).text(), 'PIGEONDATA');
  assert.equal((await fetch(`${API}/download/free?product=igroup`)).status, 404);
  assert.equal((await fetch(`${API}/download/free?product=nope`)).status, 404);

  const pa = { product: 'pigeon', plan: 'annual', email: 'pa@example.com', terms: true, subscriptionId: 'I-PGA1' };
  const pab = (await call('POST', '/purchase/capture', pa)).body;
  assert.equal(pab.licence.plan, 'annual'); assert.ok(pab.licence.activeUntil > Date.now() + 360 * DAY);
  assert.ok(mock.emails.some((e) => /Pigeon receipt/.test(e.subject) && /every year at £25/.test(e.text)));
  assert.equal((await call('POST', '/purchase/check', pa)).status, 409);  // already subscribed to Pigeon

  const igb = (await call('POST', '/purchase/capture', { product: 'igroup', email: 'ig2@example.com', terms: true, subscriptionId: 'I-IG2' })).body;
  assert.equal(igb.licence.plan, 'yearly');

  // a licence only activates its own app
  const pact = await verify(pab.licence.downloadCode, 'activate', 'Jane Doe', { session: session.replace('a', 'd'), product: 'pigeon' });
  assert.equal(pact.status, 200);
  const pred = (await call('POST', '/activate/redeem', { session: session.replace('a', 'd'), code: pact.body.code })).body;
  assert.equal(pred.valid, true);
  assert.equal((await call('GET', `/status?token=${pred.token}`)).body.active, true);
  assert.equal((await verify(pab.licence.downloadCode, 'activate', 'Jane Doe', { session: session.replace('a', 'e'), product: 'igroup' })).status, 404); // Pigeon code, iGroup app
  assert.equal((await verify(igb.licence.downloadCode, 'activate', 'Jane Doe', { session: session.replace('a', 'f'), product: 'pigeon' })).status, 404); // iGroup code, Pigeon app
  assert.equal((await verify('pa@example.com', 'activate', 'Jane Doe', { session: session.replace('a', 'g'), product: 'igroup' })).status, 404);        // Pigeon email, iGroup app
  assert.equal((await verify('ig2@example.com', 'activate', 'Jane Doe', { session: session.replace('a', 'h'), product: 'pigeon' })).status, 404);        // iGroup email, Pigeon app

  // weekly renewal: PayPal charges at the end of the trial, the licence moves on a week, and there is no reminder email
  await post('/_sub/I-PGW1', subState({ plan_id: 'P-PGW', billing_info: { next_billing_time: iso(Date.now() + 7 * DAY), cycle_executions: [{ tenure_type: 'TRIAL', cycles_completed: 1 }, { tenure_type: 'REGULAR', cycles_completed: 1 }] } }));
  sql(`UPDATE licences SET current_period_end = ${Date.now() + 2 * DAY}, reminder_sent_for = NULL WHERE email='pw@example.com'`);
  await cron();
  const pwl = sql("SELECT status, current_period_end e FROM licences WHERE email='pw@example.com'")[0];
  assert.equal(pwl.status, 'active'); assert.ok(pwl.e > Date.now() + 6 * DAY && pwl.e < Date.now() + 8 * DAY);
  assert.ok(!mock.emails.some((e) => /Pigeon subscription renews/.test(e.subject)));
  // an annual Pigeon licence still gets the 14 day reminder
  sql(`UPDATE licences SET current_period_end = ${Date.now() + 5 * DAY}, reminder_sent_for = NULL WHERE email='pa@example.com'`);
  await post('/_sub/I-PGA1', subState({ plan_id: 'P-PGA', billing_info: { next_billing_time: iso(Date.now() + 5 * DAY), cycle_executions: [{ tenure_type: 'REGULAR', cycles_completed: 1 }] } }));
  await cron();
  assert.ok(mock.emails.some((e) => /Pigeon subscription renews/.test(e.subject) && e.to[0] === 'pa@example.com'));
  // the manage page shows the right price for each plan
  const pm = (await verify(pwb.licence.downloadCode, 'manage', 'Jane Doe', { product: 'pigeon' })).body.manageToken;
  const pmi = (await call('GET', `/manage/info?g=${pm}`)).body.licence;
  assert.deepEqual([pmi.productName, pmi.price, pmi.interval], ['Pigeon', '5.00', 'week']);

  ok = true; console.log('E2E PASSED');
} catch (e) { console.error(e); } finally { try { process.kill(-dev.pid); } catch {} mock.close(); process.exit(ok ? 0 : 1); }
