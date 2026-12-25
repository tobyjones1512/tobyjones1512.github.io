import test from 'node:test';
import assert from 'node:assert/strict';
import { namesMatch, newDownloadCode, normaliseDownloadCode, sixDigitCode, addYear, addInterval } from '../src/util.js';
import { PRODUCTS, planOf } from '../src/products.js';

test('names match across case, accents, order, titles, middle names, initials', () => {
  assert.ok(namesMatch('JOHN SMITH', 'John Smith'));
  assert.ok(namesMatch('Smith John', 'john smith'));
  assert.ok(namesMatch('Mr J Smith', 'John Smith'));
  assert.ok(namesMatch('John Michael Smith', 'John Smith'));
  assert.ok(namesMatch('José García', 'Jose Garcia'));
  assert.ok(namesMatch("Sinead O'Connor", 'sinead oconnor'));
});
test('names that differ do not match', () => {
  assert.ok(!namesMatch('John Smith', 'Jane Smith'));
  assert.ok(!namesMatch('John Smith', 'John Jones'));
  assert.ok(!namesMatch('Smith', 'John Smith'));
  assert.ok(!namesMatch('', 'John Smith'));
});
test('download codes', () => {
  const c = newDownloadCode();
  assert.match(c, /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.equal(normaliseDownloadCode(c.toLowerCase().replace(/-/g, ' ')), c);
  assert.equal(normaliseDownloadCode('nope'), null);
});
test('six digit codes', () => { for (let i = 0; i < 200; i++) assert.match(sixDigitCode(), /^\d{6}$/); });
test('addYear', () => { assert.equal(new Date(addYear(Date.UTC(2026, 0, 5))).getUTCFullYear(), 2027); });
test('addInterval handles weeks and years', () => {
  const t = Date.UTC(2026, 0, 5);
  assert.equal(addInterval(t, 'WEEK', 1), Date.UTC(2026, 0, 12));
  assert.equal(new Date(addInterval(t, 'YEAR', 1)).getUTCFullYear(), 2027);
});
test('products and plans', () => {
  assert.deepEqual(Object.keys(PRODUCTS), ["igroup", "pigeon", "maestro"]);
  assert.equal(PRODUCTS.pigeon.freeDownload, true);
  assert.deepEqual(Object.keys(PRODUCTS).filter((k) => PRODUCTS[k].retired), ['maestro']); // still listed, for existing licences
  assert.ok(!PRODUCTS.igroup.freeDownload);
  assert.equal(PRODUCTS.pigeon.file, 'pigeon/Pigeon.dmg');
  assert.equal(PRODUCTS.pigeon.plans.weekly.price, '5.00');
  assert.equal(PRODUCTS.pigeon.plans.annual.price, '25.00');
  const envs = Object.values(PRODUCTS).flatMap((p) => Object.values(p.plans).map((pl) => pl.planEnv));
  assert.equal(new Set(envs).size, envs.length); // every plan has its own Worker variable
});
test('planOf falls back to the product default for old licences', () => {
  assert.equal(planOf('igroup', null).key, 'yearly');
  assert.equal(planOf('pigeon', null).key, 'annual');
  assert.equal(planOf('pigeon', 'weekly').interval, 'week');
  assert.equal(planOf('nope', null), null);
});
