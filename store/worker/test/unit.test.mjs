import test from 'node:test';
import assert from 'node:assert/strict';
import { namesMatch, newDownloadCode, normaliseDownloadCode, sixDigitCode, addYear } from '../src/util.js';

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
