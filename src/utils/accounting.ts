export interface AccountingAmountLine {
  debit: number;
  credit: number;
}

export function validateAccountingBalance(lines: AccountingAmountLine[]): {
  ok: boolean;
  debit: number;
  credit: number;
  difference: number;
} {
  const debit = Math.round(lines.reduce((sum, line) => sum + Math.max(0, line.debit || 0), 0) * 100) / 100;
  const credit = Math.round(lines.reduce((sum, line) => sum + Math.max(0, line.credit || 0), 0) * 100) / 100;
  const difference = Math.round((debit - credit) * 100) / 100;
  return {
    ok: lines.length >= 2 && debit > 0 && difference === 0,
    debit,
    credit,
    difference,
  };
}

export function accountBalance(
  normalBalance: 'debit' | 'credit',
  debit: number,
  credit: number
): number {
  const roundedDebit = Math.round(debit * 100) / 100;
  const roundedCredit = Math.round(credit * 100) / 100;
  return normalBalance === 'debit'
    ? Math.round((roundedDebit - roundedCredit) * 100) / 100
    : Math.round((roundedCredit - roundedDebit) * 100) / 100;
}
