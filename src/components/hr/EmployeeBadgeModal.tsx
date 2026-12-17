import React, { useEffect, useMemo, useState } from 'react';
import QRCode from 'qrcode';
import { jsPDF } from 'jspdf';
import {
  Printer,
  ShieldCheck,
  Phone,
  Building2,
  UserCheck,
  RefreshCw,
  FileDown,
  Image as ImageIcon,
  Globe,
  Mail,
  MapPin,
} from 'lucide-react';
import { Modal } from '../common/Modal';
import { formatDate } from '../../utils/formatters';
import {
  escapeHtmlForPrint,
  isSafePrintImageSrc,
  printHtmlViaHiddenFrame,
} from '../../utils/receiptSecurity';
import type { Employee, EmployeeContractType, EmployeeStatus, Tenant } from '../../types/database';

interface EmployeeBadgeModalProps {
  employee: Employee | null;
  tenant: Tenant | null;
  onClose: () => void;
}

type BadgeOrientation = 'vertical' | 'horizontal';

const CONTRACT_SHORT_LABELS: Record<EmployeeContractType, string> = {
  cdi: 'CDI',
  cdd: 'CDD',
  part_time: 'Temps partiel',
  daily: 'Journalier',
  intern: 'Stagiaire',
};

const STATUS_BADGE_LABELS: Record<EmployeeStatus, { label: string; color: string; bg: string }> = {
  active: { label: 'ACTIF', color: '#047857', bg: '#ECFDF5' },
  on_leave: { label: 'EN CONGÉ', color: '#B45309', bg: '#FFFBEB' },
  suspended: { label: 'SUSPENDU', color: '#B91C1C', bg: '#FEF2F2' },
  terminated: { label: 'CLÔTURÉ', color: '#475569', bg: '#F1F5F9' },
};

function buildBarcodePattern(code: string): number[] {
  const clean = (code || 'EMP-001').toUpperCase();
  const widths: number[] = [2, 1, 2, 1, 1, 2];
  for (let i = 0; i < clean.length; i++) {
    const ch = clean.charCodeAt(i);
    widths.push((ch % 3) + 1);
    widths.push(((ch >> 2) % 2) + 1);
    widths.push(((ch >> 4) % 3) + 1);
    widths.push(1);
  }
  widths.push(2, 1, 1, 2, 2);
  return widths;
}

function buildBarcodeSvgMarkup(code: string, heightPx = 28): string {
  const widths = buildBarcodePattern(code);
  let x = 0;
  const rects: string[] = [];
  widths.forEach((w, idx) => {
    const barW = w * 1.35;
    if (idx % 2 === 0) {
      rects.push(
        `<rect x="${x.toFixed(1)}" y="0" width="${barW.toFixed(1)}" height="${heightPx}" fill="#071F49" />`
      );
    }
    x += barW + 0.65;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${Math.ceil(x)} ${heightPx}" width="100%" height="${heightPx}" preserveAspectRatio="none">${rects.join('')}</svg>`;
}

function formatDisplayWebsite(raw?: string | null): string {
  if (!raw) return '';
  return raw.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
}

async function loadSafeImageForCanvas(src?: string | null): Promise<HTMLImageElement | null> {
  if (!src || !isSafePrintImageSrc(src)) return null;
  return new Promise((resolve) => {
    const img = new Image();
    if (/^https?:\/\//i.test(src)) {
      img.crossOrigin = 'anonymous';
    }
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function drawImageContain(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  x: number,
  y: number,
  w: number,
  h: number
) {
  const ratio = Math.min(w / img.width, h / img.height);
  const drawW = img.width * ratio;
  const drawH = img.height * ratio;
  const dx = x + (w - drawW) / 2;
  const dy = y + (h - drawH) / 2;
  ctx.drawImage(img, dx, dy, drawW, drawH);
}

function drawImageCover(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  x: number,
  y: number,
  w: number,
  h: number
) {
  const ratio = Math.max(w / img.width, h / img.height);
  const drawW = img.width * ratio;
  const drawH = img.height * ratio;
  const dx = x + (w - drawW) / 2;
  const dy = y + (h - drawH) / 2;
  ctx.drawImage(img, dx, dy, drawW, drawH);
}

function truncateTextToWidth(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string {
  const str = String(text || '').trim();
  if (!str) return '';
  if (ctx.measureText(str).width <= maxWidth) return str;
  let cut = str;
  while (cut.length > 1 && ctx.measureText(`${cut}…`).width > maxWidth) {
    cut = cut.slice(0, -1);
  }
  return `${cut}…`;
}

function drawWrappedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  lineHeight: number,
  maxLines = 4
): number {
  const words = text.trim().split(/\s+/);
  let line = '';
  let curY = y;
  let linesDrawn = 0;

  for (let i = 0; i < words.length; i++) {
    const testLine = line ? `${line} ${words[i]}` : words[i];
    if (ctx.measureText(testLine).width > maxWidth && line) {
      ctx.fillText(line, x, curY);
      curY += lineHeight;
      linesDrawn += 1;
      line = words[i];
      if (linesDrawn >= maxLines - 1) {
        const remaining = [line, ...words.slice(i + 1)].join(' ');
        ctx.fillText(truncateTextToWidth(ctx, remaining, maxWidth), x, curY);
        return curY + lineHeight;
      }
    } else {
      line = testLine;
    }
  }
  if (line) {
    ctx.fillText(line, x, curY);
    curY += lineHeight;
  }
  return curY;
}

function drawBarcodeOnCanvas(
  ctx: CanvasRenderingContext2D,
  code: string,
  x: number,
  y: number,
  w: number,
  h: number
) {
  const widths = buildBarcodePattern(code);
  const totalUnits = widths.reduce((sum, item, idx) => sum + item * 1.35 + (idx < widths.length - 1 ? 0.65 : 0), 0);
  const scale = w / Math.max(1, totalUnits);
  let curX = x;
  ctx.fillStyle = '#071F49';
  widths.forEach((barUnit, idx) => {
    const barW = barUnit * 1.35 * scale;
    if (idx % 2 === 0) {
      ctx.fillRect(curX, y, Math.max(1, barW), h);
    }
    curX += barW + 0.65 * scale;
  });
}

export const EmployeeBadgeModal: React.FC<EmployeeBadgeModalProps> = ({
  employee,
  tenant,
  onClose,
}) => {
  const [orientation, setOrientation] = useState<BadgeOrientation>('vertical');
  const [includeBack, setIncludeBack] = useState(true);
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [busyAction, setBusyAction] = useState<'print' | 'pdf' | 'png' | 'jpg' | null>(null);

  const initials = useMemo(() => {
    if (!employee) return 'EM';
    const parts = employee.full_name.trim().split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
    }
    return employee.full_name.slice(0, 2).toUpperCase();
  }, [employee]);

  useEffect(() => {
    let active = true;
    if (!employee) {
      setQrDataUrl('');
      return;
    }
    const payload = [
      'POS_TECH_STAFF_ID',
      employee.employee_code,
      employee.full_name,
      employee.job_title,
      employee.department,
      tenant?.name || 'POS_TECH',
      tenant?.website || '',
    ].join('|');

    QRCode.toDataURL(payload, {
      width: 220,
      margin: 1,
      errorCorrectionLevel: 'M',
      color: { dark: '#071F49', light: '#FFFFFF' },
    })
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {
        if (active) setQrDataUrl('');
      });

    return () => {
      active = false;
    };
  }, [employee, tenant?.name, tenant?.website]);

  if (!employee) return null;

  const companyName = tenant?.name || 'POS_TECH';
  const branchLabel = employee.store_name || tenant?.city || 'Siège Principal';
  const companyAddressLine = [tenant?.address, tenant?.city].filter(Boolean).join(', ') || branchLabel;
  const companyEmail = tenant?.email || '';
  const companyPhone = tenant?.phone || '';
  const companyWebsiteDisplay = formatDisplayWebsite(tenant?.website);
  const hasSignature = Boolean(tenant?.signature_url && isSafePrintImageSrc(tenant.signature_url));
  const statusMeta = STATUS_BADGE_LABELS[employee.status];
  const barcodeWidths = buildBarcodePattern(employee.employee_code);
  const barcodeTotalWidth = barcodeWidths.reduce((acc, w) => acc + w * 1.35 + 0.65, 0);

  const renderCardSideCanvas = async (side: 'front' | 'back'): Promise<HTMLCanvasElement> => {
    const PX_PER_MM = 12; // ~305 DPI crisp print resolution
    const isVertical = orientation === 'vertical';
    const cardW = Math.round((isVertical ? 54 : 85.6) * PX_PER_MM);
    const cardH = Math.round((isVertical ? 85.6 : 54) * PX_PER_MM);

    const canvas = document.createElement('canvas');
    canvas.width = cardW;
    canvas.height = cardH;
    const ctx = canvas.getContext('2d')!;

    const [logoImg, photoImg, qrImg, sigImg] = await Promise.all([
      loadSafeImageForCanvas(tenant?.logo_url),
      loadSafeImageForCanvas(employee.avatar_url),
      loadSafeImageForCanvas(qrDataUrl),
      loadSafeImageForCanvas(tenant?.signature_url),
    ]);

    // Opaque white base ensures JPG exports never render black corners
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, cardW, cardH);

    // Card clipped base
    ctx.save();
    drawRoundedRectPath(ctx, 0, 0, cardW, cardH, 3.5 * PX_PER_MM);
    ctx.clip();
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, cardW, cardH);

    const fontSans = "'Segoe UI', Arial, sans-serif";
    const fontMono = "Consolas, 'Courier New', monospace";

    if (side === 'front') {
      if (isVertical) {
        // Header Band
        const headerH = 22.5 * PX_PER_MM;
        const grad = ctx.createLinearGradient(0, 0, cardW, headerH);
        grad.addColorStop(0, '#071F49');
        grad.addColorStop(1, '#0D3270');
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, cardW, headerH);

        // Lanyard slot
        ctx.fillStyle = 'rgba(255,255,255,0.28)';
        drawRoundedRectPath(ctx, (cardW - 11 * PX_PER_MM) / 2, 2.2 * PX_PER_MM, 11 * PX_PER_MM, 1.8 * PX_PER_MM, 0.9 * PX_PER_MM);
        ctx.fill();

        // Company Logo + Name
        const padX = 3.5 * PX_PER_MM;
        const logoSize = 7.5 * PX_PER_MM;
        const logoY = 5.4 * PX_PER_MM;
        ctx.fillStyle = logoImg ? '#FFFFFF' : '#0875F9';
        drawRoundedRectPath(ctx, padX, logoY, logoSize, logoSize, 1.5 * PX_PER_MM);
        ctx.fill();
        if (logoImg) {
          drawImageContain(ctx, logoImg, padX + 5, logoY + 5, logoSize - 10, logoSize - 10);
        } else {
          ctx.fillStyle = '#FFFFFF';
          ctx.font = `800 ${Math.round(2.9 * PX_PER_MM)}px ${fontSans}`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(companyName.slice(0, 2).toUpperCase(), padX + logoSize / 2, logoY + logoSize / 2);
        }

        const textX = padX + logoSize + 2.2 * PX_PER_MM;
        const maxBrandW = cardW - textX - padX;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillStyle = '#FFFFFF';
        ctx.font = `800 ${Math.round(3.0 * PX_PER_MM)}px ${fontSans}`;
        ctx.fillText(truncateTextToWidth(ctx, companyName.toUpperCase(), maxBrandW), textX, logoY + 2);

        ctx.fillStyle = '#BFDBFE';
        ctx.font = `600 ${Math.round(2.1 * PX_PER_MM)}px ${fontSans}`;
        ctx.fillText(truncateTextToWidth(ctx, branchLabel, maxBrandW), textX, logoY + 4.3 * PX_PER_MM);

        // Staff badge label
        const tagW = 30 * PX_PER_MM;
        const tagH = 3.8 * PX_PER_MM;
        const tagX = (cardW - tagW) / 2;
        const tagY = 15.8 * PX_PER_MM;
        ctx.fillStyle = 'rgba(8,117,249,0.38)';
        drawRoundedRectPath(ctx, tagX, tagY, tagW, tagH, 1 * PX_PER_MM);
        ctx.fill();
        ctx.strokeStyle = 'rgba(56,189,248,0.6)';
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.fillStyle = '#E0F2FE';
        ctx.font = `800 ${Math.round(1.85 * PX_PER_MM)}px ${fontSans}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('CARTE PROFESSIONNELLE', cardW / 2, tagY + tagH / 2 + 1);

        // Accent stripe
        const stripeGrad = ctx.createLinearGradient(0, 0, cardW, 0);
        stripeGrad.addColorStop(0, '#0875F9');
        stripeGrad.addColorStop(1, '#38BDF8');
        ctx.fillStyle = stripeGrad;
        ctx.fillRect(0, headerH, cardW, 1.1 * PX_PER_MM);

        // Photo
        const photoSize = 19.5 * PX_PER_MM;
        const photoX = (cardW - photoSize) / 2;
        const photoY = headerH + 3.2 * PX_PER_MM;
        ctx.fillStyle = '#F8FAFC';
        drawRoundedRectPath(ctx, photoX, photoY, photoSize, photoSize, 3 * PX_PER_MM);
        ctx.fill();
        ctx.strokeStyle = '#0875F9';
        ctx.lineWidth = 0.6 * PX_PER_MM;
        ctx.stroke();

        ctx.save();
        drawRoundedRectPath(ctx, photoX + 4, photoY + 4, photoSize - 8, photoSize - 8, 2.2 * PX_PER_MM);
        ctx.clip();
        if (photoImg) {
          drawImageCover(ctx, photoImg, photoX + 4, photoY + 4, photoSize - 8, photoSize - 8);
        } else {
          ctx.fillStyle = '#E0EDFF';
          ctx.fillRect(photoX + 4, photoY + 4, photoSize - 8, photoSize - 8);
          ctx.fillStyle = '#0875F9';
          ctx.font = `800 ${Math.round(6 * PX_PER_MM)}px ${fontSans}`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(initials, cardW / 2, photoY + photoSize / 2);
        }
        ctx.restore();

        // Name / Title / Dept
        let curY = photoY + photoSize + 2.5 * PX_PER_MM;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillStyle = '#071F49';
        ctx.font = `800 ${Math.round(3.6 * PX_PER_MM)}px ${fontSans}`;
        ctx.fillText(truncateTextToWidth(ctx, employee.full_name, cardW - 6 * PX_PER_MM), cardW / 2, curY);
        curY += 4.4 * PX_PER_MM;

        ctx.fillStyle = '#0875F9';
        ctx.font = `700 ${Math.round(2.4 * PX_PER_MM)}px ${fontSans}`;
        ctx.fillText(
          truncateTextToWidth(ctx, employee.job_title.toUpperCase(), cardW - 6 * PX_PER_MM),
          cardW / 2,
          curY
        );
        curY += 3.2 * PX_PER_MM;

        ctx.fillStyle = '#64748B';
        ctx.font = `500 ${Math.round(2.1 * PX_PER_MM)}px ${fontSans}`;
        ctx.fillText(truncateTextToWidth(ctx, employee.department, cardW - 6 * PX_PER_MM), cardW / 2, curY);
        curY += 3.6 * PX_PER_MM;

        // Metadata Grid
        const gridX = 3.5 * PX_PER_MM;
        const gridW = cardW - gridX * 2;
        const gridH = 12.6 * PX_PER_MM;
        ctx.fillStyle = '#F8FAFC';
        drawRoundedRectPath(ctx, gridX, curY, gridW, gridH, 2 * PX_PER_MM);
        ctx.fill();
        ctx.strokeStyle = '#E2E8F0';
        ctx.lineWidth = 1.5;
        ctx.stroke();

        const cells = [
          { k: 'MATRICULE', v: employee.employee_code, color: '#071F49' },
          { k: 'STATUT', v: statusMeta.label, color: statusMeta.color },
          { k: 'CONTRAT', v: CONTRACT_SHORT_LABELS[employee.contract_type], color: '#071F49' },
          { k: 'EMBAUCHÉ', v: formatDate(employee.hire_date), color: '#071F49' },
        ];
        ctx.textAlign = 'left';
        cells.forEach((cell, idx) => {
          const col = idx % 2;
          const row = Math.floor(idx / 2);
          const cx = gridX + 2.2 * PX_PER_MM + col * (gridW / 2);
          const cy = curY + 1.5 * PX_PER_MM + row * 5.4 * PX_PER_MM;
          ctx.fillStyle = '#64748B';
          ctx.font = `700 ${Math.round(1.55 * PX_PER_MM)}px ${fontSans}`;
          ctx.fillText(cell.k, cx, cy);
          ctx.fillStyle = cell.color;
          ctx.font = `800 ${Math.round(2.15 * PX_PER_MM)}px ${fontSans}`;
          ctx.fillText(truncateTextToWidth(ctx, cell.v, gridW / 2 - 3 * PX_PER_MM), cx, cy + 2 * PX_PER_MM);
        });

        // Footer with QR & Barcode
        const footerH = 14.5 * PX_PER_MM;
        const footerY = cardH - footerH;
        ctx.strokeStyle = '#E2E8F0';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(0, footerY);
        ctx.lineTo(cardW, footerY);
        ctx.stroke();

        const qrSize = 10.5 * PX_PER_MM;
        const qrX = 3.5 * PX_PER_MM;
        const qrY = footerY + (footerH - qrSize) / 2;
        ctx.fillStyle = '#FFFFFF';
        drawRoundedRectPath(ctx, qrX, qrY, qrSize, qrSize, 1.2 * PX_PER_MM);
        ctx.fill();
        ctx.strokeStyle = '#CBD5E1';
        ctx.stroke();
        if (qrImg) {
          ctx.drawImage(qrImg, qrX + 4, qrY + 4, qrSize - 8, qrSize - 8);
        }

        const barX = qrX + qrSize + 2.5 * PX_PER_MM;
        const barW = cardW - barX - 3.5 * PX_PER_MM;
        drawBarcodeOnCanvas(ctx, employee.employee_code, barX, qrY + 1 * PX_PER_MM, barW, 5.5 * PX_PER_MM);
        ctx.fillStyle = '#071F49';
        ctx.font = `800 ${Math.round(2.0 * PX_PER_MM)}px ${fontMono}`;
        ctx.textAlign = 'center';
        ctx.fillText(employee.employee_code, barX + barW / 2, qrY + 7.4 * PX_PER_MM);
      } else {
        // Horizontal PVC Front
        const headerH = 12 * PX_PER_MM;
        const grad = ctx.createLinearGradient(0, 0, cardW, 0);
        grad.addColorStop(0, '#071F49');
        grad.addColorStop(1, '#0D3270');
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, cardW, headerH);

        const padX = 3.5 * PX_PER_MM;
        const logoSize = 7.5 * PX_PER_MM;
        const logoY = (headerH - logoSize) / 2;
        ctx.fillStyle = logoImg ? '#FFFFFF' : '#0875F9';
        drawRoundedRectPath(ctx, padX, logoY, logoSize, logoSize, 1.5 * PX_PER_MM);
        ctx.fill();
        if (logoImg) {
          drawImageContain(ctx, logoImg, padX + 4, logoY + 4, logoSize - 8, logoSize - 8);
        } else {
          ctx.fillStyle = '#FFFFFF';
          ctx.font = `800 ${Math.round(2.8 * PX_PER_MM)}px ${fontSans}`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(companyName.slice(0, 2).toUpperCase(), padX + logoSize / 2, logoY + logoSize / 2);
        }

        const textX = padX + logoSize + 2.2 * PX_PER_MM;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.fillStyle = '#FFFFFF';
        ctx.font = `800 ${Math.round(2.8 * PX_PER_MM)}px ${fontSans}`;
        ctx.fillText(truncateTextToWidth(ctx, companyName.toUpperCase(), 38 * PX_PER_MM), textX, logoY + 2);
        ctx.fillStyle = '#BFDBFE';
        ctx.font = `600 ${Math.round(2.0 * PX_PER_MM)}px ${fontSans}`;
        ctx.fillText(truncateTextToWidth(ctx, branchLabel, 38 * PX_PER_MM), textX, logoY + 4.0 * PX_PER_MM);

        // Status chip on right
        const chipW = 16 * PX_PER_MM;
        const chipH = 4.2 * PX_PER_MM;
        const chipX = cardW - padX - chipW;
        const chipY = (headerH - chipH) / 2;
        ctx.fillStyle = statusMeta.bg;
        drawRoundedRectPath(ctx, chipX, chipY, chipW, chipH, 1 * PX_PER_MM);
        ctx.fill();
        ctx.fillStyle = statusMeta.color;
        ctx.font = `800 ${Math.round(1.85 * PX_PER_MM)}px ${fontSans}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(statusMeta.label, chipX + chipW / 2, chipY + chipH / 2 + 1);

        // Stripe
        const stripeGrad = ctx.createLinearGradient(0, 0, cardW, 0);
        stripeGrad.addColorStop(0, '#0875F9');
        stripeGrad.addColorStop(1, '#38BDF8');
        ctx.fillStyle = stripeGrad;
        ctx.fillRect(0, headerH, cardW, 1.0 * PX_PER_MM);

        // Photo
        const photoW = 19 * PX_PER_MM;
        const photoH = 22 * PX_PER_MM;
        const photoX = padX;
        const photoY = headerH + 3.2 * PX_PER_MM;
        ctx.fillStyle = '#F8FAFC';
        drawRoundedRectPath(ctx, photoX, photoY, photoW, photoH, 2.5 * PX_PER_MM);
        ctx.fill();
        ctx.strokeStyle = '#0875F9';
        ctx.lineWidth = 0.55 * PX_PER_MM;
        ctx.stroke();

        ctx.save();
        drawRoundedRectPath(ctx, photoX + 4, photoY + 4, photoW - 8, photoH - 8, 2 * PX_PER_MM);
        ctx.clip();
        if (photoImg) {
          drawImageCover(ctx, photoImg, photoX + 4, photoY + 4, photoW - 8, photoH - 8);
        } else {
          ctx.fillStyle = '#E0EDFF';
          ctx.fillRect(photoX + 4, photoY + 4, photoW - 8, photoH - 8);
          ctx.fillStyle = '#0875F9';
          ctx.font = `800 ${Math.round(5.5 * PX_PER_MM)}px ${fontSans}`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(initials, photoX + photoW / 2, photoY + photoH / 2);
        }
        ctx.restore();

        ctx.fillStyle = '#071F49';
        ctx.font = `800 ${Math.round(2.0 * PX_PER_MM)}px ${fontMono}`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText(employee.employee_code, photoX + photoW / 2, photoY + photoH + 1.4 * PX_PER_MM);

        // QR Code right
        const qrSize = 14.5 * PX_PER_MM;
        const qrX = cardW - padX - qrSize;
        const qrY = headerH + 6.5 * PX_PER_MM;
        ctx.fillStyle = '#FFFFFF';
        drawRoundedRectPath(ctx, qrX, qrY, qrSize, qrSize, 1.5 * PX_PER_MM);
        ctx.fill();
        ctx.strokeStyle = '#CBD5E1';
        ctx.lineWidth = 1.5;
        ctx.stroke();
        if (qrImg) {
          ctx.drawImage(qrImg, qrX + 5, qrY + 5, qrSize - 10, qrSize - 10);
        }

        // Center employee details
        const infoX = photoX + photoW + 3.5 * PX_PER_MM;
        const infoW = qrX - infoX - 2.5 * PX_PER_MM;
        let curY = headerH + 3.5 * PX_PER_MM;
        ctx.textAlign = 'left';
        ctx.fillStyle = '#071F49';
        ctx.font = `800 ${Math.round(3.7 * PX_PER_MM)}px ${fontSans}`;
        ctx.fillText(truncateTextToWidth(ctx, employee.full_name, infoW), infoX, curY);
        curY += 4.6 * PX_PER_MM;

        ctx.fillStyle = '#0875F9';
        ctx.font = `700 ${Math.round(2.5 * PX_PER_MM)}px ${fontSans}`;
        ctx.fillText(truncateTextToWidth(ctx, employee.job_title.toUpperCase(), infoW), infoX, curY);
        curY += 3.4 * PX_PER_MM;

        ctx.fillStyle = '#475569';
        ctx.font = `600 ${Math.round(2.2 * PX_PER_MM)}px ${fontSans}`;
        ctx.fillText(truncateTextToWidth(ctx, employee.department, infoW), infoX, curY);
        curY += 4.0 * PX_PER_MM;

        ctx.fillStyle = '#334155';
        ctx.font = `600 ${Math.round(2.1 * PX_PER_MM)}px ${fontSans}`;
        ctx.fillText(
          `Contrat : ${CONTRACT_SHORT_LABELS[employee.contract_type]} · Embauché : ${formatDate(employee.hire_date)}`,
          infoX,
          curY
        );
        curY += 3.0 * PX_PER_MM;
        if (employee.phone) {
          ctx.fillText(`Tél : ${employee.phone}`, infoX, curY);
        }

        // Footer barcode
        const footerH = 9.5 * PX_PER_MM;
        const footerY = cardH - footerH;
        ctx.fillStyle = '#F8FAFC';
        ctx.fillRect(0, footerY, cardW, footerH);
        ctx.strokeStyle = '#E2E8F0';
        ctx.beginPath();
        ctx.moveTo(0, footerY);
        ctx.lineTo(cardW, footerY);
        ctx.stroke();

        drawBarcodeOnCanvas(ctx, employee.employee_code, padX, footerY + 2 * PX_PER_MM, cardW - padX * 2, 5.2 * PX_PER_MM);
      }
    } else {
      // BACK SIDE (Recto/Verso) with Full Company Info + Imported Signature
      const headerH = 9.5 * PX_PER_MM;
      const grad = ctx.createLinearGradient(0, 0, cardW, 0);
      grad.addColorStop(0, '#071F49');
      grad.addColorStop(1, '#0D3270');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, cardW, headerH);

      const padX = 3.5 * PX_PER_MM;
      ctx.fillStyle = '#FFFFFF';
      ctx.font = `800 ${Math.round(2.2 * PX_PER_MM)}px ${fontSans}`;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(
        truncateTextToWidth(ctx, `${companyName.toUpperCase()} · VERSO`, cardW - 22 * PX_PER_MM),
        padX,
        headerH / 2
      );
      ctx.textAlign = 'right';
      ctx.font = `700 ${Math.round(2.1 * PX_PER_MM)}px ${fontMono}`;
      ctx.fillText(employee.employee_code, cardW - padX, headerH / 2);

      let curY = headerH + 2.8 * PX_PER_MM;
      const boxW = cardW - padX * 2;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';

      // Notice box
      const noticeH = isVertical ? 14.5 * PX_PER_MM : 9.2 * PX_PER_MM;
      ctx.fillStyle = '#F8FAFC';
      drawRoundedRectPath(ctx, padX, curY, boxW, noticeH, 1.5 * PX_PER_MM);
      ctx.fill();
      ctx.strokeStyle = '#E2E8F0';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.fillStyle = '#334155';
      ctx.font = `500 ${Math.round(1.9 * PX_PER_MM)}px ${fontSans}`;
      drawWrappedText(
        ctx,
        `Carte personnelle propriété de ${companyName}. Port obligatoire dans l'établissement et restitution requise en fin de contrat.`,
        padX + 2 * PX_PER_MM,
        curY + 1.8 * PX_PER_MM,
        boxW - 4 * PX_PER_MM,
        2.6 * PX_PER_MM,
        isVertical ? 4 : 2
      );
      curY += noticeH + 2.2 * PX_PER_MM;

      // Two info boxes: Employee Contact & Emergency Contact
      const halfW = (boxW - 2 * PX_PER_MM) / 2;
      const infoBoxH = isVertical ? 12.2 * PX_PER_MM : 9.8 * PX_PER_MM;
      [
        {
          title: 'CONTACT EMPLOYÉ',
          line1: employee.phone || 'Non renseigné',
          line2: employee.email || '—',
        },
        {
          title: "CONTACT D'URGENCE",
          line1: employee.emergency_contact_name || 'Direction RH',
          line2: employee.emergency_contact_phone || companyPhone || '—',
        },
      ].forEach((b, idx) => {
        const bx = padX + idx * (halfW + 2 * PX_PER_MM);
        ctx.fillStyle = '#FFFFFF';
        drawRoundedRectPath(ctx, bx, curY, halfW, infoBoxH, 1.5 * PX_PER_MM);
        ctx.fill();
        ctx.strokeStyle = '#E2E8F0';
        ctx.stroke();

        ctx.fillStyle = '#64748B';
        ctx.font = `700 ${Math.round(1.5 * PX_PER_MM)}px ${fontSans}`;
        ctx.fillText(b.title, bx + 1.8 * PX_PER_MM, curY + 1.5 * PX_PER_MM);

        ctx.fillStyle = '#071F49';
        ctx.font = `800 ${Math.round(2.0 * PX_PER_MM)}px ${fontSans}`;
        ctx.fillText(
          truncateTextToWidth(ctx, b.line1, halfW - 3.6 * PX_PER_MM),
          bx + 1.8 * PX_PER_MM,
          curY + 4.0 * PX_PER_MM
        );

        ctx.fillStyle = '#475569';
        ctx.font = `500 ${Math.round(1.75 * PX_PER_MM)}px ${fontSans}`;
        ctx.fillText(
          truncateTextToWidth(ctx, b.line2, halfW - 3.6 * PX_PER_MM),
          bx + 1.8 * PX_PER_MM,
          curY + 6.9 * PX_PER_MM
        );
      });
      curY += infoBoxH + 2.2 * PX_PER_MM;

      // Full Company Coordinates Box (Adresse, Tél, Email, Site web)
      const compBoxH = isVertical ? 17.5 * PX_PER_MM : 9.2 * PX_PER_MM;
      ctx.fillStyle = '#F0F7FF';
      drawRoundedRectPath(ctx, padX, curY, boxW, compBoxH, 1.5 * PX_PER_MM);
      ctx.fill();
      ctx.strokeStyle = '#BFDBFE';
      ctx.stroke();

      ctx.fillStyle = '#0875F9';
      ctx.font = `800 ${Math.round(1.55 * PX_PER_MM)}px ${fontSans}`;
      ctx.fillText('COORDONNÉES ENTREPRISE', padX + 2 * PX_PER_MM, curY + 1.4 * PX_PER_MM);

      ctx.fillStyle = '#071F49';
      ctx.font = `600 ${Math.round(1.85 * PX_PER_MM)}px ${fontSans}`;
      if (isVertical) {
        let ly = curY + 4.1 * PX_PER_MM;
        ctx.fillText(
          truncateTextToWidth(ctx, `Adresse : ${companyAddressLine}`, boxW - 4 * PX_PER_MM),
          padX + 2 * PX_PER_MM,
          ly
        );
        ly += 2.9 * PX_PER_MM;
        ctx.fillText(
          truncateTextToWidth(ctx, `Tél : ${companyPhone || '—'}`, boxW - 4 * PX_PER_MM),
          padX + 2 * PX_PER_MM,
          ly
        );
        ly += 2.9 * PX_PER_MM;
        ctx.fillText(
          truncateTextToWidth(ctx, `Email : ${companyEmail || '—'}`, boxW - 4 * PX_PER_MM),
          padX + 2 * PX_PER_MM,
          ly
        );
        ly += 2.9 * PX_PER_MM;
        ctx.fillText(
          truncateTextToWidth(ctx, `Web : ${companyWebsiteDisplay || '—'}`, boxW - 4 * PX_PER_MM),
          padX + 2 * PX_PER_MM,
          ly
        );
      } else {
        const lineA = `Adresse : ${companyAddressLine}${companyPhone ? ` · Tél : ${companyPhone}` : ''}`;
        const lineB = [
          companyEmail ? `Email : ${companyEmail}` : '',
          companyWebsiteDisplay ? `Web : ${companyWebsiteDisplay}` : '',
        ]
          .filter(Boolean)
          .join(' · ') || '—';
        ctx.fillText(
          truncateTextToWidth(ctx, lineA, boxW - 4 * PX_PER_MM),
          padX + 2 * PX_PER_MM,
          curY + 3.8 * PX_PER_MM
        );
        ctx.fillText(
          truncateTextToWidth(ctx, lineB, boxW - 4 * PX_PER_MM),
          padX + 2 * PX_PER_MM,
          curY + 6.3 * PX_PER_MM
        );
      }

      // Bottom Signature (imported from Settings) + Barcode
      const footerTop = cardH - (isVertical ? 17.5 * PX_PER_MM : 12.2 * PX_PER_MM);
      ctx.strokeStyle = '#E2E8F0';
      ctx.beginPath();
      ctx.moveTo(padX, footerTop);
      ctx.lineTo(cardW - padX, footerTop);
      ctx.stroke();

      const sigAreaW = isVertical ? 23 * PX_PER_MM : 32 * PX_PER_MM;
      const sigAreaH = isVertical ? 10.5 * PX_PER_MM : 7.0 * PX_PER_MM;
      const sigY = footerTop + 1.2 * PX_PER_MM;

      if (sigImg) {
        drawImageContain(ctx, sigImg, padX, sigY, sigAreaW, sigAreaH);
      }
      ctx.strokeStyle = '#071F49';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(padX, sigY + sigAreaH + 1);
      ctx.lineTo(padX + sigAreaW, sigY + sigAreaH + 1);
      ctx.stroke();

      ctx.fillStyle = '#64748B';
      ctx.font = `700 ${Math.round(1.5 * PX_PER_MM)}px ${fontSans}`;
      ctx.fillText('SIGNATURE DIRECTION RH', padX, sigY + sigAreaH + 2.2 * PX_PER_MM);

      const barX = padX + sigAreaW + 3 * PX_PER_MM;
      const barW = cardW - padX - barX;
      drawBarcodeOnCanvas(
        ctx,
        employee.employee_code,
        barX,
        sigY + sigAreaH * 0.28,
        barW,
        isVertical ? 6.5 * PX_PER_MM : 5.2 * PX_PER_MM
      );
    }

    ctx.restore();

    // Subtle crisp outer border for downloads
    ctx.strokeStyle = '#CBD5E1';
    ctx.lineWidth = 2;
    drawRoundedRectPath(ctx, 1, 1, cardW - 2, cardH - 2, 3.5 * PX_PER_MM);
    ctx.stroke();

    return canvas;
  };

  const triggerDownload = (href: string, filename: string) => {
    const link = document.createElement('a');
    link.href = href;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const safeSlug = `${employee.employee_code}_${employee.full_name}`
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '');

  const handleDownloadImage = async (format: 'png' | 'jpg') => {
    setBusyAction(format);
    try {
      const mime = format === 'png' ? 'image/png' : 'image/jpeg';
      const frontCanvas = await renderCardSideCanvas('front');
      const frontFilename = includeBack
        ? `Badge_${safeSlug}_Recto.${format}`
        : `Badge_${safeSlug}.${format}`;
      triggerDownload(frontCanvas.toDataURL(mime, 0.96), frontFilename);

      if (includeBack) {
        const backCanvas = await renderCardSideCanvas('back');
        await new Promise((resolve) => setTimeout(resolve, 180));
        triggerDownload(backCanvas.toDataURL(mime, 0.96), `Badge_${safeSlug}_Verso.${format}`);
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleDownloadPdf = async () => {
    setBusyAction('pdf');
    try {
      const frontCanvas = await renderCardSideCanvas('front');
      const backCanvas = includeBack ? await renderCardSideCanvas('back') : null;
      const isVertical = orientation === 'vertical';
      const cardWidthMm = isVertical ? 54 : 85.6;
      const cardHeightMm = isVertical ? 85.6 : 54;
      const pdfOrientation = isVertical ? 'portrait' : 'landscape';

      const pdf = new jsPDF({
        orientation: pdfOrientation,
        unit: 'mm',
        format: [cardWidthMm, cardHeightMm],
      });

      pdf.addImage(
        frontCanvas.toDataURL('image/png'),
        'PNG',
        0,
        0,
        cardWidthMm,
        cardHeightMm
      );

      if (backCanvas) {
        pdf.addPage([cardWidthMm, cardHeightMm], pdfOrientation);
        pdf.addImage(
          backCanvas.toDataURL('image/png'),
          'PNG',
          0,
          0,
          cardWidthMm,
          cardHeightMm
        );
      }

      pdf.save(`Badge_${safeSlug}.pdf`);
    } finally {
      setBusyAction(null);
    }
  };

  const handlePrintBadge = async () => {
    setBusyAction('print');
    try {
      const safeLogo = isSafePrintImageSrc(tenant?.logo_url)
        ? `<img src="${escapeHtmlForPrint(tenant?.logo_url)}" alt="Logo" class="company-logo" />`
        : `<div class="company-monogram">${escapeHtmlForPrint(companyName.slice(0, 2).toUpperCase())}</div>`;

      const safePhoto = isSafePrintImageSrc(employee.avatar_url)
        ? `<img src="${escapeHtmlForPrint(employee.avatar_url)}" alt="${escapeHtmlForPrint(employee.full_name)}" class="photo-img" />`
        : `<div class="photo-fallback">${escapeHtmlForPrint(initials)}</div>`;

      const safeSignature = hasSignature
        ? `<img src="${escapeHtmlForPrint(tenant?.signature_url)}" alt="Signature Direction" class="sig-img" />`
        : '';

      const safeQr = qrDataUrl
        ? `<img src="${escapeHtmlForPrint(qrDataUrl)}" alt="QR" class="qr-img" />`
        : '';

      const barcodeSvg = buildBarcodeSvgMarkup(employee.employee_code, 26);

      const isVertical = orientation === 'vertical';
      const cardWidth = isVertical ? '54mm' : '85.6mm';
      const cardHeight = isVertical ? '85.6mm' : '54mm';

      const frontHtml = isVertical
        ? `
          <div class="badge-card badge-vertical">
            <div class="top-band">
              <div class="lanyard-slot"></div>
              <div class="brand-row">
                ${safeLogo}
                <div class="brand-text">
                  <div class="company-name">${escapeHtmlForPrint(companyName)}</div>
                  <div class="branch-name">${escapeHtmlForPrint(branchLabel)}</div>
                </div>
              </div>
              <div class="staff-tag">CARTE PROFESSIONNELLE</div>
            </div>
            <div class="accent-line"></div>
            <div class="v-body">
              <div class="photo-frame">${safePhoto}</div>
              <div class="emp-name">${escapeHtmlForPrint(employee.full_name)}</div>
              <div class="emp-role">${escapeHtmlForPrint(employee.job_title)}</div>
              <div class="emp-dept">${escapeHtmlForPrint(employee.department)}</div>
              <div class="meta-grid">
                <div class="meta-item">
                  <span class="meta-k">MATRICULE</span>
                  <span class="meta-v">${escapeHtmlForPrint(employee.employee_code)}</span>
                </div>
                <div class="meta-item">
                  <span class="meta-k">STATUT</span>
                  <span class="meta-v" style="color:${statusMeta.color};">${escapeHtmlForPrint(statusMeta.label)}</span>
                </div>
                <div class="meta-item">
                  <span class="meta-k">CONTRAT</span>
                  <span class="meta-v">${escapeHtmlForPrint(CONTRACT_SHORT_LABELS[employee.contract_type])}</span>
                </div>
                <div class="meta-item">
                  <span class="meta-k">EMBAUCHÉ</span>
                  <span class="meta-v">${escapeHtmlForPrint(formatDate(employee.hire_date))}</span>
                </div>
              </div>
            </div>
            <div class="v-footer">
              <div class="qr-box">${safeQr}</div>
              <div class="footer-right">
                <div class="barcode-wrap">${barcodeSvg}</div>
                <div class="code-caption">${escapeHtmlForPrint(employee.employee_code)}</div>
              </div>
            </div>
          </div>
        `
        : `
          <div class="badge-card badge-horizontal">
            <div class="h-header">
              <div class="brand-row">
                ${safeLogo}
                <div class="brand-text">
                  <div class="company-name">${escapeHtmlForPrint(companyName)}</div>
                  <div class="branch-name">${escapeHtmlForPrint(branchLabel)}</div>
                </div>
              </div>
              <div class="h-header-right">
                <span class="staff-tag">STAFF ID</span>
                <span class="status-chip" style="color:${statusMeta.color};background:${statusMeta.bg};">${escapeHtmlForPrint(statusMeta.label)}</span>
              </div>
            </div>
            <div class="accent-line"></div>
            <div class="h-body">
              <div class="h-left">
                <div class="photo-frame h-photo">${safePhoto}</div>
                <div class="code-caption" style="margin-top:3px;">${escapeHtmlForPrint(employee.employee_code)}</div>
              </div>
              <div class="h-center">
                <div class="emp-name h-name">${escapeHtmlForPrint(employee.full_name)}</div>
                <div class="emp-role h-role">${escapeHtmlForPrint(employee.job_title)}</div>
                <div class="emp-dept h-dept">${escapeHtmlForPrint(employee.department)}</div>
                <div class="h-meta">
                  <div><span>Contrat :</span> <strong>${escapeHtmlForPrint(CONTRACT_SHORT_LABELS[employee.contract_type])}</strong></div>
                  <div><span>Embauché :</span> <strong>${escapeHtmlForPrint(formatDate(employee.hire_date))}</strong></div>
                  ${employee.phone ? `<div><span>Tél :</span> <strong>${escapeHtmlForPrint(employee.phone)}</strong></div>` : ''}
                </div>
              </div>
              <div class="h-right">
                <div class="qr-box">${safeQr}</div>
              </div>
            </div>
            <div class="h-footer">
              <div class="barcode-wrap h-barcode">${barcodeSvg}</div>
            </div>
          </div>
        `;

      const backHtml = includeBack
        ? `
          <div class="badge-card badge-back ${isVertical ? 'badge-vertical' : 'badge-horizontal'}">
            <div class="back-header">
              <span>${escapeHtmlForPrint(companyName)} — VERSO OFFICIEL</span>
              <span>${escapeHtmlForPrint(employee.employee_code)}</span>
            </div>
            <div class="back-body">
              <div class="notice-box">
                Cette carte est personnelle et demeure la propriété de <strong>${escapeHtmlForPrint(companyName)}</strong>. Port obligatoire dans l&apos;enceinte de l&apos;entreprise.
              </div>
              <div class="back-info-grid">
                <div class="back-box">
                  <div class="meta-k">CONTACT EMPLOYÉ</div>
                  <div class="back-line">${escapeHtmlForPrint(employee.phone || 'Non renseigné')}</div>
                  <div class="back-sub">${escapeHtmlForPrint(employee.email || '—')}</div>
                </div>
                <div class="back-box">
                  <div class="meta-k">CONTACT D&apos;URGENCE</div>
                  <div class="back-line">${escapeHtmlForPrint(employee.emergency_contact_name || 'Direction RH')}</div>
                  <div class="back-sub">${escapeHtmlForPrint(employee.emergency_contact_phone || companyPhone || '—')}</div>
                </div>
              </div>
              <div class="back-company-contact">
                <div class="meta-k" style="color:#0875F9;margin-bottom:0.5mm;">COORDONNÉES ENTREPRISE</div>
                <div><strong>Adresse :</strong> ${escapeHtmlForPrint(companyAddressLine)}</div>
                <div><strong>Tél :</strong> ${escapeHtmlForPrint(companyPhone || '—')}${companyEmail ? ` · <strong>Email :</strong> ${escapeHtmlForPrint(companyEmail)}` : ''}</div>
                ${companyWebsiteDisplay ? `<div><strong>Site web :</strong> ${escapeHtmlForPrint(companyWebsiteDisplay)}</div>` : ''}
              </div>
              <div class="back-sign-row">
                <div class="sig-col">
                  ${safeSignature ? `<div class="sig-box">${safeSignature}</div>` : '<div class="sig-spacer"></div>'}
                  <div class="sign-line"></div>
                  <div class="meta-k">SIGNATURE DIRECTION RH</div>
                </div>
                <div class="back-barcode-wrap">
                  ${barcodeSvg}
                </div>
              </div>
            </div>
          </div>
        `
        : '';

      const html = `<!doctype html>
<html lang="fr">
<head>
  <meta charset="utf-8" />
  <title>Badge Professionnel — ${escapeHtmlForPrint(employee.full_name)}</title>
  <style>
    @page { size: ${cardWidth} ${cardHeight}; margin: 0; }
    * { box-sizing: border-box; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
    html, body {
      margin: 0;
      padding: 0;
      font-family: 'Segoe UI', Arial, sans-serif;
      background: #ffffff;
      color: #071F49;
    }
    .cards-stage {
      display: block;
    }
    .badge-card {
      width: ${cardWidth};
      height: ${cardHeight};
      border-radius: 3.5mm;
      overflow: hidden;
      background: #ffffff;
      display: flex;
      flex-direction: column;
      position: relative;
      page-break-after: always;
      break-after: page;
    }
    .badge-card:last-child {
      page-break-after: auto;
      break-after: auto;
    }
    .top-band, .h-header, .back-header {
      background: linear-gradient(135deg, #071F49 0%, #0D3270 100%);
      color: #ffffff;
    }
    .top-band {
      padding: 3.2mm 3.5mm 2.8mm;
      text-align: center;
    }
    .lanyard-slot {
      width: 11mm;
      height: 1.8mm;
      border-radius: 1mm;
      background: rgba(255,255,255,0.28);
      margin: 0 auto 2mm;
    }
    .brand-row {
      display: flex;
      align-items: center;
      gap: 2mm;
      text-align: left;
    }
    .company-logo {
      width: 7mm;
      height: 7mm;
      object-fit: contain;
      background: #ffffff;
      border-radius: 1.5mm;
      padding: 0.6mm;
      flex-shrink: 0;
    }
    .company-monogram {
      width: 7mm;
      height: 7mm;
      border-radius: 1.5mm;
      background: #0875F9;
      color: #ffffff;
      font-size: 8px;
      font-weight: 800;
      display: flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
    }
    .brand-text { min-width: 0; flex: 1; }
    .company-name {
      font-size: 8.5px;
      font-weight: 800;
      letter-spacing: 0.2px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      text-transform: uppercase;
    }
    .branch-name {
      font-size: 6.5px;
      color: #bfdbfe;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .staff-tag {
      display: inline-block;
      margin-top: 1.8mm;
      padding: 0.6mm 2.2mm;
      border-radius: 1mm;
      background: rgba(8,117,249,0.35);
      border: 0.2mm solid rgba(56,189,248,0.5);
      font-size: 6px;
      font-weight: 800;
      letter-spacing: 0.8px;
      color: #e0f2fe;
    }
    .accent-line {
      height: 1mm;
      background: linear-gradient(90deg, #0875F9 0%, #38BDF8 100%);
      flex-shrink: 0;
    }
    .v-body {
      flex: 1;
      padding: 2.5mm 3.5mm 1.5mm;
      display: flex;
      flex-direction: column;
      align-items: center;
      text-align: center;
    }
    .photo-frame {
      width: 19mm;
      height: 19mm;
      border-radius: 3mm;
      border: 0.6mm solid #0875F9;
      padding: 0.5mm;
      background: #f8fafc;
      overflow: hidden;
      margin-bottom: 1.8mm;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .photo-img { width: 100%; height: 100%; object-fit: cover; border-radius: 2mm; }
    .photo-fallback {
      width: 100%; height: 100%; border-radius: 2mm;
      background: #e0edff; color: #0875F9; font-weight: 800; font-size: 16px;
      display: flex; align-items: center; justify-content: center;
    }
    .emp-name { font-size: 10.5px; font-weight: 800; color: #071F49; line-height: 1.15; }
    .emp-role { font-size: 7.5px; font-weight: 700; color: #0875F9; text-transform: uppercase; letter-spacing: 0.3px; margin-top: 0.6mm; }
    .emp-dept { font-size: 6.5px; color: #64748b; margin-bottom: 2mm; }
    .meta-grid {
      width: 100%; display: grid; grid-template-columns: 1fr 1fr; gap: 1.2mm;
      background: #f8fafc; border: 0.25mm solid #e2e8f0; border-radius: 2mm;
      padding: 1.6mm 2mm; text-align: left;
    }
    .meta-item { display: flex; flex-direction: column; }
    .meta-k { font-size: 4.8px; font-weight: 700; color: #64748b; letter-spacing: 0.3px; }
    .meta-v { font-size: 6.8px; font-weight: 800; color: #071F49; }
    .v-footer {
      padding: 1.8mm 3.5mm 2.5mm; border-top: 0.25mm solid #e2e8f0;
      display: flex; align-items: center; gap: 2.5mm; background: #ffffff;
    }
    .qr-box {
      width: 10.5mm; height: 10.5mm; border: 0.25mm solid #cbd5e1;
      border-radius: 1.2mm; padding: 0.5mm; background: #ffffff; flex-shrink: 0;
    }
    .qr-img { width: 100%; height: 100%; display: block; }
    .footer-right { flex: 1; min-width: 0; text-align: center; }
    .barcode-wrap { width: 100%; height: 6.5mm; overflow: hidden; }
    .code-caption { font-size: 6px; font-weight: 800; letter-spacing: 1px; color: #071F49; font-family: monospace; margin-top: 0.4mm; }

    .h-header { padding: 2.2mm 3.5mm; display: flex; align-items: center; justify-content: space-between; gap: 2mm; }
    .h-header-right { display: flex; align-items: center; gap: 1.5mm; flex-shrink: 0; }
    .h-header-right .staff-tag { margin-top: 0; }
    .status-chip { padding: 0.6mm 1.8mm; border-radius: 1mm; font-size: 5.5px; font-weight: 800; }
    .h-body { flex: 1; padding: 2.5mm 3.5mm 1.5mm; display: flex; align-items: center; gap: 3mm; }
    .h-left { display: flex; flex-direction: column; align-items: center; flex-shrink: 0; }
    .h-photo { width: 18mm; height: 20mm; margin-bottom: 0; }
    .h-center { flex: 1; min-width: 0; text-align: left; }
    .h-name { font-size: 11px; }
    .h-role { font-size: 7.5px; }
    .h-dept { font-size: 6.5px; margin-bottom: 1.5mm; }
    .h-meta { font-size: 6.5px; color: #334155; line-height: 1.45; }
    .h-meta span { color: #64748b; }
    .h-right { flex-shrink: 0; }
    .h-right .qr-box { width: 13mm; height: 13mm; }
    .h-footer { padding: 1mm 3.5mm 2mm; border-top: 0.25mm solid #e2e8f0; }
    .h-barcode { height: 5.2mm; }

    .back-header {
      padding: 2mm 3.5mm; display: flex; justify-content: space-between; align-items: center;
      font-size: 6.8px; font-weight: 800; letter-spacing: 0.4px;
    }
    .back-body {
      flex: 1; padding: 2.2mm 3.5mm; display: flex; flex-direction: column;
      justify-content: space-between; gap: 1.4mm; font-size: 5.8px; color: #334155;
    }
    .notice-box {
      background: #f8fafc; border: 0.25mm solid #e2e8f0; border-radius: 1.5mm;
      padding: 1.4mm 2mm; line-height: 1.3; text-align: justify;
    }
    .back-info-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 1.4mm; }
    .back-box { border: 0.25mm solid #e2e8f0; border-radius: 1.5mm; padding: 1.3mm 1.8mm; background: #ffffff; }
    .back-line { font-size: 6.2px; font-weight: 800; color: #071F49; margin-top: 0.3mm; }
    .back-sub { font-size: 5.3px; color: #475569; word-break: break-all; }
    .back-company-contact {
      background: #f0f7ff; border: 0.25mm solid #bfdbfe; border-radius: 1.5mm;
      padding: 1.3mm 1.8mm; font-size: 5.4px; line-height: 1.38; color: #071F49;
    }
    .back-sign-row {
      display: flex; align-items: flex-end; justify-content: space-between; gap: 3mm;
      padding-top: 1.2mm; border-top: 0.25mm solid #e2e8f0;
    }
    .sig-col { flex-shrink: 0; }
    .sig-box { height: 7.5mm; max-width: 24mm; display: flex; align-items: flex-end; }
    .sig-img { max-height: 7.2mm; max-width: 24mm; object-fit: contain; display: block; }
    .sig-spacer { height: 5.5mm; }
    .sign-line { width: 23mm; border-bottom: 0.3mm solid #071F49; margin-bottom: 0.5mm; }
    .back-barcode-wrap { flex: 1; height: 5.5mm; overflow: hidden; }
    @media print {
      html, body { margin: 0; padding: 0; }
    }
  </style>
</head>
<body>
  <div class="cards-stage">
    ${frontHtml}
    ${backHtml}
  </div>
</body>
</html>`;

      await printHtmlViaHiddenFrame(html);
    } finally {
      setBusyAction(null);
    }
  };

  return (
    <Modal
      isOpen={Boolean(employee)}
      onClose={onClose}
      title="Badge professionnel employé"
      subtitle={`${employee.full_name} · Matricule ${employee.employee_code}`}
      size="lg"
    >
      <div className="space-y-4">
        {/* Controls Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-50 border border-slate-200 rounded-2xl p-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-bold text-[#071F49]">Format :</span>
            <button
              type="button"
              onClick={() => setOrientation('vertical')}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-colors ${
                orientation === 'vertical'
                  ? 'bg-[#0875F9] text-white border-[#0875F9]'
                  : 'bg-white text-slate-600 border-slate-200 hover:border-[#0875F9]'
              }`}
            >
              Portrait (Lanyard 54×85 mm)
            </button>
            <button
              type="button"
              onClick={() => setOrientation('horizontal')}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition-colors ${
                orientation === 'horizontal'
                  ? 'bg-[#0875F9] text-white border-[#0875F9]'
                  : 'bg-white text-slate-600 border-slate-200 hover:border-[#0875F9]'
              }`}
            >
              Paysage (PVC 85×54 mm)
            </button>
          </div>

          <label className="flex items-center gap-2 text-xs font-semibold text-[#071F49] cursor-pointer">
            <input
              type="checkbox"
              checked={includeBack}
              onChange={(e) => setIncludeBack(e.target.checked)}
              className="rounded border-slate-300 text-[#0875F9]"
            />
            Inclure le Verso (Recto + Verso)
          </label>
        </div>

        {/* Live Corporate Badge Preview Stage */}
        <div className="bg-slate-100/90 border border-slate-200 rounded-2xl p-5 flex flex-wrap items-start justify-center gap-6 overflow-x-auto">
          {/* FRONT CARD */}
          {orientation === 'vertical' ? (
            <div className="w-[246px] h-[388px] rounded-2xl bg-white border border-slate-200 shadow-lg overflow-hidden flex flex-col shrink-0">
              <div className="bg-gradient-to-br from-[#071F49] to-[#0D3270] text-white px-4 pt-3 pb-3 text-center">
                <div className="w-11 h-1.5 rounded-full bg-white/30 mx-auto mb-2.5" />
                <div className="flex items-center gap-2.5 text-left">
                  {tenant?.logo_url ? (
                    <img
                      src={tenant.logo_url}
                      alt={companyName}
                      className="w-9 h-9 rounded-lg object-contain bg-white p-1 shrink-0"
                    />
                  ) : (
                    <div className="w-9 h-9 rounded-lg bg-[#0875F9] text-white text-xs font-extrabold flex items-center justify-center shrink-0">
                      {companyName.slice(0, 2).toUpperCase()}
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-extrabold uppercase tracking-wide truncate">
                      {companyName}
                    </p>
                    <p className="text-[10px] text-blue-200 truncate">{branchLabel}</p>
                  </div>
                </div>
                <span className="inline-block mt-2.5 px-2.5 py-0.5 rounded bg-[#0875F9]/35 border border-sky-300/40 text-[9px] font-extrabold tracking-widest text-sky-100">
                  CARTE PROFESSIONNELLE
                </span>
              </div>

              <div className="h-1 bg-gradient-to-r from-[#0875F9] to-[#38BDF8] shrink-0" />

              <div className="flex-1 px-4 pt-3 pb-2 flex flex-col items-center text-center">
                <div className="w-20 h-20 rounded-2xl border-2 border-[#0875F9] p-0.5 bg-slate-50 overflow-hidden mb-2 flex items-center justify-center">
                  {employee.avatar_url ? (
                    <img
                      src={employee.avatar_url}
                      alt={employee.full_name}
                      className="w-full h-full object-cover rounded-xl"
                    />
                  ) : (
                    <div className="w-full h-full rounded-xl bg-blue-50 text-[#0875F9] font-extrabold text-xl flex items-center justify-center">
                      {initials}
                    </div>
                  )}
                </div>

                <h3 className="text-sm font-extrabold text-[#071F49] leading-tight">
                  {employee.full_name}
                </h3>
                <p className="text-[11px] font-bold text-[#0875F9] uppercase tracking-wide mt-0.5">
                  {employee.job_title}
                </p>
                <p className="text-[10px] text-slate-500 mb-2.5">{employee.department}</p>

                <div className="w-full grid grid-cols-2 gap-1.5 bg-slate-50 border border-slate-200 rounded-xl p-2 text-left">
                  <div>
                    <span className="block text-[8px] font-bold text-slate-400">MATRICULE</span>
                    <span className="text-[10px] font-extrabold text-[#071F49] tabular-nums">
                      {employee.employee_code}
                    </span>
                  </div>
                  <div>
                    <span className="block text-[8px] font-bold text-slate-400">STATUT</span>
                    <span
                      className="text-[10px] font-extrabold"
                      style={{ color: statusMeta.color }}
                    >
                      {statusMeta.label}
                    </span>
                  </div>
                  <div>
                    <span className="block text-[8px] font-bold text-slate-400">CONTRAT</span>
                    <span className="text-[10px] font-extrabold text-[#071F49]">
                      {CONTRACT_SHORT_LABELS[employee.contract_type]}
                    </span>
                  </div>
                  <div>
                    <span className="block text-[8px] font-bold text-slate-400">EMBAUCHÉ</span>
                    <span className="text-[10px] font-extrabold text-[#071F49]">
                      {formatDate(employee.hire_date)}
                    </span>
                  </div>
                </div>
              </div>

              <div className="px-4 py-2.5 border-t border-slate-200 bg-white flex items-center gap-2.5">
                <div className="w-11 h-11 rounded-lg border border-slate-200 p-0.5 bg-white shrink-0 flex items-center justify-center">
                  {qrDataUrl ? (
                    <img src={qrDataUrl} alt="QR Code" className="w-full h-full object-contain" />
                  ) : (
                    <RefreshCw className="w-4 h-4 text-slate-300 animate-spin" />
                  )}
                </div>
                <div className="flex-1 min-w-0 text-center">
                  <svg
                    viewBox={`0 0 ${Math.ceil(barcodeTotalWidth)} 22`}
                    className="w-full h-5"
                    preserveAspectRatio="none"
                  >
                    {(() => {
                      let x = 0;
                      return barcodeWidths.map((w, idx) => {
                        const barW = w * 1.35;
                        const curX = x;
                        x += barW + 0.65;
                        return idx % 2 === 0 ? (
                          <rect
                            key={idx}
                            x={curX}
                            y={0}
                            width={barW}
                            height={22}
                            fill="#071F49"
                          />
                        ) : null;
                      });
                    })()}
                  </svg>
                  <p className="text-[9px] font-extrabold font-mono tracking-widest text-[#071F49] mt-0.5">
                    {employee.employee_code}
                  </p>
                </div>
              </div>
            </div>
          ) : (
            <div className="w-[388px] h-[246px] rounded-2xl bg-white border border-slate-200 shadow-lg overflow-hidden flex flex-col shrink-0">
              <div className="bg-gradient-to-r from-[#071F49] to-[#0D3270] text-white px-4 py-2.5 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  {tenant?.logo_url ? (
                    <img
                      src={tenant.logo_url}
                      alt={companyName}
                      className="w-8 h-8 rounded-lg object-contain bg-white p-0.5 shrink-0"
                    />
                  ) : (
                    <div className="w-8 h-8 rounded-lg bg-[#0875F9] text-white text-xs font-extrabold flex items-center justify-center shrink-0">
                      {companyName.slice(0, 2).toUpperCase()}
                    </div>
                  )}
                  <div className="min-w-0">
                    <p className="text-xs font-extrabold uppercase truncate">{companyName}</p>
                    <p className="text-[10px] text-blue-200 truncate">{branchLabel}</p>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <span className="px-2 py-0.5 rounded bg-[#0875F9]/35 border border-sky-300/40 text-[9px] font-extrabold text-sky-100">
                    STAFF ID
                  </span>
                  <span
                    className="px-2 py-0.5 rounded text-[9px] font-extrabold"
                    style={{ color: statusMeta.color, backgroundColor: statusMeta.bg }}
                  >
                    {statusMeta.label}
                  </span>
                </div>
              </div>

              <div className="h-1 bg-gradient-to-r from-[#0875F9] to-[#38BDF8] shrink-0" />

              <div className="flex-1 px-4 py-3 flex items-center gap-3.5">
                <div className="flex flex-col items-center shrink-0">
                  <div className="w-20 h-24 rounded-xl border-2 border-[#0875F9] p-0.5 bg-slate-50 overflow-hidden flex items-center justify-center">
                    {employee.avatar_url ? (
                      <img
                        src={employee.avatar_url}
                        alt={employee.full_name}
                        className="w-full h-full object-cover rounded-lg"
                      />
                    ) : (
                      <div className="w-full h-full rounded-lg bg-blue-50 text-[#0875F9] font-extrabold text-xl flex items-center justify-center">
                        {initials}
                      </div>
                    )}
                  </div>
                  <span className="text-[9px] font-extrabold font-mono text-[#071F49] mt-1">
                    {employee.employee_code}
                  </span>
                </div>

                <div className="flex-1 min-w-0 space-y-1">
                  <h3 className="text-base font-extrabold text-[#071F49] leading-tight truncate">
                    {employee.full_name}
                  </h3>
                  <p className="text-[11px] font-bold text-[#0875F9] uppercase tracking-wide truncate">
                    {employee.job_title}
                  </p>
                  <p className="text-[11px] text-slate-500 flex items-center gap-1 truncate">
                    <Building2 className="w-3 h-3 text-[#0875F9]" />
                    {employee.department}
                  </p>
                  <div className="pt-1 space-y-0.5 text-[10px] text-slate-600">
                    <p>
                      <span className="text-slate-400">Contrat :</span>{' '}
                      <strong className="text-[#071F49]">
                        {CONTRACT_SHORT_LABELS[employee.contract_type]}
                      </strong>
                    </p>
                    <p>
                      <span className="text-slate-400">Embauché le :</span>{' '}
                      <strong className="text-[#071F49]">{formatDate(employee.hire_date)}</strong>
                    </p>
                    {employee.phone && (
                      <p className="flex items-center gap-1">
                        <Phone className="w-2.5 h-2.5 text-[#0875F9]" />
                        <strong className="text-[#071F49]">{employee.phone}</strong>
                      </p>
                    )}
                  </div>
                </div>

                <div className="w-16 h-16 rounded-xl border border-slate-200 p-1 bg-white shrink-0 flex items-center justify-center">
                  {qrDataUrl ? (
                    <img src={qrDataUrl} alt="QR Code" className="w-full h-full object-contain" />
                  ) : (
                    <RefreshCw className="w-4 h-4 text-slate-300 animate-spin" />
                  )}
                </div>
              </div>

              <div className="px-4 py-1.5 border-t border-slate-200 bg-slate-50/60">
                <svg
                  viewBox={`0 0 ${Math.ceil(barcodeTotalWidth)} 18`}
                  className="w-full h-4"
                  preserveAspectRatio="none"
                >
                  {(() => {
                    let x = 0;
                    return barcodeWidths.map((w, idx) => {
                      const barW = w * 1.35;
                      const curX = x;
                      x += barW + 0.65;
                      return idx % 2 === 0 ? (
                        <rect
                          key={idx}
                          x={curX}
                          y={0}
                          width={barW}
                          height={18}
                          fill="#071F49"
                        />
                      ) : null;
                    });
                  })()}
                </svg>
              </div>
            </div>
          )}

          {/* BACK CARD */}
          {includeBack && (
            <div
              className={`rounded-2xl bg-white border border-slate-200 shadow-lg overflow-hidden flex flex-col shrink-0 ${
                orientation === 'vertical' ? 'w-[246px] h-[388px]' : 'w-[388px] h-[246px]'
              }`}
            >
              <div className="bg-gradient-to-r from-[#071F49] to-[#0D3270] text-white px-4 py-2 flex items-center justify-between text-[10px] font-extrabold tracking-wide">
                <span className="flex items-center gap-1.5 truncate">
                  <ShieldCheck className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
                  {companyName} · VERSO
                </span>
                <span className="font-mono">{employee.employee_code}</span>
              </div>

              <div className="flex-1 p-3 flex flex-col justify-between gap-1.5 text-[9.5px] text-slate-600">
                <div className="rounded-xl bg-slate-50 border border-slate-200 p-2 text-[9px] leading-snug">
                  Carte personnelle propriété de <strong className="text-[#071F49]">{companyName}</strong>. Port obligatoire dans l&apos;établissement.
                </div>

                <div className="grid grid-cols-2 gap-1.5">
                  <div className="rounded-xl border border-slate-200 p-1.5 bg-white">
                    <span className="block text-[7.5px] font-bold text-slate-400">CONTACT EMPLOYÉ</span>
                    <p className="font-bold text-[#071F49] mt-0.5 truncate">
                      {employee.phone || 'Non renseigné'}
                    </p>
                    <p className="text-[8.5px] text-slate-500 truncate">{employee.email || '—'}</p>
                  </div>
                  <div className="rounded-xl border border-slate-200 p-1.5 bg-white">
                    <span className="block text-[7.5px] font-bold text-slate-400">URGENCE</span>
                    <p className="font-bold text-[#071F49] mt-0.5 truncate">
                      {employee.emergency_contact_name || 'Direction RH'}
                    </p>
                    <p className="text-[8.5px] text-slate-500 truncate">
                      {employee.emergency_contact_phone || companyPhone || '—'}
                    </p>
                  </div>
                </div>

                {/* Company Address, Email, Website imported from Settings */}
                <div className="rounded-xl border border-blue-200/80 bg-blue-50/60 p-2 text-[8.5px] text-[#071F49] space-y-0.5">
                  <span className="block text-[7.5px] font-extrabold text-[#0875F9] tracking-wide">
                    COORDONNÉES ENTREPRISE
                  </span>
                  <p className="flex items-center gap-1 truncate">
                    <MapPin className="w-2.5 h-2.5 text-[#0875F9] shrink-0" />
                    <span className="truncate">{companyAddressLine}</span>
                  </p>
                  <p className="flex items-center gap-1 truncate">
                    <Phone className="w-2.5 h-2.5 text-[#0875F9] shrink-0" />
                    <span className="truncate">{companyPhone || '—'}</span>
                  </p>
                  {companyEmail && (
                    <p className="flex items-center gap-1 truncate">
                      <Mail className="w-2.5 h-2.5 text-[#0875F9] shrink-0" />
                      <span className="truncate">{companyEmail}</span>
                    </p>
                  )}
                  {companyWebsiteDisplay && (
                    <p className="flex items-center gap-1 truncate">
                      <Globe className="w-2.5 h-2.5 text-[#0875F9] shrink-0" />
                      <span className="truncate">{companyWebsiteDisplay}</span>
                    </p>
                  )}
                </div>

                {/* Imported Authorized Signature + Barcode */}
                <div className="pt-1.5 border-t border-slate-200 flex items-end justify-between gap-2.5">
                  <div className="shrink-0">
                    <div className="h-7 w-24 flex items-end">
                      {hasSignature && (
                        <img
                          src={tenant?.signature_url}
                          alt="Signature Direction"
                          className="max-h-7 max-w-24 object-contain"
                        />
                      )}
                    </div>
                    <div className="w-24 border-b border-[#071F49]" />
                    <span className="text-[7.5px] font-bold text-slate-400 flex items-center gap-1 mt-0.5">
                      <UserCheck className="w-2.5 h-2.5" /> SIGNATURE DIRECTION RH
                    </span>
                  </div>
                  <div className="flex-1 min-w-0">
                    <svg
                      viewBox={`0 0 ${Math.ceil(barcodeTotalWidth)} 18`}
                      className="w-full h-4"
                      preserveAspectRatio="none"
                    >
                      {(() => {
                        let x = 0;
                        return barcodeWidths.map((w, idx) => {
                          const barW = w * 1.35;
                          const curX = x;
                          x += barW + 0.65;
                          return idx % 2 === 0 ? (
                            <rect
                              key={idx}
                              x={curX}
                              y={0}
                              width={barW}
                              height={18}
                              fill="#071F49"
                            />
                          ) : null;
                        });
                      })()}
                    </svg>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer Actions: Download PDF, PNG, JPG + Print */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2 border-t border-slate-100">
          <div className="text-[11px] text-slate-500 space-y-0.5">
            <p>
              Dimensions exactes CR80 ({orientation === 'vertical' ? '54 × 85,6 mm' : '85,6 × 54 mm'}) · PDF 2 pages (Recto / Verso) &amp; PNG/JPG sans marge.
            </p>
            {!hasSignature && (
              <p className="text-[10.5px] text-amber-700 font-medium">
                Astuce : importez la signature de direction et votre site web dans Paramètres &gt; Entreprise pour les inclure automatiquement.
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-50"
            >
              Fermer
            </button>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => handleDownloadImage('png')}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 bg-white hover:border-[#0875F9] text-[#071F49] text-xs font-bold disabled:opacity-60"
            >
              <ImageIcon className="w-3.5 h-3.5 text-[#0875F9]" />
              {busyAction === 'png' ? 'PNG...' : 'PNG'}
            </button>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => handleDownloadImage('jpg')}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 bg-white hover:border-[#0875F9] text-[#071F49] text-xs font-bold disabled:opacity-60"
            >
              <ImageIcon className="w-3.5 h-3.5 text-[#10B981]" />
              {busyAction === 'jpg' ? 'JPG...' : 'JPG'}
            </button>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={handleDownloadPdf}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#071F49] hover:bg-[#0D3270] text-white text-xs font-bold disabled:opacity-60"
            >
              <FileDown className="w-3.5 h-3.5 text-[#38BDF8]" />
              {busyAction === 'pdf' ? 'PDF...' : 'PDF'}
            </button>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={handlePrintBadge}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#0875F9] hover:bg-[#0662D4] text-white text-xs font-bold shadow-xs disabled:opacity-60"
            >
              <Printer className="w-3.5 h-3.5" />
              {busyAction === 'print' ? 'Impression...' : 'Imprimer'}
            </button>
          </div>
        </div>
      </div>
    </Modal>
  );
};
