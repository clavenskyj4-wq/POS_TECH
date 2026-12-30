import { jsPDF } from 'jspdf';
import type {
  MobileMoneyTransaction,
  Payment,
  Sale,
  SaleItem,
  Tenant,
  TenantSettings,
} from '../types/database';
import { formatCurrency, formatDateTime } from '../utils/formatters';
import { loadImageForPdf } from '../utils/imageHelper';
import { MOBILE_MONEY_PROVIDER_LABELS, MOBILE_MONEY_TX_LABELS } from '../utils/mobileMoney';
import {
  buildReceiptSecurityBundle,
  generateReceiptQrDataUrl,
  getDocumentPdfFont,
} from '../utils/receiptSecurity';

function addReceiptPdfWatermark(
  doc: jsPDF,
  logo: Awaited<ReturnType<typeof loadImageForPdf>>,
  settings: TenantSettings
): void {
  if (!logo || settings.document_watermark_enabled === false) return;

  const pageCount = doc.getNumberOfPages();
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const ratio = Math.min((pageWidth * 0.42) / logo.width, (pageHeight * 0.34) / logo.height);
  const width = logo.width * ratio;
  const height = logo.height * ratio;

  for (let page = 1; page <= pageCount; page += 1) {
    doc.setPage(page);
    doc.saveGraphicsState();
    doc.setGState(doc.GState({ opacity: 0.07 }));
    doc.addImage(logo.dataUrl, logo.format, (pageWidth - width) / 2, (pageHeight - height) / 2, width, height);
    doc.restoreGraphicsState();
  }
  doc.setPage(pageCount);
}

export const PAYMENT_METHOD_LABELS: Record<string, string> = {
  cash: 'Espèces',
  card: 'Carte bancaire',
  mobile_money: 'Mobile Money',
  credit: 'Crédit client',
  store_credit: 'Avoir client',
  mixed: 'Paiement mixte',
};

export async function exportThermalReceiptPdf(params: {
  tenant: Tenant;
  settings: TenantSettings;
  sale: Sale;
  items: SaleItem[];
  payments: Payment[];
  paperWidth: '58mm' | '80mm';
}): Promise<void> {
  const { tenant, settings, sale, items, payments, paperWidth } = params;
  const widthMm = paperWidth === '58mm' ? 58 : 80;
  const logo = await loadImageForPdf(tenant.logo_url);
  const secBundle = buildReceiptSecurityBundle({
    docType: 'SALE',
    ref: sale.sale_number,
    tenantId: tenant.id,
    tenantName: tenant.name,
    total: sale.total,
    currency: settings.currency,
    createdAt: sale.created_at,
    actor: sale.cashier_name,
  });
  const qrDataUrl =
    settings.document_show_qr === true
      ? await generateReceiptQrDataUrl(secBundle.verifyUrl).catch(() => null)
      : null;

  const logoExtraHeight = logo ? 18 : 0;
  const qrExtraHeight = qrDataUrl ? 34 : 10;
  const estimatedHeightMm = Math.max(
    185,
    125 + logoExtraHeight + qrExtraHeight + items.length * 10 + payments.length * 6.5
  );

  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: [widthMm, estimatedHeightMm],
  });
  const pdfFont = getDocumentPdfFont(settings.document_font_family);

  const margin = 4;
  const contentW = widthMm - margin * 2;
  const centerX = widthMm / 2;
  let y = 6;

  if (logo) {
    try {
      const maxW = paperWidth === '58mm' ? 20 : 26;
      const maxH = 14;
      const ratio = Math.min(maxW / logo.width, maxH / logo.height);
      const drawW = logo.width * ratio;
      const drawH = logo.height * ratio;
      doc.addImage(logo.dataUrl, logo.format, centerX - drawW / 2, y, drawW, drawH);
      y += drawH + 3.5;
    } catch {
      // Fallback sans image
    }
  }

  doc.setTextColor(0, 0, 0);
  doc.setFont(pdfFont, 'bold');
  doc.setFontSize(paperWidth === '58mm' ? 11 : 13);
  doc.text(tenant.name.toUpperCase(), centerX, y, { align: 'center', maxWidth: contentW });
  y += 5;

  doc.setFont(pdfFont, 'normal');
  doc.setFontSize(8.5);
  if (tenant.address) {
    doc.text(`${tenant.address}${tenant.city ? ', ' + tenant.city : ''}`, centerX, y, {
      align: 'center',
      maxWidth: contentW,
    });
    y += 4;
  }
  if (tenant.phone) {
    doc.text(`Tél : ${tenant.phone}`, centerX, y, { align: 'center' });
    y += 4;
  }
  if (settings.receipt_header) {
    doc.setFont(pdfFont, 'bold');
    doc.text(settings.receipt_header, centerX, y, { align: 'center', maxWidth: contentW });
    doc.setFont(pdfFont, 'normal');
    y += 4.5;
  }

  doc.setLineWidth(0.3);
  doc.setLineDashPattern([1, 1], 0);
  doc.line(margin, y, widthMm - margin, y);
  y += 4.5;

  doc.setFontSize(8.5);
  doc.text(`N° Facture : ${sale.sale_number}`, margin, y);
  y += 4;
  doc.text(`Date : ${formatDateTime(sale.created_at, settings.date_format)}`, margin, y);
  y += 4;
  if (sale.store_name) {
    doc.text(`Magasin : ${sale.store_name}`, margin, y);
    y += 4;
  }
  doc.text(`Caissier : ${sale.cashier_name}`, margin, y);
  y += 4;
  if (sale.customer_name) {
    doc.text(`Client : ${sale.customer_name}`, margin, y);
    y += 4;
  }

  doc.line(margin, y, widthMm - margin, y);
  y += 4.5;

  doc.setFont(pdfFont, 'bold');
  doc.text('Article', margin, y);
  doc.text('Total', widthMm - margin, y, { align: 'right' });
  y += 4;
  doc.setFont(pdfFont, 'normal');

  for (const item of items) {
    const lineTitle = `${item.product_name}`;
    doc.setFont(pdfFont, 'bold');
    doc.setFontSize(8.5);
    doc.text(lineTitle, margin, y, { maxWidth: contentW * 0.66 });
    const qtyDetail = `${item.quantity} x ${formatCurrency(item.unit_price, settings.currency)}`;
    const totalStr = formatCurrency(item.line_total, settings.currency);
    doc.text(totalStr, widthMm - margin, y, { align: 'right' });
    y += 3.8;
    doc.setFont(pdfFont, 'normal');
    doc.setFontSize(7.8);
    doc.text(qtyDetail, margin + 1.5, y);
    doc.setFontSize(8.5);
    y += 4.5;
  }

  doc.line(margin, y, widthMm - margin, y);
  y += 4.5;

  const drawRow = (label: string, val: string, bold = false) => {
    doc.setFont(pdfFont, bold ? 'bold' : 'normal');
    doc.setFontSize(bold ? (paperWidth === '58mm' ? 10 : 11) : 8.5);
    doc.text(label, margin, y);
    doc.text(val, widthMm - margin, y, { align: 'right' });
    y += bold ? 5.5 : 4.2;
  };

  drawRow('Sous-total', formatCurrency(sale.subtotal, settings.currency));
  if (sale.promo_discount_amount && sale.promo_discount_amount > 0) {
    drawRow('Économies promo', `-${formatCurrency(sale.promo_discount_amount, settings.currency)}`);
    for (const ap of sale.applied_promotions || []) {
      doc.setFontSize(6.8);
      doc.text(`  • ${ap.name.slice(0, 26)}`, margin, y);
      doc.text(`-${formatCurrency(ap.discount_amount, settings.currency)}`, widthMm - margin, y, {
        align: 'right',
      });
      y += 3.2;
    }
    doc.setFontSize(7.5);
  }
  if (sale.discount_amount > 0) {
    drawRow('Remise', `-${formatCurrency(sale.discount_amount, settings.currency)}`);
  }
  if (sale.loyalty_discount_amount && sale.loyalty_discount_amount > 0) {
    drawRow(
      `Remise fidélité (${sale.loyalty_points_redeemed || 0} pts)`,
      `-${formatCurrency(sale.loyalty_discount_amount, settings.currency)}`
    );
  }
  drawRow(`TVA (${settings.tax_rate}%)`, formatCurrency(sale.tax_amount, settings.currency));
  drawRow('TOTAL À PAYER', formatCurrency(sale.total, settings.currency), true);

  doc.line(margin, y, widthMm - margin, y);
  y += 4;

  drawRow('Mode de paiement', PAYMENT_METHOD_LABELS[sale.payment_method] || sale.payment_method);
  for (const p of payments) {
    drawRow(`  • ${PAYMENT_METHOD_LABELS[p.method] || p.method}`, formatCurrency(p.amount, settings.currency));
  }
  drawRow('Montant reçu', formatCurrency(sale.paid_amount, settings.currency));
  if (sale.total > sale.paid_amount + 0.01) {
    drawRow('Reste à payer (Crédit)', formatCurrency(sale.total - sale.paid_amount, settings.currency), true);
  }
  if (sale.change_amount > 0) {
    drawRow('Monnaie rendue', formatCurrency(sale.change_amount, settings.currency));
  }
  if (sale.loyalty_points_earned && sale.loyalty_points_earned > 0) {
    drawRow('Points fidélité gagnés', `+${sale.loyalty_points_earned} pts`);
  }

  doc.line(margin, y, widthMm - margin, y);
  y += 3.5;

  if (qrDataUrl) {
    const qrSize = paperWidth === '58mm' ? 20 : 24;
    try {
      doc.addImage(qrDataUrl, 'PNG', centerX - qrSize / 2, y, qrSize, qrSize);
      y += qrSize + 2.5;
    } catch {
      // ignore
    }
  }

  doc.setFont(pdfFont, 'bold');
  doc.setFontSize(7.8);
  doc.text(`Sceau sécurité : ${secBundle.signatureCode}`, centerX, y, { align: 'center' });
  y += 3.5;
  doc.setFont(pdfFont, 'normal');
  doc.setFontSize(7.2);
  if (qrDataUrl) {
    doc.text("Scannez le QR pour vérifier l'authenticité", centerX, y, { align: 'center', maxWidth: contentW });
    y += 4.5;
  }

  doc.setFont(pdfFont, 'bold');
  doc.setFontSize(8.2);
  doc.text(settings.receipt_footer || 'Merci de votre visite !', centerX, y, {
    align: 'center',
    maxWidth: contentW,
  });

  addReceiptPdfWatermark(doc, logo, settings);
  doc.save(`${sale.sale_number}-${paperWidth}.pdf`);
}

export async function exportSaleReceiptA4Pdf(params: {
  tenant: Tenant;
  settings: TenantSettings;
  sale: Sale;
  items: SaleItem[];
  payments: Payment[];
}): Promise<void> {
  const { tenant, settings, sale, items, payments } = params;
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const logo = await loadImageForPdf(tenant.logo_url);
  const pdfFont = getDocumentPdfFont(settings.document_font_family);
  const secBundle = buildReceiptSecurityBundle({
    docType: 'SALE',
    ref: sale.sale_number,
    tenantId: tenant.id,
    tenantName: tenant.name,
    total: sale.total,
    currency: settings.currency,
    createdAt: sale.created_at,
    actor: sale.cashier_name,
  });
  const qrDataUrl =
    settings.document_show_qr === true
      ? await generateReceiptQrDataUrl(secBundle.verifyUrl).catch(() => null)
      : null;

  // Header Banner
  doc.setFillColor(7, 31, 73);
  doc.rect(0, 0, 210, 36, 'F');

  let textX = 14;
  if (logo) {
    try {
      doc.setFillColor(255, 255, 255);
      doc.roundedRect(14, 6, 24, 24, 3, 3, 'F');
      const ratio = Math.min(20 / logo.width, 20 / logo.height);
      const drawW = logo.width * ratio;
      const drawH = logo.height * ratio;
      doc.addImage(
        logo.dataUrl,
        logo.format,
        14 + (24 - drawW) / 2,
        6 + (24 - drawH) / 2,
        drawW,
        drawH
      );
      textX = 44;
    } catch {
      textX = 14;
    }
  }

  doc.setTextColor(255, 255, 255);
  doc.setFont(pdfFont, 'bold');
  doc.setFontSize(17);
  doc.text(tenant.name.toUpperCase(), textX, 14);
  doc.setFont(pdfFont, 'normal');
  doc.setFontSize(9.5);
  doc.text(
    `${tenant.address ? `${tenant.address}${tenant.city ? ', ' + tenant.city : ''} · ` : ''}${
      tenant.phone ? `Tél : ${tenant.phone}` : ''
    }`,
    textX,
    21
  );
  doc.text(`Facture / Reçu Certifié · ${sale.sale_number}`, textX, 28);

  doc.setFont(pdfFont, 'bold');
  doc.setFontSize(12);
  doc.text('FACTURE A4', 196, 15, { align: 'right' });
  doc.setFont(pdfFont, 'normal');
  doc.setFontSize(9);
  doc.text(formatDateTime(sale.created_at, settings.date_format), 196, 22, { align: 'right' });

  // Meta Card
  let y = 44;
  doc.setFillColor(244, 247, 252);
  doc.roundedRect(14, y, 182, 22, 2.5, 2.5, 'F');
  doc.setTextColor(7, 31, 73);
  doc.setFontSize(9.5);
  doc.setFont(pdfFont, 'bold');
  doc.text(`Client : ${sale.customer_name || 'Client comptoir'}`, 18, y + 7.5);
  doc.text(
    `Caissier : ${sale.cashier_name}${sale.store_name ? ` · ${sale.store_name}` : ''}`,
    18,
    y + 14.5
  );
  doc.text(`Mode : ${PAYMENT_METHOD_LABELS[sale.payment_method] || sale.payment_method}`, 192, y + 7.5, {
    align: 'right',
  });
  doc.setFont(pdfFont, 'normal');
  doc.setTextColor(90, 105, 130);
  doc.text(`Sceau sécurité : ${secBundle.signatureCode}`, 192, y + 14.5, { align: 'right' });

  y += 30;

  // Table Header
  const drawTableHeader = () => {
    doc.setFillColor(7, 31, 73);
    doc.rect(14, y, 182, 8, 'F');
    doc.setTextColor(255, 255, 255);
    doc.setFont(pdfFont, 'bold');
    doc.setFontSize(8.5);
    doc.text('Désignation article', 18, y + 5.5);
    doc.text('Qté', 124, y + 5.5, { align: 'right' });
    doc.text('P.U.', 158, y + 5.5, { align: 'right' });
    doc.text('Total', 192, y + 5.5, { align: 'right' });
    y += 10;
  };
  drawTableHeader();

  doc.setFont(pdfFont, 'normal');
  doc.setFontSize(9);
  for (const item of items) {
    if (y > 235) {
      doc.addPage();
      y = 18;
      drawTableHeader();
    }
    doc.setTextColor(7, 31, 73);
    doc.setFont(pdfFont, 'bold');
    doc.text(item.product_name, 18, y, { maxWidth: 96 });
    doc.setFont(pdfFont, 'normal');
    doc.text(String(item.quantity), 124, y, { align: 'right' });
    doc.text(formatCurrency(item.unit_price, settings.currency), 158, y, { align: 'right' });
    doc.setFont(pdfFont, 'bold');
    doc.text(formatCurrency(item.line_total, settings.currency), 192, y, { align: 'right' });
    y += 7;
    doc.setDrawColor(232, 238, 247);
    doc.line(14, y - 2.5, 196, y - 2.5);
  }

  y += 4;
  // Totals summary on right + QR box on left
  if (y > 230) {
    doc.addPage();
    y = 20;
  }

  const blockTop = y;

  // Security QR box (left)
  doc.setDrawColor(203, 213, 225);
  doc.setFillColor(248, 250, 252);
  doc.roundedRect(14, blockTop, 92, 34, 2.5, 2.5, 'FD');
  if (qrDataUrl) {
    try {
      doc.addImage(qrDataUrl, 'PNG', 17, blockTop + 3, 28, 28);
    } catch {
      // ignore
    }
  }
  doc.setTextColor(7, 31, 73);
  doc.setFont(pdfFont, 'bold');
  doc.setFontSize(8.5);
  doc.text('CERTIFICAT ANTI-FALSIFICATION', 48, blockTop + 9);
  doc.setFont(pdfFont, 'normal');
  doc.setFontSize(7.5);
  doc.setTextColor(71, 85, 105);
  doc.text(`N° : ${sale.sale_number}`, 48, blockTop + 15);
  doc.text(`Signature : ${secBundle.signatureCode}`, 48, blockTop + 20.5);
  if (qrDataUrl) {
    doc.text("Scannez ce QR pour vérifier l'authenticité.", 48, blockTop + 26.5, { maxWidth: 54 });
  }

  // Totals box (right)
  let ty = blockTop + 5;
  const drawTot = (label: string, val: string, bold = false) => {
    doc.setFont(pdfFont, bold ? 'bold' : 'normal');
    doc.setFontSize(bold ? 11 : 9);
    doc.setTextColor(7, 31, 73);
    doc.text(label, 120, ty);
    doc.text(val, 194, ty, { align: 'right' });
    ty += bold ? 6.5 : 5.2;
  };
  drawTot('Sous-total', formatCurrency(sale.subtotal, settings.currency));
  if (sale.promo_discount_amount && sale.promo_discount_amount > 0) {
    drawTot('Économies promo', `-${formatCurrency(sale.promo_discount_amount, settings.currency)}`);
  }
  if (sale.discount_amount > 0) {
    drawTot('Remise', `-${formatCurrency(sale.discount_amount, settings.currency)}`);
  }
  if (sale.loyalty_discount_amount && sale.loyalty_discount_amount > 0) {
    drawTot(
      `Fidélité (${sale.loyalty_points_redeemed || 0} pts)`,
      `-${formatCurrency(sale.loyalty_discount_amount, settings.currency)}`
    );
  }
  drawTot(`TVA (${settings.tax_rate}%)`, formatCurrency(sale.tax_amount, settings.currency));
  drawTot('TOTAL TTC', formatCurrency(sale.total, settings.currency), true);
  drawTot('Montant encaissé', formatCurrency(sale.paid_amount, settings.currency));
  if (sale.total > sale.paid_amount + 0.01) {
    drawTot('Porté au crédit', formatCurrency(sale.total - sale.paid_amount, settings.currency), true);
  }
  if (sale.change_amount > 0) {
    drawTot('Monnaie rendue', formatCurrency(sale.change_amount, settings.currency));
  }
  if (sale.loyalty_points_earned && sale.loyalty_points_earned > 0) {
    drawTot('Points fidélité gagnés', `+${sale.loyalty_points_earned} pts`);
  }
  for (const p of payments) {
    doc.setFont(pdfFont, 'normal');
    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    doc.text(`• ${PAYMENT_METHOD_LABELS[p.method] || p.method}`, 120, ty);
    doc.text(formatCurrency(p.amount, settings.currency), 194, ty, { align: 'right' });
    ty += 4.5;
  }

  doc.setFont(pdfFont, 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(100, 116, 139);
  doc.text(settings.receipt_footer || 'Merci de votre confiance !', 105, 282, { align: 'center' });

  addReceiptPdfWatermark(doc, logo, settings);
  doc.save(`${sale.sale_number}-A4.pdf`);
}

export async function exportMobileMoneyReceiptPdf(params: {
  tenant: Tenant;
  settings: TenantSettings;
  transaction: MobileMoneyTransaction;
  format?: '58mm' | '80mm' | 'a4';
}): Promise<void> {
  const { tenant, settings, transaction, format = '80mm' } = params;
  const logo = await loadImageForPdf(tenant.logo_url);
  const providerLabel = MOBILE_MONEY_PROVIDER_LABELS[transaction.provider];
  const txTypeLabel = MOBILE_MONEY_TX_LABELS[transaction.tx_type];

  const secBundle = buildReceiptSecurityBundle({
    docType: 'MOBILE_MONEY',
    ref: transaction.reference,
    tenantId: tenant.id,
    tenantName: tenant.name,
    total: transaction.total_amount,
    currency: settings.currency,
    createdAt: transaction.created_at,
    actor: transaction.cashier_name,
  });
  const qrDataUrl = await generateReceiptQrDataUrl(secBundle.verifyUrl).catch(() => null);

  if (format === 'a4') {
    const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    doc.setFillColor(7, 31, 73);
    doc.rect(0, 0, 210, 36, 'F');

    let textStartX = 14;
    if (logo) {
      try {
        doc.setFillColor(255, 255, 255);
        doc.roundedRect(14, 6, 24, 24, 3, 3, 'F');
        const ratio = Math.min(20 / logo.width, 20 / logo.height);
        const drawW = logo.width * ratio;
        const drawH = logo.height * ratio;
        doc.addImage(
          logo.dataUrl,
          logo.format,
          14 + (24 - drawW) / 2,
          6 + (24 - drawH) / 2,
          drawW,
          drawH
        );
        textStartX = 44;
      } catch {
        textStartX = 14;
      }
    }

    doc.setTextColor(255, 255, 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(17);
    doc.text(tenant.name.toUpperCase(), textStartX, 15);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10);
    doc.text(`Bordereau ${providerLabel} — ${txTypeLabel}`, textStartX, 22);
    doc.text(`Réf : ${transaction.reference}`, textStartX, 28);

    let y = 50;
    doc.setTextColor(7, 31, 73);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(13);
    doc.text('Détails de la Transaction Mobile Money', 14, y);
    y += 10;

    const rows: [string, string][] = [
      ['Référence', transaction.reference],
      ['Date & Heure', formatDateTime(transaction.created_at, settings.date_format)],
      ['Service', providerLabel],
      ['Type d’opération', txTypeLabel],
      ['Numéro client', transaction.phone_number],
      ['Montant principal', formatCurrency(transaction.amount, settings.currency)],
      ['Frais de transaction', formatCurrency(transaction.fee, settings.currency)],
      ['Total opération', formatCurrency(transaction.total_amount, settings.currency)],
      ['Caissier', transaction.cashier_name],
      ['Statut', transaction.status === 'cancelled' ? 'Annulée' : 'Confirmée'],
    ];
    if (transaction.notes) {
      rows.push(['Notes', transaction.notes]);
    }

    doc.setFontSize(10.5);
    for (const [label, value] of rows) {
      doc.setFont('helvetica', 'normal');
      doc.setTextColor(90, 105, 130);
      doc.text(label, 14, y);
      doc.setFont('helvetica', 'bold');
      doc.setTextColor(7, 31, 73);
      doc.text(value, 196, y, { align: 'right' });
      doc.setDrawColor(230, 236, 245);
      doc.line(14, y + 3, 196, y + 3);
      y += 9;
    }

    y += 6;
    doc.setDrawColor(203, 213, 225);
    doc.setFillColor(248, 250, 252);
    doc.roundedRect(14, y, 182, 32, 2.5, 2.5, 'FD');
    if (qrDataUrl) {
      try {
        doc.addImage(qrDataUrl, 'PNG', 18, y + 3, 26, 26);
      } catch {
        // ignore
      }
    }
    doc.setTextColor(7, 31, 73);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.text('CERTIFICAT ANTI-FALSIFICATION POS_TECH', 50, y + 10);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(71, 85, 105);
    doc.text(`Sceau : ${secBundle.signatureCode} · Réf : ${transaction.reference}`, 50, y + 16.5);
    doc.text("Scannez ce QR pour vérifier l'authenticité du bordereau.", 50, y + 22.5);

    y += 42;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(120, 130, 145);
    doc.text(
      `${tenant.address ? `${tenant.address}${tenant.city ? ', ' + tenant.city : ''} · ` : ''}${tenant.phone || ''}`,
      105,
      y,
      { align: 'center' }
    );
    doc.save(`${transaction.reference}-A4.pdf`);
    return;
  }

  const widthMm = format === '58mm' ? 58 : 80;
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: [widthMm, (logo ? 140 : 122) + (qrDataUrl ? 30 : 8)],
  });

  const margin = 4;
  const contentW = widthMm - margin * 2;
  const centerX = widthMm / 2;
  let y = 6;

  if (logo) {
    try {
      const maxW = format === '58mm' ? 20 : 26;
      const maxH = 14;
      const ratio = Math.min(maxW / logo.width, maxH / logo.height);
      const drawW = logo.width * ratio;
      const drawH = logo.height * ratio;
      doc.addImage(logo.dataUrl, logo.format, centerX - drawW / 2, y, drawW, drawH);
      y += drawH + 3.5;
    } catch {
      // Fallback sans logo
    }
  }

  doc.setTextColor(0, 0, 0);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(format === '58mm' ? 9.5 : 11);
  doc.text(tenant.name.toUpperCase(), centerX, y, { align: 'center', maxWidth: contentW });
  y += 4.5;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  if (tenant.phone) {
    doc.text(`Tél : ${tenant.phone}`, centerX, y, { align: 'center' });
    y += 3.5;
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.text(`REÇU ${providerLabel.toUpperCase()} · ${txTypeLabel.toUpperCase()}`, centerX, y, {
    align: 'center',
  });
  y += 4;

  doc.setLineWidth(0.2);
  doc.setLineDashPattern([1, 1], 0);
  doc.line(margin, y, widthMm - margin, y);
  y += 4;

  const row = (label: string, val: string, bold = false) => {
    doc.setFont('helvetica', bold ? 'bold' : 'normal');
    doc.setFontSize(bold ? (format === '58mm' ? 8.5 : 9.5) : 7.5);
    doc.text(label, margin, y);
    doc.text(val, widthMm - margin, y, { align: 'right' });
    y += bold ? 4.8 : 3.8;
  };

  row('Référence', transaction.reference);
  row('Date', formatDateTime(transaction.created_at, settings.date_format));
  row('Service', providerLabel);
  row('Opération', txTypeLabel);
  row('Numéro', transaction.phone_number);
  row('Caissier', transaction.cashier_name);

  doc.line(margin, y, widthMm - margin, y);
  y += 4;

  row('Montant', formatCurrency(transaction.amount, settings.currency));
  row('Frais', formatCurrency(transaction.fee, settings.currency));
  row('TOTAL', formatCurrency(transaction.total_amount, settings.currency), true);

  if (transaction.status === 'cancelled') {
    row('STATUT', 'ANNULÉE', true);
  }

  doc.line(margin, y, widthMm - margin, y);
  y += 3.5;

  if (qrDataUrl) {
    const qrSize = format === '58mm' ? 19 : 23;
    try {
      doc.addImage(qrDataUrl, 'PNG', centerX - qrSize / 2, y, qrSize, qrSize);
      y += qrSize + 2.5;
    } catch {
      // ignore
    }
  }
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(6.6);
  doc.text(`Sceau sécurité : ${secBundle.signatureCode}`, centerX, y, { align: 'center' });
  y += 3.5;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.2);
  doc.text(settings.receipt_footer || 'Merci de votre confiance !', centerX, y, {
    align: 'center',
    maxWidth: contentW,
  });

  doc.save(`${transaction.reference}-${format}.pdf`);
}
