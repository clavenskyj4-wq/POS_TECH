import React, { useEffect, useRef, useState } from 'react';
import {
  Save,
  Database,
  ShieldCheck,
  RefreshCw,
  Crown,
  CheckCircle2,
  Ban,
  Play,
  UploadCloud,
  DownloadCloud,
  Activity,
  KeyRound,
  Building2,
  UserPlus,
  LogIn,
  ImagePlus,
  Trash2,
  Smartphone,
  Plus,
  RotateCcw,
  Download,
  AlertTriangle,
  HardDrive,
  ArrowLeftRight,
  Lock,
  PenTool,
  Globe,
  Mail,
  FolderOpen,
  Cloud,
  ExternalLink,
} from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../offline/dexieDb';
import { useTenant } from '../contexts/TenantContext';
import { useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import {
  clearSupabaseRuntimeConfig,
  getSupabaseConfig,
  isSupabaseConfigured,
  saveSupabaseRuntimeConfig,
} from '../database/supabaseClient';
import {
  checkTenantLinkedInSupabase,
  enqueueSyncOperation,
  exportTenantBackupJson,
  pullTenantFromSupabase,
  purgeSyncedAndOldLogs,
  pushTenantSnapshotToSupabase,
  removeSyncQueueItem,
  retryFailedSyncOperations,
  seedDemoCatalogIntoTenant,
  testSupabaseConnection,
} from '../sync/syncEngine';
import { recordAuditEvent } from '../services/auditService';
import { PhoneInput } from '../components/common/PhoneInput';
import { ConfirmModal } from '../components/common/ConfirmModal';
import { TrialCountdownCard } from '../components/common/TrialCountdownCard';
import { AppearanceSettingsPanel } from '../components/settings/AppearanceSettingsPanel';
import { LabelTemplatesSettingsPanel } from '../components/settings/LabelTemplatesSettingsPanel';
import { CURRENCY_SYMBOLS, DEFAULT_CURRENCY, SUPPORTED_CURRENCIES } from '../utils/currencies';
import { formatCurrency, formatDateTime, generateUuid } from '../utils/formatters';
import { compressImageFileToDataUrl } from '../utils/imageHelper';
import { RequiredMark, validateFormRequiredFields } from '../utils/formValidation';
import { sanitizePhoneForStorage } from '../utils/countryCodes';
import { isValidEmail } from '../utils/validators';
import { navigateTo } from '../utils/router';
import { DOCUMENT_FONT_FAMILIES } from '../utils/receiptSecurity';
import {
  getDesktopBridge,
  isDesktopEdition,
  type DesktopStorageInfo,
  type GoogleSyncStatus,
} from '../desktop/desktopMode';
import { fetchDesktopStorageInfo, flushDesktopDiskNow } from '../desktop/desktopDiskBridge';
import {
  computeMobileMoneyFee,
  DEFAULT_MOBILE_MONEY_FEES,
  mergeMobileMoneyFees,
  MOBILE_MONEY_PROVIDER_LABELS,
  MOBILE_MONEY_TX_LABELS,
} from '../utils/mobileMoney';
import type {
  MobileMoneyFeeConfig,
  MobileMoneyFeeRule,
  MobileMoneyFeeRuleMode,
  MobileMoneyProvider,
  MobileMoneyTxType,
  AppModuleId,
  TenantSettings,
} from '../types/database';

export type SettingsTab =
  | 'company'
  | 'appearance'
  | 'labels'
  | 'billing'
  | 'mobile_money'
  | 'interface'
  | 'google'
  | 'supabase'
  | 'sync';

interface SettingsPageProps {
  initialTab?: SettingsTab;
}

export const SettingsPage: React.FC<SettingsPageProps> = ({ initialTab = 'company' }) => {
  const { activeTenant, activeTenantId, settings, triggerSync, isSyncing, createTenant } = useTenant();
  const { isPlatformOwner, hasPermission, supabaseEmail, supabaseUserId, signInWithSupabase, signUpWithSupabase, user } = useAuth();
  const { showToast } = useToast();

  const desktopMode = isDesktopEdition();
  const [desktopInfo, setDesktopInfo] = useState<DesktopStorageInfo | null>(null);
  const [tab, setTab] = useState<SettingsTab>(() =>
    desktopMode && (initialTab === 'supabase' || initialTab === 'sync') ? 'company' : initialTab
  );
  useEffect(() => {
    if (desktopMode && (initialTab === 'supabase' || initialTab === 'sync')) {
      setTab('company');
    } else {
      setTab(initialTab);
    }
  }, [desktopMode, initialTab]);

  useEffect(() => {
    if (desktopMode) {
      fetchDesktopStorageInfo().then(setDesktopInfo);
    }
  }, [desktopMode]);

  const [confirmResetSupabase, setConfirmResetSupabase] = useState(false);
  const [confirmResetFees, setConfirmResetFees] = useState(false);
  const [confirmGoogleDisconnect, setConfirmGoogleDisconnect] = useState(false);
  const [googleStatus, setGoogleStatus] = useState<GoogleSyncStatus | null>(null);
  const [googleClientId, setGoogleClientId] = useState('');
  const [googleClientSecret, setGoogleClientSecret] = useState('');
  const [googleConsent, setGoogleConsent] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [googleError, setGoogleError] = useState<string | null>(null);
  const googleClientIdLoaded = useRef(false);

  const refreshGoogleStatus = async () => {
    const bridge = getDesktopBridge();
    if (!bridge) return;
    const status = await bridge.getGoogleSyncStatus();
    setGoogleStatus(status);
    setGoogleClientId(status.clientId);
  };

  useEffect(() => {
    if (!desktopMode || tab !== 'google') return;
    let active = true;
    const refresh = async () => {
      try {
        const bridge = getDesktopBridge();
        if (!bridge) return;
        const status = await bridge.getGoogleSyncStatus();
        if (active) {
          setGoogleStatus(status);
          if (!googleClientIdLoaded.current) {
            setGoogleClientId(status.clientId);
            googleClientIdLoaded.current = true;
          }
        }
      } catch (error) {
        if (active) {
          setGoogleError(error instanceof Error ? error.message : 'État Google indisponible.');
        }
      }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 5000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [desktopMode, tab]);

  // Company & Regional Settings
  const [logoMode, setLogoMode] = useState<'file' | 'url'>('file');
  const [signatureMode, setSignatureMode] = useState<'file' | 'url'>('file');
  const [companyForm, setCompanyForm] = useState({
    name: activeTenant?.name || '',
    phone: activeTenant?.phone || '',
    email: activeTenant?.email || '',
    website: activeTenant?.website || '',
    address: activeTenant?.address || '',
    city: activeTenant?.city || '',
    logo_url: activeTenant?.logo_url || '',
    signature_url: activeTenant?.signature_url || '',
    currency: settings?.currency || DEFAULT_CURRENCY,
    tax_rate: String(settings?.tax_rate ?? 10),
    date_format: settings?.date_format || 'DD/MM/YYYY',
    receipt_width: settings?.receipt_width || '80mm',
    receipt_header: settings?.receipt_header || '',
    receipt_footer: settings?.receipt_footer || '',
    document_watermark_enabled: settings?.document_watermark_enabled ?? true,
    document_show_qr: settings?.document_show_qr ?? false,
    document_font_family: settings?.document_font_family || 'Georgia',
    allow_partial_payments: settings?.allow_partial_payments ?? true,
    refund_auth_threshold: String(settings?.refund_auth_threshold ?? 5000),
    inventory_variance_auth_threshold: String(settings?.inventory_variance_auth_threshold ?? 5000),
    loyalty_enabled: settings?.loyalty_enabled ?? true,
    loyalty_earn_amount: String(settings?.loyalty_earn_amount ?? 100),
    loyalty_point_value: String(settings?.loyalty_point_value ?? 1),
    pos_pin_lock_enabled: settings?.pos_pin_lock_enabled ?? true,
    moncash_opening_balance: String(settings?.mobile_money_opening_balances?.moncash ?? 0),
    natcash_opening_balance: String(settings?.mobile_money_opening_balances?.natcash ?? 0),
  });
  const [exchangeRates, setExchangeRates] = useState<Array<{ currency: string; rate: string }>>(() =>
    Object.entries(settings?.exchange_rates || {}).map(([currency, rate]) => ({
      currency: currency || '',
      rate: String(rate ?? ''),
    }))
  );

  // Dynamic Mobile Money (MonCash / NatCash) Fee Config
  const [feeConfig, setFeeConfig] = useState<MobileMoneyFeeConfig>(() =>
    mergeMobileMoneyFees(settings?.mobile_money_fees)
  );
  const interfaceModules: Array<{ id: AppModuleId; label: string }> = [
    { id: 'dashboard', label: 'Tableau de bord' },
    { id: 'pos', label: 'Point de vente' },
    { id: 'sales', label: 'Ventes' },
    { id: 'returns', label: 'Retours & échanges' },
    { id: 'products', label: 'Produits' },
    { id: 'categories', label: 'Catégories' },
    { id: 'stock', label: 'Stock' },
    { id: 'promotions', label: 'Promotions & tarifs' },
    { id: 'customers', label: 'Clients' },
    { id: 'suppliers', label: 'Fournisseurs' },
    { id: 'purchases', label: 'Achats' },
    { id: 'treasury', label: 'Trésorerie' },
    { id: 'mobile_money', label: 'MonCash / NatCash' },
    { id: 'reports', label: 'Rapports' },
    { id: 'accounting', label: 'Comptabilité' },
    { id: 'hr', label: 'Ressources humaines' },
    { id: 'users', label: 'Utilisateurs' },
    { id: 'audit', label: "Journal d'audit" },
  ];
  const [moduleVisibility, setModuleVisibility] = useState<NonNullable<TenantSettings['module_visibility']>>(
    settings?.module_visibility || {}
  );
  const [keyboardShortcuts, setKeyboardShortcuts] = useState<NonNullable<TenantSettings['keyboard_shortcuts']>>(
    settings?.keyboard_shortcuts || ({} as NonNullable<TenantSettings['keyboard_shortcuts']>)
  );

  useEffect(() => {
    setModuleVisibility(settings?.module_visibility || {});
    setKeyboardShortcuts(settings?.keyboard_shortcuts || ({} as NonNullable<TenantSettings['keyboard_shortcuts']>));
  }, [settings?.module_visibility, settings?.keyboard_shortcuts]);

  const saveInterfaceSettings = async () => {
    if (!settings) return;
    const updatedSettings: TenantSettings = {
      ...settings,
      module_visibility: moduleVisibility,
      keyboard_shortcuts: keyboardShortcuts,
      updated_at: new Date().toISOString(),
    };
    await db.tenantSettings.put(updatedSettings);
    await enqueueSyncOperation({
      tenantId: activeTenantId,
      tableName: 'tenant_settings',
      operation: 'upsert',
      recordId: settings.id,
      payload: updatedSettings,
    });
    showToast('Interface enregistrée', 'Modules et raccourcis clavier mis à jour.', 'success');
  };
  const [feeProviderTab, setFeeProviderTab] = useState<MobileMoneyProvider>('moncash');
  const [simType, setSimType] = useState<MobileMoneyTxType>('withdrawal');
  const [simAmount, setSimAmount] = useState('2500');

  useEffect(() => {
    if (activeTenant && settings) {
      setCompanyForm({
        name: activeTenant.name || '',
        phone: activeTenant.phone || '',
        email: activeTenant.email || '',
        website: activeTenant.website || '',
        address: activeTenant.address || '',
        city: activeTenant.city || '',
        logo_url: activeTenant.logo_url || '',
        signature_url: activeTenant.signature_url || '',
        currency: settings.currency || DEFAULT_CURRENCY,
        tax_rate: String(settings.tax_rate ?? 10),
        date_format: settings.date_format || 'DD/MM/YYYY',
        receipt_width: settings.receipt_width || '80mm',
        receipt_header: settings.receipt_header || '',
        receipt_footer: settings.receipt_footer || '',
        document_watermark_enabled: settings.document_watermark_enabled ?? true,
        document_show_qr: settings.document_show_qr ?? false,
        document_font_family: settings.document_font_family || 'Georgia',
        allow_partial_payments: settings.allow_partial_payments ?? true,
        refund_auth_threshold: String(settings.refund_auth_threshold ?? 5000),
        inventory_variance_auth_threshold: String(settings.inventory_variance_auth_threshold ?? 5000),
        loyalty_enabled: settings.loyalty_enabled ?? true,
        loyalty_earn_amount: String(settings.loyalty_earn_amount ?? 100),
        loyalty_point_value: String(settings.loyalty_point_value ?? 1),
        pos_pin_lock_enabled: settings.pos_pin_lock_enabled ?? true,
        moncash_opening_balance: String(settings.mobile_money_opening_balances?.moncash ?? 0),
        natcash_opening_balance: String(settings.mobile_money_opening_balances?.natcash ?? 0),
      });
      setExchangeRates(
        Object.entries(settings.exchange_rates || {}).map(([currency, rate]) => ({
          currency: currency || '',
          rate: String(rate ?? ''),
        }))
      );
      setFeeConfig(mergeMobileMoneyFees(settings.mobile_money_fees));
    }
  }, [activeTenant, settings]);

  // Supabase connection & Auth state
  const existingCfg = getSupabaseConfig();
  const supaReady = isSupabaseConfigured();
  const [supaUrl, setSupaUrl] = useState(existingCfg?.url || '');
  const [supaAnonKey, setSupaAnonKey] = useState(existingCfg?.anonKey || '');
  const [supaDiagnostic, setSupaDiagnostic] = useState<{ ok: boolean; message: string } | null>(null);
  const [supaBusy, setSupaBusy] = useState(false);

  const [authMode, setAuthMode] = useState<'login' | 'register'>('login');
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [authFullName, setAuthFullName] = useState('');
  const [authMessage, setAuthMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [companyError, setCompanyError] = useState<string | null>(null);
  const [supaError, setSupaError] = useState<string | null>(null);

  const [isTenantLinked, setIsTenantLinked] = useState<boolean>(false);
  const [cloudCompanyName, setCloudCompanyName] = useState(activeTenant?.name || 'Mon Commerce Plus');
  const [cloudCompanyEmail, setCloudCompanyEmail] = useState('');
  const [importDemoCatalog, setImportDemoCatalog] = useState(true);

  useEffect(() => {
    setCloudCompanyName(activeTenant?.name || 'Mon Commerce Plus');
  }, [activeTenant?.name]);

  useEffect(() => {
    let active = true;
    if (supaReady && tab === 'supabase') {
      testSupabaseConnection().then((res) => {
        if (active) setSupaDiagnostic(res);
      });
    }
    if (supaReady && supabaseEmail && activeTenantId) {
      checkTenantLinkedInSupabase(activeTenantId).then((linked) => {
        if (active) setIsTenantLinked(linked);
      });
    } else {
      setIsTenantLinked(false);
    }
    return () => {
      active = false;
    };
  }, [supaReady, supabaseEmail, activeTenantId, tab]);

  const syncLogs = useLiveQuery(
    () => db.syncLogs.where('tenant_id').equals(activeTenantId).reverse().sortBy('created_at'),
    [activeTenantId]
  ) || [];
  const syncQueue = useLiveQuery(
    () => db.syncQueue.where('tenant_id').equals(activeTenantId).reverse().sortBy('created_at'),
    [activeTenantId]
  ) || [];
  const localStats = useLiveQuery(async () => {
    const [productsCount, salesCount, customersCount, auditCount] = await Promise.all([
      db.products.where('tenant_id').equals(activeTenantId).count(),
      db.sales.where('tenant_id').equals(activeTenantId).count(),
      db.customers.where('tenant_id').equals(activeTenantId).count(),
      db.auditLogs.where('tenant_id').equals(activeTenantId).count(),
    ]);
    return { productsCount, salesCount, customersCount, auditCount };
  }, [activeTenantId]);
  const [backupBusy, setBackupBusy] = useState(false);

  const handleLogoFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const dataUrl = await compressImageFileToDataUrl(file, { maxDim: 420, preferPng: true });
      setCompanyForm((prev) => ({ ...prev, logo_url: dataUrl }));
      showToast('Logo chargé', 'Cliquez sur Enregistrer pour l’appliquer aux documents.', 'info');
    } catch (err) {
      showToast('Erreur image', err instanceof Error ? err.message : 'Image invalide.', 'error');
    }
  };

  const handleSignatureFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const dataUrl = await compressImageFileToDataUrl(file, { maxDim: 480, preferPng: true });
      setCompanyForm((prev) => ({ ...prev, signature_url: dataUrl }));
      showToast('Signature chargée', 'Cliquez sur Enregistrer pour l’inclure sur les badges employés.', 'info');
    } catch (err) {
      showToast('Erreur signature', err instanceof Error ? err.message : 'Image invalide.', 'error');
    }
  };

  const handleSaveCompany = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setCompanyError(null);
    const missingErr = validateFormRequiredFields(e.currentTarget);
    if (missingErr) {
      setCompanyError(missingErr);
      showToast('Champs obligatoires', missingErr, 'error');
      return;
    }
    if (!activeTenant || !settings) return;
    const cleanCompanyPhone = sanitizePhoneForStorage(companyForm.phone);
    if (cleanCompanyPhone && cleanCompanyPhone.replace(/\D/g, '').length < 7) {
      const msg = 'Numéro de téléphone invalide (7 à 15 chiffres, aucun texte autorisé).';
      setCompanyError(msg);
      showToast('Téléphone invalide', msg, 'error');
      return;
    }
    const cleanEmail = companyForm.email.trim();
    if (cleanEmail && !isValidEmail(cleanEmail)) {
      const msg = "Adresse e-mail de l'entreprise invalide.";
      setCompanyError(msg);
      showToast('Email invalide', msg, 'error');
      return;
    }
    const rawWebsite = companyForm.website.trim();
    const cleanWebsite = rawWebsite
      ? /^https?:\/\//i.test(rawWebsite)
        ? rawWebsite
        : `https://${rawWebsite}`
      : undefined;
    const now = new Date().toISOString();
    const updatedTenant = {
      ...activeTenant,
      name: companyForm.name.trim(),
      phone: cleanCompanyPhone || '',
      email: cleanEmail,
      website: cleanWebsite,
      address: companyForm.address.trim(),
      city: companyForm.city.trim(),
      logo_url: companyForm.logo_url.trim() || undefined,
      signature_url: companyForm.signature_url.trim() || undefined,
      updated_at: now,
    };
    const parsedRefundThreshold = Math.max(0, parseFloat(companyForm.refund_auth_threshold) || 0);
    const parsedInvThreshold = Math.max(0, parseFloat(companyForm.inventory_variance_auth_threshold) || 0);
    const parsedLoyaltyEarn = Math.max(1, parseFloat(companyForm.loyalty_earn_amount) || 100);
    const parsedLoyaltyPointVal = Math.max(0, parseFloat(companyForm.loyalty_point_value) || 0);
    const parsedExchangeRates: Record<string, number> = {};
    for (const row of exchangeRates) {
      const code = row.currency.trim().toUpperCase();
      const val = parseFloat(row.rate);
      if (code && code !== companyForm.currency && Number.isFinite(val) && val > 0) {
        parsedExchangeRates[code] = val;
      }
    }
    const updatedSettings = {
      ...settings,
      currency: companyForm.currency,
      currency_symbol: CURRENCY_SYMBOLS[companyForm.currency] || companyForm.currency,
      tax_rate: Math.max(0, Math.min(50, parseFloat(companyForm.tax_rate) || 0)),
      date_format: companyForm.date_format,
      receipt_width: companyForm.receipt_width as '58mm' | '80mm',
      receipt_header: companyForm.receipt_header,
      receipt_footer: companyForm.receipt_footer,
      document_watermark_enabled: companyForm.document_watermark_enabled,
      document_show_qr: companyForm.document_show_qr,
      document_font_family: companyForm.document_font_family as NonNullable<TenantSettings['document_font_family']>,
      allow_partial_payments: companyForm.allow_partial_payments,
      refund_auth_threshold: parsedRefundThreshold,
      inventory_variance_auth_threshold: parsedInvThreshold,
      loyalty_enabled: companyForm.loyalty_enabled,
      loyalty_earn_amount: parsedLoyaltyEarn,
      loyalty_point_value: parsedLoyaltyPointVal,
      pos_pin_lock_enabled: companyForm.pos_pin_lock_enabled,
      exchange_rates: parsedExchangeRates,
      updated_at: now,
    };
    await db.tenants.put(updatedTenant);
    await db.tenantSettings.put(updatedSettings);
    await recordAuditEvent({
      tenantId: activeTenant.id,
      userId: user?.id || '',
      userName: user?.full_name || 'Admin',
      operationType: 'settings_update',
      action: `Paramètres entreprise mis à jour (${updatedTenant.name})`,
      entityType: 'settings',
      entityId: settings.id,
      entityLabel: updatedTenant.name,
      oldValue: `Devise ${settings.currency} · TVA ${settings.tax_rate}% · Ticket ${settings.receipt_width} · Seuil PIN ${settings.refund_auth_threshold ?? 5000}`,
      newValue: `Devise ${updatedSettings.currency} · TVA ${updatedSettings.tax_rate}% · Ticket ${updatedSettings.receipt_width} · Seuil PIN ${parsedRefundThreshold} · Seuil Inv ${parsedInvThreshold}`,
      severity: 'info',
      createdAt: now,
    });
    await enqueueSyncOperation({
      tenantId: activeTenant.id,
      tableName: 'tenants',
      operation: 'upsert',
      recordId: activeTenant.id,
      payload: updatedTenant,
    });
    await enqueueSyncOperation({
      tenantId: activeTenant.id,
      tableName: 'tenant_settings',
      operation: 'upsert',
      recordId: settings.id,
      payload: updatedSettings,
    });
    showToast('Paramètres enregistrés', 'Logo, configuration commerciale et fiscale mis à jour.', 'success');
  };

  const updateFeeRule = (
    provider: MobileMoneyProvider,
    txType: MobileMoneyTxType,
    updater: (prev: MobileMoneyFeeRule) => MobileMoneyFeeRule
  ) => {
    setFeeConfig((prev) => ({
      ...prev,
      [provider]: {
        ...prev[provider],
        [txType]: updater(prev[provider][txType]),
      },
    }));
  };

  const handleSaveMobileMoneyFees = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const missingErr = validateFormRequiredFields(e.currentTarget);
    if (missingErr) {
      showToast('Champs obligatoires', missingErr, 'error');
      return;
    }
    if (!activeTenant || !settings) return;
    const now = new Date().toISOString();
    const updatedSettings = {
      ...settings,
      mobile_money_fees: feeConfig,
      mobile_money_opening_balances: {
        moncash: Math.max(0, parseFloat(companyForm.moncash_opening_balance) || 0),
        natcash: Math.max(0, parseFloat(companyForm.natcash_opening_balance) || 0),
      },
      updated_at: now,
    };
    await db.tenantSettings.put(updatedSettings);
    await recordAuditEvent({
      tenantId: activeTenant.id,
      userId: user?.id || '',
      userName: user?.full_name || 'Admin',
      operationType: 'settings_update',
      action: 'Mise à jour grille tarifaire MonCash / NatCash',
      entityType: 'settings',
      entityId: settings.id,
      entityLabel: 'Frais MonCash & NatCash',
      oldValue: settings.mobile_money_fees ? 'Tarifs personnalisés précédents' : 'Tarifs par défaut',
      newValue: 'Grille dynamique actualisée',
      severity: 'warning',
      createdAt: now,
    });
    await enqueueSyncOperation({
      tenantId: activeTenant.id,
      tableName: 'tenant_settings',
      operation: 'upsert',
      recordId: settings.id,
      payload: updatedSettings,
    });
    showToast(
      'Tarifs MonCash / NatCash enregistrés',
      'Les frais dynamiques seront calculés automatiquement lors des opérations.',
      'success'
    );
  };

  const handleSaveSupabase = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setSupaError(null);
    const missingErr = validateFormRequiredFields(e.currentTarget);
    if (missingErr) {
      setSupaError(missingErr);
      showToast('Champs obligatoires', missingErr, 'error');
      return;
    }
    if (!supaUrl.startsWith('https://') || supaAnonKey.length < 20) {
      const msg = 'Veuillez saisir une URL HTTPS et une clé Anon Supabase valide.';
      setSupaError(msg);
      showToast('Configuration invalide', msg, 'error');
      return;
    }
    saveSupabaseRuntimeConfig(supaUrl, supaAnonKey);
    showToast('Supabase connecté', 'La synchronisation utilisera désormais votre projet Supabase.', 'success');
  };

  const handleSupabaseAuthSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setAuthMessage(null);
    const missingErr = validateFormRequiredFields(e.currentTarget);
    if (missingErr) {
      setAuthMessage({ ok: false, text: missingErr });
      return;
    }
    setSupaBusy(true);
    try {
      if (authMode === 'register') {
        const res = await signUpWithSupabase(authEmail, authPassword, authFullName || authEmail.split('@')[0]);
        if (res.needsEmailConfirmation) {
          setAuthMessage({
            ok: true,
            text: 'Compte créé ! Vérifiez votre boîte e-mail pour confirmer votre adresse, puis connectez-vous.',
          });
        } else {
          setAuthMessage({ ok: true, text: 'Compte créé et session Supabase Auth ouverte.' });
          showToast('Compte Supabase créé', 'Vous êtes maintenant connecté à Supabase Auth.', 'success');
        }
      } else {
        await signInWithSupabase(authEmail, authPassword);
        setAuthMessage({ ok: true, text: 'Session Supabase Auth ouverte avec succès.' });
        showToast('Connecté à Supabase', 'Votre session cloud est active.', 'success');
      }
    } catch (err) {
      setAuthMessage({
        ok: false,
        text: err instanceof Error ? err.message : 'Erreur d’authentification Supabase',
      });
    } finally {
      setSupaBusy(false);
    }
  };

  const handleProvisionCloudTenant = async () => {
    if (!supabaseUserId) {
      showToast('Session requise', 'Connectez-vous d’abord à Supabase Auth.', 'warning');
      return;
    }
    const cleanEmail = cloudCompanyEmail.trim();
    if (!isValidEmail(cleanEmail)) {
      showToast(
        'E-mail obligatoire',
        "Veuillez saisir une adresse e-mail valide pour démarrer l'essai gratuit de 7 jours.",
        'error'
      );
      return;
    }
    setSupaBusy(true);
    try {
      const created = await createTenant({
        name: cloudCompanyName.trim() || 'Mon Commerce Plus',
        business_type: activeTenant?.business_type || 'Supermarché & Distribution',
        email: cleanEmail,
        phone: activeTenant?.phone || '+509 3700-0000',
        city: activeTenant?.city || 'Port-au-Prince',
        currency: settings?.currency || DEFAULT_CURRENCY,
        tax_rate: settings?.tax_rate ?? 10,
        ownerUserId: supabaseUserId || user?.id || '',
      });

      let extraMsg = '';
      if (importDemoCatalog) {
        const seedRes = await seedDemoCatalogIntoTenant(created.id);
        if (seedRes.error) {
          showToast('Entreprise créée (import partiel)', seedRes.error, 'warning');
        } else {
          extraMsg = ` (${seedRes.copied} articles/clients/fournisseurs synchronisés)`;
        }
      }
      setIsTenantLinked(true);
      showToast('Entreprise initialisée sur Supabase', `${created.name} est prête${extraMsg}.`, 'success');
    } catch (err) {
      showToast(
        'Erreur initialisation Supabase',
        err instanceof Error ? err.message : 'Impossible de créer l’entreprise sur Supabase.',
        'error'
      );
    } finally {
      setSupaBusy(false);
    }
  };

  return (
    <div className="space-y-5 max-w-[1400px] mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-extrabold text-[#071F49]">Paramètres de l&apos;Entreprise</h1>
          <p className="text-sm text-slate-500">
            Paramètres régionaux, logo, tickets thermiques/A4, frais MonCash/NatCash et synchronisation cloud.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start">
          <div className="flex flex-wrap bg-white p-1 rounded-xl border border-slate-200">
            {[
              { id: 'company', label: 'Entreprise & Caisse', title: 'Configurer le profil commercial, logo, devise et tickets' },
              { id: 'appearance', label: 'Apparence & Thème', title: 'Palettes de couleurs, boutons personnalisés et style de l’interface' },
              { id: 'labels', label: 'Étiquettes & Flyers', title: 'Modèles de flyers/étiquettes produits, import personnalisé et code-barres automatique' },
              ...(!desktopMode
                ? [
                    { id: 'billing', label: 'Abonnement et facturation', title: 'Suivre votre essai gratuit, expiration et formules disponibles' },
                  ]
                : []),
              { id: 'mobile_money', label: 'MonCash / NatCash', title: 'Définir les frais dynamiques MonCash et NatCash' },
              { id: 'interface', label: 'Interface & raccourcis', title: 'Activer/désactiver les modules et configurer les raccourcis clavier' },
              ...(desktopMode
                ? [
                    { id: 'google', label: 'Google Drive / Sheets', title: 'Configurer la sauvegarde et le miroir Google Sheets' },
                  ]
                : []),
              ...(!desktopMode
                ? [
                    { id: 'supabase', label: 'Connexion Supabase', title: 'Configurer le projet PostgreSQL cloud et la session Supabase' },
                    { id: 'sync', label: 'Journal Synchro', title: 'Consulter la file et l’historique de synchronisation' },
                  ]
                : []),
            ].map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id as SettingsTab)}
                title={t.title}
                className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                  tab === t.id ? 'bg-[#0875F9] text-white' : 'text-slate-600 hover:text-[#071F49]'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
          {!desktopMode && isPlatformOwner && hasPermission('saas.admin') && (
            <button
              type="button"
              onClick={() => navigateTo('/super-admin')}
              title="Ouvrir l'espace central Super Admin (/super-admin)"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#071F49] hover:bg-[#0B2A63] text-white text-xs font-bold"
            >
              <ShieldCheck className="w-4 h-4 text-[#FBBF24]" />
              Console Super Admin
            </button>
          )}
        </div>
      </div>

      {tab === 'interface' && (
        <div className="space-y-5">
          <div className="rounded-2xl border border-slate-200/80 bg-white p-5">
            <h2 className="text-sm font-extrabold text-[#071F49]">Modules visibles dans la barre latérale</h2>
            <p className="mt-1 text-xs text-slate-500">
              Les modules désactivés restent protégés par leurs permissions et sont simplement masqués.
            </p>
            <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
              {interfaceModules.map((module) => (
                <label key={module.id} className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 px-3 py-2.5 text-xs font-semibold text-[#071F49]">
                  <span>{module.label}</span>
                  <input
                    type="checkbox"
                    checked={moduleVisibility[module.id] !== false}
                    onChange={(e) =>
                      setModuleVisibility((prev) => ({ ...prev, [module.id]: e.target.checked }))
                    }
                    className="h-4 w-4 accent-[#0875F9]"
                  />
                </label>
              ))}
            </div>
          </div>

          <div className="rounded-2xl border border-slate-200/80 bg-white p-5">
            <h2 className="text-sm font-extrabold text-[#071F49]">Raccourcis clavier rapides</h2>
            <p className="mt-1 text-xs text-slate-500">
              Exemples : F4, F6, Ctrl+P, Alt+C. Évitez les raccourcis déjà utilisés pour saisir du texte.
            </p>
            <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
              {interfaceModules.map((module) => (
                <label key={module.id} className="grid grid-cols-[1fr_120px] items-center gap-3 rounded-xl border border-slate-200 px-3 py-2.5">
                  <span className="text-xs font-semibold text-[#071F49]">{module.label}</span>
                  <input
                    value={keyboardShortcuts[module.id] || ''}
                    onChange={(e) =>
                      setKeyboardShortcuts((prev) => ({ ...prev, [module.id]: e.target.value }))
                    }
                    placeholder="Ex. F6"
                    className="rounded-lg border border-slate-300 px-2 py-1.5 text-xs font-bold uppercase"
                  />
                </label>
              ))}
            </div>
            <div className="mt-4 flex justify-end">
              <button type="button" onClick={() => void saveInterfaceSettings()} className="inline-flex items-center gap-2 rounded-xl bg-[#0875F9] px-4 py-2 text-xs font-bold text-white">
                <Save className="h-4 w-4" /> Enregistrer l&apos;interface
              </button>
            </div>
          </div>
        </div>
      )}

      {tab === 'company' && (
        <form onSubmit={handleSaveCompany} noValidate className="bg-white rounded-2xl border border-slate-200/80 p-6 shadow-xs space-y-5">
          <p className="text-[11px] text-slate-500">
            Les champs marqués d&apos;un <RequiredMark /> sont obligatoires.
          </p>
          {/* Logo de l'entreprise */}
          <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 flex flex-col md:flex-row md:items-center gap-4">
            <div className="w-20 h-20 rounded-2xl bg-white border border-slate-200 flex items-center justify-center overflow-hidden shrink-0 shadow-xs">
              {companyForm.logo_url ? (
                <img
                  src={companyForm.logo_url}
                  alt={companyForm.name || 'Logo entreprise'}
                  className="w-full h-full object-contain p-1.5"
                />
              ) : (
                <Building2 className="w-8 h-8 text-slate-300" />
              )}
            </div>
            <div className="flex-1 space-y-2 min-w-0">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-xs font-extrabold text-[#071F49]">Logo de l&apos;entreprise</h3>
                  <p className="text-[11px] text-slate-500">
                    Affiché dans la barre latérale et sur tous les documents (tickets 58/80mm, rapports PDF A4, reçus MonCash/NatCash).
                  </p>
                </div>
                <div className="flex bg-white p-0.5 rounded-lg border border-slate-200 text-[11px] font-bold">
                  <button
                    type="button"
                    onClick={() => setLogoMode('file')}
                    title="Importer un logo depuis votre ordinateur ou téléphone"
                    className={`px-2.5 py-1 rounded-md ${logoMode === 'file' ? 'bg-[#0875F9] text-white' : 'text-slate-600'}`}
                  >
                    Fichier local
                  </button>
                  <button
                    type="button"
                    onClick={() => setLogoMode('url')}
                    title="Saisir l'adresse URL d'un logo hébergé en ligne"
                    className={`px-2.5 py-1 rounded-md ${logoMode === 'url' ? 'bg-[#0875F9] text-white' : 'text-slate-600'}`}
                  >
                    Lien Web (URL)
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {logoMode === 'file' ? (
                  <label className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white border border-slate-300 hover:border-[#0875F9] text-xs font-bold text-[#071F49] cursor-pointer">
                    <ImagePlus className="w-4 h-4 text-[#0875F9]" />
                    Choisir un logo (PNG / JPG)
                    <input
                      type="file"
                      accept="image/*"
                      onChange={handleLogoFileChange}
                      className="hidden"
                    />
                  </label>
                ) : (
                  <input
                    type="url"
                    placeholder="https://mon-site.com/logo.png"
                    value={(companyForm.logo_url || '').startsWith('data:') ? '' : companyForm.logo_url || ''}
                    onChange={(e) => setCompanyForm({ ...companyForm, logo_url: e.target.value })}
                    className="flex-1 min-w-[220px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs"
                  />
                )}
                {companyForm.logo_url && (
                  <button
                    type="button"
                    onClick={() => setCompanyForm({ ...companyForm, logo_url: '' })}
                    title="Supprimer le logo de l'entreprise"
                    className="inline-flex items-center gap-1 px-3 py-2 rounded-xl border border-red-200 bg-white text-xs font-semibold text-[#EF4444] hover:bg-red-50"
                  >
                    <Trash2 className="w-3.5 h-3.5" /> Retirer
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Signature autorisée de l'entreprise (pour badges employés & documents) */}
          <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 flex flex-col md:flex-row md:items-center gap-4">
            <div className="w-28 h-20 rounded-2xl bg-white border border-slate-200 flex items-center justify-center overflow-hidden shrink-0 shadow-xs">
              {companyForm.signature_url ? (
                <img
                  src={companyForm.signature_url}
                  alt="Signature Direction"
                  className="w-full h-full object-contain p-1.5"
                />
              ) : (
                <PenTool className="w-7 h-7 text-slate-300" />
              )}
            </div>
            <div className="flex-1 space-y-2 min-w-0">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-xs font-extrabold text-[#071F49]">
                    Signature autorisée / Cachet officiel
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    Importée automatiquement au verso des badges professionnels employés (fond transparent PNG recommandé).
                  </p>
                </div>
                <div className="flex bg-white p-0.5 rounded-lg border border-slate-200 text-[11px] font-bold">
                  <button
                    type="button"
                    onClick={() => setSignatureMode('file')}
                    className={`px-2.5 py-1 rounded-md ${signatureMode === 'file' ? 'bg-[#0875F9] text-white' : 'text-slate-600'}`}
                  >
                    Fichier local
                  </button>
                  <button
                    type="button"
                    onClick={() => setSignatureMode('url')}
                    className={`px-2.5 py-1 rounded-md ${signatureMode === 'url' ? 'bg-[#0875F9] text-white' : 'text-slate-600'}`}
                  >
                    Lien Web (URL)
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {signatureMode === 'file' ? (
                  <label className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white border border-slate-300 hover:border-[#0875F9] text-xs font-bold text-[#071F49] cursor-pointer">
                    <ImagePlus className="w-4 h-4 text-[#0875F9]" />
                    Importer une signature (PNG / JPG)
                    <input
                      type="file"
                      accept="image/*"
                      onChange={handleSignatureFileChange}
                      className="hidden"
                    />
                  </label>
                ) : (
                  <input
                    type="url"
                    placeholder="https://mon-site.com/signature.png"
                    value={(companyForm.signature_url || '').startsWith('data:') ? '' : companyForm.signature_url || ''}
                    onChange={(e) => setCompanyForm({ ...companyForm, signature_url: e.target.value })}
                    className="flex-1 min-w-[220px] rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs"
                  />
                )}
                {companyForm.signature_url && (
                  <button
                    type="button"
                    onClick={() => setCompanyForm({ ...companyForm, signature_url: '' })}
                    title="Retirer la signature"
                    className="inline-flex items-center gap-1 px-3 py-2 rounded-xl border border-red-200 bg-white text-xs font-semibold text-[#EF4444] hover:bg-red-50"
                  >
                    <Trash2 className="w-3.5 h-3.5" /> Retirer
                  </button>
                )}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Nom commercial <RequiredMark />
              </label>
              <input
                type="text"
                required
                value={companyForm.name}
                onChange={(e) => setCompanyForm({ ...companyForm, name: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Téléphone</label>
              <PhoneInput
                value={companyForm.phone}
                onChange={(phone) => setCompanyForm({ ...companyForm, phone })}
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1 flex items-center gap-1">
                <Mail className="w-3.5 h-3.5 text-[#0875F9]" /> E-mail de l&apos;entreprise
              </label>
              <input
                type="email"
                placeholder="contact@monentreprise.com"
                value={companyForm.email}
                onChange={(e) => setCompanyForm({ ...companyForm, email: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1 flex items-center gap-1">
                <Globe className="w-3.5 h-3.5 text-[#0875F9]" /> Site web
              </label>
              <input
                type="text"
                placeholder="https://www.monentreprise.com"
                value={companyForm.website}
                onChange={(e) => setCompanyForm({ ...companyForm, website: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Adresse</label>
              <input
                type="text"
                placeholder="Ex : 45 Rue Pavée, Centre-Ville"
                value={companyForm.address}
                onChange={(e) => setCompanyForm({ ...companyForm, address: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Ville</label>
              <input
                type="text"
                value={companyForm.city}
                onChange={(e) => setCompanyForm({ ...companyForm, city: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Devise principale <RequiredMark />
              </label>
              <select
                required
                value={companyForm.currency}
                onChange={(e) => setCompanyForm({ ...companyForm, currency: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm bg-white"
              >
                {SUPPORTED_CURRENCIES.map((cur) => (
                  <option key={cur.code} value={cur.code}>
                    {cur.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Taux de TVA par défaut (%)</label>
              <input
                type="number"
                step="0.1"
                min="0"
                max="50"
                value={companyForm.tax_rate}
                onChange={(e) => setCompanyForm({ ...companyForm, tax_rate: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm tabular-nums"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Largeur ticket thermique</label>
              <select
                value={companyForm.receipt_width}
                onChange={(e) => setCompanyForm({ ...companyForm, receipt_width: e.target.value as '58mm' | '80mm' })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              >
                <option value="80mm">80 mm (Standard)</option>
                <option value="58mm">58 mm (Compact)</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Format de date</label>
              <select
                value={companyForm.date_format}
                onChange={(e) => setCompanyForm({ ...companyForm, date_format: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              >
                <option value="DD/MM/YYYY">JJ/MM/AAAA</option>
                <option value="YYYY-MM-DD">AAAA-MM-JJ</option>
                <option value="MM/DD/YYYY">MM/JJ/AAAA</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">En-tête du ticket</label>
              <input
                type="text"
                value={companyForm.receipt_header}
                onChange={(e) => setCompanyForm({ ...companyForm, receipt_header: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Pied de page du ticket</label>
              <input
                type="text"
                value={companyForm.receipt_footer}
                onChange={(e) => setCompanyForm({ ...companyForm, receipt_footer: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Seuil d&apos;autorisation PIN pour remboursement ({CURRENCY_SYMBOLS[companyForm.currency] || companyForm.currency})
              </label>
              <input
                type="number"
                min="0"
                step="100"
                value={companyForm.refund_auth_threshold}
                onChange={(e) => setCompanyForm({ ...companyForm, refund_auth_threshold: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm tabular-nums"
              />
              <p className="text-[10.5px] text-slate-500 mt-1">
                Tout remboursement supérieur ou égal à ce montant exige un code PIN administrateur (0 = toujours exigé).
              </p>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Seuil PIN Admin pour écart d&apos;inventaire ({CURRENCY_SYMBOLS[companyForm.currency] || companyForm.currency})
              </label>
              <input
                type="number"
                min="0"
                step="100"
                value={companyForm.inventory_variance_auth_threshold}
                onChange={(e) =>
                  setCompanyForm({ ...companyForm, inventory_variance_auth_threshold: e.target.value })
                }
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm tabular-nums"
              />
              <p className="text-[10.5px] text-slate-500 mt-1">
                Tout inventaire physique dont la valeur absolue d&apos;écart atteint ce seuil exige un code PIN administrateur.
              </p>
            </div>
          </div>

          <div className="rounded-2xl border border-blue-200/80 bg-blue-50/40 p-4 space-y-3">
            <div>
              <h3 className="text-xs font-extrabold text-[#071F49]">Personnalisation des documents imprimés</h3>
              <p className="text-[11px] text-slate-600 mt-1">
                Ces options s’appliquent aux tickets et aux fiches imprimées dans l’application.
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Police des documents</label>
                <select
                  value={companyForm.document_font_family}
                  onChange={(e) =>
                    setCompanyForm({
                      ...companyForm,
                      document_font_family: e.target.value as (typeof DOCUMENT_FONT_FAMILIES)[number],
                    })
                  }
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm bg-white"
                >
                  {DOCUMENT_FONT_FAMILIES.map((font) => (
                    <option key={font} value={font} style={{ fontFamily: font }}>
                      {font}
                    </option>
                  ))}
                </select>
                <p className="mt-1 text-[11px] text-slate-500" style={{ fontFamily: companyForm.document_font_family }}>
                  Exemple d’impression — {companyForm.document_font_family}
                </p>
              </div>
              <label className="flex items-start gap-2.5 rounded-xl border border-slate-200 bg-white p-3 text-xs cursor-pointer">
                <input
                  type="checkbox"
                  checked={companyForm.document_watermark_enabled}
                  onChange={(e) => setCompanyForm({ ...companyForm, document_watermark_enabled: e.target.checked })}
                  className="mt-0.5 h-4 w-4 accent-[#0875F9]"
                />
                <span>
                  <span className="block font-bold text-[#071F49]">Logo en filigrane</span>
                  <span className="mt-0.5 block text-[11px] text-slate-500">
                    Afficher le logo de l’entreprise en arrière-plan des fiches imprimées.
                  </span>
                </span>
              </label>
              <label className="flex items-start gap-2.5 rounded-xl border border-slate-200 bg-white p-3 text-xs cursor-pointer">
                <input
                  type="checkbox"
                  checked={companyForm.document_show_qr}
                  onChange={(e) => setCompanyForm({ ...companyForm, document_show_qr: e.target.checked })}
                  className="mt-0.5 h-4 w-4 accent-[#0875F9]"
                />
                <span>
                  <span className="block font-bold text-[#071F49]">Afficher les codes QR</span>
                  <span className="mt-0.5 block text-[11px] text-slate-500">
                    Optionnel : inclure les codes QR de vérification sur les documents imprimés.
                  </span>
                </span>
              </label>
            </div>
          </div>

          <label className="flex items-center gap-2 text-xs font-semibold text-[#071F49]">
            <input
              type="checkbox"
              checked={companyForm.allow_partial_payments}
              onChange={(e) => setCompanyForm({ ...companyForm, allow_partial_payments: e.target.checked })}
            />
            Autoriser les paiements partiels / crédits clients en caisse
          </label>

          {/* Programme de Fidélité Clients */}
          <div className="rounded-2xl border border-indigo-200/80 bg-indigo-50/40 p-4 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-extrabold text-[#071F49]">
                  Programme de Fidélité Clients (Points &amp; Paliers)
                </h3>
                <p className="text-[11px] text-slate-600">
                  Attribue automatiquement des points sur chaque achat client et permet de les convertir en remise ou en Avoir.
                </p>
              </div>
              <label className="inline-flex items-center gap-2 text-xs font-bold text-[#071F49] cursor-pointer">
                <input
                  type="checkbox"
                  checked={companyForm.loyalty_enabled}
                  onChange={(e) => setCompanyForm({ ...companyForm, loyalty_enabled: e.target.checked })}
                  className="w-4 h-4 accent-[#0875F9]"
                />
                Programme actif
              </label>
            </div>
            {companyForm.loyalty_enabled && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                    Montant d&apos;achat pour gagner 1 point ({CURRENCY_SYMBOLS[companyForm.currency] || companyForm.currency})
                  </label>
                  <input
                    type="number"
                    min="1"
                    step="1"
                    value={companyForm.loyalty_earn_amount}
                    onChange={(e) => setCompanyForm({ ...companyForm, loyalty_earn_amount: e.target.value })}
                    className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold tabular-nums"
                  />
                  <p className="text-[10.5px] text-slate-500 mt-1">
                    Ex : 100 = le client gagne 1 point par tranche de 100 {companyForm.currency}.
                  </p>
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                    Valeur monétaire de 1 point ({CURRENCY_SYMBOLS[companyForm.currency] || companyForm.currency})
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="0.1"
                    value={companyForm.loyalty_point_value}
                    onChange={(e) => setCompanyForm({ ...companyForm, loyalty_point_value: e.target.value })}
                    className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold tabular-nums"
                  />
                  <p className="text-[10.5px] text-slate-500 mt-1">
                    Ex : 1 = 100 points valent {formatCurrency(100, companyForm.currency)} de remise ou d&apos;avoir.
                  </p>
                </div>
              </div>
            )}
          </div>

          {/* Verrouillage terminal & Multi-Devises */}
          <div className="rounded-2xl border border-blue-200/80 bg-blue-50/40 p-4 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-blue-100">
              <div className="flex items-start gap-2.5">
                <Lock className="w-4 h-4 text-[#0875F9] shrink-0 mt-0.5" />
                <div>
                  <h3 className="text-xs font-extrabold text-[#071F49]">
                    Verrouillage Terminal &amp; Changement Rapide Caissier par PIN
                  </h3>
                  <p className="text-[11px] text-slate-600">
                    Permet de verrouiller l&apos;écran en 1 clic et de changer de caissier par PIN sans perdre le panier.
                  </p>
                </div>
              </div>
              <label className="inline-flex items-center gap-2 text-xs font-bold text-[#071F49] cursor-pointer shrink-0">
                <input
                  type="checkbox"
                  checked={companyForm.pos_pin_lock_enabled}
                  onChange={(e) =>
                    setCompanyForm({ ...companyForm, pos_pin_lock_enabled: e.target.checked })
                  }
                  className="w-4 h-4 accent-[#0875F9]"
                />
                Activer le bouton Verrouiller
              </label>
            </div>

            <div className="space-y-2.5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div className="flex items-start gap-2">
                  <ArrowLeftRight className="w-4 h-4 text-[#0875F9] shrink-0 mt-0.5" />
                  <div>
                    <h3 className="text-xs font-extrabold text-[#071F49]">
                      Multi-Devises en Caisse (Taux de change secondaires)
                    </h3>
                    <p className="text-[11px] text-slate-600">
                      Configurez les devises acceptées en espèces à la caisse par rapport à votre devise principale ({companyForm.currency}).
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const used = new Set([companyForm.currency, ...exchangeRates.map((r) => r.currency)]);
                    const nextCur =
                      SUPPORTED_CURRENCIES.find((c) => !used.has(c.code))?.code || 'USD';
                    setExchangeRates((prev) => [...prev, { currency: nextCur, rate: '132' }]);
                  }}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-white border border-blue-200 text-xs font-bold text-[#0875F9] hover:bg-blue-50 shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" /> Ajouter une devise
                </button>
              </div>

              {exchangeRates.length === 0 ? (
                <p className="text-[11px] text-slate-500 italic">
                  Aucune devise secondaire configurée. Exemple : 1 USD = 132 {companyForm.currency}.
                </p>
              ) : (
                <div className="space-y-2">
                  {exchangeRates.map((row, idx) => (
                    <div
                      key={`${row.currency}-${idx}`}
                      className="flex flex-wrap items-center gap-2 bg-white border border-slate-200 rounded-xl p-2.5"
                    >
                      <span className="text-xs font-bold text-slate-500">1</span>
                      <select
                        value={row.currency}
                        onChange={(e) =>
                          setExchangeRates((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, currency: e.target.value } : item
                            )
                          )
                        }
                        className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-bold text-[#071F49]"
                      >
                        {SUPPORTED_CURRENCIES.filter((c) => c.code !== companyForm.currency).map(
                          (cur) => (
                            <option key={cur.code} value={cur.code}>
                              {cur.code} ({cur.symbol})
                            </option>
                          )
                        )}
                      </select>
                      <span className="text-xs font-bold text-slate-500">=</span>
                      <input
                        type="number"
                        step="0.01"
                        min="0.0001"
                        value={row.rate}
                        onChange={(e) =>
                          setExchangeRates((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, rate: e.target.value } : item
                            )
                          )
                        }
                        className="w-28 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-extrabold tabular-nums text-[#071F49]"
                      />
                      <span className="text-xs font-bold text-[#0875F9]">{companyForm.currency}</span>
                      <button
                        type="button"
                        onClick={() =>
                          setExchangeRates((prev) => prev.filter((_, i) => i !== idx))
                        }
                        className="ml-auto p-1.5 rounded-lg text-slate-400 hover:text-[#EF4444] hover:bg-red-50"
                        title="Supprimer cette devise"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {companyError && (
            <p className="text-xs font-semibold text-[#EF4444] bg-red-50 border border-red-200 rounded-xl px-3 py-2">
              {companyError}
            </p>
          )}

          <div className="flex justify-end pt-2 border-t border-slate-100">
            <button
              type="submit"
              title="Enregistrer le logo, la devise et les paramètres d'impression"
              className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#0875F9] text-white text-xs font-bold"
            >
              <Save className="w-4 h-4" /> Enregistrer les paramètres
            </button>
          </div>
        </form>
      )}

      {tab === 'company' && desktopMode && (
        <div className="bg-white rounded-2xl border border-slate-200/80 p-6 shadow-xs space-y-4">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-emerald-50 text-[#10B981] flex items-center justify-center shrink-0">
                <HardDrive className="w-5 h-5" />
              </div>
              <div className="space-y-1">
                <h2 className="text-sm font-extrabold text-[#071F49]">
                  Base de données locale sur disque dur (Édition Bureau)
                </h2>
                <p className="text-xs text-slate-500">
                  Toutes vos opérations (produits, ventes, clients, fournisseurs, caisse et employés) sont enregistrées localement sur cet ordinateur.
                </p>
                {desktopInfo?.dbFilePath && (
                  <p className="text-[11px] font-mono text-slate-600 break-all bg-slate-50 px-2.5 py-1.5 rounded-lg border border-slate-200">
                    {desktopInfo.dbFilePath}
                  </p>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={async () => {
                  const bridge = getDesktopBridge();
                  if (!bridge) return;
                  await bridge.openDataFolder();
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs font-bold text-[#071F49]"
              >
                <FolderOpen className="w-4 h-4 text-[#0875F9]" />
                Ouvrir le dossier sur le disque
              </button>
              <button
                type="button"
                disabled={backupBusy}
                onClick={async () => {
                  const bridge = getDesktopBridge();
                  if (!bridge) return;
                  setBackupBusy(true);
                  try {
                    await flushDesktopDiskNow();
                    const res = await bridge.createBackup(true);
                    if (res.ok && res.filePath) {
                      showToast(
                        'Sauvegarde enregistrée',
                        `Copie de sécurité créée : ${res.filePath}`,
                        'success'
                      );
                    } else if (!res.canceled && res.error) {
                      showToast('Erreur sauvegarde', res.error, 'error');
                    }
                  } finally {
                    setBackupBusy(false);
                  }
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#071F49] hover:bg-[#0B2A63] text-white text-xs font-bold disabled:opacity-60"
              >
                <Download className="w-4 h-4" />
                {backupBusy ? 'Sauvegarde...' : 'Créer une sauvegarde sur le disque'}
              </button>
            </div>
          </div>
        </div>
      )}

      {tab === 'google' && desktopMode && (
        <div className="space-y-5">
          <section className="bg-white rounded-2xl border border-slate-200/80 p-6 shadow-xs space-y-5">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-blue-50 text-[#0875F9] flex items-center justify-center shrink-0">
                <Cloud className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-sm font-extrabold text-[#071F49]">Sauvegarde Google et consultation dans Sheets</h2>
                <p className="mt-1 text-xs text-slate-500">
                  La caisse reste enregistrée sur cet ordinateur. Après connexion, POS_TECH met à jour un classeur privé Google Sheets et conserve une sauvegarde quotidienne dans Google Drive (30 jours).
                </p>
              </div>
            </div>

            <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs leading-relaxed text-amber-900">
              POS_TECH ne crée pas de compte Google. Les données commerciales et personnelles, y compris ventes, clients, employés et paie, seront copiées dans votre compte Google. Le classeur reste privé selon les permissions de votre compte, sauf si vous le partagez. Les champs de mot de passe, PIN et jetons sont exclus.
            </div>

            <div className="space-y-2">
              <div className="grid gap-3 md:grid-cols-[1fr_1fr_auto] md:items-end">
                <div className="space-y-2">
                  <label htmlFor="google-oauth-client-id" className="block text-xs font-bold text-[#071F49]">
                    ID client OAuth
                  </label>
                <input
                  id="google-oauth-client-id"
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  disabled={googleBusy || Boolean(googleStatus?.connected)}
                  value={googleClientId}
                  onChange={(event) => setGoogleClientId(event.target.value)}
                  placeholder="xxxxx.apps.googleusercontent.com"
                  className="min-w-0 flex-1 rounded-xl border border-slate-300 px-3 py-2.5 text-xs font-mono text-slate-700 focus:border-[#0875F9] focus:outline-none"
                />
                </div>
                <div className="space-y-2">
                  <label htmlFor="google-oauth-client-secret" className="block text-xs font-bold text-[#071F49]">
                    Secret client OAuth
                  </label>
                  <input
                    id="google-oauth-client-secret"
                    type="password"
                    autoComplete="new-password"
                    spellCheck={false}
                    disabled={googleBusy || Boolean(googleStatus?.connected)}
                    value={googleClientSecret}
                    onChange={(event) => setGoogleClientSecret(event.target.value)}
                    placeholder={googleStatus?.clientSecretConfigured ? 'Déjà enregistré — laisser vide pour le garder' : 'Secret du client Application de bureau'}
                    className="min-w-0 w-full rounded-xl border border-slate-300 px-3 py-2.5 text-xs font-mono text-slate-700 focus:border-[#0875F9] focus:outline-none disabled:bg-slate-100"
                  />
                </div>
                <button
                  type="button"
                  disabled={
                    googleBusy ||
                    Boolean(googleStatus?.connected) ||
                    !googleClientId.trim() ||
                    (!googleClientSecret.trim() && (!googleStatus?.clientSecretConfigured || googleClientId.trim() !== googleStatus.clientId)) ||
                    (googleClientId.trim() === googleStatus?.clientId && !googleClientSecret.trim())
                  }
                  onClick={async () => {
                    const bridge = getDesktopBridge();
                    if (!bridge) return;
                    setGoogleBusy(true);
                    setGoogleError(null);
                    try {
                      const status = await bridge.setGoogleOAuthClientCredentials(
                        googleClientId,
                        googleClientSecret
                      );
                      setGoogleStatus(status);
                      setGoogleClientId(status.clientId);
                      setGoogleClientSecret('');
                      showToast('Identifiants OAuth enregistrés', 'Le secret est chiffré sur cet ordinateur.', 'success');
                    } catch (error) {
                      setGoogleError(error instanceof Error ? error.message : 'Impossible d’enregistrer les identifiants OAuth.');
                    } finally {
                      setGoogleBusy(false);
                    }
                  }}
                  className="inline-flex items-center justify-center gap-2 rounded-xl border border-slate-300 px-4 py-2.5 text-xs font-bold text-[#071F49] hover:bg-slate-50 disabled:opacity-50"
                >
                  <Save className="w-4 h-4" /> Enregistrer
                </button>
              </div>
              <p className="text-[11px] text-slate-500">
                Dans Google Cloud Console → Clients, ouvrez le client « Application de bureau » pour copier son secret client. Le secret enregistré est chiffré localement; il n’est jamais renvoyé à l’interface. Si déjà configuré, laissez ce champ vide pour le conserver.
              </p>
              <p className="text-[11px] text-slate-500">
                Activez Google Sheets API et Google Drive API, configurez l’écran de consentement OAuth et créez un identifiant OAuth de type « Application de bureau ». En mode test, ajoutez le compte Google comme utilisateur test.
              </p>
            </div>

            <label className="flex items-start gap-2.5 rounded-xl border border-slate-200 p-3 text-xs leading-relaxed text-slate-700">
              <input
                type="checkbox"
                checked={googleConsent}
                onChange={(event) => setGoogleConsent(event.target.checked)}
                className="mt-0.5 accent-[#0875F9]"
              />
              <span>
                Je comprends que POS_TECH synchronisera les données commerciales et personnelles de l’entreprise (notamment ventes, clients, employés et paie) vers mon Google Drive et Sheets. Je confirme que ce compte est autorisé à recevoir ces données.
              </span>
            </label>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={
                  googleBusy ||
                  !googleConsent ||
                  !googleClientId.trim() ||
                  Boolean(googleStatus?.connected) ||
                  ((!googleStatus?.clientSecretConfigured || googleClientId.trim() !== googleStatus.clientId) && !googleClientSecret.trim())
                }
                onClick={async () => {
                  const bridge = getDesktopBridge();
                  if (!bridge) return;
                  setGoogleBusy(true);
                  setGoogleError(null);
                  try {
                    if (
                      googleClientSecret.trim() ||
                      googleClientId.trim() !== googleStatus?.clientId ||
                      !googleStatus?.clientSecretConfigured
                    ) {
                      const saved = await bridge.setGoogleOAuthClientCredentials(
                        googleClientId,
                        googleClientSecret
                      );
                      setGoogleStatus(saved);
                      setGoogleClientSecret('');
                    }
                    const status = await bridge.connectGoogleAccount();
                    setGoogleStatus(status);
                    const synced = await bridge.syncGoogleNow();
                    setGoogleStatus(synced.status);
                    showToast('Google connecté', `Synchronisation activée pour ${status.email}.`, 'success');
                  } catch (error) {
                    setGoogleError(error instanceof Error ? error.message : 'La connexion ou la première synchronisation Google a échoué.');
                    await refreshGoogleStatus();
                  } finally {
                    setGoogleBusy(false);
                  }
                }}
                className="inline-flex items-center gap-2 rounded-xl bg-[#0875F9] px-4 py-2.5 text-xs font-bold text-white hover:bg-[#0662D4] disabled:opacity-50"
              >
                <Cloud className="w-4 h-4" /> {googleBusy ? 'Connexion / synchronisation…' : 'Connecter un compte Google'}
              </button>
              {googleStatus?.connected && (
                <>
                  <label className="inline-flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2.5 text-xs font-semibold text-slate-700">
                    <input
                      type="checkbox"
                      checked={googleStatus.autoSyncEnabled}
                      disabled={googleBusy}
                      onChange={async (event) => {
                        const bridge = getDesktopBridge();
                        if (!bridge) return;
                        setGoogleBusy(true);
                        setGoogleError(null);
                        try {
                          setGoogleStatus(await bridge.setGoogleAutoSyncEnabled(event.target.checked));
                        } catch (error) {
                          setGoogleError(error instanceof Error ? error.message : 'Impossible de modifier la synchronisation automatique.');
                        } finally {
                          setGoogleBusy(false);
                        }
                      }}
                      className="accent-[#0875F9]"
                    />
                    Synchronisation automatique
                  </label>
                  <button
                    type="button"
                    disabled={googleBusy}
                    onClick={async () => {
                      const bridge = getDesktopBridge();
                      if (!bridge) return;
                      setGoogleBusy(true);
                      setGoogleError(null);
                      try {
                        const result = await bridge.syncGoogleNow();
                        setGoogleStatus(result.status);
                        showToast('Synchronisation terminée', 'Les données locales ont été mises à jour dans Google Sheets et Drive.', 'success');
                      } catch (error) {
                        setGoogleError(error instanceof Error ? error.message : 'La synchronisation Google a échoué.');
                        await refreshGoogleStatus();
                      } finally {
                        setGoogleBusy(false);
                      }
                    }}
                    className="inline-flex items-center gap-2 rounded-xl border border-slate-300 px-4 py-2.5 text-xs font-bold text-[#071F49] hover:bg-slate-50 disabled:opacity-50"
                  >
                    <RefreshCw className={`w-4 h-4 ${googleBusy ? 'animate-spin' : ''}`} /> Synchroniser maintenant
                  </button>
                  <button
                    type="button"
                    disabled={!googleStatus.spreadsheetUrl || googleBusy}
                    onClick={async () => {
                      const bridge = getDesktopBridge();
                      if (bridge) await bridge.openGoogleSpreadsheet();
                    }}
                    className="inline-flex items-center gap-2 rounded-xl border border-slate-300 px-4 py-2.5 text-xs font-bold text-[#071F49] hover:bg-slate-50 disabled:opacity-50"
                  >
                    <ExternalLink className="w-4 h-4" /> Ouvrir Sheets
                  </button>
                  <button
                    type="button"
                    disabled={googleBusy}
                    onClick={() => setConfirmGoogleDisconnect(true)}
                    className="rounded-xl border border-red-200 px-4 py-2.5 text-xs font-bold text-red-700 hover:bg-red-50 disabled:opacity-50"
                  >
                    Déconnecter
                  </button>
                </>
              )}
            </div>

            <div className="border-t border-slate-100 pt-4 text-xs text-slate-600 space-y-1">
              <p><span className="font-bold text-[#071F49]">État :</span> {googleStatus?.connected ? `Connecté à ${googleStatus.email}` : 'Non connecté'}</p>
              <p><span className="font-bold text-[#071F49]">Dernière synchronisation :</span> {googleStatus?.lastSyncAt ? formatDateTime(googleStatus.lastSyncAt) : 'Aucune'}</p>
              {googleStatus?.spreadsheetUrl && (
                <p className="break-all"><span className="font-bold text-[#071F49]">Classeur :</span> {googleStatus.spreadsheetUrl}</p>
              )}
              {googleStatus?.lastError && <p className="text-red-700"><span className="font-bold">Erreur précédente :</span> {googleStatus.lastError}</p>}
              {googleError && <p role="alert" className="text-red-700"><span className="font-bold">Erreur :</span> {googleError}</p>}
              {googleStatus?.syncing && <p className="text-blue-700">Synchronisation en cours…</p>}
            </div>
          </section>
        </div>
      )}

      {tab === 'mobile_money' && (
        <form onSubmit={handleSaveMobileMoneyFees} noValidate className="space-y-5">
          <div className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-xs space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-100">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-blue-50 text-[#0875F9] flex items-center justify-center shrink-0">
                  <Smartphone className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-sm font-extrabold text-[#071F49]">
                    Configuration dynamique des frais MonCash &amp; NatCash
                  </h2>
                  <p className="text-xs text-slate-500">
                    Définissez vos frais par opérateur et type d&apos;opération (Fixe, Pourcentage ou Paliers par tranche de montant).
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <div className="flex bg-slate-100 p-1 rounded-xl">
                  {(['moncash', 'natcash'] as MobileMoneyProvider[]).map((prov) => (
                    <button
                      key={prov}
                      type="button"
                      onClick={() => setFeeProviderTab(prov)}
                      title={`Configurer les tarifs de l'opérateur ${MOBILE_MONEY_PROVIDER_LABELS[prov]}`}
                      className={`px-3.5 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                        feeProviderTab === prov
                          ? prov === 'moncash'
                            ? 'bg-[#EF4444] text-white shadow-xs'
                            : 'bg-[#0875F9] text-white shadow-xs'
                          : 'text-slate-600 hover:text-[#071F49]'
                      }`}
                    >
                      {MOBILE_MONEY_PROVIDER_LABELS[prov]}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => setConfirmResetFees(true)}
                  title="Restaurer la grille tarifaire MonCash / NatCash par défaut"
                  className="inline-flex items-center gap-1 px-3 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-50"
                >
                  <RotateCcw className="w-3.5 h-3.5" /> Défaut
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="rounded-2xl border border-red-100 bg-red-50/40 p-4">
                <label className="block text-xs font-bold text-[#071F49] mb-1.5">
                  Solde initial MonCash ({CURRENCY_SYMBOLS[companyForm.currency] || companyForm.currency})
                </label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={companyForm.moncash_opening_balance}
                  onChange={(e) => setCompanyForm((prev) => ({ ...prev, moncash_opening_balance: e.target.value }))}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm font-bold tabular-nums"
                />
                <p className="mt-1.5 text-[11px] text-slate-500">
                  Montant réellement disponible au démarrage du suivi comptable.
                </p>
              </div>
              <div className="rounded-2xl border border-blue-100 bg-blue-50/40 p-4">
                <label className="block text-xs font-bold text-[#071F49] mb-1.5">
                  Solde initial NatCash ({CURRENCY_SYMBOLS[companyForm.currency] || companyForm.currency})
                </label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={companyForm.natcash_opening_balance}
                  onChange={(e) => setCompanyForm((prev) => ({ ...prev, natcash_opening_balance: e.target.value }))}
                  className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm font-bold tabular-nums"
                />
                <p className="mt-1.5 text-[11px] text-slate-500">
                  Montant réellement disponible au démarrage du suivi comptable.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              {(['deposit', 'withdrawal', 'transfer'] as MobileMoneyTxType[]).map((txType) => {
                const rule = feeConfig[feeProviderTab][txType];
                const curSymbol = CURRENCY_SYMBOLS[companyForm.currency] || companyForm.currency;
                return (
                  <div
                    key={`${feeProviderTab}-${txType}`}
                    className="rounded-2xl border border-slate-200 bg-slate-50/50 p-4 space-y-3 flex flex-col"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-sm font-extrabold text-[#071F49]">
                        {MOBILE_MONEY_TX_LABELS[txType]}
                      </h3>
                      <span
                        className={`text-[11px] font-bold px-2 py-0.5 rounded-md ${
                          feeProviderTab === 'moncash'
                            ? 'bg-red-50 text-[#EF4444]'
                            : 'bg-blue-50 text-[#0875F9]'
                        }`}
                      >
                        {MOBILE_MONEY_PROVIDER_LABELS[feeProviderTab]}
                      </span>
                    </div>

                    <div>
                      <label className="block text-[11px] font-semibold text-slate-500 mb-1">
                        Mode de calcul des frais
                      </label>
                      <select
                        value={rule.mode}
                        onChange={(e) =>
                          updateFeeRule(feeProviderTab, txType, (prev) => ({
                            ...prev,
                            mode: e.target.value as MobileMoneyFeeRuleMode,
                          }))
                        }
                        className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-[#071F49]"
                      >
                        <option value="fixed">Montant fixe</option>
                        <option value="percent">Pourcentage (%)</option>
                        <option value="tiers">Par tranches (paliers)</option>
                      </select>
                    </div>

                    {rule.mode === 'fixed' && (
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-500 mb-1">
                          Frais fixe ({curSymbol})
                        </label>
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={rule.fixedFee}
                          onChange={(e) =>
                            updateFeeRule(feeProviderTab, txType, (prev) => ({
                              ...prev,
                              fixedFee: parseFloat(e.target.value) || 0,
                            }))
                          }
                          className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-bold tabular-nums"
                        />
                      </div>
                    )}

                    {rule.mode === 'percent' && (
                      <div className="grid grid-cols-2 gap-2.5">
                        <div>
                          <label className="block text-[11px] font-semibold text-slate-500 mb-1">
                            Taux (%)
                          </label>
                          <input
                            type="number"
                            min="0"
                            max="100"
                            step="0.05"
                            value={rule.percentRate}
                            onChange={(e) =>
                              updateFeeRule(feeProviderTab, txType, (prev) => ({
                                ...prev,
                                percentRate: parseFloat(e.target.value) || 0,
                              }))
                            }
                            className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-bold tabular-nums"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold text-slate-500 mb-1">
                            Frais min ({curSymbol})
                          </label>
                          <input
                            type="number"
                            min="0"
                            step="0.01"
                            value={rule.minFee ?? 0}
                            onChange={(e) =>
                              updateFeeRule(feeProviderTab, txType, (prev) => ({
                                ...prev,
                                minFee: parseFloat(e.target.value) || 0,
                              }))
                            }
                            className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-bold tabular-nums"
                          />
                        </div>
                      </div>
                    )}

                    {rule.mode === 'tiers' && (
                      <div className="space-y-2 flex-1">
                        <div className="grid grid-cols-[1fr_1fr_1fr_28px] gap-1.5 text-[10px] font-bold text-slate-500 px-1">
                          <span>Min</span>
                          <span>Max</span>
                          <span>Frais ({curSymbol})</span>
                          <span />
                        </div>
                        <div className="space-y-1.5 max-h-56 overflow-y-auto pr-0.5">
                          {rule.tiers.map((tier, idx) => (
                            <div
                              key={tier.id || idx}
                              className="grid grid-cols-[1fr_1fr_1fr_28px] gap-1.5 items-center"
                            >
                              <input
                                type="number"
                                min="0"
                                step="1"
                                value={tier.minAmount}
                                onChange={(e) =>
                                  updateFeeRule(feeProviderTab, txType, (prev) => ({
                                    ...prev,
                                    tiers: prev.tiers.map((t, i) =>
                                      i === idx ? { ...t, minAmount: parseFloat(e.target.value) || 0 } : t
                                    ),
                                  }))
                                }
                                className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs tabular-nums"
                              />
                              <input
                                type="number"
                                min="0"
                                step="1"
                                value={tier.maxAmount}
                                onChange={(e) =>
                                  updateFeeRule(feeProviderTab, txType, (prev) => ({
                                    ...prev,
                                    tiers: prev.tiers.map((t, i) =>
                                      i === idx ? { ...t, maxAmount: parseFloat(e.target.value) || 0 } : t
                                    ),
                                  }))
                                }
                                className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs tabular-nums"
                              />
                              <input
                                type="number"
                                min="0"
                                step="0.01"
                                value={tier.fee}
                                onChange={(e) =>
                                  updateFeeRule(feeProviderTab, txType, (prev) => ({
                                    ...prev,
                                    tiers: prev.tiers.map((t, i) =>
                                      i === idx ? { ...t, fee: parseFloat(e.target.value) || 0 } : t
                                    ),
                                  }))
                                }
                                className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs font-bold tabular-nums text-[#0875F9]"
                              />
                              <button
                                type="button"
                                disabled={rule.tiers.length <= 1}
                                onClick={() =>
                                  updateFeeRule(feeProviderTab, txType, (prev) => ({
                                    ...prev,
                                    tiers: prev.tiers.filter((_, i) => i !== idx),
                                  }))
                                }
                                className="p-1 rounded-lg text-slate-400 hover:text-[#EF4444] hover:bg-red-50 disabled:opacity-30"
                                title="Supprimer le palier"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          ))}
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            updateFeeRule(feeProviderTab, txType, (prev) => {
                              const lastMax = prev.tiers[prev.tiers.length - 1]?.maxAmount || 0;
                              return {
                                ...prev,
                                tiers: [
                                  ...prev.tiers,
                                  {
                                    id: generateUuid(),
                                    minAmount: lastMax + 1,
                                    maxAmount: lastMax + 5000,
                                    fee: 50,
                                  },
                                ],
                              };
                            })
                          }
                          title={`Ajouter une tranche de frais pour ${MOBILE_MONEY_TX_LABELS[txType]}`}
                          className="w-full flex items-center justify-center gap-1 py-1.5 rounded-xl border border-dashed border-slate-300 bg-white text-[11px] font-bold text-[#0875F9] hover:bg-blue-50"
                        >
                          <Plus className="w-3.5 h-3.5" /> Ajouter un palier
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {/* Live Fee Simulator */}
            <div className="rounded-2xl bg-[#071F49] text-white p-4 flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div>
                <p className="text-xs font-bold text-blue-200 uppercase tracking-wider">
                  Simulateur de calcul en direct ({MOBILE_MONEY_PROVIDER_LABELS[feeProviderTab]})
                </p>
                <p className="text-xs text-blue-100/80 mt-0.5">
                  Testez vos tranches ou taux avant d&apos;enregistrer.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2.5">
                <select
                  value={simType}
                  onChange={(e) => setSimType(e.target.value as MobileMoneyTxType)}
                  className="rounded-xl bg-white/10 border border-white/20 px-3 py-2 text-xs font-bold text-white"
                >
                  <option value="deposit" className="text-[#071F49]">Dépôt</option>
                  <option value="withdrawal" className="text-[#071F49]">Retrait</option>
                  <option value="transfer" className="text-[#071F49]">Transfert</option>
                </select>
                <input
                  type="number"
                  min="0"
                  step="1"
                  value={simAmount}
                  onChange={(e) => setSimAmount(e.target.value)}
                  placeholder="Montant test"
                  className="w-32 rounded-xl bg-white text-[#071F49] px-3 py-2 text-xs font-bold tabular-nums"
                />
                <div className="px-3.5 py-2 rounded-xl bg-[#0875F9] text-xs font-extrabold tabular-nums">
                  Frais :{' '}
                  {formatCurrency(
                    computeMobileMoneyFee(
                      feeConfig,
                      feeProviderTab,
                      simType,
                      parseFloat(simAmount) || 0
                    ),
                    companyForm.currency
                  )}
                </div>
              </div>
            </div>

            <div className="flex justify-end pt-2 border-t border-slate-100">
              <button
                type="submit"
                title="Enregistrer la grille des frais MonCash et NatCash"
                className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#0875F9] hover:bg-[#0662D4] text-white text-xs font-bold"
              >
                <Save className="w-4 h-4" /> Enregistrer les tarifs MonCash / NatCash
              </button>
            </div>
          </div>
        </form>
      )}

      {!desktopMode && tab === 'supabase' && (
        <div className="space-y-5">
          {/* 1. Configuration Projet */}
          <div className="bg-white rounded-2xl border border-slate-200/80 p-6 shadow-xs space-y-5">
            <div className="flex items-start gap-3 p-4 rounded-xl bg-blue-50/70 border border-blue-200 text-xs text-[#071F49]">
              <Database className="w-5 h-5 text-[#0875F9] shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="font-bold">1. Projet Supabase PostgreSQL + Auth + RLS</p>
                <p className="text-slate-600 leading-relaxed">
                  Les migrations SQL complètes (25 tables, index, politiques RLS et RPC d'initialisation) sont dans{' '}
                  <code className="font-mono bg-white px-1.5 py-0.5 rounded">supabase/migrations/</code> (fichiers 001 à 005).
                  {supaReady && !existingCfg && (
                    <span className="block mt-1 font-semibold text-[#10B981]">
                      Variables d'environnement détectées : votre projet Supabase est déjà connecté.
                    </span>
                  )}
                </p>
              </div>
            </div>

            <form onSubmit={handleSaveSupabase} noValidate className="space-y-4 max-w-2xl">
              <p className="text-[11px] text-slate-500">
                Les champs marqués d&apos;un <RequiredMark /> sont obligatoires.
              </p>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  VITE_SUPABASE_URL <RequiredMark />
                </label>
                <input
                  type="url"
                  required
                  placeholder="https://votre-projet.supabase.co"
                  value={supaUrl}
                  onChange={(e) => setSupaUrl(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  VITE_SUPABASE_ANON_KEY (clé publique) <RequiredMark />
                </label>
                <input
                  type="password"
                  required
                  placeholder="eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..."
                  value={supaAnonKey}
                  onChange={(e) => setSupaAnonKey(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm font-mono"
                />
              </div>
              {supaError && (
                <p className="text-xs font-semibold text-[#EF4444] bg-red-50 border border-red-200 rounded-xl px-3 py-2">
                  {supaError}
                </p>
              )}
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="submit"
                  title="Enregistrer les identifiants du projet Supabase"
                  className="px-5 py-2.5 rounded-xl bg-[#0875F9] text-white text-xs font-bold"
                >
                  Enregistrer la connexion
                </button>
                <button
                  type="button"
                  disabled={supaBusy}
                  onClick={async () => {
                    setSupaBusy(true);
                    const res = await testSupabaseConnection();
                    setSupaDiagnostic(res);
                    setSupaBusy(false);
                  }}
                  title="Vérifier l'accessibilité du serveur Supabase et du schéma RLS"
                  className="flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-[#071F49] text-xs font-bold"
                >
                  <Activity className="w-4 h-4 text-[#0875F9]" />
                  Tester la connexion
                </button>
                {existingCfg && (
                  <button
                    type="button"
                    onClick={() => setConfirmResetSupabase(true)}
                    title="Effacer les identifiants Supabase enregistrés sur cet appareil"
                    className="px-4 py-2.5 rounded-xl border border-red-200 text-xs font-semibold text-[#EF4444] hover:bg-red-50"
                  >
                    Réinitialiser
                  </button>
                )}
              </div>
            </form>

            {supaDiagnostic && (
              <div
                className={`max-w-2xl rounded-xl p-3.5 text-xs font-semibold border ${
                  supaDiagnostic.ok
                    ? 'bg-emerald-50 border-emerald-200 text-[#10B981]'
                    : 'bg-red-50 border-red-200 text-[#EF4444]'
                }`}
              >
                {supaDiagnostic.message}
              </div>
            )}
          </div>

          {/* 2. Session Supabase Auth */}
          {supaReady && (
            <div className="bg-white rounded-2xl border border-slate-200/80 p-6 shadow-xs space-y-4">
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-xl bg-purple-50 text-[#7042DB] flex items-center justify-center">
                    <KeyRound className="w-4 h-4" />
                  </div>
                  <div>
                    <h2 className="text-sm font-bold text-[#071F49]">2. Session Supabase Auth (RLS)</h2>
                    <p className="text-xs text-slate-500">
                      Requis par les politiques RLS pour lire et écrire les données de votre entreprise sur PostgreSQL.
                    </p>
                  </div>
                </div>
                <span
                  className={`px-3 py-1 rounded-lg text-xs font-bold ${
                    supabaseEmail ? 'bg-emerald-50 text-[#10B981]' : 'bg-amber-50 text-[#D97706]'
                  }`}
                >
                  {supabaseEmail ? `Connecté : ${supabaseEmail}` : 'Non authentifié sur Supabase'}
                </span>
              </div>

              {!supabaseEmail && (
                <form onSubmit={handleSupabaseAuthSubmit} noValidate className="max-w-xl space-y-3 pt-2 border-t border-slate-100">
                  <div className="inline-flex bg-slate-100 p-1 rounded-xl">
                    <button
                      type="button"
                      onClick={() => setAuthMode('login')}
                      title="Basculer vers le formulaire de connexion Supabase Auth"
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 ${
                        authMode === 'login' ? 'bg-white text-[#071F49] shadow-xs' : 'text-slate-500'
                      }`}
                    >
                      <LogIn className="w-3.5 h-3.5" /> Se connecter
                    </button>
                    <button
                      type="button"
                      onClick={() => setAuthMode('register')}
                      title="Basculer vers la création d'un nouveau compte Supabase Auth"
                      className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 ${
                        authMode === 'register' ? 'bg-white text-[#071F49] shadow-xs' : 'text-slate-500'
                      }`}
                    >
                      <UserPlus className="w-3.5 h-3.5" /> Créer un compte Supabase
                    </button>
                  </div>

                  {authMode === 'register' && (
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 mb-1">
                        Nom complet <RequiredMark />
                      </label>
                      <input
                        type="text"
                        required
                        placeholder="Votre nom complet"
                        value={authFullName}
                        onChange={(e) => setAuthFullName(e.target.value)}
                        className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                      />
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 mb-1">
                        Adresse e-mail <RequiredMark />
                      </label>
                      <input
                        type="email"
                        required
                        placeholder="admin@entreprise.com"
                        value={authEmail}
                        onChange={(e) => setAuthEmail(e.target.value)}
                        className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 mb-1">
                        Mot de passe <RequiredMark />
                      </label>
                      <input
                        type="password"
                        required
                        minLength={6}
                        placeholder="••••••••"
                        value={authPassword}
                        onChange={(e) => setAuthPassword(e.target.value)}
                        className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                      />
                    </div>
                  </div>

                  {authMessage && (
                    <div
                      className={`rounded-xl p-3 text-xs font-semibold border ${
                        authMessage.ok
                          ? 'bg-emerald-50 border-emerald-200 text-[#10B981]'
                          : 'bg-red-50 border-red-200 text-[#EF4444]'
                      }`}
                    >
                      {authMessage.text}
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={supaBusy}
                    title={authMode === 'register' ? 'Créer le compte Supabase Auth' : 'Ouvrir votre session cloud Supabase'}
                    className="px-5 py-2.5 rounded-xl bg-[#7042DB] hover:bg-[#5E33C4] text-white text-xs font-bold"
                  >
                    {authMode === 'register' ? 'Créer le compte & se connecter' : 'Ouvrir la session Supabase'}
                  </button>
                </form>
              )}
            </div>
          )}

          {/* 3. Entreprise Cloud & Synchronisation */}
          {supaReady && supabaseEmail && (
            <div className="bg-white rounded-2xl border border-slate-200/80 p-6 shadow-xs space-y-4">
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-xl bg-blue-50 text-[#0875F9] flex items-center justify-center">
                    <Building2 className="w-4 h-4" />
                  </div>
                  <div>
                    <h2 className="text-sm font-bold text-[#071F49]">
                      3. Entreprise active : {activeTenant?.name}
                    </h2>
                    <p className="text-xs text-slate-500">
                      {isTenantLinked
                        ? 'Cette entreprise est liée à votre compte sur PostgreSQL.'
                        : 'Entreprise locale. Créez votre entreprise cloud pour synchroniser.'}
                    </p>
                  </div>
                </div>
                <span
                  className={`px-3 py-1 rounded-lg text-xs font-bold ${
                    isTenantLinked ? 'bg-emerald-50 text-[#10B981]' : 'bg-amber-50 text-[#D97706]'
                  }`}
                >
                  {isTenantLinked ? 'Synchronisée Cloud' : 'Locale uniquement'}
                </span>
              </div>

              {!isTenantLinked && (
                <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3 max-w-2xl">
                  <p className="text-xs font-bold text-[#071F49]">
                    Initialiser votre entreprise réelle sur Supabase (essai gratuit 7 jours · e-mail obligatoire)
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                        Nom de votre entreprise <RequiredMark />
                      </label>
                      <input
                        type="text"
                        required
                        value={cloudCompanyName}
                        onChange={(e) => setCloudCompanyName(e.target.value)}
                        placeholder="Nom de votre entreprise"
                        className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                        Email de l&apos;essai gratuit <RequiredMark />
                      </label>
                      <input
                        type="email"
                        required
                        autoComplete="off"
                        value={cloudCompanyEmail}
                        onChange={(e) => setCloudCompanyEmail(e.target.value)}
                        placeholder="contact@entreprise.com"
                        className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
                      />
                    </div>
                  </div>
                  <label className="flex items-center gap-2 text-xs font-semibold text-[#071F49]">
                    <input
                      type="checkbox"
                      checked={importDemoCatalog}
                      onChange={(e) => setImportDemoCatalog(e.target.checked)}
                    />
                    Importer les données locales existantes
                  </label>
                  <button
                    type="button"
                    disabled={supaBusy}
                    onClick={handleProvisionCloudTenant}
                    title="Provisionner l'espace entreprise sur PostgreSQL Supabase"
                    className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#0875F9] hover:bg-[#0662D4] text-white text-xs font-bold"
                  >
                    <Building2 className="w-4 h-4" />
                    Créer mon entreprise sur Supabase
                  </button>
                </div>
              )}

              {isTenantLinked && (
                <div className="pt-2 flex flex-wrap gap-3">
                  <button
                    type="button"
                    disabled={supaBusy}
                    onClick={async () => {
                      setSupaBusy(true);
                      const res = await pushTenantSnapshotToSupabase(activeTenantId);
                      setSupaBusy(false);
                      if (res.error) {
                        showToast('Erreur Push Supabase', res.error, 'error');
                      } else {
                        showToast('Export réussi', `${res.pushed} enregistrement(s) envoyé(s) vers Supabase.`, 'success');
                      }
                    }}
                    title="Envoyer le catalogue et les données locales vers PostgreSQL Supabase"
                    className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#071F49] text-white text-xs font-bold hover:bg-[#0B2A63]"
                  >
                    <UploadCloud className="w-4 h-4" />
                    Envoyer catalogue & données vers Supabase
                  </button>
                  <button
                    type="button"
                    disabled={supaBusy}
                    onClick={async () => {
                      setSupaBusy(true);
                      const res = await pullTenantFromSupabase(activeTenantId);
                      setSupaBusy(false);
                      if (res.error) {
                        showToast('Erreur Import Supabase', res.error, 'error');
                      } else {
                        showToast('Synchronisation descendante réussie', `${res.pulled} enregistrement(s) importé(s) en local.`, 'success');
                      }
                    }}
                    title="Importer les dernières données de l'entreprise depuis Supabase"
                    className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#10B981] text-white text-xs font-bold hover:bg-[#059669]"
                  >
                    <DownloadCloud className="w-4 h-4" />
                    Importer depuis Supabase (Pull)
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {!desktopMode && tab === 'sync' && (
        <div className="space-y-4">
          {/* Backup Center & Diagnostic Summary */}
          <div className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-xs space-y-4">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-blue-50 text-[#0875F9] flex items-center justify-center shrink-0">
                  <HardDrive className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-sm font-extrabold text-[#071F49]">
                    Centre de Sauvegarde JSON &amp; Diagnostic Offline-First
                  </h2>
                  <p className="text-xs text-slate-500">
                    {syncQueue.filter((q) => q.status === 'pending' || q.status === 'failed').length} opération(s) en attente ·{' '}
                    {syncQueue.filter((q) => q.status === 'failed').length} en erreur · Idempotence garantie par client_op_id
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={backupBusy}
                  onClick={async () => {
                    setBackupBusy(true);
                    try {
                      const res = await exportTenantBackupJson(activeTenantId, {
                        userId: user?.id || '',
                        userName: user?.full_name || 'Administrateur',
                      });
                      showToast(
                        'Sauvegarde JSON téléchargée',
                        `${res.filename} (${res.totalRecords} enregistrements exportés).`,
                        'success'
                      );
                    } finally {
                      setBackupBusy(false);
                    }
                  }}
                  title="Télécharger une sauvegarde JSON complète de toutes les données locales de l'entreprise"
                  className="flex items-center gap-2 px-4 py-2 rounded-xl bg-[#071F49] hover:bg-[#0B2A63] text-white text-xs font-bold disabled:opacity-60"
                >
                  <Download className="w-4 h-4" />
                  {backupBusy ? 'Export...' : 'Exporter Sauvegarde JSON'}
                </button>
                <button
                  type="button"
                  onClick={() => triggerSync(true)}
                  disabled={isSyncing}
                  title="Lancer immédiatement la synchronisation des opérations en attente"
                  className="flex items-center gap-2 px-4 py-2 rounded-xl bg-[#0875F9] hover:bg-[#0662D4] text-white text-xs font-bold disabled:opacity-60"
                >
                  <RefreshCw className={`w-4 h-4 ${isSyncing ? 'animate-spin' : ''}`} />
                  Synchroniser maintenant
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 border-t border-slate-100">
              <div className="rounded-xl bg-slate-50 border border-slate-200 px-3.5 py-2.5">
                <p className="text-[11px] font-semibold text-slate-500">Produits locaux</p>
                <p className="text-lg font-extrabold text-[#071F49] tabular-nums">
                  {localStats?.productsCount ?? 0}
                </p>
              </div>
              <div className="rounded-xl bg-slate-50 border border-slate-200 px-3.5 py-2.5">
                <p className="text-[11px] font-semibold text-slate-500">Ventes locales</p>
                <p className="text-lg font-extrabold text-[#071F49] tabular-nums">
                  {localStats?.salesCount ?? 0}
                </p>
              </div>
              <div className="rounded-xl bg-slate-50 border border-slate-200 px-3.5 py-2.5">
                <p className="text-[11px] font-semibold text-slate-500">Clients locaux</p>
                <p className="text-lg font-extrabold text-[#071F49] tabular-nums">
                  {localStats?.customersCount ?? 0}
                </p>
              </div>
              <div className="rounded-xl bg-slate-50 border border-slate-200 px-3.5 py-2.5">
                <p className="text-[11px] font-semibold text-slate-500">Événements d&apos;audit</p>
                <p className="text-lg font-extrabold text-[#071F49] tabular-nums">
                  {localStats?.auditCount ?? 0}
                </p>
              </div>
            </div>
          </div>

          {/* Failed & Pending Sync Queue Inspector */}
          {syncQueue.some((q) => q.status !== 'synced') && (
            <div className="bg-white rounded-2xl border border-amber-200 overflow-hidden shadow-xs">
              <div className="px-5 py-3.5 bg-amber-50/70 border-b border-amber-200 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-600" />
                  <h3 className="text-xs font-extrabold text-[#071F49]">
                    Opérations en attente ou en erreur ({syncQueue.filter((q) => q.status !== 'synced').length})
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    const count = await retryFailedSyncOperations(activeTenantId);
                    if (count > 0) {
                      showToast('Relance planifiée', `${count} opération(s) en erreur replacée(s) en file d'attente.`, 'info');
                      await triggerSync(false);
                    } else {
                      await triggerSync(false);
                    }
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-bold"
                >
                  <RotateCcw className="w-3.5 h-3.5" /> Réessayer les échecs
                </button>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold">
                    <tr>
                      <th className="py-2.5 px-4">Date</th>
                      <th className="py-2.5 px-4">Table</th>
                      <th className="py-2.5 px-4">Statut</th>
                      <th className="py-2.5 px-4">Détail erreur</th>
                      <th className="py-2.5 px-4 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {syncQueue
                      .filter((q) => q.status !== 'synced')
                      .slice(0, 25)
                      .map((q) => (
                        <tr key={q.id}>
                          <td className="py-2 px-4 text-slate-500 tabular-nums whitespace-nowrap">
                            {formatDateTime(q.created_at)}
                          </td>
                          <td className="py-2 px-4 font-mono font-semibold text-[#071F49]">
                            {q.table_name} ({q.operation})
                          </td>
                          <td className="py-2 px-4">
                            <span
                              className={`px-2 py-0.5 rounded-md font-bold ${
                                q.status === 'failed'
                                  ? 'bg-red-50 text-[#EF4444]'
                                  : 'bg-amber-50 text-amber-700'
                              }`}
                            >
                              {q.status === 'failed' ? `Échec (${q.retry_count})` : 'En attente'}
                            </span>
                          </td>
                          <td className="py-2 px-4 text-slate-500 max-w-xs truncate" title={q.last_error || ''}>
                            {q.last_error || '—'}
                          </td>
                          <td className="py-2 px-4 text-right">
                            <button
                              type="button"
                              onClick={async () => {
                                await removeSyncQueueItem(q.id);
                                showToast('Opération retirée', 'L’entrée a été supprimée de la file locale.', 'info');
                              }}
                              title="Retirer cette opération bloquée de la file locale"
                              className="p-1.5 rounded-lg text-slate-400 hover:text-[#EF4444] hover:bg-red-50"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Sync Logs */}
          <div className="bg-white rounded-2xl border border-slate-200/80 overflow-hidden shadow-xs">
            <div className="px-5 py-3 border-b border-slate-100 flex items-center justify-between gap-2">
              <h3 className="text-xs font-extrabold text-[#071F49]">Historique des synchronisations</h3>
              <button
                type="button"
                onClick={async () => {
                  const res = await purgeSyncedAndOldLogs(activeTenantId);
                  showToast(
                    'Nettoyage effectué',
                    `${res.queueRemoved} élément(s) synchronisé(s) et ${res.logsRemoved} ancien(s) journal(aux) purgés.`,
                    'success'
                  );
                }}
                className="text-[11px] font-bold text-[#0875F9] hover:underline"
              >
                Purger l&apos;historique ancien
              </button>
            </div>
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold">
                <tr>
                  <th className="py-3 px-4">Date</th>
                  <th className="py-3 px-4">Terminal</th>
                  <th className="py-3 px-4 text-right">Envoyés</th>
                  <th className="py-3 px-4 text-right">Durée</th>
                  <th className="py-3 px-4">Statut</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {syncLogs.map((log) => (
                  <tr key={log.id}>
                    <td className="py-2.5 px-4 text-slate-500 tabular-nums">{formatDateTime(log.created_at)}</td>
                    <td className="py-2.5 px-4 font-mono font-semibold text-[#071F49]">{log.device_id}</td>
                    <td className="py-2.5 px-4 text-right tabular-nums font-bold">{log.records_pushed}</td>
                    <td className="py-2.5 px-4 text-right tabular-nums text-slate-500">{log.duration_ms} ms</td>
                    <td className="py-2.5 px-4">
                      <span
                        className={`px-2 py-0.5 rounded-md font-bold ${
                          log.status === 'success' ? 'bg-emerald-50 text-[#10B981]' : 'bg-amber-50 text-amber-700'
                        }`}
                      >
                        {log.status === 'success' ? 'Réussie' : log.status}
                      </span>
                    </td>
                  </tr>
                ))}
                {syncLogs.length === 0 && (
                  <tr>
                    <td colSpan={5} className="py-8 text-center text-slate-400">
                      Aucun journal de synchronisation enregistré.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'appearance' && <AppearanceSettingsPanel />}

      {tab === 'labels' && <LabelTemplatesSettingsPanel />}

      {tab === 'billing' && !desktopMode && (
        <div className="space-y-5">
          <div>
            <h2 className="text-lg font-bold text-[#071B3B] dark:text-white">
              Abonnement et facturation · Essai gratuit
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Suivi temps réel de votre période d’essai, échéance serveur et accès aux abonnements POS_TECH.
            </p>
          </div>
          <TrialCountdownCard variant="billing" />
        </div>
      )}

      <ConfirmModal
        isOpen={confirmGoogleDisconnect}
        onClose={() => setConfirmGoogleDisconnect(false)}
        onConfirm={async () => {
          const bridge = getDesktopBridge();
          if (!bridge) return;
          setGoogleBusy(true);
          try {
            const status = await bridge.disconnectGoogleAccount();
            setGoogleStatus(status);
            setGoogleClientId(status.clientId);
            setConfirmGoogleDisconnect(false);
            showToast(
              'Compte Google déconnecté',
              'Les identifiants locaux sont supprimés. Les fichiers déjà créés dans Google Drive ne sont pas supprimés.',
              'success'
            );
          } catch (error) {
            setGoogleError(error instanceof Error ? error.message : 'Impossible de déconnecter le compte Google.');
          } finally {
            setGoogleBusy(false);
          }
        }}
        busy={googleBusy}
        severity="warning"
        title="Déconnecter Google"
        message="Voulez-vous supprimer l’autorisation Google enregistrée sur cet ordinateur ?"
        detail="Cette action arrête la synchronisation et efface le jeton local. Les feuilles et sauvegardes déjà envoyées restent dans votre Google Drive."
        confirmLabel="Déconnecter"
      />

      <ConfirmModal
        isOpen={confirmResetSupabase}
        onClose={() => setConfirmResetSupabase(false)}
        onConfirm={() => {
          clearSupabaseRuntimeConfig();
          setSupaUrl('');
          setSupaAnonKey('');
          setSupaDiagnostic(null);
          setConfirmResetSupabase(false);
          showToast('Configuration locale effacée', 'Utilisation des variables par défaut ou du mode local.', 'info');
        }}
        severity="warning"
        title="Réinitialiser la connexion Supabase"
        message="Voulez-vous vraiment supprimer les identifiants Supabase enregistrés localement sur cet appareil ?"
        confirmLabel="Réinitialiser"
      />

      <ConfirmModal
        isOpen={confirmResetFees}
        onClose={() => setConfirmResetFees(false)}
        onConfirm={() => {
          setFeeConfig(mergeMobileMoneyFees(DEFAULT_MOBILE_MONEY_FEES));
          setConfirmResetFees(false);
          showToast('Grille réinitialisée', 'Cliquez sur Enregistrer pour appliquer les tarifs par défaut.', 'info');
        }}
        severity="warning"
        title="Réinitialiser les frais MonCash / NatCash"
        message="Voulez-vous restaurer la grille tarifaire par défaut pour MonCash et NatCash ?"
        confirmLabel="Réinitialiser"
      />
    </div>
  );
};
