-- POS_TECH — Migration 005 : Date d'expiration produit, prix de vente achat & Devise HTG (Gourdes) par défaut

-- 1. Colonne date d'expiration sur les produits
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS expiration_date DATE;

-- 2. Colonne prix de vente optionnel sur les lignes d'achat
ALTER TABLE public.purchase_items
  ADD COLUMN IF NOT EXISTS sale_price NUMERIC(12,2);

-- 3. Devise par défaut : Gourde Haïtienne (HTG / G)
ALTER TABLE public.tenant_settings
  ALTER COLUMN currency SET DEFAULT 'HTG',
  ALTER COLUMN currency_symbol SET DEFAULT 'G';

-- 4. Mettre à jour la fonction RPC bootstrap_tenant_for_user avec HTG par défaut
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
