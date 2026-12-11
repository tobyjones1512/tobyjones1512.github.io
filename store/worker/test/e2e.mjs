// End to end test: runs the real Worker locally (wrangler dev) against a mock PayPal.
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
  '--var', `PAYPAL_BASE:http://127.0.0.1:${P}`, '--var', 'PAYPAL_CLIENT_SECRET:secret', '--var', `RESEND_BASE:http://127.0.0.1:${P}`, '--var', 'RESEND_API_KEY:re_test'], { stdio: 'pipe', detached: true });
await new Promise((res, rej) => { dev.stdout.on('data', (d) => /Ready on/.test(d) && res()); setTimeout(() => rej(new Error('wrangler did not start')), 60000); });

const call = async (m, p, b) => { const r = await fetch(API + p, { method: m, headers: { 'content-type': 'application/json' }, body: b ? JSON.stringify(b) : undefined }); return { status: r.status, body: r.headers.get('content-type')?.includes('json') ? await r.json() : await r.text() }; };
const attach = (id, data) => fetch(`http://127.0.0.1:${P}/_attach/${id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
const session = 'abcdefghijklmnopqrstuvwxyz012345';
let ok = false;
try {
  assert.equal((await call('GET', '/config')).body.products.igroup.price, '10.00');

  // purchase
  assert.equal((await call('POST', '/purchase/create', { product: 'igroup', email: 'bad', terms: true })).status, 400);
  assert.equal((await call('POST', '/purchase/create', { product: 'igroup', email: 'jane@example.com' })).status, 400);
  const c = (await call('POST', '/purchase/create', { product: 'igroup', email: 'Jane@Example.com', terms: true })).body;
  assert.equal(mock.orders.get(c.id).intent, 'CAPTURE');
  assert.equal(mock.orders.get(c.id).amount.value, '10.00');
  assert.equal(mock.orders.get(c.id).card.attributes.vault.store_in_vault, 'ON_SUCCESS');
  assert.equal((await call('POST', '/purchase/capture', { orderId: c.id })).status, 402); // card not entered yet
  await attach(c.id, { name: 'Jane Doe', last: '1111', brand: 'VISA' });
  const bought = (await call('POST', '/purchase/capture', { orderId: c.id })).body;
  const code = bought.licence.downloadCode;
  const rcpt = mock.emails.find((e) => /receipt/.test(e.subject));
  assert.deepEqual(rcpt.to, ['jane@example.com']); assert.match(rcpt.from, /noreply@thecaffeinemediacompany\.com/); assert.ok(rcpt.text.includes(code));
  assert.match(code, /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.equal(bought.licence.active, true);
  assert.equal((await call('POST', '/purchase/capture', { orderId: c.id })).body.licence.downloadCode, code); // idempotent
  const dl = await fetch(`${API}/download?t=${bought.downloadToken}`);
  assert.equal(await dl.text(), 'DMGDATA');
  assert.equal((await fetch(`${API}/download?t=${bought.downloadToken}`)).status, 410); // single use
  assert.equal((await call('POST', '/purchase/create', { product: 'igroup', email: 'jane@example.com', terms: true })).status, 409);

  // re-download with the £1 check
  const verify = async (identifier, purpose, cardName, extra = {}) => {
    const s = await call('POST', '/verify/start', { identifier, purpose, product: 'igroup', ...extra });
    if (s.status !== 200) return s;
    const o = mock.orders.get(s.body.id);
    assert.equal(o.intent, 'AUTHORIZE'); assert.equal(o.amount.value, '1.00'); assert.equal(o.amount.currency_code, 'GBP');
    await attach(s.body.id, { name: cardName, last: '4242', brand: 'MASTERCARD' });
    return call('POST', '/verify/complete', { orderId: s.body.id });
  };
  assert.equal((await call('POST', '/verify/start', { identifier: 'NOPE-NOPE-NOPE', purpose: 'download' })).status, 404);
  const wrong = await verify(code, 'download', 'Someone Else');
  assert.equal(wrong.status, 403);
  assert.equal(mock.voids, 1, 'the £1 authorisation must be voided, even on a mismatch');
  const right = await verify('jane@example.com', 'download', 'JANE DOE');
  assert.equal(right.status, 200);
  assert.equal(mock.voids, 2);
  assert.equal(await (await fetch(`${API}/download?t=${right.body.downloadToken}`)).text(), 'DMGDATA');

  // app activation: 6 digit code, then status
  const act = await verify(code, 'activate', 'Mrs J Doe', { session });
  assert.equal(act.status, 200); assert.match(act.body.code, /^\d{6}$/);
  const bad = act.body.code === '000000' ? '111111' : '000000';
  assert.equal((await call('POST', '/activate/redeem', { session, code: bad })).body.valid, false);
  const red = (await call('POST', '/activate/redeem', { session, code: act.body.code, device: 'Toby MacBook' })).body;
  assert.equal(red.valid, true);
  assert.equal((await call('POST', '/activate/redeem', { session, code: act.body.code })).body.valid, false); // single use
  assert.deepEqual((await call('GET', `/status?token=${red.token}`)).body.active, true);
  assert.equal((await call('POST', '/status', { token: 'wrong' })).body.active, false);

  // too many wrong attempts kill the session
  const act2 = await verify(code, 'activate', 'Jane Doe', { session: session.replace('a', 'b') });
  for (let i = 0; i < 5; i++) await call('POST', '/activate/redeem', { session: session.replace('a', 'b'), code: act2.body.code === '999999' ? '123456' : '999999' });
  assert.equal((await call('POST', '/activate/redeem', { session: session.replace('a', 'b'), code: act2.body.code })).body.valid, false);

  // manage: cancel then resume
  const man = (await verify(code, 'manage', 'Jane Doe')).body.manageToken;
  assert.equal((await call('GET', `/manage/info?g=${man}`)).body.licence.renews, true);
  assert.equal((await call('POST', '/manage/cancel', { g: man })).body.licence.cancelAtPeriodEnd, true);
  assert.equal((await call('POST', '/manage/resume', { g: man })).body.licence.cancelAtPeriodEnd, false);
  assert.ok(mock.emails.some((e) => /cancelled/.test(e.subject)));

  // lockout after 5 failures (1 so far)
  for (let i = 0; i < 4; i++) await verify(code, 'download', 'Wrong Person');
  assert.equal((await verify(code, 'download', 'Jane Doe')).status, 429);

  // renewal: due licence is charged again and extended; failure goes past_due, still active in grace
  const lic = sql("SELECT id, current_period_end e FROM licences")[0];
  const past = Date.now() - 3600000;
  sql(`UPDATE licences SET current_period_end = ${past} WHERE id = '${lic.id}'`);
  await fetch(`http://127.0.0.1:${W}/__scheduled?cron=0+6+*+*+*`);
  await new Promise((r) => setTimeout(r, 1500));
  const after = sql('SELECT status, current_period_end e FROM licences')[0];
  assert.equal(after.status, 'active'); assert.ok(after.e > Date.now() + 360 * 86400000);
  assert.equal(sql("SELECT COUNT(*) n FROM payments WHERE kind='renewal'")[0].n, 1);
  const rorder = [...mock.orders.values()].find((o) => o.card?.vault_id);
  assert.equal(rorder.log.payment_source.card.stored_credential.payment_initiator, 'MERCHANT');

  assert.equal(mock.emails.filter((e) => /receipt/.test(e.subject)).length, 2); // initial + renewal
  // reminder 14 days ahead, only once
  sql(`UPDATE licences SET current_period_end = ${Date.now() + 5 * 86400000}, reminder_sent_for = NULL`);
  const cron = () => fetch(`http://127.0.0.1:${W}/__scheduled?cron=0+6+*+*+*`).then(() => new Promise((r) => setTimeout(r, 1500)));
  await cron(); await cron();
  assert.equal(mock.emails.filter((e) => /renews on/.test(e.subject)).length, 1);

  mock.failRenewals = true;
  sql(`UPDATE licences SET current_period_end = ${past}`);
  await fetch(`http://127.0.0.1:${W}/__scheduled?cron=0+6+*+*+*`);
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(sql('SELECT status FROM licences')[0].status, 'past_due');
  assert.ok(mock.emails.some((e) => /Payment problem/.test(e.subject)));
  assert.equal((await call('GET', `/status?token=${red.token}`)).body.active, true); // grace period
  sql(`UPDATE licences SET current_period_end = ${Date.now() - 9 * 86400000}, next_renewal_try = NULL`);
  await fetch(`http://127.0.0.1:${W}/__scheduled?cron=0+6+*+*+*`);
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(sql('SELECT status FROM licences')[0].status, 'expired');
  assert.ok(mock.emails.some((e) => /has ended/.test(e.subject)));
  assert.equal((await call('GET', `/status?token=${red.token}`)).body.active, false);

  ok = true; console.log('E2E PASSED');
} catch (e) { console.error(e); } finally { try { process.kill(-dev.pid); } catch {} mock.close(); process.exit(ok ? 0 : 1); }
