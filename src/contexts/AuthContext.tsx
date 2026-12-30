import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../offline/dexieDb';
import { getSupabaseClient } from '../database/supabaseClient';
import { syncRemoteTenantsAndAuth } from '../sync/syncEngine';
import { recordAuditEvent } from '../services/auditService';
import { isPlatformSuperAdminEmail } from '../utils/superAdminAuth';
import { generateUuid } from '../utils/formatters';
import { hashPasswordSecure, verifyPasswordSecure } from '../utils/passwordHash';
import {
  clearAuthFailures,
  formatLockCountdown,
  getAuthLockStatus,
  recordAuthFailure,
  syncServerLoginGuard,
} from '../utils/loginSecurity';
import {
  initGoogleAuthListener,
  signInWithGooglePopup,
  signOutGoogle,
} from '../services/googleAuthService';
import { isDesktopEdition } from '../desktop/desktopMode';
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
  passwordRecoveryMode: boolean;
  lockTerminal: () => Promise<void>;
  unlockWithPin: (tenantId: string, pin: string) => Promise<{ switched: boolean; userName: string }>;
  unlockWithoutPinFallback: () => void;
  hasPermission: (perm: PermissionCode) => boolean;
  signInWithSupabase: (identifier: string, password: string) => Promise<{ email: string }>;
  signUpWithSupabase: (
    email: string,
    password: string,
    fullName: string,
    username?: string
  ) => Promise<{ needsEmailConfirmation: boolean }>;
  signInWithGoogle: () => Promise<{ profile: Profile; isNewProfile: boolean }>;
  signInLocal: (identifier: string, password?: string) => Promise<{ email: string }>;
  requestAdminPasswordReset: (
    identifier: string
  ) => Promise<{ mode: 'supabase' | 'server_otp'; email: string; message: string }>;
  confirmLocalAdminPasswordReset: (
    email: string,
    code: string,
    newPassword: string
  ) => Promise<void>;
  completePasswordRecovery: (newPassword: string) => Promise<void>;
  cancelPasswordRecovery: () => Promise<void>;
  signOut: (reason?: 'manual' | 'inactivity') => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);
const ACTIVE_USER_KEY = 'pos_tech_active_user_id';
const LEGACY_ACTIVE_USER_KEY = 'pos_pro_active_user_id';
const LAST_ACTIVITY_KEY = 'pos_tech_last_activity_at';
const LEGACY_LAST_ACTIVITY_KEY = 'pos_pro_last_activity_at';
const TERMINAL_LOCKED_KEY = 'pos_tech_terminal_locked';
export const INACTIVITY_TIMEOUT_MS = 45 * 60 * 1000; // 45 minutes

const ACTIVE_TENANT_KEY = 'pos_tech_active_tenant_id';
const LEGACY_ACTIVE_TENANT_KEY = 'pos_pro_active_tenant_id';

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

export function getInitialUserId(): string | null {
  const saved = readAndMigrateKey(ACTIVE_USER_KEY, LEGACY_ACTIVE_USER_KEY);
  if (!saved || saved === 'signed_out') return null;
  return saved;
}

export const AuthProvider: React.FC<{
  activeTenantId: string;
  activeUserId?: string | null;
  setActiveUserId?: (id: string | null) => void;
  children: React.ReactNode;
}> = ({ activeTenantId, activeUserId: controlledUserId, setActiveUserId: setControlledUserId, children }) => {
  const [internalUserId, setInternalUserId] = useState<string | null>(() => getInitialUserId());
  const activeUserId = controlledUserId !== undefined ? controlledUserId : internalUserId;
  const setActiveUserId = useCallback(
    (id: string | null) => {
      if (setControlledUserId) {
        setControlledUserId(id);
      } else {
        setInternalUserId(id);
      }
    },
    [setControlledUserId]
  );
  const [supabaseEmail, setSupabaseEmail] = useState<string | null>(null);
  const [supabaseUserId, setSupabaseUserId] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [welcomeVisible, setWelcomeVisible] = useState<boolean>(false);
  const [inactivityLoggedOut, setInactivityLoggedOut] = useState(false);
  const [isTerminalLocked, setIsTerminalLocked] = useState<boolean>(
    () => localStorage.getItem(TERMINAL_LOCKED_KEY) === '1'
  );
  const [passwordRecoveryMode, setPasswordRecoveryMode] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return (
      window.location.hash.includes('type=recovery') ||
      new URLSearchParams(window.location.search).get('type') === 'recovery'
    );
  });

  const lastWriteRef = useRef<number>(Date.now());
  const explicitLoginPendingRef = useRef<boolean>(false);

  const hasConfiguredPins =
    useLiveQuery(async () => {
      if (!activeTenantId) return false;
      const members = await db.tenantUsers.where('tenant_id').equals(activeTenantId).toArray();
      return members.some((m) => m.is_active && Boolean(m.pin_code && m.pin_code.trim().length > 0));
    }, [activeTenantId]) ?? false;

  const rawUser = useLiveQuery(
    async () => (activeUserId ? await db.profiles.get(activeUserId) : undefined),
    [activeUserId]
  );

  const user = React.useMemo(() => {
    if (!rawUser) return null;
    const isStrictSuperAdmin = !isDesktopEdition() && isPlatformSuperAdminEmail(rawUser.email);
    return rawUser.is_platform_super_admin === isStrictSuperAdmin
      ? rawUser
      : { ...rawUser, is_platform_super_admin: isStrictSuperAdmin };
  }, [rawUser]);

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
      const isStrictOwner = !isDesktopEdition() && isPlatformSuperAdminEmail(user?.email);
      if (!membership) {
        if (isStrictOwner) {
          return db.roles.where('code').equals('super_admin').first();
        }
        return undefined;
      }
      const assignedRole = await db.roles.get(membership.role_id);
      if (assignedRole?.code === 'super_admin' && !isStrictOwner) {
        return db.roles.where('code').equals('tenant_admin').first();
      }
      return assignedRole;
    },
    [membership, user?.id, user?.email, activeTenantId]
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
    if (!isDesktopEdition()) {
      await signOutGoogle().catch(() => {});
      const supabase = getSupabaseClient();
      if (supabase) {
        await supabase.auth.signOut().catch(() => {});
      }
    }
    setSupabaseEmail(null);
    setSupabaseUserId(null);
    setActiveUserId(null);
    setWelcomeVisible(false);
    setIsTerminalLocked(false);
    localStorage.setItem(ACTIVE_USER_KEY, 'signed_out');
    localStorage.removeItem(ACTIVE_TENANT_KEY);
    localStorage.removeItem(LEGACY_ACTIVE_TENANT_KEY);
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
    if (isDesktopEdition()) return;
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
      const isStrictSuperAdmin = isPlatformSuperAdminEmail(sessionUser.email);
      const metaUsername =
        typeof sessionUser.user_metadata?.username === 'string' &&
        sessionUser.user_metadata.username.trim()
          ? sessionUser.user_metadata.username.trim()
          : undefined;
      if (
        existing &&
        existing.is_suspended &&
        !isStrictSuperAdmin &&
        !isPlatformSuperAdminEmail(existing.email)
      ) {
        await supabase.auth.signOut().catch(() => {});
        setActiveUserId(null);
        localStorage.setItem(ACTIVE_USER_KEY, 'signed_out');
        return;
      }
      if (!existing) {
        const now = new Date().toISOString();
        await db.profiles.put({
          id: sessionUser.id,
          full_name: String(sessionUser.user_metadata?.full_name || sessionUser.email.split('@')[0]),
          username: metaUsername,
          email: sessionUser.email,
          is_platform_super_admin: isStrictSuperAdmin,
          created_at: now,
          updated_at: now,
        });
      } else if (
        existing.is_platform_super_admin !== isStrictSuperAdmin ||
        (!existing.username && metaUsername)
      ) {
        await db.profiles.update(existing.id, {
          is_platform_super_admin: isStrictSuperAdmin,
          ...(!existing.username && metaUsername ? { username: metaUsername } : {}),
          updated_at: new Date().toISOString(),
        });
      }
      setActiveUserId(sessionUser.id);
      localStorage.setItem(ACTIVE_USER_KEY, sessionUser.id);
      if (triggerWelcome) {
        markUserLoggedIn();
      }
      await syncRemoteTenantsAndAuth().catch(() => null);
      const memberships = await db.tenantUsers.where('user_id').equals(sessionUser.id).toArray();
      if (
        memberships.length > 0 &&
        memberships.every((m) => !m.is_active) &&
        !isStrictSuperAdmin
      ) {
        await supabase.auth.signOut().catch(() => {});
        setActiveUserId(null);
        localStorage.setItem(ACTIVE_USER_KEY, 'signed_out');
      }
    };

    supabase.auth.getSession().then(({ data }) => {
      if (data.session?.user) {
        hydrateSession(data.session.user, false);
      }
    });

    const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'PASSWORD_RECOVERY') {
        setPasswordRecoveryMode(true);
        if (session?.user) {
          hydrateSession(session.user, false);
        }
        return;
      }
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

  useEffect(() => {
    if (isDesktopEdition()) return;
    const unsubscribe = initGoogleAuthListener();
    return () => {
      unsubscribe();
    };
  }, []);

  const isPlatformOwner =
    !isDesktopEdition() &&
    Boolean(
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

  const findLocalProfileByIdentifier = useCallback(async (identifier: string): Promise<Profile | undefined> => {
    const clean = identifier.trim().toLowerCase();
    if (!clean) return undefined;
    const allProfiles = await db.profiles.toArray();
    const byEmail = allProfiles.find((p) => p.email.trim().toLowerCase() === clean);
    if (byEmail) return byEmail;
    const byUsername = allProfiles.find(
      (p) => (p.username || '').trim().toLowerCase() === clean
    );
    if (byUsername) return byUsername;
    if (!clean.includes('@')) {
      const byFullName = allProfiles.filter(
        (p) => p.full_name.trim().toLowerCase() === clean
      );
      if (byFullName.length === 1) return byFullName[0];
    }
    return undefined;
  }, []);

  const isLocalProfileAdmin = useCallback(async (profile: Profile): Promise<boolean> => {
    if (isPlatformSuperAdminEmail(profile.email) || profile.is_platform_super_admin) {
      return true;
    }
    const [memberships, allRoles, allTenants] = await Promise.all([
      db.tenantUsers.where('user_id').equals(profile.id).toArray(),
      db.roles.toArray(),
      db.tenants.toArray(),
    ]);
    const roleMap = new Map(allRoles.map((r) => [r.id, r]));
    const hasAdminMembership = memberships.some((m) => {
      if (!m.is_active) return false;
      const role = roleMap.get(m.role_id);
      return role?.code === 'tenant_admin' || role?.code === 'super_admin';
    });
    if (hasAdminMembership) return true;
    return allTenants.some((t) => t.owner_user_id === profile.id);
  }, []);

  const signInWithSupabase = useCallback(
    async (identifier: string, password: string): Promise<{ email: string }> => {
      const supabase = getSupabaseClient();
      if (!supabase) {
        throw new Error('Supabase non configuré. Utilisez la connexion locale ou configurez vos clés dans Paramètres.');
      }
      const rawIdentifier = identifier.trim();
      if (!rawIdentifier) {
        throw new Error("Veuillez saisir votre e-mail ou votre nom d'utilisateur.");
      }
      if (!password || !password.trim()) {
        throw new Error('Veuillez saisir votre mot de passe.');
      }
      const lockKey = rawIdentifier.toLowerCase();
      const localLock = getAuthLockStatus('login', lockKey);
      if (localLock.locked) {
        throw new Error(
          `Trop de tentatives de connexion échouées. Compte verrouillé pendant ${formatLockCountdown(localLock.remainingSeconds)}.`
        );
      }
      const serverCheck = await syncServerLoginGuard('check', lockKey);
      if (serverCheck?.locked) {
        throw new Error(
          `Trop de tentatives de connexion détectées. Veuillez patienter ${formatLockCountdown(serverCheck.remainingSeconds || 300)} avant de réessayer.`
        );
      }

      setIsLoading(true);
      explicitLoginPendingRef.current = true;
      try {
        let resolvedEmail = rawIdentifier;
        if (!rawIdentifier.includes('@')) {
          const { data: rpcEmail, error: rpcErr } = await supabase.rpc('resolve_login_email', {
            p_identifier: rawIdentifier,
          });
          if (rpcErr) {
            const msg = rpcErr.message || '';
            const isNetwork = /failed to fetch|network|fetch|timeout|econnrefused/i.test(msg);
            if (isNetwork) {
              throw new Error(msg);
            }
            const isMissingRpc =
              msg.includes('does not exist') ||
              msg.includes('Could not find the function') ||
              rpcErr.code === 'PGRST202' ||
              rpcErr.code === '42883';
            if (isMissingRpc) {
              const localFallback = await findLocalProfileByIdentifier(rawIdentifier);
              if (localFallback?.email) {
                resolvedEmail = localFallback.email;
              } else {
                throw new Error(
                  "Connexion par nom d'utilisateur indisponible tant que la migration SQL 026 n'est pas exécutée dans Supabase. Connectez-vous avec votre e-mail."
                );
              }
            } else {
              throw new Error(msg);
            }
          } else if (typeof rpcEmail === 'string' && rpcEmail.includes('@')) {
            resolvedEmail = rpcEmail.trim();
          } else {
            const nextLock = recordAuthFailure('login', lockKey);
            await syncServerLoginGuard('fail', lockKey);
            if (nextLock.locked) {
              throw new Error(
                `Trop de tentatives échouées (${nextLock.failedAttempts}). Accès temporairement bloqué pendant ${formatLockCountdown(nextLock.remainingSeconds)}.`
              );
            }
            throw new Error(
              `Identifiant ou mot de passe incorrect. (${nextLock.attemptsRemaining} tentative(s) restante(s) avant blocage de sécurité)`
            );
          }
        }

        const { data, error } = await supabase.auth.signInWithPassword({
          email: resolvedEmail,
          password,
        });
        if (error) {
          explicitLoginPendingRef.current = false;
          const isNetwork = /failed to fetch|network|fetch|timeout|econnrefused/i.test(error.message || '');
          if (!isNetwork) {
            const nextLock = recordAuthFailure('login', lockKey);
            await syncServerLoginGuard('fail', lockKey);
            if (nextLock.locked) {
              throw new Error(
                `Trop de tentatives échouées (${nextLock.failedAttempts}). Accès temporairement bloqué pendant ${formatLockCountdown(nextLock.remainingSeconds)}.`
              );
            }
            throw new Error(
              `${error.message} (${nextLock.attemptsRemaining} tentative(s) restante(s) avant blocage de sécurité)`
            );
          }
          throw error;
        }
        const signedEmail = data.user?.email || resolvedEmail;
        if (data.user) {
          clearAuthFailures('login', lockKey);
          syncServerLoginGuard('reset', lockKey).catch(() => {});
          setSupabaseEmail(signedEmail);
          setSupabaseUserId(data.user.id);
          const existing = await db.profiles.get(data.user.id);
          const isStrictSuperAdmin = isPlatformSuperAdminEmail(signedEmail);
          const metaUsername =
            typeof data.user.user_metadata?.username === 'string' &&
            data.user.user_metadata.username.trim()
              ? data.user.user_metadata.username.trim()
              : undefined;
          if (
            existing &&
            existing.is_suspended &&
            !isStrictSuperAdmin &&
            !isPlatformSuperAdminEmail(existing.email)
          ) {
            await supabase.auth.signOut().catch(() => {});
            explicitLoginPendingRef.current = false;
            throw new Error(
              'Votre compte a été suspendu par le Super Admin. Veuillez contacter l’administrateur central.'
            );
          }
          const cachedPasswordHash = await hashPasswordSecure(password).catch(() => undefined);
          const now = new Date().toISOString();
          if (!existing) {
            await db.profiles.put({
              id: data.user.id,
              full_name: String(data.user.user_metadata?.full_name || signedEmail.split('@')[0]),
              username: metaUsername,
              email: signedEmail,
              is_platform_super_admin: isStrictSuperAdmin,
              ...(cachedPasswordHash ? { local_password_hash: cachedPasswordHash } : {}),
              created_at: now,
              updated_at: now,
            });
          } else {
            await db.profiles.update(existing.id, {
              ...(existing.is_platform_super_admin !== isStrictSuperAdmin
                ? { is_platform_super_admin: isStrictSuperAdmin }
                : {}),
              ...(!existing.username && metaUsername ? { username: metaUsername } : {}),
              ...(cachedPasswordHash ? { local_password_hash: cachedPasswordHash } : {}),
              updated_at: now,
            });
          }
          setActiveUserId(data.user.id);
          localStorage.setItem(ACTIVE_USER_KEY, data.user.id);
          markUserLoggedIn();
          await syncRemoteTenantsAndAuth();
          const syncedProfile = await db.profiles.get(data.user.id);
          if (
            syncedProfile &&
            syncedProfile.is_suspended &&
            !isPlatformSuperAdminEmail(syncedProfile.email)
          ) {
            await supabase.auth.signOut().catch(() => {});
            setActiveUserId(null);
            localStorage.setItem(ACTIVE_USER_KEY, 'signed_out');
            explicitLoginPendingRef.current = false;
            throw new Error(
              'Votre compte a été suspendu par le Super Admin. Veuillez contacter l’administrateur central.'
            );
          }
          const memberships = await db.tenantUsers.where('user_id').equals(data.user.id).toArray();
          if (
            memberships.length > 0 &&
            memberships.every((m) => !m.is_active) &&
            !isStrictSuperAdmin
          ) {
            await supabase.auth.signOut().catch(() => {});
            setActiveUserId(null);
            localStorage.setItem(ACTIVE_USER_KEY, 'signed_out');
            explicitLoginPendingRef.current = false;
            throw new Error(
              'Votre accès à l’entreprise a été désactivé par votre administrateur.'
            );
          }
        }
        return { email: signedEmail };
      } catch (err) {
        explicitLoginPendingRef.current = false;
        throw err;
      } finally {
        setIsLoading(false);
      }
    },
    [findLocalProfileByIdentifier, markUserLoggedIn]
  );

  const signUpWithSupabase = useCallback(
    async (email: string, password: string, fullName: string, username?: string) => {
      const supabase = getSupabaseClient();
      if (!supabase) {
        throw new Error('Supabase non configuré. Veuillez renseigner VITE_SUPABASE_URL et VITE_SUPABASE_ANON_KEY.');
      }
      const cleanUsername = username?.trim() || undefined;
      setIsLoading(true);
      explicitLoginPendingRef.current = true;
      try {
        const { data, error } = await supabase.auth.signUp({
          email: email.trim(),
          password,
          options: {
            data: {
              full_name: fullName.trim(),
              ...(cleanUsername ? { username: cleanUsername } : {}),
            },
          },
        });
        if (error) {
          explicitLoginPendingRef.current = false;
          throw error;
        }
        if (data.user && data.session) {
          setSupabaseEmail(data.user.email || email.trim());
          setSupabaseUserId(data.user.id);
          const cachedPasswordHash = await hashPasswordSecure(password).catch(() => undefined);
          const now = new Date().toISOString();
          const newProfile: Profile = {
            id: data.user.id,
            full_name: fullName.trim(),
            ...(cleanUsername ? { username: cleanUsername } : {}),
            email: email.trim(),
            is_platform_super_admin: false,
            ...(cachedPasswordHash ? { local_password_hash: cachedPasswordHash } : {}),
            created_at: now,
            updated_at: now,
          };
          await db.profiles.put(newProfile);
          if (cleanUsername) {
            await supabase
              .from('profiles')
              .update({ username: cleanUsername, updated_at: now })
              .eq('id', data.user.id)
              .then(() => {}, () => {});
          }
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
    },
    [markUserLoggedIn]
  );

  const signInWithGoogle = useCallback(async (): Promise<{ profile: Profile; isNewProfile: boolean }> => {
    setIsLoading(true);
    explicitLoginPendingRef.current = true;
    try {
      const googleUser = await signInWithGooglePopup();
      const normalizedEmail = googleUser.email.trim().toLowerCase();
      const allProfiles = await db.profiles.toArray();
      const existing = allProfiles.find(
        (p) => p.email.trim().toLowerCase() === normalizedEmail
      );

      const now = new Date().toISOString();
      let resolvedProfile: Profile;
      let isNewProfile = false;

      if (existing) {
        const isStrictSuperAdmin = isPlatformSuperAdminEmail(googleUser.email);
        if (
          existing.is_suspended &&
          !isStrictSuperAdmin &&
          !isPlatformSuperAdminEmail(existing.email)
        ) {
          signOutGoogle();
          throw new Error(
            'Votre compte a été suspendu par le Super Admin. Veuillez contacter l’administrateur central.'
          );
        }
        resolvedProfile = {
          ...existing,
          full_name: existing.full_name?.trim() || googleUser.fullName,
          avatar_url: googleUser.avatarUrl || existing.avatar_url,
          is_platform_super_admin: isStrictSuperAdmin,
          updated_at: now,
        };
        await db.profiles.put(resolvedProfile);
      } else {
        isNewProfile = true;
        resolvedProfile = {
          id: generateUuid(),
          full_name: googleUser.fullName,
          email: googleUser.email.trim(),
          avatar_url: googleUser.avatarUrl,
          is_platform_super_admin: isPlatformSuperAdminEmail(googleUser.email),
          created_at: now,
          updated_at: now,
        };
        await db.profiles.put(resolvedProfile);
      }

      setActiveUserId(resolvedProfile.id);
      localStorage.setItem(ACTIVE_USER_KEY, resolvedProfile.id);
      markUserLoggedIn();

      return { profile: resolvedProfile, isNewProfile };
    } catch (err) {
      explicitLoginPendingRef.current = false;
      throw err;
    } finally {
      setIsLoading(false);
    }
  }, [markUserLoggedIn]);

  const signInLocal = useCallback(
    async (identifier: string, password?: string): Promise<{ email: string }> => {
      const cleanIdentifier = identifier.trim().toLowerCase();
      if (!cleanIdentifier) {
        throw new Error("Veuillez saisir votre e-mail ou votre nom d'utilisateur.");
      }
      if (!password || !password.trim()) {
        throw new Error('Veuillez saisir votre mot de passe.');
      }
      const localLock = getAuthLockStatus('login', cleanIdentifier);
      if (localLock.locked) {
        throw new Error(
          `Trop de tentatives de connexion échouées. Réessayez dans ${formatLockCountdown(localLock.remainingSeconds)}.`
        );
      }

      const found = await findLocalProfileByIdentifier(identifier);
      if (!found) {
        const nextLock = recordAuthFailure('login', cleanIdentifier);
        await syncServerLoginGuard('fail', cleanIdentifier);
        if (nextLock.locked) {
          throw new Error(
            `Trop de tentatives échouées. Connexion bloquée pendant ${formatLockCountdown(nextLock.remainingSeconds)}.`
          );
        }
        throw new Error(
          `Aucun compte trouvé avec cet e-mail ou nom d'utilisateur. (${nextLock.attemptsRemaining} tentative(s) restante(s))`
        );
      }
      const isStrictSuperAdmin = isPlatformSuperAdminEmail(found.email);
      if (found.is_suspended && !isStrictSuperAdmin) {
        throw new Error(
          'Votre compte a été suspendu par le Super Admin. Veuillez contacter l’administrateur central.'
        );
      }
      const memberships = await db.tenantUsers.where('user_id').equals(found.id).toArray();
      if (
        memberships.length > 0 &&
        memberships.every((m) => !m.is_active) &&
        !isStrictSuperAdmin
      ) {
        throw new Error(
          'Votre accès à l’entreprise a été désactivé par votre administrateur.'
        );
      }
      if (!found.local_password_hash) {
        throw new Error(
          'Aucun mot de passe local configuré pour ce compte. Connectez-vous avec Supabase/Google en ligne ou réinitialisez le mot de passe via un administrateur.'
        );
      }
      const isValid = await verifyPasswordSecure(password, found.local_password_hash);
      if (!isValid) {
        const nextLock = recordAuthFailure('login', cleanIdentifier);
        await syncServerLoginGuard('fail', cleanIdentifier);
        if (nextLock.locked) {
          throw new Error(
            `Mot de passe incorrect. Trop d'essais : accès bloqué pendant ${formatLockCountdown(nextLock.remainingSeconds)}.`
          );
        }
        throw new Error(
          `Mot de passe incorrect. (${nextLock.attemptsRemaining} tentative(s) restante(s) avant blocage)`
        );
      }
      clearAuthFailures('login', cleanIdentifier);
      syncServerLoginGuard('reset', cleanIdentifier).catch(() => {});
      setActiveUserId(found.id);
      localStorage.setItem(ACTIVE_USER_KEY, found.id);
      markUserLoggedIn();
      return { email: found.email };
    },
    [findLocalProfileByIdentifier, markUserLoggedIn]
  );

  const requestAdminPasswordReset = useCallback(
    async (
      identifier: string
    ): Promise<{ mode: 'supabase' | 'server_otp'; email: string; message: string }> => {
      const cleanId = identifier.trim();
      if (!cleanId) {
        throw new Error("Veuillez saisir l'adresse e-mail de l'administrateur.");
      }

      const supabase = !isDesktopEdition() ? getSupabaseClient() : null;
      if (supabase && navigator.onLine) {
        const { data: eligibility, error: rpcErr } = await supabase.rpc(
          'check_admin_password_reset_eligibility',
          { p_identifier: cleanId }
        );

        let targetEmail: string | null = null;

        if (rpcErr) {
          const msg = rpcErr.message || '';
          const isMissingRpc =
            msg.includes('does not exist') ||
            msg.includes('Could not find the function') ||
            rpcErr.code === 'PGRST202' ||
            rpcErr.code === '42883';
          if (isMissingRpc) {
            const localMatch = await findLocalProfileByIdentifier(cleanId);
            if (localMatch) {
              if (localMatch.is_suspended && !isPlatformSuperAdminEmail(localMatch.email)) {
                throw new Error('Ce compte est suspendu. Veuillez contacter le Super Admin.');
              }
              const localIsAdmin = await isLocalProfileAdmin(localMatch);
              if (!localIsAdmin) {
                throw new Error(
                  "La récupération du mot de passe par e-mail est réservée uniquement aux administrateurs. Veuillez contacter l'administrateur de votre entreprise pour réinitialiser votre mot de passe."
                );
              }
              targetEmail = localMatch.email.trim();
            } else {
              throw new Error(
                "Exécutez la migration SQL 026 dans Supabase pour activer la vérification administrateur lors de la réinitialisation."
              );
            }
          } else {
            throw new Error(msg);
          }
        } else {
          const res = eligibility as {
            found?: boolean;
            is_admin?: boolean;
            is_suspended?: boolean;
            email?: string | null;
          } | null;

          if (res?.is_suspended) {
            throw new Error(
              'Ce compte est suspendu. Veuillez contacter le Super Admin.'
            );
          }
          if (res?.found && !res.is_admin) {
            throw new Error(
              "La récupération du mot de passe par e-mail est réservée uniquement aux administrateurs. Veuillez contacter l'administrateur de votre entreprise pour réinitialiser votre mot de passe."
            );
          }
          if (!res?.found || !res.email) {
            throw new Error(
              "Aucun compte administrateur actif trouvé avec cette adresse e-mail. Si vous êtes un collaborateur (caissier, gestionnaire, comptable, magasinier), veuillez contacter votre administrateur."
            );
          }

          targetEmail = res.email.trim();
        }

        const { error: resetErr } = await supabase.auth.resetPasswordForEmail(targetEmail, {
          redirectTo: `${window.location.origin}/connexion`,
        });
        if (resetErr) {
          throw new Error(
            resetErr.message || "Impossible d'envoyer l'e-mail de réinitialisation via Supabase."
          );
        }
        return {
          mode: 'supabase',
          email: targetEmail,
          message: `Un e-mail de réinitialisation a été envoyé à ${targetEmail}. Cliquez sur le lien reçu pour définir un nouveau mot de passe administrateur.`,
        };
      }

      // Local / server-OTP fallback
      const localProfile = await findLocalProfileByIdentifier(cleanId);
      if (!localProfile) {
        throw new Error(
          "Aucun compte administrateur actif trouvé avec cette adresse e-mail. Si vous êtes un collaborateur (caissier, gestionnaire, comptable, magasinier), veuillez contacter votre administrateur."
        );
      }
      if (localProfile.is_suspended && !isPlatformSuperAdminEmail(localProfile.email)) {
        throw new Error('Ce compte est suspendu. Veuillez contacter le Super Admin.');
      }
      const isAdmin = await isLocalProfileAdmin(localProfile);
      if (!isAdmin) {
        throw new Error(
          "La récupération du mot de passe par e-mail est réservée uniquement aux administrateurs. Veuillez contacter l'administrateur de votre entreprise pour réinitialiser votre mot de passe."
        );
      }
      if (isDesktopEdition()) {
        throw new Error(
          "En Édition Bureau hors ligne, l'envoi d'e-mail n'est pas disponible. Connectez-vous localement ou utilisez la sauvegarde de votre poste."
        );
      }

      const resp = await fetch('/api/auth/admin-reset/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: localProfile.email }),
      });
      const data = (await resp.json().catch(() => ({}))) as {
        ok?: boolean;
        sent?: boolean;
        configured?: boolean;
        error?: string;
      };
      if (!resp.ok || !data.sent) {
        throw new Error(
          data.error ||
            "Impossible d'envoyer l'e-mail de récupération. Configurez Supabase ou les variables SMTP / Resend."
        );
      }
      return {
        mode: 'server_otp',
        email: localProfile.email,
        message: `Un code de vérification à 6 chiffres vient d'être envoyé à ${localProfile.email}.`,
      };
    },
    [findLocalProfileByIdentifier, isLocalProfileAdmin]
  );

  const confirmLocalAdminPasswordReset = useCallback(
    async (email: string, code: string, newPassword: string) => {
      const resp = await fetch('/api/auth/admin-reset/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim(), code: code.trim(), newPassword }),
      });
      const data = (await resp.json().catch(() => ({}))) as {
        ok?: boolean;
        passwordHash?: string;
        error?: string;
      };
      if (!resp.ok || !data.ok || !data.passwordHash) {
        throw new Error(data.error || 'Code de vérification invalide ou expiré.');
      }
      const profile = await findLocalProfileByIdentifier(email);
      if (profile) {
        await db.profiles.update(profile.id, {
          local_password_hash: data.passwordHash,
          updated_at: new Date().toISOString(),
        });
      }
    },
    [findLocalProfileByIdentifier]
  );

  const completePasswordRecovery = useCallback(
    async (newPassword: string) => {
      const clean = newPassword.trim();
      if (clean.length < 6) {
        throw new Error('Le nouveau mot de passe doit contenir au moins 6 caractères.');
      }
      const supabase = getSupabaseClient();
      if (!supabase) {
        throw new Error('Client Supabase indisponible.');
      }
      setIsLoading(true);
      try {
        const { data, error } = await supabase.auth.updateUser({ password: clean });
        if (error) {
          throw new Error(error.message || 'Impossible de mettre à jour le mot de passe.');
        }
        const targetId = data.user?.id || activeUserId;
        if (targetId) {
          const localHash = await hashPasswordSecure(clean).catch(() => undefined);
          if (localHash) {
            await db.profiles
              .update(targetId, {
                local_password_hash: localHash,
                updated_at: new Date().toISOString(),
              })
              .catch(() => {});
          }
        }
        setPasswordRecoveryMode(false);
        if (typeof window !== 'undefined' && (window.location.hash || window.location.search)) {
          window.history.replaceState(null, '', window.location.pathname);
        }
        markUserLoggedIn();
      } finally {
        setIsLoading(false);
      }
    },
    [activeUserId, markUserLoggedIn]
  );

  const cancelPasswordRecovery = useCallback(async () => {
    setPasswordRecoveryMode(false);
    if (typeof window !== 'undefined' && (window.location.hash || window.location.search)) {
      window.history.replaceState(null, '', window.location.pathname);
    }
    await signOut('manual');
  }, [signOut]);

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
      const pinLock = getAuthLockStatus('pin', tenantId);
      if (pinLock.locked) {
        throw new Error(
          `Trop de codes PIN incorrects. Terminal bloqué pendant ${formatLockCountdown(pinLock.remainingSeconds)}.`
        );
      }
      const cleanPin = pin.trim();
      if (!cleanPin) {
        throw new Error('Code PIN requis.');
      }
      const members = await db.tenantUsers.where('tenant_id').equals(tenantId).toArray();
      const matched = members.find(
        (m) => m.is_active && (m.pin_code || '').trim() === cleanPin
      );
      if (!matched) {
        const nextPinLock = recordAuthFailure('pin', tenantId);
        if (nextPinLock.locked) {
          throw new Error(
            `Trop de codes PIN incorrects. Verrouillage de sécurité pendant ${formatLockCountdown(nextPinLock.remainingSeconds)}.`
          );
        }
        throw new Error(
          `Code PIN inconnu ou collaborateur inactif (${nextPinLock.attemptsRemaining} essai(s) restant(s)).`
        );
      }
      const nextProfile = await db.profiles.get(matched.user_id);
      if (!nextProfile) {
        throw new Error('Profil utilisateur introuvable.');
      }
      clearAuthFailures('pin', tenantId);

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
        passwordRecoveryMode,
        lockTerminal,
        unlockWithPin,
        unlockWithoutPinFallback,
        hasPermission,
        signInWithSupabase,
        signUpWithSupabase,
        signInWithGoogle,
        signInLocal,
        requestAdminPasswordReset,
        confirmLocalAdminPasswordReset,
        completePasswordRecovery,
        cancelPasswordRecovery,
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
