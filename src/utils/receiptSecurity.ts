import QRCode from 'qrcode';
import type { Tenant, TenantSettings } from '../types/database';

export type ReceiptDocType =
  | 'SALE'
  | 'MOBILE_MONEY'
  | 'LEDGER'
  | 'CASH_SESSION'
  | 'RETURN'
  | 'INVENTORY'
  | 'PURCHASE'
  | 'SUPPLIER_LEDGER'
  | 'TRANSFER'
  | 'QUOTE'
  | 'REPORT'
  | 'SAAS_INVOICE'
  | 'LABEL';

export interface ReceiptSecurityPayload {
  v: 1;
  d: ReceiptDocType;
  r: string;
  t: string;
  n: string;
  m: string;
  c: string;
  dt: string;
  a: string;
  s: string;
}

export interface ReceiptSecurityBundle {
  payload: ReceiptSecurityPayload;
  token: string;
  verifyUrl: string;
  signatureCode: string;
}

export interface ReceiptVerificationResult {
  status: 'valid' | 'tampered' | 'invalid_format' | 'manual_lookup';
  payload?: ReceiptSecurityPayload;
  referenceQuery?: string;
  message: string;
}

const SEAL_SALT = 'POSTECH-SEC-2026-HAITI-AUTH-V1';
const DOCUMENT_PRINT_PREFERENCES_KEY = 'pos_tech_document_print_preferences_v1';
const TRANSPARENT_PIXEL_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/Y5sAAAAASUVORK5CYII=';

export const DOCUMENT_FONT_FAMILIES = [
  'Arial',
  'Georgia',
  'Verdana',
  'Tahoma',
  'Trebuchet MS',
  'Times New Roman',
  'Courier New',
  'Calibri',
  'Garamond',
  'Lucida Sans',
] as const;

type DocumentPrintPreferences = {
  logoUrl?: string;
  watermarkEnabled: boolean;
  showQr: boolean;
  fontFamily: (typeof DOCUMENT_FONT_FAMILIES)[number];
};

function getDocumentPrintPreferences(): DocumentPrintPreferences {
  const defaultPreferences: DocumentPrintPreferences = {
    watermarkEnabled: true,
    showQr: false,
    fontFamily: 'Georgia',
  };
  if (typeof localStorage === 'undefined') return defaultPreferences;

  const raw = localStorage.getItem(DOCUMENT_PRINT_PREFERENCES_KEY);
  if (!raw) return defaultPreferences;

  const parsed = JSON.parse(raw) as Partial<DocumentPrintPreferences>;
  const safeFontFamily = DOCUMENT_FONT_FAMILIES.find((family) => family === parsed.fontFamily) || 'Georgia';
  return {
    logoUrl: isSafePrintImageSrc(parsed.logoUrl) ? parsed.logoUrl || undefined : undefined,
    watermarkEnabled: parsed.watermarkEnabled !== false,
    showQr: parsed.showQr === true,
    fontFamily: safeFontFamily,
  };
}

export function updateDocumentPrintPreferences(tenant: Tenant, settings: TenantSettings): void {
  if (typeof localStorage === 'undefined') return;

  const preferences: DocumentPrintPreferences = {
    logoUrl: isSafePrintImageSrc(tenant.logo_url) ? tenant.logo_url : undefined,
    watermarkEnabled: settings.document_watermark_enabled !== false,
    showQr: settings.document_show_qr === true,
    fontFamily:
      DOCUMENT_FONT_FAMILIES.find((family) => family === settings.document_font_family) || 'Georgia',
  };
  localStorage.setItem(DOCUMENT_PRINT_PREFERENCES_KEY, JSON.stringify(preferences));
}

export function getDocumentPdfFont(
  fontFamily: TenantSettings['document_font_family']
): 'helvetica' | 'times' | 'courier' {
  if (fontFamily === 'Courier New') return 'courier';
  if (fontFamily === 'Georgia' || fontFamily === 'Times New Roman' || fontFamily === 'Garamond') {
    return 'times';
  }
  return 'helvetica';
}

function fnv1aHex(input: string, seed = 0x811c9dc5): string {
  let hash = seed >>> 0;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).toUpperCase().padStart(8, '0');
}

function computeReceiptSignature(
  d: ReceiptDocType,
  r: string,
  t: string,
  m: string,
  c: string,
  dt: string
): string {
  const canonical = `${SEAL_SALT}|${d}|${r.trim()}|${t.trim()}|${m.trim()}|${c.trim().toUpperCase()}|${dt.trim()}`;
  const h1 = fnv1aHex(canonical, 0x811c9dc5);
  const h2 = fnv1aHex(`${canonical.split('').reverse().join('')}|${h1}`, 0x9e3779b1);
  return `PT-${h1.slice(0, 4)}-${h2.slice(0, 4)}`;
}

/**
 * Génère un numéro de facture / reçu sécurisé avec somme de contrôle (sans préfixe VNT-)
 * Format : FAC-YYMMDD-XXXXXX-CHK4
 */
export function generateSecureReceiptNumber(
  prefix: 'FAC' | 'MMT' | 'GLV' | 'SES' | 'RET' | 'AVR' | 'INV' | 'ACH' | 'PAYF' | 'GLF' | 'FID' | 'TRF' | 'DEV' | 'SAAS' = 'FAC'
): string {
  const now = new Date();
  const yy = String(now.getFullYear()).slice(-2);
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  const datePart = `${yy}${mm}${dd}`;

  const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  let randomPart = '';

  if (typeof window !== 'undefined' && window.crypto?.getRandomValues) {
    const bytes = new Uint8Array(6);
    window.crypto.getRandomValues(bytes);
    for (let i = 0; i < bytes.length; i++) {
      randomPart += alphabet[bytes[i] % alphabet.length];
    }
  } else {
    for (let i = 0; i < 6; i++) {
      randomPart += alphabet[Math.floor(Math.random() * alphabet.length)];
    }
  }

  const checksum = fnv1aHex(`${prefix}-${datePart}-${randomPart}-${SEAL_SALT}`).slice(0, 4);
  return `${prefix}-${datePart}-${randomPart}-${checksum}`;
}

function toBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(token: string): string {
  const base64 = token.replace(/-/g, '+').replace(/_/g, '/');
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

export function buildReceiptSecurityBundle(params: {
  docType: ReceiptDocType;
  ref: string;
  tenantId: string;
  tenantName: string;
  total: number;
  currency: string;
  createdAt: string;
  actor: string;
}): ReceiptSecurityBundle {
  const amountStr = Number(params.total || 0).toFixed(2);
  const signatureCode = computeReceiptSignature(
    params.docType,
    params.ref,
    params.tenantId,
    amountStr,
    params.currency,
    params.createdAt
  );

  const payload: ReceiptSecurityPayload = {
    v: 1,
    d: params.docType,
    r: params.ref,
    t: params.tenantId,
    n: params.tenantName.slice(0, 48),
    m: amountStr,
    c: params.currency.toUpperCase(),
    dt: params.createdAt,
    a: params.actor.slice(0, 36),
    s: signatureCode,
  };

  const token = toBase64Url(JSON.stringify(payload));
  const origin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'https://postech.app';
  const verifyUrl = `${origin}/?verify=${encodeURIComponent(token)}`;

  return {
    payload,
    token,
    verifyUrl,
    signatureCode,
  };
}

export async function generateReceiptQrDataUrl(verifyUrl: string): Promise<string> {
  if (!getDocumentPrintPreferences().showQr) return TRANSPARENT_PIXEL_PNG;

  return QRCode.toDataURL(verifyUrl, {
    width: 192,
    margin: 1,
    errorCorrectionLevel: 'M',
    color: {
      dark: '#071F49',
      light: '#FFFFFF',
    },
  });
}

export async function generateReceiptQrSvg(verifyUrl: string): Promise<string> {
  return QRCode.toString(verifyUrl, {
    type: 'svg',
    width: 140,
    margin: 1,
    errorCorrectionLevel: 'M',
    color: {
      dark: '#071F49',
      light: '#FFFFFF',
    },
  });
}

export function verifyReceiptToken(rawInput: string): ReceiptVerificationResult {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return {
      status: 'invalid_format',
      message: 'Veuillez coller un lien QR, un jeton de sécurité ou un numéro de facture.',
    };
  }

  let candidateToken = trimmed;
  try {
    if (trimmed.includes('verify=')) {
      const parsedUrl = new URL(trimmed.startsWith('http') ? trimmed : `https://postech.app/?${trimmed.replace(/^\?/, '')}`);
      const qToken = parsedUrl.searchParams.get('verify');
      if (qToken) candidateToken = qToken.trim();
    }
  } catch {
    const match = trimmed.match(/verify=([^&\s]+)/);
    if (match?.[1]) {
      candidateToken = decodeURIComponent(match[1]);
    }
  }

  // Si l'utilisateur saisit directement un numéro de reçu ou un code PT-...
  if (
    /^(FAC|MMT|GLV|SES|RET|AVR|INV|ACH|PAYF|GLF|FID|TRF|DEV|BIL|SAAS|VNT)-/i.test(candidateToken) ||
    /^PT-[0-9A-F]{4}-[0-9A-F]{4}$/i.test(candidateToken)
  ) {
    return {
      status: 'manual_lookup',
      referenceQuery: candidateToken.toUpperCase(),
      message: 'Recherche par numéro de document ou code de sécurité dans la base locale.',
    };
  }

  try {
    const jsonStr = fromBase64Url(candidateToken);
    const parsed = JSON.parse(jsonStr) as Partial<ReceiptSecurityPayload>;
    if (
      parsed.v !== 1 ||
      !parsed.d ||
      !parsed.r ||
      !parsed.t ||
      !parsed.m ||
      !parsed.c ||
      !parsed.dt ||
      !parsed.s
    ) {
      return {
        status: 'invalid_format',
        message: 'Ce code QR ne correspond pas au format certifié POS_TECH.',
      };
    }

    const expectedSig = computeReceiptSignature(
      parsed.d,
      parsed.r,
      parsed.t,
      parsed.m,
      parsed.c,
      parsed.dt
    );

    if (expectedSig !== parsed.s) {
      return {
        status: 'tampered',
        payload: parsed as ReceiptSecurityPayload,
        message: 'Alerte sécurité : la signature numérique de ce reçu ne correspond pas aux données déclarées (document potentiellement falsifié).',
      };
    }

    return {
      status: 'valid',
      payload: parsed as ReceiptSecurityPayload,
      message: 'Document authentifié avec succès : signature cryptographique valide et intègre.',
    };
  } catch {
    return {
      status: 'invalid_format',
      message: 'Code QR illisible ou jeton invalide. Scannez le QR officiel ou saisissez le numéro FAC-...',
    };
  }
}

export function escapeHtmlForPrint(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function isSafePrintImageSrc(src?: string | null): boolean {
  if (!src) return false;
  const trimmed = src.trim();
  return (
    trimmed.startsWith('data:image/') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('/')
  );
}

/**
 * Imprime du HTML complet via un iframe caché sans ouvrir de popup (compatible iframe & A4 / 58mm / 80mm)
 */
export function printHtmlViaHiddenFrame(htmlDocument: string): Promise<void> {
  return new Promise((resolve) => {
    const preferences = getDocumentPrintPreferences();
    const safeFont = preferences.fontFamily.replace(/[^a-zA-Z0-9 ]/g, '');
    const printStyles = `<style id="pos-tech-document-print-preferences">
      body { font-family: '${safeFont}', Arial, sans-serif !important; isolation: isolate; }
      body *:not(code):not(.barcode):not(svg) { font-family: '${safeFont}', Arial, sans-serif !important; }
      ${
        preferences.showQr
          ? ''
          : 'img[alt*="QR" i], img[alt*="code QR" i], [data-security-qr] { display: none !important; }'
      }
      ${
        preferences.watermarkEnabled && preferences.logoUrl
          ? '.pos-tech-document-watermark { position: fixed; inset: 0; display: grid; place-items: center; opacity: .065; z-index: -1; pointer-events: none; } .pos-tech-document-watermark img { width: 42vw; max-width: 140mm; max-height: 150mm; object-fit: contain; filter: grayscale(1); }'
          : '.pos-tech-document-watermark { display: none !important; }'
      }
    </style>`;
    let preparedDocument = htmlDocument.replace(/<\/head>/i, `${printStyles}</head>`);
    if (preferences.watermarkEnabled && preferences.logoUrl) {
      const watermark = `<div class="pos-tech-document-watermark" aria-hidden="true"><img src="${escapeHtmlForPrint(
        preferences.logoUrl
      )}" alt="" /></div>`;
      preparedDocument = preparedDocument.replace(/<body([^>]*)>/i, `<body$1>${watermark}`);
    }

    const iframe = document.createElement('iframe');
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    iframe.style.visibility = 'hidden';
    document.body.appendChild(iframe);

    const cleanup = () => {
      window.setTimeout(() => {
        if (iframe.parentNode) {
          iframe.parentNode.removeChild(iframe);
        }
        resolve();
      }, 1500);
    };

    const doc = iframe.contentWindow?.document;
    if (!doc || !iframe.contentWindow) {
      cleanup();
      return;
    }

    doc.open();
    doc.write(preparedDocument);
    doc.close();

    window.setTimeout(() => {
      try {
        iframe.contentWindow?.focus();
        iframe.contentWindow?.print();
      } finally {
        cleanup();
      }
    }, 280);
  });
}
