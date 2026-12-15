import React, { useState } from 'react';
import { Lock, Mail, ArrowRight, ArrowLeft, Clock } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { useTenant } from '../contexts/TenantContext';
import { getSupabaseClient, isSupabaseConfigured } from '../database/supabaseClient';
import { navigateTo } from '../utils/router';
import { RequiredMark, validateFormRequiredFields } from '../utils/formValidation';
import { PWAInstallButton } from '../components/common/PWAInstallButton';
import { PENDING_TENANT_KEY } from './RegisterPage';

interface LoginPageProps {
  redirectTo?: '/app' | '/super-admin';
}

const POS_TECH_LOGO_SRC = '/assets/aistudio/Cloud_Commerce_POS_Logo_77aa3c95.png';

export const LoginPage: React.FC<LoginPageProps> = ({ redirectTo = '/app' }) => {
  const {
    signInWithSupabase,
    signInLocal,
    isLoading,
    inactivityLoggedOut,
    clearInactivityNotice,
  } = useAuth();
  const { createTenant } = useTenant();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const supaReady = isSupabaseConfigured();

  const finalizePendingTenantIfAny = async () => {
    const raw = sessionStorage.getItem(PENDING_TENANT_KEY);
    if (!raw) return;
    try {
      const payload = JSON.parse(raw);
      const supabase = getSupabaseClient();
      const sess = supabase ? await supabase.auth.getSession() : null;
      const ownerId = sess?.data.session?.user?.id;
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
        });
      }
    } finally {
      sessionStorage.removeItem(PENDING_TENANT_KEY);
    }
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
        await signInWithSupabase(email, password);
        await finalizePendingTenantIfAny();
        navigateTo(redirectTo);
      } else {
        await signInLocal(email);
        navigateTo(redirectTo);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Échec de connexion');
    }
  };

  return (
    <div className="min-h-screen bg-[#071B3B] flex flex-col items-center justify-center p-4">
      <div className="w-full max-w-md mb-4 flex items-center justify-between">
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
          className="text-xs font-bold text-[#38BDF8] hover:underline"
        >
          Créer mon entreprise
        </button>
      </div>

      <div className="w-full max-w-md bg-white rounded-3xl shadow-2xl p-8 space-y-6">
        <div className="space-y-2">
          <img
            src={POS_TECH_LOGO_SRC}
            alt="POS_TECH"
            className="h-12 w-auto object-contain"
          />
          <p className="text-xs text-slate-500 font-medium">
            Accès sécurisé à votre espace entreprise &amp; caisse Offline-First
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

          {supaReady && (
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Mot de passe <RequiredMark />
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full rounded-xl border border-slate-300 pl-9 pr-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#0866E9]"
                />
              </div>
            </div>
          )}

          {error && (
            <p className="text-xs font-semibold text-[#EF4444] bg-red-50 border border-red-200 rounded-xl px-3 py-2">
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={isLoading}
            title="Ouvrir votre session et accéder à votre espace de gestion"
            className="w-full flex items-center justify-center gap-2 rounded-xl bg-[#0866E9] hover:bg-[#0754C4] text-white py-3 text-sm font-bold transition-colors"
          >
            <span>{isLoading ? 'Connexion...' : 'Se connecter à mon espace'}</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </form>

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
      </div>
    </div>
  );
};
