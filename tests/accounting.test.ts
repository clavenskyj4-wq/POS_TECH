import assert from 'node:assert/strict';
import { accountBalance, validateAccountingBalance } from '../src/utils/accounting.ts';

assert.deepEqual(validateAccountingBalance([
  { debit: 100, credit: 0 },
  { debit: 0, credit: 100 },
]), { ok: true, debit: 100, credit: 100, difference: 0 });

assert.equal(validateAccountingBalance([
  { debit: 100, credit: 0 },
  { debit: 0, credit: 99.99 },
]).ok, false);

assert.equal(validateAccountingBalance([{ debit: 100, credit: 0 }]).ok, false);
assert.equal(accountBalance('debit', 125.5, 25.5), 100);
assert.equal(accountBalance('credit', 25.5, 125.5), 100);

console.log('Accounting balance tests passed.');
