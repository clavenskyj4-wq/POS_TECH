import React from 'react';
import { AlertTriangle, ShieldAlert, Info } from 'lucide-react';
import { Modal } from './Modal';

export interface ConfirmModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: () => void | Promise<void>;
  title: string;
  message: string;
  detail?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  severity?: 'danger' | 'warning' | 'info';
  busy?: boolean;
}

export const ConfirmModal: React.FC<ConfirmModalProps> = ({
  isOpen,
  onClose,
  onConfirm,
  title,
  message,
  detail,
  confirmLabel = 'Confirmer',
  cancelLabel = 'Annuler',
  severity = 'danger',
  busy = false,
}) => {
  const palette = {
    danger: {
      iconBg: 'bg-red-50 text-[#EF4444] border-red-200',
      btn: 'bg-[#EF4444] hover:bg-[#DC2626] text-white',
      Icon: ShieldAlert,
    },
    warning: {
      iconBg: 'bg-amber-50 text-[#D97706] border-amber-200',
      btn: 'bg-[#F59E0B] hover:bg-[#D97706] text-white',
      Icon: AlertTriangle,
    },
    info: {
      iconBg: 'bg-blue-50 text-[#0875F9] border-blue-200',
      btn: 'bg-[#0875F9] hover:bg-[#0662D4] text-white',
      Icon: Info,
    },
  }[severity];

  const Icon = palette.Icon;

  return (
    <Modal isOpen={isOpen} onClose={onClose} title={title} size="sm" closeOnBackdrop={false}>
      <div className="space-y-4">
        <div className="flex items-start gap-3">
          <div className={`w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 ${palette.iconBg}`}>
            <Icon className="w-5 h-5" />
          </div>
          <div className="space-y-1.5 min-w-0">
            <p className="text-sm font-semibold text-[#071F49] leading-relaxed">{message}</p>
            {detail && (
              <p className="text-xs text-slate-500 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2">
                {detail}
              </p>
            )}
          </div>
        </div>

        <div className="flex justify-end gap-2.5 pt-2 border-t border-slate-100">
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            title="Annuler et fermer cette confirmation"
            className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-50"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onConfirm}
            title={title}
            className={`px-4 py-2 rounded-xl text-xs font-bold transition-colors disabled:opacity-60 ${palette.btn}`}
          >
            {busy ? 'Traitement...' : confirmLabel}
          </button>
        </div>
      </div>
    </Modal>
  );
};
