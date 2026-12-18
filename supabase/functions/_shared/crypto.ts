// Shared server-side normalization & HMAC-SHA256 helpers for Supabase Edge Functions.
// Never import this file from frontend React code.

export function normalizeEmailForTrial(raw: string): string {
  const clean = String(raw || '').trim().toLowerCase();
  const [localPart, domainPart] = clean.split('@');
  if (!localPart || !domainPart) return clean;

  // Strip "+tag" aliases universally and dots for Gmail/Googlemail
  let normalizedLocal = localPart.split('+')[0];
  let normalizedDomain = domainPart;
  if (domainPart === 'googlemail.com') {
    normalizedDomain = 'gmail.com';
  }
  if (normalizedDomain === 'gmail.com') {
    normalizedLocal = normalizedLocal.replace(/\./g, '');
  }
  return `${normalizedLocal}@${normalizedDomain}`;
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

export async function hmacSha256Hex(secret: string, value: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(value));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function verifyTurnstileToken(
  secretKey: string | undefined,
  token: string | undefined,
  remoteIp?: string
): Promise<boolean> {
  if (!secretKey) return true; // Not configured yet
  if (!token) return false;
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
}

export function extractClientIp(req: Request): string {
  const forwarded = req.headers.get('x-forwarded-for');
  if (forwarded) return forwarded.split(',')[0].trim();
  return req.headers.get('cf-connecting-ip') || req.headers.get('x-real-ip') || 'unknown';
}

export function timingSafeEqualStrings(a: string, b: string): boolean {
  const encoder = new TextEncoder();
  const bufA = encoder.encode(a);
  const bufB = encoder.encode(b);
  if (bufA.length !== bufB.length) return false;
  let diff = 0;
  for (let i = 0; i < bufA.length; i++) {
    diff |= bufA[i] ^ bufB[i];
  }
  return diff === 0;
}

export const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, idempotency-key',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
