import { jsPDF } from 'jspdf';
import { db } from '../offline/dexieDb';
import { enqueueSyncOperation } from '../sync/syncEngine';
import { formatCurrency, formatDateTime, generateUuid } from '../utils/formatters';
import { loadImageForPdf } from '../utils/imageHelper';
import {
  buildReceiptSecurityBundle,
  escapeHtmlForPrint,
  generateReceiptQrDataUrl,
  generateSecureReceiptNumber,
  isSafePrintImageSrc,
  printHtmlViaHiddenFrame,
} from '../utils/receiptSecurity';
import { buildAuditEntry } from './auditService';
import type {
  CashRegister,
  CashSession,
  CashSessionDenomination,
  CashTransaction,
  Tenant,
  TenantSettings,
} from '../types/database';

export interface DenominationPreset {
  label: string;
  unitValue: number;
}

export function getDenominationPresets(currency: string): DenominationPreset[] {
  const code = (currency || 'HTG').toUpperCase();
  if (code === 'HTG') {
    return [
      { label: '1 000 G', unitValue: 1000 },
      { label: '500 G', unitValue: 500 },
      { label: '250 G', unitValue: 250 },
      { label: '100 G', unitValue: 100 },
      { label: '50 G', unitValue: 50 },
      { label: '25 G', unitValue: 25 },
      { label: '10 G', unitValue: 10 },
      { label: '5 G (Pièce)', unitValue: 5 },
      { label: '1 G (Pièce)', unitValue: 1 },
    ];
  }
  if (code === 'USD' || code === 'CAD') {
    return [
      { label: '100 $', unitValue: 100 },
      { label: '50 $', unitValue: 50 },
      { label: '20 $', unitValue: 20 },
      { label: '10 $', unitValue: 10 },
      { label: '5 $', unitValue: 5 },
      { label: '1 $', unitValue: 1 },
      { label: '0.25 $ (Quarter)', unitValue: 0.25 },
    ];
  }
  return [
    { label: '200 €', unitValue: 200 },
    { label: '100 €', unitValue: 100 },
    { label: '50 €', unitValue: 50 },
    { label: '20 €', unitValue: 20 },
    { label: '10 €', unitValue: 10 },
    { label: '5 €', unitValue: 5 },
    { label: '2 €', unitValue: 2 },
    { label: '1 €', unitValue: 1 },
  ];
}

export interface SessionSnapshotTotals {
  expected_balance: number;
  sales_cash_total: number;
  sales_card_total: number;
  sales_mobile_total: number;
  sales_credit_total: number;
  sales_count: number;
  cash_in_total: number;
  cash_out_total: number;
  expenses_total: number;
  refunds_total: number;
  mobile_money_in_total: number;
  mobile_money_out_total: number;
  mobile_money_net_total: number;
  mobile_money_transaction_count: number;
  transactions: CashTransaction[];
}

export async function computeSessionSnapshot(session: CashSession): Promise<SessionSnapshotTotals> {
  const endTime = session.closed_at || '9999-12-31T23:59:59.999Z';
  const allTxs = await db.cashTransactions.where('tenant_id').equals(session.tenant_id).toArray();
  const mobileMoneyTxs = await db.mobileMoneyTransactions
    .where('tenant_id')
    .equals(session.tenant_id)
    .filter((t) => t.created_at >= session.opened_at && t.created_at <= endTime && t.status === 'completed')
    .toArray();

  const sessionTxs = allTxs
    .filter((t) => {
      if (t.session_id) return t.session_id === session.id;
      return t.register_id === session.register_id && t.created_at >= session.opened_at && t.created_at <= endTime;
    })
    .sort((a, b) => b.created_at.localeCompare(a.created_at));

  const sales = await db.sales
    .where('tenant_id')
    .equals(session.tenant_id)
    .filter(
      (s) =>
        s.created_at >= session.opened_at &&
        s.created_at <= endTime &&
        s.status !== 'cancelled' &&
        s.status !== 'refunded'
    )
    .toArray();

  const salesCash = sessionTxs
    .filter((t) => t.type === 'sale' && t.payment_method === 'cash')
    .reduce((acc, t) => acc + t.amount, 0);
  const salesCard = sessionTxs
    .filter((t) => t.type === 'sale' && t.payment_method === 'card')
    .reduce((acc, t) => acc + t.amount, 0);
  const salesMobile = sessionTxs
    .filter((t) => t.type === 'sale' && t.payment_method === 'mobile_money')
    .reduce((acc, t) => acc + t.amount, 0);

  // Compute credit portion from sales made during this session
  let salesCredit = 0;
  if (sales.length > 0) {
    const saleIds = new Set(sales.map((s) => s.id));
    const payments = await db.payments
      .where('tenant_id')
      .equals(session.tenant_id)
      .filter((p) => saleIds.has(p.sale_id) && p.method === 'credit')
      .toArray();
    salesCredit = payments.reduce((acc, p) => acc + p.amount, 0);
  }

  const cashIn = sessionTxs.filter((t) => t.type === 'in').reduce((acc, t) => acc + t.amount, 0);
  const cashOut = sessionTxs.filter((t) => t.type === 'out').reduce((acc, t) => acc + t.amount, 0);
  const expensesTotal = sessionTxs.filter((t) => t.type === 'expense').reduce((acc, t) => acc + t.amount, 0);
  const refundsTotal = sessionTxs.filter((t) => t.type === 'refund').reduce((acc, t) => acc + t.amount, 0);
  const mobileMoneyIn = mobileMoneyTxs
    .filter((t) => t.tx_type === 'deposit' || t.balance_direction === 'in')
    .reduce((sum, t) => sum + t.total_amount, 0);
  const mobileMoneyOut = mobileMoneyTxs
    .filter((t) => t.tx_type === 'withdrawal' || t.balance_direction === 'out')
    .reduce((sum, t) => sum + t.total_amount, 0);

  const register = await db.cashRegisters.get(session.register_id);
  const computedExpected =
    Math.round(
      (session.opening_balance + salesCash + cashIn - cashOut - expensesTotal - refundsTotal) *
        100
    ) / 100;

  // For open sessions keep aligned with live register balance if present
  const expected =
    session.status === 'open' && register && register.active_session_id === session.id
      ? Math.round(register.current_balance * 100) / 100
      : computedExpected;

  return {
    expected_balance: expected,
    sales_cash_total: Math.round(salesCash * 100) / 100,
    sales_card_total: Math.round(salesCard * 100) / 100,
    sales_mobile_total: Math.round(salesMobile * 100) / 100,
    sales_credit_total: Math.round(salesCredit * 100) / 100,
    sales_count: Math.max(sales.length, sessionTxs.filter((t) => t.type === 'sale').length),
    cash_in_total: Math.round(cashIn * 100) / 100,
    cash_out_total: Math.round(cashOut * 100) / 100,
    expenses_total: Math.round(expensesTotal * 100) / 100,
    refunds_total: Math.round(refundsTotal * 100) / 100,
    transactions: sessionTxs,
    mobile_money_in_total: Math.round(mobileMoneyIn * 100) / 100,
    mobile_money_out_total: Math.round(mobileMoneyOut * 100) / 100,
    mobile_money_net_total: Math.round((mobileMoneyIn - mobileMoneyOut) * 100) / 100,
    mobile_money_transaction_count: mobileMoneyTxs.length,
  };
}

export async function openCashSession(params: {
  tenantId: string;
  register?: CashRegister;
  storeName: string;
  openingBalance: number;
  userId: string;
  userName: string;
  currency: string;
  notes?: string;
}): Promise<{ register: CashRegister; session: CashSession }> {
  const existingOpenSession = await db.cashSessions
    .where('tenant_id')
    .equals(params.tenantId)
    .filter((s) => s.status === 'open')
    .first();

  if (existingOpenSession) {
    throw new Error(
      `Une session de caisse (${existingOpenSession.session_number}) est déjà ouverte par ${existingOpenSession.opened_by_name}. Clôturez-la avant d'en ouvrir une autre.`
    );
  }

  const openingFloat = Math.max(0, Math.round((params.openingBalance || 0) * 100) / 100);
  const now = new Date().toISOString();
  const sessionId = generateUuid();
  const sessionNumber = generateSecureReceiptNumber('SES');
  const cleanStore = params.storeName.trim() || 'Magasin principal';

  const targetRegister: CashRegister = params.register
    ? {
        ...params.register,
        status: 'open',
        opening_balance: openingFloat,
        current_balance: openingFloat,
        opened_by: params.userId,
        opened_by_name: params.userName,
        opened_at: now,
        closed_at: undefined,
        active_session_id: sessionId,
        store_name: cleanStore,
      }
    : {
        id: generateUuid(),
        tenant_id: params.tenantId,
        name: 'Caisse Principale #01',
        status: 'open',
        opening_balance: openingFloat,
        current_balance: openingFloat,
        opened_by: params.userId,
        opened_by_name: params.userName,
        opened_at: now,
        active_session_id: sessionId,
        store_name: cleanStore,
      };

  const session: CashSession = {
    id: sessionId,
    tenant_id: params.tenantId,
    register_id: targetRegister.id,
    session_number: sessionNumber,
    store_name: cleanStore,
    status: 'open',
    opened_by: params.userId,
    opened_by_name: params.userName,
    opened_at: now,
    opening_balance: openingFloat,
    expected_balance: openingFloat,
    sales_cash_total: 0,
    sales_card_total: 0,
    sales_mobile_total: 0,
    sales_credit_total: 0,
    sales_count: 0,
    cash_in_total: 0,
    cash_out_total: 0,
    expenses_total: 0,
    refunds_total: 0,
    closing_notes: params.notes?.trim() || undefined,
    is_locked: false,
    created_at: now,
    updated_at: now,
  };

  const auditEntry = buildAuditEntry({
    tenantId: params.tenantId,
    userId: params.userId,
    userName: params.userName,
    operationType: 'cash_session_open',
    action: `Ouverture session caisse ${sessionNumber}`,
    entityType: 'cash_session',
    entityId: session.id,
    entityLabel: `${sessionNumber} · ${targetRegister.name}`,
    oldValue: 'Caisse fermée',
    newValue: `Fond initial : ${formatCurrency(openingFloat, params.currency)}`,
    storeName: cleanStore,
    details: params.notes?.trim() || `Caissier : ${params.userName}`,
    severity: 'info',
    createdAt: now,
  });

  await db.transaction('rw', [db.cashRegisters, db.cashSessions, db.auditLogs], async () => {
    await db.cashRegisters.put(targetRegister);
    await db.cashSessions.put(session);
    await db.auditLogs.add(auditEntry);
  });

  await enqueueSyncOperation({
    tenantId: params.tenantId,
    tableName: 'cash_registers',
    operation: 'upsert',
    recordId: targetRegister.id,
    payload: targetRegister,
  });
  await enqueueSyncOperation({
    tenantId: params.tenantId,
    tableName: 'cash_sessions',
    operation: 'upsert',
    recordId: session.id,
    payload: session,
  });
  await enqueueSyncOperation({
    tenantId: params.tenantId,
    tableName: 'audit_logs',
    operation: 'upsert',
    recordId: auditEntry.id,
    payload: auditEntry,
  });

  return { register: targetRegister, session };
}

export async function closeCashSession(params: {
  tenantId: string;
  session: CashSession;
  register: CashRegister;
  actualBalance: number;
  denominationCounts?: CashSessionDenomination[];
  closingNotes?: string;
  closedById: string;
  closedByName: string;
  authorizedBy: string;
  currency: string;
}): Promise<{ closedSession: CashSession; closedRegister: CashRegister }> {
  if (params.session.status === 'closed' || params.session.is_locked) {
    throw new Error('Cette session de caisse est déjà clôturée et verrouillée.');
  }

  const now = new Date().toISOString();
  const snap = await computeSessionSnapshot(params.session);
  const actual = Math.max(0, Math.round(params.actualBalance * 100) / 100);
  const variance = Math.round((actual - snap.expected_balance) * 100) / 100;
  const varianceStatus: CashSession['variance_status'] =
    Math.abs(variance) < 0.01 ? 'exact' : variance > 0 ? 'surplus' : 'shortage';

  const closedSession: CashSession = {
    ...params.session,
    status: 'closed',
    closed_by: params.closedById,
    closed_by_name: params.closedByName,
    closed_at: now,
    expected_balance: snap.expected_balance,
    actual_balance: actual,
    variance_amount: variance,
    variance_status: varianceStatus,
    sales_cash_total: snap.sales_cash_total,
    sales_card_total: snap.sales_card_total,
    sales_mobile_total: snap.sales_mobile_total,
    sales_credit_total: snap.sales_credit_total,
    sales_count: snap.sales_count,
    cash_in_total: snap.cash_in_total,
    cash_out_total: snap.cash_out_total,
    expenses_total: snap.expenses_total,
    refunds_total: snap.refunds_total,
    denomination_counts:
      params.denominationCounts && params.denominationCounts.some((d) => d.count > 0)
        ? params.denominationCounts
        : undefined,
    closing_notes: params.closingNotes?.trim() || params.session.closing_notes,
    authorized_by: params.authorizedBy,
    is_locked: true,
    updated_at: now,
  };

  const closedRegister: CashRegister = {
    ...params.register,
    status: 'closed',
    current_balance: actual,
    closed_at: now,
    active_session_id: undefined,
  };

  const varianceLabel =
    varianceStatus === 'exact'
      ? 'Aucun écart (Exact)'
      : varianceStatus === 'surplus'
        ? `Surplus +${formatCurrency(variance, params.currency)}`
        : `Manquant ${formatCurrency(variance, params.currency)}`;

  const auditEntry = buildAuditEntry({
    tenantId: params.tenantId,
    userId: params.closedById,
    userName: params.closedByName,
    operationType: 'cash_session_close',
    action: `Clôture session caisse ${params.session.session_number}`,
    entityType: 'cash_session',
    entityId: closedSession.id,
    entityLabel: `${params.session.session_number} · ${params.register.name}`,
    oldValue: `Théorique : ${formatCurrency(snap.expected_balance, params.currency)}`,
    newValue: `Compté : ${formatCurrency(actual, params.currency)} (${varianceLabel})`,
    storeName: params.session.store_name,
    details: `${snap.sales_count} vente(s) · Autorisé par ${params.authorizedBy}${
      params.closingNotes?.trim() ? ` · Note : ${params.closingNotes.trim()}` : ''
    }`,
    severity: varianceStatus === 'shortage' ? 'critical' : varianceStatus === 'surplus' ? 'warning' : 'info',
    createdAt: now,
  });

  await db.transaction('rw', [db.cashSessions, db.cashRegisters, db.auditLogs, db.notifications], async () => {
    await db.cashSessions.put(closedSession);
    await db.cashRegisters.put(closedRegister);
    await db.auditLogs.add(auditEntry);

    if (varianceStatus !== 'exact') {
      await db.notifications.add({
        id: generateUuid(),
        tenant_id: params.tenantId,
        title: `Écart à la clôture (${params.session.session_number})`,
        message: `${varianceLabel} · Théorique ${formatCurrency(
          snap.expected_balance,
          params.currency
        )} vs Compté ${formatCurrency(actual, params.currency)}.`,
        severity: varianceStatus === 'shortage' ? 'critical' : 'warning',
        is_read: false,
        created_at: now,
      });
    }
  });

  await enqueueSyncOperation({
    tenantId: params.tenantId,
    tableName: 'cash_sessions',
    operation: 'upsert',
    recordId: closedSession.id,
    payload: closedSession,
  });
  await enqueueSyncOperation({
    tenantId: params.tenantId,
    tableName: 'cash_registers',
    operation: 'upsert',
    recordId: closedRegister.id,
    payload: closedRegister,
  });
  await enqueueSyncOperation({
    tenantId: params.tenantId,
    tableName: 'audit_logs',
    operation: 'upsert',
    recordId: auditEntry.id,
    payload: auditEntry,
  });

  return { closedSession, closedRegister };
}

export async function exportCashSessionReportPdf(params: {
  session: CashSession;
  tenant: Tenant;
  settings: TenantSettings;
  format?: 'a4' | '80mm';
}): Promise<void> {
  const { session, tenant, settings } = params;
  const currency = settings.currency;
  const actualVal = session.actual_balance ?? session.expected_balance;
  const varianceVal = session.variance_amount ?? 0;

  const secBundle = buildReceiptSecurityBundle({
    docType: 'CASH_SESSION',
    ref: session.session_number,
    tenantId: tenant.id,
    tenantName: tenant.name,
    total: actualVal,
    currency,
    createdAt: (session.closed_at || session.opened_at).slice(0, 16),
    actor: session.closed_by_name || session.opened_by_name,
  });
  const qrDataUrl = await generateReceiptQrDataUrl(secBundle.verifyUrl).catch(() => '');
  const logo = await loadImageForPdf(tenant.logo_url);

  if (params.format === '80mm') {
    const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: [80, 210] });
    let y = 8;
    if (logo) {
      try {
        const ratio = Math.min(18 / logo.width, 10 / logo.height);
        const w = logo.width * ratio;
        const h = logo.height * ratio;
        doc.addImage(logo.dataUrl, logo.format, (80 - w) / 2, y, w, h);
        y += h + 3;
      } catch {
        // skip logo
      }
    }
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.text(tenant.name.toUpperCase(), 40, y, { align: 'center' });
    y += 4.5;
    doc.setFontSize(8);
    doc.text('RAPPORT CLOTURE DE CAISSE', 40, y, { align: 'center' });
    y += 4;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.2);
    doc.text(`Session : ${session.session_number}`, 5, y);
    y += 3.8;
    doc.text(`Point de vente : ${session.store_name}`, 5, y);
    y += 3.8;
    doc.text(`Ouverte par : ${session.opened_by_name}`, 5, y);
    y += 3.8;
    doc.text(`Ouverture : ${formatDateTime(session.opened_at, settings.date_format)}`, 5, y);
    y += 3.8;
    if (session.closed_at) {
      doc.text(`Clôture : ${formatDateTime(session.closed_at, settings.date_format)}`, 5, y);
      y += 3.8;
      doc.text(`Clôturée par : ${session.closed_by_name || '—'}`, 5, y);
      y += 3.8;
    }

    doc.line(5, y, 75, y);
    y += 4;

    const lines: [string, string][] = [
      ['Fond initial', formatCurrency(session.opening_balance, currency)],
      [`Ventes (${session.sales_count}) Espèces`, formatCurrency(session.sales_cash_total, currency)],
      ['Ventes Carte', formatCurrency(session.sales_card_total, currency)],
      ['Ventes Mobile Money', formatCurrency(session.sales_mobile_total, currency)],
      ['Ventes Crédit', formatCurrency(session.sales_credit_total, currency)],
      ['Entrées caisse', formatCurrency(session.cash_in_total, currency)],
      ['Sorties caisse', formatCurrency(session.cash_out_total, currency)],
      ['Dépenses', formatCurrency(session.expenses_total, currency)],
      ['Remboursements', formatCurrency(session.refunds_total, currency)],
    ];
    for (const [label, val] of lines) {
      doc.text(label, 5, y);
      doc.text(val, 75, y, { align: 'right' });
      y += 3.8;
    }

    doc.line(5, y, 75, y);
    y += 4;
    doc.setFont('helvetica', 'bold');
    doc.text('SOLDE THÉORIQUE', 5, y);
    doc.text(formatCurrency(session.expected_balance, currency), 75, y, { align: 'right' });
    y += 4.2;
    doc.text('MONTANT COMPTÉ', 5, y);
    doc.text(formatCurrency(actualVal, currency), 75, y, { align: 'right' });
    y += 4.2;
    doc.text('ÉCART DE CAISSE', 5, y);
    doc.text(`${varianceVal > 0 ? '+' : ''}${formatCurrency(varianceVal, currency)}`, 75, y, { align: 'right' });
    y += 6;

    if (qrDataUrl) {
      try {
        doc.addImage(qrDataUrl, 'PNG', 26, y, 28, 28);
        y += 31;
      } catch {
        // skip QR
      }
    }
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.5);
    doc.text(`Signature : ${secBundle.signatureCode}`, 40, y, { align: 'center' });
    doc.save(`POS_TECH-Cloture-${session.session_number}-80mm.pdf`);
    return;
  }

  // Standard A4 PDF Report
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  doc.setFillColor(7, 31, 73);
  doc.rect(0, 0, 210, 34, 'F');

  let textX = 14;
  if (logo) {
    try {
      doc.setFillColor(255, 255, 255);
      doc.roundedRect(14, 5, 24, 24, 3, 3, 'F');
      const ratio = Math.min(20 / logo.width, 20 / logo.height);
      const drawW = logo.width * ratio;
      const drawH = logo.height * ratio;
      doc.addImage(logo.dataUrl, logo.format, 14 + (24 - drawW) / 2, 5 + (24 - drawH) / 2, drawW, drawH);
      textX = 44;
    } catch {
      textX = 14;
    }
  }

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16);
  doc.text(`${tenant.name} — Rapport de Session de Caisse`, textX, 14);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  doc.text(`Session ${session.session_number} · ${session.store_name}`, textX, 22);
  doc.setFontSize(8.5);
  doc.text(`Statut : ${session.status === 'closed' ? 'CLÔTURÉE & VERROUILLÉE' : 'OUVERTE'}`, textX, 28);

  doc.setTextColor(7, 31, 73);
  let y = 44;

  // Session Metadata box
  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(226, 232, 240);
  doc.roundedRect(14, y, 182, 28, 3, 3, 'FD');
  doc.setFontSize(9.5);
  doc.setFont('helvetica', 'bold');
  doc.text(`Caissier d'ouverture : ${session.opened_by_name}`, 18, y + 7);
  doc.text(`Clôturée par : ${session.closed_by_name || 'Session active'}`, 110, y + 7);
  doc.setFont('helvetica', 'normal');
  doc.text(`Date ouverture : ${formatDateTime(session.opened_at, settings.date_format)}`, 18, y + 14);
  doc.text(
    `Date clôture : ${session.closed_at ? formatDateTime(session.closed_at, settings.date_format) : 'En cours'}`,
    110,
    y + 14
  );
  doc.text(`Autorisation : ${session.authorized_by || 'Standard'}`, 18, y + 21);
  doc.text(`Nombre de ventes : ${session.sales_count}`, 110, y + 21);

  y += 36;

  // Financial Summary Cards
  const cards = [
    { label: 'Fond initial', value: formatCurrency(session.opening_balance, currency) },
    { label: 'Solde théorique', value: formatCurrency(session.expected_balance, currency) },
    { label: 'Montant physique compté', value: formatCurrency(actualVal, currency) },
    {
      label: 'Écart de caisse',
      value: `${varianceVal > 0 ? '+' : ''}${formatCurrency(varianceVal, currency)}`,
    },
  ];

  cards.forEach((c, idx) => {
    const x = 14 + idx * 46.5;
    doc.setFillColor(255, 255, 255);
    doc.setDrawColor(203, 213, 225);
    doc.roundedRect(x, y, 43.5, 20, 2.5, 2.5, 'FD');
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text(c.label.toUpperCase(), x + 3, y + 6);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.setTextColor(7, 31, 73);
    doc.text(c.value, x + 3, y + 15);
    doc.setFont('helvetica', 'normal');
  });

  y += 28;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text('Détail des encaissements et mouvements', 14, y);
  y += 6;

  const breakdownRows: [string, string][] = [
    ['Ventes réglées en Espèces', formatCurrency(session.sales_cash_total, currency)],
    ['Ventes réglées par Carte bancaire', formatCurrency(session.sales_card_total, currency)],
    ['Ventes réglées par Mobile Money (MonCash/NatCash)', formatCurrency(session.sales_mobile_total, currency)],
    ['Ventes accordées à Crédit client (hors caisse)', formatCurrency(session.sales_credit_total, currency)],
    ['Entrées manuelles / Apports de caisse', formatCurrency(session.cash_in_total, currency)],
    ['Sorties manuelles / Prélèvements', formatCurrency(session.cash_out_total, currency)],
    ['Dépenses payées depuis la caisse', formatCurrency(session.expenses_total, currency)],
    ['Remboursements & Annulations', formatCurrency(session.refunds_total, currency)],
  ];

  doc.setFontSize(9.5);
  breakdownRows.forEach(([label, val], idx) => {
    if (idx % 2 === 0) {
      doc.setFillColor(248, 250, 252);
      doc.rect(14, y - 4, 182, 7.5, 'F');
    }
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(51, 65, 85);
    doc.text(label, 17, y + 1);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(7, 31, 73);
    doc.text(val, 193, y + 1, { align: 'right' });
    y += 7.5;
  });

  if (session.denomination_counts && session.denomination_counts.length > 0) {
    y += 5;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.text('Détail du comptage billetage', 14, y);
    y += 5;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    const activeDenoms = session.denomination_counts.filter((d) => d.count > 0);
    activeDenoms.forEach((d) => {
      doc.text(
        `${d.label} × ${d.count} = ${formatCurrency(d.unitValue * d.count, currency)}`,
        17,
        y
      );
      y += 4.8;
    });
  }

  if (session.closing_notes) {
    y += 4;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.text('Observations :', 14, y);
    doc.setFont('helvetica', 'normal');
    doc.text(session.closing_notes, 14, y + 5, { maxWidth: 180 });
    y += 14;
  }

  // Footer with QR code anti-tamper seal
  const footerY = Math.max(y + 10, 245);
  if (qrDataUrl) {
    try {
      doc.addImage(qrDataUrl, 'PNG', 166, footerY, 28, 28);
    } catch {
      // skip
    }
  }
  doc.setDrawColor(203, 213, 225);
  doc.line(14, footerY, 160, footerY);
  doc.setFontSize(8);
  doc.setTextColor(100, 116, 139);
  doc.text(`Document certifié POS_TECH · Signature : ${secBundle.signatureCode}`, 14, footerY + 6);
  doc.text(`Généré le ${formatDateTime(new Date().toISOString(), settings.date_format)}`, 14, footerY + 11);
  doc.text('Signature Caissier : _____________________', 14, footerY + 22);
  doc.text('Visa Superviseur : _____________________', 88, footerY + 22);

  doc.save(`POS_TECH-Cloture-${session.session_number}-A4.pdf`);
}

export async function printCashSessionReport(params: {
  session: CashSession;
  tenant: Tenant;
  settings: TenantSettings;
}): Promise<void> {
  const { session, tenant, settings } = params;
  const currency = settings.currency;
  const actualVal = session.actual_balance ?? session.expected_balance;
  const varianceVal = session.variance_amount ?? 0;

  const secBundle = buildReceiptSecurityBundle({
    docType: 'CASH_SESSION',
    ref: session.session_number,
    tenantId: tenant.id,
    tenantName: tenant.name,
    total: actualVal,
    currency,
    createdAt: (session.closed_at || session.opened_at).slice(0, 16),
    actor: session.closed_by_name || session.opened_by_name,
  });
  const qrDataUrl = await generateReceiptQrDataUrl(secBundle.verifyUrl).catch(() => '');

  const logoTag = isSafePrintImageSrc(tenant.logo_url)
    ? `<img src="${escapeHtmlForPrint(tenant.logo_url)}" alt="${escapeHtmlForPrint(
        tenant.name
      )}" style="max-height:48px;max-width:110px;object-fit:contain;background:#fff;padding:4px;border-radius:8px;" />`
    : '';
  const qrTag = isSafePrintImageSrc(qrDataUrl)
    ? `<img src="${escapeHtmlForPrint(qrDataUrl)}" alt="QR Sécurité" style="width:74px;height:74px;border:1px solid #cbd5e1;border-radius:6px;padding:3px;background:#fff;" />`
    : '';

  const denomRows =
    session.denomination_counts && session.denomination_counts.some((d) => d.count > 0)
      ? `<h3 style="margin-top:16px;font-size:12px;color:#071F49;">Détail du comptage physique (Billetage)</h3>
        <table>
          <thead><tr><th>Coupure</th><th style="text-align:center;">Quantité</th><th style="text-align:right;">Total</th></tr></thead>
          <tbody>
            ${session.denomination_counts
              .filter((d) => d.count > 0)
              .map(
                (d) =>
                  `<tr><td>${escapeHtmlForPrint(d.label)}</td><td style="text-align:center;">${
                    d.count
                  }</td><td style="text-align:right;font-weight:700;">${escapeHtmlForPrint(
                    formatCurrency(d.unitValue * d.count, currency)
                  )}</td></tr>`
              )
              .join('')}
          </tbody>
        </table>`
      : '';

  const html = `<!DOCTYPE html>
  <html lang="fr">
  <head>
    <meta charset="utf-8" />
    <title>Clôture ${escapeHtmlForPrint(session.session_number)}</title>
    <link href="https://fonts.googleapis.com/css2?family=Poppins:wght@400;500;600;700;800&display=swap" rel="stylesheet" />
    <style>
      @page { size: A4; margin: 14mm; }
      body { font-family: 'Poppins', Arial, Helvetica, sans-serif; color: #0f172a; margin: 0; font-size: 11px; }
      .hdr { background:#071F49; color:#fff; padding:14px 18px; border-radius:10px; display:flex; justify-content:space-between; align-items:center; }
      .grid { display:grid; grid-template-columns: repeat(4, 1fr); gap:10px; margin-top:14px; }
      .card { border:1px solid #cbd5e1; border-radius:8px; padding:10px; background:#f8fafc; }
      .lbl { font-size:9.5px; color:#64748b; text-transform:uppercase; }
      .val { font-size:14px; font-weight:800; color:#071F49; margin-top:4px; }
      table { width:100%; border-collapse:collapse; margin-top:10px; }
      th { background:#071F49; color:#fff; padding:7px 8px; font-size:10px; text-align:left; }
      td { border-bottom:1px solid #e2e8f0; padding:7px 8px; }
      .ftr { margin-top:18px; padding-top:12px; border-top:1px solid #cbd5e1; display:flex; justify-content:space-between; align-items:flex-end; }
    </style>
  </head>
  <body>
    <div class="hdr">
      <div style="display:flex;align-items:center;gap:12px;">
        ${logoTag}
        <div>
          <div style="font-size:16px;font-weight:800;">${escapeHtmlForPrint(tenant.name.toUpperCase())}</div>
          <div style="font-size:11px;color:#bfdbfe;margin-top:2px;">RAPPORT OFFICIEL DE SESSION DE CAISSE · ${escapeHtmlForPrint(
            session.session_number
          )}</div>
          <div style="font-size:10px;color:#cbd5e1;margin-top:2px;">${escapeHtmlForPrint(session.store_name)}</div>
        </div>
      </div>
      <div style="text-align:right;font-size:10px;">
        <div style="font-weight:700;">${session.status === 'closed' ? 'CLÔTURÉE & VERROUILLÉE' : 'SESSION ACTIVE'}</div>
        <div style="color:#cbd5e1;margin-top:2px;">Ouverte par ${escapeHtmlForPrint(session.opened_by_name)}</div>
        <div style="color:#cbd5e1;">Le ${escapeHtmlForPrint(formatDateTime(session.opened_at, settings.date_format))}</div>
      </div>
    </div>

    <div class="grid">
      <div class="card"><div class="lbl">Fond initial</div><div class="val">${escapeHtmlForPrint(
        formatCurrency(session.opening_balance, currency)
      )}</div></div>
      <div class="card"><div class="lbl">Solde théorique</div><div class="val">${escapeHtmlForPrint(
        formatCurrency(session.expected_balance, currency)
      )}</div></div>
      <div class="card"><div class="lbl">Compté physique</div><div class="val">${escapeHtmlForPrint(
        formatCurrency(actualVal, currency)
      )}</div></div>
      <div class="card"><div class="lbl">Écart</div><div class="val" style="color:${
        varianceVal < 0 ? '#EF4444' : varianceVal > 0 ? '#D97706' : '#10B981'
      };">${varianceVal > 0 ? '+' : ''}${escapeHtmlForPrint(formatCurrency(varianceVal, currency))}</div></div>
    </div>

    <h3 style="margin-top:16px;font-size:12px;color:#071F49;">Synthèse des flux (${session.sales_count} vente(s))</h3>
    <table>
      <thead><tr><th>Catégorie de flux</th><th style="text-align:right;">Montant</th></tr></thead>
      <tbody>
        <tr><td>Ventes Espèces</td><td style="text-align:right;font-weight:700;">${escapeHtmlForPrint(
          formatCurrency(session.sales_cash_total, currency)
        )}</td></tr>
        <tr><td>Ventes Carte bancaire</td><td style="text-align:right;font-weight:700;">${escapeHtmlForPrint(
          formatCurrency(session.sales_card_total, currency)
        )}</td></tr>
        <tr><td>Ventes Mobile Money</td><td style="text-align:right;font-weight:700;">${escapeHtmlForPrint(
          formatCurrency(session.sales_mobile_total, currency)
        )}</td></tr>
        <tr><td>Ventes à Crédit (hors tiroir caisse)</td><td style="text-align:right;font-weight:700;">${escapeHtmlForPrint(
          formatCurrency(session.sales_credit_total, currency)
        )}</td></tr>
        <tr><td>Entrées de caisse</td><td style="text-align:right;font-weight:700;color:#10B981;">+${escapeHtmlForPrint(
          formatCurrency(session.cash_in_total, currency)
        )}</td></tr>
        <tr><td>Sorties de caisse</td><td style="text-align:right;font-weight:700;color:#EF4444;">-${escapeHtmlForPrint(
          formatCurrency(session.cash_out_total, currency)
        )}</td></tr>
        <tr><td>Dépenses caisse</td><td style="text-align:right;font-weight:700;color:#EF4444;">-${escapeHtmlForPrint(
          formatCurrency(session.expenses_total, currency)
        )}</td></tr>
        <tr><td>Remboursements &amp; Annulations</td><td style="text-align:right;font-weight:700;color:#EF4444;">-${escapeHtmlForPrint(
          formatCurrency(session.refunds_total, currency)
        )}</td></tr>
      </tbody>
    </table>

    ${denomRows}

    ${
      session.closing_notes
        ? `<div style="margin-top:12px;padding:10px;border:1px solid #e2e8f0;border-radius:8px;background:#f8fafc;"><strong>Observations :</strong> ${escapeHtmlForPrint(
            session.closing_notes
          )}</div>`
        : ''
    }

    <div class="ftr">
      <div style="font-size:10px;color:#475569;line-height:1.6;">
        <div><strong>Clôturée par :</strong> ${escapeHtmlForPrint(
          session.closed_by_name || '—'
        )} · <strong>Autorisation :</strong> ${escapeHtmlForPrint(session.authorized_by || 'Standard')}</div>
        <div><strong>Signature numérique :</strong> ${escapeHtmlForPrint(secBundle.signatureCode)}</div>
        <div style="margin-top:14px;">Visa Caissier : ______________________ &nbsp;&nbsp;&nbsp; Visa Administrateur : ______________________</div>
      </div>
      ${qrTag}
    </div>
  </body>
  </html>`;

  await printHtmlViaHiddenFrame(html);
}
