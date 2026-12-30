-- POS_TECH — Migration 015 (Phase 4 & Phase 5) :
-- Phase 4 : Programme de Fidélité Clients & Historique de Points
-- Phase 5 : Multi-Magasins / Entrepôts, Transferts Inter-Magasins & Devis / Proforma

-- ============================================================
-- 1. MULTI-MAGASINS / SUCCURSALES & STOCK PAR MAGASIN
-- ============================================================
CREATE TABLE IF NOT EXISTS public.stores (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  code TEXT NOT NULL,
  store_type TEXT NOT NULL DEFAULT 'retail' CHECK (store_type IN ('retail', 'warehouse')),
  phone TEXT,
  address TEXT,
  city TEXT,
  is_default BOOLEAN NOT NULL DEFAULT false,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(tenant_id, code)
);

CREATE INDEX IF NOT EXISTS idx_stores_tenant ON public.stores(tenant_id, is_active);

-- Backfill d'un magasin principal par entreprise existante
INSERT INTO public.stores (tenant_id, name, code, store_type, phone, address, city, is_default, is_active)
SELECT t.id, 'Magasin principal', 'MAG-01', 'retail', t.phone, t.address, t.city, true, true
FROM public.tenants t
WHERE NOT EXISTS (
  SELECT 1 FROM public.stores s WHERE s.tenant_id = t.id
)
ON CONFLICT (tenant_id, code) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.store_stocks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  quantity INTEGER NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  min_stock_threshold INTEGER NOT NULL DEFAULT 5 CHECK (min_stock_threshold >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(tenant_id, store_id, product_id)
);

CREATE INDEX IF NOT EXISTS idx_store_stocks_store ON public.store_stocks(tenant_id, store_id);
CREATE INDEX IF NOT EXISTS idx_store_stocks_prod ON public.store_stocks(tenant_id, product_id);

-- Initialisation du stock du magasin principal à partir du catalogue existant
INSERT INTO public.store_stocks (tenant_id, store_id, product_id, quantity, min_stock_threshold)
SELECT p.tenant_id, s.id, p.id, GREATEST(0, p.stock_qty), GREATEST(0, p.min_stock_threshold)
FROM public.products p
JOIN public.stores s ON s.tenant_id = p.tenant_id AND s.is_default = true
ON CONFLICT (tenant_id, store_id, product_id) DO NOTHING;

ALTER TABLE public.stores ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.store_stocks ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS stores_select ON public.stores;
CREATE POLICY stores_select ON public.stores
  FOR SELECT
  USING (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin());

DROP POLICY IF EXISTS stores_write ON public.stores;
CREATE POLICY stores_write ON public.stores
  FOR ALL
  USING (
    (tenant_id IN (SELECT public.get_user_tenant_ids()) AND (
      public.has_tenant_permission(tenant_id, 'settings.manage') OR
      public.has_tenant_permission(tenant_id, 'stock.adjust') OR
      public.has_tenant_permission(tenant_id, 'products.write')
    ))
    OR public.is_super_admin()
  )
  WITH CHECK (
    (tenant_id IN (SELECT public.get_user_tenant_ids()) AND (
      public.has_tenant_permission(tenant_id, 'settings.manage') OR
      public.has_tenant_permission(tenant_id, 'stock.adjust') OR
      public.has_tenant_permission(tenant_id, 'products.write')
    ))
    OR public.is_super_admin()
  );

DROP POLICY IF EXISTS store_stocks_select ON public.store_stocks;
CREATE POLICY store_stocks_select ON public.store_stocks
  FOR SELECT
  USING (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin());

DROP POLICY IF EXISTS store_stocks_write ON public.store_stocks;
CREATE POLICY store_stocks_write ON public.store_stocks
  FOR ALL
  USING (
    (tenant_id IN (SELECT public.get_user_tenant_ids()) AND (
      public.has_tenant_permission(tenant_id, 'stock.adjust') OR
      public.has_tenant_permission(tenant_id, 'products.write') OR
      public.has_tenant_permission(tenant_id, 'purchases.write') OR
      public.has_tenant_permission(tenant_id, 'pos.sell')
    ))
    OR public.is_super_admin()
  )
  WITH CHECK (
    (tenant_id IN (SELECT public.get_user_tenant_ids()) AND (
      public.has_tenant_permission(tenant_id, 'stock.adjust') OR
      public.has_tenant_permission(tenant_id, 'products.write') OR
      public.has_tenant_permission(tenant_id, 'purchases.write') OR
      public.has_tenant_permission(tenant_id, 'pos.sell')
    ))
    OR public.is_super_admin()
  );

-- ============================================================
-- 2. ENRICHISSEMENT CLIENTS, PARAMÈTRES, VENTES, ABONNEMENTS & MOUVEMENTS
-- ============================================================
ALTER TABLE public.customers
  ADD COLUMN IF NOT EXISTS loyalty_points INTEGER NOT NULL DEFAULT 0 CHECK (loyalty_points >= 0),
  ADD COLUMN IF NOT EXISTS loyalty_lifetime_points INTEGER NOT NULL DEFAULT 0 CHECK (loyalty_lifetime_points >= 0),
  ADD COLUMN IF NOT EXISTS loyalty_tier TEXT NOT NULL DEFAULT 'bronze'
    CHECK (loyalty_tier IN ('bronze', 'silver', 'gold', 'platinum'));

ALTER TABLE public.tenant_settings
  ADD COLUMN IF NOT EXISTS loyalty_enabled BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS loyalty_earn_amount NUMERIC(12,2) NOT NULL DEFAULT 100 CHECK (loyalty_earn_amount > 0),
  ADD COLUMN IF NOT EXISTS loyalty_point_value NUMERIC(12,2) NOT NULL DEFAULT 1 CHECK (loyalty_point_value >= 0);

ALTER TABLE public.subscriptions
  ADD COLUMN IF NOT EXISTS max_stores INTEGER;

ALTER TABLE public.sales
  ADD COLUMN IF NOT EXISTS loyalty_points_earned INTEGER NOT NULL DEFAULT 0 CHECK (loyalty_points_earned >= 0),
  ADD COLUMN IF NOT EXISTS loyalty_points_redeemed INTEGER NOT NULL DEFAULT 0 CHECK (loyalty_points_redeemed >= 0),
  ADD COLUMN IF NOT EXISTS loyalty_discount_amount NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (loyalty_discount_amount >= 0),
  ADD COLUMN IF NOT EXISTS store_id UUID REFERENCES public.stores(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS store_name TEXT;

ALTER TABLE public.stock_movements
  DROP CONSTRAINT IF EXISTS stock_movements_movement_type_check;
ALTER TABLE public.stock_movements
  ADD CONSTRAINT stock_movements_movement_type_check
  CHECK (movement_type IN ('in', 'out', 'adjustment', 'inventory', 'sale', 'purchase', 'return', 'exchange', 'transfer_in', 'transfer_out'));

-- ============================================================
-- 3. PROGRAMME DE FIDÉLITÉ : JOURNAL DES TRANSACTIONS DE POINTS
-- ============================================================
CREATE TABLE IF NOT EXISTS public.loyalty_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  customer_id UUID NOT NULL REFERENCES public.customers(id) ON DELETE CASCADE,
  customer_name TEXT NOT NULL,
  tx_type TEXT NOT NULL CHECK (tx_type IN ('earn', 'redeem', 'convert_credit', 'adjust', 'bonus')),
  points_delta INTEGER NOT NULL,
  balance_after INTEGER NOT NULL CHECK (balance_after >= 0),
  monetary_value NUMERIC(12,2) NOT NULL DEFAULT 0,
  sale_id UUID REFERENCES public.sales(id) ON DELETE SET NULL,
  sale_number TEXT,
  reference_code TEXT NOT NULL,
  notes TEXT,
  user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  user_name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(tenant_id, reference_code)
);

CREATE INDEX IF NOT EXISTS idx_loyalty_tx_customer ON public.loyalty_transactions(tenant_id, customer_id, created_at DESC);

ALTER TABLE public.loyalty_transactions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS loyalty_transactions_select ON public.loyalty_transactions;
CREATE POLICY loyalty_transactions_select ON public.loyalty_transactions
  FOR SELECT
  USING (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin());

DROP POLICY IF EXISTS loyalty_transactions_insert ON public.loyalty_transactions;
CREATE POLICY loyalty_transactions_insert ON public.loyalty_transactions
  FOR INSERT
  WITH CHECK (
    (tenant_id IN (SELECT public.get_user_tenant_ids()) AND (
      public.has_tenant_permission(tenant_id, 'customers.write') OR
      public.has_tenant_permission(tenant_id, 'pos.sell') OR
      public.has_tenant_permission(tenant_id, 'settings.manage')
    ))
    OR public.is_super_admin()
  );

-- ============================================================
-- 4. TRANSFERTS INTER-MAGASINS
-- ============================================================
CREATE TABLE IF NOT EXISTS public.stock_transfers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  transfer_number TEXT NOT NULL,
  from_store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE RESTRICT,
  from_store_name TEXT NOT NULL,
  to_store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE RESTRICT,
  to_store_name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'in_transit' CHECK (status IN ('in_transit', 'received', 'cancelled')),
  total_items INTEGER NOT NULL DEFAULT 0,
  total_qty INTEGER NOT NULL DEFAULT 0,
  total_cost_value NUMERIC(12,2) NOT NULL DEFAULT 0,
  notes TEXT,
  created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_by_name TEXT NOT NULL,
  received_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  received_by_name TEXT,
  received_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(tenant_id, transfer_number)
);

CREATE TABLE IF NOT EXISTS public.stock_transfer_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  transfer_id UUID NOT NULL REFERENCES public.stock_transfers(id) ON DELETE CASCADE,
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  product_name TEXT NOT NULL,
  sku TEXT NOT NULL DEFAULT '',
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_cost NUMERIC(12,2) NOT NULL DEFAULT 0,
  line_cost NUMERIC(12,2) NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_stock_transfers_tenant ON public.stock_transfers(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_stock_transfer_items_transfer ON public.stock_transfer_items(transfer_id);

ALTER TABLE public.stock_transfers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stock_transfer_items ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS stock_transfers_select ON public.stock_transfers;
CREATE POLICY stock_transfers_select ON public.stock_transfers
  FOR SELECT
  USING (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin());

DROP POLICY IF EXISTS stock_transfers_write ON public.stock_transfers;
CREATE POLICY stock_transfers_write ON public.stock_transfers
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

DROP POLICY IF EXISTS stock_transfer_items_select ON public.stock_transfer_items;
CREATE POLICY stock_transfer_items_select ON public.stock_transfer_items
  FOR SELECT
  USING (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin());

DROP POLICY IF EXISTS stock_transfer_items_write ON public.stock_transfer_items;
CREATE POLICY stock_transfer_items_write ON public.stock_transfer_items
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
-- 5. DEVIS & FACTURES PROFORMA
-- ============================================================
CREATE TABLE IF NOT EXISTS public.quotes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  quote_number TEXT NOT NULL,
  customer_id UUID REFERENCES public.customers(id) ON DELETE SET NULL,
  customer_name TEXT,
  store_id UUID REFERENCES public.stores(id) ON DELETE SET NULL,
  store_name TEXT,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'sent', 'accepted', 'converted', 'expired', 'cancelled')),
  items JSONB NOT NULL DEFAULT '[]'::jsonb,
  subtotal NUMERIC(12,2) NOT NULL DEFAULT 0,
  discount_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  tax_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  total NUMERIC(12,2) NOT NULL DEFAULT 0,
  valid_until DATE NOT NULL,
  notes TEXT,
  converted_sale_id UUID REFERENCES public.sales(id) ON DELETE SET NULL,
  converted_sale_number TEXT,
  created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_by_name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(tenant_id, quote_number)
);

CREATE INDEX IF NOT EXISTS idx_quotes_tenant ON public.quotes(tenant_id, created_at DESC);

ALTER TABLE public.quotes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS quotes_select ON public.quotes;
CREATE POLICY quotes_select ON public.quotes
  FOR SELECT
  USING (tenant_id IN (SELECT public.get_user_tenant_ids()) OR public.is_super_admin());

DROP POLICY IF EXISTS quotes_write ON public.quotes;
CREATE POLICY quotes_write ON public.quotes
  FOR ALL
  USING (
    (tenant_id IN (SELECT public.get_user_tenant_ids()) AND (
      public.has_tenant_permission(tenant_id, 'pos.sell') OR
      public.has_tenant_permission(tenant_id, 'sales.view')
    ))
    OR public.is_super_admin()
  )
  WITH CHECK (
    (tenant_id IN (SELECT public.get_user_tenant_ids()) AND (
      public.has_tenant_permission(tenant_id, 'pos.sell') OR
      public.has_tenant_permission(tenant_id, 'sales.view')
    ))
    OR public.is_super_admin()
  );
