import React from 'react';
import { BarcodeSvg } from '../common/BarcodeSvg';
import { formatCurrency, formatDate } from '../../utils/formatters';
import { getReadableForeground } from '../../utils/colorTheme';
import {
  resolveLabelTemplate,
  type CustomBarcodePosition,
  type ProductLabelConfig,
} from '../../utils/labelTemplates';

export interface PreviewProductData {
  name: string;
  sku: string;
  barcode: string;
  sale_price: number;
  expiration_date?: string;
}

interface ProductLabelPreviewProps {
  product: PreviewProductData;
  config: ProductLabelConfig;
  templateId?: string;
  companyName: string;
  currency: string;
  dateFormat?: string;
  compact?: boolean;
  showCompanyName?: boolean;
  showPrice?: boolean;
  showSku?: boolean;
  showExpiration?: boolean;
  accentColor?: string;
  promoBadgeText?: string;
  className?: string;
}

function getOverlayPositionClass(pos: CustomBarcodePosition): string {
  switch (pos) {
    case 'top_center':
      return 'top-2 left-1/2 -translate-x-1/2 items-center';
    case 'bottom_left':
      return 'bottom-2 left-2 items-start';
    case 'bottom_right':
      return 'bottom-2 right-2 items-end';
    case 'bottom_center':
    default:
      return 'bottom-2 left-1/2 -translate-x-1/2 items-center';
  }
}

export const ProductLabelPreview: React.FC<ProductLabelPreviewProps> = ({
  product,
  config,
  templateId,
  companyName,
  currency,
  dateFormat,
  compact = false,
  showCompanyName,
  showPrice,
  showSku,
  showExpiration,
  accentColor,
  promoBadgeText,
  className = '',
}) => {
  const resolved = resolveLabelTemplate(templateId, config);
  const displayCompany = showCompanyName ?? config.show_company_name;
  const displayPrice = showPrice ?? config.show_price;
  const displaySku = showSku ?? config.show_sku;
  const displayExp = (showExpiration ?? config.show_expiration) && Boolean(product.expiration_date);
  const badgeText = (promoBadgeText ?? config.promo_badge_text ?? 'PROMO').trim() || 'PROMO';
  const barcodeValue = (product.barcode || product.sku || '2001234567893').trim();
  const formattedPrice = formatCurrency(product.sale_price, currency);
  const expLabel = displayExp && product.expiration_date
    ? `Exp: ${formatDate(product.expiration_date, dateFormat)}`
    : '';
  const metaLine = [displaySku ? product.sku : '', expLabel].filter(Boolean).join(' · ');
  const barcodeH = compact ? 26 : 36;

  // Custom imported flyer / label image with automatic barcode badge
  if (resolved.kind === 'custom') {
    const { custom } = resolved;
    const isTop = custom.barcode_position === 'top_center';
    const posClass = getOverlayPositionClass(custom.barcode_position);

    return (
      <div
        className={`no-dark-surface no-theme-override relative overflow-hidden rounded-xl border border-slate-300 bg-white text-[#071F49] select-none ${
          compact ? 'h-[156px]' : 'min-h-[210px]'
        } w-full ${className}`}
      >
        <img
          src={custom.image_data_url}
          alt={custom.name}
          className="absolute inset-0 w-full h-full object-cover"
        />

        {/* Optional product title + price band */}
        {(custom.show_product_overlay || (custom.show_price_overlay && displayPrice)) && (
          <div
            className={`absolute inset-x-0 px-2.5 py-1.5 flex items-center justify-between gap-2 bg-white/92 backdrop-blur-[2px] border-slate-200 ${
              isTop ? 'bottom-0 border-t' : 'top-0 border-b'
            }`}
          >
            {custom.show_product_overlay && (
              <span className={`${compact ? 'text-[10px]' : 'text-xs'} font-extrabold text-[#071F49] truncate`}>
                {product.name}
              </span>
            )}
            {custom.show_price_overlay && displayPrice && (
              <span
                className={`${compact ? 'text-[11px]' : 'text-sm'} font-extrabold tabular-nums shrink-0`}
                style={{ color: accentColor || config.accent_color }}
              >
                {formattedPrice}
              </span>
            )}
          </div>
        )}

        {/* Automatic high-contrast white quiet-zone barcode overlay */}
        <div
          className={`absolute z-10 flex flex-col bg-white rounded-lg border border-slate-300 shadow-sm px-2 py-1 max-w-[92%] ${posClass}`}
        >
          <BarcodeSvg value={barcodeValue} height={compact ? 22 : 30} className="max-w-full h-auto" />
          {!compact && metaLine && (
            <span className="text-[8.5px] font-semibold text-slate-600 leading-tight mt-0.5 truncate max-w-full">
              {metaLine}
            </span>
          )}
        </div>
      </div>
    );
  }

  const meta = resolved.meta;
  const accent = accentColor || (templateId ? meta.defaultAccent : config.accent_color) || meta.defaultAccent;
  const onAccent = getReadableForeground(accent);

  // 1. Classic Retail
  if (meta.id === 'classic_retail') {
    return (
      <div
        className={`no-dark-surface no-theme-override rounded-xl border border-slate-300 bg-white text-[#071F49] flex flex-col items-center justify-between text-center ${
          compact ? 'p-2.5 h-[156px]' : 'p-4 min-h-[190px]'
        } w-full ${className}`}
      >
        <div className="w-full space-y-0.5">
          {displayCompany && (
            <div className="text-[9px] font-bold uppercase tracking-wider text-slate-500 truncate">
              {companyName}
            </div>
          )}
          <div className={`${compact ? 'text-[11px]' : 'text-sm'} font-extrabold text-[#071F49] leading-tight line-clamp-2`}>
            {product.name}
          </div>
          {displayPrice && (
            <div
              className={`${compact ? 'text-sm' : 'text-xl'} font-extrabold tabular-nums pt-0.5`}
              style={{ color: accent }}
            >
              {formattedPrice}
            </div>
          )}
        </div>

        <div className="w-full flex flex-col items-center pt-1">
          <div className="bg-white rounded flex justify-center w-full overflow-hidden">
            <BarcodeSvg value={barcodeValue} height={barcodeH} className="max-w-full h-auto" />
          </div>
          {metaLine && (
            <div className="text-[8.5px] font-semibold text-slate-500 truncate max-w-full mt-0.5">
              {metaLine}
            </div>
          )}
        </div>
      </div>
    );
  }

  // 2. Modern Header
  if (meta.id === 'modern_header') {
    return (
      <div
        className={`no-dark-surface no-theme-override rounded-xl border border-slate-300 bg-white text-[#071F49] flex flex-col overflow-hidden ${
          compact ? 'h-[156px]' : 'min-h-[190px]'
        } w-full ${className}`}
      >
        <div
          className={`${compact ? 'px-2.5 py-1.5' : 'px-3.5 py-2'} flex items-center justify-between gap-2`}
          style={{ backgroundColor: accent, color: onAccent }}
        >
          <span className="text-[9.5px] font-extrabold uppercase tracking-wider truncate">
            {displayCompany ? companyName : 'PRODUIT'}
          </span>
          {displaySku && (
            <span className="text-[8.5px] font-mono opacity-85 shrink-0">{product.sku}</span>
          )}
        </div>

        <div className={`flex-1 flex flex-col items-center justify-between text-center ${compact ? 'p-2' : 'p-3.5'}`}>
          <div className="w-full space-y-0.5">
            <div className={`${compact ? 'text-[11px]' : 'text-sm'} font-extrabold text-[#071F49] leading-tight line-clamp-2`}>
              {product.name}
            </div>
            {displayPrice && (
              <div className={`${compact ? 'text-sm' : 'text-xl'} font-extrabold tabular-nums text-[#071F49]`}>
                {formattedPrice}
              </div>
            )}
          </div>

          <div className="w-full flex flex-col items-center">
            <BarcodeSvg value={barcodeValue} height={compact ? 24 : 34} className="max-w-full h-auto" />
            {expLabel && (
              <div className="text-[8.5px] font-semibold text-slate-500 mt-0.5">{expLabel}</div>
            )}
          </div>
        </div>
      </div>
    );
  }

  // 3. Promo Flash Flyer
  if (meta.id === 'promo_flash') {
    return (
      <div
        className={`no-dark-surface no-theme-override rounded-xl border-2 bg-white text-[#071F49] flex flex-col overflow-hidden ${
          compact ? 'h-[156px]' : 'min-h-[195px]'
        } w-full ${className}`}
        style={{ borderColor: accent }}
      >
        <div
          className={`${compact ? 'px-2.5 py-1' : 'px-3.5 py-1.5'} flex items-center justify-between gap-2`}
          style={{ backgroundColor: accent, color: onAccent }}
        >
          <span className={`${compact ? 'text-[10px]' : 'text-xs'} font-extrabold tracking-widest uppercase`}>
            {badgeText}
          </span>
          {displayCompany && (
            <span className="text-[8.5px] font-semibold opacity-90 truncate">{companyName}</span>
          )}
        </div>

        <div className={`flex-1 flex flex-col items-center justify-between text-center ${compact ? 'p-2' : 'p-3'}`}>
          <div className="w-full">
            <div className={`${compact ? 'text-[10.5px]' : 'text-sm'} font-extrabold text-[#071F49] leading-tight line-clamp-2`}>
              {product.name}
            </div>
            {displayPrice && (
              <div
                className={`${compact ? 'text-base' : 'text-2xl'} font-extrabold tabular-nums leading-tight mt-0.5`}
                style={{ color: accent }}
              >
                {formattedPrice}
              </div>
            )}
          </div>

          <div className="w-full flex flex-col items-center bg-white rounded-md border border-slate-200 px-1.5 py-0.5">
            <BarcodeSvg value={barcodeValue} height={compact ? 22 : 30} className="max-w-full h-auto" />
            {metaLine && (
              <div className="text-[8px] font-semibold text-slate-500 truncate max-w-full">{metaLine}</div>
            )}
          </div>
        </div>
      </div>
    );
  }

  // 4. Minimal Shelf Tag
  if (meta.id === 'minimal_shelf') {
    return (
      <div
        className={`no-dark-surface no-theme-override rounded-xl border border-slate-300 bg-white text-[#0F172A] flex flex-col justify-between ${
          compact ? 'p-2.5 h-[156px]' : 'p-4 min-h-[190px]'
        } w-full ${className}`}
      >
        <div className="flex items-start justify-between gap-2 border-b border-slate-200 pb-1.5">
          <div className="min-w-0">
            {displayCompany && (
              <div className="text-[8.5px] font-bold uppercase tracking-wider text-slate-500 truncate">
                {companyName}
              </div>
            )}
            <div className={`${compact ? 'text-[10.5px]' : 'text-sm'} font-extrabold leading-tight line-clamp-2`}>
              {product.name}
            </div>
          </div>
          {displaySku && (
            <span className="text-[8.5px] font-mono text-slate-500 shrink-0">{product.sku}</span>
          )}
        </div>

        <div className="flex items-end justify-between gap-2 pt-1.5">
          <div className="min-w-0">
            {displayPrice && (
              <div
                className={`${compact ? 'text-base' : 'text-2xl'} font-extrabold tabular-nums leading-none`}
                style={{ color: accent }}
              >
                {formattedPrice}
              </div>
            )}
            {expLabel && (
              <div className="text-[8.5px] font-semibold text-slate-500 mt-1">{expLabel}</div>
            )}
          </div>
          <div className="bg-white shrink-0 max-w-[56%] overflow-hidden">
            <BarcodeSvg value={barcodeValue} height={compact ? 24 : 32} className="max-w-full h-auto" />
          </div>
        </div>
      </div>
    );
  }

  // 5. Fresh & Organic
  if (meta.id === 'fresh_organic') {
    return (
      <div
        className={`no-dark-surface no-theme-override rounded-xl border bg-[#F6FCF9] text-[#064E3B] flex flex-col justify-between text-center ${
          compact ? 'p-2.5 h-[156px]' : 'p-4 min-h-[190px]'
        } w-full ${className}`}
        style={{ borderColor: `${accent}88` }}
      >
        <div className="space-y-0.5">
          <div className="flex items-center justify-between gap-1 text-[8.5px] font-extrabold uppercase tracking-wider" style={{ color: accent }}>
            <span className="truncate">{displayCompany ? companyName : 'QUALITÉ'}</span>
            <span className="shrink-0">{badgeText}</span>
          </div>
          <div className={`${compact ? 'text-[11px]' : 'text-sm'} font-extrabold text-[#064E3B] leading-tight line-clamp-2`}>
            {product.name}
          </div>
          {displayPrice && (
            <div className={`${compact ? 'text-sm' : 'text-xl'} font-extrabold tabular-nums`} style={{ color: accent }}>
              {formattedPrice}
            </div>
          )}
        </div>

        <div className="bg-white rounded-lg border border-emerald-200 px-1.5 py-1 flex flex-col items-center">
          <BarcodeSvg value={barcodeValue} height={compact ? 22 : 30} className="max-w-full h-auto" />
          {metaLine && (
            <div className="text-[8.5px] font-semibold text-emerald-800 truncate max-w-full mt-0.5">
              {metaLine}
            </div>
          )}
        </div>
      </div>
    );
  }

  // 6. Luxury Double Frame
  if (meta.id === 'luxury_frame') {
    return (
      <div
        className={`no-dark-surface no-theme-override rounded-xl bg-white p-1.5 border border-slate-300 ${
          compact ? 'h-[156px]' : 'min-h-[190px]'
        } w-full ${className}`}
      >
        <div
          className={`w-full h-full rounded-lg border flex flex-col items-center justify-between text-center ${
            compact ? 'p-2' : 'p-3'
          }`}
          style={{ borderColor: accent }}
        >
          <div className="w-full space-y-0.5">
            {displayCompany && (
              <div
                className="text-[8.5px] font-bold uppercase tracking-[0.18em] truncate"
                style={{ color: accent }}
              >
                {companyName}
              </div>
            )}
            <div className={`${compact ? 'text-[10.5px]' : 'text-sm'} font-semibold text-[#1E293B] leading-tight line-clamp-2`}>
              {product.name}
            </div>
            {displayPrice && (
              <div className={`${compact ? 'text-sm' : 'text-lg'} font-extrabold tabular-nums text-[#0F172A]`}>
                {formattedPrice}
              </div>
            )}
          </div>

          <div className="w-full flex flex-col items-center">
            <BarcodeSvg value={barcodeValue} height={compact ? 20 : 28} className="max-w-full h-auto" />
            {metaLine && (
              <div className="text-[8px] font-medium text-slate-500 tracking-wide truncate max-w-full">
                {metaLine}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  // 7. Price Badge (express high-impact tag)
  return (
    <div
      className={`no-dark-surface no-theme-override rounded-xl border border-slate-300 bg-white overflow-hidden flex flex-col ${
        compact ? 'h-[156px]' : 'min-h-[190px]'
      } w-full ${className}`}
    >
      <div className={`flex items-stretch justify-between border-b border-slate-200 ${compact ? 'min-h-[58px]' : 'min-h-[72px]'}`}>
        <div className="flex-1 p-2.5 flex flex-col justify-center min-w-0">
          {displayCompany && (
            <div className="text-[8.5px] font-bold uppercase tracking-wider text-slate-500 truncate">
              {companyName}
            </div>
          )}
          <div className={`${compact ? 'text-[10.5px]' : 'text-sm'} font-extrabold text-[#071F49] leading-tight line-clamp-2`}>
            {product.name}
          </div>
        </div>
        {displayPrice && (
          <div
            className="px-2.5 flex flex-col items-center justify-center shrink-0 text-center min-w-[78px]"
            style={{ backgroundColor: accent, color: onAccent }}
          >
            <span className="text-[8px] font-bold uppercase tracking-wider opacity-90">{badgeText}</span>
            <span className={`${compact ? 'text-xs' : 'text-sm'} font-extrabold tabular-nums leading-tight`}>
              {formattedPrice}
            </span>
          </div>
        )}
      </div>

      <div className="flex-1 flex flex-col items-center justify-center p-2 bg-white">
        <BarcodeSvg value={barcodeValue} height={compact ? 26 : 36} className="max-w-full h-auto" />
        {metaLine && (
          <div className="text-[8.5px] font-semibold text-slate-500 truncate max-w-full mt-0.5">
            {metaLine}
          </div>
        )}
      </div>
    </div>
  );
};
