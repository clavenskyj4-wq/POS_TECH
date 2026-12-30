import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  Ban,
  Bell,
  Building2,
  CalendarPlus,
  CheckCircle2,
  Crown,
  Globe,
  Layers,
  Lock,
  LogOut,
  Mail,
  Play,
  RefreshCw,
  Save,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  Receipt,
  Printer,
  Download,
  Plus,
  Check,
  XCircle,
  Clock,
  Users,
  Sun,
  Moon,
} from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../offline/dexieDb';
import { useAuth } from '../contexts/AuthContext';
import { useTenant } from '../contexts/TenantContext';
import { useTheme } from '../contexts/ThemeContext';
import { useToast } from '../contexts/ToastContext';
import { getSupabaseClient, isSupabaseConfigured } from '../database/supabaseClient';
import { ConfirmModal } from '../components/common/ConfirmModal';
import { EmailPreviewModal } from '../components/superadmin/EmailPreviewModal';
import { SUPPORTED_CURRENCIES } from '../utils/currencies';
import { formatDateTime, formatRelativeTime, generateUuid } from '../utils/formatters';
import { RequiredMark, validateFormRequiredFields } from '../utils/formValidation';
import { navigateTo } from '../utils/router';
import {
  buildDefaultSaasPlans,
  computePlanDurationDays,
  formatPlanDurationPeriodLabel,
  formatPlanPriceDisplay,
  syncPublicSaasPlansFromSupabase,
  upsertSaasPlan,
} from '../utils/saasPlans';
import {
  getSavedIndependentTrialConfig,
  syncIndependentTrialConfigFromSupabase,
  upsertIndependentTrialConfig,
} from '../utils/trialConfig';
import { evaluateTrialStatus } from '../utils/trialSecurity';
import { purgeNonClavensRemoteAndLocal, syncRemoteTenantsAndAuth } from '../sync/syncEngine';
import { formatCurrency, formatDate } from '../utils/formatters';
import {
  cancelSaasInvoice,
  createSaasInvoice,
  exportSaasInvoicePdf,
  markSaasInvoicePaid,
  printSaasInvoice,
  syncSaasInvoicesFromSupabase,
} from '../services/saasBillingService';
import {
  SUPER_ADMIN_TENANT_ID,
  buildApprovalActiveEmail,
  buildApprovalRequestEmail,
  dispatchApprovalActiveNotificationAndEmail,
  syncSuperAdminApprovalInbox,
} from '../services/approvalEmailService';
import { isPlatformSuperAdminEmail } from '../utils/superAdminAuth';
import { Modal } from '../components/common/Modal';
import { TrialSecurityPanel } from '../components/superadmin/TrialSecurityPanel';
import type {
  ApprovalEmailType,
  EmailNotification,
  NotificationItem,
  Profile,
  SaasBillingCycle,
  SaasInvoice,
  SaasInvoiceStatus,
  SaasPlanConfig,
  SaasPlanDurationUnit,
  SubscriptionPlan,
} from '../types/database';

type SuperAdminTab = 'overview' | 'tenants' | 'accounts' | 'billing' | 'plans' | 'trial_security' | 'security';
type TenantFilter = 'all' | 'pending_approval' | 'active' | 'trial' | 'expired' | 'suspended';
type AccountFilter = 'all' | 'active' | 'suspended';

const POS_TECH_LOGO_SRC = '/assets/aistudio/Cloud_Commerce_POS_Logo_77aa3c95.png';

export const SuperAdminPage: React.FC = () => {
  const { user, isAuthenticated, isPlatformOwner, signOut } = useAuth();
  const { tenants, activeTenantId, switchTenant, isOnline, refreshTrialStatus } = useTenant();
  const { showToast } = useToast();

  const [tab, setTab] = useState<SuperAdminTab>('overview');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<TenantFilter>('all');
  const [accountSearch, setAccountSearch] = useState('');
  const [accountFilter, setAccountFilter] = useState<AccountFilter>('all');
  const [busyTenantId, setBusyTenantId] = useState<string | null>(null);
  const [busyProfileId, setBusyProfileId] = useState<string | null>(null);
  const [syncingAll, setSyncingAll] = useState(false);
  const { isDark, toggleTheme } = useTheme();

  const [confirmLogout, setConfirmLogout] = useState(false);
  const [confirmPurgeDemo, setConfirmPurgeDemo] = useState(false);
  const [purgeBusy, setPurgeBusy] = useState(false);
  const [notifPopoverOpen, setNotifPopoverOpen] = useState(false);
  const notifPopoverRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!notifPopoverOpen) return;
    const handleOutside = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && notifPopoverRef.current && !notifPopoverRef.current.contains(target)) {
        setNotifPopoverOpen(false);
      }
    };
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setNotifPopoverOpen(false);
      }
    };
    document.addEventListener('pointerdown', handleOutside);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('pointerdown', handleOutside);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [notifPopoverOpen]);
  const [previewEmail, setPreviewEmail] = useState<EmailNotification | null>(null);
  const [licenseActionTarget, setLicenseActionTarget] = useState<{
    tenantId: string;
    tenantName: string;
    action: 'approve_plan' | 'activate_year' | 'extend_trial_7d' | 'suspend' | 'reactivate';
    planOverride?: SubscriptionPlan;
  } | null>(null);
  const [profileSuspensionTarget, setProfileSuspensionTarget] = useState<{
    profile: Profile;
    suspend: boolean;
  } | null>(null);

  const subscriptions = useLiveQuery(() => db.subscriptions.toArray(), []) || [];
  const saasPlans = useLiveQuery(() => db.saasPlans.orderBy('sort_order').toArray(), []) || [];
  const profiles = useLiveQuery(() => db.profiles.toArray(), []) || [];
  const sales = useLiveQuery(() => db.sales.toArray(), []) || [];
  const stores = useLiveQuery(() => db.stores.toArray(), []) || [];
  const tenantUsers = useLiveQuery(() => db.tenantUsers.toArray(), []) || [];
  const products = useLiveQuery(() => db.products.toArray(), []) || [];
  const saasInvoices =
    useLiveQuery(() => db.saasInvoices.reverse().sortBy('created_at'), []) || [];
  const saNotifications =
    useLiveQuery(
      () =>
        db.notifications
          .where('tenant_id')
          .equals(SUPER_ADMIN_TENANT_ID)
          .reverse()
          .sortBy('created_at'),
      []
    ) || [];
  const emailLogs =
    useLiveQuery(() => db.emailNotifications.reverse().sortBy('created_at'), []) || [];

  const [invoiceModalOpen, setInvoiceModalOpen] = useState(false);
  const [invoiceBusy, setInvoiceBusy] = useState(false);
  const [invoiceForm, setInvoiceForm] = useState({
    tenantId: '',
    plan: 'pro' as SubscriptionPlan,
    billingCycle: 'annual' as SaasBillingCycle,
    amount: '390',
    currency: 'USD',
    status: 'pending' as SaasInvoiceStatus,
    paymentMethod: 'Virement / MonCash',
    paymentReference: '',
    periodStart: new Date().toISOString().slice(0, 10),
    periodEnd: new Date(Date.now() + 365 * 86400_000).toISOString().slice(0, 10),
    notes: '',
    extendLicenseOnPay: true,
  });

  const [editingPlan, setEditingPlan] = useState<SaasPlanConfig | null>(null);
  const [editingPlanPriceStr, setEditingPlanPriceStr] = useState('');
  const [editingPlanDurationValStr, setEditingPlanDurationValStr] = useState('1');
  const [editingPlanDurationUnit, setEditingPlanDurationUnit] = useState<SaasPlanDurationUnit>('months');
  const [editingPlanUsersStr, setEditingPlanUsersStr] = useState('');
  const [editingPlanProductsStr, setEditingPlanProductsStr] = useState('');
  const [editingPlanStoresStr, setEditingPlanStoresStr] = useState('');
  const [editingPlanFeaturesStr, setEditingPlanFeaturesStr] = useState('');
  const [planError, setPlanError] = useState<string | null>(null);

  const initialIndTrial = getSavedIndependentTrialConfig();
  const [indTrialEnabled, setIndTrialEnabled] = useState(initialIndTrial.enabled);
  const [indTrialDaysStr, setIndTrialDaysStr] = useState(String(initialIndTrial.trial_days));
  const [indTrialUsersStr, setIndTrialUsersStr] = useState(
    initialIndTrial.max_users === null ? '' : String(initialIndTrial.max_users)
  );
  const [indTrialProductsStr, setIndTrialProductsStr] = useState(
    initialIndTrial.max_products === null ? '' : String(initialIndTrial.max_products)
  );
  const [indTrialStoresStr, setIndTrialStoresStr] = useState(
    initialIndTrial.max_stores === null ? '' : String(initialIndTrial.max_stores)
  );
  const [indTrialTitle, setIndTrialTitle] = useState(initialIndTrial.title);
  const [indTrialDescription, setIndTrialDescription] = useState(initialIndTrial.description);
  const [savingTrialConfig, setSavingTrialConfig] = useState(false);

  useEffect(() => {
    syncPublicSaasPlansFromSupabase();
    syncIndependentTrialConfigFromSupabase().then((cfg) => {
      setIndTrialEnabled(Boolean(cfg.enabled));
      setIndTrialDaysStr(String(cfg.trial_days ?? 7));
      setIndTrialUsersStr(cfg.max_users == null ? '' : String(cfg.max_users));
      setIndTrialProductsStr(cfg.max_products == null ? '' : String(cfg.max_products));
      setIndTrialStoresStr(cfg.max_stores == null ? '' : String(cfg.max_stores));
      setIndTrialTitle(cfg.title || '');
      setIndTrialDescription(cfg.description || '');
    });
    if (isOnline) {
      syncRemoteTenantsAndAuth();
      syncSaasInvoicesFromSupabase();
      syncSuperAdminApprovalInbox();
    }
  }, [isOnline]);

  const tenantRows = useMemo(() => {
    const activeTrialDays = Math.max(1, Math.min(90, Math.round(parseFloat(indTrialDaysStr) || 7)));
    return tenants.map((t) => {
      const sub = subscriptions.find((s) => s.tenant_id === t.id) || null;
      const planDef = sub ? saasPlans.find((p) => p.code === sub.plan) : undefined;
      const evalTrial = evaluateTrialStatus(t, sub, false, 0, activeTrialDays);
      const tenantSalesCount = sales.filter((s) => s.tenant_id === t.id).length;
      const storesCount = stores.filter((st) => st.tenant_id === t.id).length;
      const usersCount = tenantUsers.filter((tu) => tu.tenant_id === t.id && tu.is_active).length;
      const productsCount = products.filter((pr) => pr.tenant_id === t.id).length;
      const maxStores = sub?.max_stores ?? planDef?.max_stores ?? null;
      const maxUsers = sub?.max_users ?? planDef?.max_users ?? null;
      const maxProducts = sub?.max_products ?? planDef?.max_products ?? null;
      return {
        tenant: t,
        sub,
        evalTrial,
        tenantSalesCount,
        storesCount,
        usersCount,
        productsCount,
        maxStores,
        maxUsers,
        maxProducts,
      };
    });
  }, [tenants, subscriptions, saasPlans, sales, stores, tenantUsers, products, indTrialDaysStr]);

  const filteredTenants = useMemo(() => {
    const q = search.trim().toLowerCase();
    return tenantRows.filter(({ tenant, evalTrial }) => {
      const matchesSearch =
        !q ||
        tenant.name.toLowerCase().includes(q) ||
        tenant.email.toLowerCase().includes(q) ||
        tenant.license_key.toLowerCase().includes(q) ||
        tenant.city.toLowerCase().includes(q);
      if (!matchesSearch) return false;

      if (statusFilter === 'pending_approval') return tenant.status === 'pending_approval';
      if (statusFilter === 'active') return tenant.status === 'active' && !evalTrial.isExpired;
      if (statusFilter === 'trial') {
        return evalTrial.isTrial && !evalTrial.isExpired && tenant.status !== 'suspended' && tenant.status !== 'pending_approval';
      }
      if (statusFilter === 'expired') {
        return evalTrial.isTrial && evalTrial.isExpired && tenant.status !== 'suspended' && tenant.status !== 'pending_approval';
      }
      if (statusFilter === 'suspended') return tenant.status === 'suspended';
      return true;
    });
  }, [tenantRows, search, statusFilter]);

  const pendingApprovalRows = useMemo(
    () => tenantRows.filter((r) => r.tenant.status === 'pending_approval'),
    [tenantRows]
  );

  const bellNotifications = useMemo(() => {
    const existingPendingIds = new Set(
      saNotifications
        .filter((n) => n.category === 'approval_request' && n.target_tenant_id)
        .map((n) => n.target_tenant_id as string)
    );
    const virtualPending: NotificationItem[] = pendingApprovalRows
      .filter(({ tenant }) => !existingPendingIds.has(tenant.id))
      .map(({ tenant, sub }) => ({
        id: `virtual-req-${tenant.id}`,
        tenant_id: SUPER_ADMIN_TENANT_ID,
        title: `Demande d'approbation : ${tenant.name}`,
        message: `${tenant.owner_name || tenant.email} (${tenant.email}) attend votre validation pour le plan ${(
          sub?.plan ||
          tenant.requested_plan ||
          'starter'
        ).toUpperCase()}.`,
        severity: 'warning',
        category: 'approval_request',
        target_tenant_id: tenant.id,
        is_read: false,
        created_at: tenant.created_at,
      }));
    return [...virtualPending, ...saNotifications].sort((a, b) =>
      b.created_at.localeCompare(a.created_at)
    );
  }, [saNotifications, pendingApprovalRows]);

  const unreadBellCount = useMemo(
    () => bellNotifications.filter((n) => !n.is_read).length,
    [bellNotifications]
  );

  const openEmailForTenant = async (
    tenantId: string,
    emailType: ApprovalEmailType
  ) => {
    const existing = emailLogs.find(
      (e) => e.tenant_id === tenantId && e.notification_type === emailType
    );
    if (existing) {
      setPreviewEmail(existing);
      return;
    }
    const targetTenant = tenants.find((t) => t.id === tenantId) || (await db.tenants.get(tenantId));
    if (!targetTenant) return;
    const targetSub =
      subscriptions.find((s) => s.tenant_id === tenantId) ||
      (await db.subscriptions.where('tenant_id').equals(tenantId).first());
    const plansCatalog = saasPlans.length > 0 ? saasPlans : buildDefaultSaasPlans();

    const content =
      emailType === 'approval_active'
        ? buildApprovalActiveEmail({
            tenant: targetTenant,
            subscription: targetSub,
            planCode: targetSub?.plan || targetTenant.requested_plan,
            approvedBy: user?.email,
            plans: plansCatalog,
          })
        : buildApprovalRequestEmail({
            tenant: targetTenant,
            planCode: targetSub?.plan || targetTenant.requested_plan,
            note: targetTenant.approval_note,
            plans: plansCatalog,
          });

    const record: EmailNotification = {
      id: generateUuid(),
      tenant_id: targetTenant.id,
      notification_type: emailType,
      recipient_email: content.to,
      subject: content.subject,
      html_body: content.html,
      text_body: content.text,
      status: 'queued',
      provider: 'none',
      metadata: {
        tenant_name: targetTenant.name,
        plan: targetSub?.plan || targetTenant.requested_plan || 'starter',
      },
      created_at: new Date().toISOString(),
    };
    await db.emailNotifications.put(record);
    setPreviewEmail(record);
  };

  const handleMarkAllSuperAdminNotifsRead = async () => {
    const unread = saNotifications.filter((n) => !n.is_read);
    await Promise.all(unread.map((n) => db.notifications.update(n.id, { is_read: true })));
  };

  const stats = useMemo(() => {
    const total = tenantRows.length;
    const pendingApprovalCount = pendingApprovalRows.length;
    const activeCount = tenantRows.filter((r) => r.tenant.status === 'active' && !r.evalTrial.isExpired).length;
    const trialActiveCount = tenantRows.filter(
      (r) =>
        r.evalTrial.isTrial &&
        !r.evalTrial.isExpired &&
        r.tenant.status !== 'suspended' &&
        r.tenant.status !== 'pending_approval'
    ).length;
    const expiredOrSuspended = tenantRows.filter(
      (r) => r.tenant.status === 'suspended' || (r.evalTrial.isTrial && r.evalTrial.isExpired)
    ).length;
    const mrr = tenantRows.reduce((acc, r) => {
      if (r.tenant.status === 'active' && r.sub?.monthly_price) {
        return acc + Number(r.sub.monthly_price || 0);
      }
      return acc;
    }, 0);
    return {
      total,
      pendingApprovalCount,
      activeCount,
      trialActiveCount,
      expiredOrSuspended,
      mrr,
      usersCount: profiles.length,
    };
  }, [tenantRows, pendingApprovalRows.length, profiles.length]);

  const executeTenantLicenseAction = async (
    tenantId: string,
    action: 'approve_plan' | 'activate_year' | 'extend_trial_7d' | 'suspend' | 'reactivate',
    planOverride?: SubscriptionPlan
  ) => {
    setBusyTenantId(tenantId);
    try {
      const nowIso = new Date().toISOString();
      const plusYearIso = new Date(Date.now() + 365 * 86400_000).toISOString();
      const plus7DaysIso = new Date(Date.now() + 7 * 86400_000).toISOString();
      const tenant = await db.tenants.get(tenantId);
      const sub = await db.subscriptions.where('tenant_id').equals(tenantId).first();
      const requestedPaidPlan: SubscriptionPlan | undefined =
        tenant?.requested_plan && tenant.requested_plan !== 'trial'
          ? tenant.requested_plan
          : undefined;
      const effectivePlan: SubscriptionPlan =
        planOverride || sub?.plan || requestedPaidPlan || 'starter';
      const planDef =
        saasPlans.find((p) => p.code === effectivePlan) ||
        buildDefaultSaasPlans().find((p) => p.code === effectivePlan);
      const planDays = Math.max(1, planDef?.duration_days || 30);
      const planExpiresIso = new Date(Date.now() + planDays * 86400_000).toISOString();

      // 1. Appel RPC sécurisée Supabase si en ligne
      const supabase = getSupabaseClient();
      let remoteErrorMsg: string | null = null;
      if (supabase && isOnline) {
        const rpcRes = await supabase.rpc('admin_manage_tenant_license', {
          p_tenant_id: tenantId,
          p_action: action,
          p_plan: effectivePlan,
        });
        if (rpcRes.error) {
          const nextTenantStatus =
            action === 'suspend' ? 'suspended' : action === 'extend_trial_7d' ? 'trial' : 'active';
          const nextSubStatus =
            action === 'suspend' ? 'suspended' : action === 'extend_trial_7d' ? 'trialing' : 'active';

          const { error: tErr } = await supabase
            .from('tenants')
            .update({
              status: nextTenantStatus,
              ...(action === 'approve_plan'
                ? {
                    approved_at: nowIso,
                    approved_by: user?.email || 'Super Admin',
                    requested_plan: effectivePlan,
                  }
                : {}),
              updated_at: nowIso,
            })
            .eq('id', tenantId);
          const { error: sErr } = await supabase
            .from('subscriptions')
            .update({
              status: nextSubStatus,
              plan: effectivePlan,
              monthly_price: planDef?.monthly_price ?? sub?.monthly_price ?? 0,
              max_users: planDef?.max_users ?? sub?.max_users ?? 9999,
              max_products: planDef?.max_products ?? sub?.max_products ?? 999999,
              max_stores: planDef?.max_stores ?? sub?.max_stores ?? 9999,
              ...(action === 'approve_plan' ? { starts_at: nowIso } : {}),
              trial_ends_at: action === 'extend_trial_7d' ? plus7DaysIso : null,
              expires_at:
                action === 'extend_trial_7d'
                  ? plus7DaysIso
                  : action === 'approve_plan'
                    ? planExpiresIso
                    : action === 'activate_year'
                      ? plusYearIso
                      : sub?.expires_at || plusYearIso,
              updated_at: nowIso,
            })
            .eq('tenant_id', tenantId);
          if (tErr || sErr) {
            remoteErrorMsg = tErr?.message || sErr?.message || rpcRes.error.message || null;
          }
        }
      }

      // 2. Mise à jour locale Dexie
      if (action === 'approve_plan') {
        await db.tenants.update(tenantId, {
          status: 'active',
          requested_plan: effectivePlan,
          approved_at: nowIso,
          approved_by: user?.email || 'Super Admin',
          updated_at: nowIso,
        });
        if (sub) {
          await db.subscriptions.update(sub.id, {
            status: 'active',
            plan: effectivePlan,
            monthly_price: planDef?.monthly_price ?? sub.monthly_price,
            max_users: planDef?.max_users ?? sub.max_users,
            max_products: planDef?.max_products ?? sub.max_products,
            max_stores: planDef?.max_stores ?? sub.max_stores,
            starts_at: nowIso,
            trial_ends_at: undefined,
            expires_at: planExpiresIso,
            updated_at: nowIso,
          });
        }
      } else if (action === 'activate_year') {
        await db.tenants.update(tenantId, {
          status: 'active',
          approved_at: tenant?.approved_at || nowIso,
          approved_by: tenant?.approved_by || user?.email || 'Super Admin',
          updated_at: nowIso,
        });
        if (sub) {
          await db.subscriptions.update(sub.id, {
            status: 'active',
            plan: effectivePlan,
            monthly_price: planDef?.monthly_price ?? sub.monthly_price,
            max_users: planDef?.max_users ?? sub.max_users,
            max_products: planDef?.max_products ?? sub.max_products,
            max_stores: planDef?.max_stores ?? sub.max_stores,
            trial_ends_at: undefined,
            expires_at: plusYearIso,
            updated_at: nowIso,
          });
        }
      } else if (action === 'extend_trial_7d') {
        await db.tenants.update(tenantId, { status: 'trial', updated_at: nowIso });
        if (sub) {
          await db.subscriptions.update(sub.id, {
            status: 'trialing',
            starts_at: nowIso,
            trial_ends_at: plus7DaysIso,
            expires_at: plus7DaysIso,
            updated_at: nowIso,
          });
        }
      } else if (action === 'suspend') {
        await db.tenants.update(tenantId, { status: 'suspended', updated_at: nowIso });
        if (sub) {
          await db.subscriptions.update(sub.id, { status: 'suspended', updated_at: nowIso });
        }
      } else if (action === 'reactivate') {
        await db.tenants.update(tenantId, { status: 'active', updated_at: nowIso });
        if (sub) {
          await db.subscriptions.update(sub.id, {
            status: 'active',
            expires_at: plusYearIso,
            updated_at: nowIso,
          });
        }
      }

      await refreshTrialStatus();

      let approvalEmailNotice: { delivered: boolean; recipient: string; record: EmailNotification } | null = null;
      if (action === 'approve_plan' || action === 'reactivate') {
        const latestTenant = await db.tenants.get(tenantId);
        const latestSub = await db.subscriptions.where('tenant_id').equals(tenantId).first();
        if (latestTenant) {
          const emailRes = await dispatchApprovalActiveNotificationAndEmail({
            tenant: latestTenant,
            subscription: latestSub,
            planCode: effectivePlan,
            approvedBy: user?.email,
            isOnline,
          });
          approvalEmailNotice = {
            delivered: emailRes.delivered,
            recipient: latestTenant.email,
            record: emailRes.emailRecord,
          };
        }
      }

      const actionLabels = {
        approve_plan: 'Accès vérifié et approuvé',
        activate_year: 'Licence annuelle activée',
        extend_trial_7d: 'Essai prolongé de +7 jours',
        suspend: 'Entreprise suspendue',
        reactivate: 'Entreprise réactivée',
      };
      if (remoteErrorMsg) {
        showToast(`${actionLabels[action]} (local)`, remoteErrorMsg, 'warning');
      } else if (approvalEmailNotice) {
        if (approvalEmailNotice.delivered) {
          showToast(
            `${actionLabels[action]} & e-mail envoyé`,
            `L'e-mail "Approbation active" avec votre logo a été envoyé à ${approvalEmailNotice.recipient}.`,
            'success'
          );
        } else {
          showToast(
            `${actionLabels[action]} — E-mail prêt`,
            `Notification interne activée pour ${approvalEmailNotice.recipient}. Finalisez l'envoi de l'e-mail depuis l'aperçu.`,
            'info'
          );
          setPreviewEmail(approvalEmailNotice.record);
        }
      } else {
        showToast(actionLabels[action], 'Modifications enregistrées sur la plateforme SaaS.', 'success');
      }
    } finally {
      setBusyTenantId(null);
    }
  };

  const executeToggleUserSuspension = async (targetProfile: Profile, suspend: boolean) => {
    if (
      targetProfile.is_platform_super_admin ||
      isPlatformSuperAdminEmail(targetProfile.email) ||
      targetProfile.id === user?.id
    ) {
      showToast('Action protégée', 'Le compte Super Admin ne peut pas être suspendu.', 'warning');
      return;
    }

    setBusyProfileId(targetProfile.id);
    try {
      const nowIso = new Date().toISOString();
      const supabase = getSupabaseClient();
      let remoteErrorMsg: string | null = null;

      if (supabase && isOnline) {
        const rpcRes = await supabase.rpc('admin_toggle_user_suspension', {
          p_user_id: targetProfile.id,
          p_suspend: suspend,
          p_reason: suspend ? 'Suspendu par le Super Admin' : null,
        });
        if (rpcRes.error) {
          const { error: uErr } = await supabase
            .from('profiles')
            .update({
              is_suspended: suspend,
              suspended_at: suspend ? nowIso : null,
              suspended_reason: suspend ? 'Suspendu par le Super Admin' : null,
              updated_at: nowIso,
            })
            .eq('id', targetProfile.id);
          if (uErr) {
            remoteErrorMsg = uErr.message || rpcRes.error.message;
          }
        }
      }

      await db.profiles.update(targetProfile.id, {
        is_suspended: suspend,
        suspended_at: suspend ? nowIso : undefined,
        suspended_reason: suspend ? 'Suspendu par le Super Admin' : undefined,
        updated_at: nowIso,
      });

      const title = suspend ? 'Compte utilisateur suspendu' : 'Compte utilisateur réactivé';
      if (remoteErrorMsg) {
        showToast(`${title} (local)`, remoteErrorMsg, 'warning');
      } else {
        showToast(
          title,
          `${targetProfile.full_name} (${targetProfile.email}) a été ${suspend ? 'suspendu' : 'réactivé'}.`,
          suspend ? 'warning' : 'success'
        );
      }
    } finally {
      setBusyProfileId(null);
    }
  };

  const handlePlanChange = async (tenantId: string, subId: string, plan: SubscriptionPlan) => {
    const planDef = saasPlans.find((p) => p.code === plan);
    const fallbackPrices: Record<SubscriptionPlan, number> = {
      starter: 0,
      business: 0,
      pro: 39,
      premium: 0,
      enterprise: 149,
    };
    const now = new Date().toISOString();
    const updatePayload = {
      plan,
      monthly_price: planDef?.monthly_price ?? fallbackPrices[plan],
      max_users: planDef?.max_users ?? 9999,
      max_products: planDef?.max_products ?? 999999,
      max_stores: planDef?.max_stores ?? 9999,
      updated_at: now,
    };
    await db.subscriptions.update(subId, updatePayload);
    const supabase = getSupabaseClient();
    if (supabase && isOnline) {
      const rpcRes = await supabase.rpc('admin_manage_tenant_license', {
        p_tenant_id: tenantId,
        p_action: 'change_plan',
        p_plan: plan,
      });
      if (rpcRes.error) {
        await supabase.from('subscriptions').update(updatePayload).eq('id', subId);
      }
    }
    showToast('Plan modifié', `Formule ${plan.toUpperCase()} assignée.`, 'success');
  };

  const startEditSaasPlan = (plan: SaasPlanConfig) => {
    setPlanError(null);
    const safeFeatures = Array.isArray(plan.features) ? plan.features : [];
    setEditingPlan({
      ...plan,
      name: plan.name || '',
      currency: plan.currency || 'HTG',
      billing_period_label: plan.billing_period_label || '',
      description: plan.description || '',
      features: safeFeatures,
    });
    setEditingPlanPriceStr(
      plan.monthly_price == null ? '' : String(plan.monthly_price)
    );
    setEditingPlanDurationValStr(String(plan.duration_value ?? 1));
    setEditingPlanDurationUnit(plan.duration_unit || 'months');
    setEditingPlanUsersStr(
      plan.max_users == null ? '' : String(plan.max_users)
    );
    setEditingPlanProductsStr(
      plan.max_products == null ? '' : String(plan.max_products)
    );
    setEditingPlanStoresStr(
      plan.max_stores == null ? '' : String(plan.max_stores)
    );
    setEditingPlanFeaturesStr(safeFeatures.join('\n'));
  };

  const handleSaveSaasPlan = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!editingPlan) return;
    setPlanError(null);
    const missingErr = validateFormRequiredFields(e.currentTarget);
    if (missingErr) {
      setPlanError(missingErr);
      showToast('Champs obligatoires', missingErr, 'error');
      return;
    }
    const parsedPrice = editingPlanPriceStr.trim() === '' ? null : Math.max(0, parseFloat(editingPlanPriceStr) || 0);
    const parsedDurationVal = Math.max(1, Math.round(parseFloat(editingPlanDurationValStr) || 1));
    const computedDurationDays = computePlanDurationDays(parsedDurationVal, editingPlanDurationUnit);
    const parsedUsers = editingPlanUsersStr.trim() === '' ? null : Math.max(1, parseInt(editingPlanUsersStr, 10) || 1);
    const parsedProducts =
      editingPlanProductsStr.trim() === '' ? null : Math.max(1, parseInt(editingPlanProductsStr, 10) || 1);
    const parsedStores =
      editingPlanStoresStr.trim() === '' ? null : Math.max(1, parseInt(editingPlanStoresStr, 10) || 1);
    const features = editingPlanFeaturesStr
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);

    const res = await upsertSaasPlan({
      ...editingPlan,
      monthly_price: parsedPrice,
      duration_value: parsedDurationVal,
      duration_unit: editingPlanDurationUnit,
      duration_days: computedDurationDays,
      max_users: parsedUsers,
      max_products: parsedProducts,
      max_stores: parsedStores,
      features,
    });
    setEditingPlan(null);
    if (res.remoteError) {
      showToast('Enregistré en local (synchro partielle)', res.remoteError, 'warning');
    } else {
      showToast(
        'Formule SaaS mise à jour',
        `Les tarifs et la durée (${computedDurationDays} j) de « ${editingPlan.name} » ont été actualisés (approbation Super Admin requise).`,
        'success'
      );
    }
  };

  const handleSaveIndependentTrial = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setSavingTrialConfig(true);
    try {
      const days = Math.max(1, Math.min(90, Math.round(parseFloat(indTrialDaysStr) || 7)));
      const maxUsers = indTrialUsersStr.trim() === '' ? null : Math.max(1, parseInt(indTrialUsersStr, 10) || 1);
      const maxProducts =
        indTrialProductsStr.trim() === '' ? null : Math.max(1, parseInt(indTrialProductsStr, 10) || 1);
      const maxStores =
        indTrialStoresStr.trim() === '' ? null : Math.max(1, parseInt(indTrialStoresStr, 10) || 1);
      const res = await upsertIndependentTrialConfig({
        enabled: indTrialEnabled,
        trial_days: days,
        max_users: maxUsers,
        max_products: maxProducts,
        max_stores: maxStores,
        title: indTrialTitle.trim() || 'Essai gratuit indépendant',
        description:
          indTrialDescription.trim() ||
          'Testez POS_TECH gratuitement dans un espace complet et isolé, indépendamment des formules tarifaires.',
      });
      setIndTrialDaysStr(String(res.config.trial_days));
      if (res.remoteError) {
        showToast('Essai enregistré en local', res.remoteError, 'warning');
      } else {
        showToast(
          'Essai gratuit indépendant mis à jour',
          res.config.enabled
            ? `Bouton essai indépendant activé pour ${res.config.trial_days} jour(s).`
            : 'Le bouton essai gratuit indépendant a été désactivé.',
          'success'
        );
      }
    } finally {
      setSavingTrialConfig(false);
    }
  };

  const openCreateInvoiceModal = (presetTenantId?: string) => {
    const targetTenantId = presetTenantId || tenants[0]?.id || '';
    const sub = subscriptions.find((s) => s.tenant_id === targetTenantId);
    const plan = sub?.plan || 'pro';
    const planDef = saasPlans.find((p) => p.code === plan);
    const planDays = planDef?.duration_days || 30;
    const basePrice = Number(planDef?.monthly_price ?? sub?.monthly_price ?? 39);
    const isAnnual = planDays >= 360;
    setInvoiceForm({
      tenantId: targetTenantId,
      plan,
      billingCycle: isAnnual ? 'annual' : 'monthly',
      amount: String(isAnnual ? basePrice : Math.round(basePrice * 12 * 100) / 100 || 390),
      currency: planDef?.currency || 'USD',
      status: 'pending',
      paymentMethod: 'Virement / MonCash',
      paymentReference: '',
      periodStart: new Date().toISOString().slice(0, 10),
      periodEnd: new Date(Date.now() + (isAnnual ? planDays : 365) * 86400_000).toISOString().slice(0, 10),
      notes: '',
      extendLicenseOnPay: true,
    });
    setInvoiceModalOpen(true);
  };

  const handleCreateSaasInvoice = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!user) return;
    const reqErr = validateFormRequiredFields(e.currentTarget);
    if (reqErr) {
      showToast('Champs obligatoires', reqErr, 'error');
      return;
    }
    const targetTenant = tenants.find((t) => t.id === invoiceForm.tenantId);
    if (!targetTenant) {
      showToast('Entreprise requise', 'Sélectionnez une entreprise valide.', 'error');
      return;
    }
    setInvoiceBusy(true);
    try {
      const created = await createSaasInvoice({
        tenantId: targetTenant.id,
        tenantName: targetTenant.name,
        plan: invoiceForm.plan,
        billingCycle: invoiceForm.billingCycle,
        amount: parseFloat(invoiceForm.amount) || 0,
        currency: invoiceForm.currency,
        status: invoiceForm.status,
        paymentMethod: invoiceForm.paymentMethod,
        paymentReference: invoiceForm.paymentReference,
        periodStart: invoiceForm.periodStart,
        periodEnd: invoiceForm.periodEnd,
        notes: invoiceForm.notes,
        issuedById: user.id,
        issuedByName: user.full_name,
        extendLicenseOnPay: invoiceForm.extendLicenseOnPay,
      });
      setInvoiceModalOpen(false);
      showToast(
        'Facture SaaS créée',
        `${created.invoice_number} générée pour ${targetTenant.name}.`,
        'success'
      );
    } finally {
      setInvoiceBusy(false);
    }
  };

  const handleRefreshPlatform = async () => {
    setSyncingAll(true);
    try {
      await Promise.all([
        syncRemoteTenantsAndAuth(),
        syncPublicSaasPlansFromSupabase(),
        syncSaasInvoicesFromSupabase(),
        syncSuperAdminApprovalInbox(),
      ]);
      showToast('Plateforme actualisée', 'Données multi-tenant, notifications et licences synchronisées.', 'success');
    } finally {
      setSyncingAll(false);
    }
  };

  // Garde d'accès strict : uniquement Super Admin authentifié
  if (!isAuthenticated) {
    return (
      <div className="min-h-screen bg-[#F3F6FB] flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-white rounded-3xl border border-slate-200 p-8 text-center shadow-sm space-y-5">
          <div className="w-14 h-14 rounded-2xl bg-[#071F49] text-white flex items-center justify-center mx-auto">
            <ShieldCheck className="w-7 h-7 text-[#38BDF8]" />
          </div>
          <div className="space-y-2">
            <h1 className="text-xl font-extrabold text-[#071F49]">Console Super Admin POS_TECH</h1>
            <p className="text-sm text-slate-600">
              Veuillez vous authentifier avec votre compte administrateur central pour gérer les entreprises, licences et abonnements SaaS.
            </p>
          </div>
          <div className="flex flex-col sm:flex-row gap-3 justify-center">
            <button
              type="button"
              onClick={() => navigateTo('/connexion')}
              title="Se connecter à la plateforme POS_TECH"
              className="px-5 py-2.5 rounded-xl bg-[#0875F9] hover:bg-[#0662D4] text-white text-xs font-bold"
            >
              Se connecter
            </button>
            <button
              type="button"
              onClick={() => navigateTo('/')}
              title="Revenir à l'accueil public"
              className="px-5 py-2.5 rounded-xl border border-slate-300 text-xs font-bold text-[#071F49] hover:bg-slate-50"
            >
              Accueil public
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!isPlatformOwner) {
    return (
      <div className="min-h-screen bg-[#F3F6FB] flex items-center justify-center p-4">
        <div className="max-w-md w-full bg-white rounded-3xl border border-slate-200 p-8 text-center shadow-sm space-y-5">
          <div className="w-14 h-14 rounded-2xl bg-red-50 text-[#EF4444] flex items-center justify-center mx-auto">
            <Lock className="w-7 h-7" />
          </div>
          <div className="space-y-2">
            <h1 className="text-xl font-extrabold text-[#071F49]">Accès strictement réservé</h1>
            <p className="text-sm text-slate-600">
              Le compte <span className="font-bold text-[#071F49]">{user?.email}</span> n&apos;est pas autorisé à accéder à la Console Super Admin de POS_TECH.
            </p>
          </div>
          <div className="flex flex-col sm:flex-row gap-3 justify-center">
            <button
              type="button"
              onClick={() => navigateTo('/app')}
              title="Revenir vers votre espace commerce"
              className="px-5 py-2.5 rounded-xl bg-[#0875F9] hover:bg-[#0662D4] text-white text-xs font-bold"
            >
              Retour à mon espace POS
            </button>
            <button
              type="button"
              onClick={() => setConfirmLogout(true)}
              title="Se déconnecter"
              className="px-5 py-2.5 rounded-xl border border-slate-300 text-xs font-bold text-[#071F49] hover:bg-slate-50"
            >
              Déconnexion
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="app-theme-scope min-h-screen flex bg-[#F3F6FB] dark:bg-[#0B1220] text-[#071F49] dark:text-slate-100 transition-colors duration-200">
      {/* Standalone Super Admin Sidebar */}
      <aside className="hidden lg:flex w-[255px] shrink-0 flex-col bg-[#071F49] text-white sticky top-0 h-dvh max-h-dvh overflow-hidden">
        <div className="h-16 px-4 flex items-center gap-2.5 border-b border-white/10 shrink-0">
          <img
            src={POS_TECH_LOGO_SRC}
            alt="POS_TECH"
            className="w-9 h-9 rounded-xl bg-white p-1 object-contain shrink-0"
          />
          <div className="min-w-0">
            <div className="text-sm font-extrabold tracking-tight text-white">POS_TECH SaaS</div>
            <div className="text-[10px] font-bold uppercase tracking-wider text-[#38BDF8]">
              Super Admin Central
            </div>
          </div>
        </div>

        <nav className="sidebar-scrollbar flex-1 min-h-0 p-3 pb-10 space-y-1 overflow-y-auto overscroll-contain">
          {[
            { id: 'overview', label: 'Vue Plateforme', icon: Activity, title: 'Indicateurs SaaS globaux et essais récents' },
            { id: 'tenants', label: 'Entreprises & Licences', icon: Building2, title: 'Gérer toutes les entreprises inscrites, essais 7j et suspensions' },
            { id: 'accounts', label: 'Comptes Utilisateurs', icon: Users, title: 'Suspendre ou réactiver les comptes créés (hors Super Admin)' },
            { id: 'billing', label: 'Facturation SaaS', icon: Receipt, title: 'Factures SaaS, encaissements licences et revenus plateforme' },
            { id: 'plans', label: 'Plans & Tarifs Publics', icon: Crown, title: 'Configurer les formules Starter, Business et Premium' },
            { id: 'trial_security', label: 'Protection des essais', icon: ShieldCheck, title: 'Sécurité SaaS : anti-abus, scores de risque, exceptions et audit des essais gratuits' },
            { id: 'security', label: 'Sécurité & Maintenance', icon: Lock, title: 'Outils plateforme, purge démo et état cloud' },
          ].map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            const suspendedAccountsCount = profiles.filter(
              (p) => p.is_suspended && !p.is_platform_super_admin && !isPlatformSuperAdminEmail(p.email)
            ).length;
            return (
              <button
                key={item.id}
                type="button"
                title={item.title}
                onClick={() => setTab(item.id as SuperAdminTab)}
                className={`w-full flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl text-[13.5px] font-semibold transition-colors ${
                  active
                    ? 'bg-[#0875F9] text-white shadow-md shadow-blue-950/40'
                    : 'text-blue-100/85 hover:bg-white/10 hover:text-white'
                }`}
              >
                <span className="flex items-center gap-3 min-w-0">
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </span>
                {item.id === 'tenants' && stats.pendingApprovalCount > 0 && (
                  <span className="px-1.5 py-0.5 rounded-md bg-amber-400 text-[#071F49] text-[10px] font-extrabold tabular-nums">
                    {stats.pendingApprovalCount}
                  </span>
                )}
                {item.id === 'accounts' && suspendedAccountsCount > 0 && (
                  <span className="px-1.5 py-0.5 rounded-md bg-red-500 text-white text-[10px] font-extrabold tabular-nums">
                    {suspendedAccountsCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="p-3.5 border-t border-white/10 space-y-2">
          <button
            type="button"
            onClick={() => navigateTo('/app')}
            title="Basculer vers l'espace de gestion POS d'une entreprise"
            className="w-full flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl bg-white/10 hover:bg-white/15 text-xs font-bold text-white"
          >
            <ArrowLeft className="w-4 h-4" />
            Espace Commerce (/app)
          </button>
          <button
            type="button"
            onClick={() => navigateTo('/')}
            title="Ouvrir la page d'accueil publique POS_TECH"
            className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-xl border border-white/15 hover:bg-white/5 text-xs font-semibold text-blue-100"
          >
            <Globe className="w-4 h-4" />
            Site Public (/)
          </button>
        </div>
      </aside>

      {/* Main Executive Workspace */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="sticky top-0 z-20 h-16 bg-white border-b border-slate-200/80 px-4 lg:px-6 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-[#7042DB]/10 text-[#7042DB] flex items-center justify-center shrink-0">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h1 className="text-sm sm:text-base font-extrabold text-[#071F49] truncate">
                Administration Centrale POS_TECH (3e Espace SaaS)
              </h1>
              <p className="text-[11px] text-slate-500 truncate">
                Connecté en tant que <span className="font-bold text-[#071F49]">{user?.full_name}</span> ({user?.email})
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {/* Notification Bell Icon Super Admin */}
            <div ref={notifPopoverRef} className="relative">
              <button
                type="button"
                onClick={() => setNotifPopoverOpen((v) => !v)}
                title="Notifications d'approbation et e-mails"
                aria-label="Notifications Super Admin"
                className="relative p-2 rounded-xl border border-slate-200 text-[#071F49] hover:bg-slate-50 transition-colors"
              >
                <Bell className="w-4 h-4" />
                {unreadBellCount > 0 && (
                  <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-[#EF4444] text-white text-[10px] font-extrabold flex items-center justify-center tabular-nums shadow-xs">
                    {unreadBellCount}
                  </span>
                )}
              </button>

              {notifPopoverOpen && (
                <div className="absolute right-0 mt-2 w-[min(24rem,calc(100vw-1.5rem))] bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden z-40">
                  <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between gap-2 bg-slate-50/70">
                    <div className="flex items-center gap-2">
                      <Bell className="w-4 h-4 text-[#0875F9]" />
                      <span className="text-xs font-extrabold text-[#071F49]">
                        Notifications d&apos;approbation
                      </span>
                    </div>
                    {unreadBellCount > 0 && (
                      <button
                        type="button"
                        onClick={handleMarkAllSuperAdminNotifsRead}
                        className="text-[11px] font-bold text-[#0875F9] hover:underline"
                      >
                        Tout marquer lu
                      </button>
                    )}
                  </div>

                  <div className="max-h-96 overflow-y-auto divide-y divide-slate-100">
                    {bellNotifications.length === 0 ? (
                      <div className="p-6 text-center text-xs text-slate-400">
                        Aucune notification d&apos;approbation pour le moment.
                      </div>
                    ) : (
                      bellNotifications.slice(0, 15).map((n) => {
                        const targetId = n.target_tenant_id;
                        const targetTenant = targetId
                          ? tenants.find((t) => t.id === targetId)
                          : undefined;
                        const targetSub = targetId
                          ? subscriptions.find((s) => s.tenant_id === targetId)
                          : undefined;
                        const isPendingTenant = targetTenant?.status === 'pending_approval';
                        const isVirtual = n.id.startsWith('virtual-req-');
                        const emailType: ApprovalEmailType =
                          n.category === 'approval_active' ? 'approval_active' : 'approval_request';

                        return (
                          <div
                            key={n.id}
                            onClick={() => {
                              if (!isVirtual && !n.is_read) {
                                db.notifications.update(n.id, { is_read: true });
                              }
                            }}
                            className={`px-4 py-3 space-y-2 transition-colors ${
                              !n.is_read ? 'bg-amber-50/50' : 'hover:bg-slate-50/80'
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[10px] font-extrabold uppercase shrink-0 ${
                                    n.category === 'approval_active'
                                      ? 'bg-emerald-100 text-[#047857]'
                                      : 'bg-amber-100 text-[#B45309]'
                                  }`}
                                >
                                  {n.category === 'approval_active' ? 'Actif' : 'Demande'}
                                </span>
                                <p className="text-xs font-bold text-[#071F49] truncate">
                                  {n.title}
                                </p>
                              </div>
                              <span className="text-[10px] text-slate-400 shrink-0">
                                {formatRelativeTime(n.created_at)}
                              </span>
                            </div>

                            <p className="text-[11px] text-slate-600 leading-relaxed">
                              {n.message}
                            </p>

                            {targetId && (
                              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                                {isPendingTenant && targetTenant && (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setNotifPopoverOpen(false);
                                      setLicenseActionTarget({
                                        tenantId: targetTenant.id,
                                        tenantName: targetTenant.name,
                                        action: 'approve_plan',
                                        planOverride: (
                                          targetSub?.plan ||
                                          targetTenant.requested_plan ||
                                          'starter'
                                        ) as SubscriptionPlan,
                                      });
                                    }}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#10B981] hover:bg-[#059669] text-white text-[11px] font-bold"
                                  >
                                    <CheckCircle2 className="w-3 h-3" /> Approuver
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setNotifPopoverOpen(false);
                                    openEmailForTenant(targetId, emailType);
                                  }}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-[#071F49] text-[11px] font-bold"
                                >
                                  <Mail className="w-3 h-3 text-[#0875F9]" /> Aperçu e-mail
                                </button>
                              </div>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={toggleTheme}
              title={isDark ? 'Passer en mode clair' : 'Passer en mode sombre'}
              aria-label={isDark ? 'Passer en mode clair' : 'Passer en mode sombre'}
              aria-pressed={isDark}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-600 bg-slate-100 dark:bg-[#1D2D49] text-xs font-bold text-[#071F49] dark:text-slate-100 hover:bg-slate-200/80 dark:hover:bg-[#243656]"
            >
              {isDark ? (
                <Sun className="w-4 h-4 text-amber-400 shrink-0" />
              ) : (
                <Moon className="w-4 h-4 text-[#0875F9] shrink-0" />
              )}
              <span className="hidden sm:inline">{isDark ? 'Mode clair' : 'Mode sombre'}</span>
            </button>

            <button
              type="button"
              onClick={handleRefreshPlatform}
              disabled={syncingAll}
              title="Actualiser la liste des entreprises et licences depuis Supabase"
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 text-xs font-bold text-[#071F49] hover:bg-slate-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 text-[#0875F9] ${syncingAll ? 'animate-spin' : ''}`} />
              <span className="hidden sm:inline">Actualiser</span>
            </button>
            <button
              type="button"
              onClick={() => navigateTo('/app')}
              title="Accéder au tableau de bord opérationnel POS"
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-[#071F49] hover:bg-[#0B2A63] text-white text-xs font-bold"
            >
              <Play className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Ouvrir POS</span>
            </button>
            <button
              type="button"
              onClick={() => setConfirmLogout(true)}
              title="Fermer la session Super Admin"
              className="p-2 rounded-xl border border-red-200 text-[#EF4444] hover:bg-red-50"
              aria-label="Déconnexion"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </header>

        {/* Mobile Tab Switcher */}
        <div className="lg:hidden bg-white border-b border-slate-200 px-4 py-2 flex gap-1.5 overflow-x-auto">
          {[
            { id: 'overview', label: 'Vue Plateforme' },
            { id: 'tenants', label: 'Entreprises' },
            { id: 'accounts', label: 'Comptes' },
            { id: 'billing', label: 'Facturation' },
            { id: 'plans', label: 'Plans Publics' },
            { id: 'trial_security', label: 'Protection essais' },
            { id: 'security', label: 'Maintenance' },
          ].map((item) => (
            <button
              key={item.id}
              type="button"
              title={`Afficher ${item.label}`}
              onClick={() => setTab(item.id as SuperAdminTab)}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap ${
                tab === item.id ? 'bg-[#0875F9] text-white' : 'bg-slate-100 text-slate-600'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <main className="flex-1 p-4 lg:p-6 max-w-[1440px] w-full mx-auto space-y-6">
          {tab === 'overview' && (
            <div className="space-y-6">
              {pendingApprovalRows.length > 0 && (
                <div className="bg-amber-50/90 rounded-2xl border border-amber-300 p-5 shadow-xs space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <div className="w-9 h-9 rounded-xl bg-amber-500 text-white flex items-center justify-center shrink-0">
                        <Clock className="w-5 h-5" />
                      </div>
                      <div>
                        <h2 className="text-sm font-extrabold text-[#071F49]">
                          Demandes en attente de vérification &amp; d&apos;approbation ({pendingApprovalRows.length})
                        </h2>
                        <p className="text-xs text-amber-900/80">
                          Vérifiez la formule choisie dans les tarifs puis approuvez l&apos;accès pour débloquer l&apos;espace vierge du client.
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setStatusFilter('pending_approval');
                        setTab('tenants');
                      }}
                      className="px-3 py-1.5 rounded-xl bg-white border border-amber-300 text-xs font-bold text-[#071F49] hover:bg-amber-100/50"
                    >
                      Voir la file d&apos;attente
                    </button>
                  </div>

                  <div className="overflow-x-auto bg-white rounded-xl border border-amber-200/80">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-amber-50/70 border-b border-amber-200/80 text-slate-600 font-bold">
                        <tr>
                          <th className="py-2.5 px-3">Entreprise / Demandeur</th>
                          <th className="py-2.5 px-3">Plan choisi</th>
                          <th className="py-2.5 px-3">Note / Référence</th>
                          <th className="py-2.5 px-3 text-right">Décision Super Admin</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {pendingApprovalRows.map(({ tenant, sub }) => {
                          const reqPlan = (sub?.plan || tenant.requested_plan || 'starter') as SubscriptionPlan;
                          return (
                            <tr key={tenant.id} className="hover:bg-amber-50/30">
                              <td className="py-3 px-3">
                                <p className="font-bold text-[#071F49]">{tenant.name}</p>
                                <p className="text-[11px] text-slate-500">
                                  {tenant.owner_name ? `${tenant.owner_name} · ` : ''}
                                  {tenant.email}
                                </p>
                              </td>
                              <td className="py-3 px-3">
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-blue-50 text-[#0875F9] font-extrabold uppercase">
                                  <Crown className="w-3 h-3 text-[#F59E0B]" />
                                  {reqPlan}
                                </span>
                              </td>
                              <td className="py-3 px-3 text-[11px] text-slate-600 max-w-[260px] truncate">
                                {tenant.approval_note || `Créée ${formatDateTime(tenant.created_at)}`}
                              </td>
                              <td className="py-3 px-3 text-right space-x-1.5">
                                <button
                                  type="button"
                                  onClick={() => openEmailForTenant(tenant.id, 'approval_request')}
                                  title="Voir ou envoyer l'e-mail de demande d'approbation"
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-amber-200 bg-amber-50 text-[#B45309] font-bold hover:bg-amber-100"
                                >
                                  <Mail className="w-3.5 h-3.5" /> E-mail
                                </button>
                                <button
                                  type="button"
                                  disabled={busyTenantId === tenant.id}
                                  onClick={() =>
                                    setLicenseActionTarget({
                                      tenantId: tenant.id,
                                      tenantName: tenant.name,
                                      action: 'approve_plan',
                                      planOverride: reqPlan,
                                    })
                                  }
                                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#10B981] hover:bg-[#059669] text-white font-bold"
                                >
                                  <CheckCircle2 className="w-3.5 h-3.5" /> Approuver ({reqPlan.toUpperCase()})
                                </button>
                                <button
                                  type="button"
                                  disabled={busyTenantId === tenant.id}
                                  onClick={() =>
                                    setLicenseActionTarget({
                                      tenantId: tenant.id,
                                      tenantName: tenant.name,
                                      action: 'suspend',
                                    })
                                  }
                                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-red-50 text-[#EF4444] font-bold hover:bg-red-100"
                                >
                                  <Ban className="w-3.5 h-3.5" /> Refuser
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
                <div className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-xs">
                  <p className="text-xs font-semibold text-slate-500">Entreprises inscrites</p>
                  <p className="text-2xl font-extrabold text-[#071F49] mt-1 tabular-nums">{stats.total}</p>
                  <p className="text-[11px] text-slate-400 mt-1">{stats.usersCount} profil(s) enregistré(s)</p>
                </div>
                <div className="bg-white rounded-2xl border border-amber-200/80 p-5 shadow-xs">
                  <p className="text-xs font-semibold text-slate-500">En attente d&apos;approbation</p>
                  <p className="text-2xl font-extrabold text-[#D97706] mt-1 tabular-nums">{stats.pendingApprovalCount}</p>
                  <p className="text-[11px] text-slate-400 mt-1">À vérifier et valider</p>
                </div>
                <div className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-xs">
                  <p className="text-xs font-semibold text-slate-500">Licences actives</p>
                  <p className="text-2xl font-extrabold text-[#10B981] mt-1 tabular-nums">{stats.activeCount}</p>
                  <p className="text-[11px] text-slate-400 mt-1">Abonnements validés</p>
                </div>
                <div className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-xs">
                  <p className="text-xs font-semibold text-slate-500">Essais 7 jours en cours</p>
                  <p className="text-2xl font-extrabold text-[#0875F9] mt-1 tabular-nums">{stats.trialActiveCount}</p>
                  <p className="text-[11px] text-slate-400 mt-1">Périodes d&apos;évaluation actives</p>
                </div>
                <div className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-xs">
                  <p className="text-xs font-semibold text-slate-500">Expirées / Suspendues</p>
                  <p className="text-2xl font-extrabold text-[#EF4444] mt-1 tabular-nums">{stats.expiredOrSuspended}</p>
                  <p className="text-[11px] text-slate-400 mt-1">Nécessitent activation ou relance</p>
                </div>
              </div>

              <div className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-xs space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-extrabold text-[#071F49]">
                      Entreprises récentes &amp; Suivi des approbations
                    </h2>
                    <p className="text-xs text-slate-500">
                      Approuvez les nouvelles demandes, activez une licence annuelle ou inspectez un espace client en un clic.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setTab('tenants')}
                    title="Ouvrir l'annuaire complet des entreprises"
                    className="px-3.5 py-2 rounded-xl bg-[#0875F9] text-white text-xs font-bold hover:bg-[#0662D4]"
                  >
                    Gérer toutes les entreprises
                  </button>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold">
                      <tr>
                        <th className="py-2.5 px-3">Entreprise</th>
                        <th className="py-2.5 px-3">Email</th>
                        <th className="py-2.5 px-3">Formule</th>
                        <th className="py-2.5 px-3">Statut / Échéance</th>
                        <th className="py-2.5 px-3 text-right">Actions rapides</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {tenantRows.slice(0, 8).map(({ tenant, sub, evalTrial }) => (
                        <tr key={tenant.id} className="hover:bg-slate-50/70">
                          <td className="py-3 px-3 font-bold text-[#071F49]">{tenant.name}</td>
                          <td className="py-3 px-3 text-slate-600">{tenant.email}</td>
                          <td className="py-3 px-3 uppercase font-bold text-[#0875F9]">{sub?.plan || tenant.requested_plan || 'starter'}</td>
                          <td className="py-3 px-3">
                            {tenant.status === 'pending_approval' ? (
                              <span className="px-2 py-0.5 rounded-md bg-amber-50 text-[#D97706] font-bold">
                                En attente d&apos;approbation
                              </span>
                            ) : tenant.status === 'suspended' ? (
                              <span className="px-2 py-0.5 rounded-md bg-red-50 text-[#EF4444] font-bold">Suspendu</span>
                            ) : evalTrial.isTrial ? (
                              <span
                                className={`px-2 py-0.5 rounded-md font-bold ${
                                  evalTrial.isExpired
                                    ? 'bg-red-50 text-[#EF4444]'
                                    : 'bg-amber-50 text-[#D97706]'
                                }`}
                              >
                                {evalTrial.isExpired ? 'Essai expiré' : `Essai J-${evalTrial.daysRemaining}`}
                              </span>
                            ) : (
                              <span className="px-2 py-0.5 rounded-md bg-emerald-50 text-[#10B981] font-bold">
                                Actif
                              </span>
                            )}
                          </td>
                          <td className="py-3 px-3 text-right space-x-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                switchTenant(tenant.id);
                                navigateTo('/app');
                              }}
                              title={`Inspecter l'espace POS de ${tenant.name}`}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 text-[#071F49] font-bold hover:bg-slate-100"
                            >
                              <Play className="w-3 h-3" /> Ouvrir
                            </button>
                            {tenant.status === 'pending_approval' ? (
                              <button
                                type="button"
                                onClick={() =>
                                  setLicenseActionTarget({
                                    tenantId: tenant.id,
                                    tenantName: tenant.name,
                                    action: 'approve_plan',
                                    planOverride: (sub?.plan || tenant.requested_plan || 'starter') as SubscriptionPlan,
                                  })
                                }
                                title={`Vérifier et approuver l'accès de ${tenant.name}`}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#10B981] text-white font-bold hover:bg-[#059669]"
                              >
                                <CheckCircle2 className="w-3 h-3" /> Approuver
                              </button>
                            ) : (tenant.status === 'trial' || evalTrial.isTrial) && (
                              <button
                                type="button"
                                onClick={() =>
                                  setLicenseActionTarget({
                                    tenantId: tenant.id,
                                    tenantName: tenant.name,
                                    action: 'activate_year',
                                  })
                                }
                                title={`Activer 1 an pour ${tenant.name}`}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-50 text-[#10B981] font-bold hover:bg-emerald-100"
                              >
                                <CheckCircle2 className="w-3 h-3" /> Activer 1 an
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {tab === 'tenants' && (
            <div className="bg-white rounded-2xl border border-slate-200/80 overflow-hidden shadow-xs">
              <div className="p-5 border-b border-slate-100 flex flex-col md:flex-row md:items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-extrabold text-[#071F49]">
                    Gestion des Entreprises, Licences &amp; Essais Gratuits
                  </h2>
                  <p className="text-xs text-slate-500">
                    Chaque entreprise possède une clé de licence, un essai sécurisé de 7 jours ou un abonnement annuel.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      placeholder="Nom, email, licence, ville..."
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      className="pl-8 pr-3 py-1.5 rounded-xl border border-slate-300 text-xs w-56"
                    />
                  </div>
                  <select
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value as TenantFilter)}
                    className="rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-bold text-[#071F49]"
                  >
                    <option value="all">Tous les statuts</option>
                    <option value="pending_approval">En attente d&apos;approbation</option>
                    <option value="active">Actives</option>
                    <option value="trial">En essai 7j</option>
                    <option value="expired">Essai expiré</option>
                    <option value="suspended">Suspendues</option>
                  </select>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold">
                    <tr>
                      <th className="py-3 px-4">Entreprise</th>
                      <th className="py-3 px-4">Clé de licence</th>
                      <th className="py-3 px-4">Plan SaaS</th>
                      <th className="py-3 px-4">Quotas SaaS</th>
                      <th className="py-3 px-4">Statut / Expiration</th>
                      <th className="py-3 px-4 text-right">Ventes</th>
                      <th className="py-3 px-4 text-right">Actions Super Admin</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredTenants.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="py-10 text-center text-slate-400">
                          Aucune entreprise ne correspond à ce filtre.
                        </td>
                      </tr>
                    ) : (
                      filteredTenants.map(({ tenant, sub, evalTrial, tenantSalesCount, storesCount, usersCount, productsCount, maxStores, maxUsers, maxProducts }) => (
                        <tr key={tenant.id} className="hover:bg-slate-50/70">
                          <td className="py-3 px-4">
                            <p className="font-bold text-[#071F49]">{tenant.name}</p>
                            <p className="text-[11px] text-slate-500">{tenant.email}</p>
                            <p className="text-[10px] text-slate-400">
                              {tenant.city} · Créée {formatDateTime(tenant.created_at)}
                            </p>
                          </td>
                          <td className="py-3 px-4 font-mono text-[11px] text-slate-600">
                            {tenant.license_key}
                          </td>
                          <td className="py-3 px-4">
                            {sub && (
                              <div className="flex items-center gap-1.5">
                                <Crown className="w-3.5 h-3.5 text-[#F59E0B]" />
                                <select
                                  value={sub.plan}
                                  disabled={busyTenantId === tenant.id}
                                  onChange={(e) =>
                                    handlePlanChange(tenant.id, sub.id, e.target.value as SubscriptionPlan)
                                  }
                                  className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-bold uppercase"
                                >
                                  <option value="starter">Starter</option>
                                  <option value="business">Business</option>
                                  <option value="pro">Pro</option>
                                  <option value="premium">Premium</option>
                                  <option value="enterprise">Enterprise</option>
                                </select>
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-4 text-[11px] text-slate-600 tabular-nums space-y-0.5">
                            <div>
                              Magasins : <strong>{storesCount}</strong> / {maxStores && maxStores < 9000 ? maxStores : '∞'}
                            </div>
                            <div>
                              Utilisateurs : <strong>{usersCount}</strong> / {maxUsers && maxUsers < 9000 ? maxUsers : '∞'}
                            </div>
                            <div>
                              Produits : <strong>{productsCount}</strong> / {maxProducts && maxProducts < 900000 ? maxProducts : '∞'}
                            </div>
                          </td>
                          <td className="py-3 px-4">
                            {tenant.status === 'pending_approval' ? (
                              <div className="space-y-0.5">
                                <span className="inline-block px-2 py-0.5 rounded-md font-bold bg-amber-50 text-[#D97706]">
                                  En attente d&apos;approbation
                                </span>
                                {tenant.approval_note && (
                                  <p className="text-[10px] text-slate-500 max-w-[180px] truncate" title={tenant.approval_note}>
                                    Note : {tenant.approval_note}
                                  </p>
                                )}
                              </div>
                            ) : tenant.status === 'suspended' ? (
                              <span className="px-2 py-0.5 rounded-md font-bold bg-red-50 text-[#EF4444]">
                                Suspendu
                              </span>
                            ) : evalTrial.isTrial ? (
                              <div className="space-y-0.5">
                                <span
                                  className={`inline-block px-2 py-0.5 rounded-md font-bold ${
                                    evalTrial.isExpired
                                      ? 'bg-red-50 text-[#EF4444]'
                                      : 'bg-amber-50 text-[#D97706]'
                                  }`}
                                >
                                  {evalTrial.isExpired
                                    ? 'Essai 7j expiré'
                                    : `Essai gratuit · J-${evalTrial.daysRemaining}`}
                                </span>
                                {evalTrial.trialEndsAtIso && (
                                  <p className="text-[10px] text-slate-400">
                                    Fin : {formatDateTime(evalTrial.trialEndsAtIso)}
                                  </p>
                                )}
                              </div>
                            ) : (
                              <div className="space-y-0.5">
                                <span className="inline-block px-2 py-0.5 rounded-md font-bold bg-emerald-50 text-[#10B981]">
                                  Licence active
                                </span>
                                {sub?.expires_at && (
                                  <p className="text-[10px] text-slate-400">
                                    Exp. {formatDateTime(sub.expires_at)}
                                  </p>
                                )}
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-4 text-right tabular-nums font-bold text-[#071F49]">
                            {tenantSalesCount}
                          </td>
                          <td className="py-3 px-4 text-right">
                            <div className="inline-flex flex-wrap justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => {
                                  switchTenant(tenant.id);
                                  navigateTo('/app');
                                }}
                                title={`Entrer dans l'espace POS de ${tenant.name}`}
                                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg font-bold ${
                                  tenant.id === activeTenantId
                                    ? 'bg-blue-50 text-[#0875F9]'
                                    : 'border border-slate-200 text-[#071F49] hover:bg-slate-100'
                                }`}
                              >
                                <Play className="w-3 h-3" />
                                {tenant.id === activeTenantId ? 'Espace actif' : 'Ouvrir'}
                              </button>
                              {tenant.status === 'pending_approval' && (
                                <button
                                  type="button"
                                  disabled={busyTenantId === tenant.id}
                                  onClick={() =>
                                    setLicenseActionTarget({
                                      tenantId: tenant.id,
                                      tenantName: tenant.name,
                                      action: 'approve_plan',
                                      planOverride: (sub?.plan || tenant.requested_plan || 'starter') as SubscriptionPlan,
                                    })
                                  }
                                  title={`Vérifier et approuver l'accès de ${tenant.name}`}
                                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#10B981] text-white font-bold hover:bg-[#059669]"
                                >
                                  <CheckCircle2 className="w-3 h-3" /> Approuver
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() =>
                                  openEmailForTenant(
                                    tenant.id,
                                    tenant.status === 'pending_approval' ? 'approval_request' : 'approval_active'
                                  )
                                }
                                title={`Aperçu & envoi de l'e-mail professionnel pour ${tenant.name}`}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-100 text-[#071F49] font-bold hover:bg-slate-200"
                              >
                                <Mail className="w-3 h-3 text-[#0875F9]" /> E-mail
                              </button>
                              <button
                                type="button"
                                disabled={busyTenantId === tenant.id}
                                onClick={() =>
                                  setLicenseActionTarget({
                                    tenantId: tenant.id,
                                    tenantName: tenant.name,
                                    action: 'activate_year',
                                  })
                                }
                                title={`Activer une licence complète 1 an pour ${tenant.name}`}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-50 text-[#10B981] font-bold hover:bg-emerald-100"
                              >
                                <CheckCircle2 className="w-3 h-3" /> +1 an
                              </button>
                              <button
                                type="button"
                                onClick={() => openCreateInvoiceModal(tenant.id)}
                                title={`Créer une facture d'abonnement pour ${tenant.name}`}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-50 text-[#7042DB] font-bold hover:bg-indigo-100"
                              >
                                <Receipt className="w-3 h-3" /> Facturer
                              </button>
                              <button
                                type="button"
                                disabled={busyTenantId === tenant.id}
                                onClick={() =>
                                  setLicenseActionTarget({
                                    tenantId: tenant.id,
                                    tenantName: tenant.name,
                                    action: 'extend_trial_7d',
                                  })
                                }
                                title={`Accorder un nouvel essai de 7 jours à ${tenant.name}`}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-50 text-[#D97706] font-bold hover:bg-amber-100"
                              >
                                <CalendarPlus className="w-3 h-3" /> +7j essai
                              </button>
                              {!isPlatformSuperAdminEmail(tenant.email) &&
                                tenant.id !== '11111111-1111-4111-8111-111111111111' &&
                                tenant.owner_user_id !== user?.id && (
                                tenant.status === 'suspended' ? (
                                  <button
                                    type="button"
                                    disabled={busyTenantId === tenant.id}
                                    onClick={() =>
                                      setLicenseActionTarget({
                                        tenantId: tenant.id,
                                        tenantName: tenant.name,
                                        action: 'reactivate',
                                      })
                                    }
                                    title={`Réactiver l'entreprise ${tenant.name}`}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-blue-50 text-[#0875F9] font-bold hover:bg-blue-100"
                                  >
                                    <CheckCircle2 className="w-3 h-3" /> Réactiver
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    disabled={busyTenantId === tenant.id}
                                    onClick={() =>
                                      setLicenseActionTarget({
                                        tenantId: tenant.id,
                                        tenantName: tenant.name,
                                        action: 'suspend',
                                      })
                                    }
                                    title={`Suspendre l'accès de ${tenant.name}`}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-red-50 text-[#EF4444] font-bold hover:bg-red-100"
                                  >
                                    <Ban className="w-3 h-3" /> Suspendre
                                  </button>
                                )
                              )}
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {tab === 'accounts' && (() => {
            const q = accountSearch.trim().toLowerCase();
            const filteredProfiles = profiles.filter((p) => {
              const matchesSearch =
                !q ||
                (p.full_name || '').toLowerCase().includes(q) ||
                (p.email || '').toLowerCase().includes(q);
              if (!matchesSearch) return false;
              const isSuspended = Boolean(p.is_suspended);
              if (accountFilter === 'active') return !isSuspended;
              if (accountFilter === 'suspended') return isSuspended;
              return true;
            });

            return (
              <div className="bg-white rounded-2xl border border-slate-200/80 overflow-hidden shadow-xs">
                <div className="p-5 border-b border-slate-100 flex flex-col md:flex-row md:items-center justify-between gap-3">
                  <div>
                    <h2 className="text-base font-extrabold text-[#071F49]">
                      Comptes Utilisateurs Créés &amp; Contrôle d&apos;Accès
                    </h2>
                    <p className="text-xs text-slate-500">
                      Suspendez ou réactivez n&apos;importe quel compte inscrit. Le compte Super Admin central est protégé et ne peut jamais être suspendu.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        placeholder="Nom ou e-mail..."
                        value={accountSearch}
                        onChange={(e) => setAccountSearch(e.target.value)}
                        className="pl-8 pr-3 py-1.5 rounded-xl border border-slate-300 text-xs w-56"
                      />
                    </div>
                    <select
                      value={accountFilter}
                      onChange={(e) => setAccountFilter(e.target.value as AccountFilter)}
                      className="rounded-xl border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-bold text-[#071F49]"
                    >
                      <option value="all">Tous les comptes ({profiles.length})</option>
                      <option value="active">Actifs</option>
                      <option value="suspended">Suspendus</option>
                    </select>
                  </div>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold">
                      <tr>
                        <th className="py-3 px-4">Compte utilisateur</th>
                        <th className="py-3 px-4">Entreprises associées</th>
                        <th className="py-3 px-4">Inscription</th>
                        <th className="py-3 px-4">Statut</th>
                        <th className="py-3 px-4 text-right">Action Super Admin</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filteredProfiles.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="py-10 text-center text-slate-400">
                            Aucun compte utilisateur trouvé.
                          </td>
                        </tr>
                      ) : (
                        filteredProfiles.map((p) => {
                          const isSuperAccount =
                            Boolean(p.is_platform_super_admin) ||
                            isPlatformSuperAdminEmail(p.email) ||
                            p.id === user?.id;
                          const linkedTenantIds = tenantUsers
                            .filter((tu) => tu.user_id === p.id)
                            .map((tu) => tu.tenant_id);
                          const linkedTenants = tenants.filter((t) => linkedTenantIds.includes(t.id));

                          return (
                            <tr key={p.id} className="hover:bg-slate-50/70">
                              <td className="py-3 px-4">
                                <div className="flex items-center gap-2.5">
                                  {p.avatar_url ? (
                                    <img
                                      src={p.avatar_url}
                                      alt={p.full_name}
                                      referrerPolicy="no-referrer"
                                      className="w-8 h-8 rounded-full object-cover border border-slate-200 shrink-0"
                                    />
                                  ) : (
                                    <div className="w-8 h-8 rounded-full bg-[#0875F9]/10 text-[#0875F9] font-bold text-xs flex items-center justify-center shrink-0">
                                      {(p.full_name || p.email || 'U').slice(0, 2).toUpperCase()}
                                    </div>
                                  )}
                                  <div className="min-w-0">
                                    <p className="font-bold text-[#071F49]">{p.full_name || 'Utilisateur'}</p>
                                    <p className="text-[11px] text-slate-500">{p.email}</p>
                                  </div>
                                </div>
                              </td>
                              <td className="py-3 px-4">
                                {linkedTenants.length === 0 ? (
                                  <span className="text-slate-400 italic">Aucune entreprise (espace vierge)</span>
                                ) : (
                                  <div className="flex flex-wrap gap-1">
                                    {linkedTenants.map((lt) => (
                                      <span
                                        key={lt.id}
                                        className="px-2 py-0.5 rounded-md bg-slate-100 text-[#071F49] font-semibold text-[11px]"
                                      >
                                        {lt.name}
                                      </span>
                                    ))}
                                  </div>
                                )}
                              </td>
                              <td className="py-3 px-4 text-slate-500">
                                {formatDateTime(p.created_at)}
                              </td>
                              <td className="py-3 px-4">
                                {isSuperAccount ? (
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#7042DB]/10 text-[#7042DB] font-bold">
                                    <ShieldCheck className="w-3 h-3" /> Super Admin
                                  </span>
                                ) : p.is_suspended ? (
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-red-50 text-[#EF4444] font-bold">
                                    <Ban className="w-3 h-3" /> Suspendu
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 text-[#10B981] font-bold">
                                    <CheckCircle2 className="w-3 h-3" /> Actif
                                  </span>
                                )}
                              </td>
                              <td className="py-3 px-4 text-right">
                                {isSuperAccount ? (
                                  <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-100 text-slate-500 font-bold text-[11px]">
                                    <Lock className="w-3 h-3" /> Compte protégé
                                  </span>
                                ) : p.is_suspended ? (
                                  <button
                                    type="button"
                                    disabled={busyProfileId === p.id}
                                    onClick={() =>
                                      setProfileSuspensionTarget({ profile: p, suspend: false })
                                    }
                                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-blue-50 text-[#0875F9] font-bold hover:bg-blue-100"
                                  >
                                    <CheckCircle2 className="w-3.5 h-3.5" /> Réactiver le compte
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    disabled={busyProfileId === p.id}
                                    onClick={() =>
                                      setProfileSuspensionTarget({ profile: p, suspend: true })
                                    }
                                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-red-50 text-[#EF4444] font-bold hover:bg-red-100"
                                  >
                                    <Ban className="w-3.5 h-3.5" /> Suspendre le compte
                                  </button>
                                )}
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })()}

          {tab === 'billing' && (
            <div className="space-y-5">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-xs">
                  <p className="text-xs font-semibold text-slate-500">Revenus SaaS encaissés</p>
                  <p className="text-2xl font-extrabold text-[#10B981] mt-1 tabular-nums">
                    {formatCurrency(
                      saasInvoices
                        .filter((i) => i.status === 'paid')
                        .reduce((s, i) => s + Number(i.amount || 0), 0),
                      'USD'
                    )}
                  </p>
                  <p className="text-[11px] text-slate-400 mt-1">
                    {saasInvoices.filter((i) => i.status === 'paid').length} facture(s) réglée(s)
                  </p>
                </div>
                <div className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-xs">
                  <p className="text-xs font-semibold text-slate-500">En attente d&apos;encaissement</p>
                  <p className="text-2xl font-extrabold text-[#F59E0B] mt-1 tabular-nums">
                    {formatCurrency(
                      saasInvoices
                        .filter((i) => i.status === 'pending' || i.status === 'overdue')
                        .reduce((s, i) => s + Number(i.amount || 0), 0),
                      'USD'
                    )}
                  </p>
                  <p className="text-[11px] text-slate-400 mt-1">
                    {saasInvoices.filter((i) => i.status === 'pending' || i.status === 'overdue').length} facture(s) ouverte(s)
                  </p>
                </div>
                <div className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-xs">
                  <p className="text-xs font-semibold text-slate-500">MRR théorique licences actives</p>
                  <p className="text-2xl font-extrabold text-[#0875F9] mt-1 tabular-nums">
                    {formatCurrency(stats.mrr, 'USD')}
                  </p>
                  <p className="text-[11px] text-slate-400 mt-1">Basé sur {stats.activeCount} licence(s) active(s)</p>
                </div>
              </div>

              <div className="bg-white rounded-2xl border border-slate-200/80 overflow-hidden shadow-xs">
                <div className="p-5 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-base font-extrabold text-[#071F49]">
                      Factures d&apos;Abonnements &amp; Licences SaaS
                    </h2>
                    <p className="text-xs text-slate-500">
                      Émettez des factures sécurisées avec QR code, encaissez et activez automatiquement les licences.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => openCreateInvoiceModal()}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#0875F9] hover:bg-[#0662D4] text-white text-xs font-bold"
                  >
                    <Plus className="w-4 h-4" /> Nouvelle facture SaaS
                  </button>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold">
                      <tr>
                        <th className="py-3 px-4">N° Facture</th>
                        <th className="py-3 px-4">Entreprise</th>
                        <th className="py-3 px-4">Formule / Période</th>
                        <th className="py-3 px-4 text-right">Montant</th>
                        <th className="py-3 px-4">Statut</th>
                        <th className="py-3 px-4 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {saasInvoices.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="py-10 text-center text-slate-400">
                            Aucune facture SaaS émise pour le moment.
                          </td>
                        </tr>
                      ) : (
                        saasInvoices.map((inv: SaasInvoice) => {
                          const targetTenant = tenants.find((t) => t.id === inv.tenant_id);
                          return (
                            <tr key={inv.id} className="hover:bg-slate-50/70">
                              <td className="py-3 px-4 font-mono font-bold text-[#071F49]">
                                {inv.invoice_number}
                                <p className="text-[10px] font-sans font-normal text-slate-400">
                                  {formatDate(inv.created_at)}
                                </p>
                              </td>
                              <td className="py-3 px-4 font-bold text-[#071F49]">
                                {inv.tenant_name}
                                {inv.payment_reference && (
                                  <p className="text-[10px] font-normal text-slate-500">
                                    Réf : {inv.payment_reference}
                                  </p>
                                )}
                              </td>
                              <td className="py-3 px-4">
                                <span className="uppercase font-bold text-[#0875F9]">{inv.plan}</span> ·{' '}
                                {inv.billing_cycle === 'annual' ? 'Annuel' : inv.billing_cycle === 'monthly' ? 'Mensuel' : 'Setup'}
                                <p className="text-[10px] text-slate-400">
                                  {formatDate(inv.period_start)} → {formatDate(inv.period_end)}
                                </p>
                              </td>
                              <td className="py-3 px-4 text-right font-extrabold tabular-nums text-[#071F49]">
                                {formatCurrency(inv.amount, inv.currency)}
                              </td>
                              <td className="py-3 px-4">
                                <span
                                  className={`px-2 py-0.5 rounded-md font-bold ${
                                    inv.status === 'paid'
                                      ? 'bg-emerald-50 text-[#10B981]'
                                      : inv.status === 'cancelled'
                                        ? 'bg-slate-100 text-slate-500'
                                        : 'bg-amber-50 text-[#D97706]'
                                  }`}
                                >
                                  {inv.status === 'paid'
                                    ? 'Payée'
                                    : inv.status === 'cancelled'
                                      ? 'Annulée'
                                      : 'En attente'}
                                </span>
                              </td>
                              <td className="py-3 px-4 text-right">
                                <div className="inline-flex items-center gap-1.5">
                                  {(inv.status === 'pending' || inv.status === 'overdue') && user && (
                                    <>
                                      <button
                                        type="button"
                                        onClick={async () => {
                                          await markSaasInvoicePaid({
                                            invoice: inv,
                                            extendLicense: true,
                                            actorId: user.id,
                                            actorName: user.full_name,
                                          });
                                          await refreshTrialStatus();
                                          showToast(
                                            'Facture encaissée',
                                            `${inv.invoice_number} marquée payée et licence prolongée.`,
                                            'success'
                                          );
                                        }}
                                        title="Encaisser la facture et activer / prolonger la licence"
                                        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-50 text-[#10B981] font-bold hover:bg-emerald-100"
                                      >
                                        <Check className="w-3.5 h-3.5" /> Encaisser
                                      </button>
                                      <button
                                        type="button"
                                        onClick={async () => {
                                          await cancelSaasInvoice(inv);
                                          showToast('Facture annulée', inv.invoice_number, 'info');
                                        }}
                                        title="Annuler cette facture"
                                        className="p-1.5 rounded-lg text-slate-400 hover:text-[#EF4444] hover:bg-red-50"
                                      >
                                        <XCircle className="w-3.5 h-3.5" />
                                      </button>
                                    </>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => printSaasInvoice(inv, targetTenant)}
                                    title="Imprimer la facture SaaS (A4 + QR code)"
                                    className="p-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-[#071F49]"
                                  >
                                    <Printer className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => exportSaasInvoicePdf(inv, targetTenant)}
                                    title="Télécharger la facture PDF"
                                    className="p-1.5 rounded-lg bg-blue-50 hover:bg-blue-100 text-[#0875F9]"
                                  >
                                    <Download className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {tab === 'plans' && (
            <div className="space-y-5">
              {/* Bloc 1 : Configuration de l'Essai Gratuit Indépendant (hors Tarifs) */}
              <form
                onSubmit={handleSaveIndependentTrial}
                className="bg-white rounded-2xl border border-emerald-200 p-5 shadow-xs space-y-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md bg-emerald-50 text-[#10B981] text-[11px] font-extrabold uppercase">
                      <Sparkles className="w-3.5 h-3.5" />
                      Indépendant des tarifs
                    </span>
                    <h2 className="text-base font-extrabold text-[#071F49] mt-1">
                      Bouton Essai Gratuit Indépendant (accès direct sans passer par les Tarifs)
                    </h2>
                    <p className="text-xs text-slate-500">
                      Ce bouton fonctionne séparément des formules Starter, Business et Premium (les tarifs restent toujours soumis à l&apos;approbation du Super Admin).
                    </p>
                  </div>

                  <div className="flex flex-wrap gap-1.5">
                    {[3, 7, 14, 30].map((d) => (
                      <button
                        key={d}
                        type="button"
                        onClick={() => setIndTrialDaysStr(String(d))}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-colors ${
                          Math.round(parseFloat(indTrialDaysStr) || 7) === d
                            ? 'bg-[#10B981] text-white'
                            : 'bg-slate-100 hover:bg-emerald-50 hover:text-[#10B981] text-[#071F49]'
                        }`}
                      >
                        {d} jours
                      </button>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end">
                  <div className="sm:col-span-2">
                    <label className="flex items-center gap-2.5 rounded-xl border border-slate-200 bg-slate-50/70 px-3 py-2.5 text-xs font-bold text-[#071F49] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={indTrialEnabled}
                        onChange={(e) => setIndTrialEnabled(e.target.checked)}
                        className="w-4 h-4 accent-[#10B981]"
                      />
                      <span>Activer le bouton « Essai gratuit » indépendant</span>
                    </label>
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-500 mb-1">
                      Durée (1 à 90 jours)
                    </label>
                    <input
                      type="number"
                      min="1"
                      max="90"
                      value={indTrialDaysStr}
                      onChange={(e) => setIndTrialDaysStr(e.target.value)}
                      className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-extrabold tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-500 mb-1">
                      Utilisateurs max
                    </label>
                    <input
                      type="number"
                      min="1"
                      placeholder="Illimité"
                      value={indTrialUsersStr}
                      onChange={(e) => setIndTrialUsersStr(e.target.value)}
                      className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-500 mb-1">
                      Produits max
                    </label>
                    <input
                      type="number"
                      min="1"
                      placeholder="Illimité"
                      value={indTrialProductsStr}
                      onChange={(e) => setIndTrialProductsStr(e.target.value)}
                      className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs tabular-nums"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 items-end">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-500 mb-1">
                      Points de vente max
                    </label>
                    <input
                      type="number"
                      min="1"
                      placeholder="Illimité"
                      value={indTrialStoresStr}
                      onChange={(e) => setIndTrialStoresStr(e.target.value)}
                      className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-500 mb-1">
                      Titre affiché
                    </label>
                    <input
                      type="text"
                      value={indTrialTitle}
                      onChange={(e) => setIndTrialTitle(e.target.value)}
                      className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-500 mb-1">
                      Description courte
                    </label>
                    <input
                      type="text"
                      value={indTrialDescription}
                      onChange={(e) => setIndTrialDescription(e.target.value)}
                      className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
                  <p className="text-[11px] text-slate-500">
                    {indTrialEnabled
                      ? `Bouton actif : Essai gratuit indépendant de ${Math.max(1, Math.min(90, Math.round(parseFloat(indTrialDaysStr) || 7)))} jour(s).`
                      : 'Bouton désactivé : seules les demandes de tarifs (approbation Super Admin) seront disponibles.'}
                  </p>
                  <button
                    type="submit"
                    disabled={savingTrialConfig}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#10B981] hover:bg-[#059669] disabled:opacity-60 text-white text-xs font-extrabold"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>{savingTrialConfig ? 'Enregistrement...' : 'Enregistrer l’essai indépendant'}</span>
                  </button>
                </div>
              </form>

              {/* Bloc 2 : Tarifs publics (toujours par approbation Super Admin) */}
              <div className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-xs space-y-4">
              <div>
                <h2 className="text-base font-extrabold text-[#071F49]">
                  Formules tarifaires publiques (Approbation Super Admin requise)
                </h2>
                <p className="text-xs text-slate-500">
                  Configurez les tarifs, devises, limites et fonctionnalités des offres Starter, Business et Premium. Ces tarifs restent indépendants de l&apos;essai gratuit et passent toujours par votre approbation.
                </p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                {(saasPlans.length > 0 ? saasPlans : buildDefaultSaasPlans()).map((plan) => {
                  const pv = formatPlanPriceDisplay(plan);
                  return (
                    <div
                      key={plan.id}
                      className={`rounded-2xl border p-4 flex flex-col justify-between gap-3 ${
                        plan.is_popular ? 'border-[#0875F9] bg-blue-50/30' : 'border-slate-200 bg-slate-50/60'
                      }`}
                    >
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-extrabold text-[#071F49]">{plan.name}</span>
                          <span
                            className={`text-[10px] font-bold px-2 py-0.5 rounded-md ${
                              plan.is_active ? 'bg-emerald-50 text-[#10B981]' : 'bg-slate-200 text-slate-600'
                            }`}
                          >
                            {plan.is_active ? 'Visible' : 'Masqué'}
                          </span>
                        </div>
                        <p className="text-lg font-extrabold text-[#0875F9] tabular-nums">
                          {pv.primary}
                          {pv.period && pv.isConfigured ? ` ${pv.period}` : ''}
                        </p>
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-semibold">
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-blue-50 text-[#0875F9]">
                            <Clock className="w-3 h-3" />
                            Durée : {pv.durationSummary}
                          </span>
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-50 text-[#D97706]">
                            <ShieldCheck className="w-3 h-3" />
                            Approbation Super Admin
                          </span>
                          {pv.dailyRateText && (
                            <span className="text-slate-500">{pv.dailyRateText}</span>
                          )}
                        </div>
                        <p className="text-xs text-slate-500 line-clamp-2">{plan.description}</p>
                        <div className="pt-1 text-[11px] font-semibold text-slate-600 space-y-0.5">
                          <p>Utilisateurs max : {plan.max_users ?? 'Illimité'}</p>
                          <p>Produits max : {plan.max_products ?? 'Illimité'}</p>
                          <p>Points de vente : {plan.max_stores ?? 'Illimité'}</p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => startEditSaasPlan(plan)}
                        title={`Modifier le tarif et les limites de l'offre ${plan.name}`}
                        className="w-full py-2 rounded-xl bg-[#071F49] hover:bg-[#0B2A63] text-white text-xs font-bold"
                      >
                        Configurer tarif &amp; limites
                      </button>
                    </div>
                  );
                })}
              </div>

              {editingPlan && (() => {
                const parsedDurVal = Math.max(1, Math.round(parseFloat(editingPlanDurationValStr) || 1));
                const computedDurDays = computePlanDurationDays(parsedDurVal, editingPlanDurationUnit);
                const parsedNumericPrice =
                  editingPlanPriceStr.trim() === '' ? null : Math.max(0, parseFloat(editingPlanPriceStr) || 0);
                const dailyPrice =
                  parsedNumericPrice !== null && parsedNumericPrice > 0
                    ? parsedNumericPrice / computedDurDays
                    : null;
                const simulatedEndIso = new Date(Date.now() + computedDurDays * 86400_000).toISOString();

                const applyPlanDuration = (val: number, unit: SaasPlanDurationUnit) => {
                  const clean = Math.max(1, Math.round(val));
                  setEditingPlanDurationValStr(String(clean));
                  setEditingPlanDurationUnit(unit);
                  setEditingPlan((prev) =>
                    prev ? { ...prev, billing_period_label: formatPlanDurationPeriodLabel(clean, unit) } : prev
                  );
                };

                return (
                <form
                  onSubmit={handleSaveSaasPlan}
                  noValidate
                  className="rounded-2xl border border-[#0875F9]/30 bg-blue-50/40 p-5 space-y-4"
                >
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-extrabold text-[#071F49]">
                      Modifier la formule « {editingPlan.name} »
                    </h3>
                    <button
                      type="button"
                      onClick={() => setEditingPlan(null)}
                      title="Fermer l'éditeur de formule"
                      className="text-xs font-semibold text-slate-500 hover:text-[#071F49]"
                    >
                      Annuler
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 mb-1">
                        Nom affiché <RequiredMark />
                      </label>
                      <input
                        type="text"
                        required
                        value={editingPlan.name}
                        onChange={(e) => setEditingPlan({ ...editingPlan, name: e.target.value })}
                        className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 mb-1">
                        Prix (vide = sur devis)
                      </label>
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        placeholder="Ex : 2500"
                        value={editingPlanPriceStr}
                        onChange={(e) => setEditingPlanPriceStr(e.target.value)}
                        className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs tabular-nums"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 mb-1">Devise</label>
                      <select
                        value={editingPlan.currency}
                        onChange={(e) => setEditingPlan({ ...editingPlan, currency: e.target.value })}
                        className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold"
                      >
                        {SUPPORTED_CURRENCIES.map((c) => (
                          <option key={c.code} value={c.code}>
                            {c.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 mb-1">Libellé période</label>
                      <input
                        type="text"
                        value={editingPlan.billing_period_label}
                        onChange={(e) =>
                          setEditingPlan({ ...editingPlan, billing_period_label: e.target.value })
                        }
                        placeholder="mois"
                        className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs"
                      />
                    </div>
                  </div>

                  {/* Champ Durée & Calculateur automatique du tarif */}
                  <div className="rounded-xl border border-blue-200 bg-white p-3.5 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-xs font-extrabold text-[#071F49]">
                        <Clock className="w-4 h-4 text-[#0875F9]" />
                        Durée du tarif &amp; calcul automatique
                      </span>
                      <div className="flex flex-wrap gap-1.5">
                        {[
                          { label: '7 jours', val: 7, unit: 'days' as SaasPlanDurationUnit },
                          { label: '1 mois', val: 1, unit: 'months' as SaasPlanDurationUnit },
                          { label: '3 mois', val: 3, unit: 'months' as SaasPlanDurationUnit },
                          { label: '6 mois', val: 6, unit: 'months' as SaasPlanDurationUnit },
                          { label: '1 an', val: 1, unit: 'years' as SaasPlanDurationUnit },
                        ].map((preset) => (
                          <button
                            key={preset.label}
                            type="button"
                            onClick={() => applyPlanDuration(preset.val, preset.unit)}
                            className="px-2 py-1 rounded-lg bg-slate-100 hover:bg-blue-50 hover:text-[#0875F9] text-[11px] font-bold text-[#071F49] transition-colors"
                          >
                            {preset.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-center">
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-500 mb-1">
                          Durée <RequiredMark />
                        </label>
                        <input
                          type="number"
                          required
                          min="1"
                          value={editingPlanDurationValStr}
                          onChange={(e) => {
                            const raw = e.target.value;
                            setEditingPlanDurationValStr(raw);
                            const num = Math.max(1, Math.round(parseFloat(raw) || 1));
                            setEditingPlan((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    billing_period_label: formatPlanDurationPeriodLabel(num, editingPlanDurationUnit),
                                  }
                                : prev
                            );
                          }}
                          className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-extrabold tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-500 mb-1">Unité de durée</label>
                        <select
                          value={editingPlanDurationUnit}
                          onChange={(e) => {
                            const nextUnit = e.target.value as SaasPlanDurationUnit;
                            applyPlanDuration(parsedDurVal, nextUnit);
                          }}
                          className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold"
                        >
                          <option value="days">Jour(s)</option>
                          <option value="months">Mois (30 j/mois)</option>
                          <option value="years">Année(s) (365 j/an)</option>
                        </select>
                      </div>
                      <div className="rounded-xl bg-[#F3F6FB] border border-slate-200 px-3 py-2 text-[11px] space-y-0.5">
                        <p className="font-bold text-[#071F49] tabular-nums">
                          Durée calculée : <span className="text-[#0875F9]">{computedDurDays} jour(s)</span>
                        </p>
                        <p className="text-slate-500 tabular-nums">
                          {dailyPrice !== null
                            ? `Coût journalier : ~${formatCurrency(dailyPrice, editingPlan.currency)} / jour`
                            : `Échéance simulée : ${formatDate(simulatedEndIso)}`}
                        </p>
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 mb-1">
                        Utilisateurs max (vide = illimité)
                      </label>
                      <input
                        type="number"
                        min="1"
                        value={editingPlanUsersStr}
                        onChange={(e) => setEditingPlanUsersStr(e.target.value)}
                        className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs tabular-nums"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 mb-1">
                        Produits max (vide = illimité)
                      </label>
                      <input
                        type="number"
                        min="1"
                        value={editingPlanProductsStr}
                        onChange={(e) => setEditingPlanProductsStr(e.target.value)}
                        className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs tabular-nums"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 mb-1">
                        Points de vente max (vide = illimité)
                      </label>
                      <input
                        type="number"
                        min="1"
                        value={editingPlanStoresStr}
                        onChange={(e) => setEditingPlanStoresStr(e.target.value)}
                        className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs tabular-nums"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 mb-1">Description</label>
                      <textarea
                        rows={3}
                        value={editingPlan.description}
                        onChange={(e) => setEditingPlan({ ...editingPlan, description: e.target.value })}
                        className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 mb-1">
                        Fonctionnalités incluses (1 par ligne)
                      </label>
                      <textarea
                        rows={3}
                        value={editingPlanFeaturesStr}
                        onChange={(e) => setEditingPlanFeaturesStr(e.target.value)}
                        className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs"
                      />
                    </div>
                  </div>

                  {planError && (
                    <p className="text-xs font-semibold text-[#EF4444] bg-red-50 border border-red-200 rounded-xl px-3 py-2">
                      {planError}
                    </p>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-200/70">
                    <div className="flex flex-wrap items-center gap-4 text-xs font-semibold text-[#071F49]">
                      <label className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={editingPlan.is_popular}
                          onChange={(e) =>
                            setEditingPlan({ ...editingPlan, is_popular: e.target.checked })
                          }
                        />
                        Mettre en avant (Recommandé)
                      </label>
                      <label className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={editingPlan.is_active}
                          onChange={(e) =>
                            setEditingPlan({ ...editingPlan, is_active: e.target.checked })
                          }
                        />
                        Afficher sur la page Tarifs
                      </label>
                    </div>
                    <button
                      type="submit"
                      title="Enregistrer et publier les modifications de cette formule"
                      className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-[#0875F9] hover:bg-[#0662D4] text-white text-xs font-bold"
                    >
                      <Save className="w-4 h-4" /> Enregistrer la formule
                    </button>
                  </div>
                </form>
                );
              })()}
              </div>
            </div>
          )}

          {tab === 'trial_security' && <TrialSecurityPanel />}

          {tab === 'security' && (
            <div className="space-y-5">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                <div className="bg-white rounded-2xl border border-slate-200/80 p-5 shadow-xs space-y-3">
                  <div className="flex items-center gap-2.5">
                    <Layers className="w-5 h-5 text-[#0875F9]" />
                    <h2 className="text-sm font-extrabold text-[#071F49]">
                      Architecture SaaS à 3 espaces isolés
                    </h2>
                  </div>
                  <ul className="text-xs text-slate-600 space-y-2 list-disc pl-5">
                    <li>
                      <strong>Espace Public (/)</strong> : présentation POS_TECH, tarification dynamique et création d&apos;essai 7 jours avec e-mail obligatoire.
                    </li>
                    <li>
                      <strong>Espace Entreprise (/app)</strong> : gestion opérationnelle cloisonnée par entreprise (ventes, stock, MonCash/NatCash, caisse verrouillable).
                    </li>
                    <li>
                      <strong>Espace Super Admin (/super-admin)</strong> : console centrale isolée pour contrôler licences, abonnements, essais et tarification globale.
                    </li>
                  </ul>
                  <p className="text-[11px] text-slate-500 pt-1">
                    Connexion cloud Supabase :{' '}
                    <strong className={isSupabaseConfigured() ? 'text-[#10B981]' : 'text-amber-600'}>
                      {isSupabaseConfigured() ? 'Configurée' : 'Mode local uniquement'}
                    </strong>
                  </p>
                </div>

                <div className="bg-white rounded-2xl border border-red-200/80 p-5 shadow-xs space-y-3">
                  <div className="flex items-center gap-2.5">
                    <Sparkles className="w-5 h-5 text-[#EF4444]" />
                    <h2 className="text-sm font-extrabold text-[#071F49]">
                      Maintenance &amp; Purge des comptes démo
                    </h2>
                  </div>
                  <p className="text-xs text-slate-600 leading-relaxed">
                    Supprime tous les comptes et entreprises de démonstration en local et sur Supabase en conservant uniquement votre compte Super Admin Clavens et son entreprise principale.
                  </p>
                  <button
                    type="button"
                    disabled={purgeBusy}
                    onClick={() => setConfirmPurgeDemo(true)}
                    title="Supprimer les comptes et entreprises démo en conservant Clavens"
                    className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border border-red-200 bg-red-50 hover:bg-red-100 text-[#EF4444] text-xs font-bold"
                  >
                    <Trash2 className="w-4 h-4" />
                    Purger comptes démo (Garder Clavens)
                  </button>
                </div>
              </div>

              <div className="bg-white rounded-2xl border border-slate-200/80 overflow-hidden shadow-xs">
                <div className="p-5 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <Mail className="w-5 h-5 text-[#0875F9]" />
                    <div>
                      <h2 className="text-sm font-extrabold text-[#071F49]">
                        Journal des e-mails d&apos;approbation POS_TECH ({emailLogs.length})
                      </h2>
                      <p className="text-xs text-slate-500">
                        Historique des demandes envoyées à manofthetech22@gmail.com et des confirmations « Approbation active » expédiées aux clients.
                      </p>
                    </div>
                  </div>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 font-bold">
                      <tr>
                        <th className="py-2.5 px-4">Type</th>
                        <th className="py-2.5 px-4">Destinataire</th>
                        <th className="py-2.5 px-4">Objet</th>
                        <th className="py-2.5 px-4">Statut</th>
                        <th className="py-2.5 px-4">Date</th>
                        <th className="py-2.5 px-4 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {emailLogs.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="py-8 text-center text-slate-400">
                            Aucun e-mail d&apos;approbation généré pour le moment.
                          </td>
                        </tr>
                      ) : (
                        emailLogs.slice(0, 25).map((log) => (
                          <tr key={log.id} className="hover:bg-slate-50/70">
                            <td className="py-2.5 px-4">
                              <span
                                className={`px-2 py-0.5 rounded-md font-bold text-[10px] uppercase ${
                                  log.notification_type === 'approval_active'
                                    ? 'bg-emerald-50 text-[#047857]'
                                    : 'bg-amber-50 text-[#B45309]'
                                }`}
                              >
                                {log.notification_type === 'approval_active'
                                  ? 'Approbation active'
                                  : 'Demande'}
                              </span>
                            </td>
                            <td className="py-2.5 px-4 font-semibold text-[#071F49]">
                              {log.recipient_email}
                            </td>
                            <td className="py-2.5 px-4 text-slate-600 max-w-[300px] truncate">
                              {log.subject}
                            </td>
                            <td className="py-2.5 px-4">
                              {log.status === 'sent' ? (
                                <span className="px-2 py-0.5 rounded-md bg-emerald-50 text-[#047857] font-bold text-[11px]">
                                  Envoyé
                                </span>
                              ) : log.status === 'failed' ? (
                                <span className="px-2 py-0.5 rounded-md bg-red-50 text-[#EF4444] font-bold text-[11px]">
                                  Erreur
                                </span>
                              ) : (
                                <span className="px-2 py-0.5 rounded-md bg-amber-50 text-[#B45309] font-bold text-[11px]">
                                  Prêt à envoyer
                                </span>
                              )}
                            </td>
                            <td className="py-2.5 px-4 text-slate-500 whitespace-nowrap">
                              {formatDateTime(log.sent_at || log.created_at)}
                            </td>
                            <td className="py-2.5 px-4 text-right">
                              <button
                                type="button"
                                onClick={() => setPreviewEmail(log)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 hover:bg-slate-100 text-[#071F49] font-bold"
                              >
                                <Mail className="w-3 h-3 text-[#0875F9]" /> Aperçu / Envoyer
                              </button>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </main>
      </div>

      <Modal
        isOpen={invoiceModalOpen}
        onClose={() => setInvoiceModalOpen(false)}
        title="Nouvelle Facture SaaS"
        subtitle="Générez une facture d'abonnement ou de licence avec QR code de vérification."
        size="md"
      >
        <form onSubmit={handleCreateSaasInvoice} noValidate className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Entreprise cliente <RequiredMark />
              </label>
              <select
                required
                value={invoiceForm.tenantId}
                onChange={(e) => setInvoiceForm({ ...invoiceForm, tenantId: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-bold text-[#071F49]"
              >
                {tenants.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} ({t.email})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Formule</label>
              <select
                value={invoiceForm.plan}
                onChange={(e) =>
                  setInvoiceForm({ ...invoiceForm, plan: e.target.value as SubscriptionPlan })
                }
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-bold uppercase"
              >
                <option value="starter">Starter</option>
                <option value="business">Business</option>
                <option value="pro">Pro</option>
                <option value="premium">Premium</option>
                <option value="enterprise">Enterprise</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Cycle</label>
              <select
                value={invoiceForm.billingCycle}
                onChange={(e) =>
                  setInvoiceForm({
                    ...invoiceForm,
                    billingCycle: e.target.value as SaasBillingCycle,
                  })
                }
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-bold"
              >
                <option value="annual">Annuel (+365 jours)</option>
                <option value="monthly">Mensuel (+30 jours)</option>
                <option value="setup">Mise en service / Setup</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Montant <RequiredMark />
              </label>
              <input
                type="number"
                required
                min="0"
                step="0.01"
                value={invoiceForm.amount}
                onChange={(e) => setInvoiceForm({ ...invoiceForm, amount: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-extrabold tabular-nums"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Devise</label>
              <select
                value={invoiceForm.currency}
                onChange={(e) => setInvoiceForm({ ...invoiceForm, currency: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-bold"
              >
                {SUPPORTED_CURRENCIES.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.code} ({c.symbol})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Début période</label>
              <input
                type="date"
                required
                value={invoiceForm.periodStart}
                onChange={(e) => setInvoiceForm({ ...invoiceForm, periodStart: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Fin période</label>
              <input
                type="date"
                required
                value={invoiceForm.periodEnd}
                onChange={(e) => setInvoiceForm({ ...invoiceForm, periodEnd: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Statut initial</label>
              <select
                value={invoiceForm.status}
                onChange={(e) =>
                  setInvoiceForm({ ...invoiceForm, status: e.target.value as SaasInvoiceStatus })
                }
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs font-bold"
              >
                <option value="pending">En attente de règlement</option>
                <option value="paid">Déjà payée</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Mode de paiement</label>
              <input
                type="text"
                value={invoiceForm.paymentMethod}
                onChange={(e) => setInvoiceForm({ ...invoiceForm, paymentMethod: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-slate-600 mb-1">Référence paiement / Notes</label>
              <input
                type="text"
                placeholder="Ex : MonCash #..., Virement..."
                value={invoiceForm.paymentReference}
                onChange={(e) => setInvoiceForm({ ...invoiceForm, paymentReference: e.target.value })}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
              />
            </div>
          </div>

          {invoiceForm.status === 'paid' && (
            <label className="flex items-center gap-2 text-xs font-bold text-[#071F49] cursor-pointer">
              <input
                type="checkbox"
                checked={invoiceForm.extendLicenseOnPay}
                onChange={(e) =>
                  setInvoiceForm({ ...invoiceForm, extendLicenseOnPay: e.target.checked })
                }
                className="w-4 h-4 accent-[#0875F9]"
              />
              Activer / prolonger automatiquement la licence de l&apos;entreprise
            </label>
          )}

          <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setInvoiceModalOpen(false)}
              className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-600"
            >
              Annuler
            </button>
            <button
              type="submit"
              disabled={invoiceBusy}
              className="px-4 py-2 rounded-xl bg-[#0875F9] hover:bg-[#0662D4] text-white text-xs font-bold disabled:opacity-60"
            >
              {invoiceBusy ? 'Création...' : 'Émettre la facture SaaS'}
            </button>
          </div>
        </form>
      </Modal>

      <ConfirmModal
        isOpen={Boolean(licenseActionTarget)}
        onClose={() => setLicenseActionTarget(null)}
        onConfirm={async () => {
          if (!licenseActionTarget) return;
          const { tenantId, action, planOverride } = licenseActionTarget;
          setLicenseActionTarget(null);
          await executeTenantLicenseAction(tenantId, action, planOverride);
        }}
        severity={licenseActionTarget?.action === 'suspend' ? 'danger' : 'info'}
        title={
          licenseActionTarget?.action === 'approve_plan'
            ? "Approuver l'accès & activer le plan"
            : licenseActionTarget?.action === 'activate_year'
              ? 'Activer la licence annuelle'
              : licenseActionTarget?.action === 'extend_trial_7d'
                ? "Prolonger l'essai de 7 jours"
                : licenseActionTarget?.action === 'suspend'
                  ? "Suspendre l'entreprise"
                  : "Réactiver l'entreprise"
        }
        message={
          licenseActionTarget?.action === 'approve_plan'
            ? `Confirmez-vous la vérification et l'approbation de « ${licenseActionTarget?.tenantName} » sur le plan ${(licenseActionTarget.planOverride || 'starter').toUpperCase()} ?`
            : licenseActionTarget?.action === 'activate_year'
              ? `Confirmez-vous l'activation complète (1 an) pour « ${licenseActionTarget?.tenantName} » ?`
              : licenseActionTarget?.action === 'extend_trial_7d'
                ? `Accorder un nouvel essai gratuit de 7 jours à « ${licenseActionTarget?.tenantName} » ?`
                : licenseActionTarget?.action === 'suspend'
                  ? `Confirmez-vous la suspension immédiate de « ${licenseActionTarget?.tenantName} » ?`
                  : `Confirmez-vous la réactivation de « ${licenseActionTarget?.tenantName} » ?`
        }
        confirmLabel="Confirmer"
      />

      <ConfirmModal
        isOpen={confirmPurgeDemo}
        onClose={() => setConfirmPurgeDemo(false)}
        onConfirm={async () => {
          setConfirmPurgeDemo(false);
          setPurgeBusy(true);
          try {
            const res = await purgeNonClavensRemoteAndLocal();
            if (res.error) {
              showToast(
                'Purge locale effectuée (Supabase partiel)',
                `Local : ${res.removedLocalTenants} entreprise(s) et ${res.removedLocalProfiles} profil(s) supprimés. Info Supabase : ${res.error}`,
                'warning'
              );
            } else {
              showToast(
                'Base nettoyée',
                `Seuls Clavens et son entreprise sont conservés (${res.removedLocalTenants + res.removedRemoteTenants} entreprise(s) et ${res.removedLocalProfiles + res.removedRemoteProfiles} profil(s) purgés).`,
                'success'
              );
            }
          } finally {
            setPurgeBusy(false);
          }
        }}
        severity="danger"
        title="Purger les comptes et entreprises démo"
        message="Cette action supprime définitivement en local et dans PostgreSQL tous les autres comptes et entreprises, en conservant uniquement Clavens et votre entreprise principale."
        confirmLabel="Purger maintenant"
      />

      <ConfirmModal
        isOpen={Boolean(profileSuspensionTarget)}
        onClose={() => setProfileSuspensionTarget(null)}
        onConfirm={async () => {
          if (!profileSuspensionTarget) return;
          const { profile, suspend } = profileSuspensionTarget;
          setProfileSuspensionTarget(null);
          await executeToggleUserSuspension(profile, suspend);
        }}
        severity={profileSuspensionTarget?.suspend ? 'danger' : 'info'}
        title={
          profileSuspensionTarget?.suspend
            ? 'Suspendre ce compte utilisateur'
            : 'Réactiver ce compte utilisateur'
        }
        message={
          profileSuspensionTarget?.suspend
            ? `Confirmez-vous la suspension du compte « ${profileSuspensionTarget.profile.full_name} » (${profileSuspensionTarget.profile.email}) ? Il ne pourra plus se connecter.`
            : `Confirmez-vous la réactivation du compte « ${profileSuspensionTarget?.profile.full_name} » (${profileSuspensionTarget?.profile.email}) ?`
        }
        confirmLabel={profileSuspensionTarget?.suspend ? 'Suspendre' : 'Réactiver'}
      />

      <ConfirmModal
        isOpen={confirmLogout}
        onClose={() => setConfirmLogout(false)}
        onConfirm={async () => {
          setConfirmLogout(false);
          await signOut('manual');
          navigateTo('/');
        }}
        title="Confirmer la déconnexion"
        message="Voulez-vous fermer la console Super Admin et vous déconnecter ?"
        confirmLabel="Se déconnecter"
        severity="warning"
      />

      <EmailPreviewModal
        emailRecord={previewEmail}
        onClose={() => setPreviewEmail(null)}
        onUpdated={(updated) => setPreviewEmail(updated)}
      />
    </div>
  );
};
