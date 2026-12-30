-- POS_TECH — Migration 014 (Phase 3) : Gestion Avancée des Stocks (Lots FEFO, Inventaires Physiques) & Approvisionnements / Règlements Fournisseurs

-- ============================================================
-- 1. ENRICHISSEMENT DES ACHATS POUR RÉCEPTIONS PARTIELLES & CONTRÔLE INVENTAIRE
-- ============================================================
ALTER TABLE public.purchases
  DROP CONSTRAINT IF EXISTS purchases_status_check;
ALTER TABLE public.purchases
  ADD CONSTRAINT purchases_status_check
  CHECK (status IN ('ordered', 'partial', 'received', 'cancelled'));

ALTER TABLE public.purchase_items
  ADD COLUMN IF NOT EXISTS received_qty INTEGER NOT NULL DEFAULT 0 CHECK (received_qty >= 0);

ALTER TABLE public.tenant_settings
  ADD COLUMN IF NOT EXISTS inventory_variance_auth_threshold NUMERIC(12,2) NOT NULL DEFAULT 5000 CHECK (inventory_variance_auth_threshold >= 0);

-- ============================================================
-- 2. TABLE DES LOTS & DATES D'EXPIRATION (TRAÇABILITÉ FEFO)
-- ============================================================
CREATE TABLE IF NOT EXISTS public.stock_batches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  product_name TEXT NOT NULL,
  batch_number TEXT NOT NULL,
  expiration_date DATE,
  initial_qty INTEGER NOT NULL DEFAULT 0 CHECK (initial_qty >= 0),
  remaining_qty INTEGER NOT NULL DEFAULT 0 CHECK (remaining_qty >= 0),
  unit_cost NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (unit_cost >= 0),
  purchase_id UUID REFERENCES public.purchases(id) ON DELETE SET NULL,
  supplier_id UUID REFERENCES public.suppliers(id) ON DELETE SET NULL,
  supplier_name TEXT,
  notes TEXT,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(tenant_id, product_id, batch_number)
);

CREATE INDEX IF NOT EXISTS idx_stock_batches_tenant_prod ON public.stock_batches(tenant_id, product_id, expiration_date);
CREATE INDEX IF NOT EXISTS idx_stock_batches_exp ON public.stock_batches(tenant_id, expiration_date) WHERE remaining_qty > 0;

ALTER TABLE public.stock_batches ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS stock_batches_select ON public.stock_batches;
CREATE POLICY stock_batches_select ON public.stock_batches
  FOR SELECT
  USING (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin());

DROP POLICY IF EXISTS stock_batches_write ON public.stock_batches;
CREATE POLICY stock_batches_write ON public.stock_batches
  FOR ALL
  USING (
    (tenant_id IN (SELECT public.get_user_tenant_ids()) AND (
      public.has_tenant_permission(tenant_id, 'stock.adjust') OR
      public.has_tenant_permission(tenant_id, 'purchases.write') OR
      public.has_tenant_permission(tenant_id, 'pos.sell') OR
      public.has_tenant_permission(tenant_id, 'products.write')
    ))
    OR public.is_super_admin()
  )
  WITH CHECK (
    (tenant_id IN (SELECT public.get_user_tenant_ids()) AND (
      public.has_tenant_permission(tenant_id, 'stock.adjust') OR
      public.has_tenant_permission(tenant_id, 'purchases.write') OR
      public.has_tenant_permission(tenant_id, 'pos.sell') OR
      public.has_tenant_permission(tenant_id, 'products.write')
    ))
    OR public.is_super_admin()
  );

-- ============================================================
-- 3. SESSIONS D'INVENTAIRE PHYSIQUE COMPLET
-- ============================================================
CREATE TABLE IF NOT EXISTS public.inventory_counts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  count_number TEXT NOT NULL,
  category_id UUID REFERENCES public.categories(id) ON DELETE SET NULL,
  category_name TEXT NOT NULL DEFAULT 'Tout le catalogue',
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'validated', 'cancelled')),
  total_items INTEGER NOT NULL DEFAULT 0,
  discrepancy_items INTEGER NOT NULL DEFAULT 0,
  variance_qty INTEGER NOT NULL DEFAULT 0,
  variance_cost_value NUMERIC(12,2) NOT NULL DEFAULT 0,
  notes TEXT,
  counted_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  counted_by_name TEXT NOT NULL,
  validated_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  validated_by_name TEXT,
  authorized_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  validated_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(tenant_id, count_number)
);

CREATE TABLE IF NOT EXISTS public.inventory_count_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  count_id UUID NOT NULL REFERENCES public.inventory_counts(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  product_name TEXT NOT NULL,
  sku TEXT NOT NULL DEFAULT '',
  barcode TEXT NOT NULL DEFAULT '',
  expected_qty INTEGER NOT NULL DEFAULT 0,
  counted_qty INTEGER NOT NULL DEFAULT 0,
  variance_qty INTEGER NOT NULL DEFAULT 0,
  unit_cost NUMERIC(12,2) NOT NULL DEFAULT 0,
  variance_value NUMERIC(12,2) NOT NULL DEFAULT 0,
  notes TEXT
);

CREATE INDEX IF NOT EXISTS idx_inventory_counts_tenant ON public.inventory_counts(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_inventory_count_lines_count ON public.inventory_count_lines(count_id);

ALTER TABLE public.inventory_counts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_count_lines ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS inventory_counts_select ON public.inventory_counts;
CREATE POLICY inventory_counts_select ON public.inventory_counts
  FOR SELECT
  USING (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin());

DROP POLICY IF EXISTS inventory_counts_write ON public.inventory_counts;
CREATE POLICY inventory_counts_write ON public.inventory_counts
  FOR ALL
  USING (
    (tenant_id IN (SELECT public.get_user_tenant_ids()) AND (
      public.has_tenant_permission(tenant_id, 'stock.adjust') OR
      public.has_tenant_permission(tenant_id, 'products.write')
    ))
    OR public.is_super_admin()
  )
  WITH CHECK (
    (tenant_id IN (SELECT public.get_user_tenant_ids()) AND (
      public.has_tenant_permission(tenant_id, 'stock.adjust') OR
      public.has_tenant_permission(tenant_id, 'products.write')
    ))
    OR public.is_super_admin()
  );

DROP POLICY IF EXISTS inventory_count_lines_select ON public.inventory_count_lines;
CREATE POLICY inventory_count_lines_select ON public.inventory_count_lines
  FOR SELECT
  USING (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin());

DROP POLICY IF EXISTS inventory_count_lines_write ON public.inventory_count_lines;
CREATE POLICY inventory_count_lines_write ON public.inventory_count_lines
  FOR ALL
  USING (
    (tenant_id IN (SELECT public.get_user_tenant_ids()) AND (
      public.has_tenant_permission(tenant_id, 'stock.adjust') OR
      public.has_tenant_permission(tenant_id, 'products.write')
    ))
    OR public.is_super_admin()
  )
  WITH CHECK (
    (tenant_id IN (SELECT public.get_user_tenant_ids()) AND (
      public.has_tenant_permission(tenant_id, 'stock.adjust') OR
      public.has_tenant_permission(tenant_id, 'products.write')
    ))
    OR public.is_super_admin()
  );

-- ============================================================
-- 4. RÈGLEMENTS & GRAND LIVRE FOURNISSEURS
-- ============================================================
CREATE TABLE IF NOT EXISTS public.supplier_payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  payment_number TEXT NOT NULL,
  supplier_id UUID NOT NULL REFERENCES public.suppliers(id) ON DELETE CASCADE,
  supplier_name TEXT NOT NULL,
  purchase_id UUID REFERENCES public.purchases(id) ON DELETE SET NULL,
  purchase_number TEXT,
  amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  payment_method TEXT NOT NULL CHECK (payment_method IN ('cash', 'card', 'mobile_money', 'bank_transfer')),
  reference TEXT,
  notes TEXT,
  session_id UUID REFERENCES public.cash_sessions(id) ON DELETE SET NULL,
  paid_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  paid_by_name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(tenant_id, payment_number)
);

CREATE INDEX IF NOT EXISTS idx_supplier_payments_tenant ON public.supplier_payments(tenant_id, supplier_id, created_at DESC);

ALTER TABLE public.supplier_payments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS supplier_payments_select ON public.supplier_payments;
CREATE POLICY supplier_payments_select ON public.supplier_payments
  FOR SELECT
  USING (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin());

DROP POLICY IF EXISTS supplier_payments_insert ON public.supplier_payments;
CREATE POLICY supplier_payments_insert ON public.supplier_payments
  FOR INSERT
  WITH CHECK (
    (tenant_id IN (SELECT public.get_user_tenant_ids()) AND (
      public.has_tenant_permission(tenant_id, 'suppliers.write') OR
      public.has_tenant_permission(tenant_id, 'purchases.write') OR
      public.has_tenant_permission(tenant_id, 'treasury.write')
    ))
    OR public.is_super_admin()
  );

-- Protection SQL : les règlements fournisseurs sont des pièces comptables immuables
CREATE OR REPLACE FUNCTION public.prevent_supplier_payment_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Les règlements fournisseurs validés sont immuables et ne peuvent pas être modifiés ou supprimés.';
END;
$$;

DROP TRIGGER IF EXISTS trg_immutable_supplier_payments ON public.supplier_payments;
CREATE TRIGGER trg_immutable_supplier_payments
  BEFORE UPDATE OR DELETE ON public.supplier_payments
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_supplier_payment_mutation();
