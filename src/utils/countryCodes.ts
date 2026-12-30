export interface CountryDialCode {
  code: string;
  dial: string;
  country: string;
}

export const DEFAULT_COUNTRY_CODE = '509';

export const COUNTRY_CODES: CountryDialCode[] = [
  { code: '509', dial: '+509', country: 'Haïti' },
  { code: '1', dial: '+1', country: 'États-Unis / Canada' },
  { code: '1809', dial: '+1-809', country: 'Rép. Dominicaine (809)' },
  { code: '1829', dial: '+1-829', country: 'Rép. Dominicaine (829)' },
  { code: '1849', dial: '+1-849', country: 'Rép. Dominicaine (849)' },
  { code: '33', dial: '+33', country: 'France' },
  { code: '590', dial: '+590', country: 'Guadeloupe' },
  { code: '596', dial: '+596', country: 'Martinique' },
  { code: '594', dial: '+594', country: 'Guyane française' },
  { code: '32', dial: '+32', country: 'Belgique' },
  { code: '41', dial: '+41', country: 'Suisse' },
  { code: '44', dial: '+44', country: 'Royaume-Uni' },
  { code: '225', dial: '+225', country: "Côte d'Ivoire" },
  { code: '221', dial: '+221', country: 'Sénégal' },
  { code: '237', dial: '+237', country: 'Cameroun' },
  { code: '212', dial: '+212', country: 'Maroc' },
  { code: '213', dial: '+213', country: 'Algérie' },
  { code: '216', dial: '+216', country: 'Tunisie' },
  { code: '243', dial: '+243', country: 'RD Congo' },
  { code: '55', dial: '+55', country: 'Brésil' },
  { code: '34', dial: '+34', country: 'Espagne' },
];

/**
 * Filtre strictement le numéro local pour interdire tout texte ou lettre :
 * autorise uniquement chiffres (0-9), espaces et tirets (-), max 15 chiffres.
 */
export function sanitizePhoneLocalInput(raw: string): string {
  const cleaned = raw.replace(/[^0-9\s-]/g, '').replace(/\s{2,}/g, ' ').replace(/-{2,}/g, '-');
  let digitCount = 0;
  let result = '';
  for (const ch of cleaned) {
    if (ch >= '0' && ch <= '9') {
      if (digitCount >= 15) break;
      digitCount += 1;
      result += ch;
    } else if (result.length > 0) {
      result += ch;
    }
  }
  return result;
}

export function parsePhoneValue(raw?: string): { code: string; number: string } {
  const trimmed = (raw || '').trim();
  if (!trimmed) {
    return { code: DEFAULT_COUNTRY_CODE, number: '' };
  }

  // Sort by dial length descending so +1-809 matches before +1, +509 before +5
  const sorted = [...COUNTRY_CODES].sort((a, b) => b.dial.length - a.dial.length);
  for (const item of sorted) {
    if (trimmed.startsWith(item.dial)) {
      return {
        code: item.code,
        number: sanitizePhoneLocalInput(trimmed.slice(item.dial.length).trim()),
      };
    }
    if (trimmed.startsWith(`(${item.code})`)) {
      return {
        code: item.code,
        number: sanitizePhoneLocalInput(trimmed.slice(item.code.length + 2).trim()),
      };
    }
    if (trimmed.startsWith(`+${item.code}`)) {
      return {
        code: item.code,
        number: sanitizePhoneLocalInput(trimmed.slice(item.code.length + 1).trim()),
      };
    }
  }

  return { code: DEFAULT_COUNTRY_CODE, number: sanitizePhoneLocalInput(trimmed) };
}

export function hasExplicitCountryCode(raw?: string): boolean {
  const trimmed = (raw || '').trim();
  if (!trimmed) return false;
  const sorted = [...COUNTRY_CODES].sort((a, b) => b.dial.length - a.dial.length);
  return sorted.some(
    (item) =>
      trimmed.startsWith(item.dial) ||
      trimmed.startsWith(`(${item.code})`) ||
      trimmed.startsWith(`+${item.code}`)
  );
}

export function getDialByCode(code: string): string {
  const entry = COUNTRY_CODES.find((c) => c.code === code);
  return entry ? entry.dial : `+${code}`;
}

export function formatPhoneValue(code: string, number: string): string {
  const cleanNum = sanitizePhoneLocalInput(number).trim();
  const dial = getDialByCode(code);
  return cleanNum ? `${dial} ${cleanNum}` : `${dial} `;
}

export function sanitizePhoneForStorage(raw?: string): string | undefined {
  const parsed = parsePhoneValue(raw);
  const digits = parsed.number.replace(/\D/g, '');
  if (!digits) return undefined;
  return formatPhoneValue(parsed.code, parsed.number).trim();
}
