-- POS_TECH — Migration 007 : Formules d'abonnement SaaS administrables (Starter, Business, Premium)

-- 1. Autoriser le plan 'business' dans public.subscriptions
ALTER TABLE public.subscriptions
  DROP CONSTRAINT IF EXISTS subscriptions_plan_check;

ALTER TABLE public.subscriptions
  ADD CONSTRAINT subscriptions_plan_check
  CHECK (plan IN ('starter', 'business', 'pro', 'premium', 'enterprise'));

-- 2. Table des offres publiques administrables depuis le portail Super Admin
CREATE TABLE IF NOT EXISTS public.saas_plans (
  id TEXT PRIMARY KEY,
  code TEXT UNIQUE NOT NULL CHECK (code IN ('starter', 'business', 'premium')),
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  monthly_price NUMERIC(12,2),
  currency TEXT NOT NULL DEFAULT 'HTG',
  billing_period_label TEXT NOT NULL DEFAULT 'mois',
  max_users INTEGER,
  max_products INTEGER,
  max_stores INTEGER,
  features JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_popular BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order INTEGER NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.saas_plans ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS saas_plans_public_read ON public.saas_plans;
CREATE POLICY saas_plans_public_read
  ON public.saas_plans
  FOR SELECT
  USING (is_active = TRUE OR public.is_super_admin());

DROP POLICY IF EXISTS saas_plans_super_admin_write ON public.saas_plans;
CREATE POLICY saas_plans_super_admin_write
  ON public.saas_plans
  FOR ALL
  USING (public.is_super_admin())
  WITH CHECK (public.is_super_admin());

INSERT INTO public.saas_plans (
  id, code, name, description, monthly_price, currency, billing_period_label,
  max_users, max_products, max_stores, features, is_popular, is_active, sort_order
) VALUES
  (
    'plan-starter',
    'starter',
    'Starter',
    'Idéal pour les boutiques indépendantes et petits points de vente qui souhaitent structurer leur caisse.',
    NULL,
    'HTG',
    'mois',
    3,
    1000,
    1,
    '["Point de vente rapide & impression de tickets","Gestion des produits, codes-barres et catégories","Suivi de stock & alertes de seuil minimal","Mode Offline-First pour les ventes prises en charge","Gestion des clients & historique d’achats"]'::jsonb,
    FALSE,
    TRUE,
    1
  ),
  (
    'plan-business',
    'business',
    'Business',
    'Conçu pour les commerces en croissance, supermarchés et pharmacies avec plusieurs collaborateurs.',
    NULL,
    'HTG',
    'mois',
    15,
    10000,
    3,
    '["Tout le périmètre Starter inclus","Fournisseurs, achats & réceptions de marchandises","Trésorerie, dépenses & suivi des caisses","Rôles et permissions personnalisés par utilisateur","Rapports financiers et exports PDF / Excel","Module MonCash / NatCash configurable"]'::jsonb,
    TRUE,
    TRUE,
    2
  ),
  (
    'plan-premium',
    'premium',
    'Premium',
    'Solution complète pour grossistes, distributeurs et entreprises multi-équipes exigeantes.',
    NULL,
    'HTG',
    'mois',
    NULL,
    NULL,
    NULL,
    '["Tout le périmètre Business inclus","Capacités étendues configurables selon votre volume","Traçabilité avancée & journal d’audit complet","Synchronisation cloud multi-postes prioritaire","Accompagnement au déploiement de votre espace"]'::jsonb,
    FALSE,
    TRUE,
    3
  )
ON CONFLICT (code) DO NOTHING;

-- 3. Mettre à jour la RPC bootstrap_tenant_for_user pour prendre en compte la formule choisie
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
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentification requise';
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
  VALUES (p_name, v_slug, p_business_type, p_email, p_phone, p_city, 'active', v_license)
  RETURNING id INTO v_tenant_id;

  INSERT INTO public.tenant_settings (tenant_id, currency, currency_symbol, tax_rate, receipt_header)
  VALUES (v_tenant_id, p_currency, p_currency_symbol, p_tax_rate, upper(p_name));

  INSERT INTO public.subscriptions (tenant_id, plan, status, monthly_price, max_users, max_products)
  VALUES (v_tenant_id, v_plan_code, 'active', v_plan_price, v_max_users, v_max_products);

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
