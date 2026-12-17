import React, { useEffect, useState } from 'react';
import { Lock, Mail, ArrowRight, ArrowLeft, Clock, Database, Eye, EyeOff, ShieldAlert } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { useTenant } from '../contexts/TenantContext';
import {
  getSupabaseClient,
  isSupabaseConfigured,
  saveSupabaseRuntimeConfig,
} from '../database/supabaseClient';
import { navigateTo } from '../utils/router';
import { RequiredMark, validateFormRequiredFields } from '../utils/formValidation';
import { PWAInstallButton } from '../components/common/PWAInstallButton';
import { GoogleSignInButton } from '../components/common/GoogleSignInButton';
import { isPlatformSuperAdminEmail } from '../utils/superAdminAuth';
import {
  formatLockCountdown,
  getAuthLockStatus,
  syncServerLoginGuard,
  type AuthLockStatus,
} from '../utils/loginSecurity';
import { isDesktopEdition, resolvePublicAsset } from '../desktop/desktopMode';
import { PENDING_TENANT_KEY } from './RegisterPage';

interface LoginPageProps {
  redirectTo?: '/app' | '/super-admin';
}

const POS_TECH_LOGO_SRC = '/assets/aistudio/Cloud_Commerce_POS_Logo_77aa3c95.png';

export const LoginPage: React.FC<LoginPageProps> = ({ redirectTo = '/app' }) => {
  const {
    signInWithSupabase,
    signInWithGoogle,
    signInLocal,
    isLoading,
    inactivityLoggedOut,
    clearInactivityNotice,
  } = useAuth();
  const { createTenant } = useTenant();

  const desktopMode = isDesktopEdition();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [supaReady, setSupaReady] = useState(() => !isDesktopEdition() && isSupabaseConfigured());
  const [showSupaConfig, setShowSupaConfig] = useState(false);
  const [supaUrl, setSupaUrl] = useState('');
  const [supaAnonKey, setSupaAnonKey] = useState('');
  const [supaConfigError, setSupaConfigError] = useState<string | null>(null);
  const [lockStatus, setLockStatus] = useState<AuthLockStatus>(() => getAuthLockStatus('login', ''));

  useEffect(() => {
    const refresh = () => setLockStatus(getAuthLockStatus('login', email));
    refresh();
    const timer = window.setInterval(refresh, 1000);
    return () => window.clearInterval(timer);
  }, [email]);

  useEffect(() => {
    if (desktopMode || !email.trim()) return;
    syncServerLoginGuard('check', email).then((srv) => {
      if (srv?.locked && srv.remainingSeconds) {
        setLockStatus((prev) => ({
          ...prev,
          locked: true,
          remainingSeconds: Math.max(prev.remainingSeconds, srv.remainingSeconds || 0),
          attemptsRemaining: 0,
        }));
      }
    });
  }, [desktopMode, email]);

  const finalizePendingTenantIfAny = async (fallbackOwnerId?: string) => {
    const raw = sessionStorage.getItem(PENDING_TENANT_KEY);
    if (!raw) return;
    try {
      const payload = JSON.parse(raw);
      const supabase = getSupabaseClient();
      const sess = supabase ? await supabase.auth.getSession() : null;
      const ownerId = sess?.data.session?.user?.id || fallbackOwnerId;
      if (ownerId && payload?.name) {
        await createTenant({
          name: payload.name,
          business_type: payload.business_type || 'Commerce général',
          email: payload.email || sess?.data.session?.user?.email || '',
          phone: payload.phone || '',
          city: payload.city || 'Port-au-Prince',
          currency: payload.currency || 'HTG',
          tax_rate: Number(payload.tax_rate ?? 10),
          plan: payload.plan || 'starter',
          ownerUserId: ownerId,
          ownerName: payload.ownerName,
          requireApproval: payload.requireApproval ?? true,
          blankWorkspace: payload.blankWorkspace ?? true,
        });
      }
    } finally {
      sessionStorage.removeItem(PENDING_TENANT_KEY);
    }
  };

  const handleSaveSupaConfig = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setSupaConfigError(null);
    const missingErr = validateFormRequiredFields(e.currentTarget);
    if (missingErr) {
      setSupaConfigError(missingErr);
      return;
    }
    if (!supaUrl.startsWith('https://') || supaAnonKey.length < 20) {
      setSupaConfigError('Veuillez saisir une URL HTTPS Supabase et une clé Anon valide.');
      return;
    }
    saveSupabaseRuntimeConfig(supaUrl, supaAnonKey);
    setSupaReady(isSupabaseConfigured());
    setShowSupaConfig(false);
    setError(null);
  };

  const resolvePostLoginRoute = (userEmail?: string | null): '/app' | '/super-admin' => {
    if (redirectTo === '/super-admin' && isPlatformSuperAdminEmail(userEmail)) {
      return '/super-admin';
    }
    return '/app';
  };

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);
    clearInactivityNotice();
    const missingErr = validateFormRequiredFields(e.currentTarget);
    if (missingErr) {
      setError(missingErr);
      return;
    }
    try {
      if (supaReady) {
        if (!password.trim()) {
          setError('Veuillez saisir votre mot de passe.');
          return;
        }
        try {
          await signInWithSupabase(email, password);
          await finalizePendingTenantIfAny();
          navigateTo(resolvePostLoginRoute(email));
        } catch (supaErr) {
          const supaMsg = supaErr instanceof Error ? supaErr.message : '';
          const isNetworkIssue =
            !navigator.onLine ||
            /failed to fetch|network|fetch|timeout|econnrefused/i.test(supaMsg);
          if (isNetworkIssue) {
            await signInLocal(email, password);
            await finalizePendingTenantIfAny();
            navigateTo(resolvePostLoginRoute(email));
            return;
          }
          throw supaErr;
        }
      } else {
        await signInLocal(email, password);
        await finalizePendingTenantIfAny();
        navigateTo(resolvePostLoginRoute(email));
      }
    } catch (err) {
      setLockStatus(getAuthLockStatus('login', email));
      const msg = err instanceof Error ? err.message : 'Échec de connexion';
      if (!desktopMode && !supaReady && !/tentative|bloqué|verrouillé/i.test(msg)) {
        setError(
          `${msg} Si votre compte est sur le Cloud Supabase, configurez la connexion Supabase sur cet appareil ci-dessous.`
        );
        setShowSupaConfig(true);
      } else {
        setError(msg);
      }
    } finally {
      // handled in state
    }
  };

  const handleGoogleSignIn = async () => {
    setError(null);
    clearInactivityNotice();
    setGoogleLoading(true);
    try {
      const { profile } = await signInWithGoogle();
      await finalizePendingTenantIfAny(profile.id);
      navigateTo(resolvePostLoginRoute(profile.email));
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Échec de connexion avec Google.';
      setError(msg);
    } finally {
      setGoogleLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#071B3B] flex flex-col items-center justify-center p-4">
      {!desktopMode && (
        <div className="w-full max-w-md mb-4 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => navigateTo('/')}
            title="Revenir à la page d'accueil publique POS_TECH"
            className="inline-flex items-center gap-1.5 text-xs font-bold text-blue-200 hover:text-white transition-colors"
          >
            <ArrowLeft className="w-4 h-4" />
            Retour à l&apos;accueil POS_TECH
          </button>
          <button
            type="button"
            onClick={() => navigateTo('/inscription')}
            title="Inscrire une nouvelle entreprise sur POS_TECH"
            className="text-xs font-bold text-[#38BDF8] hover:underline whitespace-nowrap"
          >
            Créer mon entreprise
          </button>
        </div>
      )}

      <div className="w-full max-w-md bg-white rounded-3xl shadow-2xl p-6 sm:p-8 space-y-6">
        <div className="space-y-2">
          <img
            src={resolvePublicAsset(POS_TECH_LOGO_SRC)}
            alt="POS_TECH"
            className="h-12 w-auto object-contain"
          />
          <p className="text-xs text-slate-500 font-medium">
            {desktopMode
              ? 'Édition Bureau Windows · Connexion locale sécurisée (disque dur)'
              : 'Accès sécurisé à votre espace entreprise & caisse Offline-First'}
          </p>
        </div>

        {inactivityLoggedOut && (
          <div className="flex items-start gap-2.5 rounded-xl bg-amber-50 border border-amber-200 px-3.5 py-2.5 text-xs font-semibold text-amber-800">
            <Clock className="w-4 h-4 text-[#F59E0B] shrink-0 mt-0.5" />
            <span>
              Vous avez été déconnecté automatiquement après 45 minutes d&apos;inactivité pour protéger votre session.
            </span>
          </div>
        )}

        <form onSubmit={handleSubmit} noValidate className="space-y-4">
          <p className="text-[11px] text-slate-500">
            Les champs marqués d&apos;un <RequiredMark /> sont obligatoires.
          </p>
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              Adresse e-mail <RequiredMark />
            </label>
            <div className="relative">
              <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="email"
                required
                placeholder="nom@monentreprise.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full rounded-xl border border-slate-300 pl-9 pr-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#0866E9]"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              Mot de passe {(supaReady || desktopMode) && <RequiredMark />}
            </label>
            <div className="relative">
              <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type={showPassword ? 'text' : 'password'}
                required={supaReady}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Votre mot de passe"
                className="w-full rounded-xl border border-slate-300 pl-9 pr-10 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#0866E9]"
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                title={showPassword ? 'Masquer le mot de passe' : 'Afficher le mot de passe'}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-700"
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {lockStatus.locked ? (
            <div className="flex items-start gap-2.5 rounded-xl bg-red-50 border border-red-200 px-3.5 py-3 text-xs font-semibold text-[#EF4444]">
              <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                <p>Sécurité : trop de tentatives de connexion échouées.</p>
                <p className="text-[11px] font-bold">
                  Nouvelle tentative autorisée dans{' '}
                  <span className="tabular-nums underline">
                    {formatLockCountdown(lockStatus.remainingSeconds)}
                  </span>
                  .
                </p>
              </div>
            </div>
          ) : (
            <>
              {lockStatus.failedAttempts > 0 && lockStatus.attemptsRemaining <= 3 && (
                <div className="flex items-center gap-2 rounded-xl bg-amber-50 border border-amber-200 px-3 py-2 text-[11px] font-semibold text-amber-800">
                  <ShieldAlert className="w-3.5 h-3.5 text-[#F59E0B] shrink-0" />
                  <span>
                    Protection active : {lockStatus.attemptsRemaining} tentative(s) restante(s) avant verrouillage temporaire.
                  </span>
                </div>
              )}
              {error && (
                <p className="text-xs font-semibold text-[#EF4444] bg-red-50 border border-red-200 rounded-xl px-3 py-2">
                  {error}
                </p>
              )}
            </>
          )}

          <button
            type="submit"
            disabled={isLoading || googleLoading || lockStatus.locked}
            title="Ouvrir votre session et accéder à votre espace de gestion"
            className="w-full flex items-center justify-center gap-2 rounded-xl bg-[#0866E9] hover:bg-[#0754C4] disabled:opacity-60 text-white py-3 text-sm font-bold transition-colors"
          >
            <span>
              {lockStatus.locked
                ? `Bloqué (${formatLockCountdown(lockStatus.remainingSeconds)})`
                : isLoading && !googleLoading
                  ? 'Connexion...'
                  : 'Se connecter à mon espace'}
            </span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </form>

        {!desktopMode && (
          <>
            <div className="relative flex items-center py-0.5">
              <div className="flex-grow border-t border-slate-200" />
              <span className="mx-3 shrink-0 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                ou
              </span>
              <div className="flex-grow border-t border-slate-200" />
            </div>

            <GoogleSignInButton
              onClick={handleGoogleSignIn}
              disabled={isLoading}
              loading={googleLoading}
              label="Se connecter avec Google"
            />

            {!supaReady && (
              <div className="rounded-2xl bg-slate-50 border border-slate-200 p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-slate-700">
                    <Database className="w-3.5 h-3.5 text-[#0866E9]" />
                    Connexion Cloud Supabase
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowSupaConfig((v) => !v)}
                    className="font-bold text-[#0866E9] hover:underline"
                  >
                    {showSupaConfig ? 'Masquer' : 'Configurer'}
                  </button>
                </div>

                {showSupaConfig && (
                  <form onSubmit={handleSaveSupaConfig} noValidate className="space-y-2.5 pt-2 border-t border-slate-200">
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                        URL du projet Supabase <RequiredMark />
                      </label>
                      <input
                        type="url"
                        required
                        placeholder="https://votre-projet.supabase.co"
                        value={supaUrl}
                        onChange={(e) => setSupaUrl(e.target.value)}
                        className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                        Clé publique VITE_SUPABASE_ANON_KEY <RequiredMark />
                      </label>
                      <input
                        type="password"
                        required
                        placeholder="Clé publique VITE_SUPABASE_ANON_KEY"
                        value={supaAnonKey}
                        onChange={(e) => setSupaAnonKey(e.target.value)}
                        className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-mono"
                      />
                    </div>
                    {supaConfigError && (
                      <p className="text-xs font-semibold text-[#EF4444] bg-red-50 border border-red-200 rounded-xl px-3 py-2">
                        {supaConfigError}
                      </p>
                    )}
                    <button
                      type="submit"
                      className="w-full px-4 py-2 rounded-xl bg-[#071B3B] text-white text-xs font-bold"
                    >
                      Connecter Supabase sur cet appareil
                    </button>
                  </form>
                )}
              </div>
            )}

            <PWAInstallButton variant="login" />

            <div className="text-center text-xs text-slate-500">
              Nouveau sur POS_TECH ?{' '}
              <button
                type="button"
                onClick={() => navigateTo('/inscription')}
                title="Créer un compte administrateur et démarrer votre essai gratuit de 7 jours"
                className="font-bold text-[#0866E9] hover:underline"
              >
                Essai gratuit 7 jours · Créer mon entreprise
              </button>
            </div>
          </>
        )}

        {desktopMode && (
          <div className="text-center text-[11px] text-slate-500 pt-2 border-t border-slate-100">
            Données enregistrées localement sur le disque dur de cet ordinateur.
          </div>
        )}
      </div>
    </div>
  );
};
