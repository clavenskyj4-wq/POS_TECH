import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Building2,
  CheckCircle2,
  Database,
  Lock,
  Mail,
  MapPin,
  ShieldCheck,
  User,
} from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../offline/dexieDb';
import { useAuth } from '../contexts/AuthContext';
import { useTenant } from '../contexts/TenantContext';
import {
  getSupabaseClient,
  isSupabaseConfigured,
  saveSupabaseRuntimeConfig,
} from '../database/supabaseClient';
import { PhoneInput } from '../components/common/PhoneInput';
import { GoogleSignInButton } from '../components/common/GoogleSignInButton';
import { sanitizePhoneForStorage } from '../utils/countryCodes';
import { DEFAULT_CURRENCY, SUPPORTED_CURRENCIES } from '../utils/currencies';
import { getQueryParam, navigateTo } from '../utils/router';
import { RequiredMark, validateFormRequiredFields } from '../utils/formValidation';
import { isValidEmail } from '../utils/validators';
import {
  buildDefaultSaasPlans,
  formatPlanPriceDisplay,
  syncPublicSaasPlansFromSupabase,
} from '../utils/saasPlans';
import { sendTrialOtpCode, verifyTrialOtpCode } from '../services/trialSecurityService';
import { generateUuid } from '../utils/formatters';
import type { PublicPlanCode } from '../types/database';

const POS_TECH_LOGO_SRC = '/assets/aistudio/Cloud_Commerce_POS_Logo_77aa3c95.png';
export const PENDING_TENANT_KEY = 'pos_tech_pending_tenant';

const BUSINESS_TYPES = [
  'Boutique / Magasin',
  'Supermarché',
  'Pharmacie',
  'Restaurant',
  'Entreprise commerciale',
  'Grossiste / Distributeur',
  'Magasin de vêtements',
  'Autre activité commerciale',
];

export const RegisterPage: React.FC = () => {
  const { user, signUpWithSupabase, signInWithGoogle, supabaseUserId, supabaseEmail, isLoading } = useAuth();
  const { createTenant, trialConfig, isOnline } = useTenant();

  const initialPlanParam = getQueryParam('plan');
  const hasExplicitTarifPlan =
    initialPlanParam === 'starter' || initialPlanParam === 'business' || initialPlanParam === 'premium';
  const validInitialPlan: PublicPlanCode =
    initialPlanParam === 'business' || initialPlanParam === 'premium' ? initialPlanParam : 'starter';
  const initialModeParam = getQueryParam('mode');

  const [selectedPlan, setSelectedPlan] = useState<PublicPlanCode>(validInitialPlan);
  const [activationMode, setActivationMode] = useState<'trial' | 'approval'>(
    initialModeParam === 'approval' || (hasExplicitTarifPlan && initialModeParam !== 'trial')
      ? 'approval'
      : 'trial'
  );
  const [fullName, setFullName] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [companyName, setCompanyName] = useState('');
  const [businessType, setBusinessType] = useState(BUSINESS_TYPES[0]);
  const [phone, setPhone] = useState('+509 ');
  const [city, setCity] = useState('Port-au-Prince');
  const [address, setAddress] = useState('');
  const [taxId, setTaxId] = useState('');
  const [registrationNumber, setRegistrationNumber] = useState('');
  const [currency, setCurrency] = useState(DEFAULT_CURRENCY);
  const [taxRate, setTaxRate] = useState('10');

  // Idempotency key generated once per form mount to prevent duplicate concurrent submissions
  const [idempotencyKey] = useState<string>(() => generateUuid());

  // Phone OTP verification state (independent trial anti-abuse)
  const [otpSent, setOtpSent] = useState(false);
  const [otpCode, setOtpCode] = useState('');
  const [otpBusy, setOtpBusy] = useState(false);
  const [phoneVerified, setPhoneVerified] = useState(false);
  const [otpMessage, setOtpMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [googleConnected, setGoogleConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [supaConfigError, setSupaConfigError] = useState<string | null>(null);
  const [emailConfirmationSent, setEmailConfirmationSent] = useState(false);

  // Inline Supabase config if not yet configured
  const [supaReady, setSupaReady] = useState(() => isSupabaseConfigured());
  const [showSupaConfig, setShowSupaConfig] = useState(false);
  const [supaUrl, setSupaUrl] = useState('');
  const [supaAnonKey, setSupaAnonKey] = useState('');

  const storedPlans = useLiveQuery(() => db.saasPlans.orderBy('sort_order').toArray(), []);
  const plans = (storedPlans && storedPlans.length > 0 ? storedPlans : buildDefaultSaasPlans()).filter(
    (p) => p.is_active
  );
  const activePlan = plans.find((p) => p.code === selectedPlan) || plans[0];
  const useIndependentTrial = activationMode === 'trial' && trialConfig.enabled;

  useEffect(() => {
    syncPublicSaasPlansFromSupabase();
  }, []);

  useEffect(() => {
    if (!trialConfig.enabled && activationMode === 'trial') {
      setActivationMode('approval');
    }
  }, [trialConfig.enabled, activationMode]);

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
  };

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);

    const missingErr = validateFormRequiredFields(e.currentTarget);
    if (missingErr) {
      setError(missingErr);
      return;
    }

    if (!supaReady && !(googleConnected && user)) {
      setError(
        'La connexion Supabase Auth / PostgreSQL est requise pour créer un compte et une entreprise cloud.'
      );
      setShowSupaConfig(true);
      return;
    }
    if (supaReady && !isOnline) {
      setError(
        'Une connexion Internet active est requise pour créer un compte Supabase et initialiser votre entreprise.'
      );
      return;
    }
    if (!companyName.trim()) {
      setError("Veuillez saisir le nom de votre entreprise.");
      return;
    }

    const resolvedEmail = email.trim();
    if (!isValidEmail(resolvedEmail)) {
      setError(
        useIndependentTrial
          ? `Une adresse e-mail valide est obligatoire pour activer votre essai gratuit (${trialConfig.trial_days} jours).`
          : "Une adresse e-mail valide est obligatoire pour créer votre entreprise."
      );
      return;
    }

    const resolvedPhone = sanitizePhoneForStorage(phone) || '';
    if (resolvedPhone && resolvedPhone.replace(/\D/g, '').length < 7) {
      setError('Numéro de téléphone invalide (7 à 15 chiffres uniquement, aucun texte autorisé).');
      return;
    }

    const cleanUsername = username.trim();
    if (cleanUsername) {
      if (cleanUsername.includes('@') || /\s/.test(cleanUsername) || cleanUsername.length < 3) {
        setError("Le nom d'utilisateur doit contenir au moins 3 caractères, sans espace et sans @.");
        return;
      }
    }

    setSubmitting(true);
    try {
      const tenantPayload = {
        name: companyName.trim(),
        business_type: businessType,
        email: resolvedEmail,
        phone: resolvedPhone,
        city: city.trim() || 'Port-au-Prince',
        address: address.trim() || undefined,
        taxId: taxId.trim() || undefined,
        registrationNumber: registrationNumber.trim() || undefined,
        phoneVerified,
        idempotencyKey,
        currency,
        tax_rate: Math.max(0, Math.min(50, parseFloat(taxRate) || 0)),
        plan: useIndependentTrial ? ('trial' as const) : selectedPlan,
        ownerName: fullName.trim() || user?.full_name || resolvedEmail.split('@')[0],
        requireApproval: !useIndependentTrial,
        blankWorkspace: !useIndependentTrial,
      };

      // If already signed into Supabase Auth, provision blank tenant awaiting Super Admin approval
      if (supabaseUserId) {
        await createTenant({
          ...tenantPayload,
          ownerUserId: supabaseUserId,
        });
        if (cleanUsername) {
          const existingProf = await db.profiles.get(supabaseUserId);
          if (existingProf) {
            await db.profiles.put({ ...existingProf, username: cleanUsername, updated_at: new Date().toISOString() });
          }
          const supaClient = getSupabaseClient();
          if (supaClient) {
            await supaClient.from('profiles').update({ username: cleanUsername }).eq('id', supabaseUserId);
          }
        }
        sessionStorage.removeItem(PENDING_TENANT_KEY);
        navigateTo('/app');
        return;
      }

      // If connected with Google and Supabase is not configured, create the blank isolated workspace awaiting approval
      if (!supaReady && googleConnected && user) {
        await createTenant({
          ...tenantPayload,
          ownerUserId: user.id,
        });
        if (cleanUsername) {
          await db.profiles.update(user.id, { username: cleanUsername, updated_at: new Date().toISOString() });
        }
        sessionStorage.removeItem(PENDING_TENANT_KEY);
        navigateTo('/app');
        return;
      }

      if (!fullName.trim() || !isValidEmail(email) || password.length < 6) {
        setError('Veuillez renseigner votre nom complet, une adresse e-mail valide et un mot de passe d’au moins 6 caractères.');
        setSubmitting(false);
        return;
      }

      sessionStorage.setItem(PENDING_TENANT_KEY, JSON.stringify(tenantPayload));

      const signUpRes = await signUpWithSupabase(
        email.trim(),
        password,
        fullName.trim(),
        cleanUsername || undefined
      );
      if (signUpRes.needsEmailConfirmation) {
        setEmailConfirmationSent(true);
        return;
      }

      const supabase = getSupabaseClient();
      const sess = supabase ? await supabase.auth.getSession() : null;
      const userId = sess?.data.session?.user?.id;
      if (!userId) {
        throw new Error(
          "Session utilisateur non active après l'inscription. Veuillez confirmer votre e-mail puis vous connecter."
        );
      }

      await createTenant({
        ...tenantPayload,
        ownerUserId: userId,
      });
      sessionStorage.removeItem(PENDING_TENANT_KEY);
      navigateTo('/app');
    } catch (err) {
      setError(err instanceof Error ? err.message : "Erreur lors de la création de l'entreprise.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleGoogleContinue = async () => {
    setError(null);
    setGoogleLoading(true);
    try {
      const { profile, isNewProfile } = await signInWithGoogle();
      setGoogleConnected(true);
      setFullName((prev) => prev || profile.full_name || '');
      if (!isNewProfile) {
        navigateTo('/app');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Échec de connexion avec Google.');
    } finally {
      setGoogleLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F4F7FC] text-[#071B3B] flex flex-col">
      {/* Top Bar */}
      <header className="bg-white border-b border-slate-200/80">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <button
            type="button"
            onClick={() => navigateTo('/')}
            title="Revenir à l'accueil POS_TECH"
            className="flex items-center gap-2 text-sm font-bold text-[#071B3B] hover:text-[#0866E9]"
          >
            <ArrowLeft className="w-4 h-4" />
            <img src={POS_TECH_LOGO_SRC} alt="POS_TECH" className="h-9 w-auto object-contain" />
          </button>
          <div className="flex items-center gap-3 text-xs sm:text-sm">
            <span className="text-slate-500 hidden sm:inline">Déjà inscrit sur POS_TECH ?</span>
            <button
              type="button"
              onClick={() => navigateTo('/connexion')}
              title="Accéder à la page de connexion"
              className="px-4 py-2 rounded-xl border border-slate-300 font-bold text-[#071B3B] hover:bg-slate-50"
            >
              Se connecter
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-8 sm:py-12">
        {emailConfirmationSent ? (
          <div className="max-w-xl mx-auto bg-white rounded-3xl border border-slate-200 p-8 shadow-sm text-center space-y-5">
            <div className="w-14 h-14 rounded-2xl bg-[#10B981]/10 text-[#10B981] flex items-center justify-center mx-auto">
              <Mail className="w-7 h-7" />
            </div>
            <h1 className="text-2xl font-extrabold text-[#071B3B]">
              Confirmez votre adresse e-mail
            </h1>
            <p className="text-sm text-slate-600 leading-relaxed">
              Votre compte Supabase Auth pour <span className="font-bold text-[#071B3B]">{email}</span> a bien été créé. Cliquez sur le lien de validation envoyé dans votre boîte e-mail, puis connectez-vous : votre espace entreprise <span className="font-bold text-[#071B3B]">« {companyName} »</span> sera automatiquement initialisé.
            </p>
            <div className="pt-2 flex flex-col sm:flex-row gap-3 justify-center">
              <button
                type="button"
                onClick={() => navigateTo('/connexion')}
                title="Aller à la page de connexion POS_TECH"
                className="px-6 py-3 rounded-xl bg-[#0866E9] hover:bg-[#0754C4] text-white text-sm font-bold"
              >
                Aller à la page de connexion
              </button>
              <button
                type="button"
                onClick={() => navigateTo('/')}
                title="Revenir à la page d'accueil POS_TECH"
                className="px-6 py-3 rounded-xl border border-slate-300 text-sm font-bold text-[#071B3B]"
              >
                Retour à l&apos;accueil
              </button>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
            {/* Left Column: Independent Free Trial OR Super-Admin-Approved Tarifs */}
            <aside className="lg:col-span-5 space-y-5">
              {useIndependentTrial ? (
                <div className="bg-[#071B3B] text-white rounded-3xl p-7 space-y-5 shadow-lg">
                  <div>
                    <p className="text-xs font-bold text-[#34D399]">
                      Essai gratuit indépendant · {trialConfig.trial_days} jours
                    </p>
                    <h1 className="text-2xl font-extrabold mt-2 tracking-tight">{trialConfig.title}</h1>
                    <p className="text-sm text-slate-300 mt-2 leading-relaxed">
                      {trialConfig.description}
                    </p>
                  </div>

                  <div className="rounded-2xl bg-white/8 border border-white/15 p-4 space-y-3">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-base font-extrabold text-[#34D399]">Accès immédiat</span>
                      <span className="text-sm font-extrabold text-white tabular-nums">
                        {trialConfig.trial_days} jours gratuits
                      </span>
                    </div>
                    <div className="pt-2.5 border-t border-white/10 space-y-1.5 text-xs text-blue-100">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-blue-200/75">Utilisateurs</span>
                        <span className="font-bold tabular-nums">
                          {trialConfig.max_users ?? 'Illimités'}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-blue-200/75">Produits</span>
                        <span className="font-bold tabular-nums">
                          {trialConfig.max_products ? trialConfig.max_products.toLocaleString('fr-FR') : 'Illimités'}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-blue-200/75">Points de vente</span>
                        <span className="font-bold tabular-nums">
                          {trialConfig.max_stores ?? 'Illimités'}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="pt-2 border-t border-white/15 space-y-3">
                    <div className="flex items-start gap-2.5 text-xs text-blue-100/85">
                      <ShieldCheck className="w-4 h-4 text-[#34D399] shrink-0 mt-0.5" />
                      <span>
                        Espace isolé et indépendant des tarifs Starter, Business et Premium.
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setActivationMode('approval')}
                      className="w-full py-2.5 px-3 rounded-xl bg-white/8 hover:bg-white/15 border border-white/15 text-xs font-bold text-white transition-colors whitespace-nowrap cursor-pointer"
                    >
                      Choisir plutôt un tarif →
                    </button>
                  </div>
                </div>
              ) : (
                <div className="bg-[#071B3B] text-white rounded-3xl p-7 space-y-5 shadow-lg">
                  <div>
                    <p className="text-xs font-bold text-[#38BDF8]">
                      Formules tarifaires · Validation Super Admin
                    </p>
                    <h1 className="text-2xl font-extrabold mt-2 tracking-tight">
                      Choisissez votre formule
                    </h1>
                    <p className="text-sm text-slate-300 mt-1.5 leading-relaxed">
                      Sélectionnez l&apos;offre adaptée à votre commerce. Votre demande sera validée avant activation.
                    </p>
                  </div>

                  {/* Spacious Vertical Radio-Style Tariff Picker */}
                  <div className="space-y-2.5" role="radiogroup" aria-label="Choisir une formule tarifaire">
                    {plans.map((p) => {
                      const pv = formatPlanPriceDisplay(p);
                      const isActive = selectedPlan === p.code;
                      const usersShort = p.max_users ? `${p.max_users} util.` : 'Util. illimités';
                      const prodsShort = p.max_products
                        ? `${p.max_products.toLocaleString('fr-FR')} prod.`
                        : 'Prod. illimités';
                      const storesShort = p.max_stores ? `${p.max_stores} PDV` : 'PDV illimités';

                      return (
                        <button
                          key={p.code}
                          type="button"
                          role="radio"
                          aria-checked={isActive}
                          onClick={() => setSelectedPlan(p.code)}
                          className={`w-full text-left rounded-2xl p-4 border transition-all duration-150 cursor-pointer flex items-center justify-between gap-3 ${
                            isActive
                              ? 'bg-[#0866E9] border-[#38BDF8] text-white shadow-md'
                              : 'bg-white/6 border-white/12 text-blue-100 hover:bg-white/12 hover:border-white/25'
                          }`}
                        >
                          <div className="flex items-start gap-3 min-w-0">
                            <span
                              className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 mt-0.5 border ${
                                isActive
                                  ? 'bg-white border-white text-[#0866E9]'
                                  : 'border-white/35 bg-transparent'
                              }`}
                            >
                              {isActive && <CheckCircle2 className="w-4 h-4" />}
                            </span>
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span className="text-sm font-extrabold text-white">{p.name}</span>
                                {p.is_popular && (
                                  <span
                                    className={`text-[11px] font-semibold ${
                                      isActive ? 'text-blue-100' : 'text-[#38BDF8]'
                                    }`}
                                  >
                                    · Recommandé
                                  </span>
                                )}
                              </div>
                              <p
                                className={`text-xs mt-0.5 tabular-nums truncate ${
                                  isActive ? 'text-blue-100' : 'text-slate-300/80'
                                }`}
                              >
                                {usersShort} · {prodsShort} · {storesShort}
                              </p>
                            </div>
                          </div>

                          <div className="text-right shrink-0">
                            <span className="block text-sm font-extrabold text-white tabular-nums">
                              {pv.primary}
                            </span>
                            <span
                              className={`block text-[11px] ${
                                isActive ? 'text-blue-100' : 'text-slate-300/80'
                              }`}
                            >
                              {pv.period && pv.isConfigured ? pv.period : pv.durationSummary}
                            </span>
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  {activePlan && (
                    <div className="rounded-2xl bg-white/6 border border-white/10 p-4 text-xs text-blue-100 space-y-1.5">
                      <p className="font-bold text-white">{activePlan.name} inclut :</p>
                      <p className="text-slate-300 leading-relaxed">{activePlan.description}</p>
                    </div>
                  )}

                  <div className="pt-2 border-t border-white/15 space-y-3">
                    <div className="flex items-start gap-2.5 text-xs text-blue-100/85">
                      <ShieldCheck className="w-4 h-4 text-[#34D399] shrink-0 mt-0.5" />
                      <span>
                        Activation après validation par le Super Admin. Vos données restent strictement isolées.
                      </span>
                    </div>
                    {trialConfig.enabled && (
                      <button
                        type="button"
                        onClick={() => setActivationMode('trial')}
                        className="w-full py-2.5 px-3 rounded-xl bg-[#10B981]/18 hover:bg-[#10B981]/28 border border-[#34D399]/30 text-xs font-bold text-[#34D399] transition-colors whitespace-nowrap cursor-pointer"
                      >
                        Tester d&apos;abord gratuitement ({trialConfig.trial_days}j) →
                      </button>
                    )}
                  </div>
                </div>
              )}
            </aside>

            {/* Right Column: Registration Form */}
            <section className="lg:col-span-7 bg-white rounded-3xl border border-slate-200 p-6 sm:p-8 shadow-sm space-y-6">
              {!supaReady && !(googleConnected && user) && (
                <div className="rounded-2xl bg-amber-50 border border-amber-200 p-4 space-y-3">
                  <div className="flex items-start gap-2.5 text-xs text-amber-900">
                    <Database className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                    <div className="space-y-1">
                      <p className="font-bold">Connexion Supabase requise pour l&apos;inscription réelle</p>
                      <p>
                        Renseignez les identifiants de votre projet Supabase (URL et clé Anon publique) pour créer un compte administrateur et votre entreprise dans PostgreSQL.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowSupaConfig((v) => !v)}
                    title="Afficher ou masquer les champs de connexion Supabase"
                    className="text-xs font-bold text-[#0866E9] hover:underline"
                  >
                    {showSupaConfig ? 'Masquer la configuration Supabase' : 'Configurer Supabase maintenant'}
                  </button>

                  {showSupaConfig && (
                    <form onSubmit={handleSaveSupaConfig} noValidate className="space-y-2.5 pt-2 border-t border-amber-200/70">
                      <div>
                        <label className="block text-[11px] font-semibold text-amber-900 mb-1">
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
                        <label className="block text-[11px] font-semibold text-amber-900 mb-1">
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
                        title="Enregistrer les identifiants du projet Supabase"
                        className="px-4 py-2 rounded-xl bg-[#071B3B] text-white text-xs font-bold"
                      >
                        Connecter le projet Supabase
                      </button>
                    </form>
                  )}
                </div>
              )}

              {!supabaseUserId && (
                <div className="space-y-3">
                  <GoogleSignInButton
                    onClick={handleGoogleContinue}
                    disabled={submitting || isLoading}
                    loading={googleLoading}
                    label="Continuer avec Google"
                  />
                  {googleConnected && user && (
                    <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-4 py-3 text-xs font-semibold text-[#10B981] flex flex-wrap items-center justify-between gap-2">
                      <span>Compte Google connecté ({user.email}). Finalisez votre entreprise ci-dessous.</span>
                      <button
                        type="button"
                        onClick={() => navigateTo('/app')}
                        className="font-extrabold text-[#0866E9] hover:underline"
                      >
                        Accéder à mon espace →
                      </button>
                    </div>
                  )}
                  <div className="relative flex items-center py-0.5">
                    <div className="flex-grow border-t border-slate-200" />
                    <span className="mx-3 shrink-0 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                      ou par e-mail
                    </span>
                    <div className="flex-grow border-t border-slate-200" />
                  </div>
                </div>
              )}

              <form onSubmit={handleSubmit} noValidate className="space-y-6">
                <p className="text-[11px] text-slate-500">
                  Les champs marqués d&apos;un <RequiredMark /> sont obligatoires.
                </p>
                {/* Step 1: Administrator Account */}
                {!supabaseUserId ? (
                  <div className="space-y-4">
                    <h2 className="text-sm font-extrabold uppercase tracking-wider text-[#0866E9]">
                      1. Compte Administrateur
                    </h2>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label className="block text-xs font-semibold text-slate-600 mb-1">
                          Nom complet <RequiredMark />
                        </label>
                        <div className="relative">
                          <User className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                          <input
                            type="text"
                            required
                            placeholder="Votre nom complet"
                            value={fullName}
                            onChange={(e) => setFullName(e.target.value)}
                            className="w-full rounded-xl border border-slate-300 pl-9 pr-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#0866E9]"
                          />
                        </div>
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-600 mb-1">
                          Nom d&apos;utilisateur (optionnel)
                        </label>
                        <div className="relative">
                          <User className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                          <input
                            type="text"
                            autoComplete="username"
                            placeholder="Ex : admin.boutique"
                            value={username}
                            onChange={(e) => setUsername(e.target.value.replace(/\s+/g, ''))}
                            className="w-full rounded-xl border border-slate-300 pl-9 pr-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#0866E9]"
                          />
                        </div>
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-600 mb-1">
                          Adresse e-mail professionnelle <RequiredMark />
                        </label>
                        <div className="relative">
                          <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                          <input
                            type="email"
                            required
                            autoComplete="off"
                            placeholder="admin@monentreprise.com"
                            value={email}
                            onChange={(e) => setEmail(e.target.value)}
                            className="w-full rounded-xl border border-slate-300 pl-9 pr-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#0866E9]"
                          />
                        </div>
                      </div>
                      {(!googleConnected || supaReady) && (
                        <div>
                          <label className="block text-xs font-semibold text-slate-600 mb-1">
                            Mot de passe (min. 6 caractères) <RequiredMark />
                          </label>
                          <div className="relative">
                            <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                            <input
                              type="password"
                              required={!googleConnected || supaReady}
                              minLength={6}
                              placeholder="••••••••"
                              value={password}
                              onChange={(e) => setPassword(e.target.value)}
                              className="w-full rounded-xl border border-slate-300 pl-9 pr-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#0866E9]"
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-4 py-3 text-xs font-semibold text-[#10B981]">
                      Session active vérifiée. Saisissez manuellement l&apos;adresse e-mail professionnelle de votre entreprise ci-dessous.
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 mb-1">
                        {useIndependentTrial ? "Adresse e-mail de l'essai gratuit" : "Adresse e-mail de l'entreprise"}{' '}
                        <RequiredMark />
                      </label>
                      <div className="relative">
                        <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type="email"
                          required
                          autoComplete="off"
                          placeholder="contact@monentreprise.com"
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                          className="w-full rounded-xl border border-slate-300 pl-9 pr-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#0866E9]"
                        />
                      </div>
                    </div>
                  </div>
                )}

                {/* Step 2: Isolated Company Tenant */}
                <div className="space-y-4 pt-2 border-t border-slate-100">
                  <h2 className="text-sm font-extrabold uppercase tracking-wider text-[#0866E9]">
                    {supabaseUserId ? 'Informations de votre entreprise' : '2. Espace de votre entreprise'}
                  </h2>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 mb-1">
                        Nom de l&apos;entreprise <RequiredMark />
                      </label>
                      <div className="relative">
                        <Building2 className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type="text"
                          required
                          placeholder="Ex : Supermarché Étoile"
                          value={companyName}
                          onChange={(e) => setCompanyName(e.target.value)}
                          className="w-full rounded-xl border border-slate-300 pl-9 pr-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#0866E9]"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-600 mb-1">
                        Secteur d&apos;activité
                      </label>
                      <select
                        value={businessType}
                        onChange={(e) => setBusinessType(e.target.value)}
                        className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#0866E9]"
                      >
                        {BUSINESS_TYPES.map((bt) => (
                          <option key={bt} value={bt}>
                            {bt}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="sm:col-span-2 space-y-2">
                      <label className="block text-xs font-semibold text-slate-600 mb-1">
                        Téléphone de l&apos;entreprise {useIndependentTrial && <span className="text-slate-400 font-normal">(vérification OTP recommandée)</span>}
                      </label>
                      <div className="flex flex-col sm:flex-row gap-2">
                        <div className="flex-1">
                          <PhoneInput
                            value={phone}
                            onChange={(val) => {
                              setPhone(val);
                              setPhoneVerified(false);
                              setOtpSent(false);
                              setOtpMessage(null);
                            }}
                          />
                        </div>
                        {useIndependentTrial && !phoneVerified && (
                          <button
                            type="button"
                            disabled={otpBusy || phone.replace(/\D/g, '').length < 7}
                            onClick={async () => {
                              setOtpBusy(true);
                              setOtpMessage(null);
                              const res = await sendTrialOtpCode({
                                phone: sanitizePhoneForStorage(phone) || phone,
                                email: email.trim(),
                              });
                              setOtpBusy(false);
                              if (!res.ok) {
                                setOtpMessage({ ok: false, text: res.error || 'Envoi impossible.' });
                                return;
                              }
                              setOtpSent(true);
                              setOtpMessage({ ok: true, text: res.message || 'Code envoyé.' });
                            }}
                            className="px-4 py-2.5 rounded-xl border border-slate-300 bg-slate-50 hover:bg-slate-100 text-xs font-semibold text-[#071B3B] whitespace-nowrap disabled:opacity-50"
                          >
                            {otpBusy ? 'Envoi...' : otpSent ? 'Renvoyer le code' : 'Vérifier par OTP'}
                          </button>
                        )}
                        {useIndependentTrial && phoneVerified && (
                          <span className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-emerald-700 whitespace-nowrap">
                            <CheckCircle2 className="w-4 h-4" />
                            Numéro vérifié
                          </span>
                        )}
                      </div>
                      {useIndependentTrial && otpSent && !phoneVerified && (
                        <div className="flex flex-col sm:flex-row gap-2 pt-1">
                          <input
                            type="text"
                            inputMode="numeric"
                            maxLength={6}
                            placeholder="Code à 6 chiffres"
                            value={otpCode}
                            onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                            className="sm:w-48 rounded-xl border border-slate-300 px-3 py-2 text-sm font-mono tracking-widest tabular-nums focus:outline-none focus:ring-2 focus:ring-[#0866E9]"
                          />
                          <button
                            type="button"
                            disabled={otpBusy || otpCode.length !== 6}
                            onClick={async () => {
                              setOtpBusy(true);
                              setOtpMessage(null);
                              const res = await verifyTrialOtpCode({
                                phone: sanitizePhoneForStorage(phone) || phone,
                                code: otpCode,
                              });
                              setOtpBusy(false);
                              if (!res.ok) {
                                setOtpMessage({ ok: false, text: res.error || 'Code incorrect.' });
                                return;
                              }
                              setPhoneVerified(true);
                              setOtpMessage({ ok: true, text: 'Téléphone vérifié avec succès.' });
                            }}
                            className="px-4 py-2 rounded-xl bg-[#071B3B] hover:bg-[#0B2A63] text-white text-xs font-semibold whitespace-nowrap disabled:opacity-50"
                          >
                            Confirmer le code
                          </button>
                        </div>
                      )}
                      {otpMessage && (
                        <p className={`text-xs ${otpMessage.ok ? 'text-emerald-700' : 'text-red-600'}`}>
                          {otpMessage.text}
                        </p>
                      )}
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-600 mb-1">
                        Ville <RequiredMark />
                      </label>
                      <div className="relative">
                        <MapPin className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                        <input
                          type="text"
                          required
                          value={city}
                          onChange={(e) => setCity(e.target.value)}
                          className="w-full rounded-xl border border-slate-300 pl-9 pr-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#0866E9]"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-600 mb-1">
                        Adresse / Localisation
                      </label>
                      <input
                        type="text"
                        placeholder="Ex : Delmas 33, Rue Jean-Jacques"
                        value={address}
                        onChange={(e) => setAddress(e.target.value)}
                        className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#0866E9]"
                      />
                    </div>

                    {useIndependentTrial && (
                      <>
                        <div>
                          <label className="block text-xs font-semibold text-slate-600 mb-1">
                            Identifiant fiscal / NIF <span className="text-slate-400 font-normal">(si disponible)</span>
                          </label>
                          <input
                            type="text"
                            autoComplete="off"
                            placeholder="Ex : 001-234-567-8"
                            value={taxId}
                            onChange={(e) => setTaxId(e.target.value)}
                            className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-[#0866E9]"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-semibold text-slate-600 mb-1">
                            N° d&apos;enregistrement / Patente <span className="text-slate-400 font-normal">(optionnel)</span>
                          </label>
                          <input
                            type="text"
                            autoComplete="off"
                            placeholder="Ex : PAT-2026-0045"
                            value={registrationNumber}
                            onChange={(e) => setRegistrationNumber(e.target.value)}
                            className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-[#0866E9]"
                          />
                        </div>
                      </>
                    )}

                    <div>
                      <label className="block text-xs font-semibold text-slate-600 mb-1">
                        Devise principale
                      </label>
                      <select
                        value={currency}
                        onChange={(e) => setCurrency(e.target.value)}
                        className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#0866E9]"
                      >
                        {SUPPORTED_CURRENCIES.map((c) => (
                          <option key={c.code} value={c.code}>
                            {c.label}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label className="block text-xs font-semibold text-slate-600 mb-1">
                        Taux de taxe (%)
                      </label>
                      <input
                        type="number"
                        min="0"
                        max="50"
                        step="0.1"
                        value={taxRate}
                        onChange={(e) => setTaxRate(e.target.value)}
                        className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm tabular-nums focus:outline-none focus:ring-2 focus:ring-[#0866E9]"
                      />
                    </div>
                  </div>
                </div>

                {error && (
                  <p className="text-xs font-semibold text-[#EF4444] bg-red-50 border border-red-200 rounded-xl px-4 py-3">
                    {error}
                  </p>
                )}

                <button
                  type="submit"
                  disabled={submitting || isLoading}
                  title="Créer votre compte administrateur et initialiser votre espace entreprise"
                  className={`w-full flex items-center justify-center gap-2 rounded-xl disabled:opacity-60 text-white py-3.5 px-5 text-sm font-bold shadow-sm transition-colors whitespace-nowrap cursor-pointer ${
                    useIndependentTrial
                      ? 'bg-[#10B981] hover:bg-[#059669]'
                      : 'bg-[#0866E9] hover:bg-[#0754C4]'
                  }`}
                >
                  <span>
                    {submitting
                      ? 'Création en cours...'
                      : useIndependentTrial
                        ? `Démarrer l'essai gratuit (${trialConfig.trial_days}j)`
                        : `Envoyer la demande · ${activePlan?.name || selectedPlan}`}
                  </span>
                  <ArrowRight className="w-4 h-4 shrink-0" />
                </button>
              </form>
            </section>
          </div>
        )}
      </main>
    </div>
  );
};
