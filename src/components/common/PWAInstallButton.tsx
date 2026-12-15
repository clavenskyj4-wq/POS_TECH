import React, { useState } from 'react';
import { CheckCircle2, Download, ExternalLink, Laptop, Smartphone, X } from 'lucide-react';
import { usePWAInstall } from '../../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  variant?: 'header' | 'landing' | 'hero' | 'login';
  className?: string;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({
  variant = 'header',
  className = '',
}) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  const isInIframe = typeof window !== 'undefined' && window.self !== window.top;

  const handleClick = async () => {
    if (isInstallable) {
      const ok = await install();
      if (ok) return;
    }
    setShowGuide(true);
  };

  if (isInstalled) {
    return (
      <span
        title="POS_TECH est déjà installé comme application sur cet appareil"
        className={`inline-flex items-center gap-1.5 rounded-xl bg-emerald-50 border border-emerald-200 px-3 py-1.5 text-xs font-bold text-[#10B981] whitespace-nowrap shrink-0 ${className}`}
      >
        <CheckCircle2 className="w-3.5 h-3.5" />
        App installée
      </span>
    );
  }

  const buttonClasses =
    variant === 'hero'
      ? 'inline-flex items-center justify-center gap-2 px-5 py-3.5 rounded-xl bg-[#10B981] hover:bg-[#059669] text-white text-sm sm:text-base font-bold shadow-lg shadow-[#10B981]/25 transition-colors'
      : variant === 'landing'
        ? 'inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-[#071B3B] text-xs font-bold transition-colors whitespace-nowrap shrink-0'
        : variant === 'login'
          ? 'w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl border border-slate-200 bg-slate-50 hover:bg-blue-50 hover:border-[#0866E9]/40 text-xs font-bold text-[#071B3B] transition-colors'
          : 'inline-flex items-center gap-1.5 rounded-xl bg-[#0875F9] hover:bg-[#0662D4] px-3 py-1.5 text-xs font-bold text-white shadow-xs transition-colors whitespace-nowrap shrink-0';

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        title="Installer l'application POS_TECH sur votre bureau ou téléphone pour travailler en mode application (avec accès hors ligne)"
        className={`${buttonClasses} ${className}`}
      >
        <Download className="w-4 h-4 shrink-0" />
        {variant === 'header' ? (
          <>
            <span className="hidden sm:inline">Installer</span>
            <span className="hidden 2xl:inline">&nbsp;l&apos;application</span>
          </>
        ) : (
          <span>Installer l&apos;application</span>
        )}
      </button>

      {showGuide && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#071B3B]/65 backdrop-blur-xs p-4"
          onClick={() => setShowGuide(false)}
        >
          <div
            className="w-full max-w-md rounded-3xl bg-white p-6 shadow-2xl border border-slate-200 text-[#071B3B] space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-10 h-10 rounded-xl bg-[#0866E9]/10 text-[#0866E9] flex items-center justify-center shrink-0">
                  <Download className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-extrabold text-[#071B3B]">
                    Installer l&apos;application POS_TECH
                  </h3>
                  <p className="text-xs text-slate-500">
                    Utilisez POS_TECH dans sa propre fenêtre dédiée, sans barre de navigateur.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                title="Fermer la fenêtre d'installation"
                aria-label="Fermer"
                className="p-1.5 rounded-lg text-slate-400 hover:text-[#071B3B] hover:bg-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {isInIframe && (
              <div className="rounded-2xl bg-blue-50 border border-blue-200 p-3.5 text-xs text-[#071B3B] space-y-2">
                <p className="font-bold">
                  Vous êtes actuellement dans un aperçu intégré :
                </p>
                <p className="text-slate-600 leading-relaxed">
                  Pour que votre navigateur propose l&apos;installation en 1 clic, ouvrez d&apos;abord l&apos;application dans un onglet autonome :
                </p>
                <a
                  href={typeof window !== 'undefined' ? window.location.href : '/'}
                  target="_blank"
                  rel="noopener noreferrer"
                  title="Ouvrir POS_TECH dans un nouvel onglet pour l'installer"
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#0866E9] hover:bg-[#0754C4] text-white font-bold"
                >
                  Ouvrir en mode autonome
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              </div>
            )}

            <div className="space-y-3 text-xs text-slate-600 leading-relaxed">
              {isIOS ? (
                <div className="rounded-2xl bg-[#F4F7FC] border border-slate-200 p-3.5 space-y-1.5">
                  <div className="flex items-center gap-2 font-bold text-[#071B3B]">
                    <Smartphone className="w-4 h-4 text-[#0866E9]" />
                    <span>Sur iPhone / iPad (Safari)</span>
                  </div>
                  <p>1. Touchez le bouton <strong>Partager</strong> en bas de Safari.</p>
                  <p>2. Sélectionnez <strong>Sur l&apos;écran d&apos;accueil</strong> puis validez <strong>Ajouter</strong>.</p>
                </div>
              ) : (
                <>
                  <div className="rounded-2xl bg-[#F4F7FC] border border-slate-200 p-3.5 space-y-1.5">
                    <div className="flex items-center gap-2 font-bold text-[#071B3B]">
                      <Laptop className="w-4 h-4 text-[#0866E9]" />
                      <span>Sur Ordinateur (Chrome / Edge)</span>
                    </div>
                    <p>
                      Cliquez sur l&apos;icône <strong>Installer</strong> à droite de la barre d&apos;adresse (ou Menu <strong>⋮ → Enregistrer et partager → Installer POS_TECH</strong>).
                    </p>
                  </div>
                  <div className="rounded-2xl bg-[#F4F7FC] border border-slate-200 p-3.5 space-y-1.5">
                    <div className="flex items-center gap-2 font-bold text-[#071B3B]">
                      <Smartphone className="w-4 h-4 text-[#10B981]" />
                      <span>Sur Smartphone Android (Chrome)</span>
                    </div>
                    <p>
                      Ouvrez le menu <strong>⋮</strong> en haut à droite puis touchez <strong>Installer l&apos;application</strong>.
                    </p>
                  </div>
                </>
              )}
            </div>

            <button
              type="button"
              onClick={() => setShowGuide(false)}
              title="Fermer le guide d'installation"
              className="w-full rounded-xl bg-[#071B3B] hover:bg-[#0B2A63] py-2.5 text-xs font-bold text-white transition-colors"
            >
              Compris
            </button>
          </div>
        </div>
      )}
    </>
  );
};
