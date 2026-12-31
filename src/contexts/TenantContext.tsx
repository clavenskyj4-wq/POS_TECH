import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../offline/dexieDb';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import {
  DEMO_TENANT_IDS,
  getLastSyncAt,
  runSyncCycle,
  syncRemoteTenantsAndAuth,
} from '../sync/syncEngine';
import { getSupabaseClient, isSupabaseConfigured } from '../database/supabaseClient';
import { CURRENCY_SYMBOLS } from '../utils/currencies';
import { generateUuid } from '../utils/formatters';
import { DEFAULT_MOBILE_MONEY_FEES } from '../utils/mobileMoney';
import { syncPublicSaasPlansFromSupabase } from '../utils/saasPlans';
import {
  getSavedIndependentTrialConfig,
  syncIndependentTrialConfigFromSupabase,
  type IndependentTrialConfig,
} from '../utils/trialConfig';
import { isValidEmail } from '../utils/validators';
import {
  evaluateTrialStatus,
  getMonotonicEffectiveNowMs,
  type EvaluatedTrialStatus,
} from '../utils/trialSecurity';
import {
  dispatchLocalDeduplicatedTrialAlert,
  requestServerTrialFingerprints,
} from '../services/trialSecurityService';
import { generateSmartTenantAlerts } from '../services/smartAlertService';
import { dispatchApprovalRequestNotificationAndEmail } from '../services/approvalEmailService';
import { isPlatformSuperAdminEmail } from '../utils/superAdminAuth';
import { isDesktopEdition } from '../desktop/desktopMode';
import type { PublicPlanCode, Store, Subscription, Tenant, TenantSettings } from '../types/database';

interface TenantContextValue {
  tenants: Tenant[];
  activeTenant: Tenant | null;
  activeTenantId: string;
  stores: Store[];
  activeStore: Store | null;
  activeStoreId: string;
  switchStore: (storeId: string) => void;
  settings: TenantSettings | null;
  subscription: Subscription | null;
  trialStatus: EvaluatedTrialStatus;
  isTenantLoading: boolean;
  refreshTrialStatus: () => Promise<void>;
  switchTenant: (tenantId: string) => void;
  createTenant: (input: {
    name: string;
    business_type: string;
    email: string;
    phone: string;
    city: string;
    currency: string;
    tax_rate: number;
    ownerUserId: string;
    ownerName?: string;
    address?: string;
    taxId?: string;
    registrationNumber?: string;
    phoneVerified?: boolean;
    emailVerified?: boolean;
    idempotencyKey?: string;
    turnstileToken?: string;
    plan?: PublicPlanCode | 'trial';
    requireApproval?: boolean;
    approvalNote?: string;
    blankWorkspace?: boolean;
  }) => Promise<Tenant>;
  updatePendingTenantPlan: (tenantId: string, plan: PublicPlanCode) => Promise<void>;
  trialConfig: IndependentTrialConfig;
  isOnline: boolean;
  simulatedOffline: boolean;
  setSimulatedOffline: (val: boolean) => void;
  isSyncing: boolean;
  pendingSyncCount: number;
  lastSyncAt: string;
  syncMode: 'supabase' | 'local';
  triggerSync: (includePull?: boolean) => Promise<{ pushed: number; pulled: number; failed: number }>;
}

const TenantContext = createContext<TenantContextValue | null>(null);
const ACTIVE_TENANT_KEY = 'pos_tech_active_tenant_id';
const LEGACY_ACTIVE_TENANT_KEY = 'pos_pro_active_tenant_id';

export const TenantProvider: React.FC<{
  activeUserId: string | null;
  activeTenantId: string;
  setActiveTenantId: (id: string) => void;
  children: React.ReactNode;
}> = ({ activeUserId, activeTenantId, setActiveTenantId, children }) => {
  const { isOnline, simulatedOffline, setSimulatedOffline } = useOnlineStatus();
  const [isSyncing, setIsSyncing] = useState(false);
  const [lastSyncAt, setLastSyncAt] = useState<string>(() => getLastSyncAt());
  const [serverClockOffsetMs, setServerClockOffsetMs] = useState<number>(0);
  const [trialConfig, setTrialConfig] = useState<IndependentTrialConfig>(() =>
    getSavedIndependentTrialConfig()
  );

  useEffect(() => {
    const onTrialCfgChange = (e: Event) => {
      const detail = (e as CustomEvent<IndependentTrialConfig>).detail;
      if (detail) setTrialConfig(detail);
    };
    window.addEventListener('pos-tech-trial-config-changed', onTrialCfgChange);
    syncIndependentTrialConfigFromSupabase().then(setTrialConfig);
    return () => {
      window.removeEventListener('pos-tech-trial-config-changed', onTrialCfgChange);
    };
  }, []);

  const activeProfile = useLiveQuery(
    async () => (activeUserId ? await db.profiles.get(activeUserId) : null),
    [activeUserId]
  );

  const desktopMode = isDesktopEdition();

  const isPlatformOwner =
    !desktopMode &&
    Boolean(activeProfile && isPlatformSuperAdminEmail(activeProfile.email));

  const myMemberships = useLiveQuery(
    async () => (activeUserId ? await db.tenantUsers.where('user_id').equals(activeUserId).toArray() : []),
    [activeUserId]
  );

  const allTenants = useLiveQuery(() => db.tenants.toArray(), []);

  const isTenantLoading =
    allTenants === undefined ||
    (Boolean(activeUserId) && (activeProfile === undefined || myMemberships === undefined));

  const tenants = React.useMemo(() => {
    if (!activeUserId || !allTenants) return [] as Tenant[];
    if (isPlatformOwner) return allTenants;
    const allowedIds = new Set(
      (myMemberships || []).filter((m) => m.is_active).map((m) => m.tenant_id)
    );
    return allTenants.filter((t) => allowedIds.has(t.id));
  }, [activeUserId, allTenants, isPlatformOwner, myMemberships]);

  const activeTenant = React.useMemo(() => {
    if (!activeTenantId) return null;
    return tenants.find((t) => t.id === activeTenantId) ?? null;
  }, [tenants, activeTenantId]);

  const resolvedTenantId = activeTenant?.id || '';

  const switchTenant = useCallback(
    (tenantId: string) => {
      setActiveTenantId(tenantId);
      if (tenantId) {
        localStorage.setItem(ACTIVE_TENANT_KEY, tenantId);
      } else {
        localStorage.removeItem(ACTIVE_TENANT_KEY);
      }
    },
    [setActiveTenantId]
  );

  // Enforce strict per-user tenant isolation: never keep a foreign or demo tenant active for a new user
  useEffect(() => {
    if (!activeUserId) return;
    if (allTenants === undefined || myMemberships === undefined || activeProfile === undefined) return;

    if (isPlatformOwner) {
      if (allTenants.length > 0 && !allTenants.some((t) => t.id === activeTenantId)) {
        switchTenant(allTenants[0].id);
      }
      return;
    }

    const allowedIds = new Set(
      myMemberships.filter((m) => m.is_active).map((m) => m.tenant_id)
    );
    const myTenants = allTenants.filter((t) => allowedIds.has(t.id));

    if (myTenants.length === 0) {
      if (activeTenantId !== '') {
        switchTenant('');
      }
      return;
    }

    if (!myTenants.some((t) => t.id === activeTenantId)) {
      switchTenant(myTenants[0].id);
    }
  }, [activeUserId, activeProfile, isPlatformOwner, allTenants, myMemberships, activeTenantId, switchTenant]);

  const settings = useLiveQuery(
    async () =>
      resolvedTenantId
        ? await db.tenantSettings.where('tenant_id').equals(resolvedTenantId).first()
        : undefined,
    [resolvedTenantId]
  ) ?? null;

  const subscription = useLiveQuery(
    async () =>
      resolvedTenantId
        ? await db.subscriptions.where('tenant_id').equals(resolvedTenantId).first()
        : undefined,
    [resolvedTenantId]
  ) ?? null;

  const stores =
    useLiveQuery(
      async () =>
        resolvedTenantId
          ? await db.stores.where('tenant_id').equals(resolvedTenantId).toArray()
          : [],
      [resolvedTenantId]
    ) || [];

  const [selectedStoreIdState, setSelectedStoreIdState] = useState<string>(() => {
    return localStorage.getItem(`pos_tech_active_store_${activeTenantId}`) || '';
  });

  useEffect(() => {
    setSelectedStoreIdState(
      resolvedTenantId ? localStorage.getItem(`pos_tech_active_store_${resolvedTenantId}`) || '' : ''
    );
  }, [resolvedTenantId]);

  const activeStore =
    stores.find((s) => s.id === selectedStoreIdState) ||
    stores.find((s) => s.is_default) ||
    stores[0] ||
    null;
  const activeStoreId = activeStore?.id || '';

  const switchStore = useCallback(
    (storeId: string) => {
      setSelectedStoreIdState(storeId);
      if (resolvedTenantId) {
        localStorage.setItem(`pos_tech_active_store_${resolvedTenantId}`, storeId);
      }
    },
    [resolvedTenantId]
  );

  const trialDaysConfigured = trialConfig.trial_days || 7;

  const trialStatus: EvaluatedTrialStatus = desktopMode
    ? {
        isTrial: false,
        isPendingApproval: false,
        isPendingVerification: false,
        isUnderReview: false,
        isRejected: false,
        isConvertedToPaid: true,
        isExpired: false,
        isSuspended: false,
        trialDays: trialDaysConfigured,
        daysRemaining: 3650,
        hoursRemaining: 3650 * 24,
        secondsRemaining: 3650 * 86_400,
        initialDurationSeconds: 3650 * 86_400,
        consumedPercent: 0,
        startsAtIso: null,
        trialEndsAtIso: null,
        planName: 'Édition Bureau',
        eligibilityStatus: 'approved',
        clockTamperDetected: false,
      }
    : evaluateTrialStatus(
        activeTenant,
        subscription,
        isPlatformSuperAdminEmail(activeProfile?.email),
        serverClockOffsetMs,
        trialDaysConfigured
      );

  const refreshTrialStatus = useCallback(async () => {
    if (desktopMode) return;
    const supabase = getSupabaseClient();
    if (!supabase || !isOnline || !resolvedTenantId) return;
    const { data: sess } = await supabase.auth.getSession();
    if (!sess.session?.user) return;

    let rpcResult = await supabase.rpc('sync_and_expire_tenant_trial', {
      p_tenant_id: resolvedTenantId,
    });
    if (rpcResult.error && rpcResult.error.message.includes('sync_and_expire_tenant_trial')) {
      rpcResult = await supabase.rpc('get_tenant_trial_status', {
        p_tenant_id: resolvedTenantId,
      });
    }
    if (rpcResult.error || !rpcResult.data) return;

    const payload = rpcResult.data as {
      server_now?: string;
      status?: Subscription['status'];
      tenant_status?: Tenant['status'];
      starts_at?: string;
      trial_ends_at?: string;
      expires_at?: string;
      initial_duration_seconds?: number;
      seconds_remaining?: number;
      is_expired?: boolean;
    };

    if (payload.server_now) {
      const serverMs = Date.parse(payload.server_now);
      if (Number.isFinite(serverMs)) {
        setServerClockOffsetMs(serverMs - Date.now());
      }
    }

    const localSub = await db.subscriptions.where('tenant_id').equals(resolvedTenantId).first();
    if (localSub && (payload.trial_ends_at || payload.status)) {
      await db.subscriptions.update(localSub.id, {
        status: payload.status || localSub.status,
        starts_at: payload.starts_at || localSub.starts_at,
        trial_ends_at: payload.trial_ends_at ?? localSub.trial_ends_at,
        expires_at: payload.expires_at || localSub.expires_at,
        initial_trial_seconds:
          payload.initial_duration_seconds ?? localSub.initial_trial_seconds,
      });
    }
    const localTenant = await db.tenants.get(resolvedTenantId);
    if (localTenant && payload.tenant_status && payload.tenant_status !== localTenant.status) {
      await db.tenants.update(resolvedTenantId, { status: payload.tenant_status });
    }
    if (
      payload.status === 'trialing' ||
      payload.status === 'trial_expired' ||
      payload.tenant_status === 'trial' ||
      payload.tenant_status === 'trial_expired'
    ) {
      dispatchLocalDeduplicatedTrialAlert(
        resolvedTenantId,
        Number(payload.seconds_remaining ?? 0),
        Boolean(payload.is_expired)
      ).catch(() => {});
    }
  }, [desktopMode, resolvedTenantId, isOnline]);

  useEffect(() => {
    refreshTrialStatus();
    if (
      resolvedTenantId &&
      activeTenant &&
      activeTenant.status !== 'pending_approval' &&
      activeTenant.status !== 'suspended'
    ) {
      generateSmartTenantAlerts(resolvedTenantId).catch(() => {});
    }
  }, [refreshTrialStatus, resolvedTenantId, activeTenant?.status]);

  const pendingSyncCount = useLiveQuery(
    async () =>
      resolvedTenantId
        ? await db.syncQueue
            .where('tenant_id')
            .equals(resolvedTenantId)
            .filter((i) => i.status === 'pending' || i.status === 'failed')
            .count()
        : 0,
    [resolvedTenantId]
  ) ?? 0;

  // When authenticated with Supabase, automatically bind to the user's remote tenant if they have a membership
  useEffect(() => {
    if (desktopMode) return;
    const supabase = getSupabaseClient();
    if (!supabase || !isOnline) return;

    syncPublicSaasPlansFromSupabase();

    const attachRemoteTenant = async () => {
      const res = await syncRemoteTenantsAndAuth();
      setLastSyncAt(getLastSyncAt());
      if (
        res.firstTenantId &&
        (isPlatformOwner || (myMemberships || []).some((m) => m.tenant_id === res.firstTenantId)) &&
        (!resolvedTenantId || DEMO_TENANT_IDS.has(resolvedTenantId))
      ) {
        switchTenant(res.firstTenantId);
      }
      await refreshTrialStatus();
    };

    const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
      if (session?.user && (event === 'SIGNED_IN' || event === 'INITIAL_SESSION')) {
        attachRemoteTenant();
      }
    });

    attachRemoteTenant();

    return () => {
      sub.subscription.unsubscribe();
    };
  }, [resolvedTenantId, isOnline, isPlatformOwner, myMemberships, switchTenant, refreshTrialStatus]);

  const triggerSync = useCallback(async (includePull = false) => {
    if (!isOnline || isSyncing || !resolvedTenantId) {
      return { pushed: 0, pulled: 0, failed: 0 };
    }
    setIsSyncing(true);
    try {
      const result = await runSyncCycle(resolvedTenantId, simulatedOffline, includePull);
      setLastSyncAt(getLastSyncAt());
      generateSmartTenantAlerts(resolvedTenantId).catch(() => {});
      return { pushed: result.pushed, pulled: result.pulled, failed: result.failed };
    } finally {
      setIsSyncing(false);
    }
  }, [resolvedTenantId, isOnline, isSyncing, simulatedOffline]);

  // Auto-sync when connectivity returns or pending items exist while online
  useEffect(() => {
    if (desktopMode) return;
    if (isOnline && pendingSyncCount > 0 && !isSyncing) {
      const timer = setTimeout(() => {
        triggerSync();
      }, 900);
      return () => clearTimeout(timer);
    }
  }, [desktopMode, isOnline, pendingSyncCount, isSyncing, triggerSync]);

  const createTenant = useCallback(
    async (input: {
      name: string;
      business_type: string;
      email: string;
      phone: string;
      city: string;
      currency: string;
      tax_rate: number;
      ownerUserId: string;
      ownerName?: string;
      address?: string;
      taxId?: string;
      registrationNumber?: string;
      phoneVerified?: boolean;
      emailVerified?: boolean;
      idempotencyKey?: string;
      turnstileToken?: string;
      plan?: PublicPlanCode | 'trial';
      requireApproval?: boolean;
      approvalNote?: string;
      blankWorkspace?: boolean;
    }) => {
      if (desktopMode && allTenants && allTenants.length >= 1) {
        throw new Error('Édition Bureau mono-entreprise : une seule entreprise est gérée sur ce poste.');
      }
      const cleanEmail = (input.email || '').trim();
      if (!isValidEmail(cleanEmail)) {
        throw new Error(
          "Une adresse e-mail valide est obligatoire pour créer l'entreprise."
        );
      }

      const symbols = CURRENCY_SYMBOLS;
      const rawPlan = input.plan;
      const isIndependentTrial = rawPlan === 'trial';
      const chosenPlan: PublicPlanCode = isIndependentTrial ? 'starter' : rawPlan || 'starter';
      const rpcPlanArg = isIndependentTrial ? 'trial' : chosenPlan;

      const ownerProfile = await db.profiles.get(input.ownerUserId);
      const isSuper = isPlatformSuperAdminEmail(ownerProfile?.email);
      // Tariffs ALWAYS go through Super Admin approval; only independent trial ('trial') runs without approval
      const needsApproval = isIndependentTrial ? false : Boolean(input.requireApproval !== false && !isSuper);
      const keepBlank = Boolean(input.blankWorkspace || needsApproval);

      const latestTrialCfg = await syncIndependentTrialConfigFromSupabase();
      if (isIndependentTrial && !isSuper && !latestTrialCfg.enabled) {
        throw new Error(
          "L’essai gratuit indépendant est actuellement désactivé par l’administrateur. Veuillez choisir une formule tarifaire."
        );
      }
      const planDef = await db.saasPlans.where('code').equals(chosenPlan).first();

      const supabase = getSupabaseClient();
      if (supabase && isOnline) {
        const { data: sess } = await supabase.auth.getSession();
        if (sess.session?.user) {
          let createdId: string | null = null;

          if (isIndependentTrial) {
            const fps = await requestServerTrialFingerprints({
              email: cleanEmail,
              phone: input.phone,
              taxId: input.taxId,
              registrationNumber: input.registrationNumber,
              name: input.name,
              city: input.city,
              turnstileToken: input.turnstileToken,
            });
            if (fps.serverNow) {
              const sMs = Date.parse(fps.serverNow);
              if (Number.isFinite(sMs)) setServerClockOffsetMs(sMs - Date.now());
            }

            const evalRes = await supabase.rpc('evaluate_and_activate_trial', {
              p_idempotency_key: input.idempotencyKey || generateUuid(),
              p_name: input.name,
              p_business_type: input.business_type,
              p_email: cleanEmail,
              p_phone: input.phone || null,
              p_city: input.city,
              p_address: input.address || null,
              p_currency: input.currency,
              p_currency_symbol: symbols[input.currency] || input.currency,
              p_tax_rate: input.tax_rate,
              p_tax_id: input.taxId || null,
              p_registration_number: input.registrationNumber || null,
              p_email_hash: fps.emailHash,
              p_phone_hash: fps.phoneHash,
              p_tax_id_hash: fps.taxIdHash,
              p_reg_number_hash: fps.regNumberHash,
              p_ip_hash: fps.ipHash,
              p_device_hash: fps.deviceHash,
              p_name_city_hash: fps.nameCityHash,
              p_phone_verified: Boolean(input.phoneVerified || fps.phoneVerified),
              p_email_verified: Boolean(input.emailVerified ?? sess.session.user.email_confirmed_at),
              p_captcha_passed: fps.captchaPassed,
            });

            if (!evalRes.error && evalRes.data && (evalRes.data as { tenant_id?: string }).tenant_id) {
              createdId = String((evalRes.data as { tenant_id: string }).tenant_id);
            } else if (
              evalRes.error &&
              !evalRes.error.message.includes('evaluate_and_activate_trial')
            ) {
              throw new Error(evalRes.error.message);
            }
          }

          if (!createdId) {
            let rpcRes = await supabase.rpc('bootstrap_tenant_for_user', {
              p_name: input.name,
              p_business_type: input.business_type,
              p_email: cleanEmail,
              p_phone: input.phone,
              p_city: input.city,
              p_currency: input.currency,
              p_currency_symbol: symbols[input.currency] || input.currency,
              p_tax_rate: input.tax_rate,
              p_plan: rpcPlanArg,
            });
            if (rpcRes.error && rpcRes.error.message.includes('p_plan')) {
              rpcRes = await supabase.rpc('bootstrap_tenant_for_user', {
                p_name: input.name,
                p_business_type: input.business_type,
                p_email: input.email,
                p_phone: input.phone,
                p_city: input.city,
                p_currency: input.currency,
                p_currency_symbol: symbols[input.currency] || input.currency,
                p_tax_rate: input.tax_rate,
              });
            }
            if (rpcRes.error) {
              throw new Error(rpcRes.error.message);
            }
            if (rpcRes.data) {
              createdId = String(rpcRes.data);
            }
          }

          if (createdId) {
            if (needsApproval) {
              const nowIso = new Date().toISOString();
              await supabase
                .from('tenants')
                .update({
                  status: 'pending_approval',
                  owner_user_id: input.ownerUserId,
                  owner_name:
                    input.ownerName?.trim() || ownerProfile?.full_name || cleanEmail.split('@')[0],
                  requested_plan: chosenPlan,
                  approval_note: input.approvalNote?.trim() || null,
                  updated_at: nowIso,
                })
                .eq('id', createdId);
              await supabase
                .from('subscriptions')
                .update({
                  status: 'pending_approval',
                  plan: chosenPlan,
                  trial_ends_at: null,
                  updated_at: nowIso,
                })
                .eq('tenant_id', createdId);
            }
            if (keepBlank) {
              await supabase.from('categories').delete().eq('tenant_id', createdId);
            }
            await syncRemoteTenantsAndAuth();
            setLastSyncAt(getLastSyncAt());
            if (keepBlank) {
              await db.categories.where('tenant_id').equals(createdId).delete();
            }
            const createdRemote = await db.tenants.get(createdId);
            if (createdRemote) {
              if (needsApproval && createdRemote.status !== 'pending_approval') {
                await db.tenants.update(createdId, {
                  status: 'pending_approval',
                  owner_user_id: input.ownerUserId,
                  owner_name:
                    input.ownerName?.trim() || ownerProfile?.full_name || cleanEmail.split('@')[0],
                  requested_plan: chosenPlan,
                  approval_note: input.approvalNote?.trim() || undefined,
                });
                const localSub = await db.subscriptions.where('tenant_id').equals(createdId).first();
                if (localSub) {
                  await db.subscriptions.update(localSub.id, {
                    status: 'pending_approval',
                    plan: chosenPlan,
                    trial_ends_at: undefined,
                  });
                }
                const updatedRemote = await db.tenants.get(createdId);
                if (updatedRemote) {
                  dispatchApprovalRequestNotificationAndEmail({
                    tenant: updatedRemote,
                    planCode: chosenPlan,
                    note: input.approvalNote?.trim(),
                    isOnline,
                  }).catch(() => {});
                  switchTenant(updatedRemote.id);
                  return updatedRemote;
                }
              }
              if (needsApproval) {
                dispatchApprovalRequestNotificationAndEmail({
                  tenant: createdRemote,
                  planCode: chosenPlan,
                  note: input.approvalNote?.trim(),
                  isOnline,
                }).catch(() => {});
              }
              switchTenant(createdRemote.id);
              return createdRemote;
            }
          }
        }
      }

      if (!isSuper && !needsApproval) {
        const memberships = await db.tenantUsers.where('user_id').equals(input.ownerUserId).toArray();
        const memberTenantIds = memberships.map((m) => m.tenant_id);
        if (memberTenantIds.length > 0) {
          const existingSubs = await db.subscriptions.where('tenant_id').anyOf(memberTenantIds).toArray();
          if (existingSubs.some((s) => s.status === 'trialing')) {
            throw new Error(
              'Vous bénéficiez déjà d’un essai gratuit ou votre période d’essai a déjà été utilisée.'
            );
          }
        }
      }

      const { effectiveNowMs } = getMonotonicEffectiveNowMs(serverClockOffsetMs);
      const now = new Date(effectiveNowMs).toISOString();
      const trialEndIso = new Date(effectiveNowMs + latestTrialCfg.trial_days * 86_400_000).toISOString();
      const paidEndIso = new Date(effectiveNowMs + 365 * 86400_000).toISOString();

      const planDays = Math.max(1, planDef?.duration_days || 30);
      const planEndIso = new Date(effectiveNowMs + planDays * 86400_000).toISOString();

      const tenantId = generateUuid();
      const slug = input.name
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/(^-|-$)/g, '');

      const newTenant: Tenant = {
        id: tenantId,
        name: input.name,
        slug: `${slug}-${Math.floor(10 + Math.random() * 89)}`,
        business_type: input.business_type,
        email: cleanEmail,
        phone: input.phone,
        address: 'Adresse principale',
        city: input.city,
        country: 'Haïti',
        status: isSuper ? 'active' : needsApproval ? 'pending_approval' : 'trial',
        license_key: `POSTECH-${(isIndependentTrial ? 'TRIAL' : chosenPlan).toUpperCase()}-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`,
        owner_user_id: input.ownerUserId,
        owner_name: input.ownerName?.trim() || ownerProfile?.full_name || cleanEmail.split('@')[0],
        requested_plan: isIndependentTrial ? undefined : chosenPlan,
        approval_note: input.approvalNote?.trim() || undefined,
        created_at: now,
        updated_at: now,
      };

      const newSettings: TenantSettings = {
        id: generateUuid(),
        tenant_id: tenantId,
        currency: input.currency,
        currency_symbol: symbols[input.currency] || input.currency,
        tax_rate: input.tax_rate,
        date_format: 'DD/MM/YYYY',
        locale: 'fr-FR',
        receipt_width: '80mm',
        receipt_header: input.name.toUpperCase(),
        receipt_footer: 'Merci de votre visite !',
        document_watermark_enabled: true,
        document_show_qr: false,
        document_font_family: 'Georgia',
        allow_partial_payments: true,
        low_stock_default_threshold: 10,
        mobile_money_fees: DEFAULT_MOBILE_MONEY_FEES,
        mobile_money_opening_balances: { moncash: 0, natcash: 0 },
        updated_at: now,
      };

      const newSub: Subscription = {
        id: generateUuid(),
        tenant_id: tenantId,
        plan: chosenPlan,
        status: isSuper ? 'active' : needsApproval ? 'pending_approval' : 'trialing',
        monthly_price: isIndependentTrial ? 0 : planDef?.monthly_price ?? 0,
        max_users: (isIndependentTrial ? latestTrialCfg.max_users : planDef?.max_users) ?? 9999,
        max_products: (isIndependentTrial ? latestTrialCfg.max_products : planDef?.max_products) ?? 999999,
        max_stores: (isIndependentTrial ? latestTrialCfg.max_stores : planDef?.max_stores) ?? 9999,
        starts_at: now,
        trial_ends_at: isSuper || needsApproval ? undefined : trialEndIso,
        expires_at: isSuper ? paidEndIso : needsApproval ? planEndIso : trialEndIso,
        created_at: now,
        updated_at: now,
      };

      const adminRole = await db.roles.where('code').equals('tenant_admin').first();
      const catId = generateUuid();
      const defaultStoreId = generateUuid();

      await db.transaction(
        'rw',
        [
          db.tenants,
          db.tenantSettings,
          db.subscriptions,
          db.tenantUsers,
          db.categories,
          db.cashRegisters,
          db.stores,
        ],
        async () => {
          await db.tenants.add(newTenant);
          await db.tenantSettings.add(newSettings);
          await db.subscriptions.add(newSub);
          if (adminRole) {
            await db.tenantUsers.add({
              id: generateUuid(),
              tenant_id: tenantId,
              user_id: input.ownerUserId,
              role_id: adminRole.id,
              is_active: true,
              created_at: now,
            });
          }
          await db.stores.add({
            id: defaultStoreId,
            tenant_id: tenantId,
            name: 'Magasin principal',
            code: 'PRINC',
            store_type: 'retail',
            address: 'Adresse principale',
            city: input.city,
            phone: input.phone,
            is_default: true,
            is_active: true,
            created_at: now,
            updated_at: now,
          });
          if (!keepBlank) {
            await db.categories.add({
              id: catId,
              tenant_id: tenantId,
              name: 'Boissons',
              icon: 'CupSoda',
              color: '#0875F9',
              sort_order: 1,
              created_at: now,
              updated_at: now,
            });
          }
          await db.cashRegisters.add({
            id: generateUuid(),
            tenant_id: tenantId,
            name: 'Caisse Principale #01',
            status: 'open',
            opening_balance: 0,
            current_balance: 0,
            opened_by: input.ownerUserId,
            opened_at: now,
            store_name: 'Magasin principal',
          });
        }
      );

      if (needsApproval) {
        dispatchApprovalRequestNotificationAndEmail({
          tenant: newTenant,
          planCode: chosenPlan,
          note: input.approvalNote?.trim(),
          isOnline,
        }).catch(() => {});
      }

      switchTenant(tenantId);
      return newTenant;
    },
    [isOnline, serverClockOffsetMs, switchTenant]
  );

  const updatePendingTenantPlan = useCallback(
    async (tenantId: string, plan: PublicPlanCode) => {
      const now = new Date().toISOString();
      const planDef = await db.saasPlans.where('code').equals(plan).first();
      const planDays = Math.max(1, planDef?.duration_days || 30);
      const nextExpiresIso = new Date(Date.now() + planDays * 86400_000).toISOString();

      await db.tenants.update(tenantId, {
        requested_plan: plan,
        updated_at: now,
      });
      const sub = await db.subscriptions.where('tenant_id').equals(tenantId).first();
      if (sub) {
        await db.subscriptions.update(sub.id, {
          plan,
          monthly_price: planDef?.monthly_price ?? 0,
          max_users: planDef?.max_users ?? 9999,
          max_products: planDef?.max_products ?? 999999,
          max_stores: planDef?.max_stores ?? 9999,
          expires_at: nextExpiresIso,
          updated_at: now,
        });
      }

      const supabase = getSupabaseClient();
      if (supabase && isOnline) {
        try {
          await supabase
            .from('tenants')
            .update({ requested_plan: plan, updated_at: now })
            .eq('id', tenantId);
          if (sub) {
            await supabase
              .from('subscriptions')
              .update({
                plan,
                monthly_price: planDef?.monthly_price ?? 0,
                max_users: planDef?.max_users ?? 9999,
                max_products: planDef?.max_products ?? 999999,
                expires_at: nextExpiresIso,
                updated_at: now,
              })
              .eq('id', sub.id);
          }
        } catch {
          // Local update already succeeded
        }
      }

      const updatedTenant = await db.tenants.get(tenantId);
      if (updatedTenant && updatedTenant.status === 'pending_approval') {
        dispatchApprovalRequestNotificationAndEmail({
          tenant: updatedTenant,
          planCode: plan,
          note: updatedTenant.approval_note || `Formule modifiée vers ${plan.toUpperCase()}`,
          isOnline,
        }).catch(() => {});
      }
    },
    [isOnline]
  );

  return (
    <TenantContext.Provider
      value={{
        tenants,
        activeTenant,
        activeTenantId: resolvedTenantId,
        stores,
        activeStore,
        activeStoreId,
        switchStore,
        settings,
        subscription,
        trialStatus,
        isTenantLoading,
        refreshTrialStatus,
        switchTenant,
        createTenant,
        updatePendingTenantPlan,
        trialConfig,
        isOnline,
        simulatedOffline,
        setSimulatedOffline,
        isSyncing,
        pendingSyncCount,
        lastSyncAt,
        syncMode: !desktopMode && isSupabaseConfigured() ? 'supabase' : 'local',
        triggerSync,
      }}
    >
      {children}
    </TenantContext.Provider>
  );
};

export function useTenant() {
  const ctx = useContext(TenantContext);
  if (!ctx) throw new Error('useTenant must be used within TenantProvider');
  return ctx;
}

export function getInitialTenantId(): string {
  const current = localStorage.getItem(ACTIVE_TENANT_KEY);
  if (current) return current;
  const legacy = localStorage.getItem(LEGACY_ACTIVE_TENANT_KEY);
  if (legacy) {
    localStorage.setItem(ACTIVE_TENANT_KEY, legacy);
    localStorage.removeItem(LEGACY_ACTIVE_TENANT_KEY);
    return legacy;
  }
  return '';
}
