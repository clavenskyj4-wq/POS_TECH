import React, { useEffect, useRef, useState } from 'react';
import { ArrowRight, ShoppingCart } from 'lucide-react';
import { resolvePublicAsset } from '../desktop/desktopMode';
import type { Profile, Tenant } from '../types/database';

interface WelcomeSplashPageProps {
  tenant: Tenant | null;
  user: Profile;
  roleName?: string;
  onComplete: () => void;
}

const PROGRESS_TICKS = [1, 25, 50, 75, 100] as const;

export const WelcomeSplashPage: React.FC<WelcomeSplashPageProps> = ({
  tenant,
  user,
  roleName,
  onComplete,
}) => {
  const [progress, setProgress] = useState<number>(1);
  const completedRef = useRef(false);
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  const triggerComplete = () => {
    if (completedRef.current) return;
    completedRef.current = true;
    onCompleteRef.current();
  };

  useEffect(() => {
    let rafId = 0;
    let finishTimer: ReturnType<typeof setTimeout> | null = null;
    const durationMs = 10500;
    const startTime = performance.now();

    const tick = (now: number) => {
      const elapsed = now - startTime;
      const ratio = Math.min(1, elapsed / durationMs);
      // Smooth ease-out progression from 1 to 100
      const eased = 1 - Math.pow(1 - ratio, 1.45);
      const nextValue = Math.max(1, Math.min(100, Math.round(1 + eased * 99)));
      setProgress(nextValue);

      if (ratio < 1) {
        rafId = requestAnimationFrame(tick);
      } else {
        setProgress(100);
        finishTimer = setTimeout(() => {
          triggerComplete();
        }, 450);
      }
    };

    rafId = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(rafId);
      if (finishTimer) clearTimeout(finishTimer);
    };
  }, []);

  const companyName = (tenant?.name || 'POS_TECH').toUpperCase();
  const statusMessage =
    progress < 30
      ? 'Initialisation de la session sécurisée...'
      : progress < 65
        ? 'Chargement du catalogue, des stocks et des caisses...'
        : progress < 100
          ? 'Vérification de la synchronisation...'
          : 'Espace prêt — ouverture en cours';

  return (
    <div className="min-h-screen bg-[#071F49] text-white relative overflow-hidden flex flex-col justify-between px-6 py-8 sm:px-10 sm:py-10 select-none">
      {/* Subtle architectural lighting & hairline grid */}
      <div
        className="pointer-events-none absolute inset-0"
        style={{
          backgroundImage:
            'radial-gradient(circle at 50% 34%, rgba(8, 117, 249, 0.24) 0%, rgba(7, 31, 73, 0) 62%), linear-gradient(rgba(255,255,255,0.03) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.03) 1px, transparent 1px)',
          backgroundSize: '100% 100%, 48px 48px, 48px 48px',
        }}
      />

      {/* Top Executive Header */}
      <header className="relative z-10 w-full max-w-5xl mx-auto flex items-center justify-between gap-4">
        <div className="inline-flex items-center bg-white rounded-xl px-3 py-1.5 shadow-lg shadow-black/25 border border-white/25">
          <img
            src={resolvePublicAsset('/assets/aistudio/Cloud_Commerce_POS_Logo_77aa3c95.png')}
            alt="POS_TECH"
            className="h-8 w-auto object-contain"
          />
        </div>

        <div className="flex items-center gap-3">
          {user.avatar_url ? (
            <img
              src={user.avatar_url}
              alt={user.full_name}
              className="w-8 h-8 rounded-lg object-cover border border-white/20 shrink-0"
            />
          ) : (
            <div className="w-8 h-8 rounded-lg bg-white/10 border border-white/15 flex items-center justify-center text-xs font-bold text-white shrink-0">
              {user.full_name
                .split(' ')
                .map((n) => n[0])
                .join('')
                .slice(0, 2)
                .toUpperCase()}
            </div>
          )}
          <div className="text-right leading-tight">
            <p className="text-xs font-semibold text-white">{user.full_name}</p>
            <p className="text-[11px] text-blue-200/75">
              {roleName || 'Utilisateur'} · {tenant?.city || 'Session active'}
            </p>
          </div>
        </div>
      </header>

      {/* Main Centered Welcome Stage */}
      <main className="relative z-10 w-full max-w-3xl mx-auto flex flex-col items-center text-center my-auto py-10">
        {/* Company Logo */}
        {tenant?.logo_url ? (
          <div className="w-20 h-20 rounded-2xl bg-white p-2.5 shadow-2xl shadow-black/40 border border-white/20 flex items-center justify-center mb-7">
            <img
              src={tenant.logo_url}
              alt={tenant.name}
              className="w-full h-full object-contain"
            />
          </div>
        ) : (
          <div className="w-20 h-20 rounded-2xl bg-[#0875F9]/20 border border-[#0875F9]/45 shadow-2xl shadow-[#0875F9]/20 flex items-center justify-center mb-7">
            <ShoppingCart className="w-9 h-9 text-[#38BDF8]" />
          </div>
        )}

        <p className="text-xs font-bold uppercase tracking-[0.24em] text-[#60A5FA] mb-3">
          Plateforme de Gestion Commerciale
        </p>

        <h1 className="text-3xl sm:text-4xl lg:text-[44px] font-extrabold tracking-tight leading-tight text-white text-balance">
          BIENVENUE SUR{' '}
          <span className="text-[#38BDF8]">&laquo;&nbsp;{companyName}&nbsp;&raquo;</span>
        </h1>

        <p className="mt-3.5 text-sm sm:text-base text-slate-300 max-w-xl leading-relaxed">
          Votre environnement de travail, vos caisses et vos indicateurs sont en cours d&apos;ouverture.
        </p>

        {/* Horizontal Broken-Line ("ligne brisée") Progress Section (1 -> 100) */}
        <section
          aria-label="Chargement de l'espace de travail"
          className="w-full max-w-xl mt-11 pt-7 border-t border-white/10"
        >
          <div className="flex items-baseline justify-between gap-4 mb-3">
            <span className="text-xs sm:text-sm font-medium text-blue-100/85">
              {statusMessage}
            </span>
            <div className="flex items-baseline shrink-0">
              <span className="text-2xl sm:text-3xl font-extrabold font-mono tabular-nums text-white">
                {progress}
              </span>
              <span className="text-xs font-mono tabular-nums text-blue-200/60 ml-1">
                / 100
              </span>
            </div>
          </div>

          {/* Horizontal Broken-Line Track (1% to 100%) */}
          <div
            role="progressbar"
            aria-valuenow={progress}
            aria-valuemin={1}
            aria-valuemax={100}
            className="relative w-full h-3.5 flex items-center"
          >
            {/* Inactive broken-line base */}
            <div
              className="absolute inset-x-0 h-2.5 rounded-sm"
              style={{
                backgroundImage:
                  'repeating-linear-gradient(90deg, rgba(255,255,255,0.16) 0px, rgba(255,255,255,0.16) 14px, transparent 14px, transparent 22px)',
              }}
            />

            {/* Active advancing broken-line fill */}
            <div
              className="relative h-2.5 rounded-sm transition-[width] duration-75 ease-linear"
              style={{
                width: `${progress}%`,
                backgroundImage:
                  'repeating-linear-gradient(90deg, #0875F9 0px, #38BDF8 14px, transparent 14px, transparent 22px)',
              }}
            >
              {/* Leading progress marker */}
              <span className="absolute right-0 top-1/2 -translate-y-1/2 w-1 h-4 bg-white rounded-full shadow-[0_0_10px_rgba(56,189,248,0.9)]" />
            </div>
          </div>

          {/* Numeric Scale Ticks 1 -> 100 */}
          <div className="mt-2.5 flex items-center justify-between text-[11px] font-mono tabular-nums">
            {PROGRESS_TICKS.map((tick) => {
              const reached = progress >= tick;
              return (
                <span
                  key={tick}
                  className={
                    reached ? 'text-[#38BDF8] font-bold' : 'text-blue-200/45 font-medium'
                  }
                >
                  {tick}
                </span>
              );
            })}
          </div>
        </section>

        {/* Direct Access Action */}
        <button
          type="button"
          onClick={triggerComplete}
          title="Passer l'écran d'accueil et entrer immédiatement dans votre espace de gestion"
          className="mt-9 inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-white/10 hover:bg-[#0875F9] border border-white/15 hover:border-[#0875F9] text-xs sm:text-sm font-semibold text-white transition-colors"
        >
          Accéder au tableau de bord
          <ArrowRight className="w-4 h-4" />
        </button>
      </main>

      {/* Quiet Footer */}
      <footer className="relative z-10 w-full max-w-5xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-2 text-[11px] text-blue-200/55">
        <span>POS_TECH · Gestion Commerciale &amp; Caisse Offline-First</span>
        <span>Déconnexion automatique après 45 min d&apos;inactivité</span>
      </footer>
    </div>
  );
};
