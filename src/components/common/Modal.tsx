import React, { useEffect, useRef } from 'react';
import { X } from 'lucide-react';

interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  closeOnBackdrop?: boolean;
  zIndexClass?: string;
  children: React.ReactNode;
}

export const Modal: React.FC<ModalProps> = ({
  isOpen,
  onClose,
  title,
  subtitle,
  size = 'md',
  closeOnBackdrop = true,
  zIndexClass = 'z-50',
  children,
}) => {
  const overlayRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !closeOnBackdrop) return;
      const layers = document.querySelectorAll('[data-modal-layer="true"]');
      const topLayer = layers[layers.length - 1];
      if (!topLayer || topLayer === overlayRef.current) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose, closeOnBackdrop]);

  if (!isOpen) return null;

  const maxW = {
    sm: 'max-w-md',
    md: 'max-w-xl',
    lg: 'max-w-3xl',
    xl: 'max-w-5xl',
  }[size];

  return (
    <div
      ref={overlayRef}
      data-modal-layer="true"
      className={`app-theme-scope fixed inset-0 ${zIndexClass} flex items-center justify-center bg-[#071F49]/45 dark:bg-black/65 backdrop-blur-[2px] p-3 sm:p-4 overflow-y-auto`}
      onClick={() => {
        if (closeOnBackdrop) onClose();
      }}
    >
      <div
        className={`w-full ${maxW} max-h-[92dvh] flex flex-col bg-white dark:bg-[#111B2E] rounded-2xl shadow-2xl border border-slate-200/80 dark:border-slate-800 overflow-hidden my-auto`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="shrink-0 flex items-start justify-between px-6 py-4 border-b border-slate-100 dark:border-slate-800 bg-slate-50/60 dark:bg-[#16233A]/90">
          <div>
            <h3 className="text-lg font-bold text-[#071F49] dark:text-slate-100">{title}</h3>
            {subtitle && <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">{subtitle}</p>}
          </div>
          <button
            type="button"
            onClick={onClose}
            title="Fermer la fenêtre"
            className="p-1.5 rounded-lg text-slate-400 hover:text-[#071F49] dark:hover:text-white hover:bg-slate-200/60 dark:hover:bg-[#243656] transition-colors"
            aria-label="Fermer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
        <div className="flex-1 min-h-0 p-6 pb-8 overflow-y-auto overscroll-contain">{children}</div>
      </div>
    </div>
  );
};
