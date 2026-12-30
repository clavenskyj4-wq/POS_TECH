import type { CashTransaction, Customer, Payment, Sale, SaleItem, SaleReturn } from '../types/database';
import { formatCurrency } from './formatters';
import { PAYMENT_METHOD_LABELS } from '../services/receiptService';

export interface CustomerLedgerEntry {
  id: string;
  date: string;
  reference: string;
  kindLabel: string;
  paymentLabel: string;
  statusLabel: string;
  cashierName: string;
  itemLines: string[];
  notes?: string;
  debit: number;
  credit: number;
  runningBalance: number;
  isCancelled?: boolean;
}

export interface CustomerLedgerSummary {
  entries: CustomerLedgerEntry[];
  totalPurchased: number;
  totalPaid: number;
  closingBalance: number;
}

export function buildCustomerLedger(params: {
  customer: Customer;
  sales: Sale[];
  saleItems: SaleItem[];
  payments: Payment[];
  cashTransactions: CashTransaction[];
  saleReturns?: SaleReturn[];
  currency: string;
}): CustomerLedgerSummary {
  const { customer, sales, saleItems, payments, cashTransactions, saleReturns = [], currency } = params;

  type RawEvent =
    | { kind: 'sale'; date: string; sale: Sale }
    | { kind: 'settlement'; date: string; tx: CashTransaction }
    | { kind: 'store-credit'; date: string; tx: CashTransaction; amount: number }
    | { kind: 'return'; date: string; ret: SaleReturn };

  const events: RawEvent[] = [];

  sales
    .filter((s) => s.customer_id === customer.id)
    .forEach((sale) => events.push({ kind: 'sale', date: sale.created_at, sale }));

  cashTransactions
    .filter((t) => t.reference_id === customer.id && t.type === 'in')
    .forEach((tx) => {
      const debtSettlement = tx.customer_debt_settlement_amount ?? tx.amount;
      if (debtSettlement > 0) events.push({ kind: 'settlement', date: tx.created_at, tx });

      const storeCreditIssued = tx.customer_store_credit_issued || 0;
      if (storeCreditIssued > 0) {
        events.push({ kind: 'store-credit', date: tx.created_at, tx, amount: storeCreditIssued });
      }
    });

  saleReturns
    .filter((r) => r.customer_id === customer.id)
    .forEach((ret) => events.push({ kind: 'return', date: ret.created_at, ret }));

  events.sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());

  let running = 0;
  let totalPurchased = 0;
  let totalPaid = 0;
  const entries: CustomerLedgerEntry[] = [];

  for (const ev of events) {
    if (ev.kind === 'sale') {
      const s = ev.sale;
      const items = saleItems.filter((i) => i.sale_id === s.id);
      const salePays = payments.filter((p) => p.sale_id === s.id);
      const isCancelled = s.status === 'cancelled' || s.status === 'refunded';

      const itemLines: string[] = items.map(
        (item) =>
          `${item.quantity} × ${item.product_name} (${formatCurrency(item.unit_price, currency)}) = ${formatCurrency(
            item.line_total,
            currency
          )}`
      );
      if (s.promo_discount_amount && s.promo_discount_amount > 0) {
        itemLines.push(`Promotions automatiques : -${formatCurrency(s.promo_discount_amount, currency)}`);
      }
      if (s.discount_amount > 0) {
        itemLines.push(`Remise : -${formatCurrency(s.discount_amount, currency)}`);
      }
      if (s.tax_amount > 0) {
        itemLines.push(`TVA : ${formatCurrency(s.tax_amount, currency)}`);
      }
      if (salePays.length > 0) {
        itemLines.push(
          `Paiement : ${salePays
            .map(
              (p) =>
                `${PAYMENT_METHOD_LABELS[p.method] || p.method} ${formatCurrency(p.amount, currency)}${
                  p.reference ? ` (${p.reference})` : ''
                }`
            )
            .join(' + ')}`
        );
      }

      const debit = isCancelled ? 0 : Math.round(s.total * 100) / 100;
      const credit = isCancelled ? 0 : Math.round(Math.min(s.total, s.paid_amount) * 100) / 100;
      if (!isCancelled) {
        running = Math.round((running + debit - credit) * 100) / 100;
        totalPurchased = Math.round((totalPurchased + debit) * 100) / 100;
        totalPaid = Math.round((totalPaid + credit) * 100) / 100;
      }

      const statusLabel =
        s.status === 'completed'
          ? 'Réglée'
          : s.status === 'partial'
            ? credit > 0
              ? 'Partiel'
              : 'À crédit'
            : s.status === 'cancelled'
              ? 'Annulée'
              : 'Remboursée';

      entries.push({
        id: s.id,
        date: s.created_at,
        reference: s.sale_number,
        kindLabel:
          s.payment_method === 'credit'
            ? 'Vente à crédit'
            : debit > credit
              ? 'Vente mixte / crédit'
              : 'Vente comptant',
        paymentLabel: PAYMENT_METHOD_LABELS[s.payment_method] || s.payment_method,
        statusLabel,
        cashierName: s.cashier_name,
        itemLines,
        notes: s.notes,
        debit,
        credit,
        runningBalance: running,
        isCancelled,
      });
    } else if (ev.kind === 'return') {
      const ret = ev.ret;
      const lines = ret.returned_items.map(
        (ri) =>
          `Retourné : ${ri.quantity} × ${ri.product_name} (${formatCurrency(ri.line_total, currency)})`
      );
      if (ret.exchange_items && ret.exchange_items.length > 0) {
        for (const ex of ret.exchange_items) {
          lines.push(`Échangé contre : ${ex.quantity} × ${ex.product_name} (${formatCurrency(ex.line_total, currency)})`);
        }
      }
      if (ret.store_credit_code) {
        lines.push(`Avoir émis : ${ret.store_credit_code} (+${formatCurrency(ret.store_credit_issued, currency)})`);
      } else if (ret.net_refund_amount > 0) {
        lines.push(`Remboursé : ${formatCurrency(ret.net_refund_amount, currency)}`);
      } else if (ret.net_additional_paid > 0) {
        lines.push(`Complément réglé : ${formatCurrency(ret.net_additional_paid, currency)}`);
      }

      entries.push({
        id: ret.id,
        date: ret.created_at,
        reference: ret.return_number,
        kindLabel:
          ret.return_type === 'exchange'
            ? 'Échange marchandise'
            : ret.store_credit_issued > 0
              ? 'Avoir client émis'
              : 'Retour & Remboursement',
        paymentLabel:
          ret.refund_method === 'store_credit'
            ? 'Avoir client'
            : ret.refund_method === 'exchange_even'
              ? 'Parité'
              : PAYMENT_METHOD_LABELS[ret.refund_method] || ret.refund_method,
        statusLabel: `Ticket ${ret.sale_number}`,
        cashierName: ret.processed_by_name,
        itemLines: lines,
        notes: `Motif : ${ret.reason}`,
        debit: 0,
        credit: 0,
        runningBalance: running,
      });
    } else if (ev.kind === 'store-credit') {
      const amount = Math.round(ev.amount * 100) / 100;
      entries.push({
        id: `${ev.tx.id}-store-credit`,
        date: ev.tx.created_at,
        reference: `AVR-${ev.tx.id.slice(0, 6).toUpperCase()}`,
        kindLabel: 'Avoir client créé',
        paymentLabel: 'Avoir client',
        statusLabel: 'Crédité',
        cashierName: ev.tx.user_name,
        itemLines: [`Excédent du règlement versé en avoir : ${formatCurrency(amount, currency)}`],
        notes: ev.tx.description,
        debit: 0,
        credit: 0,
        runningBalance: running,
      });
    } else {
      const tx = ev.tx;
      const credit = Math.round((tx.customer_debt_settlement_amount ?? tx.amount) * 100) / 100;
      running = Math.round((running - credit) * 100) / 100;
      totalPaid = Math.round((totalPaid + credit) * 100) / 100;

      entries.push({
        id: tx.id,
        date: tx.created_at,
        reference: `REG-${tx.id.slice(0, 6).toUpperCase()}`,
        kindLabel: 'Règlement de crédit',
        paymentLabel: PAYMENT_METHOD_LABELS[tx.payment_method] || tx.payment_method,
        statusLabel: 'Encaissé',
        cashierName: tx.user_name,
        itemLines: [tx.description],
        debit: 0,
        credit,
        runningBalance: running,
      });
    }
  }

  // Reconcile any opening balance seeded prior to transaction history
  const diff = Math.round((customer.balance_due - running) * 100) / 100;
  if (diff > 0.01) {
    const openingEntry: CustomerLedgerEntry = {
      id: `opening-${customer.id}`,
      date: customer.created_at,
      reference: 'REPORT-INIT',
      kindLabel: 'Report à nouveau',
      paymentLabel: 'Crédit antérieur',
      statusLabel: 'Ouverture',
      cashierName: 'Système',
      itemLines: ['Solde initial / créance antérieure à la mise en service'],
      debit: diff,
      credit: 0,
      runningBalance: diff,
    };
    const reconciled: CustomerLedgerEntry[] = [openingEntry];
    let bal = diff;
    for (const entry of entries) {
      bal = Math.round((bal + entry.debit - entry.credit) * 100) / 100;
      reconciled.push({ ...entry, runningBalance: bal });
    }
    return {
      entries: reconciled,
      totalPurchased: Math.round((totalPurchased + diff) * 100) / 100,
      totalPaid,
      closingBalance: bal,
    };
  }

  return {
    entries,
    totalPurchased,
    totalPaid,
    closingBalance: running,
  };
}
