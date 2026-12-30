import React, { useEffect, useState } from 'react';
import { Lock, Delete, ShieldCheck, LogOut, AlertCircle, UserCheck, Unlock } from 'lucide-react';
import { ROLE_BADGE_LABELS, useAuth } from '../../contexts/AuthContext';
import { useTenant } from '../../contexts/TenantContext';
import { useToast } from '../../contexts/ToastContext';
import { formatLockCountdown, getAuthLockStatus, type AuthLockStatus } from '../../utils/loginSecurity';

export const TerminalLockModal: React.FC = () => {
  const { activeTenant, activeTenantId } = useTenant();
  const {
    user,
    activeRole,
    isTerminalLocked,
    hasConfiguredPins,
    unlockWithPin,
    unlockWithoutPinFallback,
    signOut,
  } = useAuth();
  const { showToast } = useToast();

  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [clock, setClock] = useState(() =>
    new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })
  );
  const [pinLockStatus, setPinLockStatus] = useState<AuthLockStatus>(() =>
    getAuthLockStatus('pin', activeTenantId)
  );

  useEffect(() => {
    if (!isTerminalLocked) {
      setPin('');
      setError(null);
      return;
    }
    const refresh = () => setPinLockStatus(getAuthLockStatus('pin', activeTenantId));
    refresh();
    const timer = window.setInterval(() => {
      setClock(new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }));
      refresh();
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isTerminalLocked, activeTenantId]);

  if (!isTerminalLocked) return null;

  const handleDigit = (digit: string) => {
    setError(null);
    setPin((prev) => (prev.length < 12 ? prev + digit : prev));
  };

  const handleBackspace = () => {
    setError(null);
    setPin((prev) => prev.slice(0, -1));
  };

  const handleSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!pin.trim()) {
      setError('Veuillez saisir votre code PIN personnel.');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await unlockWithPin(activeTenantId, pin.trim());
      setPin('');
      setPinLockStatus(getAuthLockStatus('pin', activeTenantId));
      showToast(
        res.switched ? 'Changement de caissier effectué' : 'Poste déverrouillé',
        res.switched
          ? `Session reprise par ${res.userName}. Le panier et vos fiches en cours sont intacts.`
          : `Bienvenue, ${res.userName}.`,
        'success'
      );
    } catch (err) {
      setPinLockStatus(getAuthLockStatus('pin', activeTenantId));
      setError(err instanceof Error ? err.message : 'Code PIN invalide.');
      setPin('');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="app-theme-scope fixed inset-0 z-[90] bg-[#071F49]/95 dark:bg-[#060B16]/95 backdrop-blur-md flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-white dark:bg-[#111B2E] rounded-3xl shadow-2xl border border-slate-200 dark:border-slate-800 overflow-hidden">
        <div className="navy-panel-gradient text-white px-6 py-5 flex items-center justify-between">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-11 h-11 rounded-2xl bg-[#0875F9]/25 border border-white/15 flex items-center justify-center shrink-0">
              <Lock className="w-5 h-5 text-[#38BDF8]" />
            </div>
            <div className="min-w-0">
              <p className="text-xs font-semibold text-blue-200 truncate">
                {activeTenant?.name || 'POS_TECH'}
              </p>
              <h2 className="text-base font-extrabold tracking-tight">Terminal verrouillé</h2>
            </div>
          </div>
          <div className="text-right shrink-0">
            <p className="text-lg font-extrabold tabular-nums">{clock}</p>
            <p className="text-[10px] text-blue-200">Session préservée</p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-5">
          <div className="flex items-center justify-between gap-3 rounded-2xl bg-slate-50 border border-slate-200 px-3.5 py-2.5">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-9 h-9 rounded-full bg-[#0875F9] text-white text-xs font-bold flex items-center justify-center shrink-0">
                {(user?.full_name || 'U').slice(0, 2).toUpperCase()}
              </div>
              <div className="min-w-0">
                <p className="text-xs font-bold text-[#071F49] truncate">
                  {user?.full_name || 'Opérateur'}
                </p>
                <p className="text-[11px] text-slate-500">
                  {activeRole ? ROLE_BADGE_LABELS[activeRole.code] : 'Utilisateur'}
                </p>
              </div>
            </div>
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#0875F9] shrink-0">
              <UserCheck className="w-3.5 h-3.5" /> PIN Caissier / Admin
            </span>
          </div>

          <p className="text-xs text-slate-500 leading-relaxed">
            Saisissez votre code PIN pour reprendre le travail ou basculer immédiatement sur un autre caissier sans perdre votre panier ni vos tickets ouverts.
          </p>

          <div>
            <input
              type="password"
              inputMode="numeric"
              pattern="[0-9]*"
              autoFocus
              disabled={pinLockStatus.locked}
              maxLength={12}
              value={pin}
              onChange={(e) => {
                setError(null);
                setPin(e.target.value.replace(/\D/g, ''));
              }}
              placeholder="••••"
              className="w-full text-center tracking-[0.4em] text-2xl font-extrabold text-[#071F49] rounded-2xl border-2 border-slate-200 focus:border-[#0875F9] focus:outline-none py-3 bg-slate-50 disabled:opacity-50"
            />
          </div>

          {/* Numeric Keypad */}
          <div className="grid grid-cols-3 gap-2">
            {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => handleDigit(d)}
                className="h-12 rounded-xl bg-slate-100 hover:bg-blue-50 active:bg-blue-100 text-lg font-extrabold text-[#071F49] transition-colors"
              >
                {d}
              </button>
            ))}
            <button
              type="button"
              onClick={() => {
                setPin('');
                setError(null);
              }}
              className="h-12 rounded-xl bg-slate-100 hover:bg-slate-200 text-xs font-bold text-slate-600 transition-colors"
            >
              Effacer
            </button>
            <button
              type="button"
              onClick={() => handleDigit('0')}
              className="h-12 rounded-xl bg-slate-100 hover:bg-blue-50 active:bg-blue-100 text-lg font-extrabold text-[#071F49] transition-colors"
            >
              0
            </button>
            <button
              type="button"
              onClick={handleBackspace}
              aria-label="Effacer un chiffre"
              className="h-12 rounded-xl bg-slate-100 hover:bg-slate-200 flex items-center justify-center text-slate-600 transition-colors"
            >
              <Delete className="w-5 h-5" />
            </button>
          </div>

          {(pinLockStatus.locked || error) && (
            <div className="flex items-center gap-2 rounded-xl bg-red-50 border border-red-200 px-3 py-2 text-xs font-semibold text-[#EF4444]">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>
                {pinLockStatus.locked
                  ? `Trop d'essais PIN : déverrouillage bloqué pendant ${formatLockCountdown(pinLockStatus.remainingSeconds)}.`
                  : error}
              </span>
            </div>
          )}

          <button
            type="submit"
            disabled={submitting || pinLockStatus.locked}
            className="w-full flex items-center justify-center gap-2 py-3 rounded-xl bg-[#0875F9] hover:bg-[#0662D4] text-white text-sm font-bold shadow-sm disabled:opacity-60 transition-colors"
          >
            <ShieldCheck className="w-4 h-4" />
            {pinLockStatus.locked
              ? `Bloqué (${formatLockCountdown(pinLockStatus.remainingSeconds)})`
              : submitting
                ? 'Vérification...'
                : 'Déverrouiller / Basculer de session'}
          </button>

          {!hasConfiguredPins && (
            <div className="rounded-xl bg-amber-50 border border-amber-200 p-3 space-y-2">
              <p className="text-[11px] font-medium text-amber-800">
                Aucun code PIN n&apos;est encore configuré dans Utilisateurs pour cette entreprise.
              </p>
              <button
                type="button"
                onClick={unlockWithoutPinFallback}
                className="w-full flex items-center justify-center gap-1.5 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold"
              >
                <Unlock className="w-3.5 h-3.5" /> Déverrouiller et configurer les PIN
              </button>
            </div>
          )}

          <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-xs">
            <span className="text-[11px] text-slate-400">
              PIN configurables dans Utilisateurs
            </span>
            <button
              type="button"
              onClick={() => signOut('manual')}
              className="inline-flex items-center gap-1 font-semibold text-[#EF4444] hover:underline"
            >
              <LogOut className="w-3.5 h-3.5" /> Déconnexion complète
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
