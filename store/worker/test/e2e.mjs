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
sh(`npx wrangler r2 object put caffeine-downloads/igroup/iGroup.dmg --file /tmp/igroup.dmg --local --persist-to ${STATE}`);
const sql = (q) => JSON.parse(sh(`npx wrangler d1 execute caffeine-store --local --persist-to ${STATE} --json --command "${q}"`))[0].results;

const mock = startMock(P); await mock.listen();
const dev = spawn('npx', ['wrangler', 'dev', '--local', '--port', String(W), '--persist-to', STATE, '--test-scheduled',
  '--var', `PAYPAL_BASE:http://127.0.0.1:${P}`, '--var', 'PAYPAL_CLIENT_SECRET:secret', '--var', 'PAYPAL_PLAN_IGROUP:P-TEST',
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

  ok = true; console.log('E2E PASSED');
} catch (e) { console.error(e); } finally { try { process.kill(-dev.pid); } catch {} mock.close(); process.exit(ok ? 0 : 1); }
