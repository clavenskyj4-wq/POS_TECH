import React, { useEffect, useState } from 'react';
import {
  Building2,
  CheckCircle2,
  Eye,
  EyeOff,
  HardDrive,
  Lock,
  Mail,
  ShieldCheck,
  User,
} from 'lucide-react';
import { db } from '../offline/dexieDb';
import { ensureDesktopBaseRoles } from '../offline/seedLocalData';
import { useAuth } from '../contexts/AuthContext';
import { useTenant } from '../contexts/TenantContext';
import { BrandLoader } from '../components/common/BrandLoader';
import { RequiredMark, validateFormRequiredFields } from '../utils/formValidation';
import { isValidEmail } from '../utils/validators';
import { hashPasswordSecure } from '../utils/passwordHash';
import { CURRENCY_SYMBOLS, DEFAULT_CURRENCY, SUPPORTED_CURRENCIES } from '../utils/currencies';
import { DEFAULT_MOBILE_MONEY_FEES } from '../utils/mobileMoney';
import { generateUuid } from '../utils/formatters';
import { navigateTo } from '../utils/router';
import { fetchDesktopStorageInfo, flushDesktopDiskNow } from './desktopDiskBridge';
import { resolvePublicAsset, type DesktopStorageInfo } from './desktopMode';
import type {
  CashRegister,
  CashSession,
  Profile,
  Store,
  Tenant,
  TenantSettings,
  TenantUser,
} from '../types/database';

interface DesktopSetupPageProps {
  onSetupComplete: () => void;
}

export const DesktopSetupPage: React.FC<DesktopSetupPageProps> = ({ onSetupComplete }) => {
  const { signInLocal } = useAuth();
  const { switchTenant } = useTenant();

  const [companyName, setCompanyName] = useState('Mon Commerce');
  const [adminName, setAdminName] = useState('Administrateur');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [currency, setCurrency] = useState(DEFAULT_CURRENCY);
  const [city, setCity] = useState('Port-au-Prince');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [storageInfo, setStorageInfo] = useState<DesktopStorageInfo | null>(null);

  useEffect(() => {
    fetchDesktopStorageInfo().then(setStorageInfo);
  }, []);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);

    const reqErr = validateFormRequiredFields(e.currentTarget);
    if (reqErr) {
      setError(reqErr);
      return;
    }

    const cleanCompany = companyName.trim();
    const cleanUsername = username.trim();
    const cleanEmail = email.trim().toLowerCase();
    const cleanPassword = password.trim();

    if (cleanCompany.length < 2) {
      setError("Le nom de l'entreprise doit contenir au moins 2 caractères.");
      return;
    }
    if (cleanUsername) {
      if (cleanUsername.includes('@') || /\s/.test(cleanUsername) || cleanUsername.length < 3) {
        setError("Le nom d'utilisateur doit contenir au moins 3 caractères, sans espace et sans @.");
        return;
      }
    }
    if (!isValidEmail(cleanEmail)) {
      setError('Veuillez saisir une adresse e-mail valide.');
      return;
    }
    if (cleanPassword.length < 6) {
      setError('Le mot de passe administrateur doit contenir au moins 6 caractères.');
      return;
    }
    if (cleanPassword !== confirmPassword.trim()) {
      setError('La confirmation du mot de passe ne correspond pas.');
      return;
    }

    setBusy(true);
    try {
      await ensureDesktopBaseRoles();
      const adminRole = await db.roles.where('code').equals('tenant_admin').first();
      if (!adminRole) {
        throw new Error("Impossible d'initialiser le rôle Administrateur.");
      }

      const passwordHash = await hashPasswordSecure(cleanPassword);
      const now = new Date().toISOString();
      const tenantId = generateUuid();
      const userId = generateUuid();
      const storeId = generateUuid();
      const registerId = generateUuid();
      const sessionId = generateUuid();

      const resolvedAdminName =
        adminName.trim() || cleanEmail.split('@')[0] || 'Administrateur';
      const slugBase = cleanCompany
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/(^-|-$)/g, '');

      const tenant: Tenant = {
        id: tenantId,
        name: cleanCompany,
        slug: slugBase || 'mon-commerce',
        business_type: 'Commerce général',
        email: cleanEmail,
        phone: '',
        address: 'Adresse principale',
        city: city.trim() || 'Port-au-Prince',
        country: 'Haïti',
        status: 'active',
        license_key: `POSTECH-DESKTOP-${new Date().getFullYear()}`,
        owner_user_id: userId,
        owner_name: resolvedAdminName,
        created_at: now,
        updated_at: now,
      };

      const settings: TenantSettings = {
        id: generateUuid(),
        tenant_id: tenantId,
        currency,
        currency_symbol: CURRENCY_SYMBOLS[currency] || currency,
        tax_rate: 10,
        date_format: 'DD/MM/YYYY',
        locale: 'fr-FR',
        receipt_width: '80mm',
        receipt_header: cleanCompany.toUpperCase(),
        receipt_footer: 'Merci de votre visite !',
        document_watermark_enabled: true,
        document_show_qr: false,
        document_font_family: 'Georgia',
        allow_partial_payments: true,
        low_stock_default_threshold: 10,
        refund_auth_threshold: 5000,
        inventory_variance_auth_threshold: 5000,
        loyalty_enabled: true,
        loyalty_earn_amount: 100,
        loyalty_point_value: 1,
        pos_pin_lock_enabled: true,
        mobile_money_fees: DEFAULT_MOBILE_MONEY_FEES,
        updated_at: now,
      };

      const profile: Profile = {
        id: userId,
        full_name: resolvedAdminName,
        username: cleanUsername || undefined,
        email: cleanEmail,
        local_password_hash: passwordHash,
        is_platform_super_admin: false,
        created_at: now,
        updated_at: now,
      };

      const membership: TenantUser = {
        id: generateUuid(),
        tenant_id: tenantId,
        user_id: userId,
        role_id: adminRole.id,
        is_active: true,
        pin_code: '1234',
        created_at: now,
      };

      const defaultStore: Store = {
        id: storeId,
        tenant_id: tenantId,
        name: 'Magasin principal',
        code: 'PRINC',
        store_type: 'retail',
        address: 'Adresse principale',
        city: city.trim() || 'Port-au-Prince',
        is_default: true,
        is_active: true,
        created_at: now,
        updated_at: now,
      };

      const register: CashRegister = {
        id: registerId,
        tenant_id: tenantId,
        name: 'Caisse Principale #01',
        status: 'open',
        opening_balance: 0,
        current_balance: 0,
        opened_by: userId,
        opened_by_name: resolvedAdminName,
        opened_at: now,
        active_session_id: sessionId,
        store_name: 'Magasin principal',
      };

      const session: CashSession = {
        id: sessionId,
        tenant_id: tenantId,
        register_id: registerId,
        session_number: 'SES-INIT-01',
        store_name: 'Magasin principal',
        status: 'open',
        opened_by: userId,
        opened_by_name: resolvedAdminName,
        opened_at: now,
        opening_balance: 0,
        expected_balance: 0,
        sales_cash_total: 0,
        sales_card_total: 0,
        sales_mobile_total: 0,
        sales_credit_total: 0,
        sales_count: 0,
        cash_in_total: 0,
        cash_out_total: 0,
        expenses_total: 0,
        refunds_total: 0,
        is_locked: false,
        created_at: now,
        updated_at: now,
      };

      await db.transaction(
        'rw',
        [
          db.tenants,
          db.tenantSettings,
          db.profiles,
          db.tenantUsers,
          db.stores,
          db.cashRegisters,
          db.cashSessions,
        ],
        async () => {
          await db.tenants.put(tenant);
          await db.tenantSettings.put(settings);
          await db.profiles.put(profile);
          await db.tenantUsers.put(membership);
          await db.stores.put(defaultStore);
          await db.cashRegisters.put(register);
          await db.cashSessions.put(session);
        }
      );

      await flushDesktopDiskNow(true);
      switchTenant(tenantId);
      await signInLocal(cleanEmail, cleanPassword);
      onSetupComplete();
      navigateTo('/app', { replace: true });
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Impossible de finaliser l'installation locale."
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#071B3B] flex flex-col items-center justify-center p-4 sm:p-6">
      <div className="w-full max-w-lg bg-white rounded-3xl shadow-2xl p-6 sm:p-8 space-y-5">
        <div className="flex items-start justify-between gap-4 border-b border-slate-100 pb-4">
          <div className="space-y-1.5">
            <img
              src={resolvePublicAsset('/assets/aistudio/Cloud_Commerce_POS_Logo_77aa3c95.png')}
              alt="POS_TECH"
              className="h-10 w-auto object-contain"
            />
            <h1 className="text-xl font-extrabold text-[#071F49]">
              Configuration initiale du logiciel
            </h1>
            <p className="text-xs text-slate-500">
              Créez le compte administrateur unique pour gérer votre commerce hors ligne sur cet ordinateur.
            </p>
          </div>
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-blue-50 border border-blue-200 text-[11px] font-bold text-[#0875F9] shrink-0">
            <HardDrive className="w-3.5 h-3.5" />
            Édition Bureau
          </span>
        </div>

        <div className="rounded-2xl bg-emerald-50/80 border border-emerald-200 px-3.5 py-2.5 text-[11px] text-emerald-900 space-y-1">
          <p className="font-bold flex items-center gap-1.5">
            <ShieldCheck className="w-4 h-4 text-[#10B981] shrink-0" />
            Base de données 100 % locale sur votre disque dur
          </p>
          <p className="text-emerald-800/90 leading-relaxed">
            Vos produits, ventes, employés et sauvegardes sont enregistrés localement sur cet ordinateur.
            {storageInfo?.dataDir ? (
              <span className="block font-mono text-[10px] mt-1 text-emerald-950 break-all">
                Dossier : {storageInfo.dataDir}
              </span>
            ) : null}
          </p>
        </div>

        <form onSubmit={handleSubmit} noValidate className="space-y-3.5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Nom de votre commerce <RequiredMark />
              </label>
              <div className="relative">
                <Building2 className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  required
                  value={companyName}
                  onChange={(e) => setCompanyName(e.target.value)}
                  placeholder="Ex : Supermarché Étoile"
                  className="w-full rounded-xl border border-slate-300 pl-9 pr-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#0875F9]"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Nom de l&apos;administrateur <RequiredMark />
              </label>
              <div className="relative">
                <User className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  required
                  value={adminName}
                  onChange={(e) => setAdminName(e.target.value)}
                  placeholder="Prénom & Nom"
                  className="w-full rounded-xl border border-slate-300 pl-9 pr-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#0875F9]"
                />
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Nom d&apos;utilisateur (optionnel)
              </label>
              <div className="relative">
                <User className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  autoComplete="username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value.replace(/\s+/g, ''))}
                  placeholder="Ex : admin"
                  className="w-full rounded-xl border border-slate-300 pl-9 pr-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#0875F9]"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Adresse e-mail administrateur <RequiredMark />
              </label>
              <div className="relative">
                <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="admin@moncommerce.com"
                  className="w-full rounded-xl border border-slate-300 pl-9 pr-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#0866E9]"
                />
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Mot de passe administrateur <RequiredMark />
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type={showPassword ? 'text' : 'password'}
                  required
                  minLength={6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Min. 6 caractères"
                  className="w-full rounded-xl border border-slate-300 pl-9 pr-9 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#0875F9]"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-[#071F49]"
                  aria-label="Afficher le mot de passe"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Confirmer le mot de passe <RequiredMark />
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type={showPassword ? 'text' : 'password'}
                  required
                  minLength={6}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Répéter le mot de passe"
                  className="w-full rounded-xl border border-slate-300 pl-9 pr-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#0875F9]"
                />
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Devise principale
              </label>
              <select
                value={currency}
                onChange={(e) => setCurrency(e.target.value)}
                className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-[#071F49] focus:outline-none focus:ring-2 focus:ring-[#0875F9]"
              >
                {SUPPORTED_CURRENCIES.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.code} — {c.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Ville
              </label>
              <input
                type="text"
                value={city}
                onChange={(e) => setCity(e.target.value)}
                placeholder="Port-au-Prince"
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#0875F9]"
              />
            </div>
          </div>

          {error && (
            <div className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs font-semibold text-[#EF4444]">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={busy}
            className="w-full py-3 rounded-xl bg-[#0875F9] hover:bg-[#0662D4] text-white text-sm font-bold flex items-center justify-center gap-2 shadow-sm disabled:opacity-60"
          >
            {busy ? (
              <BrandLoader size="xs" />
            ) : (
              <CheckCircle2 className="w-4 h-4" />
            )}
            {busy
              ? 'Initialisation sur le disque...'
              : 'Créer mon compte administrateur et démarrer'}
          </button>
        </form>
      </div>
    </div>
  );
};
