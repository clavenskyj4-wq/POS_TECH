import JsBarcode from 'jsbarcode';
import { jsPDF } from 'jspdf';
import { formatCurrency, formatDate } from '../utils/formatters';
import { printHtmlViaHiddenFrame } from '../utils/receiptSecurity';
import { getReadableForeground, hexToRgb } from '../utils/colorTheme';
import {
  mergeProductLabelConfig,
  resolveLabelTemplate,
  type BarcodeLabelLayout,
  type ProductLabelConfig,
} from '../utils/labelTemplates';
import type { Product } from '../types/database';

export type { BarcodeLabelLayout };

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
  labelConfig?: ProductLabelConfig;
  templateId?: string;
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

  const config = mergeProductLabelConfig(options.labelConfig);
  const resolved = resolveLabelTemplate(options.templateId, config);
  const accent =
    resolved.kind === 'builtin'
      ? config.accent_color || resolved.meta.defaultAccent
      : config.accent_color;
  const onAccent = getReadableForeground(accent);
  const badgeText = escapeHtml(config.promo_badge_text || 'PROMO');
  const isThermal = options.layout === 'thermal_58x40';
  const isFlyer = options.layout === 'a4_2x4_flyer';

  const svgCache = new Map<string, string>();
  for (const prod of labels) {
    const key = prod.barcode || prod.sku;
    if (!svgCache.has(key)) {
      svgCache.set(
        key,
        generateBarcodeSvgMarkup(key, isThermal ? 32 : isFlyer ? 46 : 34)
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
      const priceText = options.showPrice
        ? escapeHtml(formatCurrency(prod.sale_price, options.currency))
        : '';
      const companyText = options.showCompanyName ? escapeHtml(options.companyName) : '';
      const prodName = escapeHtml(prod.name);

      // Imported custom flyer / label with automatic white-quiet-zone barcode overlay
      if (resolved.kind === 'custom') {
        const { custom } = resolved;
        const pos = custom.barcode_position;
        const overlayPosStyle =
          pos === 'top_center'
            ? 'top:2mm;left:50%;transform:translateX(-50%);'
            : pos === 'bottom_left'
              ? 'bottom:2mm;left:2mm;'
              : pos === 'bottom_right'
                ? 'bottom:2mm;right:2mm;'
                : 'bottom:2mm;left:50%;transform:translateX(-50%);';
        const bandPosStyle = pos === 'top_center' ? 'bottom:0;border-top:1px solid #e2e8f0;' : 'top:0;border-bottom:1px solid #e2e8f0;';

        const safeCustomImg = /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=\s]+$/i.test(
          custom.image_data_url || ''
        )
          ? escapeHtml(custom.image_data_url)
          : '';
        return `
          <div class="label-card label-custom">
            ${safeCustomImg ? `<img class="custom-bg" src="${safeCustomImg}" alt="${escapeHtml(custom.name)}" />` : ''}
            ${
              custom.show_product_overlay || (custom.show_price_overlay && priceText)
                ? `<div class="custom-band" style="${bandPosStyle}">
                    ${custom.show_product_overlay ? `<span class="custom-name">${prodName}</span>` : '<span></span>'}
                    ${custom.show_price_overlay && priceText ? `<span class="custom-price" style="color:${accent}">${priceText}</span>` : ''}
                  </div>`
                : ''
            }
            <div class="custom-barcode-box" style="${overlayPosStyle}">
              <div class="barcode-wrap">${svg}</div>
              ${metaLine ? `<div class="meta">${escapeHtml(metaLine)}</div>` : ''}
            </div>
          </div>
        `;
      }

      const tid = resolved.meta.id;

      if (tid === 'modern_header') {
        return `
          <div class="label-card label-flush">
            <div class="hdr-bar" style="background:${accent};color:${onAccent};">
              <span>${companyText || 'PRODUIT'}</span>
              ${skuText ? `<span class="mono">${escapeHtml(skuText)}</span>` : ''}
            </div>
            <div class="card-body">
              <div class="prod-name">${prodName}</div>
              ${priceText ? `<div class="price" style="color:#071F49">${priceText}</div>` : ''}
              <div class="barcode-wrap">${svg}</div>
              ${expText ? `<div class="meta">${escapeHtml(expText)}</div>` : ''}
            </div>
          </div>
        `;
      }

      if (tid === 'promo_flash') {
        return `
          <div class="label-card label-flush" style="border:2px solid ${accent};">
            <div class="hdr-bar" style="background:${accent};color:${onAccent};">
              <span class="badge-strong">${badgeText}</span>
              ${companyText ? `<span>${companyText}</span>` : ''}
            </div>
            <div class="card-body">
              <div class="prod-name">${prodName}</div>
              ${priceText ? `<div class="price price-xl" style="color:${accent}">${priceText}</div>` : ''}
              <div class="barcode-box">${svg}</div>
              ${metaLine ? `<div class="meta">${escapeHtml(metaLine)}</div>` : ''}
            </div>
          </div>
        `;
      }

      if (tid === 'minimal_shelf') {
        return `
          <div class="label-card label-minimal">
            <div class="min-top">
              <div>
                ${companyText ? `<div class="company left">${companyText}</div>` : ''}
                <div class="prod-name left">${prodName}</div>
              </div>
              ${skuText ? `<span class="meta mono">${escapeHtml(skuText)}</span>` : ''}
            </div>
            <div class="min-bottom">
              <div>
                ${priceText ? `<div class="price price-xl left" style="color:${accent}">${priceText}</div>` : ''}
                ${expText ? `<div class="meta left">${escapeHtml(expText)}</div>` : ''}
              </div>
              <div class="min-barcode">${svg}</div>
            </div>
          </div>
        `;
      }

      if (tid === 'fresh_organic') {
        return `
          <div class="label-card" style="background:#F6FCF9;border:1px solid ${accent};">
            <div class="fresh-top" style="color:${accent}">
              <span>${companyText || 'QUALITÉ'}</span>
              <span>${badgeText}</span>
            </div>
            <div class="prod-name" style="color:#064E3B">${prodName}</div>
            ${priceText ? `<div class="price" style="color:${accent}">${priceText}</div>` : ''}
            <div class="barcode-box">${svg}</div>
            ${metaLine ? `<div class="meta" style="color:#065F46">${escapeHtml(metaLine)}</div>` : ''}
          </div>
        `;
      }

      if (tid === 'luxury_frame') {
        return `
          <div class="label-card label-lux-outer">
            <div class="label-lux-inner" style="border-color:${accent}">
              ${companyText ? `<div class="company lux" style="color:${accent}">${companyText}</div>` : ''}
              <div class="prod-name">${prodName}</div>
              ${priceText ? `<div class="price" style="color:#0F172A">${priceText}</div>` : ''}
              <div class="barcode-wrap">${svg}</div>
              ${metaLine ? `<div class="meta">${escapeHtml(metaLine)}</div>` : ''}
            </div>
          </div>
        `;
      }

      if (tid === 'price_badge') {
        return `
          <div class="label-card label-flush">
            <div class="badge-top">
              <div class="badge-left">
                ${companyText ? `<div class="company left">${companyText}</div>` : ''}
                <div class="prod-name left">${prodName}</div>
              </div>
              ${
                priceText
                  ? `<div class="badge-price" style="background:${accent};color:${onAccent};">
                      <span class="badge-micro">${badgeText}</span>
                      <span class="badge-val">${priceText}</span>
                    </div>`
                  : ''
              }
            </div>
            <div class="card-body">
              <div class="barcode-wrap">${svg}</div>
              ${metaLine ? `<div class="meta">${escapeHtml(metaLine)}</div>` : ''}
            </div>
          </div>
        `;
      }

      // Default: classic_retail
      return `
        <div class="label-card">
          ${companyText ? `<div class="company">${companyText}</div>` : ''}
          <div class="prod-name">${prodName}</div>
          ${priceText ? `<div class="price" style="color:${accent}">${priceText}</div>` : ''}
          <div class="barcode-wrap">${svg}</div>
          ${metaLine ? `<div class="meta">${escapeHtml(metaLine)}</div>` : ''}
        </div>
      `;
    })
    .join('');

  const gridCss = isThermal
    ? 'display:block;'
    : isFlyer
      ? 'display:grid;grid-template-columns:repeat(2,1fr);gap:5mm;'
      : 'display:grid;grid-template-columns:repeat(3,1fr);gap:4mm;';

  const cardSizeCss = isThermal
    ? 'width:54mm;height:36mm;page-break-after:always;'
    : isFlyer
      ? 'height:64mm;'
      : 'height:32mm;';

  const html = `<!doctype html>
<html lang="fr">
<head>
  <meta charset="utf-8" />
  <title>Étiquettes & Flyers Produits - ${escapeHtml(options.companyName)}</title>
  <link href="https://fonts.googleapis.com/css2?family=Poppins:wght@400;600;700;800&display=swap" rel="stylesheet" />
  <style>
    @page {
      size: ${isThermal ? '58mm 40mm' : 'A4 portrait'};
      margin: ${isThermal ? '2mm' : '8mm'};
    }
    * { box-sizing: border-box; font-family: 'Poppins', sans-serif; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    body { margin: 0; color: #071F49; background: #fff; }
    .sheet { ${gridCss} }
    .label-card {
      position: relative;
      border: 1px dashed #cbd5e1;
      border-radius: 6px;
      padding: ${isThermal ? '2mm' : isFlyer ? '3.5mm' : '2.2mm 3mm'};
      text-align: center;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: space-between;
      break-inside: avoid;
      page-break-inside: avoid;
      overflow: hidden;
      background: #fff;
      ${cardSizeCss}
    }
    .label-flush { padding: 0; border: 1px solid #cbd5e1; border-style: solid; }
    .label-lux-outer { padding: 1.5mm; border: 1px solid #cbd5e1; border-style: solid; }
    .label-lux-inner {
      width: 100%; height: 100%; border: 1px solid #B45309; border-radius: 4px;
      padding: ${isFlyer ? '3mm' : '1.8mm'}; display: flex; flex-direction: column;
      align-items: center; justify-content: space-between;
    }
    .label-minimal { text-align: left; align-items: stretch; border-style: solid; }
    .label-custom { padding: 0; border: 1px solid #cbd5e1; border-style: solid; }
    .custom-bg { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
    .custom-band {
      position: absolute; left: 0; right: 0; z-index: 2;
      background: rgba(255,255,255,0.92); padding: 1.2mm 2.5mm;
      display: flex; align-items: center; justify-content: space-between; gap: 2mm;
    }
    .custom-name { font-size: ${isFlyer ? '11px' : '8.5px'}; font-weight: 800; color: #071F49; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .custom-price { font-size: ${isFlyer ? '13px' : '9.5px'}; font-weight: 800; white-space: nowrap; }
    .custom-barcode-box {
      position: absolute; z-index: 3; background: #fff; border: 1px solid #cbd5e1;
      border-radius: 4px; padding: 1mm 1.5mm; max-width: 90%;
      display: flex; flex-direction: column; align-items: center;
    }
    .hdr-bar {
      width: 100%; padding: ${isFlyer ? '1.8mm 3mm' : '1mm 2.2mm'};
      display: flex; align-items: center; justify-content: space-between;
      font-size: ${isFlyer ? '9.5px' : '7.5px'}; font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em;
    }
    .badge-strong { letter-spacing: 0.1em; font-weight: 800; }
    .card-body { flex: 1; width: 100%; padding: ${isFlyer ? '2.5mm 3mm' : '1.5mm 2.5mm'}; display: flex; flex-direction: column; align-items: center; justify-content: space-between; }
    .badge-top { width: 100%; display: flex; align-items: stretch; border-bottom: 1px solid #e2e8f0; min-height: ${isFlyer ? '20mm' : '11mm'}; }
    .badge-left { flex: 1; padding: 1.5mm 2.5mm; display: flex; flex-direction: column; justify-content: center; text-align: left; }
    .badge-price { min-width: ${isFlyer ? '28mm' : '18mm'}; padding: 1.5mm 2mm; display: flex; flex-direction: column; align-items: center; justify-content: center; }
    .badge-micro { font-size: 6.5px; font-weight: 700; text-transform: uppercase; opacity: 0.9; }
    .badge-val { font-size: ${isFlyer ? '14px' : '10px'}; font-weight: 800; white-space: nowrap; }
    .fresh-top { width: 100%; display: flex; justify-content: space-between; font-size: 7px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.06em; }
    .min-top { display: flex; justify-content: space-between; align-items: flex-start; gap: 2mm; border-bottom: 1px solid #e2e8f0; padding-bottom: 1mm; }
    .min-bottom { display: flex; justify-content: space-between; align-items: flex-end; gap: 2mm; padding-top: 1mm; }
    .min-barcode { max-width: 55%; }
    .company { font-size: ${isFlyer ? '9px' : '7px'}; font-weight: 700; color: #64748b; text-transform: uppercase; letter-spacing: 0.04em; }
    .company.lux { letter-spacing: 0.16em; }
    .left { text-align: left; }
    .mono { font-family: monospace; }
    .prod-name {
      font-size: ${isFlyer ? '13px' : isThermal ? '9px' : '9.5px'};
      font-weight: 700; color: #071F49; line-height: 1.15;
      max-width: 100%; overflow: hidden; display: -webkit-box;
      -webkit-line-clamp: 2; -webkit-box-orient: vertical;
    }
    .price { font-size: ${isFlyer ? '20px' : isThermal ? '12px' : '13px'}; font-weight: 800; color: #0875F9; }
    .price-xl { font-size: ${isFlyer ? '24px' : '15px'}; }
    .barcode-wrap { width: 100%; display: flex; justify-content: center; }
    .barcode-box { background: #fff; border: 1px solid #e2e8f0; border-radius: 4px; padding: 0.8mm 1.5mm; width: 100%; display: flex; justify-content: center; }
    .meta { font-size: ${isFlyer ? '8.5px' : '7px'}; font-weight: 600; color: #64748b; }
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

  const config = mergeProductLabelConfig(options.labelConfig);
  const resolved = resolveLabelTemplate(options.templateId, config);
  const accentHex =
    resolved.kind === 'builtin'
      ? config.accent_color || resolved.meta.defaultAccent
      : config.accent_color;
  const accentRgb = hexToRgb(accentHex);
  const onAccentRgb = getReadableForeground(accentHex) === '#FFFFFF' ? { r: 255, g: 255, b: 255 } : { r: 15, g: 23, b: 42 };
  const isFlyer = options.layout === 'a4_2x4_flyer';

  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pngCache = new Map<string, string | null>();
  for (const prod of labels) {
    const key = prod.barcode || prod.sku;
    if (!pngCache.has(key)) {
      pngCache.set(key, generateBarcodePngDataUrl(key, isFlyer ? 52 : 42));
    }
  }

  const cols = isFlyer ? 2 : 3;
  const rows = isFlyer ? 4 : 8;
  const perPage = cols * rows;
  const marginX = 10;
  const marginY = 10;
  const gapX = isFlyer ? 6 : 4;
  const gapY = isFlyer ? 5 : 3;
  const cardW = (210 - marginX * 2 - gapX * (cols - 1)) / cols;
  const cardH = (297 - marginY * 2 - gapY * (rows - 1)) / rows;

  labels.forEach((prod, index) => {
    if (index > 0 && index % perPage === 0) {
      doc.addPage();
    }
    const pos = index % perPage;
    const col = pos % cols;
    const row = Math.floor(pos / cols);
    const x = marginX + col * (cardW + gapX);
    const y = marginY + row * (cardH + gapY);
    const code = prod.barcode || prod.sku;
    const png = pngCache.get(code);
    const expText =
      options.showExpiration && prod.expiration_date
        ? `Exp: ${formatDate(prod.expiration_date, options.dateFormat)}`
        : '';
    const skuText = options.showSku ? prod.sku : '';
    const meta = [skuText, expText].filter(Boolean).join(' · ');

    // Custom imported flyer image in PDF with automatic white-quiet-zone barcode overlay
    if (resolved.kind === 'custom') {
      const { custom } = resolved;
      const imgFormat = custom.image_data_url.startsWith('data:image/png') ? 'PNG' : 'JPEG';
      try {
        doc.addImage(custom.image_data_url, imgFormat, x, y, cardW, cardH);
      } catch {
        doc.setFillColor(248, 250, 252);
        doc.rect(x, y, cardW, cardH, 'F');
      }
      doc.setDrawColor(203, 213, 225);
      doc.rect(x, y, cardW, cardH, 'S');

      const bandH = isFlyer ? 9 : 6;
      const isTop = custom.barcode_position === 'top_center';
      if (custom.show_product_overlay || (custom.show_price_overlay && options.showPrice)) {
        const bandY = isTop ? y + cardH - bandH : y;
        doc.setFillColor(255, 255, 255);
        doc.rect(x, bandY, cardW, bandH, 'F');
        doc.setFontSize(isFlyer ? 9 : 6.5);
        doc.setTextColor(7, 31, 73);
        if (custom.show_product_overlay) {
          doc.text(prod.name.slice(0, 24), x + 2.5, bandY + bandH * 0.65);
        }
        if (custom.show_price_overlay && options.showPrice) {
          doc.setTextColor(accentRgb.r, accentRgb.g, accentRgb.b);
          doc.text(formatCurrency(prod.sale_price, options.currency), x + cardW - 2.5, bandY + bandH * 0.65, {
            align: 'right',
          });
        }
      }

      if (png) {
        const boxW = Math.min(cardW - 6, isFlyer ? 54 : 42);
        const boxH = isFlyer ? 16 : 12;
        const boxX =
          custom.barcode_position === 'bottom_left'
            ? x + 2.5
            : custom.barcode_position === 'bottom_right'
              ? x + cardW - boxW - 2.5
              : x + (cardW - boxW) / 2;
        const boxY = isTop ? y + 2.5 : y + cardH - boxH - 2.5;
        doc.setFillColor(255, 255, 255);
        doc.setDrawColor(203, 213, 225);
        doc.roundedRect(boxX, boxY, boxW, boxH, 1, 1, 'FD');
        doc.addImage(png, 'PNG', boxX + 1.5, boxY + 1, boxW - 3, boxH - 2);
      }
      return;
    }

    const tid = resolved.meta.id;
    const hasHeaderBar = tid === 'modern_header' || tid === 'promo_flash';

    if (tid === 'fresh_organic') {
      doc.setFillColor(246, 252, 249);
      doc.setDrawColor(accentRgb.r, accentRgb.g, accentRgb.b);
      doc.roundedRect(x, y, cardW, cardH, 1.5, 1.5, 'FD');
    } else if (tid === 'promo_flash') {
      doc.setDrawColor(accentRgb.r, accentRgb.g, accentRgb.b);
      doc.setLineWidth(0.5);
      doc.roundedRect(x, y, cardW, cardH, 1.5, 1.5, 'S');
      doc.setLineWidth(0.2);
    } else {
      doc.setDrawColor(203, 213, 225);
      doc.setLineDashPattern(tid === 'classic_retail' ? [1, 1] : [], 0);
      doc.roundedRect(x, y, cardW, cardH, 1.5, 1.5, 'S');
      doc.setLineDashPattern([], 0);
    }

    if (tid === 'luxury_frame') {
      doc.setDrawColor(accentRgb.r, accentRgb.g, accentRgb.b);
      doc.roundedRect(x + 1.5, y + 1.5, cardW - 3, cardH - 3, 1, 1, 'S');
    }

    let cursorY = y + (isFlyer ? 7 : 4.2);

    if (hasHeaderBar) {
      const barH = isFlyer ? 8 : 5;
      doc.setFillColor(accentRgb.r, accentRgb.g, accentRgb.b);
      doc.rect(x, y, cardW, barH, 'F');
      doc.setFontSize(isFlyer ? 8.5 : 6.2);
      doc.setTextColor(onAccentRgb.r, onAccentRgb.g, onAccentRgb.b);
      const leftLabel = tid === 'promo_flash' ? config.promo_badge_text || 'PROMO' : options.companyName.toUpperCase();
      doc.text(leftLabel.slice(0, 22), x + 3, y + barH * 0.68);
      if (tid === 'modern_header' && skuText) {
        doc.text(skuText.slice(0, 14), x + cardW - 3, y + barH * 0.68, { align: 'right' });
      }
      cursorY = y + barH + (isFlyer ? 7 : 4);
    } else if (options.showCompanyName) {
      doc.setFontSize(isFlyer ? 8 : 6.2);
      doc.setTextColor(
        tid === 'luxury_frame' || tid === 'fresh_organic' ? accentRgb.r : 100,
        tid === 'luxury_frame' || tid === 'fresh_organic' ? accentRgb.g : 116,
        tid === 'luxury_frame' || tid === 'fresh_organic' ? accentRgb.b : 139
      );
      doc.text(options.companyName.slice(0, 28).toUpperCase(), x + cardW / 2, cursorY, {
        align: 'center',
      });
      cursorY += isFlyer ? 6 : 3.5;
    }

    doc.setFontSize(isFlyer ? 11.5 : 8);
    doc.setTextColor(7, 31, 73);
    doc.text(prod.name.slice(0, isFlyer ? 32 : 26), x + cardW / 2, cursorY, { align: 'center' });
    cursorY += isFlyer ? 9 : 4.2;

    if (options.showPrice) {
      doc.setFontSize(isFlyer ? 18 : 10);
      doc.setTextColor(accentRgb.r, accentRgb.g, accentRgb.b);
      doc.text(formatCurrency(prod.sale_price, options.currency), x + cardW / 2, cursorY, {
        align: 'center',
      });
      cursorY += isFlyer ? 5 : 2.5;
    }

    if (png) {
      const imgW = Math.min(isFlyer ? 62 : 46, cardW - 8);
      const imgH = isFlyer ? 22 : 12;
      const barY = Math.min(cursorY, y + cardH - imgH - 4.5);
      doc.setFillColor(255, 255, 255);
      doc.rect(x + (cardW - imgW) / 2 - 1, barY - 0.5, imgW + 2, imgH + 1, 'F');
      doc.addImage(png, 'PNG', x + (cardW - imgW) / 2, barY, imgW, imgH);
    }

    if (meta) {
      doc.setFontSize(isFlyer ? 7.5 : 6.2);
      doc.setTextColor(100, 116, 139);
      doc.text(meta.slice(0, 36), x + cardW / 2, y + cardH - (isFlyer ? 3.5 : 2), {
        align: 'center',
      });
    }
  });

  const stamp = new Date().toISOString().slice(0, 10);
  const prefix = isFlyer ? 'flyers-produits' : 'etiquettes-codes-barres';
  doc.save(`${prefix}-${stamp}.pdf`);
  return labels.length;
}
