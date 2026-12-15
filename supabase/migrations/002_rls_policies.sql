-- POS_TECH — Migration 002 : Row Level Security (RLS) Multi-Tenant Strict

-- Fonctions utilitaires sécurisées
CREATE OR REPLACE FUNCTION public.is_super_admin()
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
AS $$
  SELECT COALESCE(
    (SELECT is_platform_super_admin FROM public.profiles WHERE id = auth.uid()),
    FALSE
  );
$$;

CREATE OR REPLACE FUNCTION public.get_user_tenant_ids()
RETURNS SETOF UUID
LANGUAGE SQL
STABLE
SECURITY DEFINER
AS $$
  SELECT tenant_id
  FROM public.tenant_users
  WHERE user_id = auth.uid() AND is_active = TRUE;
$$;

CREATE OR REPLACE FUNCTION public.has_tenant_permission(p_tenant_id UUID, p_perm TEXT)
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.tenant_users tu
    JOIN public.role_permissions rp ON rp.role_id = tu.role_id
    JOIN public.permissions p ON p.id = rp.permission_id
    WHERE tu.user_id = auth.uid()
      AND tu.tenant_id = p_tenant_id
      AND tu.is_active = TRUE
      AND p.code = p_perm
  ) OR public.is_super_admin();
$$;

-- Activation RLS sur toutes les 25 tables
ALTER TABLE public.tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tenant_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.role_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_barcodes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.suppliers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sales ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sale_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.purchase_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cash_registers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.cash_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.expenses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sync_logs ENABLE ROW LEVEL SECURITY;

-- Politiques pour tenants, settings, subscriptions
CREATE POLICY "tenants_select" ON public.tenants FOR SELECT
  USING (id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin());

CREATE POLICY "tenants_admin_write" ON public.tenants FOR ALL
  USING (public.is_super_admin() OR public.has_tenant_permission(id, 'settings.manage'))
  WITH CHECK (public.is_super_admin() OR public.has_tenant_permission(id, 'settings.manage'));

CREATE POLICY "tenant_settings_isolation" ON public.tenant_settings FOR ALL
  USING (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin())
  WITH CHECK (public.has_tenant_permission(tenant_id, 'settings.manage'));

CREATE POLICY "subscriptions_isolation" ON public.subscriptions FOR SELECT
  USING (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin());

CREATE POLICY "subscriptions_super_admin" ON public.subscriptions FOR ALL
  USING (public.is_super_admin())
  WITH CHECK (public.is_super_admin());

-- Politiques Profiles & RBAC
CREATE POLICY "profiles_self_or_colleague" ON public.profiles FOR SELECT
  USING (
    id = auth.uid()
    OR public.is_super_admin()
    OR id IN (SELECT user_id FROM public.tenant_users WHERE tenant_id IN (SELECT public.get_user_tenant_ids()))
  );

CREATE POLICY "profiles_self_update" ON public.profiles FOR UPDATE
  USING (id = auth.uid() OR public.is_super_admin());

CREATE POLICY "roles_read_all" ON public.roles FOR SELECT USING (auth.uid() IS NOT NULL);
CREATE POLICY "permissions_read_all" ON public.permissions FOR SELECT USING (auth.uid() IS NOT NULL);
CREATE POLICY "role_permissions_read_all" ON public.role_permissions FOR SELECT USING (auth.uid() IS NOT NULL);

CREATE POLICY "tenant_users_isolation" ON public.tenant_users FOR SELECT
  USING (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin());

CREATE POLICY "tenant_users_manage" ON public.tenant_users FOR ALL
  USING (public.has_tenant_permission(tenant_id, 'users.manage'))
  WITH CHECK (public.has_tenant_permission(tenant_id, 'users.manage'));

-- Politique standard d'isolation stricte par tenant_id sur toutes les tables métier
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOR tbl IN
    SELECT unnest(ARRAY[
      'categories', 'products', 'product_barcodes', 'customers', 'suppliers',
      'sales', 'sale_items', 'payments', 'purchases', 'purchase_items',
      'stock_movements', 'cash_registers', 'cash_transactions', 'expenses',
      'notifications', 'audit_logs', 'sync_logs'
    ])
  LOOP
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR ALL USING (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin()) WITH CHECK (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin());',
      tbl || '_tenant_isolation',
      tbl
    );
  END LOOP;
END $$;
