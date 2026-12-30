import crypto from 'node:crypto';

export function normalizeEmailForTrial(raw: string): string {
  const clean = String(raw || '').trim().toLowerCase();
  const [localPart, domainPart] = clean.split('@');
  if (!localPart || !domainPart) return clean;
  let normLocal = localPart.split('+')[0];
  let normDomain = domainPart;
  if (normDomain === 'googlemail.com') normDomain = 'gmail.com';
  if (normDomain === 'gmail.com') normLocal = normLocal.replace(/\./g, '');
  return `${normLocal}@${normDomain}`;
}

export function normalizePhoneForTrial(raw: string): string {
  const digits = String(raw || '').replace(/[^\d+]/g, '');
  if (!digits) return '';
  if (digits.startsWith('00')) return `+${digits.slice(2)}`;
  if (digits.startsWith('+')) return digits;
  return `+${digits}`;
}

export function normalizeTaxIdForTrial(raw: string): string {
  return String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function normalizeTextForTrial(raw: string): string {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

const RUNTIME_HMAC_SECRET =
  process.env.TRIAL_FINGERPRINT_SECRET?.trim() ||
  process.env.SESSION_SECRET?.trim() ||
  crypto.randomBytes(32).toString('hex');

const RUNTIME_OTP_SECRET =
  process.env.TRIAL_OTP_SECRET?.trim() ||
  RUNTIME_HMAC_SECRET;

export function hmacTrialValue(value: string): string {
  return crypto
    .createHmac('sha256', RUNTIME_HMAC_SECRET)
    .update(value)
    .digest('hex');
}

export function computeTrialFingerprints(input: {
  email?: string;
  phone?: string;
  taxId?: string;
  registrationNumber?: string;
  name?: string;
  city?: string;
  ip?: string;
  deviceSignal?: string;
}) {
  const normEmail = normalizeEmailForTrial(input.email || '');
  const normPhone = normalizePhoneForTrial(input.phone || '');
  const normTax = normalizeTaxIdForTrial(input.taxId || '');
  const normReg = normalizeTaxIdForTrial(input.registrationNumber || '');
  const normNameCity = `${normalizeTextForTrial(input.name || '')}|${normalizeTextForTrial(input.city || '')}`;
  const cleanIp = String(input.ip || '').trim();
  const cleanDevice = String(input.deviceSignal || '').trim();

  return {
    emailHash: normEmail ? hmacTrialValue(`email:${normEmail}`) : null,
    phoneHash: normPhone ? hmacTrialValue(`phone:${normPhone}`) : null,
    taxIdHash: normTax ? hmacTrialValue(`tax:${normTax}`) : null,
    regNumberHash: normReg ? hmacTrialValue(`reg:${normReg}`) : null,
    nameCityHash: hmacTrialValue(`nc:${normNameCity}`),
    ipHash: cleanIp && cleanIp !== 'unknown' ? hmacTrialValue(`ip:${cleanIp}`) : null,
    deviceHash: cleanDevice ? hmacTrialValue(`dev:${cleanDevice}`) : null,
    normalizedEmail: normEmail,
    normalizedPhone: normPhone,
    normalizedTaxId: normTax,
  };
}

interface TrialOtpEntry {
  codeHash: string;
  expiresAt: number;
  attempts: number;
  verifiedAt?: number;
}

const otpStore = new Map<string, TrialOtpEntry>();
const otpSendBuckets = new Map<string, { count: number; windowStart: number; blockedUntil: number }>();

function hashTrialOtp(phoneHash: string, code: string): string {
  return crypto
    .createHmac('sha256', RUNTIME_OTP_SECRET)
    .update(`otp:${phoneHash}:${code}`)
    .digest('hex');
}

export function issueTrialOtp(rawPhone: string): {
  ok: boolean;
  error?: string;
  phoneHash?: string;
  code?: string;
  expiresAt?: string;
} {
  const normPhone = normalizePhoneForTrial(rawPhone);
  if (!normPhone || normPhone.replace(/\D/g, '').length < 7) {
    return { ok: false, error: 'Numéro de téléphone invalide (7 à 15 chiffres requis).' };
  }
  const phoneHash = hmacTrialValue(`phone:${normPhone}`);
  const now = Date.now();
  const bucket = otpSendBuckets.get(phoneHash);
  if (bucket && bucket.blockedUntil > now) {
    return { ok: false, error: 'Trop de demandes de code. Réessayez dans quelques minutes.' };
  }
  const inWindow = bucket && now - bucket.windowStart < 15 * 60_000;
  const nextCount = inWindow ? bucket.count + 1 : 1;
  otpSendBuckets.set(phoneHash, {
    count: nextCount,
    windowStart: inWindow ? bucket.windowStart : now,
    blockedUntil: nextCount >= 5 ? now + 15 * 60_000 : 0,
  });

  const code = String(crypto.randomInt(100000, 1000000));
  const expiresAtMs = now + 10 * 60_000;
  otpStore.set(phoneHash, {
    codeHash: hashTrialOtp(phoneHash, code),
    expiresAt: expiresAtMs,
    attempts: 0,
  });

  return {
    ok: true,
    phoneHash,
    code,
    expiresAt: new Date(expiresAtMs).toISOString(),
  };
}

export function verifyTrialOtp(rawPhone: string, rawCode: string): {
  ok: boolean;
  verified?: boolean;
  phoneHash?: string;
  error?: string;
} {
  const normPhone = normalizePhoneForTrial(rawPhone);
  const code = String(rawCode || '').replace(/\D/g, '');
  if (!normPhone || code.length !== 6) {
    return { ok: false, error: 'Numéro de téléphone et code à 6 chiffres requis.' };
  }
  const phoneHash = hmacTrialValue(`phone:${normPhone}`);
  const entry = otpStore.get(phoneHash);
  if (!entry || entry.expiresAt < Date.now() || entry.attempts >= 5) {
    return { ok: false, error: 'Code expiré ou trop de tentatives. Demandez un nouveau code.' };
  }
  const candidate = Buffer.from(hashTrialOtp(phoneHash, code), 'hex');
  const expected = Buffer.from(entry.codeHash, 'hex');
  if (candidate.length !== expected.length || !crypto.timingSafeEqual(candidate, expected)) {
    entry.attempts += 1;
    otpStore.set(phoneHash, entry);
    return { ok: false, error: 'Code de vérification incorrect.' };
  }
  entry.verifiedAt = Date.now();
  otpStore.set(phoneHash, entry);
  return { ok: true, verified: true, phoneHash };
}

export async function verifyServerTurnstile(
  token: string | undefined,
  remoteIp?: string
): Promise<boolean> {
  const secretKey = process.env.TURNSTILE_SECRET_KEY?.trim();
  if (!secretKey) return true;
  if (!token) return false;
  try {
    const body = new URLSearchParams({
      secret: secretKey,
      response: token,
      ...(remoteIp ? { remoteip: remoteIp } : {}),
    });
    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
    const data = (await res.json().catch(() => ({}))) as { success?: boolean };
    return data.success === true;
  } catch {
    return false;
  }
}

export function isPhoneOtpRecentlyVerified(rawPhone: string): boolean {
  const normPhone = normalizePhoneForTrial(rawPhone);
  if (!normPhone) return false;
  const phoneHash = hmacTrialValue(`phone:${normPhone}`);
  const entry = otpStore.get(phoneHash);
  return Boolean(entry?.verifiedAt && Date.now() - entry.verifiedAt < 30 * 60_000);
}
