import React, { useEffect, useRef, useState } from 'react';
import { ArrowRight, ShieldCheck } from 'lucide-react';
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
  const brandLogo = resolvePublicAsset('/assets/aistudio/POS_TECH_logo.svg');
  const statusMessage =
    progress < 30
      ? 'Initialisation de la session sécurisée...'
      : progress < 65
        ? 'Chargement du catalogue, des stocks et des caisses...'
        : progress < 100
          ? 'Vérification de la synchronisation...'
          : 'Espace prêt — ouverture en cours';

  return (
    <div className="relative flex min-h-screen flex-col justify-between overflow-hidden bg-[#F8FAFD] px-6 py-8 text-slate-800 sm:px-10 sm:py-10">
      {/* Repeated brand mark used as a light, diagonal page watermark. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 overflow-hidden"
      >
        <div
          className="absolute -inset-[35%] rotate-[-18deg] opacity-[0.09]"
          style={{
            backgroundImage: `url("${brandLogo}")`,
            backgroundRepeat: 'repeat',
            backgroundSize: '250px auto',
            backgroundPosition: 'center',
          }}
        />
      </div>

      {/* Branded header */}
      <header className="relative z-10 mx-auto flex w-full max-w-5xl items-center justify-between gap-4">
        <div className="rounded-2xl border border-white/80 bg-white/90 p-2 shadow-sm shadow-slate-900/5 backdrop-blur-sm">
          <img
            src={brandLogo}
            alt="POS_TECH — Votre commerce. Votre gestion. Votre réussite."
            className="h-10 w-auto max-w-[190px] object-contain sm:h-12 sm:max-w-[230px]"
          />
        </div>

        <div className="flex items-center gap-3 rounded-2xl border border-white/80 bg-white/75 px-3 py-2 shadow-sm shadow-slate-900/5 backdrop-blur-sm">
          {user.avatar_url ? (
            <img
              src={user.avatar_url}
              alt=""
              className="h-9 w-9 shrink-0 rounded-xl border border-slate-200 object-cover"
            />
          ) : (
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#EAF3FF] text-xs font-bold text-[#0875F9]">
              {user.full_name
                .split(' ')
                .map((n) => n[0])
                .join('')
                .slice(0, 2)
                .toUpperCase()}
            </div>
          )}
          <div className="leading-tight">
            <p className="max-w-[160px] truncate text-xs font-semibold text-slate-800 sm:max-w-none">
              {user.full_name}
            </p>
            <p className="mt-1 text-[11px] text-slate-500">
              {roleName || 'Utilisateur'} · {tenant?.city || 'Session active'}
            </p>
          </div>
        </div>
      </header>

      {/* Welcome card */}
      <main className="relative z-10 mx-auto my-auto flex w-full max-w-3xl flex-col items-center py-10 text-center">
        <section className="w-full rounded-[2rem] border border-white/90 bg-white/85 px-6 py-9 shadow-[0_24px_80px_rgba(15,35,70,0.10)] backdrop-blur-sm sm:px-12 sm:py-12">
          {tenant?.logo_url ? (
            <div className="mx-auto mb-6 flex h-20 w-20 items-center justify-center rounded-2xl border border-slate-100 bg-white p-2 shadow-sm">
              <img
                src={tenant.logo_url}
                alt={`Logo de ${tenant.name}`}
                className="h-full w-full object-contain"
              />
            </div>
          ) : (
            <div className="mx-auto mb-6 flex h-20 w-20 items-center justify-center rounded-2xl border border-sky-100 bg-white p-2 shadow-sm">
              <img
                src={resolvePublicAsset('/assets/aistudio/pos-tech-icon.png')}
                alt="POS_TECH"
                className="h-full w-full object-contain"
              />
            </div>
          )}

          <p className="mb-3 text-xs font-bold uppercase tracking-[0.22em] text-[#0875F9]">
            Votre espace de gestion
          </p>
          <h1 className="text-3xl font-extrabold leading-tight tracking-tight text-[#082653] sm:text-4xl lg:text-[44px]">
            Bienvenue chez <span className="text-[#0875E8]">{companyName}</span>
          </h1>
          <p className="mx-auto mt-3.5 max-w-xl text-sm leading-relaxed text-slate-600 sm:text-base">
            Votre environnement de travail, vos caisses et vos indicateurs sont en cours d&apos;ouverture.
          </p>

          <section
            aria-label="Chargement de l'espace de travail"
            className="mx-auto mt-10 w-full max-w-xl border-t border-slate-100 pt-7"
          >
            <div className="mb-3 flex items-baseline justify-between gap-4">
              <span className="text-left text-xs font-medium text-slate-600 sm:text-sm">
                {statusMessage}
              </span>
              <div className="flex shrink-0 items-baseline">
                <span className="font-mono text-2xl font-extrabold tabular-nums text-[#082653] sm:text-3xl">
                  {progress}
                </span>
                <span className="ml-1 font-mono text-xs tabular-nums text-slate-400">
                  / 100
                </span>
              </div>
            </div>

            <div
              role="progressbar"
              aria-valuenow={progress}
              aria-valuemin={1}
              aria-valuemax={100}
              className="relative flex h-3.5 w-full items-center"
            >
              <div
                className="absolute inset-x-0 h-2.5 rounded-full bg-slate-100"
              />
              <div
                className="relative h-2.5 rounded-full bg-gradient-to-r from-[#0875F9] to-[#38BDF8] transition-[width] duration-75 ease-linear"
                style={{ width: `${progress}%` }}
              >
                <span className="absolute right-0 top-1/2 h-4 w-1 -translate-y-1/2 rounded-full bg-white shadow-[0_0_10px_rgba(8,117,249,0.45)]" />
              </div>
            </div>

            <div className="mt-2.5 flex items-center justify-between font-mono text-[11px] tabular-nums">
              {PROGRESS_TICKS.map((tick) => (
                <span
                  key={tick}
                  className={
                    progress >= tick
                      ? 'font-bold text-[#0875F9]'
                      : 'font-medium text-slate-300'
                  }
                >
                  {tick}
                </span>
              ))}
            </div>
          </section>

          <button
            type="button"
            onClick={triggerComplete}
            title="Passer l'écran d'accueil et entrer immédiatement dans votre espace de gestion"
            className="mt-8 inline-flex items-center gap-2 rounded-xl bg-[#0875F9] px-5 py-3 text-xs font-semibold text-white shadow-sm shadow-blue-900/15 transition-colors hover:bg-[#0662D4] sm:text-sm"
          >
            Accéder au tableau de bord
            <ArrowRight className="h-4 w-4" />
          </button>
        </section>
      </main>

      <footer className="relative z-10 mx-auto flex w-full max-w-5xl flex-col items-center justify-between gap-2 text-center text-[11px] text-slate-500 sm:flex-row sm:text-left">
        <span className="inline-flex items-center gap-1.5">
          <ShieldCheck className="h-3.5 w-3.5 text-[#0875F9]" />
          POS_TECH · Gestion Commerciale &amp; Caisse Offline-First
        </span>
        <span>Déconnexion automatique après 45 min d&apos;inactivité</span>
      </footer>
    </div>
  );
};
