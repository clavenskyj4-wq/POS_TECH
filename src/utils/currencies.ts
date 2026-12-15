export interface CurrencyOption {
  code: string;
  label: string;
  symbol: string;
}

export const DEFAULT_CURRENCY = 'HTG';

export const SUPPORTED_CURRENCIES: CurrencyOption[] = [
  { code: 'HTG', label: 'Gourde Haïtienne (HTG · G)', symbol: 'G' },
  { code: 'USD', label: 'Dollar Américain (USD · $)', symbol: '$' },
  { code: 'EUR', label: 'Euro (EUR · €)', symbol: '€' },
  { code: 'CAD', label: 'Dollar Canadien (CAD · $CA)', symbol: '$CA' },
  { code: 'DOP', label: 'Peso Dominicain (DOP · RD$)', symbol: 'RD$' },
  { code: 'GBP', label: 'Livre Sterling (GBP · £)', symbol: '£' },
  { code: 'CHF', label: 'Franc Suisse (CHF)', symbol: 'CHF' },
  { code: 'XOF', label: 'Franc CFA BCEAO (XOF · CFA)', symbol: 'CFA' },
  { code: 'XAF', label: 'Franc CFA BEAC (XAF · FCFA)', symbol: 'FCFA' },
  { code: 'MAD', label: 'Dirham Marocain (MAD · DH)', symbol: 'DH' },
  { code: 'JMD', label: 'Dollar Jamaïcain (JMD · J$)', symbol: 'J$' },
  { code: 'BRL', label: 'Réal Brésilien (BRL · R$)', symbol: 'R$' },
];

export const CURRENCY_SYMBOLS: Record<string, string> = SUPPORTED_CURRENCIES.reduce(
  (acc, item) => {
    acc[item.code] = item.symbol;
    return acc;
  },
  {} as Record<string, string>
);

export function getCurrencySymbol(code?: string): string {
  if (!code) return CURRENCY_SYMBOLS[DEFAULT_CURRENCY];
  return CURRENCY_SYMBOLS[code] || code;
}
