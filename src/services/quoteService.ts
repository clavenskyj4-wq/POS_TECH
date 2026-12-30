import { jsPDF } from 'jspdf';
import { db } from '../offline/dexieDb';
import { enqueueSyncOperation } from '../sync/syncEngine';
import { formatCurrency, formatDate, formatDateTime, generateUuid } from '../utils/formatters';
import { loadImageForPdf } from '../utils/imageHelper';
import {
  buildReceiptSecurityBundle,
  generateReceiptQrDataUrl,
  generateSecureReceiptNumber,
  printHtmlViaHiddenFrame,
} from '../utils/receiptSecurity';
import { buildAuditEntry } from './auditService';
import type { Quote, QuoteItemLine, QuoteStatus, Tenant, TenantSettings } from '../types/database';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export const QUOTE_STATUS_LABELS: Record<QuoteStatus, string> = {
  draft: 'Brouillon',
  sent: 'Envoyé',
  accepted: 'Accepté',
  converted: 'Converti en vente',
  expired: 'Expiré',
  cancelled: 'Annulé',
};

export async function createQuote(input: {
  tenantId: string;
  customerId?: string;
  customerName?: string;
  items: QuoteItemLine[];
  taxRate: number;
  discountAmount: number;
  validUntil?: string;
  notes?: string;
  userId: string;
  userName: string;
}): Promise<Quote> {
  if (input.items.length === 0) {
    throw new Error('Ajoutez au moins un article pour créer un devis.');
  }
  const now = new Date().toISOString();
  const quoteId = generateUuid();
  const quoteNumber = generateSecureReceiptNumber('DEV');

  const normalizedItems: QuoteItemLine[] = input.items.map((item) => {
    const qty = Math.max(1, Math.floor(item.quantity));
    const unitPrice = Math.max(0, Math.round(item.unit_price * 100) / 100);
    return {
      ...item,
      quantity: qty,
      unit_price: unitPrice,
      line_total: Math.round(unitPrice * qty * 100) / 100,
    };
  });

  const subtotal = Math.round(normalizedItems.reduce((a, i) => a + i.line_total, 0) * 100) / 100;
  const discount = Math.min(subtotal, Math.max(0, Math.round(input.discountAmount * 100) / 100));
  const taxableBase = Math.max(0, Math.round((subtotal - discount) * 100) / 100);
  const taxAmount = Math.round(taxableBase * (input.taxRate / 100) * 100) / 100;
  const total = Math.round((taxableBase + taxAmount) * 100) / 100;

  const defaultValidUntil = new Date(Date.now() + 15 * 86400_000).toISOString().slice(0, 10);

  const quote: Quote = {
    id: quoteId,
    tenant_id: input.tenantId,
    quote_number: quoteNumber,
    customer_id: input.customerId || undefined,
    customer_name: input.customerName || 'Client comptoir',
    status: 'draft',
    items: normalizedItems,
    subtotal,
    discount_amount: discount,
    tax_amount: taxAmount,
    total,
    valid_until: input.validUntil || defaultValidUntil,
    notes: input.notes?.trim() || undefined,
    created_by: input.userId,
    created_by_name: input.userName,
    created_at: now,
    updated_at: now,
  };

  const auditEntry = buildAuditEntry({
    tenantId: input.tenantId,
    userId: input.userId,
    userName: input.userName,
    operationType: 'quote_create',
    action: `Création du devis proforma ${quote.quote_number}`,
    entityType: 'quote',
    entityId: quote.id,
    entityLabel: quote.quote_number,
    details: JSON.stringify({
      customer: quote.customer_name,
      total: quote.total,
      items_count: quote.items.length,
    }),
  });

  await db.transaction('rw', [db.quotes, db.auditLogs], async () => {
    await db.quotes.add(quote);
    await db.auditLogs.add(auditEntry);
  });

  await enqueueSyncOperation({
    tenantId: input.tenantId,
    tableName: 'quotes',
    operation: 'upsert',
    recordId: quote.id,
    payload: quote,
  });
  await enqueueSyncOperation({
    tenantId: input.tenantId,
    tableName: 'audit_logs',
    operation: 'upsert',
    recordId: auditEntry.id,
    payload: auditEntry,
  });

  return quote;
}

export async function updateQuoteStatus(input: {
  tenantId: string;
  quoteId: string;
  status: QuoteStatus;
}): Promise<Quote> {
  const quote = await db.quotes.get(input.quoteId);
  if (!quote || quote.tenant_id !== input.tenantId) {
    throw new Error('Devis introuvable.');
  }
  const now = new Date().toISOString();
  const updated: Quote = {
    ...quote,
    status: input.status,
    updated_at: now,
  };
  await db.quotes.put(updated);
  await enqueueSyncOperation({
    tenantId: input.tenantId,
    tableName: 'quotes',
    operation: 'upsert',
    recordId: updated.id,
    payload: updated,
  });
  return updated;
}

export async function markQuoteConverted(input: {
  tenantId: string;
  quoteId: string;
  saleId: string;
  saleNumber: string;
  userId: string;
  userName: string;
}): Promise<Quote | null> {
  const quote = await db.quotes.get(input.quoteId);
  if (!quote || quote.tenant_id !== input.tenantId) return null;

  const now = new Date().toISOString();
  const updated: Quote = {
    ...quote,
    status: 'converted',
    converted_sale_id: input.saleId,
    converted_sale_number: input.saleNumber,
    updated_at: now,
  };

  const auditEntry = buildAuditEntry({
    tenantId: input.tenantId,
    userId: input.userId,
    userName: input.userName,
    operationType: 'quote_convert',
    action: `Conversion du devis ${updated.quote_number} en vente ${input.saleNumber}`,
    entityType: 'quote',
    entityId: updated.id,
    entityLabel: updated.quote_number,
    details: JSON.stringify({
      sale_id: input.saleId,
      sale_number: input.saleNumber,
      total: updated.total,
    }),
  });

  await db.transaction('rw', [db.quotes, db.auditLogs], async () => {
    await db.quotes.put(updated);
    await db.auditLogs.add(auditEntry);
  });

  await enqueueSyncOperation({
    tenantId: input.tenantId,
    tableName: 'quotes',
    operation: 'upsert',
    recordId: updated.id,
    payload: updated,
  });
  await enqueueSyncOperation({
    tenantId: input.tenantId,
    tableName: 'audit_logs',
    operation: 'upsert',
    recordId: auditEntry.id,
    payload: auditEntry,
  });

  return updated;
}

export async function printQuote(params: {
  tenant: Tenant;
  settings: TenantSettings;
  quote: Quote;
}): Promise<void> {
  const { tenant, settings, quote } = params;
  const sec = buildReceiptSecurityBundle({
    docType: 'QUOTE',
    ref: quote.quote_number,
    tenantId: tenant.id,
    tenantName: tenant.name,
    total: quote.total,
    currency: settings.currency,
    createdAt: quote.created_at,
    actor: quote.created_by_name,
  });
  const qrUrl = await generateReceiptQrDataUrl(sec.verifyUrl).catch(() => null);

  const html = `<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="utf-8" />
<title>Devis Proforma ${escapeHtml(quote.quote_number)}</title>
<link href="https://fonts.googleapis.com/css2?family=Poppins:wght@400;500;600;700;800&display=swap" rel="stylesheet" />
<style>
  @page { size: A4; margin: 14mm; }
  body { font-family: 'Poppins', Arial, Helvetica, sans-serif; color: #071F49; margin: 0; font-size: 12px; }
  .head { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 3px solid #071F49; padding-bottom: 12px; margin-bottom: 16px; }
  .title { font-size: 21px; font-weight: 800; color: #0875F9; margin: 0; }
  .box { background: #F8FAFC; border: 1px solid #E2E8F0; border-radius: 10px; padding: 12px; margin-bottom: 16px; display: flex; justify-content: space-between; }
  table { width: 100%; border-collapse: collapse; margin-top: 8px; }
  th { background: #071F49; color: #FFF; font-size: 11px; padding: 8px 10px; text-align: left; }
  td { border-bottom: 1px solid #E2E8F0; padding: 8px 10px; font-size: 12px; }
  .num { text-align: right; font-variant-numeric: tabular-nums; }
  .totals { width: 280px; margin-left: auto; margin-top: 14px; font-size: 12px; }
  .trow { display: flex; justify-content: space-between; padding: 4px 0; }
  .tgrand { border-top: 2px solid #071F49; margin-top: 6px; padding-top: 8px; font-size: 15px; font-weight: 800; color: #0875F9; }
  .sec { margin-top: 20px; display: flex; align-items: center; gap: 12px; background: #F8FAFC; border: 1px solid #CBD5E1; border-radius: 10px; padding: 10px; }
</style>
</head>
<body>
  <div class="head">
    <div style="display:flex;align-items:center;gap:12px;">
      ${tenant.logo_url ? `<img src="${escapeHtml(tenant.logo_url)}" style="width:52px;height:52px;object-fit:contain;border-radius:8px;" alt="Logo" />` : ''}
      <div>
        <h1 class="title">DEVIS / FACTURE PROFORMA</h1>
        <div style="font-weight:700;margin-top:2px;">${escapeHtml(tenant.name)}</div>
        <div style="color:#64748B;font-size:11px;">${escapeHtml(tenant.address || '')} ${escapeHtml(tenant.city || '')} ${tenant.phone ? `· Tél : ${escapeHtml(tenant.phone)}` : ''}</div>
      </div>
    </div>
    <div style="text-align:right;">
      <div style="font-size:15px;font-weight:800;">${escapeHtml(quote.quote_number)}</div>
      <div style="font-size:11px;color:#475569;">Date : ${escapeHtml(formatDateTime(quote.created_at, settings.date_format))}</div>
      <div style="font-size:11px;color:#0875F9;font-weight:700;">Valable jusqu'au : ${quote.valid_until ? escapeHtml(formatDate(quote.valid_until, settings.date_format)) : '—'}</div>
    </div>
  </div>

  <div class="box">
    <div>
      <div style="font-size:10px;font-weight:700;color:#64748B;text-transform:uppercase;">Client Destinataire</div>
      <div style="font-size:14px;font-weight:800;margin-top:2px;">${escapeHtml(quote.customer_name || 'Client comptoir')}</div>
    </div>
    <div style="text-align:right;">
      <div style="font-size:10px;font-weight:700;color:#64748B;text-transform:uppercase;">Statut / Établi par</div>
      <div style="font-size:12px;font-weight:700;margin-top:2px;">${escapeHtml(QUOTE_STATUS_LABELS[quote.status])} · ${escapeHtml(quote.created_by_name)}</div>
    </div>
  </div>

  <table>
    <thead>
      <tr>
        <th>Désignation</th>
        <th class="num">Qté</th>
        <th class="num">Prix Unit.</th>
        <th class="num">Total</th>
      </tr>
    </thead>
    <tbody>
      ${quote.items
        .map(
          (i) => `<tr>
            <td style="font-weight:600;">${escapeHtml(i.product_name)}</td>
            <td class="num">${i.quantity}</td>
            <td class="num">${escapeHtml(formatCurrency(i.unit_price, settings.currency))}</td>
            <td class="num" style="font-weight:700;">${escapeHtml(formatCurrency(i.line_total, settings.currency))}</td>
          </tr>`
        )
        .join('')}
    </tbody>
  </table>

  <div class="totals">
    <div class="trow"><span>Sous-total HT</span><strong>${escapeHtml(formatCurrency(quote.subtotal, settings.currency))}</strong></div>
    ${quote.discount_amount > 0 ? `<div class="trow" style="color:#10B981;"><span>Remise</span><strong>-${escapeHtml(formatCurrency(quote.discount_amount, settings.currency))}</strong></div>` : ''}
    <div class="trow"><span>TVA (${settings.tax_rate}%)</span><strong>${escapeHtml(formatCurrency(quote.tax_amount, settings.currency))}</strong></div>
    <div class="trow tgrand"><span>TOTAL PROFORMA TTC</span><span>${escapeHtml(formatCurrency(quote.total, settings.currency))}</span></div>
  </div>

  ${quote.notes ? `<div style="margin-top:12px;font-size:11px;color:#475569;"><strong>Conditions / Notes :</strong> ${escapeHtml(quote.notes)}</div>` : ''}

  <div class="sec">
    ${qrUrl ? `<img src="${qrUrl}" width="72" height="72" alt="QR" />` : ''}
    <div>
      <div style="font-weight:800;font-size:11px;">SCEAU ANTI-FALSIFICATION · ${escapeHtml(sec.signatureCode)}</div>
      <div style="font-size:10px;color:#64748B;">Devis authentifié par POS_TECH. Valable sous réserve de disponibilité du stock au moment de la conversion en vente.</div>
    </div>
  </div>
</body>
</html>`;

  await printHtmlViaHiddenFrame(html);
}

export async function exportQuotePdf(params: {
  tenant: Tenant;
  settings: TenantSettings;
  quote: Quote;
}): Promise<void> {
  const { tenant, settings, quote } = params;
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const logo = await loadImageForPdf(tenant.logo_url);

  doc.setFillColor(7, 31, 73);
  doc.rect(0, 0, 210, 34, 'F');
  let tx = 14;
  if (logo) {
    try {
      doc.setFillColor(255, 255, 255);
      doc.roundedRect(14, 5, 24, 24, 3, 3, 'F');
      const r = Math.min(20 / logo.width, 20 / logo.height);
      doc.addImage(logo.dataUrl, logo.format, 14 + (24 - logo.width * r) / 2, 5 + (24 - logo.height * r) / 2, logo.width * r, logo.height * r);
      tx = 44;
    } catch {
      tx = 14;
    }
  }

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16);
  doc.text('DEVIS / FACTURE PROFORMA', tx, 14);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.text(`${tenant.name} · N° ${quote.quote_number}`, tx, 21);
  doc.text(`Émis le ${formatDateTime(quote.created_at, settings.date_format)}`, tx, 27);

  let y = 44;
  doc.setFillColor(244, 247, 252);
  doc.roundedRect(14, y, 182, 20, 2, 2, 'F');
  doc.setTextColor(7, 31, 73);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.text(`Client : ${quote.customer_name || 'Client comptoir'}`, 18, y + 7.5);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(71, 85, 105);
  doc.text(`Établi par : ${quote.created_by_name} · Statut : ${QUOTE_STATUS_LABELS[quote.status]}`, 18, y + 14);
  doc.text(
    `Validité : ${quote.valid_until ? formatDate(quote.valid_until, settings.date_format) : '15 jours'}`,
    192,
    y + 7.5,
    { align: 'right' }
  );
  y += 28;

  doc.setFillColor(7, 31, 73);
  doc.rect(14, y, 182, 7, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.text('Désignation', 16, y + 4.8);
  doc.text('Qté', 120, y + 4.8, { align: 'right' });
  doc.text('Prix Unit.', 156, y + 4.8, { align: 'right' });
  doc.text('Total', 194, y + 4.8, { align: 'right' });
  y += 10;

  doc.setFont('helvetica', 'normal');
  for (const item of quote.items) {
    if (y > 258) {
      doc.addPage();
      y = 18;
    }
    doc.setTextColor(7, 31, 73);
    doc.text(item.product_name.slice(0, 48), 16, y);
    doc.text(String(item.quantity), 120, y, { align: 'right' });
    doc.text(formatCurrency(item.unit_price, settings.currency), 156, y, { align: 'right' });
    doc.setFont('helvetica', 'bold');
    doc.text(formatCurrency(item.line_total, settings.currency), 194, y, { align: 'right' });
    doc.setFont('helvetica', 'normal');
    doc.setDrawColor(230, 236, 245);
    doc.line(14, y + 2, 196, y + 2);
    y += 7;
  }

  y += 4;
  if (y + 30 > 270) {
    doc.addPage();
    y = 18;
  }
  doc.setFontSize(9.5);
  doc.text('Sous-total HT :', 142, y);
  doc.text(formatCurrency(quote.subtotal, settings.currency), 194, y, { align: 'right' });
  y += 6;
  if (quote.discount_amount > 0) {
    doc.text('Remise :', 142, y);
    doc.text(`-${formatCurrency(quote.discount_amount, settings.currency)}`, 194, y, { align: 'right' });
    y += 6;
  }
  doc.text(`TVA (${settings.tax_rate}%) :`, 142, y);
  doc.text(formatCurrency(quote.tax_amount, settings.currency), 194, y, { align: 'right' });
  y += 7;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.setTextColor(8, 117, 249);
  doc.text('TOTAL PROFORMA :', 134, y);
  doc.text(formatCurrency(quote.total, settings.currency), 194, y, { align: 'right' });
  y += 10;

  const sec = buildReceiptSecurityBundle({
    docType: 'QUOTE',
    ref: quote.quote_number,
    tenantId: tenant.id,
    tenantName: tenant.name,
    total: quote.total,
    currency: settings.currency,
    createdAt: quote.created_at,
    actor: quote.created_by_name,
  });
  const qrUrl = await generateReceiptQrDataUrl(sec.verifyUrl).catch(() => null);
  if (y + 32 > 280) {
    doc.addPage();
    y = 18;
  }

  doc.setDrawColor(203, 213, 225);
  doc.setFillColor(248, 250, 252);
  doc.roundedRect(14, y, 182, 26, 2.5, 2.5, 'FD');
  if (qrUrl) {
    try {
      doc.addImage(qrUrl, 'PNG', 18, y + 2, 22, 22);
    } catch {
      // ignore
    }
  }
  doc.setTextColor(7, 31, 73);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.text('CERTIFICAT ANTI-FALSIFICATION · DEVIS PROFORMA', 45, y + 9);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.setTextColor(71, 85, 105);
  doc.text(`Réf : ${quote.quote_number} · Sceau : ${sec.signatureCode}`, 45, y + 15);
  doc.text(`Statut : ${QUOTE_STATUS_LABELS[quote.status]}`, 45, y + 20.5);

  doc.save(`${quote.quote_number}.pdf`);
}
