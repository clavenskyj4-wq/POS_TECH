import React, { useEffect, useState } from 'react';
import {
  Activity,
  ArrowRight,
  BarChart3,
  Boxes,
  Building2,
  Check,
  CheckCircle2,
  Cloud,
  CreditCard,
  Database,
  FileText,
  Globe,
  History,
  Layers,
  Lock,
  Mail,
  Menu,
  Package,
  Pill,
  RefreshCw,
  Shield,
  ShieldCheck,
  Shirt,
  ShoppingBag,
  ShoppingCart,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Store,
  TrendingUp,
  Truck,
  UserCheck,
  Users,
  Utensils,
  Wallet,
  Warehouse,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../offline/dexieDb';
import { useAuth } from '../contexts/AuthContext';
import { Modal } from '../components/common/Modal';
import { AppRoutePath, navigateTo } from '../utils/router';
import {
  buildDefaultSaasPlans,
  formatPlanPriceDisplay,
  syncPublicSaasPlansFromSupabase,
} from '../utils/saasPlans';
import {
  getSavedIndependentTrialConfig,
  syncIndependentTrialConfigFromSupabase,
  type IndependentTrialConfig,
} from '../utils/trialConfig';
import {
  getSavedLandingLang,
  LANDING_TRANSLATIONS,
  saveLandingLang,
  type LandingLang,
} from '../utils/landingI18n';
import type { MobileMoneyFeeRuleMode, MobileMoneyProvider, MobileMoneyTxType } from '../types/database';

interface LandingPageProps {
  currentPath: AppRoutePath;
}

const POS_TECH_LOGO_SRC = '/assets/aistudio/Cloud_Commerce_POS_Logo_77aa3c95.png';

const PILLAR_ICONS = [CreditCard, Database, Users, ShoppingBag, Wallet, TrendingUp];
const FEATURE_STYLES = [
  { icon: ShoppingCart, accent: 'text-[#0866E9] bg-[#0866E9]/10' },
  { icon: Smartphone, accent: 'text-[#EF4444] bg-red-50' },
  { icon: Package, accent: 'text-[#0866E9] bg-[#0866E9]/10' },
  { icon: Boxes, accent: 'text-[#10B981] bg-[#10B981]/10' },
  { icon: Users, accent: 'text-[#0866E9] bg-[#0866E9]/10' },
  { icon: Truck, accent: 'text-[#071B3B] bg-slate-100' },
  { icon: Wallet, accent: 'text-[#10B981] bg-[#10B981]/10' },
  { icon: UserCheck, accent: 'text-[#071B3B] bg-slate-100' },
];
const SECTOR_ICONS = [Store, ShoppingCart, Pill, Utensils, Building2, Warehouse, Shirt, Layers];
const SECURITY_ICONS = [Layers, Lock, UserCheck, ShieldCheck, RefreshCw, History];
const OFFLINE_ICONS = [Wifi, WifiOff, Database, Activity, RefreshCw, Shield];

type SyncStage = 'offline' | 'syncing' | 'online';

export const LandingPage: React.FC<LandingPageProps> = ({ currentPath }) => {
  const { isAuthenticated } = useAuth();
  const [lang, setLang] = useState<LandingLang>(() => getSavedLandingLang());
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [syncStage, setSyncStage] = useState<SyncStage>('offline');
  const [legalModal, setLegalModal] = useState<'terms' | 'privacy' | null>(null);

  // Interactive MonCash / NatCash transaction mode simulator
  const [simProvider, setSimProvider] = useState<MobileMoneyProvider>('moncash');
  const [simTxType, setSimTxType] = useState<MobileMoneyTxType>('withdrawal');
  const [simFeeMode, setSimFeeMode] = useState<MobileMoneyFeeRuleMode>('tiers');
  const [simAmount, setSimAmount] = useState<number>(2500);

  const t = LANDING_TRANSLATIONS[lang];

  const handleLangChange = (nextLang: LandingLang) => {
    setLang(nextLang);
    saveLandingLang(nextLang);
  };

  const computeSimulatorFee = () => {
    const amt = Math.max(0, Number(simAmount) || 0);
    if (amt <= 0) return 0;
    if (simFeeMode === 'fixed') {
      return simTxType === 'deposit' ? 0 : 50;
    }
    if (simFeeMode === 'percent') {
      return Math.round(amt * 0.025 * 100) / 100;
    }
    // tiers
    if (amt <= 1000) return 35;
    if (amt <= 5000) return 75;
    if (amt <= 20000) return 150;
    return 250;
  };
  const simFee = computeSimulatorFee();

  const [trialConfig, setTrialConfig] = useState<IndependentTrialConfig>(() =>
    getSavedIndependentTrialConfig()
  );

  const storedPlans = useLiveQuery(
    () => db.saasPlans.orderBy('sort_order').toArray(),
    []
  );
  const plans = (storedPlans && storedPlans.length > 0 ? storedPlans : buildDefaultSaasPlans()).filter(
    (p) => p.is_active
  );

  useEffect(() => {
    syncPublicSaasPlansFromSupabase();
    syncIndependentTrialConfigFromSupabase().then(setTrialConfig);
    const onTrialCfgChange = (e: Event) => {
      const detail = (e as CustomEvent<IndependentTrialConfig>).detail;
      if (detail) setTrialConfig(detail);
    };
    window.addEventListener('pos-tech-trial-config-changed', onTrialCfgChange);
    return () => {
      window.removeEventListener('pos-tech-trial-config-changed', onTrialCfgChange);
    };
  }, []);

  useEffect(() => {
    const scrollMap: Partial<Record<AppRoutePath, string>> = {
      '/fonctionnalites': 'fonctionnalites',
      '/tarifs': 'tarifs',
      '/a-propos': 'a-propos',
    };
    const targetId = scrollMap[currentPath];
    if (targetId) {
      const el = document.getElementById(targetId);
      if (el) {
        setTimeout(() => el.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
      }
    } else if (currentPath === '/') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, [currentPath]);

  const scrollToSection = (sectionId: string, routePath: AppRoutePath = '/') => {
    setMobileMenuOpen(false);
    navigateTo(routePath);
    if (sectionId === 'top') {
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    setTimeout(() => {
      const el = document.getElementById(sectionId);
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 40);
  };

  return (
    <div className="min-h-screen bg-[#F4F7FC] text-[#071B3B] flex flex-col">
      {/* SECTION A — BARRE DE NAVIGATION FIXE */}
      <header className="sticky top-0 z-50 bg-white/95 backdrop-blur-md border-b border-slate-200/80">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-18 flex items-center justify-between gap-3">
          {/* Left: Logo POS_TECH */}
          <button
            type="button"
            onClick={() => scrollToSection('top', '/')}
            title={t.nav.home}
            className="flex items-center gap-2.5 text-left shrink-0 focus:outline-none"
          >
            <img
              src={POS_TECH_LOGO_SRC}
              alt="POS_TECH"
              className="h-11 w-auto object-contain"
            />
          </button>

          {/* Center: Main Links */}
          <nav aria-label="Navigation principale" className="hidden lg:flex items-center gap-5 text-sm font-semibold text-slate-600">
            <button
              type="button"
              onClick={() => scrollToSection('top', '/')}
              title={t.nav.home}
              className={`whitespace-nowrap shrink-0 hover:text-[#0866E9] transition-colors ${
                currentPath === '/' ? 'text-[#071B3B] font-bold' : ''
              }`}
            >
              {t.nav.home}
            </button>
            <button
              type="button"
              onClick={() => scrollToSection('fonctionnalites', '/fonctionnalites')}
              title={t.nav.features}
              className={`whitespace-nowrap shrink-0 hover:text-[#0866E9] transition-colors ${
                currentPath === '/fonctionnalites' ? 'text-[#0866E9] font-bold' : ''
              }`}
            >
              {t.nav.features}
            </button>
            <button
              type="button"
              onClick={() => scrollToSection('moncash-natcash', '/')}
              title={t.nav.mobileMoney}
              className="whitespace-nowrap shrink-0 hover:text-[#0866E9] transition-colors"
            >
              {t.nav.mobileMoney}
            </button>
            <button
              type="button"
              onClick={() => scrollToSection('solutions', '/')}
              title={t.nav.solutions}
              className="whitespace-nowrap shrink-0 hover:text-[#0866E9] transition-colors"
            >
              {t.nav.solutions}
            </button>
            <button
              type="button"
              onClick={() => scrollToSection('comment-ca-marche', '/')}
              title={t.nav.howItWorks}
              className="whitespace-nowrap shrink-0 hover:text-[#0866E9] transition-colors"
            >
              {t.nav.howItWorks}
            </button>
            <button
              type="button"
              onClick={() => scrollToSection('tarifs', '/tarifs')}
              title={t.nav.pricing}
              className={`whitespace-nowrap shrink-0 hover:text-[#0866E9] transition-colors ${
                currentPath === '/tarifs' ? 'text-[#0866E9] font-bold' : ''
              }`}
            >
              {t.nav.pricing}
            </button>
            <button
              type="button"
              onClick={() => scrollToSection('a-propos', '/a-propos')}
              title={t.nav.about}
              className={`whitespace-nowrap shrink-0 hover:text-[#0866E9] transition-colors ${
                currentPath === '/a-propos' ? 'text-[#0866E9] font-bold' : ''
              }`}
            >
              {t.nav.about}
            </button>
          </nav>

          {/* Right: Language Switcher (FR / HT) + Auth / Workspace CTAs */}
          <div className="hidden lg:flex items-center gap-2.5 shrink-0">
            <div className="inline-flex items-center rounded-xl border border-slate-200 bg-slate-50 p-0.5 shrink-0">
              <button
                type="button"
                onClick={() => handleLangChange('fr')}
                title={t.nav.langSwitchFrTitle}
                className={`px-2.5 py-1.5 rounded-lg text-xs font-extrabold whitespace-nowrap transition-colors ${
                  lang === 'fr' ? 'bg-[#071B3B] text-white' : 'text-slate-600 hover:text-[#071B3B]'
                }`}
              >
                FR
              </button>
              <button
                type="button"
                onClick={() => handleLangChange('ht')}
                title={t.nav.langSwitchHtTitle}
                className={`px-2.5 py-1.5 rounded-lg text-xs font-extrabold whitespace-nowrap transition-colors ${
                  lang === 'ht' ? 'bg-[#0866E9] text-white' : 'text-slate-600 hover:text-[#071B3B]'
                }`}
              >
                HT
              </button>
            </div>

            {isAuthenticated ? (
              <button
                type="button"
                onClick={() => navigateTo('/app')}
                title={t.nav.mySpace}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#0866E9] hover:bg-[#0754C4] text-white text-sm font-bold shadow-md shadow-[#0866E9]/20 transition-colors whitespace-nowrap shrink-0"
              >
                {t.nav.mySpace}
                <ArrowRight className="w-4 h-4" />
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => navigateTo('/connexion')}
                  title={t.nav.login}
                  className="px-3.5 py-2 rounded-xl text-sm font-bold text-[#071B3B] hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0"
                >
                  {t.nav.login}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    navigateTo(
                      trialConfig.enabled ? '/inscription?mode=trial' : '/inscription?plan=starter&mode=approval'
                    )
                  }
                  title={t.nav.createCompany}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#0866E9] hover:bg-[#0754C4] text-white text-sm font-bold shadow-md shadow-[#0866E9]/25 transition-colors whitespace-nowrap shrink-0"
                >
                  {t.nav.createCompany}
                  <ArrowRight className="w-4 h-4" />
                </button>
              </>
            )}
          </div>

          {/* Mobile Controls: Language Toggle + Menu */}
          <div className="lg:hidden flex items-center gap-2 shrink-0">
            <div className="inline-flex items-center rounded-xl border border-slate-200 bg-slate-50 p-0.5">
              <button
                type="button"
                onClick={() => handleLangChange('fr')}
                title={t.nav.langSwitchFrTitle}
                className={`px-2 py-1 rounded-lg text-xs font-extrabold ${
                  lang === 'fr' ? 'bg-[#071B3B] text-white' : 'text-slate-600'
                }`}
              >
                FR
              </button>
              <button
                type="button"
                onClick={() => handleLangChange('ht')}
                title={t.nav.langSwitchHtTitle}
                className={`px-2 py-1 rounded-lg text-xs font-extrabold ${
                  lang === 'ht' ? 'bg-[#0866E9] text-white' : 'text-slate-600'
                }`}
              >
                HT
              </button>
            </div>
            <button
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              title={mobileMenuOpen ? 'Fermer le menu' : 'Ouvrir le menu'}
              className="p-2.5 rounded-xl text-[#071B3B] hover:bg-slate-100"
              aria-label="Menu"
            >
              {mobileMenuOpen ? <X className="w-6 h-6" /> : <Menu className="w-6 h-6" />}
            </button>
          </div>
        </div>

        {/* Mobile Drawer */}
        {mobileMenuOpen && (
          <div className="lg:hidden border-t border-slate-200 bg-white px-4 py-4 space-y-2 shadow-lg">
            {[
              { label: t.nav.home, id: 'top', path: '/' as AppRoutePath },
              { label: t.nav.features, id: 'fonctionnalites', path: '/fonctionnalites' as AppRoutePath },
              { label: t.nav.mobileMoney, id: 'moncash-natcash', path: '/' as AppRoutePath },
              { label: t.nav.solutions, id: 'solutions', path: '/' as AppRoutePath },
              { label: t.nav.howItWorks, id: 'comment-ca-marche', path: '/' as AppRoutePath },
              { label: t.nav.pricing, id: 'tarifs', path: '/tarifs' as AppRoutePath },
              { label: t.nav.about, id: 'a-propos', path: '/a-propos' as AppRoutePath },
            ].map((item) => (
              <button
                key={item.label}
                type="button"
                onClick={() => scrollToSection(item.id, item.path)}
                title={item.label}
                className="w-full text-left px-3 py-2.5 rounded-xl text-sm font-semibold text-[#071B3B] hover:bg-[#F4F7FC]"
              >
                {item.label}
              </button>
            ))}
            <div className="pt-3 border-t border-slate-100 flex flex-col gap-2">
              {isAuthenticated ? (
                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    navigateTo('/app');
                  }}
                  title={t.nav.mySpace}
                  className="w-full py-3 rounded-xl bg-[#0866E9] text-white text-sm font-bold text-center"
                >
                  {t.nav.mySpace}
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setMobileMenuOpen(false);
                      navigateTo('/connexion');
                    }}
                    title={t.nav.login}
                    className="w-full py-3 rounded-xl border border-slate-300 text-[#071B3B] text-sm font-bold text-center"
                  >
                    {t.nav.login}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMobileMenuOpen(false);
                      navigateTo(
                        trialConfig.enabled
                          ? '/inscription?mode=trial'
                          : '/inscription?plan=starter&mode=approval'
                      );
                    }}
                    title={t.nav.createCompany}
                    className="w-full py-3 rounded-xl bg-[#0866E9] text-white text-sm font-bold text-center"
                  >
                    {t.nav.createCompany}
                  </button>
                </>
              )}
            </div>
          </div>
        )}
      </header>

      <main className="flex-1">
        {/* SECTION B — HERO SECTION */}
        <section className="relative overflow-hidden navy-hero-gradient text-white pt-14 pb-20 lg:pt-20 lg:pb-24">
          <div
            className="pointer-events-none absolute inset-0"
            style={{
              backgroundImage:
                'radial-gradient(circle at 75% 25%, rgba(56, 189, 248, 0.16) 0%, transparent 52%), radial-gradient(circle at 18% 80%, rgba(8, 102, 233, 0.22) 0%, transparent 50%)',
            }}
          />

          <div className="relative z-10 max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 grid grid-cols-1 lg:grid-cols-12 gap-12 items-center">
            {/* Hero Copy */}
            <div className="lg:col-span-6 space-y-6">
              <p className="text-xs sm:text-sm font-bold uppercase tracking-[0.18em] text-[#38BDF8]">
                {t.hero.eyebrow}
              </p>

              <h1 className="text-3xl sm:text-4xl lg:text-[44px] font-extrabold tracking-tight leading-[1.14] text-white text-balance">
                {t.hero.title}
              </h1>

              <p className="text-base sm:text-lg text-slate-200/90 leading-relaxed max-w-2xl">
                {t.hero.subtitle}
              </p>

              <p className="text-xs font-semibold text-blue-200/80 tracking-wide">
                {t.hero.quote}
              </p>

              {/* CTA Buttons */}
              <div className="flex flex-wrap gap-3 pt-1">
                {trialConfig.enabled ? (
                  <button
                    type="button"
                    onClick={() => navigateTo('/inscription?mode=trial')}
                    title={`${trialConfig.title} (${trialConfig.trial_days} jours)`}
                    className="inline-flex items-center justify-center gap-2 px-6 py-3.5 rounded-xl bg-[#10B981] hover:bg-[#059669] text-white text-sm sm:text-base font-bold shadow-lg shadow-[#10B981]/35 transition-all whitespace-nowrap shrink-0"
                  >
                    <Sparkles className="w-4 h-4" />
                    <span>
                      {lang === 'ht'
                        ? `Esè gratis ${trialConfig.trial_days} jou`
                        : `Essai gratuit ${trialConfig.trial_days} jours`}
                    </span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => scrollToSection('tarifs', '/tarifs')}
                    title={t.nav.pricing}
                    className="inline-flex items-center justify-center gap-2 px-6 py-3.5 rounded-xl bg-[#0866E9] hover:bg-[#0B73FF] text-white text-sm sm:text-base font-bold shadow-lg shadow-[#0866E9]/35 transition-all whitespace-nowrap shrink-0"
                  >
                    <span>{t.nav.pricing}</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => scrollToSection('presentation', '/')}
                  title={t.hero.ctaDiscover}
                  className="inline-flex items-center justify-center gap-2 px-5 py-3.5 rounded-xl bg-white/10 hover:bg-white/15 border border-white/20 text-white text-sm sm:text-base font-bold transition-colors whitespace-nowrap shrink-0"
                >
                  {t.hero.ctaDiscover}
                </button>
              </div>

              {/* Three Trust Arguments */}
              <div className="pt-5 border-t border-white/15 grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs sm:text-[13px] text-blue-100">
                <div className="flex items-start gap-2.5">
                  <CheckCircle2 className="w-4 h-4 text-[#10B981] shrink-0 mt-0.5" />
                  <span className="font-semibold">{t.hero.trust1}</span>
                </div>
                <div className="flex items-start gap-2.5">
                  <ShieldCheck className="w-4 h-4 text-[#38BDF8] shrink-0 mt-0.5" />
                  <span className="font-semibold">{t.hero.trust2}</span>
                </div>
                <div className="flex items-start gap-2.5">
                  <WifiOff className="w-4 h-4 text-[#10B981] shrink-0 mt-0.5" />
                  <span className="font-semibold">{t.hero.trust3}</span>
                </div>
              </div>
            </div>

            {/* Hero Dashboard Illustration (POS_TECH SaaS Interface Preview) */}
            <div className="lg:col-span-6">
              <div className="rounded-3xl bg-[#0B2249] border border-white/15 p-3 shadow-2xl shadow-black/40">
                <div className="rounded-2xl bg-[#F4F7FC] text-[#071B3B] overflow-hidden border border-slate-200">
                  <div className="bg-white border-b border-slate-200 px-4 py-2.5 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                      <img
                        src={POS_TECH_LOGO_SRC}
                        alt="POS_TECH Interface"
                        className="h-6 w-auto object-contain"
                      />
                      <span className="text-[11px] font-bold text-slate-400 hidden sm:inline">
                        {t.hero.mockTabTitle}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 text-[11px] font-bold text-[#10B981]">
                      <Wifi className="w-3.5 h-3.5" />
                      <span>{t.hero.mockSynced}</span>
                    </div>
                  </div>

                  <div className="grid grid-cols-12">
                    <div className="hidden sm:flex col-span-3 bg-[#071B3B] text-white p-3 flex-col gap-1.5 text-[11px]">
                      {[
                        { label: t.hero.mockNav[0], icon: BarChart3, active: true },
                        { label: t.hero.mockNav[1], icon: ShoppingCart, active: false },
                        { label: t.hero.mockNav[2], icon: Smartphone, active: false },
                        { label: t.hero.mockNav[3], icon: Package, active: false },
                        { label: t.hero.mockNav[4], icon: Boxes, active: false },
                        { label: t.hero.mockNav[5], icon: Wallet, active: false },
                      ].map((nav) => {
                        const Icon = nav.icon;
                        return (
                          <div
                            key={nav.label}
                            className={`flex items-center gap-2 px-2.5 py-2 rounded-lg font-semibold ${
                              nav.active ? 'bg-[#0866E9] text-white' : 'text-blue-100/75'
                            }`}
                          >
                            <Icon className="w-3.5 h-3.5 shrink-0" />
                            <span className="truncate">{nav.label}</span>
                          </div>
                        );
                      })}
                    </div>

                    <div className="col-span-12 sm:col-span-9 p-4 space-y-3.5">
                      <div className="grid grid-cols-3 gap-2.5">
                        <div className="rounded-xl bg-[#0866E9] text-white p-3">
                          <p className="text-[10px] font-medium text-blue-100">{t.hero.kpiSalesLabel}</p>
                          <p className="text-sm sm:text-base font-extrabold tabular-nums mt-0.5">
                            {t.hero.kpiSalesValue}
                          </p>
                          <p className="text-[10px] text-[#38BDF8] font-semibold mt-0.5">+14,2 %</p>
                        </div>
                        <div className="rounded-xl bg-white border border-slate-200 p-3">
                          <p className="text-[10px] font-medium text-slate-500">{t.hero.kpiTxLabel}</p>
                          <p className="text-sm sm:text-base font-extrabold text-[#071B3B] tabular-nums mt-0.5">
                            142
                          </p>
                          <p className="text-[10px] text-[#10B981] font-semibold mt-0.5">POS #01</p>
                        </div>
                        <div className="rounded-xl bg-white border border-slate-200 p-3">
                          <p className="text-[10px] font-medium text-slate-500">{t.hero.kpiProdLabel}</p>
                          <p className="text-sm sm:text-base font-extrabold text-[#071B3B] tabular-nums mt-0.5">
                            1 284
                          </p>
                          <p className="text-[10px] text-slate-500 font-semibold mt-0.5">{t.hero.kpiStockSub}</p>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                        <div className="sm:col-span-7 bg-white rounded-xl border border-slate-200 p-3">
                          <div className="flex items-center justify-between mb-2">
                            <span className="text-[11px] font-extrabold text-[#071B3B]">
                              {t.hero.chartTitle}
                            </span>
                            <span className="text-[10px] font-semibold text-[#0866E9]">
                              {t.hero.chartRange}
                            </span>
                          </div>
                          <svg viewBox="0 0 240 82" className="w-full h-20 overflow-visible">
                            <defs>
                              <linearGradient id="posTechHeroGrad" x1="0" y1="0" x2="0" y2="1">
                                <stop offset="0%" stopColor="#0866E9" stopOpacity="0.28" />
                                <stop offset="100%" stopColor="#0866E9" stopOpacity="0.0" />
                              </linearGradient>
                            </defs>
                            <line x1="0" y1="20" x2="240" y2="20" stroke="#E2E8F0" strokeDasharray="3 3" />
                            <line x1="0" y1="50" x2="240" y2="50" stroke="#E2E8F0" strokeDasharray="3 3" />
                            <path
                              d="M0 64 L40 54 L80 58 L120 36 L160 40 L200 22 L240 12 L240 80 L0 80 Z"
                              fill="url(#posTechHeroGrad)"
                            />
                            <path
                              d="M0 64 L40 54 L80 58 L120 36 L160 40 L200 22 L240 12"
                              fill="none"
                              stroke="#0866E9"
                              strokeWidth="2.5"
                              strokeLinecap="round"
                            />
                            <circle cx="240" cy="12" r="4" fill="#10B981" stroke="#FFFFFF" strokeWidth="2" />
                          </svg>
                          <div className="mt-1 flex items-center justify-between text-[10px] text-slate-400 font-medium">
                            {t.hero.days.map((d) => (
                              <span key={d}>{d}</span>
                            ))}
                          </div>
                        </div>

                        <div className="sm:col-span-5 bg-white rounded-xl border border-slate-200 p-3 flex flex-col justify-between">
                          <div>
                            <div className="flex items-center justify-between mb-2">
                              <span className="text-[11px] font-extrabold text-[#071B3B]">
                                {t.hero.quickPosTitle}
                              </span>
                              <ShoppingCart className="w-3.5 h-3.5 text-[#0866E9]" />
                            </div>
                            <div className="space-y-1.5 text-[11px]">
                              {t.hero.quickPosItems.map((it) => (
                                <div key={it.name} className="flex justify-between text-slate-600">
                                  <span>{it.name}</span>
                                  <span className="font-bold text-[#071B3B] tabular-nums">{it.price}</span>
                                </div>
                              ))}
                            </div>
                          </div>
                          <div className="mt-2.5 pt-2 border-t border-slate-100 flex items-center justify-between">
                            <span className="text-[11px] font-bold text-[#071B3B] tabular-nums">
                              {t.hero.quickPosTotal}
                            </span>
                            <span className="px-2 py-1 rounded-md bg-[#10B981] text-white text-[10px] font-bold">
                              {t.hero.quickPosBtn}
                            </span>
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* SECTION C — PRÉSENTATION DE POS_TECH */}
        <section id="presentation" className="py-20 bg-white border-b border-slate-200/70">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
            <div className="max-w-3xl mx-auto text-center space-y-4">
              <p className="text-xs font-extrabold uppercase tracking-[0.2em] text-[#0866E9]">
                {t.presentation.eyebrow}
              </p>
              <h2 className="text-2xl sm:text-3xl lg:text-4xl font-extrabold text-[#071B3B] tracking-tight text-balance">
                {t.presentation.title}
              </h2>
              <p className="text-base text-slate-600 leading-relaxed">
                {t.presentation.subtitle}
              </p>
            </div>

            <div className="mt-12 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {t.presentation.pillars.map((pillar, idx) => {
                const Icon = PILLAR_ICONS[idx % PILLAR_ICONS.length];
                return (
                  <div
                    key={pillar.title}
                    className="rounded-2xl bg-[#F4F7FC] border border-slate-200/80 p-6 hover:border-[#0866E9]/40 hover:shadow-md transition-all"
                  >
                    <div className="w-11 h-11 rounded-xl bg-white border border-slate-200 text-[#0866E9] flex items-center justify-center shadow-xs mb-4">
                      <Icon className="w-5 h-5" />
                    </div>
                    <h3 className="text-base font-extrabold text-[#071B3B]">{pillar.title}</h3>
                    <p className="text-sm text-slate-600 mt-2 leading-relaxed">{pillar.text}</p>
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        {/* SECTION D — LE MULTI-TENANT */}
        <section id="a-propos" className="py-20 bg-[#F4F7FC]">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-14">
            <div className="max-w-3xl mx-auto text-center space-y-4">
              <p className="text-xs font-extrabold uppercase tracking-[0.2em] text-[#0866E9]">
                {t.about.eyebrow}
              </p>
              <h2 className="text-2xl sm:text-3xl lg:text-4xl font-extrabold text-[#071B3B] tracking-tight">
                {t.about.title}
              </h2>
              <p className="text-base text-slate-600 leading-relaxed">
                {t.about.subtitle}
              </p>
            </div>

            <div className="bg-white rounded-3xl border border-slate-200/90 p-6 sm:p-10 shadow-sm">
              <div className="max-w-xl mx-auto rounded-2xl bg-[#071B3B] text-white p-5 sm:p-6 text-center shadow-lg">
                <div className="inline-flex items-center gap-2 text-xs font-bold uppercase tracking-widest text-[#38BDF8] mb-1.5">
                  <Cloud className="w-4 h-4" />
                  {t.about.hubBadge}
                </div>
                <h3 className="text-lg sm:text-xl font-extrabold tracking-tight">
                  {t.about.hubTitle}
                </h3>
                <p className="text-xs text-blue-100/80 mt-1">
                  {t.about.hubSub}
                </p>
              </div>

              <div className="hidden md:flex justify-around max-w-4xl mx-auto h-10 items-center">
                <div className="w-px h-full bg-[#0866E9]/35" />
                <div className="w-px h-full bg-[#0866E9]/35" />
                <div className="w-px h-full bg-[#0866E9]/35" />
              </div>

              <div className="mt-6 md:mt-0 grid grid-cols-1 md:grid-cols-3 gap-6">
                {t.about.cards.map((tenantCard, i) => {
                  const accents = [
                    'border-t-4 border-t-[#0866E9]',
                    'border-t-4 border-t-[#10B981]',
                    'border-t-4 border-t-[#38BDF8]',
                  ];
                  return (
                    <div
                      key={tenantCard.name}
                      className={`rounded-2xl bg-[#F4F7FC] border border-slate-200 p-5 space-y-3 ${accents[i]}`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-base font-extrabold text-[#071B3B]">{tenantCard.name}</span>
                        <Lock className="w-4 h-4 text-[#0866E9] shrink-0" />
                      </div>
                      <p className="text-xs font-semibold text-slate-500">{tenantCard.sector}</p>
                      <ul className="space-y-2 pt-2 border-t border-slate-200/80 text-xs text-slate-700 font-medium">
                        {t.about.cardBullets.map((b) => (
                          <li key={b} className="flex items-center gap-2">
                            <Check className="w-3.5 h-3.5 text-[#10B981] shrink-0" />
                            {b}
                          </li>
                        ))}
                      </ul>
                      <p className="text-[11px] font-bold text-[#0866E9] pt-1">{tenantCard.badge}</p>
                    </div>
                  );
                })}
              </div>

              <div className="mt-10 pt-8 border-t border-slate-100 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {t.about.steps.map((text, idx) => (
                  <div key={text} className="flex items-start gap-3 p-3.5 rounded-xl bg-[#F4F7FC]">
                    <span className="w-7 h-7 rounded-lg bg-[#071B3B] text-white text-xs font-extrabold flex items-center justify-center shrink-0 tabular-nums">
                      {idx + 1}
                    </span>
                    <p className="text-sm font-semibold text-[#071B3B] leading-snug">{text}</p>
                  </div>
                ))}
              </div>

              <div className="mt-8 rounded-2xl navy-cta-gradient text-white px-6 py-5 text-center">
                <p className="text-base sm:text-lg font-extrabold tracking-tight">
                  {t.about.sovereigntyQuote}
                </p>
              </div>
            </div>
          </div>
        </section>

        {/* SECTION E — FONCTIONNALITÉS PRINCIPALES */}
        <section id="fonctionnalites" className="py-20 bg-white border-y border-slate-200/70">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
            <div className="max-w-3xl mx-auto text-center space-y-3">
              <p className="text-xs font-extrabold uppercase tracking-[0.2em] text-[#0866E9]">
                {t.features.eyebrow}
              </p>
              <h2 className="text-2xl sm:text-3xl lg:text-4xl font-extrabold text-[#071B3B] tracking-tight">
                {t.features.title}
              </h2>
            </div>

            <div className="mt-12 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
              {t.features.items.map((feat, idx) => {
                const st = FEATURE_STYLES[idx % FEATURE_STYLES.length];
                const Icon = st.icon;
                return (
                  <div
                    key={feat.title}
                    className="rounded-2xl bg-white border border-slate-200/90 p-6 shadow-xs hover:shadow-md hover:border-[#0866E9]/45 transition-all flex flex-col"
                  >
                    <div className={`w-11 h-11 rounded-xl flex items-center justify-center mb-4 ${st.accent}`}>
                      <Icon className="w-5 h-5" />
                    </div>
                    <h3 className="text-sm font-extrabold tracking-wide text-[#071B3B]">{feat.title}</h3>
                    <p className="text-sm text-slate-600 mt-2 leading-relaxed">{feat.description}</p>
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        {/* SECTION E-BIS — MODULE MONCASH / NATCASH & CHANGEMENT DU MODE DE TRANSACTION */}
        <section id="moncash-natcash" className="py-20 bg-[#F4F7FC]">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 grid grid-cols-1 lg:grid-cols-12 gap-10 items-start">
            <div className="lg:col-span-6 space-y-6">
              <p className="text-xs font-extrabold uppercase tracking-[0.2em] text-[#EF4444]">
                {t.mobileMoneySection.eyebrow}
              </p>
              <h2 className="text-2xl sm:text-3xl lg:text-4xl font-extrabold text-[#071B3B] tracking-tight">
                {t.mobileMoneySection.title}
              </h2>
              <p className="text-base text-slate-600 leading-relaxed">
                {t.mobileMoneySection.subtitle}
              </p>

              <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-4 shadow-xs">
                <div className="flex items-center gap-2 text-sm font-extrabold text-[#071B3B]">
                  <SlidersHorizontal className="w-4 h-4 text-[#0866E9]" />
                  {t.mobileMoneySection.guideTitle}
                </div>
                <div className="space-y-3">
                  {t.mobileMoneySection.guideSteps.map((st) => (
                    <div key={st.title} className="rounded-xl bg-[#F4F7FC] p-3.5 border border-slate-200/70">
                      <p className="text-xs font-extrabold text-[#071B3B]">{st.title}</p>
                      <p className="text-xs text-slate-600 mt-1 leading-relaxed">{st.text}</p>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* Interactive MonCash / NatCash Simulator */}
            <div className="lg:col-span-6 bg-white rounded-3xl border border-slate-200 p-6 sm:p-8 shadow-sm space-y-5">
              <div>
                <h3 className="text-lg font-extrabold text-[#071B3B]">{t.mobileMoneySection.simTitle}</h3>
                <p className="text-xs text-slate-500 mt-1">{t.mobileMoneySection.simSubtitle}</p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-bold text-slate-600 mb-1.5">
                    {t.mobileMoneySection.providerLabel}
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    {(['moncash', 'natcash'] as MobileMoneyProvider[]).map((prov) => (
                      <button
                        key={prov}
                        type="button"
                        onClick={() => setSimProvider(prov)}
                        title={prov === 'moncash' ? 'MonCash' : 'NatCash'}
                        className={`py-2.5 rounded-xl text-xs font-extrabold border transition-colors ${
                          simProvider === prov
                            ? prov === 'moncash'
                              ? 'bg-[#EF4444] border-[#EF4444] text-white'
                              : 'bg-[#0866E9] border-[#0866E9] text-white'
                            : 'bg-slate-50 border-slate-200 text-[#071B3B]'
                        }`}
                      >
                        {prov === 'moncash' ? 'MonCash' : 'NatCash'}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-600 mb-1.5">
                    {t.mobileMoneySection.txTypeLabel}
                  </label>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(['deposit', 'withdrawal', 'transfer'] as MobileMoneyTxType[]).map((tx) => (
                      <button
                        key={tx}
                        type="button"
                        onClick={() => setSimTxType(tx)}
                        title={t.mobileMoneySection.txTypes[tx]}
                        className={`py-2.5 px-2 rounded-xl text-xs font-bold border transition-colors ${
                          simTxType === tx
                            ? 'bg-[#071B3B] border-[#071B3B] text-white'
                            : 'bg-slate-50 border-slate-200 text-slate-600'
                        }`}
                      >
                        {t.mobileMoneySection.txTypes[tx]}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-600 mb-1.5">
                  {t.mobileMoneySection.modeLabel}
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {(['fixed', 'percent', 'tiers'] as MobileMoneyFeeRuleMode[]).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => setSimFeeMode(mode)}
                      title={t.mobileMoneySection.modes[mode]}
                      className={`py-2.5 px-3 rounded-xl text-xs font-bold border text-left transition-colors ${
                        simFeeMode === mode
                          ? 'bg-blue-50 border-[#0866E9] text-[#0866E9]'
                          : 'bg-slate-50 border-slate-200 text-slate-600'
                      }`}
                    >
                      {t.mobileMoneySection.modes[mode]}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-600 mb-1.5">
                  {t.mobileMoneySection.amountLabel}
                </label>
                <input
                  type="number"
                  min="0"
                  step="100"
                  value={simAmount}
                  onChange={(e) => setSimAmount(Number(e.target.value) || 0)}
                  className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm font-extrabold tabular-nums text-[#071B3B] focus:outline-none focus:ring-2 focus:ring-[#0866E9]"
                />
              </div>

              <div className="rounded-2xl bg-[#071B3B] text-white p-4 grid grid-cols-3 gap-3 text-center">
                <div>
                  <p className="text-[11px] text-blue-200">{t.mobileMoneySection.feeLabel}</p>
                  <p className="text-base font-extrabold text-[#38BDF8] tabular-nums mt-0.5">
                    {simFee.toLocaleString('fr-FR')} G
                  </p>
                </div>
                <div>
                  <p className="text-[11px] text-blue-200">{t.mobileMoneySection.totalLabel}</p>
                  <p className="text-base font-extrabold text-[#10B981] tabular-nums mt-0.5">
                    {(simAmount + simFee).toLocaleString('fr-FR')} G
                  </p>
                </div>
                <div>
                  <p className="text-[11px] text-blue-200">{t.mobileMoneySection.cashierLabel}</p>
                  <p className="text-xs font-bold text-white mt-1.5 truncate">Clavens (Auto)</p>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* SECTION F — MODE ONLINE / OFFLINE */}
        <section className="py-20 bg-[#071B3B] text-white">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 grid grid-cols-1 lg:grid-cols-12 gap-12 items-center">
            <div className="lg:col-span-6 space-y-6">
              <p className="text-xs font-extrabold uppercase tracking-[0.2em] text-[#38BDF8]">
                {t.offline.eyebrow}
              </p>
              <h2 className="text-2xl sm:text-3xl lg:text-4xl font-extrabold tracking-tight text-white">
                {t.offline.title}
              </h2>
              <p className="text-base text-slate-200/90 leading-relaxed">
                {t.offline.subtitle}
              </p>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 pt-2">
                {t.offline.badges.map((label, idx) => {
                  const Icon = OFFLINE_ICONS[idx % OFFLINE_ICONS.length];
                  return (
                    <div
                      key={label}
                      className="flex items-center gap-3 rounded-xl bg-white/8 border border-white/10 px-4 py-3"
                    >
                      <Icon className="w-4 h-4 text-[#38BDF8] shrink-0" />
                      <span className="text-sm font-semibold text-white">{label}</span>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="lg:col-span-6">
              <div className="rounded-3xl bg-white/5 border border-white/15 p-6 sm:p-8 space-y-6">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-bold uppercase tracking-wider text-blue-200">
                    {t.offline.cycleLabel}
                  </span>
                  <span className="text-xs font-semibold text-[#38BDF8]">
                    {t.offline.cycleHint}
                  </span>
                </div>

                <div className="grid grid-cols-3 gap-2.5">
                  {t.offline.stages.map((st) => {
                    const id = st.id as SyncStage;
                    const Icon = id === 'offline' ? WifiOff : id === 'syncing' ? RefreshCw : Wifi;
                    const active = syncStage === id;
                    return (
                      <button
                        key={st.id}
                        type="button"
                        onClick={() => setSyncStage(id)}
                        title={st.label}
                        className={`p-3.5 rounded-2xl border text-left transition-all ${
                          active
                            ? id === 'online'
                              ? 'bg-[#10B981] border-emerald-300 text-white shadow-lg'
                              : 'bg-[#0866E9] border-[#38BDF8] text-white shadow-lg'
                            : 'bg-white/5 border-white/15 text-blue-100 hover:bg-white/10'
                        }`}
                      >
                        <Icon className="w-5 h-5 mb-2 text-[#38BDF8]" />
                        <p className="text-xs font-extrabold">{st.label}</p>
                        <p className="text-[11px] opacity-80 mt-0.5">{st.sub}</p>
                      </button>
                    );
                  })}
                </div>

                <div className="rounded-2xl bg-[#04122B] border border-white/10 p-5 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`text-sm font-extrabold ${
                        syncStage === 'online' ? 'text-[#10B981]' : 'text-[#38BDF8]'
                      }`}
                    >
                      {t.offline.details[syncStage].title}
                    </span>
                    {syncStage === 'offline' && <WifiOff className="w-4 h-4 text-amber-400 shrink-0" />}
                    {syncStage === 'syncing' && <RefreshCw className="w-4 h-4 text-[#38BDF8] shrink-0" />}
                    {syncStage === 'online' && <CheckCircle2 className="w-4 h-4 text-[#10B981] shrink-0" />}
                  </div>
                  <p className="text-xs text-slate-300 leading-relaxed">
                    {t.offline.details[syncStage].text}
                  </p>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* SECTION G — POUR QUI EST POS_TECH ? */}
        <section id="solutions" className="py-20 bg-[#F4F7FC]">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
            <div className="max-w-3xl mx-auto text-center space-y-3">
              <p className="text-xs font-extrabold uppercase tracking-[0.2em] text-[#0866E9]">
                {t.solutions.eyebrow}
              </p>
              <h2 className="text-2xl sm:text-3xl lg:text-4xl font-extrabold text-[#071B3B] tracking-tight">
                {t.solutions.title}
              </h2>
              <p className="text-base text-slate-600 leading-relaxed">
                {t.solutions.subtitle}
              </p>
            </div>

            <div className="mt-12 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
              {t.solutions.sectors.map((sector, idx) => {
                const Icon = SECTOR_ICONS[idx % SECTOR_ICONS.length];
                return (
                  <div
                    key={sector.title}
                    className="rounded-2xl bg-white border border-slate-200/80 p-6 shadow-xs hover:border-[#0866E9]/40 transition-all"
                  >
                    <div className="w-11 h-11 rounded-xl bg-[#0866E9]/10 text-[#0866E9] flex items-center justify-center mb-4">
                      <Icon className="w-5 h-5" />
                    </div>
                    <h3 className="text-base font-extrabold text-[#071B3B]">{sector.title}</h3>
                    <p className="text-sm text-slate-600 mt-1.5 leading-relaxed">{sector.description}</p>
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        {/* SECTION H — COMMENT ÇA MARCHE ? */}
        <section id="comment-ca-marche" className="py-20 bg-white border-y border-slate-200/70">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
            <div className="max-w-3xl mx-auto text-center space-y-3">
              <p className="text-xs font-extrabold uppercase tracking-[0.2em] text-[#0866E9]">
                {t.how.eyebrow}
              </p>
              <h2 className="text-2xl sm:text-3xl lg:text-4xl font-extrabold text-[#071B3B] tracking-tight">
                {t.how.title}
              </h2>
            </div>

            <div className="mt-12 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
              {t.how.steps.map((item) => (
                <div
                  key={item.step}
                  className="rounded-2xl bg-[#F4F7FC] border border-slate-200/80 p-6 flex flex-col justify-between"
                >
                  <div>
                    <span className="text-3xl font-extrabold font-mono text-[#0866E9] tabular-nums">
                      {item.step}
                    </span>
                    <h3 className="mt-3 text-sm font-extrabold tracking-wide text-[#071B3B]">
                      {item.step} — {item.title}
                    </h3>
                    <p className="mt-2 text-sm text-slate-600 leading-relaxed">{item.description}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* SECTION I — SÉCURITÉ ET FIABILITÉ */}
        <section className="py-20 bg-[#F4F7FC]">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
            <div className="max-w-3xl mx-auto text-center space-y-3">
              <p className="text-xs font-extrabold uppercase tracking-[0.2em] text-[#10B981]">
                {t.security.eyebrow}
              </p>
              <h2 className="text-2xl sm:text-3xl lg:text-4xl font-extrabold text-[#071B3B] tracking-tight">
                {t.security.title}
              </h2>
            </div>

            <div className="mt-12 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {t.security.pillars.map((sec, idx) => {
                const Icon = SECURITY_ICONS[idx % SECURITY_ICONS.length];
                return (
                  <div
                    key={sec.title}
                    className="rounded-2xl bg-white border border-slate-200/80 p-6 shadow-xs"
                  >
                    <div className="w-10 h-10 rounded-xl bg-[#10B981]/10 text-[#10B981] flex items-center justify-center mb-4">
                      <Icon className="w-5 h-5" />
                    </div>
                    <h3 className="text-base font-extrabold text-[#071B3B]">{sec.title}</h3>
                    <p className="text-sm text-slate-600 mt-2 leading-relaxed">{sec.description}</p>
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        {/* SECTION J-BIS — BOUTON ESSAI GRATUIT INDÉPENDANT (HORS TARIFS) */}
        {trialConfig.enabled && (
          <section className="py-10 bg-[#F4F7FC] border-t border-slate-200/70">
            <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8">
              <div className="rounded-3xl bg-[#071B3B] text-white p-6 sm:p-8 flex flex-col md:flex-row items-start md:items-center justify-between gap-6 shadow-md">
                <div className="space-y-1.5 max-w-2xl">
                  <p className="text-xs font-bold text-[#34D399]">
                    {t.pricing.trialBannerTitle} · {trialConfig.trial_days} {lang === 'ht' ? 'jou gratis' : 'jours gratuits'}
                  </p>
                  <h3 className="text-xl sm:text-2xl font-extrabold tracking-tight">{trialConfig.title}</h3>
                  <p className="text-sm text-blue-100/85 leading-relaxed">
                    {trialConfig.description}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => navigateTo('/inscription?mode=trial')}
                  title={trialConfig.title}
                  className="w-full md:w-auto inline-flex items-center justify-center gap-2 px-6 py-3.5 rounded-xl bg-[#10B981] hover:bg-[#059669] text-white text-sm font-bold whitespace-nowrap shrink-0 shadow-sm transition-colors cursor-pointer"
                >
                  <span>
                    {t.pricing.trialBannerBtn} ({trialConfig.trial_days}j)
                  </span>
                  <ArrowRight className="w-4 h-4 shrink-0" />
                </button>
              </div>
            </div>
          </section>
        )}

        {/* SECTION J — TARIFS ET ABONNEMENTS (APPROBATION SUPER ADMIN) */}
        <section id="tarifs" className="py-20 bg-white border-y border-slate-200/70">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
            <div className="max-w-2xl mx-auto text-center space-y-3">
              <p className="text-xs font-bold uppercase tracking-[0.18em] text-[#0866E9]">
                {t.pricing.eyebrow}
              </p>
              <h2 className="text-2xl sm:text-3xl lg:text-4xl font-extrabold text-[#071B3B] tracking-tight text-balance">
                {t.pricing.title}
              </h2>
              <p className="text-sm sm:text-base text-slate-600 leading-relaxed">
                {t.pricing.subtitle}
              </p>
            </div>

            <div className="mt-12 grid grid-cols-1 lg:grid-cols-3 gap-6 items-stretch">
              {plans.map((plan) => {
                const priceView = formatPlanPriceDisplay(plan);
                return (
                  <div
                    key={plan.id}
                    onClick={() => navigateTo(`/inscription?plan=${plan.code}&mode=approval`)}
                    className={`group cursor-pointer rounded-3xl p-7 flex flex-col justify-between transition-all duration-200 ${
                      plan.is_popular
                        ? 'bg-[#071B3B] text-white border border-[#0866E9] shadow-xl hover:shadow-2xl'
                        : 'bg-[#F4F7FC] text-[#071B3B] border border-slate-200 hover:border-[#0866E9]/60 hover:bg-white hover:shadow-md'
                    }`}
                  >
                    <div>
                      <div className="flex items-baseline justify-between gap-3">
                        <h3 className="text-xl font-extrabold tracking-tight">{plan.name}</h3>
                        {plan.is_popular && (
                          <span className="text-xs font-bold text-[#38BDF8] whitespace-nowrap shrink-0">
                            {t.pricing.recommended}
                          </span>
                        )}
                      </div>

                      <p
                        className={`mt-2 text-sm leading-relaxed min-h-[44px] ${
                          plan.is_popular ? 'text-slate-300' : 'text-slate-600'
                        }`}
                      >
                        {plan.description}
                      </p>

                      <div
                        className={`mt-6 pb-6 border-b ${
                          plan.is_popular ? 'border-white/15' : 'border-slate-200'
                        }`}
                      >
                        <div className="flex items-baseline gap-2 flex-wrap">
                          <span className="text-3xl font-extrabold tabular-nums tracking-tight">
                            {priceView.primary}
                          </span>
                          {priceView.period && (
                            <span
                              className={`text-sm font-medium ${
                                plan.is_popular ? 'text-blue-200/80' : 'text-slate-500'
                              }`}
                            >
                              {priceView.period}
                            </span>
                          )}
                        </div>
                        <p
                          className={`mt-1.5 text-xs tabular-nums ${
                            plan.is_popular ? 'text-blue-200/80' : 'text-slate-500'
                          }`}
                        >
                          {priceView.durationSummary}
                          {priceView.dailyRateText && (
                            <>
                              <span aria-hidden="true"> · </span>
                              {priceView.dailyRateText}
                            </>
                          )}
                        </p>
                      </div>

                      <div
                        className={`mt-5 grid grid-cols-1 gap-2 text-xs font-semibold pb-5 border-b ${
                          plan.is_popular
                            ? 'border-white/10 text-slate-100'
                            : 'border-slate-200/70 text-[#071B3B]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className={plan.is_popular ? 'text-blue-200/75 font-medium' : 'text-slate-500 font-medium'}>
                            {t.pricing.userWord[1].charAt(0).toUpperCase() + t.pricing.userWord[1].slice(1)}
                          </span>
                          <span className="tabular-nums font-bold">
                            {plan.max_users === null || plan.max_users === undefined
                              ? lang === 'ht' ? 'San limit' : 'Illimités'
                              : plan.max_users.toLocaleString('fr-FR')}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className={plan.is_popular ? 'text-blue-200/75 font-medium' : 'text-slate-500 font-medium'}>
                            {t.pricing.productWord[1].charAt(0).toUpperCase() + t.pricing.productWord[1].slice(1)}
                          </span>
                          <span className="tabular-nums font-bold">
                            {plan.max_products === null || plan.max_products === undefined
                              ? lang === 'ht' ? 'San limit' : 'Illimités'
                              : plan.max_products.toLocaleString('fr-FR')}
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className={plan.is_popular ? 'text-blue-200/75 font-medium' : 'text-slate-500 font-medium'}>
                            {t.pricing.storeWord[1].charAt(0).toUpperCase() + t.pricing.storeWord[1].slice(1)}
                          </span>
                          <span className="tabular-nums font-bold">
                            {plan.max_stores === null || plan.max_stores === undefined
                              ? lang === 'ht' ? 'San limit' : 'Illimités'
                              : plan.max_stores.toLocaleString('fr-FR')}
                          </span>
                        </div>
                      </div>

                      <ul className="mt-5 space-y-2.5 text-sm">
                        {plan.features.map((feat) => (
                          <li key={feat} className="flex items-start gap-2.5">
                            <Check
                              className={`w-4 h-4 shrink-0 mt-0.5 ${
                                plan.is_popular ? 'text-[#34D399]' : 'text-[#0866E9]'
                              }`}
                            />
                            <span className={plan.is_popular ? 'text-slate-100' : 'text-slate-700'}>
                              {feat}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>

                    <div className="mt-8 space-y-2">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          navigateTo(`/inscription?plan=${plan.code}&mode=approval`);
                        }}
                        title={`${t.pricing.subscribeLabel} ${plan.name}`}
                        className={`w-full py-3 px-5 rounded-xl text-sm font-bold flex items-center justify-center gap-2 transition-colors whitespace-nowrap cursor-pointer ${
                          plan.is_popular
                            ? 'bg-[#0866E9] hover:bg-[#0B73FF] text-white'
                            : 'bg-[#071B3B] group-hover:bg-[#0866E9] text-white'
                        }`}
                      >
                        <span>
                          {t.pricing.subscribeLabel} {plan.name}
                        </span>
                        <ArrowRight className="w-4 h-4 shrink-0 transition-transform group-hover:translate-x-0.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            <p className="mt-8 text-center text-xs text-slate-500 flex items-center justify-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-[#0866E9] shrink-0" />
              <span>{t.pricing.approvalBadgeLabel}</span>
            </p>
          </div>
        </section>

        {/* SECTION K — APPEL À L'ACTION */}
        <section className="py-20 navy-cta-gradient text-white">
          <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 text-center space-y-6">
            <h2 className="text-3xl sm:text-4xl font-extrabold tracking-tight text-balance">
              {t.cta.title}
            </h2>
            <p className="text-base sm:text-lg text-blue-100 max-w-2xl mx-auto">
              {t.cta.subtitle}
            </p>
            <div className="flex flex-col sm:flex-row items-center justify-center gap-3.5 pt-2">
              <button
                type="button"
                onClick={() =>
                  navigateTo(
                    trialConfig.enabled ? '/inscription?mode=trial' : '/inscription?plan=starter&mode=approval'
                  )
                }
                title={t.cta.primary}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-7 py-3.5 rounded-xl bg-white text-[#071B3B] hover:bg-blue-50 text-sm sm:text-base font-extrabold shadow-lg transition-colors"
              >
                {trialConfig.enabled
                  ? lang === 'ht'
                    ? `Kreye antrepriz mwen (${trialConfig.trial_days}j gratis)`
                    : `Créer mon entreprise (${trialConfig.trial_days}j gratuits)`
                  : t.nav.createCompany}
                <ArrowRight className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => navigateTo('/connexion')}
                title={t.cta.secondary}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-7 py-3.5 rounded-xl bg-white/10 hover:bg-white/20 border border-white/25 text-white text-sm sm:text-base font-bold transition-colors"
              >
                {t.cta.secondary}
              </button>
            </div>
          </div>
        </section>
      </main>

      {/* SECTION L — FOOTER */}
      <footer className="bg-[#071B3B] text-slate-300 border-t border-white/10 pt-14 pb-10">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-12 gap-10 pb-10 border-b border-white/10">
            <div className="lg:col-span-4 space-y-4">
              <div className="inline-block bg-white rounded-xl px-3 py-2">
                <img
                  src={POS_TECH_LOGO_SRC}
                  alt="POS_TECH"
                  className="h-10 w-auto object-contain"
                />
              </div>
              <p className="text-sm text-slate-300 leading-relaxed">
                {t.footer.summary}
              </p>
              <p className="text-xs font-semibold text-[#38BDF8]">
                {t.hero.eyebrow}
              </p>
            </div>

            <div className="lg:col-span-2 space-y-3">
              <h4 className="text-xs font-extrabold uppercase tracking-wider text-white">{t.footer.navTitle}</h4>
              <ul className="space-y-2 text-sm">
                <li>
                  <button type="button" onClick={() => scrollToSection('top', '/')} title={t.nav.home} className="hover:text-white">
                    {t.nav.home}
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    onClick={() => scrollToSection('fonctionnalites', '/fonctionnalites')}
                    title={t.nav.features}
                    className="hover:text-white"
                  >
                    {t.nav.features}
                  </button>
                </li>
                <li>
                  <button type="button" onClick={() => scrollToSection('tarifs', '/tarifs')} title={t.nav.pricing} className="hover:text-white">
                    {t.nav.pricing}
                  </button>
                </li>
                <li>
                  <button type="button" onClick={() => scrollToSection('a-propos', '/a-propos')} title={t.nav.about} className="hover:text-white">
                    {t.nav.about}
                  </button>
                </li>
              </ul>
            </div>

            <div className="lg:col-span-3 space-y-3">
              <h4 className="text-xs font-extrabold uppercase tracking-wider text-white">
                {t.footer.featTitle}
              </h4>
              <ul className="space-y-2 text-sm">
                <li>
                  <button
                    type="button"
                    onClick={() => scrollToSection('fonctionnalites', '/fonctionnalites')}
                    title={t.footer.featLinks[0]}
                    className="hover:text-white text-left"
                  >
                    {t.footer.featLinks[0]}
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    onClick={() => scrollToSection('moncash-natcash', '/')}
                    title={t.footer.featLinks[1]}
                    className="hover:text-white text-left"
                  >
                    {t.footer.featLinks[1]}
                  </button>
                </li>
                <li>
                  <button type="button" onClick={() => scrollToSection('solutions', '/')} title={t.footer.featLinks[2]} className="hover:text-white text-left">
                    {t.footer.featLinks[2]}
                  </button>
                </li>
                <li>
                  <button
                    type="button"
                    onClick={() => scrollToSection('comment-ca-marche', '/')}
                    title={t.footer.featLinks[3]}
                    className="hover:text-white text-left"
                  >
                    {t.footer.featLinks[3]}
                  </button>
                </li>
              </ul>
            </div>

            <div className="lg:col-span-3 space-y-3">
              <h4 className="text-xs font-extrabold uppercase tracking-wider text-white">
                {t.footer.supportTitle}
              </h4>
              <ul className="space-y-2 text-sm">
                <li>
                  <a
                    href="mailto:manofthetech22@gmail.com"
                    title="manofthetech22@gmail.com"
                    className="inline-flex items-center gap-2 hover:text-white"
                  >
                    <Mail className="w-4 h-4 text-[#38BDF8]" />
                    manofthetech22@gmail.com
                  </a>
                </li>
                <li>
                  <button type="button" onClick={() => navigateTo('/connexion')} title={t.footer.supportClient} className="hover:text-white">
                    {t.footer.supportClient}
                  </button>
                </li>
                <li>
                  <button type="button" onClick={() => setLegalModal('terms')} title={t.footer.terms} className="hover:text-white">
                    {t.footer.terms}
                  </button>
                </li>
                <li>
                  <button type="button" onClick={() => setLegalModal('privacy')} title={t.footer.privacy} className="hover:text-white">
                    {t.footer.privacy}
                  </button>
                </li>
              </ul>
              <div className="pt-2 flex items-center gap-3">
                <a
                  href="mailto:manofthetech22@gmail.com"
                  aria-label="Email"
                  title="manofthetech22@gmail.com"
                  className="p-2 rounded-lg bg-white/10 hover:bg-[#0866E9] text-white transition-colors"
                >
                  <Mail className="w-4 h-4" />
                </a>
                <button
                  type="button"
                  onClick={() => scrollToSection('top', '/')}
                  aria-label="Portail Web POS_TECH"
                  title="POS_TECH"
                  className="p-2 rounded-lg bg-white/10 hover:bg-[#0866E9] text-white transition-colors"
                >
                  <Globe className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => scrollToSection('a-propos', '/a-propos')}
                  aria-label="Architecture Cloud"
                  title={t.nav.about}
                  className="p-2 rounded-lg bg-white/10 hover:bg-[#0866E9] text-white transition-colors"
                >
                  <FileText className="w-4 h-4" />
                </button>
              </div>
            </div>
          </div>

          <div className="pt-6 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-slate-400">
            <p>{t.footer.copyright}</p>
            <p>{t.footer.tagline}</p>
          </div>
        </div>
      </footer>

      {/* Legal Modals */}
      <Modal
        isOpen={legalModal !== null}
        onClose={() => setLegalModal(null)}
        title={legalModal === 'terms' ? t.legal.termsTitle : t.legal.privacyTitle}
      >
        {legalModal === 'terms' ? (
          <div className="space-y-3 text-sm text-slate-600 leading-relaxed">
            {t.legal.termsParagraphs.map((p) => (
              <p key={p}>{p}</p>
            ))}
            <p>
              {t.legal.contactPrefix}{' '}
              <a href="mailto:manofthetech22@gmail.com" className="text-[#0866E9] font-semibold">
                manofthetech22@gmail.com
              </a>
            </p>
          </div>
        ) : (
          <div className="space-y-3 text-sm text-slate-600 leading-relaxed">
            {t.legal.privacyParagraphs.map((p) => (
              <p key={p}>{p}</p>
            ))}
            <p>
              {t.legal.contactPrefix}{' '}
              <a href="mailto:manofthetech22@gmail.com" className="text-[#0866E9] font-semibold">
                manofthetech22@gmail.com
              </a>
            </p>
          </div>
        )}
      </Modal>
    </div>
  );
};
