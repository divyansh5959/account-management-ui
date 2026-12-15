import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isPartialAmount, canType, withInsert, sanitizeAmount } from '../js/amount.js';

/** Type `keys` one by one at the end of the field, dropping refused keys, as the input does. */
const typeKeys = (keys, start = '') => [...keys].reduce((v, k) => (canType(v, v.length, v.length, k) ? v + k : v), start);

test('typing keeps only digits and one dot', () => {
  assert.equal(typeKeys('1250.50'), '1250.50');
  assert.equal(typeKeys('12a3'), '123');
  assert.equal(typeKeys('-5'), '5');
  assert.equal(typeKeys('+1e3'), '13');
  assert.equal(typeKeys('1.2.3'), '1.23');
  assert.equal(typeKeys('1 000'), '1000');
  assert.equal(typeKeys('₹,'), '');
});

test('a third decimal digit is refused', () => {
  assert.equal(typeKeys('12.345'), '12.34');
  assert.equal(canType('12.34', 5, 5, '5'), false);
  // ...but typing over a selection, or before the dot, is fine
  assert.equal(canType('12.34', 4, 5, '9'), true);
  assert.equal(canType('12.34', 0, 0, '9'), true);
  assert.equal(canType('12.34', 2, 2, '.'), false);
});

test('partial amounts while typing', () => {
  for (const ok of ['', '0', '12', '12.', '12.5', '12.50', '.5']) assert.equal(isPartialAmount(ok), true, ok);
  for (const bad of ['1e3', '-5', '+5', '1.2.3', '12.345', ' 1', '1,000']) assert.equal(isPartialAmount(bad), false, bad);
  assert.equal(withInsert('1234', 1, 3, '9'), '194');
});

test('paste: valid amounts are cleaned, everything else is refused whole', () => {
  assert.equal(sanitizeAmount('1,000'), '1000');
  assert.equal(sanitizeAmount('1,00,000.50'), '100000.50');
  assert.equal(sanitizeAmount('1,000,000'), '1000000');
  assert.equal(sanitizeAmount('  42.5 '), '42.5');
  assert.equal(sanitizeAmount('1250'), '1250');
  for (const bad of ['12.345', 'abc', '-5', '1e3', '12,5', '1,0000', '', '  ', '₹500', '5.', '.5', '1 000', null]) {
    assert.equal(sanitizeAmount(bad), null, String(bad));
  }
});
