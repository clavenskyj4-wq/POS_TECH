import type { Subscription, Tenant } from '../types/database';

export const TRIAL_DURATION_DAYS = 7;
export const TRIAL_DURATION_MS = TRIAL_DURATION_DAYS * 86_400_000;
const CLOCK_GUARD_KEY = 'pos_tech_clock_guard_v1';

export interface EvaluatedTrialStatus {
  isTrial: boolean;
  isPendingApproval: boolean;
  isExpired: boolean;
  isSuspended: boolean;
  daysRemaining: number;
  hoursRemaining: number;
  trialEndsAtIso: string | null;
  clockTamperDetected: boolean;
}

/**
 * Keeps a monotonic floor timestamp in localStorage so rolling the device clock backward
 * cannot extend a 7-day free trial offline.
 */
export function getMonotonicEffectiveNowMs(serverClockOffsetMs = 0): {
  effectiveNowMs: number;
  clockTamperDetected: boolean;
} {
  const localPlusOffset = Date.now() + serverClockOffsetMs;
  if (typeof window === 'undefined') {
    return { effectiveNowMs: localPlusOffset, clockTamperDetected: false };
  }
  const storedMax = Number(localStorage.getItem(CLOCK_GUARD_KEY) || 0);
  // Allow small 5-minute tolerance for NTP clock drift
  const clockTamperDetected = storedMax > 0 && localPlusOffset < storedMax - 5 * 60_000;
  const effectiveNowMs = Math.max(localPlusOffset, storedMax);
  if (effectiveNowMs > storedMax) {
    localStorage.setItem(CLOCK_GUARD_KEY, String(effectiveNowMs));
  }
  return { effectiveNowMs, clockTamperDetected };
}

export function evaluateTrialStatus(
  tenant: Tenant | null,
  subscription: Subscription | null,
  isSuperAdmin: boolean,
  serverClockOffsetMs = 0
): EvaluatedTrialStatus {
  if (!tenant) {
    return {
      isTrial: false,
      isPendingApproval: false,
      isExpired: false,
      isSuspended: false,
      daysRemaining: TRIAL_DURATION_DAYS,
      hoursRemaining: TRIAL_DURATION_DAYS * 24,
      trialEndsAtIso: null,
      clockTamperDetected: false,
    };
  }

  const isSuspended =
    tenant.status === 'suspended' ||
    tenant.status === 'cancelled' ||
    subscription?.status === 'suspended' ||
    subscription?.status === 'cancelled';

  const isPendingApproval =
    !isSuspended &&
    (tenant.status === 'pending_approval' || subscription?.status === 'pending_approval');

  const isTrial = tenant.status === 'trial' || subscription?.status === 'trialing';

  if (isSuperAdmin) {
    return {
      isTrial: false,
      isPendingApproval: false,
      isExpired: false,
      isSuspended: false,
      daysRemaining: 365,
      hoursRemaining: 365 * 24,
      trialEndsAtIso: subscription?.trial_ends_at || subscription?.expires_at || null,
      clockTamperDetected: false,
    };
  }

  if (isPendingApproval) {
    return {
      isTrial: false,
      isPendingApproval: true,
      isExpired: false,
      isSuspended: false,
      daysRemaining: 0,
      hoursRemaining: 0,
      trialEndsAtIso: subscription?.expires_at || null,
      clockTamperDetected: false,
    };
  }

  if (!isTrial) {
    return {
      isTrial: false,
      isPendingApproval: false,
      isExpired: isSuspended,
      isSuspended,
      daysRemaining: 365,
      hoursRemaining: 365 * 24,
      trialEndsAtIso: subscription?.expires_at || null,
      clockTamperDetected: false,
    };
  }

  const { effectiveNowMs, clockTamperDetected } = getMonotonicEffectiveNowMs(serverClockOffsetMs);

  const startedAtMs = Date.parse(subscription?.starts_at || tenant.created_at) || effectiveNowMs;
  const strictCapEndMs = startedAtMs + TRIAL_DURATION_MS;
  const explicitEndMs = Date.parse(
    subscription?.trial_ends_at || subscription?.expires_at || new Date(strictCapEndMs).toISOString()
  );
  // Clamp trial end so client edits to local storage cannot extend beyond 7 days from creation
  const finalEndMs = Number.isFinite(explicitEndMs)
    ? Math.min(explicitEndMs, strictCapEndMs)
    : strictCapEndMs;

  const diffMs = Math.max(0, finalEndMs - effectiveNowMs);
  const hoursRemaining = Math.ceil(diffMs / 3_600_000);
  const daysRemaining = Math.ceil(diffMs / 86_400_000);
  const isExpired = isSuspended || diffMs <= 0;

  return {
    isTrial: true,
    isPendingApproval: false,
    isExpired,
    isSuspended,
    daysRemaining,
    hoursRemaining,
    trialEndsAtIso: new Date(finalEndMs).toISOString(),
    clockTamperDetected,
  };
}
