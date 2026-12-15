-- POS_TECH — Migration 004 : Liaison Rôles-Permissions, Trigger Profil & RPC Création Entreprise

-- 1. Liaison complète des permissions par défaut pour les 6 rôles
INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM public.roles r
CROSS JOIN public.permissions p
WHERE r.code = 'super_admin'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM public.roles r
JOIN public.permissions p ON p.code <> 'saas.admin'
WHERE r.code = 'tenant_admin'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM public.roles r
JOIN public.permissions p ON p.code IN (
  'pos.sell', 'pos.discount', 'sales.view', 'sales.void', 'sales.refund',
  'products.view', 'products.write', 'stock.adjust', 'purchases.write',
  'customers.write', 'suppliers.write', 'reports.export'
)
WHERE r.code = 'manager'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM public.roles r
JOIN public.permissions p ON p.code IN ('pos.sell', 'sales.view', 'products.view', 'customers.write')
WHERE r.code = 'cashier'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM public.roles r
JOIN public.permissions p ON p.code IN ('products.view', 'products.write', 'stock.adjust', 'purchases.write', 'suppliers.write')
WHERE r.code = 'stock_keeper'
ON CONFLICT (role_id, permission_id) DO NOTHING;

INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM public.roles r
JOIN public.permissions p ON p.code IN ('sales.view', 'products.view', 'treasury.write', 'reports.export', 'suppliers.write', 'customers.write')
WHERE r.code = 'accountant'
ON CONFLICT (role_id, permission_id) DO NOTHING;

-- 2. Création automatique du profil lors de l'inscription Supabase Auth
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.profiles (id, full_name, email)
  VALUES (
    NEW.id,
    COALESCE(NEW.raw_user_meta_data->>'full_name', split_part(NEW.email, '@', 1)),
    NEW.email
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- Backfill des utilisateurs auth.users existants vers public.profiles
INSERT INTO public.profiles (id, full_name, email)
SELECT
  u.id,
  COALESCE(u.raw_user_meta_data->>'full_name', split_part(u.email, '@', 1)),
  u.email
FROM auth.users u
WHERE u.email IS NOT NULL
ON CONFLICT (id) DO NOTHING;

-- 3. RPC sécurisé pour créer une nouvelle entreprise (Multi-Tenant onboarding)
CREATE OR REPLACE FUNCTION public.bootstrap_tenant_for_user(
  p_name TEXT,
  p_business_type TEXT DEFAULT 'Commerce général',
  p_email TEXT DEFAULT NULL,
  p_phone TEXT DEFAULT NULL,
  p_city TEXT DEFAULT 'Port-au-Prince',
  p_currency TEXT DEFAULT 'HTG',
  p_currency_symbol TEXT DEFAULT 'G',
  p_tax_rate NUMERIC DEFAULT 10.00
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
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Authentification requise';
  END IF;

  INSERT INTO public.profiles (id, full_name, email)
  SELECT
    u.id,
    COALESCE(u.raw_user_meta_data->>'full_name', split_part(u.email, '@', 1)),
    COALESCE(u.email, '')
  FROM auth.users u
  WHERE u.id = v_user_id
  ON CONFLICT (id) DO NOTHING;

  v_slug := regexp_replace(lower(p_name), '[^a-z0-9]+', '-', 'g') || '-' || floor(100 + random() * 899)::TEXT;
  v_license := 'POSTECH-PRO-' || to_char(NOW(), 'YYYY') || '-' || floor(1000 + random() * 8999)::TEXT;

  INSERT INTO public.tenants (name, slug, business_type, email, phone, city, status, license_key)
  VALUES (p_name, v_slug, p_business_type, p_email, p_phone, p_city, 'active', v_license)
  RETURNING id INTO v_tenant_id;

  INSERT INTO public.tenant_settings (tenant_id, currency, currency_symbol, tax_rate, receipt_header)
  VALUES (v_tenant_id, p_currency, p_currency_symbol, p_tax_rate, upper(p_name));

  INSERT INTO public.subscriptions (tenant_id, plan, status, monthly_price)
  VALUES (v_tenant_id, 'pro', 'active', 39.00);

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

-- 4. Droits PostgreSQL explicites pour les utilisateurs authentifiés (protégés par RLS)
GRANT USAGE ON SCHEMA public TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO authenticated;
GRANT EXECUTE ON FUNCTION public.bootstrap_tenant_for_user(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, NUMERIC) TO authenticated;

DROP POLICY IF EXISTS "roles_read_all" ON public.roles;
CREATE POLICY "roles_read_all" ON public.roles FOR SELECT USING (auth.uid() IS NOT NULL);

DROP POLICY IF EXISTS "permissions_read_all" ON public.permissions;
CREATE POLICY "permissions_read_all" ON public.permissions FOR SELECT USING (auth.uid() IS NOT NULL);

DROP POLICY IF EXISTS "role_permissions_read_all" ON public.role_permissions;
CREATE POLICY "role_permissions_read_all" ON public.role_permissions FOR SELECT USING (auth.uid() IS NOT NULL);

