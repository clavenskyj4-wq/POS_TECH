-- ============================================================================
-- POS_TECH — Migration 029 : Cœur du module de sécurité & anti-abus des essais
-- - Adaptation non destructive de tenants, subscriptions et email_notifications
-- - Tables centrales persistantes (sans ON DELETE CASCADE destructif) :
--     * trial_identity_registry
--     * trial_eligibility
--     * trial_history
--     * trial_security_events
--     * trial_alert_dispatches
--     * trial_rate_limits
--     * trial_disputes
--     * trial_otp_verifications
-- - Permission RBAC dédiée : trial.override (Super Admin uniquement)
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ----------------------------------------------------------------------------
-- 1. ADAPTATION DES TABLES EXISTANTES
-- ----------------------------------------------------------------------------
ALTER TABLE public.tenants
  ADD COLUMN IF NOT EXISTS registration_number TEXT,
  ADD COLUMN IF NOT EXISTS tax_id TEXT,
  ADD COLUMN IF NOT EXISTS normalized_name TEXT,
  ADD COLUMN IF NOT EXISTS phone_verified_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_tenants_deleted_at
  ON public.tenants (deleted_at)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_tenants_normalized_name
  ON public.tenants (normalized_name)
  WHERE normalized_name IS NOT NULL;

ALTER TABLE public.subscriptions
  ADD COLUMN IF NOT EXISTS initial_trial_seconds INTEGER
    CHECK (initial_trial_seconds IS NULL OR initial_trial_seconds > 0);

ALTER TABLE public.subscriptions
  DROP CONSTRAINT IF EXISTS subscriptions_status_check;

ALTER TABLE public.subscriptions
  ADD CONSTRAINT subscriptions_status_check
  CHECK (status IN (
    'active',
    'pending_approval',
    'pending_verification',
    'under_review',
    'past_due',
    'trialing',
    'trial_expired',
    'converted_to_paid',
    'rejected',
    'suspended',
    'cancelled'
  ));

ALTER TABLE public.tenants
  DROP CONSTRAINT IF EXISTS tenants_status_check;

ALTER TABLE public.tenants
  ADD CONSTRAINT tenants_status_check
  CHECK (status IN (
    'active',
    'pending_approval',
    'pending_verification',
    'under_review',
    'rejected',
    'suspended',
    'trial',
    'trial_expired',
    'cancelled'
  ));

-- Étendre email_notifications pour accepter les alertes d'essai gratuit
DO $$
BEGIN
  IF to_regclass('public.email_notifications') IS NOT NULL THEN
    ALTER TABLE public.email_notifications
      DROP CONSTRAINT IF EXISTS email_notifications_notification_type_check;
    ALTER TABLE public.email_notifications
      ADD CONSTRAINT email_notifications_notification_type_check
      CHECK (notification_type IN (
        'approval_request',
        'approval_active',
        'trial_reminder',
        'trial_expired',
        'trial_under_review',
        'trial_decision'
      ));
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 2. PERMISSION RBAC SPÉCIFIQUE POUR LES EXCEPTIONS D'ESSAI (SUPER ADMIN)
-- ----------------------------------------------------------------------------
INSERT INTO public.permissions (code, module, description)
VALUES (
  'trial.override',
  'saas',
  'Autorise le Super Admin à accorder une exception, prolonger ou révoquer un essai gratuit avec justification.'
)
ON CONFLICT (code) DO NOTHING;

INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM public.roles r
JOIN public.permissions p ON p.code = 'trial.override'
WHERE r.code = 'super_admin'
ON CONFLICT DO NOTHING;

-- ----------------------------------------------------------------------------
-- 3. REGISTRE CENTRAL DES IDENTITÉS D'ESSAI (PERSISTANT, SANS CASCADE)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.trial_identity_registry (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  identity_type TEXT NOT NULL CHECK (identity_type IN (
    'email_hmac',
    'phone_hmac',
    'tax_id_hmac',
    'reg_number_hmac',
    'owner_user_id',
    'ip_hmac',
    'device_hmac',
    'business_name_city_hmac'
  )),
  identity_hash TEXT NOT NULL CHECK (length(btrim(identity_hash)) >= 16),
  source_tenant_id UUID REFERENCES public.tenants(id) ON DELETE SET NULL,
  source_user_id UUID,
  trial_consumed BOOLEAN NOT NULL DEFAULT FALSE,
  hit_count INTEGER NOT NULL DEFAULT 1 CHECK (hit_count >= 1),
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '24 months'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Un identifiant commercial fort consommé ne peut bénéficier que d'UN seul essai
CREATE UNIQUE INDEX IF NOT EXISTS uq_trial_registry_strong_consumed
  ON public.trial_identity_registry (identity_type, identity_hash)
  WHERE trial_consumed = TRUE
    AND identity_type IN ('email_hmac', 'phone_hmac', 'tax_id_hmac', 'reg_number_hmac');

-- Un compte utilisateur unique ne consomme qu'un essai propriétaire direct
CREATE UNIQUE INDEX IF NOT EXISTS uq_trial_registry_owner_consumed
  ON public.trial_identity_registry (identity_type, identity_hash)
  WHERE trial_consumed = TRUE
    AND identity_type = 'owner_user_id';

CREATE INDEX IF NOT EXISTS idx_trial_registry_lookup
  ON public.trial_identity_registry (identity_type, identity_hash);

CREATE INDEX IF NOT EXISTS idx_trial_registry_tenant
  ON public.trial_identity_registry (source_tenant_id)
  WHERE source_tenant_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_trial_registry_retention
  ON public.trial_identity_registry (expires_at)
  WHERE trial_consumed = FALSE;

-- ----------------------------------------------------------------------------
-- 4. ÉLIGIBILITÉ ET SCORE DE RISQUE PAR ENTREPRISE
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.trial_eligibility (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID UNIQUE REFERENCES public.tenants(id) ON DELETE SET NULL,
  user_id UUID,
  idempotency_key TEXT UNIQUE,
  status TEXT NOT NULL DEFAULT 'eligible' CHECK (status IN (
    'eligible',
    'pending_verification',
    'under_review',
    'approved',
    'rejected',
    'trial_active',
    'trial_expired',
    'converted_to_paid',
    'suspended'
  )),
  risk_level TEXT NOT NULL DEFAULT 'low' CHECK (risk_level IN ('low', 'medium', 'high')),
  risk_score INTEGER NOT NULL DEFAULT 0 CHECK (risk_score >= 0 AND risk_score <= 100),
  reason_codes JSONB NOT NULL DEFAULT '[]'::jsonb,
  requires_captcha BOOLEAN NOT NULL DEFAULT FALSE,
  phone_verified BOOLEAN NOT NULL DEFAULT FALSE,
  email_verified BOOLEAN NOT NULL DEFAULT FALSE,
  reviewed_by UUID,
  reviewed_by_email TEXT,
  reviewed_at TIMESTAMPTZ,
  review_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_trial_eligibility_status
  ON public.trial_eligibility (status, risk_level, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_trial_eligibility_user
  ON public.trial_eligibility (user_id, created_at DESC);

-- ----------------------------------------------------------------------------
-- 5. HISTORIQUE PERMANENT DES ESSAIS ACCORDÉS (SURVIT AUX SUPPRESSIONS)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.trial_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID REFERENCES public.tenants(id) ON DELETE SET NULL,
  tenant_name_snapshot TEXT NOT NULL,
  owner_name_snapshot TEXT,
  owner_email_hash TEXT,
  owner_phone_hash TEXT,
  tax_id_hash TEXT,
  plan_code TEXT NOT NULL DEFAULT 'trial',
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  initial_ends_at TIMESTAMPTZ NOT NULL,
  effective_ends_at TIMESTAMPTZ NOT NULL,
  initial_duration_seconds INTEGER NOT NULL CHECK (initial_duration_seconds > 0),
  outcome TEXT NOT NULL DEFAULT 'active' CHECK (outcome IN (
    'active',
    'expired',
    'converted_to_paid',
    'suspended',
    'revoked'
  )),
  is_exception BOOLEAN NOT NULL DEFAULT FALSE,
  exception_reason TEXT,
  granted_by UUID,
  granted_by_email TEXT,
  closed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_trial_history_tenant
  ON public.trial_history (tenant_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_trial_history_outcome
  ON public.trial_history (outcome, effective_ends_at);

CREATE INDEX IF NOT EXISTS idx_trial_history_hashes
  ON public.trial_history (owner_email_hash, owner_phone_hash, tax_id_hash);

-- ----------------------------------------------------------------------------
-- 6. JOURNAL IMMUABLE DES ÉVÉNEMENTS DE SÉCURITÉ D'ESSAI
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.trial_security_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID REFERENCES public.tenants(id) ON DELETE SET NULL,
  user_id UUID,
  actor_user_id UUID,
  actor_email TEXT,
  event_type TEXT NOT NULL CHECK (event_type IN (
    'trial_evaluated',
    'trial_activated',
    'trial_blocked_duplicate',
    'trial_flagged_medium',
    'trial_flagged_high',
    'trial_rate_limited',
    'trial_otp_requested',
    'trial_otp_verified',
    'trial_otp_failed',
    'trial_expired',
    'trial_converted_to_paid',
    'trial_alert_queued',
    'trial_dispute_submitted',
    'trial_admin_approved',
    'trial_admin_rejected',
    'trial_admin_suspended',
    'trial_admin_extended',
    'trial_admin_exception_granted',
    'trial_retention_purge'
  )),
  severity TEXT NOT NULL DEFAULT 'info' CHECK (severity IN ('info', 'warning', 'high', 'critical')),
  risk_score INTEGER CHECK (risk_score IS NULL OR (risk_score >= 0 AND risk_score <= 100)),
  ip_hash TEXT,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_trial_security_events_created
  ON public.trial_security_events (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_trial_security_events_tenant
  ON public.trial_security_events (tenant_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_trial_security_events_type
  ON public.trial_security_events (event_type, severity, created_at DESC);

-- ----------------------------------------------------------------------------
-- 7. DÉDUPLICATION DES ALERTES, RATE-LIMITING, OTP & CONTESTATIONS
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.trial_alert_dispatches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  threshold_key TEXT NOT NULL CHECK (threshold_key IN ('7d', '3d', '24h', '6h', '1h', 'expired')),
  channel TEXT NOT NULL DEFAULT 'both' CHECK (channel IN ('in_app', 'email', 'both')),
  notification_id UUID,
  email_notification_id UUID,
  dispatched_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (tenant_id, threshold_key)
);

CREATE INDEX IF NOT EXISTS idx_trial_alert_dispatches_tenant
  ON public.trial_alert_dispatches (tenant_id, dispatched_at DESC);

CREATE TABLE IF NOT EXISTS public.trial_rate_limits (
  bucket_key TEXT PRIMARY KEY,
  action_type TEXT NOT NULL,
  attempt_count INTEGER NOT NULL DEFAULT 1 CHECK (attempt_count >= 1),
  window_started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  blocked_until TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.trial_otp_verifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  phone_hash TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  user_id UUID,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts INTEGER NOT NULL DEFAULT 5 CHECK (max_attempts >= 1),
  verified_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_trial_otp_phone_hash
  ON public.trial_otp_verifications (phone_hash, created_at DESC);

CREATE TABLE IF NOT EXISTS public.trial_disputes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID REFERENCES public.tenants(id) ON DELETE SET NULL,
  user_id UUID,
  contact_email TEXT NOT NULL,
  company_name TEXT NOT NULL,
  message TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_review', 'resolved_approved', 'resolved_rejected')),
  resolution_note TEXT,
  resolved_by UUID,
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_trial_disputes_status
  ON public.trial_disputes (status, created_at DESC);
