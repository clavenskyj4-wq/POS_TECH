export type AuthGuardScope = 'login' | 'pin';

export interface AuthLockStatus {
  locked: boolean;
  lockedUntil: number;
  remainingSeconds: number;
  failedAttempts: number;
  attemptsRemaining: number;
  maxAttempts: number;
}

interface StoredAttemptEntry {
  count: number;
  firstFailedAt: number;
  lockedUntil: number;
}

type AttemptStore = Record<string, StoredAttemptEntry>;

const STORAGE_KEY = 'pos_tech_auth_rate_limit_v1';

export const MAX_LOGIN_ATTEMPTS = 5;
export const LOGIN_LOCKOUT_MS = 5 * 60 * 1000; // 5 minutes
export const LOGIN_EXTENDED_LOCKOUT_MS = 15 * 60 * 1000; // 15 minutes at 8+ failures
export const LOGIN_WINDOW_MS = 15 * 60 * 1000;

export const MAX_PIN_ATTEMPTS = 5;
export const PIN_LOCKOUT_MS = 2 * 60 * 1000; // 2 minutes for POS terminal PIN
export const PIN_WINDOW_MS = 10 * 60 * 1000;

function readStore(): AttemptStore {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as AttemptStore) : {};
  } catch {
    return {};
  }
}

function writeStore(store: AttemptStore) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  } catch {
    // Ignore storage quota errors
  }
}

function normalizeScopeKey(scope: AuthGuardScope, identifier?: string): string {
  const cleanId = (identifier || '').trim().toLowerCase() || '__default__';
  return `${scope}:${cleanId}`;
}

function getConfig(scope: AuthGuardScope) {
  return scope === 'pin'
    ? { maxAttempts: MAX_PIN_ATTEMPTS, baseLockMs: PIN_LOCKOUT_MS, windowMs: PIN_WINDOW_MS }
    : { maxAttempts: MAX_LOGIN_ATTEMPTS, baseLockMs: LOGIN_LOCKOUT_MS, windowMs: LOGIN_WINDOW_MS };
}

function evaluateEntry(entry: StoredAttemptEntry | undefined, scope: AuthGuardScope): AuthLockStatus {
  const { maxAttempts, windowMs } = getConfig(scope);
  const now = Date.now();
  if (!entry) {
    return {
      locked: false,
      lockedUntil: 0,
      remainingSeconds: 0,
      failedAttempts: 0,
      attemptsRemaining: maxAttempts,
      maxAttempts,
    };
  }

  if (entry.lockedUntil > now) {
    const remainingSeconds = Math.max(1, Math.ceil((entry.lockedUntil - now) / 1000));
    return {
      locked: true,
      lockedUntil: entry.lockedUntil,
      remainingSeconds,
      failedAttempts: entry.count,
      attemptsRemaining: 0,
      maxAttempts,
    };
  }

  if (now - entry.firstFailedAt > windowMs || entry.lockedUntil > 0) {
    return {
      locked: false,
      lockedUntil: 0,
      remainingSeconds: 0,
      failedAttempts: 0,
      attemptsRemaining: maxAttempts,
      maxAttempts,
    };
  }

  return {
    locked: false,
    lockedUntil: 0,
    remainingSeconds: 0,
    failedAttempts: entry.count,
    attemptsRemaining: Math.max(0, maxAttempts - entry.count),
    maxAttempts,
  };
}

export function getAuthLockStatus(scope: AuthGuardScope, identifier?: string): AuthLockStatus {
  const store = readStore();
  const specific = evaluateEntry(store[normalizeScopeKey(scope, identifier)], scope);
  const globalKey = normalizeScopeKey(scope, '__device_global__');
  const globalStatus = evaluateEntry(store[globalKey], scope);

  if (globalStatus.locked && (!specific.locked || globalStatus.remainingSeconds > specific.remainingSeconds)) {
    return globalStatus;
  }
  return specific;
}

export function recordAuthFailure(scope: AuthGuardScope, identifier?: string): AuthLockStatus {
  const store = readStore();
  const { maxAttempts, baseLockMs, windowMs } = getConfig(scope);
  const now = Date.now();

  const keys = [normalizeScopeKey(scope, identifier)];
  const globalKey = normalizeScopeKey(scope, '__device_global__');
  if (!keys.includes(globalKey)) {
    keys.push(globalKey);
  }

  let primaryResult: AuthLockStatus | null = null;

  keys.forEach((key, idx) => {
    const isGlobal = idx === 1;
    const threshold = isGlobal ? maxAttempts + 3 : maxAttempts;
    const current = store[key];
    const expiredWindow =
      !current ||
      (current.lockedUntil === 0 && now - current.firstFailedAt > windowMs) ||
      (current.lockedUntil > 0 && current.lockedUntil <= now && now - current.lockedUntil > windowMs);

    const nextCount = expiredWindow ? 1 : current.count + 1;
    let lockedUntil = current && current.lockedUntil > now ? current.lockedUntil : 0;

    if (nextCount >= threshold) {
      const durationMs =
        scope === 'login' && nextCount >= threshold + 3 ? LOGIN_EXTENDED_LOCKOUT_MS : baseLockMs;
      lockedUntil = now + durationMs;
    }

    store[key] = {
      count: nextCount,
      firstFailedAt: expiredWindow ? now : current.firstFailedAt,
      lockedUntil,
    };

    if (!isGlobal) {
      primaryResult = evaluateEntry(store[key], scope);
    }
  });

  writeStore(store);
  return getAuthLockStatus(scope, identifier) || primaryResult!;
}

export function clearAuthFailures(scope: AuthGuardScope, identifier?: string): void {
  const store = readStore();
  delete store[normalizeScopeKey(scope, identifier)];
  delete store[normalizeScopeKey(scope, '__device_global__')];
  writeStore(store);
}

export function formatLockCountdown(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export async function syncServerLoginGuard(
  action: 'check' | 'fail' | 'reset',
  email: string
): Promise<Partial<AuthLockStatus> | null> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return null;
  try {
    const res = await fetch('/api/auth/login-guard', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, email: email.trim().toLowerCase() }),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      allowed?: boolean;
      lockedUntil?: number;
      remainingSeconds?: number;
      failedAttempts?: number;
      attemptsRemaining?: number;
      maxAttempts?: number;
    };
    return {
      locked: data.allowed === false,
      lockedUntil: Number(data.lockedUntil || 0),
      remainingSeconds: Number(data.remainingSeconds || 0),
      failedAttempts: Number(data.failedAttempts || 0),
      attemptsRemaining: Number(data.attemptsRemaining ?? MAX_LOGIN_ATTEMPTS),
      maxAttempts: Number(data.maxAttempts || MAX_LOGIN_ATTEMPTS),
    };
  } catch {
    return null;
  }
}
