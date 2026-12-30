import { jsPDF } from 'jspdf';
import { db } from '../offline/dexieDb';
import { enqueueSyncOperation } from '../sync/syncEngine';
import { formatCurrency, formatDateTime, generateUuid } from '../utils/formatters';
import {
  buildReceiptSecurityBundle,
  escapeHtmlForPrint,
  generateReceiptQrDataUrl,
  generateSecureReceiptNumber,
  printHtmlViaHiddenFrame,
} from '../utils/receiptSecurity';
import { buildAuditEntry } from './auditService';
import type {
  CashRegister,
  CashTransaction,
  Purchase,
  Supplier,
  SupplierPayment,
  SupplierPaymentMethod,
  Tenant,
  TenantSettings,
} from '../types/database';

export const SUPPLIER_PAYMENT_METHOD_LABELS: Record<SupplierPaymentMethod, string> = {
  cash: 'Espèces (Caisse)',
  card: 'Carte Bancaire',
  mobile_money: 'MonCash / NatCash',
  bank_transfer: 'Virement / Chèque',
};

export interface SupplierLedgerEntry {
  id: string;
  date: string;
  kind: 'purchase' | 'payment';
  reference: string;
  label: string;
  methodLabel?: string;
  debit: number; // Achats (augmente la dette)
  credit: number; // Règlements (réduit la dette)
  runningBalance: number;
}

export interface SupplierLedgerSummary {
  supplier: Supplier;
  totalPurchases: number;
  totalPaid: number;
  balanceOwed: number;
  purchasesCount: number;
  paymentsCount: number;
  entries: SupplierLedgerEntry[];
}

export function buildSupplierLedger(params: {
  supplier: Supplier;
  purchases: Purchase[];
  payments: SupplierPayment[];
}): SupplierLedgerSummary {
  const supPurchases = params.purchases.filter(
    (p) => p.supplier_id === params.supplier.id && p.status !== 'cancelled'
  );
  const supPayments = params.payments.filter((p) => p.supplier_id === params.supplier.id);

  type RawEvent = Omit<SupplierLedgerEntry, 'runningBalance'>;
  const rawEvents: RawEvent[] = [];

  for (const p of supPurchases) {
    rawEvents.push({
      id: `pur-${p.id}`,
      date: p.created_at,
      kind: 'purchase',
      reference: p.purchase_number,
      label: `Commande fournisseur (${
        p.status === 'received' ? 'Réceptionnée' : p.status === 'partial' ? 'Partielle' : 'Commandée'
      })`,
      debit: p.total_amount,
      credit: 0,
    });
    if (p.paid_amount > 0) {
      // Si aucun enregistrement supplier_payments spécifique n'existe pour cet acompte initial
      const hasLinkedPayment = supPayments.some((sp) => sp.purchase_id === p.id);
      if (!hasLinkedPayment) {
        rawEvents.push({
          id: `pur-init-pay-${p.id}`,
          date: p.created_at,
          kind: 'payment',
          reference: p.purchase_number,
          label: `Acompte à la commande ${p.purchase_number}`,
          methodLabel: 'Règlement initial',
          debit: 0,
          credit: p.paid_amount,
        });
      }
    }
  }

  for (const sp of supPayments) {
    rawEvents.push({
      id: `spay-${sp.id}`,
      date: sp.created_at,
      kind: 'payment',
      reference: sp.payment_number,
      label: sp.purchase_number
        ? `Règlement commande ${sp.purchase_number}${sp.reference ? ` · Réf: ${sp.reference}` : ''}`
        : `Règlement fournisseur${sp.reference ? ` · Réf: ${sp.reference}` : ''}`,
      methodLabel: SUPPLIER_PAYMENT_METHOD_LABELS[sp.payment_method] || sp.payment_method,
      debit: 0,
      credit: sp.amount,
    });
  }

  rawEvents.sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime());

  let running = 0;
  const entries: SupplierLedgerEntry[] = rawEvents.map((ev) => {
    running = Math.round((running + ev.debit - ev.credit) * 100) / 100;
    return {
      ...ev,
      runningBalance: running,
    };
  });

  const totalPurchases = Math.round(supPurchases.reduce((s, p) => s + p.total_amount, 0) * 100) / 100;
  const totalPaidFromEvents = Math.round(rawEvents.reduce((s, e) => s + e.credit, 0) * 100) / 100;

  return {
    supplier: params.supplier,
    totalPurchases,
    totalPaid: totalPaidFromEvents,
    balanceOwed: params.supplier.balance_owed,
    purchasesCount: supPurchases.length,
    paymentsCount: supPayments.length,
    entries,
  };
}

export async function recordSupplierPayment(params: {
  tenantId: string;
  supplierId: string;
  purchaseId?: string;
  amount: number;
  paymentMethod: SupplierPaymentMethod;
  reference?: string;
  notes?: string;
  deductCashRegister: boolean;
  userId: string;
  userName: string;
}): Promise<SupplierPayment> {
  const amt = Math.round(params.amount * 100) / 100;
  if (!Number.isFinite(amt) || amt <= 0) {
    throw new Error('Veuillez saisir un montant de règlement positif.');
  }

  const supplier = await db.suppliers.get(params.supplierId);
  if (!supplier || supplier.tenant_id !== params.tenantId) {
    throw new Error('Fournisseur introuvable.');
  }
  if (supplier.balance_owed <= 0) {
    throw new Error('Ce fournisseur n’a aucun solde dû à régler.');
  }
  if (amt > supplier.balance_owed + 0.001) {
    throw new Error(
      `Le montant (${amt.toFixed(2)}) dépasse la dette fournisseur (${supplier.balance_owed.toFixed(2)}).`
    );
  }

  let purchase: Purchase | undefined;
  if (params.purchaseId) {
    purchase = await db.purchases.get(params.purchaseId);
    if (!purchase || purchase.tenant_id !== params.tenantId) {
      throw new Error('Commande associée introuvable.');
    }
  }

  const now = new Date().toISOString();
  const paymentNumber = generateSecureReceiptNumber('PAYF');
  let activeSessionId: string | undefined;
  let updatedRegister: CashRegister | null = null;
  let createdCashTx: CashTransaction | null = null;

  if (params.paymentMethod === 'cash' && params.deductCashRegister) {
    const openRegister = await db.cashRegisters
      .where('tenant_id')
      .equals(params.tenantId)
      .filter((r) => r.status === 'open')
      .first();

    if (!openRegister) {
      throw new Error(
        'La caisse est fermée. Ouvrez une session de caisse ou décochez la sortie de caisse.'
      );
    }
    if (amt > openRegister.current_balance + 0.001) {
      throw new Error(
        `Solde en caisse insuffisant (${openRegister.current_balance.toFixed(2)}) pour ce décaissement de ${amt.toFixed(2)}.`
      );
    }
    activeSessionId = openRegister.active_session_id;
    updatedRegister = {
      ...openRegister,
      current_balance: Math.round((openRegister.current_balance - amt) * 100) / 100,
    };
    createdCashTx = {
      id: generateUuid(),
      tenant_id: params.tenantId,
      register_id: openRegister.id,
      session_id: openRegister.active_session_id,
      type: 'out',
      payment_method: 'cash',
      amount: amt,
      description: `Règlement fournisseur ${supplier.name} (${paymentNumber})`,
      reference_id: purchase?.id,
      user_id: params.userId,
      user_name: params.userName,
      created_at: now,
    };
  }

  const payment: SupplierPayment = {
    id: generateUuid(),
    tenant_id: params.tenantId,
    payment_number: paymentNumber,
    supplier_id: supplier.id,
    supplier_name: supplier.name,
    purchase_id: purchase?.id,
    purchase_number: purchase?.purchase_number,
    amount: amt,
    payment_method: params.paymentMethod,
    reference: params.reference?.trim() || undefined,
    notes: params.notes?.trim() || undefined,
    session_id: activeSessionId,
    paid_by: params.userId,
    paid_by_name: params.userName,
    created_at: now,
  };

  const updatedSupplier: Supplier = {
    ...supplier,
    balance_owed: Math.max(0, Math.round((supplier.balance_owed - amt) * 100) / 100),
    updated_at: now,
  };

  let updatedPurchase: Purchase | null = null;
  if (purchase) {
    updatedPurchase = {
      ...purchase,
      paid_amount: Math.min(
        purchase.total_amount,
        Math.round((purchase.paid_amount + amt) * 100) / 100
      ),
      updated_at: now,
    };
  }

  const auditEntry = buildAuditEntry({
    tenantId: params.tenantId,
    userId: params.userId,
    userName: params.userName,
    operationType: 'supplier_payment',
    action: `Règlement fournisseur ${paymentNumber} (${supplier.name})`,
    entityType: 'supplier',
    entityId: supplier.id,
    entityLabel: `${supplier.name} · ${paymentNumber}`,
    oldValue: `Dette ${supplier.balance_owed.toFixed(2)}`,
    newValue: `Dette ${updatedSupplier.balance_owed.toFixed(2)}`,
    details: `Montant ${amt.toFixed(2)} via ${SUPPLIER_PAYMENT_METHOD_LABELS[params.paymentMethod]}${
      purchase ? ` · Commande ${purchase.purchase_number}` : ''
    }`,
    severity: 'info',
    createdAt: now,
  });

  await db.transaction(
    'rw',
    [db.supplierPayments, db.suppliers, db.purchases, db.cashRegisters, db.cashTransactions, db.auditLogs],
    async () => {
      await db.supplierPayments.add(payment);
      await db.suppliers.put(updatedSupplier);
      if (updatedPurchase) {
        await db.purchases.put(updatedPurchase);
      }
      if (updatedRegister && createdCashTx) {
        await db.cashRegisters.put(updatedRegister);
        await db.cashTransactions.add(createdCashTx);
      }
      await db.auditLogs.add(auditEntry);
    }
  );

  await enqueueSyncOperation({
    tenantId: params.tenantId,
    tableName: 'supplier_payments',
    operation: 'upsert',
    recordId: payment.id,
    payload: payment,
  });
  await enqueueSyncOperation({
    tenantId: params.tenantId,
    tableName: 'suppliers',
    operation: 'upsert',
    recordId: updatedSupplier.id,
    payload: updatedSupplier,
  });
  if (updatedPurchase) {
    await enqueueSyncOperation({
      tenantId: params.tenantId,
      tableName: 'purchases',
      operation: 'upsert',
      recordId: updatedPurchase.id,
      payload: updatedPurchase,
    });
  }
  if (updatedRegister && createdCashTx) {
    await enqueueSyncOperation({
      tenantId: params.tenantId,
      tableName: 'cash_registers',
      operation: 'upsert',
      recordId: updatedRegister.id,
      payload: updatedRegister,
    });
    await enqueueSyncOperation({
      tenantId: params.tenantId,
      tableName: 'cash_transactions',
      operation: 'upsert',
      recordId: createdCashTx.id,
      payload: createdCashTx,
    });
  }
  await enqueueSyncOperation({
    tenantId: params.tenantId,
    tableName: 'audit_logs',
    operation: 'upsert',
    recordId: auditEntry.id,
    payload: auditEntry,
  });

  return payment;
}

export async function exportSupplierLedgerPdf(params: {
  tenant: Tenant;
  settings: TenantSettings;
  ledger: SupplierLedgerSummary;
}): Promise<void> {
  const { tenant, settings, ledger } = params;
  const currency = settings.currency;
  const issuedAt = new Date().toISOString();
  const ledgerRef = generateSecureReceiptNumber('GLF');
  const sec = buildReceiptSecurityBundle({
    docType: 'SUPPLIER_LEDGER',
    ref: ledgerRef,
    tenantId: tenant.id,
    tenantName: tenant.name,
    total: ledger.balanceOwed,
    currency,
    createdAt: issuedAt,
    actor: ledger.supplier.name,
  });
  const qrDataUrl = await generateReceiptQrDataUrl(sec.verifyUrl);

  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  doc.setFillColor(7, 31, 73);
  doc.rect(0, 0, 210, 32, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(15);
  doc.text(tenant.name.toUpperCase(), 14, 14);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.text(`Grand Livre Fournisseur · Réf ${ledgerRef}`, 14, 21);
  doc.text(`Édité le ${formatDateTime(issuedAt, settings.date_format)}`, 196, 14, { align: 'right' });
  doc.text(`Sceau : ${sec.signatureCode}`, 196, 21, { align: 'right' });

  doc.setTextColor(15, 23, 42);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text(`Fournisseur : ${ledger.supplier.name}`, 14, 42);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.text(
    [
      ledger.supplier.contact_name ? `Contact : ${ledger.supplier.contact_name}` : '',
      ledger.supplier.phone ? `Tél : ${ledger.supplier.phone}` : '',
      ledger.supplier.email ? `Email : ${ledger.supplier.email}` : '',
    ]
      .filter(Boolean)
      .join(' · ') || 'Fournisseur enregistré',
    14,
    48
  );

  doc.setFont('helvetica', 'bold');
  doc.text(`Total Achats : ${formatCurrency(ledger.totalPurchases, currency)}`, 14, 57);
  doc.text(`Total Réglé : ${formatCurrency(ledger.totalPaid, currency)}`, 80, 57);
  doc.text(`Solde Dû : ${formatCurrency(ledger.balanceOwed, currency)}`, 146, 57);

  let y = 63;
  const drawLedgerHeader = (topY: number) => {
    doc.setFillColor(7, 31, 73);
    doc.rect(14, topY, 182, 7.5, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.8);
    doc.text('Date', 16, topY + 5);
    doc.text('Référence', 42, topY + 5);
    doc.text('Libellé', 70, topY + 5);
    doc.text('Débit', 138, topY + 5, { align: 'right' });
    doc.text('Crédit', 166, topY + 5, { align: 'right' });
    doc.text('Solde Dû', 194, topY + 5, { align: 'right' });
    return topY + 11.5;
  };

  y = drawLedgerHeader(y);
  doc.setFontSize(7.8);
  ledger.entries.forEach((e, idx) => {
    if (y > 266) {
      doc.addPage();
      y = drawLedgerHeader(18);
    }
    if (idx % 2 === 1) {
      doc.setFillColor(248, 250, 252);
      doc.rect(14, y - 4, 182, 6.2, 'F');
    }
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(15, 23, 42);
    doc.text(formatDateTime(e.date, settings.date_format).slice(0, 16), 16, y);
    doc.setFont('helvetica', 'bold');
    doc.text(e.reference.slice(0, 14), 42, y);
    doc.setFont('helvetica', 'normal');
    const lbl = e.methodLabel ? `${e.label} (${e.methodLabel})` : e.label;
    doc.text(lbl.slice(0, 28), 70, y);
    doc.text(e.debit > 0 ? formatCurrency(e.debit, currency) : '—', 138, y, { align: 'right' });
    doc.setTextColor(4, 120, 87);
    doc.text(e.credit > 0 ? formatCurrency(e.credit, currency) : '—', 166, y, { align: 'right' });
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(15, 23, 42);
    doc.text(formatCurrency(e.runningBalance, currency), 194, y, { align: 'right' });
    y += 6.2;
  });

  if (y > 248) {
    doc.addPage();
    y = 20;
  }
  doc.addImage(qrDataUrl, 'PNG', 14, y + 6, 24, 24);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(71, 85, 105);
  doc.text('Vérification cryptographique POS_TECH', 42, y + 13);
  doc.text(`Signature : ${sec.signatureCode}`, 42, y + 19);

  doc.save(`grand_livre_fournisseur_${ledger.supplier.name.replace(/\s+/g, '_')}.pdf`);
}

export async function printSupplierLedger(params: {
  tenant: Tenant;
  settings: TenantSettings;
  ledger: SupplierLedgerSummary;
}): Promise<void> {
  const { tenant, settings, ledger } = params;
  const currency = settings.currency;
  const issuedAt = new Date().toISOString();
  const ledgerRef = generateSecureReceiptNumber('GLF');
  const sec = buildReceiptSecurityBundle({
    docType: 'SUPPLIER_LEDGER',
    ref: ledgerRef,
    tenantId: tenant.id,
    tenantName: tenant.name,
    total: ledger.balanceOwed,
    currency,
    createdAt: issuedAt,
    actor: ledger.supplier.name,
  });
  const qrDataUrl = await generateReceiptQrDataUrl(sec.verifyUrl);

  const rowsHtml =
    ledger.entries.length === 0
      ? `<tr><td colspan="6" style="text-align:center;padding:18px;color:#64748b;">Aucune opération enregistrée pour ce fournisseur.</td></tr>`
      : ledger.entries
          .map(
            (e) => `<tr>
              <td>${escapeHtmlForPrint(formatDateTime(e.date, settings.date_format))}</td>
              <td style="font-family:monospace;font-weight:700;">${escapeHtmlForPrint(e.reference)}</td>
              <td>${escapeHtmlForPrint(e.label)}${
              e.methodLabel ? `<div style="font-size:9px;color:#64748b;">${escapeHtmlForPrint(e.methodLabel)}</div>` : ''
            }</td>
              <td style="text-align:right;font-weight:600;">${e.debit > 0 ? escapeHtmlForPrint(formatCurrency(e.debit, currency)) : '—'}</td>
              <td style="text-align:right;color:#047857;font-weight:600;">${e.credit > 0 ? escapeHtmlForPrint(formatCurrency(e.credit, currency)) : '—'}</td>
              <td style="text-align:right;font-weight:800;">${escapeHtmlForPrint(formatCurrency(e.runningBalance, currency))}</td>
            </tr>`
          )
          .join('');

  const html = `<!DOCTYPE html>
  <html lang="fr">
  <head>
    <meta charset="utf-8" />
    <title>Grand Livre Fournisseur - ${escapeHtmlForPrint(ledger.supplier.name)}</title>
    <link href="https://fonts.googleapis.com/css2?family=Poppins:wght@400;500;600;700;800&display=swap" rel="stylesheet" />
    <style>
      @page { size: A4; margin: 14mm; }
      body { font-family: 'Poppins', Arial, Helvetica, sans-serif; color: #0f172a; margin: 0; font-size: 11px; }
      .hdr { background:#071F49; color:#fff; padding:14px 18px; border-radius:10px; display:flex; justify-content:space-between; align-items:center; }
      .kpis { display:grid; grid-template-columns:repeat(3,1fr); gap:10px; margin-top:12px; }
      .kpi { border:1px solid #cbd5e1; border-radius:8px; padding:10px; background:#f8fafc; }
      .lbl { font-size:9.5px; color:#64748b; text-transform:uppercase; }
      .val { font-size:14px; font-weight:800; color:#071F49; margin-top:4px; }
      table { width:100%; border-collapse:collapse; margin-top:14px; }
      th { background:#071F49; color:#fff; padding:7px 8px; font-size:10px; text-align:left; }
      td { border-bottom:1px solid #e2e8f0; padding:7px 8px; }
      .ftr { margin-top:18px; padding-top:12px; border-top:1px solid #cbd5e1; display:flex; justify-content:space-between; align-items:center; }
    </style>
  </head>
  <body>
    <div class="hdr">
      <div>
        <div style="font-size:16px;font-weight:800;">${escapeHtmlForPrint(tenant.name)}</div>
        <div style="font-size:10px;opacity:0.85;">Grand Livre Fournisseur · ${escapeHtmlForPrint(ledger.supplier.name)}</div>
      </div>
      <div style="text-align:right;font-size:10px;">
        <div><strong>Réf :</strong> ${escapeHtmlForPrint(ledgerRef)}</div>
        <div>Sceau : <strong style="font-family:monospace;">${escapeHtmlForPrint(sec.signatureCode)}</strong></div>
      </div>
    </div>
    <div class="kpis">
      <div class="kpi"><div class="lbl">Total Commandes</div><div class="val">${escapeHtmlForPrint(formatCurrency(ledger.totalPurchases, currency))}</div></div>
      <div class="kpi"><div class="lbl">Total Réglé</div><div class="val" style="color:#047857;">${escapeHtmlForPrint(formatCurrency(ledger.totalPaid, currency))}</div></div>
      <div class="kpi"><div class="lbl">Solde Dû</div><div class="val" style="color:#dc2626;">${escapeHtmlForPrint(formatCurrency(ledger.balanceOwed, currency))}</div></div>
    </div>
    <table>
      <thead><tr><th>Date</th><th>Référence</th><th>Libellé</th><th style="text-align:right;">Débit</th><th style="text-align:right;">Crédit</th><th style="text-align:right;">Solde</th></tr></thead>
      <tbody>${rowsHtml}</tbody>
    </table>
    <div class="ftr">
      <div style="display:flex;align-items:center;gap:10px;">
        <img src="${qrDataUrl}" alt="QR" style="width:68px;height:68px;border:1px solid #cbd5e1;border-radius:6px;" />
        <div>
          <div style="font-weight:700;">Document certifié POS_TECH</div>
          <div style="font-size:9px;color:#64748b;">Édité le ${escapeHtmlForPrint(formatDateTime(issuedAt, settings.date_format))}</div>
        </div>
      </div>
      <div style="font-size:9px;color:#64748b;">Signature : <strong>${escapeHtmlForPrint(sec.signatureCode)}</strong></div>
    </div>
  </body>
  </html>`;

  await printHtmlViaHiddenFrame(html);
}
