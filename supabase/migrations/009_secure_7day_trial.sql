-- POS_TECH — Migration 009 : Essai gratuit sécurisé de 7 jours (PostgreSQL + RLS + Trigger anti-tampering)

-- 1. Ajouter la colonne trial_ends_at sur public.subscriptions
ALTER TABLE public.subscriptions
  ADD COLUMN IF NOT EXISTS trial_ends_at TIMESTAMPTZ;

-- 2. Empêcher les clients non Super Admin de modifier les dates/statuts d'abonnement ou d'essai
CREATE OR REPLACE FUNCTION public.protect_subscription_fields()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.is_super_admin() THEN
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

DROP TRIGGER IF EXISTS trg_protect_subscription_fields ON public.subscriptions;
CREATE TRIGGER trg_protect_subscription_fields
  BEFORE UPDATE ON public.subscriptions
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_subscription_fields();

-- 3. Mettre à jour bootstrap_tenant_for_user pour démarrer un essai gratuit de 7 jours sécurisé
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
  v_plan_code TEXT;
  v_plan_price NUMERIC := 0;
  v_max_users INTEGER := 5;
  v_max_products INTEGER := 2000;
  v_is_super BOOLEAN := FALSE;
  v_trial_end TIMESTAMPTZ := NOW() + INTERVAL '7 days';
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentification requise';
  END IF;

  v_is_super := public.is_super_admin();

  -- Sécurité : empêcher la création répétée ou cumulée d'essais gratuits par le même compte
  IF NOT v_is_super THEN
    IF EXISTS (
      SELECT 1
      FROM public.tenant_users tu
      JOIN public.subscriptions s ON s.tenant_id = tu.tenant_id
      WHERE tu.user_id = v_user_id
        AND s.status = 'trialing'
        AND COALESCE(s.trial_ends_at, s.expires_at) <= NOW()
    ) THEN
      RAISE EXCEPTION 'Votre période d’essai gratuit de 7 jours a déjà été utilisée et est expirée. Contactez l’administrateur pour activer votre abonnement.';
    END IF;

    IF EXISTS (
      SELECT 1
      FROM public.tenant_users tu
      JOIN public.subscriptions s ON s.tenant_id = tu.tenant_id
      WHERE tu.user_id = v_user_id
        AND s.status = 'trialing'
    ) THEN
      RAISE EXCEPTION 'Vous bénéficiez déjà d’un espace en essai gratuit de 7 jours actif.';
    END IF;
  END IF;

  v_plan_code := CASE
    WHEN p_plan IN ('starter', 'business', 'pro', 'premium', 'enterprise') THEN p_plan
    ELSE 'starter'
  END;

  SELECT
    COALESCE(monthly_price, 0),
    COALESCE(max_users, 9999),
    COALESCE(max_products, 999999)
  INTO v_plan_price, v_max_users, v_max_products
  FROM public.saas_plans
  WHERE code = v_plan_code
  LIMIT 1;

  INSERT INTO public.profiles (id, full_name, email)
  SELECT
    u.id,
    COALESCE(u.raw_user_meta_data->>'full_name', split_part(u.email, '@', 1)),
    COALESCE(u.email, '')
  FROM auth.users u
  WHERE u.id = v_user_id
  ON CONFLICT (id) DO NOTHING;

  v_slug := regexp_replace(lower(p_name), '[^a-z0-9]+', '-', 'g') || '-' || floor(100 + random() * 899)::TEXT;
  v_license := 'POSTECH-' || upper(v_plan_code) || '-' || to_char(NOW(), 'YYYY') || '-' || floor(1000 + random() * 8999)::TEXT;

  INSERT INTO public.tenants (name, slug, business_type, email, phone, city, status, license_key)
  VALUES (
    p_name,
    v_slug,
    p_business_type,
    p_email,
    p_phone,
    p_city,
    CASE WHEN v_is_super THEN 'active' ELSE 'trial' END,
    v_license
  )
  RETURNING id INTO v_tenant_id;

  INSERT INTO public.tenant_settings (tenant_id, currency, currency_symbol, tax_rate, receipt_header)
  VALUES (v_tenant_id, p_currency, p_currency_symbol, p_tax_rate, upper(p_name));

  INSERT INTO public.subscriptions (
    tenant_id,
    plan,
    status,
    monthly_price,
    max_users,
    max_products,
    starts_at,
    trial_ends_at,
    expires_at
  )
  VALUES (
    v_tenant_id,
    v_plan_code,
    CASE WHEN v_is_super THEN 'active' ELSE 'trialing' END,
    v_plan_price,
    v_max_users,
    v_max_products,
    NOW(),
    CASE WHEN v_is_super THEN NULL ELSE v_trial_end END,
    CASE WHEN v_is_super THEN NOW() + INTERVAL '365 days' ELSE v_trial_end END
  );

  SELECT id INTO v_admin_role_id FROM public.roles WHERE code = 'tenant_admin' LIMIT 1;
  IF v_admin_role_id IS NOT NULL THEN
    INSERT INTO public.tenant_users (tenant_id, user_id, role_id, is_active)
    VALUES (v_tenant_id, v_user_id, v_admin_role_id, TRUE);
  END IF;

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

-- 4. RPC utilisant l'horloge serveur PostgreSQL pour vérifier l'état exact de l'essai gratuit (anti-manipulation date appareil)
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

  IF v_sub.status = 'trialing' OR v_tenant.status = 'trial' THEN
    -- Borner à 7 jours max depuis starts_at / created_at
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

-- 5. Helper SQL réutilisable pour contrôler si l'abonnement ou l'essai d'une entreprise est actif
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
      WHERE t.id = p_tenant_id
        AND t.status IN ('active', 'trial')
        AND (
          s.status = 'active'
          OR (
            s.status = 'trialing'
            AND LEAST(
              COALESCE(s.trial_ends_at, s.expires_at),
              COALESCE(s.starts_at, t.created_at) + INTERVAL '7 days'
            ) > NOW()
          )
        )
    );
$$;

GRANT EXECUTE ON FUNCTION public.is_tenant_subscription_active(UUID) TO authenticated;
