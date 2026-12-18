-- ============================================================================
-- Migration 028 : Configuration indépendante de l'Essai Gratuit (hors Tarifs)
-- - Les Tarifs (Starter, Business, Premium) restent 100% soumis à l'approbation
--   du Super Admin.
-- - L'Essai Gratuit est un flux indépendant configuré via public.saas_trial_config.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.saas_trial_config (
  id TEXT PRIMARY KEY DEFAULT 'default',
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  trial_days INTEGER NOT NULL DEFAULT 7 CHECK (trial_days >= 1 AND trial_days <= 90),
  max_users INTEGER DEFAULT 5 CHECK (max_users IS NULL OR max_users >= 1),
  max_products INTEGER DEFAULT 2000 CHECK (max_products IS NULL OR max_products >= 1),
  max_stores INTEGER DEFAULT 1 CHECK (max_stores IS NULL OR max_stores >= 1),
  title TEXT NOT NULL DEFAULT 'Essai gratuit indépendant',
  description TEXT NOT NULL DEFAULT 'Testez POS_TECH gratuitement dans un espace complet et isolé, indépendamment des formules tarifaires.',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO public.saas_trial_config (
  id, enabled, trial_days, max_users, max_products, max_stores, title, description
) VALUES (
  'default',
  TRUE,
  7,
  5,
  2000,
  1,
  'Essai gratuit indépendant',
  'Testez POS_TECH gratuitement dans un espace complet et isolé, indépendamment des formules tarifaires.'
)
ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.saas_trial_config ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "saas_trial_config_public_read" ON public.saas_trial_config;
CREATE POLICY "saas_trial_config_public_read" ON public.saas_trial_config
  FOR SELECT USING (TRUE);

DROP POLICY IF EXISTS "saas_trial_config_super_admin_write" ON public.saas_trial_config;
CREATE POLICY "saas_trial_config_super_admin_write" ON public.saas_trial_config
  FOR ALL
  USING (public.is_super_admin())
  WITH CHECK (public.is_super_admin());

GRANT SELECT ON public.saas_trial_config TO anon, authenticated;
GRANT INSERT, UPDATE, DELETE ON public.saas_trial_config TO authenticated;

-- 1. Mettre à jour is_tenant_subscription_active pour lire trial_days depuis saas_trial_config
CREATE OR REPLACE FUNCTION public.is_tenant_subscription_active(p_tenant_id UUID)
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    public.is_super_admin()
    OR EXISTS (
      SELECT 1
      FROM public.tenants t
      JOIN public.subscriptions s ON s.tenant_id = t.id
      LEFT JOIN public.saas_trial_config tc ON tc.id = 'default'
      WHERE t.id = p_tenant_id
        AND t.status IN ('active', 'trial')
        AND (
          s.status = 'active'
          OR (
            s.status = 'trialing'
            AND LEAST(
              COALESCE(s.trial_ends_at, s.expires_at),
              COALESCE(s.starts_at, t.created_at)
                + make_interval(days => GREATEST(1, LEAST(90, COALESCE(tc.trial_days, 7))))
            ) > NOW()
          )
        )
    );
$$;

-- 2. Mettre à jour bootstrap_tenant_for_user pour gérer l'essai indépendant ('trial')
--    et les formules tarifaires ('starter', 'business', 'premium')
DROP FUNCTION IF EXISTS public.activate_direct_trial_on_pending_tenant(UUID, TEXT);

CREATE OR REPLACE FUNCTION public.bootstrap_tenant_for_user(
  p_name TEXT,
  p_business_type TEXT DEFAULT 'Commerce général',
  p_email TEXT DEFAULT NULL,
  p_phone TEXT DEFAULT NULL,
  p_city TEXT DEFAULT 'Port-au-Prince',
  p_currency TEXT DEFAULT 'HTG',
  p_currency_symbol TEXT DEFAULT 'G',
  p_tax_rate NUMERIC DEFAULT 10.00,
  p_plan TEXT DEFAULT 'starter'
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id UUID := auth.uid();
  v_tenant_id UUID;
  v_admin_role_id UUID;
  v_slug TEXT;
  v_license TEXT;
  v_is_trial_mode BOOLEAN := (lower(COALESCE(p_plan, '')) = 'trial');
  v_plan_code TEXT;
  v_requested_plan TEXT;
  v_plan_price NUMERIC := 0;
  v_max_users INTEGER := 5;
  v_max_products INTEGER := 2000;
  v_max_stores INTEGER := 1;
  v_trial_enabled BOOLEAN := TRUE;
  v_trial_days INTEGER := 7;
  v_is_super BOOLEAN := FALSE;
  v_trial_end TIMESTAMPTZ;
  v_clean_email TEXT := btrim(COALESCE(p_email, ''));
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentification requise';
  END IF;

  IF v_clean_email = '' OR v_clean_email !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
    RAISE EXCEPTION 'Une adresse e-mail valide est obligatoire pour créer un espace.';
  END IF;

  v_is_super := public.is_super_admin();

  SELECT
    COALESCE(enabled, TRUE),
    GREATEST(1, LEAST(90, COALESCE(trial_days, 7))),
    COALESCE(max_users, 5),
    COALESCE(max_products, 2000),
    COALESCE(max_stores, 1)
  INTO v_trial_enabled, v_trial_days, v_max_users, v_max_products, v_max_stores
  FROM public.saas_trial_config
  WHERE id = 'default'
  LIMIT 1;

  v_trial_days := GREATEST(1, LEAST(90, COALESCE(v_trial_days, 7)));

  IF v_is_trial_mode AND NOT v_is_super THEN
    IF NOT COALESCE(v_trial_enabled, TRUE) THEN
      RAISE EXCEPTION 'L’essai gratuit indépendant est actuellement désactivé par l’administrateur.';
    END IF;

    IF EXISTS (
      SELECT 1
      FROM public.tenant_users tu
      JOIN public.subscriptions s ON s.tenant_id = tu.tenant_id
      WHERE tu.user_id = v_user_id
        AND s.status = 'trialing'
        AND COALESCE(s.trial_ends_at, s.expires_at) <= NOW()
    ) THEN
      RAISE EXCEPTION 'Votre période d’essai gratuit a déjà été utilisée et est expirée. Contactez l’administrateur ou choisissez un tarif.';
    END IF;

    IF EXISTS (
      SELECT 1
      FROM public.tenant_users tu
      JOIN public.subscriptions s ON s.tenant_id = tu.tenant_id
      WHERE tu.user_id = v_user_id
        AND s.status = 'trialing'
    ) THEN
      RAISE EXCEPTION 'Vous bénéficiez déjà d’un espace en essai gratuit actif.';
    END IF;
  END IF;

  IF v_is_trial_mode THEN
    v_plan_code := 'starter';
    v_requested_plan := 'trial';
    v_plan_price := 0;
  ELSE
    v_plan_code := CASE
      WHEN p_plan IN ('starter', 'business', 'pro', 'premium', 'enterprise') THEN p_plan
      ELSE 'starter'
    END;
    v_requested_plan := v_plan_code;

    SELECT
      COALESCE(monthly_price, 0),
      COALESCE(max_users, 9999),
      COALESCE(max_products, 999999),
      COALESCE(max_stores, 9999)
    INTO v_plan_price, v_max_users, v_max_products, v_max_stores
    FROM public.saas_plans
    WHERE code = v_plan_code
    LIMIT 1;
  END IF;

  v_trial_end := NOW() + make_interval(days => v_trial_days);

  INSERT INTO public.profiles (id, full_name, email)
  SELECT
    u.id,
    COALESCE(u.raw_user_meta_data->>'full_name', split_part(u.email, '@', 1)),
    COALESCE(u.email, v_clean_email)
  FROM auth.users u
  WHERE u.id = v_user_id
  ON CONFLICT (id) DO NOTHING;

  v_slug := regexp_replace(lower(p_name), '[^a-z0-9]+', '-', 'g') || '-' || floor(100 + random() * 899)::TEXT;
  v_license := 'POSTECH-' || upper(v_requested_plan) || '-' || to_char(NOW(), 'YYYY') || '-' || floor(1000 + random() * 8999)::TEXT;

  INSERT INTO public.tenants (name, slug, business_type, email, phone, city, status, license_key, owner_user_id, requested_plan)
  VALUES (
    p_name,
    v_slug,
    p_business_type,
    v_clean_email,
    p_phone,
    p_city,
    CASE WHEN v_is_super THEN 'active' ELSE 'trial' END,
    v_license,
    v_user_id,
    v_requested_plan
  )
  RETURNING id INTO v_tenant_id;

  INSERT INTO public.tenant_settings (tenant_id, currency, currency_symbol, tax_rate, receipt_header)
  VALUES (v_tenant_id, p_currency, p_currency_symbol, p_tax_rate, upper(p_name));

  INSERT INTO public.subscriptions (
    tenant_id, plan, status, monthly_price, max_users, max_products, max_stores, starts_at, trial_ends_at, expires_at
  ) VALUES (
    v_tenant_id,
    v_plan_code,
    CASE WHEN v_is_super THEN 'active' ELSE 'trialing' END,
    v_plan_price,
    v_max_users,
    v_max_products,
    v_max_stores,
    NOW(),
    CASE WHEN v_is_super THEN NULL ELSE v_trial_end END,
    CASE WHEN v_is_super THEN NOW() + INTERVAL '365 days' ELSE v_trial_end END
  );

  SELECT id INTO v_admin_role_id FROM public.roles WHERE code = 'tenant_admin' LIMIT 1;
  IF v_admin_role_id IS NOT NULL THEN
    INSERT INTO public.tenant_users (tenant_id, user_id, role_id, is_active)
    VALUES (v_tenant_id, v_user_id, v_admin_role_id, TRUE);
  END IF;

  INSERT INTO public.stores (tenant_id, name, code, store_type, phone, city, is_default, is_active)
  VALUES (v_tenant_id, 'Magasin principal', 'MAG-01', 'retail', p_phone, p_city, TRUE, TRUE)
  ON CONFLICT (tenant_id, code) DO NOTHING;

  INSERT INTO public.categories (tenant_id, name, icon, color, sort_order) VALUES
    (v_tenant_id, 'Boissons', 'CupSoda', '#0875F9', 1),
    (v_tenant_id, 'Alimentation', 'Utensils', '#10B981', 2),
    (v_tenant_id, 'Hygiène', 'Sparkles', '#7042DB', 3),
    (v_tenant_id, 'Électronique', 'Monitor', '#F59E0B', 4),
    (v_tenant_id, 'Divers', 'LayoutGrid', '#64748B', 5);

  INSERT INTO public.cash_registers (tenant_id, name, status, opening_balance, current_balance, opened_by)
  VALUES (v_tenant_id, 'Caisse Principale #01', 'open', 0, 0, v_user_id);

  RETURN v_tenant_id;
END;
$$;

-- 3. Mettre à jour get_tenant_trial_status pour utiliser saas_trial_config.trial_days
CREATE OR REPLACE FUNCTION public.get_tenant_trial_status(p_tenant_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sub RECORD;
  v_tenant RECORD;
  v_trial_days INTEGER := 7;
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

  SELECT id, status, created_at INTO v_tenant FROM public.tenants WHERE id = p_tenant_id LIMIT 1;
  SELECT id, plan, status, starts_at, trial_ends_at, expires_at
  INTO v_sub
  FROM public.subscriptions
  WHERE tenant_id = p_tenant_id
  LIMIT 1;

  SELECT GREATEST(1, LEAST(90, COALESCE(tc.trial_days, 7)))
  INTO v_trial_days
  FROM public.saas_trial_config tc
  WHERE tc.id = 'default'
  LIMIT 1;

  v_trial_days := GREATEST(1, LEAST(90, COALESCE(v_trial_days, 7)));
  v_end := COALESCE(
    v_sub.trial_ends_at,
    v_sub.expires_at,
    v_tenant.created_at + make_interval(days => v_trial_days)
  );

  IF v_tenant.status = 'pending_approval' OR v_sub.status = 'pending_approval' THEN
    v_expired := FALSE;
    v_seconds := 0;
  ELSIF v_sub.status = 'trialing' OR v_tenant.status = 'trial' THEN
    v_end := LEAST(
      v_end,
      COALESCE(v_sub.starts_at, v_tenant.created_at) + make_interval(days => v_trial_days)
    );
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
    'trial_days', v_trial_days,
    'seconds_remaining', v_seconds,
    'is_expired', v_expired
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.is_tenant_subscription_active(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.bootstrap_tenant_for_user(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, NUMERIC, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_tenant_trial_status(UUID) TO authenticated;
