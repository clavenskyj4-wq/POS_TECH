import { DEFAULT_CURRENCY, getCurrencySymbol } from './currencies';

export function formatCurrency(amount: number, currency = DEFAULT_CURRENCY, locale = 'fr-FR'): string {
  const safeAmount = Number.isFinite(amount) ? amount : 0;
  if (currency === 'HTG') {
    const formatted = new Intl.NumberFormat('fr-FR', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(safeAmount);
    return `${formatted} G`;
  }
  try {
    return new Intl.NumberFormat(locale === 'fr-FR' && currency === 'USD' ? 'en-US' : locale, {
      style: 'currency',
      currency,
      minimumFractionDigits: currency === 'XOF' || currency === 'XAF' ? 0 : 2,
      maximumFractionDigits: currency === 'XOF' || currency === 'XAF' ? 0 : 2,
    }).format(safeAmount);
  } catch {
    return `${safeAmount.toFixed(2)} ${getCurrencySymbol(currency)}`;
  }
}

export function formatCurrencyNoDecimalsIfRound(amount: number, currency = DEFAULT_CURRENCY): string {
  const safeAmount = Number.isFinite(amount) ? amount : 0;
  const isRound = Math.abs(safeAmount - Math.round(safeAmount)) < 0.001;
  if (currency === 'HTG') {
    const formatted = new Intl.NumberFormat('fr-FR', {
      minimumFractionDigits: isRound ? 0 : 2,
      maximumFractionDigits: 2,
    }).format(safeAmount);
    return `${formatted} G`;
  }
  try {
    return new Intl.NumberFormat(currency === 'USD' ? 'en-US' : 'fr-FR', {
      style: 'currency',
      currency,
      minimumFractionDigits: isRound ? 0 : 2,
      maximumFractionDigits: 2,
    }).format(safeAmount);
  } catch {
    return `${safeAmount.toFixed(2)} ${getCurrencySymbol(currency)}`;
  }
}

export function formatCompactCurrency(amount: number, symbol = 'G'): string {
  const space = symbol.length > 1 || symbol === 'G' ? ' ' : '';
  if (symbol === 'G') {
    if (amount >= 1_000_000) return `${(amount / 1_000_000).toFixed(1)}M G`;
    if (amount >= 1_000) return `${Math.round(amount / 1_000)}k G`;
    return `${amount.toFixed(0)} G`;
  }
  if (amount >= 1_000_000) {
    return `${symbol}${space}${(amount / 1_000_000).toFixed(1)}M`;
  }
  if (amount >= 1_000) {
    return `${symbol}${space}${Math.round(amount / 1_000)}k`;
  }
  return `${symbol}${space}${amount.toFixed(0)}`;
}

export function formatNumber(value: number): string {
  return new Intl.NumberFormat('fr-FR').format(Math.round(value));
}

export function formatDate(iso: string, dateFormat = 'DD/MM/YYYY'): string {
  if (!iso) return '—';
  // Handle YYYY-MM-DD cleanly without UTC timezone shift
  const plainMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (plainMatch) {
    const [, year, month, day] = plainMatch;
    if (dateFormat === 'MM/DD/YYYY') return `${month}/${day}/${year}`;
    if (dateFormat === 'YYYY-MM-DD') return `${year}-${month}-${day}`;
    return `${day}/${month}/${year}`;
  }
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const day = String(d.getDate()).padStart(2, '0');
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const year = d.getFullYear();
  if (dateFormat === 'MM/DD/YYYY') return `${month}/${day}/${year}`;
  if (dateFormat === 'YYYY-MM-DD') return `${year}-${month}-${day}`;
  return `${day}/${month}/${year}`;
}

export function formatDateTime(iso: string, dateFormat = 'DD/MM/YYYY'): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const day = String(d.getDate()).padStart(2, '0');
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const year = d.getFullYear();
  const hours = String(d.getHours()).padStart(2, '0');
  const mins = String(d.getMinutes()).padStart(2, '0');
  const datePart =
    dateFormat === 'MM/DD/YYYY'
      ? `${month}/${day}/${year}`
      : dateFormat === 'YYYY-MM-DD'
        ? `${year}-${month}-${day}`
        : `${day}/${month}/${year}`;
  return `${datePart} ${hours}:${mins}`;
}

export function formatRelativeTime(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  const diffSec = Math.max(0, Math.floor(diffMs / 1000));
  if (diffSec < 60) return "à l'instant";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `il y a ${diffMin} min`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `il y a ${diffHours} h`;
  const diffDays = Math.floor(diffHours / 24);
  return `il y a ${diffDays} j`;
}

export function generateUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}
