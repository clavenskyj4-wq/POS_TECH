import React, { useEffect, useMemo, useState } from 'react';
import { Printer, FileDown, CheckCircle2, Minimize2, ShieldCheck, ShoppingCart } from 'lucide-react';
import { Modal } from '../common/Modal';
import {
  exportSaleReceiptA4Pdf,
  exportThermalReceiptPdf,
  PAYMENT_METHOD_LABELS,
} from '../../services/receiptService';
import { formatCurrency, formatDateTime } from '../../utils/formatters';
import {
  buildReceiptSecurityBundle,
  escapeHtmlForPrint,
  generateReceiptQrDataUrl,
  isSafePrintImageSrc,
  printHtmlViaHiddenFrame,
} from '../../utils/receiptSecurity';
import type { Payment, Sale, SaleItem, Tenant, TenantSettings } from '../../types/database';

type ReceiptPaperFormat = '58mm' | '80mm' | 'a4';

interface ThermalReceiptModalProps {
  isOpen: boolean;
  onClose: () => void;
  onNewSale?: () => void;
  onMinimize?: () => void;
  tenant: Tenant;
  settings: TenantSettings;
  sale: Sale | null;
  items: SaleItem[];
  payments: Payment[];
}

export const ThermalReceiptModal: React.FC<ThermalReceiptModalProps> = ({
  isOpen,
  onClose,
  onNewSale,
  onMinimize,
  tenant,
  settings,
  sale,
  items,
  payments,
}) => {
  const [paperFormat, setPaperFormat] = useState<ReceiptPaperFormat>(settings.receipt_width || '80mm');
  const [isExporting, setIsExporting] = useState(false);
  const [qrDataUrl, setQrDataUrl] = useState<string>('');

  const secBundle = useMemo(() => {
    if (!sale) return null;
    return buildReceiptSecurityBundle({
      docType: 'SALE',
      ref: sale.sale_number,
      tenantId: tenant.id,
      tenantName: tenant.name,
      total: sale.total,
      currency: settings.currency,
      createdAt: sale.created_at,
      actor: sale.cashier_name,
    });
  }, [sale, tenant.id, tenant.name, settings.currency]);

  useEffect(() => {
    let active = true;
    if (!secBundle || settings.document_show_qr !== true) {
      setQrDataUrl('');
      return;
    }
    generateReceiptQrDataUrl(secBundle.verifyUrl)
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {
        if (active) setQrDataUrl('');
      });
    return () => {
      active = false;
    };
  }, [secBundle, settings.document_show_qr]);

  if (!sale || !secBundle) return null;

  const handlePrint = async () => {
    const e = escapeHtmlForPrint;
    const logoHtml = isSafePrintImageSrc(tenant.logo_url)
      ? `<img src="${e(tenant.logo_url!.trim())}" alt="${e(tenant.name)}" style="max-height:54px;max-width:140px;object-fit:contain;margin:0 auto 6px;display:block;" />`
      : '';
    const qrHtml = settings.document_show_qr === true && isSafePrintImageSrc(qrDataUrl)
      ? `<img src="${e(qrDataUrl)}" alt="QR Sécurité" style="width:${
          paperFormat === 'a4' ? '92px' : paperFormat === '58mm' ? '82px' : '94px'
        };height:${
          paperFormat === 'a4' ? '92px' : paperFormat === '58mm' ? '82px' : '94px'
        };margin:0 auto;display:block;" />`
      : '';

    const creditAmount = sale.total > sale.paid_amount + 0.01 ? sale.total - sale.paid_amount : 0;

    if (paperFormat === 'a4') {
      const itemsRows = items
        .map(
          (item) => `
          <tr>
            <td style="padding:8px;border-bottom:1px solid #e2e8f0;font-weight:600;color:#071F49;">${e(item.product_name)}</td>
            <td style="padding:8px;border-bottom:1px solid #e2e8f0;text-align:right;">${e(item.quantity)}</td>
            <td style="padding:8px;border-bottom:1px solid #e2e8f0;text-align:right;">${e(
              formatCurrency(item.unit_price, settings.currency)
            )}</td>
            <td style="padding:8px;border-bottom:1px solid #e2e8f0;text-align:right;font-weight:700;">${e(
              formatCurrency(item.line_total, settings.currency)
            )}</td>
          </tr>`
        )
        .join('');

      const htmlA4 = `<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="utf-8" />
<title>Facture ${e(sale.sale_number)}</title>
<link href="https://fonts.googleapis.com/css2?family=Poppins:wght@400;500;600;700;800&display=swap" rel="stylesheet" />
<style>
  @page { size: A4; margin: 14mm; }
  body { font-family: 'Poppins', Arial, Helvetica, sans-serif; color: #0f172a; margin: 0; font-size: 12px; }
  .banner { background:#071F49; color:#fff; padding:16px 20px; border-radius:10px; display:flex; justify-content:space-between; align-items:center; gap:16px; }
  .meta { margin-top:14px; background:#f8fafc; border:1px solid #e2e8f0; border-radius:10px; padding:12px 16px; display:flex; justify-content:space-between; }
  table { width:100%; border-collapse:collapse; margin-top:14px; }
  th { background:#071F49; color:#fff; padding:8px; font-size:11px; text-align:left; text-transform:uppercase; }
  .bottom { margin-top:18px; display:flex; justify-content:space-between; gap:16px; align-items:flex-start; }
  .qr-box { border:1px solid #cbd5e1; background:#f8fafc; border-radius:10px; padding:12px; display:flex; gap:12px; align-items:center; max-width:56%; }
  .totals { min-width:240px; border:1px solid #e2e8f0; border-radius:10px; padding:12px; }
  .tot-row { display:flex; justify-content:space-between; margin-bottom:5px; }
  .tot-grand { border-top:2px solid #071F49; padding-top:6px; margin-top:6px; font-size:15px; font-weight:800; color:#071F49; }
</style>
</head>
<body>
  <div class="banner">
    <div style="display:flex;align-items:center;gap:12px;">
      ${logoHtml ? `<div style="background:#fff;padding:4px;border-radius:8px;">${logoHtml}</div>` : ''}
      <div>
        <div style="font-size:18px;font-weight:800;">${e(tenant.name.toUpperCase())}</div>
        <div style="font-size:11px;color:#bfdbfe;">${e(
          [tenant.address, tenant.city, tenant.phone].filter(Boolean).join(' · ')
        )}</div>
      </div>
    </div>
    <div style="text-align:right;">
      <div style="font-size:15px;font-weight:800;">FACTURE / REÇU A4</div>
      <div style="font-size:11px;color:#bfdbfe;">${e(sale.sale_number)}</div>
      <div style="font-size:10px;color:#cbd5e1;">${e(formatDateTime(sale.created_at, settings.date_format))}</div>
    </div>
  </div>
  <div class="meta">
    <div>
      <div><strong>Client :</strong> ${e(sale.customer_name || 'Client comptoir')}</div>
      <div style="margin-top:3px;"><strong>Caissier :</strong> ${e(sale.cashier_name)}${sale.store_name ? ` · <strong>Magasin :</strong> ${e(sale.store_name)}` : ''}</div>
    </div>
    <div style="text-align:right;">
      <div><strong>Paiement :</strong> ${e(PAYMENT_METHOD_LABELS[sale.payment_method] || sale.payment_method)}</div>
      <div style="margin-top:3px;font-family:monospace;color:#0875F9;"><strong>Sceau :</strong> ${e(secBundle.signatureCode)}</div>
    </div>
  </div>
  <table>
    <thead>
      <tr>
        <th>Article</th>
        <th style="text-align:right;">Qté</th>
        <th style="text-align:right;">P.U.</th>
        <th style="text-align:right;">Total</th>
      </tr>
    </thead>
    <tbody>${itemsRows}</tbody>
  </table>
  <div class="bottom">
    <div class="qr-box">
      ${qrHtml}
      <div style="font-size:10.5px;">
        <div style="font-weight:800;color:#071F49;">CERTIFICAT ANTI-FALSIFICATION</div>
        <div style="margin-top:4px;">N° : <strong>${e(sale.sale_number)}</strong></div>
        <div>Signature : <strong style="font-family:monospace;">${e(secBundle.signatureCode)}</strong></div>
        ${
          settings.document_show_qr === true
            ? `<div style="margin-top:4px;color:#475569;">Scannez le code QR pour vérifier l'authenticité de cette facture.</div>`
            : ''
        }
      </div>
    </div>
    <div class="totals">
      <div class="tot-row"><span>Sous-total</span><span>${e(formatCurrency(sale.subtotal, settings.currency))}</span></div>
      ${
        sale.promo_discount_amount && sale.promo_discount_amount > 0
          ? `<div class="tot-row" style="color:#059669;font-weight:700;"><span>Économies promo</span><span>-${e(
              formatCurrency(sale.promo_discount_amount, settings.currency)
            )}</span></div>`
          : ''
      }
      ${
        sale.discount_amount > 0
          ? `<div class="tot-row"><span>Remise</span><span>-${e(
              formatCurrency(sale.discount_amount, settings.currency)
            )}</span></div>`
          : ''
      }
      ${
        sale.loyalty_discount_amount && sale.loyalty_discount_amount > 0
          ? `<div class="tot-row" style="color:#4F46E5;font-weight:700;"><span>Fidélité (${e(
              sale.loyalty_points_redeemed || 0
            )} pts)</span><span>-${e(
              formatCurrency(sale.loyalty_discount_amount, settings.currency)
            )}</span></div>`
          : ''
      }
      <div class="tot-row"><span>TVA (${e(settings.tax_rate)}%)</span><span>${e(
        formatCurrency(sale.tax_amount, settings.currency)
      )}</span></div>
      <div class="tot-row tot-grand"><span>TOTAL TTC</span><span>${e(formatCurrency(sale.total, settings.currency))}</span></div>
      <div class="tot-row"><span>Montant reçu</span><span>${e(formatCurrency(sale.paid_amount, settings.currency))}</span></div>
      ${
        creditAmount > 0
          ? `<div class="tot-row" style="font-weight:700;color:#7042DB;"><span>Porté au crédit</span><span>${e(
              formatCurrency(creditAmount, settings.currency)
            )}</span></div>`
          : ''
      }
      ${
        sale.change_amount > 0
          ? `<div class="tot-row" style="font-weight:700;"><span>Monnaie rendue</span><span>${e(
              formatCurrency(sale.change_amount, settings.currency)
            )}</span></div>`
          : ''
      }
      ${
        sale.loyalty_points_earned && sale.loyalty_points_earned > 0
          ? `<div class="tot-row" style="color:#0875F9;font-weight:700;"><span>Points gagnés</span><span>+${e(
              sale.loyalty_points_earned
            )} pts</span></div>`
          : ''
      }
    </div>
  </div>
  <p style="text-align:center;font-size:11px;color:#64748b;margin-top:22px;">${e(
    settings.receipt_footer || 'Merci de votre visite !'
  )}</p>
</body>
</html>`;
      await printHtmlViaHiddenFrame(htmlA4);
      return;
    }

    const mmWidth = paperFormat === '58mm' ? '58mm' : '80mm';
    const itemsThermalHtml = items
      .map(
        (item) => `
      <div style="margin-bottom:6px;">
        <div style="display:flex;justify-content:space-between;gap:6px;line-height:1.4;">
          <span style="font-weight:700;color:#000;">${e(item.product_name)}</span>
          <span style="font-weight:800;white-space:nowrap;color:#000;">${e(
            formatCurrency(item.line_total, settings.currency)
          )}</span>
        </div>
        <div style="font-size:${paperFormat === '58mm' ? '10.5px' : '11px'};font-weight:600;color:#000;">${e(item.quantity)} x ${e(
          formatCurrency(item.unit_price, settings.currency)
        )}</div>
      </div>`
      )
      .join('');

    const htmlThermal = `<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="utf-8" />
<title>Ticket ${e(sale.sale_number)}</title>
<style>
  @page { size: ${mmWidth} auto; margin: 2mm; }
  body { font-family: 'Courier New', Courier, monospace; color: #000; width: ${mmWidth}; margin: 0 auto; padding: 6px; font-size: ${
      paperFormat === '58mm' ? '11.5px' : '12.5px'
    }; line-height: 1.45; }
  .sep { border-top: 1.5px dashed #000; margin: 8px 0; }
  .row { display:flex; justify-content:space-between; gap:6px; margin-bottom:3px; font-weight:600; }
</style>
</head>
<body>
  <div style="text-align:center;">
    ${logoHtml}
    <div style="font-weight:800;font-size:14.5px;color:#000;">${e(tenant.name.toUpperCase())}</div>
    ${tenant.address ? `<div style="font-size:11px;font-weight:600;color:#000;">${e(tenant.address)}${tenant.city ? `, ${e(tenant.city)}` : ''}</div>` : ''}
    ${tenant.phone ? `<div style="font-size:11px;font-weight:600;color:#000;">Tél : ${e(tenant.phone)}</div>` : ''}
    ${settings.receipt_header ? `<div style="font-size:11px;font-weight:700;margin-top:3px;color:#000;">${e(settings.receipt_header)}</div>` : ''}
  </div>
  <div class="sep"></div>
  <div class="row"><span>Facture :</span><strong>${e(sale.sale_number)}</strong></div>
  <div class="row"><span>Date :</span><span>${e(formatDateTime(sale.created_at, settings.date_format))}</span></div>
  ${sale.store_name ? `<div class="row"><span>Magasin :</span><span>${e(sale.store_name)}</span></div>` : ''}
  <div class="row"><span>Caissier :</span><span>${e(sale.cashier_name)}</span></div>
  ${sale.customer_name ? `<div class="row"><span>Client :</span><span>${e(sale.customer_name)}</span></div>` : ''}
  <div class="sep"></div>
  ${itemsThermalHtml}
  <div class="sep"></div>
  <div class="row"><span>Sous-total</span><span>${e(formatCurrency(sale.subtotal, settings.currency))}</span></div>
  ${
    sale.promo_discount_amount && sale.promo_discount_amount > 0
      ? `<div class="row"><strong>Économies promo</strong><strong>-${e(
          formatCurrency(sale.promo_discount_amount, settings.currency)
        )}</strong></div>`
      : ''
  }
  ${
    sale.discount_amount > 0
      ? `<div class="row"><span>Remise</span><span>-${e(formatCurrency(sale.discount_amount, settings.currency))}</span></div>`
      : ''
  }
  ${
    sale.loyalty_discount_amount && sale.loyalty_discount_amount > 0
      ? `<div class="row"><strong>Fidélité (${e(sale.loyalty_points_redeemed || 0)} pts)</strong><strong>-${e(
          formatCurrency(sale.loyalty_discount_amount, settings.currency)
        )}</strong></div>`
      : ''
  }
  <div class="row"><span>TVA (${e(settings.tax_rate)}%)</span><span>${e(formatCurrency(sale.tax_amount, settings.currency))}</span></div>
  <div class="row" style="font-size:13px;font-weight:800;border-top:1px solid #000;padding-top:3px;"><span>TOTAL</span><span>${e(
    formatCurrency(sale.total, settings.currency)
  )}</span></div>
  <div class="sep"></div>
  <div class="row"><span>Paiement :</span><strong>${e(PAYMENT_METHOD_LABELS[sale.payment_method] || sale.payment_method)}</strong></div>
  <div class="row"><span>Reçu :</span><span>${e(formatCurrency(sale.paid_amount, settings.currency))}</span></div>
  ${
    creditAmount > 0
      ? `<div class="row"><strong>Porté au crédit :</strong><strong>${e(
          formatCurrency(creditAmount, settings.currency)
        )}</strong></div>`
      : ''
  }
  ${
    sale.change_amount > 0
      ? `<div class="row"><strong>Monnaie :</strong><strong>${e(
          formatCurrency(sale.change_amount, settings.currency)
        )}</strong></div>`
      : ''
  }
  ${
    sale.loyalty_points_earned && sale.loyalty_points_earned > 0
      ? `<div class="row"><strong>Points gagnés :</strong><strong>+${e(sale.loyalty_points_earned)} pts</strong></div>`
      : ''
  }
  <div class="sep"></div>
  <div style="text-align:center;">
    ${qrHtml}
    <div style="font-size:10.5px;font-weight:800;margin-top:4px;color:#000;">Sceau : ${e(secBundle.signatureCode)}</div>
    ${
      settings.document_show_qr === true
        ? '<div style="font-size:10px;font-weight:600;color:#000;">Scannez le QR pour vérifier l’authenticité</div>'
        : ''
    }
    <div style="font-size:11px;font-weight:700;margin-top:6px;color:#000;">${e(settings.receipt_footer || 'Merci de votre visite !')}</div>
  </div>
</body>
</html>`;
    await printHtmlViaHiddenFrame(htmlThermal);
  };

  const handleDownloadPdf = async () => {
    setIsExporting(true);
    try {
      if (paperFormat === 'a4') {
        await exportSaleReceiptA4Pdf({
          tenant,
          settings,
          sale,
          items,
          payments,
        });
      } else {
        await exportThermalReceiptPdf({
          tenant,
          settings,
          sale,
          items,
          payments,
          paperWidth: paperFormat,
        });
      }
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      closeOnBackdrop={false}
      title="Aperçu & Impression du Reçu Certifié"
      subtitle={`Facture ${sale.sale_number} · Sceau ${secBundle.signatureCode}`}
      size={paperFormat === 'a4' ? 'lg' : 'md'}
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-50 p-3 rounded-xl border border-slate-200">
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold text-slate-600">Format :</span>
            <div className="flex bg-white rounded-lg p-0.5 border border-slate-200">
              {([
                { id: '58mm', label: '58mm' },
                { id: '80mm', label: '80mm' },
                { id: 'a4', label: 'A4' },
              ] as const).map((w) => (
                <button
                  key={w.id}
                  type="button"
                  title={`Afficher le reçu au format ${w.label}`}
                  onClick={() => setPaperFormat(w.id)}
                  className={`px-3 py-1 rounded-md text-xs font-bold transition-colors ${
                    paperFormat === w.id ? 'bg-[#0875F9] text-white' : 'text-slate-600 hover:text-[#071F49]'
                  }`}
                >
                  {w.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {onNewSale && (
              <button
                type="button"
                onClick={onNewSale}
                title="Fermer le reçu et commencer une nouvelle vente au POS"
                className="flex items-center gap-1.5 rounded-lg bg-[#10B981] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#059669]"
              >
                <ShoppingCart className="h-3.5 w-3.5" />
                Nouvelle vente
              </button>
            )}
            {onMinimize && (
              <button
                type="button"
                onClick={onMinimize}
                title="Réduire la fiche et la conserver visible pendant que vous naviguez"
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-[#071F49] hover:bg-slate-50"
              >
                <Minimize2 className="w-3.5 h-3.5" />
                Réduire
              </button>
            )}
            <button
              type="button"
              disabled={isExporting}
              onClick={handleDownloadPdf}
              title={`Télécharger le reçu au format ${paperFormat.toUpperCase()} PDF`}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-[#071F49] hover:bg-slate-50 disabled:opacity-60"
            >
              <FileDown className="w-3.5 h-3.5" />
              {isExporting ? 'Génération...' : `PDF ${paperFormat.toUpperCase()}`}
            </button>
            <button
              type="button"
              onClick={handlePrint}
              title={`Imprimer le reçu au format ${paperFormat.toUpperCase()}`}
              className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#0875F9] text-xs font-semibold text-white hover:bg-[#0662D4]"
            >
              <Printer className="w-3.5 h-3.5" />
              Imprimer
            </button>
          </div>
        </div>

        {/* Receipt Preview */}
        <div className="flex justify-center bg-slate-100 p-4 rounded-xl border border-slate-200 overflow-x-auto">
          {paperFormat === 'a4' ? (
            <div className="no-dark-surface bg-white text-[#0f172a] shadow-md border border-slate-300 rounded-xl w-full max-w-[680px] p-6 space-y-4 text-[13px] leading-relaxed">
              <div className="bg-[#071F49] text-white rounded-xl p-4 flex items-center justify-between gap-4">
                <div className="flex items-center gap-3">
                  {tenant.logo_url && (
                    <img
                      src={tenant.logo_url}
                      alt={tenant.name}
                      className="w-12 h-12 rounded-lg bg-white p-1 object-contain"
                    />
                  )}
                  <div>
                    <p className="font-extrabold text-base uppercase">{tenant.name}</p>
                    <p className="text-xs text-blue-100">
                      {[tenant.address, tenant.city, tenant.phone].filter(Boolean).join(' · ')}
                    </p>
                  </div>
                </div>
                <div className="text-right">
                  <p className="font-extrabold text-sm">FACTURE A4</p>
                  <p className="font-mono text-xs text-blue-100 font-bold">{sale.sale_number}</p>
                  <p className="text-[11px] text-slate-200">{formatDateTime(sale.created_at, settings.date_format)}</p>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3 bg-slate-50 border border-slate-300 rounded-xl p-3.5 text-xs">
                <div className="space-y-1">
                  <p><span className="text-slate-700 font-semibold">Client :</span> <strong className="text-[#071F49]">{sale.customer_name || 'Client comptoir'}</strong></p>
                  <p>
                    <span className="text-slate-700 font-semibold">Caissier :</span> <strong className="text-[#071F49]">{sale.cashier_name}</strong>
                    {sale.store_name && <span className="text-slate-700"> · {sale.store_name}</span>}
                  </p>
                </div>
                <div className="text-right space-y-1">
                  <p><span className="text-slate-700 font-semibold">Mode :</span> <strong className="text-[#071F49]">{PAYMENT_METHOD_LABELS[sale.payment_method] || sale.payment_method}</strong></p>
                  <p className="font-mono text-xs text-[#044FC1]">Sceau : <strong>{secBundle.signatureCode}</strong></p>
                </div>
              </div>

              <table className="w-full text-left border-collapse text-[13px]">
                <thead>
                  <tr className="bg-[#071F49] text-white text-xs">
                    <th className="py-2.5 px-3 rounded-tl-lg">Article</th>
                    <th className="py-2.5 px-3 text-right">Qté</th>
                    <th className="py-2.5 px-3 text-right">P.U.</th>
                    <th className="py-2.5 px-3 text-right rounded-tr-lg">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {items.map((item) => (
                    <tr key={item.id}>
                      <td className="py-2.5 px-3 font-semibold text-[#071F49]">{item.product_name}</td>
                      <td className="py-2.5 px-3 text-right tabular-nums text-slate-900 font-medium">{item.quantity}</td>
                      <td className="py-2.5 px-3 text-right tabular-nums text-slate-900 font-medium">
                        {formatCurrency(item.unit_price, settings.currency)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-bold tabular-nums text-[#071F49]">
                        {formatCurrency(item.line_total, settings.currency)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>

              <div className="flex flex-col sm:flex-row justify-between gap-4 pt-2">
                <div className="flex items-center gap-3 rounded-xl border border-slate-300 bg-slate-50 p-3.5 flex-1">
                  {qrDataUrl && (
                    <img src={qrDataUrl} alt="QR Code Sécurité" className="w-20 h-20 rounded bg-white p-1 border border-slate-300 shrink-0" />
                  )}
                  <div className="text-xs space-y-1">
                    <p className="font-extrabold text-[#071F49] flex items-center gap-1">
                      <ShieldCheck className="w-4 h-4 text-[#10B981]" />
                      Certificat Anti-Falsification
                    </p>
                    <p className="font-mono text-xs text-[#044FC1] font-bold">{secBundle.signatureCode}</p>
                    <p className="text-slate-700 leading-snug">
                      Scannez ce QR Code pour authentifier cette facture POS_TECH.
                    </p>
                  </div>
                </div>

                <div className="w-full sm:w-68 rounded-xl border border-slate-300 p-3.5 space-y-1.5 text-xs">
                  <div className="flex justify-between">
                    <span className="text-slate-700 font-medium">Sous-total</span>
                    <span className="tabular-nums font-semibold text-slate-900">{formatCurrency(sale.subtotal, settings.currency)}</span>
                  </div>
                  {sale.promo_discount_amount && sale.promo_discount_amount > 0 ? (
                    <div className="flex justify-between text-[#047857] font-bold">
                      <span>Économies promo</span>
                      <span className="tabular-nums">-{formatCurrency(sale.promo_discount_amount, settings.currency)}</span>
                    </div>
                  ) : null}
                  {sale.discount_amount > 0 && (
                    <div className="flex justify-between">
                      <span className="text-slate-700 font-medium">Remise</span>
                      <span className="tabular-nums font-semibold text-slate-900">-{formatCurrency(sale.discount_amount, settings.currency)}</span>
                    </div>
                  )}
                  {sale.loyalty_discount_amount && sale.loyalty_discount_amount > 0 ? (
                    <div className="flex justify-between text-indigo-700 font-bold">
                      <span>Fidélité ({sale.loyalty_points_redeemed || 0} pts)</span>
                      <span className="tabular-nums">-{formatCurrency(sale.loyalty_discount_amount, settings.currency)}</span>
                    </div>
                  ) : null}
                  <div className="flex justify-between">
                    <span className="text-slate-700 font-medium">TVA ({settings.tax_rate}%)</span>
                    <span className="tabular-nums font-semibold text-slate-900">{formatCurrency(sale.tax_amount, settings.currency)}</span>
                  </div>
                  <div className="flex justify-between font-extrabold text-sm text-[#071F49] pt-1.5 border-t border-slate-300">
                    <span>TOTAL TTC</span>
                    <span className="tabular-nums">{formatCurrency(sale.total, settings.currency)}</span>
                  </div>
                  <div className="flex justify-between text-xs">
                    <span className="text-slate-700 font-medium">Reçu</span>
                    <span className="tabular-nums font-bold text-slate-900">{formatCurrency(sale.paid_amount, settings.currency)}</span>
                  </div>
                  {sale.total > sale.paid_amount + 0.01 && (
                    <div className="flex justify-between text-xs font-bold text-[#7042DB]">
                      <span>Crédit</span>
                      <span className="tabular-nums">{formatCurrency(sale.total - sale.paid_amount, settings.currency)}</span>
                    </div>
                  )}
                  {sale.change_amount > 0 && (
                    <div className="flex justify-between text-xs font-bold text-slate-900">
                      <span>Monnaie</span>
                      <span className="tabular-nums">{formatCurrency(sale.change_amount, settings.currency)}</span>
                    </div>
                  )}
                  {sale.loyalty_points_earned && sale.loyalty_points_earned > 0 ? (
                    <div className="flex justify-between text-xs font-bold text-[#044FC1]">
                      <span>Points gagnés</span>
                      <span className="tabular-nums">+{sale.loyalty_points_earned} pts</span>
                    </div>
                  ) : null}
                </div>
              </div>
            </div>
          ) : (
            <div
              id="thermal-receipt-print"
              className={`no-dark-surface bg-white text-black shadow-md border-2 border-slate-400 p-4 font-mono text-[12.5px] leading-relaxed ${
                paperFormat === '58mm' ? 'w-[268px] receipt-58mm' : 'w-[356px] receipt-80mm'
              }`}
            >
              <div className="text-center border-b-2 border-dashed border-slate-800 pb-3 mb-3">
                {tenant.logo_url && (
                  <img
                    src={tenant.logo_url}
                    alt={tenant.name}
                    className="max-h-12 max-w-[140px] object-contain mx-auto mb-1.5"
                  />
                )}
                <p className="font-extrabold text-[15px] tracking-tight uppercase text-black">{tenant.name}</p>
                {tenant.address && (
                  <p className="text-[11.5px] font-medium text-black break-words">
                    {tenant.address}
                    {tenant.city ? `, ${tenant.city}` : ''}
                  </p>
                )}
                {tenant.phone && <p className="text-[11.5px] font-medium text-black">Tél : {tenant.phone}</p>}
                {settings.receipt_header && (
                  <p className="text-[11.5px] font-bold mt-1 text-black">{settings.receipt_header}</p>
                )}
              </div>

              <div className="space-y-1 text-[11.5px] text-black border-b-2 border-dashed border-slate-800 pb-2.5 mb-2.5">
                <div className="flex justify-between gap-2">
                  <span className="font-semibold">Facture :</span>
                  <span className="font-extrabold text-right break-all">{sale.sale_number}</span>
                </div>
                <div className="flex justify-between">
                  <span className="font-semibold">Date :</span>
                  <span className="font-medium">{formatDateTime(sale.created_at, settings.date_format)}</span>
                </div>
                {sale.store_name && (
                  <div className="flex justify-between">
                    <span className="font-semibold">Magasin :</span>
                    <span className="font-medium">{sale.store_name}</span>
                  </div>
                )}
                <div className="flex justify-between">
                  <span className="font-semibold">Caissier :</span>
                  <span className="font-medium">{sale.cashier_name}</span>
                </div>
                {sale.customer_name && (
                  <div className="flex justify-between">
                    <span className="font-semibold">Client :</span>
                    <span className="font-medium">{sale.customer_name}</span>
                  </div>
                )}
              </div>

              <div className="border-b-2 border-dashed border-slate-800 pb-2.5 mb-2.5">
                <div className="flex justify-between font-extrabold text-[11.5px] text-black pb-1.5 border-b border-slate-800 mb-1.5">
                  <span>ARTICLE</span>
                  <span>TOTAL</span>
                </div>
                <div className="space-y-2">
                  {items.map((item) => (
                    <div key={item.id}>
                      <div className="flex justify-between gap-2 text-[12px] text-black">
                        <span className="font-bold break-words flex-1">{item.product_name}</span>
                        <span className="tabular-nums font-extrabold shrink-0">
                          {formatCurrency(item.line_total, settings.currency)}
                        </span>
                      </div>
                      <div className="text-[11px] font-semibold text-slate-900 tabular-nums">
                        {item.quantity} × {formatCurrency(item.unit_price, settings.currency)}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="space-y-1 text-[12px] text-black border-b-2 border-dashed border-slate-800 pb-2.5 mb-2.5">
                <div className="flex justify-between">
                  <span className="font-medium">Sous-total</span>
                  <span className="tabular-nums font-semibold">{formatCurrency(sale.subtotal, settings.currency)}</span>
                </div>
                {sale.promo_discount_amount && sale.promo_discount_amount > 0 ? (
                  <div className="flex justify-between font-bold">
                    <span>Économies promo</span>
                    <span className="tabular-nums">-{formatCurrency(sale.promo_discount_amount, settings.currency)}</span>
                  </div>
                ) : null}
                {sale.discount_amount > 0 && (
                  <div className="flex justify-between font-medium">
                    <span>Remise</span>
                    <span className="tabular-nums font-semibold">-{formatCurrency(sale.discount_amount, settings.currency)}</span>
                  </div>
                )}
                {sale.loyalty_discount_amount && sale.loyalty_discount_amount > 0 ? (
                  <div className="flex justify-between font-bold">
                    <span>Fidélité ({sale.loyalty_points_redeemed || 0} pts)</span>
                    <span className="tabular-nums">-{formatCurrency(sale.loyalty_discount_amount, settings.currency)}</span>
                  </div>
                ) : null}
                <div className="flex justify-between font-medium">
                  <span>TVA ({settings.tax_rate}%)</span>
                  <span className="tabular-nums font-semibold">{formatCurrency(sale.tax_amount, settings.currency)}</span>
                </div>
                <div className="flex justify-between font-extrabold text-sm pt-1.5 border-t-2 border-black text-black">
                  <span>TOTAL</span>
                  <span className="tabular-nums">{formatCurrency(sale.total, settings.currency)}</span>
                </div>
              </div>

              <div className="space-y-1 text-[11.5px] text-black border-b-2 border-dashed border-slate-800 pb-2.5 mb-2.5">
                <div className="flex justify-between">
                  <span className="font-medium">Paiement :</span>
                  <span className="font-bold">{PAYMENT_METHOD_LABELS[sale.payment_method] || sale.payment_method}</span>
                </div>
                {payments.map((p) => (
                  <div key={p.id} className="flex justify-between font-medium text-black">
                    <span>• {PAYMENT_METHOD_LABELS[p.method] || p.method}</span>
                    <span className="tabular-nums font-semibold">{formatCurrency(p.amount, settings.currency)}</span>
                  </div>
                ))}
                <div className="flex justify-between">
                  <span className="font-medium">Montant reçu :</span>
                  <span className="tabular-nums font-bold">{formatCurrency(sale.paid_amount, settings.currency)}</span>
                </div>
                {sale.total > sale.paid_amount + 0.01 && (
                  <div className="flex justify-between font-extrabold">
                    <span>Porté au crédit :</span>
                    <span className="tabular-nums">
                      {formatCurrency(sale.total - sale.paid_amount, settings.currency)}
                    </span>
                  </div>
                )}
                {sale.change_amount > 0 && (
                  <div className="flex justify-between font-extrabold">
                    <span>Monnaie rendue :</span>
                    <span className="tabular-nums">{formatCurrency(sale.change_amount, settings.currency)}</span>
                  </div>
                )}
                {sale.loyalty_points_earned && sale.loyalty_points_earned > 0 ? (
                  <div className="flex justify-between font-extrabold">
                    <span>Points gagnés :</span>
                    <span className="tabular-nums">+{sale.loyalty_points_earned} pts</span>
                  </div>
                ) : null}
              </div>

              {/* Anti-tamper QR Security Block */}
              <div className="text-center border-b-2 border-dashed border-slate-800 pb-2.5 mb-2.5">
                {qrDataUrl && (
                  <img
                    src={qrDataUrl}
                    alt="QR Code Anti-Falsification"
                    className="w-24 h-24 mx-auto my-1 border border-slate-800 p-0.5 bg-white"
                  />
                )}
                <p className="text-[11px] font-extrabold text-black">
                  Sceau sécurité : {secBundle.signatureCode}
                </p>
                <p className="text-[10.5px] font-semibold text-black">
                  Scannez le QR pour vérifier l&apos;authenticité
                </p>
              </div>

              <div className="text-center text-[11.5px] text-black pt-1">
                <p className="font-bold">{settings.receipt_footer}</p>
                <p className="text-[10.5px] mt-1 font-semibold text-slate-900">
                  {sale.synced ? 'Synchronisé' : 'Enregistré hors ligne'} · POS_TECH
                </p>
              </div>
            </div>
          )}
        </div>

        <div className="flex items-center justify-between pt-1">
          <span className="flex items-center gap-1.5 text-xs font-medium text-[#10B981]">
            <CheckCircle2 className="w-4 h-4" />
            Vente enregistrée · Fiche conservée jusqu&apos;à fermeture
          </span>
          <div className="flex items-center gap-2">
            {onMinimize && (
              <button
                type="button"
                onClick={onMinimize}
                title="Réduire sans fermer la fiche"
                className="px-3.5 py-2 rounded-xl border border-slate-300 text-xs font-semibold text-[#071F49] hover:bg-slate-50"
              >
                Réduire
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              title="Fermer définitivement cette fiche de vente"
              className="px-4 py-2 rounded-xl bg-[#071F49] text-white text-xs font-semibold hover:bg-[#0C2D66]"
            >
              Fermer / Terminer
            </button>
          </div>
        </div>
      </div>
    </Modal>
  );
};
