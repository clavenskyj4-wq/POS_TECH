import React, { useEffect, useRef, useState } from 'react';
import { ArrowRight, CheckCircle2, Clock, Lock, RefreshCw, ShieldAlert } from 'lucide-react';
import { useTenant } from '../../contexts/TenantContext';
import { useAuth } from '../../contexts/AuthContext';
import { useToast } from '../../contexts/ToastContext';
import {
  computeTrialConsumedPercent,
  decomposeSeconds,
  getMonotonicEffectiveNowMs,
  padTwo,
} from '../../utils/trialSecurity';
import {
  dispatchLocalDeduplicatedTrialAlert,
  submitTrialDispute,
} from '../../services/trialSecurityService';
import { formatDateTime } from '../../utils/formatters';
import { navigateTo } from '../../utils/router';
import { isDesktopEdition } from '../../desktop/desktopMode';

interface TrialCountdownCardProps {
  variant: 'dashboard' | 'billing';
  onOpenPlans?: () => void;
}

export const TrialCountdownCard: React.FC<TrialCountdownCardProps> = ({
  variant,
  onOpenPlans,
}) => {
  const { activeTenant, subscription, trialStatus, refreshTrialStatus } = useTenant();
  const { isPlatformOwner } = useAuth();
  const { showToast } = useToast();
  const desktopMode = isDesktopEdition();

  const [liveSeconds, setLiveSeconds] = useState<number>(trialStatus.secondsRemaining);
  const [refreshing, setRefreshing] = useState(false);
  const [disputeOpen, setDisputeOpen] = useState(false);
  const [disputeMsg, setDisputeMsg] = useState('');
  const [disputeBusy, setDisputeBusy] = useState(false);
  const expiredSyncedRef = useRef(false);
  const baseEpochRef = useRef<{ capturedAtPerf: number; baseRemaining: number }>({
    capturedAtPerf: typeof performance !== 'undefined' ? performance.now() : Date.now(),
    baseRemaining: trialStatus.secondsRemaining,
  });

  // Reset monotonic reference whenever authoritative server status changes
  useEffect(() => {
    const nowPerf = typeof performance !== 'undefined' ? performance.now() : Date.now();
    baseEpochRef.current = {
      capturedAtPerf: nowPerf,
      baseRemaining: trialStatus.secondsRemaining,
    };
    setLiveSeconds(trialStatus.secondsRemaining);
    if (trialStatus.secondsRemaining > 0) {
      expiredSyncedRef.current = false;
    }
  }, [trialStatus.secondsRemaining, trialStatus.trialEndsAtIso, trialStatus.isExpired]);

  // Tick every second using monotonic elapsed clock (immune to local device clock rollback)
  useEffect(() => {
    if (desktopMode || isPlatformOwner || !trialStatus.isTrial || trialStatus.isConvertedToPaid) {
      return;
    }

    const interval = window.setInterval(() => {
      const nowPerf = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const elapsedSecs = Math.max(0, Math.floor((nowPerf - baseEpochRef.current.capturedAtPerf) / 1000));
      let nextRemaining = Math.max(0, baseEpochRef.current.baseRemaining - elapsedSecs);

      // Cross-check with monotonic wall clock floor
      if (trialStatus.trialEndsAtIso) {
        const endMs = Date.parse(trialStatus.trialEndsAtIso);
        const { effectiveNowMs } = getMonotonicEffectiveNowMs(0);
        if (Number.isFinite(endMs)) {
          nextRemaining = Math.min(nextRemaining, Math.max(0, Math.floor((endMs - effectiveNowMs) / 1000)));
        }
      }

      setLiveSeconds(nextRemaining);

      if (activeTenant?.id) {
        dispatchLocalDeduplicatedTrialAlert(
          activeTenant.id,
          nextRemaining,
          nextRemaining <= 0
        ).catch(() => {});
      }

      if (nextRemaining <= 0 && !expiredSyncedRef.current) {
        expiredSyncedRef.current = true;
        refreshTrialStatus().catch(() => {});
      }
    }, 1000);

    // Periodic server recalibration every 60s
    const syncTimer = window.setInterval(() => {
      refreshTrialStatus().catch(() => {});
    }, 60_000);

    return () => {
      window.clearInterval(interval);
      window.clearInterval(syncTimer);
    };
  }, [
    desktopMode,
    isPlatformOwner,
    trialStatus.isTrial,
    trialStatus.isConvertedToPaid,
    trialStatus.trialEndsAtIso,
    activeTenant?.id,
    refreshTrialStatus,
  ]);

  if (desktopMode || isPlatformOwner || !activeTenant) return null;

  const isExpired = trialStatus.isExpired || (trialStatus.isTrial && liveSeconds <= 0);
  const consumedPct = computeTrialConsumedPercent(
    trialStatus.initialDurationSeconds,
    liveSeconds
  );
  const parts = decomposeSeconds(liveSeconds);
  const isUrgent = trialStatus.isTrial && !isExpired && liveSeconds <= 86_400;
  const isWarning = trialStatus.isTrial && !isExpired && liveSeconds > 86_400 && liveSeconds <= 259_200;

  const handleDiscoverPlans = () => {
    if (onOpenPlans) {
      onOpenPlans();
      return;
    }
    navigateTo('/tarifs');
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await refreshTrialStatus();
      showToast('Statut actualisé', 'Synchronisé avec la référence temporelle serveur.', 'info');
    } finally {
      setRefreshing(false);
    }
  };

  const handleSendDispute = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!disputeMsg.trim()) return;
    setDisputeBusy(true);
    try {
      const res = await submitTrialDispute({
        tenantId: activeTenant.id,
        contactEmail: activeTenant.email,
        companyName: activeTenant.name,
        message: disputeMsg.trim(),
      });
      if (!res.ok) {
        showToast('Envoi impossible', res.error || 'Réessayez plus tard.', 'error');
        return;
      }
      setDisputeMsg('');
      setDisputeOpen(false);
      showToast(
        'Contestation transmise',
        'Notre équipe examinera votre demande et vous répondra rapidement.',
        'success'
      );
    } finally {
      setDisputeBusy(false);
    }
  };

  // Dashboard variant: only show while in trial, pending verification/review, or expired
  if (variant === 'dashboard') {
    if (!trialStatus.isTrial && !trialStatus.isUnderReview && !trialStatus.isPendingVerification) {
      return null;
    }

    if (trialStatus.isUnderReview || trialStatus.isPendingVerification) {
      return (
        <section className="rounded-2xl border border-amber-200 dark:border-amber-800/70 bg-amber-50/80 dark:bg-amber-950/30 p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <p className="text-xs font-semibold text-amber-800 dark:text-amber-300">
              {trialStatus.isUnderReview
                ? 'Demande d’essai en cours d’examen'
                : 'Vérification complémentaire requise'}
            </p>
            <p className="text-sm text-amber-950/85 dark:text-amber-100/85">
              {trialStatus.isUnderReview
                ? 'Votre demande est temporairement suspendue le temps d’une vérification administrative afin de protéger votre identité commerciale.'
                : 'Finalisez la vérification de vos coordonnées pour activer immédiatement votre période d’essai.'}
            </p>
          </div>
          <button
            type="button"
            onClick={handleDiscoverPlans}
            className="px-4 py-2 rounded-lg bg-[#0866E9] hover:bg-[#0652BC] text-white text-xs font-semibold whitespace-nowrap shrink-0 transition-colors"
          >
            Découvrir les abonnements
          </button>
        </section>
      );
    }

    const barColor = isExpired
      ? 'bg-red-500'
      : isUrgent
        ? 'bg-red-400'
        : isWarning
          ? 'bg-amber-400'
          : 'bg-[#10B981]';

    return (
      <section className="rounded-2xl bg-[#071B3B] text-white border border-white/10 p-5 sm:p-6 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-5">
          <div className="space-y-1.5 min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-xs text-blue-200/85">
              <span>{trialStatus.planName}</span>
              {trialStatus.startsAtIso && trialStatus.trialEndsAtIso && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>
                    Du {formatDateTime(trialStatus.startsAtIso)} au{' '}
                    {formatDateTime(trialStatus.trialEndsAtIso)}
                  </span>
                </>
              )}
            </div>
            <h2 className="text-base sm:text-lg font-bold tracking-tight text-white">
              {isExpired ? 'ESSAI GRATUIT EXPIRÉ' : 'VOTRE ESSAI GRATUIT POS_TECH'}
            </h2>
          </div>

          <div
            className="grid grid-cols-4 gap-2 sm:gap-3 shrink-0"
            aria-label="Temps restant sur l'essai gratuit"
          >
            {[
              { value: padTwo(parts.days), label: 'JOURS' },
              { value: padTwo(parts.hours), label: 'HEURES' },
              { value: padTwo(parts.minutes), label: 'MINUTES' },
              { value: padTwo(parts.seconds), label: 'SECONDES' },
            ].map((item) => (
              <div
                key={item.label}
                className="rounded-xl bg-white/8 border border-white/10 px-3 py-2 text-center min-w-[66px] sm:min-w-[78px]"
              >
                <div
                  className={`font-mono text-lg sm:text-2xl font-bold tabular-nums leading-none ${
                    isExpired
                      ? 'text-red-400'
                      : isUrgent
                        ? 'text-red-300'
                        : isWarning
                          ? 'text-amber-300'
                          : 'text-white'
                  }`}
                >
                  {item.value}
                </div>
                <div className="mt-1 text-[10px] font-semibold tracking-wider text-blue-200/75">
                  {item.label}
                </div>
              </div>
            ))}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleRefresh}
              disabled={refreshing}
              title="Synchroniser le compteur avec l'horloge serveur"
              className="p-2.5 rounded-xl bg-white/10 hover:bg-white/15 text-white transition-colors"
            >
              <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={handleDiscoverPlans}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#0866E9] hover:bg-[#0652BC] text-white text-xs font-semibold whitespace-nowrap shrink-0 transition-colors"
            >
              <span>Découvrir les abonnements</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs text-blue-200/80">
            <span>Progression de la période d’essai</span>
            <span className="font-mono tabular-nums font-semibold text-white">
              {consumedPct.toFixed(1)} % consommé
            </span>
          </div>
          <div className="h-2 w-full rounded-full bg-white/10 overflow-hidden">
            <div
              className={`h-full rounded-full transition-all duration-500 ${barColor}`}
              style={{ width: `${consumedPct}%` }}
            />
          </div>
        </div>
      </section>
    );
  }

  // Billing / Settings variant (Paramètres -> Abonnement et facturation -> Essai gratuit)
  return (
    <div className="space-y-6">
      {trialStatus.isConvertedToPaid && !trialStatus.isTrial ? (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1">
              <div className="inline-flex items-center gap-2 text-xs font-semibold text-emerald-700 dark:text-emerald-400">
                <CheckCircle2 className="w-4 h-4" />
                <span>Abonnement payant actif</span>
              </div>
              <h2 className="text-xl font-bold text-[#071B3B] dark:text-white">
                {trialStatus.planName}
              </h2>
              <p className="text-sm text-slate-600 dark:text-slate-300">
                Votre essai gratuit est terminé et converti en abonnement payant. Le compte à rebours est arrêté.
              </p>
            </div>
            <button
              type="button"
              onClick={handleDiscoverPlans}
              className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-[#071B3B] dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              Comparer les formules
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-4 border-t border-slate-100 dark:border-slate-800 text-sm">
            <div>
              <div className="text-xs text-slate-500 dark:text-slate-400">Début d’abonnement</div>
              <div className="font-semibold text-[#071B3B] dark:text-white tabular-nums mt-0.5">
                {subscription?.starts_at ? formatDateTime(subscription.starts_at) : '—'}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500 dark:text-slate-400">Prochaine échéance</div>
              <div className="font-semibold text-[#071B3B] dark:text-white tabular-nums mt-0.5">
                {subscription?.expires_at ? formatDateTime(subscription.expires_at) : '—'}
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500 dark:text-slate-400">Limites du forfait</div>
              <div className="font-semibold text-[#071B3B] dark:text-white tabular-nums mt-0.5">
                {subscription?.max_users ?? '—'} util. · {subscription?.max_products ?? '—'} prod. ·{' '}
                {subscription?.max_stores ?? 1} PDV
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div className="rounded-2xl bg-[#071B3B] text-white border border-white/10 p-6 space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 text-xs text-blue-200/85">
                {isExpired ? (
                  <Lock className="w-4 h-4 text-red-400" />
                ) : (
                  <Clock className="w-4 h-4 text-[#38BDF8]" />
                )}
                <span>Essai gratuit</span>
                <span aria-hidden="true">·</span>
                <span>{trialStatus.planName}</span>
              </div>
              <h2 className="text-xl sm:text-2xl font-bold tracking-tight">
                {isExpired ? 'ESSAI GRATUIT EXPIRÉ' : 'VOTRE ESSAI GRATUIT POS_TECH'}
              </h2>
              <p className="text-xs sm:text-sm text-blue-100/80 max-w-2xl">
                {isExpired
                  ? 'Votre période d’essai est arrivée à échéance. Toutes vos données commerciales restent conservées en sécurité jusqu’à la souscription d’un abonnement.'
                  : 'Décompte temps réel synchronisé avec l’horloge serveur POS_TECH et protégé contre les changements d’heure ou de fuseau horaire.'}
              </p>
            </div>
            <button
              type="button"
              onClick={handleDiscoverPlans}
              className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-[#0866E9] hover:bg-[#0652BC] text-white text-xs font-semibold whitespace-nowrap shrink-0 transition-colors"
            >
              <span>Découvrir les abonnements</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>

          {/* Live 4-unit countdown */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {[
              { value: padTwo(parts.days), label: 'JOURS RESTANTS' },
              { value: padTwo(parts.hours), label: 'HEURES RESTANTES' },
              { value: padTwo(parts.minutes), label: 'MINUTES RESTANTES' },
              { value: padTwo(parts.seconds), label: 'SECONDES RESTANTES' },
            ].map((item) => (
              <div
                key={item.label}
                className="rounded-xl bg-white/8 border border-white/10 p-4 text-center"
              >
                <div
                  className={`font-mono text-2xl sm:text-3xl font-bold tabular-nums leading-none ${
                    isExpired
                      ? 'text-red-400'
                      : isUrgent
                        ? 'text-red-300'
                        : isWarning
                          ? 'text-amber-300'
                          : 'text-white'
                  }`}
                >
                  {item.value}
                </div>
                <div className="mt-2 text-[11px] font-semibold tracking-wider text-blue-200/75">
                  {item.label}
                </div>
              </div>
            ))}
          </div>

          {/* Progress bar */}
          <div className="space-y-2">
            <div className="flex items-center justify-between text-xs text-blue-100/85">
              <span>Temps consommé</span>
              <span className="font-mono font-semibold tabular-nums text-white">
                {consumedPct.toFixed(1)} %
              </span>
            </div>
            <div className="h-2.5 w-full rounded-full bg-white/10 overflow-hidden">
              <div
                className={`h-full rounded-full transition-all duration-500 ${
                  isExpired ? 'bg-red-500' : isUrgent ? 'bg-red-400' : isWarning ? 'bg-amber-400' : 'bg-[#10B981]'
                }`}
                style={{ width: `${consumedPct}%` }}
              />
            </div>
          </div>

          {/* Authoritative server metadata */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-4 border-t border-white/10 text-xs">
            <div>
              <div className="text-blue-200/70">Date de début</div>
              <div className="font-semibold text-white tabular-nums mt-0.5">
                {trialStatus.startsAtIso ? formatDateTime(trialStatus.startsAtIso) : '—'}
              </div>
            </div>
            <div>
              <div className="text-blue-200/70">Date d’expiration</div>
              <div className="font-semibold text-white tabular-nums mt-0.5">
                {trialStatus.trialEndsAtIso ? formatDateTime(trialStatus.trialEndsAtIso) : '—'}
              </div>
            </div>
            <div className="flex items-center justify-between sm:justify-end gap-3">
              <button
                type="button"
                onClick={handleRefresh}
                disabled={refreshing}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/15 text-xs font-semibold text-white whitespace-nowrap"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
                <span>Synchroniser serveur</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Clean info & dispute panel (in case of false positive) */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-0.5">
            <h3 className="text-sm font-bold text-[#071B3B] dark:text-white flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-[#0866E9]" />
              <span>Besoin d’aide ou contestation de vérification ?</span>
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Si votre entreprise a été bloquée par erreur lors de l’activation de l’essai, vous pouvez transmettre une demande d’examen manuel.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setDisputeOpen((v) => !v)}
            className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-[#071B3B] dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
          >
            {disputeOpen ? 'Fermer' : 'Déposer une contestation'}
          </button>
        </div>

        {disputeOpen && (
          <form onSubmit={handleSendDispute} className="space-y-3 pt-3 border-t border-slate-100 dark:border-slate-800">
            <textarea
              required
              rows={3}
              value={disputeMsg}
              onChange={(e) => setDisputeMsg(e.target.value)}
              placeholder="Expliquez brièvement votre situation commerciale (ex. réseau partagé, nouvelle succursale indépendante)..."
              className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm text-[#071B3B] dark:text-white focus:outline-none focus:ring-2 focus:ring-[#0866E9]"
            />
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={disputeBusy}
                className="px-4 py-2 rounded-xl bg-[#0866E9] hover:bg-[#0652BC] text-white text-xs font-semibold whitespace-nowrap disabled:opacity-60"
              >
                {disputeBusy ? 'Envoi...' : 'Envoyer la demande d’examen'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
