import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Building2,
  Check,
  CheckCircle2,
  Clock,
  Crown,
  LogOut,
  Mail,
  MapPin,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../offline/dexieDb';
import { useAuth } from '../contexts/AuthContext';
import { useTenant } from '../contexts/TenantContext';
import { useToast } from '../contexts/ToastContext';
import { PhoneInput } from '../components/common/PhoneInput';
import { ConfirmModal } from '../components/common/ConfirmModal';
import { sanitizePhoneForStorage } from '../utils/countryCodes';
import { DEFAULT_CURRENCY, SUPPORTED_CURRENCIES } from '../utils/currencies';
import { RequiredMark, validateFormRequiredFields } from '../utils/formValidation';
import { isValidEmail } from '../utils/validators';
import { navigateTo } from '../utils/router';
import {
  buildDefaultSaasPlans,
  formatPlanLimit,
  formatPlanPriceDisplay,
  syncPublicSaasPlansFromSupabase,
} from '../utils/saasPlans';
import { syncRemoteTenantsAndAuth } from '../sync/syncEngine';
import { PLATFORM_SUPER_ADMIN_EMAIL } from '../utils/superAdminAuth';
import type { PublicPlanCode } from '../types/database';

const POS_TECH_LOGO_SRC = '/assets/aistudio/Cloud_Commerce_POS_Logo_77aa3c95.png';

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

export const OnboardingWorkspacePage: React.FC = () => {
  const { user, signOut } = useAuth();
  const {
    activeTenant,
    subscription,
    trialStatus,
    trialConfig,
    createTenant,
    updatePendingTenantPlan,
    refreshTrialStatus,
    isOnline,
  } = useTenant();
  const { showToast } = useToast();

  const storedPlans = useLiveQuery(() => db.saasPlans.orderBy('sort_order').toArray(), []);
  const plans = (storedPlans && storedPlans.length > 0 ? storedPlans : buildDefaultSaasPlans()).filter(
    (p) => p.is_active
  );

  const [selectedPlan, setSelectedPlan] = useState<PublicPlanCode>('starter');
  const [activationMode, setActivationMode] = useState<'trial' | 'approval'>(() =>
    trialConfig.enabled ? 'trial' : 'approval'
  );
  const [companyName, setCompanyName] = useState('');
  const [businessType, setBusinessType] = useState(BUSINESS_TYPES[0]);
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('+509 ');
  const [city, setCity] = useState('Port-au-Prince');
  const [currency, setCurrency] = useState(DEFAULT_CURRENCY);
  const [taxRate, setTaxRate] = useState('10');
  const [approvalNote, setApprovalNote] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [checkingApproval, setCheckingApproval] = useState(false);
  const [changingPlan, setChangingPlan] = useState(false);
  const [pendingError, setPendingError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const formSectionRef = useRef<HTMLElement>(null);

  useEffect(() => {
    syncPublicSaasPlansFromSupabase();
  }, []);

  const currentPendingPlanCode = (subscription?.plan || activeTenant?.requested_plan || 'starter') as PublicPlanCode;
  const pendingPlanDef = plans.find((p) => p.code === currentPendingPlanCode) || plans[0];
  const selectedPlanDef = plans.find((p) => p.code === selectedPlan) || plans[0];
  const useIndependentTrial = activationMode === 'trial' && trialConfig.enabled;

  useEffect(() => {
    if (!trialConfig.enabled && activationMode === 'trial') {
      setActivationMode('approval');
    }
  }, [trialConfig.enabled, activationMode]);

  const handleSelectIndependentTrial = () => {
    if (!trialConfig.enabled) return;
    setActivationMode('trial');
    setError(null);
    formSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const handleSelectTariffPlan = (planCode: PublicPlanCode) => {
    setSelectedPlan(planCode);
    setActivationMode('approval');
    setError(null);
    formSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const handleCreateBlankSpace = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);
    if (!user) return;

    const missingErr = validateFormRequiredFields(e.currentTarget);
    if (missingErr) {
      setError(missingErr);
      return;
    }
    const cleanEmail = email.trim();
    if (!isValidEmail(cleanEmail)) {
      setError('Veuillez saisir une adresse e-mail professionnelle valide.');
      return;
    }

    setSubmitting(true);
    try {
      await createTenant({
        name: companyName.trim(),
        business_type: businessType,
        email: cleanEmail,
        phone: sanitizePhoneForStorage(phone) || '',
        city: city.trim() || 'Port-au-Prince',
        currency,
        tax_rate: Math.max(0, Math.min(50, parseFloat(taxRate) || 0)),
        ownerUserId: user.id,
        ownerName: user.full_name,
        plan: useIndependentTrial ? 'trial' : selectedPlan,
        requireApproval: !useIndependentTrial,
        blankWorkspace: !useIndependentTrial,
        approvalNote: useIndependentTrial ? undefined : approvalNote.trim() || undefined,
      });
      if (useIndependentTrial) {
        showToast(
          `Essai gratuit activé (${trialConfig.trial_days}j)`,
          `Votre espace « ${companyName.trim()} » est immédiatement actif pour ${trialConfig.trial_days} jours.`,
          'success'
        );
      } else {
        showToast(
          'Demande envoyée au Super Admin',
          'Votre espace vierge a été créé. Le Super Admin a reçu une notification et un e-mail de demande d’approbation.',
          'success'
        );
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Impossible de créer votre espace pour le moment.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleCheckApproval = async () => {
    if (!activeTenant) return;
    setCheckingApproval(true);
    try {
      if (isOnline) {
        await syncRemoteTenantsAndAuth();
      }
      await refreshTrialStatus();
      const latest = await db.tenants.get(activeTenant.id);
      if (latest && latest.status !== 'pending_approval' && latest.status !== 'suspended') {
        showToast(
          'Approbation active !',
          `Votre espace « ${latest.name} » est approuvé et actif. Un e-mail de confirmation vous a été envoyé.`,
          'success'
        );
      } else if (latest?.status === 'suspended') {
        showToast(
          'Accès refusé ou suspendu',
          'Contactez le Super Admin pour plus d’informations.',
          'error'
        );
      } else {
        showToast(
          'En attente de validation',
          'Le Super Admin n’a pas encore approuvé votre demande.',
          'info'
        );
      }
    } finally {
      setCheckingApproval(false);
    }
  };

  const handleSwitchPendingPlan = async (planCode: PublicPlanCode) => {
    if (!activeTenant) return;
    setPendingError(null);
    setChangingPlan(true);
    try {
      await updatePendingTenantPlan(activeTenant.id, planCode);
      showToast(
        'Formule mise à jour',
        `Le plan ${planCode.toUpperCase()} a été sélectionné pour l'approbation.`,
        'success'
      );
    } finally {
      setChangingPlan(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F3F6FB] text-[#071F49] flex flex-col">
      {/* Top Header */}
      <header className="bg-white border-b border-slate-200/80 sticky top-0 z-20">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <img
              src={POS_TECH_LOGO_SRC}
              alt="POS_TECH"
              className="h-9 w-auto object-contain shrink-0"
            />
            <span className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#0866E9]/10 text-[#0866E9] text-[11px] font-bold">
              <Sparkles className="w-3.5 h-3.5" />
              {activeTenant ? 'Vérification Super Admin' : 'Nouvel Espace Vierge'}
            </span>
          </div>

          <div className="flex items-center gap-3">
            {user && (
              <div className="flex items-center gap-2.5 min-w-0">
                {user.avatar_url ? (
                  <img
                    src={user.avatar_url}
                    alt={user.full_name}
                    referrerPolicy="no-referrer"
                    className="w-8 h-8 rounded-full object-cover border border-slate-200 shrink-0"
                  />
                ) : (
                  <div className="w-8 h-8 rounded-full bg-[#0875F9] text-white font-bold text-xs flex items-center justify-center shrink-0">
                    {(user.full_name || 'U').slice(0, 2).toUpperCase()}
                  </div>
                )}
                <div className="hidden md:block text-left leading-tight min-w-0">
                  <p className="text-xs font-bold text-[#071F49] truncate max-w-[180px]">
                    {user.full_name}
                  </p>
                  <p className="text-[11px] text-slate-500 truncate max-w-[180px]">
                    {user.email}
                  </p>
                </div>
              </div>
            )}

            <button
              type="button"
              onClick={() => setConfirmLogout(true)}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 hover:bg-red-50 hover:border-red-200 hover:text-[#EF4444] text-xs font-bold text-[#071F49] transition-colors shrink-0"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span>Déconnexion</span>
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-8 space-y-8">
        {/* CASE 1: Brand new user with NO tenant yet -> Blank space + Plan selection from Tarifs */}
        {!activeTenant && (
          <>
            <div className="rounded-2xl bg-[#071B3B] text-white p-6 sm:p-7 shadow-lg flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div className="space-y-2 max-w-2xl">
                <div className="inline-flex items-center gap-2 text-xs font-extrabold uppercase tracking-wider text-[#38BDF8]">
                  <ShieldCheck className="w-4 h-4" />
                  Espace vierge &amp; isolé
                </div>
                <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight">
                  Bienvenue {user?.full_name || ''} — Choisissez votre formule
                </h1>
                <p className="text-sm text-slate-300 leading-relaxed">
                  Votre compte est neuf : aucune donnée d&apos;autres commerces n&apos;est visible. Sélectionnez un plan dans nos tarifs ci-dessous puis créez votre espace vierge pour vérification et approbation par le Super Admin.
                </p>
              </div>
              <div className="rounded-2xl bg-white/10 border border-white/15 px-4 py-3 text-xs space-y-1 shrink-0">
                <p className="font-bold text-[#38BDF8]">Étape 1 / 2</p>
                <p className="text-blue-100">
                  {useIndependentTrial ? '1. Essai gratuit indépendant' : '1. Choix du tarif'}
                </p>
                <p className="text-blue-100">
                  {useIndependentTrial ? '2. Accès immédiat' : '2. Validation Super Admin'}
                </p>
              </div>
            </div>

            {/* Standalone Independent Free Trial Block (NOT part of Tarifs) */}
            {trialConfig.enabled && (
              <section className="rounded-3xl bg-white border border-emerald-200 p-6 shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-5">
                <div className="space-y-1.5 max-w-2xl">
                  <p className="text-xs font-bold text-[#10B981]">
                    Essai gratuit indépendant · {trialConfig.trial_days} jours
                  </p>
                  <h2 className="text-lg font-extrabold text-[#071F49]">{trialConfig.title}</h2>
                  <p className="text-xs text-slate-600 leading-relaxed tabular-nums">
                    {trialConfig.description} · {formatPlanLimit(trialConfig.max_users, 'utilisateur', 'utilisateurs')} ·{' '}
                    {formatPlanLimit(trialConfig.max_products, 'produit', 'produits')} ·{' '}
                    {formatPlanLimit(trialConfig.max_stores, 'point de vente', 'points de vente')}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleSelectIndependentTrial}
                  className={`px-5 py-3 rounded-xl text-sm font-bold inline-flex items-center justify-center gap-2 shrink-0 whitespace-nowrap transition-colors cursor-pointer ${
                    useIndependentTrial
                      ? 'bg-[#10B981] text-white shadow-sm'
                      : 'bg-emerald-50 hover:bg-[#10B981] text-[#059669] hover:text-white border border-emerald-200'
                  }`}
                >
                  {useIndependentTrial && <Check className="w-4 h-4 shrink-0" />}
                  <span>
                    {useIndependentTrial
                      ? `Essai sélectionné (${trialConfig.trial_days}j)`
                      : `Tester gratuitement (${trialConfig.trial_days}j)`}
                  </span>
                </button>
              </section>
            )}

            {/* Tarifs / Plan Selection Grid (ALWAYS Super Admin Approval) */}
            <section className="space-y-4">
              <div className="flex flex-wrap items-end justify-between gap-2">
                <div>
                  <h2 className="text-lg font-extrabold text-[#071F49]">
                    {trialConfig.enabled ? 'Ou choisir un tarif' : 'Choisir un tarif'}
                  </h2>
                  <p className="text-xs text-slate-500">
                    Chaque formule est indépendante de l&apos;essai gratuit et activée après validation par l&apos;administrateur.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-5 items-stretch">
                {plans.map((plan) => {
                  const pv = formatPlanPriceDisplay(plan);
                  const isSelected = !useIndependentTrial && selectedPlan === plan.code;
                  return (
                    <div
                      key={plan.id}
                      role="radio"
                      aria-checked={isSelected}
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          handleSelectTariffPlan(plan.code);
                        }
                      }}
                      onClick={() => handleSelectTariffPlan(plan.code)}
                      className={`cursor-pointer text-left rounded-3xl p-6 border transition-all duration-150 flex flex-col justify-between gap-5 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#0866E9] ${
                        isSelected
                          ? 'bg-white border-[#0866E9] shadow-lg ring-2 ring-[#0866E9]/20'
                          : 'bg-white border-slate-200 hover:border-[#0866E9]/60 shadow-xs'
                      }`}
                    >
                      <div className="space-y-3 w-full">
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 text-base font-extrabold text-[#071F49]">
                            <Crown
                              className={`w-4 h-4 shrink-0 ${
                                isSelected ? 'text-[#0866E9]' : 'text-amber-500'
                              }`}
                            />
                            {plan.name}
                          </span>
                          {isSelected ? (
                            <span className="inline-flex items-center gap-1 text-xs font-bold text-[#0866E9] whitespace-nowrap">
                              <CheckCircle2 className="w-4 h-4" /> Choisi
                            </span>
                          ) : plan.is_popular ? (
                            <span className="text-xs font-bold text-[#0866E9] whitespace-nowrap">
                              Recommandé
                            </span>
                          ) : null}
                        </div>

                        <div>
                          <div className="flex items-baseline gap-1.5 flex-wrap">
                            <span className="text-2xl font-extrabold text-[#071F49] tabular-nums">
                              {pv.primary}
                            </span>
                            {pv.period && pv.isConfigured && (
                              <span className="text-xs font-medium text-slate-500">{pv.period}</span>
                            )}
                          </div>
                          <p className="mt-1 text-xs text-slate-500 tabular-nums">
                            {pv.durationSummary}
                            {pv.dailyRateText ? ` · ${pv.dailyRateText}` : ''}
                          </p>
                        </div>

                        <p className="text-xs text-slate-600 leading-relaxed">{plan.description}</p>

                        <div className="pt-3 border-t border-slate-100 space-y-1.5 text-xs text-[#071F49]">
                          <div className="flex items-center justify-between">
                            <span className="text-slate-500">Utilisateurs</span>
                            <span className="font-bold tabular-nums">{plan.max_users ?? 'Illimités'}</span>
                          </div>
                          <div className="flex items-center justify-between">
                            <span className="text-slate-500">Produits</span>
                            <span className="font-bold tabular-nums">
                              {plan.max_products ? plan.max_products.toLocaleString('fr-FR') : 'Illimités'}
                            </span>
                          </div>
                          <div className="flex items-center justify-between">
                            <span className="text-slate-500">Points de vente</span>
                            <span className="font-bold tabular-nums">{plan.max_stores ?? 'Illimités'}</span>
                          </div>
                        </div>

                        <ul className="pt-2 space-y-1.5 text-xs text-slate-600">
                          {plan.features.slice(0, 5).map((feat) => (
                            <li key={feat} className="flex items-start gap-2">
                              <Check className="w-3.5 h-3.5 text-[#10B981] shrink-0 mt-0.5" />
                              <span>{feat}</span>
                            </li>
                          ))}
                        </ul>
                      </div>

                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleSelectTariffPlan(plan.code);
                        }}
                        className={`w-full py-2.5 px-4 rounded-xl text-center text-sm font-bold transition-colors whitespace-nowrap cursor-pointer inline-flex items-center justify-center gap-1.5 ${
                          isSelected
                            ? 'bg-[#0866E9] text-white'
                            : 'bg-[#071B3B] hover:bg-[#0866E9] text-white'
                        }`}
                      >
                        {isSelected && <Check className="w-4 h-4 shrink-0" />}
                        <span>{isSelected ? `${plan.name} sélectionné` : `Choisir ${plan.name}`}</span>
                      </button>
                    </div>
                  );
                })}
              </div>
            </section>

            {/* Blank Company Registration Form */}
            <section
              ref={formSectionRef}
              className="bg-white rounded-3xl border border-slate-200 p-6 sm:p-8 shadow-sm space-y-5"
            >
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h2 className="text-lg font-extrabold text-[#071F49]">
                    {useIndependentTrial
                      ? `2. Démarrer votre essai gratuit (${trialConfig.trial_days} jours)`
                      : `2. Configurer votre espace vierge`}
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {useIndependentTrial
                      ? `Accès immédiat pendant ${trialConfig.trial_days} jours. Saisissez manuellement l'adresse e-mail de l'essai.`
                      : 'Votre entreprise démarrera vide et sera transmise au Super Admin pour approbation.'}
                  </p>
                </div>

                {/* Quick inline segmented switcher so users can change tariff without scrolling */}
                {!useIndependentTrial ? (
                  <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-slate-100" role="radiogroup" aria-label="Changer de tarif rapidement">
                    {plans.map((p) => {
                      const active = selectedPlan === p.code;
                      return (
                        <button
                          key={p.code}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          onClick={() => setSelectedPlan(p.code)}
                          className={`px-3 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap transition-colors cursor-pointer ${
                            active
                              ? 'bg-white text-[#0866E9] shadow-xs'
                              : 'text-slate-600 hover:text-[#071F49]'
                          }`}
                        >
                          {p.name}
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <span className="text-xs font-bold text-[#10B981] whitespace-nowrap">
                    Essai indépendant · {trialConfig.trial_days} jours
                  </span>
                )}
              </div>

              <form onSubmit={handleCreateBlankSpace} noValidate className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  <div>
                    <label className="block text-xs font-semibold text-slate-600 mb-1">
                      Nom de l&apos;entreprise <RequiredMark />
                    </label>
                    <div className="relative">
                      <Building2 className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        required
                        placeholder="Ex : Boutique Bob Gestion"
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

                  <div>
                    <label className="block text-xs font-semibold text-slate-600 mb-1">
                      {useIndependentTrial ? "Adresse e-mail de l'essai gratuit" : 'Adresse e-mail professionnelle'}{' '}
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

                  <div>
                    <label className="block text-xs font-semibold text-slate-600 mb-1">
                      Téléphone
                    </label>
                    <PhoneInput value={phone} onChange={setPhone} />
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

                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 mb-1">
                        Devise
                      </label>
                      <select
                        value={currency}
                        onChange={(e) => setCurrency(e.target.value)}
                        className="w-full rounded-xl border border-slate-300 bg-white px-2.5 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#0866E9]"
                      >
                        {SUPPORTED_CURRENCIES.map((c) => (
                          <option key={c.code} value={c.code}>
                            {c.code} ({c.symbol})
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 mb-1">
                        Taxe (%)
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

                  {!useIndependentTrial && (
                    <div className="sm:col-span-2 lg:col-span-3">
                      <label className="block text-xs font-semibold text-slate-600 mb-1">
                        Message ou référence de paiement pour le Super Admin (optionnel)
                      </label>
                      <input
                        type="text"
                        placeholder="Ex : Référence MonCash / NatCash, ou précision sur votre commerce..."
                        value={approvalNote}
                        onChange={(e) => setApprovalNote(e.target.value)}
                        className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-[#0866E9]"
                      />
                    </div>
                  )}
                </div>

                {error && (
                  <p className="text-xs font-semibold text-[#EF4444] bg-red-50 border border-red-200 rounded-xl px-4 py-3">
                    {error}
                  </p>
                )}

                <div className="pt-2 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100">
                  <div className="text-xs text-slate-500">
                    {useIndependentTrial ? (
                      <>
                        Mode actif :{' '}
                        <strong className="text-[#10B981]">
                          Essai gratuit indépendant ({trialConfig.trial_days} jours)
                        </strong>
                      </>
                    ) : (
                      <>
                        Formule sélectionnée :{' '}
                        <strong className="text-[#0866E9] uppercase">{selectedPlan}</strong>
                        {' · '}
                        <span className="font-semibold text-[#071F49]">Approbation Super Admin</span>
                      </>
                    )}
                  </div>
                  <button
                    type="submit"
                    disabled={submitting}
                    className={`inline-flex items-center gap-2 px-6 py-3 rounded-xl disabled:opacity-60 text-white text-sm font-bold shadow-sm transition-colors whitespace-nowrap cursor-pointer ${
                      useIndependentTrial
                        ? 'bg-[#10B981] hover:bg-[#059669]'
                        : 'bg-[#0866E9] hover:bg-[#0754C4]'
                    }`}
                  >
                    <span>
                      {submitting
                        ? 'Création en cours...'
                        : useIndependentTrial
                          ? `Démarrer l'essai (${trialConfig.trial_days}j)`
                          : `Demander l'approbation · ${selectedPlanDef?.name || selectedPlan}`}
                    </span>
                    <ArrowRight className="w-4 h-4 shrink-0" />
                  </button>
                </div>
              </form>
            </section>
          </>
        )}

        {/* CASE 2: Tenant created & awaiting Super Admin verification and approval */}
        {activeTenant && trialStatus.isPendingApproval && (
          <div className="max-w-3xl mx-auto space-y-6">
            <div className="bg-white rounded-3xl border border-slate-200 p-7 sm:p-9 shadow-sm space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center gap-4">
                <div className="w-14 h-14 rounded-2xl bg-amber-50 border border-amber-200 text-[#D97706] flex items-center justify-center shrink-0">
                  <Clock className="w-7 h-7" />
                </div>
                <div className="space-y-1">
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md bg-amber-50 text-[#D97706] text-[11px] font-extrabold uppercase">
                    Vérification &amp; Approbation requises
                  </span>
                  <h1 className="text-2xl font-extrabold text-[#071F49]">
                    Votre espace est en attente de validation par le Super Admin
                  </h1>
                  <p className="text-sm text-slate-600">
                    Votre espace vierge <strong className="text-[#071F49]">« {activeTenant.name} »</strong> a bien été isolé sans aucune donnée externe. L&apos;administrateur central doit maintenant vérifier votre formule et approuver votre accès.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-2xl bg-[#F3F6FB] border border-slate-200/80 p-4 text-xs">
                <div>
                  <span className="text-slate-500">Entreprise</span>
                  <p className="font-extrabold text-[#071F49] text-sm mt-0.5">{activeTenant.name}</p>
                </div>
                <div>
                  <span className="text-slate-500">Clé de licence</span>
                  <p className="font-mono font-bold text-[#071F49] mt-0.5">{activeTenant.license_key}</p>
                </div>
                <div>
                  <span className="text-slate-500">Compte demandeur</span>
                  <p className="font-bold text-[#071F49] mt-0.5">{activeTenant.email}</p>
                </div>
                <div>
                  <span className="text-slate-500">Formule choisie</span>
                  <p className="font-extrabold text-[#0866E9] uppercase mt-0.5">
                    {pendingPlanDef?.name || currentPendingPlanCode}
                    {pendingPlanDef && (() => {
                      const pv = formatPlanPriceDisplay(pendingPlanDef);
                      return ` · ${pv.primary}${pv.period && pv.isConfigured ? ` ${pv.period}` : ''} (${pv.durationSummary})`;
                    })()}
                  </p>
                </div>
              </div>

              {/* Allow switching tariff plan while awaiting Super Admin approval (NO trial on tariffs) */}
              <div className="space-y-3">
                <p className="text-xs font-bold text-[#071F49]">
                  Changer de formule avant la validation du Super Admin :
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3" role="radiogroup" aria-label="Changer de formule en attente">
                  {plans.map((p) => {
                    const pv = formatPlanPriceDisplay(p);
                    const active = currentPendingPlanCode === p.code;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        disabled={changingPlan || active}
                        onClick={() => handleSwitchPendingPlan(p.code)}
                        className={`w-full p-4 rounded-2xl border text-left flex flex-col justify-between gap-2 transition-all duration-150 ${
                          active
                            ? 'bg-blue-50 border-[#0866E9] text-[#071F49] ring-2 ring-[#0866E9]/15 cursor-default'
                            : 'bg-white border-slate-200 hover:border-[#0866E9]/60 hover:bg-slate-50 cursor-pointer disabled:opacity-60'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-extrabold">{p.name}</span>
                          {active && <CheckCircle2 className="w-4 h-4 text-[#0866E9] shrink-0" />}
                        </div>
                        <div>
                          <p className="text-sm font-extrabold text-[#0866E9] tabular-nums">
                            {pv.primary}
                            {pv.period && pv.isConfigured ? ` ${pv.period}` : ''}
                          </p>
                          <p className="text-[11px] text-slate-500 mt-0.5 tabular-nums">{pv.durationSummary}</p>
                        </div>
                        <span
                          className={`text-[11px] font-bold pt-1 ${
                            active ? 'text-[#0866E9]' : 'text-slate-600'
                          }`}
                        >
                          {active ? 'Formule demandée' : changingPlan ? 'Mise à jour...' : 'Choisir cette formule →'}
                        </span>
                      </button>
                    );
                  })}
                </div>
                {pendingError && (
                  <p className="text-xs font-semibold text-[#EF4444] bg-red-50 border border-red-200 rounded-xl px-3 py-2">
                    {pendingError}
                  </p>
                )}
              </div>

              <div className="rounded-xl bg-slate-50 border border-slate-200 px-4 py-3 text-xs text-slate-600 flex items-start gap-2.5">
                <ShieldCheck className="w-4 h-4 text-[#0866E9] shrink-0 mt-0.5" />
                <span>
                  Le Super Admin a reçu une notification et un e-mail de demande d&apos;approbation à{' '}
                  <a href={`mailto:${PLATFORM_SUPER_ADMIN_EMAIL}`} className="font-bold text-[#0866E9] underline">
                    {PLATFORM_SUPER_ADMIN_EMAIL}
                  </a>
                  . Dès validation, vous recevrez un e-mail officiel confirmant que votre approbation est active.
                </span>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={handleCheckApproval}
                  disabled={checkingApproval}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#0866E9] hover:bg-[#0754C4] disabled:opacity-60 text-white text-xs font-bold"
                >
                  <RefreshCw className={`w-4 h-4 ${checkingApproval ? 'animate-spin' : ''}`} />
                  <span>
                    {checkingApproval ? 'Vérification...' : 'Vérifier mon approbation'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setConfirmLogout(true)}
                  className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl border border-slate-300 text-xs font-bold text-[#071F49] hover:bg-slate-50"
                >
                  <LogOut className="w-4 h-4" />
                  <span>Se déconnecter</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* CASE 3: Suspended / Rejected account */}
        {activeTenant && !trialStatus.isPendingApproval && trialStatus.isSuspended && (
          <div className="max-w-xl mx-auto bg-white rounded-3xl border border-red-200 p-8 text-center shadow-sm space-y-5">
            <div className="w-14 h-14 rounded-2xl bg-red-50 text-[#EF4444] flex items-center justify-center mx-auto">
              <ShieldAlert className="w-7 h-7" />
            </div>
            <div className="space-y-2">
              <h1 className="text-2xl font-extrabold text-[#071F49]">
                Accès non approuvé ou suspendu
              </h1>
              <p className="text-sm text-slate-600">
                L&apos;espace « {activeTenant.name} » est actuellement suspendu par le Super Admin. Contactez{' '}
                <a href={`mailto:${PLATFORM_SUPER_ADMIN_EMAIL}`} className="text-[#0866E9] underline font-semibold">
                  {PLATFORM_SUPER_ADMIN_EMAIL}
                </a>
                .
              </p>
            </div>
            <button
              type="button"
              onClick={() => setConfirmLogout(true)}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#071F49] text-white text-xs font-bold"
            >
              <LogOut className="w-4 h-4" />
              Se déconnecter
            </button>
          </div>
        )}
      </main>

      <ConfirmModal
        isOpen={confirmLogout}
        onClose={() => setConfirmLogout(false)}
        onConfirm={async () => {
          setConfirmLogout(false);
          await signOut('manual');
          navigateTo('/');
        }}
        title="Confirmer la déconnexion"
        message="Souhaitez-vous fermer votre session actuelle ?"
        confirmLabel="Se déconnecter"
        severity="warning"
      />
    </div>
  );
};
