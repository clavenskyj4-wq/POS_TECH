import React from 'react';
import { resolvePublicAsset } from '../../desktop/desktopMode';

export const BRAND_LOGO_SPIN_SRC = '/assets/aistudio/POS_TECH_logo_preview_173c7bb6.png';

interface BrandLoaderProps {
  size?: 'xs' | 'sm' | 'md' | 'lg';
  label?: string;
  tone?: 'light' | 'dark';
  className?: string;
}

const SIZE_CLASSES: Record<NonNullable<BrandLoaderProps['size']>, string> = {
  xs: 'w-4 h-4 p-0.5',
  sm: 'w-7 h-7 p-1',
  md: 'w-14 h-14 p-2',
  lg: 'w-20 h-20 p-2.5',
};

export const BrandLoader: React.FC<BrandLoaderProps> = ({
  size = 'md',
  label,
  tone = 'light',
  className = '',
}) => {
  return (
    <div className={`inline-flex flex-col items-center justify-center gap-3 ${className}`}>
      <div
        className={`relative rounded-full bg-white border border-slate-200/90 shadow-lg flex items-center justify-center overflow-hidden ${SIZE_CLASSES[size]} animate-[spin_2s_linear_infinite]`}
        role="status"
        aria-label={label || 'Chargement en cours'}
      >
        <img
          src={resolvePublicAsset(BRAND_LOGO_SPIN_SRC)}
          alt="POS_TECH"
          className="w-full h-full object-contain select-none"
        />
      </div>
      {label && (
        <p
          className={`text-xs font-semibold ${
            tone === 'dark' ? 'text-blue-100' : 'text-slate-500'
          }`}
        >
          {label}
        </p>
      )}
    </div>
  );
};
