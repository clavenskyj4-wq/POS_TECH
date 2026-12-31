import React, { useEffect, useState } from 'react';
import {
  COUNTRY_CODES,
  DEFAULT_COUNTRY_CODE,
  formatPhoneValue,
  getDialByCode,
  hasExplicitCountryCode,
  parsePhoneValue,
  sanitizePhoneLocalInput,
} from '../../utils/countryCodes';

interface PhoneInputProps {
  value: string;
  onChange: (nextValue: string) => void;
  required?: boolean;
  placeholder?: string;
  className?: string;
}

export const PhoneInput: React.FC<PhoneInputProps> = ({
  value,
  onChange,
  required = false,
  placeholder = '3712-3456',
  className = '',
}) => {
  const parsed = parsePhoneValue(value);
  const [selectedCode, setSelectedCode] = useState<string>(() => parsed.code);

  useEffect(() => {
    if (hasExplicitCountryCode(value)) {
      const detected = parsePhoneValue(value).code;
      setSelectedCode(detected);
    } else if (!value || !value.trim()) {
      setSelectedCode(DEFAULT_COUNTRY_CODE);
    }
  }, [value]);

  const handleCodeChange = (nextCode: string) => {
    setSelectedCode(nextCode);
    onChange(formatPhoneValue(nextCode, parsed.number));
  };

  const handleNumberChange = (nextNumber: string) => {
    if (hasExplicitCountryCode(nextNumber)) {
      const detected = parsePhoneValue(nextNumber);
      setSelectedCode(detected.code);
      onChange(formatPhoneValue(detected.code, detected.number));
      return;
    }
    const cleanLocal = sanitizePhoneLocalInput(nextNumber);
    onChange(formatPhoneValue(selectedCode, cleanLocal));
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key.length === 1 && !/^[0-9\s-]$/.test(e.key)) {
      e.preventDefault();
    }
  };

  const activeDial = getDialByCode(selectedCode);

  return (
    <div className={`grid min-w-0 grid-cols-[96px_minmax(0,1fr)] items-stretch gap-1.5 sm:grid-cols-[112px_minmax(0,1fr)] ${className}`}>
      <select
        value={selectedCode}
        onChange={(e) => handleCodeChange(e.target.value)}
        aria-label="Indicatif pays"
        title="Choisir l'indicatif téléphonique du pays"
        className="min-w-0 rounded-xl border border-slate-300 bg-slate-50 px-2 py-2 text-xs font-bold text-[#071F49] focus:outline-none focus:ring-2 focus:ring-[#0875F9] cursor-pointer"
      >
        {COUNTRY_CODES.map((c) => (
          <option key={c.code} value={c.code}>
            +{c.dial.replace('+', '')} · {c.country}
          </option>
        ))}
      </select>
      <div className="flex-1 min-w-0 flex items-center rounded-xl border border-slate-300 bg-white focus-within:ring-2 focus-within:ring-[#0875F9] overflow-hidden">
        <span className="pl-2.5 pr-1.5 py-2 text-xs font-extrabold text-[#0875F9] bg-slate-50/80 border-r border-slate-200 tabular-nums shrink-0 select-none">
          {activeDial}
        </span>
        <input
          type="tel"
          inputMode="tel"
          autoComplete="tel-national"
          maxLength={20}
          pattern="[0-9\s\-]{4,20}"
          title="Chiffres uniquement (ex : 3712-3456)"
          required={required}
          value={parsed.number}
          onKeyDown={handleKeyDown}
          onChange={(e) => handleNumberChange(e.target.value)}
          placeholder={placeholder}
          className="min-w-0 w-full flex-1 px-2.5 py-2 text-base sm:text-sm bg-transparent tabular-nums tracking-wide focus:outline-none"
        />
      </div>
    </div>
  );
};
