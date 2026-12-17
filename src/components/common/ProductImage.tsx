import React, { useEffect, useState } from 'react';
import { Package } from 'lucide-react';

interface ProductImageProps {
  src?: string;
  visualKey?: string;
  alt: string;
  className?: string;
}

const ProductVectorGraphic = ({ visualKey }: { visualKey?: string }): React.ReactElement | null => {
  switch (visualKey) {
    case 'sprite':
      return (
        <svg viewBox="0 0 80 80" className="w-full h-full p-2">
          <rect x="24" y="12" width="32" height="56" rx="6" fill="#10B981" />
          <rect x="24" y="12" width="32" height="8" rx="3" fill="#CBD5E1" />
          <circle cx="40" cy="40" r="10" fill="#FACC15" />
          <path d="M33 40 L47 36 L44 45 Z" fill="#FFFFFF" />
        </svg>
      );
    case 'fanta':
      return (
        <svg viewBox="0 0 80 80" className="w-full h-full p-2">
          <rect x="24" y="12" width="32" height="56" rx="6" fill="#F97316" />
          <rect x="24" y="12" width="32" height="8" rx="3" fill="#CBD5E1" />
          <circle cx="40" cy="40" r="11" fill="#FEF08A" />
          <circle cx="40" cy="40" r="7" fill="#0875F9" />
        </svg>
      );
    case 'iced_tea':
      return (
        <svg viewBox="0 0 80 80" className="w-full h-full p-2">
          <rect x="27" y="18" width="26" height="50" rx="5" fill="#B45309" />
          <rect x="33" y="10" width="14" height="8" rx="2" fill="#F59E0B" />
          <rect x="27" y="34" width="26" height="16" fill="#FDE68A" />
          <circle cx="40" cy="42" r="5" fill="#EA580C" />
        </svg>
      );
    case 'bread':
      return (
        <svg viewBox="0 0 80 80" className="w-full h-full p-2">
          <rect x="14" y="28" width="52" height="32" rx="10" fill="#D97706" />
          <rect x="18" y="34" width="44" height="22" rx="6" fill="#FDE68A" />
          <path d="M26 28 Q40 16 54 28" fill="#B45309" />
        </svg>
      );
    case 'milk':
      return (
        <svg viewBox="0 0 80 80" className="w-full h-full p-2">
          <rect x="22" y="18" width="36" height="48" rx="5" fill="#E2E8F0" stroke="#94A3B8" strokeWidth="2" />
          <rect x="22" y="14" width="36" height="8" rx="2" fill="#0875F9" />
          <rect x="26" y="32" width="28" height="20" rx="3" fill="#FFFFFF" />
          <circle cx="40" cy="42" r="6" fill="#3B82F6" />
        </svg>
      );
    case 'sugar':
      return (
        <svg viewBox="0 0 80 80" className="w-full h-full p-2">
          <rect x="20" y="16" width="40" height="50" rx="6" fill="#EFF6FF" stroke="#3B82F6" strokeWidth="2" />
          <rect x="20" y="28" width="40" height="20" fill="#0875F9" />
          <circle cx="40" cy="38" r="6" fill="#FFFFFF" />
        </svg>
      );
    case 'flour':
      return (
        <svg viewBox="0 0 80 80" className="w-full h-full p-2">
          <rect x="20" y="16" width="40" height="50" rx="6" fill="#FEF3C7" stroke="#D97706" strokeWidth="2" />
          <rect x="20" y="28" width="40" height="18" fill="#DC2626" />
          <path d="M32 54 Q40 46 48 54" stroke="#B45309" strokeWidth="2.5" fill="none" />
        </svg>
      );
    case 'soap':
    case 'hygiene':
      return (
        <svg viewBox="0 0 80 80" className="w-full h-full p-2">
          <rect x="26" y="24" width="28" height="42" rx="8" fill="#7042DB" />
          <rect x="35" y="14" width="10" height="10" fill="#CBD5E1" />
          <path d="M32 14 H50" stroke="#64748B" strokeWidth="4" strokeLinecap="round" />
          <circle cx="40" cy="44" r="7" fill="#DDD6FE" />
        </svg>
      );
    case 'electronics':
    case 'headphones':
      return (
        <svg viewBox="0 0 80 80" className="w-full h-full p-2">
          <path d="M22 44 C22 26 58 26 58 44" stroke="#071F49" strokeWidth="5" fill="none" strokeLinecap="round" />
          <rect x="16" y="40" width="10" height="20" rx="5" fill="#0875F9" />
          <rect x="54" y="40" width="10" height="20" rx="5" fill="#0875F9" />
        </svg>
      );
    default:
      return null;
  }
};

export const ProductImage: React.FC<ProductImageProps> = ({
  src,
  visualKey,
  alt,
  className = 'w-12 h-12',
}) => {
  const [imgError, setImgError] = useState(false);

  useEffect(() => {
    setImgError(false);
  }, [src]);

  if (src && !imgError) {
    return (
      <div
        className={`relative aspect-square overflow-hidden rounded-xl bg-white dark:bg-[#16233A] border border-slate-200/80 dark:border-slate-700 flex items-center justify-center shrink-0 ${className}`}
      >
        <img
          src={src}
          alt={alt}
          referrerPolicy="no-referrer"
          onError={() => setImgError(true)}
          className="w-full h-full object-contain p-1"
        />
      </div>
    );
  }

  const svgGraphic = ProductVectorGraphic({ visualKey });
  if (svgGraphic) {
    return (
      <div
        className={`relative aspect-square overflow-hidden rounded-xl bg-white dark:bg-[#16233A] border border-slate-200/80 dark:border-slate-700 flex items-center justify-center shrink-0 ${className}`}
      >
        {svgGraphic}
      </div>
    );
  }

  return (
    <div
      className={`aspect-square rounded-xl bg-white dark:bg-[#16233A] border border-slate-200/80 dark:border-slate-700 text-slate-300 dark:text-slate-600 flex items-center justify-center shrink-0 ${className}`}
    >
      <Package className="w-1/2 h-1/2" />
    </div>
  );
};
