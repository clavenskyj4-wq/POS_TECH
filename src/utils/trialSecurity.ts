import type { Subscription, Tenant, TrialEligibilityStatus } from '../types/database';

export const TRIAL_DURATION_DAYS = 7;
export const TRIAL_DURATION_MS = TRIAL_DURATION_DAYS * 86_400_000;
const CLOCK_GUARD_KEY = 'pos_tech_clock_guard_v1';

export interface EvaluatedTrialStatus {
  isTrial: boolean;
  isPendingApproval: boolean;
  isPendingVerification: boolean;
  isUnderReview: boolean;
  isRejected: boolean;
  isConvertedToPaid: boolean;
  isExpired: boolean;
  isSuspended: boolean;
  trialDays: number;
  daysRemaining: number;
  hoursRemaining: number;
  secondsRemaining: number;
  initialDurationSeconds: number;
  consumedPercent: number;
  startsAtIso: string | null;
  trialEndsAtIso: string | null;
  planName: string;
  eligibilityStatus: TrialEligibilityStatus;
  clockTamperDetected: boolean;
}

export interface CountdownBreakdown {
  days: number;
  hours: number;
  minutes: number;
  seconds: number;
}

export function decomposeSeconds(totalSeconds: number): CountdownBreakdown {
  const safe = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  const days = Math.floor(safe / 86_400);
  const hours = Math.floor((safe % 86_400) / 3_600);
  const minutes = Math.floor((safe % 3_600) / 60);
  const seconds = safe % 60;
  return { days, hours, minutes, seconds };
}

export function padTwo(value: number): string {
  return String(Math.max(0, Math.floor(value))).padStart(2, '0');
}

export function computeTrialConsumedPercent(
  initialDurationSeconds: number,
  secondsRemaining: number
): number {
  const init = Math.max(1, Number(initialDurationSeconds) || 1);
  const rem = Math.max(0, Number(secondsRemaining) || 0);
  const raw = ((init - rem) / init) * 100;
  return Math.max(0, Math.min(100, Math.round(raw * 100) / 100));
}

/**
 * Keeps a monotonic floor timestamp in localStorage so rolling the device clock backward
 * cannot extend a free trial offline.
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
  serverClockOffsetMs = 0,
  planTrialDays = TRIAL_DURATION_DAYS
): EvaluatedTrialStatus {
  const cleanTrialDays = Math.max(1, Math.min(90, Math.round(Number(planTrialDays) || TRIAL_DURATION_DAYS)));
  const defaultInitSecs = cleanTrialDays * 86_400;

  if (!tenant) {
    return {
      isTrial: false,
      isPendingApproval: false,
      isPendingVerification: false,
      isUnderReview: false,
      isRejected: false,
      isConvertedToPaid: false,
      isExpired: false,
      isSuspended: false,
      trialDays: cleanTrialDays,
      daysRemaining: cleanTrialDays,
      hoursRemaining: cleanTrialDays * 24,
      secondsRemaining: defaultInitSecs,
      initialDurationSeconds: defaultInitSecs,
      consumedPercent: 0,
      startsAtIso: null,
      trialEndsAtIso: null,
      planName: 'Essai gratuit POS_TECH',
      eligibilityStatus: 'eligible',
      clockTamperDetected: false,
    };
  }

  const isRejected = tenant.status === 'rejected' || subscription?.status === 'rejected';
  const isSuspended =
    tenant.status === 'suspended' ||
    tenant.status === 'cancelled' ||
    subscription?.status === 'suspended' ||
    subscription?.status === 'cancelled';
  const isPendingVerification =
    !isSuspended &&
    !isRejected &&
    (tenant.status === 'pending_verification' || subscription?.status === 'pending_verification');
  const isUnderReview =
    !isSuspended &&
    !isRejected &&
    (tenant.status === 'under_review' || subscription?.status === 'under_review');
  const isPendingApproval =
    !isSuspended &&
    !isRejected &&
    (tenant.status === 'pending_approval' || subscription?.status === 'pending_approval');
  const isConvertedToPaid =
    !isSuspended &&
    !isRejected &&
    (subscription?.status === 'converted_to_paid' ||
      (tenant.status === 'active' && subscription?.status === 'active' && !subscription?.trial_ends_at));

  const isTrial =
    tenant.status === 'trial' ||
    tenant.status === 'trial_expired' ||
    subscription?.status === 'trialing' ||
    subscription?.status === 'trial_expired';

  const planLabel =
    tenant.requested_plan === 'trial' || !subscription?.plan
      ? 'Essai gratuit POS_TECH'
      : `Forfait ${subscription.plan.charAt(0).toUpperCase()}${subscription.plan.slice(1)}`;

  if (isSuperAdmin) {
    return {
      isTrial: false,
      isPendingApproval: false,
      isPendingVerification: false,
      isUnderReview: false,
      isRejected: false,
      isConvertedToPaid: true,
      isExpired: false,
      isSuspended: false,
      trialDays: cleanTrialDays,
      daysRemaining: 365,
      hoursRemaining: 365 * 24,
      secondsRemaining: 365 * 86_400,
      initialDurationSeconds: 365 * 86_400,
      consumedPercent: 0,
      startsAtIso: subscription?.starts_at || tenant.created_at,
      trialEndsAtIso: subscription?.trial_ends_at || subscription?.expires_at || null,
      planName: 'Super Admin',
      eligibilityStatus: 'approved',
      clockTamperDetected: false,
    };
  }

  if (isPendingApproval || isPendingVerification || isUnderReview) {
    return {
      isTrial: false,
      isPendingApproval,
      isPendingVerification,
      isUnderReview,
      isRejected: false,
      isConvertedToPaid: false,
      isExpired: false,
      isSuspended: false,
      trialDays: cleanTrialDays,
      daysRemaining: 0,
      hoursRemaining: 0,
      secondsRemaining: 0,
      initialDurationSeconds: defaultInitSecs,
      consumedPercent: 0,
      startsAtIso: subscription?.starts_at || tenant.created_at,
      trialEndsAtIso: subscription?.expires_at || null,
      planName: planLabel,
      eligibilityStatus: isUnderReview
        ? 'under_review'
        : isPendingVerification
          ? 'pending_verification'
          : 'pending_verification',
      clockTamperDetected: false,
    };
  }

  if (!isTrial) {
    return {
      isTrial: false,
      isPendingApproval: false,
      isPendingVerification: false,
      isUnderReview: false,
      isRejected,
      isConvertedToPaid,
      isExpired: isSuspended || isRejected,
      isSuspended: isSuspended || isRejected,
      trialDays: cleanTrialDays,
      daysRemaining: isSuspended || isRejected ? 0 : 365,
      hoursRemaining: isSuspended || isRejected ? 0 : 365 * 24,
      secondsRemaining: isSuspended || isRejected ? 0 : 365 * 86_400,
      initialDurationSeconds: defaultInitSecs,
      consumedPercent: isSuspended || isRejected ? 100 : 0,
      startsAtIso: subscription?.starts_at || tenant.created_at,
      trialEndsAtIso: subscription?.expires_at || null,
      planName: planLabel,
      eligibilityStatus: isRejected
        ? 'rejected'
        : isSuspended
          ? 'suspended'
          : 'converted_to_paid',
      clockTamperDetected: false,
    };
  }

  const { effectiveNowMs, clockTamperDetected } = getMonotonicEffectiveNowMs(serverClockOffsetMs);
  const startedAtMs = Date.parse(subscription?.starts_at || tenant.created_at) || effectiveNowMs;

  const explicitEndMs = Date.parse(
    subscription?.trial_ends_at ||
      subscription?.expires_at ||
      new Date(startedAtMs + defaultInitSecs * 1000).toISOString()
  );

  const serverInitSecs =
    subscription?.initial_trial_seconds && subscription.initial_trial_seconds > 0
      ? subscription.initial_trial_seconds
      : Number.isFinite(explicitEndMs) && explicitEndMs > startedAtMs
        ? Math.max(60, Math.round((explicitEndMs - startedAtMs) / 1000))
        : defaultInitSecs;

  const finalEndMs = Number.isFinite(explicitEndMs)
    ? explicitEndMs
    : startedAtMs + serverInitSecs * 1000;

  const forceExpired = tenant.status === 'trial_expired' || subscription?.status === 'trial_expired';
  const diffMs = forceExpired ? 0 : Math.max(0, finalEndMs - effectiveNowMs);
  const secondsRemaining = Math.floor(diffMs / 1000);
  const hoursRemaining = Math.ceil(diffMs / 3_600_000);
  const daysRemaining = Math.ceil(diffMs / 86_400_000);
  const isExpired = forceExpired || isSuspended || isRejected || diffMs <= 0;
  const consumedPercent = computeTrialConsumedPercent(serverInitSecs, secondsRemaining);

  return {
    isTrial: true,
    isPendingApproval: false,
    isPendingVerification: false,
    isUnderReview: false,
    isRejected,
    isConvertedToPaid: false,
    isExpired,
    isSuspended,
    trialDays: Math.max(1, Math.round(serverInitSecs / 86_400)),
    daysRemaining,
    hoursRemaining,
    secondsRemaining,
    initialDurationSeconds: serverInitSecs,
    consumedPercent,
    startsAtIso: new Date(startedAtMs).toISOString(),
    trialEndsAtIso: new Date(finalEndMs).toISOString(),
    planName: planLabel,
    eligibilityStatus: isExpired ? 'trial_expired' : 'trial_active',
    clockTamperDetected,
  };
}
