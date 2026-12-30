-- POS_TECH — Migration 013 (Phase 2) : Retours, Échanges, Avoirs Clients & Moteur de Promotions

-- ============================================================
-- 1. ENRICHISSEMENT CLIENTS, PARAMÈTRES & VENTES POUR AVOIRS / PROMOS
-- ============================================================
ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS store_credit_balance NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (store_credit_balance >= 0);

ALTER TABLE public.tenant_settings
  ADD COLUMN IF NOT EXISTS refund_auth_threshold NUMERIC(12,2) NOT NULL DEFAULT 5000 CHECK (refund_auth_threshold >= 0);

ALTER TABLE public.sales
  ADD COLUMN IF NOT EXISTS promo_discount_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS applied_promotions JSONB;

-- Autoriser le règlement par avoir client ('store_credit') en complément du crédit client ('credit')
ALTER TABLE public.sales
  DROP CONSTRAINT IF EXISTS sales_payment_method_check;
ALTER TABLE public.sales
  ADD CONSTRAINT sales_payment_method_check
  CHECK (payment_method IN ('cash', 'card', 'mobile_money', 'credit', 'store_credit', 'mixed'));

ALTER TABLE public.payments
  DROP CONSTRAINT IF EXISTS payments_method_check;
ALTER TABLE public.payments
  ADD CONSTRAINT payments_method_check
  CHECK (method IN ('cash', 'card', 'mobile_money', 'credit', 'store_credit'));

ALTER TABLE public.cash_transactions
  DROP CONSTRAINT IF EXISTS cash_transactions_payment_method_check;
ALTER TABLE public.cash_transactions
  ADD CONSTRAINT cash_transactions_payment_method_check
  CHECK (payment_method IN ('cash', 'card', 'mobile_money', 'credit', 'store_credit'));

-- Autoriser 'exchange' dans les mouvements de stock
ALTER TABLE public.stock_movements
  DROP CONSTRAINT IF EXISTS stock_movements_movement_type_check;
ALTER TABLE public.stock_movements
  ADD CONSTRAINT stock_movements_movement_type_check
  CHECK (movement_type IN ('in', 'out', 'adjustment', 'inventory', 'sale', 'purchase', 'return', 'exchange'));

-- ============================================================
-- 2. TABLE DES RETOURS, ÉCHANGES & REMBOURSEMENTS (OPÉRATIONS CORRECTIVES)
-- ============================================================
CREATE TABLE IF NOT EXISTS public.sale_returns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  return_number TEXT NOT NULL,
  sale_id UUID NOT NULL REFERENCES public.sales(id) ON DELETE RESTRICT,
  sale_number TEXT NOT NULL,
  customer_id UUID REFERENCES public.customers(id) ON DELETE SET NULL,
  customer_name TEXT,
  return_type TEXT NOT NULL CHECK (return_type IN ('partial_refund', 'full_refund', 'exchange')),
  refund_method TEXT NOT NULL CHECK (refund_method IN ('cash', 'card', 'mobile_money', 'store_credit', 'exchange_even', 'mixed')),
  return_condition TEXT NOT NULL DEFAULT 'restock' CHECK (return_condition IN ('restock', 'damaged', 'mixed')),
  reason TEXT NOT NULL,
  returned_subtotal NUMERIC(12,2) NOT NULL DEFAULT 0,
  exchange_subtotal NUMERIC(12,2) NOT NULL DEFAULT 0,
  net_refund_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  net_additional_paid NUMERIC(12,2) NOT NULL DEFAULT 0,
  store_credit_code TEXT,
  store_credit_issued NUMERIC(12,2) NOT NULL DEFAULT 0,
  returned_items JSONB NOT NULL,
  exchange_items JSONB,
  session_id UUID REFERENCES public.cash_sessions(id) ON DELETE SET NULL,
  store_name TEXT NOT NULL DEFAULT 'Magasin principal',
  processed_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  processed_by_name TEXT NOT NULL,
  authorized_by TEXT,
  reference_code TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(tenant_id, return_number)
);

CREATE INDEX IF NOT EXISTS idx_sale_returns_tenant ON public.sale_returns(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sale_returns_sale ON public.sale_returns(sale_id);

ALTER TABLE public.sale_returns ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS sale_returns_select ON public.sale_returns;
CREATE POLICY sale_returns_select ON public.sale_returns
  FOR SELECT
  USING (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin());

DROP POLICY IF EXISTS sale_returns_insert ON public.sale_returns;
CREATE POLICY sale_returns_insert ON public.sale_returns
  FOR INSERT
  WITH CHECK (
    (tenant_id IN (SELECT public.get_user_tenant_ids()) AND (
      public.has_tenant_permission(tenant_id, 'sales.refund') OR
      public.has_tenant_permission(tenant_id, 'pos.sell')
    ))
    OR public.is_super_admin()
  );

-- Protection SQL : les retours enregistrés sont des pièces comptables correctives immuables
CREATE OR REPLACE FUNCTION public.prevent_sale_return_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Les retours et justificatifs de remboursement sont immuables et ne peuvent pas être modifiés ou supprimés.';
END;
$$;

DROP TRIGGER IF EXISTS trg_immutable_sale_returns ON public.sale_returns;
CREATE TRIGGER trg_immutable_sale_returns
  BEFORE UPDATE OR DELETE ON public.sale_returns
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_sale_return_mutation();

-- ============================================================
-- 3. MOTEUR DE PROMOTIONS & TARIFICATION INTELLIGENTE
-- ============================================================
CREATE TABLE IF NOT EXISTS public.promotions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  code TEXT,
  description TEXT,
  promo_type TEXT NOT NULL CHECK (promo_type IN ('percentage', 'fixed_amount', 'buy_x_get_y', 'promo_price', 'wholesale_price', 'retail_price')),
  scope_type TEXT NOT NULL DEFAULT 'all' CHECK (scope_type IN ('all', 'products', 'categories')),
  product_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  category_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  customer_scope TEXT NOT NULL DEFAULT 'all' CHECK (customer_scope IN ('all', 'specific_customers', 'registered')),
  customer_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  discount_value NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (discount_value >= 0),
  buy_qty INTEGER NOT NULL DEFAULT 2 CHECK (buy_qty >= 1),
  get_qty INTEGER NOT NULL DEFAULT 1 CHECK (get_qty >= 0),
  min_qty INTEGER NOT NULL DEFAULT 1 CHECK (min_qty >= 1),
  min_amount NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (min_amount >= 0),
  max_uses INTEGER,
  uses_count INTEGER NOT NULL DEFAULT 0 CHECK (uses_count >= 0),
  stackable BOOLEAN NOT NULL DEFAULT FALSE,
  priority INTEGER NOT NULL DEFAULT 10,
  season_label TEXT,
  start_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  end_at TIMESTAMPTZ,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_promotions_tenant ON public.promotions(tenant_id, is_active, priority);

ALTER TABLE public.promotions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS promotions_select ON public.promotions;
CREATE POLICY promotions_select ON public.promotions
  FOR SELECT
  USING (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin());

DROP POLICY IF EXISTS promotions_write ON public.promotions;
CREATE POLICY promotions_write ON public.promotions
  FOR ALL
  USING (
    (tenant_id IN (SELECT public.get_user_tenant_ids()) AND (
      public.has_tenant_permission(tenant_id, 'promotions.manage') OR
      public.has_tenant_permission(tenant_id, 'products.write') OR
      public.has_tenant_permission(tenant_id, 'settings.manage')
    ))
    OR public.is_super_admin()
  )
  WITH CHECK (
    (tenant_id IN (SELECT public.get_user_tenant_ids()) AND (
      public.has_tenant_permission(tenant_id, 'promotions.manage') OR
      public.has_tenant_permission(tenant_id, 'products.write') OR
      public.has_tenant_permission(tenant_id, 'settings.manage')
    ))
    OR public.is_super_admin()
  );

-- Permission dédiée promotions.manage
INSERT INTO public.permissions (code, module, description)
VALUES (
  'promotions.manage',
  'Promotions & Tarifs',
  'Créer, activer et configurer les promotions et tarifs spéciaux'
)
ON CONFLICT (code) DO NOTHING;

INSERT INTO public.role_permissions (role_id, permission_id)
SELECT r.id, p.id
FROM public.roles r
CROSS JOIN public.permissions p
WHERE p.code = 'promotions.manage'
  AND r.code IN ('super_admin', 'tenant_admin', 'manager')
ON CONFLICT (role_id, permission_id) DO NOTHING;
