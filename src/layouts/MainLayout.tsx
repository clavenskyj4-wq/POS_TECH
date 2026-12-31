import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Home,
  ShoppingCart,
  BarChart3,
  Package,
  LayoutGrid,
  Database,
  Users,
  Truck,
  ShoppingBag,
  Wallet,
  PieChart,
  UserCog,
  Settings,
  Store,
  ChevronDown,
  RefreshCw,
  Bell,
  Crown,
  Rocket,
  Briefcase,
  Menu,
  X,
  Plus,
  WifiOff,
  LogOut,
  Check,
  CheckCircle2,
  ShieldCheck,
  Smartphone,
  PanelLeftClose,
  PanelLeftOpen,
  UserCircle2,
  ImagePlus,
  Trash2,
  Globe,
  Clock,
  Lock,
  FileSearch,
  RotateCcw,
  BadgePercent,
  IdCard,
  HardDrive,
  Sun,
  Moon,
  Landmark,
} from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../offline/dexieDb';
import { useTenant } from '../contexts/TenantContext';
import { ROLE_BADGE_LABELS, useAuth } from '../contexts/AuthContext';
import { useToast } from '../contexts/ToastContext';
import { useTheme } from '../contexts/ThemeContext';
import { getSupabaseClient } from '../database/supabaseClient';
import { PWAInstallButton } from '../components/common/PWAInstallButton';
import { Modal } from '../components/common/Modal';
import { ConfirmModal } from '../components/common/ConfirmModal';
import { PhoneInput } from '../components/common/PhoneInput';
import { DEFAULT_CURRENCY, SUPPORTED_CURRENCIES } from '../utils/currencies';
import { formatRelativeTime } from '../utils/formatters';
import { compressImageFileToDataUrl } from '../utils/imageHelper';
import { navigateTo } from '../utils/router';
import { tenantCreateSchema } from '../utils/validators';
import { RequiredMark, validateFormRequiredFields } from '../utils/formValidation';
import { sanitizePhoneForStorage } from '../utils/countryCodes';
import { TerminalLockModal } from '../components/common/TerminalLockModal';
import { generateSmartTenantAlerts } from '../services/smartAlertService';
import { syncTenantApprovalInbox } from '../services/approvalEmailService';
import { isDesktopEdition } from '../desktop/desktopMode';
import type { AppModuleId, PermissionCode } from '../types/database';

interface MainLayoutProps {
  activeModule: AppModuleId;
  onNavigate: (mod: AppModuleId) => void;
  onOpenSaasAdmin: () => void;
  children: React.ReactNode;
}

const SIDEBAR_COLLAPSED_KEY = 'pos_tech_sidebar_collapsed';
const LEGACY_SIDEBAR_COLLAPSED_KEY = 'pos_pro_sidebar_collapsed';

interface NavItemConfig {
  id: AppModuleId;
  label: string;
  icon: React.FC<{ className?: string }>;
  requiredPerm?: PermissionCode;
  requiredAnyPerm?: PermissionCode[];
}

const NAV_ITEMS: NavItemConfig[] = [
  { id: 'dashboard', label: 'Tableau de Bord', icon: Home },
  { id: 'pos', label: 'Point de Vente', icon: ShoppingCart, requiredPerm: 'pos.sell' },
  { id: 'sales', label: 'Ventes', icon: BarChart3, requiredPerm: 'sales.view' },
  { id: 'returns', label: 'Retours & Échanges', icon: RotateCcw, requiredPerm: 'sales.refund' },
  { id: 'products', label: 'Produits', icon: Package, requiredPerm: 'products.view' },
  { id: 'categories', label: 'Catégories', icon: LayoutGrid, requiredPerm: 'products.view' },
  { id: 'stock', label: 'Stock', icon: Database, requiredPerm: 'products.view' },
  { id: 'promotions', label: 'Promotions & Tarifs', icon: BadgePercent, requiredPerm: 'promotions.manage' },
  { id: 'customers', label: 'Clients', icon: Users, requiredPerm: 'customers.write' },
  { id: 'suppliers', label: 'Fournisseurs', icon: Truck, requiredPerm: 'suppliers.write' },
  { id: 'purchases', label: 'Achats', icon: ShoppingBag, requiredPerm: 'purchases.write' },
  { id: 'treasury', label: 'Trésorerie', icon: Wallet, requiredAnyPerm: ['treasury.write', 'pos.sell'] },
  { id: 'mobile_money', label: 'MonCash / NatCash', icon: Smartphone, requiredAnyPerm: ['treasury.write', 'pos.sell'] },
  { id: 'reports', label: 'Rapports', icon: PieChart, requiredPerm: 'reports.export' },
  { id: 'accounting', label: 'Comptabilité', icon: Landmark, requiredPerm: 'accounting.view' },
  { id: 'hr', label: 'Ressources Humaines', icon: IdCard, requiredPerm: 'hr.manage' },
  { id: 'users', label: 'Utilisateurs', icon: UserCog, requiredPerm: 'users.manage' },
  { id: 'audit', label: "Journal d'Audit", icon: FileSearch, requiredPerm: 'audit.view' },
  { id: 'settings', label: 'Paramètres', icon: Settings, requiredPerm: 'settings.manage' },
];

const MOBILE_BOTTOM_NAV: NavItemConfig[] = [
  { id: 'dashboard', label: 'Accueil', icon: Home },
  { id: 'pos', label: 'Caisse', icon: ShoppingCart, requiredPerm: 'pos.sell' },
  { id: 'sales', label: 'Ventes', icon: BarChart3, requiredPerm: 'sales.view' },
  { id: 'products', label: 'Produits', icon: Package, requiredPerm: 'products.view' },
];

export const MainLayout: React.FC<MainLayoutProps> = ({
  activeModule,
  onNavigate,
  onOpenSaasAdmin,
  children,
}) => {
  const {
    tenants,
    activeTenant,
    activeTenantId,
    stores,
    activeStoreId,
    switchStore,
    settings,
    switchTenant,
    createTenant,
    isOnline,
    simulatedOffline,
    setSimulatedOffline,
    isSyncing,
    pendingSyncCount,
    lastSyncAt,
    triggerSync,
    subscription,
    trialStatus,
    refreshTrialStatus,
  } = useTenant();
  const { user, activeRole, isPlatformOwner, hasPermission, signOut, lockTerminal } = useAuth();
  const { showToast } = useToast();
  const { isDark, toggleTheme } = useTheme();
  const [scanningAlerts, setScanningAlerts] = useState(false);

  const desktopMode = isDesktopEdition();
  const shortcuts = settings?.keyboard_shortcuts || {};
  const shortcutByModule = useMemo(
    () => new Map(Object.entries(shortcuts).filter(([, key]) => Boolean(key))),
    [shortcuts]
  );
  const moduleVisibility = settings?.module_visibility || {};
  const isNavItemAllowed = (item: NavItemConfig) => {
    if (moduleVisibility[item.id] === false) return false;
    if (item.requiredPerm) return hasPermission(item.requiredPerm);
    if (item.requiredAnyPerm && item.requiredAnyPerm.length > 0) {
      return item.requiredAnyPerm.some((perm) => hasPermission(perm));
    }
    return true;
  };
  const visibleNavItems = NAV_ITEMS.filter(isNavItemAllowed).map((item) =>
    desktopMode && item.id === 'promotions'
      ? { ...item, label: 'Promotions & Remises' }
      : item
  );
  const visibleMobileNavItems = MOBILE_BOTTOM_NAV.filter(isNavItemAllowed);

  useEffect(() => {
    const handleShortcut = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      const eventKey = event.key.toUpperCase();
      const match = Array.from(shortcutByModule.entries()).find(([, configured]) => {
        const normalized = String(configured).toUpperCase().replace(/\s+/g, '');
        if (normalized === eventKey) return true;
        if (normalized === `CTRL+${eventKey}`) return event.ctrlKey || event.metaKey;
        if (normalized === `ALT+${eventKey}`) return event.altKey;
        if (normalized === `SHIFT+${eventKey}`) return event.shiftKey;
        return normalized === `CTRL+SHIFT+${eventKey}` && (event.ctrlKey || event.metaKey) && event.shiftKey;
      });
      if (!match) return;
      const module = match[0] as AppModuleId;
      if (visibleNavItems.some((item) => item.id === module)) {
        event.preventDefault();
        onNavigate(module);
      }
    };
    document.addEventListener('keydown', handleShortcut);
    return () => document.removeEventListener('keydown', handleShortcut);
  }, [shortcutByModule, visibleNavItems, onNavigate]);

  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    const current = localStorage.getItem(SIDEBAR_COLLAPSED_KEY);
    if (current !== null) return current === '1';
    const legacy = localStorage.getItem(LEGACY_SIDEBAR_COLLAPSED_KEY);
    if (legacy !== null) {
      localStorage.setItem(SIDEBAR_COLLAPSED_KEY, legacy);
      localStorage.removeItem(LEGACY_SIDEBAR_COLLAPSED_KEY);
      return legacy === '1';
    }
    return false;
  });
  const [tenantMenuOpen, setTenantMenuOpen] = useState(false);
  const [notifMenuOpen, setNotifMenuOpen] = useState(false);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [createTenantOpen, setCreateTenantOpen] = useState(false);
  const [confirmLogoutOpen, setConfirmLogoutOpen] = useState(false);

  const tenantMenuRef = useRef<HTMLDivElement>(null);
  const notifMenuRef = useRef<HTMLDivElement>(null);
  const profileMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!tenantMenuOpen && !notifMenuOpen && !profileMenuOpen) return;

    const handleOutside = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (tenantMenuOpen && tenantMenuRef.current && !tenantMenuRef.current.contains(target)) {
        setTenantMenuOpen(false);
      }
      if (notifMenuOpen && notifMenuRef.current && !notifMenuRef.current.contains(target)) {
        setNotifMenuOpen(false);
      }
      if (profileMenuOpen && profileMenuRef.current && !profileMenuRef.current.contains(target)) {
        setProfileMenuOpen(false);
      }
    };

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setTenantMenuOpen(false);
        setNotifMenuOpen(false);
        setProfileMenuOpen(false);
      }
    };

    document.addEventListener('pointerdown', handleOutside);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('pointerdown', handleOutside);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [tenantMenuOpen, notifMenuOpen, profileMenuOpen]);

  const [editMyProfileOpen, setEditMyProfileOpen] = useState(false);
  const [myProfileMode, setMyProfileMode] = useState<'file' | 'url'>('file');
  const [myProfileForm, setMyProfileForm] = useState({
    full_name: '',
    username: '',
    phone: '',
    avatar_url: '',
  });

  const toggleSidebarCollapsed = () => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      localStorage.setItem(SIDEBAR_COLLAPSED_KEY, next ? '1' : '0');
      return next;
    });
  };

  const [newCompany, setNewCompany] = useState({
    name: '',
    business_type: 'Commerce général',
    email: '',
    phone: '',
    city: 'Port-au-Prince',
    currency: DEFAULT_CURRENCY,
    tax_rate: '10',
  });
  const [companyError, setCompanyError] = useState<string | null>(null);
  const [myProfileError, setMyProfileError] = useState<string | null>(null);

  const notifications = useLiveQuery(
    () =>
      db.notifications
        .where('tenant_id')
        .equals(activeTenantId)
        .reverse()
        .sortBy('created_at'),
    [activeTenantId]
  ) || [];

  useEffect(() => {
    if (!desktopMode && isOnline && activeTenantId) {
      syncTenantApprovalInbox(activeTenantId);
    }
  }, [desktopMode, isOnline, activeTenantId]);

  const unreadCount = notifications.filter((n) => !n.is_read).length;
  const activeApprovalNotif = notifications.find(
    (n) => !n.is_read && n.category === 'approval_active'
  );

  const handleManualSync = async () => {
    if (!isOnline) {
      showToast('Mode hors ligne', 'La synchronisation reprendra dès le retour de la connexion.', 'warning');
      return;
    }
    const res = await triggerSync(true);
    const totalMoved = res.pushed + res.pulled;
    showToast(
      'Synchronisation terminée',
      totalMoved > 0
        ? `${res.pushed} envoyée(s), ${res.pulled} importée(s).`
        : 'Toutes les données sont à jour.',
      res.failed > 0 ? 'warning' : 'success'
    );
  };

  const handleMarkAllRead = async () => {
    const unread = notifications.filter((n) => !n.is_read);
    await Promise.all(unread.map((n) => db.notifications.update(n.id, { is_read: true })));
  };

  const handleCreateTenant = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setCompanyError(null);
    const reqErr = validateFormRequiredFields(e.currentTarget);
    if (reqErr) {
      setCompanyError(reqErr);
      return;
    }
    const parsed = tenantCreateSchema.safeParse(newCompany);
    if (!parsed.success) {
      setCompanyError(parsed.error.issues[0]?.message || 'Données invalides');
      return;
    }
    if (!user) return;
    try {
      const created = await createTenant({
        name: parsed.data.name,
        business_type: parsed.data.business_type,
        email: parsed.data.email,
        phone: sanitizePhoneForStorage(parsed.data.phone) || parsed.data.phone.trim(),
        city: parsed.data.city,
        currency: parsed.data.currency,
        tax_rate: parsed.data.tax_rate,
        ownerUserId: user.id,
        ownerName: user.full_name,
        requireApproval: !isPlatformOwner,
        blankWorkspace: !isPlatformOwner,
      });
      setCreateTenantOpen(false);
      setNewCompany({
        name: '',
        business_type: 'Commerce général',
        email: '',
        phone: '',
        city: 'Port-au-Prince',
        currency: DEFAULT_CURRENCY,
        tax_rate: '10',
      });
      showToast(
        isPlatformOwner ? 'Entreprise créée' : 'Demande envoyée',
        isPlatformOwner
          ? `${created.name} est prête et isolée.`
          : `${created.name} (espace vierge) est en attente de vérification et d'approbation par le Super Admin.`,
        'success'
      );
    } catch (err) {
      setCompanyError(err instanceof Error ? err.message : 'Erreur lors de la création de l’entreprise');
    }
  };

  const handleSaveMyProfile = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setMyProfileError(null);
    const reqErr = validateFormRequiredFields(e.currentTarget);
    if (reqErr) {
      setMyProfileError(reqErr);
      return;
    }
    if (!user) return;
    const cleanUsername = myProfileForm.username.trim();
    if (cleanUsername) {
      if (cleanUsername.includes('@') || /\s/.test(cleanUsername) || cleanUsername.length < 3) {
        setMyProfileError("Le nom d'utilisateur doit contenir au moins 3 caractères, sans espace et sans @.");
        return;
      }
      const allProfiles = await db.profiles.toArray();
      const duplicate = allProfiles.find(
        (p) =>
          p.id !== user.id &&
          p.username &&
          p.username.trim().toLowerCase() === cleanUsername.toLowerCase()
      );
      if (duplicate) {
        setMyProfileError("Ce nom d'utilisateur est déjà utilisé par un autre compte.");
        return;
      }
    }

    const now = new Date().toISOString();
    const updated = {
      ...user,
      full_name: myProfileForm.full_name.trim(),
      username: cleanUsername || undefined,
      phone: sanitizePhoneForStorage(myProfileForm.phone),
      avatar_url: myProfileForm.avatar_url.trim() || undefined,
      updated_at: now,
    };

    const supabase = getSupabaseClient();
    if (supabase && isOnline) {
      const { data: sess } = await supabase.auth.getSession();
      if (sess.session?.user?.id === user.id) {
        const { error: upErr } = await supabase
          .from('profiles')
          .update({
            full_name: updated.full_name,
            username: cleanUsername || null,
            phone: updated.phone || null,
            avatar_url: updated.avatar_url || null,
            updated_at: now,
          })
          .eq('id', user.id);

        if (upErr) {
          if (upErr.message?.includes('username') && upErr.message?.includes('column')) {
            await supabase
              .from('profiles')
              .update({
                full_name: updated.full_name,
                phone: updated.phone || null,
                avatar_url: updated.avatar_url || null,
                updated_at: now,
              })
              .eq('id', user.id);
          } else if (upErr.code === '23505') {
            setMyProfileError("Ce nom d'utilisateur est déjà utilisé par un autre compte.");
            return;
          }
        }
      }
    }

    await db.profiles.put(updated);
    setEditMyProfileOpen(false);
    showToast('Profil mis à jour', 'Votre profil et vos identifiants ont été enregistrés.', 'success');
  };

  const renderSidebarContent = (isMobile = false) => {
    const collapsed = !isMobile && sidebarCollapsed;
    const rawPlanCode = subscription?.plan || 'starter';
    const planMeta = trialStatus.isTrial
      ? {
          label: `Essai · ${trialStatus.daysRemaining}j`,
          fullLabel: `Essai gratuit (${trialStatus.daysRemaining} jour(s) restant(s))`,
          Icon: Clock,
          badgeClass: 'bg-[#0875F9]/10 text-[#0875F9] border-[#0875F9]/25 hover:bg-[#0875F9]/15',
        }
      : rawPlanCode === 'premium' || rawPlanCode === 'enterprise'
        ? {
            label: rawPlanCode === 'enterprise' ? 'Enterprise' : 'Premium',
            fullLabel: `Plan actif : ${rawPlanCode === 'enterprise' ? 'Enterprise' : 'Premium'}`,
            Icon: Crown,
            badgeClass: 'bg-amber-500/10 text-amber-700 border-amber-500/30 hover:bg-amber-500/20',
          }
        : rawPlanCode === 'business' || rawPlanCode === 'pro'
          ? {
              label: rawPlanCode === 'pro' ? 'Pro' : 'Business',
              fullLabel: `Plan actif : ${rawPlanCode === 'pro' ? 'Pro' : 'Business'}`,
              Icon: Briefcase,
              badgeClass: 'bg-[#0875F9]/10 text-[#0875F9] border-[#0875F9]/30 hover:bg-[#0875F9]/20',
            }
          : {
              label: 'Starter',
              fullLabel: 'Plan actif : Starter',
              Icon: Rocket,
              badgeClass: 'bg-emerald-500/10 text-emerald-700 border-emerald-500/30 hover:bg-emerald-500/20',
            };
    const PlanIcon = planMeta.Icon;

    return (
      <div
        className={`app-sidebar-panel flex flex-col flex-1 h-full min-h-0 text-[#071F49] dark:text-slate-100 select-none transition-colors duration-200 ${
          isMobile
            ? 'bg-white/95 dark:bg-[#111B2E]/95 backdrop-blur-xl border-r border-slate-200/80 dark:border-slate-800 shadow-2xl'
            : 'bg-transparent border-r border-slate-200/80 dark:border-slate-800/90'
        }`}
      >
        {/* Brand Header with Company Logo & Collapse Toggle */}
        <div
          className={`py-4 flex items-center border-b border-slate-200/80 dark:border-slate-800/90 shrink-0 ${
            collapsed ? 'px-2 flex-col gap-2.5' : 'px-4 justify-between gap-2'
          }`}
        >
          <div className={`flex items-center gap-2.5 min-w-0 ${collapsed ? 'justify-center' : ''}`}>
            {activeTenant?.logo_url ? (
              <div
                className="w-10 h-10 rounded-xl bg-white p-1 flex items-center justify-center shrink-0 overflow-hidden shadow-xs border border-slate-200/70"
                title={activeTenant.name}
              >
                <img
                  src={activeTenant.logo_url}
                  alt={activeTenant.name}
                  className="w-full h-full object-contain"
                />
              </div>
            ) : (
              <div className="w-10 h-10 rounded-xl bg-[#0875F9]/10 border border-[#0875F9]/25 flex items-center justify-center shrink-0">
                <ShoppingCart className="w-5 h-5 text-[#0875F9]" />
              </div>
            )}
            {!collapsed && (
              <div className="min-w-0">
                <div className="text-base font-extrabold tracking-tight leading-tight truncate text-[#071F49]">
                  {activeTenant?.name || 'POS_TECH'}
                </div>
                <div className="text-[10px] text-slate-500 mt-0.5 whitespace-nowrap">
                  {desktopMode ? 'POS_TECH · Édition Bureau' : 'POS_TECH · SaaS ERP'}
                </div>
              </div>
            )}
          </div>

          {!isMobile && (
            <button
              type="button"
              onClick={toggleSidebarCollapsed}
              title={collapsed ? 'Déplier le menu' : 'Réduire le menu'}
              aria-label={collapsed ? 'Déplier le menu' : 'Réduire le menu'}
              className="sidebar-collapse-btn p-1.5 rounded-lg bg-white/75 dark:bg-[#16233A] hover:bg-white dark:hover:bg-[#1D2D49] border border-slate-200/80 dark:border-slate-700 text-[#071F49] dark:text-slate-200 hover:text-[#0875F9] dark:hover:text-[#38BDF8] transition-colors shrink-0"
            >
              {collapsed ? (
                <PanelLeftOpen className="w-4 h-4" />
              ) : (
                <PanelLeftClose className="w-4 h-4" />
              )}
            </button>
          )}
        </div>

        {/* Navigation with wide high-contrast scrollbar */}
        <nav className="sidebar-scrollbar flex-1 min-h-0 px-2.5 pt-2.5 pb-10 space-y-1 overflow-y-auto overscroll-contain">
          {visibleNavItems.map((item) => {
            const Icon = item.icon;
            const active = activeModule === item.id;
            return (
              <button
                key={item.id}
                title={`Ouvrir le module ${item.label}`}
                onClick={() => {
                  onNavigate(item.id);
                  setMobileMenuOpen(false);
                }}
                className={`w-full flex items-center rounded-xl text-[13.5px] font-medium transition-all whitespace-nowrap ${
                  collapsed ? 'justify-center px-2 py-2.5' : 'gap-3 px-3.5 py-2.5 text-left'
                } ${
                  active
                    ? 'bg-[#0875F9] text-white shadow-md shadow-blue-500/20 font-semibold'
                    : 'text-[#071F49]/85 dark:text-slate-300 hover:bg-white/80 dark:hover:bg-[#16233A] hover:text-[#0875F9] dark:hover:text-[#38BDF8]'
                }`}
              >
                <Icon className="w-[18px] h-[18px] shrink-0" />
                {!collapsed && <span className="truncate">{item.label}</span>}
              </button>
            );
          })}
        </nav>

        {/* Ultra-compact Footer: Local Disk badge in Desktop, or Active Plan + Strict Super Admin in SaaS */}
        <div
          className={`shrink-0 border-t border-slate-200/80 ${
            collapsed ? 'p-2 flex flex-col items-center gap-2' : 'px-3 py-2.5 flex items-center justify-between gap-2'
          }`}
        >
          {desktopMode ? (
            <button
              type="button"
              onClick={() => {
                if (hasPermission('settings.manage')) {
                  onNavigate('settings');
                }
                setMobileMenuOpen(false);
              }}
              title="Base de données locale enregistrée sur votre disque dur"
              className={`border border-emerald-500/30 bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/15 transition-colors flex items-center justify-center ${
                collapsed
                  ? 'w-10 h-9 rounded-xl'
                  : 'flex-1 h-9 px-2.5 rounded-xl gap-2 text-xs font-bold min-w-0'
              }`}
            >
              <HardDrive className="w-4 h-4 shrink-0" />
              {!collapsed && <span className="truncate">Disque Local</span>}
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={() => {
                  if (hasPermission('settings.manage')) {
                    onNavigate('settings');
                  } else {
                    showToast(planMeta.fullLabel, 'Abonnement géré par l’administrateur de l’entreprise.', 'info');
                  }
                  setMobileMenuOpen(false);
                }}
                title={`${planMeta.fullLabel} — Ouvrir les paramètres`}
                aria-label={planMeta.fullLabel}
                className={`border transition-colors flex items-center justify-center ${planMeta.badgeClass} ${
                  collapsed
                    ? 'w-10 h-9 rounded-xl'
                    : 'flex-1 h-9 px-2.5 rounded-xl gap-2 text-xs font-bold min-w-0'
                }`}
              >
                <PlanIcon className="w-4 h-4 shrink-0" />
                {!collapsed && <span className="truncate">{planMeta.label}</span>}
              </button>

              {isPlatformOwner && (
                <button
                  type="button"
                  onClick={() => {
                    onOpenSaasAdmin();
                    setMobileMenuOpen(false);
                  }}
                  title="Console Super Admin (/super-admin)"
                  aria-label="Console Super Admin"
                  className={`rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-700 hover:bg-amber-500 hover:text-white transition-colors flex items-center justify-center shrink-0 ${
                    collapsed ? 'w-10 h-9' : 'w-9 h-9'
                  }`}
                >
                  <ShieldCheck className="w-4 h-4" />
                </button>
              )}
            </>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="app-theme-scope min-h-screen flex bg-[#F3F6FB] dark:bg-[#0B1220] text-[#071F49] dark:text-slate-100 overflow-x-clip transition-colors duration-200">
      {/* Desktop Transparent Sidebar */}
      <aside
        className={`hidden lg:flex lg:flex-col shrink-0 sticky top-0 h-dvh max-h-dvh z-30 bg-transparent overflow-hidden transition-all duration-200 ${
          sidebarCollapsed ? 'w-[76px]' : 'w-[252px]'
        }`}
      >
        {renderSidebarContent(false)}
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="fixed inset-0 bg-black/40 backdrop-blur-[1px]" onClick={() => setMobileMenuOpen(false)} />
          <div className="relative w-72 max-w-[82vw] h-dvh max-h-full z-10 flex flex-col overflow-hidden">
            <button
              onClick={() => setMobileMenuOpen(false)}
              title="Fermer le menu de navigation"
              className="absolute top-4 right-3 z-20 p-1.5 rounded-lg text-[#071F49] hover:bg-slate-200/70"
              aria-label="Fermer le menu"
            >
              <X className="w-5 h-5" />
            </button>
            {renderSidebarContent(true)}
          </div>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Bar */}
        <header className="sticky top-0 z-20 h-16 bg-white dark:bg-[#111B2E] border-b border-slate-200/80 dark:border-slate-800 px-3 sm:px-4 lg:px-6 flex items-center justify-between gap-2 sm:gap-2.5 transition-colors duration-200">
          <div className="flex items-center gap-2 sm:gap-2.5 flex-1 min-w-0">
            <button
              onClick={() => setMobileMenuOpen(true)}
              title="Ouvrir le menu de navigation"
              className="lg:hidden p-2 rounded-xl border border-slate-200 dark:border-slate-700 text-[#071F49] dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-[#1D2D49] shrink-0"
              aria-label="Ouvrir le menu"
            >
              <Menu className="w-5 h-5" />
            </button>

            {/* Tenant Selector (static company badge in Desktop, switcher in SaaS) */}
            {desktopMode ? (
              <div className="min-w-0 flex-initial max-w-[180px] sm:max-w-[230px] flex items-center gap-2 bg-slate-50 border border-slate-200/90 rounded-xl px-2.5 sm:px-3 py-2 text-xs sm:text-sm font-semibold text-[#071F49]">
                <span className="w-6 h-6 rounded-lg bg-[#0875F9]/10 text-[#0875F9] flex items-center justify-center shrink-0 overflow-hidden">
                  {activeTenant?.logo_url ? (
                    <img
                      src={activeTenant.logo_url}
                      alt={activeTenant.name}
                      className="w-full h-full object-contain"
                    />
                  ) : (
                    <Store className="w-3.5 h-3.5" />
                  )}
                </span>
                <span className="truncate text-left">{activeTenant?.name || 'Mon Commerce'}</span>
              </div>
            ) : (
              <div ref={tenantMenuRef} className="relative min-w-0 flex-initial max-w-[155px] sm:max-w-[195px] 2xl:max-w-[225px]">
                <button
                  onClick={() => {
                    setTenantMenuOpen((v) => !v);
                    setNotifMenuOpen(false);
                    setProfileMenuOpen(false);
                  }}
                  title="Changer d'entreprise ou en créer une nouvelle"
                  className="w-full min-w-0 flex items-center justify-between gap-1.5 sm:gap-2 bg-slate-50 hover:bg-slate-100 border border-slate-200/90 rounded-xl px-2.5 sm:px-3 py-2 text-xs sm:text-sm font-semibold text-[#071F49] transition-colors"
                >
                  <span className="flex items-center gap-2 min-w-0 flex-1">
                    <span className="w-6 h-6 rounded-lg bg-[#0875F9]/10 text-[#0875F9] flex items-center justify-center shrink-0 overflow-hidden">
                      {activeTenant?.logo_url ? (
                        <img
                          src={activeTenant.logo_url}
                          alt={activeTenant.name}
                          className="w-full h-full object-contain"
                        />
                      ) : (
                        <Store className="w-3.5 h-3.5" />
                      )}
                    </span>
                    <span className="truncate text-left">{activeTenant?.name || 'Entreprise'}</span>
                  </span>
                  <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
                </button>

                {tenantMenuOpen && (
                  <div className="absolute left-0 mt-2 w-[min(18rem,calc(100vw-1.5rem))] bg-white rounded-2xl shadow-xl border border-slate-200 py-2 z-40">
                    <div className="px-3.5 py-1.5 text-[11px] font-semibold text-slate-400">
                      Entreprises (Isolation Multi-Tenant)
                    </div>
                    {tenants.map((t) => (
                      <button
                        key={t.id}
                        title={`Basculer vers l'entreprise ${t.name}`}
                        onClick={() => {
                          if (t.status === 'suspended') {
                            showToast('Compte suspendu', "Cette entreprise est actuellement suspendue par l'administration SaaS.", 'error');
                            return;
                          }
                          switchTenant(t.id);
                          setTenantMenuOpen(false);
                          showToast('Entreprise active', `Données basculées sur ${t.name}`, 'info');
                        }}
                        className="w-full flex items-center justify-between gap-2 px-3.5 py-2.5 text-left hover:bg-slate-50 transition-colors"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span className="w-7 h-7 rounded-lg bg-slate-100 border border-slate-200 flex items-center justify-center shrink-0 overflow-hidden">
                            {t.logo_url ? (
                              <img src={t.logo_url} alt={t.name} className="w-full h-full object-contain" />
                            ) : (
                              <Store className="w-3.5 h-3.5 text-[#0875F9]" />
                            )}
                          </span>
                          <div className="min-w-0">
                            <p className="text-sm font-semibold text-[#071F49] truncate">{t.name}</p>
                            <p className="text-[11px] text-slate-500 truncate">
                              {t.business_type} · {t.city}
                            </p>
                          </div>
                        </div>
                        {t.id === activeTenantId ? (
                          <Check className="w-4 h-4 text-[#0875F9] shrink-0" />
                        ) : t.status === 'suspended' ? (
                          <span className="text-[10px] font-semibold text-red-600">Suspendu</span>
                        ) : null}
                      </button>
                    ))}
                    <div className="border-t border-slate-100 mt-1 pt-1 px-2">
                      <button
                        title="Créer une nouvelle entreprise isolée"
                        onClick={() => {
                          setCompanyError(null);
                          setTenantMenuOpen(false);
                          setCreateTenantOpen(true);
                        }}
                        className="w-full flex items-center gap-2 px-2.5 py-2 rounded-xl text-xs font-bold text-[#0875F9] hover:bg-blue-50 transition-colors"
                      >
                        <Plus className="w-4 h-4" />
                        Créer une nouvelle entreprise
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Active Store / Succursale Selector */}
            {stores.length > 0 && (
              <div className="hidden md:flex items-center gap-1.5 bg-slate-50 border border-slate-200/90 rounded-xl px-2.5 py-2 min-w-0 max-w-[140px] xl:max-w-[180px] shrink-0">
                <Store className="w-3.5 h-3.5 text-[#0875F9] shrink-0" />
                <select
                  value={activeStoreId}
                  onChange={(e) => {
                    const nextStore = stores.find((st) => st.id === e.target.value);
                    switchStore(e.target.value);
                    if (nextStore) {
                      showToast('Point de vente actif', `${nextStore.name} sélectionné pour cette session.`, 'info');
                    }
                  }}
                  title="Sélectionner le magasin ou point de vente actif"
                  className="bg-transparent text-xs font-bold text-[#071F49] focus:outline-none w-full min-w-0 truncate"
                >
                  {stores.map((st) => (
                    <option key={st.id} value={st.id}>
                      {st.name}
                    </option>
                  ))}
                </select>
              </div>
            )}

            {/* Online / Offline Status + Test Toggle (Local Disk status in Desktop) */}
            {desktopMode ? (
              <div
                title="Vos données sont sauvegardées automatiquement sur le disque dur de cet ordinateur"
                className="hidden sm:flex items-center gap-1.5 px-2.5 py-2 rounded-xl text-xs font-semibold border bg-emerald-50/70 border-emerald-200 text-emerald-700 whitespace-nowrap shrink-0"
              >
                <HardDrive className="w-3.5 h-3.5 shrink-0" />
                <span className="hidden xl:inline">Disque local actif</span>
              </div>
            ) : (
              <button
                onClick={() => {
                  const next = !simulatedOffline;
                  setSimulatedOffline(next);
                  showToast(
                    next ? 'Mode Hors Ligne activé' : 'Connexion rétablie',
                    next
                      ? 'Les ventes seront enregistrées localement dans IndexedDB.'
                      : 'Synchronisation automatique en cours...',
                    next ? 'warning' : 'success'
                  );
                }}
                title="Cliquer pour tester le mode hors ligne / en ligne"
                className={`hidden sm:flex items-center gap-1.5 px-2.5 py-2 rounded-xl text-xs font-semibold border transition-colors whitespace-nowrap shrink-0 ${
                  isOnline
                    ? 'bg-emerald-50/70 border-emerald-200 text-emerald-700 hover:bg-emerald-100/70'
                    : 'bg-amber-50 border-amber-300 text-amber-800 hover:bg-amber-100'
                }`}
              >
                {isOnline ? (
                  <>
                    <span className="w-2 h-2 rounded-full bg-[#10B981] shrink-0" />
                    <span className="hidden xl:inline">En ligne</span>
                  </>
                ) : (
                  <>
                    <WifiOff className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                    <span className="hidden xl:inline">Hors ligne ({pendingSyncCount})</span>
                  </>
                )}
              </button>
            )}
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
            {/* Sync Status Button */}
            {!desktopMode && (
              <button
                onClick={handleManualSync}
                className="hidden lg:flex items-center gap-1.5 px-2 py-1.5 rounded-xl text-xs font-medium text-slate-600 hover:text-[#0875F9] hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
                title={
                  isSyncing
                    ? 'Synchronisation en cours...'
                    : pendingSyncCount > 0
                      ? `${pendingSyncCount} à synchroniser`
                      : `Synchronisé ${formatRelativeTime(lastSyncAt)}`
                }
              >
                <RefreshCw
                  className={`w-4 h-4 text-[#0875F9] shrink-0 ${isSyncing ? 'animate-spin' : ''}`}
                />
                <span className="hidden 2xl:inline">
                  {isSyncing
                    ? 'Synchronisation...'
                    : pendingSyncCount > 0
                      ? `${pendingSyncCount} à synchroniser`
                      : `Synchronisé ${formatRelativeTime(lastSyncAt)}`}
                </span>
                <span className="2xl:hidden">
                  {isSyncing
                    ? 'Sync...'
                    : pendingSyncCount > 0
                      ? `${pendingSyncCount} en attente`
                      : 'Sync'}
                </span>
              </button>
            )}

            {/* Terminal PIN Lock / Switch Cashier */}
            {settings?.pos_pin_lock_enabled !== false && (
              <button
                type="button"
                onClick={() => lockTerminal()}
                title="Verrouiller le poste ou changer de caissier par PIN sans perdre votre panier"
                className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-slate-100 dark:bg-[#1D2D49] hover:bg-blue-50 dark:hover:bg-[#243656] border border-slate-200 dark:border-slate-700 text-xs font-bold text-[#071F49] dark:text-slate-100 transition-colors whitespace-nowrap shrink-0"
              >
                <Lock className="w-3.5 h-3.5 text-[#0875F9] dark:text-[#38BDF8]" />
                <span className="hidden 2xl:inline">Verrouiller / Caissier</span>
              </button>
            )}

            {/* Light / Dark Mode Toggle Button */}
            <button
              type="button"
              onClick={toggleTheme}
              title={isDark ? 'Passer en mode clair' : 'Passer en mode sombre'}
              aria-label={isDark ? 'Passer en mode clair' : 'Passer en mode sombre'}
              aria-pressed={isDark}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-[#1D2D49] hover:bg-slate-200/80 dark:hover:bg-[#243656] border border-slate-300 dark:border-slate-600 text-xs font-bold text-[#071F49] dark:text-slate-100 transition-colors whitespace-nowrap shrink-0"
            >
              {isDark ? (
                <Sun className="w-4 h-4 text-amber-400 shrink-0" />
              ) : (
                <Moon className="w-4 h-4 text-[#0875F9] shrink-0" />
              )}
              <span className="hidden sm:inline">{isDark ? 'Mode clair' : 'Mode sombre'}</span>
            </button>

            {!desktopMode && <PWAInstallButton />}

            {/* Notifications */}
            <div ref={notifMenuRef} className="relative">
              <button
                onClick={() => {
                  setNotifMenuOpen((v) => !v);
                  setTenantMenuOpen(false);
                  setProfileMenuOpen(false);
                }}
                title="Afficher les notifications et alertes"
                className="relative p-2 rounded-xl text-slate-600 hover:bg-slate-100 transition-colors"
                aria-label="Notifications"
              >
                <Bell className="w-5 h-5" />
                {unreadCount > 0 && (
                  <span className="absolute top-1 right-1 min-w-[16px] h-4 px-1 rounded-full bg-[#EF4444] text-white text-[10px] font-bold flex items-center justify-center tabular-nums">
                    {unreadCount}
                  </span>
                )}
              </button>

              {notifMenuOpen && (
                <div className="absolute right-0 mt-2 w-[min(20rem,calc(100vw-1.5rem))] bg-white rounded-2xl shadow-xl border border-slate-200 overflow-hidden z-40">
                  <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between gap-2">
                    <span className="text-sm font-bold text-[#071F49]">Notifications</span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={scanningAlerts}
                        onClick={async () => {
                          setScanningAlerts(true);
                          try {
                            const res = await generateSmartTenantAlerts(activeTenantId, { force: true });
                            showToast(
                              'Analyse des alertes terminée',
                              res.created > 0
                                ? `${res.created} nouvelle(s) alerte(s) détectée(s).`
                                : 'Aucune nouvelle anomalie détectée.',
                              res.created > 0 ? 'warning' : 'success'
                            );
                          } finally {
                            setScanningAlerts(false);
                          }
                        }}
                        title="Analyser stock, péremptions FEFO, devis, transferts et impayés"
                        className="text-[11px] font-bold text-[#071F49] bg-slate-100 hover:bg-blue-50 px-2 py-1 rounded-lg disabled:opacity-50"
                      >
                        {scanningAlerts ? 'Analyse...' : 'Analyser'}
                      </button>
                      {unreadCount > 0 && (
                        <button
                          onClick={handleMarkAllRead}
                          title="Marquer toutes les notifications comme lues"
                          className="text-xs font-semibold text-[#0875F9] hover:underline"
                        >
                          Tout lu
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="max-h-72 overflow-y-auto divide-y divide-slate-100">
                    {notifications.length === 0 ? (
                      <div className="p-6 text-center text-xs text-slate-400">Aucune notification</div>
                    ) : (
                      notifications.slice(0, 8).map((n) => (
                        <div
                          key={n.id}
                          onClick={() => db.notifications.update(n.id, { is_read: true })}
                          className={`px-4 py-3 cursor-pointer hover:bg-slate-50 ${
                            n.category === 'approval_active' && !n.is_read
                              ? 'bg-emerald-50/70'
                              : !n.is_read
                                ? 'bg-blue-50/40'
                                : ''
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-bold text-[#071F49] flex items-center gap-1.5">
                              {n.category === 'approval_active' && (
                                <CheckCircle2 className="w-3.5 h-3.5 text-[#10B981] shrink-0" />
                              )}
                              {n.title}
                            </span>
                            <span className="text-[10px] text-slate-400 shrink-0">
                              {formatRelativeTime(n.created_at)}
                            </span>
                          </div>
                          <p className="text-xs text-slate-500 mt-0.5">{n.message}</p>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* User Profile */}
            <div ref={profileMenuRef} className="relative">
              <button
                onClick={() => {
                  setProfileMenuOpen((v) => !v);
                  setTenantMenuOpen(false);
                  setNotifMenuOpen(false);
                }}
                title="Ouvrir le menu de votre profil utilisateur"
                className="flex items-center gap-2.5 pl-2 pr-1 py-1 rounded-xl hover:bg-slate-50 transition-colors"
              >
                {user?.avatar_url ? (
                  <img
                    src={user.avatar_url}
                    alt={user.full_name}
                    referrerPolicy="no-referrer"
                    className="w-9 h-9 rounded-full object-cover border border-slate-200"
                  />
                ) : (
                  <div className="w-9 h-9 rounded-full bg-[#0875F9] text-white font-bold text-xs flex items-center justify-center">
                    {(user?.full_name || 'U').slice(0, 2).toUpperCase()}
                  </div>
                )}
                <div className="hidden sm:block text-left leading-tight">
                  <div className="text-sm font-bold text-[#071F49] whitespace-nowrap">{user?.full_name}</div>
                  <div className="text-[11px] text-slate-500 whitespace-nowrap">
                    {activeRole ? ROLE_BADGE_LABELS[activeRole.code] : 'Utilisateur'}
                  </div>
                </div>
                <ChevronDown className="w-4 h-4 text-slate-400 hidden sm:block" />
              </button>

              {profileMenuOpen && (
                <div className="absolute right-0 mt-2 w-[min(16rem,calc(100vw-1.5rem))] bg-white rounded-2xl shadow-xl border border-slate-200 py-2 z-40">
                  <div className="px-4 py-2.5 border-b border-slate-100">
                    <p className="text-xs font-bold text-[#071F49]">{user?.full_name}</p>
                    <p className="text-[11px] text-slate-500 truncate">{user?.email}</p>
                    <p className="text-[10px] font-semibold text-[#10B981] mt-1">
                      Session authentifiée
                    </p>
                  </div>
                  <div className="pt-1 px-2 space-y-0.5">
                    <button
                      onClick={() => {
                        setProfileMenuOpen(false);
                        setMyProfileError(null);
                        setMyProfileMode(
                          user?.avatar_url && !user.avatar_url.startsWith('data:') ? 'url' : 'file'
                        );
                        setMyProfileForm({
                          full_name: user?.full_name || '',
                          username: user?.username || '',
                          phone: user?.phone || '',
                          avatar_url: user?.avatar_url || '',
                        });
                        setEditMyProfileOpen(true);
                      }}
                      title="Modifier votre nom, téléphone et photo de profil"
                      className="w-full flex items-center gap-2 px-2.5 py-2 rounded-xl text-xs font-semibold text-[#071F49] hover:bg-slate-50"
                    >
                      <UserCircle2 className="w-4 h-4 text-[#0875F9]" />
                      Mon Profil &amp; Photo
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        toggleTheme();
                        setProfileMenuOpen(false);
                      }}
                      title={isDark ? 'Passer en mode clair' : 'Passer en mode sombre'}
                      className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl text-xs font-semibold text-[#071F49] dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-[#1D2D49]"
                    >
                      <span className="flex items-center gap-2">
                        {isDark ? (
                          <Sun className="w-4 h-4 text-amber-400" />
                        ) : (
                          <Moon className="w-4 h-4 text-[#0875F9]" />
                        )}
                        {isDark ? 'Passer en mode clair' : 'Passer en mode sombre'}
                      </span>
                    </button>
                    {!desktopMode && (
                      <button
                        onClick={() => {
                          setProfileMenuOpen(false);
                          navigateTo('/');
                        }}
                        title="Visiter la page d'accueil publique POS_TECH"
                        className="w-full flex items-center gap-2 px-2.5 py-2 rounded-xl text-xs font-semibold text-[#071F49] hover:bg-slate-50"
                      >
                        <Globe className="w-4 h-4 text-[#0875F9]" />
                        Accueil public POS_TECH
                      </button>
                    )}
                    {!desktopMode && isPlatformOwner && (
                      <button
                        onClick={() => {
                          setProfileMenuOpen(false);
                          onOpenSaasAdmin();
                        }}
                        title="Ouvrir le 3e espace Console Super Admin"
                        className="w-full flex items-center gap-2 px-2.5 py-2 rounded-xl text-xs font-semibold text-[#7042DB] hover:bg-purple-50"
                      >
                        <ShieldCheck className="w-4 h-4" />
                        Console Super Admin (/super-admin)
                      </button>
                    )}
                    <button
                      onClick={() => {
                        setProfileMenuOpen(false);
                        setConfirmLogoutOpen(true);
                      }}
                      title="Fermer votre session de travail"
                      className="w-full flex items-center gap-2 px-2.5 py-2 rounded-xl text-xs font-semibold text-[#EF4444] hover:bg-red-50"
                    >
                      <LogOut className="w-4 h-4" />
                      Déconnexion
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </header>

        {/* Active Approval Confirmation Banner */}
        {!desktopMode && activeApprovalNotif && !isPlatformOwner && (
          <div className="bg-emerald-600 text-white px-4 lg:px-6 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs border-b border-emerald-700/40">
            <div className="flex items-center gap-2 min-w-0">
              <CheckCircle2 className="w-4 h-4 text-emerald-100 shrink-0" />
              <span>
                <span className="inline-block px-2 py-0.5 mr-2 rounded bg-white/20 text-[10px] font-extrabold uppercase tracking-wide">
                  Approbation active
                </span>
                Votre espace <strong>« {activeTenant?.name} »</strong> est approuvé et pleinement actif. Un e-mail de confirmation POS_TECH vous a également été envoyé.
              </span>
            </div>
            <button
              type="button"
              onClick={() => db.notifications.update(activeApprovalNotif.id, { is_read: true })}
              className="px-3 py-1 rounded-lg bg-white text-emerald-800 hover:bg-emerald-50 text-[11px] font-bold whitespace-nowrap shrink-0"
            >
              J&apos;ai compris
            </button>
          </div>
        )}

        {/* Dynamic Free Trial Status Banner */}
        {!desktopMode && trialStatus.isTrial && !trialStatus.isExpired && !isPlatformOwner && (
          <div className="bg-[#071B3B] text-white px-4 lg:px-6 py-2 flex flex-wrap items-center justify-between gap-2 text-xs border-b border-white/10">
            <div className="flex items-center gap-2">
              <Clock className="w-4 h-4 text-[#38BDF8] shrink-0" />
              <span>
                <strong>Essai gratuit de {trialStatus.trialDays} jours actif</strong> — il vous reste{' '}
                <strong className="text-[#38BDF8] tabular-nums">
                  {trialStatus.daysRemaining} jour(s) ({trialStatus.hoursRemaining} h)
                </strong>
                . Contact : <span className="underline">manofthetech22@gmail.com</span> pour activer votre licence définitive.
              </span>
            </div>
            <button
              type="button"
              onClick={() => refreshTrialStatus()}
              title="Vérifier l'état de votre essai gratuit et de votre licence auprès du serveur"
              className="px-3 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-[11px] font-bold whitespace-nowrap shrink-0"
            >
              Vérifier ma licence
            </button>
          </div>
        )}

        {/* Page Viewport or Locked Expired Trial Screen */}
        <main className="flex-1 p-3 sm:p-4 lg:p-6 pb-28 lg:pb-12 overflow-x-hidden">
          {!desktopMode && trialStatus.isExpired && !isPlatformOwner ? (
            <div className="max-w-xl mx-auto my-10 bg-white dark:bg-slate-900 rounded-3xl border border-slate-200 dark:border-slate-800 p-8 text-center shadow-sm space-y-5">
              <div className="w-14 h-14 rounded-2xl bg-red-50 dark:bg-red-950/50 text-[#EF4444] flex items-center justify-center mx-auto">
                <Lock className="w-7 h-7" />
              </div>
              <div className="space-y-2">
                <h1 className="text-2xl font-extrabold text-[#071F49] dark:text-white">
                  {trialStatus.isRejected
                    ? 'Demande refusée'
                    : trialStatus.isSuspended
                      ? 'Accès entreprise suspendu'
                      : 'ESSAI GRATUIT EXPIRÉ'}
                </h1>
                <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                  {trialStatus.clockTamperDetected
                    ? `Une incohérence d’horloge système a été détectée. L’essai gratuit de ${trialStatus.trialDays} jours pour cet espace est désormais terminé.`
                    : trialStatus.isRejected
                      ? 'Votre demande d’activation d’essai n’a pas été retenue. Vous pouvez souscrire directement à un abonnement ou contacter l’administration.'
                      : trialStatus.isSuspended
                        ? 'Votre entreprise est actuellement suspendue par l’administration de POS_TECH.'
                        : `Votre essai gratuit de ${trialStatus.trialDays} jours sur POS_TECH est arrivé à échéance. Toutes vos données commerciales restent conservées en sécurité.`}
                </p>
                <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                  Assistance et activation :{' '}
                  <a href="mailto:manofthetech22@gmail.com" className="text-[#0866E9] underline">
                    manofthetech22@gmail.com
                  </a>
                </p>
              </div>
              <div className="flex flex-wrap justify-center gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => navigateTo('/tarifs')}
                  className="px-5 py-2.5 rounded-xl bg-[#0866E9] hover:bg-[#0652BC] text-white text-xs font-bold whitespace-nowrap"
                >
                  Découvrir les abonnements
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    await refreshTrialStatus();
                    showToast('Vérification effectuée', 'Statut de licence actualisé depuis le serveur.', 'info');
                  }}
                  title="Vérifier si l'administrateur vient d'activer votre licence"
                  className="px-5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-[#071F49] dark:text-slate-100 text-xs font-bold whitespace-nowrap"
                >
                  Vérifier l&apos;activation
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmLogoutOpen(true)}
                  title="Se déconnecter de cet espace"
                  className="px-5 py-2.5 rounded-xl border border-slate-300 text-xs font-bold text-[#071F49] hover:bg-slate-50"
                >
                  Se déconnecter
                </button>
              </div>
            </div>
          ) : (
            children
          )}
        </main>
      </div>

      {/* Mobile Bottom Navigation Bar */}
      <nav
        aria-label="Navigation mobile rapide"
        className="lg:hidden fixed bottom-0 inset-x-0 z-30 bg-white/95 dark:bg-[#111B2E]/95 backdrop-blur-md border-t border-slate-200/90 dark:border-slate-800 shadow-[0_-4px_20px_rgba(7,31,73,0.06)] dark:shadow-[0_-4px_20px_rgba(0,0,0,0.35)]"
      >
        <div className="grid grid-flow-col auto-cols-fr h-16 px-1">
          {visibleMobileNavItems.map((item) => {
            const Icon = item.icon;
            const active = activeModule === item.id;
            return (
              <button
                key={item.id}
                type="button"
                title={`Ouvrir ${item.label}`}
                onClick={() => {
                  onNavigate(item.id);
                  setMobileMenuOpen(false);
                }}
                className={`flex flex-col items-center justify-center gap-1 rounded-xl mx-1 my-1 transition-colors ${
                  active
                    ? 'bg-[#0875F9]/10 text-[#0875F9] font-bold'
                    : 'text-slate-500 hover:text-[#071F49]'
                }`}
              >
                <Icon className="w-5 h-5 shrink-0" />
                <span className="text-[11px] leading-none truncate max-w-full px-1">{item.label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Create New Tenant Modal */}
      <Modal
        isOpen={createTenantOpen}
        onClose={() => setCreateTenantOpen(false)}
        title="Créer une nouvelle entreprise (Multi-Tenant)"
        subtitle="Chaque entreprise possède son propre catalogue, stock, caisse et paramètres isolés."
      >
        <form noValidate onSubmit={handleCreateTenant} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Nom de l&apos;entreprise <RequiredMark />
              </label>
              <input
                type="text"
                required
                placeholder="Ex : Supermarché Étoile"
                value={newCompany.name}
                onChange={(e) => setNewCompany({ ...newCompany, name: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm focus:ring-2 focus:ring-[#0875F9] focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Secteur d&apos;activité <RequiredMark />
              </label>
              <input
                type="text"
                required
                value={newCompany.business_type}
                onChange={(e) => setNewCompany({ ...newCompany, business_type: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm focus:ring-2 focus:ring-[#0875F9] focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Email professionnel <RequiredMark />
              </label>
              <input
                type="email"
                required
                placeholder="contact@entreprise.fr"
                value={newCompany.email}
                onChange={(e) => setNewCompany({ ...newCompany, email: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm focus:ring-2 focus:ring-[#0875F9] focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Téléphone <RequiredMark />
              </label>
              <PhoneInput
                required
                value={newCompany.phone}
                onChange={(val) => setNewCompany({ ...newCompany, phone: val })}
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Ville <RequiredMark />
              </label>
              <input
                type="text"
                required
                value={newCompany.city}
                onChange={(e) => setNewCompany({ ...newCompany, city: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm focus:ring-2 focus:ring-[#0875F9] focus:outline-none"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  Devise <RequiredMark />
                </label>
                <select
                  required
                  value={newCompany.currency}
                  onChange={(e) => setNewCompany({ ...newCompany, currency: e.target.value })}
                  className="w-full rounded-xl border border-slate-300 px-2.5 py-2 text-sm focus:ring-2 focus:ring-[#0875F9] focus:outline-none"
                >
                  {SUPPORTED_CURRENCIES.map((cur) => (
                    <option key={cur.code} value={cur.code}>
                      {cur.code} ({cur.symbol})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  TVA (%) <RequiredMark />
                </label>
                <input
                  type="number"
                  required
                  step="0.1"
                  min="0"
                  max="50"
                  value={newCompany.tax_rate}
                  onChange={(e) => setNewCompany({ ...newCompany, tax_rate: e.target.value })}
                  className="w-full rounded-xl border border-slate-300 px-2.5 py-2 text-sm focus:ring-2 focus:ring-[#0875F9] focus:outline-none"
                />
              </div>
            </div>
          </div>

          {companyError && (
            <p className="text-xs font-semibold text-[#EF4444] bg-red-50 border border-red-200 rounded-xl px-3 py-2">
              {companyError}
            </p>
          )}

          <div className="flex justify-end gap-3 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setCreateTenantOpen(false)}
              title="Annuler la création d'entreprise"
              className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-50"
            >
              Annuler
            </button>
            <button
              type="submit"
              title="Créer cette nouvelle entreprise et l'activer"
              className="px-4 py-2 rounded-xl bg-[#0875F9] text-white text-xs font-bold hover:bg-[#0662D4]"
            >
              Créer et activer l&apos;entreprise
            </button>
          </div>
        </form>
      </Modal>

      <ConfirmModal
        isOpen={confirmLogoutOpen}
        onClose={() => setConfirmLogoutOpen(false)}
        onConfirm={async () => {
          setConfirmLogoutOpen(false);
          await signOut('manual');
          navigateTo(desktopMode ? '/connexion' : '/');
        }}
        title="Confirmer la déconnexion"
        message="Souhaitez-vous vraiment fermer votre session actuelle ?"
        detail={
          pendingSyncCount > 0
            ? `${pendingSyncCount} opération(s) locale(s) en attente de synchronisation resteront sauvegardées sur cet appareil.`
            : undefined
        }
        confirmLabel="Se déconnecter"
        severity="warning"
      />

      {/* Mon Profil & Photo Modal */}
      <Modal
        isOpen={editMyProfileOpen}
        onClose={() => setEditMyProfileOpen(false)}
        title="Mon Profil & Photo"
        subtitle="Personnalisez votre photo de profil et vos informations utilisateur."
        size="sm"
        closeOnBackdrop={false}
      >
        <form noValidate onSubmit={handleSaveMyProfile} className="space-y-4">
          <div className="flex items-center gap-3.5 p-3 rounded-xl bg-slate-50 border border-slate-200">
            <div className="w-16 h-16 rounded-full bg-white border border-slate-200 overflow-hidden flex items-center justify-center shrink-0">
              {myProfileForm.avatar_url ? (
                <img
                  src={myProfileForm.avatar_url}
                  alt={myProfileForm.full_name || 'Avatar'}
                  className="w-full h-full object-cover"
                />
              ) : (
                <span className="text-base font-bold text-[#0875F9]">
                  {(myProfileForm.full_name || 'U').slice(0, 2).toUpperCase()}
                </span>
              )}
            </div>
            <div className="flex-1 min-w-0 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-[#071F49]">Avatar</span>
                <div className="flex bg-white p-0.5 rounded-md border border-slate-200 text-[10px] font-bold">
                  <button
                    type="button"
                    title="Importer une photo depuis votre appareil"
                    onClick={() => setMyProfileMode('file')}
                    className={`px-2 py-0.5 rounded ${
                      myProfileMode === 'file' ? 'bg-[#0875F9] text-white' : 'text-slate-500'
                    }`}
                  >
                    Fichier
                  </button>
                  <button
                    type="button"
                    title="Renseigner un lien URL vers une image"
                    onClick={() => setMyProfileMode('url')}
                    className={`px-2 py-0.5 rounded ${
                      myProfileMode === 'url' ? 'bg-[#0875F9] text-white' : 'text-slate-500'
                    }`}
                  >
                    Lien URL
                  </button>
                </div>
              </div>

              {myProfileMode === 'file' ? (
                <div className="flex items-center gap-2">
                  <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-slate-300 text-xs font-semibold text-[#071F49] cursor-pointer hover:border-[#0875F9]">
                    <ImagePlus className="w-3.5 h-3.5 text-[#0875F9]" />
                    Choisir une photo
                    <input
                      type="file"
                      accept="image/*"
                      onChange={async (e) => {
                        const file = e.target.files?.[0];
                        if (!file) return;
                        try {
                          const dataUrl = await compressImageFileToDataUrl(file, {
                            maxDim: 256,
                            preferPng: false,
                          });
                          setMyProfileForm((prev) => ({ ...prev, avatar_url: dataUrl }));
                        } catch (err) {
                          showToast('Erreur image', err instanceof Error ? err.message : 'Image invalide', 'error');
                        }
                      }}
                      className="hidden"
                    />
                  </label>
                  {myProfileForm.avatar_url && (
                    <button
                      type="button"
                      onClick={() => setMyProfileForm((prev) => ({ ...prev, avatar_url: '' }))}
                      className="p-1.5 rounded-lg border border-red-200 text-[#EF4444] hover:bg-red-50"
                      title="Retirer la photo"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              ) : (
                <input
                  type="url"
                  placeholder="https://.../photo.jpg"
                  value={myProfileForm.avatar_url.startsWith('data:') ? '' : myProfileForm.avatar_url}
                  onChange={(e) => setMyProfileForm((prev) => ({ ...prev, avatar_url: e.target.value }))}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                />
              )}
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              Nom complet <RequiredMark />
            </label>
            <input
              type="text"
              required
              value={myProfileForm.full_name}
              onChange={(e) => setMyProfileForm((prev) => ({ ...prev, full_name: e.target.value }))}
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              Nom d&apos;utilisateur (connexion)
            </label>
            <input
              type="text"
              autoComplete="username"
              placeholder="Ex : admin.commerce (optionnel)"
              value={myProfileForm.username}
              onChange={(e) =>
                setMyProfileForm((prev) => ({ ...prev, username: e.target.value.replace(/\s+/g, '') }))
              }
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
            />
            <p className="text-[11px] text-slate-400 mt-1">
              Optionnel · Permet de vous connecter sans saisir votre e-mail.
            </p>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">Téléphone</label>
            <PhoneInput
              value={myProfileForm.phone}
              onChange={(phone) => setMyProfileForm((prev) => ({ ...prev, phone }))}
            />
          </div>
          {myProfileError && (
            <p className="text-xs font-semibold text-[#EF4444] bg-red-50 border border-red-200 rounded-xl px-3 py-2">
              {myProfileError}
            </p>
          )}
          <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setEditMyProfileOpen(false)}
              title="Fermer sans enregistrer"
              className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold"
            >
              Fermer
            </button>
            <button
              type="submit"
              title="Enregistrer les modifications de votre profil"
              className="px-4 py-2 rounded-xl bg-[#0875F9] text-white text-xs font-bold"
            >
              Enregistrer mon profil
            </button>
          </div>
        </form>
      </Modal>

      <TerminalLockModal />
    </div>
  );
};
