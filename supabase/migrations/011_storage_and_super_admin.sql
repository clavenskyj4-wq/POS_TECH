-- POS_TECH — Migration 011 : Email obligatoire pour essai, Supabase Storage (product-images) & RPC Super Admin

-- 1. Mettre à jour bootstrap_tenant_for_user : exiger un e-mail valide pour démarrer l'essai gratuit de 7 jours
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
  v_clean_email TEXT := btrim(COALESCE(p_email, ''));
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentification requise';
  END IF;

  IF v_clean_email = '' OR v_clean_email !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN
    RAISE EXCEPTION 'Une adresse e-mail valide est obligatoire pour créer un espace et activer l’essai gratuit de 7 jours.';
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
    COALESCE(u.email, v_clean_email)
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
    v_clean_email,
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

-- 2. Bucket Supabase Storage pour les images produits standardisées (600x600 WebP fond blanc)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'product-images',
  'product-images',
  TRUE,
  5242880,
  ARRAY['image/webp', 'image/png', 'image/jpeg']
)
ON CONFLICT (id) DO UPDATE SET
  public = TRUE,
  file_size_limit = 5242880,
  allowed_mime_types = ARRAY['image/webp', 'image/png', 'image/jpeg'];

DROP POLICY IF EXISTS "Public read product-images" ON storage.objects;
CREATE POLICY "Public read product-images"
  ON storage.objects FOR SELECT
  USING (bucket_id = 'product-images');

DROP POLICY IF EXISTS "Authenticated upload product-images" ON storage.objects;
CREATE POLICY "Authenticated upload product-images"
  ON storage.objects FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'product-images'
    AND (
      public.is_super_admin()
      OR EXISTS (
        SELECT 1 FROM public.tenant_users tu
        WHERE tu.tenant_id::text = (storage.foldername(name))[1]
          AND tu.user_id = auth.uid()
          AND tu.is_active = TRUE
      )
    )
  );

DROP POLICY IF EXISTS "Authenticated update product-images" ON storage.objects;
CREATE POLICY "Authenticated update product-images"
  ON storage.objects FOR UPDATE
  TO authenticated
  USING (
    bucket_id = 'product-images'
    AND (
      public.is_super_admin()
      OR EXISTS (
        SELECT 1 FROM public.tenant_users tu
        WHERE tu.tenant_id::text = (storage.foldername(name))[1]
          AND tu.user_id = auth.uid()
          AND tu.is_active = TRUE
      )
    )
  );

DROP POLICY IF EXISTS "Authenticated delete product-images" ON storage.objects;
CREATE POLICY "Authenticated delete product-images"
  ON storage.objects FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'product-images'
    AND (
      public.is_super_admin()
      OR EXISTS (
        SELECT 1 FROM public.tenant_users tu
        WHERE tu.tenant_id::text = (storage.foldername(name))[1]
          AND tu.user_id = auth.uid()
          AND tu.is_active = TRUE
      )
    )
  );

-- 3. RPC Super Admin centrale pour gérer les licences, essais (+7j), plans et suspensions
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
  v_plan_code TEXT := COALESCE(NULLIF(btrim(p_plan), ''), 'pro');
  v_plan RECORD;
  v_now TIMESTAMPTZ := NOW();
BEGIN
  IF auth.uid() IS NULL OR NOT public.is_super_admin() THEN
    RAISE EXCEPTION 'Accès refusé : privilèges Super Admin requis.';
  END IF;

  IF p_action NOT IN ('activate_year', 'extend_trial_7d', 'suspend', 'reactivate', 'change_plan') THEN
    RAISE EXCEPTION 'Action Super Admin invalide : %', p_action;
  END IF;

  IF p_action IN ('activate_year', 'change_plan') THEN
    SELECT code, monthly_price, max_users, max_products
    INTO v_plan
    FROM public.saas_plans
    WHERE code = v_plan_code
    LIMIT 1;

    IF v_plan.code IS NULL THEN
      SELECT code, monthly_price, max_users, max_products
      INTO v_plan
      FROM public.saas_plans
      ORDER BY sort_order ASC
      LIMIT 1;
    END IF;
  END IF;

  IF p_action = 'activate_year' THEN
    UPDATE public.tenants SET status = 'active', updated_at = v_now WHERE id = p_tenant_id;
    UPDATE public.subscriptions
    SET status = 'active',
        plan = COALESCE(v_plan.code, plan),
        monthly_price = COALESCE(v_plan.monthly_price, monthly_price),
        max_users = COALESCE(v_plan.max_users, max_users),
        max_products = COALESCE(v_plan.max_products, max_products),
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
