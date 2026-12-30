import { db } from '../offline/dexieDb';
import { getSupabaseClient } from '../database/supabaseClient';
import { generateUuid } from '../utils/formatters';
import type {
  TrialEligibilityStatus,
  TrialRiskLevel,
  TrialThresholdKey,
} from '../types/database';

export interface ServerTrialFingerprints {
  emailHash: string | null;
  phoneHash: string | null;
  taxIdHash: string | null;
  regNumberHash: string | null;
  nameCityHash: string | null;
  ipHash: string | null;
  deviceHash: string | null;
  phoneVerified: boolean;
  captchaPassed: boolean;
  serverNow?: string;
}

export interface SuperAdminTrialRow {
  tenant_id: string;
  name: string;
  owner_name: string;
  email: string;
  phone: string;
  city: string;
  tax_id: string;
  plan: string;
  tenant_status: string;
  subscription_status: string;
  eligibility_status: TrialEligibilityStatus;
  risk_level: TrialRiskLevel;
  risk_score: number;
  reason_codes: string[];
  phone_verified: boolean;
  email_verified: boolean;
  review_note?: string | null;
  starts_at: string;
  trial_ends_at: string | null;
  initial_duration_seconds: number;
  seconds_remaining: number;
}

export interface SuperAdminTrialOverview {
  server_now: string;
  kpis: {
    total_trials: number;
    active_trials: number;
    expired_trials: number;
    converted_paid: number;
    rejected_count: number;
    pending_count: number;
    abuse_attempts: number;
    expiring_soon: number;
  };
  rows: SuperAdminTrialRow[];
  events: Array<{
    id: string;
    tenant_id?: string | null;
    actor_email?: string | null;
    event_type: string;
    severity: string;
    risk_score?: number | null;
    metadata?: Record<string, unknown>;
    created_at: string;
  }>;
  disputes: Array<{
    id: string;
    tenant_id?: string | null;
    contact_email: string;
    company_name: string;
    message: string;
    status: string;
    resolution_note?: string | null;
    created_at: string;
  }>;
}

export const TRIAL_REASON_LABELS: Record<string, string> = {
  prior_trial_owner_account: 'Compte propriétaire ayant déjà consommé un essai',
  duplicate_verified_email: 'Adresse e-mail normalisée déjà utilisée pour un essai',
  duplicate_phone_number: 'Numéro de téléphone déjà associé à un essai',
  duplicate_tax_id: 'Identifiant fiscal (NIF) déjà enregistré',
  duplicate_registration_number: "Numéro d'enregistrement commercial déjà utilisé",
  high_ip_velocity_24h: 'Forte fréquence de demandes depuis cette IP (24 h)',
  shared_ip_signal: 'Adresse IP partagée avec une autre inscription (signal faible)',
  shared_device_multiple_trials: 'Plusieurs essais initiés depuis ce navigateur/appareil',
  shared_device_signal: 'Appareil déjà observé sur un essai (signal faible)',
  similar_business_name_city: 'Nom et ville similaires à une entreprise existante',
  phone_otp_unverified: 'Numéro de téléphone non encore vérifié par OTP',
};

const DISPATCHED_ALERT_PREFIX = 'pos_tech_trial_alert_sent_v1:';

function getBrowserDeviceSignal(): string {
  if (typeof window === 'undefined') return '';
  const nav = window.navigator;
  const parts = [
    nav.language || '',
    Intl.DateTimeFormat().resolvedOptions().timeZone || '',
    `${window.screen?.width || 0}x${window.screen?.height || 0}`,
    String(nav.hardwareConcurrency || ''),
    nav.platform || '',
  ];
  return parts.join('|');
}

export async function requestServerTrialFingerprints(params: {
  email: string;
  phone?: string;
  taxId?: string;
  registrationNumber?: string;
  name: string;
  city: string;
  turnstileToken?: string;
}): Promise<ServerTrialFingerprints> {
  try {
    const res = await fetch('/api/trial/fingerprint', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...params,
        deviceSignal: getBrowserDeviceSignal(),
      }),
    });
    if (res.ok) {
      const data = await res.json();
      return {
        emailHash: data.emailHash || null,
        phoneHash: data.phoneHash || null,
        taxIdHash: data.taxIdHash || null,
        regNumberHash: data.regNumberHash || null,
        nameCityHash: data.nameCityHash || null,
        ipHash: data.ipHash || null,
        deviceHash: data.deviceHash || null,
        phoneVerified: Boolean(data.phoneVerified),
        captchaPassed: Boolean(data.captchaPassed),
        serverNow: data.serverNow,
      };
    }
  } catch {
    // Graceful fallback: PostgreSQL RPC performs its own server-side hashing
  }
  return {
    emailHash: null,
    phoneHash: null,
    taxIdHash: null,
    regNumberHash: null,
    nameCityHash: null,
    ipHash: null,
    deviceHash: null,
    phoneVerified: false,
    captchaPassed: false,
  };
}

export async function sendTrialOtpCode(params: {
  phone: string;
  email?: string;
}): Promise<{ ok: boolean; delivered?: boolean; channel?: string; message?: string; error?: string }> {
  try {
    const res = await fetch('/api/trial/otp/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, error: data.error || "Impossible d'envoyer le code." };
    return data;
  } catch {
    return { ok: false, error: 'Serveur OTP temporairement inaccessible.' };
  }
}

export async function verifyTrialOtpCode(params: {
  phone: string;
  code: string;
}): Promise<{ ok: boolean; verified?: boolean; error?: string }> {
  try {
    const res = await fetch('/api/trial/otp/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, error: data.error || 'Code de vérification invalide.' };
    return data;
  } catch {
    return { ok: false, error: 'Vérification OTP indisponible.' };
  }
}

export function resolveActiveTrialThreshold(secondsRemaining: number, isExpired: boolean): TrialThresholdKey | null {
  if (isExpired || secondsRemaining <= 0) return 'expired';
  if (secondsRemaining <= 3_600) return '1h';
  if (secondsRemaining <= 21_600) return '6h';
  if (secondsRemaining <= 86_400) return '24h';
  if (secondsRemaining <= 259_200) return '3d';
  if (secondsRemaining <= 604_800) return '7d';
  return null;
}

const THRESHOLD_COPY: Record<
  TrialThresholdKey,
  { title: string; message: string; severity: 'info' | 'warning' | 'critical' }
> = {
  '7d': {
    title: '7 jours restants sur votre essai gratuit',
    message: 'Profitez pleinement de POS_TECH. Pensez à découvrir nos abonnements avant la fin de votre période d’essai.',
    severity: 'info',
  },
  '3d': {
    title: '3 jours restants sur votre essai gratuit',
    message: 'Il reste 3 jours pour évaluer POS_TECH. Choisissez une formule pour conserver un accès ininterrompu.',
    severity: 'warning',
  },
  '24h': {
    title: 'Plus que 24 heures d’essai gratuit',
    message: 'Votre essai gratuit se termine demain. Souscrivez à un abonnement pour éviter toute interruption de caisse.',
    severity: 'warning',
  },
  '6h': {
    title: 'Plus que 6 heures d’essai gratuit',
    message: 'Votre période d’essai expire dans moins de 6 heures. Toutes vos données resteront protégées.',
    severity: 'warning',
  },
  '1h': {
    title: 'Moins d’1 heure d’essai gratuit restante',
    message: 'Dernière heure avant la fin de votre essai gratuit POS_TECH. Découvrez nos abonnements dès maintenant.',
    severity: 'critical',
  },
  expired: {
    title: 'ESSAI GRATUIT EXPIRÉ',
    message: 'Votre essai gratuit est arrivé à échéance. Vos données commerciales restent intactes : choisissez un abonnement pour réactiver l’accès.',
    severity: 'critical',
  },
};

export async function dispatchLocalDeduplicatedTrialAlert(
  tenantId: string,
  secondsRemaining: number,
  isExpired: boolean
): Promise<void> {
  if (!tenantId || typeof window === 'undefined') return;
  const threshold = resolveActiveTrialThreshold(secondsRemaining, isExpired);
  if (!threshold) return;

  const storageKey = `${DISPATCHED_ALERT_PREFIX}${tenantId}:${threshold}`;
  if (localStorage.getItem(storageKey)) return;

  const copy = THRESHOLD_COPY[threshold];
  localStorage.setItem(storageKey, new Date().toISOString());

  await db.notifications.put({
    id: generateUuid(),
    tenant_id: tenantId,
    title: copy.title,
    message: copy.message,
    severity: copy.severity,
    is_read: false,
    category: threshold === 'expired' ? 'trial_expired' : 'trial_reminder',
    target_tenant_id: tenantId,
    metadata: { threshold },
    created_at: new Date().toISOString(),
  });
}

export async function submitTrialDispute(params: {
  tenantId?: string | null;
  contactEmail: string;
  companyName: string;
  message: string;
}): Promise<{ ok: boolean; error?: string }> {
  const supabase = getSupabaseClient();
  if (!supabase) {
    return {
      ok: true,
    };
  }
  const { error } = await supabase.rpc('submit_trial_dispute', {
    p_tenant_id: params.tenantId || null,
    p_contact_email: params.contactEmail,
    p_company_name: params.companyName,
    p_message: params.message,
  });
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}

export async function fetchSuperAdminTrialOverview(): Promise<{
  data: SuperAdminTrialOverview | null;
  error?: string;
}> {
  const supabase = getSupabaseClient();
  if (!supabase) return { data: null, error: 'Supabase non configuré.' };
  const { data, error } = await supabase.rpc('get_super_admin_trial_overview');
  if (error) return { data: null, error: error.message };
  return { data: data as SuperAdminTrialOverview };
}

export async function executeAdminTrialDecision(params: {
  tenantId: string;
  action:
    | 'approve_trial'
    | 'reject'
    | 'suspend'
    | 'extend_trial'
    | 'grant_exception_trial'
    | 'convert_to_paid';
  reason: string;
  extendDays?: number;
  plan?: string;
}): Promise<{ ok: boolean; error?: string }> {
  if (!params.reason || params.reason.trim().length < 5) {
    return { ok: false, error: 'Une justification explicite (5 caractères minimum) est obligatoire.' };
  }
  const supabase = getSupabaseClient();
  if (!supabase) return { ok: false, error: 'Supabase non configuré.' };
  const { error } = await supabase.rpc('admin_trial_decision', {
    p_tenant_id: params.tenantId,
    p_action: params.action,
    p_reason: params.reason.trim(),
    p_extend_days: params.extendDays ?? 7,
    p_plan: params.plan || null,
  });
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}
