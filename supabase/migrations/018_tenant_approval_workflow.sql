-- POS_TECH — Migration 018 :
-- Workflow d'espace vierge, choix de plan dans les tarifs et approbation Super Admin

-- ============================================================
-- 1. COLONNES ET STATUTS SUR PUBLIC.TENANTS
-- ============================================================
ALTER TABLE public.tenants
  DROP CONSTRAINT IF EXISTS tenants_status_check;

ALTER TABLE public.tenants
  ADD CONSTRAINT tenants_status_check
  CHECK (status IN ('active', 'pending_approval', 'suspended', 'trial', 'cancelled'));

ALTER TABLE public.tenants
  ADD COLUMN IF NOT EXISTS owner_user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS owner_name TEXT,
  ADD COLUMN IF NOT EXISTS requested_plan TEXT,
  ADD COLUMN IF NOT EXISTS approval_note TEXT,
  ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS approved_by TEXT;

-- ============================================================
-- 2. COLONNES, PLANS ET STATUTS SUR PUBLIC.SUBSCRIPTIONS
-- ============================================================
ALTER TABLE public.subscriptions
  DROP CONSTRAINT IF EXISTS subscriptions_status_check;

ALTER TABLE public.subscriptions
  ADD CONSTRAINT subscriptions_status_check
  CHECK (status IN ('active', 'pending_approval', 'past_due', 'trialing', 'suspended', 'cancelled'));

ALTER TABLE public.subscriptions
  DROP CONSTRAINT IF EXISTS subscriptions_plan_check;

ALTER TABLE public.subscriptions
  ADD CONSTRAINT subscriptions_plan_check
  CHECK (plan IN ('starter', 'business', 'pro', 'premium', 'enterprise'));

ALTER TABLE public.subscriptions
  ADD COLUMN IF NOT EXISTS max_stores INTEGER;

-- ============================================================
-- 3. PROTECTION DES ABONNEMENTS (AUTORISER CHOIX PLAN SI PENDING)
-- ============================================================
CREATE OR REPLACE FUNCTION public.protect_subscription_fields()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.is_super_admin() THEN
    IF OLD.status = 'pending_approval'
       AND NEW.status = 'pending_approval'
       AND NEW.starts_at IS NOT DISTINCT FROM OLD.starts_at
       AND NEW.trial_ends_at IS NOT DISTINCT FROM OLD.trial_ends_at THEN
      RETURN NEW;
    END IF;

    IF NEW.plan IS DISTINCT FROM OLD.plan
       OR NEW.status IS DISTINCT FROM OLD.status
       OR NEW.starts_at IS DISTINCT FROM OLD.starts_at
       OR NEW.expires_at IS DISTINCT FROM OLD.expires_at
       OR NEW.trial_ends_at IS DISTINCT FROM OLD.trial_ends_at
       OR NEW.max_users IS DISTINCT FROM OLD.max_users
       OR NEW.max_products IS DISTINCT FROM OLD.max_products
       OR NEW.monthly_price IS DISTINCT FROM OLD.monthly_price THEN
      RAISE EXCEPTION 'Modification directe des paramètres d’abonnement ou d’essai non autorisée.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

-- ============================================================
-- 4. RPC STATUT ESSAI / APPROBATION SERVEUR
-- ============================================================
CREATE OR REPLACE FUNCTION public.get_tenant_trial_status(p_tenant_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sub RECORD;
  v_tenant RECORD;
  v_end TIMESTAMPTZ;
  v_seconds BIGINT := 0;
  v_expired BOOLEAN := FALSE;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Authentification requise';
  END IF;

  IF NOT public.is_super_admin() AND NOT EXISTS (
    SELECT 1 FROM public.tenant_users tu
    WHERE tu.tenant_id = p_tenant_id AND tu.user_id = auth.uid() AND tu.is_active = TRUE
  ) THEN
    RAISE EXCEPTION 'Accès refusé à cette entreprise.';
  END IF;

  SELECT id, status, created_at INTO v_tenant
  FROM public.tenants
  WHERE id = p_tenant_id
  LIMIT 1;

  SELECT id, status, starts_at, trial_ends_at, expires_at INTO v_sub
  FROM public.subscriptions
  WHERE tenant_id = p_tenant_id
  LIMIT 1;

  v_end := COALESCE(v_sub.trial_ends_at, v_sub.expires_at, v_tenant.created_at + INTERVAL '7 days');

  IF v_tenant.status = 'pending_approval' OR v_sub.status = 'pending_approval' THEN
    v_expired := FALSE;
    v_seconds := 0;
  ELSIF v_sub.status = 'trialing' OR v_tenant.status = 'trial' THEN
    v_end := LEAST(v_end, COALESCE(v_sub.starts_at, v_tenant.created_at) + INTERVAL '7 days');
    v_seconds := GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (v_end - NOW())))::BIGINT);
    v_expired := (v_seconds <= 0);
  ELSIF v_sub.status IN ('suspended', 'cancelled') OR v_tenant.status IN ('suspended', 'cancelled') THEN
    v_expired := TRUE;
    v_seconds := 0;
  ELSE
    v_seconds := GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (COALESCE(v_sub.expires_at, NOW() + INTERVAL '30 days') - NOW())))::BIGINT);
    v_expired := FALSE;
  END IF;

  RETURN jsonb_build_object(
    'server_now', NOW(),
    'status', COALESCE(v_sub.status, 'active'),
    'tenant_status', COALESCE(v_tenant.status, 'active'),
    'starts_at', v_sub.starts_at,
    'trial_ends_at', v_end,
    'expires_at', v_sub.expires_at,
    'seconds_remaining', v_seconds,
    'is_expired', v_expired
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.get_tenant_trial_status(UUID) TO authenticated;

-- ============================================================
-- 5. RPC SUPER ADMIN : APPROBATION & GESTION DES LICENCES
-- ============================================================
CREATE OR REPLACE FUNCTION public.admin_manage_tenant_license(
  p_tenant_id UUID,
  p_action TEXT,
  p_plan TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_plan_code TEXT := COALESCE(NULLIF(btrim(p_plan), ''), 'starter');
  v_plan RECORD;
  v_now TIMESTAMPTZ := NOW();
  v_plan_days INTEGER := 30;
  v_admin_email TEXT := COALESCE(auth.jwt() ->> 'email', 'Super Admin');
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Accès refusé : privilèges Super Admin requis.';
  END IF;

  IF p_action NOT IN ('approve_plan', 'activate_year', 'extend_trial_7d', 'suspend', 'reactivate', 'change_plan') THEN
    RAISE EXCEPTION 'Action Super Admin invalide : %', p_action;
  END IF;

  IF p_action IN ('approve_plan', 'activate_year', 'change_plan') THEN
    SELECT code, monthly_price, max_users, max_products, max_stores, COALESCE(duration_days, 30) AS duration_days
    INTO v_plan
    FROM public.saas_plans
    WHERE code = v_plan_code
    LIMIT 1;

    IF v_plan.code IS NULL THEN
      SELECT code, monthly_price, max_users, max_products, max_stores, COALESCE(duration_days, 30) AS duration_days
      INTO v_plan
      FROM public.saas_plans
      ORDER BY sort_order ASC
      LIMIT 1;
    END IF;

    v_plan_days := GREATEST(1, COALESCE(v_plan.duration_days, 30));
  END IF;

  IF p_action = 'approve_plan' THEN
    UPDATE public.tenants
    SET status = 'active',
        requested_plan = COALESCE(v_plan.code, v_plan_code),
        approved_at = v_now,
        approved_by = v_admin_email,
        updated_at = v_now
    WHERE id = p_tenant_id;

    UPDATE public.subscriptions
    SET status = 'active',
        plan = COALESCE(v_plan.code, plan),
        monthly_price = COALESCE(v_plan.monthly_price, monthly_price),
        max_users = COALESCE(v_plan.max_users, max_users),
        max_products = COALESCE(v_plan.max_products, max_products),
        max_stores = COALESCE(v_plan.max_stores, max_stores),
        starts_at = v_now,
        trial_ends_at = NULL,
        expires_at = v_now + make_interval(days => v_plan_days),
        updated_at = v_now
    WHERE tenant_id = p_tenant_id;
  ELSIF p_action = 'activate_year' THEN
    UPDATE public.tenants
    SET status = 'active',
        approved_at = COALESCE(approved_at, v_now),
        approved_by = COALESCE(approved_by, v_admin_email),
        updated_at = v_now
    WHERE id = p_tenant_id;

    UPDATE public.subscriptions
    SET status = 'active',
        plan = COALESCE(v_plan.code, plan),
        monthly_price = COALESCE(v_plan.monthly_price, monthly_price),
        max_users = COALESCE(v_plan.max_users, max_users),
        max_products = COALESCE(v_plan.max_products, max_products),
        max_stores = COALESCE(v_plan.max_stores, max_stores),
        trial_ends_at = NULL,
        expires_at = v_now + INTERVAL '365 days',
        updated_at = v_now
    WHERE tenant_id = p_tenant_id;
  ELSIF p_action = 'extend_trial_7d' THEN
    UPDATE public.tenants SET status = 'trial', updated_at = v_now WHERE id = p_tenant_id;
    UPDATE public.subscriptions
    SET status = 'trialing',
        starts_at = v_now,
        trial_ends_at = v_now + INTERVAL '7 days',
        expires_at = v_now + INTERVAL '7 days',
        updated_at = v_now
    WHERE tenant_id = p_tenant_id;
  ELSIF p_action = 'suspend' THEN
    UPDATE public.tenants SET status = 'suspended', updated_at = v_now WHERE id = p_tenant_id;
    UPDATE public.subscriptions SET status = 'suspended', updated_at = v_now WHERE tenant_id = p_tenant_id;
  ELSIF p_action = 'reactivate' THEN
    UPDATE public.tenants SET status = 'active', updated_at = v_now WHERE id = p_tenant_id;
    UPDATE public.subscriptions
    SET status = 'active',
        expires_at = GREATEST(COALESCE(expires_at, v_now), v_now + INTERVAL '30 days'),
        updated_at = v_now
    WHERE tenant_id = p_tenant_id;
  ELSIF p_action = 'change_plan' THEN
    UPDATE public.subscriptions
    SET plan = COALESCE(v_plan.code, plan),
        monthly_price = COALESCE(v_plan.monthly_price, monthly_price),
        max_users = COALESCE(v_plan.max_users, max_users),
        max_products = COALESCE(v_plan.max_products, max_products),
        max_stores = COALESCE(v_plan.max_stores, max_stores),
        updated_at = v_now
    WHERE tenant_id = p_tenant_id;
  END IF;

  RETURN jsonb_build_object(
    'ok', TRUE,
    'tenant_id', p_tenant_id,
    'action', p_action,
    'plan', COALESCE(v_plan.code, p_plan),
    'processed_at', v_now
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.admin_manage_tenant_license(UUID, TEXT, TEXT) TO authenticated;
