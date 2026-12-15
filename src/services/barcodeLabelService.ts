import JsBarcode from 'jsbarcode';
import { jsPDF } from 'jspdf';
import { formatCurrency, formatDate } from '../utils/formatters';
import { printHtmlViaHiddenFrame } from '../utils/receiptSecurity';
import type { Product } from '../types/database';

export type BarcodeLabelLayout = 'a4_3x8' | 'thermal_58x40';

export interface BarcodeLabelItem {
  product: Product;
  quantity: number;
}

export interface BarcodeLabelOptions {
  companyName: string;
  currency: string;
  dateFormat?: string;
  layout: BarcodeLabelLayout;
  showPrice: boolean;
  showSku: boolean;
  showExpiration: boolean;
  showCompanyName: boolean;
  items: BarcodeLabelItem[];
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function generateBarcodeSvgMarkup(value: string, height = 36): string {
  const code = (value || '000000').trim();
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  try {
    JsBarcode(svg, code, {
      format: /^\d{13}$/.test(code) ? 'EAN13' : 'CODE128',
      width: 1.35,
      height,
      displayValue: true,
      fontSize: 10,
      margin: 2,
      background: '#ffffff',
      lineColor: '#071F49',
    });
  } catch {
    try {
      JsBarcode(svg, code, {
        format: 'CODE128',
        width: 1.35,
        height,
        displayValue: true,
        fontSize: 10,
        margin: 2,
        background: '#ffffff',
        lineColor: '#071F49',
      });
    } catch {
      return `<div style="font-family:monospace;font-size:11px;font-weight:700;">${escapeHtml(code)}</div>`;
    }
  }
  svg.style.maxWidth = '100%';
  svg.style.height = 'auto';
  return svg.outerHTML;
}

function generateBarcodePngDataUrl(value: string, height = 44): string | null {
  const code = (value || '000000').trim();
  const canvas = document.createElement('canvas');
  try {
    JsBarcode(canvas, code, {
      format: /^\d{13}$/.test(code) ? 'EAN13' : 'CODE128',
      width: 1.8,
      height,
      displayValue: true,
      fontSize: 12,
      margin: 4,
      background: '#ffffff',
      lineColor: '#071F49',
    });
    return canvas.toDataURL('image/png');
  } catch {
    try {
      JsBarcode(canvas, code, {
        format: 'CODE128',
        width: 1.8,
        height,
        displayValue: true,
        fontSize: 12,
        margin: 4,
        background: '#ffffff',
        lineColor: '#071F49',
      });
      return canvas.toDataURL('image/png');
    } catch {
      return null;
    }
  }
}

function expandLabelItems(items: BarcodeLabelItem[], maxTotal = 600): Product[] {
  const out: Product[] = [];
  for (const entry of items) {
    const qty = Math.max(0, Math.min(200, Math.floor(entry.quantity || 0)));
    for (let i = 0; i < qty; i++) {
      out.push(entry.product);
      if (out.length >= maxTotal) return out;
    }
  }
  return out;
}

export async function printBarcodeLabels(options: BarcodeLabelOptions): Promise<number> {
  const labels = expandLabelItems(options.items);
  if (labels.length === 0) return 0;

  const svgCache = new Map<string, string>();
  for (const prod of labels) {
    const key = prod.barcode || prod.sku;
    if (!svgCache.has(key)) {
      svgCache.set(
        key,
        generateBarcodeSvgMarkup(key, options.layout === 'thermal_58x40' ? 34 : 36)
      );
    }
  }

  const cardsHtml = labels
    .map((prod) => {
      const code = prod.barcode || prod.sku;
      const svg = svgCache.get(code) || '';
      const expText =
        options.showExpiration && prod.expiration_date
          ? `Exp: ${formatDate(prod.expiration_date, options.dateFormat)}`
          : '';
      const skuText = options.showSku ? prod.sku : '';
      const metaLine = [skuText, expText].filter(Boolean).join(' · ');

      return `
        <div class="label-card">
          ${options.showCompanyName ? `<div class="company">${escapeHtml(options.companyName)}</div>` : ''}
          <div class="prod-name">${escapeHtml(prod.name)}</div>
          ${
            options.showPrice
              ? `<div class="price">${escapeHtml(formatCurrency(prod.sale_price, options.currency))}</div>`
              : ''
          }
          <div class="barcode-wrap">${svg}</div>
          ${metaLine ? `<div class="meta">${escapeHtml(metaLine)}</div>` : ''}
        </div>
      `;
    })
    .join('');

  const isThermal = options.layout === 'thermal_58x40';
  const html = `<!doctype html>
<html lang="fr">
<head>
  <meta charset="utf-8" />
  <title>Étiquettes Codes-Barres - ${escapeHtml(options.companyName)}</title>
  <link href="https://fonts.googleapis.com/css2?family=Poppins:wght@400;600;700;800&display=swap" rel="stylesheet" />
  <style>
    @page {
      size: ${isThermal ? '58mm 40mm' : 'A4 portrait'};
      margin: ${isThermal ? '2mm' : '8mm'};
    }
    * { box-sizing: border-box; font-family: 'Poppins', sans-serif; }
    body { margin: 0; color: #071F49; background: #fff; }
    .sheet {
      display: ${isThermal ? 'block' : 'grid'};
      ${isThermal ? '' : 'grid-template-columns: repeat(3, 1fr); gap: 4mm;'}
    }
    .label-card {
      border: 1px dashed #cbd5e1;
      border-radius: 6px;
      padding: ${isThermal ? '2.5mm' : '3mm 3.5mm'};
      text-align: center;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      break-inside: avoid;
      page-break-inside: avoid;
      ${isThermal ? 'width: 54mm; min-height: 36mm; page-break-after: always;' : 'min-height: 32mm;'}
    }
    .company { font-size: 8px; font-weight: 700; color: #64748b; text-transform: uppercase; letter-spacing: 0.04em; }
    .prod-name {
      font-size: ${isThermal ? '10px' : '10.5px'};
      font-weight: 700;
      color: #071F49;
      line-height: 1.2;
      margin-top: 1px;
      max-width: 100%;
      overflow: hidden;
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
    }
    .price { font-size: ${isThermal ? '13px' : '14px'}; font-weight: 800; color: #0875F9; margin: 2px 0; }
    .barcode-wrap { width: 100%; display: flex; justify-content: center; margin-top: 1px; }
    .meta { font-size: 8px; font-weight: 600; color: #64748b; margin-top: 2px; }
  </style>
</head>
<body>
  <div class="sheet">${cardsHtml}</div>
</body>
</html>`;

  await printHtmlViaHiddenFrame(html);
  return labels.length;
}

export async function exportBarcodeLabelsPdf(options: BarcodeLabelOptions): Promise<number> {
  const labels = expandLabelItems(options.items);
  if (labels.length === 0) return 0;

  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pngCache = new Map<string, string | null>();
  for (const prod of labels) {
    const key = prod.barcode || prod.sku;
    if (!pngCache.has(key)) {
      pngCache.set(key, generateBarcodePngDataUrl(key));
    }
  }

  const cols = 3;
  const rows = 8;
  const perPage = cols * rows;
  const marginX = 10;
  const marginY = 10;
  const gapX = 4;
  const gapY = 3;
  const cardW = (210 - marginX * 2 - gapX * (cols - 1)) / cols; // ~60.6mm
  const cardH = (297 - marginY * 2 - gapY * (rows - 1)) / rows; // ~32mm

  labels.forEach((prod, index) => {
    if (index > 0 && index % perPage === 0) {
      doc.addPage();
    }
    const pos = index % perPage;
    const col = pos % cols;
    const row = Math.floor(pos / cols);
    const x = marginX + col * (cardW + gapX);
    const y = marginY + row * (cardH + gapY);

    doc.setDrawColor(203, 213, 225);
    doc.setLineDashPattern([1, 1], 0);
    doc.roundedRect(x, y, cardW, cardH, 1.5, 1.5, 'S');
    doc.setLineDashPattern([], 0);

    let cursorY = y + 4.2;
    if (options.showCompanyName) {
      doc.setFontSize(6.5);
      doc.setTextColor(100, 116, 139);
      doc.text(options.companyName.slice(0, 28).toUpperCase(), x + cardW / 2, cursorY, {
        align: 'center',
      });
      cursorY += 3.5;
    }

    doc.setFontSize(8);
    doc.setTextColor(7, 31, 73);
    doc.text(prod.name.slice(0, 26), x + cardW / 2, cursorY, { align: 'center' });
    cursorY += 4;

    if (options.showPrice) {
      doc.setFontSize(10);
      doc.setTextColor(8, 117, 249);
      doc.text(formatCurrency(prod.sale_price, options.currency), x + cardW / 2, cursorY, {
        align: 'center',
      });
      cursorY += 2.5;
    }

    const code = prod.barcode || prod.sku;
    const png = pngCache.get(code);
    if (png) {
      const imgW = Math.min(46, cardW - 6);
      const imgH = 12;
      doc.addImage(png, 'PNG', x + (cardW - imgW) / 2, cursorY, imgW, imgH);
      cursorY += imgH + 2.5;
    }

    const expText =
      options.showExpiration && prod.expiration_date
        ? `Exp: ${formatDate(prod.expiration_date, options.dateFormat)}`
        : '';
    const skuText = options.showSku ? prod.sku : '';
    const meta = [skuText, expText].filter(Boolean).join(' · ');
    if (meta) {
      doc.setFontSize(6.5);
      doc.setTextColor(100, 116, 139);
      doc.text(meta.slice(0, 32), x + cardW / 2, y + cardH - 2, { align: 'center' });
    }
  });

  const stamp = new Date().toISOString().slice(0, 10);
  doc.save(`etiquettes-codes-barres-${stamp}.pdf`);
  return labels.length;
}
