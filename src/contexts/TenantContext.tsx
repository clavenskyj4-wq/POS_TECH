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
import { isValidEmail } from '../utils/validators';
import {
  evaluateTrialStatus,
  getMonotonicEffectiveNowMs,
  TRIAL_DURATION_MS,
  type EvaluatedTrialStatus,
} from '../utils/trialSecurity';
import { generateSmartTenantAlerts } from '../services/smartAlertService';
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
    plan?: PublicPlanCode;
  }) => Promise<Tenant>;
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
const ACTIVE_USER_KEY = 'pos_tech_active_user_id';
const DEFAULT_TENANT_ID = '11111111-1111-4111-8111-111111111111';

export const TenantProvider: React.FC<{
  activeTenantId: string;
  setActiveTenantId: (id: string) => void;
  children: React.ReactNode;
}> = ({ activeTenantId, setActiveTenantId, children }) => {
  const { isOnline, simulatedOffline, setSimulatedOffline } = useOnlineStatus();
  const [isSyncing, setIsSyncing] = useState(false);
  const [lastSyncAt, setLastSyncAt] = useState<string>(() => getLastSyncAt());
  const [serverClockOffsetMs, setServerClockOffsetMs] = useState<number>(0);

  const tenants = useLiveQuery(() => db.tenants.toArray(), []) || [];
  const activeTenant = useLiveQuery(() => db.tenants.get(activeTenantId), [activeTenantId]) ?? null;
  const settings = useLiveQuery(
    () => db.tenantSettings.where('tenant_id').equals(activeTenantId).first(),
    [activeTenantId]
  ) ?? null;
  const subscription = useLiveQuery(
    () => db.subscriptions.where('tenant_id').equals(activeTenantId).first(),
    [activeTenantId]
  ) ?? null;

  const stores =
    useLiveQuery(
      () => db.stores.where('tenant_id').equals(activeTenantId).toArray(),
      [activeTenantId]
    ) || [];

  const [selectedStoreIdState, setSelectedStoreIdState] = useState<string>(() => {
    return localStorage.getItem(`pos_tech_active_store_${activeTenantId}`) || '';
  });

  useEffect(() => {
    setSelectedStoreIdState(localStorage.getItem(`pos_tech_active_store_${activeTenantId}`) || '');
  }, [activeTenantId]);

  const activeStore =
    stores.find((s) => s.id === selectedStoreIdState) ||
    stores.find((s) => s.is_default) ||
    stores[0] ||
    null;
  const activeStoreId = activeStore?.id || '';

  const switchStore = useCallback(
    (storeId: string) => {
      setSelectedStoreIdState(storeId);
      localStorage.setItem(`pos_tech_active_store_${activeTenantId}`, storeId);
    },
    [activeTenantId]
  );

  const activeProfile = useLiveQuery(async () => {
    const uid = localStorage.getItem(ACTIVE_USER_KEY);
    if (!uid || uid === 'signed_out') return undefined;
    return db.profiles.get(uid);
  }, [activeTenantId]) ?? null;

  const trialStatus = evaluateTrialStatus(
    activeTenant,
    subscription,
    Boolean(activeProfile?.is_platform_super_admin),
    serverClockOffsetMs
  );

  const switchTenant = useCallback(
    (tenantId: string) => {
      setActiveTenantId(tenantId);
      localStorage.setItem(ACTIVE_TENANT_KEY, tenantId);
    },
    [setActiveTenantId]
  );

  const refreshTrialStatus = useCallback(async () => {
    const supabase = getSupabaseClient();
    if (!supabase || !isOnline || !activeTenantId) return;
    const { data: sess } = await supabase.auth.getSession();
    if (!sess.session?.user) return;

    const { data, error } = await supabase.rpc('get_tenant_trial_status', {
      p_tenant_id: activeTenantId,
    });
    if (error || !data) return;

    const payload = data as {
      server_now?: string;
      status?: Subscription['status'];
      tenant_status?: Tenant['status'];
      trial_ends_at?: string;
      expires_at?: string;
      is_expired?: boolean;
    };

    if (payload.server_now) {
      const serverMs = Date.parse(payload.server_now);
      if (Number.isFinite(serverMs)) {
        setServerClockOffsetMs(serverMs - Date.now());
      }
    }

    const localSub = await db.subscriptions.where('tenant_id').equals(activeTenantId).first();
    if (localSub && (payload.trial_ends_at || payload.status)) {
      await db.subscriptions.update(localSub.id, {
        status: payload.status || localSub.status,
        trial_ends_at: payload.trial_ends_at || localSub.trial_ends_at,
        expires_at: payload.expires_at || localSub.expires_at,
      });
    }
    const localTenant = await db.tenants.get(activeTenantId);
    if (localTenant && payload.tenant_status && payload.tenant_status !== localTenant.status) {
      await db.tenants.update(activeTenantId, { status: payload.tenant_status });
    }
  }, [activeTenantId, isOnline]);

  useEffect(() => {
    refreshTrialStatus();
    if (activeTenantId) {
      generateSmartTenantAlerts(activeTenantId).catch(() => {});
    }
  }, [refreshTrialStatus, activeTenantId]);

  const pendingSyncCount = useLiveQuery(
    () =>
      db.syncQueue
        .where('tenant_id')
        .equals(activeTenantId)
        .filter((i) => i.status === 'pending' || i.status === 'failed')
        .count(),
    [activeTenantId]
  ) ?? 0;

  // When authenticated with Supabase, automatically bind to the user's remote tenant if still on demo tenant
  useEffect(() => {
    const supabase = getSupabaseClient();
    if (!supabase || !isOnline) return;

    syncPublicSaasPlansFromSupabase();

    const attachRemoteTenant = async () => {
      const res = await syncRemoteTenantsAndAuth();
      setLastSyncAt(getLastSyncAt());
      if (res.firstTenantId && DEMO_TENANT_IDS.has(activeTenantId)) {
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
  }, [activeTenantId, isOnline, switchTenant, refreshTrialStatus]);

  const triggerSync = useCallback(async (includePull = false) => {
    if (!isOnline || isSyncing) {
      return { pushed: 0, pulled: 0, failed: 0 };
    }
    setIsSyncing(true);
    try {
      const result = await runSyncCycle(activeTenantId, simulatedOffline, includePull);
      setLastSyncAt(getLastSyncAt());
      generateSmartTenantAlerts(activeTenantId).catch(() => {});
      return { pushed: result.pushed, pulled: result.pulled, failed: result.failed };
    } finally {
      setIsSyncing(false);
    }
  }, [activeTenantId, isOnline, isSyncing, simulatedOffline]);

  // Auto-sync when connectivity returns or pending items exist while online
  useEffect(() => {
    if (isOnline && pendingSyncCount > 0 && !isSyncing) {
      const timer = setTimeout(() => {
        triggerSync();
      }, 900);
      return () => clearTimeout(timer);
    }
  }, [isOnline, pendingSyncCount, isSyncing, triggerSync]);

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
      plan?: PublicPlanCode;
    }) => {
      const cleanEmail = (input.email || '').trim();
      if (!isValidEmail(cleanEmail)) {
        throw new Error(
          "Une adresse e-mail valide est obligatoire pour démarrer l'essai gratuit de 7 jours."
        );
      }

      const symbols = CURRENCY_SYMBOLS;
      const chosenPlan: PublicPlanCode = input.plan || 'starter';

      const supabase = getSupabaseClient();
      if (supabase && isOnline) {
        const { data: sess } = await supabase.auth.getSession();
        if (sess.session?.user) {
          let rpcRes = await supabase.rpc('bootstrap_tenant_for_user', {
            p_name: input.name,
            p_business_type: input.business_type,
            p_email: cleanEmail,
            p_phone: input.phone,
            p_city: input.city,
            p_currency: input.currency,
            p_currency_symbol: symbols[input.currency] || input.currency,
            p_tax_rate: input.tax_rate,
            p_plan: chosenPlan,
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
            await syncRemoteTenantsAndAuth();
            setLastSyncAt(getLastSyncAt());
            const createdRemote = await db.tenants.get(String(rpcRes.data));
            if (createdRemote) {
              switchTenant(createdRemote.id);
              return createdRemote;
            }
          }
        }
      }

      const ownerProfile = await db.profiles.get(input.ownerUserId);
      const isSuper = Boolean(ownerProfile?.is_platform_super_admin);

      if (!isSuper) {
        const memberships = await db.tenantUsers.where('user_id').equals(input.ownerUserId).toArray();
        const memberTenantIds = memberships.map((m) => m.tenant_id);
        if (memberTenantIds.length > 0) {
          const existingSubs = await db.subscriptions.where('tenant_id').anyOf(memberTenantIds).toArray();
          if (existingSubs.some((s) => s.status === 'trialing')) {
            throw new Error(
              'Vous bénéficiez déjà d’un essai gratuit de 7 jours ou votre période d’essai a déjà été utilisée.'
            );
          }
        }
      }

      const { effectiveNowMs } = getMonotonicEffectiveNowMs(serverClockOffsetMs);
      const now = new Date(effectiveNowMs).toISOString();
      const trialEndIso = new Date(effectiveNowMs + TRIAL_DURATION_MS).toISOString();
      const paidEndIso = new Date(effectiveNowMs + 365 * 86400_000).toISOString();

      const planDef = await db.saasPlans.where('code').equals(chosenPlan).first();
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
        status: isSuper ? 'active' : 'trial',
        license_key: `POSTECH-${chosenPlan.toUpperCase()}-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`,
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
        allow_partial_payments: true,
        low_stock_default_threshold: 10,
        mobile_money_fees: DEFAULT_MOBILE_MONEY_FEES,
        updated_at: now,
      };

      const newSub: Subscription = {
        id: generateUuid(),
        tenant_id: tenantId,
        plan: chosenPlan,
        status: isSuper ? 'active' : 'trialing',
        monthly_price: planDef?.monthly_price ?? 0,
        max_users: planDef?.max_users ?? 9999,
        max_products: planDef?.max_products ?? 999999,
        max_stores: planDef?.max_stores ?? 9999,
        starts_at: now,
        trial_ends_at: isSuper ? undefined : trialEndIso,
        expires_at: isSuper ? paidEndIso : trialEndIso,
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

      switchTenant(tenantId);
      return newTenant;
    },
    [isOnline, serverClockOffsetMs, switchTenant]
  );

  return (
    <TenantContext.Provider
      value={{
        tenants,
        activeTenant,
        activeTenantId,
        stores,
        activeStore,
        activeStoreId,
        switchStore,
        settings,
        subscription,
        trialStatus,
        refreshTrialStatus,
        switchTenant,
        createTenant,
        isOnline,
        simulatedOffline,
        setSimulatedOffline,
        isSyncing,
        pendingSyncCount,
        lastSyncAt,
        syncMode: isSupabaseConfigured() ? 'supabase' : 'local',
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
  return DEFAULT_TENANT_ID;
}
