import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../offline/dexieDb';
import { getSupabaseClient } from '../database/supabaseClient';
import { DEMO_TENANT_IDS, syncRemoteTenantsAndAuth } from '../sync/syncEngine';
import { recordAuditEvent } from '../services/auditService';
import { isPlatformSuperAdminEmail } from '../utils/superAdminAuth';
import type { PermissionCode, Profile, Role, RoleCode } from '../types/database';

interface AuthContextValue {
  user: Profile | null;
  activeRole: Role | null;
  permissions: PermissionCode[];
  isAuthenticated: boolean;
  isPlatformOwner: boolean;
  isLoading: boolean;
  supabaseEmail: string | null;
  supabaseUserId: string | null;
  welcomeVisible: boolean;
  dismissWelcome: () => void;
  inactivityLoggedOut: boolean;
  clearInactivityNotice: () => void;
  isTerminalLocked: boolean;
  hasConfiguredPins: boolean;
  lockTerminal: () => Promise<void>;
  unlockWithPin: (tenantId: string, pin: string) => Promise<{ switched: boolean; userName: string }>;
  unlockWithoutPinFallback: () => void;
  hasPermission: (perm: PermissionCode) => boolean;
  signInWithSupabase: (email: string, password: string) => Promise<void>;
  signUpWithSupabase: (email: string, password: string, fullName: string) => Promise<{ needsEmailConfirmation: boolean }>;
  signInLocal: (email: string) => Promise<void>;
  signOut: (reason?: 'manual' | 'inactivity') => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);
const ACTIVE_USER_KEY = 'pos_tech_active_user_id';
const LEGACY_ACTIVE_USER_KEY = 'pos_pro_active_user_id';
const LAST_ACTIVITY_KEY = 'pos_tech_last_activity_at';
const LEGACY_LAST_ACTIVITY_KEY = 'pos_pro_last_activity_at';
const TERMINAL_LOCKED_KEY = 'pos_tech_terminal_locked';
export const INACTIVITY_TIMEOUT_MS = 45 * 60 * 1000; // 45 minutes

function readAndMigrateKey(newKey: string, legacyKey: string): string | null {
  const cur = localStorage.getItem(newKey);
  if (cur) return cur;
  const legacy = localStorage.getItem(legacyKey);
  if (legacy) {
    localStorage.setItem(newKey, legacy);
    localStorage.removeItem(legacyKey);
    return legacy;
  }
  return null;
}

export const AuthProvider: React.FC<{
  activeTenantId: string;
  children: React.ReactNode;
}> = ({ activeTenantId, children }) => {
  const [activeUserId, setActiveUserId] = useState<string | null>(() => {
    const saved = readAndMigrateKey(ACTIVE_USER_KEY, LEGACY_ACTIVE_USER_KEY);
    if (!saved || saved === 'signed_out') return null;
    return saved;
  });
  const [supabaseEmail, setSupabaseEmail] = useState<string | null>(null);
  const [supabaseUserId, setSupabaseUserId] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [welcomeVisible, setWelcomeVisible] = useState<boolean>(false);
  const [inactivityLoggedOut, setInactivityLoggedOut] = useState(false);
  const [isTerminalLocked, setIsTerminalLocked] = useState<boolean>(
    () => localStorage.getItem(TERMINAL_LOCKED_KEY) === '1'
  );

  const lastWriteRef = useRef<number>(Date.now());
  const explicitLoginPendingRef = useRef<boolean>(false);

  const hasConfiguredPins =
    useLiveQuery(async () => {
      if (!activeTenantId) return false;
      const members = await db.tenantUsers.where('tenant_id').equals(activeTenantId).toArray();
      return members.some((m) => m.is_active && Boolean(m.pin_code && m.pin_code.trim().length > 0));
    }, [activeTenantId]) ?? false;

  const user = useLiveQuery(
    async () => (activeUserId ? await db.profiles.get(activeUserId) : undefined),
    [activeUserId]
  ) ?? null;

  const membership = useLiveQuery(
    async () => {
      if (!activeUserId || !activeTenantId) return undefined;
      return db.tenantUsers
        .where('[tenant_id+user_id]')
        .equals([activeTenantId, activeUserId])
        .first();
    },
    [activeUserId, activeTenantId]
  );

  const activeRole = useLiveQuery(
    async () => {
      if (!membership) {
        if (isPlatformSuperAdminEmail(user?.email)) {
          return db.roles.where('code').equals('super_admin').first();
        }
        if (user && DEMO_TENANT_IDS.has(activeTenantId)) {
          return (
            (await db.roles.get('r002-0002-4000-8000-000000000002')) ||
            (await db.roles.where('code').equals('tenant_admin').first())
          );
        }
        return undefined;
      }
      return db.roles.get(membership.role_id);
    },
    [membership, user?.id, user?.is_platform_super_admin, activeTenantId]
  ) ?? null;

  const permissions = useLiveQuery(
    async () => {
      if (!activeRole) return [] as PermissionCode[];
      const rps = await db.rolePermissions.where('role_id').equals(activeRole.id).toArray();
      const permIds = rps.map((r) => r.permission_id);
      if (permIds.length === 0) return [] as PermissionCode[];
      const perms = await db.permissions.where('id').anyOf(permIds).toArray();
      return perms.map((p) => p.code);
    },
    [activeRole?.id]
  ) || [];

  const markUserLoggedIn = useCallback(() => {
    const now = Date.now();
    lastWriteRef.current = now;
    explicitLoginPendingRef.current = false;
    localStorage.setItem(LAST_ACTIVITY_KEY, String(now));
    setInactivityLoggedOut(false);
    setWelcomeVisible(true);
  }, []);

  const signOut = useCallback(async (reason: 'manual' | 'inactivity' = 'manual') => {
    explicitLoginPendingRef.current = false;
    const supabase = getSupabaseClient();
    if (supabase) {
      await supabase.auth.signOut().catch(() => {});
    }
    setSupabaseEmail(null);
    setSupabaseUserId(null);
    setActiveUserId(null);
    setWelcomeVisible(false);
    setIsTerminalLocked(false);
    localStorage.setItem(ACTIVE_USER_KEY, 'signed_out');
    localStorage.removeItem(LAST_ACTIVITY_KEY);
    localStorage.removeItem(TERMINAL_LOCKED_KEY);
    if (reason === 'inactivity') {
      setInactivityLoggedOut(true);
    }
  }, []);

  // 45-minute inactivity auto-logout monitor
  const isAuthenticated = Boolean(activeUserId && user);

  useEffect(() => {
    if (!isAuthenticated) return;

    const existingLast = Number(readAndMigrateKey(LAST_ACTIVITY_KEY, LEGACY_LAST_ACTIVITY_KEY) || 0);
    if (existingLast > 0 && Date.now() - existingLast >= INACTIVITY_TIMEOUT_MS) {
      signOut('inactivity');
      return;
    }
    if (!existingLast) {
      const now = Date.now();
      lastWriteRef.current = now;
      localStorage.setItem(LAST_ACTIVITY_KEY, String(now));
    }

    const recordActivity = () => {
      const now = Date.now();
      if (now - lastWriteRef.current > 10_000) {
        lastWriteRef.current = now;
        localStorage.setItem(LAST_ACTIVITY_KEY, String(now));
      }
    };

    const events: (keyof WindowEventMap)[] = [
      'mousemove',
      'mousedown',
      'keydown',
      'touchstart',
      'scroll',
      'click',
    ];
    events.forEach((evt) => window.addEventListener(evt, recordActivity, { passive: true }));

    const checkInactivity = () => {
      const lastAct = Number(localStorage.getItem(LAST_ACTIVITY_KEY) || lastWriteRef.current);
      if (Date.now() - lastAct >= INACTIVITY_TIMEOUT_MS) {
        signOut('inactivity');
      }
    };

    const interval = window.setInterval(checkInactivity, 15_000);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        checkInactivity();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);

    return () => {
      events.forEach((evt) => window.removeEventListener(evt, recordActivity));
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [isAuthenticated, signOut]);

  useEffect(() => {
    const supabase = getSupabaseClient();
    if (!supabase) return;

    const hydrateSession = async (
      sessionUser: { id: string; email?: string; user_metadata?: Record<string, unknown> } | null,
      triggerWelcome = false
    ) => {
      if (!sessionUser?.email) {
        setSupabaseEmail(null);
        setSupabaseUserId(null);
        return;
      }
      setSupabaseEmail(sessionUser.email);
      setSupabaseUserId(sessionUser.id);
      const existing = await db.profiles.get(sessionUser.id);
      if (!existing) {
        const now = new Date().toISOString();
        await db.profiles.put({
          id: sessionUser.id,
          full_name: String(sessionUser.user_metadata?.full_name || sessionUser.email.split('@')[0]),
          email: sessionUser.email,
          is_platform_super_admin: false,
          created_at: now,
          updated_at: now,
        });
      }
      setActiveUserId(sessionUser.id);
      localStorage.setItem(ACTIVE_USER_KEY, sessionUser.id);
      if (triggerWelcome) {
        markUserLoggedIn();
      }
      await syncRemoteTenantsAndAuth();
    };

    supabase.auth.getSession().then(({ data }) => {
      if (data.session?.user) {
        hydrateSession(data.session.user, false);
      }
    });

    const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
      if (session?.user) {
        const shouldShowWelcome = event === 'SIGNED_IN' && explicitLoginPendingRef.current;
        hydrateSession(session.user, shouldShowWelcome);
      } else {
        setSupabaseEmail(null);
        setSupabaseUserId(null);
      }
    });

    return () => {
      sub.subscription.unsubscribe();
    };
  }, [markUserLoggedIn]);

  const isPlatformOwner = Boolean(
    user &&
      isPlatformSuperAdminEmail(user.email) &&
      (!supabaseEmail || isPlatformSuperAdminEmail(supabaseEmail))
  );

  const hasPermission = useCallback(
    (perm: PermissionCode) => {
      if (perm === 'saas.admin') {
        return isPlatformOwner;
      }
      if (isPlatformOwner) return true;
      return permissions.includes(perm);
    },
    [permissions, isPlatformOwner]
  );

  const signInWithSupabase = useCallback(async (email: string, password: string) => {
    const supabase = getSupabaseClient();
    if (!supabase) {
      throw new Error('Supabase non configuré. Utilisez la connexion locale ou configurez vos clés dans Paramètres.');
    }
    setIsLoading(true);
    explicitLoginPendingRef.current = true;
    try {
      const { data, error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
      if (error) {
        explicitLoginPendingRef.current = false;
        throw error;
      }
      if (data.user) {
        setSupabaseEmail(data.user.email || email.trim());
        setSupabaseUserId(data.user.id);
        const existing = await db.profiles.get(data.user.id);
        if (!existing) {
          const now = new Date().toISOString();
          await db.profiles.put({
            id: data.user.id,
            full_name: String(data.user.user_metadata?.full_name || email.split('@')[0]),
            email: data.user.email || email.trim(),
            is_platform_super_admin: false,
            created_at: now,
            updated_at: now,
          });
        }
        setActiveUserId(data.user.id);
        localStorage.setItem(ACTIVE_USER_KEY, data.user.id);
        markUserLoggedIn();
        await syncRemoteTenantsAndAuth();
      }
    } catch (err) {
      explicitLoginPendingRef.current = false;
      throw err;
    } finally {
      setIsLoading(false);
    }
  }, [markUserLoggedIn]);

  const signUpWithSupabase = useCallback(async (email: string, password: string, fullName: string) => {
    const supabase = getSupabaseClient();
    if (!supabase) {
      throw new Error('Supabase non configuré. Veuillez renseigner VITE_SUPABASE_URL et VITE_SUPABASE_ANON_KEY.');
    }
    setIsLoading(true);
    explicitLoginPendingRef.current = true;
    try {
      const { data, error } = await supabase.auth.signUp({
        email: email.trim(),
        password,
        options: {
          data: { full_name: fullName.trim() },
        },
      });
      if (error) {
        explicitLoginPendingRef.current = false;
        throw error;
      }
      if (data.user && data.session) {
        setSupabaseEmail(data.user.email || email.trim());
        setSupabaseUserId(data.user.id);
        const now = new Date().toISOString();
        const newProfile: Profile = {
          id: data.user.id,
          full_name: fullName.trim(),
          email: email.trim(),
          is_platform_super_admin: false,
          created_at: now,
          updated_at: now,
        };
        await db.profiles.put(newProfile);
        setActiveUserId(newProfile.id);
        localStorage.setItem(ACTIVE_USER_KEY, newProfile.id);
        markUserLoggedIn();
        await syncRemoteTenantsAndAuth();
        return { needsEmailConfirmation: false };
      }
      explicitLoginPendingRef.current = false;
      return { needsEmailConfirmation: true };
    } catch (err) {
      explicitLoginPendingRef.current = false;
      throw err;
    } finally {
      setIsLoading(false);
    }
  }, [markUserLoggedIn]);

  const signInLocal = useCallback(async (email: string) => {
    const found = await db.profiles.where('email').equals(email.trim()).first();
    if (!found) {
      throw new Error('Aucun compte trouvé avec cet e-mail.');
    }
    setActiveUserId(found.id);
    localStorage.setItem(ACTIVE_USER_KEY, found.id);
    markUserLoggedIn();
  }, [markUserLoggedIn]);

  const dismissWelcome = useCallback(() => {
    setWelcomeVisible(false);
  }, []);

  const clearInactivityNotice = useCallback(() => {
    setInactivityLoggedOut(false);
  }, []);

  const lockTerminal = useCallback(async () => {
    setIsTerminalLocked(true);
    localStorage.setItem(TERMINAL_LOCKED_KEY, '1');
    if (activeTenantId && user) {
      await recordAuditEvent({
        tenantId: activeTenantId,
        userId: user.id,
        userName: user.full_name,
        operationType: 'terminal_lock',
        action: `Verrouillage terminal POS par ${user.full_name}`,
        entityType: 'user',
        entityId: user.id,
        entityLabel: user.full_name,
        severity: 'info',
      }).catch(() => {});
    }
  }, [activeTenantId, user]);

  const unlockWithPin = useCallback(
    async (tenantId: string, pin: string): Promise<{ switched: boolean; userName: string }> => {
      const cleanPin = pin.trim();
      if (!cleanPin) {
        throw new Error('Code PIN requis.');
      }
      const members = await db.tenantUsers.where('tenant_id').equals(tenantId).toArray();
      const matched = members.find(
        (m) => m.is_active && (m.pin_code || '').trim() === cleanPin
      );
      if (!matched) {
        throw new Error('Code PIN inconnu ou collaborateur inactif.');
      }
      const nextProfile = await db.profiles.get(matched.user_id);
      if (!nextProfile) {
        throw new Error('Profil utilisateur introuvable.');
      }

      const prevUserId = activeUserId;
      const prevName = user?.full_name || 'Opérateur';
      const switched = Boolean(prevUserId && prevUserId !== nextProfile.id);

      const nowMs = Date.now();
      lastWriteRef.current = nowMs;
      localStorage.setItem(LAST_ACTIVITY_KEY, String(nowMs));
      localStorage.setItem(ACTIVE_USER_KEY, nextProfile.id);
      localStorage.removeItem(TERMINAL_LOCKED_KEY);
      setActiveUserId(nextProfile.id);
      setIsTerminalLocked(false);

      await recordAuditEvent({
        tenantId,
        userId: nextProfile.id,
        userName: nextProfile.full_name,
        operationType: switched ? 'cashier_switch' : 'terminal_lock',
        action: switched
          ? `Changement rapide caissier : ${prevName} -> ${nextProfile.full_name}`
          : `Déverrouillage terminal POS par ${nextProfile.full_name}`,
        entityType: 'user',
        entityId: nextProfile.id,
        entityLabel: nextProfile.full_name,
        oldValue: switched ? prevName : undefined,
        newValue: nextProfile.full_name,
        severity: switched ? 'warning' : 'info',
      }).catch(() => {});

      return { switched, userName: nextProfile.full_name };
    },
    [activeUserId, user?.full_name]
  );

  const unlockWithoutPinFallback = useCallback(() => {
    localStorage.removeItem(TERMINAL_LOCKED_KEY);
    setIsTerminalLocked(false);
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        activeRole,
        permissions,
        isAuthenticated,
        isPlatformOwner,
        isLoading,
        supabaseEmail,
        supabaseUserId,
        welcomeVisible,
        dismissWelcome,
        inactivityLoggedOut,
        clearInactivityNotice,
        isTerminalLocked,
        hasConfiguredPins,
        lockTerminal,
        unlockWithPin,
        unlockWithoutPinFallback,
        hasPermission,
        signInWithSupabase,
        signUpWithSupabase,
        signInLocal,
        signOut,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}

export const ROLE_BADGE_LABELS: Record<RoleCode, string> = {
  super_admin: 'Super Admin',
  tenant_admin: 'Administrateur',
  manager: 'Gestionnaire',
  cashier: 'Caissier',
  stock_keeper: 'Magasinier',
  accountant: 'Comptable',
};
